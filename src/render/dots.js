// Zoom-progressive 3D historical dot catalog & Canvas renderer.
//
// Indexes ALL ~8,181 historical events (point events from events.json + deduped
// duration milestones from threads.json) onto the organically warped 3D helix.
// Sorted ascending by continuous `appearZoom` so:
//   - Bigger seismic events appear far out (zoom 0.65×–1.0×)
//   - Medium & smaller events smoothly fade in as you zoom closer (1.3× → 12×+)
//   - Off-screen & below-zoom dots are skipped in O(1) early-exit loops (<1.5 ms/frame)
//   - Every dot shares exact 3D coordinates with overlay.js so unlabeled dots seamlessly
//     graduate into labeled SVG landmarks as you zoom into any era.

import { noisyPointOnSurface3D, u as toU, spreadScale } from "../geometry/helix.js";
import { projectPoint3D } from "../geometry/camera3d.js";
import { dotProminence, dotAppearZoom, dotFadeAtZoom, eventVisualScale } from "../geometry/prominence.js";
import { SPREAD, THREAD_TYPE_BY_ID, ALL_THREAD_TYPES_MASK, tMin, tMax } from "../config.js";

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

const CATEGORY_COLORS = {
  war:         "#e65548",
  politics:    "#e8b84b",
  dynasty:     "#a678e2",
  science:     "#5a7d9a",
  exploration: "#56a8e8",
  religion:    "#4ec48b",
  culture:     "#4ec48b",
  disaster:    "#e68a3e",
  economy:     "#56a8e8",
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
 * Build the unified 3D dot catalog from point events + deduped universal threads.
 * Computes each dot's 3D world position on the organic helix (with deterministic
 * cross-section scatter so simultaneous events form 3D constellations rather than
 * colliding on a single pixel), its prominence, visual scale, and appearZoom.
 *
 * Sorted ascending by `appearZoom` for instant early-exit rendering.
 *
 * @param {object[]} events
 * @param {object[]} threads
 * @returns {object[]} sorted catalog of dot descriptors
 */
export function buildDotCatalog(events = [], threads = []) {
  const raw = [];
  const seenQids = new Set();
  const seenTitles = new Set();

  // 1. Canonical point-in-time events (events.json)
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!e || e.year == null || e.year < tMin || e.year > tMax) continue;
    if (e.qid) seenQids.add(e.qid);
    if (e.title) seenTitles.add(e.title.toLowerCase());

    const cat = e.category || "politics";
    const typeIdx = EVENT_CAT_TO_TYPE_IDX[cat] ?? 1;
    raw.push({
      id: e.id || `ev-${i}`,
      title: e.title || "Event",
      year: e.year,
      endYear: null,
      ongoing: false,
      category: cat,
      threadType: null,
      typeIdx,
      sitelinks: e.sitelinks || 10,
      qid: e.qid || "",
      sourceUrl: e.sourceUrl || `https://www.wikidata.org/wiki/${e.qid || ""}`,
      color: CATEGORY_COLORS[cat] || "#c49a6c",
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
    if (!typeMeta || typeMeta.index === 0) continue; // skip people (rendered as 27.9k threads)

    if (t.qid) seenQids.add(t.qid);
    seenTitles.add(lower);

    const cat = THREAD_TYPE_TO_EVENT_CAT[t.type] || "politics";
    raw.push({
      id: `tm-${t.qid || i}`,
      title: t.name,
      year: t.start,
      endYear: t.end,
      ongoing: Boolean(t.ongoing),
      category: cat,
      threadType: t.type,
      typeIdx: typeMeta.index,
      sitelinks: t.sitelinks || 12,
      qid: t.qid || "",
      sourceUrl: t.sourceUrl || `https://www.wikidata.org/wiki/${t.qid || ""}`,
      color: typeMeta.color || CATEGORY_COLORS[cat] || "#c49a6c",
    });
  }

  // 3. Compute prominence, appearZoom, visual scale, and 3D organic helix coordinates
  const catalog = new Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    const prom = dotProminence(item);
    const appearZoom = dotAppearZoom(prom);
    const scale = eventVisualScale(item.sitelinks, item.category, prom);
    const up = toU(item.year);

    // Deterministic 3D cross-section scatter nestled inside the braided coil:
    // seismic landmarks stay close to the core; smaller zoom-revealed dots form
    // natural 3D constellations so simultaneous events never stack on one pixel.
    const h = _hashStr(`${item.id}:${item.year}`);
    const uRad = (h & 0xfff) / 4095;
    const uAng = ((h >>> 12) & 0xfff) / 4095;
    const scatterFraction = prom >= 0.72 ? 0.14 : (0.16 + 0.56 * Math.sqrt(uRad));
    const localR = SPREAD * spreadScale(up) * scatterFraction;
    const ang = uAng * 2 * Math.PI;
    const dr = localR * Math.cos(ang);
    const dz = localR * Math.sin(ang);
    const p3 = noisyPointOnSurface3D(up, dr, 0, dz);

    catalog[i] = {
      ...item,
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
 * @param {Set<string>} [opts.labeledIds] - IDs currently rendered by SVG overlay (skipped here)
 * @param {string|null} [opts.hoveredEventId]
 * @returns {Array<{event:object, sx:number, sy:number, vz:number, radius:number}>}
 */
export function drawZoomDots(ctx, catalog, cam, opts = {}) {
  const {
    visibleTypeMask = ALL_THREAD_TYPES_MASK,
    showEvents = true,
    labeledIds = null,
    hoveredEventId = null,
    selectedEventId = null,
  } = opts;

  if (!showEvents || !catalog || catalog.length === 0 || !cam || visibleTypeMask === 0) {
    return [];
  }

  const zoomRatio = cam.zoom / Math.max(1e-6, cam.baseScale || 1);
  // Gentle legibility boost for micro-dots when zooming deep (10× → 400×)
  const deepDotScale = zoomRatio > 10 ? 1 + 0.16 * Math.min(2.2, Math.log2(zoomRatio / 10)) : 1;
  const vw = cam.screenW;
  const vh = cam.screenH;
  const pad = 18;

  _visibleScratch.length = 0;

  // Catalog is sorted ascending by appearZoom → break as soon as dots require higher zoom!
  for (let i = 0; i < catalog.length; i++) {
    const d = catalog[i];
    if (d.appearZoom >= zoomRatio) break;
    if ((visibleTypeMask & (1 << d.typeIdx)) === 0) continue;
    if (labeledIds && labeledIds.has(d.id)) continue;

    const fade = dotFadeAtZoom(zoomRatio, d.appearZoom);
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

    // 1. Soft glow halo for prominent dots (or hovered/selected dot)
    if (dot.prom >= 0.30 || isActive) {
      const haloR = isSelected ? r * 3.1 + 4 : isHovered ? r * 2.8 + 3 : r * 2.15;
      ctx.globalAlpha = isSelected ? 0.45 : isHovered ? 0.38 : alpha * (0.14 + 0.14 * dot.prom);
      ctx.fillStyle = isSelected ? "#f5d487" : isHovered ? "#ffffff" : dot.color;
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

    // 3. Category-colored dot core
    ctx.globalAlpha = isActive ? 1 : alpha;
    ctx.fillStyle = dot.color;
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
