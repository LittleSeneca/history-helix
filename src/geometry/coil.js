// Coil surface geometry — strand paths, cohort sampling, and universal thread descriptors
// with deterministic organic braid seeds and prominence weights.
// No DOM. No canvas drawing. Pure geometry + data allocation.

import { pointOnSurface, R, tMin, tMax } from "./helix.js";
import { computeProminence, strandVisualWeight } from "./prominence.js";
import { SPREAD, THREAD_TYPE_BY_ID, ALL_PEOPLE_CAT_MASK, ALL_SUBCAT_MASK_BY_TYPE } from "../config.js";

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

export function getEra(year) {
  for (const b of ERA_BOUNDS) {
    if (year < b.end) return b.key;
  }
  return "future";
}

// ── Strand points (pure, testable) ──────────────────────────

export function strandPoints(u0, u1, rho, phase, samples = STRAND_SAMPLES) {
  const points = [];
  points.push(pointOnSurface(u0, R(u0) + rho, phase));
  for (let i = 1; i <= samples; i++) {
    const u = u0 + (u1 - u0) * (i / samples);
    points.push(pointOnSurface(u, R(u) + rho, phase));
  }
  return points;
}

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

export function allocCohorts(
  popFn,
  budget,
  floor,
  tStart,
  tEnd,
  cohortWidth = COHORT_WIDTH,
) {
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

  let totalAlloc = 0;
  const fracts = [];

  for (let i = 0; i < cohorts.length; i++) {
    const c = cohorts[i];
    c.raw = (budget * c.pop) / totalPop;
    c.count = Math.max(floor, Math.floor(c.raw));
    totalAlloc += c.count;
    fracts.push({ i, frac: c.raw - c.count });
  }

  let remainder = budget - totalAlloc;
  fracts.sort((a, b) => b.frac - a.frac);

  for (let r = 0; r < remainder && r < fracts.length; r++) {
    cohorts[fracts[r].i].count++;
  }

  return cohorts;
}

// ── Synthetic strand generation ─────────────────────────────

export function generateStrands(cohorts, lifeExpFn, bandPx = SPREAD) {
  const strands = [];

  for (const cohort of cohorts) {
    const cohortPhase = (Math.random() - 0.5) * 0.1;

    for (let i = 0; i < cohort.count; i++) {
      const birthYear =
        cohort.start + Math.random() * (cohort.end - cohort.start);
      const lifeExp = lifeExpFn(birthYear);

      let lifespan;
      do {
        const u1 = Math.random();
        const u2 = Math.random();
        const sigma = 0.25 * lifeExp;
        lifespan =
          lifeExp + sigma * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      } while (lifespan <= 0);

      const deathYear = birthYear + lifespan;
      const u0 = Math.max(0, Math.min(1, (birthYear - tMin) / (tMax - tMin)));
      const u1Clamp = Math.max(
        u0,
        Math.min(1, (deathYear - tMin) / (tMax - tMin)),
      );

      const rho = (Math.random() - 0.5) * 2 * bandPx;
      const era = getEra(birthYear);

      strands.push({
        u0,
        u1: u1Clamp,
        rho,
        cohortPhase,
        era,
        type: "people",
        typeIdx: 0,
      });
    }
  }

  return strands;
}

// ── Shared cylindrical braid + organic noise seed helper ────

function computeBraidCoords(rawHash, bandPx) {
  const mixed = mix32(rawHash);
  const mixed2 = mix32(rawHash ^ 0x517cc1b7);
  const uRad = (mixed & 0xfff) / 4095;
  const uAng = ((mixed >>> 12) & 0xfff) / 4095;
  const uTwist = ((mixed >>> 24) & 0xff) / 255;

  // Secondary independent bits for organic filament curl & feathery outer wisps
  const noiseSeedA = (mixed2 & 0xffff) * 0.019;
  const noiseSeedB = ((mixed2 >>> 16) & 0xffff) * 0.023 + 31.7;
  const uWisp = ((mixed2 >>> 8) & 0xff) / 255;
  // ~16% of outer threads extend slightly further as airy wispy filaments
  const isOuterWisp = uRad > 0.72 && uWisp > 0.84;
  const wispScale = isOuterWisp ? 1.25 + (uWisp - 0.84) * 2.6 : 1.0;

  const braidRadius = bandPx * Math.pow(uRad, 1.25);
  const braidAngle = uAng * 2 * Math.PI;
  const braidTwistScale = 0.65 + 0.70 * uTwist;
  const rho = braidRadius * Math.cos(braidAngle);

  return {
    braidRadius,
    braidAngle,
    braidTwistScale,
    rho,
    radialFrac: uRad,
    noiseSeedA,
    noiseSeedB,
    wispScale,
  };
}

// ── Real-people strand generation (B-3) ─────────────────────

export function peopleStrands(people, tStart, tEnd, bandPx = SPREAD) {
  const strands = [];
  let filtered = 0;

  for (const p of people) {
    if (p.death < tStart || p.birth > tEnd) {
      filtered++;
      continue;
    }

    const u0 = (p.birth - tStart) / (tEnd - tStart);
    const u1 = (p.death - tStart) / (tEnd - tStart);
    const u0c = Math.max(0, Math.min(1, u0));
    const u1c = Math.max(u0c, Math.min(1, u1));

    const rawHash = p._idHash !== undefined ? p._idHash : hashCode(p.id || p.name || "");
    const braid = computeBraidCoords(rawHash, bandPx);
    const cohortPhase = 0;
    const era = getEra(p.birth);
    const sitelinks = p.sitelinks || 25;
    const prominence = computeProminence(sitelinks, "people");
    const visual = strandVisualWeight(prominence, "people");
    const sourceUrl = p.sourceUrl || `https://www.wikidata.org/wiki/${p.qid || ""}`;
    const peopleCatMask = p.cats != null && p.cats > 0 ? p.cats : ALL_PEOPLE_CAT_MASK;

    strands.push({
      u0: u0c,
      u1: u1c,
      rho: braid.rho,
      cohortPhase,
      braidRadius: braid.braidRadius,
      braidAngle: braid.braidAngle,
      braidTwistScale: braid.braidTwistScale,
      radialFrac: braid.radialFrac,
      noiseSeedA: braid.noiseSeedA,
      noiseSeedB: braid.noiseSeedB,
      wispScale: braid.wispScale,
      era,
      type: "people",
      typeIdx: 0,
      peopleCatMask,
      subCatMask: peopleCatMask,
      sitelinks,
      prominence,
      widthScale: visual.widthScale,
      alphaScale: visual.alphaScale,
      tier: visual.tier,
      person: {
        name: p.name,
        qid: p.qid || "",
        birth: p.birth,
        death: p.death,
        ongoing: Boolean(p.ongoing),
        cats: peopleCatMask,
        subcats: peopleCatMask,
        sitelinks,
        sourceUrl,
      },
      entity: {
        type: "people",
        name: p.name,
        qid: p.qid || "",
        start: p.birth,
        end: p.death,
        ongoing: Boolean(p.ongoing),
        cats: peopleCatMask,
        subcats: peopleCatMask,
        sitelinks,
        prominence,
        sourceUrl,
      },
    });
  }

  return { strands, filtered };
}

// ── Universal historical thread generation ──────────────────

export function threadStrands(threads, tStart, tEnd, bandPx = SPREAD) {
  const strands = [];
  let filtered = 0;
  const spanYears = Math.max(1, tEnd - tStart);
  const minVisualDu = 1.2 / spanYears;

  for (const t of threads) {
    const typeMeta = THREAD_TYPE_BY_ID[t.type];
    if (!typeMeta) {
      filtered++;
      continue;
    }
    if (t.end < tStart || t.start > tEnd) {
      filtered++;
      continue;
    }

    let u0 = (t.start - tStart) / spanYears;
    let u1 = (t.end - tStart) / spanYears;
    u0 = Math.max(0, Math.min(1, u0));
    u1 = Math.max(u0, Math.min(1, u1));

    if (u1 - u0 < minVisualDu) {
      const mid = (u0 + u1) * 0.5;
      u0 = Math.max(0, mid - minVisualDu * 0.5);
      u1 = Math.min(1, u0 + minVisualDu);
    }

    const rawHash = t._idHash !== undefined ? t._idHash : hashCode(t.id || `${t.type}:${t.name}`);
    const braid = computeBraidCoords(rawHash, bandPx * 0.94);
    const era = getEra(Math.max(tStart, t.start));
    const sitelinks = t.sitelinks || 15;
    const prominence = computeProminence(sitelinks, t.type);
    const visual = strandVisualWeight(prominence, t.type);
    const sourceUrl = t.sourceUrl || `https://www.wikidata.org/wiki/${t.qid || ""}`;
    const defaultSubMask = ALL_SUBCAT_MASK_BY_TYPE[t.type] ?? 0x3f;
    const subCatMask = t.subcats != null && t.subcats > 0 ? t.subcats : defaultSubMask;

    strands.push({
      u0,
      u1,
      rho: braid.rho,
      cohortPhase: 0,
      braidRadius: braid.braidRadius,
      braidAngle: braid.braidAngle,
      braidTwistScale: braid.braidTwistScale,
      radialFrac: braid.radialFrac,
      noiseSeedA: braid.noiseSeedA,
      noiseSeedB: braid.noiseSeedB,
      wispScale: braid.wispScale,
      era,
      type: t.type,
      typeIdx: typeMeta.index,
      subCatMask,
      sitelinks,
      prominence,
      widthScale: visual.widthScale,
      alphaScale: visual.alphaScale,
      tier: visual.tier,
      entity: {
        type: t.type,
        name: t.name,
        qid: t.qid || "",
        start: t.start,
        end: t.end,
        ongoing: Boolean(t.ongoing),
        subcats: subCatMask,
        sitelinks,
        prominence,
        sourceUrl,
      },
    });
  }

  return { strands, filtered };
}

function mix32(x) {
  x = (x | 0) ^ (x >>> 16);
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}

function hashCode(str) {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}
