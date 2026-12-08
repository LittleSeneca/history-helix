// Live Wikipedia article fetcher & HTML sanitizer — zero local article storage.
//
// Resolves each event's canonical Wikidata QID to its exact English Wikipedia title
// directly from wikidata.org, then loads the live article contents, lead image,
// short description, and canonical URL directly from en.wikipedia.org via CORS (`origin=*`).

const WIKIDATA_API = "https://www.wikidata.org/w/api.php";
const WIKIPEDIA_API = "https://en.wikipedia.org/w/api.php";

const MAX_SESSION_CACHE = 40;
const _sessionCache = new Map();

const ALLOWED_TAGS = new Set([
  "P", "H2", "H3", "H4", "H5",
  "UL", "OL", "LI", "BLOCKQUOTE",
  "STRONG", "EM", "B", "I", "SUP", "SUB",
  "DL", "DT", "DD", "SPAN", "BR",
]);

const DROP_SUBTREE_TAGS = new Set([
  "SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "SVG", "MATH",
  "FORM", "INPUT", "BUTTON", "TEXTAREA", "SELECT", "NOSCRIPT", "TEMPLATE",
]);

const BOILERPLATE_SECTIONS = new Set([
  "see also",
  "references",
  "notes",
  "footnotes",
  "explanatory notes",
  "notes and references",
  "external links",
  "further reading",
  "bibliography",
  "sources",
  "citations",
  "works cited",
]);

/**
 * Clear the in-memory session cache (useful in unit tests).
 */
export function clearWikipediaCache() {
  _sessionCache.clear();
}

function _cacheSet(key, value) {
  if (_sessionCache.has(key)) _sessionCache.delete(key);
  _sessionCache.set(key, value);
  if (_sessionCache.size > MAX_SESSION_CACHE) {
    const oldestKey = _sessionCache.keys().next().value;
    _sessionCache.delete(oldestKey);
  }
}

/**
 * Resolve a Wikidata QID (e.g. "Q42005") to its exact English Wikipedia title
 * and short English description directly from Wikidata's public CORS API.
 *
 * @param {string} qid
 * @param {AbortSignal} [signal]
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ enTitle: string|null, description: string }>}
 */
export async function resolveWikidataToEnwiki(qid, signal, fetchImpl = fetch) {
  if (!qid || !/^Q\d+$/i.test(qid)) {
    return { enTitle: null, description: "" };
  }
  const params = new URLSearchParams({
    action: "wbgetentities",
    ids: qid.toUpperCase(),
    props: "sitelinks|descriptions",
    sitefilter: "enwiki",
    languages: "en",
    format: "json",
    origin: "*",
  });
  const resp = await fetchImpl(`${WIKIDATA_API}?${params.toString()}`, { signal });
  if (!resp.ok) {
    throw new Error(`Wikidata lookup failed (${resp.status})`);
  }
  const data = await resp.json();
  const entity = data?.entities?.[qid.toUpperCase()];
  const enTitle = entity?.sitelinks?.enwiki?.title || null;
  const description = entity?.descriptions?.en?.value || "";
  return { enTitle, description };
}

/**
 * Search English Wikipedia for the closest matching article title when no
 * direct enwiki sitelink exists on Wikidata.
 *
 * @param {string} query
 * @param {AbortSignal} [signal]
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<string|null>}
 */
async function _searchEnglishWikipediaTitle(query, signal, fetchImpl = fetch) {
  if (!query || !query.trim()) return null;
  const params = new URLSearchParams({
    action: "query",
    list: "search",
    srsearch: query.trim(),
    srlimit: "1",
    format: "json",
    formatversion: "2",
    origin: "*",
  });
  const resp = await fetchImpl(`${WIKIPEDIA_API}?${params.toString()}`, { signal });
  if (!resp.ok) return null;
  const data = await resp.json();
  return data?.query?.search?.[0]?.title || null;
}

/**
 * Fetch the live HTML extract, lead thumbnail, short description, and canonical
 * URL directly from English Wikipedia's MediaWiki Action API (`origin=*`).
 *
 * @param {string} title
 * @param {AbortSignal} [signal]
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<object|null>}
 */
async function _fetchWikipediaPageByTitle(title, signal, fetchImpl = fetch) {
  const params = new URLSearchParams({
    action: "query",
    prop: "extracts|pageimages|info|description",
    titles: title,
    redirects: "1",
    piprop: "thumbnail",
    pithumbsize: "640",
    inprop: "url",
    format: "json",
    formatversion: "2",
    origin: "*",
  });
  const resp = await fetchImpl(`${WIKIPEDIA_API}?${params.toString()}`, { signal });
  if (!resp.ok) {
    throw new Error(`Wikipedia request failed (${resp.status})`);
  }
  const data = await resp.json();
  const page = data?.query?.pages?.[0];
  if (!page || page.missing) return null;
  return page;
}

/**
 * Strictly sanitize HTML returned by Wikipedia's `prop=extracts` API using an
 * explicit tag allowlist and zero preserved attributes (eliminating any XSS
 * vector), prune empty paragraphs and boilerplate reference sections, and build
 * a clean section list for in-panel navigation.
 *
 * @param {string} rawHtml
 * @returns {{ html: string, sections: Array<{ id: string, title: string }> }}
 */
export function sanitizeWikipediaHtml(rawHtml) {
  if (!rawHtml || typeof rawHtml !== "string") {
    return { html: "", sections: [] };
  }

  // Browser path: DOMParser allowlist walk (exact HTML parsing)
  if (typeof DOMParser !== "undefined" && typeof document !== "undefined") {
    const parsed = new DOMParser().parseFromString(rawHtml, "text/html");
    const outDoc = document.implementation.createHTMLDocument("");
    const outRoot = outDoc.body;

    function cloneSafe(node, targetParent) {
      if (node.nodeType === 3) {
        targetParent.appendChild(outDoc.createTextNode(node.nodeValue || ""));
        return;
      }
      if (node.nodeType !== 1) return;

      const tag = node.tagName.toUpperCase();
      if (DROP_SUBTREE_TAGS.has(tag)) return;

      if (ALLOWED_TAGS.has(tag)) {
        const cleanEl = outDoc.createElement(tag.toLowerCase());
        for (const child of node.childNodes) {
          cloneSafe(child, cleanEl);
        }
        // Skip empty block containers (e.g. Wikipedia's mw-empty-elt paragraphs)
        if (
          (tag === "P" || tag === "UL" || tag === "OL" || tag === "BLOCKQUOTE" || tag === "DL") &&
          !cleanEl.textContent.trim()
        ) {
          return;
        }
        targetParent.appendChild(cleanEl);
      } else {
        // Unwrap disallowed non-dangerous containers (e.g. <div>, <section>, <a>) keeping text
        for (const child of node.childNodes) {
          cloneSafe(child, targetParent);
        }
      }
    }

    for (const child of parsed.body.childNodes) {
      cloneSafe(child, outRoot);
    }

    // Group top-level nodes into sections split at <h2> so we can strip empty
    // boilerplate sections ("References", "External links", "See also", etc.)
    const children = [...outRoot.childNodes];
    const groups = [];
    let current = { heading: null, nodes: [] };
    for (const node of children) {
      if (node.nodeType === 1 && node.tagName === "H2") {
        groups.push(current);
        current = { heading: node, nodes: [] };
      } else {
        current.nodes.push(node);
      }
    }
    groups.push(current);

    outRoot.innerHTML = "";
    const sections = [];
    let secIdx = 0;

    for (const group of groups) {
      const headingText = group.heading ? group.heading.textContent.trim() : "";
      const hasBodyText = group.nodes.some((n) => (n.textContent || "").trim().length > 0);

      if (group.heading) {
        const lower = headingText.toLowerCase();
        if (!headingText || BOILERPLATE_SECTIONS.has(lower) || !hasBodyText) {
          continue;
        }
        const secId = `wiki-sec-${secIdx++}`;
        group.heading.setAttribute("id", secId);
        sections.push({ id: secId, title: headingText });
        outRoot.appendChild(group.heading);
      }

      for (const n of group.nodes) {
        outRoot.appendChild(n);
      }
    }

    return { html: outRoot.innerHTML, sections };
  }

  // Pure Node fallback (for Vitest unit tests without DOMParser)
  let cleaned = rawHtml
    .replace(/<(script|style|iframe|object|embed|svg|math|form|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  cleaned = cleaned.replace(/<\/?([a-zA-Z0-9]+)(?:\s[^>]*)?>/g, (match, rawTag) => {
    const tag = rawTag.toUpperCase();
    if (!ALLOWED_TAGS.has(tag)) return "";
    if (match.startsWith("</")) return `</${tag.toLowerCase()}>`;
    return tag === "BR" ? "<br>" : `<${tag.toLowerCase()}>`;
  });

  // Remove empty paragraphs
  cleaned = cleaned.replace(/<p>\s*<\/p>/gi, "");

  // Extract <h2> sections & strip boilerplate headings
  const sections = [];
  let secIdx = 0;
  const parts = cleaned.split(/(<h2>[\s\S]*?<\/h2>)/i);
  const kept = [];
  if (parts[0]) kept.push(parts[0]);

  for (let i = 1; i < parts.length; i += 2) {
    const hTag = parts[i] || "";
    const body = parts[i + 1] || "";
    const title = hTag.replace(/<[^>]+>/g, "").trim();
    const bodyText = body.replace(/<[^>]+>/g, "").trim();
    if (!title || BOILERPLATE_SECTIONS.has(title.toLowerCase()) || !bodyText) {
      continue;
    }
    const id = `wiki-sec-${secIdx++}`;
    sections.push({ id, title });
    kept.push(`<h2 id="${id}">${title}</h2>`, body);
  }

  return { html: kept.join("").trim(), sections };
}

/**
 * Load live English Wikipedia article contents directly from Wikimedia APIs for
 * an event or historical entity. Nothing is read from local storage or bundled data.
 *
 * @param {{ id?:string, qid?:string, title?:string, name?:string, year?:number }} event
 * @param {{ signal?: AbortSignal, forceRefresh?: boolean, fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<{
 *   found: boolean,
 *   title: string,
 *   description: string,
 *   url: string,
 *   wikidataUrl: string,
 *   thumbnail: { source: string, width: number, height: number } | null,
 *   html: string,
 *   sections: Array<{ id: string, title: string }>,
 *   resolvedFrom: "wikidata" | "title" | "search" | "none",
 * }>}
 */
export async function fetchWikipediaArticle(event, opts = {}) {
  const { signal, forceRefresh = false, fetchImpl = fetch } = opts;
  const displayName = (event?.title || event?.name || "").trim();
  const qid = (event?.qid || "").trim();
  const cacheKey = qid || displayName.toLowerCase();

  if (!forceRefresh && cacheKey && _sessionCache.has(cacheKey)) {
    return _sessionCache.get(cacheKey);
  }

  const wikidataUrl = qid ? `https://www.wikidata.org/wiki/${encodeURIComponent(qid)}` : "";

  let targetTitle = null;
  let wdDescription = "";
  let resolvedFrom = "none";

  // 1. Resolve exact enwiki article title via Wikidata QID when available
  if (qid) {
    try {
      const resolved = await resolveWikidataToEnwiki(qid, signal, fetchImpl);
      if (resolved.enTitle) {
        targetTitle = resolved.enTitle;
        resolvedFrom = "wikidata";
      }
      if (resolved.description) {
        wdDescription = resolved.description;
      }
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      // Fall through to direct Wikipedia title lookup if Wikidata lookup fails
    }
  }

  // 2. Fallback to direct event title if no Wikidata enwiki sitelink
  if (!targetTitle && displayName) {
    targetTitle = displayName;
    resolvedFrom = "title";
  }

  let page = null;
  if (targetTitle) {
    page = await _fetchWikipediaPageByTitle(targetTitle, signal, fetchImpl);
  }

  // 3. Final fallback: search English Wikipedia if direct title missed
  if (!page && displayName && resolvedFrom !== "wikidata") {
    const searchTitle = await _searchEnglishWikipediaTitle(displayName, signal, fetchImpl);
    if (searchTitle) {
      page = await _fetchWikipediaPageByTitle(searchTitle, signal, fetchImpl);
      if (page) resolvedFrom = "search";
    }
  }

  if (!page) {
    const notFound = {
      found: false,
      title: displayName || "Historical Event",
      description: wdDescription,
      url: displayName
        ? `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(displayName)}`
        : "https://en.wikipedia.org/",
      wikidataUrl,
      thumbnail: null,
      html: "",
      sections: [],
      resolvedFrom: "none",
    };
    return notFound;
  }

  const { html, sections } = sanitizeWikipediaHtml(page.extract || "");
  const pageUrl =
    page.fullurl ||
    `https://en.wikipedia.org/wiki/${encodeURIComponent(String(page.title || targetTitle).replaceAll(" ", "_"))}`;

  const article = {
    found: true,
    title: page.title || displayName,
    description: page.description || wdDescription || "",
    url: pageUrl,
    wikidataUrl,
    thumbnail: page.thumbnail?.source
      ? {
          source: page.thumbnail.source,
          width: page.thumbnail.width || 640,
          height: page.thumbnail.height || 360,
        }
      : null,
    html,
    sections,
    resolvedFrom,
  };

  if (cacheKey) _cacheSet(cacheKey, article);
  return article;
}
