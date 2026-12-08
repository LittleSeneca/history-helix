// History Helix 3D — main bootstrap
//
// Loads demographics, real people, universal historical threads (countries, wars,
// dynasties, movements, institutions, crises), and point events in parallel; builds
// true 3D typed-array strand geometry + 60 depth-sortable spatial buckets; renders
// via WebGL2 3D instanced shaders (with fast 3D Canvas 2D fallback) + 3D-projected SVG overlay.

import { loadDemographics, loadPeople, loadThreads, loadEventsData, pop } from "./data/load.js";
import { peopleStrands, threadStrands } from "./geometry/coil.js";
import { buildStrandGeometry, sampleStrand3DAtU } from "./geometry/strand-geometry.js";
import { projectPoint3D } from "./geometry/camera3d.js";
import {
  initStrandRenderer,
  invalidateStaticPaths,
  onStrandsCacheRefreshed,
  renderScene,
} from "./render/strands.js";
import {
  drawOverlay,
  getLabeledEventIds,
  invalidateOverlayGeometry,
  onAnchorsRendered,
} from "./render/overlay.js";
import { buildDotCatalog, drawZoomDots } from "./render/dots.js";
import { tMin, tMax, buildDensityCache } from "./geometry/helix.js";
import { buildTurbulenceCache } from "./geometry/noise.js";
import * as viewport from "./interaction/viewport.js";
import {
  initHover,
  hitTestEvent,
  pickStrandIndex,
  setEventAnchors,
  setCanvasDotAnchors,
  setStrands,
  setStrandGeometry,
  invalidatePicking,
  rebuildPickingBuffer,
  getHoveredIndex,
  getHoveredEventId,
  getHoveredParentStrandIndex,
  onHoverRenderRequest,
  showTooltipForEvent,
  hideTooltip,
} from "./interaction/hover.js";
import {
  toggleThreadType,
  soloThreadType,
  showAllThreadTypes,
  getHiddenThreadTypes,
  getVisibleThreadTypeMask,
  isSoloedOn,
  toggleSubCategory,
  soloSubCategory,
  showAllSubCategories,
  hideAllSubCategories,
  getHiddenSubCategories,
  getVisibleSubCategoryMask,
  getVisibleSubCategoryMasks,
  isSubCategoryFilterActive,
  soloPeopleCategory,
  showAllPeopleCategories,
  getVisiblePeopleCategoryMask,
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
  updateCategoryFilterDropdown,
  updateCameraControls,
  updateLegend,
} from "./ui/panel.js";
import { createWikiPanel } from "./ui/wiki-panel.js";
import { typeColorAt } from "./render/palette.js";
import {
  SPREAD,
  THREAD_TYPES,
  THREAD_TYPE_BY_ID,
  THREAD_SUBCATEGORIES,
  ALL_SUBCAT_MASK_BY_TYPE,
  ALL_PEOPLE_CAT_MASK,
} from "./config.js";

// ── DOM refs ────────────────────────────────────────────────

const canvas = document.getElementById("scene");
const svg = document.getElementById("overlay");
const ctx = canvas.getContext("2d");

// ── State ───────────────────────────────────────────────────

let strandHandle = null;
let strandGeom = null;
let strandData = [];
let dotCatalog = [];
let childEventsByStrand = new Map();
let threadCounts = {};
let subCategoryCountsByType = {};
let activeSubCatTab = "people";
let demographicsReady = false;
let panel = null;
let wikiPanel = null;
let _pickingSettleTimer = null;
let _strandAtPointerDown = -1;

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

  const visibleMask = getVisibleThreadTypeMask();
  const visibleSubCatMasks = getVisibleSubCategoryMasks();
  const colorMode = getColorMode();
  const showEvents = areEventMarkersVisible();
  const selectedEvent = wikiPanel ? wikiPanel.getSelectedEvent() : null;
  const selectedEventId = selectedEvent ? (selectedEvent.id || null) : null;

  // Render SVG overlay first so getLabeledEventIds() is fresh for Canvas zoom-dots
  if (doOverlay) {
    const hiddenSet = new Set(getHiddenCategories());
    drawOverlay(svg, vw, vh, dotCatalog, hiddenSet, {
      visibleTypeMask: visibleMask,
      visibleSubCatMasks,
      colorMode,
      showEvents,
      selectedEventId,
    });
  }

  if (doCanvas && demographicsReady) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (strandHandle) {
      const hoveredIdx = getHoveredIndex();
      const hoveredDotParent = getHoveredParentStrandIndex();
      const selectedDotParent = selectedEvent && selectedEvent.parentStrandIdx >= 0
        ? selectedEvent.parentStrandIdx
        : -1;
      const highlightIdx = hoveredIdx >= 0
        ? hoveredIdx
        : (hoveredDotParent >= 0 ? hoveredDotParent : selectedDotParent);

      renderScene(ctx, strandHandle, vw, vh, {
        camera: cam,
        hoveredIndex: highlightIdx >= 0 ? highlightIdx : undefined,
        strands: strandData,
        visibleTypeMask: visibleMask,
        visibleSubCatMasks,
        colorMode,
        forceCrisp,
      });
    }

    const labeledIds = getLabeledEventIds();
    const canvasDotAnchors = drawZoomDots(ctx, dotCatalog, cam, {
      visibleTypeMask: visibleMask,
      visibleSubCatMasks,
      colorMode,
      showEvents,
      labeledIds,
      hoveredEventId: getHoveredEventId(),
      selectedEventId,
    });
    setCanvasDotAnchors(canvasDotAnchors);
    window.__lastCanvasDotAnchors = canvasDotAnchors;
    window.__visibleCanvasDotCount = canvasDotAnchors.length;
    window.__visibleDotCount = labeledIds.size + canvasDotAnchors.length;

    ctx.restore();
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

function _countMatchingThreadsByType(subCatMasks) {
  const matched = {};
  for (const t of THREAD_TYPES) {
    const fullMask = ALL_SUBCAT_MASK_BY_TYPE[t.id] ?? 0x3f;
    const mask = subCatMasks[t.index];
    if (mask === fullMask) {
      matched[t.id] = threadCounts[t.id] || 0;
    } else if (mask === 0) {
      matched[t.id] = 0;
    } else {
      matched[t.id] = 0;
    }
  }
  const needsScan = THREAD_TYPES.some((t) => {
    const fullMask = ALL_SUBCAT_MASK_BY_TYPE[t.id] ?? 0x3f;
    const m = subCatMasks[t.index];
    return m !== 0 && m !== fullMask;
  });
  if (needsScan) {
    for (let i = 0; i < strandData.length; i++) {
      const s = strandData[i];
      const t = THREAD_TYPES[s.typeIdx];
      if (!t) continue;
      const fullMask = ALL_SUBCAT_MASK_BY_TYPE[t.id] ?? 0x3f;
      const activeMask = subCatMasks[t.index];
      if (activeMask === fullMask || activeMask === 0) continue;
      const sMask = s.subCatMask ?? s.peopleCatMask ?? fullMask;
      if ((sMask & activeMask) !== 0) matched[t.id]++;
    }
  }
  return matched;
}

function _refreshFilterUI() {
  if (!panel) return;
  const hiddenTypes = new Set(getHiddenThreadTypes());
  const subCatMasks = getVisibleSubCategoryMasks();
  const matchedCountsByType = _countMatchingThreadsByType(subCatMasks);

  const hiddenSubCategoriesByType = {};
  for (const t of THREAD_TYPES) {
    hiddenSubCategoriesByType[t.id] = new Set(getHiddenSubCategories(t.id));
  }

  let soloedThreadType = null;
  for (const t of THREAD_TYPES) {
    if (isSoloedOn(t.id)) {
      soloedThreadType = t.id;
      break;
    }
  }

  updateThreadFilterRail(
    panel.filterRail,
    {
      counts: matchedCountsByType,
      hiddenTypes,
      colorMode: getColorMode(),
      showEvents: areEventMarkersVisible(),
    },
    {
      onToggleType: (id) => {
        toggleThreadType(id);
        _refreshFilterUI();
      },
      onSoloType: (id) => {
        const nowSolo = soloThreadType(id);
        if (nowSolo) activeSubCatTab = id;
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
  updateCategoryFilterDropdown(
    panel.peopleFilter,
    {
      activeTab: activeSubCatTab,
      subCategoryCountsByType,
      matchedCountsByType,
      hiddenSubCategoriesByType,
      hiddenThreadTypes: hiddenTypes,
      soloedThreadType,
    },
    {
      onSelectTab: (typeId) => {
        activeSubCatTab = typeId;
        _refreshFilterUI();
      },
      onToggleCategory: (typeId, catId) => {
        toggleSubCategory(typeId, catId);
        _refreshFilterUI();
      },
      onSoloCategory: (typeId, catId) => {
        soloSubCategory(typeId, catId);
        _refreshFilterUI();
      },
      onShowAllCategories: (typeId) => {
        showAllSubCategories(typeId);
        _refreshFilterUI();
      },
      onHideAllCategories: (typeId) => {
        hideAllSubCategories(typeId);
        _refreshFilterUI();
      },
      onResetAllSubCategories: () => {
        showAllSubCategories();
        _refreshFilterUI();
      },
      onSoloTabThreads: (typeId) => {
        soloThreadType(typeId);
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
  if (ctrl.zoomInBtn) {
    ctrl.zoomInBtn.addEventListener("click", () => {
      viewport.zoom(1.35, window.innerWidth / 2, window.innerHeight / 2);
    });
  }
  if (ctrl.zoomOutBtn) {
    ctrl.zoomOutBtn.addEventListener("click", () => {
      viewport.zoom(1 / 1.35, window.innerWidth / 2, window.innerHeight / 2);
    });
  }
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

function _openEventWiki(event) {
  if (!event || !wikiPanel) return;
  hideTooltip();
  wikiPanel.open(event);
  scheduleRender({ overlay: true, canvas: true });
}

function _openStrandWiki(strandIdx) {
  const s = strandData[strandIdx];
  if (!s) return;
  const ent = s.entity || s.person;
  if (!ent) return;
  const color = typeColorAt(s.type || "people", s._paletteIdx ?? 0, getColorMode());
  const midU = (s.u0 + s.u1) * 0.5;
  const pt = strandGeom ? sampleStrand3DAtU(strandGeom, strandData, strandIdx, midU) : null;
  const childEvents = (childEventsByStrand.get(strandIdx) || []).slice(0, 12);
  _openEventWiki({
    id: `strand-${ent.qid || strandIdx}`,
    title: ent.name,
    year: ent.start ?? ent.birth,
    endYear: ent.end ?? ent.death,
    ongoing: Boolean(ent.ongoing),
    category: s.type || "people",
    threadType: s.type || "people",
    subCatMask: s.subCatMask ?? s.peopleCatMask ?? 0,
    peopleCatMask: s.typeIdx === 0 ? (s.peopleCatMask ?? ALL_PEOPLE_CAT_MASK) : 0,
    color,
    qid: ent.qid || "",
    sourceUrl: ent.sourceUrl || "",
    parentStrandIdx: strandIdx,
    parentLinked: false,
    parentName: ent.name,
    childEvents,
    wx: pt?.x,
    wy: pt?.y,
    wz: pt?.z,
  });
}

// ── Bootstrap ───────────────────────────────────────────────

async function init() {
  panel = createPanel(document.body);
  wikiPanel = createWikiPanel(document.body, {
    onClose: () => {
      scheduleRender({ overlay: true, canvas: true });
    },
    onFocusEvent: (ev) => {
      jumpToEvent(ev, { minZoomRatio: 5 });
    },
    onOpenParent: (ev) => {
      if (ev.parentStrandIdx >= 0) {
        _openStrandWiki(ev.parentStrandIdx);
      }
    },
    onOpenEvent: (ev) => {
      _openEventWiki(ev);
    },
  });
  _wireCameraControls();

  resize();

  // Inspection & test hooks
  window.__getZoom = () => viewport.getZoom();
  window.__getZoomRatio = () => viewport.getZoomRatio();
  window.__maxZoomRatio = viewport.MAX_ZOOM_RATIO;
  window.__zoomBy = (factor) => viewport.zoom(factor, window.innerWidth / 2, window.innerHeight / 2);
  window.__getViewCenter = () => viewport.getViewCenter();
  window.__getOrientation = () => viewport.getOrientation();
  window.__setOrientation = (yaw, pitch) => viewport.setOrientation(yaw, pitch);
  window.__setPreset = (key, animate = false) => viewport.setPreset(key, { animate });
  window.__setDragMode = (mode) => viewport.setDragMode(mode);
  window.__setPerspective = (on) => viewport.setPerspective(on);
  window.__getVisibleThreadMask = () => getVisibleThreadTypeMask();
  window.__getVisiblePeopleCatMask = () => getVisiblePeopleCategoryMask();
  window.__getVisibleSubCatMasks = () => getVisibleSubCategoryMasks();
  window.__getVisibleSubCatMask = (typeId) => getVisibleSubCategoryMask(typeId);
  window.__soloPeopleCategory = (catId) => {
    soloPeopleCategory(catId);
    _refreshFilterUI();
  };
  window.__showAllPeopleCategories = () => {
    showAllPeopleCategories();
    _refreshFilterUI();
  };
  window.__soloSubCategory = (typeId, subId) => {
    activeSubCatTab = typeId;
    soloSubCategory(typeId, subId);
    _refreshFilterUI();
  };
  window.__showAllSubCategories = (typeId) => {
    showAllSubCategories(typeId);
    _refreshFilterUI();
  };
  window.__getColorMode = () => getColorMode();
  window.__openWikiForEvent = (ev) => _openEventWiki(ev);
  window.__openStrandWiki = (idx) => _openStrandWiki(idx);
  window.__closeWikiPanel = () => wikiPanel?.close();
  window.__pickStrandAt = (px, py, hitRadius) => pickStrandIndex(px, py, hitRadius);
  window.__findStrandIndexByName = (name) => {
    const q = String(name || "").toLowerCase();
    let best = -1;
    let bestSl = -1;
    for (let i = 0; i < strandData.length; i++) {
      const ent = strandData[i].entity || strandData[i].person;
      if (!ent || !ent.name) continue;
      if (ent.name.toLowerCase() === q && (ent.sitelinks || 0) > bestSl) {
        best = i;
        bestSl = ent.sitelinks || 0;
      }
    }
    return best;
  };
  window.__projectStrandPoint = (strandIdx, frac = 0.5) => {
    const s = strandData[strandIdx];
    if (!s || !strandGeom) return null;
    const uVal = s.u0 + (s.u1 - s.u0) * Math.max(0, Math.min(1, frac));
    const pt = sampleStrand3DAtU(strandGeom, strandData, strandIdx, uVal);
    if (!pt) return null;
    return projectPoint3D(pt.x, pt.y, pt.z, viewport.getCamera());
  };

  viewport.onUpdate(
    () => {
      invalidatePicking();
      _schedulePickingRebuild();
      scheduleRender({ canvas: true, overlay: true, era: true, cameraUI: true });
    },
    () => {
      // LOD or zoom settle → refresh both SVG overlay and Canvas zoom-dots
      scheduleRender({ overlay: true, canvas: true });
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
  viewport.onCanvasPointerDown(() => {
    _strandAtPointerDown = getHoveredIndex();
  });
  viewport.onCanvasClick((px, py) => {
    const ev = hitTestEvent(px, py, { includeLabels: true });
    if (ev) {
      _strandAtPointerDown = -1;
      _openEventWiki(ev);
      return;
    }
    // Clicking directly on ANY 3D thread line (people, countries, wars, dynasties,
    // movements, institutions, crises like Black Death) opens its live Wikipedia article.
    // Use a generous 12 px hit radius and fall back to the hovered thread locked at
    // pointerdown so tiny hand jitter never misses a highlighted line.
    let sIdx = pickStrandIndex(px, py, 12);
    if (sIdx < 0 && _strandAtPointerDown >= 0 && _strandAtPointerDown < strandData.length) {
      const mask = getVisibleThreadTypeMask();
      const subCatMasks = getVisibleSubCategoryMasks();
      const st = strandData[_strandAtPointerDown];
      const sTypeIdx = st?.typeIdx ?? 0;
      const typeOk = (mask & (1 << sTypeIdx)) !== 0;
      const sSubMask = st?.subCatMask ?? st?.peopleCatMask ?? 0xffff;
      const catOk = (sSubMask & subCatMasks[sTypeIdx]) !== 0;
      if (typeOk && catOk) {
        sIdx = _strandAtPointerDown;
      }
    }
    _strandAtPointerDown = -1;
    if (sIdx >= 0) {
      _openStrandWiki(sIdx);
    }
  });

  // Direct clicks on interactive SVG event circles (pointer-events: auto)
  svg.addEventListener("click", (e) => {
    const circle = e.target?.closest?.("circle[data-event-id]");
    if (!circle) return;
    if (typeof circle.blur === "function") circle.blur();
    const eventId = circle.getAttribute("data-event-id");
    const anchors = window.__lastAnchors || [];
    const match = anchors.find((a) => (a.event.id || "") === eventId);
    const ev = match ? match.event : dotCatalog.find((d) => d.id === eventId);
    if (ev) {
      _openEventWiki(ev);
    }
  });

  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT") return;

    if (e.key === "Escape" && wikiPanel?.isOpen()) {
      wikiPanel.close();
      return;
    }

    if (e.key === "Escape" && panel?.peopleFilter?.isOpen()) {
      panel.peopleFilter.close();
      return;
    }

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
        _openEventWiki(match.event);
      }
    }
  });

  onThreadFiltersChanged(() => {
    invalidatePicking();
    _schedulePickingRebuild();
    scheduleRender({ canvas: true, overlay: true });
  });

  onFiltersChanged(() => {
    scheduleRender({ overlay: true, canvas: true });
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

  // Build unified multi-type strand geometry FIRST so event dots anchor bit-exact
  // onto their parent 3D strand lines (e.g. Printing press -> Gutenberg, 9/11 -> USA)
  const pRes = peopleStrands(people, tMin, tMax, SPREAD);
  const tRes = threadStrands(threads, tMin, tMax, SPREAD);
  strandData = pRes.strands.concat(tRes.strands);

  const counts = {};
  const subCounts = {};
  for (const t of THREAD_TYPES) {
    counts[t.id] = 0;
    subCounts[t.id] = {};
    for (const c of THREAD_SUBCATEGORIES[t.id] || []) {
      subCounts[t.id][c.id] = 0;
    }
  }
  for (let i = 0; i < strandData.length; i++) {
    const s = strandData[i];
    const id = s.type || "people";
    counts[id] = (counts[id] || 0) + 1;
    const list = THREAD_SUBCATEGORIES[id] || [];
    const fullMask = ALL_SUBCAT_MASK_BY_TYPE[id] ?? 0x3f;
    const cm = s.subCatMask ?? s.peopleCatMask ?? fullMask;
    for (let c = 0; c < list.length; c++) {
      if ((cm & list[c].bit) !== 0) {
        subCounts[id][list[c].id]++;
      }
    }
  }
  threadCounts = counts;
  subCategoryCountsByType = subCounts;

  window.__strandCount = strandData.length;
  window.__threadCounts = counts;
  window.__peopleCategoryCounts = subCounts.people;
  window.__subCategoryCounts = subCounts;
  window.__filteredOut = pRes.filtered + tRes.filtered;

  let geom = null;
  if (strandData.length > 0) {
    geom = buildStrandGeometry(strandData);
    strandGeom = geom;
    strandHandle = initStrandRenderer(geom);
    setStrands(strandData);
    setStrandGeometry(geom);
  }

  // Build unified discrete-event 3D zoom-progressive catalog anchored onto parent strands
  dotCatalog = buildDotCatalog(eventsRes.events, threads, strandData, geom);
  childEventsByStrand = new Map();
  for (let i = 0; i < dotCatalog.length; i++) {
    const d = dotCatalog[i];
    if (d.parentLinked && d.parentStrandIdx >= 0) {
      let list = childEventsByStrand.get(d.parentStrandIdx);
      if (!list) {
        list = [];
        childEventsByStrand.set(d.parentStrandIdx, list);
      }
      list.push(d);
    }
  }
  for (const list of childEventsByStrand.values()) {
    list.sort((a, b) => (b.prom || 0) - (a.prom || 0) || a.year - b.year);
  }
  window.__totalDotCatalog = dotCatalog.length;
  window.__dotCatalog = dotCatalog;
  window.__linkedDotCount = dotCatalog.filter((d) => d.parentLinked).length;
  setSearchEvents(dotCatalog);

  setSearchThreads(strandData);
  _refreshFilterUI();

  renderNow({ canvas: true, overlay: true, era: true, cameraUI: true, forceCrisp: true });
  rebuildPickingBuffer();
}

// ── Event listeners ─────────────────────────────────────────

window.addEventListener("resize", () => {
  resize();
  renderNow({ canvas: true, overlay: true, era: true, cameraUI: true });
});

init();
