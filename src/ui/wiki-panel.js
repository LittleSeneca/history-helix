// Slide-over Wikipedia side panel — loads live Wikipedia article contents on click.
//
// Zero Wikipedia prose is stored locally; clicking any event marker (SVG landmark or
// zoom-revealed Canvas dot) fetches live article HTML, lead image, and section headings
// directly from Wikimedia APIs via src/data/wikipedia.js.

import { fetchWikipediaArticle } from "../data/wikipedia.js";
import { THREAD_TYPE_BY_ID, formatSubCategories } from "../config.js";

function _fmtYear(y) {
  return y < 0 ? `${Math.abs(y)} BCE` : `${y} CE`;
}

function _formatEventSpan(ev) {
  if (!ev || ev.year == null) return "";
  const startLbl = _fmtYear(ev.year);
  if (ev.endYear != null && (ev.endYear !== ev.year || ev.ongoing)) {
    const endLbl = ev.ongoing ? "present" : _fmtYear(ev.endYear);
    const rawSpan = ev.endYear - ev.year;
    const yrs = ev.year < 0 && ev.endYear > 0 ? rawSpan - 1 : rawSpan;
    return `${startLbl} – ${endLbl}${yrs > 0 ? ` · ${yrs.toLocaleString()} yr${yrs === 1 ? "" : "s"}` : ""}`;
  }
  return startLbl;
}

/**
 * Mount the Wikipedia slide-over side panel onto `container`.
 *
 * @param {HTMLElement} container
 * @param {{ onClose?: () => void, onFocusEvent?: (event: object) => void }} [handlers]
 */
export function createWikiPanel(container, handlers = {}) {
  const { onClose = null, onFocusEvent = null, onOpenParent = null, onOpenEvent = null } = handlers;

  const aside = document.createElement("aside");
  aside.id = "helix-wiki-panel";
  aside.setAttribute("role", "complementary");
  aside.setAttribute("aria-label", "Wikipedia article");
  aside.setAttribute("aria-hidden", "true");

  // Prevent scroll wheel & clicks inside the side panel from zooming/orbiting the canvas
  aside.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });
  aside.addEventListener("pointerdown", (e) => e.stopPropagation());

  // ── Sticky header ──────────────────────────────────────────
  const header = document.createElement("div");
  header.className = "wiki-header";

  const topRow = document.createElement("div");
  topRow.className = "wiki-top-row";

  const metaLeft = document.createElement("div");
  metaLeft.className = "wiki-meta-left";

  const catBadge = document.createElement("span");
  catBadge.className = "wiki-cat-badge";

  const yearSpan = document.createElement("span");
  yearSpan.className = "wiki-year";

  metaLeft.appendChild(catBadge);
  metaLeft.appendChild(yearSpan);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "wiki-close-btn";
  closeBtn.setAttribute("data-action", "close-wiki-panel");
  closeBtn.setAttribute("aria-label", "Close Wikipedia panel");
  closeBtn.title = "Close (Esc)";
  closeBtn.textContent = "×";

  topRow.appendChild(metaLeft);
  topRow.appendChild(closeBtn);

  const titleEl = document.createElement("h2");
  titleEl.className = "wiki-title";

  const subtitleEl = document.createElement("p");
  subtitleEl.className = "wiki-subtitle";

  const actionRow = document.createElement("div");
  actionRow.className = "wiki-actions";

  const focusBtn = document.createElement("button");
  focusBtn.type = "button";
  focusBtn.className = "wiki-action-btn";
  focusBtn.setAttribute("data-action", "focus-event");
  focusBtn.textContent = "Focus on helix";

  const parentBtn = document.createElement("button");
  parentBtn.type = "button";
  parentBtn.className = "wiki-action-btn";
  parentBtn.setAttribute("data-action", "open-parent-thread");
  parentBtn.style.display = "none";

  const wikiLink = document.createElement("a");
  wikiLink.className = "wiki-action-link";
  wikiLink.setAttribute("data-role", "wiki-link");
  wikiLink.target = "_blank";
  wikiLink.rel = "noopener noreferrer";
  wikiLink.textContent = "Open on Wikipedia ↗";

  const wikidataLink = document.createElement("a");
  wikidataLink.className = "wiki-action-link wiki-action-muted";
  wikidataLink.setAttribute("data-role", "wikidata-link");
  wikidataLink.target = "_blank";
  wikidataLink.rel = "noopener noreferrer";
  wikidataLink.textContent = "Wikidata";

  actionRow.appendChild(focusBtn);
  actionRow.appendChild(parentBtn);
  actionRow.appendChild(wikiLink);
  actionRow.appendChild(wikidataLink);

  header.appendChild(topRow);
  header.appendChild(titleEl);
  header.appendChild(subtitleEl);
  header.appendChild(actionRow);

  // ── Scrollable body ────────────────────────────────────────
  const body = document.createElement("div");
  body.className = "wiki-body";

  aside.appendChild(header);
  aside.appendChild(body);
  container.appendChild(aside);

  // ── State ──────────────────────────────────────────────────
  let _open = false;
  let _currentEvent = null;
  let _abortCtrl = null;
  let _requestSeq = 0;

  function _buildChildEventsBar(event, accentColor) {
    if (!event?.childEvents || event.childEvents.length === 0) return null;
    const bar = document.createElement("div");
    bar.className = "wiki-line-events";
    bar.setAttribute("aria-label", "Events on this line");

    const lbl = document.createElement("span");
    lbl.className = "wiki-line-events-label";
    lbl.textContent = "Events on this line:";
    bar.appendChild(lbl);

    for (const child of event.childEvents) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "wiki-line-event-chip";
      chip.setAttribute("data-event-id", child.id || "");
      chip.style.borderColor = `${accentColor}66`;
      const yrText = child.year != null ? ` (${_fmtYear(child.year)})` : "";
      chip.textContent = `${child.title}${yrText}`;
      chip.addEventListener("click", () => {
        if (onOpenEvent) onOpenEvent(child);
      });
      bar.appendChild(chip);
    }
    return bar;
  }

  function _setBodyLoading(event, accentColor) {
    body.innerHTML = "";
    const childBar = _buildChildEventsBar(event, accentColor);
    if (childBar) body.appendChild(childBar);

    const wrap = document.createElement("div");
    wrap.className = "wiki-loading";

    const label = document.createElement("div");
    label.className = "wiki-loading-label";
    label.textContent = "Loading live article from Wikipedia…";
    wrap.appendChild(label);

    for (const w of ["92%", "100%", "84%", "96%", "68%"]) {
      const bar = document.createElement("div");
      bar.className = "wiki-skeleton-line";
      bar.style.width = w;
      wrap.appendChild(bar);
    }
    body.appendChild(wrap);
  }

  function _setBodyError(message, event, accentColor = "#d4a853") {
    body.innerHTML = "";
    const childBar = _buildChildEventsBar(event, accentColor);
    if (childBar) body.appendChild(childBar);

    const box = document.createElement("div");
    box.className = "wiki-status-box";

    const p = document.createElement("p");
    p.textContent = message;
    box.appendChild(p);

    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "wiki-action-btn";
    retryBtn.setAttribute("data-action", "retry-wiki");
    retryBtn.textContent = "Retry live fetch";
    retryBtn.addEventListener("click", () => {
      if (_currentEvent) _loadEvent(_currentEvent, { forceRefresh: true });
    });
    box.appendChild(retryBtn);

    if (event?.title) {
      const searchHint = document.createElement("a");
      searchHint.className = "wiki-action-link";
      searchHint.href = `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(event.title)}`;
      searchHint.target = "_blank";
      searchHint.rel = "noopener noreferrer";
      searchHint.textContent = "Search on Wikipedia ↗";
      searchHint.style.marginLeft = "8px";
      box.appendChild(searchHint);
    }

    body.appendChild(box);
  }

  function _renderArticle(article, event, accentColor) {
    body.innerHTML = "";
    body.scrollTop = 0;

    if (article.title) {
      titleEl.textContent = article.title;
    }
    subtitleEl.textContent = article.description || "";
    subtitleEl.style.display = article.description ? "block" : "none";

    if (article.url) {
      wikiLink.href = article.url;
      wikiLink.style.display = "inline-flex";
    }
    if (article.wikidataUrl) {
      wikidataLink.href = article.wikidataUrl;
      wikidataLink.style.display = "inline-flex";
    }

    if (!article.found) {
      _setBodyError(
        `No English Wikipedia article was found directly for "${event.title || event.name}".`,
        event,
        accentColor,
      );
      return;
    }

    const articleWrap = document.createElement("article");
    articleWrap.className = "wiki-article";
    articleWrap.style.setProperty("--wiki-accent", accentColor);

    // 0. Clickable discrete events anchored to this thread line
    const childBar = _buildChildEventsBar(event, accentColor);
    if (childBar) {
      articleWrap.appendChild(childBar);
    }

    // 1. Lead image (loaded directly from Wikimedia)
    if (article.thumbnail?.source) {
      const fig = document.createElement("figure");
      fig.className = "wiki-hero";
      const img = document.createElement("img");
      img.src = article.thumbnail.source;
      img.alt = article.title;
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("error", () => {
        fig.remove();
      });
      fig.appendChild(img);
      articleWrap.appendChild(fig);
    }

    // 2. Quick section navigation chips (for multi-section articles)
    if (article.sections && article.sections.length >= 2) {
      const nav = document.createElement("nav");
      nav.className = "wiki-toc";
      nav.setAttribute("aria-label", "Article sections");

      const tocLabel = document.createElement("span");
      tocLabel.className = "wiki-toc-label";
      tocLabel.textContent = "Sections:";
      nav.appendChild(tocLabel);

      for (const sec of article.sections) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "wiki-toc-chip";
        chip.textContent = sec.title;
        chip.addEventListener("click", () => {
          const target = articleWrap.querySelector(`#${CSS.escape(sec.id)}`);
          if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
        });
        nav.appendChild(chip);
      }
      articleWrap.appendChild(nav);
    }

    // 3. Strictly sanitized Wikipedia HTML content
    const contentDiv = document.createElement("div");
    contentDiv.className = "wiki-content";
    if (article.html) {
      contentDiv.innerHTML = article.html;
    } else {
      const emptyP = document.createElement("p");
      emptyP.textContent = "Wikipedia did not return a text extract for this page. Use the link above to read the full page on Wikipedia.";
      contentDiv.appendChild(emptyP);
    }
    articleWrap.appendChild(contentDiv);

    // 4. Live attribution footer
    const footer = document.createElement("footer");
    footer.className = "wiki-footer";
    footer.appendChild(document.createTextNode("Loaded live from "));
    const attrLink = document.createElement("a");
    attrLink.href = /^https?:\/\//i.test(article.url) ? article.url : "https://en.wikipedia.org/";
    attrLink.target = "_blank";
    attrLink.rel = "noopener noreferrer";
    attrLink.textContent = "English Wikipedia";
    footer.appendChild(attrLink);
    footer.appendChild(document.createTextNode(" · Text available under CC BY-SA 4.0"));
    articleWrap.appendChild(footer);

    body.appendChild(articleWrap);
  }

  async function _loadEvent(event, { forceRefresh = false } = {}) {
    if (_abortCtrl) {
      _abortCtrl.abort();
    }
    _abortCtrl = new AbortController();
    const seq = ++_requestSeq;

    const typeMeta = event.threadType ? THREAD_TYPE_BY_ID[event.threadType] : null;
    const accentColor = event.color || (typeMeta ? typeMeta.color : "#d4a853");
    const baseBadge = typeMeta ? typeMeta.shortLabel : (event.category || "event");
    const subMask = event.subCatMask ?? event.peopleCatMask ?? 0;
    const subCats = event.threadType && subMask
      ? formatSubCategories(event.threadType, subMask, 2)
      : "";
    const badgeLabel = subCats ? `${baseBadge} · ${subCats}` : baseBadge;

    catBadge.textContent = badgeLabel;
    catBadge.style.color = accentColor;
    catBadge.style.background = `${accentColor}22`;
    catBadge.style.borderColor = `${accentColor}66`;

    yearSpan.textContent = _formatEventSpan(event);
    titleEl.textContent = event.title || event.name || "Historical Event";
    subtitleEl.textContent = "";
    subtitleEl.style.display = "none";

    const fallbackWikiUrl = `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(event.title || event.name || "")}`;
    wikiLink.href = fallbackWikiUrl;
    wikiLink.style.display = "inline-flex";

    if (event.parentLinked && event.parentName && event.parentName !== (event.title || event.name)) {
      parentBtn.textContent = `Line: ${event.parentName}`;
      parentBtn.style.display = "inline-flex";
      parentBtn.style.borderColor = `${accentColor}88`;
      parentBtn.style.background = `${accentColor}22`;
      parentBtn.style.color = accentColor;
    } else {
      parentBtn.style.display = "none";
    }

    if (event.qid) {
      wikidataLink.href = `https://www.wikidata.org/wiki/${encodeURIComponent(event.qid)}`;
      wikidataLink.style.display = "inline-flex";
    } else {
      wikidataLink.style.display = "none";
    }

    _setBodyLoading(event, accentColor);

    try {
      const article = await fetchWikipediaArticle(event, {
        signal: _abortCtrl.signal,
        forceRefresh,
      });
      if (seq !== _requestSeq || !_open) return;
      _renderArticle(article, event, accentColor);
    } catch (err) {
      if (err?.name === "AbortError" || seq !== _requestSeq || !_open) return;
      _setBodyError(
        `Could not load live content from Wikipedia (${err?.message || "network error"}).`,
        event,
        accentColor,
      );
    }
  }

  function open(event) {
    if (!event) return;
    _currentEvent = event;
    _open = true;
    aside.classList.add("open");
    aside.setAttribute("aria-hidden", "false");
    aside.setAttribute("data-event-id", event.id || "");
    aside.setAttribute("data-qid", event.qid || "");
    document.body.classList.add("wiki-panel-open");
    _loadEvent(event);
  }

  function close() {
    if (!_open) return;
    if (_abortCtrl) {
      _abortCtrl.abort();
      _abortCtrl = null;
    }
    _open = false;
    _currentEvent = null;
    aside.classList.remove("open");
    aside.setAttribute("aria-hidden", "true");
    aside.removeAttribute("data-event-id");
    aside.removeAttribute("data-qid");
    document.body.classList.remove("wiki-panel-open");
    if (onClose) onClose();
  }

  closeBtn.addEventListener("click", () => close());
  focusBtn.addEventListener("click", () => {
    if (_currentEvent && onFocusEvent) {
      onFocusEvent(_currentEvent);
    }
  });
  parentBtn.addEventListener("click", () => {
    if (_currentEvent && onOpenParent) {
      onOpenParent(_currentEvent);
    }
  });

  return {
    el: aside,
    open,
    close,
    isOpen: () => _open,
    getSelectedEvent: () => _currentEvent,
    getSelectedEventId: () => (_currentEvent ? (_currentEvent.id || null) : null),
  };
}
