// 3D-projected SVG overlay — viewport-aware landmark labels, magnitude-scaled markers,
// cached glyph metrics, and zero overlapping labels at any 3D angle or zoom level.
//
// Works in tandem with src/render/dots.js:
//   - dots.js renders hundreds/thousands of zoom-progressive unlabeled 3D dots on Canvas.
//   - overlay.js promotes the highest-prominence ON-SCREEN events (up to ~40–60 depending
//     on zoom) into crisp labeled SVG landmarks with leader lines & Tab accessibility,
//     sharing exact (wx, wy, wz) 3D coordinates so dots graduate seamlessly without jumping.

import { noisyProject3D, u } from "../geometry/helix.js";
import { projectPoint3D } from "../geometry/camera3d.js";
import { eventVisualScale, dotProminence, dotAppearZoom } from "../geometry/prominence.js";
import { typeColorAt } from "./palette.js";
import { LABEL_OFFSET_X, ALL_THREAD_TYPES_MASK, ALL_PEOPLE_CAT_MASK, ALL_SUBCAT_MASKS } from "../config.js";
import { assignTracks, decolideAllLabels } from "./labels.js";
import { getCamera, getLODThreshold } from "../interaction/viewport.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const SPINE_SAMPLES = 720;

const CATEGORY_COLORS = {
  war: "#e65548",
  politics: "#e8b84b",
  dynasty: "#a678e2",
  science: "#5a7d9a",
  exploration: "#56a8e8",
  religion: "#4ec48b",
  culture: "#4ec48b",
  disaster: "#e68a3e",
  economy: "#56a8e8",
};

/** @type {function|null} */
let _onAnchorsRendered = null;

export function onAnchorsRendered(cb) {
  _onAnchorsRendered = cb;
}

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

/** @type {Float32Array|null} */
let _spine3D = null;

let _eraItems = [];
let _eventItems = [];
let _labeledEventIds = new Set();

let _builtGeomVersion = -1;
let _lastEventsRef = null;
let _lastLod = -1;
let _lastHiddenKey = "";
let _lastTypeMask = -1;
let _lastSubCatKey = "";
let _lastColorMode = "type";
let _lastShowEvents = true;
let _lastViewportBucket = "";
let _lastCamKey = "";
let _lastShifts = new Map();

export function invalidateOverlayGeometry() {
  _geomVersion++;
  _builtGeomVersion = -1;
  _spine3D = null;
  _lastEventsRef = null;
  _lastCamKey = "";
  _lastViewportBucket = "";
}

/**
 * IDs of events currently rendered as labeled SVG landmarks (skipped by Canvas dots).
 * @returns {Set<string>}
 */
export function getLabeledEventIds() {
  return _labeledEventIds;
}

function _ensureSpine3D() {
  if (_spine3D) return _spine3D;
  const arr = new Float32Array((SPINE_SAMPLES + 1) * 3);
  for (let i = 0; i <= SPINE_SAMPLES; i++) {
    const p = noisyProject3D(i / SPINE_SAMPLES);
    arr[i * 3] = p.x;
    arr[i * 3 + 1] = p.y;
    arr[i * 3 + 2] = p.z;
  }
  _spine3D = arr;
  return arr;
}

function _buildProjectedGuidePathD(cam) {
  const pts = _ensureSpine3D();
  const parts = [];
  let penDown = false;
  for (let i = 0; i <= SPINE_SAMPLES; i++) {
    const o = i * 3;
    const sp = projectPoint3D(pts[o], pts[o + 1], pts[o + 2], cam);
    if (!sp.visible) {
      penDown = false;
      continue;
    }
    const cmd = penDown ? "L" : "M";
    parts.push(`${cmd}${sp.x.toFixed(1)} ${sp.y.toFixed(1)}`);
    penDown = true;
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
  _guidePath.setAttribute("stroke-width", "0.6");
  _guidePath.setAttribute("opacity", "0.22");
  _guidePath.setAttribute("pointer-events", "none");

  _eraG = document.createElementNS(SVG_NS, "g");
  _eventsG = document.createElementNS(SVG_NS, "g");

  _rootG.appendChild(_guidePath);
  _rootG.appendChild(_eraG);
  _rootG.appendChild(_eventsG);
  svg.appendChild(_rootG);

  _builtGeomVersion = -1;
  _eraItems = [];
  _eventItems = [];
  _labeledEventIds = new Set();
  _lastEventsRef = null;
  _lastCamKey = "";
  _lastViewportBucket = "";
}

function _rebuildStaticGeometry() {
  _ensureSpine3D();

  while (_eraG.firstChild) _eraG.firstChild.remove();
  _eraItems = [];

  const frag = document.createDocumentFragment();
  for (let i = 0; i < ERA_MARKERS.length; i++) {
    const era = ERA_MARKERS[i];
    const up = u(era.year);
    if (up < 0 || up > 1) continue;
    const p3 = noisyProject3D(up);

    const tickEl = document.createElementNS(SVG_NS, "line");
    tickEl.setAttribute("stroke", "#8b9a8b");
    tickEl.setAttribute("stroke-width", "0.6");
    tickEl.setAttribute("opacity", "0.55");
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
      wx: p3.x,
      wy: p3.y,
      wz: p3.z,
      tickEl,
      textEl,
      dxLeft: 0,
      dyTop: -8,
      width: 0,
      height: 10,
    });
  }
  _eraG.appendChild(frag);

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

// ── Viewport-aware labeled event selection ──────────────────

function _selectEventsForLabels(
  events,
  cam,
  lodThreshold,
  hiddenCategories,
  visibleTypeMask,
  showEvents,
  visibleSubCatMasks = ALL_SUBCAT_MASKS,
) {
  if (!showEvents || !events || events.length === 0 || visibleTypeMask === 0) return [];

  const zoomRatio = cam.zoom / Math.max(1e-6, cam.baseScale || 1);
  // Keep label count readable & uncluttered: ~36 at 1× overview, rising gently to ~56 zoomed in
  const maxLabels = Math.min(58, Math.round(34 + Math.max(0, Math.log2(Math.max(1, zoomRatio))) * 6));
  const margin = 64;
  const vw = cam.screenW;
  const vh = cam.screenH;

  // Count active thread types across all 7 categories (bits 0..6, including People).
  // When hiding 1-2 types from a broad view (5-6 active), select from the stable
  // unfiltered top-maxLabels set so hiding a category cleanly removes its markers
  // without shuffling unrelated labels. When focusing/soloing (<= 4 active), backfill
  // the full label budget exclusively for the chosen categories.
  let activeTypes = 0;
  for (let b = 0; b <= 6; b++) {
    if ((visibleTypeMask & (1 << b)) !== 0) activeTypes++;
  }
  const preserveStability = activeTypes >= 5 && activeTypes < 7;
  // When soloing 1–2 categories (e.g. Only → People), gently relax appearZoom so
  // that category's signature milestones surface cleanly at 1× overview.
  const effectiveZoom = activeTypes === 1
    ? zoomRatio * 3.6
    : activeTypes === 2
      ? zoomRatio * 2.2
      : zoomRatio;

  const isVisibleItem = (e) => {
    if (e.typeIdx != null) {
      if ((visibleTypeMask & (1 << e.typeIdx)) === 0) return false;
      const pMask = e.parentSubCatMask ?? e.parentPeopleCatMask;
      if (pMask != null && (pMask & visibleSubCatMasks[e.typeIdx]) === 0) {
        return false;
      }
      return true;
    }
    if (hiddenCategories && e.category && hiddenCategories.has(e.category)) return false;
    return true;
  };

  const candidates = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];

    if (!preserveStability && !isVisibleItem(e)) continue;

    // Progressive prominence/zoom filter: bigger events appear further out, smaller on zoom-in
    const prom = e.prom != null ? e.prom : dotProminence(e);
    const appearZ = e.appearZoom != null ? e.appearZoom : dotAppearZoom(prom);
    const passesZoom = appearZ <= effectiveZoom;
    const passesLod = (e.sitelinks || 0) >= lodThreshold && appearZ <= Math.max(1.02, effectiveZoom * 1.15);
    if (!passesZoom && !passesLod) {
      if (e.appearZoom != null && e.appearZoom > Math.max(1.05, effectiveZoom * 1.2)) break;
      continue;
    }

    let wx = e.wx;
    let wy = e.wy;
    let wz = e.wz;
    if (wx == null) {
      const p3 = noisyProject3D(u(e.year));
      wx = p3.x;
      wy = p3.y;
      wz = p3.z;
    }

    const sp = projectPoint3D(wx, wy, wz, cam);
    if (!sp.visible) continue;
    if (sp.x < -margin || sp.x > vw + margin || sp.y < -margin || sp.y > vh + margin) {
      continue;
    }

    candidates.push({
      ...e,
      wx,
      wy,
      wz,
      prom,
      anchorX: sp.x,
      anchorY: sp.y,
      depth: sp.vx >= 0 ? 1 : -1,
    });
  }

  if (candidates.length === 0) return [];

  // Promote the highest-prominence ON-SCREEN events into labeled SVG landmarks
  candidates.sort((a, b) => b.prom - a.prom || (b.sitelinks || 0) - (a.sitelinks || 0));
  const top = candidates.slice(0, maxLabels);
  return preserveStability ? top.filter(isVisibleItem) : top;
}

function _rebuildEventNodes(
  events,
  cam,
  lodThreshold,
  hiddenCategories,
  visibleTypeMask,
  showEvents,
  colorMode,
  visibleSubCatMasks = ALL_SUBCAT_MASKS,
) {
  while (_eventsG.firstChild) _eventsG.firstChild.remove();
  _eventItems = [];
  _labeledEventIds = new Set();

  const positioned = _selectEventsForLabels(
    events,
    cam,
    lodThreshold,
    hiddenCategories,
    visibleTypeMask,
    showEvents,
    visibleSubCatMasks,
  );
  if (positioned.length === 0) return;

  const placements = assignTracks(positioned);

  const frag = document.createDocumentFragment();
  for (let i = 0; i < positioned.length; i++) {
    const e = positioned[i];
    const pl = placements[i];
    if (!pl || pl.clusterSize === 0) continue;

    const color = e.colorType != null && e.paletteIdx != null
      ? typeColorAt(e.colorType, e.paletteIdx, colorMode)
      : (e.color || CATEGORY_COLORS[e.category] || "#c49a6c");
    const yearLabel = e.year < 0 ? `${Math.abs(e.year)} BCE` : `${e.year} CE`;
    const scale = e.scale || eventVisualScale(e.sitelinks || 15, e.category || "");

    const lineEl = document.createElementNS(SVG_NS, "polyline");
    lineEl.setAttribute("fill", "none");
    lineEl.setAttribute("stroke", color);
    lineEl.setAttribute("stroke-width", scale.lineWidth.toFixed(2));
    lineEl.setAttribute("opacity", (0.35 + 0.30 * scale.prom).toFixed(2));
    lineEl.setAttribute("pointer-events", "none");
    lineEl.setAttribute("data-event-id", e.id || "");
    lineEl.setAttribute("data-category", e.category || "");
    lineEl.setAttribute("data-label-key", `event:${i}`);
    frag.appendChild(lineEl);

    let haloEl = null;
    if (scale.haloRadius > 0) {
      haloEl = document.createElementNS(SVG_NS, "circle");
      haloEl.setAttribute("r", scale.haloRadius.toFixed(1));
      haloEl.setAttribute("fill", color);
      haloEl.setAttribute("opacity", (0.14 + 0.14 * scale.prom).toFixed(2));
      haloEl.setAttribute("pointer-events", "none");
      frag.appendChild(haloEl);
    }

    const circEl = document.createElementNS(SVG_NS, "circle");
    circEl.setAttribute("r", scale.radius.toFixed(2));
    circEl.setAttribute("fill", color);
    if (scale.prom >= 0.56) {
      circEl.setAttribute("stroke", "#fff8ee");
      circEl.setAttribute("stroke-width", "0.9");
    }
    circEl.setAttribute("opacity", scale.opacity.toFixed(2));
    circEl.setAttribute("pointer-events", "auto");
    circEl.style.cursor = "pointer";
    circEl.setAttribute("tabindex", "0");
    circEl.setAttribute("role", "button");
    circEl.setAttribute("aria-label", `${e.title || "Event"} — ${yearLabel}, ${e.category || ""}. Click to read Wikipedia.`);
    circEl.setAttribute("data-event-id", e.id || "");
    circEl.setAttribute("data-category", e.category || "");
    circEl.setAttribute("data-sitelinks", String(e.sitelinks || 0));
    frag.appendChild(circEl);

    const textEl = document.createElementNS(SVG_NS, "text");
    textEl.setAttribute("x", "0");
    textEl.setAttribute("y", "0");
    textEl.setAttribute("text-anchor", "start");
    textEl.setAttribute("fill", color);
    textEl.setAttribute("stroke", "#0b0c10");
    textEl.setAttribute("stroke-width", scale.prom >= 0.65 ? "3.6" : "3");
    textEl.setAttribute("stroke-linejoin", "round");
    textEl.setAttribute("paint-order", "stroke");
    textEl.setAttribute("font-family", "system-ui, -apple-system, sans-serif");
    textEl.setAttribute("font-size", scale.fontSize.toFixed(1));
    textEl.setAttribute("font-weight", scale.fontWeight);
    textEl.setAttribute("opacity", scale.opacity.toFixed(2));
    textEl.setAttribute("pointer-events", "none");
    textEl.setAttribute("data-event-id", e.id || "");
    textEl.setAttribute("data-category", e.category || "");
    textEl.setAttribute("data-label-key", `event:${i}`);

    if (pl.clustered && pl.clusterSize > 1) {
      textEl.textContent = `+${pl.clusterSize} more`;
      textEl.setAttribute("font-weight", "bold");
    } else {
      const maxLen = scale.prom >= 0.6 ? 34 : 28;
      let title = e.title;
      if (title.length > maxLen) title = title.slice(0, maxLen - 1) + "\u2026";
      textEl.textContent = `${title} (${yearLabel})`;
    }
    frag.appendChild(textEl);

    if (e.id) _labeledEventIds.add(e.id);

    _eventItems.push({
      key: `event:${i}`,
      event: e,
      scale,
      trackOffset: LABEL_OFFSET_X + Math.min(pl.track, 6) * 16 + scale.radius * 1.4,
      lineEl,
      haloEl,
      circEl,
      textEl,
      dyTop: -scale.fontSize * 0.88,
      width: 0,
      height: scale.fontSize * 1.15,
      lastAnchor: "start",
    });
  }

  _eventsG.appendChild(frag);

  for (let i = 0; i < _eventItems.length; i++) {
    const item = _eventItems[i];
    const box = item.textEl.getBBox();
    item.dyTop = box.y;
    item.width = box.width;
    item.height = box.height;
  }
}

function _hiddenSetKey(hiddenCategories) {
  if (!hiddenCategories || hiddenCategories.size === 0) return "";
  return [...hiddenCategories].sort().join("|");
}

function _cameraShapeKey(cam) {
  return `${cam.zoom.toFixed(5)}|${cam.yaw.toFixed(4)}|${cam.pitch.toFixed(4)}|${cam.perspective ? 1 : 0}|${cam.tx.toFixed(1)}|${cam.ty.toFixed(1)}|${cam.tz.toFixed(1)}`;
}

/**
 * Coarse viewport region bucket so viewport-aware label promotion refreshes smoothly
 * as you zoom into a different era or pan across the helix without rebuilding SVG DOM
 * on every single pixel of drag.
 */
function _viewportBucketKey(cam) {
  const ratio = cam.zoom / Math.max(1e-6, cam.baseScale || 1);
  const zBucket = Math.round(Math.log2(Math.max(0.25, ratio)) * 4);
  // Pan step proportional to current view span (~30% of viewport width), scaling down to 2 units at 400×
  const step = Math.max(2, (cam.screenW * 0.3) / Math.max(1e-5, cam.zoom));
  const bx = Math.round(cam.tx / step);
  const by = Math.round(cam.ty / step);
  const bz = Math.round(cam.tz / step);
  return `${zBucket}|${bx}|${by}|${bz}`;
}

// ── Main draw entry point ───────────────────────────────────

export function drawOverlay(
  svg,
  vw,
  vh,
  events,
  hiddenCategories,
  opts = {},
) {
  _ensureMounted(svg);

  let setChanged = false;
  if (_builtGeomVersion !== _geomVersion) {
    _rebuildStaticGeometry();
    setChanged = true;
  }

  const cam = getCamera();
  const lodThreshold = getLODThreshold();
  const hiddenKey = _hiddenSetKey(hiddenCategories);
  const visibleTypeMask = opts.visibleTypeMask ?? ALL_THREAD_TYPES_MASK;
  const visibleSubCatMasks = opts.visibleSubCatMasks || [
    opts.visiblePeopleCatMask ?? ALL_PEOPLE_CAT_MASK,
    0x3f, 0x3f, 0x3f, 0x3f, 0x3f, 0x3f,
  ];
  const subCatKey = visibleSubCatMasks.join("|");
  const colorMode = opts.colorMode || "type";
  const showEvents = opts.showEvents !== false;
  const selectedEventId = opts.selectedEventId || null;
  const vpBucket = _viewportBucketKey(cam);

  if (
    setChanged ||
    events !== _lastEventsRef ||
    lodThreshold !== _lastLod ||
    hiddenKey !== _lastHiddenKey ||
    visibleTypeMask !== _lastTypeMask ||
    subCatKey !== _lastSubCatKey ||
    colorMode !== _lastColorMode ||
    showEvents !== _lastShowEvents ||
    vpBucket !== _lastViewportBucket
  ) {
    _rebuildEventNodes(
      events,
      cam,
      lodThreshold,
      hiddenCategories,
      visibleTypeMask,
      showEvents,
      colorMode,
      visibleSubCatMasks,
    );
    _lastEventsRef = events;
    _lastLod = lodThreshold;
    _lastHiddenKey = hiddenKey;
    _lastTypeMask = visibleTypeMask;
    _lastSubCatKey = subCatKey;
    _lastColorMode = colorMode;
    _lastShowEvents = showEvents;
    _lastViewportBucket = vpBucket;
    setChanged = true;
  }

  const camKey = _cameraShapeKey(cam);
  const needDecollide = setChanged || camKey !== _lastCamKey;

  _guidePath.setAttribute("d", _buildProjectedGuidePathD(cam));

  const eraCount = _eraItems.length;
  const evCount = _eventItems.length;
  const boxes = needDecollide ? [] : null;

  const eraScreenX = new Float64Array(eraCount);
  const eraScreenY = new Float64Array(eraCount);
  const eraVis = new Uint8Array(eraCount);
  const eraAlpha = new Float32Array(eraCount);

  for (let i = 0; i < eraCount; i++) {
    const item = _eraItems[i];
    const sp = projectPoint3D(item.wx, item.wy, item.wz, cam);
    eraScreenX[i] = sp.x;
    eraScreenY[i] = sp.y;
    eraVis[i] = sp.visible ? 1 : 0;
    eraAlpha[i] = 0.45 + 0.45 * (sp.depthNorm * 0.5 + 0.5);

    if (needDecollide && sp.visible) {
      const lx = sp.x + 8;
      const ly = sp.y + 4;
      boxes.push({
        key: item.key,
        left: lx + item.dxLeft,
        right: lx + item.dxLeft + item.width,
        top: ly + item.dyTop,
        bottom: ly + item.dyTop + item.height,
      });
    }
  }

  const evAnchorX = new Float64Array(evCount);
  const evAnchorY = new Float64Array(evCount);
  const evLabelX = new Float64Array(evCount);
  const evLabelY = new Float64Array(evCount);
  const evElbowX = new Float64Array(evCount);
  const evTextX = new Float64Array(evCount);
  const evSideLeft = new Uint8Array(evCount);
  const evVis = new Uint8Array(evCount);
  const evAlpha = new Float32Array(evCount);
  const anchorList = [];

  for (let i = 0; i < evCount; i++) {
    const item = _eventItems[i];
    const e = item.event;
    const sp = projectPoint3D(e.wx, e.wy, e.wz, cam);

    evAnchorX[i] = sp.x;
    evAnchorY[i] = sp.y;
    evVis[i] = sp.visible ? 1 : 0;

    const isLeft = sp.vx < 0;
    evSideLeft[i] = isLeft ? 1 : 0;
    const dir = isLeft ? -1 : 1;
    const lx = sp.x + dir * item.trackOffset;
    const ly = sp.y + 4;
    const ex = sp.x + dir * LABEL_OFFSET_X * 0.55;
    const tx = isLeft ? lx - 4 : lx + 4;

    evLabelX[i] = lx;
    evLabelY[i] = ly;
    evElbowX[i] = ex;
    evTextX[i] = tx;
    evAlpha[i] = item.scale.opacity * (0.46 + 0.54 * (sp.depthNorm * 0.5 + 0.5));

    if (sp.visible) {
      const leftEdge = isLeft ? tx - item.width : tx;
      const labelBox = {
        left: leftEdge - 3,
        right: leftEdge + item.width + 3,
        top: ly + item.dyTop - 2,
        bottom: ly + item.dyTop + item.height + 2,
      };
      anchorList.push({
        event: e,
        sx: sp.x,
        sy: sp.y,
        vz: sp.vz,
        radius: item.scale.radius,
        labelBox,
        itemKey: item.key,
      });

      if (needDecollide) {
        boxes.push({
          key: item.key,
          left: leftEdge,
          right: leftEdge + item.width,
          top: ly + item.dyTop,
          bottom: ly + item.dyTop + item.height,
        });
      }
    }
  }

  if (needDecollide) {
    _lastShifts = decolideAllLabels(boxes);
    _lastCamKey = camKey;
  }

  // Keep label hit boxes synced with final decollided vertical shifts
  for (let i = 0; i < anchorList.length; i++) {
    const a = anchorList[i];
    const dy = _lastShifts.get(a.itemKey) ?? 0;
    if (dy !== 0 && a.labelBox) {
      a.labelBox.top += dy;
      a.labelBox.bottom += dy;
    }
  }

  for (let i = 0; i < eraCount; i++) {
    const item = _eraItems[i];
    const show = eraVis[i] === 1;
    const disp = show ? "" : "none";
    item.tickEl.style.display = disp;
    item.textEl.style.display = disp;
    if (!show) continue;

    const ax = eraScreenX[i];
    const ay = eraScreenY[i];
    const shift = _lastShifts.get(item.key) ?? 0;

    item.tickEl.setAttribute("x1", String(ax - 4));
    item.tickEl.setAttribute("y1", String(ay));
    item.tickEl.setAttribute("x2", String(ax + 4));
    item.tickEl.setAttribute("y2", String(ay));
    item.tickEl.setAttribute("opacity", (eraAlpha[i] * 0.65).toFixed(2));

    item.textEl.setAttribute("x", String(ax + 8));
    item.textEl.setAttribute("y", String(ay + 4 + shift));
    item.textEl.setAttribute("opacity", eraAlpha[i].toFixed(2));
  }

  for (let i = 0; i < evCount; i++) {
    const item = _eventItems[i];
    const show = evVis[i] === 1;
    const disp = show ? "" : "none";
    item.lineEl.style.display = disp;
    item.circEl.style.display = disp;
    item.textEl.style.display = disp;
    if (item.haloEl) item.haloEl.style.display = disp;
    if (!show) continue;

    const ax = evAnchorX[i];
    const ay = evAnchorY[i];
    const lx = evLabelX[i];
    const finalY = evLabelY[i] + (_lastShifts.get(item.key) ?? 0);
    const desiredAnchor = evSideLeft[i] === 1 ? "end" : "start";
    if (item.lastAnchor !== desiredAnchor) {
      item.textEl.setAttribute("text-anchor", desiredAnchor);
      item.lastAnchor = desiredAnchor;
    }

    const alpha = evAlpha[i];
    const isSelected = selectedEventId != null && item.event.id === selectedEventId;
    item.lineEl.setAttribute("points", `${ax.toFixed(1)},${ay.toFixed(1)} ${evElbowX[i].toFixed(1)},${ay.toFixed(1)} ${lx.toFixed(1)},${finalY.toFixed(1)}`);
    item.lineEl.setAttribute("opacity", (isSelected ? 0.95 : alpha * (0.42 + 0.25 * item.scale.prom)).toFixed(2));

    if (item.haloEl) {
      item.haloEl.setAttribute("cx", ax.toFixed(1));
      item.haloEl.setAttribute("cy", ay.toFixed(1));
      item.haloEl.setAttribute("r", (isSelected ? item.scale.haloRadius * 1.35 + 4 : item.scale.haloRadius).toFixed(1));
      item.haloEl.setAttribute("opacity", (isSelected ? 0.42 : alpha * (0.16 + 0.14 * item.scale.prom)).toFixed(2));
    }

    item.circEl.setAttribute("cx", ax.toFixed(1));
    item.circEl.setAttribute("cy", ay.toFixed(1));
    item.circEl.setAttribute("r", (isSelected ? item.scale.radius + 1.6 : item.scale.radius).toFixed(2));
    if (isSelected) {
      item.circEl.setAttribute("stroke", "#ffffff");
      item.circEl.setAttribute("stroke-width", "2.2");
    } else if (item.scale.prom >= 0.56) {
      item.circEl.setAttribute("stroke", "#fff8ee");
      item.circEl.setAttribute("stroke-width", "0.9");
    } else {
      item.circEl.removeAttribute("stroke");
      item.circEl.removeAttribute("stroke-width");
    }
    item.circEl.setAttribute("opacity", Math.min(1, isSelected ? 1 : alpha * 1.05).toFixed(2));

    item.textEl.setAttribute("x", evTextX[i].toFixed(1));
    item.textEl.setAttribute("y", finalY.toFixed(1));
    item.textEl.setAttribute("opacity", Math.min(1, isSelected ? 1 : alpha * 1.05).toFixed(2));
  }

  window.__lastAnchors = anchorList;
  if (_onAnchorsRendered) {
    _onAnchorsRendered(anchorList);
  }
  return _labeledEventIds;
}
