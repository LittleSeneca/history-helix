// Coil surface geometry — strand paths and cohort sampling (DESIGN.md §2.2–2.3)
// Depends on helix.js for the underlying math.
//
// No DOM. No canvas drawing. Pure geometry + data allocation.

import { u as toU, pointOnSurface, R, R_BASE, tMin, tMax } from "./helix.js";
import { BUDGET, colors, SPREAD } from "../config.js";

const FLOOR = 1;
const COHORT_WIDTH = 25;
const STRAND_SAMPLES = 12;

// ── Era → color-key mapping ─────────────────────────────────

const ERA_BOUNDS = [
  { key: "prehistory",  end: -3000 },
  { key: "ancient",     end: 500   },
  { key: "classical",   end: 1500  },
  { key: "earlyModern", end: 1800  },
  { key: "industrial",  end: 1950  },
  { key: "modern",      end: 2020  },
  { key: "future",      end: 2100  },
];

/**
 * Map a year to its era key (matches config.colors keys).
 * @param {number} year
 * @returns {string} era key
 */
export function getEra(year) {
  for (const b of ERA_BOUNDS) {
    if (year < b.end) return b.key;
  }
  return "future";
}

// ── Strand points (pure, testable) ──────────────────────────

/**
 * Compute the polyline points along a strand on the coil surface.
 *
 * @param {number} u0      - start normalized position (0..1)
 * @param {number} u1      - end normalized position (0..1)
 * @param {number} rho     - radial offset in px (relative to R)
 * @param {number} phase   - angular phase offset in radians
 * @param {number} [samples=12] - polyline segment count
 * @returns {{x:number, y:number}[]} array of points
 */
export function strandPoints(u0, u1, rho, phase, samples = STRAND_SAMPLES) {
  const points = [];

  // Start point
  points.push(pointOnSurface(u0, R(u0) + rho, phase));

  // Intermediate points
  for (let i = 1; i <= samples; i++) {
    const u = u0 + (u1 - u0) * (i / samples);
    points.push(pointOnSurface(u, R(u) + rho, phase));
  }

  return points;
}

/**
 * Build a Path2D polyline for the strand. Browser-only (Path2D
 * is not available in Node/vitest).
 *
 * @param {number} u0
 * @param {number} u1
 * @param {number} rho
 * @param {number} phase
 * @param {number} [samples=12]
 * @returns {Path2D}
 */
export function strandPath(u0, u1, rho, phase, samples = STRAND_SAMPLES) {
  const points = strandPoints(u0, u1, rho, phase, samples);
  const path = new Path2D();
  path.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) {
    path.lineTo(points[i].x, points[i].y);
  }
  return path;
}

// ── Cohort allocation ───────────────────────────────────────

/**
 * Allocate strand budget across 25-year cohorts spanning [tMin, tMax].
 * Uses the largest-remainder method for exact conservation.
 * Every cohort gets at least `floor` strands.
 *
 * @param {function(number):number} popFn    - year → population
 * @param {number} budget                    - total strand budget
 * @param {number} floor                     - minimum per cohort
 * @param {number} tStart                    - start year
 * @param {number} tEnd                      - end year
 * @param {number} [cohortWidth=25]          - cohort bin width in years
 * @returns {{start:number, end:number, midpoint:number, pop:number, count:number}[]}
 */
export function allocCohorts(
  popFn,
  budget,
  floor,
  tStart,
  tEnd,
  cohortWidth = COHORT_WIDTH,
) {
  // Build cohort bins aligned to cohortWidth grid
  const cohorts = [];
  const gridStart = Math.floor(tStart / cohortWidth) * cohortWidth;

  for (let t = gridStart; t < tEnd; t += cohortWidth) {
    const midpoint = t + cohortWidth / 2;
    if (midpoint > tEnd) break;
    cohorts.push({
      start: t,
      end: Math.min(t + cohortWidth, tEnd),
      midpoint,
      pop: Math.max(0, popFn(midpoint)),
    });
  }

  const totalPop = cohorts.reduce((s, c) => s + c.pop, 0);

  if (totalPop === 0) {
    for (const c of cohorts) c.count = floor;
    return cohorts;
  }

  // Raw proportional allocation, floored with FLOOR gate
  let totalAlloc = 0;
  const fracts = [];

  for (let i = 0; i < cohorts.length; i++) {
    const c = cohorts[i];
    c.raw = (budget * c.pop) / totalPop;
    c.count = Math.max(floor, Math.floor(c.raw));
    totalAlloc += c.count;
    fracts.push({ i, frac: c.raw - c.count });
  }

  // Largest-remainder: distribute remaining budget
  let remainder = budget - totalAlloc;
  fracts.sort((a, b) => b.frac - a.frac);

  for (let r = 0; r < remainder && r < fracts.length; r++) {
    cohorts[fracts[r].i].count++;
  }

  return cohorts;
}

// ── Strand generation ───────────────────────────────────────

/**
 * Generate individual strand descriptors from cohort allocations.
 *
 * Each strand: { u0, u1, rho, cohortPhase, era }
 *
 * @param {object[]} cohorts      - output of allocCohorts()
 * @param {function(number):number} lifeExpFn - year → life expectancy
 * @param {number} [bandPx=8]     - radial band width in px
 * @returns {object[]}
 */
export function generateStrands(cohorts, lifeExpFn, bandPx = SPREAD) {
  const strands = [];

  for (const cohort of cohorts) {
    // Coherent jitter shared by all strands in this cohort (± ~3°)
    const cohortPhase = (Math.random() - 0.5) * 0.1;

    for (let i = 0; i < cohort.count; i++) {
      const birthYear =
        cohort.start + Math.random() * (cohort.end - cohort.start);
      const lifeExp = lifeExpFn(birthYear);

      // Individual lifespan: Gaussian around lifeExp, σ = 0.25 * lifeExp
      // Box-Muller transform
      let lifespan;
      do {
        const u1 = Math.random();
        const u2 = Math.random();
        const sigma = 0.25 * lifeExp;
        lifespan =
          lifeExp + sigma * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      } while (lifespan <= 0);

      const deathYear = birthYear + lifespan;

      // Clamp u to [0, 1]
      const u0 = Math.max(0, Math.min(1, (birthYear - tMin) / (tMax - tMin)));
      const u1Clamp = Math.max(
        u0,
        Math.min(1, (deathYear - tMin) / (tMax - tMin)),
      );

      // Per-strand radial offset (uniform in [-bandPx, +bandPx])
      const rho = (Math.random() - 0.5) * 2 * bandPx;
      const era = getEra(birthYear);

      strands.push({
        u0,
        u1: u1Clamp,
        rho,
        cohortPhase,
        era,
      });
    }
  }

  return strands;
}

// ── Real-people strand generation (B-3) ─────────────────────

/**
 * Generate strand descriptors from real people data.
 *
 * Each strand: { u0, u1, rho, cohortPhase, era }
 *
 * @param {object[]} people      - array of {birth, death, name, ...}
 * @param {number} tStart         - timeline start year
 * @param {number} tEnd           - timeline end year
 * @param {number} [bandPx=8]    - radial band width in px
 * @returns {{strands: object[], filtered: number}}
 */
export function peopleStrands(people, tStart, tEnd, bandPx = SPREAD) {
  const strands = [];
  let filtered = 0;

  for (const p of people) {
    // Defensive filter: skip people outside the timeline span
    if (p.death < tStart || p.birth > tEnd) {
      filtered++;
      continue;
    }

    const u0 = (p.birth - tStart) / (tEnd - tStart);
    const u1 = (p.death - tStart) / (tEnd - tStart);

    // Clamp to [0, 1]
    const u0c = Math.max(0, Math.min(1, u0));
    const u1c = Math.max(u0c, Math.min(1, u1));

    // Per-strand uncorrelated cylindrical braid coordinates (Murmur3 avalanche mix
    // eliminates the 1000/200 = 5 modular banding that previously split the coil
    // into 5 separate sub-braids).
    const rawHash = p._idHash !== undefined ? p._idHash : hashCode(p.id || p.name || "");
    const mixed = mix32(rawHash);
    const uRad = (mixed & 0xfff) / 4095;             // 12 independent bits → radial core distance
    const uAng = ((mixed >>> 12) & 0xfff) / 4095;    // 12 independent bits → braid cross-section angle
    const uTwist = ((mixed >>> 24) & 0xff) / 255;    // 8 independent bits → organic twist-rate drift
    const braidRadius = bandPx * Math.pow(uRad, 1.25); // luminous braided core feathering out into airy wide halo filaments
    const braidAngle = uAng * 2 * Math.PI;
    const braidTwistScale = 0.65 + 0.70 * uTwist;
    const rho = braidRadius * Math.cos(braidAngle);
    const cohortPhase = 0;                           // keep true birth/death alignment (no prong stagger)
    const era = getEra(p.birth);

    strands.push({
      u0: u0c,
      u1: u1c,
      rho,
      cohortPhase,
      braidRadius,
      braidAngle,
      braidTwistScale,
      era,
      // Person metadata for picking + tooltip (B-4)
      person: {
        name: p.name,
        birth: p.birth,
        death: p.death,
        sourceUrl: p.sourceUrl || `https://www.wikidata.org/wiki/${p.qid || ""}`,
      },
    });
  }

  return { strands, filtered };
}

/**
 * Murmur3 32-bit finalizer avalanche mix — produces independent bitfields
 * so radial and angular strand coordinates have zero modular correlation.
 * @param {number} x
 * @returns {number}
 */
function mix32(x) {
  x = (x | 0) ^ (x >>> 16);
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}

/**
 * Simple string hash for deterministic strand jitter.
 * @param {string} str
 * @returns {number}
 */
function hashCode(str) {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}