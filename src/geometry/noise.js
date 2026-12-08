// Deterministic 3D organic noise & data-driven historical turbulence field.
// Pure math — no DOM, no randomness flicker across reloads.
//
// Combines:
//   1. Quintic-interpolated multi-octave 1D fBm lattice noise (aperiodic, smooth)
//   2. Macro helix spine warp (organic radius breathing, gentle 3D sway, phase drift)
//   3. Per-strand filament curl & outer-halo wisps (organic silk-thread meander)
//   4. Historical turbulence field derived from wars & crises density along time u

import { tMin, tMax } from "../config.js";

// ── Deterministic lattice hash & quintic value noise ────────

function _hashInt(n) {
  let x = (n | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967295; // [0, 1]
}

/**
 * Smooth quintic-interpolated 1D value noise in [-1, +1].
 * @param {number} x
 * @returns {number}
 */
export function valueNoise1D(x) {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * f * (f * (f * 6 - 15) + 10); // C2-continuous quintic fade
  const a = _hashInt(i) * 2 - 1;
  const b = _hashInt(i + 1) * 2 - 1;
  return a + (b - a) * u;
}

/**
 * Multi-octave fractional Brownian motion (fBm) in approximately [-1, +1].
 * @param {number} x
 * @param {number} [octaves=3]
 * @returns {number}
 */
export function fbm1D(x, octaves = 3) {
  let sum = 0;
  let amp = 0.56;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise1D(x * freq + o * 137.13);
    norm += amp;
    amp *= 0.48;
    freq *= 2.07;
  }
  return norm > 0 ? sum / norm : 0;
}

// ── Historical turbulence field (wars + crises density) ─────

const TURB_BINS = 400;
/** @type {Float32Array|null} */
let _turbulenceCache = null;

/**
 * Build a smooth normalized [0, 1] historical turbulence curve along u
 * from wars and crises threads (weighted by prominence so events like the
 * Black Death, Thirty Years' War, Napoleonic Wars, and World Wars produce
 * genuine data-driven radial swell & filament turbulence).
 *
 * @param {object[]} threads - array of thread records or strands
 */
export function buildTurbulenceCache(threads) {
  const raw = new Float64Array(TURB_BINS + 1);
  const span = Math.max(1, tMax - tMin);

  if (Array.isArray(threads)) {
    for (let i = 0; i < threads.length; i++) {
      const t = threads[i];
      const type = t.type || t.entity?.type;
      if (type !== "wars" && type !== "crises") continue;

      const start = t.start ?? t.entity?.start;
      const end = t.end ?? t.entity?.end ?? start;
      if (start == null) continue;

      const sl = t.sitelinks ?? t.entity?.sitelinks ?? 15;
      const weight = (type === "crises" ? 1.45 : 1.0) * (0.4 + Math.min(2.5, sl / 60));

      const u0 = Math.max(0, Math.min(1, (start - tMin) / span));
      const u1 = Math.max(u0, Math.min(1, (end - tMin) / span));
      const i0 = Math.floor(u0 * TURB_BINS);
      const i1 = Math.min(TURB_BINS, Math.ceil(u1 * TURB_BINS));
      for (let b = i0; b <= i1; b++) {
        raw[b] += weight;
      }
    }
  }

  // Smooth with a Gaussian kernel (sigma = 2.6 bins ≈ 26 years)
  const smoothed = new Float64Array(TURB_BINS + 1);
  const radius = 8;
  const twoSigmaSq = 2 * 2.6 * 2.6;
  let maxVal = 0;
  for (let i = 0; i <= TURB_BINS; i++) {
    let acc = 0;
    let wSum = 0;
    for (let d = -radius; d <= radius; d++) {
      const j = i + d;
      if (j < 0 || j > TURB_BINS) continue;
      const w = Math.exp(-(d * d) / twoSigmaSq);
      acc += raw[j] * w;
      wSum += w;
    }
    // Log-compress so medieval crises (Black Death) remain visible alongside 20th-century spikes
    const val = Math.log1p(wSum > 0 ? acc / wSum : 0);
    smoothed[i] = val;
    if (val > maxVal) maxVal = val;
  }

  const out = new Float32Array(TURB_BINS + 1);
  const invMax = maxVal > 1e-6 ? 1 / maxVal : 0;
  for (let i = 0; i <= TURB_BINS; i++) {
    out[i] = smoothed[i] * invMax;
  }
  _turbulenceCache = out;
}

export function clearTurbulenceCache() {
  _turbulenceCache = null;
}

/**
 * Query historical turbulence at normalized time u in [0, 1].
 * @param {number} uVal
 * @returns {number} 0..1
 */
export function turbulenceAt(uVal) {
  if (!_turbulenceCache) return 0;
  const uc = uVal < 0 ? 0 : uVal > 1 ? 1 : uVal;
  const pos = uc * TURB_BINS;
  const i0 = Math.floor(pos);
  const i1 = i0 < TURB_BINS ? i0 + 1 : TURB_BINS;
  const frac = pos - i0;
  return _turbulenceCache[i0] + (_turbulenceCache[i1] - _turbulenceCache[i0]) * frac;
}

// ── Macro spine organic warp (shared by spine, rings, events, and strands) ──

/**
 * Evaluate smooth, aperiodic organic deformation of the helix spine at position u.
 * Shared across strands, spine guide, latitude rings, and event markers so every
 * element rides seamlessly on the same organic 3D funnel.
 *
 * @param {number} uVal - normalized time 0..1
 * @param {number} baseRadius - local R(u)
 * @returns {{radiusScale:number, phaseOffset:number, swayX:number, swayY:number, swayZ:number, turbulence:number}}
 */
export function spineWarpAt(uVal, baseRadius) {
  const turb = turbulenceAt(uVal);

  // Organic radial breathing across the 15 turns + crisis/war swell
  const rWave = fbm1D(uVal * 17.5 + 11.3, 3);
  const radiusScale = 1 + 0.11 * rWave + 0.075 * turb;

  // Gentle organic angular phase irregularity so loops never feel CAD-stamped
  const phaseOffset = 0.20 * fbm1D(uVal * 11.7 + 47.7, 3);

  // Subtle 3D centerline meander proportional to local coil radius
  const swayAmp = baseRadius * (0.14 + 0.06 * turb);
  const swayX = swayAmp * fbm1D(uVal * 9.3 + 103.1, 3);
  const swayY = swayAmp * 0.85 * fbm1D(uVal * 8.7 + 219.4, 3);
  const swayZ = swayAmp * fbm1D(uVal * 10.1 + 331.7, 3);

  return {
    radiusScale,
    phaseOffset,
    swayX,
    swayY,
    swayZ,
    turbulence: turb,
  };
}

// ── Per-strand organic filament curl ────────────────────────

/**
 * Evaluate continuous multi-octave organic filament wander for an individual strand
 * at time `uVal`. Outer halo threads curl more freely while high-prominence titans
 * carve bolder, slightly steadier sweeping currents through the mist.
 *
 * @param {number} uVal
 * @param {number} seedA - deterministic float offset (0..1000)
 * @param {number} seedB - deterministic float offset (0..1000)
 * @param {number} localSpread - local braid spread radius (px)
 * @param {number} radialFrac - 0..1 position from core to outer halo
 * @param {number} prominence - 0..1 historical prominence
 * @param {number} turbulence - 0..1 historical turbulence at uVal
 * @param {number} wispScale - 1.0 normal, >1 for occasional airy outer wisps
 * @returns {{dr:number, dz:number, dPhase:number}}
 */
export function strandCurlAt(
  uVal,
  seedA,
  seedB,
  localSpread,
  radialFrac,
  prominence,
  turbulence,
  wispScale = 1.0,
) {
  // High-prominence figures/events stay slightly steadier & more commanding;
  // background and outer-halo threads curl and fray more organically.
  const poise = 1.0 - 0.42 * prominence;
  const haloBoost = 0.55 + 0.75 * radialFrac;
  const turbBoost = 1.0 + 0.42 * turbulence;
  const amp = localSpread * 0.34 * poise * haloBoost * turbBoost * wispScale;

  // Two-scale smooth silky organic curl along the strand's arc (frequencies tuned
  // well below polyline sampling rate so outer wisps & multi-century spans never kink)
  const nR = 0.72 * valueNoise1D(uVal * 18 + seedA) + 0.28 * valueNoise1D(uVal * 34 + seedB * 1.37);
  const nZ = 0.72 * valueNoise1D(uVal * 17 + seedB) + 0.28 * valueNoise1D(uVal * 32 + seedA * 1.61);
  const nP = valueNoise1D(uVal * 14 + seedA + seedB);

  return {
    dr: amp * nR,
    dz: amp * 0.92 * nZ,
    dPhase: 0.08 * poise * turbBoost * nP,
  };
}
