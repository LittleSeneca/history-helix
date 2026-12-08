// Geometry and render constants — single source of truth (DESIGN.md §2)

export const TURNS = 15;
export const R_BASE = 32;            // slender ancient funnel neck (scene px)
export const DENSITY_GAIN = 1718;    // R(u) flares 55× from R_BASE (32) to 1750 at 2026 CE
export const SPREAD = 1150;          // ~5× wider on-screen billowing thread spread at the top of the funnel
export const LEAN_DEG = 58;
export const SQUASH = 0.46;
export const BUDGET = 60_000;

// Timeline span (astronomical year numbering: BCE = negative, no year zero)
export const tMin = -2000;
export const tMax = 2026;

// Era-based color map (DESIGN.md §5 question 4: color-by-era recommended).
// Keys are era start years (BCE negative, no year zero). Values are CSS hex.
export const colors = {
  prehistory:  "#8b9a8b",  // –10000 .. –3000  (muted sage)
  ancient:     "#c49a6c",  //  –3000 ..   500  (warm clay)
  classical:   "#d4a853",  //    500 ..  1500  (gold)
  earlyModern: "#5a7d9a",  //   1500 ..  1800  (slate blue)
  industrial:  "#4a6b5d",  //   1800 ..  1950  (teal-soot)
  modern:      "#c76b4a",  //   1950 ..  2020  (rust orange)
  future:      "#7a5c8a",  //   2020 ..  2100  (muted violet)
};

// LOD thresholds (DESIGN.md §2.5)
export const LOD_SITELINK_THRESHOLDS = [
  { zoom: 0.0,  min: 100 },
  { zoom: 0.25, min: 50 },
  { zoom: 0.5,  min: 25 },
  { zoom: 0.75, min: 10 },
  { zoom: 1.0,  min: 0 },
];

// Label track layout (DESIGN.md §2.4)
export const TRACK_GAP = 22;
export const LABEL_OFFSET_X = 80;

// ── Accessibility ────────────────────────────────────────────

/**
 * Check whether the user prefers reduced motion.
 * @returns {boolean}
 */
export function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}