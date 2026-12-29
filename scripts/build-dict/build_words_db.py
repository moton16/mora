"""Production builder for Mora read-only dictionary `words.db` (Phase 1 Step 2).

Strictly uses verified legal open-source datasets only:
  - skywind3000/ECDICT (MIT)
  - globalwordnet/english-wordnet OEWN 2026 (CC BY 4.0)
  - cmusphinx/cmudict (BSD-3-Clause)
  - pyphen (MPL-1.1, build-time data generation only)
  - Tatoeba en-zh (CC BY 2.0 FR)
  - WikiMatrix en-zh (CC BY-SA 4.0, license-tagged isolation)
  - droher/etymology-db (CC BY-SA 3.0, isolated table `word_etymology_sa`)

Zero C-drive writes: all inputs are read from `--data-dir` (default F:\\mora-research\\track-a-dict\\data)
and outputs are written to `--out-dir` (default D:\\MoraData).
"""
from __future__ import annotations

import argparse
import collections
import csv
import gzip
import json
import math
import pathlib
import re
import sqlite3
import time
import unicodedata
import zipfile
from typing import Any

import cmudict
import pyarrow.parquet as pq
import pyphen
import zhconv

DEFAULT_DATA_DIR = pathlib.Path(r"F:\mora-research\track-a-dict\data")
DEFAULT_KAIKKI_CACHE = pathlib.Path(r"F:\mora-research\track-a-dict\cache\kaikki_230")
DEFAULT_OUT_DIR = pathlib.Path(r"D:\MoraData")

ARPABET_VOWELS = {
    "AA", "AE", "AH", "AO", "AW", "AY", "EH", "ER", "EY", "IH", "IY", "OW", "OY", "UH", "UW",
}

# Fix ECDICT dirty IPA encoding: Cyrillic schwa U+04D9/U+04D8 -> IPA ə U+0259; ASCII ':' -> ː U+02D0
IPA_NORM_TABLE = str.maketrans({
    "\u04d9": "\u0259",
    "\u04d8": "\u0259",
    ":": "\u02d0",
})

# Mandatory high-frequency leak-patch words known to miss `ky`/`cet6` tags in ECDICT (A1 finding)
MANDATORY_PATCH_WORDS = {
    "subject", "credit", "present", "address", "deposit", "discipline", "compromise",
    "exploit", "appreciate", "feature", "reserve", "charge", "assume", "harbor",
    "entertain", "yield", "scale",
}

# Latin/Greek prefixes & particles that must NEVER become etym_spread_key clusters
SKIP_CLASSICAL_ROOTS = {
    "a", "ab", "abs", "ad", "ae", "al", "an", "ana", "ante", "anti", "apo", "ar", "as", "at",
    "bi", "cata", "circum", "co", "col", "com", "con", "contra", "cor", "cum",
    "de", "dia", "di", "dis", "e", "ec", "ef", "em", "en", "endo", "epi", "et", "eu", "ex", "extra",
    "hyper", "hypo", "il", "im", "in", "infra", "inter", "intra", "ir", "is",
    "meta", "non", "ob", "oc", "of", "op", "para", "per", "peri", "post", "prae", "pre", "pro",
    "re", "red", "retro", "se", "semi", "sub", "suc", "suf", "sug", "sum", "sup", "super", "supra",
    "sur", "sus", "sym", "syn", "trans", "tra", "ultra", "un",
    # Ultra-generic endings/particles
    "us", "um", "is", "io", "tio", "alis", "aris", "atus", "itas", "osus", "abilis", "ibilis",
    "mentum", "arium", "orium", "icus", "ica", "ium",
}

DERIV_SUFFIXES = (
    "ication", "ization", "isation", "ational", "iveness", "ousness", "fulness",
    "lessly", "ment", "ness", "tion", "sion", "ance", "ence", "able", "ible",
    "less", "ious", "eous", "ical", "ize", "ise", "ify", "ate", "ity", "ive",
    "ous", "ful", "ary", "ory", "ist", "ism", "ant", "ent", "al", "ic", "ly", "er", "or", "ed", "ing",
)

# Example scoring regexes (A1 §6.2)
NAME_FILLER_RE = re.compile(
    r"\b(?:Tom|Mary|John|Bob|Bill|Alice|Jack|Jane|Kate|Jim|Ken|Mike|Nick|Lucy|Lisa|Paul|Sam|Sue|Ben|Ann|Nancy|Sami|Layla|Fadila|Dan|Yanni|Skura|Taro|Hanako)\b"
)
LOW_VALUE_RE = re.compile(
    r"^(?:Hi|Hello|Hey|Bye|Good morning|Good night|Thank you|Thanks|Please|Sorry|Excuse me|Yes|No|Oh|Wow|I like|I love|I hate|My name is|How are you|What is your name|Do you like|This is a|That is a|Look at|Let's go|Stop|Run|Come here)\b",
    re.I,
)
ACADEMIC_SIGNAL_RE = re.compile(
    r"\b(?:although|however|therefore|moreover|despite|whereas|because|result|effect|impact|policy|system|research|study|society|economy|economic|government|public|social|scientific|evidence|process|develop|environment|market|company|law|history|culture|education|health|technology|percent|million|billion|century|issue|problem|solution|report|data|analysis|theory|concept|increase|reduce|improve|prevent|support|require|allow|provide|consider|suggest|argue|believe|discover|measure|maintain|protect)\b",
    re.I,
)
HAS_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
WORD_TOKEN_RE = re.compile(r"[A-Za-z]+(?:'[A-Za-z]+)?")
DOMAIN_LINE_RE = re.compile(r"^\[([^\]]+)\]\s*(.+)$")
POS_LINE_RE = re.compile(r"^([a-zA-Z]{1,6}(?:\s*[&/,]\s*[a-zA-Z]{1,6})*)\.\s*(.+)$")

ORIGIN_RELS = {
    "inherited_from", "derived_from", "borrowed_from", "learned_borrowing_from",
    "semi_learned_borrowing_from", "orthographic_borrowing_from", "unadapted_borrowing_from",
}
MORPH_RELS = {
    "has_prefix", "has_suffix", "has_affix", "has_prefix_with_root", "has_suffix_with_root",
    "has_confix", "compound_of", "has_root", "blend_of", "portmanteau_of",
}
CLASSICAL_LANGS = {"Latin", "Late Latin", "Medieval Latin", "Vulgar Latin", "Ancient Greek", "Greek"}
ANCESTOR_LANGS = CLASSICAL_LANGS | {
    "English", "Middle English", "Old English", "Old French", "Anglo-Norman",
    "Middle French", "French", "Proto-Germanic", "Proto-Italic",
}


def strip_diacritics_ascii(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text)
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch)).lower().strip()


def normalize_pos_tag(raw_pos: str) -> str:
    first = re.split(r"[&/,\s]+", raw_pos.strip().lower())[0]
    if first in ("vt", "vi", "v", "verb"):
        return "v"
    if first in ("a", "adj", "adjective"):
        return "adj"
    if first in ("n", "pl", "noun"):
        return "n"
    if first in ("ad", "adv", "adverb"):
        return "adv"
    if first in ("prep", "conj", "pron", "num", "art", "int", "aux"):
        return first
    return first or "n"


def parse_ecdict_translation(trans_raw: str) -> tuple[list[dict[str, Any]], list[str], str]:
    text = (trans_raw or "").replace("\\n", "\n")
    defs: list[dict[str, Any]] = []
    domain_notes: list[str] = []
    for raw_line in text.split("\n"):
        line = raw_line.strip()
        if not line:
            continue
        m_dom = DOMAIN_LINE_RE.match(line)
        if m_dom:
            domain_notes.append(line)
            continue
        m_pos = POS_LINE_RE.match(line)
        if m_pos:
            pos_norm = normalize_pos_tag(m_pos.group(1))
            zh = m_pos.group(2).strip()
            if zh:
                defs.append({"pos": pos_norm, "zh": zh, "is_key": len(defs) == 0})
        else:
            if not defs:
                defs.append({"pos": "n", "zh": line, "is_key": True})
            else:
                domain_notes.append(line)
    primary_pos = defs[0]["pos"] if defs else "n"
    return defs, domain_notes, primary_pos


def parse_exchange(ex_str: str) -> dict[str, list[str]]:
    ex: dict[str, list[str]] = {}
    for item in (ex_str or "").split("/"):
        if ":" in item:
            k, v = item.split(":", 1)
            k = k.strip()
            v = v.strip()
            if k and v:
                ex.setdefault(k, []).append(v)
    return ex


def collect_inflection_forms(word: str, ex: dict[str, list[str]]) -> set[str]:
    forms = {word.lower()}
    for k in ("p", "d", "i", "3", "r", "t", "s"):
        for v in ex.get(k, ()):
            forms.add(v.lower())
    return forms


def count_cmu_syllables(phones_list: list[list[str]]) -> list[int]:
    counts = []
    for phones in phones_list:
        c = sum(1 for p in phones if re.sub(r"\d", "", p) in ARPABET_VOWELS)
        counts.append(c)
    return counts


def split_syllables_hybrid(
    word: str,
    dic_us: pyphen.Pyphen,
    dic_gb: pyphen.Pyphen,
    cmu_dict: dict[str, list[list[str]]],
    kaikki_hyph: dict[str, list[str]],
    overrides: dict[str, str],
) -> tuple[str, str]:
    wl = word.lower()
    if wl in overrides:
        return overrides[wl], "override"
    if wl in kaikki_hyph and len(kaikki_hyph[wl]) >= 1:
        joined = "·".join(kaikki_hyph[wl])
        if joined.replace("·", "").lower() == wl:
            return joined, "kaikki"
    if not re.match(r"^[a-z]+$", wl):
        return word, "raw"

    us = dic_us.inserted(wl, hyphen="·")
    gb = dic_gb.inserted(wl, hyphen="·")
    us_cnt = len(us.split("·"))
    gb_cnt = len(gb.split("·"))
    cmu_counts = count_cmu_syllables(cmu_dict[wl]) if wl in cmu_dict else []

    if cmu_counts:
        if us_cnt in cmu_counts:
            return us, "pyphen_us"
        if gb_cnt in cmu_counts:
            return gb, "pyphen_gb"
        # Prefer whichever gets closer to min CMU syllable count (avoids unsplit multi-syllable)
        target = min(cmu_counts)
        if abs(gb_cnt - target) < abs(us_cnt - target):
            return gb, "pyphen_gb"
    return us, "pyphen_us"


def levenshtein(a: str, b: str) -> int:
    if a == b:
        return 0
    if len(a) < len(b):
        a, b = b, a
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        curr = [i]
        for j, cb in enumerate(b, 1):
            curr.append(min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = curr
    return prev[-1]


def char_bigrams(s: str) -> set[str]:
    if len(s) < 2:
        return {s}
    return {s[i:i + 2] for i in range(len(s) - 1)}


def score_sentence(en: str, zh: str, wc: int, source: str) -> tuple[float, bool]:
    score = 50.0
    bad_len = False
    if 7 <= wc <= 22:
        score += 20.0
    elif 5 <= wc <= 28:
        score += 5.0
        bad_len = True
    else:
        score -= 40.0
        bad_len = True

    bad_punct = not (en[0].isupper() and en[-1] in ".?!")
    score += -10.0 if bad_punct else 8.0

    has_filler = bool(NAME_FILLER_RE.search(en))
    if has_filler:
        score -= 30.0
    has_low = bool(LOW_VALUE_RE.search(en))
    if has_low:
        score -= 25.0
    if en.endswith("!"):
        score -= 8.0
    if '"' in en or "http" in en or re.search(r"\d{4,}", en):
        score -= 5.0

    # Mild penalty for WikiMatrix encyclopedic proper-noun overload / translationese
    if source == "wikimatrix":
        mid_caps = len(re.findall(r"(?<!^)\b[A-Z][a-z]{2,}\b", en))
        if mid_caps >= 3:
            score -= 8.0
        if "的的" in zh or zh.count("的") >= 5:
            score -= 6.0
    else:
        # Prefer natural Tatoeba when scores tie
        score += 3.0

    acad_hits = len(ACADEMIC_SIGNAL_RE.findall(en))
    score += min(18.0, acad_hits * 6.0)

    cjk_len = len(HAS_CJK_RE.findall(zh))
    no_cjk = cjk_len == 0
    if no_cjk:
        score -= 100.0
    else:
        ratio = cjk_len / max(wc, 1)
        if 1.0 <= ratio <= 3.2:
            score += 6.0
        elif ratio < 0.7 or ratio > 4.5:
            score -= 15.0

    if en.endswith("."):
        score += 4.0

    passes_hq = (not bad_len) and (not bad_punct) and (not has_filler) and (not has_low) and (not no_cjk) and score >= 65.0
    return round(score, 1), passes_hq


def create_schema(cur: sqlite3.Cursor) -> None:
    cur.executescript(
        """
        PRAGMA journal_mode = OFF;
        PRAGMA synchronous = OFF;
        PRAGMA temp_store = MEMORY;

        CREATE TABLE words (
          id INTEGER PRIMARY KEY,
          word TEXT NOT NULL UNIQUE,
          lemma TEXT,
          phonetic_us TEXT,
          phonetic_uk TEXT,
          syllable_display TEXT NOT NULL,
          syllable_source TEXT NOT NULL,
          primary_pos TEXT,
          pos_defs_json TEXT NOT NULL,
          domain_notes_json TEXT,
          exchange_json TEXT,
          family_root_id TEXT,
          etym_spread_key TEXT,
          bnc_rank INTEGER,
          frq_rank INTEGER,
          tags TEXT
        );

        CREATE TABLE wordbooks (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          category TEXT,
          source_type TEXT NOT NULL,
          total_count INTEGER NOT NULL
        );

        CREATE TABLE wordbook_items (
          book_id TEXT NOT NULL,
          word_id INTEGER NOT NULL,
          ord INTEGER NOT NULL,
          PRIMARY KEY (book_id, word_id)
        ) WITHOUT ROWID;

        CREATE TABLE word_relations (
          id INTEGER PRIMARY KEY,
          word_id INTEGER NOT NULL,
          rel_type TEXT NOT NULL,
          target_word_id INTEGER,
          target_text TEXT NOT NULL,
          meaning_zh TEXT,
          source TEXT NOT NULL,
          license_tag TEXT NOT NULL
        );

        CREATE TABLE word_etymology_sa (
          word_id INTEGER PRIMARY KEY,
          origin_lang TEXT,
          morphemes_json TEXT,
          etymology_chain_json TEXT,
          raw_etymology_en TEXT,
          root_key TEXT,
          source TEXT NOT NULL,
          license_tag TEXT NOT NULL
        );

        CREATE TABLE word_examples (
          id INTEGER PRIMARY KEY,
          word_id INTEGER NOT NULL,
          en_text TEXT NOT NULL,
          zh_text TEXT,
          sense_pos TEXT,
          register_score REAL,
          is_primary INTEGER DEFAULT 0,
          source TEXT NOT NULL,
          license_tag TEXT NOT NULL
        );

        CREATE TABLE word_distractors (
          word_id INTEGER NOT NULL,
          pos TEXT NOT NULL,
          distractor_word_id INTEGER NOT NULL,
          rank INTEGER NOT NULL,
          tier INTEGER NOT NULL,
          score REAL,
          PRIMARY KEY (word_id, pos, rank)
        ) WITHOUT ROWID;

        CREATE TABLE audio_entries (
          target_type TEXT NOT NULL,
          target_id INTEGER NOT NULL,
          accent TEXT NOT NULL,
          pack_id TEXT NOT NULL,
          offset INTEGER NOT NULL,
          length INTEGER NOT NULL,
          PRIMARY KEY (target_type, target_id, accent)
        ) WITHOUT ROWID;

        CREATE VIRTUAL TABLE words_fts USING fts5(word, zh_text, content='');

        CREATE TABLE meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        """
    )


def load_kaikki_cache(cache_dir: pathlib.Path) -> tuple[dict[str, list[str]], dict[str, dict[str, str]]]:
    hyph: dict[str, list[str]] = {}
    ipa: dict[str, dict[str, str]] = {}
    if not cache_dir.exists():
        return hyph, ipa
    for cf in cache_dir.glob("*.jsonl"):
        wl = cf.stem.lower()
        raw = cf.read_text(encoding="utf-8", errors="replace")
        if not raw or raw == "__404__":
            continue
        for line in raw.splitlines():
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            for h in obj.get("hyphenations") or []:
                parts = h.get("parts") or []
                if parts and wl not in hyph:
                    hyph[wl] = parts
            for s in obj.get("sounds") or []:
                tags = s.get("tags") or []
                val = (s.get("ipa") or "").strip("/[] ")
                if not val:
                    continue
                ent = ipa.setdefault(wl, {})
                if any(t in tags for t in ("US", "General-American")) and "us" not in ent:
                    ent["us"] = val
                if any(t in tags for t in ("UK", "Received-Pronunciation")) and "uk" not in ent:
                    ent["uk"] = val
    return hyph, ipa


def load_ecdict_vocab(ecdict_csv: pathlib.Path) -> tuple[list[str], dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    """Selects ~6,500 target words: cet6 ∪ ky + leak-fix (cet4 missing + ielts frq<=5000 + mandatory patch).

    Also returns a clean fallback pool (frq <= 15000) for Tier-2 distractor lookup if needed.
    """
    selected: dict[str, dict[str, Any]] = {}
    fallback_pool: dict[str, dict[str, Any]] = {}

    with open(ecdict_csv, "r", encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            raw_word = (row.get("word") or "").strip()
            wl = raw_word.lower()
            if not wl or " " in wl:
                continue
            trans = (row.get("translation") or "").strip()
            if not trans:
                continue
            tags = set((row.get("tag") or "").split())
            frq = int(row.get("frq") or 0)
            bnc = int(row.get("bnc") or 0)

            in_union = ("cet6" in tags) or ("ky" in tags)
            is_clean_alpha = bool(re.match(r"^[a-z]{2,}$", wl))
            is_leak_patch = is_clean_alpha and (
                (wl in MANDATORY_PATCH_WORDS)
                or ("cet4" in tags)
                or ("ielts" in tags and 0 < frq <= 5000)
            )

            if in_union or is_leak_patch:
                if wl not in selected:
                    selected[wl] = {
                        "word": raw_word,
                        "wl": wl,
                        "phonetic": (row.get("phonetic") or "").strip(),
                        "definition": (row.get("definition") or "").strip(),
                        "translation": trans,
                        "exchange": (row.get("exchange") or "").strip(),
                        "bnc": bnc,
                        "frq": frq,
                        "tags": sorted(tags),
                        "is_cet6": "cet6" in tags,
                        "is_ky": "ky" in tags or wl in MANDATORY_PATCH_WORDS,
                        "is_patch": not in_union,
                    }
            elif is_clean_alpha and 0 < frq <= 15000 and wl not in fallback_pool:
                defs, _, prim = parse_ecdict_translation(trans)
                fallback_pool[wl] = {
                    "word": raw_word,
                    "wl": wl,
                    "primary_pos": prim,
                    "pos_set": {d["pos"] for d in defs},
                    "frq": frq,
                }

    # Deterministic ordering: alphabetical by lowercase headword
    ordered_words = sorted(selected.keys())
    return ordered_words, selected, fallback_pool


def load_oewn(
    oewn_zip: pathlib.Path,
    vocab_set: set[str],
) -> tuple[
    dict[str, set[str]],
    dict[str, set[str]],
    dict[str, set[str]],
    dict[str, dict[str, str]],
]:
    sense_to_lemma: dict[str, str] = {}
    raw_derivs: list[tuple[str, str]] = []
    raw_ants: list[tuple[str, str]] = []
    derivation_edges: dict[str, set[str]] = collections.defaultdict(set)
    antonym_edges: dict[str, set[str]] = collections.defaultdict(set)
    syn_edges: dict[str, set[str]] = collections.defaultdict(set)
    oewn_ipa: dict[str, dict[str, str]] = {}

    with zipfile.ZipFile(oewn_zip) as z:
        entry_files = [n for n in z.namelist() if n.startswith("src/yaml/entries-") and n.endswith(".json")]
        synset_files = [
            n for n in z.namelist()
            if n.startswith("src/yaml/")
            and not n.split("/")[-1].startswith("entries-")
            and n.endswith(".json")
            and not n.endswith("frames.json")
        ]

        for ef in entry_files:
            data = json.loads(z.read(ef).decode("utf-8"))
            for lemma, pos_dict in data.items():
                wl = lemma.strip().lower()
                if not isinstance(pos_dict, dict):
                    continue
                for pdata in pos_dict.values():
                    if not isinstance(pdata, dict):
                        continue
                    if wl in vocab_set:
                        for pron in pdata.get("pronunciation", []):
                            val = (pron.get("value") or "").strip("/[] ")
                            var = (pron.get("variety") or "").upper()
                            if not val:
                                continue
                            slot = oewn_ipa.setdefault(wl, {})
                            if var == "US" and "us" not in slot:
                                slot["us"] = val
                            elif var == "GB" and "uk" not in slot:
                                slot["uk"] = val
                            elif not var and "gen" not in slot:
                                slot["gen"] = val
                    for s in pdata.get("sense", []):
                        sid = s.get("id")
                        if sid:
                            sense_to_lemma[sid] = wl
                        for ds in s.get("derivation", []):
                            raw_derivs.append((wl, ds))
                        for as_ in s.get("antonym", []):
                            raw_ants.append((wl, as_))

        for wl, ds in raw_derivs:
            tgt = sense_to_lemma.get(ds)
            if tgt and tgt != wl and (wl in vocab_set or tgt in vocab_set):
                derivation_edges[wl].add(tgt)
                derivation_edges[tgt].add(wl)
        for wl, as_ in raw_ants:
            tgt = sense_to_lemma.get(as_)
            if tgt and tgt != wl and (wl in vocab_set or tgt in vocab_set):
                antonym_edges[wl].add(tgt)
                antonym_edges[tgt].add(wl)

        for sf in synset_files:
            data = json.loads(z.read(sf).decode("utf-8"))
            if not isinstance(data, dict):
                continue
            for sdata in data.values():
                if not isinstance(sdata, dict):
                    continue
                ms = [m.strip().lower() for m in sdata.get("members", [])]
                in_v = [m for m in ms if m in vocab_set]
                if len(in_v) >= 2:
                    for a in in_v:
                        for b in in_v:
                            if a != b:
                                syn_edges[a].add(b)

    return derivation_edges, syn_edges, antonym_edges, oewn_ipa


def build_family_roots(
    vocab_words: list[str],
    vocab_set: set[str],
    derivation_edges: dict[str, set[str]],
) -> dict[str, str]:
    """OEWN 1-hop derivation Union-Find + conservative affix-stripping fallback."""
    parent = {w: w for w in vocab_words}

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def unite(a: str, b: str) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            if (len(ra), ra) <= (len(rb), rb):
                parent[rb] = ra
            else:
                parent[ra] = rb

    for w in vocab_words:
        for d in derivation_edges.get(w, ()):
            if d in vocab_set:
                unite(w, d)

    # Affix-stripping fallback on singletons
    groups = collections.defaultdict(list)
    for w in vocab_words:
        groups[find(w)].append(w)

    for w in vocab_words:
        if len(groups[find(w)]) == 1 and w.isalpha() and len(w) >= 6:
            for suf in DERIV_SUFFIXES:
                if w.endswith(suf) and len(w) - len(suf) >= 4:
                    stem = w[:-len(suf)]
                    cands = [stem, stem + "e"]
                    if stem.endswith("i") and len(stem) >= 4:
                        cands.append(stem[:-1] + "y")
                    if len(stem) >= 4 and stem[-1] == stem[-2]:
                        cands.append(stem[:-1])
                    matched = next((c for c in cands if c in vocab_set and c != w), None)
                    if matched:
                        unite(w, matched)
                        break

    return {w: find(w) for w in vocab_words}


def load_etymology_sa(
    etym_gz: pathlib.Path,
    vocab_words: list[str],
    vocab_set: set[str],
) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
    """Extracts CC BY-SA 3.0 anchors from droher/etymology-db and non-PIE Latin/Greek spread keys."""
    en_edges: dict[str, list[tuple[str, str, str]]] = collections.defaultdict(list)
    graph: dict[tuple[str, str], list[tuple[str, str, str]]] = collections.defaultdict(list)

    with gzip.open(etym_gz, "rt", encoding="utf-8", errors="replace", newline="") as f:
        for row in csv.DictReader(f):
            lang = row.get("lang", "")
            term = (row.get("term") or "").strip()
            rlang = row.get("related_lang", "")
            rterm = (row.get("related_term") or "").strip()
            rel = row.get("reltype", "")
            if not term or not rterm:
                continue
            if lang == "English":
                tl = term.lower()
                if tl in vocab_set:
                    en_edges[tl].append((rel, rlang, rterm))
                    if len(graph[("English", tl)]) < 12:
                        graph[("English", tl)].append((rel, rlang, rterm))
            elif lang in ANCESTOR_LANGS and (rel in ORIGIN_RELS or rel in MORPH_RELS):
                if len(graph[(lang, term)]) < 8:
                    graph[(lang, term)].append((rel, rlang, rterm))

    etym_records: dict[str, dict[str, Any]] = {}
    root_clusters: dict[str, set[str]] = collections.defaultdict(set)
    word_root_candidates: dict[str, list[str]] = {}

    for w in vocab_words:
        edges = en_edges.get(w, [])
        if not edges:
            continue

        # 3-hop BFS stopping strictly at Latin / Ancient Greek content roots (NO PIE!)
        visited = {("English", w)}
        parent_map: dict[tuple[str, str], tuple[str, str] | None] = {("English", w): None}
        q: collections.deque[tuple[str, str, int]] = collections.deque([("English", w, 0)])
        best_chain: list[str] = []
        origin_lang = ""
        classical_keys: list[str] = []

        while q and len(visited) < 36:
            cur_l, cur_t, depth = q.popleft()
            if cur_l in CLASSICAL_LANGS:
                if not origin_lang:
                    origin_lang = "Ancient Greek" if "Greek" in cur_l else "Latin"
                if not best_chain:
                    node: tuple[str, str] | None = (cur_l, cur_t)
                    path = []
                    while node is not None:
                        path.append(f"{node[0]}:{node[1]}")
                        node = parent_map.get(node)
                    best_chain = list(reversed(path))
                norm_root = strip_diacritics_ascii(cur_t).strip("-*")
                if len(norm_root) >= 3 and norm_root not in SKIP_CLASSICAL_ROOTS and not norm_root.startswith("*"):
                    lang_prefix = "grk" if "Greek" in cur_l else "lat"
                    key = f"{lang_prefix}:{norm_root}"
                    if key not in classical_keys:
                        classical_keys.append(key)
                        root_clusters[key].add(w)
            if depth >= 3:
                continue
            for rel, rlang, rterm in graph.get((cur_l, cur_t), ()):
                if rlang == "Proto-Indo-European":
                    continue
                if rel in ORIGIN_RELS or rel in ("has_root", "has_prefix_with_root", "has_suffix_with_root"):
                    nxt = (rlang, rterm)
                    if nxt not in visited:
                        visited.add(nxt)
                        parent_map[nxt] = (cur_l, cur_t)
                        q.append((rlang, rterm, depth + 1))

        if not origin_lang and edges:
            origin_lang = edges[0][1]

        morph_parts = [
            {"part": rterm, "rel": rel, "lang": rlang}
            for rel, rlang, rterm in edges
            if rel in MORPH_RELS
        ][:8]

        raw_en_summary = " → ".join(best_chain) if best_chain else "; ".join(
            f"{rel} {rlang}:{rterm}" for rel, rlang, rterm in edges[:6]
        )

        word_root_candidates[w] = classical_keys
        etym_records[w] = {
            "origin_lang": origin_lang or "English",
            "morphemes_json": json.dumps(morph_parts, ensure_ascii=False) if morph_parts else None,
            "etymology_chain_json": None,  # Populated by agent enrichment (mora-enrich-v1)
            "raw_etymology_en": raw_en_summary[:500],
            "root_key": classical_keys[0] if classical_keys else None,
            "source": "etymology-db",
            "license_tag": "CC-BY-SA-3.0",
        }

    # Filter oversized classical root buckets (> 20 words) to prevent over-broad sibling collisions
    spread_keys: dict[str, str] = {}
    for w, cands in word_root_candidates.items():
        chosen = next((k for k in cands if 2 <= len(root_clusters[k]) <= 20), None)
        if chosen:
            spread_keys[w] = chosen

    return etym_records, spread_keys


def load_examples(
    tatoeba_dir: pathlib.Path,
    vocab_data: dict[str, dict[str, Any]],
) -> dict[str, list[dict[str, Any]]]:
    """Loads Tatoeba (CC-BY-2.0) + WikiMatrix (CC-BY-SA-4.0), converts to Simplified Chinese, scores & keeps top 2."""
    form_to_words: dict[str, set[str]] = collections.defaultdict(set)
    for wl, rec in vocab_data.items():
        ex = parse_exchange(rec["exchange"])
        for fm in collect_inflection_forms(wl, ex):
            form_to_words[fm].add(wl)

    raw_pairs: list[tuple[str, str, str, str]] = []  # (en, zh, source, license_tag)

    mt_zip = tatoeba_dir / "cmn-eng.zip"
    if mt_zip.exists():
        with zipfile.ZipFile(mt_zip) as z:
            for line in z.read("cmn.txt").decode("utf-8").splitlines():
                parts = line.split("\t")
                if len(parts) >= 2 and parts[0].strip() and parts[1].strip():
                    raw_pairs.append((parts[0].strip(), parts[1].strip(), "tatoeba", "CC-BY-2.0"))

    for fname, src, lic in [
        ("hf_tatoeba_enzh_train.parquet", "tatoeba", "CC-BY-2.0"),
        ("hf_tatoeba_enzh_dev.parquet", "tatoeba", "CC-BY-2.0"),
        ("wikimatrix_enzh_train.parquet", "wikimatrix", "CC-BY-SA-4.0"),
        ("wikimatrix_enzh_dev.parquet", "wikimatrix", "CC-BY-SA-4.0"),
    ]:
        pf = tatoeba_dir / fname
        if pf.exists():
            tbl = pq.read_table(pf)
            cols = tbl.column_names
            for en, zh in zip(tbl[cols[0]].to_pylist(), tbl[cols[1]].to_pylist()):
                if en and zh:
                    raw_pairs.append((str(en).strip(), str(zh).strip(), src, lic))

    # Deduplicate after zh-hans conversion (preserving Tatoeba before WikiMatrix)
    seen_pairs: set[tuple[str, str]] = set()
    # Keep top 2 HQ per word + best fallback if no HQ
    word_hq: dict[str, list[tuple[float, str, str, str, str]]] = collections.defaultdict(list)
    word_fallback: dict[str, tuple[float, str, str, str, str]] = {}

    for en, zh_raw, src, lic in raw_pairs:
        toks = WORD_TOKEN_RE.findall(en)
        wc = len(toks)
        if wc < 5 or wc > 28:
            continue
        matched: set[str] = set()
        for t in toks:
            tl = t.lower()
            if tl in form_to_words:
                matched.update(form_to_words[tl])
        if not matched:
            continue
        zh = zhconv.convert(zh_raw, "zh-hans")
        key = (en.lower(), zh)
        if key in seen_pairs:
            continue
        seen_pairs.add(key)

        sc, passes_hq = score_sentence(en, zh, wc, src)
        item = (sc, en, zh, src, lic)
        for wl in matched:
            if passes_hq:
                lst = word_hq[wl]
                if len(lst) < 2:
                    lst.append(item)
                    lst.sort(key=lambda x: x[0], reverse=True)
                elif sc > lst[-1][0]:
                    lst[-1] = item
                    lst.sort(key=lambda x: x[0], reverse=True)
            else:
                prev = word_fallback.get(wl)
                if prev is None or sc > prev[0]:
                    word_fallback[wl] = item

    selected: dict[str, list[dict[str, Any]]] = {}
    for wl in vocab_data:
        hq = word_hq.get(wl)
        if hq:
            selected[wl] = [
                {
                    "en_text": en,
                    "zh_text": zh,
                    "register_score": sc,
                    "is_primary": 1 if idx == 0 else 0,
                    "source": src,
                    "license_tag": lic,
                    "is_hq": True,
                }
                for idx, (sc, en, zh, src, lic) in enumerate(hq)
            ]
        elif wl in word_fallback:
            sc, en, zh, src, lic = word_fallback[wl]
            if sc >= 45.0:
                selected[wl] = [
                    {
                        "en_text": en,
                        "zh_text": zh,
                        "register_score": sc,
                        "is_primary": 1,
                        "source": src,
                        "license_tag": lic,
                        "is_hq": False,
                    }
                ]
    return selected


def build_distractors(
    vocab_words: list[str],
    word_to_id: dict[str, int],
    word_meta: dict[str, dict[str, Any]],
    syn_edges: dict[str, set[str]],
) -> list[tuple[int, str, int, int, int, float]]:
    """Precomputes Tier 1/2/3 same-POS confusable distractors (guarantees >= 3 per word)."""
    by_pos: dict[str, list[str]] = collections.defaultdict(list)
    by_pos_len: dict[tuple[str, int], list[str]] = collections.defaultdict(list)
    all_alpha: list[str] = []

    for wl in vocab_words:
        if re.match(r"^[a-z]{2,}$", wl):
            all_alpha.append(wl)
            for p in word_meta[wl]["pos_set"]:
                by_pos[p].append(wl)
                by_pos_len[(p, len(wl))].append(wl)

    bg_cache = {wl: char_bigrams(wl) for wl in vocab_words}
    rows: list[tuple[int, str, int, int, int, float]] = []

    for wl in vocab_words:
        wid = word_to_id[wl]
        meta = word_meta[wl]
        pos = meta["primary_pos"] or "n"
        fam = meta["family_root_id"]
        syns = syn_edges.get(wl, set())
        tlen = len(wl)
        t_frq = meta["frq"] or 8000
        t_bg = bg_cache[wl]

        chosen: list[tuple[int, float, int]] = []  # (tier, score, cand_wid)
        used_cands: set[str] = {wl}

        # Tier 1: same POS, length ±2, norm_lev <= 0.45 (not same family, not syn)
        # Fast pre-filter: two words with norm_lev <= 0.45 share at least 1 char bigram (or first/last letter)
        t1_pool: list[str] = []
        for dl in (-2, -1, 0, 1, 2):
            t1_pool.extend(by_pos_len.get((pos, tlen + dl), ()))

        max_d1 = int(tlen * 0.45 + 1.0)
        t1_scored: list[tuple[float, str]] = []
        for cand in t1_pool:
            if cand in used_cands or cand in syns or word_meta[cand]["family_root_id"] == fam:
                continue
            if tlen >= 4 and not (t_bg & bg_cache[cand]):
                continue
            dist = levenshtein(wl, cand)
            norm_lev = dist / max(tlen, len(cand), 1)
            if norm_lev <= 0.45 and dist <= max_d1:
                c_frq = word_meta[cand]["frq"] or 8000
                frq_diff = abs(math.log10(max(t_frq, 1)) - math.log10(max(c_frq, 1)))
                score = (
                    norm_lev
                    - (0.10 if cand[:2] == wl[:2] else 0.0)
                    - (0.08 if cand[-2:] == wl[-2:] else 0.0)
                    + 0.05 * frq_diff
                )
                t1_scored.append((round(score, 4), cand))
        t1_scored.sort()
        for sc, cand in t1_scored[:6]:
            used_cands.add(cand)
            chosen.append((1, sc, word_to_id[cand]))

        # Tier 2: same POS, length ±3, relaxed norm_lev <= 0.65 (only words sharing >=1 bigram or same first letter)
        if len(chosen) < 4:
            t2_pool: list[str] = []
            for dl in (-3, -2, -1, 0, 1, 2, 3):
                t2_pool.extend(by_pos_len.get((pos, tlen + dl), ()))
            t2_scored: list[tuple[float, str]] = []
            for cand in t2_pool:
                if cand in used_cands or cand in syns or word_meta[cand]["family_root_id"] == fam:
                    continue
                if tlen >= 4 and cand[0] != wl[0] and not (t_bg & bg_cache[cand]):
                    continue
                dist = levenshtein(wl, cand)
                norm_lev = dist / max(tlen, len(cand), 1)
                if norm_lev <= 0.65:
                    t2_scored.append((round(norm_lev, 4), cand))
            t2_scored.sort()
            for sc, cand in t2_scored[: max(0, 4 - len(chosen))]:
                used_cands.add(cand)
                chosen.append((2, sc, word_to_id[cand]))

        # Tier 3: same POS (or fallback all_alpha) sorted by bigram Jaccard + length proximity
        if len(chosen) < 3:
            pool = by_pos.get(pos) or all_alpha
            if len(pool) < 5:
                pool = all_alpha
            t3_scored: list[tuple[float, str]] = []
            for cand in pool:
                if cand in used_cands or cand in syns or word_meta[cand]["family_root_id"] == fam:
                    continue
                c_bg = bg_cache[cand]
                union_sz = len(t_bg | c_bg) or 1
                jaccard = len(t_bg & c_bg) / union_sz
                len_pen = abs(len(cand) - tlen) * 0.06
                score = round((1.0 - jaccard) + len_pen, 4)
                t3_scored.append((score, cand))
            t3_scored.sort()
            for sc, cand in t3_scored[: max(0, 3 - len(chosen))]:
                used_cands.add(cand)
                chosen.append((3, sc, word_to_id[cand]))

        for rank, (tier, sc, cand_wid) in enumerate(chosen[:6], 1):
            rows.append((wid, pos, cand_wid, rank, tier, sc))

    return rows


def build_words_db(
    data_dir: pathlib.Path,
    out_dir: pathlib.Path,
    kaikki_cache: pathlib.Path,
    overrides_path: pathlib.Path | None = None,
) -> dict[str, Any]:
    t_start = time.perf_counter()
    out_dir.mkdir(parents=True, exist_ok=True)
    db_path = out_dir / "words.db"
    tmp_path = out_dir / "words.db.tmp"
    if tmp_path.exists():
        tmp_path.unlink()

    print("[1/7] Loading legal ECDICT vocabulary (cet6 ∪ ky + leak patches)...")
    vocab_words, vocab_data, _ = load_ecdict_vocab(data_dir / "ecdict" / "ecdict.csv")
    vocab_set = set(vocab_words)
    word_to_id = {wl: idx for idx, wl in enumerate(vocab_words, 1)}
    print(f"      Selected {len(vocab_words)} words (patch words added: {sum(1 for r in vocab_data.values() if r['is_patch'])})")

    print("[2/7] Loading OEWN 2026 (relations + US/UK IPA) & Kaikki/CMUdict...")
    deriv_edges, syn_edges, ant_edges, oewn_ipa = load_oewn(
        data_dir / "wordnet" / "english-wordnet-2026-json.zip",
        vocab_set,
    )
    kaikki_hyph, kaikki_ipa = load_kaikki_cache(kaikki_cache)
    cmu_dict = cmudict.dict()
    dic_us = pyphen.Pyphen(lang="en_US", left=1, right=2)
    dic_gb = pyphen.Pyphen(lang="en_GB", left=1, right=2)
    overrides: dict[str, str] = {}
    if overrides_path and overrides_path.exists():
        overrides = json.loads(overrides_path.read_text(encoding="utf-8"))

    print("[3/7] Building family_root_id (OEWN 1-hop + affix fallback) & etym_spread_key (non-PIE Latin/Greek)...")
    family_roots = build_family_roots(vocab_words, vocab_set, deriv_edges)
    etym_records, etym_spread_keys = load_etymology_sa(
        data_dir / "kaikki" / "etymology.csv.gz",
        vocab_words,
        vocab_set,
    )

    print("[4/7] Loading & scoring bilingual examples (Tatoeba CC-BY-2.0 + WikiMatrix CC-BY-SA-4.0, zh-hans)...")
    examples_by_word = load_examples(data_dir / "tatoeba", vocab_data)
    hq_example_words = sum(1 for v in examples_by_word.values() if any(e["is_hq"] for e in v))
    print(f"      Examples matched: {len(examples_by_word)} words ({hq_example_words} HQ, {len(vocab_words) - hq_example_words} HQ gap)")

    print("[5/7] Writing words.db tables & FTS5 index...")
    conn = sqlite3.connect(tmp_path)
    cur = conn.cursor()
    create_schema(cur)

    word_meta: dict[str, dict[str, Any]] = {}
    cet6_ids: list[int] = []
    ky_ids: list[int] = []
    combined_ids: list[int] = []
    dual_ipa_count = 0

    for wl in vocab_words:
        wid = word_to_id[wl]
        rec = vocab_data[wl]
        defs, domain_notes, primary_pos = parse_ecdict_translation(rec["translation"])
        ex_dict = parse_exchange(rec["exchange"])
        lemma = ex_dict.get("0", [wl])[0]

        ecdict_uk = rec["phonetic"].translate(IPA_NORM_TABLE).strip("/[] ")
        o_ipa = oewn_ipa.get(wl, {})
        k_ipa = kaikki_ipa.get(wl, {})

        phonetic_uk = (k_ipa.get("uk") or o_ipa.get("uk") or ecdict_uk or o_ipa.get("gen") or "").translate(IPA_NORM_TABLE)
        phonetic_us = (k_ipa.get("us") or o_ipa.get("us") or o_ipa.get("gen") or phonetic_uk).translate(IPA_NORM_TABLE)
        if phonetic_us and phonetic_uk:
            dual_ipa_count += 1

        syl_disp, syl_src = split_syllables_hybrid(wl, dic_us, dic_gb, cmu_dict, kaikki_hyph, overrides)
        fam = family_roots[wl]
        spread_key = etym_spread_keys.get(wl) or fam

        tags_list = list(rec["tags"])
        if rec["is_ky"] and "ky" not in tags_list:
            tags_list.append("ky")
        tags_str = " ".join(sorted(set(tags_list)))

        if rec["is_cet6"]:
            cet6_ids.append(wid)
        if rec["is_ky"]:
            ky_ids.append(wid)
        combined_ids.append(wid)

        word_meta[wl] = {
            "primary_pos": primary_pos,
            "pos_set": {d["pos"] for d in defs} or {primary_pos},
            "family_root_id": fam,
            "frq": rec["frq"],
        }

        cur.execute(
            """
            INSERT INTO words (
              id, word, lemma, phonetic_us, phonetic_uk, syllable_display, syllable_source,
              primary_pos, pos_defs_json, domain_notes_json, exchange_json,
              family_root_id, etym_spread_key, bnc_rank, frq_rank, tags
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                wid,
                rec["word"],
                lemma,
                phonetic_us,
                phonetic_uk,
                syl_disp,
                syl_src,
                primary_pos,
                json.dumps(defs, ensure_ascii=False),
                json.dumps(domain_notes, ensure_ascii=False) if domain_notes else None,
                json.dumps(ex_dict, ensure_ascii=False) if ex_dict else None,
                fam,
                spread_key,
                rec["bnc"],
                rec["frq"],
                tags_str,
            ),
        )
        zh_concat = " ".join(d["zh"] for d in defs)
        cur.execute("INSERT INTO words_fts(rowid, word, zh_text) VALUES (?,?,?)", (wid, wl, zh_concat))

    # Wordbooks
    cur.execute(
        "INSERT INTO wordbooks VALUES ('kaoyan-cet6', '考研 / 六级核心词汇', 'exam', 'builtin', ?)",
        (len(combined_ids),),
    )
    cur.execute(
        "INSERT INTO wordbooks VALUES ('ky', '考研英语核心词汇', 'exam', 'builtin', ?)",
        (len(ky_ids),),
    )
    cur.execute(
        "INSERT INTO wordbooks VALUES ('cet6', '大学英语六级 (CET-6)', 'exam', 'builtin', ?)",
        (len(cet6_ids),),
    )
    cur.executemany("INSERT INTO wordbook_items VALUES ('kaoyan-cet6', ?, ?)", [(wid, i) for i, wid in enumerate(combined_ids, 1)])
    cur.executemany("INSERT INTO wordbook_items VALUES ('ky', ?, ?)", [(wid, i) for i, wid in enumerate(ky_ids, 1)])
    cur.executemany("INSERT INTO wordbook_items VALUES ('cet6', ?, ?)", [(wid, i) for i, wid in enumerate(cet6_ids, 1)])

    # Relations (OEWN CC-BY-4.0)
    rel_rows: list[tuple[int, str, int | None, str, str | None, str, str]] = []
    seen_rel: set[tuple[int, str, str]] = set()
    for wl in vocab_words:
        wid = word_to_id[wl]
        for tgt in sorted(deriv_edges.get(wl, ())):
            if tgt in word_to_id and (wid, "derive", tgt) not in seen_rel:
                seen_rel.add((wid, "derive", tgt))
                rel_rows.append((wid, "derive", word_to_id[tgt], tgt, None, "oewn-2026", "CC-BY-4.0"))
        for tgt in sorted(ant_edges.get(wl, ())):
            if tgt in word_to_id and (wid, "ant", tgt) not in seen_rel:
                seen_rel.add((wid, "ant", tgt))
                rel_rows.append((wid, "ant", word_to_id[tgt], tgt, None, "oewn-2026", "CC-BY-4.0"))
        for tgt in sorted(syn_edges.get(wl, ()))[:6]:
            if tgt in word_to_id and (wid, "syn", tgt) not in seen_rel:
                seen_rel.add((wid, "syn", tgt))
                rel_rows.append((wid, "syn", word_to_id[tgt], tgt, None, "oewn-2026", "CC-BY-4.0"))
    cur.executemany(
        "INSERT INTO word_relations (word_id, rel_type, target_word_id, target_text, meaning_zh, source, license_tag) VALUES (?,?,?,?,?,?,?)",
        rel_rows,
    )

    # Isolated CC-BY-SA-3.0 etymology anchors
    etym_rows = [
        (
            word_to_id[wl],
            er["origin_lang"],
            er["morphemes_json"],
            er["etymology_chain_json"],
            er["raw_etymology_en"],
            er["root_key"],
            er["source"],
            er["license_tag"],
        )
        for wl, er in etym_records.items()
    ]
    cur.executemany(
        """
        INSERT INTO word_etymology_sa (
          word_id, origin_lang, morphemes_json, etymology_chain_json,
          raw_etymology_en, root_key, source, license_tag
        ) VALUES (?,?,?,?,?,?,?,?)
        """,
        etym_rows,
    )

    # Bilingual examples
    ex_rows: list[tuple[int, str, str, str | None, float, int, str, str]] = []
    for wl, exs in examples_by_word.items():
        wid = word_to_id[wl]
        ppos = word_meta[wl]["primary_pos"]
        for ex in exs:
            ex_rows.append((
                wid,
                ex["en_text"],
                ex["zh_text"],
                ppos,
                ex["register_score"],
                ex["is_primary"],
                ex["source"],
                ex["license_tag"],
            ))
    cur.executemany(
        """
        INSERT INTO word_examples (
          word_id, en_text, zh_text, sense_pos, register_score, is_primary, source, license_tag
        ) VALUES (?,?,?,?,?,?,?,?)
        """,
        ex_rows,
    )

    print("[6/7] Precomputing Tier 1/2/3 same-POS confusable distractors...")
    dist_rows = build_distractors(vocab_words, word_to_id, word_meta, syn_edges)
    cur.executemany(
        "INSERT INTO word_distractors (word_id, pos, distractor_word_id, rank, tier, score) VALUES (?,?,?,?,?,?)",
        dist_rows,
    )

    # Metadata & Indexes
    meta_items = [
        ("schema_version", "1"),
        ("built_at_utc", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())),
        ("word_count", str(len(vocab_words))),
        ("licenses", "ECDICT(MIT);OEWN-2026(CC-BY-4.0);CMUdict(BSD-3);Tatoeba(CC-BY-2.0);WikiMatrix(CC-BY-SA-4.0);etymology-db(CC-BY-SA-3.0);MORA-AI"),
    ]
    cur.executemany("INSERT INTO meta VALUES (?,?)", meta_items)

    cur.executescript(
        """
        CREATE INDEX idx_words_family ON words(family_root_id);
        CREATE INDEX idx_words_spread ON words(etym_spread_key);
        CREATE INDEX idx_words_frq ON words(primary_pos, frq_rank);
        CREATE INDEX idx_rel_word ON word_relations(word_id, rel_type);
        CREATE INDEX idx_rel_target ON word_relations(target_word_id) WHERE target_word_id IS NOT NULL;
        CREATE INDEX idx_ex_word ON word_examples(word_id, is_primary DESC, register_score DESC);
        """
    )
    conn.commit()
    cur.execute("VACUUM")

    print("[7/7] Running post-build SQLite integrity & quality assertions...")
    integrity = cur.execute("PRAGMA integrity_check;").fetchone()[0]
    assert integrity == "ok", f"integrity_check failed: {integrity}"

    bad_cyr = cur.execute(
        "SELECT COUNT(*) FROM words WHERE phonetic_us LIKE '%' || char(0x04d9) || '%' OR phonetic_uk LIKE '%' || char(0x04d9) || '%';"
    ).fetchone()[0]
    assert bad_cyr == 0, f"Found {bad_cyr} uncleaned Cyrillic schwa characters"

    under_3_dist = cur.execute(
        """
        SELECT COUNT(*) FROM words w
        WHERE (SELECT COUNT(*) FROM word_distractors d WHERE d.word_id = w.id) < 3;
        """
    ).fetchone()[0]
    assert under_3_dist == 0, f"{under_3_dist} words have fewer than 3 distractors"

    # Benchmark lookup latencies
    t0 = time.perf_counter()
    for _ in range(300):
        cur.execute("SELECT * FROM words WHERE word = ?;", ("deposit",)).fetchone()
    point_ms = (time.perf_counter() - t0) / 300 * 1000.0

    t0 = time.perf_counter()
    for _ in range(100):
        cur.execute("SELECT rowid FROM words_fts WHERE words_fts MATCH ?;", ("存款",)).fetchall()
    fts_ms = (time.perf_counter() - t0) / 100 * 1000.0

    spot = {}
    for sw in ("deposit", "subject", "credit", "present", "compromise"):
        r = cur.execute(
            "SELECT id, word, phonetic_us, phonetic_uk, syllable_display, syllable_source, primary_pos, etym_spread_key FROM words WHERE word = ?;",
            (sw,),
        ).fetchone()
        spot[sw] = dict(zip(("id", "word", "phonetic_us", "phonetic_uk", "syllable_display", "syllable_source", "primary_pos", "etym_spread_key"), r)) if r else None

    conn.close()
    tmp_path.replace(db_path)

    report = {
        "db_path": str(db_path),
        "db_size_mb": round(db_path.stat().st_size / (1024 * 1024), 2),
        "elapsed_s": round(time.perf_counter() - t_start, 2),
        "word_count": len(vocab_words),
        "wordbooks": {"kaoyan-cet6": len(combined_ids), "ky": len(ky_ids), "cet6": len(cet6_ids)},
        "dual_ipa_count": dual_ipa_count,
        "relations_count": len(rel_rows),
        "etymology_sa_count": len(etym_rows),
        "examples_rows_count": len(ex_rows),
        "examples_words_covered": len(examples_by_word),
        "examples_hq_words_covered": hq_example_words,
        "examples_hq_gap_count": len(vocab_words) - hq_example_words,
        "distractor_rows_count": len(dist_rows),
        "words_with_lt3_distractors": under_3_dist,
        "cyrillic_schwa_remaining": bad_cyr,
        "avg_point_lookup_ms": round(point_ms, 4),
        "avg_fts_lookup_ms": round(fts_ms, 4),
        "spot_check": spot,
    }
    (out_dir / "words_build_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


def main() -> int:
    ap = argparse.ArgumentParser(description="Build Mora read-only words.db from legal open-source datasets.")
    ap.add_argument("--data-dir", type=pathlib.Path, default=DEFAULT_DATA_DIR)
    ap.add_argument("--kaikki-cache", type=pathlib.Path, default=DEFAULT_KAIKKI_CACHE)
    ap.add_argument("--out-dir", type=pathlib.Path, default=DEFAULT_OUT_DIR)
    ap.add_argument("--syllable-overrides", type=pathlib.Path, default=None)
    args = ap.parse_args()

    rep = build_words_db(args.data_dir, args.out_dir, args.kaikki_cache, args.syllable_overrides)
    print("\n=== words.db Build Complete ===")
    print(json.dumps(rep, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
