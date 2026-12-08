// Helix geometry — the single source of truth for all coordinates (DESIGN.md §2.1)
// No drawing code. No DOM access. Pure math.
//
// C-1: R(u) now varies with local population density so the coil widens
// in the crowded modern era and narrows in the sparse ancient turns.

import { TURNS, LEAN_DEG, SQUASH, R_BASE, DENSITY_GAIN, SPREAD, tMin, tMax } from "../config.js";

// Re-export for consumers (coil.js, tests)
export { R_BASE, tMin, tMax };

// ── Density-driven coil radius ────────────────────────────

/** @type {number[]|null} — cached density norm values along u */
let _densityCache = null;
/** @type {Float64Array|null} — cumulative axial rise cache matched to local R(u) */
let _riseCache = null;
let _boundsCache = null;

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
  _densityCache = pops.map(p => (Math.log10(p) - logMin) / logRange);
  _rebuildRiseCache();
}

/**
 * Smooth funnel expansion factor 0..1 across time u.
 * Blends continuous time flare (u^2.35) with log-normalized population density (d^1.8)
 * so the 15-turn helix opens from a needle-thin ancient neck and flares dramatically
 * into a wide modern funnel mouth.
 * @param {number} uVal — normalised time 0..1
 * @returns {number} 0..1
 */
export function funnelFactor(uVal) {
  const uc = uVal < 0 ? 0 : uVal > 1 ? 1 : uVal;
  return 0.24 * Math.pow(uc, 2.35) + 0.76 * Math.pow(densityNorm(uc), 1.8);
}

/**
 * Coil radius at normalised position u — flares dramatically like a funnel.
 * R(u) = R_BASE + DENSITY_GAIN * funnelFactor(u)
 * @param {number} u — normalised time 0..1
 * @returns {number} radius in scene px
 */
export function R(u) {
  return R_BASE + DENSITY_GAIN * funnelFactor(u);
}

/**
 * Local braid cross-section scale 0.012..1.0 along the funnel:
 * tight gossamer neck (~14 px) at 2,000 BCE blooming into a 5× wider
 * billowing cloud (SPREAD = 1150 px) at the modern funnel mouth.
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
 * Integrated proportionally to local R(u) so every single turn — from the tiny
 * ancient neck to the huge flared mouth — forms a clean, proportional 3D helical ring.
 */
function riseY(uVal) {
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
export function theta(u) {
  return THETA * u;
}

// ── Depth signal: +1 at camera, −1 behind (sin phase) ──────
export function depth(u) {
  return Math.sin(THETA * u);
}

// ── Rotate a local (x,y) by LEAN ───────────────────────────
function rotate(lx, ly) {
  return {
    x: lx * COS_LEAN - ly * SIN_LEAN,
    y: lx * SIN_LEAN + ly * COS_LEAN,
  };
}

// ── Scene-space projection of the spine at u ───────────────
// C-1: now uses R(u) instead of constant R — the spine bulges
// where population density is high.
export function project(u) {
  const th = THETA * u;
  const r = R(u);
  const lx = r * Math.cos(th);
  const ly = riseY(u) + SQUASH * r * Math.sin(th);
  return rotate(lx, ly);
}

// ── Point on the coil surface at given radius and phase ────
// C-1: radius is the FULL radius (callers compute R(u) + rho).
export function pointOnSurface(u, radius, phaseOffset) {
  const th = THETA * u + phaseOffset;
  const lx = radius * Math.cos(th);
  const ly = riseY(u) + SQUASH * radius * Math.sin(th);
  return rotate(lx, ly);
}

/**
 * Zero-allocation variant of pointOnSurface that writes (x, y) into a
 * Float32Array at out[offset] and out[offset + 1].
 * Optional `axialOffset` shifts along the coil's local vertical axis so threads
 * occupy a cylindrical 3D braid cross-section around the spine.
 */
export function pointOnSurfaceInto(uVal, radius, phaseOffset, out, offset, axialOffset = 0) {
  const th = THETA * uVal + phaseOffset;
  const lx = radius * Math.cos(th);
  const ly = riseY(uVal) + axialOffset + SQUASH * radius * Math.sin(th);
  out[offset] = lx * COS_LEAN - ly * SIN_LEAN;
  out[offset + 1] = lx * SIN_LEAN + ly * COS_LEAN;
}

// ── Bounding box of the projected spine ─────────────────────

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