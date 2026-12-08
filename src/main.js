// History Helix 3D — main bootstrap
//
// Loads demographics, real people, universal historical threads (countries, wars,
// dynasties, movements, institutions, crises), and point events in parallel; builds
// true 3D typed-array strand geometry + 60 depth-sortable spatial buckets; renders
// via WebGL2 3D instanced shaders (with fast 3D Canvas 2D fallback) + 3D-projected SVG overlay.

import { loadDemographics, loadPeople, loadThreads, loadEventsData, pop } from "./data/load.js";
import { peopleStrands, threadStrands } from "./geometry/coil.js";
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
import { buildTurbulenceCache } from "./geometry/noise.js";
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
  toggleThreadType,
  soloThreadType,
  showAllThreadTypes,
  getHiddenThreadTypes,
  getVisibleThreadTypeMask,
  getColorMode,
  toggleColorMode,
  areEventMarkersVisible,
  toggleEventMarkers,
  getHiddenCategories,
  getCurrentEra,
  invalidateEraSpineCache,
  onFiltersChanged,
  onThreadFiltersChanged,
  setSearchEvents,
  setSearchThreads,
  searchCatalog,
  jumpToEvent,
  jumpToThread,
} from "./interaction/filters.js";
import {
  createPanel,
  updateEraBanner,
  updateThreadFilterRail,
  updateCameraControls,
  updateLegend,
} from "./ui/panel.js";
import { SPREAD, THREAD_TYPES, THREAD_TYPE_BY_ID } from "./config.js";

// ── DOM refs ────────────────────────────────────────────────

const canvas = document.getElementById("scene");
const svg = document.getElementById("overlay");
const ctx = canvas.getContext("2d");

// ── State ───────────────────────────────────────────────────

let strandHandle = null;
let strandData = [];
let eventData = [];
let threadCounts = {};
let demographicsReady = false;
let panel = null;
let _pickingSettleTimer = null;

// ── Dirty-flag rAF render scheduler ─────────────────────────

let _dirtyCanvas = false;
let _dirtyOverlay = false;
let _dirtyEra = false;
let _dirtyCameraUI = false;
let _forceCrisp = false;
let _rafId = 0;

function _flushRender() {
  _rafId = 0;
  const doCanvas = _dirtyCanvas;
  const doOverlay = _dirtyOverlay;
  const doEra = _dirtyEra;
  const doCamUI = _dirtyCameraUI;
  const forceCrisp = _forceCrisp;

  _dirtyCanvas = false;
  _dirtyOverlay = false;
  _dirtyEra = false;
  _dirtyCameraUI = false;
  _forceCrisp = false;

  if (!doCanvas && !doOverlay && !doEra && !doCamUI) return;

  const t0 = performance.now();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cam = viewport.getCamera();

  if (doCanvas && demographicsReady) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (strandHandle) {
      const hoveredIdx = getHoveredIndex();
      renderScene(ctx, strandHandle, vw, vh, {
        camera: cam,
        hoveredIndex: hoveredIdx >= 0 ? hoveredIdx : undefined,
        strands: strandData,
        visibleTypeMask: getVisibleThreadTypeMask(),
        colorMode: getColorMode(),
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
    updateEraBanner(panel.eraBanner, getCurrentEra());
  }

  if (doCamUI && panel) {
    updateCameraControls(panel.cameraControls, viewport.getOrientation());
  }

  const elapsed = performance.now() - t0;
  if (doCanvas && strandHandle && !window.__frameReported) {
    window.__frameReported = true;
    console.log(
      `[history-helix] 3D frame: ${elapsed.toFixed(1)} ms, threads: ${window.__strandCount || 0}, backend: ${strandHandle.backend}`,
    );
  }
}

function scheduleRender({
  canvas: c = false,
  overlay: o = false,
  era: e = false,
  cameraUI: camUI = false,
  forceCrisp = false,
} = {}) {
  if (c) _dirtyCanvas = true;
  if (o) _dirtyOverlay = true;
  if (e) _dirtyEra = true;
  if (camUI) _dirtyCameraUI = true;
  if (forceCrisp) _forceCrisp = true;

  if (!_rafId) {
    _rafId = requestAnimationFrame(_flushRender);
  }
}

function renderNow({
  canvas: c = true,
  overlay: o = true,
  era: e = true,
  cameraUI: camUI = true,
  forceCrisp = false,
} = {}) {
  if (_rafId) {
    cancelAnimationFrame(_rafId);
    _rafId = 0;
  }
  _dirtyCanvas = _dirtyCanvas || c;
  _dirtyOverlay = _dirtyOverlay || o;
  _dirtyEra = _dirtyEra || e;
  _dirtyCameraUI = _dirtyCameraUI || camUI;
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

function _schedulePickingRebuild() {
  clearTimeout(_pickingSettleTimer);
  _pickingSettleTimer = setTimeout(() => {
    rebuildPickingBuffer();
  }, 120);
}

function _refreshFilterUI() {
  if (!panel) return;
  updateThreadFilterRail(
    panel.filterRail,
    {
      counts: threadCounts,
      hiddenTypes: new Set(getHiddenThreadTypes()),
      colorMode: getColorMode(),
      showEvents: areEventMarkersVisible(),
    },
    {
      onToggleType: (id) => {
        toggleThreadType(id);
        _refreshFilterUI();
      },
      onSoloType: (id) => {
        soloThreadType(id);
        _refreshFilterUI();
      },
      onShowAll: () => {
        showAllThreadTypes();
        _refreshFilterUI();
      },
      onToggleColorMode: () => {
        toggleColorMode();
        _refreshFilterUI();
      },
      onToggleEvents: () => {
        toggleEventMarkers();
        _refreshFilterUI();
      },
    },
  );
  updateLegend(panel.legend, getColorMode());
}

function _wireCameraControls() {
  if (!panel || !panel.cameraControls) return;
  const ctrl = panel.cameraControls;

  ctrl.orbitBtn.addEventListener("click", () => {
    viewport.setDragMode("orbit");
    updateCameraControls(ctrl, viewport.getOrientation());
  });
  ctrl.panBtn.addEventListener("click", () => {
    viewport.setDragMode("pan");
    updateCameraControls(ctrl, viewport.getOrientation());
  });
  ctrl.perspBtn.addEventListener("click", () => {
    viewport.togglePerspective();
    updateCameraControls(ctrl, viewport.getOrientation());
  });
  ctrl.resetBtn.addEventListener("click", () => {
    viewport.resetView();
  });

  for (const [key, btn] of Object.entries(ctrl.presetButtons)) {
    btn.addEventListener("click", () => {
      viewport.setPreset(key);
    });
  }

  viewport.onCameraModeChange((orient) => {
    updateCameraControls(ctrl, orient);
  });
  updateCameraControls(ctrl, viewport.getOrientation());
}

// ── Bootstrap ───────────────────────────────────────────────

async function init() {
  panel = createPanel(document.body);
  _wireCameraControls();

  resize();

  // Inspection & test hooks
  window.__getZoom = () => viewport.getZoom();
  window.__getViewCenter = () => viewport.getViewCenter();
  window.__getOrientation = () => viewport.getOrientation();
  window.__setOrientation = (yaw, pitch) => viewport.setOrientation(yaw, pitch);
  window.__setPreset = (key, animate = false) => viewport.setPreset(key, { animate });
  window.__setDragMode = (mode) => viewport.setDragMode(mode);
  window.__setPerspective = (on) => viewport.setPerspective(on);
  window.__getVisibleThreadMask = () => getVisibleThreadTypeMask();
  window.__getColorMode = () => getColorMode();

  viewport.onUpdate(
    () => {
      invalidatePicking();
      _schedulePickingRebuild();
      scheduleRender({ canvas: true, overlay: true, era: true, cameraUI: true });
    },
    () => {
      scheduleRender({ overlay: true });
    },
  );

  onStrandsCacheRefreshed(() => {
    scheduleRender({ canvas: true });
    rebuildPickingBuffer();
  });

  initHover(canvas, panel.tooltip);
  onAnchorsRendered((anchors) => {
    setEventAnchors(anchors);
  });
  onHoverRenderRequest(() => {
    scheduleRender({ canvas: true });
  });

  viewport.wireCanvas(canvas);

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

  onThreadFiltersChanged(() => {
    invalidatePicking();
    _schedulePickingRebuild();
    scheduleRender({ canvas: true, overlay: true });
  });

  onFiltersChanged(() => {
    scheduleRender({ overlay: true });
  });

  // Unified search box (threads + events)
  panel.searchInput.input.addEventListener("input", () => {
    const query = panel.searchInput.input.value.trim();
    const dropdown = panel.searchInput.dropdown;

    if (query.length < 2) {
      dropdown.style.display = "none";
      dropdown.innerHTML = "";
      return;
    }

    const matches = searchCatalog(query);
    if (matches.length === 0) {
      dropdown.style.display = "block";
      dropdown.innerHTML =
        '<div style="padding:7px 10px;color:#6c7282;font-size:11px">No matches</div>';
      return;
    }

    dropdown.style.display = "block";
    dropdown.innerHTML = "";
    const frag = document.createDocumentFragment();
    for (const m of matches) {
      const row = document.createElement("div");
      const startLbl = m.year < 0 ? `${Math.abs(m.year)} BCE` : `${m.year} CE`;
      let spanLbl = startLbl;
      if (m.kind === "thread" && m.endYear != null) {
        const endLbl = m.ongoing ? "present" : (m.endYear < 0 ? `${Math.abs(m.endYear)} BCE` : `${m.endYear} CE`);
        spanLbl = m.year === m.endYear && !m.ongoing ? startLbl : `${startLbl}–${endLbl}`;
      }
      const typeMeta = THREAD_TYPE_BY_ID[m.badge];
      const badgeColor = typeMeta ? typeMeta.color : "#c49a6c";
      const badgeText = typeMeta ? typeMeta.shortLabel : m.badge;

      Object.assign(row.style, {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "8px",
        padding: "5px 10px",
        cursor: "pointer",
        color: "#dce0ec",
        fontSize: "12px",
        fontFamily: "system-ui, -apple-system, sans-serif",
        borderBottom: "1px solid rgba(255,255,255,0.06)",
      });

      const left = document.createElement("span");
      left.style.overflow = "hidden";
      left.style.textOverflow = "ellipsis";
      left.style.whiteSpace = "nowrap";
      left.textContent = `${m.title} `;

      const yr = document.createElement("span");
      yr.style.color = "#8c93a5";
      yr.style.fontSize = "10px";
      yr.textContent = `(${spanLbl})`;
      left.appendChild(yr);

      const badge = document.createElement("span");
      badge.textContent = badgeText;
      Object.assign(badge.style, {
        fontSize: "9px",
        textTransform: "uppercase",
        letterSpacing: "0.05em",
        padding: "1px 5px",
        borderRadius: "3px",
        color: badgeColor,
        background: `${badgeColor}22`,
        border: `1px solid ${badgeColor}66`,
        flexShrink: "0",
      });

      row.appendChild(left);
      row.appendChild(badge);

      row.addEventListener("pointerenter", () => {
        row.style.background = "rgba(255,255,255,0.09)";
      });
      row.addEventListener("pointerleave", () => {
        row.style.background = "";
      });
      row.addEventListener("click", () => {
        dropdown.style.display = "none";
        panel.searchInput.input.value = m.title;
        if (m.kind === "thread") {
          jumpToThread(m.item);
          _refreshFilterUI();
        } else {
          jumpToEvent(m.item);
        }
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

  // Fetch all datasets in parallel
  const [_, people, threads, eventsRes] = await Promise.all([
    loadDemographics(),
    loadPeople().catch((err) => {
      console.error("[history-helix] people load failed:", err);
      return [];
    }),
    loadThreads().catch((err) => {
      console.warn("[history-helix] universal threads load failed:", err.message);
      return [];
    }),
    loadEventsData(tMin, tMax).catch((err) => {
      console.warn("[history-helix] events load failed:", err.message);
      return { events: [], filteredOut: 0 };
    }),
  ]);

  demographicsReady = true;

  // Build density & historical turbulence caches, then fit 3D camera bounds
  buildDensityCache(pop);
  buildTurbulenceCache(threads);
  viewport.fitToBounds();
  invalidateStaticPaths();
  invalidateOverlayGeometry();
  invalidateEraSpineCache();

  // Merge monumental duration landmarks (e.g. Black Death, WWII, Crusades, Renaissance,
  // Great Depression) into the event overlay catalog, deduped by QID & title, so major
  // historic crises & upheavals appear as scaled landmark markers along the full helix.
  const LANDMARK_CAT = { crises: "disaster", wars: "war", movements: "culture" };
  const existingQids = new Set(eventsRes.events.map((e) => e.qid).filter(Boolean));
  const existingTitles = new Set(eventsRes.events.map((e) => (e.title || "").toLowerCase()));
  const landmarkEvents = [];
  for (const t of threads) {
    const mappedCat = LANDMARK_CAT[t.type];
    if (!mappedCat) continue;
    const minSl = t.type === "crises" ? 65 : t.type === "wars" ? 115 : 155;
    if ((t.sitelinks || 0) < minSl) continue;
    if (t.start < tMin || t.start > tMax) continue;
    if (t.qid && existingQids.has(t.qid)) continue;
    if (existingTitles.has((t.name || "").toLowerCase())) continue;
    existingQids.add(t.qid);
    existingTitles.add((t.name || "").toLowerCase());
    landmarkEvents.push({
      id: `lm-${t.qid || t.name}`,
      title: t.name,
      year: t.start,
      category: mappedCat,
      sitelinks: t.sitelinks,
      qid: t.qid,
      sourceUrl: t.sourceUrl || `https://www.wikidata.org/wiki/${t.qid || ""}`,
    });
  }

  eventData = eventsRes.events.concat(landmarkEvents);
  setSearchEvents(eventData);

  // Build unified multi-type strand geometry (people + 6 universal thread categories)
  const pRes = peopleStrands(people, tMin, tMax, SPREAD);
  const tRes = threadStrands(threads, tMin, tMax, SPREAD);
  strandData = pRes.strands.concat(tRes.strands);

  const counts = {};
  for (const t of THREAD_TYPES) counts[t.id] = 0;
  for (let i = 0; i < strandData.length; i++) {
    const id = strandData[i].type || "people";
    counts[id] = (counts[id] || 0) + 1;
  }
  threadCounts = counts;

  window.__strandCount = strandData.length;
  window.__threadCounts = counts;
  window.__filteredOut = pRes.filtered + tRes.filtered;

  setSearchThreads(strandData);
  _refreshFilterUI();

  if (strandData.length > 0) {
    const geom = buildStrandGeometry(strandData);
    strandHandle = initStrandRenderer(geom);
    setStrands(strandData);
    setStrandGeometry(geom);
  }

  renderNow({ canvas: true, overlay: true, era: true, cameraUI: true, forceCrisp: true });
  rebuildPickingBuffer();
}

// ── Event listeners ─────────────────────────────────────────

window.addEventListener("resize", () => {
  resize();
  renderNow({ canvas: true, overlay: true, era: true, cameraUI: true });
});

init();
