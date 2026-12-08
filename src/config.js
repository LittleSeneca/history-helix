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

// Sub-categories for EVERY universal thread type (bit 0..9 matches GPU uint16 `aPeopleCat`/`aSubCat`)
export const THREAD_SUBCATEGORIES = {
  people: PEOPLE_CATEGORIES,
  countries: [
    { id: "empires",   index: 0, bit: 1 << 0, label: "Empires & Colonial Powers",       shortLabel: "Empires" },
    { id: "kingdoms",  index: 1, bit: 1 << 1, label: "Kingdoms & Monarchies",           shortLabel: "Kingdoms" },
    { id: "republics", index: 2, bit: 1 << 2, label: "Republics & City-States",         shortLabel: "Republics" },
    { id: "sovereign", index: 3, bit: 1 << 3, label: "Modern Nation-States",            shortLabel: "Modern States" },
    { id: "ancient",   index: 4, bit: 1 << 4, label: "Ancient & Medieval Polities",     shortLabel: "Ancient & Medieval" },
    { id: "other",     index: 5, bit: 1 << 5, label: "Colonies & Other Polities",       shortLabel: "Other" },
  ],
  wars: [
    { id: "global",      index: 0, bit: 1 << 0, label: "World & Major Interstate Wars", shortLabel: "Interstate Wars" },
    { id: "civil",       index: 1, bit: 1 << 1, label: "Civil & Succession Wars",       shortLabel: "Civil Wars" },
    { id: "revolutions", index: 2, bit: 1 << 2, label: "Revolutions & Rebellions",      shortLabel: "Revolutions" },
    { id: "religious",   index: 3, bit: 1 << 3, label: "Religious Wars & Crusades",     shortLabel: "Religious Wars" },
    { id: "campaigns",   index: 4, bit: 1 << 4, label: "Military Campaigns & Invasions",shortLabel: "Campaigns" },
    { id: "other",       index: 5, bit: 1 << 5, label: "Other Armed Conflicts",         shortLabel: "Other" },
  ],
  dynasties: [
    { id: "civilizations", index: 0, bit: 1 << 0, label: "Ancient Civilizations",           shortLabel: "Civilizations" },
    { id: "royal",         index: 1, bit: 1 << 1, label: "Royal & Imperial Dynasties",      shortLabel: "Dynasties" },
    { id: "houses",        index: 2, bit: 1 << 2, label: "Noble & Ruling Houses",           shortLabel: "Royal Houses" },
    { id: "caliphates",    index: 3, bit: 1 << 3, label: "Caliphates, Sultanates & Shogunates", shortLabel: "Caliphates" },
    { id: "cultures",      index: 4, bit: 1 << 4, label: "Archaeological Cultures",         shortLabel: "Cultures" },
    { id: "other",         index: 5, bit: 1 << 5, label: "Other Lineages & Eras",           shortLabel: "Other" },
  ],
  movements: [
    { id: "religions",  index: 0, bit: 1 << 0, label: "Religions & Denominations",       shortLabel: "Religions" },
    { id: "art",        index: 1, bit: 1 << 1, label: "Art, Architecture & Literature",  shortLabel: "Art & Lit" },
    { id: "philosophy", index: 2, bit: 1 << 2, label: "Philosophy & Scientific Schools", shortLabel: "Philosophy" },
    { id: "political",  index: 3, bit: 1 << 3, label: "Political & Ideological",         shortLabel: "Political" },
    { id: "social",     index: 4, bit: 1 << 4, label: "Social, Cultural & Historical Eras", shortLabel: "Social & Eras" },
    { id: "other",      index: 5, bit: 1 << 5, label: "Other Movements & Schools",       shortLabel: "Other" },
  ],
  institutions: [
    { id: "international", index: 0, bit: 1 << 0, label: "International & Gov Orgs",        shortLabel: "International" },
    { id: "alliances",     index: 1, bit: 1 << 1, label: "Military Alliances & Leagues",    shortLabel: "Alliances" },
    { id: "universities",  index: 2, bit: 1 << 2, label: "Universities & Research Centers", shortLabel: "Universities" },
    { id: "orders",        index: 3, bit: 1 << 3, label: "Religious & Chivalric Orders",    shortLabel: "Orders" },
    { id: "companies",     index: 4, bit: 1 << 4, label: "Chartered & Landmark Companies",  shortLabel: "Companies" },
    { id: "other",         index: 5, bit: 1 << 5, label: "Other Institutions",              shortLabel: "Other" },
  ],
  crises: [
    { id: "pandemics",     index: 0, bit: 1 << 0, label: "Pandemics & Epidemics",         shortLabel: "Pandemics" },
    { id: "famines",       index: 1, bit: 1 << 1, label: "Famines & Droughts",            shortLabel: "Famines" },
    { id: "economic",      index: 2, bit: 1 << 2, label: "Financial & Economic Crises",   shortLabel: "Economic" },
    { id: "humanitarian",  index: 3, bit: 1 << 3, label: "Genocides & Humanitarian",      shortLabel: "Humanitarian" },
    { id: "environmental", index: 4, bit: 1 << 4, label: "Environmental & Volcanic",      shortLabel: "Environmental" },
    { id: "other",         index: 5, bit: 1 << 5, label: "Other Crises & Disasters",      shortLabel: "Other" },
  ],
};

export const THREAD_SUBCATEGORY_BY_TYPE_AND_ID = Object.fromEntries(
  Object.entries(THREAD_SUBCATEGORIES).map(([typeId, list]) => [
    typeId,
    Object.fromEntries(list.map((c) => [c.id, c])),
  ]),
);

export const ALL_SUBCAT_MASK_BY_TYPE = Object.fromEntries(
  Object.entries(THREAD_SUBCATEGORIES).map(([typeId, list]) => [
    typeId,
    (1 << list.length) - 1,
  ]),
);

export const ALL_SUBCAT_MASKS = THREAD_TYPES.map(
  (t) => ALL_SUBCAT_MASK_BY_TYPE[t.id] ?? 0x3f,
);

/**
 * Format any thread's sub-category bitmask into a concise badge string (e.g. "Empires · Ancient & Medieval").
 * Omits "Other" when at least one primary sub-category is set.
 * @param {string} threadType
 * @param {number} mask
 * @param {number} [maxItems=2]
 * @returns {string}
 */
export function formatSubCategories(threadType, mask, maxItems = 2) {
  const list = THREAD_SUBCATEGORIES[threadType];
  const allMask = ALL_SUBCAT_MASK_BY_TYPE[threadType];
  if (!list || !mask || mask === allMask) return "";
  const primary = [];
  for (let i = 0; i < list.length - 1; i++) {
    const c = list[i];
    if ((mask & c.bit) !== 0) primary.push(c.shortLabel);
  }
  if (primary.length > 0) return primary.slice(0, maxItems).join(" · ");
  const last = list[list.length - 1];
  if ((mask & last.bit) !== 0) return last.shortLabel;
  return "";
}

/**
 * Format a person's category bitmask into a short human-readable list (e.g. "Artists · Scientists").
 * Omits "Other" when at least one primary category is present.
 * @param {number} mask
 * @param {number} [maxItems=2]
 * @returns {string}
 */
export function formatPeopleCategories(mask, maxItems = 2) {
  return formatSubCategories("people", mask, maxItems);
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
