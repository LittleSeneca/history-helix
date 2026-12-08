#!/usr/bin/env python3
"""
History Helix — Expanded Wikidata Universal Threads Pipeline + Sub-Category Classifier
======================================================================================
Mines expanded duration-based historical entities across all 6 non-people thread
categories (countries/empires, wars/conflicts, dynasties/civilizations,
movements/religions, institutions/alliances, pandemics/crises) from Wikidata Query
Service and classifies every thread into authentic sub-category bitmasks (`subcats`)
from live Wikidata P31 classes + labels.

Writes `data/threads.json` (which `vite.config.js` compiles into compact columnar
`threads.compact.json` including `subcats`).

Usage:
    python3 pipeline/fetch_threads.py
    python3 pipeline/fetch_threads.py --no-cache
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
PIPELINE_DIR = ROOT / "pipeline"
CACHE_DIR = PIPELINE_DIR / ".cache" / "threads_v2"
DATA_DIR = ROOT / "data"
THREADS_JSON = DATA_DIR / "threads.json"
THREAD_CLASSES_JSON = PIPELINE_DIR / "thread_classes.json"

sys.path.insert(0, str(PIPELINE_DIR))
from fetch_events import normalize_date  # noqa: E402

WDQS_ENDPOINT = "https://query.wikidata.org/sparql"
USER_AGENT = (
    "HistoryHelix/0.6 (https://helix.brooks-security.com; "
    "https://github.com/LittleSeneca/history-helix) Wikidata universal threads pipeline"
)
YEAR_MIN = -2000
YEAR_MAX = 2026
QUERY_DELAY = 0.6
FETCH_TIMEOUT = 120
QID_RE = re.compile(r"^Q\d+$")

# ── Per-thread-type sub-category taxonomy (matches src/config.js bit positions) ──

SUBCAT_IDS: dict[str, list[str]] = {
    "countries":    ["empires", "kingdoms", "republics", "sovereign", "ancient", "other"],
    "wars":         ["global", "civil", "revolutions", "religious", "campaigns", "other"],
    "dynasties":    ["civilizations", "royal", "houses", "caliphates", "cultures", "other"],
    "movements":    ["religions", "art", "philosophy", "political", "social", "other"],
    "institutions": ["international", "alliances", "universities", "orders", "companies", "other"],
    "crises":       ["pandemics", "famines", "economic", "humanitarian", "environmental", "other"],
}

SUBCAT_BITS: dict[str, dict[str, int]] = {
    tid: {sid: (1 << idx) for idx, sid in enumerate(sids)}
    for tid, sids in SUBCAT_IDS.items()
}

# Verified P31 class QIDs -> sub-category bits per thread type
CLASS_QID_TO_SUBCAT: dict[str, dict[str, str]] = {
    "countries": {
        "Q48349":   "empires",    # empire
        "Q1790360": "empires",    # colonial empire
        "Q331644":  "empires",    # khanate
        "Q417175":  "kingdoms",   # kingdom
        "Q208500":  "kingdoms",   # principality
        "Q154547":  "kingdoms",   # duchy
        "Q165116":  "kingdoms",   # grand duchy
        "Q7270":    "republics",  # republic
        "Q133442":  "republics",  # city-state
        "Q170156":  "republics",  # confederation
        "Q57318":   "republics",  # free imperial city
        "Q3624078": "sovereign",  # sovereign state
        "Q6256":    "sovereign",  # country
        "Q133156":  "other",      # colony
    },
    "wars": {
        "Q103495":    "global",      # world war
        "Q104212151": "global",      # series of wars
        "Q198":       "global",      # war
        "Q8465":      "civil",       # civil war
        "Q1348385":   "civil",       # war of succession
        "Q10931":     "revolutions", # revolution
        "Q124734":    "revolutions", # rebellion
        "Q21994376":  "revolutions", # war of independence
        "Q1827102":   "religious",   # religious war
        "Q12546":     "religious",   # Crusades
        "Q831663":    "campaigns",   # military campaign
        "Q467011":    "campaigns",   # invasion
        "Q2001676":   "campaigns",   # offensive
        "Q645883":    "campaigns",   # military operation
        "Q188055":    "campaigns",   # siege
        "Q2659056":   "campaigns",   # colonial war
    },
    "dynasties": {
        "Q8432":     "civilizations", # civilization
        "Q28171280": "civilizations", # ancient civilization
        "Q164950":   "royal",         # dynasty
        "Q12857432": "royal",         # Chinese dynasty
        "Q2006518":  "houses",        # royal family
        "Q13417114": "houses",        # noble family
        "Q131401":   "caliphates",    # caliphate
        "Q465299":   "cultures",      # archaeological culture
    },
    "movements": {
        "Q9174":     "religions",  # religion
        "Q6957341":  "religions",  # major religious group
        "Q13414953": "religions",  # religious denomination
        "Q477544":   "religions",  # new religious movement
        "Q1826286":  "religions",  # religious movement
        "Q968159":   "art",        # art movement
        "Q3326717":  "art",        # literary movement
        "Q32880":    "art",        # architectural style
        "Q188451":   "art",        # music genre
        "Q1387659":  "philosophy", # school of thought
        "Q2915955":  "philosophy", # philosophical movement
        "Q12765852": "philosophy", # philosophical schools and traditions
        "Q2738074":  "political",  # political movement
        "Q7257":     "political",  # ideology
        "Q49773":    "social",     # social movement
        "Q2198855":  "social",     # cultural movement
        "Q11514315": "social",     # historical period
    },
    "institutions": {
        "Q484652":  "international", # international organization
        "Q245065":  "international", # intergovernmental organization
        "Q35749":   "international", # parliament
        "Q190752":  "international", # supreme court
        "Q66344":   "international", # central bank
        "Q1127126": "alliances",     # military alliance
        "Q878249":  "alliances",     # alliance
        "Q3918":    "universities",  # university
        "Q31855":   "universities",  # research institute
        "Q414147":  "universities",  # academy of sciences
        "Q955824":  "universities",  # learned society
        "Q162633":  "universities",  # academy
        "Q33506":   "universities",  # museum
        "Q7075":    "universities",  # library
        "Q2061186": "orders",        # religious order
        "Q474717":  "orders",        # religious military order
        "Q2003221": "orders",        # order of chivalry
        "Q4830453": "companies",     # business
        "Q6881511": "companies",     # enterprise
        "Q22687":   "companies",     # bank
        "Q11691":   "companies",     # stock exchange
    },
    "crises": {
        "Q12184":   "pandemics",     # pandemic
        "Q44512":   "pandemics",     # epidemic
        "Q3241045": "pandemics",     # disease outbreak
        "Q168247":  "famines",       # famine
        "Q43059":   "famines",       # drought
        "Q114380":  "economic",      # financial crisis
        "Q290178":  "economic",      # economic crisis
        "Q176494":  "economic",      # recession
        "Q1814941": "economic",      # economic depression
        "Q1020018": "economic",      # stock market crash
        "Q41397":   "humanitarian",  # genocide
        "Q154278":  "humanitarian",  # ethnic cleansing
        "Q617059":  "humanitarian",  # humanitarian crisis
        "Q1397926": "humanitarian",  # refugee crisis
        "Q851824":  "humanitarian",  # persecution
        "Q1162172": "environmental", # volcanic winter
        "Q8065":    "environmental", # natural disaster (multi-year)
        "Q168983":  "environmental", # conflagration
        "Q215864":  "environmental", # heat wave
    },
}

# Clean name/label regex refinements per thread type
LABEL_PATTERNS: dict[str, list[tuple[str, re.Pattern[str]]]] = {
    "countries": [
        ("empires", re.compile(r"\b(empire|imperium|khanate|khaganate|colonial|caliphate|reich)\b", re.I)),
        ("kingdoms", re.compile(r"\b(kingdom|duchy|grand duchy|principality|sultanate|emirate|tsardom|archduchy|electorate|margraviate|county of|landgraviate|realm of|crown of)\b", re.I)),
        ("republics", re.compile(r"\b(republic|commonwealth|city-state|confederation|federation|commune|free city|free imperial city|league of|union of)\b", re.I)),
    ],
    "wars": [
        ("global", re.compile(r"\b(world war|cold war|napoleonic wars|seven years' war|hundred years' war|peloponnesian war|punic wars|coalition)\b", re.I)),
        ("civil", re.compile(r"\b(civil war|war of.*succession|wars of the roses|barons' war|fronde|sengoku|warring states)\b", re.I)),
        ("revolutions", re.compile(r"\b(revolution|rebellion|uprising|revolt|insurrection|war of independence|independence war|intifada|mutiny|risings?|coup)\b", re.I)),
        ("religious", re.compile(r"\b(crusade|jihad|religious war|wars? of religion|hussite|thirty years' war|reconquista|schmalkaldic|albigensian|taiping)\b", re.I)),
        ("campaigns", re.compile(r"\b(campaign|invasion|expedition|offensive|conquest|front|theatre|theater|siege|operation|blockade|raid|battle of)\b", re.I)),
    ],
    "dynasties": [
        ("civilizations", re.compile(r"\b(civilization|sumer|babylon|assyria|phoenicia|minoan|mycenaean|etruscan|maya|aztec|inca|olmec|indus|ancient egypt|mesopotamia|carthage|kush|aksum)\b", re.I)),
        ("royal", re.compile(r"\b(dynasty|imperial|tang|song|ming|qing|han|zhou|shang|qin|yuan|gupta|maurya|mughal|achaemenid|sassanid|ptolemaic|seleucid|parthian|julio-claudian|flavian|tudor|stuart|plantagenet|carolingian|merovingian|capetian|romanov|ottoman)\b", re.I)),
        ("houses", re.compile(r"\b(house of|clan|family|habsburg|bourbon|medici|hohenzollern|windsor|valois|savoy|orange-nassau|braganza|wittelsbach|grimaldi|oldenburg)\b", re.I)),
        ("caliphates", re.compile(r"\b(caliphate|shogunate|sultanate|khanate|beylik|emirate|umayyad|abbasid|fatimid|rashidun|tokugawa|ashikaga|kamakura|seljuk|mamluk|ayyubid)\b", re.I)),
        ("cultures", re.compile(r"\b(culture|horizon|complex|period|age|bronze age|iron age|neolithic|chalcolithic|hallstatt|la tène|beaker|urnfield|clovis|jōmon|yayoi)\b", re.I)),
    ],
    "movements": [
        ("religions", re.compile(r"\b(religion|christian|islam|buddhis|hinduis|judais|sikh|church|sect|protestant|catholic|orthodox|taoism|daoism|confucian|zoroastrian|jain|shinto|bahá|mormon|quaker|puritan|methodist|lutheran|calvinis|anglican|baptist|sufi|shia|sunni|zen|theravada|mahayana|reformation|evangelical|pentecostal|gnostic)\b", re.I)),
        ("art", re.compile(r"\b(art|renaissance|baroque|rococo|romanticism|impressionis|modernis|postmodern|surrealis|cubis|gothic|neoclassic|literary|cinema|avant-garde|dada|bauhaus|realis|symbolis|expressionis|minimalis|fauvis|futuris|art nouveau|art deco|pre-raphaelite|manneris|classicis|architecture|style)\b", re.I)),
        ("philosophy", re.compile(r"\b(philosoph|enlightenment|humanis|stoicis|scholasticis|positivis|existentialis|empiricis|rationalis|idealis|scientific|pragmatis|transcendentalis|epicurean|cynicis|skepticis|neoplatonis|phenomenolog|structuralis|nihilis|utilitarianis|objectivis|school of)\b", re.I)),
        ("political", re.compile(r"\b(political|socialis|communis|liberalis|conservatis|fascis|anarchis|nationalis|zionis|abolition|suffrage|marxis|leninis|maoism|republicanis|democra|populis|libertarian|capitalis|imperialis|anticolonial|pan-african|pan-arab|progressivis)\b", re.I)),
        ("social", re.compile(r"\b(movement|civil rights|feminis|environmental|labor|labour|era|age|period|revival|temperance|pacifis|counterculture|hippie|lgbt|pride|anti-war|green|occupy|me too|black lives|golden age|victorian|belle époque)\b", re.I)),
    ],
    "institutions": [
        ("international", re.compile(r"\b(united nations|league of nations|european union|council|organization|organisation|treaty|court|world bank|imf|who|unesco|unicef|commission|agency|congress|parliament|assembly|senate|diet|central bank|federal reserve|interpol|wto|opec|asean|african union|commonwealth of nations)\b", re.I)),
        ("alliances", re.compile(r"\b(alliance|nato|warsaw pact|pact|entente|axis|coalition|league|hanseatic|delian|peloponnesian|triple|quadruple|holy league|schmalkaldic|anzus|seato|aukus|brics)\b", re.I)),
        ("universities", re.compile(r"\b(university|college|academy|institute|cern|nasa|esa|observatory|royal society|library|museum|polytechnic|sorbonne|oxford|cambridge|harvard|mit|stanford|caltech|school of|max planck|smithsonian)\b", re.I)),
        ("orders", re.compile(r"\b(order of|knights|templar|jesuit|society of jesus|franciscan|benedictine|dominican|hospitaller|teutonic|cistercian|carmelite|augustinian|freemason|illuminati|opus dei|garter|golden fleece)\b", re.I)),
        ("companies", re.compile(r"\b(company|east india|bank|corporation|corp|inc\.|ltd|gmbh|railway|railroad|airlines|airways|motor|motors|steel|oil|petroleum|telecom|bell|ibm|apple|microsoft|google|alphabet|amazon|meta|ford|general motors|toyota|volkswagen|siemens|shell|exxon|standard oil|hudson's bay|berkshire|goldman|jpmorgan|stock exchange|bourse)\b", re.I)),
    ],
    "crises": [
        ("pandemics", re.compile(r"\b(plague|pandemic|epidemic|outbreak|cholera|influenza|flu|smallpox|typhus|ebola|hiv|aids|covid|sars|mers|measles|malaria|polio|pestilence|black death|sweating sickness|yellow fever|zika|mpox|tuberculosis|leprosy|anthrax|fever|virus)\b", re.I)),
        ("famines", re.compile(r"\b(famine|hunger|starvation|drought|dust bowl|holodomor|great leap|ashikaga famine|potato|blight)\b", re.I)),
        ("economic", re.compile(r"\b(financial|economic|panic|depression|recession|crash|bubble|bankruptcy|hyperinflation|stagflation|default|bank run|tulip|south sea|mississippi|wall street|black tuesday|black monday|credit|debt crisis|oil crisis|energy crisis|eurozone)\b", re.I)),
        ("humanitarian", re.compile(r"\b(genocide|holocaust|shoah|massacre|ethnic cleansing|expulsion|deportation|refugee|pogrom|persecution|inquisition|witch|slavery|slave trade|internment|apartheid|gulag|killing fields|armenian|rwandan|cambodian|darfur|trail of tears)\b", re.I)),
        ("environmental", re.compile(r"\b(volcanic|little ice age|flood|earthquake|tsunami|wildfire|oil spill|smog|nuclear|chernobyl|fukushima|bhopal|ozone|climate|cyclone|hurricane|eruption|year without a summer|heat wave|blizzard|storm|landslide|avalanche|fire|conflagration)\b", re.I)),
    ],
}


def build_sparql(group: dict[str, Any], offset: int = 0, limit: int = 5000) -> str:
    """Build a Wikidata SPARQL query for a single thread class group, capturing matched P31 QIDs."""
    values = " ".join(f"wd:{q}" for q in group["qids"])
    sl_min = int(group["sitelink_min"])
    mode = group["date_mode"]
    allow_ongoing = bool(group.get("allow_ongoing", False))
    exclude_clauses = "\n  ".join(
        [f"FILTER NOT EXISTS {{ ?item wdt:P31 wd:{q} }}" for q in group.get("exclude_qids", [])]
        + [f"FILTER NOT EXISTS {{ ?item wdt:P361 wd:{q} }}" for q in group.get("exclude_part_of", [])]
    )

    fictional_filter = (
        "FILTER NOT EXISTS { ?item wdt:P31 wd:Q3895768 }\n"
        "  FILTER NOT EXISTS { ?item wdt:P31 wd:Q1145276 }\n"
        "  FILTER NOT EXISTS { ?item wdt:P31 wd:Q14897293 }\n"
        "  FILTER NOT EXISTS { ?item wdt:P31 wd:Q5 }"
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

    return f"""SELECT ?item ?itemLabel
  (GROUP_CONCAT(DISTINCT REPLACE(STR(?cls), "^.*/", ""); separator=",") AS ?classes)
  (MIN(?start) AS ?minStart)
  (MAX(?end) AS ?maxEnd)
  (MAX(?sl) AS ?sitelinks)
WHERE {{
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
GROUP BY ?item ?itemLabel
OFFSET {offset}
LIMIT {limit}"""


def query_wdqs(sparql: str) -> dict[str, Any]:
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


def cached_query(prefix: str, sparql: str, use_cache: bool = True) -> tuple[dict[str, Any], bool]:
    key = f"{prefix}_{hashlib.sha256(sparql.encode()).hexdigest()[:16]}.json"
    cache_path = CACHE_DIR / key
    if use_cache and cache_path.exists():
        return json.loads(cache_path.read_text("utf-8")), True

    for attempt in range(5):
        try:
            data = query_wdqs(sparql)
            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            cache_path.write_text(json.dumps(data), encoding="utf-8")
            return data, False
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError) as e:
            if attempt == 4:
                raise
            wait = min(30.0, 2.5 * (attempt + 1))
            print(f"    retry {attempt + 1}/4 after error ({e}) in {wait:.1f}s...", file=sys.stderr, flush=True)
            time.sleep(wait)
    return {"results": {"bindings": []}}, False


def _parse_date_binding(binding: dict[str, Any] | None) -> int | None:
    if not binding:
        return None
    val = binding.get("value", "")
    if not val or "://" in val:
        return None
    try:
        return normalize_date(val, 9)
    except (ValueError, IndexError):
        return None


def fetch_group_rows(group: dict[str, Any], use_cache: bool = True) -> list[dict[str, Any]]:
    """Fetch a group; if it times out or hits the 5000 limit, split QIDs individually."""
    try:
        sparql = build_sparql(group, offset=0, limit=5000)
        data, hit = cached_query("grp", sparql, use_cache=use_cache)
        bindings = data.get("results", {}).get("bindings", [])
        if not hit:
            time.sleep(QUERY_DELAY)
        if len(bindings) < 5000 or len(group["qids"]) <= 1:
            return bindings
        print(f"    group {group['name']} hit 5000 cap -> splitting by class QID...", flush=True)
    except Exception as exc:
        if len(group["qids"]) <= 1:
            print(f"    WARN single-QID group {group['name']} failed: {exc}", file=sys.stderr, flush=True)
            return []
        print(f"    group {group['name']} failed ({exc}) -> splitting by class QID...", flush=True)

    all_rows: list[dict[str, Any]] = []
    for qid in group["qids"]:
        sub_grp = {**group, "name": f"{group['name']}_{qid}", "qids": [qid]}
        try:
            sparql = build_sparql(sub_grp, offset=0, limit=5000)
            data, hit = cached_query("cls", sparql, use_cache=use_cache)
            rows = data.get("results", {}).get("bindings", [])
            all_rows.extend(rows)
            if not hit:
                time.sleep(QUERY_DELAY)
        except Exception as exc:
            print(f"    WARN class {qid} in {group['name']} failed: {exc}", file=sys.stderr, flush=True)
    return all_rows


def normalize_thread(row: dict[str, Any], category_id: str, group: dict[str, Any]) -> dict[str, Any] | None:
    uri = row.get("item", {}).get("value", "")
    if not uri:
        return None
    qid = uri.rsplit("/", 1)[-1]
    if not QID_RE.match(qid):
        return None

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
        if category_id == "institutions" and start < 500:
            return None
        if category_id == "dynasties" and start < 500:
            return None
        end = YEAR_MAX
        ongoing = True
    elif mode == "start_end_or_pit":
        end = start
    else:
        return None

    try:
        sitelinks = int(row.get("sitelinks", {}).get("value", "0"))
    except (ValueError, TypeError):
        return None

    if end < start:
        return None
    if end < YEAR_MIN or start > YEAR_MAX:
        return None
    if start < -10000:
        return None
    if end > YEAR_MAX:
        end = YEAR_MAX

    # Guard against implausibly short 0-year non-crisis items for ongoing/bounded movements or states
    classes_raw = row.get("classes", {}).get("value", "")
    matched_classes = sorted({x for x in classes_raw.split(",") if QID_RE.match(x)})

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
        "_classes": matched_classes,
    }


def fetch_missing_p31(qids: list[str], use_cache: bool = True) -> dict[str, list[str]]:
    """Fetch P31 classes for any seeded threads that didn't appear in fresh SPARQL groups."""
    if not qids:
        return {}
    batches = [qids[i : i + 400] for i in range(0, len(qids), 400)]
    out: dict[str, list[str]] = {}
    print(f"Fetching P31 classes for {len(qids)} seeded threads in {len(batches)} batches...", flush=True)

    def _run(batch: list[str]) -> list[tuple[str, list[str]]]:
        clean = [q for q in batch if QID_RE.match(q)]
        if not clean:
            return []
        vals = " ".join(f"wd:{q}" for q in clean)
        sparql = f"""SELECT ?item (GROUP_CONCAT(DISTINCT REPLACE(STR(?cls), "^.*/", ""); separator=",") AS ?classes)
WHERE {{
  VALUES ?item {{ {vals} }}
  OPTIONAL {{ ?item wdt:P31 ?cls . }}
}}
GROUP BY ?item"""
        data, hit = cached_query("p31", sparql, use_cache=use_cache)
        rows = data.get("results", {}).get("bindings", [])
        if not hit:
            time.sleep(0.25)
        res = []
        for r in rows:
            q = r.get("item", {}).get("value", "").rsplit("/", 1)[-1]
            cls = [x for x in r.get("classes", {}).get("value", "").split(",") if QID_RE.match(x)]
            res.append((q, cls))
        return res

    with ThreadPoolExecutor(max_workers=2) as pool:
        for batch_res in pool.map(_run, batches):
            for q, cls in batch_res:
                out[q] = cls
    return out


def classify_thread_subcats(t: dict[str, Any], classes: list[str]) -> int:
    """Compute a 6-bit authentic sub-category mask for a non-people thread."""
    tid = t["type"]
    bits = SUBCAT_BITS.get(tid)
    if not bits:
        return 1
    cls_map = CLASS_QID_TO_SUBCAT.get(tid, {})
    name = t.get("name", "")
    mask = 0

    # 1. Authentic Wikidata P31 classes
    for q in classes:
        sub = cls_map.get(q)
        if sub and sub in bits:
            mask |= bits[sub]

    # 2. Label regex matches on authentic Wikidata entity titles
    for sub, pat in LABEL_PATTERNS.get(tid, []):
        if pat.search(name):
            mask |= bits[sub]

    # 3. Structural temporal / ongoing signals
    if tid == "countries":
        if t.get("ongoing"):
            mask |= bits["sovereign"]
        else:
            # Historical polities are not "Modern Nation-States"
            mask &= ~bits["sovereign"]
            if t["start"] < 1500:
                mask |= bits["ancient"]
    elif tid == "wars":
        # Refine generic Q198 ("war") so pure civil wars / revolutions / religious wars / campaigns
        # don't ALL pile into "global" unless they are major interstate/world wars or have no narrower match
        narrow = bits["civil"] | bits["revolutions"] | bits["religious"] | bits["campaigns"]
        if (mask & narrow) and not LABEL_PATTERNS["wars"][0][1].search(name) and "Q103495" not in classes:
            mask &= ~bits["global"]
    elif tid == "dynasties":
        if t["start"] < 500 and ("Q8432" in classes or "Q28171280" in classes):
            mask |= bits["civilizations"]

    # 4. Drop 'other' if a specific primary sub-category matched; assign 'other' fallback if 0
    other_bit = bits["other"]
    if mask & ~other_bit:
        mask &= ~other_bit
    if mask == 0:
        mask = other_bit
    return mask


def main() -> None:
    use_cache = "--no-cache" not in sys.argv
    print("=== History Helix — Expanded Universal Threads Pipeline ===\n", flush=True)

    cfg = json.loads(THREAD_CLASSES_JSON.read_text("utf-8"))
    by_qid: dict[str, dict[str, Any]] = {}
    classes_by_qid: dict[str, set[str]] = {}

    # Seed from existing threads.json so no previously linked thread is ever lost
    seeded_qids: set[str] = set()
    if THREADS_JSON.exists():
        old = json.loads(THREADS_JSON.read_text("utf-8"))
        for t in old.get("threads", []):
            q = t.get("qid")
            if q and QID_RE.match(q):
                by_qid[q] = dict(t)
                classes_by_qid.setdefault(q, set())
                seeded_qids.add(q)
        print(f"Seeded {len(seeded_qids):,} existing threads.\n", flush=True)

    # Category priority index (wars > crises > countries > dynasties > institutions > movements)
    prio = {c["id"]: i for i, c in enumerate(cfg["categories"])}
    seen_fresh: set[str] = set()

    for cat in cfg["categories"]:
        cat_id = cat["id"]
        print(f"Category: {cat_id} ({cat['label']})", flush=True)
        for group in cat["groups"]:
            print(f"  Group: {group['name']} (sitelinks >= {group['sitelink_min']})", flush=True)
            bindings = fetch_group_rows(group, use_cache=use_cache)
            print(f"    raw rows: {len(bindings):,}", flush=True)
            kept = 0
            for row in bindings:
                rec = normalize_thread(row, cat_id, group)
                if rec is None:
                    continue
                qid = rec["qid"]
                cls_list = rec.pop("_classes", [])
                classes_by_qid.setdefault(qid, set()).update(cls_list)

                existing = by_qid.get(qid)
                if existing is None:
                    by_qid[qid] = rec
                    seen_fresh.add(qid)
                    kept += 1
                elif qid not in seen_fresh:
                    # Prefer fresh normalized record while keeping higher-priority category
                    if prio.get(cat_id, 99) <= prio.get(existing["type"], 99):
                        by_qid[qid] = rec
                    seen_fresh.add(qid)
                    kept += 1
                elif existing["type"] == cat_id and rec["sitelinks"] > existing["sitelinks"]:
                    by_qid[qid] = rec
            print(f"    new/updated: +{kept:,}", flush=True)

    # Fetch P31 classes for any seeded threads that weren't returned by fresh queries
    missing_p31_qids = [q for q in by_qid if not classes_by_qid.get(q)]
    if missing_p31_qids:
        fetched_p31 = fetch_missing_p31(missing_p31_qids, use_cache=use_cache)
        for q, cls_list in fetched_p31.items():
            classes_by_qid.setdefault(q, set()).update(cls_list)

    # Classify every thread into its 6-bit sub-category mask
    threads = sorted(by_qid.values(), key=lambda t: (t["start"], -t["sitelinks"], t["name"]))
    subcat_counts: dict[str, Counter[str]] = {tid: Counter() for tid in SUBCAT_IDS}
    for t in threads:
        t.pop("_classes", None)
        cls_list = sorted(classes_by_qid.get(t["qid"], set()))
        mask = classify_thread_subcats(t, cls_list)
        t["subcats"] = mask
        tid = t["type"]
        for sid, bit in SUBCAT_BITS.get(tid, {}).items():
            if mask & bit:
                subcat_counts[tid][sid] += 1

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    out = {
        "description": (
            "Expanded universal historical duration threads mined from Wikidata "
            "(countries/empires, wars, dynasties/civilizations, movements/religions, "
            "institutions/alliances, pandemics/crises) with P31-derived sub-category bitmasks"
        ),
        "retrieved": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "count": len(threads),
        "categories": [c["id"] for c in cfg["categories"]],
        "subcatIds": SUBCAT_IDS,
        "threads": threads,
    }
    THREADS_JSON.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    size_mb = THREADS_JSON.stat().st_size / (1024 * 1024)
    print(f"\nWrote {len(threads):,} threads to {THREADS_JSON} ({size_mb:.2f} MB)", flush=True)
    counts = Counter(t["type"] for t in threads)
    for cat_id in out["categories"]:
        sub_str = ", ".join(f"{sid}={subcat_counts[cat_id][sid]:,}" for sid in SUBCAT_IDS[cat_id])
        print(f"  {cat_id:14s}: {counts[cat_id]:5,d}  [{sub_str}]", flush=True)

    # Spot-check iconic entities across all 6 categories
    by_name = {t["name"]: t for t in threads}
    print("\nIconic thread sub-category spot-check:", flush=True)
    for sample_name in [
        "Roman Empire", "United States", "Kingdom of England", "Republic of Venice", "British Empire",
        "World War II", "American Civil War", "French Revolution", "First Crusade", "Thirty Years' War",
        "Tang dynasty", "Han dynasty", "House of Habsburg", "Abbasid Caliphate", "Sumer",
        "Christianity", "Islam", "Renaissance", "Age of Enlightenment", "Impressionism", "Romanticism",
        "United Nations", "NATO", "CERN", "University of Oxford", "Knights Templar", "East India Company", "Apple Inc.",
        "Black Death", "COVID-19 pandemic", "Great Depression", "Great Famine", "The Holocaust", "Spanish flu",
    ]:
        t = by_name.get(sample_name)
        if t:
            tid = t["type"]
            m = t["subcats"]
            matched = [sid for sid, bit in SUBCAT_BITS[tid].items() if m & bit]
            print(f"  [{tid:12s}] {sample_name:26s} ({t['start']}..{t['end']}{'+' if t['ongoing'] else ''}) -> {', '.join(matched)}", flush=True)


if __name__ == "__main__":
    main()
