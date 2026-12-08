// Strand rendering — WebGL2 instanced renderer + offscreen bitmap cache + 2D fallback
// (DESIGN.md §2.2, §3.2–3.3)
//
// Performance architecture:
// 1. Population envelope and spine Path2Ds are built ONCE in scene space (not per frame).
// 2. Strands are uploaded ONCE to WebGL2 as instanced segments (1 draw call for all 27,944
//    strands), with automatic Canvas 2D fallback if WebGL2 is unavailable.
// 3. Rendered strands are cached in an offscreen 2D layer with overscan:
//    - Hover highlight/dim composites the cached layer at reduced alpha + 1 highlighted
//      strand in < 1 ms (zero re-rasterization).
//    - Pan within overscan is a single pixel-exact drawImage() blit (< 1 ms).
//    - On fast hardware GPUs (raster < 8 ms), zoom & pan re-rasterize crisp WebGL2 every
//      frame. On slower/software GPUs, active gestures blit the affine-transformed cache at
//      locked 60 FPS and crisp-refresh on settle (~100 ms).

import { project, tMin, tMax } from "../geometry/helix.js";
import { SPREAD } from "../config.js";
import { strandPath } from "../geometry/coil.js";
import { buildStrandGeometry, traceStrandFromGeometry } from "../geometry/strand-geometry.js";
import { colorIndex, colorAt, PALETTE_SIZE } from "./palette.js";
import { createWebGLStrandRenderer } from "./webgl-strands.js";
import { toScreen, getZoom, getViewCenter } from "../interaction/viewport.js";
import { pop } from "../data/load.js";

const SPINE_SAMPLES = 600;
const ENVELOPE_SAMPLES = 300;
const STRAND_ALPHA = 0.90;
const DIM_ALPHA_RATIO = 0.15 / STRAND_ALPHA; // dimmed hover backdrop ≈ 0.15 effective alpha
const MAX_CACHE_DIM = 3200; // cap backing canvas size to limit VRAM/RAM on retina screens
const FAST_GPU_THRESHOLD_MS = 8; // below this, re-rasterize crisp WebGL2 every gesture frame
const CRISP_SETTLE_MS = 100;

// ── Static scene-space Path2D cache (envelope + spine) ──────

let _spinePath = null;
let _envelopePath = null;

/**
 * Invalidate cached static paths (call after buildDensityCache(pop)).
 */
export function invalidateStaticPaths() {
  _spinePath = null;
  _envelopePath = null;
}

function _ensureSpinePath() {
  if (_spinePath) return _spinePath;
  const path = new Path2D();
  for (let i = 0; i <= SPINE_SAMPLES; i++) {
    const pt = project(i / SPINE_SAMPLES);
    if (i === 0) path.moveTo(pt.x, pt.y);
    else path.lineTo(pt.x, pt.y);
  }
  _spinePath = path;
  return _spinePath;
}

function _ensureEnvelopePath() {
  if (_envelopePath) return _envelopePath;

  const samples = ENVELOPE_SAMPLES;
  const pops = new Float64Array(samples + 1);
  let minPop = Infinity;
  let maxPop = -Infinity;

  for (let i = 0; i <= samples; i++) {
    const up = i / samples;
    const year = tMin + up * (tMax - tMin);
    const v = Math.max(1, pop(year));
    pops[i] = v;
    if (v < minPop) minPop = v;
    if (v > maxPop) maxPop = v;
  }

  const logMin = Math.log10(minPop);
  const logMax = Math.log10(maxPop);
  const logRange = logMax - logMin || 1;

  const upperX = new Float32Array(samples + 1);
  const upperY = new Float32Array(samples + 1);
  const lowerX = new Float32Array(samples + 1);
  const lowerY = new Float32Array(samples + 1);

  const eps = 0.0005;
  for (let i = 0; i <= samples; i++) {
    const up = i / samples;
    const pt = project(up);
    const frac = (Math.log10(pops[i]) - logMin) / logRange;
    const halfWidth = 4 + frac * (SPREAD * 0.72);

    const ptAhead = project(Math.min(1, up + eps));
    const ptBehind = project(Math.max(0, up - eps));
    const dx = ptAhead.x - ptBehind.x;
    const dy = ptAhead.y - ptBehind.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;

    upperX[i] = pt.x + nx * halfWidth;
    upperY[i] = pt.y + ny * halfWidth;
    lowerX[i] = pt.x - nx * halfWidth;
    lowerY[i] = pt.y - ny * halfWidth;
  }

  const path = new Path2D();
  path.moveTo(upperX[0], upperY[0]);
  for (let i = 1; i <= samples; i++) {
    path.lineTo(upperX[i], upperY[i]);
  }
  for (let i = samples; i >= 0; i--) {
    path.lineTo(lowerX[i], lowerY[i]);
  }
  path.closePath();

  _envelopePath = path;
  return _envelopePath;
}

// ── Spine guide (faint) ─────────────────────────────────────

/**
 * Draw the bare corkscrew spine as a faint guide behind the strands.
 * @param {CanvasRenderingContext2D} ctx
 */
export function drawSpine(ctx) {
  ctx.save();
  _applyViewportTransform(ctx);
  ctx.strokeStyle = "rgba(90,125,154,0.15)";
  ctx.lineWidth = 0.8 / _normalizedLineWidth();
  ctx.stroke(_ensureSpinePath());
  ctx.restore();
}

// ── Population envelope (B-3) ────────────────────────────────

/**
 * Draw the cached population envelope ribbon along the coil.
 * @param {CanvasRenderingContext2D} ctx
 */
export function drawPopulationEnvelope(ctx) {
  ctx.save();
  _applyViewportTransform(ctx);
  const path = _ensureEnvelopePath();
  ctx.fillStyle = "rgba(90,125,154,0.20)";
  ctx.fill(path);
  ctx.strokeStyle = "rgba(90,125,154,0.30)";
  ctx.lineWidth = 1.0 / _normalizedLineWidth();
  ctx.stroke(path);
  ctx.restore();
}

// ── Offscreen strands renderer & cache state ────────────────

let _geometry = null;
let _webgl = null;
let _fallbackBatches = null; // 64-color full-scene Path2D batches (used when full helix visible)
let _fallbackChunks = null;  // 16 spatial chunks with AABBs (used for zoomed-in culling on 2D fallback)

const FALLBACK_CHUNKS = 16;

/** @type {HTMLCanvasElement|null} */
let _cacheCanvas = null;
/** @type {CanvasRenderingContext2D|null} */
let _cacheCtx = null;
/** @type {{viewX:number, viewY:number, zoom:number, vw:number, vh:number, padX:number, padY:number, dpr:number}|null} */
let _cacheMeta = null;

let _avgRasterMs = 20; // conservative initial estimate until first render is timed
let _crispTimer = null;
let _onCrispRefresh = null;

/**
 * Register a callback invoked when a deferred crisp cache refresh completes,
 * so main.js can re-composite `#scene` cleanly.
 * @param {function} cb
 */
export function onStrandsCacheRefreshed(cb) {
  _onCrispRefresh = cb;
}

/**
 * Initialize the strand renderer from precomputed StrandGeometry.
 * Uploads segments once to WebGL2 (falling back lazily to Canvas 2D if unavailable).
 *
 * @param {import("../geometry/strand-geometry.js").StrandGeometry} geometry
 * @returns {{size: number, backend: string, geometry: object}}
 */
export function initStrandRenderer(geometry) {
  _geometry = geometry;
  _fallbackBatches = null;
  _fallbackChunks = null;
  _cacheMeta = null;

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

function _buildPalettePaths(geom, start, end) {
  const batches = new Map();
  const { strandPalette, offsets, coords } = geom;

  for (let i = start; i < end; i++) {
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

/**
 * Legacy helper: build Canvas 2D Path2D batches directly from precomputed geometry.
 * @param {object[]} strands
 * @returns {Map<number, Path2D>}
 */
export function buildStrandBatches(strands) {
  const geom = _geometry && _geometry.strandCount === strands.length
    ? _geometry
    : buildStrandGeometry(strands);
  return _buildPalettePaths(geom, 0, geom.strandCount);
}

const INTERLEAVE_LAYERS = 8;

function _buildInterleavedBatches(geom, start, end) {
  // Split strands into interleaved passes and walk the 64-color wheel with
  // coprime stride 23 so adjacent strokes span opposite hues — keeping even
  // the densest modern braid sections a balanced multicolor pastel weave.
  const layers = Array.from({ length: INTERLEAVE_LAYERS }, () => new Map());
  const { strandPalette, offsets, coords } = geom;

  for (let i = start; i < end; i++) {
    const layer = layers[i & (INTERLEAVE_LAYERS - 1)];
    const idx = strandPalette[i];
    let batch = layer.get(idx);
    if (!batch) {
      batch = new Path2D();
      layer.set(idx, batch);
    }
    const pStart = offsets[i];
    const pEnd = offsets[i + 1];
    if (pEnd <= pStart) continue;
    batch.moveTo(coords[pStart * 2], coords[pStart * 2 + 1]);
    for (let p = pStart + 1; p < pEnd; p++) {
      batch.lineTo(coords[p * 2], coords[p * 2 + 1]);
    }
  }

  const drawList = [];
  for (let l = 0; l < INTERLEAVE_LAYERS; l++) {
    const layer = layers[l];
    const rot = (l * 11) % PALETTE_SIZE;
    for (let k = 0; k < PALETTE_SIZE; k++) {
      const idx = (k * 23 + rot) % PALETTE_SIZE;
      const path = layer.get(idx);
      if (path) drawList.push([idx, path]);
    }
  }
  return drawList;
}

function _ensureFallbackBatches() {
  if (_fallbackBatches || !_geometry) return _fallbackBatches;
  _fallbackBatches = _buildInterleavedBatches(_geometry, 0, _geometry.strandCount);
  return _fallbackBatches;
}

function _ensureFallbackChunks() {
  if (_fallbackChunks || !_geometry) return _fallbackChunks;
  const { strandCount, strandBounds } = _geometry;
  const chunkSize = Math.ceil(strandCount / FALLBACK_CHUNKS);
  const chunks = [];

  for (let start = 0; start < strandCount; start += chunkSize) {
    const end = Math.min(strandCount, start + chunkSize);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (let i = start; i < end; i++) {
      const bOff = i * 4;
      if (strandBounds[bOff] < minX) minX = strandBounds[bOff];
      if (strandBounds[bOff + 1] < minY) minY = strandBounds[bOff + 1];
      if (strandBounds[bOff + 2] > maxX) maxX = strandBounds[bOff + 2];
      if (strandBounds[bOff + 3] > maxY) maxY = strandBounds[bOff + 3];
    }

    chunks.push({ minX, minY, maxX, maxY, batches: _buildInterleavedBatches(_geometry, start, end) });
  }

  _fallbackChunks = chunks;
  return _fallbackChunks;
}

function _applyViewportTransform(ctx) {
  const dpr = window.devicePixelRatio || 1;
  const zoom = getZoom();
  const vp = toScreen(0, 0);
  ctx.setTransform(zoom * dpr, 0, 0, zoom * dpr, vp.x * dpr, vp.y * dpr);
}

function _normalizedLineWidth() {
  return Math.max(0.3, getZoom());
}

// ── Offscreen strands layer rasterization ───────────────────

function _computeBlitRect(meta, vw, vh, viewX, viewY, zoom) {
  const s0x = meta.viewX - (meta.vw / 2 + meta.padX) / meta.zoom;
  const s0y = meta.viewY - (meta.vh / 2 + meta.padY) / meta.zoom;
  const dx = (s0x - viewX) * zoom + vw / 2;
  const dy = (s0y - viewY) * zoom + vh / 2;
  const ratio = zoom / meta.zoom;
  const dw = (meta.vw + 2 * meta.padX) * ratio;
  const dh = (meta.vh + 2 * meta.padY) * ratio;
  return { dx, dy, dw, dh, ratio };
}

function _rasterizeCache(vw, vh, viewX, viewY, zoom, dpr) {
  if (!_geometry || _geometry.strandCount === 0) return false;

  const t0 = performance.now();

  // Add modest overscan so small/medium pans stay 100% pixel-exact with zero re-raster
  const maxCssW = Math.floor(MAX_CACHE_DIM / dpr);
  const maxCssH = Math.floor(MAX_CACHE_DIM / dpr);
  const desiredPad = Math.min(180, Math.round(Math.min(vw, vh) * 0.18));
  const padX = Math.max(0, Math.min(desiredPad, Math.floor((maxCssW - vw) / 2)));
  const padY = Math.max(0, Math.min(desiredPad, Math.floor((maxCssH - vh) / 2)));

  const widthPx = Math.max(1, Math.round((vw + 2 * padX) * dpr));
  const heightPx = Math.max(1, Math.round((vh + 2 * padY) * dpr));

  const scalePx = zoom * dpr;
  const offsetX = (-viewX * zoom + vw / 2 + padX) * dpr;
  const offsetY = (-viewY * zoom + vh / 2 + padY) * dpr;
  const lwScene = 0.8 / Math.max(0.3, zoom);
  const strokePx = lwScene * scalePx;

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

  let usedWebGL = false;
  if (_webgl && _webgl.isAvailable()) {
    const glCanvas = _webgl.render(
      widthPx,
      heightPx,
      scalePx,
      offsetX,
      offsetY,
      strokePx,
      STRAND_ALPHA,
    );
    if (glCanvas) {
      _cacheCtx.drawImage(glCanvas, 0, 0);
      usedWebGL = true;
    }
  }

  if (!usedWebGL) {
    // Canvas 2D fallback with bevel joins + spatial chunk culling when zoomed in
    const visMinX = viewX - (vw / 2 + padX) / zoom;
    const visMaxX = viewX + (vw / 2 + padX) / zoom;
    const visMinY = viewY - (vh / 2 + padY) / zoom;
    const visMaxY = viewY + (vh / 2 + padY) / zoom;
    const gb = _geometry.bounds;
    const isClipped =
      visMinX > gb.minX + 20 ||
      visMaxX < gb.maxX - 20 ||
      visMinY > gb.minY + 20 ||
      visMaxY < gb.maxY - 20;

    _cacheCtx.setTransform(scalePx, 0, 0, scalePx, offsetX, offsetY);
    _cacheCtx.lineWidth = lwScene;
    _cacheCtx.lineJoin = "bevel";
    _cacheCtx.globalAlpha = STRAND_ALPHA;

    if (isClipped) {
      const chunks = _ensureFallbackChunks();
      for (let c = 0; c < chunks.length; c++) {
        const ch = chunks[c];
        if (
          ch.maxX < visMinX ||
          ch.minX > visMaxX ||
          ch.maxY < visMinY ||
          ch.minY > visMaxY
        ) {
          continue;
        }
        for (const [idx, path] of ch.batches) {
          _cacheCtx.strokeStyle = colorAt(idx);
          _cacheCtx.stroke(path);
        }
      }
    } else {
      const batches = _ensureFallbackBatches();
      if (batches) {
        for (const [idx, path] of batches) {
          _cacheCtx.strokeStyle = colorAt(idx);
          _cacheCtx.stroke(path);
        }
      }
    }

    _cacheCtx.globalAlpha = 1;
    _cacheCtx.setTransform(1, 0, 0, 1, 0, 0);
  }

  _cacheMeta = { viewX, viewY, zoom, vw, vh, padX, padY, dpr };

  const elapsed = performance.now() - t0;
  _avgRasterMs = _avgRasterMs * 0.5 + elapsed * 0.5;
  return true;
}

function _scheduleCrispRefresh(vw, vh) {
  clearTimeout(_crispTimer);
  _crispTimer = setTimeout(() => {
    _crispTimer = null;
    if (!_geometry) return;
    const dpr = window.devicePixelRatio || 1;
    const vc = getViewCenter();
    const zoom = getZoom();
    _rasterizeCache(vw, vh, vc.x, vc.y, zoom, dpr);
    if (_onCrispRefresh) _onCrispRefresh();
  }, CRISP_SETTLE_MS);
}

/**
 * Invalidate the offscreen strands cache (e.g., on window resize or data reload).
 */
export function invalidateStrandsCache() {
  clearTimeout(_crispTimer);
  _crispTimer = null;
  _cacheMeta = null;
}

/**
 * Copy the current viewport's strands mask into a target canvas (used to keep
 * `window.__pickingCanvas` synchronized for test inspection in < 0.5 ms).
 *
 * @param {HTMLCanvasElement} targetCanvas
 * @returns {boolean}
 */
export function syncStrandsToCanvas(targetCanvas) {
  if (!_cacheCanvas || !_cacheMeta || !targetCanvas) return false;
  const ctx = targetCanvas.getContext("2d");
  if (!ctx) return false;

  const dpr = window.devicePixelRatio || 1;
  const vw = targetCanvas.width / dpr;
  const vh = targetCanvas.height / dpr;
  const vc = getViewCenter();
  const zoom = getZoom();
  const { dx, dy, dw, dh } = _computeBlitRect(_cacheMeta, vw, vh, vc.x, vc.y, zoom);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.drawImage(_cacheCanvas, dx, dy, dw, dh);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return true;
}

// ── Strand drawing ──────────────────────────────────────────

/**
 * Draw all strands via the cached WebGL2/2D layer, plus optional hover highlight.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {Map<number, Path2D>|object} batchesOrHandle
 * @param {object} [opts]
 * @param {number} [opts.hoveredIndex]
 * @param {object[]} [opts.strands]
 * @param {number} [opts.vw]
 * @param {number} [opts.vh]
 * @param {boolean} [opts.forceCrisp]
 */
export function drawStrands(ctx, batchesOrHandle, opts = {}) {
  const { hoveredIndex, strands, forceCrisp } = opts;
  const hasHighlight = hoveredIndex != null && hoveredIndex >= 0 && strands != null;

  const dpr = window.devicePixelRatio || 1;
  const vw = opts.vw || window.innerWidth;
  const vh = opts.vh || window.innerHeight;
  const vc = getViewCenter();
  const zoom = getZoom();

  // Fast path when initialized via initStrandRenderer(geometry)
  if (_geometry && _geometry.strandCount > 0) {
    let needCrispNow = forceCrisp || !_cacheMeta || _cacheMeta.dpr !== dpr;
    let needDeferredCrisp = false;

    if (!needCrispNow) {
      const rect = _computeBlitRect(_cacheMeta, vw, vh, vc.x, vc.y, zoom);
      const zoomMismatch = Math.abs(rect.ratio - 1) > 0.002;
      const outOfBounds =
        rect.dx > 0.5 ||
        rect.dy > 0.5 ||
        rect.dx + rect.dw < vw - 0.5 ||
        rect.dy + rect.dh < vh - 0.5;

      if (zoomMismatch || outOfBounds) {
        if (_webgl && _webgl.isAvailable() && _avgRasterMs < FAST_GPU_THRESHOLD_MS) {
          // Hardware GPU: re-rasterize crisp vector strands directly every frame
          needCrispNow = true;
        } else {
          // Software / slower GPU: blit affine-transformed cache at 60 FPS and crisp on settle
          needDeferredCrisp = true;
        }
      }
    }

    if (needCrispNow) {
      clearTimeout(_crispTimer);
      _crispTimer = null;
      _rasterizeCache(vw, vh, vc.x, vc.y, zoom, dpr);
    } else if (needDeferredCrisp) {
      _scheduleCrispRefresh(vw, vh);
    }

    if (_cacheCanvas && _cacheMeta) {
      const { dx, dy, dw, dh } = _computeBlitRect(_cacheMeta, vw, vh, vc.x, vc.y, zoom);
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = hasHighlight ? DIM_ALPHA_RATIO : 1;
      ctx.drawImage(_cacheCanvas, dx, dy, dw, dh);
      ctx.restore();
    }
  } else if (batchesOrHandle instanceof Map) {
    // Legacy Map<number, Path2D> direct draw path
    ctx.save();
    _applyViewportTransform(ctx);
    const lw = 0.8 / _normalizedLineWidth();
    ctx.globalAlpha = hasHighlight ? 0.15 : STRAND_ALPHA;
    ctx.lineWidth = lw;
    for (const [idx, path] of batchesOrHandle) {
      ctx.strokeStyle = colorAt(idx);
      ctx.stroke(path);
    }
    ctx.restore();
  }

  // Highlight pass: draw the single hovered strand bright and thick
  if (hasHighlight) {
    const s = strands[hoveredIndex];
    if (s) {
      const highlightIdx = s._paletteIdx ?? colorIndex(s.person || null);
      const highlightColor = colorAt(highlightIdx);
      const lw = 0.8 / _normalizedLineWidth();

      ctx.save();
      _applyViewportTransform(ctx);

      ctx.beginPath();
      if (_geometry && hoveredIndex < _geometry.strandCount) {
        traceStrandFromGeometry(_geometry, hoveredIndex, ctx);
      } else {
        const p = strandPath(s.u0, s.u1, s.rho, s.cohortPhase);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = lw * 2.5;
        ctx.stroke(p);
        ctx.strokeStyle = highlightColor;
        ctx.lineWidth = lw * 1.5;
        ctx.globalAlpha = 0.7;
        ctx.stroke(p);
        ctx.restore();
        return;
      }

      ctx.globalAlpha = 1;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = lw * 2.5;
      ctx.stroke();

      ctx.strokeStyle = highlightColor;
      ctx.lineWidth = lw * 1.5;
      ctx.globalAlpha = 0.7;
      ctx.stroke();

      ctx.restore();
    }
  }
}

// ── Single strand drawing ───────────────────────────────────

export function drawSingleStrand(ctx, strand, style = {}) {
  if (style.strokeStyle) ctx.strokeStyle = style.strokeStyle;
  if (style.lineWidth != null) ctx.lineWidth = style.lineWidth;
  if (style.globalAlpha != null) ctx.globalAlpha = style.globalAlpha;
  const p = strandPath(strand.u0, strand.u1, strand.rho, strand.cohortPhase);
  ctx.stroke(p);
}

// ── Legacy picking buffer rendering (kept for API compatibility) ──

export function drawStrandsToPickingBuffer(ctx, strands) {
  if (_geometry && _geometry.strandCount === strands.length) {
    const { strandCount, offsets, coords } = _geometry;
    ctx.lineWidth = 1.5;
    for (let i = 0; i < strandCount; i++) {
      const r = (i >> 16) & 0xff;
      const g = (i >> 8) & 0xff;
      const b = i & 0xff;
      ctx.strokeStyle = `rgb(${r},${g},${b})`;
      const pStart = offsets[i];
      const pEnd = offsets[i + 1];
      if (pEnd <= pStart) continue;
      ctx.beginPath();
      ctx.moveTo(coords[pStart * 2], coords[pStart * 2 + 1]);
      for (let p = pStart + 1; p < pEnd; p++) {
        ctx.lineTo(coords[p * 2], coords[p * 2 + 1]);
      }
      ctx.stroke();
    }
    return;
  }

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

/**
 * Render the full canvas scene: population envelope → faint spine → strands.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {Map<number, Path2D>|object} batches
 * @param {number} vw - viewport CSS width
 * @param {number} vh - viewport CSS height
 * @param {object} [opts] - passed through to drawStrands
 */
export function renderScene(ctx, batches, vw, vh, opts = {}) {
  drawPopulationEnvelope(ctx);
  drawSpine(ctx);
  if ((_geometry && _geometry.strandCount > 0) || (batches && batches.size > 0)) {
    drawStrands(ctx, batches, { ...opts, vw, vh });
  }
}
