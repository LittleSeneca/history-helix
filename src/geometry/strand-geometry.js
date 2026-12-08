// Flat typed-array strand geometry + CSR 2D spatial grid index.
// Pure JS (no DOM/Canvas/WebGL) — testable directly in Node/Vitest.
//
// Built once after people data loads:
//   - coords / offsets: compact per-strand polylines in scene coordinates
//   - segData / segColorIdx: contiguous segment buffers for zero-copy WebGL2 upload
//   - CSR 64×64 uniform grid: O(1) exact geometric strand picking + viewport culling

import { R, THETA, pointOnSurfaceInto, spreadScale } from "./helix.js";
import { colorIndex } from "../render/palette.js";

const GRID_W = 64;
const GRID_H = 64;
const MAX_ARC_STEP_RAD = 0.11; // ~6.3° → < 0.52 scene-px sagitta error at R=350
const MIN_SEGMENTS = 2;
const MAX_SEGMENTS = 12;
// Loose, flowing helical braid twist: ~3.5 gentle weaves across the 4,026-year helix
// with per-strand drift so wide outer funnel threads sweep smoothly without bristling.
const BRAID_TWIST = 2 * Math.PI * 3.5;

/**
 * Compute adaptive segment count for a strand spanning [u0, u1].
 * Short lifespans need fewer segments than long ones for identical visual accuracy.
 * @param {number} u0
 * @param {number} u1
 * @returns {number}
 */
export function adaptiveSegmentCount(u0, u1) {
  const dTheta = THETA * Math.abs(u1 - u0);
  if (dTheta <= 1e-6) return 1;
  const n = Math.ceil(dTheta / MAX_ARC_STEP_RAD);
  if (n < MIN_SEGMENTS) return MIN_SEGMENTS;
  if (n > MAX_SEGMENTS) return MAX_SEGMENTS;
  return n;
}

/**
 * Build flat typed-array geometry and a 2D CSR spatial index for all strands.
 * Also caches `_paletteIdx` on each strand object.
 *
 * @param {object[]} strands
 * @returns {StrandGeometry}
 */
export function buildStrandGeometry(strands) {
  const N = strands.length;
  const offsets = new Uint32Array(N + 1);
  const segCounts = new Uint8Array(N);
  const strandPalette = new Uint8Array(N);

  // Pass 1: compute per-strand segment counts and total buffer sizes
  let totalPoints = 0;
  let totalSegments = 0;
  for (let i = 0; i < N; i++) {
    const s = strands[i];
    const segs = adaptiveSegmentCount(s.u0, s.u1);
    segCounts[i] = segs;
    offsets[i] = totalPoints;
    totalPoints += segs + 1;
    totalSegments += segs;

    const pIdx = s._paletteIdx ?? colorIndex(s.person || null);
    s._paletteIdx = pIdx;
    strandPalette[i] = pIdx;
  }
  offsets[N] = totalPoints;

  const coords = new Float32Array(totalPoints * 2);
  const segData = new Float32Array(totalSegments * 4);
  const segColorIdx = new Uint8Array(totalSegments);
  const strandBounds = new Float32Array(N * 4);

  let gMinX = Infinity;
  let gMinY = Infinity;
  let gMaxX = -Infinity;
  let gMaxY = -Infinity;

  // Pass 2: evaluate strand polylines directly into flat typed arrays
  let segCursor = 0;
  for (let i = 0; i < N; i++) {
    const s = strands[i];
    const u0 = s.u0;
    const du = s.u1 - u0;
    const rho = s.rho;
    const phase = s.cohortPhase;
    const hasBraid = s.braidRadius != null && s.braidAngle != null;
    const braidR = hasBraid ? s.braidRadius : 0;
    const braidA = hasBraid ? s.braidAngle : 0;
    const braidTwist = BRAID_TWIST * (s.braidTwistScale ?? 1);
    const segs = segCounts[i];
    const pStart = offsets[i];
    const pIdx = strandPalette[i];

    let sMinX = Infinity;
    let sMinY = Infinity;
    let sMaxX = -Infinity;
    let sMaxY = -Infinity;

    for (let k = 0; k <= segs; k++) {
      const uVal = k === 0 ? u0 : k === segs ? s.u1 : u0 + (du * k) / segs;
      const cOff = (pStart + k) * 2;
      if (hasBraid) {
        const phi = braidA + braidTwist * uVal;
        const localR = braidR * spreadScale(uVal);
        const dr = localR * Math.cos(phi);
        const dz = localR * Math.sin(phi);
        pointOnSurfaceInto(uVal, R(uVal) + dr, phase, coords, cOff, dz);
      } else {
        pointOnSurfaceInto(uVal, R(uVal) + rho, phase, coords, cOff);
      }
      const x = coords[cOff];
      const y = coords[cOff + 1];

      if (x < sMinX) sMinX = x;
      if (x > sMaxX) sMaxX = x;
      if (y < sMinY) sMinY = y;
      if (y > sMaxY) sMaxY = y;

      if (k > 0) {
        const sOff = segCursor * 4;
        segData[sOff] = coords[cOff - 2];
        segData[sOff + 1] = coords[cOff - 1];
        segData[sOff + 2] = x;
        segData[sOff + 3] = y;
        segColorIdx[segCursor] = pIdx;
        segCursor++;
      }
    }

    const bOff = i * 4;
    strandBounds[bOff] = sMinX;
    strandBounds[bOff + 1] = sMinY;
    strandBounds[bOff + 2] = sMaxX;
    strandBounds[bOff + 3] = sMaxY;

    if (sMinX < gMinX) gMinX = sMinX;
    if (sMaxX > gMaxX) gMaxX = sMaxX;
    if (sMinY < gMinY) gMinY = sMinY;
    if (sMaxY > gMaxY) gMaxY = sMaxY;
  }

  if (N === 0) {
    gMinX = 0;
    gMinY = 0;
    gMaxX = 1;
    gMaxY = 1;
  }

  // Pass 3: build 64×64 CSR spatial grid over segment AABBs
  const pad = 4;
  const gridMinX = gMinX - pad;
  const gridMinY = gMinY - pad;
  const spanX = Math.max(1, gMaxX - gMinX + pad * 2);
  const spanY = Math.max(1, gMaxY - gMinY + pad * 2);
  const invCellW = GRID_W / spanX;
  const invCellH = GRID_H / spanY;
  const numCells = GRID_W * GRID_H;

  const cellCounts = new Uint32Array(numCells);
  const seenStamp = new Int32Array(numCells);

  // Pass 3a: count unique strands touching each cell (segment-accurate)
  for (let i = 0; i < N; i++) {
    const stamp = i + 1;
    const pStart = offsets[i];
    const pEnd = offsets[i + 1];

    for (let p = pStart; p < pEnd - 1; p++) {
      const x0 = coords[p * 2];
      const y0 = coords[p * 2 + 1];
      const x1 = coords[(p + 1) * 2];
      const y1 = coords[(p + 1) * 2 + 1];

      const minX = x0 < x1 ? x0 : x1;
      const maxX = x0 > x1 ? x0 : x1;
      const minY = y0 < y1 ? y0 : y1;
      const maxY = y0 > y1 ? y0 : y1;

      let cx0 = Math.floor((minX - gridMinX) * invCellW);
      let cx1 = Math.floor((maxX - gridMinX) * invCellW);
      let cy0 = Math.floor((minY - gridMinY) * invCellH);
      let cy1 = Math.floor((maxY - gridMinY) * invCellH);

      if (cx0 < 0) cx0 = 0;
      if (cx1 >= GRID_W) cx1 = GRID_W - 1;
      if (cy0 < 0) cy0 = 0;
      if (cy1 >= GRID_H) cy1 = GRID_H - 1;

      for (let cy = cy0; cy <= cy1; cy++) {
        const row = cy * GRID_W;
        for (let cx = cx0; cx <= cx1; cx++) {
          const cell = row + cx;
          if (seenStamp[cell] !== stamp) {
            seenStamp[cell] = stamp;
            cellCounts[cell]++;
          }
        }
      }
    }
  }

  // Prefix sum → CSR offsets
  const cellOffsets = new Uint32Array(numCells + 1);
  let totalEntries = 0;
  for (let c = 0; c < numCells; c++) {
    cellOffsets[c] = totalEntries;
    totalEntries += cellCounts[c];
  }
  cellOffsets[numCells] = totalEntries;

  // Pass 3b: populate CSR strand indices (naturally sorted ascending per cell)
  const cellStrands = new Int32Array(totalEntries);
  const writePos = new Uint32Array(cellOffsets.subarray(0, numCells));
  seenStamp.fill(0);

  for (let i = 0; i < N; i++) {
    const stamp = i + 1;
    const pStart = offsets[i];
    const pEnd = offsets[i + 1];

    for (let p = pStart; p < pEnd - 1; p++) {
      const x0 = coords[p * 2];
      const y0 = coords[p * 2 + 1];
      const x1 = coords[(p + 1) * 2];
      const y1 = coords[(p + 1) * 2 + 1];

      const minX = x0 < x1 ? x0 : x1;
      const maxX = x0 > x1 ? x0 : x1;
      const minY = y0 < y1 ? y0 : y1;
      const maxY = y0 > y1 ? y0 : y1;

      let cx0 = Math.floor((minX - gridMinX) * invCellW);
      let cx1 = Math.floor((maxX - gridMinX) * invCellW);
      let cy0 = Math.floor((minY - gridMinY) * invCellH);
      let cy1 = Math.floor((maxY - gridMinY) * invCellH);

      if (cx0 < 0) cx0 = 0;
      if (cx1 >= GRID_W) cx1 = GRID_W - 1;
      if (cy0 < 0) cy0 = 0;
      if (cy1 >= GRID_H) cy1 = GRID_H - 1;

      for (let cy = cy0; cy <= cy1; cy++) {
        const row = cy * GRID_W;
        for (let cx = cx0; cx <= cx1; cx++) {
          const cell = row + cx;
          if (seenStamp[cell] !== stamp) {
            seenStamp[cell] = stamp;
            cellStrands[writePos[cell]++] = i;
          }
        }
      }
    }
  }

  return {
    strandCount: N,
    segmentCount: totalSegments,
    coords,
    offsets,
    segData,
    segColorIdx,
    strandBounds,
    strandPalette,
    bounds: { minX: gMinX, minY: gMinY, maxX: gMaxX, maxY: gMaxY },
    gridW: GRID_W,
    gridH: GRID_H,
    gridMinX,
    gridMinY,
    invCellW,
    invCellH,
    cellOffsets,
    cellStrands,
  };
}

/**
 * Squared distance from point (px, py) to segment (x0, y0)-(x1, y1).
 */
function distSqToSegment(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq > 0 ? ((px - x0) * dx + (py - y0) * dy) / lenSq : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const ex = x0 + t * dx - px;
  const ey = y0 + t * dy - py;
  return ex * ex + ey * ey;
}

/**
 * Pick the strand index closest to scene coordinates (sx, sy) within hitRadius.
 * Uses the CSR spatial grid for O(1) lookup with zero allocations in the common case.
 *
 * @param {ReturnType<typeof buildStrandGeometry>} geom
 * @param {number} sx - scene X
 * @param {number} sy - scene Y
 * @param {number} hitRadius - hit tolerance in scene units
 * @returns {number} strand index 0..strandCount-1, or -1 if none hit
 */
export function pickStrandAtScene(geom, sx, sy, hitRadius) {
  if (!geom || geom.strandCount === 0) return -1;

  const {
    gridW, gridH, gridMinX, gridMinY, invCellW, invCellH,
    cellOffsets, cellStrands, strandBounds, coords, offsets,
  } = geom;

  let cx0 = Math.floor((sx - hitRadius - gridMinX) * invCellW);
  let cx1 = Math.floor((sx + hitRadius - gridMinX) * invCellW);
  let cy0 = Math.floor((sy - hitRadius - gridMinY) * invCellH);
  let cy1 = Math.floor((sy + hitRadius - gridMinY) * invCellH);

  if (cx1 < 0 || cy1 < 0 || cx0 >= gridW || cy0 >= gridH) return -1;
  if (cx0 < 0) cx0 = 0;
  if (cx1 >= gridW) cx1 = gridW - 1;
  if (cy0 < 0) cy0 = 0;
  if (cy1 >= gridH) cy1 = gridH - 1;

  const maxDistSq = hitRadius * hitRadius;
  let bestIdx = -1;
  let bestDistSq = maxDistSq;

  const multiCell = cx0 !== cx1 || cy0 !== cy1;
  const visited = multiCell ? new Set() : null;

  for (let cy = cy0; cy <= cy1; cy++) {
    const row = cy * gridW;
    for (let cx = cx0; cx <= cx1; cx++) {
      const cell = row + cx;
      const start = cellOffsets[cell];
      const end = cellOffsets[cell + 1];

      // Walk backwards so painter's-order topmost strand wins ties
      for (let k = end - 1; k >= start; k--) {
        const idx = cellStrands[k];
        if (visited) {
          if (visited.has(idx)) continue;
          visited.add(idx);
        }

        // Fast AABB reject
        const bOff = idx * 4;
        if (
          sx + hitRadius < strandBounds[bOff] ||
          sx - hitRadius > strandBounds[bOff + 2] ||
          sy + hitRadius < strandBounds[bOff + 1] ||
          sy - hitRadius > strandBounds[bOff + 3]
        ) {
          continue;
        }

        const pStart = offsets[idx];
        const pEnd = offsets[idx + 1];
        for (let p = pStart; p < pEnd - 1; p++) {
          const dSq = distSqToSegment(
            sx,
            sy,
            coords[p * 2],
            coords[p * 2 + 1],
            coords[(p + 1) * 2],
            coords[(p + 1) * 2 + 1],
          );
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestIdx = idx;
          }
        }
      }
    }
  }

  return bestIdx;
}

/**
 * Trace a single strand polyline from precomputed typed arrays directly onto
 * a CanvasRenderingContext2D or Path2D (zero object allocations).
 *
 * @param {ReturnType<typeof buildStrandGeometry>} geom
 * @param {number} idx
 * @param {CanvasRenderingContext2D|Path2D} target
 */
export function traceStrandFromGeometry(geom, idx, target) {
  const pStart = geom.offsets[idx];
  const pEnd = geom.offsets[idx + 1];
  if (pEnd <= pStart) return;

  const coords = geom.coords;
  target.moveTo(coords[pStart * 2], coords[pStart * 2 + 1]);
  for (let p = pStart + 1; p < pEnd; p++) {
    target.lineTo(coords[p * 2], coords[p * 2 + 1]);
  }
}
