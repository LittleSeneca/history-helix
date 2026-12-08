#!/usr/bin/env python3
"""
History Helix — Wikidata Universal Threads Pipeline
====================================================
Mines real duration-based historical entities (countries/empires, wars,
dynasties/civilizations, movements/religions, institutions/alliances,
pandemics/crises) from Wikidata Query Service into data/threads.json.

Reuses the signed-year date normalizer (no year 0) and disk cache conventions
from fetch_events.py / fetch_people.py.

Usage:
    python3 pipeline/fetch_threads.py
    python3 pipeline/fetch_threads.py --no-cache
"""

import hashlib
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PIPELINE_DIR = ROOT / "pipeline"
CACHE_DIR = PIPELINE_DIR / ".cache"
DATA_DIR = ROOT / "data"
THREADS_JSON = DATA_DIR / "threads.json"
THREAD_CLASSES_JSON = PIPELINE_DIR / "thread_classes.json"

sys.path.insert(0, str(PIPELINE_DIR))
from fetch_events import normalize_date  # noqa: E402

WDQS_ENDPOINT = "https://query.wikidata.org/sparql"
USER_AGENT = (
    "HistoryHelix/0.2 (https://github.com/LittleSeneca/history-helix; "
    "shiloh@brooks-security.com) Wikidata universal threads pipeline"
)
YEAR_MIN = -2000
YEAR_MAX = 2026
QUERY_DELAY = 1.2
FETCH_TIMEOUT = 120


def build_sparql(group: dict) -> str:
    """Build a Wikidata SPARQL query for a single thread class group."""
    values = " ".join(f"wd:{q}" for q in group["qids"])
    sl_min = int(group["sitelink_min"])
    mode = group["date_mode"]
    allow_ongoing = bool(group.get("allow_ongoing", False))
    exclude_clauses = "\n  ".join(
        [f"FILTER NOT EXISTS {{ ?item wdt:P31 wd:{q} }}" for q in group.get("exclude_qids", [])]
        + [f"FILTER NOT EXISTS {{ ?item wdt:P361 wd:{q} }}" for q in group.get("exclude_part_of", [])]
    )

    # Always exclude fictional entities
    fictional_filter = (
        "FILTER NOT EXISTS { ?item wdt:P31 wd:Q3895768 }\n"
        "  FILTER NOT EXISTS { ?item wdt:P31 wd:Q1145276 }\n"
        "  FILTER NOT EXISTS { ?item wdt:P31 wd:Q14897293 }"
    )

    if mode == "inception_dissolved":
        start_block = "?item wdt:P571 ?start ."
        end_block = "OPTIONAL { ?item wdt:P576 ?end . }" if allow_ongoing else "?item wdt:P576 ?end ."
    elif mode == "start_end":
        start_block = "?item wdt:P580 ?start ."
        end_block = "OPTIONAL { ?item wdt:P582 ?end . }" if allow_ongoing else "?item wdt:P582 ?end ."
    elif mode == "either_both":
        start_block = "{ ?item wdt:P571 ?start . } UNION { ?item wdt:P580 ?start . }"
        if allow_ongoing:
            end_block = "OPTIONAL { { ?item wdt:P576 ?end . } UNION { ?item wdt:P582 ?end . } }"
        else:
            end_block = "{ ?item wdt:P576 ?end . } UNION { ?item wdt:P582 ?end . }"
    elif mode == "start_end_or_pit":
        start_block = "{ ?item wdt:P580 ?start . } UNION { ?item wdt:P585 ?start . }"
        end_block = "OPTIONAL { ?item wdt:P582 ?end . }"
    else:
        raise ValueError(f"Unsupported date_mode: {mode}")

    return f"""SELECT ?item ?itemLabel ?classLabel (MIN(?start) AS ?minStart) (MAX(?end) AS ?maxEnd) (MAX(?sl) AS ?sitelinks) WHERE {{
  VALUES ?cls {{ {values} }}
  ?item wdt:P31 ?cls .
  ?item wikibase:sitelinks ?sl .
  FILTER(?sl >= {sl_min})
  {start_block}
  {end_block}
  {exclude_clauses}
  {fictional_filter}
  SERVICE wikibase:label {{ bd:serviceParam wikibase:language "en". }}
}}
GROUP BY ?item ?itemLabel ?classLabel
LIMIT 5000"""


def query_wdqs(sparql: str) -> dict:
    params = urllib.parse.urlencode({"format": "json", "query": sparql})
    url = f"{WDQS_ENDPOINT}?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=FETCH_TIMEOUT) as resp:
        return json.loads(resp.read())


def cached_query(sparql: str, use_cache: bool = True) -> dict:
    key = "threads_" + hashlib.sha256(sparql.encode()).hexdigest()[:16] + ".json"
    cache_path = CACHE_DIR / key
    if use_cache and cache_path.exists():
        print(f"  [cache hit] {key}")
        with open(cache_path) as f:
            return json.load(f)
    print(f"  [fetching] {key}")
    retries = 0
    while True:
        try:
            data = query_wdqs(sparql)
            break
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError) as e:
            retries += 1
            if retries > 3:
                raise
            wait = 2 ** retries
            print(f"  retry {retries}/3 after error ({e}) in {wait}s...", file=sys.stderr)
            time.sleep(wait)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    with open(cache_path, "w") as f:
        json.dump(data, f)
    return data


def _parse_date_binding(binding: dict | None) -> int | None:
    if not binding:
        return None
    val = binding.get("value", "")
    if not val or "://" in val:
        return None
    try:
        return normalize_date(val, 9)
    except (ValueError, IndexError):
        return None


def normalize_thread(row: dict, category_id: str, group: dict) -> dict | None:
    uri = row.get("item", {}).get("value", "")
    if not uri:
        return None
    qid = uri.rsplit("/", 1)[-1]

    name = row.get("itemLabel", {}).get("value", "").strip()
    if not name or name == qid:
        return None

    start = _parse_date_binding(row.get("minStart"))
    if start is None:
        return None

    end_raw = _parse_date_binding(row.get("maxEnd"))
    ongoing = False
    mode = group["date_mode"]
    allow_ongoing = bool(group.get("allow_ongoing", False))

    if end_raw is not None:
        end = end_raw
    elif allow_ongoing:
        # Guard against ancient defunct entities missing P576 in Wikidata
        if category_id == "institutions" and start < 1000:
            # Keep truly ancient still-standing institutions (e.g. Al-Qarawiyyin 859, Al-Azhar 970), drop BCE myths
            if start < 500:
                return None
        end = YEAR_MAX
        ongoing = True
    elif mode == "start_end_or_pit":
        # Point-in-time crisis (single-year famine, outbreak, crash)
        end = start
    else:
        return None

    try:
        sitelinks = int(row.get("sitelinks", {}).get("value", "0"))
    except (ValueError, TypeError):
        return None

    # Sanity & span filters
    if end < start:
        return None
    if end < YEAR_MIN or start > YEAR_MAX:
        return None
    # Clamp ancient start years before YEAR_MIN if the entity overlaps our timeline?
    # Keep raw start/end in metadata so tooltips are 100% honest, while dropping items
    # whose entire existence lies outside [YEAR_MIN, YEAR_MAX] (already checked above)
    # or whose start is absurdly prehistoric (< -10000).
    if start < -10000:
        return None
    if end > YEAR_MAX:
        end = YEAR_MAX

    return {
        "id": hashlib.sha256(f"{category_id}-{qid}".encode()).hexdigest()[:12],
        "name": name,
        "qid": qid,
        "type": category_id,
        "start": start,
        "end": end,
        "ongoing": ongoing,
        "sitelinks": sitelinks,
        "sourceUrl": f"https://www.wikidata.org/wiki/{qid}",
    }


def main() -> None:
    use_cache = "--no-cache" not in sys.argv
    print("=== History Helix — Universal Threads Pipeline ===\n")

    with open(THREAD_CLASSES_JSON) as f:
        cfg = json.load(f)

    # Deduplicate by QID across groups; keep first category priority (countries > wars > dynasties > movements > institutions > crises)
    by_qid: dict[str, dict] = {}
    raw_counts = Counter()

    for cat in cfg["categories"]:
        cat_id = cat["id"]
        print(f"Category: {cat_id} ({cat['label']})")
        for group in cat["groups"]:
            print(f"  Group: {group['name']} (sitelinks >= {group['sitelink_min']})")
            sparql = build_sparql(group)
            data = cached_query(sparql, use_cache=use_cache)
            bindings = data.get("results", {}).get("bindings", [])
            print(f"    raw rows: {len(bindings)}")
            kept = 0
            for row in bindings:
                rec = normalize_thread(row, cat_id, group)
                if rec is None:
                    continue
                qid = rec["qid"]
                existing = by_qid.get(qid)
                if existing is None:
                    by_qid[qid] = rec
                    kept += 1
                elif existing["type"] == cat_id and rec["sitelinks"] > existing["sitelinks"]:
                    by_qid[qid] = rec
            raw_counts[cat_id] += kept
            time.sleep(QUERY_DELAY)

    threads = sorted(by_qid.values(), key=lambda t: (t["start"], -t["sitelinks"]))

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    out = {
        "description": (
            "Universal historical duration threads mined from Wikidata "
            "(countries/empires, wars, dynasties/civilizations, movements/religions, "
            "institutions/alliances, pandemics/crises)"
        ),
        "retrieved": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "count": len(threads),
        "categories": [c["id"] for c in cfg["categories"]],
        "threads": threads,
    }
    with open(THREADS_JSON, "w") as f:
        json.dump(out, f, indent=2, ensure_ascii=False)

    print(f"\nWrote {len(threads)} threads to {THREADS_JSON}")
    counts = Counter(t["type"] for t in threads)
    for cat_id in out["categories"]:
        samples = [
            f"{t['name']} ({t['start']}..{t['end']}{'+' if t['ongoing'] else ''})"
            for t in sorted((x for x in threads if x["type"] == cat_id), key=lambda x: -x["sitelinks"])[:5]
        ]
        print(f"  {cat_id:14s}: {counts[cat_id]:4d}  top: {', '.join(samples)}")


if __name__ == "__main__":
    main()
