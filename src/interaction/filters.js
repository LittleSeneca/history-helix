// Interaction filters — category toggles, era banner, search-jump
// (DESIGN.md §5.3)
//
// Optimized:
// - Precomputed 101-sample spine cache for O(1) era/time-range lookup (zero project() per frame).
// - Pre-sorted lowercase search index with early-exit at 10 results (zero filter+sort per keystroke).

import { getViewCenter, getZoom, jumpTo } from "./viewport.js";
import { u as toU, project, tMin, tMax } from "../geometry/helix.js";

// ── Category filter state ───────────────────────────────────

/** @type {Set<string>} categories currently hidden */
const hiddenCategories = new Set();

/** @type {function|null} callback fired when filters change */
let _onFiltersChanged = null;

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

export function getHiddenCategories() {
  return [...hiddenCategories];
}

export function getCategories(events) {
  const cats = new Set();
  for (const e of events) {
    if (e.category) cats.add(e.category);
  }
  return [...cats].sort();
}

export function onFiltersChanged(cb) {
  _onFiltersChanged = cb;
}

function _fireFiltersChanged() {
  if (_onFiltersChanged) _onFiltersChanged();
}

// ── Precomputed spine samples for era banner ────────────────

const ERA_SAMPLES = 100;
let _spineCoords = null; // Float32Array((ERA_SAMPLES + 1) * 2)

/**
 * Invalidate cached era spine coordinates (call after buildDensityCache(pop)).
 */
export function invalidateEraSpineCache() {
  _spineCoords = null;
}

function _ensureEraSpine() {
  if (_spineCoords) return _spineCoords;
  const coords = new Float32Array((ERA_SAMPLES + 1) * 2);
  for (let i = 0; i <= ERA_SAMPLES; i++) {
    const p = project(i / ERA_SAMPLES);
    coords[i * 2] = p.x;
    coords[i * 2 + 1] = p.y;
  }
  _spineCoords = coords;
  return coords;
}

function _nearestSpineU(cx, cy) {
  const coords = _ensureEraSpine();
  let bestI = 0;
  let bestDist = Infinity;

  for (let i = 0; i <= ERA_SAMPLES; i++) {
    const dx = coords[i * 2] - cx;
    const dy = coords[i * 2 + 1] - cy;
    const dist = dx * dx + dy * dy;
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
  const bestU = _nearestSpineU(center.x, center.y);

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

// ── Search ──────────────────────────────────────────────────

/** @type {Array<{event: object, titleLower: string}>} pre-sorted by sitelinks desc */
let _searchIndex = [];

/**
 * Set the event list for search indexing. Pre-sorts once by sitelinks desc
 * and caches lowercase titles for instant early-exit queries.
 * @param {object[]} events
 */
export function setSearchEvents(events) {
  _searchIndex = events
    .filter((e) => e && e.title)
    .map((event) => ({ event, titleLower: event.title.toLowerCase() }))
    .sort((a, b) => (b.event.sitelinks || 0) - (a.event.sitelinks || 0));
}

/**
 * Search events by name substring. Returns top 10 matches sorted by sitelinks desc.
 * @param {string} query
 * @returns {object[]}
 */
export function searchEvents(query) {
  if (!query || query.length < 2) return [];

  const q = query.toLowerCase();
  const matches = [];
  for (let i = 0; i < _searchIndex.length; i++) {
    const entry = _searchIndex[i];
    if (entry.titleLower.includes(q)) {
      matches.push(entry.event);
      if (matches.length === 10) break;
    }
  }
  return matches;
}

/**
 * Jump the view to a specific event's anchor on the helix.
 */
export function jumpToEvent(event) {
  if (!event || event.year === undefined) return null;

  const up = toU(event.year);
  if (up < 0 || up > 1) return null;

  const p = project(up);
  jumpTo(p.x, p.y);
  return event;
}

// ── Time range display ──────────────────────────────────────

export function getTimeRangeLabel() {
  getZoom();
  const center = getViewCenter();
  const bestU = _nearestSpineU(center.x, center.y);

  const year = Math.round(tMin + bestU * (tMax - tMin));
  const absY = Math.abs(year);
  return year < 0 ? `${absY} BCE` : `${year} CE`;
}
