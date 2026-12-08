// Helix geometry — the single source of truth for all coordinates (DESIGN.md §2.1)
// No drawing code. No DOM access. Pure math.
//
// C-1: R(u) now varies with local population density so the coil widens
// in the crowded modern era and narrows in the sparse ancient turns.

import { TURNS, LEAN_DEG, SQUASH, R_BASE, DENSITY_GAIN, tMin, tMax } from "../config.js";

// Re-export for consumers (coil.js, tests)
export { R_BASE, tMin, tMax };

// ── Density-driven coil radius ────────────────────────────

/** @type {number[]|null} — cached density norm values along u */
let _densityCache = null;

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
}

/**
 * Smooth funnel expansion factor 0..1 across time u.
 * Blends continuous time flare (u^1.5) with log-normalized population density
 * so the helix opens steadily from a narrow ancient neck and flares dramatically
 * through the modern population explosion.
 * @param {number} uVal — normalised time 0..1
 * @returns {number} 0..1
 */
export function funnelFactor(uVal) {
  const uc = uVal < 0 ? 0 : uVal > 1 ? 1 : uVal;
  return 0.40 * Math.pow(uc, 1.5) + 0.60 * densityNorm(uc);
}

/**
 * Coil radius at normalised position u — expands forward in time like a funnel.
 * R(u) = R_BASE + DENSITY_GAIN * funnelFactor(u)
 * @param {number} u — normalised time 0..1
 * @returns {number} radius in scene px
 */
export function R(u) {
  return R_BASE + DENSITY_GAIN * funnelFactor(u);
}

/**
 * Local braid cross-section scale 0.16..1.0 along the funnel:
 * tight and focused at the ancient neck, opening into a loose airy plume at the mouth.
 * @param {number} uVal — normalised time 0..1
 * @returns {number}
 */
export function spreadScale(uVal) {
  return 0.16 + 0.84 * funnelFactor(uVal);
}

// ── Coil dimensions (scene pixels) ─────────────────────────

// Explicit elongated corkscrew axis (decoupled from slender R_BASE)
export const LEN = 2700;
const LEAN_RAD = (LEAN_DEG * Math.PI) / 180;
export const COS_LEAN = Math.cos(LEAN_RAD);
export const SIN_LEAN = Math.sin(LEAN_RAD);
export const THETA = 2 * Math.PI * TURNS;

/**
 * Axial rise along the helix spine (scene px, negative = upward).
 * Pitch expands smoothly along the funnel so narrow ancient coils form clean 3D loops
 * while wide modern turns spread out with generous breathing room.
 */
function riseY(uVal) {
  const uc = uVal < 0 ? 0 : uVal > 1 ? 1 : uVal;
  return -LEN * (0.35 * uc + 0.65 * Math.pow(uc, 1.65));
}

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

const _boundsCache = (() => {
  const N = 2000;
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  for (let i = 0; i <= N; i++) {
    const p = project(i / N);
    if (p.x < xMin) xMin = p.x;
    if (p.x > xMax) xMax = p.x;
    if (p.y < yMin) yMin = p.y;
    if (p.y > yMax) yMax = p.y;
  }
  return { xMin, xMax, yMin, yMax, cx: (xMin + xMax) / 2, cy: (yMin + yMax) / 2 };
})();

export function getBounds() {
  return _boundsCache;
}