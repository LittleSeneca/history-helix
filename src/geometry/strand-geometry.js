// Flat typed-array 2D & 3D strand geometry + organic filament noise + prominence tiers
// + 60 depth-sortable spatial 3D buckets.
// Pure JS (no DOM/Canvas/WebGL) — testable directly in Node/Vitest.

import {
  R,
  THETA,
  pointOnSurfaceInto,
  pointOnSurface3DInto,
  noisyPointOnSurface3DInto,
  spreadScale,
} from "./helix.js";
import { strandCurlAt, turbulenceAt } from "./noise.js";
import { computeProminence, strandVisualWeight } from "./prominence.js";
import { projectPoint3D } from "./camera3d.js";
import {
  TURNS,
  THREAD_TYPES,
  ALL_THREAD_TYPES_MASK,
  ALL_PEOPLE_CAT_MASK,
  ALL_SUBCAT_MASKS,
  SPREAD,
} from "../config.js";
import { colorIndex, colorAt, typeColorAt, hexToRgbBytes } from "../render/palette.js";

const GRID_W = 64;
const GRID_H = 64;
const MAX_ARC_STEP_RAD = 0.11;
const LONG_SPAN_ARC_STEP_RAD = 0.16;
const MIN_SEGMENTS = 2;
const MIN_MINOR_PEOPLE_SEGMENTS = 3;
const MIN_BRAID_SEGMENTS = 4; // ensures smooth organic filament curl on short spans
const MAX_MINOR_PEOPLE_SEGMENTS = 6;
const MAX_SEGMENTS = 12;
const MAX_PROM_PEOPLE_SEGMENTS = 18;
const MAX_LONG_SEGMENTS = 360;
const BRAID_TWIST = 2 * Math.PI * 3.5;

const QUADRANTS_PER_TURN = 4;
const NUM_BUCKETS = TURNS * QUADRANTS_PER_TURN; // 60 spatial buckets
const SUB_LAYERS_PER_BUCKET = 3; // 0=minor background, 1=notable/major, 2=titans & cataclysms

/**
 * Compute adaptive segment count for a strand spanning [u0, u1].
 */
export function adaptiveSegmentCount(u0, u1, maxSegments = MAX_SEGMENTS, minSegments = MIN_SEGMENTS) {
  const dTheta = THETA * Math.abs(u1 - u0);
  if (dTheta <= 1e-6) return 1;
  const stepRad = maxSegments > MAX_PROM_PEOPLE_SEGMENTS && dTheta > 2.0
    ? LONG_SPAN_ARC_STEP_RAD
    : MAX_ARC_STEP_RAD;
  const n = Math.ceil(dTheta / stepRad);
  if (n < minSegments) return minSegments;
  if (n > maxSegments) return maxSegments;
  return n;
}

function bucketForU(uMid) {
  const uc = uMid < 0 ? 0 : uMid >= 1 ? 0.999999 : uMid;
  const raw = Math.floor(uc * NUM_BUCKETS);
  return raw < 0 ? 0 : raw >= NUM_BUCKETS ? NUM_BUCKETS - 1 : raw;
}

/**
 * Build flat typed-array 2D + organic 3D geometry, prominence style buffers,
 * depth-sortable 3D buckets, and legacy 2D CSR spatial grid.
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
  const strandPeopleCat = new Uint16Array(N);
  const strandProminence = new Float32Array(N);
  const strandWidth = new Float32Array(N);
  const strandAlpha = new Float32Array(N);
  const strandTier = new Uint8Array(N);
  const typeCounts = new Uint32Array(THREAD_TYPES.length);

  // Pass 1: per-strand segment counts & prominence styling
  let totalPoints = 0;
  let totalSegments = 0;
  for (let i = 0; i < N; i++) {
    const s = strands[i];
    const typeIdx = s.typeIdx ?? 0;
    const typeId = s.type || (THREAD_TYPES[typeIdx]?.id ?? "people");
    const hasBraid = s.braidRadius != null && s.braidAngle != null;

    const prom = s.prominence != null
      ? s.prominence
      : computeProminence(s.sitelinks ?? s.entity?.sitelinks ?? s.person?.sitelinks ?? 25, typeId);
    const visual = s.widthScale != null && s.alphaScale != null && s.tier != null
      ? { widthScale: s.widthScale, alphaScale: s.alphaScale, tier: s.tier }
      : strandVisualWeight(prom, typeId);

    strandProminence[i] = prom;
    strandWidth[i] = visual.widthScale;
    strandAlpha[i] = visual.alphaScale;
    strandTier[i] = visual.tier;

    const maxSegs = typeIdx === 0
      ? (prom >= 0.45 ? MAX_PROM_PEOPLE_SEGMENTS : (hasBraid && prom < 0.18) ? MAX_MINOR_PEOPLE_SEGMENTS : MAX_SEGMENTS)
      : MAX_LONG_SEGMENTS;
    const minSegs = hasBraid
      ? (typeIdx === 0 && prom < 0.18 ? MIN_MINOR_PEOPLE_SEGMENTS : MIN_BRAID_SEGMENTS)
      : MIN_SEGMENTS;
    const segs = adaptiveSegmentCount(s.u0, s.u1, maxSegs, minSegs);

    segCounts[i] = segs;
    offsets[i] = totalPoints;
    totalPoints += segs + 1;
    totalSegments += segs;

    const pIdx = s._paletteIdx ?? colorIndex(s.entity || s.person || null);
    s._paletteIdx = pIdx;
    strandPalette[i] = pIdx;
    strandType[i] = typeIdx;
    const defaultSubMask = ALL_SUBCAT_MASKS[typeIdx] ?? ALL_PEOPLE_CAT_MASK;
    strandPeopleCat[i] =
      s.subCatMask ??
      s.peopleCatMask ??
      s.entity?.subcats ??
      s.entity?.cats ??
      s.person?.cats ??
      defaultSubMask;
    if (typeIdx < typeCounts.length) typeCounts[typeIdx]++;
  }
  offsets[N] = totalPoints;

  const coords = new Float32Array(totalPoints * 2);
  const coords3D = new Float32Array(totalPoints * 3);
  const segData = new Float32Array(totalSegments * 4);
  const segColorIdx = new Uint8Array(totalSegments);
  const strandBounds = new Float32Array(N * 4);
  const strandBounds3D = new Float32Array(N * 6);
  const strandSpheres = new Float32Array(N * 4); // [cx, cy, cz, radius] for O(1) zero-alloc picking culling

  // 3 prominence draw layers per spatial bucket:
  //   layer 0 = minor background filaments
  //   layer 1 = notable & major threads
  //   layer 2 = titans & cataclysms (always rendered vividly over background mist in each turn)
  const SUB_BUCKETS = NUM_BUCKETS * SUB_LAYERS_PER_BUCKET;
  const subCounts = new Uint32Array(SUB_BUCKETS);
  const segSubBucket = new Uint16Array(totalSegments);

  let gMinX = Infinity, gMinY = Infinity, gMaxX = -Infinity, gMaxY = -Infinity;
  let g3MinX = Infinity, g3MinY = Infinity, g3MinZ = Infinity;
  let g3MaxX = -Infinity, g3MaxY = -Infinity, g3MaxZ = -Infinity;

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

  // Pass 2: evaluate 2D & organically noisy 3D polylines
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
    const radialFrac = s.radialFrac ?? (hasBraid ? Math.min(1, braidR / SPREAD) : 0.3);
    const seedA = s.noiseSeedA ?? ((i * 1.6180339) % 1000);
    const seedB = s.noiseSeedB ?? ((i * 2.7182818 + 47) % 1000);
    const wispScale = s.wispScale ?? 1.0;

    const segs = segCounts[i];
    const pStart = offsets[i];
    const pIdx = strandPalette[i];
    const prom = strandProminence[i];
    const tier = strandTier[i];
    const subLayer = tier >= 3 ? 2 : tier >= 1 ? 1 : 0;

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
        const sc = spreadScale(uVal);
        const localR = braidR * sc * wispScale;
        const drBase = localR * Math.cos(phi);
        const dzBase = localR * Math.sin(phi);
        const turb = turbulenceAt(uVal);
        const curl = strandCurlAt(
          uVal,
          seedA,
          seedB,
          SPREAD * sc,
          radialFrac,
          prom,
          turb,
          wispScale,
        );
        pointOnSurfaceInto(uVal, R(uVal) + drBase, phase, coords, c2Off, dzBase);
        noisyPointOnSurface3DInto(
          uVal,
          drBase + curl.dr,
          phase + curl.dPhase,
          coords3D,
          c3Off,
          dzBase + curl.dz,
        );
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
        const sub = b * SUB_LAYERS_PER_BUCKET + subLayer;
        subCounts[sub]++;
        segSubBucket[segCursor] = sub;

        const px3 = coords3D[c3Off - 3];
        const py3 = coords3D[c3Off - 2];
        const pz3 = coords3D[c3Off - 1];
        bucketCentroidSum[b * 3] += (px3 + x3) * 0.5;
        bucketCentroidSum[b * 3 + 1] += (py3 + y3) * 0.5;
        bucketCentroidSum[b * 3 + 2] += (pz3 + z3) * 0.5;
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

    const spOff = i * 4;
    const scx = (s3MinX + s3MaxX) * 0.5;
    const scy = (s3MinY + s3MaxY) * 0.5;
    const scz = (s3MinZ + s3MaxZ) * 0.5;
    const shx = s3MaxX - scx;
    const shy = s3MaxY - scy;
    const shz = s3MaxZ - scz;
    strandSpheres[spOff] = scx;
    strandSpheres[spOff + 1] = scy;
    strandSpheres[spOff + 2] = scz;
    strandSpheres[spOff + 3] = Math.hypot(shx, shy, shz);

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

  // Pass 2b: pack 3D GPU buffers grouped contiguously by spatial bucket & prominence layer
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
  const segPeopleCat = new Uint16Array(totalSegments);
  const segStyle = new Float32Array(totalSegments * 3); // [widthScale, alphaScale, prominence]
  const writeCursor = new Uint32Array(subOffsets.subarray(0, SUB_BUCKETS));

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

  let rawSeg = 0;
  for (let i = 0; i < N; i++) {
    const pStart = offsets[i];
    const segs = segCounts[i];
    const pIdx = strandPalette[i] & 63;
    const tIdx = strandType[i];
    const pCatMask = strandPeopleCat[i];
    const tRgbTable = typeRgb[tIdx] || pastelRgb;
    const tr = tRgbTable[pIdx * 3];
    const tg = tRgbTable[pIdx * 3 + 1];
    const tb = tRgbTable[pIdx * 3 + 2];
    const pr = pastelRgb[pIdx * 3];
    const pg = pastelRgb[pIdx * 3 + 1];
    const pb = pastelRgb[pIdx * 3 + 2];
    const wScale = strandWidth[i];
    const aScale = strandAlpha[i];
    const prom = strandProminence[i];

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
      segPeopleCat[dst] = pCatMask;

      segStyle[d3] = wScale;
      segStyle[d3 + 1] = aScale;
      segStyle[d3 + 2] = prom;
    }
  }

  const buckets = [];
  for (let b = 0; b < NUM_BUCKETS; b++) {
    const start = subOffsets[b * SUB_LAYERS_PER_BUCKET];
    const end = subOffsets[(b + 1) * SUB_LAYERS_PER_BUCKET];
    const count = end - start;
    if (count === 0) continue;
    const totalInBucket = bucketSegTotals[b] || 1;
    const bo = b * 6;
    buckets.push({
      id: b,
      start,
      count,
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

  // Pass 3: legacy 64×64 2D CSR spatial grid (tests/fallback)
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
    segPeopleCat,
    segSubCat: segPeopleCat,
    segStyle,
    strandBounds,
    strandBounds3D,
    strandSpheres,
    strandPalette,
    strandType,
    strandPeopleCat,
    strandSubCat: strandPeopleCat,
    strandProminence,
    strandWidth,
    strandAlpha,
    strandTier,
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

// Reusable per-strand visit stamp (zero GC across 150k+ strands during pointer hover/click)
let _pickVisitStamp = new Uint32Array(0);
let _pickVisitToken = 0;

/**
 * Depth- & prominence-aware 3D screen-space strand picking with thread-type filtering.
 */
export function pickStrandAtScreen3D(
  geom,
  cam,
  px,
  py,
  hitRadiusPx = 5,
  visibleTypeMask = ALL_THREAD_TYPES_MASK,
  visibleSubCatMasks = ALL_SUBCAT_MASKS,
) {
  if (!geom || geom.strandCount === 0 || !cam || visibleTypeMask === 0) return -1;

  const isMaskArray = Array.isArray(visibleSubCatMasks) || ArrayBuffer.isView(visibleSubCatMasks);
  const {
    buckets,
    strandBounds3D,
    strandSpheres,
    strandType,
    strandPeopleCat,
    strandProminence,
    strandWidth,
    coords3D,
    offsets,
  } = geom;
  const r = cam.rot;
  const r0 = r[0], r1 = r[1], r2 = r[2];
  const r3 = r[3], r4 = r[4], r5 = r[5];
  const r6 = r[6], r7 = r[7], r8 = r[8];
  const tx = cam.tx, ty = cam.ty, tz = cam.tz;
  const zoom = cam.zoom;
  const halfW = cam.screenW * 0.5;
  const halfH = cam.screenH * 0.5;
  const persp = cam.perspective;
  const focal = cam.focalDist;
  const zNear = focal * 0.08;
  const invSceneRadius = 1 / (cam.sceneRadius || 1000);

  if (_pickVisitStamp.length < geom.strandCount) {
    _pickVisitStamp = new Uint32Array(geom.strandCount);
    _pickVisitToken = 0;
  }
  _pickVisitToken = (_pickVisitToken + 1) >>> 0;
  if (_pickVisitToken === 0) {
    _pickVisitStamp.fill(0);
    _pickVisitToken = 1;
  }
  const visitToken = _pickVisitToken;

  let bestIdx = -1;
  let bestScore = -Infinity;

  for (let bi = 0; bi < buckets.length; bi++) {
    const b = buckets[bi];
    if (
      !_aabbOverlapsScreenPoint(
        b.minX, b.minY, b.minZ,
        b.maxX, b.maxY, b.maxZ,
        cam, px, py, hitRadiusPx + 10,
      )
    ) {
      continue;
    }

    const list = b.strands;
    for (let k = 0; k < list.length; k++) {
      const idx = list[k];
      const tIdx = strandType[idx];
      if ((visibleTypeMask & (1 << tIdx)) === 0) continue;
      if (strandPeopleCat) {
        const subMask = isMaskArray
          ? visibleSubCatMasks[tIdx]
          : (tIdx === 0 ? visibleSubCatMasks : 0xffff);
        if ((strandPeopleCat[idx] & subMask) === 0) continue;
      }
      if (_pickVisitStamp[idx] === visitToken) continue;
      _pickVisitStamp[idx] = visitToken;

      const isFocal = strandType[idx] !== 0;
      const prom = strandProminence ? strandProminence[idx] : 0;
      const extraPad = strandWidth ? Math.min(6, strandWidth[idx] * 0.65) : 0;
      const pad = hitRadiusPx + extraPad + (isFocal ? 1.5 : 0);

      // Fast zero-allocation conservative 3D bounding-sphere screen rejection (~20× faster at 150k+ strands)
      if (strandSpheres) {
        const sp = idx * 4;
        const cdx = strandSpheres[sp] - tx;
        const cdy = strandSpheres[sp + 1] - ty;
        const cdz = strandSpheres[sp + 2] - tz;
        const sr = strandSpheres[sp + 3];

        const cvx = r0 * cdx + r1 * cdy + r2 * cdz;
        const cvy = r3 * cdx + r4 * cdy + r5 * cdz;
        const cvz = r6 * cdx + r7 * cdy + r8 * cdz;

        if (persp) {
          const zCamFar = focal - (cvz - sr);
          if (zCamFar <= zNear) continue;
          const zCamNear = focal - (cvz + sr);
          if (zCamNear > zNear) {
            const sMax = zoom * (focal / zCamNear);
            const sMin = zoom * (focal / zCamFar);
            const minVx = cvx - sr;
            const maxVx = cvx + sr;
            const minSx = (minVx < 0 ? minVx * sMax : minVx * sMin) + halfW;
            const maxSx = (maxVx > 0 ? maxVx * sMax : maxVx * sMin) + halfW;
            if (px < minSx - pad || px > maxSx + pad) continue;
            const minVy = cvy - sr;
            const maxVy = cvy + sr;
            const minSy = (minVy < 0 ? minVy * sMax : minVy * sMin) + halfH;
            const maxSy = (maxVy > 0 ? maxVy * sMax : maxVy * sMin) + halfH;
            if (py < minSy - pad || py > maxSy + pad) continue;
          }
        } else {
          const sx = cvx * zoom + halfW;
          const sy = cvy * zoom + halfH;
          const rPx = sr * zoom + pad;
          if (px < sx - rPx || px > sx + rPx || py < sy - rPx || py > sy + rPx) continue;
        }
      } else {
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
      }

      const pStart = offsets[idx];
      const pEnd = offsets[idx + 1];
      let prevX = 0, prevY = 0, prevZ = 0, prevVis = false;
      const limitSq = pad * pad;

      for (let p = pStart; p < pEnd; p++) {
        const o3 = p * 3;
        const dx = coords3D[o3] - tx;
        const dy = coords3D[o3 + 1] - ty;
        const dz = coords3D[o3 + 2] - tz;

        const vx = r0 * dx + r1 * dy + r2 * dz;
        const vy = r3 * dx + r4 * dy + r5 * dz;
        const vz = r6 * dx + r7 * dy + r8 * dz;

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
            const segZ = (prevZ + vz) * 0.5;
            const depthScore = segZ * invSceneRadius;
            const distPenalty = Math.sqrt(dSq) / Math.max(1, pad);
            // Prominent & front-most strands win hover/click ties cleanly over faint background filaments
            const score = depthScore * 1.8 - distPenalty * 1.3 + prom * 1.45 + (isFocal ? 0.45 : 0);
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

export function sampleStrand3DAtU(geom, strands, strandIndex, uVal) {
  if (!geom || !strands || strandIndex < 0 || strandIndex >= geom.strandCount) return null;
  const s = strands[strandIndex];
  if (!s) return null;

  const pStart = geom.offsets[strandIndex];
  const pEnd = geom.offsets[strandIndex + 1];
  const segs = pEnd - pStart - 1;
  const coords3D = geom.coords3D;
  if (!coords3D || pEnd <= pStart) return null;
  if (segs <= 0) {
    const o = pStart * 3;
    return { x: coords3D[o], y: coords3D[o + 1], z: coords3D[o + 2] };
  }

  const du = s.u1 - s.u0;
  const frac = du > 1e-9 ? Math.max(0, Math.min(1, (uVal - s.u0) / du)) : 0.5;
  const f = frac * segs;
  const k0 = Math.min(segs - 1, Math.floor(f));
  const alpha = f - k0;

  const o0 = (pStart + k0) * 3;
  const o1 = (pStart + k0 + 1) * 3;
  return {
    x: coords3D[o0] + (coords3D[o1] - coords3D[o0]) * alpha,
    y: coords3D[o0 + 1] + (coords3D[o1 + 1] - coords3D[o0 + 1]) * alpha,
    z: coords3D[o0 + 2] + (coords3D[o1 + 2] - coords3D[o0 + 2]) * alpha,
  };
}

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
