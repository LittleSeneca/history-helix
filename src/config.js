// Geometry, thread-type taxonomy, and render constants — single source of truth

export const TURNS = 15;
export const R_BASE = 32;            // slender ancient funnel neck (scene px)
export const DENSITY_GAIN = 1718;    // R(u) flares 55× from R_BASE (32) to 1750 at 2026 CE
export const SPREAD = 1150;          // billowing thread spread at the top of the funnel
export const LEAN_DEG = 58;
export const SQUASH = 0.46;
export const BUDGET = 60_000;

// Timeline span (signed-year numbering: BCE = negative, no year zero)
export const tMin = -2000;
export const tMax = 2026;

// Universal thread types (index 0..6 matches GPU bitmask bit positions)
export const THREAD_TYPES = [
  {
    id: "people",
    index: 0,
    label: "People",
    shortLabel: "People",
    color: "#e878ab",
    widthScale: 1.0,
    alphaScale: 0.78,
    eventCategories: [],
  },
  {
    id: "countries",
    index: 1,
    label: "Countries & Empires",
    shortLabel: "Countries",
    color: "#e8b838",
    widthScale: 1.9,
    alphaScale: 0.94,
    eventCategories: ["politics"],
  },
  {
    id: "wars",
    index: 2,
    label: "Wars & Conflicts",
    shortLabel: "Wars",
    color: "#e6483e",
    widthScale: 2.0,
    alphaScale: 0.96,
    eventCategories: ["war"],
  },
  {
    id: "dynasties",
    index: 3,
    label: "Dynasties & Civilizations",
    shortLabel: "Dynasties",
    color: "#a46ee8",
    widthScale: 1.85,
    alphaScale: 0.94,
    eventCategories: [],
  },
  {
    id: "movements",
    index: 4,
    label: "Movements & Religions",
    shortLabel: "Movements",
    color: "#3ec484",
    widthScale: 1.8,
    alphaScale: 0.92,
    eventCategories: ["religion", "culture", "science"],
  },
  {
    id: "institutions",
    index: 5,
    label: "Institutions & Alliances",
    shortLabel: "Institutions",
    color: "#4ba2eb",
    widthScale: 1.8,
    alphaScale: 0.92,
    eventCategories: ["economy", "exploration"],
  },
  {
    id: "crises",
    index: 6,
    label: "Pandemics & Crises",
    shortLabel: "Crises",
    color: "#eb812d",
    widthScale: 2.0,
    alphaScale: 0.96,
    eventCategories: ["disaster"],
  },
];

export const THREAD_TYPE_BY_ID = Object.fromEntries(
  THREAD_TYPES.map((t) => [t.id, t]),
);

export const ALL_THREAD_TYPES_MASK = (1 << THREAD_TYPES.length) - 1;

// People occupation categories (bit 0..9 matches GPU uint16 bitmask `aPeopleCat`)
export const PEOPLE_CATEGORIES = [
  { id: "leaders",      index: 0, bit: 1 << 0, label: "World Leaders & Royalty", shortLabel: "World Leaders" },
  { id: "scientists",   index: 1, bit: 1 << 1, label: "Scientists & Inventors",  shortLabel: "Scientists" },
  { id: "artists",      index: 2, bit: 1 << 2, label: "Artists & Architects",    shortLabel: "Artists" },
  { id: "philosophers", index: 3, bit: 1 << 3, label: "Philosophers & Thinkers", shortLabel: "Philosophers" },
  { id: "writers",      index: 4, bit: 1 << 4, label: "Writers & Poets",         shortLabel: "Writers" },
  { id: "musicians",    index: 5, bit: 1 << 5, label: "Musicians & Performers",  shortLabel: "Musicians" },
  { id: "military",     index: 6, bit: 1 << 6, label: "Military & Explorers",    shortLabel: "Military" },
  { id: "religious",    index: 7, bit: 1 << 7, label: "Religious Figures",       shortLabel: "Religious" },
  { id: "athletes",     index: 8, bit: 1 << 8, label: "Athletes",                shortLabel: "Athletes" },
  { id: "other",        index: 9, bit: 1 << 9, label: "Business, Law & Other",   shortLabel: "Other" },
];

export const PEOPLE_CATEGORY_BY_ID = Object.fromEntries(
  PEOPLE_CATEGORIES.map((c) => [c.id, c]),
);

export const ALL_PEOPLE_CAT_MASK = (1 << PEOPLE_CATEGORIES.length) - 1;

/**
 * Format a person's category bitmask into a short human-readable list (e.g. "Artists · Scientists").
 * Omits "Other" when at least one primary category is present.
 * @param {number} mask
 * @param {number} [maxItems=2]
 * @returns {string}
 */
export function formatPeopleCategories(mask, maxItems = 2) {
  if (!mask || mask === ALL_PEOPLE_CAT_MASK) return "";
  const primary = [];
  for (let i = 0; i < PEOPLE_CATEGORIES.length - 1; i++) {
    const c = PEOPLE_CATEGORIES[i];
    if ((mask & c.bit) !== 0) primary.push(c.shortLabel);
  }
  if (primary.length > 0) return primary.slice(0, maxItems).join(" · ");
  if ((mask & PEOPLE_CATEGORIES[PEOPLE_CATEGORIES.length - 1].bit) !== 0) {
    return PEOPLE_CATEGORIES[PEOPLE_CATEGORIES.length - 1].shortLabel;
  }
  return "";
}

// Era-based color map (DESIGN.md §5 question 4).
export const colors = {
  prehistory:  "#8b9a8b",  // –10000 .. –3000  (muted sage)
  ancient:     "#c49a6c",  //  –3000 ..   500  (warm clay)
  classical:   "#d4a853",  //    500 ..  1500  (gold)
  earlyModern: "#5a7d9a",  //   1500 ..  1800  (slate blue)
  industrial:  "#4a6b5d",  //   1800 ..  1950  (teal-soot)
  modern:      "#c76b4a",  //   1950 ..  2020  (rust orange)
  future:      "#7a5c8a",  //   2020 ..  2100  (muted violet)
};

// Logarithmic LOD thresholds for discrete events (mapped against log2(zoom / baseScale) / log2(24))
export const LOD_SITELINK_THRESHOLDS = [
  { zoom: 0.0,  min: 80 },  // 1.0× overview: iconic discrete landmarks (Printing press, Relativity, Mona Lisa, 9/11, Apollo 11, Waterloo)
  { zoom: 0.12, min: 58 },  // ~1.5× zoom: major battles, treaties, disasters, masterpieces
  { zoom: 0.24, min: 40 },  // ~2.1× zoom: notable regional events & breakthroughs
  { zoom: 0.38, min: 26 },  // ~3.3× zoom: detailed century events
  { zoom: 0.54, min: 16 },  // ~5.6× zoom: dense decade history
  { zoom: 0.72, min: 10 },  // ~9.8× zoom: micro-history events
  { zoom: 0.88, min: 0 },   // ~16×+ zoom: every discrete event in view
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
