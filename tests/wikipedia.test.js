import { describe, it, expect, beforeEach } from "vitest";
import {
  sanitizeWikipediaHtml,
  fetchWikipediaArticle,
  resolveWikidataToEnwiki,
  clearWikipediaCache,
} from "../src/data/wikipedia.js";

beforeEach(() => {
  clearWikipediaCache();
});

describe("wikipedia HTML sanitizer", () => {
  it("strips dangerous tags/attributes, empty paragraphs, and boilerplate sections while keeping prose and TOC", () => {
    const raw = `
      <p class="mw-empty-elt">   </p>
      <p onclick="alert(1)">The <b style="color:red">Black Death</b> swept Eurasia.<script>window.pwn=1</script></p>
      <iframe src="https://evil.example"></iframe>
      <h2><span id="Spread">Spread</span></h2>
      <p>It arrived in <i>1346</i> via trade routes.<img src=x onerror="alert(2)"></p>
      <ul><li>Crimea</li><li>Sicily</li></ul>
      <h2>References</h2>
      <p>Empty citation stub</p>
      <h2>External links</h2>
      <p>Links</p>
      <h2>Impact</h2>
      <blockquote>A profound demographic shift.</blockquote>
    `;

    const { html, sections } = sanitizeWikipediaHtml(raw);

    expect(html).not.toContain("<script");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("mw-empty-elt");
    expect(html).not.toContain("References");
    expect(html).not.toContain("External links");

    expect(html).toContain("<b>Black Death</b>");
    expect(html).toContain("<i>1346</i>");
    expect(html).toContain("<blockquote>A profound demographic shift.</blockquote>");
    expect(sections).toEqual([
      { id: "wiki-sec-0", title: "Spread" },
      { id: "wiki-sec-1", title: "Impact" },
    ]);
  });
});

describe("live Wikipedia fetcher (direct Wikidata + Wikipedia CORS APIs)", () => {
  it("resolves QID via wikidata.org and fetches live article content from en.wikipedia.org", async () => {
    const requestedUrls = [];
    const mockFetch = async (url) => {
      requestedUrls.push(String(url));
      if (String(url).startsWith("https://www.wikidata.org/w/api.php")) {
        return {
          ok: true,
          json: async () => ({
            entities: {
              Q42005: {
                descriptions: { en: { value: "1346–1353 pandemic in Eurasia" } },
                sitelinks: { enwiki: { title: "Black Death" } },
              },
            },
          }),
        };
      }
      if (String(url).startsWith("https://en.wikipedia.org/w/api.php")) {
        return {
          ok: true,
          json: async () => ({
            query: {
              pages: [
                {
                  title: "Black Death",
                  description: "Bubonic plague pandemic in Europe (1346–1353)",
                  fullurl: "https://en.wikipedia.org/wiki/Black_Death",
                  thumbnail: { source: "https://upload.wikimedia.org/bd.png", width: 640, height: 480 },
                  extract: "<p>The <b>Black Death</b> was a plague pandemic.</p><h2>Aftermath</h2><p>Massive social change.</p>",
                },
              ],
            },
          }),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await fetchWikipediaArticle(
      { id: "tm-Q42005", title: "Black Death", qid: "Q42005", year: 1346 },
      { fetchImpl: mockFetch },
    );

    expect(requestedUrls.length).toBe(2);
    expect(requestedUrls[0]).toContain("https://www.wikidata.org/w/api.php");
    expect(requestedUrls[0]).toContain("origin=*");
    expect(requestedUrls[1]).toContain("https://en.wikipedia.org/w/api.php");
    expect(requestedUrls[1]).toContain("origin=*");
    expect(requestedUrls[1]).toContain("prop=extracts");

    expect(res.found).toBe(true);
    expect(res.resolvedFrom).toBe("wikidata");
    expect(res.title).toBe("Black Death");
    expect(res.description).toBe("Bubonic plague pandemic in Europe (1346–1353)");
    expect(res.url).toBe("https://en.wikipedia.org/wiki/Black_Death");
    expect(res.thumbnail?.source).toBe("https://upload.wikimedia.org/bd.png");
    expect(res.sections).toEqual([{ id: "wiki-sec-0", title: "Aftermath" }]);
    expect(res.html).toContain("<b>Black Death</b>");
  });

  it("falls back to direct title and search when Wikidata has no enwiki sitelink", async () => {
    const mockFetch = async (url) => {
      const s = String(url);
      if (s.includes("wikidata.org")) {
        return { ok: true, json: async () => ({ entities: { Q123456: {} } }) };
      }
      if (s.includes("list=search")) {
        return { ok: true, json: async () => ({ query: { search: [{ title: "Fallback Article" }] } }) };
      }
      if (s.includes("titles=Fallback+Article") || s.includes("titles=Fallback%20Article")) {
        return {
          ok: true,
          json: async () => ({
            query: {
              pages: [
                {
                  title: "Fallback Article",
                  fullurl: "https://en.wikipedia.org/wiki/Fallback_Article",
                  extract: "<p>Found via live Wikipedia search.</p>",
                },
              ],
            },
          }),
        };
      }
      return { ok: true, json: async () => ({ query: { pages: [{ missing: true }] } }) };
    };

    const res = await fetchWikipediaArticle(
      { id: "e-fb", title: "Obscure Event Name", qid: "Q123456", year: 1200 },
      { fetchImpl: mockFetch },
    );

    expect(res.found).toBe(true);
    expect(res.resolvedFrom).toBe("search");
    expect(res.title).toBe("Fallback Article");
    expect(res.html).toContain("Found via live Wikipedia search.");
  });

  it("resolveWikidataToEnwiki ignores invalid QIDs without making network calls", async () => {
    let called = false;
    const out = await resolveWikidataToEnwiki("not-a-qid", undefined, async () => {
      called = true;
      return { ok: true, json: async () => ({}) };
    });
    expect(called).toBe(false);
    expect(out).toEqual({ enTitle: null, description: "" });
  });
});
