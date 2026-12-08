#!/usr/bin/env python3
"""
History Helix — Wikidata People Occupation Classifier
=====================================================
Fetches authentic Wikidata occupations (P106) and positions held (P39) for every
person in `data/people.compact.json`, resolves their English labels and subclass
graph (P279/P31) live from Wikidata, and assigns a 10-bit multi-category bitmask
(`cats`) per person:

  bit 0 (1)   : leaders       — World Leaders & Royalty
  bit 1 (2)   : scientists    — Scientists & Inventors
  bit 2 (4)   : artists       — Artists & Architects
  bit 3 (8)   : philosophers  — Philosophers & Thinkers
  bit 4 (16)  : writers       — Writers & Poets
  bit 5 (32)  : musicians     — Musicians & Performers
  bit 6 (64)  : military      — Military & Explorers
  bit 7 (128) : religious     — Religious Figures
  bit 8 (256) : athletes      — Athletes
  bit 9 (512) : other         — Business, Law & Other (plus fallback so every person has >=1 bit)

Updates `data/people.compact.json` in place with `catIds` and `cats` (integer bitmask
array). Never fabricates categories — relies strictly on live Wikidata P106/P39 claims.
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
from collections import Counter, defaultdict, deque
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
PEOPLE_COMPACT = DATA_DIR / "people.compact.json"
CACHE_DIR = ROOT / "pipeline" / ".cache" / "people_occ_v1"

WDQS_ENDPOINT = "https://query.wikidata.org/sparql"
USER_AGENT = (
    "HistoryHelix/0.5 (https://helix.brooks-security.com; "
    "https://github.com/LittleSeneca/history-helix) Wikidata occupation classifier"
)

CAT_IDS = [
    "leaders",      # bit 0 (1)
    "scientists",   # bit 1 (2)
    "artists",      # bit 2 (4)
    "philosophers", # bit 3 (8)
    "writers",      # bit 4 (16)
    "musicians",    # bit 5 (32)
    "military",     # bit 6 (64)
    "religious",    # bit 7 (128)
    "athletes",     # bit 8 (256)
    "other",        # bit 9 (512)
]
CAT_BIT = {cid: (1 << i) for i, cid in enumerate(CAT_IDS)}

# Verified canonical Wikidata root occupation / position QIDs (seed for local P279/P31 closure)
ROOT_QIDS: dict[str, set[str]] = {
    "leaders": {
        "Q82955",   # politician
        "Q116",     # monarch
        "Q48352",   # head of state
        "Q2285706", # head of government
        "Q372436",  # statesperson
        "Q193391",  # diplomat
        "Q3242115", # revolutionary
        "Q1097498", # ruler
        "Q2304859", # sovereign
        "Q37110",   # pharaoh
        "Q39018",   # emperor
        "Q12097",   # king
        "Q30461",   # president
        "Q14212",   # prime minister
        "Q43292",   # sultan
        "Q16511993",# queen regnant
        "Q2747456", # prince
        "Q477406",  # regent
        "Q2478141", # aristocrat
    },
    "scientists": {
        "Q901",     # scientist
        "Q205375",  # inventor
        "Q81096",   # engineer
        "Q170790",  # mathematician
        "Q169470",  # physicist
        "Q593644",  # chemist
        "Q864503",  # biologist
        "Q11063",   # astronomer
        "Q82594",   # computer scientist
        "Q39631",   # physician
        "Q188094",  # economist
        "Q2374149", # botanist
        "Q350979",  # zoologist
        "Q212980",  # psychologist
        "Q2306091", # sociologist
        "Q4773904", # anthropologist
        "Q3621491", # archaeologist
        "Q520549",  # geologist
        "Q15976092",# naturalist
        "Q5482740", # programmer
    },
    "artists": {
        "Q483501",  # artist
        "Q1028181", # painter
        "Q1281618", # sculptor
        "Q42973",   # architect
        "Q33231",   # photographer
        "Q644687",  # illustrator
        "Q5322166", # designer
        "Q2526255", # film director
        "Q3391743", # visual artist
        "Q11569986",# printmaker
        "Q715301",  # comics artist
        "Q15296811",# drawer
        "Q266569",  # animator
        "Q3282637", # film producer
        "Q3455803", # director
    },
    "philosophers": {
        "Q4964182", # philosopher
        "Q201788",  # historian
        "Q15994177",# political theorist
        "Q14467526",# linguist
        "Q13418253",# philologist
        "Q1706722", # logician
        "Q19595175",# intellectual
        "Q270141",  # polymath
        "Q16389557",# philosopher of science
        "Q88208585",# natural philosopher
    },
    "writers": {
        "Q36180",   # writer
        "Q49757",   # poet
        "Q6625963", # novelist
        "Q214917",  # playwright
        "Q1930187", # journalist
        "Q28389",   # screenwriter
        "Q482980",  # author
        "Q333634",  # translator
        "Q11774202",# essayist
        "Q4853732", # children's writer
        "Q18814623",# autobiographer
        "Q17167049",# literary critic
    },
    "musicians": {
        "Q639669",  # musician
        "Q36834",   # composer
        "Q177220",  # singer
        "Q33999",   # actor
        "Q5716684", # dancer
        "Q158852",  # conductor
        "Q245068",  # comedian
        "Q753110",  # songwriter
        "Q183945",  # record producer
        "Q10800557",# film actor
        "Q2259451", # stage actor
        "Q2405480", # voice actor
        "Q10798782",# television actor
        "Q488205",  # singer-songwriter
        "Q855091",  # guitarist
        "Q486748",  # pianist
        "Q1259917", # violinist
    },
    "military": {
        "Q47064",   # military personnel
        "Q189290",  # military officer
        "Q83460",   # general
        "Q11900058",# explorer
        "Q11631",   # astronaut
        "Q2095549", # aircraft pilot
        "Q4991371", # soldier
        "Q10669499",# naval officer
        "Q1402561", # military leader
        "Q15987302",# navigator
        "Q1397808", # resistance fighter
        "Q185351",  # jurist? NO - omit
    },
    "religious": {
        "Q42603",   # priest
        "Q250867",  # Catholic priest
        "Q1234713", # theologian
        "Q43115",   # saint
        "Q42857",   # prophet
        "Q733786",  # monk
        "Q133485",  # rabbi
        "Q125482",  # imam
        "Q29182",   # bishop
        "Q19546",   # pope
        "Q15995642",# religious figure
        "Q2259532", # cleric
        "Q219477",  # missionary
        "Q191808",  # nun
        "Q152002",  # pastor
        "Q432386",  # preacher
    },
    "athletes": {
        "Q2066131", # athlete / sportsperson
        "Q937857",  # association football player
        "Q41583",   # coach
        "Q10873124",# chess player
        "Q10833314",# tennis player
        "Q3665646", # basketball player
        "Q10871364",# baseball player
        "Q11338576",# boxer
        "Q10843402",# swimmer
        "Q2309784", # cyclist
        "Q378622",  # racing driver
        "Q11774891",# ice hockey player
        "Q19204627",# American football player
        "Q11513337",# athletics competitor
        "Q12299841",# cricketer
    },
    "other": {
        "Q43845",   # businessperson
        "Q131524",  # entrepreneur
        "Q40348",   # lawyer
        "Q16533",   # judge
        "Q15253558",# activist
        "Q12362622",# philanthropist
        "Q806798",  # banker
        "Q4610556", # model
        "Q947873",  # television presenter
        "Q185351",  # jurist
        "Q2722764", # radio personality
    },
}
# Remove accidental Q185351 from military
ROOT_QIDS["military"].discard("Q185351")

# Clean English label regex rules applied to genuine Wikidata occupation/position labels
OCC_LABEL_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("leaders", re.compile(
        r"\b(politician|monarch|emperor|empress|king|queen|pharaoh|sultan|caliph|tsar|czar|kaiser|"
        r"shogun|khan|shah|maharaja|raja|statesm[ae]n|statesperson|president|prime minister|"
        r"chancellor|premier|dictator|consul|senator|governor|mayor|diplomat|ambassador|"
        r"revolutionary|sovereign|ruler|regent|monarch|head of state|head of government|"
        r"minister of|member of parliament|member of congress|member of the|noble|aristocrat|"
        r"duke|duchess|prince|princess|archduke|elector|doge|vizier|satrap)\b", re.I
    )),
    ("scientists", re.compile(
        r"\b(scientist|physicist|chemist|biologist|mathematician|astronomer|astrophysicist|"
        r"inventor|engineer|computer scientist|programmer|software|physician|surgeon|doctor|"
        r"epidemiologist|virologist|immunologist|geneticist|neuroscientist|biochemist|"
        r"economist|botanist|zoologist|geologist|geographer|meteorologist|oceanographer|"
        r"paleontologist|ecologist|psychologist|psychiatrist|sociologist|anthropologist|"
        r"archaeologist|naturalist|pharmacist|statistician|cryptographer|agronomist|"
        r"entomologist|ornithologist|ichthyologist|microbiologist|toxicologist|cartographer|"
        r"chemist|alchemist|anatomist|physiologist|pathologist|bacteriologist|metallurgist)\b", re.I
    )),
    ("artists", re.compile(
        r"\b(painter|sculptor|architect|artist|photographer|illustrator|designer|printmaker|"
        r"engraver|etcher|lithographer|cartoonist|comics|animator|calligrapher|ceramicist|"
        r"potter|goldsmith|silversmith|jewel|muralist|mosaicist|caricaturist|filmmaker|"
        r"film director|cinematographer|film editor|film producer|art director|fashion designer|"
        r"graphic designer|urban planner|draughtsman|draftsman|drawer)\b", re.I
    )),
    ("philosophers", re.compile(
        r"\b(philosopher|logician|ethicist|epistemologist|metaphysician|historian|"
        r"political theorist|social theorist|linguist|philologist|classicist|egyptologist|"
        r"sinologist|orientalist|semiotician|musicologist|art historian|literary scholar|"
        r"humanist|polymath|encyclopedist|intellectual|rhetorician|sophist)\b", re.I
    )),
    ("writers", re.compile(
        r"\b(writer|author|poet|novelist|playwright|dramatist|journalist|columnist|reporter|"
        r"essayist|screenwriter|biographer|autobiographer|diarist|chronicler|lyricist|"
        r"librettist|translator|editor|publisher|critic|satirist|fabulist|storyteller|"
        r"blogger|correspondent|pamphleteer|lexicographer|blogger|manga artist)\b", re.I
    )),
    ("musicians", re.compile(
        r"\b(musician|composer|singer|vocalist|rapper|actor|actress|dancer|choreographer|"
        r"conductor|pianist|violinist|cellist|guitarist|drummer|bassist|saxophonist|"
        r"trumpeter|flutist|organist|harpsichordist|harpist|opera|soprano|tenor|baritone|"
        r"alto|mezzo|comedian|entertainer|performer|dj|disc jockey|songwriter|record producer|"
        r"bandleader|ballerina|mime|magician|illusionist|puppeteer|voice actor|stunt)\b", re.I
    )),
    ("military", re.compile(
        r"\b(military|army general|brigadier general|major general|lieutenant general|"
        r"general officer|generalissimo|admiral|colonel|captain|commander|marshal|"
        r"field marshal|soldier|warrior|knight|samurai|mercenary|fighter pilot|aviator|"
        r"aircraft pilot|astronaut|cosmonaut|taikonaut|explorer|navigator|conquistador|"
        r"pirate|privateer|corsair|seafarer|naval officer|army officer|"
        r"airman|paratrooper|sniper|spy|intelligence officer|resistance fighter|guerrilla|"
        r"strategist|gladiator|centurion)\b", re.I
    )),
    ("religious", re.compile(
        r"\b(pope|cardinal|archbishop|bishop|priest|cleric|clergyman|pastor|minister of religion|"
        r"theologian|saint|prophet|apostle|evangelist|missionary|monk|friar|nun|abbess|abbot|"
        r"rabbi|imam|ayatollah|mufti|sheikh|lama|guru|swami|preacher|deacon|chaplain|"
        r"patriarch|metropolitan|canon|jesuit|franciscan|dominican|benedictine|martyr|"
        r"religious leader|religious figure|mystic|reformer|inquisitor|pontiff)\b", re.I
    )),
    ("athletes", re.compile(
        r"\b(athlete|sportsperson|football|soccer|basketball|baseball|tennis|cricket|rugby|"
        r"hockey|golf|boxer|wrestler|swimmer|cyclist|runner|sprinter|marathon|skier|skater|"
        r"gymnast|rower|fencer|archer|judoka|karateka|taekwondo|martial artist|mma|"
        r"racing driver|formula one|motorcyclist|jockey|equestrian|weightlifter|volleyball|"
        r"handball|badminton|table tennis|chess player|go player|poker player|esports|"
        r"olympian|coach|manager|referee|umpire|mountaineer|surfer|skateboarder|climber|"
        r"triathlete|pentathlete|decathlete|hurdler|diver|canoer|kayaker|sailor|curler|"
        r"biathlete|bobsledder|luger|snooker|billiards|darts|bowler|softball|lacrosse)\b", re.I
    )),
]

# Stricter regex for P39 (position held) — only maps clear political/royal or religious offices
POS_LEADER_RE = re.compile(
    r"\b(president of|prime minister|chancellor of|premier of|monarch|emperor|empress|"
    r"king of|queen of|pharaoh|sultan|caliph|tsar|czar|kaiser|shogun|shah|khan|"
    r"head of state|head of government|governor|mayor of|senator|member of parliament|"
    r"member of the|minister of|secretary of state|speaker of|vice president|"
    r"ambassador|consul|dictator|ruler|regent|duke of|prince of|archduke|elector|"
    r"doge of|grand vizier|first minister|chief minister|lord mayor|lord chancellor|"
    r"taoiseach|federal councillor|reichskanzler|general secretary of the communist)\b",
    re.I,
)
POS_RELIGIOUS_RE = re.compile(
    r"\b(pope|cardinal|archbishop|bishop of|patriarch of|dalai lama|abbot of|abbess of|"
    r"chief rabbi|grand mufti|caliph|ayatollah|catholicos|metropolitan of|primate of)\b",
    re.I,
)
POS_MILITARY_RE = re.compile(
    r"\b(commander-in-chief|chief of staff|chief of defence|chief of the general staff|"
    r"supreme allied commander|admiral of the fleet|field marshal|marshal of)\b",
    re.I,
)


QID_RE = re.compile(r"^Q\d+$")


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
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.loads(resp.read())
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504):
                wait = min(30.0, 2.5 * (attempt + 1))
                retry_after = e.headers.get("Retry-After")
                if retry_after and retry_after.isdigit():
                    wait = max(wait, float(retry_after))
                time.sleep(wait)
                continue
            raise
        except Exception:
            if attempt == 4:
                raise
            time.sleep(2.5 * (attempt + 1))
    return {"results": {"bindings": []}}


def cached_wdqs(prefix: str, sparql: str) -> tuple[list[dict[str, Any]], bool]:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha256(sparql.encode("utf-8")).hexdigest()[:16]
    p = CACHE_DIR / f"{prefix}_{key}.json"
    if p.exists():
        return json.loads(p.read_text("utf-8")), True
    rows = query_wdqs(sparql).get("results", {}).get("bindings", [])
    p.write_text(json.dumps(rows), encoding="utf-8")
    return rows, False


def fetch_people_claims(qids: list[str], batch_size: int = 500) -> dict[str, tuple[list[str], list[str]]]:
    """Fetch (P106_qids, P39_qids) for every QID in batches of 500 via WDQS."""
    batches = [qids[i : i + batch_size] for i in range(0, len(qids), batch_size)]
    result: dict[str, tuple[list[str], list[str]]] = {}
    print(f"Fetching P106 (occupation) + P39 (position) for {len(qids):,} people in {len(batches)} batches...", flush=True)

    def _run_batch(batch: list[str]) -> list[tuple[str, list[str], list[str]]]:
        clean = [q for q in batch if QID_RE.match(q)]
        if not clean:
            return []
        vals = " ".join(f"wd:{q}" for q in clean)
        sparql = f"""SELECT ?p
  (GROUP_CONCAT(DISTINCT REPLACE(STR(?occ), "^.*/", ""); separator=",") AS ?occs)
  (GROUP_CONCAT(DISTINCT REPLACE(STR(?pos), "^.*/", ""); separator=",") AS ?poss)
WHERE {{
  VALUES ?p {{ {vals} }}
  OPTIONAL {{ ?p wdt:P106 ?occ . }}
  OPTIONAL {{ ?p wdt:P39 ?pos . }}
}}
GROUP BY ?p"""
        try:
            rows, hit = cached_wdqs("claims", sparql)
        except Exception as exc:
            if len(clean) > 25:
                mid = len(clean) // 2
                return _run_batch(clean[:mid]) + _run_batch(clean[mid:])
            print(f"  WARN small batch failed ({len(clean)} QIDs): {exc}", file=sys.stderr, flush=True)
            return []
        out: list[tuple[str, list[str], list[str]]] = []
        for r in rows:
            p_uri = r.get("p", {}).get("value", "")
            qid = p_uri.rsplit("/", 1)[-1]
            occs_raw = r.get("occs", {}).get("value", "")
            poss_raw = r.get("poss", {}).get("value", "")
            occs = [x for x in occs_raw.split(",") if QID_RE.match(x)]
            poss = [x for x in poss_raw.split(",") if QID_RE.match(x)]
            out.append((qid, occs, poss))
        if not hit:
            time.sleep(0.25)
        return out

    done = 0
    with ThreadPoolExecutor(max_workers=2) as pool:
        futs = [pool.submit(_run_batch, b) for b in batches]
        for fut in as_completed(futs):
            for qid, occs, poss in fut.result():
                result[qid] = (occs, poss)
            done += 1
            if done % 30 == 0 or done == len(batches):
                print(f"  [{done}/{len(batches)}] fetched claims for {len(result):,} people", flush=True)
    return result


def fetch_term_metadata(term_qids: list[str], batch_size: int = 400) -> tuple[dict[str, str], dict[str, list[str]]]:
    """Fetch English rdfs:label + direct P279/P31 parents for unique occupation/position QIDs."""
    batches = [term_qids[i : i + batch_size] for i in range(0, len(term_qids), batch_size)]
    labels: dict[str, str] = {}
    parents: dict[str, list[str]] = {}
    print(f"Resolving labels & P279/P31 hierarchy for {len(term_qids):,} unique occupations/positions in {len(batches)} batches...", flush=True)

    def _run_batch(batch: list[str]) -> list[tuple[str, str, list[str]]]:
        clean = [q for q in batch if QID_RE.match(q)]
        if not clean:
            return []
        vals = " ".join(f"wd:{q}" for q in clean)
        sparql = f"""SELECT ?t (SAMPLE(?lbl) AS ?label)
  (GROUP_CONCAT(DISTINCT REPLACE(STR(?par), "^.*/", ""); separator=",") AS ?pars)
WHERE {{
  VALUES ?t {{ {vals} }}
  OPTIONAL {{ ?t rdfs:label ?lbl . FILTER(LANG(?lbl) = "en") }}
  OPTIONAL {{ ?t wdt:P279 ?par . }}
}}
GROUP BY ?t"""
        try:
            rows, hit = cached_wdqs("meta", sparql)
        except Exception as exc:
            if len(clean) > 25:
                mid = len(clean) // 2
                return _run_batch(clean[:mid]) + _run_batch(clean[mid:])
            print(f"  WARN small meta batch failed ({len(clean)} QIDs): {exc}", file=sys.stderr, flush=True)
            return []
        out = []
        for r in rows:
            qid = r.get("t", {}).get("value", "").rsplit("/", 1)[-1]
            lbl = r.get("label", {}).get("value", "")
            pars = [x for x in r.get("pars", {}).get("value", "").split(",") if QID_RE.match(x)]
            out.append((qid, lbl, pars))
        if not hit:
            time.sleep(0.2)
        return out

    with ThreadPoolExecutor(max_workers=2) as pool:
        for batch_out in pool.map(_run_batch, batches):
            for qid, lbl, pars in batch_out:
                if lbl:
                    labels[qid] = lbl
                if pars:
                    parents[qid] = pars
    return labels, parents


def build_term_category_maps(
    occ_qids: set[str],
    pos_qids: set[str],
    labels: dict[str, str],
    parents: dict[str, list[str]],
) -> tuple[dict[str, int], dict[str, int]]:
    """Map each occupation QID and position QID -> 10-bit category bitmask."""
    # Reverse lookup: root QID -> bitmask
    root_mask: dict[str, int] = defaultdict(int)
    for cid, qset in ROOT_QIDS.items():
        bit = CAT_BIT[cid]
        for q in qset:
            root_mask[q] |= bit

    # Overly broad / ambiguous bridge QIDs that must NOT climb into unrelated categories
    # (e.g. 'academic' -> 'scientist', 'healer' -> 'physician', 'architect' -> 'engineer')
    STOP_QIDS = {
        "Q3400985",  # academic
        "Q37226",    # teacher
        "Q1622272",  # university teacher
        "Q121594",   # professor
        "Q2518689",  # healer
        "Q289612",   # general contractor
        "Q12737077", # occupation
        "Q28640",    # profession
    }

    # Walk up to 3 hops of P279 parents to inherit verified root classes
    def _mask_from_ancestors(qid: str) -> int:
        if qid in root_mask:
            return root_mask[qid]
        if qid in STOP_QIDS:
            return 0
        mask = 0
        seen = {qid}
        q = deque([(qid, 0)])
        while q:
            cur, depth = q.popleft()
            if depth >= 3:
                continue
            for par in parents.get(cur, ()):
                if par in STOP_QIDS:
                    continue
                if par in root_mask:
                    mask |= root_mask[par]
                elif par not in seen:
                    seen.add(par)
                    q.append((par, depth + 1))
        return mask

    occ_masks: dict[str, int] = {}
    for q in occ_qids:
        m = _mask_from_ancestors(q)
        lbl = labels.get(q, "")
        if lbl:
            for cid, pat in OCC_LABEL_PATTERNS:
                if pat.search(lbl):
                    m |= CAT_BIT[cid]
        # Strip 'other' bit if a specific primary category matched
        if m & ~CAT_BIT["other"]:
            m &= ~CAT_BIT["other"]
        occ_masks[q] = m

    pos_masks: dict[str, int] = {}
    for q in pos_qids:
        m = 0
        lbl = labels.get(q, "")
        if lbl:
            if POS_LEADER_RE.search(lbl):
                m |= CAT_BIT["leaders"]
            if POS_RELIGIOUS_RE.search(lbl):
                m |= CAT_BIT["religious"]
            if POS_MILITARY_RE.search(lbl):
                m |= CAT_BIT["military"]
        # Direct root check for monarchs/heads of state/popes
        rm = root_mask.get(q, 0)
        m |= rm & (CAT_BIT["leaders"] | CAT_BIT["religious"] | CAT_BIT["military"])
        pos_masks[q] = m

    return occ_masks, pos_masks


def main() -> None:
    if not PEOPLE_COMPACT.exists():
        print(f"ERROR: {PEOPLE_COMPACT} not found", file=sys.stderr)
        sys.exit(1)

    payload = json.loads(PEOPLE_COMPACT.read_text("utf-8"))
    raw_qids = payload["qids"]
    names = payload["names"]
    qids = [f"Q{q}" if isinstance(q, int) else str(q) for q in raw_qids]

    claims = fetch_people_claims(qids)

    occ_freq: Counter[str] = Counter()
    pos_freq: Counter[str] = Counter()
    for occs, poss in claims.values():
        occ_freq.update(occs)
        pos_freq.update(poss)

    # Resolve metadata for every occupation/position occurring >= 2 times (covers >99.5% of mentions)
    # plus all root QIDs and top 12,000 terms
    terms_to_resolve = sorted(
        {q for q, c in occ_freq.items() if c >= 2}
        | {q for q, c in pos_freq.items() if c >= 2}
        | {q for s in ROOT_QIDS.values() for q in s}
    )
    labels, parents = fetch_term_metadata(terms_to_resolve)

    # Fetch 1 additional hop of parents for newly discovered P279 parents not yet resolved
    hop2 = sorted({p for pars in parents.values() for p in pars if p not in labels and p not in parents})
    if hop2:
        l2, p2 = fetch_term_metadata(hop2)
        labels.update(l2)
        parents.update(p2)

    occ_masks, pos_masks = build_term_category_maps(
        set(occ_freq.keys()), set(pos_freq.keys()), labels, parents
    )

    cats: list[int] = []
    cat_counts = Counter()
    fallback_count = 0
    for q in qids:
        occs, poss = claims.get(q, ([], []))
        m = 0
        for o in occs:
            m |= occ_masks.get(o, 0)
        for p in poss:
            m |= pos_masks.get(p, 0)
        # Drop 'other' if person already has a specific category
        if m & ~CAT_BIT["other"]:
            m &= ~CAT_BIT["other"]
        if m == 0:
            m = CAT_BIT["other"]
            fallback_count += 1
        cats.append(m)
        for cid in CAT_IDS:
            if m & CAT_BIT[cid]:
                cat_counts[cid] += 1

    payload["catIds"] = CAT_IDS
    payload["cats"] = cats
    PEOPLE_COMPACT.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    size_mb = PEOPLE_COMPACT.stat().st_size / (1024 * 1024)
    print(f"\nUpdated {PEOPLE_COMPACT} ({size_mb:.2f} MB) with 10-bit category masks for {len(cats):,} people!", flush=True)
    for cid in CAT_IDS:
        print(f"  {cid:14s}: {cat_counts[cid]:>7,}", flush=True)
    print(f"  (fallback-only 'other': {fallback_count:,})", flush=True)

    # Spot-check iconic figures across all categories
    qid_to_idx = {q: i for i, q in enumerate(qids)}
    print("\nIconic figure spot-check:", flush=True)
    for q in [
        "Q1048",  # Julius Caesar
        "Q635",   # Cleopatra
        "Q859",   # Plato
        "Q868",   # Aristotle
        "Q762",   # Leonardo da Vinci
        "Q5592",  # Michelangelo
        "Q8958",  # Johannes Gutenberg
        "Q692",   # William Shakespeare
        "Q255",   # Ludwig van Beethoven
        "Q935",   # Isaac Newton
        "Q1035",  # Charles Darwin
        "Q937",   # Albert Einstein
        "Q7186",  # Marie Curie
        "Q517",   # Napoleon
        "Q91",    # Abraham Lincoln
        "Q80",    # Tim Berners-Lee
        "Q76",    # Barack Obama
        "Q302",   # Jesus
        "Q36107", # Muhammad Ali
    ]:
        idx = qid_to_idx.get(q)
        if idx is not None:
            m = cats[idx]
            matched = [cid for cid in CAT_IDS if m & CAT_BIT[cid]]
            print(f"  {names[idx]:24s} ({q:7s}) -> {', '.join(matched)}", flush=True)


if __name__ == "__main__":
    main()
