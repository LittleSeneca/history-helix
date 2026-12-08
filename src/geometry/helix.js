// Helix geometry — the single source of truth for all 2D & 3D coordinates
// No drawing code. No DOM access. Pure math.
//
// C-1: R(u) varies with local population density so the coil widens
// in the crowded modern era and narrows in the sparse ancient turns.
// 3D: project3D / pointOnSurface3D / pointOnSurface3DInto expose true 3D
// world coordinates (+X right, -Y up, +Z toward viewer) for orbit rotation.

import { TURNS, LEAN_DEG, SQUASH, R_BASE, DENSITY_GAIN, SPREAD, tMin, tMax } from "../config.js";
import { spineWarpAt } from "./noise.js";

// Re-export for consumers (coil.js, tests)
export { R_BASE, tMin, tMax };

// ── Density-driven coil radius ────────────────────────────

/** @type {number[]|null} — cached density norm values along u */
let _densityCache = null;
/** @type {Float64Array|null} — cumulative axial rise cache matched to local R(u) */
let _riseCache = null;
let _boundsCache = null;
let _bounds3DCache = null;

const PITCH_PER_RADIUS_BASE = 1.80; // open 3D loop spacing along the slender neck
const PITCH_PER_RADIUS_TOP = 1.55;  // generous open separation between wide modern funnel turns

/**
 * Normalized population density at position u (0..1).
 * Falls back to linear ramp u when demographics are not yet loaded.
 * @param {number} u — normalised time 0..1
 * @returns {number} density norm 0..1
 */
export function densityNorm(u) {
  if (!_densityCache) return u; // linear fallback (tests, early render)
  const last = _densityCache.length - 1;
  let idx = Math.round(u * last);
  if (idx < 0) idx = 0;
  else if (idx > last) idx = last;
  return _densityCache[idx];
}

function _rebuildRiseCache() {
  const N = 500;
  const cache = new Float64Array(N + 1);
  const du = 1 / N;
  let acc = 0;
  let prevR = R(0);
  cache[0] = 0;
  for (let i = 1; i <= N; i++) {
    const up = i * du;
    const curR = R(up);
    const pitchPerR = PITCH_PER_RADIUS_BASE + (PITCH_PER_RADIUS_TOP - PITCH_PER_RADIUS_BASE) * up;
    acc += 0.5 * (prevR + curR) * TURNS * pitchPerR * du;
    cache[i] = -acc;
    prevR = curR;
  }
  _riseCache = cache;
  _boundsCache = null;
  _bounds3DCache = null;
}

/**
 * Populate the density cache from an external pop() accessor.
 * Called by main.js after demographics are loaded.
 * @param {function(number):number} popFn — year → population
 */
export function buildDensityCache(popFn) {
  const N = 500;
  const pops = [];
  for (let i = 0; i <= N; i++) {
    const up = i / N;
    const year = tMin + up * (tMax - tMin);
    pops.push(Math.max(1, popFn(year)));
  }
  const logMin = Math.log10(Math.min(...pops));
  const logMax = Math.log10(Math.max(...pops));
  const logRange = logMax - logMin || 1;
  _densityCache = pops.map((p) => (Math.log10(p) - logMin) / logRange);
  _rebuildRiseCache();
}

/**
 * Smooth funnel expansion factor 0..1 across time u.
 * @param {number} uVal — normalised time 0..1
 * @returns {number} 0..1
 */
export function funnelFactor(uVal) {
  const uc = uVal < 0 ? 0 : uVal > 1 ? 1 : uVal;
  return 0.24 * Math.pow(uc, 2.35) + 0.76 * Math.pow(densityNorm(uc), 1.8);
}

/**
 * Coil radius at normalised position u — flares dramatically like a funnel.
 * @param {number} u — normalised time 0..1
 * @returns {number} radius in scene px
 */
export function R(u) {
  return R_BASE + DENSITY_GAIN * funnelFactor(u);
}

/**
 * Local braid cross-section scale 0.012..1.0 along the funnel.
 * @param {number} uVal — normalised time 0..1
 * @returns {number}
 */
export function spreadScale(uVal) {
  const f = funnelFactor(uVal);
  return 0.012 + 0.988 * Math.pow(f, 1.35);
}

// ── Coil dimensions (scene pixels) ─────────────────────────

const LEAN_RAD = (LEAN_DEG * Math.PI) / 180;
export const COS_LEAN = Math.cos(LEAN_RAD);
export const SIN_LEAN = Math.sin(LEAN_RAD);
export const THETA = 2 * Math.PI * TURNS;

/**
 * Axial rise along the helix spine (scene px, negative = upward).
 */
export function riseY(uVal) {
  if (!_riseCache) _rebuildRiseCache();
  const uc = uVal < 0 ? 0 : uVal > 1 ? 1 : uVal;
  const last = _riseCache.length - 1;
  const pos = uc * last;
  const i0 = Math.floor(pos);
  const i1 = i0 < last ? i0 + 1 : last;
  const frac = pos - i0;
  return _riseCache[i0] + (_riseCache[i1] - _riseCache[i0]) * frac;
}

export const LEN = Math.abs(riseY(1));

// ── Normalized position 0..1 ───────────────────────────────
export function u(t) {
  return (t - tMin) / (tMax - tMin);
}

// ── Angular position (radians) ─────────────────────────────
export function theta(uVal) {
  return THETA * uVal;
}

// ── Depth signal: +1 at camera, −1 behind (sin phase) ──────
export function depth(uVal) {
  return Math.sin(THETA * uVal);
}

// ── Rotate a local (x,y) by LEAN ───────────────────────────
function rotate(lx, ly) {
  return {
    x: lx * COS_LEAN - ly * SIN_LEAN,
    y: lx * SIN_LEAN + ly * COS_LEAN,
  };
}

// ── Legacy 2D pseudo-3D projection (preserved for tests & 2D helpers) ──

export function project(uVal) {
  const th = THETA * uVal;
  const r = R(uVal);
  const lx = r * Math.cos(th);
  const ly = riseY(uVal) + SQUASH * r * Math.sin(th);
  return rotate(lx, ly);
}

export function pointOnSurface(uVal, radius, phaseOffset) {
  const th = THETA * uVal + phaseOffset;
  const lx = radius * Math.cos(th);
  const ly = riseY(uVal) + SQUASH * radius * Math.sin(th);
  return rotate(lx, ly);
}

export function pointOnSurfaceInto(uVal, radius, phaseOffset, out, offset, axialOffset = 0) {
  const th = THETA * uVal + phaseOffset;
  const lx = radius * Math.cos(th);
  const ly = riseY(uVal) + axialOffset + SQUASH * radius * Math.sin(th);
  out[offset] = lx * COS_LEAN - ly * SIN_LEAN;
  out[offset + 1] = lx * SIN_LEAN + ly * COS_LEAN;
}

// ── True 3D world-space coordinates ────────────────────────
// World space: funnel spine leans up-and-right in the XY plane by LEAN_DEG,
// while the coil loops extend out into true ±Z depth (no SQUASH flatten).

/**
 * 3D world coordinates of the helix spine at u.
 * @param {number} uVal
 * @returns {{x:number, y:number, z:number}}
 */
export function project3D(uVal) {
  const th = THETA * uVal;
  const r = R(uVal);
  const lx = r * Math.cos(th);
  const ly = riseY(uVal);
  const lz = r * Math.sin(th);
  return {
    x: lx * COS_LEAN - ly * SIN_LEAN,
    y: lx * SIN_LEAN + ly * COS_LEAN,
    z: lz,
  };
}

/**
 * 3D world coordinates on the coil surface at given radius, phase, and axial offset.
 * @param {number} uVal
 * @param {number} radius
 * @param {number} [phaseOffset=0]
 * @param {number} [axialOffset=0]
 * @returns {{x:number, y:number, z:number}}
 */
export function pointOnSurface3D(uVal, radius, phaseOffset = 0, axialOffset = 0) {
  const th = THETA * uVal + phaseOffset;
  const lx = radius * Math.cos(th);
  const ly = riseY(uVal) + axialOffset;
  const lz = radius * Math.sin(th);
  return {
    x: lx * COS_LEAN - ly * SIN_LEAN,
    y: lx * SIN_LEAN + ly * COS_LEAN,
    z: lz,
  };
}

/**
 * Zero-allocation variant of pointOnSurface3D writing (x, y, z) into a Float32Array.
 */
export function pointOnSurface3DInto(uVal, radius, phaseOffset, out, offset, axialOffset = 0) {
  const th = THETA * uVal + phaseOffset;
  const lx = radius * Math.cos(th);
  const ly = riseY(uVal) + axialOffset;
  const lz = radius * Math.sin(th);
  out[offset] = lx * COS_LEAN - ly * SIN_LEAN;
  out[offset + 1] = lx * SIN_LEAN + ly * COS_LEAN;
  out[offset + 2] = lz;
}

// ── Organic 3D warped coordinates (shared by strands, spine, rings, events) ──

/**
 * 3D world coordinates of the organically warped helix spine at u.
 * @param {number} uVal
 * @returns {{x:number, y:number, z:number}}
 */
export function noisyProject3D(uVal) {
  const baseR = R(uVal);
  const warp = spineWarpAt(uVal, baseR);
  const r = baseR * warp.radiusScale;
  const th = THETA * uVal + warp.phaseOffset;
  const lx = r * Math.cos(th);
  const ly = riseY(uVal);
  const lz = r * Math.sin(th);
  return {
    x: lx * COS_LEAN - ly * SIN_LEAN + warp.swayX,
    y: lx * SIN_LEAN + ly * COS_LEAN + warp.swayY,
    z: lz + warp.swayZ,
  };
}

/**
 * 3D world coordinates on the organically warped coil surface.
 */
export function noisyPointOnSurface3D(uVal, radialOffset = 0, phaseOffset = 0, axialOffset = 0) {
  const baseR = R(uVal);
  const warp = spineWarpAt(uVal, baseR);
  const r = Math.max(4, baseR * warp.radiusScale + radialOffset);
  const th = THETA * uVal + warp.phaseOffset + phaseOffset;
  const lx = r * Math.cos(th);
  const ly = riseY(uVal) + axialOffset;
  const lz = r * Math.sin(th);
  return {
    x: lx * COS_LEAN - ly * SIN_LEAN + warp.swayX,
    y: lx * SIN_LEAN + ly * COS_LEAN + warp.swayY,
    z: lz + warp.swayZ,
  };
}

/**
 * Zero-allocation variant writing organically warped 3D surface coordinates into a Float32Array.
 */
export function noisyPointOnSurface3DInto(
  uVal,
  radialOffset,
  phaseOffset,
  out,
  offset,
  axialOffset = 0,
) {
  const baseR = R(uVal);
  const warp = spineWarpAt(uVal, baseR);
  const r = Math.max(4, baseR * warp.radiusScale + radialOffset);
  const th = THETA * uVal + warp.phaseOffset + phaseOffset;
  const lx = r * Math.cos(th);
  const ly = riseY(uVal) + axialOffset;
  const lz = r * Math.sin(th);
  out[offset] = lx * COS_LEAN - ly * SIN_LEAN + warp.swayX;
  out[offset + 1] = lx * SIN_LEAN + ly * COS_LEAN + warp.swayY;
  out[offset + 2] = lz + warp.swayZ;
}

// ── Bounding boxes (2D legacy & 3D world) ───────────────────

export function getBounds() {
  if (!_boundsCache) {
    const N = 2000;
    let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
    for (let i = 0; i <= N; i++) {
      const up = i / N;
      const p = project(up);
      const pad = SPREAD * spreadScale(up) * 1.05;
      const topExtra = pad * 0.25;
      if (p.x - pad < xMin) xMin = p.x - pad;
      if (p.x + pad > xMax) xMax = p.x + pad;
      if (p.y - pad - topExtra < yMin) yMin = p.y - pad - topExtra;
      if (p.y + pad > yMax) yMax = p.y + pad;
    }
    _boundsCache = { xMin, xMax, yMin, yMax, cx: (xMin + xMax) / 2, cy: (yMin + yMax) / 2 };
  }
  return _boundsCache;
}

export function getBounds3D() {
  if (!_bounds3DCache) {
    const N = 1200;
    let xMin = Infinity, xMax = -Infinity;
    let yMin = Infinity, yMax = -Infinity;
    let zMin = Infinity, zMax = -Infinity;
    for (let i = 0; i <= N; i++) {
      const up = i / N;
      const p = project3D(up);
      const pad = SPREAD * spreadScale(up) * 1.02;
      if (p.x - pad < xMin) xMin = p.x - pad;
      if (p.x + pad > xMax) xMax = p.x + pad;
      if (p.y - pad < yMin) yMin = p.y - pad;
      if (p.y + pad > yMax) yMax = p.y + pad;
      if (p.z - pad < zMin) zMin = p.z - pad;
      if (p.z + pad > zMax) zMax = p.z + pad;
    }
    const cx = (xMin + xMax) / 2;
    const cy = (yMin + yMax) / 2;
    const cz = (zMin + zMax) / 2;
    const radius = Math.hypot((xMax - xMin) / 2, (yMax - yMin) / 2, (zMax - zMin) / 2);
    _bounds3DCache = { xMin, xMax, yMin, yMax, zMin, zMax, cx, cy, cz, radius };
  }
  return _bounds3DCache;
}
