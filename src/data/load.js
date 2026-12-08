// Data loading and interpolation layer (DESIGN.md §3.2)
//
// Fetches compact columnar datasets first (/data/*.compact.json, >20x smaller over the wire)
// with automatic fallback to canonical /data/*.json.

import { ALL_PEOPLE_CAT_MASK, ALL_SUBCAT_MASK_BY_TYPE } from "../config.js";

/* global __DATA_VERSIONS__ */
function _dataUrl(file) {
  const map = typeof __DATA_VERSIONS__ !== "undefined" ? __DATA_VERSIONS__ : null;
  const v = map && map[file];
  return v ? `/data/${file}?v=${v}` : `/data/${file}`;
}

let _popYears = null;
let _popValues = null;
let _leYears = null;
let _leValues = null;

function _hydrateSeries(years, values) {
  const n = years.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = { year: years[i], value: values[i] };
  }
  return out;
}

/**
 * Fetch and cache the demographics dataset.
 * @returns {Promise<object>}
 */
export async function loadDemographics() {
  try {
    const resp = await fetch(_dataUrl("demographics.compact.json"));
    if (resp.ok) {
      const data = await resp.json();
      if (data && data.v === 1 && Array.isArray(data.pop) && Array.isArray(data.le)) {
        _popYears = data.pop[0];
        _popValues = data.pop[1];
        _leYears = data.le[0];
        _leValues = data.le[1];
        return {
          population: _hydrateSeries(_popYears, _popValues),
          lifeExpectancy: _hydrateSeries(_leYears, _leValues),
        };
      }
    }
  } catch {
    // fall back to full JSON
  }

  const resp = await fetch("/data/demographics.json");
  if (!resp.ok) {
    throw new Error(`Failed to load demographics: ${resp.status}`);
  }
  const data = await resp.json();

  _popYears = data.population.map((r) => r.year);
  _popValues = data.population.map((r) => r.value);
  _leYears = data.lifeExpectancy.map((r) => r.year);
  _leValues = data.lifeExpectancy.map((r) => r.value);

  return data;
}

// ── Linear interpolation helpers ────────────────────────────

function lerpArrays(years, values, year) {
  const len = years ? years.length : 0;
  if (len === 0) return 0;

  if (year <= years[0]) return values[0];
  if (year >= years[len - 1]) return values[len - 1];

  let lo = 0;
  let hi = len - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (years[mid] <= year) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const t = (year - years[lo]) / (years[hi] - years[lo]);
  return values[lo] + t * (values[hi] - values[lo]);
}

export function pop(year) {
  if (!_popYears) {
    throw new Error("Demographics not loaded. Call loadDemographics() first.");
  }
  return lerpArrays(_popYears, _popValues, year);
}

export function lifeExp(year) {
  if (!_leYears) {
    throw new Error("Demographics not loaded. Call loadDemographics() first.");
  }
  return lerpArrays(_leYears, _leValues, year);
}

export function isLoaded() {
  return _popYears !== null && _leYears !== null;
}

// ── People data (real individuals, B-3) ─────────────────────

let _people = null;

/**
 * Fetch and cache the people dataset (prefers compact columnar payload).
 * @returns {Promise<object[]>}
 */
export async function loadPeople() {
  try {
    const resp = await fetch(_dataUrl("people.compact.json"));
    if (resp.ok) {
      const data = await resp.json();
      if (data && data.v === 1 && Array.isArray(data.names)) {
        const { names, qids, births, spans, sitelinks, ongoing, cats, hashes } = data;
        const n = names.length;
        const people = new Array(n);
        for (let i = 0; i < n; i++) {
          const birth = births[i];
          const qRaw = qids[i];
          const qid = typeof qRaw === "number" ? `Q${qRaw}` : qRaw;
          people[i] = {
            name: names[i],
            qid,
            birth,
            death: birth + spans[i],
            ongoing: ongoing ? Boolean(ongoing[i]) : false,
            cats: cats ? cats[i] : ALL_PEOPLE_CAT_MASK,
            sitelinks: sitelinks ? sitelinks[i] : 25,
            _idHash: hashes[i],
          };
        }
        _people = people;
        return _people;
      }
    }
  } catch {
    // fall back to full JSON
  }

  const resp = await fetch("/data/people.json");
  if (!resp.ok) {
    throw new Error(`Failed to load people: ${resp.status}`);
  }
  const data = await resp.json();
  _people = data.people || [];
  return _people;
}

export function getPeople() {
  if (!_people) {
    throw new Error("People not loaded. Call loadPeople() first.");
  }
  return _people;
}

export function peopleLoaded() {
  return _people !== null;
}

// ── Universal threads data (countries, wars, dynasties, movements, institutions, crises) ──

let _threads = null;

/**
 * Fetch and cache universal historical span threads (prefers compact columnar payload).
 * @returns {Promise<object[]>}
 */
export async function loadThreads() {
  try {
    const resp = await fetch(_dataUrl("threads.compact.json"));
    if (resp.ok) {
      const data = await resp.json();
      if (data && data.v === 1 && Array.isArray(data.names)) {
        const { types, names, qids, typeIdx, starts, ends, ongoing, sitelinks, subcats, hashes } = data;
        const n = names.length;
        const threads = new Array(n);
        for (let i = 0; i < n; i++) {
          const qRaw = qids[i];
          const qid = typeof qRaw === "number" ? `Q${qRaw}` : qRaw;
          const tType = types[typeIdx[i]];
          const defaultMask = ALL_SUBCAT_MASK_BY_TYPE[tType] ?? 0x3f;
          threads[i] = {
            name: names[i],
            qid,
            type: tType,
            start: starts[i],
            end: ends[i],
            ongoing: Boolean(ongoing[i]),
            sitelinks: sitelinks[i],
            subcats: subcats ? (subcats[i] || defaultMask) : defaultMask,
            sourceUrl: `https://www.wikidata.org/wiki/${qid}`,
            _idHash: hashes[i],
          };
        }
        _threads = threads;
        return _threads;
      }
    }
  } catch {
    // fall back to full JSON
  }

  const resp = await fetch("/data/threads.json");
  if (!resp.ok) {
    throw new Error(`Failed to load threads: ${resp.status}`);
  }
  const data = await resp.json();
  _threads = data.threads || [];
  return _threads;
}

export function getThreads() {
  return _threads || [];
}

// ── Events data ─────────────────────────────────────────────

/**
 * Fetch and normalize historical events (prefers compact columnar payload).
 * @param {number} minYear
 * @param {number} maxYear
 * @returns {Promise<{events: object[], filteredOut: number}>}
 */
export async function loadEventsData(minYear, maxYear) {
  try {
    const resp = await fetch(_dataUrl("events.compact.json"));
    if (resp.ok) {
      const data = await resp.json();
      if (data && data.v === 1 && Array.isArray(data.titles)) {
        const { categories, ids, titles, years, catIdx, sitelinks, qids, parentQids } = data;
        const n = titles.length;
        const events = [];
        let filteredOut = 0;
        for (let i = 0; i < n; i++) {
          const year = years[i];
          if (year < minYear || year > maxYear) {
            filteredOut++;
            continue;
          }
          const qRaw = qids[i];
          const qid = typeof qRaw === "number" ? `Q${qRaw}` : qRaw;
          const pqRaw = parentQids ? parentQids[i] : 0;
          const parentQid = typeof pqRaw === "number"
            ? (pqRaw > 0 ? `Q${pqRaw}` : "")
            : (pqRaw || "");
          events.push({
            id: ids[i],
            title: titles[i],
            year,
            category: categories[catIdx[i]],
            sitelinks: sitelinks[i],
            qid,
            parentQid,
            sourceUrl: `https://www.wikidata.org/wiki/${qid}`,
          });
        }
        return { events, filteredOut };
      }
    }
  } catch {
    // fall back to full JSON
  }

  const resp = await fetch("/data/events.json");
  if (!resp.ok) {
    throw new Error(`Failed to load events: ${resp.status}`);
  }
  const data = await resp.json();
  const rawEvents = data.events || [];
  const events = rawEvents.filter((e) => e.year >= minYear && e.year <= maxYear);
  return { events, filteredOut: rawEvents.length - events.length };
}
