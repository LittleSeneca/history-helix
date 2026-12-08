// SVG overlay rendering — persistent DOM, cached glyph metrics, zero per-frame reflows
// (DESIGN.md §2.4, §4.4)
//
// Performance architecture:
// 1. Helix guide <path> is built ONCE in scene space and updated via a single SVG
//    transform matrix on pan/zoom (vector-effect="non-scaling-stroke").
// 2. Era markers and visible event nodes are persistent SVG elements — reconciled ONLY
//    when the event dataset, LOD threshold, or category filter changes (never on pan/zoom).
// 3. Each <text> element's getBBox() is measured ONCE on creation (batched after a single
//    DocumentFragment append) to cache {dxLeft, dyTop, width, height}.
// 4. On pure pan (zoom unchanged), de-collision shifts are translation-invariant and reused
//    directly without calling getBBox() or re-running decolideAllLabels().
// 5. On zoom, decolideAllLabels() runs in pure JS against cached box metrics (zero reflows).

import { project, u, depth } from "../geometry/helix.js";
import { LABEL_OFFSET_X } from "../config.js";
import { assignTracks, decolideAllLabels } from "./labels.js";
import { toScreen, getZoom, getLODThreshold } from "../interaction/viewport.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const SPINE_SAMPLES = 480;

// Category → stroke color
const CATEGORY_COLORS = {
  war: "#c76b4a",
  politics: "#d4a853",
  science: "#5a7d9a",
  exploration: "#8b9a8b",
  religion: "#7a5c8a",
  culture: "#c49a6c",
  disaster: "#4a6b5d",
  economy: "#4a6b5d",
};

/** @type {function|null} callback receiving {event, sx, sy}[] after each render */
let _onAnchorsRendered = null;

/**
 * Register a callback to receive event anchor positions after each overlay render.
 * @param {function} cb — receives array of {event, sx, sy}
 */
export function onAnchorsRendered(cb) {
  _onAnchorsRendered = cb;
}

// ── Era marker definitions ──────────────────────────────────

const ERA_MARKERS = [
  { year: -2000, label: "2,000 BCE" },
  { year: -1000, label: "1,000 BCE" },
  { year: -500, label: "500 BCE" },
  { year: 1, label: "1 CE" },
  { year: 500, label: "500 CE" },
  { year: 1000, label: "1000 CE" },
  { year: 1500, label: "1500 CE" },
  { year: 1800, label: "1800 CE" },
  { year: 1900, label: "1900 CE" },
  { year: 1950, label: "1950 CE" },
  { year: 2000, label: "2000 CE" },
  { year: 2026, label: "2026 CE" },
];

// ── Persistent overlay state ────────────────────────────────

let _geomVersion = 0;

/** @type {SVGSVGElement|null} */
let _mountedSvg = null;
/** @type {SVGGElement|null} */
let _rootG = null;
/** @type {SVGPathElement|null} */
let _guidePath = null;
/** @type {SVGGElement|null} */
let _eraG = null;
/** @type {SVGGElement|null} */
let _eventsG = null;

/** @type {Array<{key:string, year:number, label:string, sceneX:number, sceneY:number, tickEl:SVGLineElement, textEl:SVGTextElement, dxLeft:number, dyTop:number, width:number, height:number}>} */
let _eraItems = [];

/** @type {Array<{key:string, event:object, placement:object, side:string, trackOffset:number, labelXDir:number, lineEl:SVGPolylineElement, circEl:SVGCircleElement, textEl:SVGTextElement, dxLeft:number, dyTop:number, width:number, height:number}>} */
let _eventItems = [];

// Cache keys to avoid redundant recomputation & DOM rebuilds
let _builtGeomVersion = -1;
let _lastEventsRef = null;
let _lastLod = -1;
let _lastHiddenKey = "";
let _lastZoom = NaN;
/** @type {Map<string, number>} */
let _lastShifts = new Map();

/**
 * Invalidate scene-space overlay geometry (call after buildDensityCache(pop)).
 */
export function invalidateOverlayGeometry() {
  _geomVersion++;
  _builtGeomVersion = -1;
  _lastEventsRef = null;
  _lastZoom = NaN;
}

// ── Static guide + era setup ────────────────────────────────

function _buildGuidePathD() {
  const parts = new Array(SPINE_SAMPLES + 1);
  for (let i = 0; i <= SPINE_SAMPLES; i++) {
    const p = project(i / SPINE_SAMPLES);
    parts[i] = i === 0
      ? `M${p.x.toFixed(2)} ${p.y.toFixed(2)}`
      : `L${p.x.toFixed(2)} ${p.y.toFixed(2)}`;
  }
  return parts.join(" ");
}

function _ensureMounted(svg) {
  if (_mountedSvg === svg && _rootG && _rootG.parentNode === svg) {
    return;
  }

  while (svg.firstChild) svg.firstChild.remove();

  _mountedSvg = svg;
  _rootG = document.createElementNS(SVG_NS, "g");
  _guidePath = document.createElementNS(SVG_NS, "path");
  _guidePath.setAttribute("fill", "none");
  _guidePath.setAttribute("stroke", "#5a7d9a");
  _guidePath.setAttribute("stroke-width", "0.5");
  _guidePath.setAttribute("opacity", "0.25");
  _guidePath.setAttribute("pointer-events", "none");
  _guidePath.setAttribute("vector-effect", "non-scaling-stroke");

  _eraG = document.createElementNS(SVG_NS, "g");
  _eventsG = document.createElementNS(SVG_NS, "g");

  _rootG.appendChild(_guidePath);
  _rootG.appendChild(_eraG);
  _rootG.appendChild(_eventsG);
  svg.appendChild(_rootG);

  _builtGeomVersion = -1;
  _eraItems = [];
  _eventItems = [];
  _lastEventsRef = null;
  _lastZoom = NaN;
}

function _rebuildStaticGeometry() {
  _guidePath.setAttribute("d", _buildGuidePathD());

  // Build era nodes once and measure their glyph boxes once
  while (_eraG.firstChild) _eraG.firstChild.remove();
  _eraItems = [];

  const frag = document.createDocumentFragment();
  for (let i = 0; i < ERA_MARKERS.length; i++) {
    const era = ERA_MARKERS[i];
    const up = u(era.year);
    if (up < 0 || up > 1) continue;
    const p = project(up);

    const tickEl = document.createElementNS(SVG_NS, "line");
    tickEl.setAttribute("stroke", "#8b9a8b");
    tickEl.setAttribute("stroke-width", "0.5");
    tickEl.setAttribute("opacity", "0.5");
    tickEl.setAttribute("pointer-events", "none");
    frag.appendChild(tickEl);

    const textEl = document.createElementNS(SVG_NS, "text");
    textEl.setAttribute("x", "0");
    textEl.setAttribute("y", "0");
    textEl.setAttribute("fill", "#8b9a8b");
    textEl.setAttribute("stroke", "#0b0c10");
    textEl.setAttribute("stroke-width", "3");
    textEl.setAttribute("stroke-linejoin", "round");
    textEl.setAttribute("paint-order", "stroke");
    textEl.setAttribute("font-family", "monospace");
    textEl.setAttribute("font-size", "9");
    textEl.setAttribute("opacity", "0.85");
    textEl.setAttribute("pointer-events", "none");
    textEl.setAttribute("data-label-key", `era:${i}`);
    textEl.textContent = era.label;
    frag.appendChild(textEl);

    _eraItems.push({
      key: `era:${i}`,
      year: era.year,
      label: era.label,
      sceneX: p.x,
      sceneY: p.y,
      tickEl,
      textEl,
      dxLeft: 0,
      dyTop: -8,
      width: 0,
      height: 10,
    });
  }
  _eraG.appendChild(frag);

  // Batch-read getBBox() once after a single DOM append
  for (let i = 0; i < _eraItems.length; i++) {
    const item = _eraItems[i];
    const box = item.textEl.getBBox();
    item.dxLeft = box.x;
    item.dyTop = box.y;
    item.width = box.width;
    item.height = box.height;
  }

  _builtGeomVersion = _geomVersion;
}

// ── Event placement (filtering + track assignment) ──────────

function computeEventPlacements(events, lodThreshold, hiddenCategories) {
  if (!events || events.length === 0) {
    return { positioned: [], placements: [] };
  }

  const visible = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if ((e.sitelinks || 0) < lodThreshold) continue;
    if (hiddenCategories && hiddenCategories.has(e.category)) continue;
    visible.push(e);
  }

  if (visible.length === 0) {
    return { positioned: [], placements: [] };
  }

  visible.sort((a, b) => (b.sitelinks || 0) - (a.sitelinks || 0));
  const limit = Math.min(200, visible.length);

  const positioned = new Array(limit);
  for (let i = 0; i < limit; i++) {
    const e = visible[i];
    const up = u(e.year);
    const p = project(up);
    positioned[i] = {
      ...e,
      anchorX: p.x,
      anchorY: p.y,
      depth: depth(up),
    };
  }

  const placements = assignTracks(positioned);
  return { positioned, placements };
}

function _rebuildEventNodes(events, lodThreshold, hiddenCategories) {
  while (_eventsG.firstChild) _eventsG.firstChild.remove();
  _eventItems = [];

  const { positioned, placements } = computeEventPlacements(
    events,
    lodThreshold,
    hiddenCategories,
  );
  if (positioned.length === 0) return;

  const frag = document.createDocumentFragment();
  for (let i = 0; i < positioned.length; i++) {
    const e = positioned[i];
    const pl = placements[i];
    if (!pl || pl.clusterSize === 0) continue;

    const color = CATEGORY_COLORS[e.category] || "#c49a6c";
    const yearLabel = e.year < 0 ? `${Math.abs(e.year)} BCE` : `${e.year} CE`;
    const labelXDir = pl.side === "left" ? -1 : 1;
    const trackOffset = LABEL_OFFSET_X + pl.track * 20;

    const lineEl = document.createElementNS(SVG_NS, "polyline");
    lineEl.setAttribute("fill", "none");
    lineEl.setAttribute("stroke", color);
    lineEl.setAttribute("stroke-width", "0.6");
    lineEl.setAttribute("opacity", "0.4");
    lineEl.setAttribute("pointer-events", "none");
    lineEl.setAttribute("data-event-id", e.id || "");
    lineEl.setAttribute("data-category", e.category || "");
    lineEl.setAttribute("data-label-key", `event:${i}`);
    frag.appendChild(lineEl);

    const circEl = document.createElementNS(SVG_NS, "circle");
    circEl.setAttribute("r", "3");
    circEl.setAttribute("fill", color);
    circEl.setAttribute("opacity", "0.8");
    circEl.setAttribute("pointer-events", "auto");
    circEl.setAttribute("tabindex", "0");
    circEl.setAttribute("role", "button");
    circEl.setAttribute("aria-label", `${e.title || "Event"} — ${yearLabel}, ${e.category || ""}`);
    circEl.setAttribute("data-event-id", e.id || "");
    circEl.setAttribute("data-category", e.category || "");
    frag.appendChild(circEl);

    const textEl = document.createElementNS(SVG_NS, "text");
    textEl.setAttribute("x", "0");
    textEl.setAttribute("y", "0");
    textEl.setAttribute("text-anchor", pl.side === "left" ? "end" : "start");
    textEl.setAttribute("fill", color);
    textEl.setAttribute("stroke", "#0b0c10");
    textEl.setAttribute("stroke-width", "3");
    textEl.setAttribute("stroke-linejoin", "round");
    textEl.setAttribute("paint-order", "stroke");
    textEl.setAttribute("font-family", "sans-serif");
    textEl.setAttribute("font-size", "10");
    textEl.setAttribute("opacity", "0.95");
    textEl.setAttribute("pointer-events", "none");
    textEl.setAttribute("data-event-id", e.id || "");
    textEl.setAttribute("data-category", e.category || "");
    textEl.setAttribute("data-label-key", `event:${i}`);

    if (pl.clustered && pl.clusterSize > 1) {
      textEl.textContent = `+${pl.clusterSize} more`;
      textEl.setAttribute("font-weight", "bold");
    } else {
      const maxLen = 30;
      let title = e.title;
      if (title.length > maxLen) title = title.slice(0, maxLen - 1) + "\u2026";
      textEl.textContent = `${title} (${yearLabel})`;
    }
    frag.appendChild(textEl);

    _eventItems.push({
      key: `event:${i}`,
      event: e,
      placement: pl,
      side: pl.side,
      trackOffset,
      labelXDir,
      lineEl,
      circEl,
      textEl,
      dxLeft: 0,
      dyTop: -9,
      width: 0,
      height: 11,
    });
  }

  _eventsG.appendChild(frag);

  // Single batched getBBox() pass for all newly mounted event labels
  for (let i = 0; i < _eventItems.length; i++) {
    const item = _eventItems[i];
    const box = item.textEl.getBBox();
    item.dxLeft = box.x;
    item.dyTop = box.y;
    item.width = box.width;
    item.height = box.height;
  }
}

function _hiddenSetKey(hiddenCategories) {
  if (!hiddenCategories || hiddenCategories.size === 0) return "";
  return [...hiddenCategories].sort().join("|");
}

// ── Main draw entry point ───────────────────────────────────

/**
 * Draw/update the full SVG overlay on the given SVG element.
 *
 * @param {SVGSVGElement} svg
 * @param {number} vw - viewport width (screen pixels)
 * @param {number} vh - viewport height (screen pixels)
 * @param {Object[]} events - normalized event records from events.json
 * @param {Set<string>} [hiddenCategories] - categories to hide
 */
export function drawOverlay(svg, vw, vh, events, hiddenCategories) {
  _ensureMounted(svg);

  let setChanged = false;
  if (_builtGeomVersion !== _geomVersion) {
    _rebuildStaticGeometry();
    setChanged = true;
  }

  const lodThreshold = getLODThreshold();
  const hiddenKey = _hiddenSetKey(hiddenCategories);
  if (
    setChanged ||
    events !== _lastEventsRef ||
    lodThreshold !== _lastLod ||
    hiddenKey !== _lastHiddenKey
  ) {
    _rebuildEventNodes(events, lodThreshold, hiddenCategories);
    _lastEventsRef = events;
    _lastLod = lodThreshold;
    _lastHiddenKey = hiddenKey;
    setChanged = true;
  }

  // 1. Update helix guide with a single SVG transform matrix
  const zoom = getZoom();
  const vp = toScreen(0, 0);
  _guidePath.setAttribute(
    "transform",
    `matrix(${zoom},0,0,${zoom},${vp.x},${vp.y})`,
  );

  // 2. Compute screen coordinates for era ticks and event markers
  const eraCount = _eraItems.length;
  const evCount = _eventItems.length;
  const needDecollide = setChanged || zoom !== _lastZoom;

  const boxes = needDecollide ? new Array(eraCount + evCount) : null;
  let boxIdx = 0;

  // Era screen coords
  const eraScreenX = new Float64Array(eraCount);
  const eraScreenY = new Float64Array(eraCount);
  for (let i = 0; i < eraCount; i++) {
    const item = _eraItems[i];
    const ax = item.sceneX * zoom + vp.x;
    const ay = item.sceneY * zoom + vp.y;
    const lx = ax + 8;
    const ly = ay + 4;
    eraScreenX[i] = ax;
    eraScreenY[i] = ay;

    if (needDecollide) {
      boxes[boxIdx++] = {
        key: item.key,
        left: lx + item.dxLeft,
        right: lx + item.dxLeft + item.width,
        top: ly + item.dyTop,
        bottom: ly + item.dyTop + item.height,
      };
    }
  }

  // Event screen coords
  const evAnchorX = new Float64Array(evCount);
  const evAnchorY = new Float64Array(evCount);
  const evLabelX = new Float64Array(evCount);
  const evLabelY = new Float64Array(evCount);
  const evElbowX = new Float64Array(evCount);
  const evTextX = new Float64Array(evCount);
  const anchorList = new Array(evCount);

  for (let i = 0; i < evCount; i++) {
    const item = _eventItems[i];
    const e = item.event;
    const pl = item.placement;

    const ax = e.anchorX * zoom + vp.x;
    const ay = e.anchorY * zoom + vp.y;
    const lx = ax + item.labelXDir * item.trackOffset;
    const ly = pl.labelY != null ? pl.labelY * zoom + vp.y + 4 : ay + 4;
    const ex = ax + item.labelXDir * LABEL_OFFSET_X * 0.6;
    const tx = item.side === "left" ? lx - 4 : lx + 4;

    evAnchorX[i] = ax;
    evAnchorY[i] = ay;
    evLabelX[i] = lx;
    evLabelY[i] = ly;
    evElbowX[i] = ex;
    evTextX[i] = tx;
    anchorList[i] = { event: e, sx: ax, sy: ay };

    if (needDecollide) {
      boxes[boxIdx++] = {
        key: item.key,
        left: tx + item.dxLeft,
        right: tx + item.dxLeft + item.width,
        top: ly + item.dyTop,
        bottom: ly + item.dyTop + item.height,
      };
    }
  }

  // 3. Recompute de-collision shifts only when zoom or visible set changed
  if (needDecollide) {
    _lastShifts = decolideAllLabels(boxes);
    _lastZoom = zoom;
  }

  // 4. Apply final coordinates in a single write-only pass (zero reads → zero reflows)
  for (let i = 0; i < eraCount; i++) {
    const item = _eraItems[i];
    const ax = eraScreenX[i];
    const ay = eraScreenY[i];
    const shift = _lastShifts.get(item.key) ?? 0;

    item.tickEl.setAttribute("x1", String(ax - 4));
    item.tickEl.setAttribute("y1", String(ay));
    item.tickEl.setAttribute("x2", String(ax + 4));
    item.tickEl.setAttribute("y2", String(ay));

    item.textEl.setAttribute("x", String(ax + 8));
    item.textEl.setAttribute("y", String(ay + 4 + shift));
  }

  for (let i = 0; i < evCount; i++) {
    const item = _eventItems[i];
    const ax = evAnchorX[i];
    const ay = evAnchorY[i];
    const lx = evLabelX[i];
    const finalY = evLabelY[i] + (_lastShifts.get(item.key) ?? 0);

    item.lineEl.setAttribute("points", `${ax},${ay} ${evElbowX[i]},${ay} ${lx},${finalY}`);
    item.circEl.setAttribute("cx", String(ax));
    item.circEl.setAttribute("cy", String(ay));
    item.textEl.setAttribute("x", String(evTextX[i]));
    item.textEl.setAttribute("y", String(finalY));
  }

  // Store on window for keyboard tooltip access
  window.__lastAnchors = anchorList;

  // Notify hover system
  if (_onAnchorsRendered) {
    _onAnchorsRendered(anchorList);
  }
}
