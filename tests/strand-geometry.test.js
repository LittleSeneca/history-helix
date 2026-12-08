import { describe, it, expect } from "vitest";
import {
  adaptiveSegmentCount,
  buildStrandGeometry,
  pickStrandAtScene,
} from "../src/geometry/strand-geometry.js";
import { pointOnSurface, R } from "../src/geometry/helix.js";

describe("adaptiveSegmentCount", () => {
  it("returns 1 for degenerate zero-length spans", () => {
    expect(adaptiveSegmentCount(0.5, 0.5)).toBe(1);
  });

  it("scales smoothly between MIN_SEGMENTS (2) and MAX_SEGMENTS (12)", () => {
    const shortSpan = adaptiveSegmentCount(0.5, 0.501);
    const mediumSpan = adaptiveSegmentCount(0.5, 0.517); // ~70 yr on 4026-yr span
    const longSpan = adaptiveSegmentCount(0.0, 0.5);
    expect(shortSpan).toBeGreaterThanOrEqual(2);
    expect(mediumSpan).toBeGreaterThan(shortSpan);
    expect(mediumSpan).toBeLessThanOrEqual(12);
    expect(longSpan).toBe(12);
  });
});

describe("buildStrandGeometry & pickStrandAtScene", () => {
  const sampleStrands = [
    { u0: 0.10, u1: 0.13, rho: -10, cohortPhase: 0.01, person: { name: "Alice", birth: -1600 } },
    { u0: 0.45, u1: 0.48, rho: 5, cohortPhase: -0.02, person: { name: "Bob", birth: -180 } },
    { u0: 0.85, u1: 0.88, rho: 12, cohortPhase: 0.03, person: { name: "Carol", birth: 1420 } },
  ];

  it("matches exact pointOnSurface start and end coordinates", () => {
    const geom = buildStrandGeometry(sampleStrands);
    expect(geom.strandCount).toBe(3);
    expect(geom.segmentCount).toBeGreaterThan(0);

    for (let i = 0; i < sampleStrands.length; i++) {
      const s = sampleStrands[i];
      const pStart = geom.offsets[i];
      const pEnd = geom.offsets[i + 1] - 1;
      const expStart = pointOnSurface(s.u0, R(s.u0) + s.rho, s.cohortPhase);
      const expEnd = pointOnSurface(s.u1, R(s.u1) + s.rho, s.cohortPhase);

      expect(geom.coords[pStart * 2]).toBeCloseTo(expStart.x, 3);
      expect(geom.coords[pStart * 2 + 1]).toBeCloseTo(expStart.y, 3);
      expect(geom.coords[pEnd * 2]).toBeCloseTo(expEnd.x, 3);
      expect(geom.coords[pEnd * 2 + 1]).toBeCloseTo(expEnd.y, 3);
    }
  });

  it("picks the exact strand at its midpoint via the CSR spatial grid", () => {
    const geom = buildStrandGeometry(sampleStrands);

    for (let i = 0; i < sampleStrands.length; i++) {
      const s = sampleStrands[i];
      const uMid = (s.u0 + s.u1) / 2;
      const pt = pointOnSurface(uMid, R(uMid) + s.rho, s.cohortPhase);
      const picked = pickStrandAtScene(geom, pt.x, pt.y, 3.0);
      expect(picked).toBe(i);
    }
  });

  it("returns -1 when querying empty space far from all strands", () => {
    const geom = buildStrandGeometry(sampleStrands);
    expect(pickStrandAtScene(geom, 99999, 99999, 5.0)).toBe(-1);
  });

  it("handles empty strand arrays cleanly", () => {
    const geom = buildStrandGeometry([]);
    expect(geom.strandCount).toBe(0);
    expect(geom.segmentCount).toBe(0);
    expect(pickStrandAtScene(geom, 0, 0, 10)).toBe(-1);
  });

  it("breaks exact coordinate ties in favor of topmost (higher index) strand", () => {
    const overlapping = [
      { u0: 0.5, u1: 0.52, rho: 0, cohortPhase: 0, person: { name: "Lower", birth: 0 } },
      { u0: 0.5, u1: 0.52, rho: 0, cohortPhase: 0, person: { name: "Upper", birth: 0 } },
    ];
    const geom = buildStrandGeometry(overlapping);
    const pt = pointOnSurface(0.51, R(0.51), 0);
    expect(pickStrandAtScene(geom, pt.x, pt.y, 2.0)).toBe(1);
  });

  it("produces uncorrelated single-braid coordinates with no 5-band collapse", async () => {
    const { peopleStrands } = await import("../src/geometry/coil.js");
    const people = Array.from({ length: 500 }, (_, i) => ({
      id: `person-${i}-${(i * 2654435761) >>> 0}`,
      name: `Person ${i}`,
      birth: 1900,
      death: 1975,
    }));
    const { strands } = peopleStrands(people, -2000, 2026, 1150);
    expect(strands.length).toBe(500);

    // Every strand has cylindrical braid coordinates and zero artificial phase stagger
    let sumSin = 0;
    let sumCos = 0;
    const radBins = new Array(10).fill(0);
    for (const s of strands) {
      expect(s.cohortPhase).toBe(0);
      expect(s.braidRadius).toBeGreaterThanOrEqual(0);
      expect(s.braidRadius).toBeLessThanOrEqual(1150);
      expect(s.braidAngle).toBeGreaterThanOrEqual(0);
      expect(s.braidAngle).toBeLessThanOrEqual(2 * Math.PI);
      sumCos += Math.cos(s.braidAngle);
      sumSin += Math.sin(s.braidAngle);
      radBins[Math.min(9, Math.floor((s.braidRadius / 1150) * 10))]++;
    }
    // Mean resultant length of angles should be small (uniform around circle, not clustered)
    const meanResultant = Math.hypot(sumCos, sumSin) / strands.length;
    expect(meanResultant).toBeLessThan(0.15);
    // Outer bins should be smoothly populated (no empty stripe gaps)
    expect(radBins.slice(2).every((c) => c > 10)).toBe(true);
  });
});
