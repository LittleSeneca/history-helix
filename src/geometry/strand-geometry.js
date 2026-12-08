// Flat typed-array 2D & 3D strand geometry + spatial indices + 3D depth buckets.
// Pure JS (no DOM/Canvas/WebGL) — testable directly in Node/Vitest.
//
// Built once after people & universal thread data load:
//   - coords / offsets: legacy 2D polylines + 64×64 2D CSR spatial grid (tests/fallback)
//   - coords3D / strandBounds3D / strandType: true 3D world polylines per strand
//   - 60 spatial 3D buckets (15 turns × 4 quadrants) with segments pre-ordered
//     (people first, focal non-people types second inside each bucket) for O(1)
//     back-to-front painter's sorting in WebGL2 and fast 3D screen-space picking.

import { R, THETA, pointOnSurfaceInto, pointOnSurface3DInto, spreadScale } from "./helix.js";
import { projectPoint3D } from "./camera3d.js";
import { TURNS, THREAD_TYPES, ALL_THREAD_TYPES_MASK } from "../config.js";
import { colorIndex, colorAt, typeColorAt, hexToRgbBytes } from "../render/palette.js";

const GRID_W = 64;
const GRID_H = 64;
const MAX_ARC_STEP_RAD = 0.11;
const LONG_SPAN_ARC_STEP_RAD = 0.24; // ~13.7° per segment for multi-century spans
const MIN_SEGMENTS = 2;
const MAX_SEGMENTS = 12;
const MAX_LONG_SEGMENTS = 220;
const BRAID_TWIST = 2 * Math.PI * 3.5;

const QUADRANTS_PER_TURN = 4;
const NUM_BUCKETS = TURNS * QUADRANTS_PER_TURN; // 60 spatial buckets

/**
 * Compute adaptive segment count for a strand spanning [u0, u1].
 * Keeps default cap at 12 for human-scale lifespans (and backward-compatible tests);
 * callers can pass a higher `maxSegments` for multi-century countries/dynasties/religions.
 *
 * @param {number} u0
 * @param {number} u1
 * @param {number} [maxSegments=12]
 * @returns {number}
 */
export function adaptiveSegmentCount(u0, u1, maxSegments = MAX_SEGMENTS) {
  const dTheta = THETA * Math.abs(u1 - u0);
  if (dTheta <= 1e-6) return 1;
  const stepRad = maxSegments > MAX_SEGMENTS && dTheta > 2.0 ? LONG_SPAN_ARC_STEP_RAD : MAX_ARC_STEP_RAD;
  const n = Math.ceil(dTheta / stepRad);
  if (n < MIN_SEGMENTS) return MIN_SEGMENTS;
  if (n > maxSegments) return maxSegments;
  return n;
}

function bucketForU(uMid) {
  const uc = uMid < 0 ? 0 : uMid >= 1 ? 0.999999 : uMid;
  const raw = Math.floor(uc * NUM_BUCKETS);
  return raw < 0 ? 0 : raw >= NUM_BUCKETS ? NUM_BUCKETS - 1 : raw;
}

/**
 * Build flat typed-array 2D + 3D geometry, depth-sortable 3D buckets, and 2D CSR spatial grid.
 *
 * @param {object[]} strands
 * @returns {StrandGeometry}
 */
export function buildStrandGeometry(strands) {
  const N = strands.length;
  const offsets = new Uint32Array(N + 1);
  const segCounts = new Uint16Array(N);
  const strandPalette = new Uint8Array(N);
  const strandType = new Uint8Array(N);
  const typeCounts = new Uint32Array(THREAD_TYPES.length);

  // Pass 1: compute per-strand segment counts & metadata
  let totalPoints = 0;
  let totalSegments = 0;
  for (let i = 0; i < N; i++) {
    const s = strands[i];
    const typeIdx = s.typeIdx ?? 0;
    const maxSegs = typeIdx === 0 ? MAX_SEGMENTS : MAX_LONG_SEGMENTS;
    const segs = adaptiveSegmentCount(s.u0, s.u1, maxSegs);
    segCounts[i] = segs;
    offsets[i] = totalPoints;
    totalPoints += segs + 1;
    totalSegments += segs;

    const pIdx = s._paletteIdx ?? colorIndex(s.entity || s.person || null);
    s._paletteIdx = pIdx;
    strandPalette[i] = pIdx;
    strandType[i] = typeIdx;
    if (typeIdx < typeCounts.length) typeCounts[typeIdx]++;
  }
  offsets[N] = totalPoints;

  const coords = new Float32Array(totalPoints * 2);
  const coords3D = new Float32Array(totalPoints * 3);
  const segData = new Float32Array(totalSegments * 4);
  const segColorIdx = new Uint8Array(totalSegments);
  const strandBounds = new Float32Array(N * 4);
  const strandBounds3D = new Float32Array(N * 6);

  // Per-segment temporary bucket assignment so we can pack seg3D contiguously per bucket
  // Bucket sub-slots: 2 per spatial bucket (even = people, odd = non-people focal types)
  const SUB_BUCKETS = NUM_BUCKETS * 2;
  const subCounts = new Uint32Array(SUB_BUCKETS);
  const segSubBucket = new Uint16Array(totalSegments);
  const segStrandIdx = new Uint32Array(totalSegments);

  let gMinX = Infinity, gMinY = Infinity, gMaxX = -Infinity, gMaxY = -Infinity;
  let g3MinX = Infinity, g3MinY = Infinity, g3MinZ = Infinity;
  let g3MaxX = -Infinity, g3MaxY = -Infinity, g3MaxZ = -Infinity;

  // Per-bucket 3D AABB & strand index lists (for fast 3D screen-space picking)
  const bucketBounds3D = new Float32Array(NUM_BUCKETS * 6);
  for (let b = 0; b < NUM_BUCKETS; b++) {
    const o = b * 6;
    bucketBounds3D[o] = Infinity;
    bucketBounds3D[o + 1] = Infinity;
    bucketBounds3D[o + 2] = Infinity;
    bucketBounds3D[o + 3] = -Infinity;
    bucketBounds3D[o + 4] = -Infinity;
    bucketBounds3D[o + 5] = -Infinity;
  }
  const bucketStrandSets = Array.from({ length: NUM_BUCKETS }, () => []);
  const bucketCentroidSum = new Float64Array(NUM_BUCKETS * 3);
  const bucketSegTotals = new Uint32Array(NUM_BUCKETS);

  // Pass 2: evaluate 2D & 3D polylines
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
    const tIdx = strandType[i];
    const isFocal = tIdx !== 0 ? 1 : 0;

    let sMinX = Infinity, sMinY = Infinity, sMaxX = -Infinity, sMaxY = -Infinity;
    let s3MinX = Infinity, s3MinY = Infinity, s3MinZ = Infinity;
    let s3MaxX = -Infinity, s3MaxY = -Infinity, s3MaxZ = -Infinity;
    let lastBucketAdded = -1;

    for (let k = 0; k <= segs; k++) {
      const uVal = k === 0 ? u0 : k === segs ? s.u1 : u0 + (du * k) / segs;
      const c2Off = (pStart + k) * 2;
      const c3Off = (pStart + k) * 3;
      if (hasBraid) {
        const phi = braidA + braidTwist * uVal;
        const localR = braidR * spreadScale(uVal);
        const dr = localR * Math.cos(phi);
        const dz = localR * Math.sin(phi);
        const rFull = R(uVal) + dr;
        pointOnSurfaceInto(uVal, rFull, phase, coords, c2Off, dz);
        pointOnSurface3DInto(uVal, rFull, phase, coords3D, c3Off, dz);
      } else {
        const rFull = R(uVal) + rho;
        pointOnSurfaceInto(uVal, rFull, phase, coords, c2Off);
        pointOnSurface3DInto(uVal, rFull, phase, coords3D, c3Off);
      }

      const x = coords[c2Off];
      const y = coords[c2Off + 1];
      if (x < sMinX) sMinX = x;
      if (x > sMaxX) sMaxX = x;
      if (y < sMinY) sMinY = y;
      if (y > sMaxY) sMaxY = y;

      const x3 = coords3D[c3Off];
      const y3 = coords3D[c3Off + 1];
      const z3 = coords3D[c3Off + 2];
      if (x3 < s3MinX) s3MinX = x3;
      if (x3 > s3MaxX) s3MaxX = x3;
      if (y3 < s3MinY) s3MinY = y3;
      if (y3 > s3MaxY) s3MaxY = y3;
      if (z3 < s3MinZ) s3MinZ = z3;
      if (z3 > s3MaxZ) s3MaxZ = z3;

      if (k > 0) {
        const sOff = segCursor * 4;
        segData[sOff] = coords[c2Off - 2];
        segData[sOff + 1] = coords[c2Off - 1];
        segData[sOff + 2] = x;
        segData[sOff + 3] = y;
        segColorIdx[segCursor] = pIdx;

        const uPrev = k - 1 === 0 ? u0 : u0 + (du * (k - 1)) / segs;
        const b = bucketForU((uPrev + uVal) * 0.5);
        const sub = b * 2 + isFocal;
        subCounts[sub]++;
        segSubBucket[segCursor] = sub;
        segStrandIdx[segCursor] = i;

        const px3 = coords3D[c3Off - 3];
        const py3 = coords3D[c3Off - 2];
        const pz3 = coords3D[c3Off - 1];
        const mx = (px3 + x3) * 0.5;
        const my = (py3 + y3) * 0.5;
        const mz = (pz3 + z3) * 0.5;
        bucketCentroidSum[b * 3] += mx;
        bucketCentroidSum[b * 3 + 1] += my;
        bucketCentroidSum[b * 3 + 2] += mz;
        bucketSegTotals[b]++;

        const bo = b * 6;
        if (px3 < bucketBounds3D[bo]) bucketBounds3D[bo] = px3;
        if (x3 < bucketBounds3D[bo]) bucketBounds3D[bo] = x3;
        if (py3 < bucketBounds3D[bo + 1]) bucketBounds3D[bo + 1] = py3;
        if (y3 < bucketBounds3D[bo + 1]) bucketBounds3D[bo + 1] = y3;
        if (pz3 < bucketBounds3D[bo + 2]) bucketBounds3D[bo + 2] = pz3;
        if (z3 < bucketBounds3D[bo + 2]) bucketBounds3D[bo + 2] = z3;
        if (px3 > bucketBounds3D[bo + 3]) bucketBounds3D[bo + 3] = px3;
        if (x3 > bucketBounds3D[bo + 3]) bucketBounds3D[bo + 3] = x3;
        if (py3 > bucketBounds3D[bo + 4]) bucketBounds3D[bo + 4] = py3;
        if (y3 > bucketBounds3D[bo + 4]) bucketBounds3D[bo + 4] = y3;
        if (pz3 > bucketBounds3D[bo + 5]) bucketBounds3D[bo + 5] = pz3;
        if (z3 > bucketBounds3D[bo + 5]) bucketBounds3D[bo + 5] = z3;

        if (b !== lastBucketAdded) {
          bucketStrandSets[b].push(i);
          lastBucketAdded = b;
        }

        segCursor++;
      }
    }

    const bOff = i * 4;
    strandBounds[bOff] = sMinX;
    strandBounds[bOff + 1] = sMinY;
    strandBounds[bOff + 2] = sMaxX;
    strandBounds[bOff + 3] = sMaxY;

    const b3Off = i * 6;
    strandBounds3D[b3Off] = s3MinX;
    strandBounds3D[b3Off + 1] = s3MinY;
    strandBounds3D[b3Off + 2] = s3MinZ;
    strandBounds3D[b3Off + 3] = s3MaxX;
    strandBounds3D[b3Off + 4] = s3MaxY;
    strandBounds3D[b3Off + 5] = s3MaxZ;

    if (sMinX < gMinX) gMinX = sMinX;
    if (sMaxX > gMaxX) gMaxX = sMaxX;
    if (sMinY < gMinY) gMinY = sMinY;
    if (sMaxY > gMaxY) gMaxY = sMaxY;

    if (s3MinX < g3MinX) g3MinX = s3MinX;
    if (s3MaxX > g3MaxX) g3MaxX = s3MaxX;
    if (s3MinY < g3MinY) g3MinY = s3MinY;
    if (s3MaxY > g3MaxY) g3MaxY = s3MaxY;
    if (s3MinZ < g3MinZ) g3MinZ = s3MinZ;
    if (s3MaxZ > g3MaxZ) g3MaxZ = s3MaxZ;
  }

  if (N === 0) {
    gMinX = 0; gMinY = 0; gMaxX = 1; gMaxY = 1;
    g3MinX = 0; g3MinY = 0; g3MinZ = 0;
    g3MaxX = 1; g3MaxY = 1; g3MaxZ = 1;
  }

  // Pass 2b: pack 3D GPU buffers grouped contiguously by spatial bucket
  // (within each bucket: people first, then focal non-people threads)
  const subOffsets = new Uint32Array(SUB_BUCKETS + 1);
  let acc = 0;
  for (let sub = 0; sub < SUB_BUCKETS; sub++) {
    subOffsets[sub] = acc;
    acc += subCounts[sub];
  }
  subOffsets[SUB_BUCKETS] = acc;

  const seg3D = new Float32Array(totalSegments * 6);
  const segTypeColor = new Uint8Array(totalSegments * 3);
  const segPastelColor = new Uint8Array(totalSegments * 3);
  const segTypeIdx = new Uint8Array(totalSegments);
  const writeCursor = new Uint32Array(subOffsets.subarray(0, SUB_BUCKETS));

  // Precompute RGB lookup tables for every (typeIdx, paletteIdx) pair
  const pastelRgb = new Uint8Array(64 * 3);
  const typeRgb = THREAD_TYPES.map((t) => {
    const arr = new Uint8Array(64 * 3);
    for (let p = 0; p < 64; p++) {
      const [r, g, b] = hexToRgbBytes(typeColorAt(t.id, p, "type"));
      arr[p * 3] = r;
      arr[p * 3 + 1] = g;
      arr[p * 3 + 2] = b;
    }
    return arr;
  });
  for (let p = 0; p < 64; p++) {
    const [r, g, b] = hexToRgbBytes(colorAt(p));
    pastelRgb[p * 3] = r;
    pastelRgb[p * 3 + 1] = g;
    pastelRgb[p * 3 + 2] = b;
  }

  // Walk strands/segments once to copy into bucket-ordered GPU arrays
  let rawSeg = 0;
  for (let i = 0; i < N; i++) {
    const pStart = offsets[i];
    const segs = segCounts[i];
    const pIdx = strandPalette[i] & 63;
    const tIdx = strandType[i];
    const tRgbTable = typeRgb[tIdx] || pastelRgb;
    const tr = tRgbTable[pIdx * 3];
    const tg = tRgbTable[pIdx * 3 + 1];
    const tb = tRgbTable[pIdx * 3 + 2];
    const pr = pastelRgb[pIdx * 3];
    const pg = pastelRgb[pIdx * 3 + 1];
    const pb = pastelRgb[pIdx * 3 + 2];

    for (let k = 0; k < segs; k++) {
      const sub = segSubBucket[rawSeg++];
      const dst = writeCursor[sub]++;
      const d6 = dst * 6;
      const d3 = dst * 3;
      const c0 = (pStart + k) * 3;
      const c1 = (pStart + k + 1) * 3;

      seg3D[d6] = coords3D[c0];
      seg3D[d6 + 1] = coords3D[c0 + 1];
      seg3D[d6 + 2] = coords3D[c0 + 2];
      seg3D[d6 + 3] = coords3D[c1];
      seg3D[d6 + 4] = coords3D[c1 + 1];
      seg3D[d6 + 5] = coords3D[c1 + 2];

      segTypeColor[d3] = tr;
      segTypeColor[d3 + 1] = tg;
      segTypeColor[d3 + 2] = tb;
      segPastelColor[d3] = pr;
      segPastelColor[d3 + 1] = pg;
      segPastelColor[d3 + 2] = pb;
      segTypeIdx[dst] = tIdx;
    }
  }

  const buckets = [];
  for (let b = 0; b < NUM_BUCKETS; b++) {
    const start = subOffsets[b * 2];
    const end = subOffsets[b * 2 + 2];
    const count = end - start;
    if (count === 0) continue;
    const totalInBucket = bucketSegTotals[b] || 1;
    const bo = b * 6;
    buckets.push({
      id: b,
      start,
      count,
      peopleCount: subCounts[b * 2],
      focalCount: subCounts[b * 2 + 1],
      cx: bucketCentroidSum[b * 3] / totalInBucket,
      cy: bucketCentroidSum[b * 3 + 1] / totalInBucket,
      cz: bucketCentroidSum[b * 3 + 2] / totalInBucket,
      minX: bucketBounds3D[bo],
      minY: bucketBounds3D[bo + 1],
      minZ: bucketBounds3D[bo + 2],
      maxX: bucketBounds3D[bo + 3],
      maxY: bucketBounds3D[bo + 4],
      maxZ: bucketBounds3D[bo + 5],
      strands: Int32Array.from(bucketStrandSets[b]),
    });
  }

  // Pass 3: build 64×64 2D CSR spatial grid (legacy pickStrandAtScene & tests)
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

  const cellOffsets = new Uint32Array(numCells + 1);
  let totalEntries = 0;
  for (let c = 0; c < numCells; c++) {
    cellOffsets[c] = totalEntries;
    totalEntries += cellCounts[c];
  }
  cellOffsets[numCells] = totalEntries;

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
    coords3D,
    offsets,
    segData,
    segColorIdx,
    seg3D,
    segTypeColor,
    segPastelColor,
    segTypeIdx,
    strandBounds,
    strandBounds3D,
    strandPalette,
    strandType,
    typeCounts,
    buckets,
    bounds: { minX: gMinX, minY: gMinY, maxX: gMaxX, maxY: gMaxY },
    bounds3D: { minX: g3MinX, minY: g3MinY, minZ: g3MinZ, maxX: g3MaxX, maxY: g3MaxY, maxZ: g3MaxZ },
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
 * Legacy 2D scene-space picking (retained for unit tests & 2D helpers).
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
  if (cy1 >= gridH) cy1 = GRID_H - 1;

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

      for (let k = end - 1; k >= start; k--) {
        const idx = cellStrands[k];
        if (visited) {
          if (visited.has(idx)) continue;
          visited.add(idx);
        }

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
 * Project a 3D AABB's 8 corners through `cam` and test whether screen point (px, py)
 * lies inside the projected screen AABB (padded by hitRadiusPx).
 */
function _aabbOverlapsScreenPoint(minX, minY, minZ, maxX, maxY, maxZ, cam, px, py, pad) {
  let sMinX = Infinity, sMinY = Infinity;
  let sMaxX = -Infinity, sMaxY = -Infinity;
  let anyVisible = false;

  for (let mask = 0; mask < 8; mask++) {
    const x = (mask & 1) ? maxX : minX;
    const y = (mask & 2) ? maxY : minY;
    const z = (mask & 4) ? maxZ : minZ;
    const p = projectPoint3D(x, y, z, cam);
    if (p.visible) anyVisible = true;
    if (p.x < sMinX) sMinX = p.x;
    if (p.x > sMaxX) sMaxX = p.x;
    if (p.y < sMinY) sMinY = p.y;
    if (p.y > sMaxY) sMaxY = p.y;
  }

  if (!anyVisible) return false;
  return (
    px >= sMinX - pad &&
    px <= sMaxX + pad &&
    py >= sMinY - pad &&
    py <= sMaxY + pad
  );
}

/**
 * Depth-aware 3D screen-space strand picking with thread-type bitmask filtering.
 * Culls by the 60 spatial 3D buckets first, then per-strand 3D AABBs, then exact
 * projected screen-space segment distance — front-most / focal strands win ties.
 *
 * @param {ReturnType<typeof buildStrandGeometry>} geom
 * @param {object} cam - 3D camera snapshot from viewport.getCamera()
 * @param {number} px - CSS screen X
 * @param {number} py - CSS screen Y
 * @param {number} [hitRadiusPx=5]
 * @param {number} [visibleTypeMask=ALL_THREAD_TYPES_MASK]
 * @returns {number} strand index 0..strandCount-1, or -1 if none hit
 */
export function pickStrandAtScreen3D(
  geom,
  cam,
  px,
  py,
  hitRadiusPx = 5,
  visibleTypeMask = ALL_THREAD_TYPES_MASK,
) {
  if (!geom || geom.strandCount === 0 || !cam || visibleTypeMask === 0) return -1;

  const { buckets, strandBounds3D, strandType, coords3D, offsets } = geom;
  const r = cam.rot;
  const tx = cam.tx, ty = cam.ty, tz = cam.tz;
  const zoom = cam.zoom;
  const halfW = cam.screenW * 0.5;
  const halfH = cam.screenH * 0.5;
  const persp = cam.perspective;
  const focal = cam.focalDist;
  const zNear = focal * 0.08;
  const maxDistSq = hitRadiusPx * hitRadiusPx;
  const focalHitSq = (hitRadiusPx + 2.5) * (hitRadiusPx + 2.5);

  let bestIdx = -1;
  let bestScore = -Infinity;
  const visited = new Set();

  for (let bi = 0; bi < buckets.length; bi++) {
    const b = buckets[bi];
    if (
      !_aabbOverlapsScreenPoint(
        b.minX, b.minY, b.minZ,
        b.maxX, b.maxY, b.maxZ,
        cam, px, py, hitRadiusPx + 4,
      )
    ) {
      continue;
    }

    const list = b.strands;
    for (let k = 0; k < list.length; k++) {
      const idx = list[k];
      const tBit = 1 << strandType[idx];
      if ((visibleTypeMask & tBit) === 0) continue;
      if (visited.has(idx)) continue;
      visited.add(idx);

      const isFocal = strandType[idx] !== 0;
      const pad = isFocal ? hitRadiusPx + 2.5 : hitRadiusPx;
      const bo = idx * 6;
      if (
        !_aabbOverlapsScreenPoint(
          strandBounds3D[bo], strandBounds3D[bo + 1], strandBounds3D[bo + 2],
          strandBounds3D[bo + 3], strandBounds3D[bo + 4], strandBounds3D[bo + 5],
          cam, px, py, pad,
        )
      ) {
        continue;
      }

      const pStart = offsets[idx];
      const pEnd = offsets[idx + 1];
      let prevX = 0, prevY = 0, prevZ = 0, prevVis = false;
      const limitSq = isFocal ? focalHitSq : maxDistSq;

      for (let p = pStart; p < pEnd; p++) {
        const o3 = p * 3;
        const dx = coords3D[o3] - tx;
        const dy = coords3D[o3 + 1] - ty;
        const dz = coords3D[o3 + 2] - tz;

        const vx = r[0] * dx + r[1] * dy + r[2] * dz;
        const vy = r[3] * dx + r[4] * dy + r[5] * dz;
        const vz = r[6] * dx + r[7] * dy + r[8] * dz;

        let s = zoom;
        let vis = true;
        if (persp) {
          const zCam = focal - vz;
          if (zCam <= zNear) {
            vis = false;
          } else {
            s = zoom * (focal / zCam);
          }
        }
        const sx = vx * s + halfW;
        const sy = vy * s + halfH;

        if (p > pStart && vis && prevVis) {
          const dSq = distSqToSegment(px, py, prevX, prevY, sx, sy);
          if (dSq <= limitSq) {
            // Higher score wins: closer to camera (+vz), closer to cursor (-dSq), and slight priority for focal non-people threads
            const segZ = (prevZ + vz) * 0.5;
            const depthScore = segZ / (cam.sceneRadius || 1000);
            const distPenalty = Math.sqrt(dSq) / hitRadiusPx;
            const score = depthScore * 2.0 - distPenalty * 1.4 + (isFocal ? 0.65 : 0);
            if (score > bestScore) {
              bestScore = score;
              bestIdx = idx;
            }
          }
        }

        prevX = sx;
        prevY = sy;
        prevZ = vz;
        prevVis = vis;
      }
    }
  }

  return bestIdx;
}

/**
 * Trace a single strand polyline in 2D scene coords (legacy helper).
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

/**
 * Trace a single 3D strand polyline projected directly into screen CSS coordinates.
 *
 * @param {ReturnType<typeof buildStrandGeometry>} geom
 * @param {number} idx
 * @param {object} cam - 3D camera snapshot
 * @param {CanvasRenderingContext2D} ctx
 */
export function traceStrand3DToScreen(geom, idx, cam, ctx) {
  const pStart = geom.offsets[idx];
  const pEnd = geom.offsets[idx + 1];
  if (pEnd <= pStart) return;

  const coords3D = geom.coords3D;
  let penDown = false;
  for (let p = pStart; p < pEnd; p++) {
    const o3 = p * 3;
    const pt = projectPoint3D(coords3D[o3], coords3D[o3 + 1], coords3D[o3 + 2], cam);
    if (!pt.visible) {
      penDown = false;
      continue;
    }
    if (!penDown) {
      ctx.moveTo(pt.x, pt.y);
      penDown = true;
    } else {
      ctx.lineTo(pt.x, pt.y);
    }
  }
}
