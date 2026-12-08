import { describe, it, expect } from "vitest";
import { TURNS, LEAN_DEG, SQUASH, R_BASE, DENSITY_GAIN, SPREAD, BUDGET, colors, tMin, tMax } from "../src/config.js";

describe("config", () => {
  it("exports TURNS = 15", () => {
    expect(TURNS).toBe(15);
  });

  it("exports LEAN_DEG = 58", () => {
    expect(LEAN_DEG).toBe(58);
  });

  it("exports SQUASH = 0.46", () => {
    expect(SQUASH).toBe(0.46);
  });

  it("exports R_BASE = 32", () => {
    expect(R_BASE).toBe(32);
  });

  it("exports DENSITY_GAIN = 1718", () => {
    expect(DENSITY_GAIN).toBe(1718);
  });

  it("exports SPREAD = 1150", () => {
    expect(SPREAD).toBe(1150);
  });

  it("exports BUDGET = 60_000", () => {
    expect(BUDGET).toBe(60_000);
  });

  it("exports tMin = -2000", () => {
    expect(tMin).toBe(-2000);
  });

  it("exports tMax = 2026", () => {
    expect(tMax).toBe(2026);
  });

  it("exports a non-empty colors map", () => {
    expect(colors).toBeDefined();
    expect(typeof colors).toBe("object");
    expect(Object.keys(colors).length).toBeGreaterThan(0);
  });

  it("colors values are valid hex strings", () => {
    for (const [key, value] of Object.entries(colors)) {
      expect(value).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });
});