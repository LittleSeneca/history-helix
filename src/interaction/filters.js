// Interaction filters — universal thread-type toggles, solo mode, color mode,
// event overlay sync, 3D era banner, and unified thread + event search.

import { getViewCenter, getZoom, getZoomRatio, jumpTo, animateTo } from "./viewport.js";
import { u as toU, noisyProject3D, tMin, tMax } from "../geometry/helix.js";
import {
  THREAD_TYPES,
  THREAD_TYPE_BY_ID,
  ALL_THREAD_TYPES_MASK,
  PEOPLE_CATEGORIES,
  PEOPLE_CATEGORY_BY_ID,
  ALL_PEOPLE_CAT_MASK,
  THREAD_SUBCATEGORIES,
  THREAD_SUBCATEGORY_BY_TYPE_AND_ID,
  ALL_SUBCAT_MASK_BY_TYPE,
  ALL_SUBCAT_MASKS,
} from "../config.js";

// ── Thread-type filter state ────────────────────────────────

/** @type {Set<string>} thread types currently hidden */
const hiddenThreadTypes = new Set();

/** @type {Record<string, Set<string>>} hidden sub-categories keyed by thread type id */
const hiddenSubCategoriesByType = Object.fromEntries(
  THREAD_TYPES.map((t) => [t.id, new Set()]),
);

/** Alias to People's hidden sub-categories set */
const hiddenPeopleCategories = hiddenSubCategoriesByType.people;

/** @type {"type"|"pastel"} */
let _colorMode = "type";

/** @type {boolean} master toggle for SVG event overlay markers */
let _showEventMarkers = true;

/** @type {Set<string>} explicitly hidden SVG event categories */
const hiddenCategories = new Set();

let _onFiltersChanged = null;
let _onThreadFiltersChanged = null;

function _fireFiltersChanged() {
  if (_onFiltersChanged) _onFiltersChanged();
}

function _fireThreadFiltersChanged() {
  if (_onThreadFiltersChanged) _onThreadFiltersChanged();
  if (_onFiltersChanged) _onFiltersChanged();
}

export function onFiltersChanged(cb) {
  _onFiltersChanged = cb;
}

export function onThreadFiltersChanged(cb) {
  _onThreadFiltersChanged = cb;
}

// ── Universal thread-type toggles ───────────────────────────

export function toggleThreadType(typeId) {
  if (!THREAD_TYPE_BY_ID[typeId]) return true;
  let nowVisible;
  if (hiddenThreadTypes.has(typeId)) {
    hiddenThreadTypes.delete(typeId);
    nowVisible = true;
  } else {
    hiddenThreadTypes.add(typeId);
    nowVisible = false;
  }
  _fireThreadFiltersChanged();
  return nowVisible;
}

/**
 * Solo a single thread type (hides all other types). If `typeId` is already
 * the sole visible type, restores all thread types.
 * @param {string} typeId
 * @returns {boolean} true if now soloed on `typeId`, false if restored to all
 */
export function soloThreadType(typeId) {
  if (!THREAD_TYPE_BY_ID[typeId]) return false;
  const isAlreadySolo =
    !hiddenThreadTypes.has(typeId) &&
    hiddenThreadTypes.size === THREAD_TYPES.length - 1;

  hiddenThreadTypes.clear();
  if (!isAlreadySolo) {
    for (const t of THREAD_TYPES) {
      if (t.id !== typeId) hiddenThreadTypes.add(t.id);
    }
  }
  _fireThreadFiltersChanged();
  return !isAlreadySolo;
}

export function showAllThreadTypes() {
  hiddenThreadTypes.clear();
  _fireThreadFiltersChanged();
}

export function isThreadTypeVisible(typeId) {
  return !hiddenThreadTypes.has(typeId);
}

export function getHiddenThreadTypes() {
  return [...hiddenThreadTypes];
}

export function getVisibleThreadTypeMask() {
  let mask = 0;
  for (const t of THREAD_TYPES) {
    if (!hiddenThreadTypes.has(t.id)) {
      mask |= 1 << t.index;
    }
  }
  return mask;
}

export function isSoloedOn(typeId) {
  return (
    !hiddenThreadTypes.has(typeId) &&
    hiddenThreadTypes.size === THREAD_TYPES.length - 1
  );
}

// ── Universal sub-category toggles for ALL 7 thread types ──

export function toggleSubCategory(typeId, subCatId) {
  const byId = THREAD_SUBCATEGORY_BY_TYPE_AND_ID[typeId];
  const set = hiddenSubCategoriesByType[typeId];
  if (!byId || !byId[subCatId] || !set) return true;
  // Selecting a sub-category while its parent thread type is hidden auto-enables that thread type
  if (hiddenThreadTypes.has(typeId)) {
    hiddenThreadTypes.delete(typeId);
  }
  let nowVisible;
  if (set.has(subCatId)) {
    set.delete(subCatId);
    nowVisible = true;
  } else {
    set.add(subCatId);
    nowVisible = false;
  }
  _fireThreadFiltersChanged();
  return nowVisible;
}

export function soloSubCategory(typeId, subCatId) {
  const list = THREAD_SUBCATEGORIES[typeId];
  const byId = THREAD_SUBCATEGORY_BY_TYPE_AND_ID[typeId];
  const set = hiddenSubCategoriesByType[typeId];
  if (!list || !byId || !byId[subCatId] || !set) return false;
  if (hiddenThreadTypes.has(typeId)) {
    hiddenThreadTypes.delete(typeId);
  }
  const isAlreadySolo = !set.has(subCatId) && set.size === list.length - 1;

  set.clear();
  if (!isAlreadySolo) {
    for (const c of list) {
      if (c.id !== subCatId) set.add(c.id);
    }
  }
  _fireThreadFiltersChanged();
  return !isAlreadySolo;
}

export function showAllSubCategories(typeId) {
  if (typeId) {
    const set = hiddenSubCategoriesByType[typeId];
    if (!set) return;
    set.clear();
    if (hiddenThreadTypes.has(typeId)) {
      hiddenThreadTypes.delete(typeId);
    }
  } else {
    for (const t of THREAD_TYPES) {
      hiddenSubCategoriesByType[t.id].clear();
    }
  }
  _fireThreadFiltersChanged();
}

export function hideAllSubCategories(typeId) {
  const list = THREAD_SUBCATEGORIES[typeId];
  const set = hiddenSubCategoriesByType[typeId];
  if (!list || !set) return;
  set.clear();
  for (const c of list) set.add(c.id);
  _fireThreadFiltersChanged();
}

export function getHiddenSubCategories(typeId) {
  const set = hiddenSubCategoriesByType[typeId];
  return set ? [...set] : [];
}

export function getVisibleSubCategoryMask(typeId) {
  const list = THREAD_SUBCATEGORIES[typeId];
  const set = hiddenSubCategoriesByType[typeId];
  if (!list || !set) return 0x3f;
  let mask = 0;
  for (const c of list) {
    if (!set.has(c.id)) mask |= c.bit;
  }
  return mask;
}

export function getVisibleSubCategoryMasks() {
  return THREAD_TYPES.map((t) => getVisibleSubCategoryMask(t.id));
}

export function isSubCategoryFilterActive(typeId) {
  if (typeId) {
    const set = hiddenSubCategoriesByType[typeId];
    return Boolean(set && set.size > 0);
  }
  return THREAD_TYPES.some((t) => hiddenSubCategoriesByType[t.id].size > 0);
}

// ── People category aliases (backward compatibility) ────────

export function togglePeopleCategory(catId) {
  return toggleSubCategory("people", catId);
}

export function soloPeopleCategory(catId) {
  return soloSubCategory("people", catId);
}

export function showAllPeopleCategories() {
  showAllSubCategories("people");
}

export function hideAllPeopleCategories() {
  hideAllSubCategories("people");
}

export function getHiddenPeopleCategories() {
  return getHiddenSubCategories("people");
}

export function getVisiblePeopleCategoryMask() {
  return getVisibleSubCategoryMask("people");
}

export function isPeopleCategoryFilterActive() {
  return isSubCategoryFilterActive("people");
}

// ── Color mode ("type" | "pastel") ──────────────────────────

export function getColorMode() {
  return _colorMode;
}

export function setColorMode(mode) {
  if (mode !== "type" && mode !== "pastel") return;
  if (_colorMode === mode) return;
  _colorMode = mode;
  _fireThreadFiltersChanged();
}

export function toggleColorMode() {
  setColorMode(_colorMode === "type" ? "pastel" : "type");
  return _colorMode;
}

// ── Event marker visibility & category sync ─────────────────

export function areEventMarkersVisible() {
  return _showEventMarkers;
}

export function toggleEventMarkers() {
  _showEventMarkers = !_showEventMarkers;
  _fireFiltersChanged();
  return _showEventMarkers;
}

export function toggleCategory(category) {
  if (hiddenCategories.has(category)) {
    hiddenCategories.delete(category);
    _fireFiltersChanged();
    return true;
  } else {
    hiddenCategories.add(category);
    _fireFiltersChanged();
    return false;
  }
}

export function isCategoryVisible(category) {
  return !hiddenCategories.has(category);
}

/**
 * Effective hidden event categories combining explicit event-category toggles,
 * master event-marker visibility, and hidden thread types' mapped event categories.
 */
export function getHiddenCategories() {
  if (!_showEventMarkers) {
    return ["war", "politics", "science", "exploration", "religion", "culture", "disaster", "economy"];
  }
  const hidden = new Set(hiddenCategories);
  for (const t of THREAD_TYPES) {
    if (hiddenThreadTypes.has(t.id) && t.eventCategories) {
      for (const cat of t.eventCategories) {
        hidden.add(cat);
      }
    }
  }
  return [...hidden];
}

export function getCategories(events) {
  const cats = new Set();
  for (const e of events) {
    if (e.category) cats.add(e.category);
  }
  return [...cats].sort();
}

// ── Precomputed 3D spine samples for era banner ─────────────

const ERA_SAMPLES = 1200;
let _spineCoords3D = null;

export function invalidateEraSpineCache() {
  _spineCoords3D = null;
}

function _ensureEraSpine3D() {
  if (_spineCoords3D) return _spineCoords3D;
  const coords = new Float32Array((ERA_SAMPLES + 1) * 3);
  for (let i = 0; i <= ERA_SAMPLES; i++) {
    const p = noisyProject3D(i / ERA_SAMPLES);
    coords[i * 3] = p.x;
    coords[i * 3 + 1] = p.y;
    coords[i * 3 + 2] = p.z;
  }
  _spineCoords3D = coords;
  return coords;
}

function _nearestSpineU3D(cx, cy, cz = 0) {
  const coords = _ensureEraSpine3D();
  let bestI = 0;
  let bestDist = Infinity;

  for (let i = 0; i <= ERA_SAMPLES; i++) {
    const o = i * 3;
    const dx = coords[o] - cx;
    const dy = coords[o + 1] - cy;
    const dz = coords[o + 2] - cz;
    const dist = dx * dx + dy * dy + dz * dz;
    if (dist < bestDist) {
      bestDist = dist;
      bestI = i;
    }
  }
  return bestI / ERA_SAMPLES;
}

// ── Era banner ──────────────────────────────────────────────

export function getCurrentEra() {
  const center = getViewCenter();
  const bestU = _nearestSpineU3D(center.x, center.y, center.z || 0);

  const year = Math.round(tMin + bestU * (tMax - tMin));
  const eraKey = _eraKeyForYear(year);
  const eraLabel = _eraLabel(eraKey);

  const yearAbs = Math.abs(year);
  const yearLabel = year < 0 ? `${yearAbs} BCE` : `${year} CE`;

  return { label: eraLabel, years: yearLabel, eraKey };
}

function _eraKeyForYear(y) {
  if (y < -3000) return "prehistory";
  if (y < 500) return "ancient";
  if (y < 1500) return "classical";
  if (y < 1800) return "earlyModern";
  if (y < 1950) return "industrial";
  if (y < 2020) return "modern";
  return "future";
}

function _eraLabel(key) {
  const labels = {
    prehistory: "Prehistory",
    ancient: "Ancient Era",
    classical: "Classical Era",
    earlyModern: "Early Modern",
    industrial: "Industrial Age",
    modern: "Modern Era",
    future: "Future",
  };
  return labels[key] || key;
}

// ── Unified Search (Threads + Events) ───────────────────────

let _eventSearchIndex = [];
let _threadSearchIndex = [];

export function setSearchEvents(events) {
  _eventSearchIndex = (events || [])
    .filter((e) => e && e.title)
    .map((event) => ({
      kind: "event",
      item: event,
      title: event.title,
      titleLower: event.title.toLowerCase(),
      year: event.year,
      endYear: null,
      badge: event.category || "event",
      sitelinks: event.sitelinks || 0,
    }))
    .sort((a, b) => b.sitelinks - a.sitelinks);
}

export function setSearchThreads(strands) {
  _threadSearchIndex = (strands || [])
    .filter((s) => s && (s.entity || s.person))
    .map((strand) => {
      const ent = strand.entity || {
        type: "people",
        name: strand.person.name,
        start: strand.person.birth,
        end: strand.person.death,
        ongoing: false,
        sitelinks: 0,
      };
      return {
        kind: "thread",
        item: strand,
        title: ent.name,
        titleLower: ent.name.toLowerCase(),
        year: ent.start,
        endYear: ent.end,
        ongoing: Boolean(ent.ongoing),
        badge: ent.type || "people",
        sitelinks: ent.sitelinks || (ent.type === "people" ? 25 : 10),
      };
    })
    .sort((a, b) => b.sitelinks - a.sitelinks);
}

/**
 * Search both historical threads and events by substring.
 * Returns up to 12 top matches sorted by notability (sitelinks desc).
 */
export function searchCatalog(query) {
  if (!query || query.length < 2) return [];
  const q = query.toLowerCase();
  const matches = [];

  for (let i = 0; i < _threadSearchIndex.length && matches.length < 8; i++) {
    const entry = _threadSearchIndex[i];
    if (entry.titleLower.includes(q)) {
      matches.push(entry);
    }
  }
  for (let i = 0; i < _eventSearchIndex.length && matches.length < 14; i++) {
    const entry = _eventSearchIndex[i];
    if (entry.titleLower.includes(q)) {
      matches.push(entry);
    }
  }

  matches.sort((a, b) => b.sitelinks - a.sitelinks);
  return matches.slice(0, 12);
}

/**
 * Backward-compatible event-only search helper.
 */
export function searchEvents(query) {
  if (!query || query.length < 2) return [];
  const q = query.toLowerCase();
  const matches = [];
  for (let i = 0; i < _eventSearchIndex.length; i++) {
    const entry = _eventSearchIndex[i];
    if (entry.titleLower.includes(q)) {
      matches.push(entry.item);
      if (matches.length === 10) break;
    }
  }
  return matches;
}

/**
 * Smoothly jump the 3D camera to an event's position on the helix.
 * Uses the event's exact 3D dot coordinates `(wx, wy, wz)` when present.
 *
 * @param {object} event
 * @param {{ minZoomRatio?: number }} [opts]
 */
export function jumpToEvent(event, opts = {}) {
  if (!event || event.year === undefined) return null;
  let tx = event.wx;
  let ty = event.wy;
  let tz = event.wz;
  if (tx == null || ty == null || tz == null) {
    const up = toU(event.year);
    if (up < 0 || up > 1) return null;
    const p = noisyProject3D(up);
    tx = p.x;
    ty = p.y;
    tz = p.z;
  }
  const animOpts = { tx, ty, tz, durationMs: 360 };
  if (opts.minZoomRatio && opts.minZoomRatio > 0) {
    const curRatio = getZoomRatio();
    if (curRatio < opts.minZoomRatio) {
      const curZoom = getZoom();
      const base = curZoom / Math.max(1e-6, curRatio);
      animOpts.zoom = base * opts.minZoomRatio;
    }
  }
  animateTo(animOpts);
  return event;
}

/**
 * Smoothly jump the 3D camera to a thread's midpoint on the helix (and ensure its type is visible).
 */
export function jumpToThread(strand) {
  if (!strand) return null;
  let filterChanged = false;
  if (strand.type && hiddenThreadTypes.has(strand.type)) {
    hiddenThreadTypes.delete(strand.type);
    filterChanged = true;
  }
  const tId = strand.type || "people";
  const subMask = strand.subCatMask ?? strand.peopleCatMask;
  if (subMask != null && THREAD_SUBCATEGORIES[tId]) {
    const activeMask = getVisibleSubCategoryMask(tId);
    if ((subMask & activeMask) === 0) {
      const set = hiddenSubCategoriesByType[tId];
      for (const c of THREAD_SUBCATEGORIES[tId]) {
        if ((subMask & c.bit) !== 0) set.delete(c.id);
      }
      filterChanged = true;
    }
  }
  if (filterChanged) {
    _fireThreadFiltersChanged();
  }
  const uMid = Math.max(0, Math.min(1, (strand.u0 + strand.u1) * 0.5));
  const p = noisyProject3D(uMid);
  animateTo({ tx: p.x, ty: p.y, tz: p.z, durationMs: 360 });
  return strand;
}

export function getTimeRangeLabel() {
  getZoom();
  const center = getViewCenter();
  const bestU = _nearestSpineU3D(center.x, center.y, center.z || 0);
  const year = Math.round(tMin + bestU * (tMax - tMin));
  const absY = Math.abs(year);
  return year < 0 ? `${absY} BCE` : `${year} CE`;
}

export { ALL_THREAD_TYPES_MASK, ALL_PEOPLE_CAT_MASK, ALL_SUBCAT_MASKS, ALL_SUBCAT_MASK_BY_TYPE };
