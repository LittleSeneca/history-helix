import { defineConfig } from "vite";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { resolve, extname } from "node:path";
import { gzipSync } from "node:zlib";

const here = import.meta.dirname;
const T_MIN = -2000;
const T_MAX = 2026;

// Matches src/geometry/coil.js hashCode() identically so strand rho/cohortPhase are bit-exact
function hashCode(str) {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

function buildCompactPayloads(dataDir) {
  const payloads = new Map();

  const demoPath = resolve(dataDir, "demographics.json");
  if (existsSync(demoPath)) {
    const raw = JSON.parse(readFileSync(demoPath, "utf8"));
    const popY = [];
    const popV = [];
    for (const r of raw.population || []) {
      popY.push(r.year);
      popV.push(r.value);
    }
    const leY = [];
    const leV = [];
    const leRows = raw.lifeExpectancy || [];
    for (let i = 0; i < leRows.length; i++) {
      const r = leRows[i];
      if (r.sourceId !== "interpolated" || i === 0 || i === leRows.length - 1) {
        leY.push(r.year);
        leV.push(r.value);
      }
    }
    payloads.set(
      "demographics.compact.json",
      JSON.stringify({ v: 1, pop: [popY, popV], le: [leY, leV] }),
    );
  }

  const eventsPath = resolve(dataDir, "events.json");
  if (existsSync(eventsPath)) {
    const raw = JSON.parse(readFileSync(eventsPath, "utf8"));
    const categories = [];
    const catMap = new Map();
    const ids = [];
    const titles = [];
    const years = [];
    const catIdx = [];
    const sitelinks = [];
    const qids = [];

    for (const e of raw.events || []) {
      if (e.year < T_MIN || e.year > T_MAX) continue;
      let ci = catMap.get(e.category);
      if (ci === undefined) {
        ci = categories.length;
        catMap.set(e.category, ci);
        categories.push(e.category);
      }
      ids.push(e.id);
      titles.push(e.title);
      years.push(e.year);
      catIdx.push(ci);
      sitelinks.push(e.sitelinks || 0);
      const q = e.qid || "";
      qids.push(/^Q\d+$/.test(q) ? Number(q.slice(1)) : q);
    }

    payloads.set(
      "events.compact.json",
      JSON.stringify({ v: 1, categories, ids, titles, years, catIdx, sitelinks, qids }),
    );
  }

  const peoplePath = resolve(dataDir, "people.json");
  if (existsSync(peoplePath)) {
    const raw = JSON.parse(readFileSync(peoplePath, "utf8"));
    const names = [];
    const qids = [];
    const births = [];
    const spans = [];
    const hashes = [];

    for (const p of raw.people || []) {
      if (p.death < T_MIN || p.birth > T_MAX) continue;
      names.push(p.name);
      const q = p.qid || "";
      qids.push(/^Q\d+$/.test(q) ? Number(q.slice(1)) : q);
      births.push(p.birth);
      spans.push(p.death - p.birth);
      // coil.js only reads (idHash % 1000) and (idHash % 200); since 1000 % 200 === 0,
      // storing (hash % 1000) is bit-for-bit identical while cutting payload entropy by ~70%.
      hashes.push(hashCode(p.id || p.name || "") % 1000);
    }

    payloads.set(
      "people.compact.json",
      JSON.stringify({ v: 1, names, qids, births, spans, hashes }),
    );
  }

  return payloads;
}

const COMPRESSIBLE_EXTS = new Set([".js", ".css", ".html", ".json", ".svg", ".md"]);

function precompressDir(dir) {
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      precompressDir(full);
    } else if (COMPRESSIBLE_EXTS.has(extname(entry)) && st.size >= 256) {
      const gz = gzipSync(readFileSync(full), { level: 9 });
      writeFileSync(`${full}.gz`, gz);
    }
  }
}

// Serves compact columnar datasets in dev (with on-the-fly gzip) and writes
// compact + pre-compressed .gz files into dist/ on build.
function optimizedDataPlugin() {
  let cachedPayloads = null;
  let cachedGzip = null;

  function ensurePayloads() {
    if (!cachedPayloads) {
      cachedPayloads = buildCompactPayloads(resolve(here, "data"));
      cachedGzip = new Map();
    }
    return cachedPayloads;
  }

  return {
    name: "optimized-data",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const urlPath = (req.url || "").split("?")[0];
        if (!urlPath.startsWith("/data/") || !urlPath.endsWith(".compact.json")) {
          return next();
        }
        const name = urlPath.slice("/data/".length);
        const payloads = ensurePayloads();
        const body = payloads.get(name);
        if (!body) return next();

        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "public, max-age=60");
        const accept = req.headers["accept-encoding"] || "";
        if (accept.includes("gzip")) {
          let gz = cachedGzip.get(name);
          if (!gz) {
            gz = gzipSync(Buffer.from(body, "utf8"), { level: 6 });
            cachedGzip.set(name, gz);
          }
          res.setHeader("Content-Encoding", "gzip");
          res.end(gz);
        } else {
          res.end(body);
        }
      });
    },
    closeBundle() {
      const from = resolve(here, "data");
      const distDir = resolve(here, "dist");
      const distData = resolve(distDir, "data");
      if (!existsSync(from)) return;

      mkdirSync(distData, { recursive: true });
      cpSync(from, distData, { recursive: true });

      const payloads = buildCompactPayloads(from);
      for (const [name, content] of payloads) {
        writeFileSync(resolve(distData, name), content, "utf8");
      }

      precompressDir(distDir);
    },
  };
}

export default defineConfig({
  root: ".",
  plugins: [optimizedDataPlugin()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  test: {
    exclude: ["**/*.spec.ts", "**/node_modules/**", "**/.worktrees/**"],
  },
});
