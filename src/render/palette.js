// Color palettes for History Helix strands:
//   1. Type-coded palettes (default): distinct signature color family per universal
//      thread type (countries=gold, wars=crimson, dynasties=violet, movements=emerald,
//      institutions=cobalt, crises=burnt-amber, people=soft pastel mosaic).
//   2. Classic 64-color individual pastel mosaic (toggleable).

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

// 8-shade subtle tonal micro-palettes per non-people thread type so adjacent threads
// within the same category stay individually legible while keeping clear type identity.
export const TYPE_SHADES = {
  countries:    ["#f2c96b", "#e8b84b", "#dfab3c", "#f4d27c", "#d9a236", "#ecc058", "#e0b044", "#f0c762"],
  wars:         ["#f0685b", "#e65548", "#d94538", "#f4786b", "#cf3c31", "#eb5e50", "#e04c40", "#f26f61"],
  dynasties:    ["#b78ced", "#a678e2", "#9566d6", "#c29bf2", "#8b5cc9", "#ae82e8", "#9d6fdc", "#bc93ef"],
  movements:    ["#63d49e", "#4ec48b", "#3eb57b", "#74dca9", "#36a670", "#58cc94", "#45bc83", "#6bd8a3"],
  institutions: ["#6cb8f0", "#56a8e8", "#4398dc", "#7ec3f5", "#3889cc", "#60b0ec", "#4ca0e2", "#75bdf2"],
  crises:       ["#f09b52", "#e68a3e", "#d97a2e", "#f4a864", "#cc6f26", "#eb9248", "#df8235", "#f2a15a"],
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
 * Deterministic pastel palette index for a person or thread record.
 * @param {{name?:string, birth?:number, start?:number, sourceUrl?:string}|null} entity
 * @returns {number} palette index 0..63
 */
export function colorIndex(entity) {
  if (entity && entity.name) {
    const startYear = entity.birth ?? entity.start ?? "";
    const key = `${entity.name}:${startYear}`;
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
 * Resolve hex color for a strand under the given colorMode ("type" | "pastel").
 * In "type" mode, people keep the soft pastel weave while non-people categories
 * use their dedicated tonal color families.
 *
 * @param {string} threadType - "people" | "countries" | "wars" | ...
 * @param {number} paletteIdx - 0..63
 * @param {"type"|"pastel"} [colorMode="type"]
 * @returns {string}
 */
export function typeColorAt(threadType, paletteIdx, colorMode = "type") {
  if (colorMode === "pastel" || !threadType || threadType === "people") {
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
