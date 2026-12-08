// Hover hit-testing — depth-aware 3D strand picking, event markers, rich universal tooltips
//
// Picking strategy:
// - Event markers checked first (top layer in SVG overlay).
// - Strands picked in true 3D screen space via 60-bucket AABB culling + exact projected
//   segment distance (`pickStrandAtScreen3D`), respecting active thread-type filters and
//   favoring nearest-to-camera / focal non-people threads.
// - Keeps `window.__pickingCanvas` / `__pickingReady` / `__pickingRebuildMs` synced via
//   a fast (< 0.5 ms) drawImage blit from the cached strands layer for Playwright tests.

import { getCamera } from "./viewport.js";
import { getVisibleThreadTypeMask } from "./filters.js";
import { pickStrandAtScreen3D } from "../geometry/strand-geometry.js";
import { syncStrandsToCanvas } from "../render/strands.js";
import { THREAD_TYPE_BY_ID } from "../config.js";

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

let _pendingPointer = null;
let _pointerRafId = 0;

const HIT_RADIUS = 20;
const HIT_RADIUS_SQ = HIT_RADIUS * HIT_RADIUS;
const STRAND_HIT_CSS_PX = 4.5;

// ── Initialization ──────────────────────────────────────────

export function initHover(canvas, tooltipEl) {
  _canvas = canvas;
  _tooltipEl = tooltipEl;

  document.addEventListener("pointermove", _onPointerMove, { passive: true });
  canvas.addEventListener("pointerleave", _onPointerLeave);

  _createPickingCanvas();
}

export function setStrands(strands) {
  _strands = strands;
  _pickingDirty = true;
}

export function setStrandGeometry(geometry) {
  _geometry = geometry;
  _pickingDirty = true;
}

export function invalidatePicking() {
  _pickingDirty = true;
  _clearStrandHover();
}

export function getHoveredIndex() {
  return _hoveredStrandIndex;
}

export function setEventAnchors(anchors) {
  _eventAnchors = anchors;
}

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

export function pickStrandIndex(px, py) {
  if (!_geometry || _strands.length === 0 || !_canvas) return -1;

  const vw = _canvas.clientWidth || window.innerWidth;
  const vh = _canvas.clientHeight || window.innerHeight;
  if (px < 0 || py < 0 || px >= vw || py >= vh) return -1;

  const cam = getCamera();
  const mask = getVisibleThreadTypeMask();
  return pickStrandAtScreen3D(_geometry, cam, px, py, STRAND_HIT_CSS_PX, mask);
}

export function pickStrand(px, py) {
  const idx = pickStrandIndex(px, py);
  return idx >= 0 && idx < _strands.length ? _strands[idx] : null;
}

// ── Tooltip display ─────────────────────────────────────────

function _fmtYear(y) {
  return y < 0 ? `${Math.abs(y)} BCE` : `${y} CE`;
}

function _escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function _buildTooltipHTML(info) {
  if (!info) return "";

  // Point-in-time historical event
  if (info.title !== undefined) {
    const yearLabel = _fmtYear(info.year);
    const cat = info.category ? info.category : "event";
    const url = info.sourceUrl || `https://www.wikidata.org/wiki/${info.qid || ""}`;
    return `<strong>${_escapeHtml(info.title)}</strong><br><small>${yearLabel} · ${_escapeHtml(cat)}</small><br><a href="${_escapeHtml(url)}" target="_blank" rel="noopener">wikidata</a>`;
  }

  // Universal thread entity (people, countries, wars, dynasties, movements, institutions, crises)
  if (info.type !== undefined && info.name !== undefined) {
    const typeMeta = THREAD_TYPE_BY_ID[info.type];
    const badgeColor = typeMeta ? typeMeta.color : "#ccc";
    const badgeLabel = typeMeta ? typeMeta.label : info.type;
    const sLabel = _fmtYear(info.start);
    const eLabel = info.ongoing ? "present" : _fmtYear(info.end);
    const spanText = info.start === info.end && !info.ongoing ? sLabel : `${sLabel} – ${eLabel}`;
    const rawSpan = info.end - info.start;
    // Account for no-year-zero if crossing BCE→CE
    const yrs = info.start < 0 && info.end > 0 ? rawSpan - 1 : rawSpan;
    const durSuffix = yrs > 0 ? ` · ${yrs.toLocaleString()} yr${yrs === 1 ? "" : "s"}` : "";
    const url = info.sourceUrl || "";
    let html = `<div style="font-size:10px;text-transform:uppercase;letter-spacing:0.06em;color:${badgeColor};margin-bottom:2px">${_escapeHtml(badgeLabel)}</div>`;
    html += `<strong>${_escapeHtml(info.name)}</strong><br><small>${spanText}${durSuffix}</small>`;
    if (url) {
      html += `<br><a href="${_escapeHtml(url)}" target="_blank" rel="noopener">wikidata</a>`;
    }
    return html;
  }

  // Legacy person record fallback
  if (info.name !== undefined) {
    const bLabel = _fmtYear(info.birth);
    const dLabel = _fmtYear(info.death);
    const url = info.sourceUrl || "";
    let html = `<strong>${_escapeHtml(info.name)}</strong><br><small>${bLabel} – ${dLabel}</small>`;
    if (url) {
      html += `<br><a href="${_escapeHtml(url)}" target="_blank" rel="noopener">wikidata</a>`;
    }
    return html;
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

  const offsetX = 14;
  const offsetY = -12;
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

export function showTooltipForEvent(event, sx, sy) {
  _showTooltip(event, sx, sy);
}

// ── Event handlers ──────────────────────────────────────────

function _processPointerMove(px, py) {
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

  const idx = pickStrandIndex(px, py);
  if (idx >= 0) {
    const strand = _strands[idx];
    const meta = strand && (strand.entity || strand.person);
    if (meta) {
      if (idx !== _hoveredStrandIndex) {
        _hoveredStrandIndex = idx;
        _hoveredEvent = null;
        _showTooltip(meta, px, py);
        if (_onHighlight) _onHighlight(null);
        _requestRender();
      }
      return;
    }
  }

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

export function onHoverRenderRequest(cb) {
  _renderCallback = cb;
}

function _requestRender() {
  if (_renderCallback) _renderCallback();
}
