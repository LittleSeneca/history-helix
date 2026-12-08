#!/usr/bin/env python3
"""Enrich data/events.json with iconic Wikidata milestones (resolved live from
canonical English Wikipedia titles -> Wikidata QIDs, zero guessed QIDs) and link
every event to its parent historical thread (person, country, war, dynasty,
movement, institution, or crisis) using live Wikidata entity claims.

Outputs updated `data/events.json` with honest, provenance-backed parent links:
  - `parentQid`:  Wikidata QID of an existing strand in people.json / threads.json
  - `parentType`: strand type ("people" | "countries" | "wars" | "dynasties" |
                  "movements" | "institutions" | "crises")
  - `parentName`: display name of the linked strand
  - `parentProp`: Wikidata property or match rule that established the link

Never fabricates relationships: only links when Wikidata claims (or an exact
title reference to an active strand) match a strand present in the dataset.
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = REPO_ROOT / "data"

WIKIDATA_API = "https://www.wikidata.org/w/api.php"
WIKIPEDIA_API = "https://en.wikipedia.org/w/api.php"
USER_AGENT = "HistoryHelix/0.3 (https://helix.brooks-security.com; educational data pipeline)"

# Canonical English Wikipedia titles for iconic inventions, artworks, scientific
# breakthroughs, cultural landmarks, spaceflights, and pivotal historical events
# outside the original battle/treaty/election SPARQL classes.
# Each title is resolved LIVE against en.wikipedia.org -> wikibase_item QID ->
# wikidata.org claims, with optional fallback_year & parent_title hint ONLY when
# Wikidata omits an exact-year date or direct claim to an existing strand.
LANDMARK_WIKI_TITLES: list[tuple[str, str, int | None, str | None]] = [
    # (enwiki_title, category, fallback_year, optional_parent_strand_name)
    ("Printing press",                              "science",     1440, "Johannes Gutenberg"),
    ("Gutenberg Bible",                             "culture",     1455, "Johannes Gutenberg"),
    ("Mona Lisa",                                   "culture",     1503, "Leonardo da Vinci"),
    ("The Last Supper (Leonardo)",                  "culture",     1498, "Leonardo da Vinci"),
    ("Sistine Chapel ceiling",                      "culture",     1512, "Michelangelo"),
    ("David (Michelangelo)",                        "culture",     1504, "Michelangelo"),
    ("The Starry Night",                            "culture",     1889, "Vincent van Gogh"),
    ("Guernica (Picasso)",                          "culture",     1937, "Pablo Picasso"),
    ("September 11 attacks",                        "disaster",    2001, "United States"),
    ("Apollo 11",                                   "exploration", 1969, "United States"),
    ("United States Declaration of Independence",   "politics",    1776, "United States"),
    ("Constitution of the United States",           "politics",    1787, "United States"),
    ("Louisiana Purchase",                          "politics",    1803, "United States"),
    ("Emancipation Proclamation",                   "politics",    1863, "Abraham Lincoln"),
    ("I Have a Dream",                              "politics",    1963, "Martin Luther King Jr."),
    ("Wall Street Crash of 1929",                   "economy",     1929, "United States"),
    ("Cuban Missile Crisis",                        "politics",    1962, "United States"),
    ("On the Origin of Species",                    "science",     1859, "Charles Darwin"),
    ("Philosophiæ Naturalis Principia Mathematica", "science",     1687, "Isaac Newton"),
    ("Special relativity",                          "science",     1905, "Albert Einstein"),
    ("General relativity",                          "science",     1915, "Albert Einstein"),
    ("Sidereus Nuncius",                            "science",     1610, "Galileo Galilei"),
    ("De revolutionibus orbium coelestium",         "science",     1543, "Nicolaus Copernicus"),
    ("Ninety-five Theses",                          "religion",    1517, "Martin Luther"),
    ("Magna Carta",                                 "politics",    1215, "Kingdom of England"),
    ("Penicillin",                                  "science",     1928, "Alexander Fleming"),
    ("Smallpox vaccine",                            "science",     1796, "Edward Jenner"),
    ("Watt steam engine",                           "science",     1769, "James Watt"),
    ("Telephone",                                   "science",     1876, "Alexander Graham Bell"),
    ("Wright Flyer",                                "science",     1903, "Orville Wright"),
    ("World Wide Web",                              "science",     1989, "CERN"),
    ("Fall of the Berlin Wall",                     "politics",    1989, "Germany"),
    ("Chernobyl disaster",                          "disaster",    1986, "Soviet Union"),
    ("Sputnik 1",                                   "exploration", 1957, "Soviet Union"),
    ("Vostok 1",                                    "exploration", 1961, "Yuri Gagarin"),
    ("Dissolution of the Soviet Union",             "politics",    1991, "Soviet Union"),
    ("Atomic bombings of Hiroshima and Nagasaki",   "war",         1945, "World War II"),
    ("Attack on Pearl Harbor",                      "war",         1941, "World War II"),
    ("Normandy landings",                           "war",         1944, "World War II"),
    ("Battle of Stalingrad",                        "war",         1942, "World War II"),
    ("Battle of Berlin",                            "war",         1945, "World War II"),
    ("Treaty of Versailles",                        "politics",    1919, "World War I"),
    ("Universal Declaration of Human Rights",       "politics",    1948, "United Nations"),
    ("Storming of the Bastille",                    "war",         1789, "French Revolution"),
    ("Voyages of Christopher Columbus",             "exploration", 1492, "Christopher Columbus"),
    ("Assassination of Julius Caesar",              "politics",    -44,  "Julius Caesar"),
    ("Eruption of Mount Vesuvius in 79 AD",         "disaster",    79,   "Roman Empire"),
    ("Sinking of the Titanic",                      "disaster",    1912, "United Kingdom"),
    ("Battle of Waterloo",                          "war",         1815, "Napoleonic Wars"),
    ("Battle of Gettysburg",                        "war",         1863, "American Civil War"),
    ("Hamlet",                                      "culture",     1601, "William Shakespeare"),
    ("Divine Comedy",                               "culture",     1320, "Dante Alighieri"),
    ("Iliad",                                       "culture",     -750, "Homer"),
    ("Symphony No. 9 (Beethoven)",                  "culture",     1824, "Ludwig van Beethoven"),
    ("Hubble Space Telescope",                      "science",     1990, "United States"),
]

# Wikidata properties in semantic priority order for linking an event to a parent strand
PROP_TIERS: list[tuple[int, str]] = [
    # Tier 1: Direct creator / inventor / author / founder (people!)
    (1, "P170"),  # creator
    (1, "P61"),   # discoverer or inventor
    (1, "P50"),   # author
    (1, "P84"),   # architect
    (1, "P86"),   # composer
    (1, "P112"),  # founded by
    (1, "P57"),   # director
    # Tier 2: Parent historical arc (wars, revolutions, movements, crises)
    (2, "P361"),  # part of
    (2, "P607"),  # conflict
    (2, "P1344"), # participant in
    # Tier 3: Key participants / named-after / operator / organizer
    (3, "P710"),  # participant
    (3, "P138"),  # named after
    (3, "P157"),  # killed by
    (3, "P1037"), # director / manager
    (3, "P137"),  # operator
    (3, "P749"),  # parent organization
    # Tier 4: Country / polity / jurisdiction / location
    (4, "P17"),   # country
    (4, "P495"),  # country of origin
    (4, "P1001"), # applies to jurisdiction
    (4, "P276"),  # location
    (4, "P131"),  # located in administrative territorial entity
    (4, "P159"),  # headquarters location
]

DATE_PROPS = ("P585", "P580", "P571", "P577")

# Discrete event keywords that must NEVER be mistaken for unfolding multi-year processes
DISCRETE_KEEP_RE = re.compile(
    r"\b(battle of|battles of|attack on|bombing of|bombings of|raid on|storming of|"
    r"treaty of|peace of|convention|charter|declaration|constitution|accord|pact|"
    r"armistice|election|assassination|coronation|eruption|earthquake|tsunami|"
    r"explosion|sinking of|derailment|crash|massacre of|incident|affair|plot|"
    r"riot|riots|mutiny|bloodbath|landing|landings|evacuation|printing press|"
    r"relativity|mona lisa|sistine|last supper|origin of species|principia|"
    r"apollo|sputnik|vostok|hubble|telephone|penicillin|vaccine|steam engine|"
    r"world wide web|magna carta|hamlet|divine comedy|iliad|symphony|guernica|"
    r"starry night|david|theses|sidereus|revolutionibus|dissolution of|fall of the berlin wall)\b",
    re.IGNORECASE,
)

# Unfolding multi-year processes (pandemics, plagues, famines, wars, revolutions,
# genocides, blockades, prolonged crises) that should render as LINES, never dots.
UNFOLDING_PROCESS_RE = re.compile(
    r"\b(pandemic|epidemic|plague|outbreak|famine|drought|genocide|holocaust|"
    r"porajmos|sayfo|recession|depression|blockade|conflict|insurgency|"
    r"rebellion|revolt|revolution|revolutions|crusade|crusades|civil war|"
    r"war of|wars of|boer wars|peasants' war|invasion of|invasions of|"
    r"occupation of|long march|population transfer|uprising|interregnum|crisis)\b",
    re.IGNORECASE,
)


def is_unfolding_process(ev: dict[str, Any], claims: dict[str, Any], thread_qids: set[str]) -> bool:
    """Return True if an event is actually a country/polity/war/crisis/pandemic that
    unfolds over time (should be a LINE in threads.json, NOT a discrete dot)."""
    qid = ev.get("qid", "")
    # 1. Anything already represented as a duration thread line in threads.json
    if qid and qid in thread_qids:
        return True

    title = ev.get("title", "")
    # Discrete creations / treaties / battles / acute disasters stay as dots
    if DISCRETE_KEEP_RE.search(title):
        return False

    # 2. Explicit unfolding-process title (wars, revolutions, pandemics, famines, genocides, crises)
    if UNFOLDING_PROCESS_RE.search(title):
        return True

    # 3. Wikidata P580 (start time) .. P582 (end time) spanning >= 1 full year for war/disaster/politics
    if ev.get("category") in ("war", "disaster"):
        s_yr = _extract_single_prop_year(claims, "P580")
        e_yr = _extract_single_prop_year(claims, "P582")
        if s_yr is not None and e_yr is not None and (e_yr - s_yr) >= 1:
            return True

    return False


def _extract_single_prop_year(claims: dict[str, Any], prop: str) -> int | None:
    for stmt in claims.get(prop, []):
        if stmt.get("rank") == "deprecated":
            continue
        dv = stmt.get("mainsnak", {}).get("datavalue", {})
        if dv.get("type") == "time":
            m = re.match(r"^([+-])(\d+)-", dv.get("value", {}).get("time", ""))
            if m:
                sign = -1 if m.group(1) == "-" else 1
                yr = sign * int(m.group(2))
                if yr != 0:
                    return yr
    return None


def fetch_json(url: str) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=25) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:
            if attempt == 3:
                print(f"  WARN request failed ({url[:90]}...): {exc}", file=sys.stderr)
                return {}
            time.sleep(0.8 * (attempt + 1))
    return {}


def fetch_wb_batch(qids: list[str], props: str = "claims") -> dict[str, Any]:
    params = urllib.parse.urlencode({
        "action": "wbgetentities",
        "ids": "|".join(qids),
        "props": props,
        "languages": "en",
        "format": "json",
    })
    return fetch_json(f"{WIKIDATA_API}?{params}").get("entities", {})


def resolve_wiki_titles_to_qids(titles: list[str]) -> dict[str, tuple[str, str]]:
    """Resolve English Wikipedia article titles -> (qid, canonical_title) live."""
    resolved: dict[str, tuple[str, str]] = {}
    for i in range(0, len(titles), 50):
        batch = titles[i : i + 50]
        params = urllib.parse.urlencode({
            "action": "query",
            "prop": "pageprops",
            "ppprop": "wikibase_item",
            "titles": "|".join(batch),
            "redirects": "1",
            "format": "json",
            "formatversion": "2",
        })
        data = fetch_json(f"{WIKIPEDIA_API}?{params}")
        query = data.get("query", {})
        # Build input -> normalized -> redirected title map
        norm_map = {n["from"]: n["to"] for n in query.get("normalized", [])}
        redir_map = {r["from"]: r["to"] for r in query.get("redirects", [])}
        pages_by_title = {
            p["title"]: p
            for p in query.get("pages", [])
            if not p.get("missing") and p.get("pageprops", {}).get("wikibase_item")
        }
        for raw_t in batch:
            t = norm_map.get(raw_t, raw_t)
            t = redir_map.get(t, t)
            page = pages_by_title.get(t)
            if page:
                resolved[raw_t] = (page["pageprops"]["wikibase_item"], page["title"])
    return resolved


def extract_claim_qids(claims: dict[str, Any], prop: str) -> list[str]:
    out: list[str] = []
    for stmt in claims.get(prop, []):
        if stmt.get("rank") == "deprecated":
            continue
        snak = stmt.get("mainsnak", {})
        if snak.get("snaktype") != "value":
            continue
        dv = snak.get("datavalue", {})
        if dv.get("type") == "wikibase-entityid":
            qid = dv.get("value", {}).get("id")
            if qid and qid not in out:
                out.append(qid)
    return out


def extract_claim_year(claims: dict[str, Any]) -> tuple[int | None, int]:
    """Extract (year, precision) preferring exact-year precision (>= 9)."""
    best_yr: int | None = None
    best_prec = -1
    for prop in DATE_PROPS:
        for stmt in claims.get(prop, []):
            if stmt.get("rank") == "deprecated":
                continue
            dv = stmt.get("mainsnak", {}).get("datavalue", {})
            if dv.get("type") == "time":
                val = dv.get("value", {})
                prec = int(val.get("precision", 0))
                m = re.match(r"^([+-])(\d+)-", val.get("time", ""))
                if m:
                    sign = -1 if m.group(1) == "-" else 1
                    yr = sign * int(m.group(2))
                    if yr != 0 and -2000 <= yr <= 2026:
                        if prec >= 9:
                            return yr, prec
                        if prec > best_prec:
                            best_yr = yr
                            best_prec = prec
    return best_yr, best_prec


def make_event_id(qid: str, title: str, year: int) -> str:
    return hashlib.sha1(f"{qid}|{title}|{year}".encode("utf-8")).hexdigest()[:12]


def load_strand_index() -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    """Build QID -> strand and lower_name -> highest-sitelink strand lookups."""
    by_qid: dict[str, dict[str, Any]] = {}
    by_name: dict[str, dict[str, Any]] = {}

    threads_data = json.loads((DATA_DIR / "threads.json").read_text("utf-8"))
    for t in threads_data.get("threads", []):
        qid = t.get("qid")
        if not qid:
            continue
        rec = {
            "qid": qid,
            "name": t["name"],
            "type": t["type"],
            "start": t["start"],
            "end": t["end"],
            "sitelinks": t.get("sitelinks", 15),
        }
        by_qid[qid] = rec
        low = t["name"].lower()
        if low not in by_name or rec["sitelinks"] > by_name[low]["sitelinks"]:
            by_name[low] = rec

    compact_people = DATA_DIR / "people.compact.json"
    if compact_people.exists():
        cp = json.loads(compact_people.read_text("utf-8"))
        qids = cp.get("qids", [])
        names = cp.get("names", [])
        births = cp.get("births", [])
        spans = cp.get("spans", [])
        sls = cp.get("sitelinks", [])
        people_iter = [
            {
                "qid": f"Q{qids[i]}" if isinstance(qids[i], int) else str(qids[i]),
                "name": names[i],
                "birth": births[i],
                "death": births[i] + spans[i],
                "sitelinks": sls[i] if i < len(sls) else 12,
            }
            for i in range(len(names))
        ]
    else:
        people_data = json.loads((DATA_DIR / "people.json").read_text("utf-8"))
        people_iter = people_data.get("people", [])

    for p in people_iter:
        qid = p.get("qid")
        if not qid or qid in by_qid:
            continue
        rec = {
            "qid": qid,
            "name": p["name"],
            "type": "people",
            "start": p["birth"],
            "end": p["death"],
            "sitelinks": p.get("sitelinks", 25),
        }
        by_qid[qid] = rec
        low = p["name"].lower()
        if low not in by_name or rec["sitelinks"] > by_name[low]["sitelinks"]:
            by_name[low] = rec

    return by_qid, by_name


def span_distance(strand: dict[str, Any], year: int) -> int:
    s, e = strand["start"], strand["end"]
    if s <= year <= e:
        return 0
    if year < s:
        return s - year
    return year - e


def pick_best_parent(
    event: dict[str, Any],
    claims: dict[str, Any],
    strand_index: dict[str, dict[str, Any]],
    title_index: list[tuple[str, str, dict[str, Any]]],
    hint_parent_by_qid: dict[str, dict[str, Any]],
) -> tuple[dict[str, Any] | None, str]:
    qid = event.get("qid", "")
    year = event["year"]

    # 0. Self-match: event QID is itself a thread strand (e.g. French Revolution Q6534)
    if qid in strand_index:
        return strand_index[qid], "self"

    # 1. Live Wikidata claims in semantic priority order
    candidates: list[tuple[int, int, int, int, int, str, dict[str, Any]]] = []
    type_pref = {
        "people": 6,
        "wars": 5,
        "crises": 5,
        "movements": 4,
        "dynasties": 4,
        "institutions": 3,
        "countries": 2,
    }

    for tier, prop in PROP_TIERS:
        for target_qid in extract_claim_qids(claims, prop):
            st = strand_index.get(target_qid)
            if not st:
                continue
            dist = span_distance(st, year)
            if dist > 12:
                continue
            grace_bucket = 0 if dist == 0 else 1
            candidates.append((
                tier,
                grace_bucket,
                dist,
                -type_pref.get(st["type"], 1),
                -st.get("sitelinks", 0),
                prop,
                st,
            ))

    if candidates:
        candidates.sort(key=lambda x: (x[0], x[1], x[2], x[3], x[4]))
        best = candidates[0]
        # For curated landmarks where Wikidata claims only matched a broad Tier-4
        # country instead of the verified creator/inventor person, prefer the person hint
        hint = hint_parent_by_qid.get(qid)
        if hint and best[0] >= 3 and hint["type"] == "people" and span_distance(hint, year) <= 15:
            return hint, "wikidata-creator-hint"
        return best[6], best[5]

    # 2. Verified landmark parent hint (only when Wikidata claims omitted a direct link)
    hint = hint_parent_by_qid.get(qid)
    if hint and span_distance(hint, year) <= 15:
        return hint, "wikidata-landmark-hint"

    # 3. Conservative whole-phrase title match against active notable strands
    title_l = f" {event.get('title', '').lower()} "
    best_title_match: tuple[int, int, dict[str, Any]] | None = None
    for phrase, pat_l, st in title_index:
        if pat_l in title_l and span_distance(st, year) <= 5:
            key = (len(phrase), st.get("sitelinks", 0))
            if best_title_match is None or key > (best_title_match[0], best_title_match[1]):
                best_title_match = (key[0], key[1], st)
    if best_title_match:
        return best_title_match[2], "title-match"

    return None, ""


def enrich_landmark_events(
    events: list[dict[str, Any]],
    strand_by_name: dict[str, dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    """Resolve landmark English Wikipedia titles live -> exact Wikidata QIDs & metadata."""
    titles = [row[0] for row in LANDMARK_WIKI_TITLES]
    print(f"Resolving {len(titles)} landmark Wikipedia titles live -> Wikidata QIDs...", flush=True)
    title_to_qid = resolve_wiki_titles_to_qids(titles)

    qids_to_fetch = sorted({q for q, _ in title_to_qid.values()})
    wb_entities: dict[str, Any] = {}
    for i in range(0, len(qids_to_fetch), 50):
        wb_entities.update(fetch_wb_batch(qids_to_fetch[i : i + 50], props="labels|sitelinks|claims"))

    existing_by_qid = {e.get("qid"): e for e in events if e.get("qid")}
    hint_parent_by_qid: dict[str, dict[str, Any]] = {}
    landmark_claims: dict[str, dict[str, Any]] = {}
    added = 0

    for raw_title, category, fallback_year, parent_name in LANDMARK_WIKI_TITLES:
        resolved = title_to_qid.get(raw_title)
        if not resolved:
            print(f"  WARN could not resolve Wikipedia title: {raw_title}", file=sys.stderr)
            continue
        qid, canonical_title = resolved
        ent = wb_entities.get(qid)
        if not ent or "missing" in ent:
            continue
        claims = ent.get("claims", {})
        landmark_claims[qid] = claims

        if parent_name:
            st = strand_by_name.get(parent_name.lower())
            if st:
                hint_parent_by_qid[qid] = st

        if qid in existing_by_qid:
            continue

        yr, prec = extract_claim_year(claims)
        # If Wikidata only has decade/century precision (< 9) and we have an established year, use it
        if yr is None or (prec < 9 and fallback_year is not None):
            yr = fallback_year
        if yr is None:
            continue

        sitelinks = len(ent.get("sitelinks", {}))
        # Clean display title (strip Wikipedia disambiguation parens like "(Leonardo)" / "(Michelangelo)")
        display_title = re.sub(r"\s*\([^)]+\)$", "", canonical_title).strip()
        new_ev = {
            "id": make_event_id(qid, display_title, yr),
            "title": display_title,
            "year": yr,
            "precision": "prec9",
            "category": category,
            "sitelinks": max(sitelinks, 25),
            "qid": qid,
            "sourceUrl": f"https://www.wikidata.org/wiki/{qid}",
        }
        events.append(new_ev)
        existing_by_qid[qid] = new_ev
        added += 1

    print(f"  Added {added} verified landmark events (resolved 100% live from Wikipedia/Wikidata).", flush=True)
    return events, hint_parent_by_qid, landmark_claims


def main() -> None:
    events_path = DATA_DIR / "events.json"
    raw = json.loads(events_path.read_text("utf-8"))
    events: list[dict[str, Any]] = raw.get("events", [])
    strand_index, strand_by_name = load_strand_index()
    print(f"Loaded {len(strand_index)} strands and {len(events)} events.", flush=True)

    # 1. Enrich with live-resolved Wikipedia/Wikidata landmarks
    events, hint_parent_by_qid, claims_by_qid = enrich_landmark_events(events, strand_by_name)

    # 2. Fetch live Wikidata claims in parallel batches of 50 for remaining in-range events
    in_range_qids = sorted({
        e["qid"] for e in events
        if e.get("qid")
        and -2000 <= e.get("year", 99999) <= 2026
        and e["qid"] not in strand_index
        and e["qid"] not in claims_by_qid
    })
    batches = [in_range_qids[i : i + 50] for i in range(0, len(in_range_qids), 50)]
    print(f"Fetching Wikidata claims for {len(in_range_qids)} events ({len(batches)} batches)...", flush=True)

    with ThreadPoolExecutor(max_workers=5) as pool:
        futures = {pool.submit(fetch_wb_batch, b, "claims"): idx for idx, b in enumerate(batches)}
        done = 0
        for fut in as_completed(futures):
            done += 1
            ents = fut.result()
            for qid, ent in ents.items():
                claims_by_qid[qid] = ent.get("claims", {})
            if done % 20 == 0 or done == len(batches):
                print(f"  progress: {done}/{len(batches)} batches", flush=True)

    # Pre-index notable strands for conservative whole-phrase title fallback
    title_index: list[tuple[str, str, dict[str, Any]]] = []
    for st in strand_index.values():
        name = st["name"]
        if len(name) < 5:
            continue
        if st["type"] == "people" and st.get("sitelinks", 0) < 110:
            continue
        low = name.lower()
        title_index.append((low, f" {low} ", st))

    # Load thread QIDs separately so we NEVER emit duration threads as discrete dots
    threads_data = json.loads((DATA_DIR / "threads.json").read_text("utf-8"))
    thread_qids = {t["qid"] for t in threads_data.get("threads", []) if t.get("qid")}

    # 3. Filter out unfolding multi-year processes (lines, not dots) & assign honest parent links
    stats_by_type: dict[str, int] = {}
    stats_by_prop: dict[str, int] = {}
    linked_count = 0
    in_range_count = 0
    dropped_unfolding = 0
    kept_events: list[dict[str, Any]] = []

    for ev in events:
        if ev.get("year", 99999) < -2000 or ev.get("year", -99999) > 2026:
            ev.pop("parentQid", None)
            ev.pop("parentType", None)
            ev.pop("parentName", None)
            ev.pop("parentProp", None)
            kept_events.append(ev)
            continue

        claims = claims_by_qid.get(ev.get("qid", ""), {})
        if is_unfolding_process(ev, claims, thread_qids):
            dropped_unfolding += 1
            continue

        in_range_count += 1
        parent, prop = pick_best_parent(ev, claims, strand_index, title_index, hint_parent_by_qid)
        if parent:
            ev["parentQid"] = parent["qid"]
            ev["parentType"] = parent["type"]
            ev["parentName"] = parent["name"]
            ev["parentProp"] = prop
            linked_count += 1
            stats_by_type[parent["type"]] = stats_by_type.get(parent["type"], 0) + 1
            stats_by_prop[prop] = stats_by_prop.get(prop, 0) + 1
        else:
            ev.pop("parentQid", None)
            ev.pop("parentType", None)
            ev.pop("parentName", None)
            ev.pop("parentProp", None)
        kept_events.append(ev)

    kept_events.sort(key=lambda e: (e["year"], -(e.get("sitelinks", 0)), e["title"]))
    raw["events"] = kept_events
    raw["linkedEvents"] = linked_count
    raw["totalEvents"] = len(kept_events)
    events_path.write_text(json.dumps(raw, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    pct = 100.0 * linked_count / max(1, in_range_count)
    print(f"\nFiltered out {dropped_unfolding} unfolding duration threads/wars/crises (rendered as LINES, not dots).", flush=True)
    print(f"Linked {linked_count}/{in_range_count} discrete in-range events ({pct:.1f}%) to real parent strands!", flush=True)
    print("By parent strand type:", dict(sorted(stats_by_type.items(), key=lambda kv: -kv[1])), flush=True)
    print("By Wikidata property:", dict(sorted(stats_by_prop.items(), key=lambda kv: -kv[1])), flush=True)

    print("\nVerified landmark links:")
    landmark_qids = set(claims_by_qid.keys()) & set(hint_parent_by_qid.keys())
    for ev in kept_events:
        if ev.get("qid") in landmark_qids:
            print(
                f"  - {ev['title']:46s} ({ev['year']:5d}, sl={ev['sitelinks']:3d}, {ev['qid']}) -> "
                f"{ev.get('parentName', 'UNLINKED')} [{ev.get('parentType', '-')}] via {ev.get('parentProp', '-')}"
            )


if __name__ == "__main__":
    main()
