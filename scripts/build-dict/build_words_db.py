"""Production builder & ID-preserving v2 upgrader for Mora read-only `words.db`.

Strictly uses verified legal open-source datasets only:
  - skywind3000/ECDICT (MIT): ecdict.csv, wordroot.txt, resemble.txt
  - globalwordnet/english-wordnet OEWN 2026 (CC BY 4.0)
  - cmusphinx/cmudict (BSD-3-Clause)
  - Kaikki / English Wiktionary local cache (CC BY-SA 4.0)
  - pyphen (MPL-1.1, build-time data generation only)
  - Tatoeba en-zh (CC BY 2.0)
  - WikiMatrix en-zh (CC BY-SA 4.0)
  - droher/etymology-db (CC BY-SA 3.0, isolated table `word_etymology_sa`)

NEVER reads `kylebing`, `kajweb`, `mahavivo`, `Etymonline`, or `OpenSubtitles`.
Zero C-drive writes: outputs land in `--out-dir` (default D:\\MoraData).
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
import shutil
import sqlite3
import time
import unicodedata
import zipfile
from typing import Any

import cmudict
import pyarrow.parquet as pq
import pyphen
import zhconv

from dict_helpers import (
    CURATED_DEF_FIXES,
    EXAM_TAG_SET,
    FREQ_STARS_RULE,
    FUNC_WORDS,
    IPA_NORM_TABLE,
    KNOWN_VARIANT_ANNOTATIONS,
    MANDATORY_PATCH_WORDS,
    WORDBOOK_SPECS,
    build_en_defs_rows,
    compute_freq_stars,
    load_discriminations,
    load_kaikki_en_defs,
    load_oewn_full,
    load_wordroots,
    parse_ecdict_translation,
    resolve_dual_ipa,
    select_curated_phrases,
)

DEFAULT_DATA_DIR = pathlib.Path(r"F:\mora-research\track-a-dict\data")
DEFAULT_KAIKKI_CACHE = pathlib.Path(r"F:\mora-research\track-a-dict\cache\kaikki_230")
DEFAULT_OUT_DIR = pathlib.Path(r"D:\MoraData")

ARPABET_VOWELS = {
    "AA", "AE", "AH", "AO", "AW", "AY", "EH", "ER", "EY", "IH", "IY", "OW", "OY", "UH", "UW",
}

SKIP_CLASSICAL_ROOTS = {
    "a", "ab", "abs", "ad", "ae", "al", "an", "ana", "ante", "anti", "apo", "ar", "as", "at",
    "bi", "cata", "circum", "co", "col", "com", "con", "contra", "cor", "cum",
    "de", "dia", "di", "dis", "e", "ec", "ef", "em", "en", "endo", "epi", "et", "eu", "ex", "extra",
    "hyper", "hypo", "il", "im", "in", "infra", "inter", "intra", "ir", "is",
    "meta", "non", "ob", "oc", "of", "op", "para", "per", "peri", "post", "prae", "pre", "pro",
    "re", "red", "retro", "se", "semi", "sub", "suc", "suf", "sug", "sum", "sup", "super", "supra",
    "sur", "sus", "sym", "syn", "trans", "tra", "ultra", "un",
    "us", "um", "is", "io", "tio", "alis", "aris", "atus", "itas", "osus", "abilis", "ibilis",
    "mentum", "arium", "orium", "icus", "ica", "ium",
}

DERIV_SUFFIXES = (
    "ication", "ization", "isation", "ational", "iveness", "ousness", "fulness",
    "lessly", "ment", "ness", "tion", "sion", "ance", "ence", "able", "ible",
    "less", "ious", "eous", "ical", "ize", "ise", "ify", "ate", "ity", "ive",
    "ous", "ful", "ary", "ory", "ist", "ism", "ant", "ent", "al", "ic", "ly", "er", "or", "ed", "ing",
)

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


def parse_exchange(ex_str: str) -> dict[str, list[str]]:
    ex: dict[str, list[str]] = {}
    for item in (ex_str or "").split("/"):
        if ":" in item:
            k, v = item.split(":", 1)
            k, v = k.strip(), v.strip()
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
    return [sum(1 for p in phones if re.sub(r"\d", "", p) in ARPABET_VOWELS) for phones in phones_list]


def split_syllables_hybrid(
    word: str,
    dic_us: pyphen.Pyphen,
    dic_gb: pyphen.Pyphen,
    cmu_dict: dict[str, list[list[str]]],
    kaikki_hyph: dict[str, list[str]],
    overrides: dict[str, str],
) -> tuple[str, str]:
    wl = word.lower()
    if " " in wl:
        return word, "phrase"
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

    if source == "wikimatrix":
        mid_caps = len(re.findall(r"(?<!^)\b[A-Z][a-z]{2,}\b", en))
        if mid_caps >= 3:
            score -= 8.0
        if "的的" in zh or zh.count("的") >= 5:
            score -= 6.0
    else:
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


def create_schema_v2(cur: sqlite3.Cursor) -> None:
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
          tags TEXT,
          entry_type TEXT NOT NULL DEFAULT 'word',
          freq_stars INTEGER
        );

        CREATE TABLE wordbooks (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          category TEXT,
          source_type TEXT NOT NULL,
          total_count INTEGER NOT NULL,
          source TEXT,
          license TEXT,
          year INTEGER,
          inclusion_rule TEXT,
          entry_type TEXT DEFAULT 'word',
          recommended_order INTEGER DEFAULT 100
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

        CREATE TABLE word_en_defs_sa (
          id INTEGER PRIMARY KEY,
          word_id INTEGER NOT NULL,
          pos TEXT,
          def_en TEXT NOT NULL,
          register TEXT,
          source TEXT NOT NULL,
          license TEXT NOT NULL,
          ord INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE word_discriminations (
          id INTEGER PRIMARY KEY,
          group_key TEXT NOT NULL,
          word_id INTEGER NOT NULL,
          head_words TEXT NOT NULL,
          content_zh TEXT NOT NULL,
          source TEXT NOT NULL,
          license TEXT NOT NULL
        );

        CREATE TABLE word_roots (
          root_key TEXT PRIMARY KEY,
          meaning_en TEXT NOT NULL,
          class TEXT NOT NULL,
          origin TEXT,
          function_en TEXT,
          examples_json TEXT,
          source TEXT NOT NULL,
          license TEXT NOT NULL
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


def ensure_v2_migrations(cur: sqlite3.Cursor) -> None:
    """Safely adds v2 columns & tables to an existing v1 words.db without altering existing rows/IDs."""
    word_cols = {r[1] for r in cur.execute("PRAGMA table_info(words);").fetchall()}
    if "entry_type" not in word_cols:
        cur.execute("ALTER TABLE words ADD COLUMN entry_type TEXT NOT NULL DEFAULT 'word';")
    if "freq_stars" not in word_cols:
        cur.execute("ALTER TABLE words ADD COLUMN freq_stars INTEGER;")

    wb_cols = {r[1] for r in cur.execute("PRAGMA table_info(wordbooks);").fetchall()}
    for col, col_def in [
        ("source", "TEXT"),
        ("license", "TEXT"),
        ("year", "INTEGER"),
        ("inclusion_rule", "TEXT"),
        ("entry_type", "TEXT DEFAULT 'word'"),
        ("recommended_order", "INTEGER DEFAULT 100"),
    ]:
        if col not in wb_cols:
            cur.execute(f"ALTER TABLE wordbooks ADD COLUMN {col} {col_def};")

    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS word_en_defs_sa (
          id INTEGER PRIMARY KEY,
          word_id INTEGER NOT NULL,
          pos TEXT,
          def_en TEXT NOT NULL,
          register TEXT,
          source TEXT NOT NULL,
          license TEXT NOT NULL,
          ord INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS word_discriminations (
          id INTEGER PRIMARY KEY,
          group_key TEXT NOT NULL,
          word_id INTEGER NOT NULL,
          head_words TEXT NOT NULL,
          content_zh TEXT NOT NULL,
          source TEXT NOT NULL,
          license TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS word_roots (
          root_key TEXT PRIMARY KEY,
          meaning_en TEXT NOT NULL,
          class TEXT NOT NULL,
          origin TEXT,
          function_en TEXT,
          examples_json TEXT,
          source TEXT NOT NULL,
          license TEXT NOT NULL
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


def load_ecdict_single_words(ecdict_csv: pathlib.Path) -> dict[str, dict[str, Any]]:
    """Loads ALL ECDICT single words tagged with any exam tag (zk/gk/cet4/cet6/ky/ielts/toefl/gre) + leak patches.

    Also retains raw `definition` & `phonetic` lookup for fallback enrichment.
    """
    selected: dict[str, dict[str, Any]] = {}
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

            in_exam = bool(tags & EXAM_TAG_SET)
            is_patch = wl in MANDATORY_PATCH_WORDS
            if not (in_exam or is_patch):
                continue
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
                    "tags": sorted(tags | ({"ky"} if is_patch else set())),
                }
    return selected


def build_family_roots(
    vocab_words: list[str],
    vocab_set: set[str],
    derivation_edges: dict[str, set[str]],
) -> dict[str, str]:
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
            "etymology_chain_json": None,
            "raw_etymology_en": raw_en_summary[:500],
            "root_key": classical_keys[0] if classical_keys else None,
            "source": "etymology-db",
            "license_tag": "CC-BY-SA-3.0",
        }

    spread_keys: dict[str, str] = {}
    for w, cands in word_root_candidates.items():
        chosen = next((k for k in cands if 2 <= len(root_clusters[k]) <= 20), None)
        if chosen:
            spread_keys[w] = chosen

    return etym_records, spread_keys


def load_examples(
    tatoeba_dir: pathlib.Path,
    target_exchanges: dict[str, str],
) -> dict[str, list[dict[str, Any]]]:
    form_to_words: dict[str, set[str]] = collections.defaultdict(set)
    for wl, ex_str in target_exchanges.items():
        ex = parse_exchange(ex_str)
        for fm in collect_inflection_forms(wl, ex):
            form_to_words[fm].add(wl)

    if not form_to_words:
        return {}

    seen_pairs: set[tuple[str, str]] = set()
    word_hq: dict[str, list[tuple[float, str, str, str, str]]] = collections.defaultdict(list)
    word_fallback: dict[str, tuple[float, str, str, str, str]] = {}

    def process_pair(en: str, zh_raw: str, src: str, lic: str) -> None:
        toks = WORD_TOKEN_RE.findall(en)
        wc = len(toks)
        if wc < 5 or wc > 28:
            return
        matched: set[str] = set()
        for t in toks:
            tl = t.lower()
            if tl in form_to_words:
                matched.update(form_to_words[tl])
        if not matched:
            return
        zh = zhconv.convert(zh_raw, "zh-hans")
        key = (en.lower(), zh)
        if key in seen_pairs:
            return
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

    mt_zip = tatoeba_dir / "cmn-eng.zip"
    if mt_zip.exists():
        with zipfile.ZipFile(mt_zip) as z:
            for line in z.read("cmn.txt").decode("utf-8").splitlines():
                parts = line.split("\t")
                if len(parts) >= 2 and parts[0].strip() and parts[1].strip():
                    process_pair(parts[0].strip(), parts[1].strip(), "tatoeba", "CC-BY-2.0")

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
                    process_pair(str(en).strip(), str(zh).strip(), src, lic)

    selected: dict[str, list[dict[str, Any]]] = {}
    for wl in target_exchanges:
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
                    }
                ]
    return selected


def build_distractors(
    vocab_words: list[str],
    word_to_id: dict[str, int],
    word_meta: dict[str, dict[str, Any]],
    syn_edges: dict[str, set[str]],
) -> list[tuple[int, str, int, int, int, float]]:
    by_pos: dict[str, list[str]] = collections.defaultdict(list)
    by_pos_len: dict[tuple[str, int], list[str]] = collections.defaultdict(list)
    all_alpha: list[str] = []
    skip_targets = set(KNOWN_VARIANT_ANNOTATIONS.keys())

    for wl in vocab_words:
        if wl not in skip_targets and re.match(r"^[a-z]{2,}$", wl):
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

        chosen: list[tuple[int, float, int]] = []
        used_cands: set[str] = {wl}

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


def build_or_upgrade_words_db(
    data_dir: pathlib.Path,
    out_dir: pathlib.Path,
    kaikki_cache: pathlib.Path,
    base_db: pathlib.Path | None = None,
    overrides_path: pathlib.Path | None = None,
    core_phrases_limit: int = 600,
    academic_phrases_limit: int = 800,
) -> dict[str, Any]:
    t_start = time.perf_counter()
    out_dir.mkdir(parents=True, exist_ok=True)
    db_path = out_dir / "words.db"
    tmp_path = out_dir / "words.db.tmp"
    if tmp_path.exists():
        tmp_path.unlink()

    if base_db is not None:
        assert base_db.exists(), f"--base-db not found: {base_db}"
        print(f"[0/8] Copying base DB ({base_db}) -> temp workspace (preserving 100% of existing IDs & audio)...")
        shutil.copy2(base_db, tmp_path)
        conn = sqlite3.connect(tmp_path)
        cur = conn.cursor()
        cur.execute("PRAGMA journal_mode = OFF;")
        cur.execute("PRAGMA synchronous = OFF;")
        cur.execute("PRAGMA temp_store = MEMORY;")
        ensure_v2_migrations(cur)
        existing_rows = cur.execute(
            "SELECT id, word, phonetic_us, phonetic_uk, pos_defs_json, domain_notes_json, "
            "exchange_json, family_root_id, etym_spread_key, bnc_rank, frq_rank, tags, primary_pos "
            "FROM words ORDER BY id;"
        ).fetchall()
        legacy_ids_ordered = [r[0] for r in existing_rows]
        legacy_word_to_id = {r[1].lower(): r[0] for r in existing_rows}
        legacy_kaoyan_cet6_ids = list(legacy_ids_ordered)
        next_id = max(legacy_ids_ordered) + 1
        preserved_agent_etym_ids = {
            r[0] for r in cur.execute("SELECT word_id FROM word_etymology_sa WHERE source = 'agent';").fetchall()
        }
        existing_example_words = {
            r[0] for r in cur.execute("SELECT DISTINCT word_id FROM word_examples;").fetchall()
        }
        existing_rel_keys = {
            (r[0], r[1], r[2].lower())
            for r in cur.execute("SELECT word_id, rel_type, target_text FROM word_relations;").fetchall()
        }
        existing_etym_ids = {r[0] for r in cur.execute("SELECT word_id FROM word_etymology_sa;").fetchall()}
        existing_audio_packs = cur.execute("SELECT key, value FROM meta WHERE key LIKE 'audio_pack:%';").fetchall()
        print(f"      Base DB has {len(existing_rows)} words (next new ID = {next_id}, agent etym={len(preserved_agent_etym_ids)})")
    else:
        conn = sqlite3.connect(tmp_path)
        cur = conn.cursor()
        create_schema_v2(cur)
        existing_rows = []
        legacy_word_to_id = {}
        legacy_kaoyan_cet6_ids = []
        next_id = 1
        preserved_agent_etym_ids = set()
        existing_example_words = set()
        existing_rel_keys = set()
        existing_etym_ids = set()
        existing_audio_packs = []

    print("[1/8] Loading legal ECDICT single words (zk/gk/cet4/cet6/ky/ielts/toefl/gre + 17 patches)...")
    ecdict_words = load_ecdict_single_words(data_dir / "ecdict" / "ecdict.csv")

    # Assign IDs: keep ALL legacy IDs untouched, append new single words alphabetically from next_id
    single_word_to_id: dict[str, int] = dict(legacy_word_to_id)
    new_single_wls: list[str] = []
    for wl in sorted(ecdict_words.keys()):
        if wl not in single_word_to_id:
            single_word_to_id[wl] = next_id
            next_id += 1
            new_single_wls.append(wl)
    all_single_wls = sorted(single_word_to_id.keys())
    all_single_set = set(all_single_wls)
    print(f"      Single words total={len(all_single_wls)} (legacy={len(legacy_word_to_id)}, new={len(new_single_wls)})")

    print("[2/8] Loading OEWN 2026 (CC-BY-4.0), Kaikki cache (CC-BY-SA-4.0), CMUdict (BSD-3), ECDICT roots/resemble (MIT)...")
    oewn = load_oewn_full(data_dir / "wordnet" / "english-wordnet-2026-json.zip", all_single_set)
    kaikki_hyph, kaikki_ipa = load_kaikki_cache(kaikki_cache)
    kaikki_en_defs = load_kaikki_en_defs(kaikki_cache)
    cmu_dict = cmudict.dict()
    dic_us = pyphen.Pyphen(lang="en_US", left=1, right=2)
    dic_gb = pyphen.Pyphen(lang="en_GB", left=1, right=2)
    overrides = json.loads(overrides_path.read_text(encoding="utf-8")) if overrides_path and overrides_path.exists() else {}
    wordroots_rows = load_wordroots(data_dir / "ecdict" / "wordroot.txt")

    # Build shared IPA lookup pool from existing DB + ECDICT + OEWN + Kaikki + CMUdict
    ipa_lookup_pool: dict[str, tuple[str, str]] = {}
    for r in existing_rows:
        wl_r, pus, puk = r[1].lower(), (r[2] or "").strip(), (r[3] or "").strip()
        if pus and puk:
            ipa_lookup_pool[wl_r] = (pus, puk)
    for wl in all_single_wls:
        if wl not in ipa_lookup_pool:
            ec_raw = ecdict_words.get(wl, {}).get("phonetic", "")
            u, k = resolve_dual_ipa(wl, ec_raw, kaikki_ipa, oewn["oewn_ipa"], cmu_dict, None)
            if u and k:
                ipa_lookup_pool[wl] = (u, k)

    print("[3/8] Selecting clean phrases (phrases-core ~600 + phrases-academic ~800)...")
    single_frq_map = {
        wl: (ecdict_words[wl]["frq"] if wl in ecdict_words else 0)
        for wl in all_single_wls
    }
    for r in existing_rows:
        wl_r = r[1].lower()
        if not single_frq_map.get(wl_r) and r[10]:
            single_frq_map[wl_r] = int(r[10])

    core_phrases, acad_phrases = select_curated_phrases(
        data_dir / "ecdict" / "ecdict.csv",
        data_dir / "tatoeba",
        oewn["oewn_phrases"],
        single_word_to_id,
        single_frq_map,
        core_limit=core_phrases_limit,
        academic_limit=academic_phrases_limit,
    )
    all_phrases = core_phrases + acad_phrases
    phrase_to_id: dict[str, int] = {}
    for ph in all_phrases:
        wl = ph["wl"]
        if wl not in phrase_to_id:
            phrase_to_id[wl] = next_id
            next_id += 1
    print(f"      Selected phrases: core={len(core_phrases)}, academic={len(acad_phrases)}, total={len(all_phrases)}")

    print("[4/8] Updating legacy P0 defects + inserting new single words & phrases...")
    word_meta: dict[str, dict[str, Any]] = {}
    dual_ipa_single_fixed = 0
    empty_defs_fixed = 0

    # 4a. Patch existing legacy rows in place (100% ID preservation!)
    for r in existing_rows:
        wid, raw_w, pus, puk, pj, dn_j, ex_j, fam, spread, bnc_r, frq_r, tags_s, ppos = r
        wl = raw_w.lower()
        pus_s, puk_s = (pus or "").strip(), (puk or "").strip()
        dom_notes = json.loads(dn_j) if dn_j else []
        defs = json.loads(pj) if pj else []
        new_lemma = None
        new_ppos = ppos

        # Fix 9 empty pos_defs_json P0 words (always keep existing domain_notes_json!)
        if wl in CURATED_DEF_FIXES or not defs:
            ec_tr = ecdict_words.get(wl, {}).get("translation", "")
            fixed_defs, parsed_notes, fixed_ppos = parse_ecdict_translation(ec_tr, wl)
            if wl in CURATED_DEF_FIXES:
                new_ppos, fixed_defs = CURATED_DEF_FIXES[wl]
                defs = [dict(d) for d in fixed_defs]
            elif fixed_defs:
                defs = fixed_defs
                new_ppos = fixed_ppos
            if not dom_notes and parsed_notes:
                dom_notes = parsed_notes
            empty_defs_fixed += 1

        # Annotate reservior / uptodate without deleting IDs
        if wl in KNOWN_VARIANT_ANNOTATIONS:
            info = KNOWN_VARIANT_ANNOTATIONS[wl]
            new_lemma = info["canonical"]
            if info["note"] not in dom_notes:
                dom_notes.append(info["note"])

        # Fix missing dual IPA (all 22 words!)
        if not pus_s or not puk_s:
            ec_ph = ecdict_words.get(wl, {}).get("phonetic", "")
            new_us, new_uk = resolve_dual_ipa(wl, ec_ph, kaikki_ipa, oewn["oewn_ipa"], cmu_dict, ipa_lookup_pool)
            pus_s = pus_s or new_us
            puk_s = puk_s or new_uk
            if pus_s and puk_s:
                dual_ipa_single_fixed += 1
                ipa_lookup_pool[wl] = (pus_s, puk_s)

        stars = compute_freq_stars(frq_r, bnc_r)
        cur.execute(
            """
            UPDATE words SET
              lemma = COALESCE(?, lemma),
              phonetic_us = ?,
              phonetic_uk = ?,
              primary_pos = ?,
              pos_defs_json = ?,
              domain_notes_json = ?,
              entry_type = 'word',
              freq_stars = ?
            WHERE id = ?;
            """,
            (
                new_lemma,
                pus_s,
                puk_s,
                new_ppos,
                json.dumps(defs, ensure_ascii=False),
                json.dumps(dom_notes, ensure_ascii=False) if dom_notes else None,
                stars,
                wid,
            ),
        )
        word_meta[wl] = {
            "primary_pos": new_ppos or "n",
            "pos_set": {d["pos"] for d in defs} or {new_ppos or "n"},
            "family_root_id": fam or wl,
            "frq": int(frq_r or 0),
        }

    # 4b. Compute family roots & etymology anchors for new single words (and fresh build)
    print("[5/8] Computing family roots, etymology-db anchors (CC-BY-SA-3.0) & bilingual examples...")
    family_roots = build_family_roots(all_single_wls, all_single_set, oewn["derivation_edges"])
    etym_targets = new_single_wls if base_db is not None else all_single_wls
    etym_records, etym_spread_keys = load_etymology_sa(
        data_dir / "kaikki" / "etymology.csv.gz",
        etym_targets,
        all_single_set,
    )

    # Insert new single words (IDs strictly >= 6560!)
    new_single_exchanges: dict[str, str] = {}
    for wl in new_single_wls:
        wid = single_word_to_id[wl]
        rec = ecdict_words[wl]
        defs, dom_notes, ppos = parse_ecdict_translation(rec["translation"], wl)
        ex_dict = parse_exchange(rec["exchange"])
        lemma = ex_dict.get("0", [wl])[0]
        pus, puk = resolve_dual_ipa(wl, rec["phonetic"], kaikki_ipa, oewn["oewn_ipa"], cmu_dict, ipa_lookup_pool)
        if pus and puk:
            ipa_lookup_pool[wl] = (pus, puk)
        syl_disp, syl_src = split_syllables_hybrid(wl, dic_us, dic_gb, cmu_dict, kaikki_hyph, overrides)
        fam = family_roots[wl]
        spread_key = etym_spread_keys.get(wl) or fam
        stars = compute_freq_stars(rec["frq"], rec["bnc"])
        tags_str = " ".join(sorted(set(rec["tags"])))

        cur.execute(
            """
            INSERT INTO words (
              id, word, lemma, phonetic_us, phonetic_uk, syllable_display, syllable_source,
              primary_pos, pos_defs_json, domain_notes_json, exchange_json,
              family_root_id, etym_spread_key, bnc_rank, frq_rank, tags, entry_type, freq_stars
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'word', ?);
            """,
            (
                wid,
                rec["word"],
                lemma,
                pus,
                puk,
                syl_disp,
                syl_src,
                ppos,
                json.dumps(defs, ensure_ascii=False),
                json.dumps(dom_notes, ensure_ascii=False) if dom_notes else None,
                json.dumps(ex_dict, ensure_ascii=False) if ex_dict else None,
                fam,
                spread_key,
                rec["bnc"],
                rec["frq"],
                tags_str,
                stars,
            ),
        )
        new_single_exchanges[wl] = rec["exchange"]
        word_meta[wl] = {
            "primary_pos": ppos,
            "pos_set": {d["pos"] for d in defs} or {ppos},
            "family_root_id": fam,
            "frq": rec["frq"],
        }

    # Insert phrases (entry_type='phrase')
    for ph in all_phrases:
        wl = ph["wl"]
        wid = phrase_to_id[wl]
        pus, puk = resolve_dual_ipa(wl, "", kaikki_ipa, oewn["oewn_ipa"], cmu_dict, ipa_lookup_pool)
        cur.execute(
            """
            INSERT INTO words (
              id, word, lemma, phonetic_us, phonetic_uk, syllable_display, syllable_source,
              primary_pos, pos_defs_json, domain_notes_json, exchange_json,
              family_root_id, etym_spread_key, bnc_rank, frq_rank, tags, entry_type, freq_stars
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'phrase', ?);
            """,
            (
                wid,
                wl,
                wl,
                pus,
                puk,
                wl,
                "phrase",
                ph["primary_pos"],
                json.dumps(ph["defs"], ensure_ascii=False),
                json.dumps(ph["domain_notes"], ensure_ascii=False) if ph["domain_notes"] else None,
                None,
                wl,
                wl,
                0,
                0,
                " ".join(ph["tags"] + [ph["book"]]),
                ph["freq_stars"],
            ),
        )

    # Insert etymology_sa ONLY for words not already in DB (NEVER overwrite agent rows!)
    etym_insert_rows = []
    for wl, er in etym_records.items():
        wid = single_word_to_id[wl]
        if wid in preserved_agent_etym_ids or wid in existing_etym_ids:
            continue
        etym_insert_rows.append((
            wid, er["origin_lang"], er["morphemes_json"], er["etymology_chain_json"],
            er["raw_etymology_en"], er["root_key"], er["source"], er["license_tag"],
        ))
    cur.executemany(
        """
        INSERT INTO word_etymology_sa (
          word_id, origin_lang, morphemes_json, etymology_chain_json,
          raw_etymology_en, root_key, source, license_tag
        ) VALUES (?,?,?,?,?,?,?,?);
        """,
        etym_insert_rows,
    )

    # Load bilingual examples for new single words (and any fresh-build words)
    new_examples_map = load_examples(data_dir / "tatoeba", new_single_exchanges)
    ex_insert_rows: list[tuple[int, str, str | None, str | None, float, int, str, str]] = []
    for wl, exs in new_examples_map.items():
        wid = single_word_to_id[wl]
        ppos = word_meta[wl]["primary_pos"]
        for ex in exs:
            ex_insert_rows.append((wid, ex["en_text"], ex["zh_text"], ppos, ex["register_score"], ex["is_primary"], ex["source"], ex["license_tag"]))

    # OEWN English usage example fallback for ANY single word still lacking examples
    for wl in all_single_wls:
        wid = single_word_to_id[wl]
        if wid in existing_example_words or wl in new_examples_map:
            continue
        wn_exs = oewn["oewn_examples"].get(wl)
        if wn_exs:
            epos, een = wn_exs[0]
            if len(een) >= 8:
                disp = een[0].upper() + een[1:]
                if disp[-1] not in ".?!":
                    disp += "."
                ex_insert_rows.append((wid, disp, None, epos, 55.0, 1, "oewn-2026", "CC-BY-4.0"))

    # Phrase examples
    for ph in all_phrases:
        wid = phrase_to_id[ph["wl"]]
        for ex in ph["selected_examples"]:
            ex_insert_rows.append((wid, ex["en_text"], ex["zh_text"], ph["primary_pos"], ex["register_score"], ex["is_primary"], ex["source"], ex["license_tag"]))

    cur.executemany(
        """
        INSERT INTO word_examples (
          word_id, en_text, zh_text, sense_pos, register_score, is_primary, source, license_tag
        ) VALUES (?,?,?,?,?,?,?,?);
        """,
        ex_insert_rows,
    )

    # 6. Populate word_en_defs_sa (ALL words + phrases), word_discriminations, word_roots
    print("[6/8] Populating word_en_defs_sa, word_discriminations, word_roots & word_relations...")
    cur.execute("DELETE FROM word_en_defs_sa;")
    en_defs_rows: list[tuple[int, str | None, str, str | None, str, str, int]] = []
    for wl in all_single_wls:
        wid = single_word_to_id[wl]
        ec_def = ecdict_words.get(wl, {}).get("definition", "")
        en_defs_rows.extend(build_en_defs_rows(wid, wl, "word", oewn["oewn_defs"], oewn["oewn_phrases"], kaikki_en_defs, ec_def))
    for ph in all_phrases:
        wid = phrase_to_id[ph["wl"]]
        en_defs_rows.extend(build_en_defs_rows(wid, ph["wl"], "phrase", oewn["oewn_defs"], oewn["oewn_phrases"], kaikki_en_defs, ph["definition"]))
    cur.executemany(
        "INSERT INTO word_en_defs_sa (word_id, pos, def_en, register, source, license, ord) VALUES (?,?,?,?,?,?,?);",
        en_defs_rows,
    )

    cur.execute("DELETE FROM word_roots;")
    cur.executemany(
        "INSERT INTO word_roots (root_key, meaning_en, class, origin, function_en, examples_json, source, license) VALUES (?,?,?,?,?,?,?,?);",
        wordroots_rows,
    )

    discrim_rows = load_discriminations(data_dir / "ecdict" / "resemble.txt", single_word_to_id)
    cur.execute("DELETE FROM word_discriminations;")
    cur.executemany(
        "INSERT INTO word_discriminations (group_key, word_id, head_words, content_zh, source, license) VALUES (?,?,?,?,?,?);",
        discrim_rows,
    )

    # Incremental word_relations: add OEWN derive/syn/ant + variant_of + phrase colloc links
    rel_insert_rows: list[tuple[int, str, int | None, str, str | None, str, str]] = []
    for wl in all_single_wls:
        wid = single_word_to_id[wl]
        for tgt in sorted(oewn["derivation_edges"].get(wl, ())):
            if tgt in single_word_to_id and (wid, "derive", tgt) not in existing_rel_keys:
                existing_rel_keys.add((wid, "derive", tgt))
                rel_insert_rows.append((wid, "derive", single_word_to_id[tgt], tgt, None, "oewn-2026", "CC-BY-4.0"))
        for tgt in sorted(oewn["antonym_edges"].get(wl, ())):
            if tgt in single_word_to_id and (wid, "ant", tgt) not in existing_rel_keys:
                existing_rel_keys.add((wid, "ant", tgt))
                rel_insert_rows.append((wid, "ant", single_word_to_id[tgt], tgt, None, "oewn-2026", "CC-BY-4.0"))
        for tgt in sorted(oewn["syn_edges"].get(wl, ()))[:6]:
            if tgt in single_word_to_id and (wid, "syn", tgt) not in existing_rel_keys:
                existing_rel_keys.add((wid, "syn", tgt))
                rel_insert_rows.append((wid, "syn", single_word_to_id[tgt], tgt, None, "oewn-2026", "CC-BY-4.0"))

    # Variant/typo pointers (reservior -> reservoir, uptodate -> up-to-date)
    for bad_w, info in KNOWN_VARIANT_ANNOTATIONS.items():
        canon = info["canonical"]
        if bad_w in single_word_to_id and canon in single_word_to_id:
            bwid, cwid = single_word_to_id[bad_w], single_word_to_id[canon]
            if (bwid, "variant_of", canon) not in existing_rel_keys:
                existing_rel_keys.add((bwid, "variant_of", canon))
                rel_insert_rows.append((bwid, "variant_of", cwid, canon, info["note"], "mora-qa", "MORA-INTERNAL"))

    # Collocation links (single word -> phrase target_word_id, cap 12 per word)
    colloc_per_word: dict[int, int] = collections.Counter()
    for ph in all_phrases:
        ph_wl = ph["wl"]
        ph_wid = phrase_to_id[ph_wl]
        meaning_zh = ph["defs"][0]["zh"][:80] if ph["defs"] else None
        for tok in ph_wl.split():
            if tok in FUNC_WORDS or tok not in single_word_to_id:
                continue
            swid = single_word_to_id[tok]
            if colloc_per_word[swid] >= 12:
                continue
            if (swid, "colloc", ph_wl) not in existing_rel_keys:
                existing_rel_keys.add((swid, "colloc", ph_wl))
                colloc_per_word[swid] += 1
                rel_insert_rows.append((swid, "colloc", ph_wid, ph_wl, meaning_zh, "ecdict+oewn", "MIT;CC-BY-4.0"))

    cur.executemany(
        "INSERT INTO word_relations (word_id, rel_type, target_word_id, target_text, meaning_zh, source, license_tag) VALUES (?,?,?,?,?,?,?);",
        rel_insert_rows,
    )

    # 7. Rebuild wordbooks (11 transparent books!) + wordbook_items
    print("[7/8] Building 11 transparent wordbooks, distractors & FTS5 index...")
    book_members: dict[str, list[int]] = {spec["id"]: [] for spec in WORDBOOK_SPECS}

    if base_db is not None:
        # Preserve exact 6,559 legacy kaoyan-cet6 book membership
        book_members["kaoyan-cet6"] = list(legacy_kaoyan_cet6_ids)
    else:
        book_members["kaoyan-cet6"] = [
            single_word_to_id[wl]
            for wl in all_single_wls
            if set(ecdict_words.get(wl, {}).get("tags", ())) & {"cet6", "ky", "cet4"}
            or wl in MANDATORY_PATCH_WORDS
        ]

    # Single-word exam books ordered deterministically by freq_rank ascending (0 last), then id
    def sort_key_wid(wid: int, wl: str) -> tuple[int, int, str]:
        frq = word_meta[wl]["frq"]
        return (frq if frq > 0 else 999999, wid, wl)

    single_sorted = sorted(((single_word_to_id[wl], wl) for wl in all_single_wls), key=lambda p: sort_key_wid(p[0], p[1]))
    typo_set = set(KNOWN_VARIANT_ANNOTATIONS.keys())

    # Preserve existing ky/cet6 memberships faithfully + fill exam books strictly from ECDICT tags
    for wid, wl in single_sorted:
        rec = ecdict_words.get(wl)
        tags = set(rec["tags"]) if rec else set()
        if base_db is not None and not tags:
            row_t = cur.execute("SELECT tags FROM words WHERE id = ?;", (wid,)).fetchone()
            tags = set((row_t[0] or "").split()) if row_t else set()

        if "ky" in tags or wl in MANDATORY_PATCH_WORDS:
            book_members["ky"].append(wid)
        if "cet6" in tags:
            book_members["cet6"].append(wid)
        if "cet4" in tags and wl not in typo_set:
            book_members["cet4"].append(wid)
        if "gk" in tags:
            book_members["gk"].append(wid)
        if "zk" in tags:
            book_members["zk"].append(wid)
        if "ielts" in tags:
            book_members["ielts"].append(wid)
        if "toefl" in tags:
            book_members["toefl"].append(wid)
        if "gre" in tags:
            book_members["gre"].append(wid)

    # Ensure reservoir & up-to-date replace reservior/uptodate inside cet4
    for bad_w, info in KNOWN_VARIANT_ANNOTATIONS.items():
        cwid = single_word_to_id.get(info["canonical"])
        if cwid is not None and cwid not in book_members["cet4"]:
            book_members["cet4"].append(cwid)

    book_members["phrases-core"] = [phrase_to_id[p["wl"]] for p in core_phrases]
    book_members["phrases-academic"] = [phrase_to_id[p["wl"]] for p in acad_phrases]

    cur.execute("DELETE FROM wordbooks;")
    cur.execute("DELETE FROM wordbook_items;")
    for spec in WORDBOOK_SPECS:
        bid = spec["id"]
        ids = book_members[bid]
        cur.execute(
            """
            INSERT INTO wordbooks (
              id, name, category, source_type, total_count,
              source, license, year, inclusion_rule, entry_type, recommended_order
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?);
            """,
            (
                bid, spec["name"], spec["category"], spec["source_type"], len(ids),
                spec["source"], spec["license"], spec["year"], spec["inclusion_rule"],
                spec["entry_type"], spec["recommended_order"],
            ),
        )
        cur.executemany(
            "INSERT INTO wordbook_items (book_id, word_id, ord) VALUES (?,?,?);",
            [(bid, wid, idx) for idx, wid in enumerate(ids, 1)],
        )

    # Recompute distractors cleanly for ALL single words
    cur.execute("DELETE FROM word_distractors;")
    dist_rows = build_distractors(all_single_wls, single_word_to_id, word_meta, oewn["syn_edges"])
    cur.executemany(
        "INSERT INTO word_distractors (word_id, pos, distractor_word_id, rank, tier, score) VALUES (?,?,?,?,?,?);",
        dist_rows,
    )

    # Rebuild FTS5 index cleanly across ALL single words + phrases
    cur.execute("DROP TABLE IF EXISTS words_fts;")
    cur.execute("CREATE VIRTUAL TABLE words_fts USING fts5(word, zh_text, content='');")
    fts_rows = []
    for wid, w_text, pj in cur.execute("SELECT id, word, pos_defs_json FROM words ORDER BY id;").fetchall():
        defs = json.loads(pj)
        zh_concat = " ".join(d.get("zh", "") for d in defs)
        fts_rows.append((wid, w_text.lower(), zh_concat))
    cur.executemany("INSERT INTO words_fts(rowid, word, zh_text) VALUES (?,?,?);", fts_rows)

    # Update meta (preserving audio_pack:* keys)
    cur.execute("DELETE FROM meta WHERE key NOT LIKE 'audio_pack:%';")
    total_entries = len(all_single_wls) + len(all_phrases)
    meta_items = [
        ("schema_version", "2"),
        ("built_at_utc", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())),
        ("word_count", str(total_entries)),
        ("single_word_count", str(len(all_single_wls))),
        ("phrase_count", str(len(all_phrases))),
        ("wordbook_count", str(len(WORDBOOK_SPECS))),
        ("freq_stars_rule", FREQ_STARS_RULE),
        (
            "licenses",
            "ECDICT(MIT);OEWN-2026(CC-BY-4.0);CMUdict(BSD-3);Kaikki-Wiktionary(CC-BY-SA-4.0);"
            "Tatoeba(CC-BY-2.0);WikiMatrix(CC-BY-SA-4.0);etymology-db(CC-BY-SA-3.0);MORA-AI",
        ),
    ]
    cur.executemany("INSERT INTO meta VALUES (?,?);", meta_items)
    if base_db is None:
        for k, v in existing_audio_packs:
            cur.execute("INSERT OR REPLACE INTO meta VALUES (?,?);", (k, v))

    cur.executescript(
        """
        CREATE INDEX IF NOT EXISTS idx_words_family ON words(family_root_id);
        CREATE INDEX IF NOT EXISTS idx_words_spread ON words(etym_spread_key);
        CREATE INDEX IF NOT EXISTS idx_words_frq ON words(primary_pos, frq_rank);
        CREATE INDEX IF NOT EXISTS idx_words_type_stars ON words(entry_type, freq_stars);
        CREATE INDEX IF NOT EXISTS idx_rel_word ON word_relations(word_id, rel_type);
        CREATE INDEX IF NOT EXISTS idx_rel_target ON word_relations(target_word_id) WHERE target_word_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_ex_word ON word_examples(word_id, is_primary DESC, register_score DESC);
        CREATE INDEX IF NOT EXISTS idx_en_defs_word ON word_en_defs_sa(word_id, ord);
        CREATE INDEX IF NOT EXISTS idx_discrim_word ON word_discriminations(word_id);
        """
    )
    conn.commit()
    cur.execute("VACUUM;")

    print("[8/8] Running SQLite integrity & quality assertions...")
    integrity = cur.execute("PRAGMA integrity_check;").fetchone()[0]
    assert integrity == "ok", f"integrity_check failed: {integrity}"

    bad_cyr = cur.execute(
        "SELECT COUNT(*) FROM words WHERE phonetic_us LIKE '%' || char(0x04d9) || '%' OR phonetic_uk LIKE '%' || char(0x04d9) || '%';"
    ).fetchone()[0]
    assert bad_cyr == 0, f"Found {bad_cyr} uncleaned Cyrillic schwa characters"

    empty_defs_cnt = cur.execute(
        "SELECT COUNT(*) FROM words WHERE pos_defs_json IS NULL OR pos_defs_json = '' OR pos_defs_json = '[]';"
    ).fetchone()[0]
    assert empty_defs_cnt == 0, f"Found {empty_defs_cnt} empty pos_defs_json rows"

    legacy_max_id = max(legacy_word_to_id.values()) if legacy_word_to_id else 0
    legacy_miss_ipa_cnt = cur.execute(
        "SELECT COUNT(*) FROM words WHERE id <= ? AND entry_type = 'word' "
        "AND (phonetic_us IS NULL OR phonetic_us = '' OR phonetic_uk IS NULL OR phonetic_uk = '');",
        (legacy_max_id,),
    ).fetchone()[0]
    assert legacy_miss_ipa_cnt == 0, f"Found {legacy_miss_ipa_cnt} legacy words missing dual IPA"

    miss_ipa_cnt = cur.execute(
        "SELECT COUNT(*) FROM words WHERE entry_type = 'word' AND (phonetic_us IS NULL OR phonetic_us = '' OR phonetic_uk IS NULL OR phonetic_uk = '');"
    ).fetchone()[0]
    miss_ipa_new_words = [
        r[0]
        for r in cur.execute(
            "SELECT word FROM words WHERE entry_type = 'word' AND (phonetic_us IS NULL OR phonetic_us = '' OR phonetic_uk IS NULL OR phonetic_uk = '') ORDER BY word;"
        ).fetchall()
    ]

    under_3_dist = cur.execute(
        "SELECT COUNT(*) FROM words w WHERE w.entry_type = 'word' AND (SELECT COUNT(*) FROM word_distractors d WHERE d.word_id = w.id) < 3;"
    ).fetchone()[0]
    assert under_3_dist == 0, f"{under_3_dist} single words have fewer than 3 distractors"

    t0 = time.perf_counter()
    for _ in range(300):
        cur.execute("SELECT * FROM words WHERE word = ?;", ("deposit",)).fetchone()
    point_ms = (time.perf_counter() - t0) / 300 * 1000.0

    t0 = time.perf_counter()
    for _ in range(100):
        cur.execute("SELECT rowid FROM words_fts WHERE words_fts MATCH ?;", ("存款",)).fetchall()
    fts_ms = (time.perf_counter() - t0) / 100 * 1000.0

    dual_ipa_words = cur.execute(
        "SELECT COUNT(*) FROM words WHERE entry_type='word' AND phonetic_us != '' AND phonetic_uk != '';"
    ).fetchone()[0]
    en_defs_words = cur.execute(
        "SELECT COUNT(DISTINCT ed.word_id) FROM word_en_defs_sa ed JOIN words w ON w.id = ed.word_id WHERE w.entry_type='word';"
    ).fetchone()[0]
    en_defs_phrases = cur.execute(
        "SELECT COUNT(DISTINCT ed.word_id) FROM word_en_defs_sa ed JOIN words w ON w.id = ed.word_id WHERE w.entry_type='phrase';"
    ).fetchone()[0]
    etym_total = cur.execute("SELECT COUNT(*) FROM word_etymology_sa;").fetchone()[0]
    etym_agent = cur.execute("SELECT COUNT(*) FROM word_etymology_sa WHERE source='agent';").fetchone()[0]
    ex_total = cur.execute("SELECT COUNT(*) FROM word_examples;").fetchone()[0]
    ex_agent = cur.execute("SELECT COUNT(*) FROM word_examples WHERE source='agent';").fetchone()[0]
    ex_words_cov = cur.execute(
        "SELECT COUNT(DISTINCT ex.word_id) FROM word_examples ex JOIN words w ON w.id = ex.word_id WHERE w.entry_type='word';"
    ).fetchone()[0]
    ex_phrases_cov = cur.execute(
        "SELECT COUNT(DISTINCT ex.word_id) FROM word_examples ex JOIN words w ON w.id = ex.word_id WHERE w.entry_type='phrase';"
    ).fetchone()[0]
    rel_total = cur.execute("SELECT COUNT(*) FROM word_relations;").fetchone()[0]
    rel_by_type = dict(cur.execute("SELECT rel_type, COUNT(*) FROM word_relations GROUP BY 1;").fetchall())
    freq_dist = dict(cur.execute("SELECT freq_stars, COUNT(*) FROM words WHERE entry_type='word' GROUP BY 1 ORDER BY 1;").fetchall())
    discrim_words = cur.execute("SELECT COUNT(DISTINCT word_id) FROM word_discriminations;").fetchone()[0]

    spot = {}
    for sw in ("deposit", "subject", "credit", "present", "compromise", "laptop", "reservior", "account for"):
        r = cur.execute(
            "SELECT id, word, entry_type, freq_stars, phonetic_us, phonetic_uk, syllable_display, primary_pos, etym_spread_key "
            "FROM words WHERE word = ?;",
            (sw,),
        ).fetchone()
        spot[sw] = dict(zip(("id", "word", "entry_type", "freq_stars", "phonetic_us", "phonetic_uk", "syllable_display", "primary_pos", "etym_spread_key"), r)) if r else None

    conn.close()
    tmp_path.replace(db_path)

    report = {
        "schema_version": 2,
        "mode": "upgrade" if base_db is not None else "fresh",
        "base_db": str(base_db) if base_db is not None else None,
        "db_path": str(db_path),
        "db_size_mb": round(db_path.stat().st_size / (1024 * 1024), 2),
        "elapsed_s": round(time.perf_counter() - t_start, 2),
        "total_entries": total_entries,
        "word_count": len(all_single_wls),
        "phrase_count": len(all_phrases),
        "legacy_words_preserved": len(legacy_word_to_id),
        "empty_defs_fixed": empty_defs_fixed,
        "missing_ipa_fixed": dual_ipa_single_fixed,
        "dual_ipa_count": dual_ipa_words,
        "wordbooks": {bid: len(book_members[bid]) for bid in (s["id"] for s in WORDBOOK_SPECS)},
        "wordbooks_count": len(WORDBOOK_SPECS),
        "word_en_defs_sa_rows": len(en_defs_rows),
        "word_en_defs_sa_words_covered": en_defs_words,
        "word_en_defs_sa_phrases_covered": en_defs_phrases,
        "word_discriminations_rows": len(discrim_rows),
        "word_discriminations_words_covered": discrim_words,
        "word_roots_rows": len(wordroots_rows),
        "relations_count": rel_total,
        "relations_by_type": rel_by_type,
        "etymology_sa_count": etym_total,
        "etymology_agent_count": etym_agent,
        "etymology_pending_zh_chain_words": len(all_single_wls) - etym_agent,
        "examples_rows_count": ex_total,
        "examples_agent_count": ex_agent,
        "examples_words_covered": ex_words_cov,
        "examples_phrases_covered": ex_phrases_cov,
        "distractor_rows_count": len(dist_rows),
        "words_with_lt3_distractors": under_3_dist,
        "empty_pos_defs_remaining": empty_defs_cnt,
        "legacy_missing_dual_ipa_remaining": legacy_miss_ipa_cnt,
        "missing_dual_ipa_remaining": miss_ipa_cnt,
        "missing_dual_ipa_new_words": miss_ipa_new_words,
        "cyrillic_schwa_remaining": bad_cyr,
        "freq_stars_rule": FREQ_STARS_RULE,
        "freq_stars_words_dist": freq_dist,
        "rejected_sources": [
            "kylebing (excluded per AGENTS.md red line)",
            "kajweb (excluded per AGENTS.md red line)",
            "mahavivo (rejected: README states Kingsoft Ciba 2003, OALD8, and scraped COCA defs)",
        ],
        "avg_point_lookup_ms": round(point_ms, 4),
        "avg_fts_lookup_ms": round(fts_ms, 4),
        "spot_check": spot,
    }
    (out_dir / "words_build_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


def main() -> int:
    ap = argparse.ArgumentParser(description="Build or incrementally upgrade Mora read-only words.db (v2).")
    ap.add_argument("--data-dir", type=pathlib.Path, default=DEFAULT_DATA_DIR)
    ap.add_argument("--kaikki-cache", type=pathlib.Path, default=DEFAULT_KAIKKI_CACHE)
    ap.add_argument("--out-dir", type=pathlib.Path, default=DEFAULT_OUT_DIR)
    ap.add_argument("--base-db", type=pathlib.Path, default=None, help="Existing words.db to upgrade while keeping 100% of existing IDs.")
    ap.add_argument("--syllable-overrides", type=pathlib.Path, default=None)
    ap.add_argument("--core-phrases-limit", type=int, default=600)
    ap.add_argument("--academic-phrases-limit", type=int, default=800)
    args = ap.parse_args()

    rep = build_or_upgrade_words_db(
        args.data_dir,
        args.out_dir,
        args.kaikki_cache,
        base_db=args.base_db,
        overrides_path=args.syllable_overrides,
        core_phrases_limit=args.core_phrases_limit,
        academic_phrases_limit=args.academic_phrases_limit,
    )
    print("\n=== words.db v2 Build Complete ===")
    print(json.dumps(rep, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
