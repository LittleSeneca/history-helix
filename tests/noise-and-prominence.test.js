import { describe, it, expect, afterEach } from "vitest";
import {
  valueNoise1D,
  fbm1D,
  buildTurbulenceCache,
  clearTurbulenceCache,
  turbulenceAt,
  spineWarpAt,
  strandCurlAt,
} from "../src/geometry/noise.js";
import {
  computeProminence,
  strandVisualWeight,
  eventVisualScale,
  dotProminence,
  dotAppearZoom,
  dotFadeAtZoom,
} from "../src/geometry/prominence.js";
import { buildDotCatalog } from "../src/render/dots.js";
import { TYPE_SHADES, typeColorAt } from "../src/render/palette.js";
import { project3D, noisyProject3D, R } from "../src/geometry/helix.js";
import { peopleStrands, threadStrands } from "../src/geometry/coil.js";
import { buildStrandGeometry, sampleStrand3DAtU } from "../src/geometry/strand-geometry.js";
import { THREAD_TYPES, tMin, tMax } from "../src/config.js";

afterEach(() => {
  clearTurbulenceCache();
});

describe("prominence & magnitude scaling", () => {
  it("scales Alexander the Great and Darwin much thicker than Thoreau and random medieval nobles", () => {
    const noble = strandVisualWeight(computeProminence(30, "people"), "people");
    const thoreau = strandVisualWeight(computeProminence(145, "people"), "people");
    const alexander = strandVisualWeight(computeProminence(262, "people"), "people");
    const darwin = strandVisualWeight(computeProminence(279, "people"), "people");

    expect(thoreau.widthScale).toBeGreaterThan(noble.widthScale * 2);
    expect(alexander.widthScale).toBeGreaterThan(thoreau.widthScale * 2.5);
    expect(darwin.widthScale).toBeGreaterThan(thoreau.widthScale * 3.0);
    expect(darwin.widthScale).toBeGreaterThan(noble.widthScale * 8.0);
    expect(darwin.tier).toBe(3);
    expect(alexander.tier).toBe(3);
    expect(noble.tier).toBe(0);
    expect(darwin.alphaScale).toBeGreaterThan(noble.alphaScale * 2);
  });

  it("scales the Black Death dramatically larger than a random medieval noble or minor event", () => {
    const noble = strandVisualWeight(computeProminence(30, "people"), "people");
    const blackDeath = strandVisualWeight(computeProminence(130, "crises"), "crises");

    expect(blackDeath.tier).toBe(3);
    expect(blackDeath.widthScale).toBeGreaterThan(noble.widthScale * 12);

    const minorEvent = eventVisualScale(12, "politics");
    const blackDeathEvent = eventVisualScale(130, "disaster");
    const ww2Event = eventVisualScale(292, "war");

    expect(blackDeathEvent.radius).toBeGreaterThan(minorEvent.radius * 3);
    expect(blackDeathEvent.haloRadius).toBeGreaterThan(blackDeathEvent.radius);
    expect(blackDeathEvent.fontSize).toBeGreaterThan(minorEvent.fontSize + 3);
    expect(ww2Event.radius).toBeGreaterThan(minorEvent.radius * 3.5);
  });

  it("carries per-strand prominence & width buffers through coil and buildStrandGeometry", () => {
    const people = [
      { id: "n1", name: "Random Medieval Noble", birth: 1320, death: 1368, sitelinks: 28 },
      { id: "t1", name: "Henry David Thoreau", birth: 1817, death: 1862, sitelinks: 145 },
      { id: "d1", name: "Charles Darwin", birth: 1809, death: 1882, sitelinks: 279 },
    ];
    const threads = [
      { id: "bd", name: "Black Death", qid: "Q42005", type: "crises", start: 1346, end: 1352, sitelinks: 130 },
    ];
    const pStrands = peopleStrands(people, tMin, tMax).strands;
    const tStrands = threadStrands(threads, tMin, tMax).strands;
    const geom = buildStrandGeometry(pStrands.concat(tStrands));

    expect(geom.strandWidth.length).toBe(4);
    expect(geom.segStyle.length).toBe(geom.segmentCount * 3);
    expect(geom.strandWidth[2]).toBeGreaterThan(geom.strandWidth[1] * 2.5); // Darwin > Thoreau
    expect(geom.strandWidth[3]).toBeGreaterThan(geom.strandWidth[0] * 12);  // Black Death >> noble
  });
});

describe("organic 3D noise & historical turbulence", () => {
  it("valueNoise1D and fbm1D are deterministic, bounded, and continuous", () => {
    expect(valueNoise1D(12.345)).toBe(valueNoise1D(12.345));
    expect(fbm1D(7.89, 3)).toBe(fbm1D(7.89, 3));

    for (let i = 0; i < 100; i++) {
      const x = i * 0.13;
      const v = valueNoise1D(x);
      const f = fbm1D(x, 3);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
      expect(f).toBeGreaterThanOrEqual(-1.05);
      expect(f).toBeLessThanOrEqual(1.05);
    }

    // Continuity check: adjacent points differ smoothly
    const diff = Math.abs(fbm1D(5.001, 3) - fbm1D(5.000, 3));
    expect(diff).toBeLessThan(0.05);
  });

  it("noisyProject3D introduces organic 3D deviation from the uniform mathematical helix", () => {
    let totalDelta = 0;
    for (let i = 1; i <= 20; i++) {
      const u = i / 21;
      const base = project3D(u);
      const warped = noisyProject3D(u);
      totalDelta += Math.hypot(warped.x - base.x, warped.y - base.y, warped.z - base.z);
    }
    expect(totalDelta / 20).toBeGreaterThan(5);
  });

  it("historical turbulence field peaks during crisis/war epochs", () => {
    const threads = [
      { type: "crises", start: 1346, end: 1352, sitelinks: 130 },
      { type: "wars", start: 1939, end: 1945, sitelinks: 292 },
    ];
    buildTurbulenceCache(threads);

    const uQuiet = (-1000 - tMin) / (tMax - tMin);
    const uBlackDeath = (1349 - tMin) / (tMax - tMin);
    const uWW2 = (1942 - tMin) / (tMax - tMin);

    expect(turbulenceAt(uBlackDeath)).toBeGreaterThan(turbulenceAt(uQuiet) + 0.3);
    expect(turbulenceAt(uWW2)).toBeGreaterThan(turbulenceAt(uQuiet) + 0.5);

    const warpQuiet = spineWarpAt(uQuiet, R(uQuiet));
    const warpWW2 = spineWarpAt(uWW2, R(uWW2));
    expect(warpWW2.turbulence).toBeGreaterThan(warpQuiet.turbulence);
  });

  it("strandCurlAt produces stronger curl for outer halo threads and calmer poise for titans", () => {
    const minorOuter = strandCurlAt(0.7, 12.3, 45.6, 500, 0.95, 0.05, 0.5, 1.3);
    const titanCore = strandCurlAt(0.7, 12.3, 45.6, 500, 0.25, 0.95, 0.5, 1.0);
    const magOuter = Math.hypot(minorOuter.dr, minorOuter.dz);
    const magTitan = Math.hypot(titanCore.dr, titanCore.dz);
    expect(magOuter).toBeGreaterThan(magTitan * 2);
  });
});

describe("zoom-progressive discrete dot LOD (bigger events appear further out)", () => {
  it("assigns strictly lower appearZoom to larger discrete events than smaller events", () => {
    const z911 = dotAppearZoom(dotProminence({ sitelinks: 172, category: "disaster" }));
    const zRelativity = dotAppearZoom(dotProminence({ sitelinks: 130, category: "science" }));
    const zWaterloo = dotAppearZoom(dotProminence({ sitelinks: 95, category: "war" }));
    const zHastings = dotAppearZoom(dotProminence({ sitelinks: 50, category: "war" }));
    const zMinor = dotAppearZoom(dotProminence({ sitelinks: 10, category: "war" }));

    // Seismic discrete landmarks visible at or below 1× overview
    expect(z911).toBeLessThanOrEqual(1.0);
    expect(zRelativity).toBeLessThanOrEqual(1.0);
    // Monotonic progressive disclosure as zoom increases
    expect(z911).toBeLessThan(zWaterloo);
    expect(zRelativity).toBeLessThan(zWaterloo);
    expect(zWaterloo).toBeLessThan(zHastings);
    expect(zHastings).toBeLessThan(zMinor);
    // Smallest events remain hidden until deep zoom
    expect(zMinor).toBeGreaterThan(7.0);
  });

  it("dotFadeAtZoom smoothly ramps from 0 below appearZoom to 1 above", () => {
    const az = 2.0;
    expect(dotFadeAtZoom(1.0, az)).toBe(0);
    expect(dotFadeAtZoom(2.0, az)).toBe(0);
    const mid = dotFadeAtZoom(2.35, az);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    expect(dotFadeAtZoom(4.0, az)).toBe(1);
  });

  it("buildDotCatalog includes ONLY discrete events and excludes countries & unfolding crises (lines, not dots)", () => {
    const events = [
      { id: "e1", title: "World War I", year: 1918, category: "war", sitelinks: 265, qid: "Q361" },
      { id: "e2", title: "Printing press", year: 1440, category: "science", sitelinks: 80, qid: "Q144334" },
      { id: "e3", title: "Minor Skirmish", year: 1312, category: "war", sitelinks: 10, qid: "Q999999" },
    ];
    const threads = [
      { name: "World War I", qid: "Q361", type: "wars", start: 1914, end: 1918, sitelinks: 267 },
      { name: "Black Death", qid: "Q42005", type: "crises", start: 1346, end: 1352, sitelinks: 130 },
      { name: "United States", qid: "Q30", type: "countries", start: 1784, end: 2026, ongoing: true, sitelinks: 420 },
      { name: "Tang dynasty", qid: "Q9683", type: "dynasties", start: 618, end: 907, sitelinks: 128 },
    ];
    const cat = buildDotCatalog(events, threads);
    // Countries, dynasties, multi-year wars, and unfolding crises (Black Death) must NOT become dots
    expect(cat.length).toBe(2);
    expect(cat.map((d) => d.title)).toEqual(["Printing press", "Minor Skirmish"]);
    expect(cat.some((d) => d.qid === "Q30" || d.qid === "Q42005" || d.qid === "Q361")).toBe(false);
    expect(cat[0].appearZoom).toBeLessThan(cat[1].appearZoom);
  });

  it("anchors linked events bit-exact onto their parent 3D strand lines (Gutenberg, Michelangelo, USA)", () => {
    const people = [
      { id: "p-gut", name: "Johannes Gutenberg", qid: "Q8958", birth: 1400, death: 1468, sitelinks: 185 },
      { id: "p-mich", name: "Michelangelo", qid: "Q5592", birth: 1475, death: 1564, sitelinks: 215 },
    ];
    const threads = [
      { id: "t-us", name: "United States", qid: "Q30", type: "countries", start: 1784, end: 2026, ongoing: true, sitelinks: 420 },
    ];
    const strands = peopleStrands(people, tMin, tMax).strands.concat(threadStrands(threads, tMin, tMax).strands);
    const geom = buildStrandGeometry(strands);

    const events = [
      { id: "ev-press", title: "Printing press", year: 1440, category: "science", sitelinks: 80, qid: "Q144334", parentQid: "Q8958" },
      { id: "ev-sistine", title: "Sistine Chapel ceiling", year: 1508, category: "culture", sitelinks: 35, qid: "Q844675", parentQid: "Q5592" },
      { id: "ev-911", title: "September 11 attacks", year: 2001, category: "disaster", sitelinks: 172, qid: "Q10806", parentQid: "Q30" },
    ];

    const cat = buildDotCatalog(events, threads, strands, geom);
    const press = cat.find((d) => d.qid === "Q144334");
    const sistine = cat.find((d) => d.qid === "Q844675");
    const nine11 = cat.find((d) => d.qid === "Q10806");

    expect(press.parentLinked).toBe(true);
    expect(press.parentName).toBe("Johannes Gutenberg");
    expect(press.parentType).toBe("people");
    expect(press.typeIdx).toBe(0);
    expect(TYPE_SHADES.people).toContain(press.color);

    const gutPt = sampleStrand3DAtU(geom, strands, press.parentStrandIdx, press.u);
    expect(Math.hypot(press.wx - gutPt.x, press.wy - gutPt.y, press.wz - gutPt.z)).toBeCloseTo(0, 6);

    expect(sistine.parentLinked).toBe(true);
    expect(sistine.parentName).toBe("Michelangelo");
    expect(TYPE_SHADES.people).toContain(sistine.color);

    expect(nine11.parentLinked).toBe(true);
    expect(nine11.parentName).toBe("United States");
    expect(nine11.parentType).toBe("countries");
    expect(nine11.typeIdx).toBe(1);
    expect(TYPE_SHADES.countries).toContain(nine11.color);

    const usPt = sampleStrand3DAtU(geom, strands, nine11.parentStrandIdx, nine11.u);
    expect(Math.hypot(nine11.wx - usPt.x, nine11.wy - usPt.y, nine11.wz - usPt.z)).toBeCloseTo(0, 6);
  });

  it("assigns every thread type (including People) its own distinct multi-shade color range", () => {
    const allSeen = new Set();
    for (const t of THREAD_TYPES) {
      const shades = TYPE_SHADES[t.id];
      expect(Array.isArray(shades)).toBe(true);
      expect(shades.length).toBeGreaterThanOrEqual(12);

      const uniqueInType = new Set();
      for (let i = 0; i < 32; i++) {
        const hex = typeColorAt(t.id, i, "type");
        expect(shades).toContain(hex);
        uniqueInType.add(hex);
      }
      // Rich tonal range within each category
      expect(uniqueInType.size).toBeGreaterThanOrEqual(12);

      // Zero color overlap between distinct thread categories
      for (const hex of uniqueInType) {
        expect(allSeen.has(hex)).toBe(false);
        allSeen.add(hex);
      }
    }
  });
});
