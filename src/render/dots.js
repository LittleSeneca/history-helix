// Zoom-progressive 3D historical dot catalog & Canvas renderer.
//
// Indexes ALL ~8,200 historical events (point events from events.json + deduped
// duration milestones from threads.json) onto their ACTUAL parent 3D strand lines:
//   - Wikidata-linked point events (e.g. Printing press → Johannes Gutenberg,
//     Sistine Chapel ceiling → Michelangelo, Mona Lisa → Leonardo da Vinci,
//     September 11 attacks & Apollo 11 → United States, Battle of Gettysburg →
//     American Civil War) sit bit-exact (0.000 px offset) on their parent strand's
//     rendered 3D polyline via `sampleStrand3DAtU()`.
//   - Duration milestones sit bit-exact on their own thread strand's origin point.
//   - Each dot inherits its parent thread's category visibility and tonal color shade
//     within that thread type's 16-shade color range.
//   - Sorted ascending by continuous `appearZoom` so bigger events appear far out
//     and smaller events smoothly fade in as you zoom closer (up to 400×).

import { noisyPointOnSurface3D, u as toU, spreadScale } from "../geometry/helix.js";
import { projectPoint3D } from "../geometry/camera3d.js";
import { sampleStrand3DAtU } from "../geometry/strand-geometry.js";
import { dotProminence, dotAppearZoom, dotFadeAtZoom, eventVisualScale } from "../geometry/prominence.js";
import { colorIndex, typeColorAt } from "./palette.js";
import { SPREAD, THREAD_TYPES, THREAD_TYPE_BY_ID, ALL_THREAD_TYPES_MASK, tMin, tMax } from "../config.js";

const EVENT_CAT_TO_TYPE_IDX = {
  politics:    THREAD_TYPE_BY_ID.countries.index,    // 1
  war:         THREAD_TYPE_BY_ID.wars.index,         // 2
  dynasty:     THREAD_TYPE_BY_ID.dynasties.index,    // 3
  religion:    THREAD_TYPE_BY_ID.movements.index,    // 4
  culture:     THREAD_TYPE_BY_ID.movements.index,    // 4
  science:     THREAD_TYPE_BY_ID.movements.index,    // 4
  economy:     THREAD_TYPE_BY_ID.institutions.index, // 5
  exploration: THREAD_TYPE_BY_ID.institutions.index, // 5
  disaster:    THREAD_TYPE_BY_ID.crises.index,       // 6
};

const THREAD_TYPE_TO_EVENT_CAT = {
  countries:    "politics",
  wars:         "war",
  dynasties:    "dynasty",
  movements:    "culture",
  institutions: "economy",
  crises:       "disaster",
};

function _hashStr(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  }
  h = (h | 0) ^ (h >>> 16);
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Pick a deterministic contemporaneously active fallback strand of the same
 * category when an obscure event has no direct Wikidata parent QID in the dataset.
 * Visually anchors the dot onto a real strand without falsely claiming attribution.
 */
function _findFallbackStrand(strands, byType, typeIdx, up, hash) {
  const list = byType[typeIdx];
  if (list && list.length > 0) {
    const active = [];
    for (let i = 0; i < list.length; i++) {
      const idx = list[i];
      const s = strands[idx];
      if (s.u0 <= up && up <= s.u1) {
        active.push(idx);
        if (active.length >= 24) break;
      }
    }
    if (active.length > 0) {
      return active[hash % active.length];
    }
  }
  // Secondary fallback: any active non-people strand at this year
  for (let t = 1; t < byType.length; t++) {
    const alt = byType[t];
    if (!alt) continue;
    for (let i = 0; i < alt.length; i++) {
      const idx = alt[i];
      const s = strands[idx];
      if (s.u0 <= up && up <= s.u1) return idx;
    }
  }
  return -1;
}

/**
 * Build the unified 3D dot catalog from point events + deduped universal threads,
 * anchored directly onto their parent 3D strands when `strands` and `geom` are given.
 *
 * Sorted ascending by `appearZoom` for instant early-exit rendering.
 *
 * @param {object[]} events
 * @param {object[]} threads
 * @param {object[]} [strands=[]]
 * @param {object|null} [geom=null]
 * @returns {object[]} sorted catalog of dot descriptors
 */
export function buildDotCatalog(events = [], threads = [], strands = [], geom = null) {
  const raw = [];
  const seenQids = new Set();
  const seenTitles = new Set();

  // Build QID -> strandIndex lookup (and per-type contemporaneous fallback lists)
  const strandIdxByQid = new Map();
  const fallbackByType = Array.from({ length: THREAD_TYPES.length }, () => []);
  const hasGeom = Boolean(geom && strands && strands.length > 0);

  if (hasGeom) {
    for (let i = 0; i < strands.length; i++) {
      const s = strands[i];
      const qid = s.entity?.qid || s.person?.qid || "";
      if (qid) {
        const prev = strandIdxByQid.get(qid);
        if (prev === undefined || (s.sitelinks || 0) > (strands[prev].sitelinks || 0)) {
          strandIdxByQid.set(qid, i);
        }
      }
      if (s.typeIdx >= 0 && s.typeIdx < fallbackByType.length) {
        fallbackByType[s.typeIdx].push(i);
      }
    }
    // Sort fallback pools by sitelinks desc so unlinked minor events rest on stable notable arcs
    for (let t = 0; t < fallbackByType.length; t++) {
      fallbackByType[t].sort((a, b) => (strands[b].sitelinks || 0) - (strands[a].sitelinks || 0));
    }
  }

  // 1. Canonical point-in-time events (events.json)
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!e || e.year == null || e.year < tMin || e.year > tMax) continue;
    if (e.qid) seenQids.add(e.qid);
    if (e.title) seenTitles.add(e.title.toLowerCase());

    const cat = e.category || "politics";
    const defaultTypeIdx = EVENT_CAT_TO_TYPE_IDX[cat] ?? 1;
    const defaultTypeId = THREAD_TYPES[defaultTypeIdx]?.id || "countries";
    const pIdx = colorIndex({ title: e.title, year: e.year, sourceUrl: e.sourceUrl });

    raw.push({
      id: e.id || `ev-${i}`,
      title: e.title || "Event",
      year: e.year,
      endYear: null,
      ongoing: false,
      category: cat,
      threadType: null,
      typeIdx: defaultTypeIdx,
      colorType: defaultTypeId,
      paletteIdx: pIdx,
      sitelinks: e.sitelinks || 10,
      qid: e.qid || "",
      rawParentQid: e.parentQid || "",
      sourceUrl: e.sourceUrl || `https://www.wikidata.org/wiki/${e.qid || ""}`,
      isMilestone: false,
    });
  }

  // 2. Deduped duration milestones from universal threads (threads.json)
  for (let i = 0; i < threads.length; i++) {
    const t = threads[i];
    if (!t || t.start == null || t.start < tMin || t.start > tMax) continue;
    if (t.qid && seenQids.has(t.qid)) continue;
    const lower = (t.name || "").toLowerCase();
    if (!lower || seenTitles.has(lower)) continue;

    const typeMeta = THREAD_TYPE_BY_ID[t.type];
    if (!typeMeta || typeMeta.index === 0) continue; // skip people (27.9k threads)

    if (t.qid) seenQids.add(t.qid);
    seenTitles.add(lower);

    const cat = THREAD_TYPE_TO_EVENT_CAT[t.type] || "politics";
    const pIdx = colorIndex({ name: t.name, start: t.start, sourceUrl: t.sourceUrl });

    raw.push({
      id: `tm-${t.qid || i}`,
      title: t.name,
      year: t.start,
      endYear: t.end,
      ongoing: Boolean(t.ongoing),
      category: cat,
      threadType: t.type,
      typeIdx: typeMeta.index,
      colorType: t.type,
      paletteIdx: pIdx,
      sitelinks: t.sitelinks || 12,
      qid: t.qid || "",
      rawParentQid: t.qid || "",
      sourceUrl: t.sourceUrl || `https://www.wikidata.org/wiki/${t.qid || ""}`,
      isMilestone: true,
    });
  }

  // 3. Anchor every dot onto its parent 3D strand line & compute prominence / appearZoom
  const catalog = new Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    const up = toU(item.year);
    const h = _hashStr(`${item.id}:${item.year}`);

    let parentStrandIdx = -1;
    let parentLinked = false;
    let parentName = "";
    let parentQid = "";
    let parentType = "";
    let typeIdx = item.typeIdx;
    let colorType = item.colorType;
    let paletteIdx = item.paletteIdx;
    let p3 = null;

    if (hasGeom) {
      // Priority 1: Event itself IS a strand (e.g. Black Death, WWII, French Revolution)
      // Priority 2: Event's Wikidata-linked parent strand (e.g. Gutenberg, Michelangelo, USA)
      let matchedIdx = -1;
      let isSelfMatch = false;
      if (item.qid && strandIdxByQid.has(item.qid)) {
        matchedIdx = strandIdxByQid.get(item.qid);
        isSelfMatch = true;
      } else if (item.rawParentQid && strandIdxByQid.has(item.rawParentQid)) {
        matchedIdx = strandIdxByQid.get(item.rawParentQid);
      }

      if (matchedIdx >= 0) {
        const ps = strands[matchedIdx];
        p3 = sampleStrand3DAtU(geom, strands, matchedIdx, up);
        parentStrandIdx = matchedIdx;
        parentName = ps.entity?.name || ps.person?.name || "";
        parentQid = ps.entity?.qid || ps.person?.qid || "";
        parentType = ps.type || colorType;
        parentLinked = !isSelfMatch && !item.isMilestone && Boolean(parentName);
        typeIdx = ps.typeIdx ?? typeIdx;
        colorType = ps.type || colorType;
        paletteIdx = ps._paletteIdx ?? colorIndex(ps.entity || ps.person);
      } else {
        // Unlinked minor event: rest visually on an active contemporaneous strand of
        // the same category without falsely claiming attribution in tooltips
        const fbIdx = _findFallbackStrand(strands, fallbackByType, typeIdx, up, h);
        if (fbIdx >= 0) {
          p3 = sampleStrand3DAtU(geom, strands, fbIdx, up);
        }
      }
    }

    const prom = dotProminence(item);
    const appearZoom = dotAppearZoom(prom);
    const scale = eventVisualScale(item.sitelinks, item.category, prom);

    if (!p3) {
      // Fallback only when buildDotCatalog is called standalone (e.g. unit tests without strand geom)
      const uRad = (h & 0xfff) / 4095;
      const uAng = ((h >>> 12) & 0xfff) / 4095;
      const scatterFraction = prom >= 0.72 ? 0.14 : (0.16 + 0.56 * Math.sqrt(uRad));
      const localR = SPREAD * spreadScale(up) * scatterFraction;
      const ang = uAng * 2 * Math.PI;
      p3 = noisyPointOnSurface3D(up, localR * Math.cos(ang), 0, localR * Math.sin(ang));
    }

    const color = typeColorAt(colorType, paletteIdx, "type");

    catalog[i] = {
      id: item.id,
      title: item.title,
      year: item.year,
      endYear: item.endYear,
      ongoing: item.ongoing,
      category: item.category,
      threadType: item.threadType || parentType || null,
      typeIdx,
      colorType,
      paletteIdx,
      color,
      sitelinks: item.sitelinks,
      qid: item.qid,
      sourceUrl: item.sourceUrl,
      parentStrandIdx,
      parentLinked,
      parentName,
      parentQid,
      parentType,
      u: up,
      wx: p3.x,
      wy: p3.y,
      wz: p3.z,
      prom,
      appearZoom,
      scale,
    };
  }

  // Sort ascending by appearZoom (ties broken by sitelinks desc) for fast early-exit
  catalog.sort((a, b) => a.appearZoom - b.appearZoom || b.sitelinks - a.sitelinks);
  return catalog;
}

// Reusable scratch array for back-to-front depth sorting of visible Canvas dots
const _visibleScratch = [];
const MAX_CANVAS_DOTS = 1400;

/**
 * Draw zoom-progressive 3D dots directly onto the Canvas 2D scene layer.
 * Returns the screen-space list of rendered Canvas dots for hover picking.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {object[]} catalog - output of buildDotCatalog()
 * @param {object} cam - 3D camera snapshot from viewport.getCamera()
 * @param {object} [opts]
 * @param {number} [opts.visibleTypeMask]
 * @param {boolean} [opts.showEvents=true]
 * @param {"type"|"pastel"} [opts.colorMode="type"]
 * @param {Set<string>} [opts.labeledIds] - IDs currently rendered by SVG overlay (skipped here)
 * @param {string|null} [opts.hoveredEventId]
 * @param {string|null} [opts.selectedEventId]
 * @returns {Array<{event:object, sx:number, sy:number, vz:number, radius:number}>}
 */
export function drawZoomDots(ctx, catalog, cam, opts = {}) {
  const {
    visibleTypeMask = ALL_THREAD_TYPES_MASK,
    showEvents = true,
    colorMode = "type",
    labeledIds = null,
    hoveredEventId = null,
    selectedEventId = null,
  } = opts;

  if (!showEvents || !catalog || catalog.length === 0 || !cam || visibleTypeMask === 0) {
    return [];
  }

  const zoomRatio = cam.zoom / Math.max(1e-6, cam.baseScale || 1);
  let activeTypes = 0;
  for (let b = 0; b <= 6; b++) {
    if ((visibleTypeMask & (1 << b)) !== 0) activeTypes++;
  }
  const effectiveZoom = activeTypes === 1
    ? zoomRatio * 3.6
    : activeTypes === 2
      ? zoomRatio * 2.2
      : zoomRatio;
  // Gentle legibility boost for micro-dots when zooming deep (10× → 400×)
  const deepDotScale = zoomRatio > 10 ? 1 + 0.16 * Math.min(2.2, Math.log2(zoomRatio / 10)) : 1;
  const vw = cam.screenW;
  const vh = cam.screenH;
  const pad = 18;

  _visibleScratch.length = 0;

  // Catalog is sorted ascending by appearZoom → break as soon as dots require higher zoom!
  for (let i = 0; i < catalog.length; i++) {
    const d = catalog[i];
    if (d.appearZoom >= effectiveZoom) break;
    if ((visibleTypeMask & (1 << d.typeIdx)) === 0) continue;
    if (labeledIds && labeledIds.has(d.id)) continue;

    const fade = dotFadeAtZoom(effectiveZoom, d.appearZoom);
    if (fade <= 0.02) continue;

    const sp = projectPoint3D(d.wx, d.wy, d.wz, cam);
    if (!sp.visible) continue;
    if (sp.x < -pad || sp.x > vw + pad || sp.y < -pad || sp.y > vh + pad) continue;

    const perspBoost = Math.max(0.72, Math.min(1.45, sp.scale));
    const r = Math.max(1.5, d.scale.radius * (0.52 + 0.48 * fade) * perspBoost * deepDotScale);
    const depthAlpha = 0.42 + 0.58 * (sp.depthNorm * 0.5 + 0.5);
    const alpha = Math.min(0.96, d.scale.opacity * fade * depthAlpha);

    _visibleScratch.push({
      dot: d,
      sx: sp.x,
      sy: sp.y,
      vz: sp.vz,
      r,
      alpha,
      fade,
    });

    if (_visibleScratch.length >= MAX_CANVAS_DOTS) break;
  }

  if (_visibleScratch.length === 0) return [];

  // Back-to-front painter's order in 3D camera depth (+vz nearest drawn last)
  _visibleScratch.sort((a, b) => a.vz - b.vz);

  const dpr = window.devicePixelRatio || 1;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const anchors = new Array(_visibleScratch.length);

  for (let i = 0; i < _visibleScratch.length; i++) {
    const item = _visibleScratch[i];
    const { dot, sx, sy, r, alpha } = item;
    const isHovered = hoveredEventId != null && dot.id === hoveredEventId;
    const isSelected = selectedEventId != null && dot.id === selectedEventId;
    const isActive = isHovered || isSelected;
    const dotColor = typeColorAt(dot.colorType, dot.paletteIdx, colorMode);

    // 1. Soft glow halo for prominent dots (or hovered/selected dot)
    if (dot.prom >= 0.30 || isActive) {
      const haloR = isSelected ? r * 3.1 + 4 : isHovered ? r * 2.8 + 3 : r * 2.15;
      ctx.globalAlpha = isSelected ? 0.45 : isHovered ? 0.38 : alpha * (0.14 + 0.14 * dot.prom);
      ctx.fillStyle = isSelected ? "#f5d487" : isHovered ? "#ffffff" : dotColor;
      ctx.beginPath();
      ctx.arc(sx, sy, haloR, 0, Math.PI * 2);
      ctx.fill();
    }

    // 2. Subtle dark contrast ring so dots stay razor-sharp over bright strands
    ctx.globalAlpha = alpha * 0.72;
    ctx.fillStyle = "#0b0b0e";
    ctx.beginPath();
    ctx.arc(sx, sy, r + 0.85, 0, Math.PI * 2);
    ctx.fill();

    // 3. Parent-strand tonal colored dot core
    ctx.globalAlpha = isActive ? 1 : alpha;
    ctx.fillStyle = dotColor;
    ctx.beginPath();
    ctx.arc(sx, sy, isSelected ? r + 1.4 : isHovered ? r + 1.1 : r, 0, Math.PI * 2);
    ctx.fill();

    // 4. Crisp highlight rim on major dots or hovered/selected dot
    if (isActive || dot.prom >= 0.56) {
      ctx.globalAlpha = isActive ? 0.98 : alpha * 0.75;
      ctx.strokeStyle = isSelected ? "#ffffff" : "#fff8ee";
      ctx.lineWidth = isSelected ? 2.1 : isHovered ? 1.6 : 0.85;
      ctx.stroke();
    }

    anchors[i] = { event: dot, sx, sy, vz: item.vz, radius: r };
  }

  ctx.restore();
  return anchors;
}
