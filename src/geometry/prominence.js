// Historical magnitude & prominence scaling — honest data-driven visual hierarchy.
//
// Translates real Wikidata `sitelinks` (calibrated per thread category so e.g. the
// Black Death ranks as a cataclysmic giant in `crises` without being drowned out by
// modern country articles) into nonlinear stroke width, opacity, glow prominence,
// and SVG event marker size/typography.

// Per-category [floor, ceiling] sitelink ranges grounded in data/*.json distributions
export const PROMINENCE_RANGES = {
  people:       { min: 25, max: 300 },
  crises:       { min: 8,  max: 130 }, // Black Death (130) = 1.00
  wars:         { min: 12, max: 220 }, // WWI (267), WWII (292) = 1.00; Hundred Years' War (128) = 0.56
  countries:    { min: 15, max: 255 }, // Roman Empire (210) = 0.81; major modern states = 1.00
  dynasties:    { min: 10, max: 150 }, // Tang (128) = 0.84; Maya (141) = 0.94; Ancient Greece (181) = 1.00
  movements:    { min: 12, max: 195 }, // Renaissance (190) = 0.97; Enlightenment (162) = 0.82
  institutions: { min: 20, max: 230 }, // UN (337), NATO (244) = 1.00; League of Nations (119) = 0.47
};

const TYPE_WIDTH_BOOST = {
  people:       1.0,
  countries:    1.05,
  wars:         1.18,
  dynasties:    1.08,
  movements:    1.08,
  institutions: 0.98,
  crises:       1.28, // pandemics & plagues pop dramatically when prominent (e.g. Black Death)
};

/**
 * Compute normalized [0, 1] historical prominence for a thread from its sitelinks & type.
 *
 * @param {number} sitelinks
 * @param {string} [type="people"]
 * @returns {number} 0..1
 */
export function computeProminence(sitelinks, type = "people") {
  const sl = Number.isFinite(sitelinks) ? sitelinks : 0;
  const range = PROMINENCE_RANGES[type] || PROMINENCE_RANGES.people;
  const raw = (sl - range.min) / Math.max(1, range.max - range.min);
  if (raw <= 0) return 0;
  if (raw >= 1) return 1;
  return raw;
}

/**
 * Map prominence (0..1) and thread type to stroke width multiplier, opacity scale,
 * and discrete rendering tier (0=minor, 1=notable, 2=major, 3=titan).
 *
 * Superlinear curve ensures unmistakable hierarchy:
 *   - Random medieval noble (people, sl~30, prom~0.02):   width ~0.48×, alpha ~0.34
 *   - Henry David Thoreau  (people, sl=145, prom=0.44):   width ~1.29×, alpha ~0.68
 *   - Alexander the Great  (people, sl=262, prom=0.86):   width ~3.96×, alpha ~0.97
 *   - Charles Darwin       (people, sl=279, prom=0.92):   width ~4.53×, alpha ~0.99
 *   - Black Death          (crises, sl=130, prom=1.00):   width ~8.17×, alpha ~1.00 + glow
 *
 * @param {number} prom - 0..1 prominence
 * @param {string} [type="people"]
 * @returns {{widthScale:number, alphaScale:number, tier:0|1|2|3}}
 */
export function strandVisualWeight(prom, type = "people") {
  const p = prom < 0 ? 0 : prom > 1 ? 1 : prom;
  const isPeople = type === "people";

  let widthScale;
  let alphaScale;

  if (isPeople) {
    widthScale = 0.48 + 4.80 * Math.pow(p, 2.15);
    alphaScale = 0.34 + 0.66 * Math.pow(p, 0.85);
  } else {
    const boost = TYPE_WIDTH_BOOST[type] || 1.0;
    widthScale = (0.58 + 5.80 * Math.pow(p, 1.85)) * boost;
    alphaScale = 0.42 + 0.58 * Math.pow(p, 0.72);
  }

  let tier = 0;
  if (p >= 0.72) tier = 3;      // titans & world-shaking cataclysms (glowing halo + bold core)
  else if (p >= 0.42) tier = 2; // major figures & major historical spans
  else if (p >= 0.18) tier = 1; // notable mid-tier threads
  else tier = 0;                // minor atmospheric background filaments

  return { widthScale, alphaScale, tier };
}

/**
 * Compute visual styling for a point-in-time or landmark SVG event marker based
 * on its Wikidata sitelink count (with disaster/crisis calibration so events like
 * the Black Death render at seismic scale rather than being dwarfed by modern wars).
 *
 * @param {number} sitelinks
 * @param {string} [category=""]
 * @returns {{prom:number, radius:number, haloRadius:number, fontSize:number, fontWeight:string, lineWidth:number, opacity:number}}
 */
export function eventVisualScale(sitelinks, category = "", promOverride = null) {
  const sl = Number.isFinite(sitelinks) ? sitelinks : 10;
  const ceiling = category === "disaster" ? 130 : 200;
  const norm = promOverride != null
    ? Math.max(0, Math.min(1, promOverride))
    : Math.max(0, Math.min(1, (sl - 10) / Math.max(1, ceiling - 10)));
  const curved = Math.pow(norm, 1.3);

  const radius = 1.9 + 5.9 * curved;             // 1.9 px (minor) → 7.8 px (seismic)
  const haloRadius = norm >= 0.30 ? radius * 2.2 : 0;
  const fontSize = 8.8 + 4.7 * curved;           // 8.8 px → 13.5 px
  const fontWeight = norm >= 0.68 ? "700" : norm >= 0.42 ? "600" : "400";
  const lineWidth = 0.45 + 1.05 * curved;        // 0.45 px → 1.50 px
  const opacity = 0.68 + 0.32 * norm;

  return {
    prom: norm,
    radius,
    haloRadius,
    fontSize,
    fontWeight,
    lineWidth,
    opacity,
  };
}

/**
 * Compute continuous prominence [0, 1] for a historical dot (point event or
 * thread milestone), calibrating crisis/disaster events to their own scale and
 * tempering modern ongoing sovereign states so they don't crowd the 1× overview.
 *
 * @param {{sitelinks?:number, category?:string, threadType?:string, ongoing?:boolean}} item
 * @returns {number} 0..1
 */
export function dotProminence(item) {
  const sl = Number.isFinite(item?.sitelinks) ? item.sitelinks : 10;
  const cat = item?.category || "";
  const tType = item?.threadType || "";

  if (tType === "countries" && item?.ongoing) {
    // Modern sovereign states have inflated Wikipedia language counts (~300–430);
    // keep them prominent when zoomed in (~1.5×+) without swamping the 1× overview.
    return Math.max(0, Math.min(0.64, (sl - 40) / 560));
  }
  if (cat === "disaster" || tType === "crises") {
    return Math.max(0, Math.min(1, (sl - 8) / 122));
  }
  if (tType === "dynasties") {
    return Math.max(0, Math.min(0.88, (sl - 10) / 155));
  }
  if (tType === "institutions") {
    return Math.max(0, Math.min(0.82, (sl - 20) / 260));
  }
  if (tType === "movements" || cat === "culture" || cat === "religion") {
    return Math.max(0, Math.min(0.95, (sl - 12) / 190));
  }
  return Math.max(0, Math.min(1, (sl - 8) / 195));
}

/**
 * Zoom ratio (zoom / baseScale) at which a dot of given prominence begins to
 * appear. Bigger events (prom → 1) appear far out (0.65×); smaller events
 * (prom → 0) stay completely hidden until zoomed closely into the helix (~10.5×).
 *
 * @param {number} prom - 0..1
 * @returns {number} minimum zoomRatio
 */
export function dotAppearZoom(prom) {
  const p = prom < 0 ? 0 : prom > 1 ? 1 : prom;
  return 0.65 * Math.pow(16.0, Math.pow(1 - p, 1.35));
}

/**
 * Smooth [0, 1] fade-in opacity factor for a dot at the current zoom ratio.
 * Returns 0 when below appearZoom, smoothly ramping to 1 over a 38% zoom band.
 *
 * @param {number} zoomRatio - current zoom / baseScale
 * @param {number} appearZoom - output of dotAppearZoom(prom)
 * @returns {number} 0..1
 */
export function dotFadeAtZoom(zoomRatio, appearZoom) {
  if (zoomRatio <= appearZoom) return 0;
  const band = Math.max(0.22, appearZoom * 0.38);
  const t = (zoomRatio - appearZoom) / band;
  return t >= 1 ? 1 : t * t * (3 - 2 * t); // smoothstep fade
}
