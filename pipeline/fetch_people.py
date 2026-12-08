#!/usr/bin/env python3
"""
History Helix — Expanded Wikidata People Pipeline
==================================================
Mines ~130,000–170,000+ real historical AND living notable people from Wikidata
Query Service into compact columnar `data/people.compact.json`:

  - Ancient & Early Medieval (-2000..1200, deceased, sitelinks >= 6)
  - Late Medieval & Early Modern (1201..1750, deceased, sitelinks >= 10)
  - Modern deceased (1751..2026, deceased, sitelinks >= 12)
  - Living notable figures (1930..2010, no P570 death date, sitelinks >= 28, ongoing=1)

Outputs compact columnar `data/people.compact.json` (~4–5 MB raw, ~1.5 MB gzip)
matching src/data/load.js's native columnar format so 5×–6× more people fit in
LESS disk & wire space than the legacy pretty-printed people.json.

Preserves `normalize_person()` and `build_sparql()` compatibility with
`pipeline/tests/test_fetch_people.py`.

Usage:
    python3 pipeline/fetch_people.py           # full expanded fetch
    python3 pipeline/fetch_people.py --dry-run # query first window only
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

# ── Paths ──────────────────────────────────────────────────
ROOT = Path(__file__).resolve().parent.parent
PIPELINE_DIR = ROOT / "pipeline"
CACHE_DIR = PIPELINE_DIR / ".cache" / "people_v2"
DATA_DIR = ROOT / "data"
PEOPLE_JSON = DATA_DIR / "people.json"
PEOPLE_COMPACT_JSON = DATA_DIR / "people.compact.json"
PROVENANCE_MD = DATA_DIR / "provenance.md"
PROVENANCE_PEOPLE_MD = PIPELINE_DIR / "provenance_people.md"

sys.path.insert(0, str(PIPELINE_DIR))
from fetch_events import normalize_date  # noqa: E402

# ── Constants ───────────────────────────────────────────────
WDQS_ENDPOINT = "https://query.wikidata.org/sparql"
USER_AGENT = (
    "HistoryHelix/0.4 (https://helix.brooks-security.com; "
    "https://github.com/LittleSeneca/history-helix) Wikidata people pipeline"
)
SITELINK_MIN = int(os.environ.get("HISTORY_HELIX_PEOPLE_SITELINK_MIN", "12"))
YEAR_MIN = -10000
YEAR_MAX = 2100
HELIX_YEAR_MIN = -2000
HELIX_YEAR_MAX = 2026
CHUNK_DELAY = 0.45
QUERY_LIMIT = 10000
FETCH_TIMEOUT = 90
NARROW_MIN_YEARS = 1


def _fmt_wdqs_date(year: int, end_of_year: bool = False) -> str:
    suffix = "-12-31T23:59:59Z" if end_of_year else "-01-01T00:00:00Z"
    return f"{year:+05d}{suffix}" if year >= 0 else f"{year:+06d}{suffix}"


def _djb2_hash(s: str) -> int:
    """Bit-exact match of src/geometry/coil.js & vite.config.js hashCode()."""
    h = 5381
    for ch in s:
        h = ((h << 5) + h + ord(ch)) & 0xFFFFFFFF
        if h >= 0x80000000:
            h -= 0x100000000
    return abs(h)


# ═══════════════════════════════════════════════════════════════
#  SPARQL builders
# ═══════════════════════════════════════════════════════════════

def build_sparql(
    year_from: int,
    year_to: int,
    offset: int = 0,
    sitelink_min: int | None = None,
    living: bool = False,
) -> str:
    """Build a rangeSafe SPARQL query for a birth-year window."""
    sl_min = SITELINK_MIN if sitelink_min is None else sitelink_min
    date_from = _fmt_wdqs_date(year_from, end_of_year=False)
    date_to = _fmt_wdqs_date(year_to, end_of_year=True)

    if living:
        death_clause = "  FILTER NOT EXISTS { ?person wdt:P570 ?death . }"
        select_vars = "?person ?personLabel ?birth ?sitelinks"
    else:
        death_clause = "  ?person wdt:P570 ?death ."
        select_vars = "?person ?personLabel ?birth ?death ?sitelinks"

    return f"""SELECT {select_vars} WHERE {{
  ?person wdt:P569 ?birth .
  hint:Prior hint:rangeSafe true .
  FILTER(?birth >= "{date_from}"^^xsd:dateTime)
  FILTER(?birth <= "{date_to}"^^xsd:dateTime)
  ?person wdt:P31 wd:Q5 .
{death_clause}
  ?person wikibase:sitelinks ?sitelinks .
  FILTER(?sitelinks >= {sl_min})
  SERVICE wikibase:label {{ bd:serviceParam wikibase:language "en". }}
}}
OFFSET {offset}
LIMIT {QUERY_LIMIT}"""


def query_wdqs(sparql: str) -> dict[str, Any]:
    """Send a SPARQL query to WDQS, return parsed JSON."""
    data_bytes = urllib.parse.urlencode({"format": "json", "query": sparql}).encode("utf-8")
    req = urllib.request.Request(
        WDQS_ENDPOINT,
        data=data_bytes,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/sparql-results+json",
            "Content-Type": "application/x-www-form-urlencoded",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=FETCH_TIMEOUT) as resp:
        return json.loads(resp.read())


def cache_key(sparql: str) -> str:
    return hashlib.sha256(sparql.encode("utf-8")).hexdigest()[:16] + ".json"


def cached_query(sparql: str) -> dict[str, Any]:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_path = CACHE_DIR / cache_key(sparql)
    if cache_path.exists():
        return json.loads(cache_path.read_text("utf-8"))
    data = query_wdqs(sparql)
    cache_path.write_text(json.dumps(data), encoding="utf-8")
    return data


# ═══════════════════════════════════════════════════════════════
#  Adaptive fetch with automatic bisection on timeout / cap
# ═══════════════════════════════════════════════════════════════

def fetch_chunk(
    year_from: int,
    year_to: int,
    depth: int = 0,
    sitelink_min: int | None = None,
    living: bool = False,
) -> list[dict[str, Any]]:
    label = f"{'living ' if living else ''}{year_from}..{year_to} (sl>={sitelink_min or SITELINK_MIN})"
    sparql = build_sparql(year_from, year_to, offset=0, sitelink_min=sitelink_min, living=living)
    data = None
    last_err: Exception | None = None

    for attempt in range(3):
        try:
            data = cached_query(sparql)
            break
        except Exception as exc:
            last_err = exc
            code = getattr(exc, "code", 0)
            if code == 429:
                time.sleep(3.0 * (attempt + 1))
            elif year_to - year_from >= NARROW_MIN_YEARS:
                # Immediately split heavy windows rather than hammering timeouts
                break
            else:
                time.sleep(1.5 * (attempt + 1))

    if data is None:
        if year_to - year_from >= NARROW_MIN_YEARS:
            mid = (year_from + year_to) // 2
            print(f"  splitting {label} -> [{year_from}..{mid}] + [{mid + 1}..{year_to}]", flush=True)
            left = fetch_chunk(year_from, mid, depth + 1, sitelink_min=sitelink_min, living=living)
            time.sleep(CHUNK_DELAY)
            right = fetch_chunk(mid + 1, year_to, depth + 1, sitelink_min=sitelink_min, living=living)
            return left + right
        print(f"  WARN skipped {label}: {last_err}", file=sys.stderr, flush=True)
        return []

    bindings = data.get("results", {}).get("bindings", [])
    # If we hit QUERY_LIMIT and can still bisect by year, bisect for completeness
    if len(bindings) >= QUERY_LIMIT and year_to - year_from >= NARROW_MIN_YEARS:
        mid = (year_from + year_to) // 2
        print(f"  cap {QUERY_LIMIT} on {label}, bisecting...", flush=True)
        left = fetch_chunk(year_from, mid, depth + 1, sitelink_min=sitelink_min, living=living)
        time.sleep(CHUNK_DELAY)
        right = fetch_chunk(mid + 1, year_to, depth + 1, sitelink_min=sitelink_min, living=living)
        return left + right

    return bindings


# ═══════════════════════════════════════════════════════════════
#  Normalization (backward-compatible with test_fetch_people.py)
# ═══════════════════════════════════════════════════════════════

def normalize_person(row: dict[str, Any]) -> dict[str, Any] | None:
    """Normalize a single deceased-person SPARQL result row."""
    person_uri = row.get("person", {}).get("value", "")
    if not person_uri:
        return None
    qid = person_uri.rsplit("/", 1)[-1]
    if not qid.startswith("Q"):
        return None

    name = row.get("personLabel", {}).get("value", "")
    if not name or name == qid:
        return None

    birth_str = row.get("birth", {}).get("value", "")
    if not birth_str or "://" in birth_str:
        return None

    death_str = row.get("death", {}).get("value", "")
    if not death_str or "://" in death_str:
        return None

    if "sitelinks" not in row:
        return None
    sitelinks_raw = row["sitelinks"].get("value", "")
    if not sitelinks_raw:
        return None
    try:
        sitelinks = int(sitelinks_raw)
    except (ValueError, TypeError):
        return None

    birth = normalize_date(birth_str, 9)
    death = normalize_date(death_str, 9)

    if birth < YEAR_MIN or birth > YEAR_MAX:
        return None
    if death < YEAR_MIN or death > YEAR_MAX:
        return None
    if birth > death:
        return None

    return {
        "id": hashlib.sha256(f"{qid}-{birth}".encode()).hexdigest()[:12],
        "name": name,
        "qid": qid,
        "birth": birth,
        "death": death,
        "sitelinks": sitelinks,
        "sourceUrl": f"https://www.wikidata.org/wiki/{qid}",
    }


def normalize_living_person(row: dict[str, Any]) -> dict[str, Any] | None:
    """Normalize a living notable person (birth >= 1925, no death date → ongoing to 2026)."""
    person_uri = row.get("person", {}).get("value", "")
    if not person_uri:
        return None
    qid = person_uri.rsplit("/", 1)[-1]
    if not qid.startswith("Q"):
        return None

    name = row.get("personLabel", {}).get("value", "")
    if not name or name == qid:
        return None

    birth_str = row.get("birth", {}).get("value", "")
    if not birth_str or "://" in birth_str:
        return None

    sitelinks_raw = row.get("sitelinks", {}).get("value", "")
    if not sitelinks_raw:
        return None
    try:
        sitelinks = int(sitelinks_raw)
    except (ValueError, TypeError):
        return None

    birth = normalize_date(birth_str, 9)
    if birth < 1925 or birth > 2015:
        return None

    return {
        "id": hashlib.sha256(f"{qid}-{birth}".encode()).hexdigest()[:12],
        "name": name,
        "qid": qid,
        "birth": birth,
        "death": HELIX_YEAR_MAX,
        "ongoing": True,
        "sitelinks": sitelinks,
        "sourceUrl": f"https://www.wikidata.org/wiki/{qid}",
    }


def build_era_windows() -> list[tuple[int, int, int, bool]]:
    """Return list of (year_from, year_to, sitelink_min, living) windows."""
    windows: list[tuple[int, int, int, bool]] = []

    # 1. Ancient & Early Medieval (richer sl>=6 threshold where biographies are sparser)
    for a, b in [
        (-2000, -500),
        (-499, 0),
        (1, 500),
        (501, 900),
        (901, 1100),
        (1101, 1250),
    ]:
        windows.append((a, b, 6, False))

    # 2. Late Medieval & Early Modern (sl>=10)
    for a, b in [
        (1251, 1400),
        (1401, 1500),
        (1501, 1575),
        (1576, 1650),
        (1651, 1700),
        (1701, 1750),
    ]:
        windows.append((a, b, 10, False))

    # 3. Modern deceased (sl>=12 across 1751..2026 in balanced windows)
    for start in range(1751, 1851, 20):
        windows.append((start, min(start + 19, 1850), 12, False))
    for start in range(1851, 1901, 10):
        windows.append((start, min(start + 9, 1900), 12, False))
    for start in range(1901, 1961, 5):
        windows.append((start, min(start + 4, 1960), 12, False))
    for start in range(1961, 2027, 15):
        windows.append((start, min(start + 14, 2026), 12, False))

    # 4. Living notable figures (1930..2010, sl>=28, extending to 2026 CE)
    for start in range(1930, 1950, 5):
        windows.append((start, min(start + 4, 1949), 28, True))
    for start in range(1950, 2006, 2):
        windows.append((start, min(start + 1, 2005), 28, True))
    windows.append((2006, 2015, 28, True))

    return windows


def load_existing_people() -> list[dict[str, Any]]:
    """Seed from existing people.compact.json or people.json so no prior figures are lost."""
    out: list[dict[str, Any]] = []
    if PEOPLE_COMPACT_JSON.exists():
        d = json.loads(PEOPLE_COMPACT_JSON.read_text("utf-8"))
        names = d.get("names", [])
        qids = d.get("qids", [])
        births = d.get("births", [])
        spans = d.get("spans", [])
        sls = d.get("sitelinks", [])
        ongs = d.get("ongoing") or [0] * len(names)
        for i in range(len(names)):
            q_raw = qids[i]
            qid = f"Q{q_raw}" if isinstance(q_raw, int) else str(q_raw)
            b = births[i]
            out.append({
                "id": hashlib.sha256(f"{qid}-{b}".encode()).hexdigest()[:12],
                "name": names[i],
                "qid": qid,
                "birth": b,
                "death": b + spans[i],
                "ongoing": bool(ongs[i]),
                "sitelinks": sls[i] if i < len(sls) else 25,
                "sourceUrl": f"https://www.wikidata.org/wiki/{qid}",
            })
        return out

    if PEOPLE_JSON.exists():
        d = json.loads(PEOPLE_JSON.read_text("utf-8"))
        for p in d.get("people", []):
            out.append({
                "id": p.get("id") or hashlib.sha256(f"{p['qid']}-{p['birth']}".encode()).hexdigest()[:12],
                "name": p["name"],
                "qid": p["qid"],
                "birth": p["birth"],
                "death": p["death"],
                "ongoing": bool(p.get("ongoing", False)),
                "sitelinks": p.get("sitelinks", 25),
                "sourceUrl": p.get("sourceUrl") or f"https://www.wikidata.org/wiki/{p['qid']}",
            })
    return out


def write_compact_people(people: list[dict[str, Any]]) -> None:
    """Write columnar `data/people.compact.json` (v1 schema + optional ongoing bits)."""
    names: list[str] = []
    qids: list[int | str] = []
    births: list[int] = []
    spans: list[int] = []
    sitelinks: list[int] = []
    ongoing: list[int] = []
    hashes: list[int] = []

    for p in people:
        names.append(p["name"])
        q = p.get("qid", "")
        qids.append(int(q[1:]) if q.startswith("Q") and q[1:].isdigit() else q)
        b = int(p["birth"])
        d = int(p["death"])
        births.append(b)
        spans.append(d - b)
        sitelinks.append(int(p.get("sitelinks", 12)))
        ongoing.append(1 if p.get("ongoing") else 0)
        hashes.append(_djb2_hash(p.get("id") or p["name"]) & 0xFFFFF)

    payload = {
        "v": 1,
        "retrieved": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "count": len(names),
        "names": names,
        "qids": qids,
        "births": births,
        "spans": spans,
        "sitelinks": sitelinks,
        "ongoing": ongoing,
        "hashes": hashes,
    }
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    PEOPLE_COMPACT_JSON.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )


def main() -> None:
    print("=== History Helix — Expanded People Pipeline ===\n", flush=True)
    windows = build_era_windows()
    if "--dry-run" in sys.argv:
        windows = windows[:2]

    print(f"Scheduled {len(windows)} adaptive Wikidata windows (deceased + living)...", flush=True)
    by_qid: dict[str, dict[str, Any]] = {}

    # Seed from existing people so we never lose a previously included biography
    for p in load_existing_people():
        by_qid[p["qid"]] = p
    print(f"Seeded {len(by_qid)} existing people.", flush=True)

    def _run_window(win: tuple[int, int, int, bool]) -> tuple[tuple[int, int, int, bool], list[dict[str, Any]]]:
        a, b, sl, living = win
        rows = fetch_chunk(a, b, sitelink_min=sl, living=living)
        time.sleep(CHUNK_DELAY)
        return win, rows

    completed = 0
    # 2 polite concurrent workers keep WDQS happy while finishing in ~60-90s
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(_run_window, w) for w in windows]
        for fut in as_completed(futures):
            win, rows = fut.result()
            completed += 1
            living = win[3]
            norm_fn = normalize_living_person if living else normalize_person
            added_here = 0
            for r in rows:
                p = norm_fn(r)
                if p is None:
                    continue
                if p["birth"] < HELIX_YEAR_MIN or p["birth"] > HELIX_YEAR_MAX:
                    continue
                if p["death"] < HELIX_YEAR_MIN or p["death"] > HELIX_YEAR_MAX:
                    continue
                span = (p["death"] - p["birth"] - 1) if (p["birth"] < 0 < p["death"]) else (p["death"] - p["birth"])
                if span > 125:
                    continue
                qid = p["qid"]
                prev = by_qid.get(qid)
                if prev is None:
                    by_qid[qid] = p
                    added_here += 1
                else:
                    # Prefer deceased record over living if both appear; keep highest sitelinks
                    if prev.get("ongoing") and not p.get("ongoing"):
                        by_qid[qid] = p
                    elif p["sitelinks"] > prev["sitelinks"] and prev.get("ongoing") == p.get("ongoing"):
                        by_qid[qid] = p
            if completed % 10 == 0 or completed == len(windows):
                print(
                    f"  [{completed}/{len(windows)}] unique people so far: {len(by_qid):,} "
                    f"(last window {'living ' if living else ''}{win[0]}..{win[1]}: +{added_here})",
                    flush=True,
                )

    people = list(by_qid.values())
    people.sort(key=lambda p: (p["birth"], -p["sitelinks"], p["name"]))

    write_compact_people(people)
    size_mb = PEOPLE_COMPACT_JSON.stat().st_size / (1024 * 1024)
    living_cnt = sum(1 for p in people if p.get("ongoing"))
    deceased_cnt = len(people) - living_cnt

    print(f"\nWrote {len(people):,} people ({deceased_cnt:,} historical + {living_cnt:,} living) to {PEOPLE_COMPACT_JSON} ({size_mb:.2f} MB)", flush=True)

    # Era breakdown
    buckets = [
        ("2000 BCE – 1 CE",   -2000, 1),
        ("1 CE – 1000 CE",    1, 1000),
        ("1001 – 1500 CE",    1001, 1500),
        ("1501 – 1800 CE",    1501, 1800),
        ("1801 – 1900 CE",    1801, 1900),
        ("1901 – 1950 CE",    1901, 1950),
        ("1951 – 2026 CE",    1951, 2026),
    ]
    for label, lo, hi in buckets:
        cnt = sum(1 for p in people if lo <= p["birth"] <= hi)
        print(f"  {label:18s}: {cnt:,}", flush=True)


if __name__ == "__main__":
    main()
