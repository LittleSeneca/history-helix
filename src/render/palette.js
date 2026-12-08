// Color palettes for History Helix strands & dots:
//   1. Type-coded palettes (default): EVERY universal thread type — including People —
//      owns a dedicated signature color family with a rich 16-shade lightness/saturation/hue
//      range so individual strands inside a category stay distinct while remaining
//      immediately recognizable by type:
//        - people:       Rose / Pink       (blush → rose → berry)
//        - countries:    Gold / Amber      (champagne → gold → antique bronze)
//        - wars:         Crimson / Red     (coral-red → scarlet → deep ruby)
//        - dynasties:    Violet / Purple   (lavender → amethyst → royal purple)
//        - movements:    Emerald / Green   (mint → emerald → forest jade)
//        - institutions: Cobalt / Blue     (sky-ice → cerulean → deep sapphire)
//        - crises:       Tangerine / Orange(apricot → tangerine → burnt ember)
//   2. Classic 64-color individual pastel mosaic (toggleable via "Color: Pastel").

import { THREAD_TYPE_BY_ID } from "../config.js";

const PASTEL = [
  "#edb6b6", "#f0c1bc", "#f3ccc3", "#efc8b9", "#eccab6", "#f2d7c0", "#efd7b9", "#eddab6",
  "#eddfb6", "#f0e8bc", "#f3f0c3", "#edefb9", "#e5ecb6", "#e7f2c0", "#deefb9", "#d6edb6",
  "#d1edb6", "#d1f0bc", "#d2f3c3", "#c5efb9", "#bdecb6", "#c1f2c0", "#b9efbc", "#b6edbe",
  "#b6edc3", "#bcf0ce", "#c3f3d8", "#b9efd5", "#b6ecd8", "#c0f2e4", "#b9efe4", "#b6ede7",
  "#b6eded", "#bcebf0", "#c3eaf3", "#b9dfef", "#b6d8ec", "#c0daf2", "#b9d0ef", "#b6c8ed",
  "#b6c3ed", "#bcc4f0", "#c3c6f3", "#bab9ef", "#bdb6ec", "#cbc0f2", "#cab9ef", "#ccb6ed",
  "#d1b6ed", "#dbbcf0", "#e4c3f3", "#e3b9ef", "#e5b6ec", "#f0c0f2", "#efb9eb", "#edb6e4",
  "#edb6df", "#f0bcde", "#f3c3de", "#efb9d2", "#ecb6ca", "#f2c0ce", "#efb9c3", "#edb6bb",
];

// 16-shade tonal/hue ranges per thread type (ordered from light to rich/deep,
// indexed deterministically per entity so adjacent threads weave together with
// organic tonal variation inside their category's dedicated color family).
export const TYPE_SHADES = {
  people: [
    "#ffd2e6", "#fcbed9", "#f7a8cb", "#f294be",
    "#ee82b3", "#e870a6", "#e05f9a", "#d6518e",
    "#f5b4ce", "#eb8eb4", "#df6c9e", "#cb4c84",
    "#c04179", "#b33a6f", "#f9c6dc", "#e57aa9",
  ],
  countries: [
    "#ffeb9e", "#fce082", "#f7d368", "#f2c64f",
    "#ebb93a", "#e3ab28", "#d69c1c", "#c78e15",
    "#fae48c", "#f0ca58", "#e6b432", "#cf951a",
    "#be8512", "#ad770e", "#ffdf78", "#e8b838",
  ],
  wars: [
    "#ff9a92", "#fa8076", "#f4685c", "#ee5448",
    "#e64438", "#da362a", "#cb2b20", "#b82218",
    "#fd8c82", "#f05c50", "#e23d31", "#c2261c",
    "#b01e15", "#9e1911", "#f8746a", "#e6483e",
  ],
  dynasties: [
    "#e1c7ff", "#d2aefb", "#c295f6", "#b27ff0",
    "#a36ae8", "#9357df", "#8347d2", "#733ac2",
    "#d9b8fd", "#ba88f3", "#9b60e4", "#7b40ca",
    "#6b33b5", "#5c2aa1", "#caa1f8", "#a46ee8",
  ],
  movements: [
    "#a2f4cc", "#84ebb9", "#68e0a6", "#50d494",
    "#3cc482", "#2db573", "#23a364", "#1b9056",
    "#92f0c2", "#5ad99b", "#33bc7a", "#1f995d",
    "#18864f", "#137544", "#76e6b0", "#3ec484",
  ],
  institutions: [
    "#a6daff", "#88cbff", "#6cbbfa", "#54acf3",
    "#419de8", "#318edc", "#257ecc", "#1d6eb8",
    "#96d2ff", "#5fb3f6", "#3995e2", "#2176c2",
    "#1a65ab", "#155796", "#7ac3fc", "#4ba2eb",
  ],
  crises: [
    "#ffc488", "#fab068", "#f59d4c", "#f08c36",
    "#ea7d24", "#de6f18", "#cf6110", "#bd540a",
    "#fcb976", "#f29440", "#e4761e", "#c65a0d",
    "#b34d08", "#9e4206", "#f8a65a", "#eb812d",
  ],
};

export const TYPE_SWATCH_STOPS = {
  people:       ["#ffd2e6", "#e870a6", "#b33a6f"],
  countries:    ["#ffeb9e", "#e8b838", "#ad770e"],
  wars:         ["#ff9a92", "#e6483e", "#9e1911"],
  dynasties:    ["#e1c7ff", "#a46ee8", "#5c2aa1"],
  movements:    ["#a2f4cc", "#3ec484", "#137544"],
  institutions: ["#a6daff", "#4ba2eb", "#155796"],
  crises:       ["#ffc488", "#eb812d", "#9e4206"],
};

const SIZE = PASTEL.length; // 64

/**
 * Simple string hash — deterministic, stable across reloads.
 * djb2 variant: starts at 5381, shifts left 5 + adds char.
 * @param {string} str
 * @returns {number} non-negative integer hash
 */
function hashCode(str) {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

/**
 * Deterministic palette index (0..63) for a person, thread, or event record.
 * @param {{name?:string, title?:string, birth?:number, start?:number, year?:number, sourceUrl?:string}|null} entity
 * @returns {number} palette index 0..63
 */
export function colorIndex(entity) {
  if (entity && (entity.name || entity.title)) {
    const startYear = entity.birth ?? entity.start ?? entity.year ?? "";
    const key = `${entity.name || entity.title}:${startYear}`;
    return hashCode(key) % SIZE;
  }
  if (entity && entity.sourceUrl) {
    return hashCode(entity.sourceUrl) % SIZE;
  }
  return 0;
}

/**
 * The hex color for a given pastel palette index.
 * @param {number} idx — 0..63
 * @returns {string}
 */
export function colorAt(idx) {
  return PASTEL[idx % SIZE];
}

/**
 * Deterministic hex color for a person/entity in pastel mosaic mode.
 * @param {{name?:string, birth?:number, start?:number, sourceUrl?:string}|null} entity
 * @returns {string}
 */
export function colorFor(entity) {
  return colorAt(colorIndex(entity));
}

/**
 * Resolve hex color for a strand or dot under the given colorMode ("type" | "pastel").
 * In "type" mode, EVERY thread type — including "people" — maps into its own
 * dedicated 16-shade color range. In "pastel" mode, all threads use the 64-color
 * individual pastel mosaic.
 *
 * @param {string} threadType - "people" | "countries" | "wars" | ...
 * @param {number} paletteIdx - 0..63
 * @param {"type"|"pastel"} [colorMode="type"]
 * @returns {string}
 */
export function typeColorAt(threadType, paletteIdx, colorMode = "type") {
  if (colorMode === "pastel") {
    return PASTEL[paletteIdx % SIZE];
  }
  const shades = TYPE_SHADES[threadType];
  if (shades) {
    return shades[paletteIdx % shades.length];
  }
  const meta = THREAD_TYPE_BY_ID[threadType];
  return meta ? meta.color : PASTEL[paletteIdx % SIZE];
}

/**
 * CSS linear-gradient representing the tonal color range of a thread type.
 * @param {string} threadType
 * @returns {string}
 */
export function typeSwatchGradient(threadType) {
  const stops = TYPE_SWATCH_STOPS[threadType];
  if (!stops) return THREAD_TYPE_BY_ID[threadType]?.color || "#d4a853";
  return `linear-gradient(135deg, ${stops[0]}, ${stops[1]} 52%, ${stops[2]})`;
}

/**
 * Parse "#rrggbb" into [r, g, b] bytes (0..255).
 * @param {string} hex
 * @returns {[number, number, number]}
 */
export function hexToRgbBytes(hex) {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

export const PALETTE = PASTEL;
export const PALETTE_SIZE = SIZE;
