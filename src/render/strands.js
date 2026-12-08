// 3D Strand rendering — WebGL2 instanced 3D renderer + prominence-tiered 3D Canvas 2D fallback
// + offscreen bitmap cache + hover highlight.

import { noisyProject3D, noisyPointOnSurface3D, u as toU } from "../geometry/helix.js";
import { projectPoint3D } from "../geometry/camera3d.js";
import { THREAD_TYPES, ALL_THREAD_TYPES_MASK, ALL_PEOPLE_CAT_MASK, ALL_SUBCAT_MASKS } from "../config.js";
import { strandPath } from "../geometry/coil.js";
import { buildStrandGeometry, traceStrand3DToScreen } from "../geometry/strand-geometry.js";
import { colorIndex, colorAt, typeColorAt, PALETTE_SIZE } from "./palette.js";
import { createWebGLStrandRenderer } from "./webgl-strands.js";
import { getCamera } from "../interaction/viewport.js";

const SPINE_SAMPLES = 720;
const RING_SEGMENTS = 48;
const GUIDE_RING_YEARS = [-2000, -1000, -500, 1, 500, 1000, 1500, 1800, 1900, 1950, 2000, 2026];
const STRAND_ALPHA = 0.90;
const DIM_ALPHA_RATIO = 0.16 / STRAND_ALPHA;
const MAX_CACHE_DIM = 3200;
const DEPTH_BANDS_2D = 4;

// 4 prominence rendering tiers inside each 2D depth band (matches prominence.js tiers)
const TIER_STYLES = [
  { widthMult: 0.54, alpha: 0.36, halo: false }, // tier 0: minor atmospheric background
  { widthMult: 1.12, alpha: 0.64, halo: false }, // tier 1: notable
  { widthMult: 2.15, alpha: 0.86, halo: false }, // tier 2: major (e.g. Thoreau, regional wars)
  { widthMult: 4.35, alpha: 0.98, halo: true  }, // tier 3: titans & cataclysms (Darwin, Alexander, Black Death, WWII)
];

// ── Cached organic 3D spine & latitude guide rings ──────────

let _spinePoints3D = null;
let _guideRings3D = null;

export function invalidateStaticPaths() {
  _spinePoints3D = null;
  _guideRings3D = null;
}

function _ensureSpinePoints3D() {
  if (_spinePoints3D) return _spinePoints3D;
  const pts = new Float32Array((SPINE_SAMPLES + 1) * 3);
  for (let i = 0; i <= SPINE_SAMPLES; i++) {
    const p = noisyProject3D(i / SPINE_SAMPLES);
    pts[i * 3] = p.x;
    pts[i * 3 + 1] = p.y;
    pts[i * 3 + 2] = p.z;
  }
  _spinePoints3D = pts;
  return pts;
}

function _ensureGuideRings3D() {
  if (_guideRings3D) return _guideRings3D;
  const rings = [];
  for (const year of GUIDE_RING_YEARS) {
    const up = toU(year);
    if (up < 0 || up > 1) continue;
    const pts = new Float32Array((RING_SEGMENTS + 1) * 3);
    for (let k = 0; k <= RING_SEGMENTS; k++) {
      const phi = (k / RING_SEGMENTS) * 2 * Math.PI;
      const p = noisyPointOnSurface3D(up, 0, phi);
      pts[k * 3] = p.x;
      pts[k * 3 + 1] = p.y;
      pts[k * 3 + 2] = p.z;
    }
    rings.push(pts);
  }
  _guideRings3D = rings;
  return rings;
}

// ── 3D Spine & Funnel Latitude Guide Rings ──────────────────

export function drawSpine(ctx, cam = getCamera()) {
  const pts = _ensureSpinePoints3D();
  const dpr = window.devicePixelRatio || 1;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.strokeStyle = "rgba(90,125,154,0.20)";
  ctx.lineWidth = 0.85;
  ctx.beginPath();

  let penDown = false;
  for (let i = 0; i <= SPINE_SAMPLES; i++) {
    const o = i * 3;
    const sp = projectPoint3D(pts[o], pts[o + 1], pts[o + 2], cam);
    if (!sp.visible) {
      penDown = false;
      continue;
    }
    if (!penDown) {
      ctx.moveTo(sp.x, sp.y);
      penDown = true;
    } else {
      ctx.lineTo(sp.x, sp.y);
    }
  }
  ctx.stroke();
  ctx.restore();
}

export function drawPopulationEnvelope(ctx, cam = getCamera()) {
  const rings = _ensureGuideRings3D();
  const dpr = window.devicePixelRatio || 1;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.strokeStyle = "rgba(90,125,154,0.12)";
  ctx.lineWidth = 0.7;
  ctx.beginPath();

  for (let r = 0; r < rings.length; r++) {
    const pts = rings[r];
    let penDown = false;
    for (let k = 0; k <= RING_SEGMENTS; k++) {
      const o = k * 3;
      const sp = projectPoint3D(pts[o], pts[o + 1], pts[o + 2], cam);
      if (!sp.visible) {
        penDown = false;
        continue;
      }
      if (!penDown) {
        ctx.moveTo(sp.x, sp.y);
        penDown = true;
      } else {
        ctx.lineTo(sp.x, sp.y);
      }
    }
  }

  ctx.stroke();
  ctx.restore();
}

// ── Offscreen strands renderer & cache state ────────────────

let _geometry = null;
let _webgl = null;

/** @type {HTMLCanvasElement|null} */
let _cacheCanvas = null;
/** @type {CanvasRenderingContext2D|null} */
let _cacheCtx = null;
/** @type {object|null} */
let _cacheMeta = null;

let _projX = null;
let _projY = null;
let _projZ = null;
let _projVis = null;

let _onCrispRefresh = null;

export function onStrandsCacheRefreshed(cb) {
  _onCrispRefresh = cb;
}

export function initStrandRenderer(geometry) {
  _geometry = geometry;
  _cacheMeta = null;
  _projX = null;
  _projY = null;
  _projZ = null;
  _projVis = null;

  if (_webgl) {
    if (_webgl.isAvailable()) {
      _webgl.upload(geometry);
    } else {
      _webgl = createWebGLStrandRenderer(geometry);
    }
  } else {
    _webgl = createWebGLStrandRenderer(geometry);
  }

  return {
    size: PALETTE_SIZE,
    backend: _webgl && _webgl.isAvailable() ? "webgl2" : "canvas2d",
    geometry,
  };
}

export function buildStrandBatches(strands) {
  const geom = _geometry && _geometry.strandCount === strands.length
    ? _geometry
    : buildStrandGeometry(strands);
  const batches = new Map();
  const { strandPalette, offsets, coords } = geom;
  for (let i = 0; i < geom.strandCount; i++) {
    const idx = strandPalette[i];
    let batch = batches.get(idx);
    if (!batch) {
      batch = new Path2D();
      batches.set(idx, batch);
    }
    const pStart = offsets[i];
    const pEnd = offsets[i + 1];
    if (pEnd <= pStart) continue;
    batch.moveTo(coords[pStart * 2], coords[pStart * 2 + 1]);
    for (let p = pStart + 1; p < pEnd; p++) {
      batch.lineTo(coords[p * 2], coords[p * 2 + 1]);
    }
  }
  return batches;
}

// ── Prominence-tiered 3D Canvas 2D fallback rasterizer ──────

function _resolveBatchColor(batchKey, colorMode) {
  if (colorMode === "pastel" || batchKey < 64) {
    return colorAt(batchKey & 63);
  }
  const tIdx = Math.floor((batchKey - 64) / 16);
  const shadeIdx = (batchKey - 64) % 16;
  const typeMeta = THREAD_TYPES[tIdx];
  return typeColorAt(typeMeta ? typeMeta.id : "people", shadeIdx, "type");
}

function _strokeStrandList(targetCtx, strandIndices, offsets) {
  targetCtx.beginPath();
  for (let k = 0; k < strandIndices.length; k++) {
    const idx = strandIndices[k];
    const pStart = offsets[idx];
    const pEnd = offsets[idx + 1];
    let penDown = false;
    for (let p = pStart; p < pEnd; p++) {
      if (_projVis[p] === 0) {
        penDown = false;
        continue;
      }
      if (!penDown) {
        targetCtx.moveTo(_projX[p], _projY[p]);
        penDown = true;
      } else {
        targetCtx.lineTo(_projX[p], _projY[p]);
      }
    }
  }
  targetCtx.stroke();
}

function _renderCanvas2D3D(
  targetCtx,
  widthPx,
  heightPx,
  cam,
  dpr,
  visibleTypeMask,
  colorMode,
  visibleSubCatMasks = ALL_SUBCAT_MASKS,
) {
  const geom = _geometry;
  const N = geom.strandCount;
  if (N === 0 || visibleTypeMask === 0) return;

  const { coords3D, offsets, strandPalette, strandType, strandPeopleCat, strandTier, strandWidth } = geom;
  const totalPts = coords3D.length / 3;

  if (!_projX || _projX.length < totalPts) {
    _projX = new Float32Array(totalPts);
    _projY = new Float32Array(totalPts);
    _projZ = new Float32Array(totalPts);
    _projVis = new Uint8Array(totalPts);
  }

  const r = cam.rot;
  const r0 = r[0], r1 = r[1], r2 = r[2];
  const r3 = r[3], r4 = r[4], r5 = r[5];
  const r6 = r[6], r7 = r[7], r8 = r[8];
  const tx = cam.tx, ty = cam.ty, tz = cam.tz;
  const scalePx = cam.zoom * dpr;
  const halfW = widthPx * 0.5;
  const halfH = heightPx * 0.5;
  const persp = cam.perspective;
  const focal = cam.focalDist;
  const zNear = focal * 0.08;
  const invRadius = 1 / Math.max(1, cam.sceneRadius || 2000);

  // [depthBand][tier] → Map<batchKey, number[]>
  const bands = Array.from({ length: DEPTH_BANDS_2D }, () => [
    new Map(), // tier 0: minor
    new Map(), // tier 1: notable
    new Map(), // tier 2: major
    new Map(), // tier 3: titan / cataclysm
  ]);

  const margin = 16 * dpr;
  const zoomRatio = cam.zoom / Math.max(1e-6, cam.baseScale || 1);
  // Software Canvas 2D fallback only (hardware WebGL2 draws 100% of 150k+ strands at 60fps):
  // at zoomed-out overview with >45k unfiltered strands, sample tier-0 background mist deterministically
  // to stay < 25 ms/frame; draw 100% of strands once zoomed past 2.2× OR when filtering a people category.
  const isAllPeopleCats = visibleSubCatMasks[0] === ALL_PEOPLE_CAT_MASK;
  const tier0Stride = isAllPeopleCats && N > 45_000 && zoomRatio < 2.2 ? Math.max(1, Math.ceil(N / 38_000)) : 1;

  for (let i = 0; i < N; i++) {
    const tIdx = strandType[i];
    if ((visibleTypeMask & (1 << tIdx)) === 0) continue;
    if (strandPeopleCat && (strandPeopleCat[i] & visibleSubCatMasks[tIdx]) === 0) continue;
    const tier = strandTier ? strandTier[i] : 0;
    if (tier0Stride > 1 && tIdx === 0 && tier === 0 && (i % tier0Stride) !== 0) continue;

    const pStart = offsets[i];
    const pEnd = offsets[i + 1];
    if (pEnd <= pStart + 1) continue;

    let minSx = Infinity, maxSx = -Infinity;
    let minSy = Infinity, maxSy = -Infinity;
    let zSum = 0;
    let visCount = 0;

    for (let p = pStart; p < pEnd; p++) {
      const o3 = p * 3;
      const dx = coords3D[o3] - tx;
      const dy = coords3D[o3 + 1] - ty;
      const dz = coords3D[o3 + 2] - tz;

      const vx = r0 * dx + r1 * dy + r2 * dz;
      const vy = r3 * dx + r4 * dy + r5 * dz;
      const vz = r6 * dx + r7 * dy + r8 * dz;

      let s = scalePx;
      if (persp) {
        const zCam = focal - vz;
        if (zCam <= zNear) {
          _projVis[p] = 0;
          continue;
        }
        s = scalePx * (focal / zCam);
      }

      const sx = vx * s + halfW;
      const sy = vy * s + halfH;
      _projX[p] = sx;
      _projY[p] = sy;
      _projZ[p] = vz;
      _projVis[p] = 1;
      zSum += vz;
      visCount++;

      if (sx < minSx) minSx = sx;
      if (sx > maxSx) maxSx = sx;
      if (sy < minSy) minSy = sy;
      if (sy > maxSy) maxSy = sy;
    }

    const bboxOnScreen =
      maxSx >= -margin &&
      minSx <= widthPx + margin &&
      maxSy >= -margin &&
      minSy <= heightPx + margin;
    if (!bboxOnScreen || visCount < 2) continue;

    const zNorm = Math.max(-1, Math.min(1, (zSum / visCount) * invRadius));
    let band = Math.floor(((zNorm + 1) * 0.5) * DEPTH_BANDS_2D);
    if (band < 0) band = 0;
    else if (band >= DEPTH_BANDS_2D) band = DEPTH_BANDS_2D - 1;

    const pIdx = strandPalette[i];

    let batchKey;
    if (colorMode === "pastel") {
      batchKey = (pIdx >> 2) * 4; // 0..60 (16 pastel wheel groups)
    } else {
      batchKey = 64 + tIdx * 16 + (pIdx & 15); // 16 tonal shades per thread type (including people!)
    }

    const bucketMap = bands[band][tier];
    let list = bucketMap.get(batchKey);
    if (!list) {
      list = [];
      bucketMap.set(batchKey, list);
    }
    list.push(i);
  }

  const deepZoomBoost = 0.55 * Math.min(1, Math.log2(Math.max(1, zoomRatio)) / 8.5);
  const baseStroke = (0.76 + 0.28 * Math.min(1, cam.zoom / 0.8) + deepZoomBoost) * dpr;
  const hasNonPeople = (visibleTypeMask & ~1) !== 0;
  const peopleOnly = visibleTypeMask === 1;
  const minorBoost = (peopleOnly || !isAllPeopleCats) ? 1.18 : hasNonPeople && colorMode === "type" ? 0.88 : 1.0;

  targetCtx.setTransform(1, 0, 0, 1, 0, 0);
  targetCtx.lineJoin = "round";
  targetCtx.lineCap = "round";

  for (let b = 0; b < DEPTH_BANDS_2D; b++) {
    const depthFrac = b / Math.max(1, DEPTH_BANDS_2D - 1);
    const depthAlpha = 0.54 + 0.46 * depthFrac;

    for (let tier = 0; tier < 4; tier++) {
      const map = bands[b][tier];
      if (map.size === 0) continue;
      const st = TIER_STYLES[tier];
      const tierAlpha = Math.min(1, st.alpha * depthAlpha * (tier === 0 ? minorBoost : 1));

      if (st.halo) {
        // Soft luminous outer bloom pass for Titans & Cataclysms (Black Death, WWII, Darwin, Alexander)
        for (const [batchKey, strandIndices] of map) {
          const isCataclysm = batchKey >= 64 && (Math.floor((batchKey - 64) / 16) === 6 || Math.floor((batchKey - 64) / 16) === 2);
          const col = _resolveBatchColor(batchKey, colorMode);
          targetCtx.strokeStyle = col;
          targetCtx.lineWidth = baseStroke * (isCataclysm ? 9.5 : 7.4);
          targetCtx.globalAlpha = Math.min(0.24, 0.20 * depthAlpha);
          _strokeStrandList(targetCtx, strandIndices, offsets);
        }
      }

      // Primary core stroke pass
      targetCtx.globalAlpha = tierAlpha;
      for (const [batchKey, strandIndices] of map) {
        const isCataclysm = tier === 3 && batchKey >= 64 && (Math.floor((batchKey - 64) / 16) === 6 || Math.floor((batchKey - 64) / 16) === 2);
        const col = _resolveBatchColor(batchKey, colorMode);
        targetCtx.strokeStyle = col;
        // Extra bold core for seismic crises/wars at tier 3 (e.g. Black Death, WWII)
        targetCtx.lineWidth = baseStroke * (isCataclysm ? 5.6 : st.widthMult);
        _strokeStrandList(targetCtx, strandIndices, offsets);
      }
    }
  }

  targetCtx.globalAlpha = 1;
}

// ── Cache rasterization ─────────────────────────────────────

function _subCatKey(masks) {
  return `${masks[0]}|${masks[1]}|${masks[2]}|${masks[3]}|${masks[4]}|${masks[5]}|${masks[6]}`;
}

function _cacheMatches(meta, cam, vw, vh, dpr, visibleTypeMask, colorMode, subCatKey) {
  if (!meta) return false;
  return (
    meta.vw === vw &&
    meta.vh === vh &&
    meta.dpr === dpr &&
    meta.visibleTypeMask === visibleTypeMask &&
    meta.subCatKey === subCatKey &&
    meta.colorMode === colorMode &&
    meta.perspective === cam.perspective &&
    Math.abs(meta.tx - cam.tx) < 1e-4 &&
    Math.abs(meta.ty - cam.ty) < 1e-4 &&
    Math.abs(meta.tz - cam.tz) < 1e-4 &&
    Math.abs(meta.yaw - cam.yaw) < 1e-5 &&
    Math.abs(meta.pitch - cam.pitch) < 1e-5 &&
    Math.abs(meta.zoom - cam.zoom) < 1e-6
  );
}

function _rasterizeCache(vw, vh, cam, dpr, visibleTypeMask, colorMode, visibleSubCatMasks = ALL_SUBCAT_MASKS) {
  if (!_geometry || _geometry.strandCount === 0) return false;

  const widthPx = Math.max(1, Math.min(MAX_CACHE_DIM, Math.round(vw * dpr)));
  const heightPx = Math.max(1, Math.min(MAX_CACHE_DIM, Math.round(vh * dpr)));

  if (!_cacheCanvas) {
    _cacheCanvas = document.createElement("canvas");
    _cacheCtx = _cacheCanvas.getContext("2d");
  }
  if (_cacheCanvas.width !== widthPx || _cacheCanvas.height !== heightPx) {
    _cacheCanvas.width = widthPx;
    _cacheCanvas.height = heightPx;
  }

  _cacheCtx.setTransform(1, 0, 0, 1, 0, 0);
  _cacheCtx.clearRect(0, 0, widthPx, heightPx);

  const zoomRatio = cam.zoom / Math.max(1e-6, cam.baseScale || 1);
  const deepZoomBoost = 0.55 * Math.min(1, Math.log2(Math.max(1, zoomRatio)) / 8.5);
  const strokePx = (0.76 + 0.28 * Math.min(1, cam.zoom / 0.8) + deepZoomBoost) * dpr;

  let usedWebGL = false;
  if (_webgl && _webgl.isAvailable()) {
    const glCanvas = _webgl.render(widthPx, heightPx, cam, dpr, {
      strokePx,
      alpha: STRAND_ALPHA,
      visibleTypeMask,
      visibleSubCatMasks,
      colorMode,
    });
    if (glCanvas) {
      _cacheCtx.drawImage(glCanvas, 0, 0, widthPx, heightPx);
      usedWebGL = true;
    }
  }

  if (!usedWebGL) {
    _renderCanvas2D3D(_cacheCtx, widthPx, heightPx, cam, dpr, visibleTypeMask, colorMode, visibleSubCatMasks);
  }

  _cacheMeta = {
    vw,
    vh,
    dpr,
    tx: cam.tx,
    ty: cam.ty,
    tz: cam.tz,
    yaw: cam.yaw,
    pitch: cam.pitch,
    zoom: cam.zoom,
    perspective: cam.perspective,
    visibleTypeMask,
    subCatKey: _subCatKey(visibleSubCatMasks),
    colorMode,
  };
  return true;
}

export function invalidateStrandsCache() {
  _cacheMeta = null;
}

export function syncStrandsToCanvas(targetCanvas) {
  if (!_cacheCanvas || !_cacheMeta || !targetCanvas) return false;
  const ctx = targetCanvas.getContext("2d");
  if (!ctx) return false;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
  ctx.drawImage(_cacheCanvas, 0, 0, targetCanvas.width, targetCanvas.height);
  return true;
}

// ── Strand drawing ──────────────────────────────────────────

export function drawStrands(ctx, batchesOrHandle, opts = {}) {
  const {
    hoveredIndex,
    strands,
    forceCrisp,
    visibleTypeMask = ALL_THREAD_TYPES_MASK,
    visibleSubCatMasks,
    visiblePeopleCatMask = ALL_PEOPLE_CAT_MASK,
    colorMode = "type",
  } = opts;
  const subMasks = visibleSubCatMasks || [visiblePeopleCatMask, 0x3f, 0x3f, 0x3f, 0x3f, 0x3f, 0x3f];
  const hasHighlight = hoveredIndex != null && hoveredIndex >= 0 && strands != null;

  const dpr = window.devicePixelRatio || 1;
  const vw = opts.vw || window.innerWidth;
  const vh = opts.vh || window.innerHeight;
  const cam = opts.camera || getCamera();

  if (_geometry && _geometry.strandCount > 0) {
    const scKey = _subCatKey(subMasks);
    if (forceCrisp || !_cacheMatches(_cacheMeta, cam, vw, vh, dpr, visibleTypeMask, colorMode, scKey)) {
      _rasterizeCache(vw, vh, cam, dpr, visibleTypeMask, colorMode, subMasks);
    }

    if (_cacheCanvas && _cacheMeta) {
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = hasHighlight ? DIM_ALPHA_RATIO : 1;
      ctx.drawImage(_cacheCanvas, 0, 0, vw, vh);
      ctx.restore();
    }
  } else if (batchesOrHandle instanceof Map) {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = hasHighlight ? 0.15 : STRAND_ALPHA;
    ctx.lineWidth = 1;
    for (const [idx, path] of batchesOrHandle) {
      ctx.strokeStyle = colorAt(idx);
      ctx.stroke(path);
    }
    ctx.restore();
  }

  // Highlight pass: scale highlight width proportionally to the strand's prominence
  if (hasHighlight && _geometry && hoveredIndex < _geometry.strandCount) {
    const s = strands[hoveredIndex];
    if (s) {
      const pIdx = s._paletteIdx ?? colorIndex(s.entity || s.person || null);
      const highlightColor = typeColorAt(s.type || "people", pIdx, colorMode);
      const wScale = _geometry.strandWidth ? _geometry.strandWidth[hoveredIndex] : 1.0;
      const hiW = Math.max(2.6, Math.min(7.5, 2.2 + wScale * 0.85));

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.beginPath();
      traceStrand3DToScreen(_geometry, hoveredIndex, cam, ctx);

      ctx.globalAlpha = 1;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = hiW + 1.4;
      ctx.stroke();

      ctx.strokeStyle = highlightColor;
      ctx.lineWidth = hiW;
      ctx.globalAlpha = 0.9;
      ctx.stroke();
      ctx.restore();
    }
  }
}

export function drawSingleStrand(ctx, strand, style = {}) {
  if (style.strokeStyle) ctx.strokeStyle = style.strokeStyle;
  if (style.lineWidth != null) ctx.lineWidth = style.lineWidth;
  if (style.globalAlpha != null) ctx.globalAlpha = style.globalAlpha;
  const p = strandPath(strand.u0, strand.u1, strand.rho, strand.cohortPhase);
  ctx.stroke(p);
}

export function drawStrandsToPickingBuffer(ctx, strands) {
  for (let i = 0; i < strands.length; i++) {
    const s = strands[i];
    const r = (i >> 16) & 0xff;
    const g = (i >> 8) & 0xff;
    const b = i & 0xff;
    ctx.strokeStyle = `rgb(${r},${g},${b})`;
    ctx.lineWidth = 1.5;
    const p = strandPath(s.u0, s.u1, s.rho, s.cohortPhase);
    ctx.stroke(p);
  }
}

// ── Full render orchestration ───────────────────────────────

export function renderScene(ctx, batches, vw, vh, opts = {}) {
  const cam = opts.camera || getCamera();
  drawPopulationEnvelope(ctx, cam);
  drawSpine(ctx, cam);
  if ((_geometry && _geometry.strandCount > 0) || (batches && batches.size > 0)) {
    drawStrands(ctx, batches, { ...opts, vw, vh, camera: cam });
  }
}
