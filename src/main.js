// History Helix — main bootstrap
//
// Loads data in parallel, builds typed-array strand geometry + spatial index,
// initializes WebGL2/cached canvas + persistent SVG overlay, and coalesces
// interactive updates via requestAnimationFrame dirty flags.

import { loadDemographics, loadPeople, loadEventsData, pop } from "./data/load.js";
import { peopleStrands } from "./geometry/coil.js";
import { buildStrandGeometry } from "./geometry/strand-geometry.js";
import {
  initStrandRenderer,
  invalidateStaticPaths,
  onStrandsCacheRefreshed,
  renderScene,
} from "./render/strands.js";
import {
  drawOverlay,
  invalidateOverlayGeometry,
  onAnchorsRendered,
} from "./render/overlay.js";
import { tMin, tMax, buildDensityCache } from "./geometry/helix.js";
import * as viewport from "./interaction/viewport.js";
import {
  initHover,
  setEventAnchors,
  setStrands,
  setStrandGeometry,
  invalidatePicking,
  rebuildPickingBuffer,
  getHoveredIndex,
  onHoverRenderRequest,
  showTooltipForEvent,
} from "./interaction/hover.js";
import {
  toggleCategory,
  getCategories,
  getHiddenCategories,
  getCurrentEra,
  invalidateEraSpineCache,
  onFiltersChanged,
  setSearchEvents,
  searchEvents,
  jumpToEvent,
} from "./interaction/filters.js";
import { createPanel, updateEraBanner, updateFilterRail } from "./ui/panel.js";
import { SPREAD } from "./config.js";

// ── DOM refs ────────────────────────────────────────────────

const canvas = document.getElementById("scene");
const svg = document.getElementById("overlay");
const ctx = canvas.getContext("2d");

// ── State ───────────────────────────────────────────────────

let strandHandle = null;
let strandData = [];
let eventData = [];
let demographicsReady = false;
let panel = null;
let _pickingSettleTimer = null;

// ── Dirty-flag rAF render scheduler ─────────────────────────

let _dirtyCanvas = false;
let _dirtyOverlay = false;
let _dirtyEra = false;
let _forceCrisp = false;
let _rafId = 0;

function _flushRender() {
  _rafId = 0;
  const doCanvas = _dirtyCanvas;
  const doOverlay = _dirtyOverlay;
  const doEra = _dirtyEra;
  const forceCrisp = _forceCrisp;

  _dirtyCanvas = false;
  _dirtyOverlay = false;
  _dirtyEra = false;
  _forceCrisp = false;

  if (!doCanvas && !doOverlay && !doEra) return;

  const t0 = performance.now();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  if (doCanvas && demographicsReady) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (strandHandle) {
      const hoveredIdx = getHoveredIndex();
      renderScene(ctx, strandHandle, vw, vh, {
        hoveredIndex: hoveredIdx >= 0 ? hoveredIdx : undefined,
        strands: strandData,
        forceCrisp,
      });
    }
    ctx.restore();
  }

  if (doOverlay) {
    const hiddenSet = new Set(getHiddenCategories());
    drawOverlay(svg, vw, vh, eventData, hiddenSet);
  }

  if (doEra && panel) {
    const eraInfo = getCurrentEra();
    updateEraBanner(panel.eraBanner, eraInfo);
  }

  const elapsed = performance.now() - t0;
  if (doCanvas && strandHandle && !window.__frameReported) {
    window.__frameReported = true;
    console.log(
      `[history-helix] frame: ${elapsed.toFixed(1)} ms, strands: ${window.__strandCount || 0}, backend: ${strandHandle.backend}`,
    );
  }
}

function scheduleRender({ canvas: c = false, overlay: o = false, era: e = false, forceCrisp = false } = {}) {
  if (c) _dirtyCanvas = true;
  if (o) _dirtyOverlay = true;
  if (e) _dirtyEra = true;
  if (forceCrisp) _forceCrisp = true;

  if (!_rafId) {
    _rafId = requestAnimationFrame(_flushRender);
  }
}

function renderNow({ canvas: c = true, overlay: o = true, era: e = true, forceCrisp = false } = {}) {
  if (_rafId) {
    cancelAnimationFrame(_rafId);
    _rafId = 0;
  }
  _dirtyCanvas = _dirtyCanvas || c;
  _dirtyOverlay = _dirtyOverlay || o;
  _dirtyEra = _dirtyEra || e;
  _forceCrisp = _forceCrisp || forceCrisp;
  _flushRender();
}

// ── Viewport sizing ─────────────────────────────────────────

function resize() {
  const dpr = window.devicePixelRatio || 1;
  const w = window.innerWidth;
  const h = window.innerHeight;

  canvas.width = w * dpr;
  canvas.height = h * dpr;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  svg.setAttribute("width", w);
  svg.setAttribute("height", h);
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);

  viewport.resize(w, h);
  invalidatePicking();
  _schedulePickingRebuild();
}

// ── Picking mirror lifecycle ────────────────────────────────

function _schedulePickingRebuild() {
  clearTimeout(_pickingSettleTimer);
  _pickingSettleTimer = setTimeout(() => {
    rebuildPickingBuffer();
  }, 140);
}

// ── Bootstrap ───────────────────────────────────────────────

async function init() {
  // 1. Create UI panel
  panel = createPanel(document.body);

  // 2. Initialize viewport
  resize();
  window.__getZoom = () => viewport.getZoom();
  window.__getViewCenter = () => viewport.getViewCenter();

  viewport.onUpdate(
    () => {
      invalidatePicking();
      _schedulePickingRebuild();
      scheduleRender({ canvas: true, overlay: true, era: true });
    },
    () => {
      // LOD threshold changed after zoom settle → refresh overlay only
      scheduleRender({ overlay: true });
    },
  );

  // When a deferred crisp strands cache finishes rasterizing, re-composite canvas
  onStrandsCacheRefreshed(() => {
    scheduleRender({ canvas: true });
    rebuildPickingBuffer();
  });

  // 3. Wire hover (strand highlight only needs canvas composite — never SVG rebuild)
  initHover(canvas, panel.tooltip);
  onAnchorsRendered((anchors) => {
    setEventAnchors(anchors);
  });

  onHoverRenderRequest(() => {
    scheduleRender({ canvas: true });
  });

  // 4. Wire viewport to canvas events
  viewport.wireCanvas(canvas);

  // 5. Keyboard navigation
  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT") return;

    if (viewport.handleKeyboard(e)) {
      return;
    }

    if (e.key === "Escape" && panel.searchInput.input.value) {
      panel.searchInput.input.value = "";
      panel.searchInput.dropdown.style.display = "none";
    }

    if ((e.key === "Enter" || e.key === " ") && e.target.tagName === "circle") {
      e.preventDefault();
      const eventId = e.target.getAttribute("data-event-id");
      const circle = e.target;
      const cx = parseFloat(circle.getAttribute("cx"));
      const cy = parseFloat(circle.getAttribute("cy"));
      const anchors = window.__lastAnchors || [];
      const match = anchors.find((a) => (a.event.id || "") === eventId);
      if (match) {
        showTooltipForEvent(match.event, cx, cy);
      }
    }
  });

  // 6. Filter change → refresh overlay only (canvas strands unchanged)
  onFiltersChanged(() => {
    scheduleRender({ overlay: true });
  });

  // 7. Search box
  panel.searchInput.input.addEventListener("input", () => {
    const query = panel.searchInput.input.value.trim();
    const dropdown = panel.searchInput.dropdown;

    if (query.length < 2) {
      dropdown.style.display = "none";
      dropdown.innerHTML = "";
      return;
    }

    const matches = searchEvents(query);
    if (matches.length === 0) {
      dropdown.style.display = "block";
      dropdown.innerHTML =
        '<div style="padding:6px 10px;color:#666;font-size:11px">No matches</div>';
      return;
    }

    dropdown.style.display = "block";
    dropdown.innerHTML = "";
    const frag = document.createDocumentFragment();
    for (const ev of matches) {
      const row = document.createElement("div");
      const yearLabel = ev.year < 0 ? `${Math.abs(ev.year)} BCE` : `${ev.year} CE`;
      row.textContent = `${ev.title} (${yearLabel})`;
      Object.assign(row.style, {
        padding: "4px 10px",
        cursor: "pointer",
        color: "#ccc",
        fontSize: "12px",
        fontFamily: "sans-serif",
        borderBottom: "1px solid rgba(255,255,255,0.05)",
      });
      row.addEventListener("pointerenter", () => {
        row.style.background = "rgba(255,255,255,0.1)";
      });
      row.addEventListener("pointerleave", () => {
        row.style.background = "";
      });
      row.addEventListener("click", () => {
        dropdown.style.display = "none";
        panel.searchInput.input.value = ev.title;
        jumpToEvent(ev);
      });
      frag.appendChild(row);
    }
    dropdown.appendChild(frag);
  });

  document.addEventListener("click", (e) => {
    if (!panel.searchInput.wrapper.contains(e.target)) {
      panel.searchInput.dropdown.style.display = "none";
    }
  });

  // 8. Fetch ALL datasets in parallel (no serial waterfall)
  const demoPromise = loadDemographics();
  const peoplePromise = loadPeople();
  const eventsPromise = loadEventsData(tMin, tMax).catch((err) => {
    console.warn("Could not load events:", err.message);
    return { events: [], filteredOut: 0 };
  });

  const [_, people, eventsRes] = await Promise.all([
    demoPromise,
    peoplePromise.catch((err) => {
      console.error("[history-helix] people load failed:", err);
      return [];
    }),
    eventsPromise,
  ]);

  demographicsReady = true;

  // Build density cache and invalidate geometry caches derived from R(u)
  buildDensityCache(pop);
  viewport.fitToBounds();
  invalidateStaticPaths();
  invalidateOverlayGeometry();
  invalidateEraSpineCache();

  // Populate events & filter rail
  eventData = eventsRes.events;
  setSearchEvents(eventData);
  if (panel) {
    const cats = getCategories(eventData);
    updateFilterRail(panel.filterRail, cats, new Set(), (cat) => {
      return toggleCategory(cat);
    });
  }

  // Build typed-array strand geometry + CSR spatial grid + WebGL2 renderer
  if (people.length > 0) {
    const { strands, filtered } = peopleStrands(people, tMin, tMax, SPREAD);
    strandData = strands;
    window.__strandCount = strands.length;
    window.__filteredOut = filtered;

    const geom = buildStrandGeometry(strands);
    strandHandle = initStrandRenderer(geom);
    setStrands(strands);
    setStrandGeometry(geom);
  }

  // Initial synchronous render so first frame paints immediately
  renderNow({ canvas: true, overlay: true, era: true, forceCrisp: true });

  // Picking is already live via spatial grid; sync mirror canvas right after first paint
  rebuildPickingBuffer();
}

// ── Event listeners ─────────────────────────────────────────

window.addEventListener("resize", () => {
  resize();
  renderNow({ canvas: true, overlay: true, era: true });
});

// Kick off
init();
