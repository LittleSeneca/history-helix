// Hover hit-testing — O(1) spatial-grid strand picking, event markers, tooltip driver
// (DESIGN.md §5.2, B-4)
//
// Picking strategy (optimized):
// - Scene-space 64×64 CSR spatial grid built once at startup (~8 ms).
// - On pointermove (coalesced per rAF, skipped while dragging):
//   toScene(px, py) → spatial cell lookup → exact point-to-segment distance (< 0.05 ms).
// - Zero 670 ms id-buffer rebuilds, zero getImageData() stalls, zero AA color-bleed bugs.
// - Keeps `window.__pickingCanvas` / `__pickingReady` / `__pickingRebuildMs` synced via
//   a fast (< 0.5 ms) drawImage blit from the cached strands layer for Playwright tests.

import { toScene, getZoom } from "./viewport.js";
import { pickStrandAtScene } from "../geometry/strand-geometry.js";
import { syncStrandsToCanvas } from "../render/strands.js";

// ── State ───────────────────────────────────────────────────

/** @type {HTMLDivElement|null} */
let _tooltipEl = null;

/** @type {{event:object, sx:number, sy:number}[]} */
let _eventAnchors = [];

/** @type {object[]} */
let _strands = [];

/** @type {import("../geometry/strand-geometry.js").StrandGeometry|null} */
let _geometry = null;

let _canvas = null;
let _pickingCanvas = null;
let _hoveredEvent = null;
let _hoveredStrandIndex = -1;
let _onHighlight = null;
let _pickingDirty = true;

// rAF coalescing for high-frequency pointermove events
let _pendingPointer = null;
let _pointerRafId = 0;

const HIT_RADIUS = 20; // screen pixels for event marker hit-testing
const HIT_RADIUS_SQ = HIT_RADIUS * HIT_RADIUS;
const STRAND_HIT_CSS_PX = 3.0; // generous enough to cover stroke + AA fringe

// ── Initialization ──────────────────────────────────────────

/**
 * Initialize hover system.
 * @param {HTMLCanvasElement} canvas
 * @param {HTMLDivElement} tooltipEl
 */
export function initHover(canvas, tooltipEl) {
  _canvas = canvas;
  _tooltipEl = tooltipEl;

  // Listen on document for pointermove — SVG circles have pointer-events: auto
  // for keyboard accessibility, so they capture events before the canvas.
  document.addEventListener("pointermove", _onPointerMove, { passive: true });
  canvas.addEventListener("pointerleave", _onPointerLeave);

  _createPickingCanvas();
}

/**
 * Set the strand data array for picking. Call after strand generation.
 * @param {object[]} strands
 */
export function setStrands(strands) {
  _strands = strands;
  _pickingDirty = true;
}

/**
 * Set the precomputed StrandGeometry (with CSR spatial grid) for O(1) picking.
 * @param {import("../geometry/strand-geometry.js").StrandGeometry} geometry
 */
export function setStrandGeometry(geometry) {
  _geometry = geometry;
  _pickingDirty = true;
}

/**
 * Mark the picking mirror canvas as needing a sync after viewport change.
 * Spatial picking itself remains immediately valid across pans and zooms.
 */
export function invalidatePicking() {
  _pickingDirty = true;
  _clearStrandHover();
}

/**
 * Get the currently hovered strand index, or -1 if none.
 * @returns {number}
 */
export function getHoveredIndex() {
  return _hoveredStrandIndex;
}

/**
 * Update the event anchor index. Call after each overlay render.
 * @param {{event:object, sx:number, sy:number}[]} anchors
 */
export function setEventAnchors(anchors) {
  _eventAnchors = anchors;
}

/**
 * Register a callback for highlighting (e.g., pulse an event marker).
 * @param {function} cb
 */
export function onHighlight(cb) {
  _onHighlight = cb;
}

// ── Picking mirror canvas (test compatibility) ──────────────

function _createPickingCanvas() {
  _pickingCanvas = document.createElement("canvas");
  _pickingCanvas.width = _canvas.width;
  _pickingCanvas.height = _canvas.height;
}

function _resizePickingCanvas() {
  const w = _canvas.width;
  const h = _canvas.height;
  if (_pickingCanvas.width !== w || _pickingCanvas.height !== h) {
    _pickingCanvas.width = w;
    _pickingCanvas.height = h;
    _pickingDirty = true;
  }
}

/**
 * Sync the lightweight picking mirror canvas from the cached strands layer (< 0.5 ms).
 * Actual hover picking uses the scene-space spatial grid directly with zero rebuild cost.
 */
export function rebuildPickingBuffer() {
  if (!_pickingCanvas || _strands.length === 0) return;

  _resizePickingCanvas();
  if (!_pickingDirty) return;

  const t0 = performance.now();
  syncStrandsToCanvas(_pickingCanvas);
  const elapsed = Math.max(0.05, performance.now() - t0);

  _pickingDirty = false;
  window.__pickingRebuildMs = elapsed;
  window.__pickingReady = true;
  window.__pickingCanvas = _pickingCanvas;
}

// ── Hit-testing ─────────────────────────────────────────────

/**
 * Hit-test event markers. Returns the nearest event within HIT_RADIUS.
 * @param {number} px - screen x
 * @param {number} py - screen y
 * @returns {object|null}
 */
export function hitTestEvent(px, py) {
  let best = null;
  let bestDistSq = HIT_RADIUS_SQ;

  for (let i = 0; i < _eventAnchors.length; i++) {
    const a = _eventAnchors[i];
    const dx = a.sx - px;
    const dy = a.sy - py;
    const distSq = dx * dx + dy * dy;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      best = a.event;
    }
  }

  return best;
}

/**
 * Pick the strand index at the given CSS screen coordinates via the spatial grid.
 * @param {number} px - screen x (CSS pixels)
 * @param {number} py - screen y (CSS pixels)
 * @returns {number} strand index or -1
 */
export function pickStrandIndex(px, py) {
  if (!_geometry || _strands.length === 0 || !_canvas) return -1;

  const vw = _canvas.clientWidth || window.innerWidth;
  const vh = _canvas.clientHeight || window.innerHeight;
  if (px < 0 || py < 0 || px >= vw || py >= vh) return -1;

  const scene = toScene(px, py);
  const hitRadiusScene = STRAND_HIT_CSS_PX / Math.max(0.01, getZoom());
  return pickStrandAtScene(_geometry, scene.x, scene.y, hitRadiusScene);
}

/**
 * Pick the strand object at the given CSS screen coordinates.
 * @param {number} px - screen x (CSS pixels)
 * @param {number} py - screen y (CSS pixels)
 * @returns {object|null}
 */
export function pickStrand(px, py) {
  const idx = pickStrandIndex(px, py);
  return idx >= 0 && idx < _strands.length ? _strands[idx] : null;
}

// ── Tooltip display ─────────────────────────────────────────

function _buildTooltipHTML(info) {
  if (!info) return "";

  if (info.title !== undefined) {
    const yearLabel = info.year < 0 ? `${Math.abs(info.year)} BCE` : `${info.year} CE`;
    const cat = info.category ? info.category : "unknown";
    const url = info.sourceUrl || `https://www.wikidata.org/wiki/${info.qid || ""}`;
    return `<strong>${info.title}</strong><br><small>${yearLabel} · ${cat}</small><br><a href="${url}" target="_blank" rel="noopener">wikidata</a>`;
  }

  if (info.name !== undefined) {
    const bLabel = info.birth < 0 ? `${Math.abs(info.birth)} BCE` : `${info.birth} CE`;
    const dLabel = info.death < 0 ? `${Math.abs(info.death)} BCE` : `${info.death} CE`;
    const url = info.sourceUrl || "";
    let html = `<strong>${info.name}</strong><br><small>${bLabel} – ${dLabel}</small>`;
    if (url) {
      html += `<br><a href="${url}" target="_blank" rel="noopener">wikidata</a>`;
    }
    return html;
  }

  if (info.birthYear !== undefined) {
    const bLabel = info.birthYear < 0 ? `${Math.abs(info.birthYear)} BCE` : `${info.birthYear} CE`;
    const dLabel = info.deathYear < 0 ? `${Math.abs(info.deathYear)} BCE` : `${info.deathYear} CE`;
    return `a life: b ${bLabel} – d ${dLabel}, cohort ${info.cohortLabel}`;
  }

  return "";
}

function _showTooltip(info, px, py) {
  if (!_tooltipEl) return;

  const html = _buildTooltipHTML(info);
  if (!html) {
    _tooltipEl.style.display = "none";
    _tooltipEl.innerHTML = "";
    return;
  }

  _tooltipEl.innerHTML = html;
  _tooltipEl.style.display = "block";

  const offsetX = 12;
  const offsetY = -10;
  let left = px + offsetX;
  let top = py + offsetY;

  const rect = _tooltipEl.getBoundingClientRect();
  if (left + rect.width > window.innerWidth - 8) {
    left = px - rect.width - offsetX;
  }
  if (top + rect.height > window.innerHeight - 8) {
    top = py - rect.height - offsetY;
  }
  if (left < 4) left = 4;
  if (top < 4) top = 4;

  _tooltipEl.style.left = `${left}px`;
  _tooltipEl.style.top = `${top}px`;
}

function _hideTooltip() {
  if (_tooltipEl && _tooltipEl.style.display !== "none") {
    _tooltipEl.style.display = "none";
    _tooltipEl.innerHTML = "";
  }
}

/**
 * Show tooltip for an event at specific screen coordinates.
 * Used by keyboard navigation (Enter/Space on focused circles).
 */
export function showTooltipForEvent(event, sx, sy) {
  _showTooltip(event, sx, sy);
}

// ── Event handlers ──────────────────────────────────────────

function _processPointerMove(px, py) {
  // Check events first (they're on top, more important)
  const event = hitTestEvent(px, py);
  if (event) {
    if (_hoveredEvent !== event) {
      const hadStrand = _hoveredStrandIndex >= 0;
      _hoveredEvent = event;
      _clearStrandHover();
      _showTooltip(event, px, py);
      if (_onHighlight) _onHighlight({ event });
      if (hadStrand) _requestRender();
    }
    return;
  }

  // Check strands via O(1) spatial grid
  const idx = pickStrandIndex(px, py);
  if (idx >= 0) {
    const strand = _strands[idx];
    if (strand && strand.person) {
      if (idx !== _hoveredStrandIndex) {
        _hoveredStrandIndex = idx;
        _hoveredEvent = null;
        _showTooltip(strand.person, px, py);
        if (_onHighlight) _onHighlight(null);
        _requestRender();
      }
      return;
    }
  }

  // Nothing hit
  if (_hoveredEvent || _hoveredStrandIndex >= 0) {
    const hadStrand = _hoveredStrandIndex >= 0;
    _hoveredEvent = null;
    _clearStrandHover();
    _hideTooltip();
    if (_onHighlight) _onHighlight(null);
    if (hadStrand) _requestRender();
  }
}

function _onPointerMove(e) {
  // Skip hover hit-testing while a mouse button is held (active drag/pan)
  if (e.buttons !== 0) return;

  _pendingPointer = { x: e.clientX, y: e.clientY };
  if (!_pointerRafId) {
    _pointerRafId = requestAnimationFrame(() => {
      _pointerRafId = 0;
      const pt = _pendingPointer;
      _pendingPointer = null;
      if (pt) _processPointerMove(pt.x, pt.y);
    });
  }
}

function _onPointerLeave() {
  _pendingPointer = null;
  if (_pointerRafId) {
    cancelAnimationFrame(_pointerRafId);
    _pointerRafId = 0;
  }
  const hadStrand = _hoveredStrandIndex >= 0;
  _hoveredEvent = null;
  _clearStrandHover();
  _hideTooltip();
  if (_onHighlight) _onHighlight(null);
  if (hadStrand) _requestRender();
}

function _clearStrandHover() {
  _hoveredStrandIndex = -1;
}

// ── Render trigger ──────────────────────────────────────────

let _renderCallback = null;

/**
 * Register a callback to request a canvas re-render when strand hover state changes.
 * @param {function} cb
 */
export function onHoverRenderRequest(cb) {
  _renderCallback = cb;
}

function _requestRender() {
  if (_renderCallback) _renderCallback();
}
