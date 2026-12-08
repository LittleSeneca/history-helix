// UI panel — thread-type filter rail (with Solo & color-mode toggle),
// 3D camera control dock (Orbit/Pan, Persp/Ortho, presets, live yaw/pitch),
// era banner, unified search box, legend, and tooltip.

import { THREAD_TYPES, PEOPLE_CATEGORIES, ALL_PEOPLE_CAT_MASK } from "../config.js";
import { CAMERA_PRESETS } from "../geometry/camera3d.js";
import { typeSwatchGradient } from "../render/palette.js";

const ERA_COLORS = {
  prehistory: "#8b9a8b",
  ancient: "#c49a6c",
  classical: "#d4a853",
  earlyModern: "#5a7d9a",
  industrial: "#4a6b5d",
  modern: "#c76b4a",
  future: "#7a5c8a",
};

const SWATCH_COLORS = [
  "#edb6b6", "#eddab6", "#eddfb6", "#d6edb6",
  "#d1edb6", "#b6edbe", "#b6edc3", "#b6ede7",
  "#b6eded", "#b6c8ed", "#b6c3ed", "#ccb6ed",
  "#d1b6ed", "#edb6e4", "#edb6df", "#edb6bb",
];

// ── DOM creation ────────────────────────────────────────────

export function createPanel(container) {
  const tooltip = _createTooltip(container);
  const eraBanner = _createEraBanner(container);
  const searchInput = _createSearchBox(container);
  const filterRail = _createFilterRail(container);
  const peopleFilter = _createPeopleFilterDropdown(container);
  const cameraControls = _createCameraControls(container);
  const legend = _createLegend(container);

  return { tooltip, eraBanner, searchInput, filterRail, peopleFilter, cameraControls, legend };
}

// ── Tooltip ─────────────────────────────────────────────────

function _createTooltip(container) {
  const el = document.createElement("div");
  el.id = "helix-tooltip";
  Object.assign(el.style, {
    position: "fixed",
    display: "none",
    pointerEvents: "none",
    zIndex: "1000",
    background: "rgba(11,11,16,0.94)",
    border: "1px solid rgba(255,255,255,0.16)",
    borderRadius: "6px",
    padding: "7px 11px",
    color: "#e2e2e8",
    fontFamily: "system-ui, -apple-system, sans-serif",
    fontSize: "12px",
    lineHeight: "1.45",
    maxWidth: "320px",
    boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  });
  container.appendChild(el);
  return el;
}

// ── Era banner ──────────────────────────────────────────────

function _createEraBanner(container) {
  const el = document.createElement("div");
  el.id = "helix-era-banner";
  Object.assign(el.style, {
    position: "fixed",
    top: "12px",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: "100",
    background: "rgba(11,11,16,0.84)",
    backdropFilter: "blur(6px)",
    border: "1px solid rgba(255,255,255,0.12)",
    borderRadius: "6px",
    padding: "5px 16px",
    color: "#aaa",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: "13px",
    pointerEvents: "none",
    transition: "opacity 0.2s",
  });
  el.textContent = "History Helix 3D";
  container.appendChild(el);
  return el;
}

export function updateEraBanner(el, eraInfo) {
  if (!el || !eraInfo) return;
  if (el._lastEraKey === eraInfo.eraKey && el._lastYears === eraInfo.years) return;
  el._lastEraKey = eraInfo.eraKey;
  el._lastYears = eraInfo.years;
  const color = ERA_COLORS[eraInfo.eraKey] || "#aaa";
  el.innerHTML = `<span style="color:${color}">${eraInfo.label}</span> · ${eraInfo.years}`;
}

// ── Search box ──────────────────────────────────────────────

function _createSearchBox(container) {
  const wrapper = document.createElement("div");
  wrapper.id = "helix-search";
  Object.assign(wrapper.style, {
    position: "fixed",
    top: "12px",
    right: "12px",
    zIndex: "120",
  });

  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "Search threads & events…";
  input.setAttribute("aria-label", "Search historical threads and events");
  Object.assign(input.style, {
    background: "rgba(11,11,16,0.88)",
    backdropFilter: "blur(6px)",
    border: "1px solid rgba(255,255,255,0.16)",
    borderRadius: "6px",
    padding: "6px 10px",
    color: "#e2e2e8",
    fontFamily: "system-ui, -apple-system, sans-serif",
    fontSize: "12px",
    width: "215px",
    outline: "none",
  });

  const dropdown = document.createElement("div");
  dropdown.id = "helix-search-results";
  Object.assign(dropdown.style, {
    display: "none",
    position: "absolute",
    top: "100%",
    right: "0",
    marginTop: "4px",
    background: "rgba(11,11,16,0.96)",
    border: "1px solid rgba(255,255,255,0.16)",
    borderRadius: "6px",
    maxHeight: "340px",
    overflowY: "auto",
    width: "310px",
    boxShadow: "0 12px 28px rgba(0,0,0,0.5)",
  });

  wrapper.appendChild(input);
  wrapper.appendChild(dropdown);
  container.appendChild(wrapper);

  return { wrapper, input, dropdown };
}

// ── Thread-type filter rail ─────────────────────────────────

function _createFilterRail(container) {
  const el = document.createElement("div");
  el.id = "helix-filters";
  el.setAttribute("role", "region");
  el.setAttribute("aria-label", "Thread type filters");
  Object.assign(el.style, {
    position: "fixed",
    left: "12px",
    top: "50%",
    transform: "translateY(-50%)",
    zIndex: "110",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    padding: "8px",
    background: "rgba(11,11,16,0.82)",
    backdropFilter: "blur(8px)",
    border: "1px solid rgba(255,255,255,0.11)",
    borderRadius: "8px",
    minWidth: "184px",
    maxWidth: "220px",
  });
  container.appendChild(el);
  return el;
}

function _formatCount(n) {
  if (!n) return "0";
  if (n >= 100_000) return `${Math.round(n / 1000)}k`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}k`;
  return n.toLocaleString();
}

/**
 * Populate / refresh the universal thread-type filter rail.
 *
 * @param {HTMLDivElement} rail
 * @param {object} state
 * @param {Record<string, number>} state.counts - thread counts keyed by type id
 * @param {Set<string>} state.hiddenTypes - hidden thread type ids
 * @param {"type"|"pastel"} state.colorMode
 * @param {boolean} state.showEvents
 * @param {object} handlers
 * @param {function(string):void} handlers.onToggleType
 * @param {function(string):void} handlers.onSoloType
 * @param {function():void} handlers.onShowAll
 * @param {function():void} handlers.onToggleColorMode
 * @param {function():void} handlers.onToggleEvents
 */
export function updateThreadFilterRail(rail, state, handlers) {
  if (!rail) return;
  rail.innerHTML = "";

  const { counts = {}, hiddenTypes = new Set(), colorMode = "type", showEvents = true } = state;

  // Header row: THREADS + All reset link
  const header = document.createElement("div");
  Object.assign(header.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: "3px",
    padding: "0 2px",
  });

  const title = document.createElement("span");
  title.textContent = "THREADS";
  Object.assign(title.style, {
    fontSize: "10px",
    fontWeight: "600",
    letterSpacing: "0.09em",
    color: "#8e94a4",
    fontFamily: "system-ui, -apple-system, sans-serif",
  });

  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.textContent = "Show all";
  allBtn.setAttribute("data-action", "show-all");
  Object.assign(allBtn.style, {
    background: "none",
    border: "none",
    padding: "0",
    color: hiddenTypes.size > 0 ? "#8ab4f8" : "#555c6d",
    fontSize: "10px",
    cursor: hiddenTypes.size > 0 ? "pointer" : "default",
    fontFamily: "system-ui, -apple-system, sans-serif",
  });
  allBtn.addEventListener("click", () => {
    if (handlers.onShowAll) handlers.onShowAll();
  });

  header.appendChild(title);
  header.appendChild(allBtn);
  rail.appendChild(header);

  // Thread type rows (toggle button + one-click "Only" solo button)
  for (const t of THREAD_TYPES) {
    const visible = !hiddenTypes.has(t.id);
    const isSolo = visible && hiddenTypes.size === THREAD_TYPES.length - 1;
    const count = counts[t.id] || 0;

    const row = document.createElement("div");
    row.className = "helix-filter-row";
    Object.assign(row.style, {
      display: "flex",
      alignItems: "center",
      gap: "4px",
    });

    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("data-thread-type", t.id);
    btn.setAttribute("aria-pressed", visible ? "true" : "false");
    Object.assign(btn.style, {
      flex: "1",
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "6px",
      background: visible ? `${t.color}26` : "rgba(255,255,255,0.03)",
      border: `1px solid ${visible ? `${t.color}b8` : "rgba(255,255,255,0.09)"}`,
      borderRadius: "4px",
      padding: "4px 7px",
      color: visible ? "#f0f2f7" : "#666b78",
      fontFamily: "system-ui, -apple-system, sans-serif",
      fontSize: "11px",
      cursor: "pointer",
      textAlign: "left",
      transition: "all 0.14s",
    });

    const leftSpan = document.createElement("span");
    Object.assign(leftSpan.style, {
      display: "inline-flex",
      alignItems: "center",
      gap: "6px",
      minWidth: "0",
    });

    const dot = document.createElement("span");
    Object.assign(dot.style, {
      display: "inline-block",
      width: "9px",
      height: "9px",
      borderRadius: "50%",
      flexShrink: "0",
      background: colorMode === "type"
        ? typeSwatchGradient(t.id)
        : "linear-gradient(135deg,#edb6b6,#b6edbe,#b6c8ed)",
      opacity: visible ? "1" : "0.28",
    });

    const labelEl = document.createElement("span");
    labelEl.textContent = t.shortLabel;
    Object.assign(labelEl.style, {
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis",
    });

    leftSpan.appendChild(dot);
    leftSpan.appendChild(labelEl);

    const countEl = document.createElement("span");
    countEl.textContent = _formatCount(count);
    Object.assign(countEl.style, {
      fontSize: "10px",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      color: visible ? t.color : "#525763",
      opacity: visible ? "0.95" : "0.65",
    });

    btn.appendChild(leftSpan);
    btn.appendChild(countEl);
    btn.addEventListener("click", () => {
      if (handlers.onToggleType) handlers.onToggleType(t.id);
    });

    const soloBtn = document.createElement("button");
    soloBtn.type = "button";
    soloBtn.textContent = isSolo ? "All" : "Only";
    soloBtn.title = isSolo ? "Show all thread types" : `Show only ${t.label}`;
    soloBtn.setAttribute("data-solo-type", t.id);
    Object.assign(soloBtn.style, {
      background: isSolo ? `${t.color}44` : "rgba(255,255,255,0.04)",
      border: `1px solid ${isSolo ? t.color : "rgba(255,255,255,0.1)"}`,
      borderRadius: "4px",
      padding: "4px 6px",
      color: isSolo ? "#fff" : "#8b91a0",
      fontFamily: "system-ui, -apple-system, sans-serif",
      fontSize: "10px",
      cursor: "pointer",
      flexShrink: "0",
      transition: "all 0.14s",
    });
    soloBtn.addEventListener("click", () => {
      if (handlers.onSoloType) handlers.onSoloType(t.id);
    });

    row.appendChild(btn);
    row.appendChild(soloBtn);
    rail.appendChild(row);
  }

  // Divider + utility toggles (Color Mode & Event Markers)
  const divider = document.createElement("div");
  Object.assign(divider.style, {
    height: "1px",
    background: "rgba(255,255,255,0.09)",
    margin: "4px 0 3px",
  });
  rail.appendChild(divider);

  const utilRow = document.createElement("div");
  Object.assign(utilRow.style, {
    display: "flex",
    gap: "4px",
  });

  const colorBtn = document.createElement("button");
  colorBtn.type = "button";
  colorBtn.setAttribute("data-action", "toggle-color-mode");
  colorBtn.textContent = colorMode === "type" ? "Color: Type" : "Color: Pastel";
  colorBtn.title = "Switch between color-coded thread types and pastel individual mosaic";
  Object.assign(colorBtn.style, {
    flex: "1",
    background: "rgba(255,255,255,0.06)",
    border: "1px solid rgba(255,255,255,0.14)",
    borderRadius: "4px",
    padding: "4px 6px",
    color: "#cfd4e2",
    fontSize: "10px",
    fontFamily: "system-ui, -apple-system, sans-serif",
    cursor: "pointer",
  });
  colorBtn.addEventListener("click", () => {
    if (handlers.onToggleColorMode) handlers.onToggleColorMode();
  });

  const eventsBtn = document.createElement("button");
  eventsBtn.type = "button";
  eventsBtn.setAttribute("data-action", "toggle-events");
  eventsBtn.setAttribute("aria-pressed", showEvents ? "true" : "false");
  eventsBtn.textContent = showEvents ? "Events: On" : "Events: Off";
  eventsBtn.title = "Toggle point-in-time event labels overlay";
  Object.assign(eventsBtn.style, {
    flex: "1",
    background: showEvents ? "rgba(212,168,83,0.18)" : "rgba(255,255,255,0.04)",
    border: `1px solid ${showEvents ? "rgba(212,168,83,0.55)" : "rgba(255,255,255,0.1)"}`,
    borderRadius: "4px",
    padding: "4px 6px",
    color: showEvents ? "#e8c47a" : "#747a8a",
    fontSize: "10px",
    fontFamily: "system-ui, -apple-system, sans-serif",
    cursor: "pointer",
  });
  eventsBtn.addEventListener("click", () => {
    if (handlers.onToggleEvents) handlers.onToggleEvents();
  });

  utilRow.appendChild(colorBtn);
  utilRow.appendChild(eventsBtn);
  rail.appendChild(utilRow);
}

// ── Bottom-left People Category dropdown filter ─────────────

function _createPeopleFilterDropdown(container) {
  const wrap = document.createElement("div");
  wrap.id = "helix-people-filter";
  wrap.setAttribute("role", "region");
  wrap.setAttribute("aria-label", "People category filter");
  Object.assign(wrap.style, {
    position: "fixed",
    left: "12px",
    bottom: "38px",
    zIndex: "130",
    fontFamily: "system-ui, -apple-system, sans-serif",
  });

  // Prevent scroll wheel & clicks inside the dropdown from zooming/orbiting the canvas
  // or bubbling to the document outside-click handler after innerHTML refreshes.
  wrap.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });
  wrap.addEventListener("pointerdown", (e) => e.stopPropagation());
  wrap.addEventListener("click", (e) => e.stopPropagation());

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.setAttribute("data-action", "toggle-people-dropdown");
  trigger.setAttribute("aria-haspopup", "true");
  trigger.setAttribute("aria-expanded", "false");
  Object.assign(trigger.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    minWidth: "226px",
    padding: "6px 10px",
    background: "rgba(11,11,16,0.88)",
    backdropFilter: "blur(8px)",
    border: "1px solid rgba(232,120,171,0.48)",
    borderRadius: "7px",
    color: "#f0f2f7",
    fontSize: "11px",
    fontFamily: "system-ui, -apple-system, sans-serif",
    cursor: "pointer",
    boxShadow: "0 6px 20px rgba(0,0,0,0.45)",
    transition: "border-color 0.14s, background 0.14s",
  });

  const menu = document.createElement("div");
  menu.id = "helix-people-menu";
  menu.setAttribute("role", "menu");
  Object.assign(menu.style, {
    display: "none",
    position: "absolute",
    left: "0",
    bottom: "calc(100% + 6px)",
    width: "268px",
    maxHeight: "min(430px, 68vh)",
    overflowY: "auto",
    padding: "8px",
    background: "rgba(11,11,18,0.96)",
    backdropFilter: "blur(12px)",
    border: "1px solid rgba(232,120,171,0.36)",
    borderRadius: "8px",
    boxShadow: "0 14px 36px rgba(0,0,0,0.68)",
    flexDirection: "column",
    gap: "3px",
  });

  let isOpen = false;
  function setOpen(next) {
    isOpen = Boolean(next);
    menu.style.display = isOpen ? "flex" : "none";
    trigger.setAttribute("aria-expanded", isOpen ? "true" : "false");
    const caret = trigger.querySelector(".people-dd-caret");
    if (caret) caret.textContent = isOpen ? "▾" : "▴";
  }

  trigger.addEventListener("click", () => setOpen(!isOpen));

  document.addEventListener("click", (e) => {
    if (isOpen && !wrap.contains(e.target)) {
      setOpen(false);
    }
  });

  wrap.appendChild(menu);
  wrap.appendChild(trigger);
  container.appendChild(wrap);

  return {
    el: wrap,
    trigger,
    menu,
    isOpen: () => isOpen,
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!isOpen),
  };
}

/**
 * Populate / refresh the bottom-left People Category dropdown filter.
 *
 * @param {ReturnType<typeof _createPeopleFilterDropdown>} dropdown
 * @param {object} state
 * @param {Record<string, number>} state.categoryCounts - count per people category id
 * @param {number} state.totalPeople - total people strands
 * @param {number} state.matchedPeople - people strands matching active category mask
 * @param {Set<string>} state.hiddenCategories - hidden people category ids
 * @param {boolean} state.peopleThreadVisible - whether the top-level People thread is enabled
 * @param {boolean} state.peopleSoloed - whether the main rail is soloed on People
 * @param {object} handlers
 */
export function updatePeopleFilterDropdown(dropdown, state, handlers) {
  if (!dropdown) return;
  const {
    categoryCounts = {},
    totalPeople = 0,
    matchedPeople = totalPeople,
    hiddenCategories = new Set(),
    peopleThreadVisible = true,
    peopleSoloed = false,
  } = state;

  const activeCats = PEOPLE_CATEGORIES.filter((c) => !hiddenCategories.has(c.id));
  const isFiltered = hiddenCategories.size > 0;
  const accent = "#e878ab";

  // ── Trigger pill ────────────────────────────────────────────
  let summaryText = "All categories";
  if (activeCats.length === 0) {
    summaryText = "None selected";
  } else if (activeCats.length === 1) {
    summaryText = activeCats[0].shortLabel;
  } else if (activeCats.length < PEOPLE_CATEGORIES.length) {
    summaryText = `${activeCats.length} categories`;
  }

  dropdown.trigger.style.borderColor = isFiltered
    ? accent
    : peopleThreadVisible
      ? "rgba(232,120,171,0.45)"
      : "rgba(255,255,255,0.14)";
  dropdown.trigger.style.background = isFiltered
    ? "rgba(232,120,171,0.18)"
    : "rgba(11,11,16,0.88)";
  dropdown.trigger.style.opacity = peopleThreadVisible ? "1" : "0.68";

  dropdown.trigger.innerHTML = "";
  const left = document.createElement("span");
  Object.assign(left.style, {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    minWidth: "0",
  });

  const dot = document.createElement("span");
  Object.assign(dot.style, {
    display: "inline-block",
    width: "8px",
    height: "8px",
    borderRadius: "50%",
    flexShrink: "0",
    background: typeSwatchGradient("people"),
  });

  const label = document.createElement("span");
  label.style.whiteSpace = "nowrap";
  label.style.overflow = "hidden";
  label.style.textOverflow = "ellipsis";
  label.innerHTML = `<span style="color:#9ba3b6">People:</span> <strong style="color:#f4f6fc;font-weight:600">${summaryText}</strong>`;

  left.appendChild(dot);
  left.appendChild(label);

  const right = document.createElement("span");
  Object.assign(right.style, {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: "0",
  });

  const countBadge = document.createElement("span");
  countBadge.textContent = _formatCount(matchedPeople);
  Object.assign(countBadge.style, {
    fontSize: "10px",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    color: accent,
  });

  const caret = document.createElement("span");
  caret.className = "people-dd-caret";
  caret.textContent = dropdown.isOpen() ? "▾" : "▴";
  caret.style.color = "#9ba3b6";
  caret.style.fontSize = "11px";

  right.appendChild(countBadge);
  right.appendChild(caret);
  dropdown.trigger.appendChild(left);
  dropdown.trigger.appendChild(right);

  // ── Upward dropdown menu ────────────────────────────────────
  const menu = dropdown.menu;
  menu.innerHTML = "";

  const header = document.createElement("div");
  Object.assign(header.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "2px 2px 5px",
    marginBottom: "2px",
    borderBottom: "1px solid rgba(255,255,255,0.09)",
  });

  const hdrTitle = document.createElement("span");
  hdrTitle.textContent = "PEOPLE CATEGORIES";
  Object.assign(hdrTitle.style, {
    fontSize: "10px",
    fontWeight: "600",
    letterSpacing: "0.08em",
    color: "#9aa2b4",
  });

  const hdrBtns = document.createElement("span");
  Object.assign(hdrBtns.style, { display: "inline-flex", gap: "8px" });

  const allLink = document.createElement("button");
  allLink.type = "button";
  allLink.textContent = "All";
  allLink.setAttribute("data-action", "people-all");
  Object.assign(allLink.style, {
    background: "none",
    border: "none",
    padding: "0",
    fontSize: "10px",
    color: isFiltered ? "#8ab4f8" : "#5c6375",
    cursor: isFiltered ? "pointer" : "default",
    fontFamily: "system-ui, -apple-system, sans-serif",
  });
  allLink.addEventListener("click", () => {
    if (handlers.onShowAllCategories) handlers.onShowAllCategories();
  });

  const noneLink = document.createElement("button");
  noneLink.type = "button";
  noneLink.textContent = "None";
  noneLink.setAttribute("data-action", "people-none");
  Object.assign(noneLink.style, {
    background: "none",
    border: "none",
    padding: "0",
    fontSize: "10px",
    color: activeCats.length > 0 ? "#9ba3b6" : "#5c6375",
    cursor: activeCats.length > 0 ? "pointer" : "default",
    fontFamily: "system-ui, -apple-system, sans-serif",
  });
  noneLink.addEventListener("click", () => {
    if (handlers.onHideAllCategories) handlers.onHideAllCategories();
  });

  hdrBtns.appendChild(allLink);
  hdrBtns.appendChild(noneLink);
  header.appendChild(hdrTitle);
  header.appendChild(hdrBtns);
  menu.appendChild(header);

  // Category toggle + 1-click "Only" solo rows
  for (const cat of PEOPLE_CATEGORIES) {
    const visible = !hiddenCategories.has(cat.id);
    const isSolo = visible && hiddenCategories.size === PEOPLE_CATEGORIES.length - 1;
    const cnt = categoryCounts[cat.id] || 0;

    const row = document.createElement("div");
    row.className = "helix-people-cat-row";
    Object.assign(row.style, {
      display: "flex",
      alignItems: "center",
      gap: "4px",
    });

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.setAttribute("role", "menuitemcheckbox");
    toggleBtn.setAttribute("data-people-cat", cat.id);
    toggleBtn.setAttribute("aria-checked", visible ? "true" : "false");
    toggleBtn.setAttribute("aria-pressed", visible ? "true" : "false");
    Object.assign(toggleBtn.style, {
      flex: "1",
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "6px",
      padding: "4px 7px",
      borderRadius: "4px",
      background: visible ? "rgba(232,120,171,0.16)" : "rgba(255,255,255,0.03)",
      border: `1px solid ${visible ? "rgba(232,120,171,0.58)" : "rgba(255,255,255,0.08)"}`,
      color: visible ? "#f2f4fa" : "#6b7180",
      fontSize: "11px",
      fontFamily: "system-ui, -apple-system, sans-serif",
      cursor: "pointer",
      textAlign: "left",
      minWidth: "0",
      transition: "all 0.12s",
    });

    const rowLeft = document.createElement("span");
    Object.assign(rowLeft.style, {
      display: "inline-flex",
      alignItems: "center",
      gap: "6px",
      minWidth: "0",
    });

    const checkBox = document.createElement("span");
    checkBox.textContent = visible ? "✓" : "";
    Object.assign(checkBox.style, {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      width: "13px",
      height: "13px",
      borderRadius: "3px",
      fontSize: "9px",
      fontWeight: "700",
      flexShrink: "0",
      background: visible ? accent : "rgba(255,255,255,0.06)",
      border: `1px solid ${visible ? accent : "rgba(255,255,255,0.2)"}`,
      color: "#0b0b0e",
    });

    const lbl = document.createElement("span");
    lbl.textContent = cat.label;
    Object.assign(lbl.style, {
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis",
    });

    rowLeft.appendChild(checkBox);
    rowLeft.appendChild(lbl);

    const cntEl = document.createElement("span");
    cntEl.textContent = _formatCount(cnt);
    Object.assign(cntEl.style, {
      fontSize: "10px",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      color: visible ? accent : "#565c6b",
      flexShrink: "0",
    });

    toggleBtn.appendChild(rowLeft);
    toggleBtn.appendChild(cntEl);
    toggleBtn.addEventListener("click", () => {
      if (handlers.onToggleCategory) handlers.onToggleCategory(cat.id);
    });

    const soloBtn = document.createElement("button");
    soloBtn.type = "button";
    soloBtn.textContent = isSolo ? "All" : "Only";
    soloBtn.title = isSolo ? "Show all people categories" : `Show only ${cat.label}`;
    soloBtn.setAttribute("data-solo-people-cat", cat.id);
    Object.assign(soloBtn.style, {
      background: isSolo ? "rgba(232,120,171,0.34)" : "rgba(255,255,255,0.04)",
      border: `1px solid ${isSolo ? accent : "rgba(255,255,255,0.1)"}`,
      borderRadius: "4px",
      padding: "4px 6px",
      color: isSolo ? "#ffffff" : "#8b91a0",
      fontSize: "10px",
      fontFamily: "system-ui, -apple-system, sans-serif",
      cursor: "pointer",
      flexShrink: "0",
      transition: "all 0.12s",
    });
    soloBtn.addEventListener("click", () => {
      if (handlers.onSoloCategory) handlers.onSoloCategory(cat.id);
    });

    row.appendChild(toggleBtn);
    row.appendChild(soloBtn);
    menu.appendChild(row);
  }

  // Footer helper: one-click solo People vs show all threads
  const footer = document.createElement("div");
  Object.assign(footer.style, {
    marginTop: "5px",
    paddingTop: "6px",
    borderTop: "1px solid rgba(255,255,255,0.09)",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "6px",
  });

  const soloPeopleBtn = document.createElement("button");
  soloPeopleBtn.type = "button";
  soloPeopleBtn.setAttribute("data-action", "solo-people-threads");
  soloPeopleBtn.textContent = peopleSoloed ? "Show all thread types" : "Hide non-people threads";
  Object.assign(soloPeopleBtn.style, {
    flex: "1",
    background: peopleSoloed ? "rgba(232,120,171,0.22)" : "rgba(255,255,255,0.05)",
    border: `1px solid ${peopleSoloed ? "rgba(232,120,171,0.6)" : "rgba(255,255,255,0.12)"}`,
    borderRadius: "4px",
    padding: "4px 8px",
    color: peopleSoloed ? "#ffd1e6" : "#b8c0d4",
    fontSize: "10px",
    fontFamily: "system-ui, -apple-system, sans-serif",
    cursor: "pointer",
  });
  soloPeopleBtn.addEventListener("click", () => {
    if (handlers.onSoloPeopleThreads) handlers.onSoloPeopleThreads();
  });

  footer.appendChild(soloPeopleBtn);
  menu.appendChild(footer);
}

/**
 * Legacy helper kept for backward compatibility.
 */
export function updateFilterRail(rail, categories, hiddenSet, onToggle) {
  if (!rail) return;
  rail.innerHTML = "";
  for (const cat of categories) {
    const visible = !hiddenSet.has(cat);
    const btn = document.createElement("button");
    btn.textContent = cat;
    btn.addEventListener("click", () => onToggle(cat));
    btn.style.opacity = visible ? "1" : "0.4";
    rail.appendChild(btn);
  }
}

// ── 3D Camera control dock ──────────────────────────────────

function _createCameraControls(container) {
  const dock = document.createElement("div");
  dock.id = "helix-camera-controls";
  dock.setAttribute("role", "region");
  dock.setAttribute("aria-label", "3D camera controls");
  Object.assign(dock.style, {
    position: "fixed",
    bottom: "12px",
    right: "12px",
    zIndex: "110",
    display: "flex",
    flexDirection: "column",
    gap: "5px",
    padding: "8px 10px",
    background: "rgba(11,11,16,0.84)",
    backdropFilter: "blur(8px)",
    border: "1px solid rgba(255,255,255,0.12)",
    borderRadius: "8px",
    fontFamily: "system-ui, -apple-system, sans-serif",
  });

  // Row 1: Interaction & projection modes + Reset
  const modeRow = document.createElement("div");
  Object.assign(modeRow.style, { display: "flex", gap: "4px", alignItems: "center" });

  function makeBtn(text, attrs = {}) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
    Object.assign(b.style, {
      background: "rgba(255,255,255,0.06)",
      border: "1px solid rgba(255,255,255,0.14)",
      borderRadius: "4px",
      padding: "4px 8px",
      color: "#cfd4e2",
      fontSize: "11px",
      cursor: "pointer",
      fontFamily: "system-ui, -apple-system, sans-serif",
      transition: "all 0.14s",
    });
    return b;
  }

  const orbitBtn = makeBtn("Orbit", { "data-drag-mode": "orbit" });
  const panBtn = makeBtn("Pan", { "data-drag-mode": "pan" });
  const perspBtn = makeBtn("3D Persp", { "data-action": "toggle-perspective" });
  const zoomOutBtn = makeBtn("−", { "data-action": "zoom-out", "aria-label": "Zoom out", title: "Zoom out (-)" });
  const zoomInBtn = makeBtn("+", { "data-action": "zoom-in", "aria-label": "Zoom in", title: "Zoom in (+)" });
  const resetBtn = makeBtn("Reset", { "data-action": "reset-view", title: "Reset view (R)" });

  modeRow.appendChild(orbitBtn);
  modeRow.appendChild(panBtn);
  modeRow.appendChild(perspBtn);
  modeRow.appendChild(zoomOutBtn);
  modeRow.appendChild(zoomInBtn);
  modeRow.appendChild(resetBtn);
  dock.appendChild(modeRow);

  // Row 2: Camera viewpoint presets
  const presetRow = document.createElement("div");
  Object.assign(presetRow.style, { display: "flex", gap: "4px", flexWrap: "wrap" });
  const presetButtons = {};
  for (const [key, cfg] of Object.entries(CAMERA_PRESETS)) {
    const b = makeBtn(cfg.label, { "data-preset": key });
    b.style.fontSize = "10px";
    b.style.padding = "3px 7px";
    presetButtons[key] = b;
    presetRow.appendChild(b);
  }
  dock.appendChild(presetRow);

  // Row 3: Live orientation readout + subtle gesture hint
  const readout = document.createElement("div");
  readout.id = "helix-camera-readout";
  Object.assign(readout.style, {
    fontSize: "10px",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    color: "#7f8699",
    display: "flex",
    justifyContent: "space-between",
    gap: "10px",
  });
  const angleSpan = document.createElement("span");
  angleSpan.textContent = "Yaw -24° · Pitch 16°";
  const hintSpan = document.createElement("span");
  hintSpan.textContent = "Drag: Orbit · Shift/R-drag: Pan";
  readout.appendChild(angleSpan);
  readout.appendChild(hintSpan);
  dock.appendChild(readout);

  container.appendChild(dock);

  return {
    el: dock,
    orbitBtn,
    panBtn,
    perspBtn,
    zoomOutBtn,
    zoomInBtn,
    resetBtn,
    presetButtons,
    angleSpan,
    hintSpan,
  };
}

function _formatZoomRatio(ratio) {
  if (!Number.isFinite(ratio)) return "1.0×";
  if (ratio >= 100) return `${Math.round(ratio)}×`;
  if (ratio >= 10) return `${ratio.toFixed(0)}×`;
  return `${ratio.toFixed(1)}×`;
}

export function updateCameraControls(controls, orient) {
  if (!controls || !orient) return;

  const isOrbit = orient.dragMode === "orbit";
  const setActive = (btn, active, accent = "#8ab4f8") => {
    btn.style.background = active ? `${accent}2b` : "rgba(255,255,255,0.05)";
    btn.style.borderColor = active ? accent : "rgba(255,255,255,0.13)";
    btn.style.color = active ? "#f4f7ff" : "#9aa1b3";
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  };

  setActive(controls.orbitBtn, isOrbit, "#8ab4f8");
  setActive(controls.panBtn, !isOrbit, "#8ab4f8");
  setActive(controls.perspBtn, orient.perspective, "#a678e2");
  controls.perspBtn.textContent = orient.perspective ? "3D Persp" : "Ortho";
  const zLbl = orient.zoomRatio != null ? `${_formatZoomRatio(orient.zoomRatio)} · ` : "";
  controls.angleSpan.textContent = `${zLbl}Yaw ${orient.yawDeg}° · Pitch ${orient.pitchDeg}°`;
  controls.hintSpan.textContent = isOrbit
    ? "Drag: Orbit · Shift/R-drag: Pan"
    : "Drag: Pan · Shift/R-drag: Orbit";
}

// ── Legend ──────────────────────────────────────────────────

function _createLegend(container) {
  const el = document.createElement("div");
  el.id = "helix-legend";
  Object.assign(el.style, {
    position: "fixed",
    bottom: "12px",
    left: "12px",
    zIndex: "100",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    fontFamily: "system-ui, -apple-system, sans-serif",
    fontSize: "10px",
    color: "#8b91a0",
  });
  container.appendChild(el);
  updateLegend(el, "type");
  return el;
}

export function updateLegend(el, colorMode = "type") {
  if (!el) return;
  el.innerHTML = "";

  if (colorMode === "pastel") {
    const strandPart = document.createElement("div");
    strandPart.innerHTML = "<span style='opacity:0.7'>pastel mosaic:</span> ";
    for (const color of SWATCH_COLORS) {
      const swatch = document.createElement("span");
      Object.assign(swatch.style, {
        display: "inline-block",
        width: "8px",
        height: "8px",
        borderRadius: "1px",
        backgroundColor: color,
        marginRight: "1px",
      });
      strandPart.appendChild(swatch);
    }
    el.appendChild(strandPart);
    return;
  }

  for (const t of THREAD_TYPES) {
    const item = document.createElement("span");
    Object.assign(item.style, {
      display: "inline-flex",
      alignItems: "center",
      gap: "4px",
    });
    const sw = document.createElement("span");
    Object.assign(sw.style, {
      display: "inline-block",
      width: "14px",
      height: "7px",
      borderRadius: "2px",
      background: typeSwatchGradient(t.id),
    });
    const txt = document.createElement("span");
    txt.textContent = t.shortLabel;
    item.appendChild(sw);
    item.appendChild(txt);
    el.appendChild(item);
  }
}
