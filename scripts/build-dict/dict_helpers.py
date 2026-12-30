"""Shared legal dictionary helpers for Mora `words.db` v2 builder & upgrader.

Strictly legal open-source inputs ONLY:
  - skywind3000/ECDICT (MIT): ecdict.csv, wordroot.txt, resemble.txt
  - globalwordnet/english-wordnet OEWN 2026 (CC BY 4.0)
  - cmusphinx/cmudict (BSD-3-Clause)
  - Kaikki / Wiktionary local cache (CC BY-SA 4.0)
  - Tatoeba en-zh (CC BY 2.0) & WikiMatrix en-zh (CC BY-SA 4.0)
  - droher/etymology-db (CC BY-SA 3.0)

NEVER reads or imports `kylebing`, `kajweb`, `mahavivo`, `Etymonline`, or `OpenSubtitles`.
"""
from __future__ import annotations

import collections
import csv
import json
import pathlib
import re
import zipfile
from typing import Any

import zhconv

# Fix ECDICT dirty IPA encoding: Cyrillic schwa U+04D9/U+04D8 -> IPA ə U+0259; ASCII ':' -> ː U+02D0
IPA_NORM_TABLE = str.maketrans({
    "\u04d9": "\u0259",
    "\u04d8": "\u0259",
    ":": "\u02d0",
})

# Mandatory high-frequency leak-patch words known to miss `ky`/`cet6` tags in ECDICT
MANDATORY_PATCH_WORDS = {
    "subject", "credit", "present", "address", "deposit", "discipline", "compromise",
    "exploit", "appreciate", "feature", "reserve", "charge", "assume", "harbor",
    "entertain", "yield", "scale",
}

# Stage 1 P0 curated fixes for the 9 domain-only empty pos_defs_json entries.
# Existing `domain_notes_json` is always preserved alongside these clean Chinese definitions.
CURATED_DEF_FIXES: dict[str, tuple[str, list[dict[str, Any]]]] = {
    "cyberspace": ("n", [{"pos": "n", "zh": "网络空间；赛博空间", "is_key": True}]),
    "emerging": ("adj", [{"pos": "adj", "zh": "新兴的；正在出现的；浮现的", "is_key": True}]),
    "funding": ("n", [{"pos": "n", "zh": "资金；拨款；资助", "is_key": True}]),
    "grants": ("n", [{"pos": "n", "zh": "补助金；拨款；津贴（grant 的复数）", "is_key": True}]),
    "internet": ("n", [{"pos": "n", "zh": "互联网；因特网", "is_key": True}]),
    "laptop": ("n", [{"pos": "n", "zh": "笔记本电脑；便携式电脑", "is_key": True}]),
    "online": ("adj", [
        {"pos": "adj", "zh": "在线的；联网的；联机的", "is_key": True},
        {"pos": "adv", "zh": "在网上；在线地", "is_key": False},
    ]),
    "processing": ("n", [{"pos": "n", "zh": "处理；加工（process 的动名词）", "is_key": True}]),
    "rainforest": ("n", [{"pos": "n", "zh": "热带雨林；雨林", "is_key": True}]),
}

# Known spelling typo/variant annotations for existing IDs that must NEVER be deleted
KNOWN_VARIANT_ANNOTATIONS: dict[str, dict[str, str]] = {
    "reservior": {
        "canonical": "reservoir",
        "note": "[勘误] 拼写错词（原 ECDICT cet4 标签），标准拼写见 reservoir",
    },
    "uptodate": {
        "canonical": "up-to-date",
        "note": "[变体] 无连字符重复词形（原 ECDICT cet4 标签），标准拼写见 up-to-date",
    },
}

# Exact orthographic equivalents (same pronunciation) ONLY — never map derived/inflected
# words to base lemmas, otherwise phonetic_uk drops suffixes (-ly, -s, -ed, -cy).
SPELLING_FALLBACKS: dict[str, str] = {
    "theatre": "theater",
    "waggon": "wagon",
    "distil": "distill",
    "organiser": "organizer",
    "reservior": "reservoir",
    "uptodate": "up-to-date",
}

ARPABET_CONSONANTS = {
    "B": "b", "CH": "tʃ", "D": "d", "DH": "ð", "F": "f", "G": "ɡ",
    "HH": "h", "JH": "dʒ", "K": "k", "L": "l", "M": "m", "N": "n",
    "NG": "ŋ", "P": "p", "R": "ɹ", "S": "s", "SH": "ʃ", "T": "t",
    "TH": "θ", "V": "v", "W": "w", "Y": "j", "Z": "z", "ZH": "ʒ",
}

ARPABET_VOWELS_MAP = {
    "AA": "ɑ", "AE": "æ", "AO": "ɔ", "AW": "aʊ", "AY": "aɪ",
    "EH": "ɛ", "EY": "eɪ", "IH": "ɪ", "IY": "i", "OW": "oʊ",
    "OY": "ɔɪ", "UH": "ʊ", "UW": "u",
}

EXAM_TAG_SET = {"zk", "gk", "cet4", "cet6", "ky", "ielts", "toefl", "gre"}

FREQ_STARS_RULE = (
    "Computed transparently from ECDICT public frq/bnc rank (effective_rank = round(0.7*frq + 0.3*bnc) "
    "when both > 0, else the positive one): 5★ <=1500, 4★ 1501-3500, 3★ 3501-7000, "
    "2★ 7001-15000, 1★ >15000 or unranked. Not Collins stars."
)

WORDBOOK_SPECS: list[dict[str, Any]] = [
    {
        "id": "kaoyan-cet6",
        "name": "考研 / 六级核心词汇",
        "category": "exam",
        "source_type": "builtin",
        "source": "ECDICT (skywind3000/ECDICT) ∪ 17 高频漏标补丁",
        "license": "MIT",
        "year": 2017,
        "inclusion_rule": "保留 v1 全部 6,559 个既有词条 ID（cet6 ∪ ky ∪ cet4 ∪ ielts(frq<=5000) ∪ 17 补丁词）以兼容既有音频包与用户卡片",
        "entry_type": "word",
        "recommended_order": 10,
    },
    {
        "id": "ky",
        "name": "考研英语核心词汇",
        "category": "exam",
        "source_type": "builtin",
        "source": "ECDICT (skywind3000/ECDICT) tag=ky ∪ 17 高频漏标补丁",
        "license": "MIT",
        "year": 2017,
        "inclusion_rule": "ECDICT 标注 ky 的词条并补入 17 个高频多义漏标词",
        "entry_type": "word",
        "recommended_order": 20,
    },
    {
        "id": "cet6",
        "name": "大学英语六级词汇",
        "category": "exam",
        "source_type": "builtin",
        "source": "ECDICT (skywind3000/ECDICT) tag=cet6",
        "license": "MIT",
        "year": 2017,
        "inclusion_rule": "ECDICT 标注 cet6 的全部单词",
        "entry_type": "word",
        "recommended_order": 30,
    },
    {
        "id": "cet4",
        "name": "大学英语四级词汇",
        "category": "exam",
        "source_type": "builtin",
        "source": "ECDICT (skywind3000/ECDICT) tag=cet4",
        "license": "MIT",
        "year": 2017,
        "inclusion_rule": "ECDICT 标注 cet4 的全部单词（将拼写错词 reservior/变体 uptodate 归并指向 reservoir/up-to-date）",
        "entry_type": "word",
        "recommended_order": 40,
    },
    {
        "id": "gk",
        "name": "高考英语核心词汇",
        "category": "exam",
        "source_type": "builtin",
        "source": "ECDICT (skywind3000/ECDICT) tag=gk",
        "license": "MIT",
        "year": 2017,
        "inclusion_rule": "ECDICT 标注 gk 的全部单词",
        "entry_type": "word",
        "recommended_order": 50,
    },
    {
        "id": "zk",
        "name": "中考英语基础词汇",
        "category": "exam",
        "source_type": "builtin",
        "source": "ECDICT (skywind3000/ECDICT) tag=zk",
        "license": "MIT",
        "year": 2017,
        "inclusion_rule": "ECDICT 标注 zk 的全部单词",
        "entry_type": "word",
        "recommended_order": 60,
    },
    {
        "id": "ielts",
        "name": "雅思核心词汇",
        "category": "exam",
        "source_type": "builtin",
        "source": "ECDICT (skywind3000/ECDICT) tag=ielts",
        "license": "MIT",
        "year": 2017,
        "inclusion_rule": "ECDICT 标注 ielts 的全部单词",
        "entry_type": "word",
        "recommended_order": 70,
    },
    {
        "id": "toefl",
        "name": "托福核心词汇",
        "category": "exam",
        "source_type": "builtin",
        "source": "ECDICT (skywind3000/ECDICT) tag=toefl",
        "license": "MIT",
        "year": 2017,
        "inclusion_rule": "ECDICT 标注 toefl 的全部单词",
        "entry_type": "word",
        "recommended_order": 80,
    },
    {
        "id": "gre",
        "name": "GRE 进阶词汇",
        "category": "exam",
        "source_type": "builtin",
        "source": "ECDICT (skywind3000/ECDICT) tag=gre",
        "license": "MIT",
        "year": 2017,
        "inclusion_rule": "ECDICT 标注 gre 的全部单词",
        "entry_type": "word",
        "recommended_order": 90,
    },
    {
        "id": "phrases-core",
        "name": "核心高频短语",
        "category": "phrase",
        "source_type": "builtin",
        "source": "ECDICT + OEWN 2026 + Tatoeba/WikiMatrix 语料共现筛选",
        "license": "MIT;CC-BY-4.0;CC-BY-2.0;CC-BY-SA-4.0",
        "year": 2026,
        "inclusion_rule": "精选 600 条常用动词短语、介词搭配与阅读高频逻辑连接词，过滤专有名词、残片与俚语",
        "entry_type": "phrase",
        "recommended_order": 100,
    },
    {
        "id": "phrases-academic",
        "name": "学术阅读拓展短语",
        "category": "phrase",
        "source_type": "builtin",
        "source": "ECDICT + OEWN 2026 + WikiMatrix 百科语料筛选",
        "license": "MIT;CC-BY-4.0;CC-BY-SA-4.0",
        "year": 2026,
        "inclusion_rule": "精选 800 条学术/书面语正式动词短语、形容词搭配与衔接短语（与 phrases-core 互斥）",
        "entry_type": "phrase",
        "recommended_order": 110,
    },
]

# Verified core exam phrases (all confirmed present in ECDICT)
SEED_CORE_PHRASES = [
    "account for", "according to", "after all", "ahead of", "all in all", "along with",
    "apart from", "as a result", "as far as", "as long as", "as soon as", "as well as",
    "at first", "at last", "at least", "at once", "at present", "at random",
    "at the same time", "back up", "be used to", "because of", "break down", "break out",
    "break up", "bring about", "bring up", "by accident", "by chance", "by means of",
    "call off", "carry out", "catch up", "check out", "come across", "come up with",
    "comply with", "consist of", "contribute to", "cope with", "count on", "cut down",
    "deal with", "depend on", "die out", "do away with", "due to", "end up",
    "engage in", "even if", "even though", "fall behind", "figure out", "fill out",
    "find out", "focus on", "for example", "for instance", "from time to time", "get along",
    "get rid of", "give in", "give up", "go on", "go through", "grow up",
    "hand in", "hold on", "in addition", "in charge of", "in fact", "in general",
    "in order to", "in particular", "in short", "in spite of", "in terms of", "in time",
    "in turn", "instead of", "keep up with", "lead to", "leave out", "live up to",
    "look after", "look forward to", "look into", "look up", "make sense", "make up",
    "no longer", "now and then", "on average", "on behalf of", "on purpose", "on the other hand",
    "on the whole", "once again", "out of date", "participate in", "pass away", "pay off",
    "pick up", "point out", "put off", "put up with", "rather than", "refer to",
    "rely on", "result in", "run into", "run out of", "set off", "set up",
    "show up", "slow down", "so far", "stand out", "stick to", "take advantage of",
    "take care of", "take off", "take over", "take part in", "take place", "turn down",
    "turn into", "turn out", "turn up", "up to date", "used to", "work out",
]

SEED_ACADEMIC_PHRASES = [
    "abide by", "adapt to", "add up", "adhere to", "adjacent to", "agree with",
    "aim at", "allow for", "amount to", "appeal to", "apply to", "approve of",
    "arise from", "as a whole", "as opposed to", "at odds", "at stake", "at the expense of",
    "attribute to", "aware of", "based on", "bear in mind", "belong to", "benefit from",
    "bound to", "bring forward", "by contrast", "by definition", "by far", "by virtue of",
    "capable of", "cater for", "cater to", "coincide with", "comment on", "commit to",
    "compatible with", "compensate for", "concentrate on", "concerned with", "conform to", "consent to",
    "consistent with", "contrary to", "convince of", "correspond to", "critical of", "date back",
    "dedicate to", "depart from", "deprive of", "derive from", "devote to", "differ from",
    "dispose of", "distinguish from", "draw on", "eager to", "eligible for", "emerge from",
    "entitle to", "equal to", "equivalent to", "essential to", "except for", "exclusive of",
    "exempt from", "exposed to", "familiar with", "far from", "for good", "for the sake of",
    "free from", "give rise to", "give way to", "guard against", "identical to", "immune to",
    "impose on", "in accordance with", "in advance", "in case of", "in common", "in comparison with",
    "in conjunction with", "in consequence", "in contrast", "in detail", "in effect", "in essence",
    "in favor of", "in force", "in light of", "in line with", "in memory of", "in need of",
    "in place", "in practice", "in principle", "in progress", "in proportion to", "in relation to",
    "in response to", "in return", "in search of", "in sequence", "in theory", "in vain",
    "incidentally", "incompatible with", "independent of", "indicative of", "indispensable to", "inferior to",
    "inherent in", "insist on", "interfere with", "involve in", "irrespective of", "keep in mind",
    "lack of", "liable to", "linked to", "made up of", "object to", "on the basis of",
    "on the contrary", "on the verge of", "open to", "originate from", "owe to", "parallel to",
    "persist in", "pertain to", "phase out", "play a role", "pose a threat", "prefer to",
    "prevail over", "prior to", "prone to", "provided that", "put forward", "react to",
    "regardless of", "related to", "relevant to", "resort to", "responsible for", "result from",
    "rule out", "sensitive to", "separate from", "set aside", "shed light on", "short of",
    "similar to", "specialize in", "spell out", "stem from", "subject to", "submit to",
    "subsequent to", "substitute for", "succeed in", "suffer from", "sum up", "superior to",
    "susceptible to", "switch to", "take account of", "take into account", "to some extent", "to the point",
    "trace back", "transform into", "typical of", "unique to", "vulnerable to", "ward off",
    "with regard to", "with respect to", "with a view to", "yield to",
]

DOMAIN_LINE_RE = re.compile(r"^\[([^\]]+)\]\s*(.+)$")
POS_LINE_RE = re.compile(r"^([a-zA-Z]{1,6}(?:\s*[&/,]\s*[a-zA-Z]{1,6})*)\.\s*(.+)$")
WORD_TOKEN_RE = re.compile(r"[A-Za-z]+(?:'[A-Za-z]+)?")
HAS_CJK_RE = re.compile(r"[\u4e00-\u9fff]")

BAD_OEWN_REGISTERS = {"slang", "obscenity", "disparagement", "ethnic slur", "trademark", "archaism", "Yiddish"}
KEEP_OEWN_REGISTERS = {"colloquialism", "slang", "archaism", "disparagement", "euphemism", "trope", "intensifier"}

FUNC_WORDS = {
    "a", "an", "the", "of", "to", "in", "on", "at", "by", "for", "with", "from", "into",
    "onto", "upon", "over", "under", "out", "up", "down", "off", "away", "back", "about",
    "around", "through", "after", "before", "against", "between", "among", "without",
    "within", "across", "along", "as", "like", "than", "or", "and", "but", "not", "no",
    "so", "too", "even", "just", "still", "yet", "forward", "aside", "apart", "ahead",
    "beyond", "toward", "towards", "via", "per",
}

PARTICLES = {
    "up", "down", "out", "in", "on", "off", "over", "away", "back", "through", "about",
    "for", "into", "after", "along", "around", "across", "against", "aside", "apart",
    "by", "to", "with", "at", "from", "of", "upon", "together", "ahead", "under", "behind",
    "forth", "forward", "round",
}

BAD_FIRST_TOKENS = {
    "to", "want", "need", "going", "able", "lot", "the", "a", "an", "is", "was", "are",
    "were", "has", "have", "had", "he", "she", "it", "they", "we", "you", "i", "my", "your",
    "his", "her", "this", "that", "these", "those", "will", "would", "could", "should", "can",
    "may", "might", "not", "and", "or", "but", "if", "when", "also", "very", "too", "every",
    "each", "per", "some", "any", "many", "much", "more", "most", "last", "next", "old", "new",
    "big", "small", "good", "bad", "high", "low", "how", "what", "who", "where", "why",
    "say", "tell", "hello", "hi", "thank", "please", "sorry", "yes", "no", "mr", "mrs", "ms", "dr",
}

BAD_LAST_TOKENS = {
    "the", "a", "an", "and", "or", "but", "if", "when", "that", "which", "who", "is", "was",
    "are", "were", "be", "been", "has", "have", "had", "this", "these", "those", "my", "your",
    "his", "her", "its", "our", "their", "me", "you", "him", "us", "them", "it", "do", "go",
    "time", "day", "year", "man", "woman", "people", "world", "school", "office", "house",
    "room", "street", "road", "city", "country", "state", "war", "party", "force", "army",
    "bank", "park", "water", "book", "home", "life", "way", "child", "boy", "girl", "dog", "cat",
    "door", "car", "money", "food", "work", "name", "place", "night", "morning", "week", "month",
    "one", "two", "three", "four", "five", "ten", "hundred", "thousand", "million", "percent",
}

BAD_PHRASE_DOMAINS = (
    "[人名]", "[地名]", "[姓氏]", "[缩]", "[商标]", "[化学]", "[化]", "[生物]", "[动物]",
    "[植物]", "[解剖]", "[药]", "[医]", "[网络]", "[影视]", "[歌曲]", "[游戏]",
)


def normalize_pos_tag(raw_pos: str) -> str:
    first = re.split(r"[&/,\s]+", raw_pos.strip().lower())[0]
    if first in ("vt", "vi", "v", "verb"):
        return "v"
    if first in ("a", "s", "adj", "adjective"):
        return "adj"
    if first in ("n", "pl", "noun"):
        return "n"
    if first in ("r", "ad", "adv", "adverb"):
        return "adv"
    if first in ("prep", "conj", "pron", "num", "art", "int", "aux", "phr"):
        return first
    return first or "n"


def parse_ecdict_translation(trans_raw: str, word_key: str = "") -> tuple[list[dict[str, Any]], list[str], str]:
    """Parses ECDICT translation cleanly; NEVER returns empty `pos_defs` if any translation exists."""
    wl = word_key.lower().strip()
    text = (trans_raw or "").replace("\\r", "").replace("\\n", "\n").replace("\r", "")
    defs: list[dict[str, Any]] = []
    domain_notes: list[str] = []
    dom_fallback_zh: list[str] = []

    for raw_line in text.split("\n"):
        line = zhconv.convert(raw_line.strip(), "zh-hans")
        if not line:
            continue
        m_dom = DOMAIN_LINE_RE.match(line)
        if m_dom:
            domain_notes.append(line)
            cleaned = m_dom.group(2).strip()
            if cleaned:
                dom_fallback_zh.append(cleaned)
            continue
        # Strip inline angle tags like <口> / <美> into domain_notes if leading
        m_angle = re.match(r"^<([^>]+)>\s*(.+)$", line)
        if m_angle:
            domain_notes.append(f"[{m_angle.group(1)}] {m_angle.group(2).strip()}")
            line = m_angle.group(2).strip()
            if not line:
                continue
        m_pos = POS_LINE_RE.match(line)
        if m_pos:
            pos_norm = normalize_pos_tag(m_pos.group(1))
            zh = m_pos.group(2).strip()
            if zh:
                defs.append({"pos": pos_norm, "zh": zh, "is_key": len(defs) == 0})
        else:
            if not defs:
                defs.append({"pos": "phr" if " " in wl else "n", "zh": line, "is_key": True})
            else:
                domain_notes.append(line)

    # Apply curated Stage 1 P0 definition fixes while preserving domain_notes
    if wl in CURATED_DEF_FIXES:
        prim, fixed_defs = CURATED_DEF_FIXES[wl]
        return [dict(d) for d in fixed_defs], domain_notes, prim

    # Fallback: if ONLY [domain] lines existed, populate pos_defs_json cleanly while preserving domain_notes_json
    if not defs and dom_fallback_zh:
        deduped: list[str] = []
        for item in dom_fallback_zh:
            if item not in deduped:
                deduped.append(item)
        defs = [{"pos": "phr" if " " in wl else "n", "zh": "；".join(deduped[:3]), "is_key": True}]

    # Fix known minor ECDICT typos in phrase Chinese glosses
    for d in defs:
        d["zh"] = d["zh"].replace("打招唿", "打招呼").replace("下栽", "下载").strip()

    primary_pos = defs[0]["pos"] if defs else ("phr" if " " in wl else "n")
    return defs, domain_notes, primary_pos


def compute_freq_stars(frq_rank: int | None, bnc_rank: int | None) -> int:
    """Computes transparent 1-5 frequency stars from ECDICT frq/bnc rank (NOT Collins)."""
    frq = int(frq_rank or 0)
    bnc = int(bnc_rank or 0)
    if frq > 0 and bnc > 0:
        eff = 0.7 * frq + 0.3 * bnc
    elif frq > 0:
        eff = float(frq)
    elif bnc > 0:
        eff = float(bnc)
    else:
        return 1
    if eff <= 1500:
        return 5
    if eff <= 3500:
        return 4
    if eff <= 7000:
        return 3
    if eff <= 15000:
        return 2
    return 1


def arpabet_to_ipa(phones: list[str]) -> str:
    """Converts CMUdict ARPAbet phones to General American IPA with stress before stressed vowel."""
    out: list[str] = []
    for ph in phones:
        m = re.match(r"^([A-Z]+)([012]?)$", ph)
        if not m:
            continue
        base, stress = m.group(1), m.group(2)
        if base in ARPABET_CONSONANTS:
            out.append(ARPABET_CONSONANTS[base])
        elif base == "AH":
            if stress == "1":
                out.append("ˈʌ")
            elif stress == "2":
                out.append("ˌʌ")
            else:
                out.append("ə")
        elif base == "ER":
            if stress == "1":
                out.append("ˈɝ")
            elif stress == "2":
                out.append("ˌɝ")
            else:
                out.append("ɚ")
        elif base in ARPABET_VOWELS_MAP:
            sym = ARPABET_VOWELS_MAP[base]
            if stress == "1":
                out.append("ˈ" + sym)
            elif stress == "2":
                out.append("ˌ" + sym)
            else:
                out.append(sym)
    return "".join(out)


def resolve_dual_ipa(
    wl: str,
    ecdict_uk_raw: str,
    kaikki_ipa: dict[str, dict[str, str]],
    oewn_ipa: dict[str, dict[str, str]],
    cmu_dict: dict[str, list[list[str]]],
    ipa_lookup_pool: dict[str, tuple[str, str]] | None = None,
) -> tuple[str, str]:
    """Resolves clean (phonetic_us, phonetic_uk) using legal open-source tables only."""
    ec_uk = (ecdict_uk_raw or "").translate(IPA_NORM_TABLE).strip("/[] ")
    o_ipa = oewn_ipa.get(wl, {})
    k_ipa = kaikki_ipa.get(wl, {})
    cmu_us = arpabet_to_ipa(cmu_dict[wl][0]) if wl in cmu_dict and cmu_dict[wl] else ""

    uk = (k_ipa.get("uk") or o_ipa.get("uk") or ec_uk or o_ipa.get("gen") or "").translate(IPA_NORM_TABLE).strip()
    us = (k_ipa.get("us") or o_ipa.get("us") or cmu_us or o_ipa.get("gen") or "").translate(IPA_NORM_TABLE).strip()

    # Check known spelling variant / base word fallback if missing either side
    if (not us or not uk) and wl in SPELLING_FALLBACKS:
        fb = SPELLING_FALLBACKS[wl]
        if ipa_lookup_pool and fb in ipa_lookup_pool:
            fb_us, fb_uk = ipa_lookup_pool[fb]
            us = us or fb_us
            uk = uk or fb_uk
        elif fb in cmu_dict and cmu_dict[fb]:
            fb_cmu = arpabet_to_ipa(cmu_dict[fb][0])
            us = us or fb_cmu
            uk = uk or fb_cmu

    # Hyphenated compound fallback: sitting-room, world-wide, ice-cream, etc.
    if (not us or not uk) and "-" in wl:
        parts = [p for p in wl.split("-") if p]
        p_us_list: list[str] = []
        p_uk_list: list[str] = []
        all_ok = len(parts) >= 2
        for p in parts:
            pu = (kaikki_ipa.get(p, {}).get("us") or oewn_ipa.get(p, {}).get("us")
                  or (arpabet_to_ipa(cmu_dict[p][0]) if p in cmu_dict and cmu_dict[p] else "")
                  or (ipa_lookup_pool[p][0] if ipa_lookup_pool and p in ipa_lookup_pool else ""))
            pk = (kaikki_ipa.get(p, {}).get("uk") or oewn_ipa.get(p, {}).get("uk")
                  or (ipa_lookup_pool[p][1] if ipa_lookup_pool and p in ipa_lookup_pool else "")
                  or pu)
            if not pu and not pk:
                all_ok = False
                break
            p_us_list.append(pu or pk)
            p_uk_list.append(pk or pu)
        if all_ok:
            # Remove nested stress markers on short middle connectors
            us = us or " ".join(p_us_list)
            uk = uk or " ".join(p_uk_list)

    # Space-separated phrases: only join if every token resolves cleanly
    if (not us or not uk) and " " in wl:
        parts = [p for p in wl.split() if p]
        if 2 <= len(parts) <= 4:
            p_us_list = []
            p_uk_list = []
            all_ok = True
            for p in parts:
                pu = (kaikki_ipa.get(p, {}).get("us") or oewn_ipa.get(p, {}).get("us")
                      or (arpabet_to_ipa(cmu_dict[p][0]) if p in cmu_dict and cmu_dict[p] else "")
                      or (ipa_lookup_pool[p][0] if ipa_lookup_pool and p in ipa_lookup_pool else ""))
                pk = (kaikki_ipa.get(p, {}).get("uk") or oewn_ipa.get(p, {}).get("uk")
                      or (ipa_lookup_pool[p][1] if ipa_lookup_pool and p in ipa_lookup_pool else "")
                      or pu)
                if not pu and not pk:
                    all_ok = False
                    break
                p_us_list.append(pu or pk)
                p_uk_list.append(pk or pu)
            if all_ok:
                us = us or " ".join(p_us_list)
                uk = uk or " ".join(p_uk_list)

    # Symmetric final fallback so single words never end up half-empty
    if not us and uk:
        us = uk
    if not uk and us:
        uk = us
    return us.translate(IPA_NORM_TABLE), uk.translate(IPA_NORM_TABLE)


def load_oewn_full(
    oewn_zip: pathlib.Path,
    vocab_set: set[str],
) -> dict[str, Any]:
    """Loads OEWN 2026 (CC BY 4.0): relations, IPA, definitions, examples, register tags, and phrases."""
    sense_to_lemma: dict[str, str] = {}
    raw_derivs: list[tuple[str, str]] = []
    raw_ants: list[tuple[str, str]] = []
    derivation_edges: dict[str, set[str]] = collections.defaultdict(set)
    antonym_edges: dict[str, set[str]] = collections.defaultdict(set)
    syn_edges: dict[str, set[str]] = collections.defaultdict(set)
    oewn_ipa: dict[str, dict[str, str]] = {}
    oewn_defs: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    oewn_examples: dict[str, list[tuple[str, str]]] = collections.defaultdict(list)
    oewn_phrases: dict[str, dict[str, Any]] = {}

    with zipfile.ZipFile(oewn_zip) as z:
        entry_files = [n for n in z.namelist() if n.startswith("src/yaml/entries-") and n.endswith(".json")]
        synset_files = [
            n for n in z.namelist()
            if n.startswith("src/yaml/")
            and not n.split("/")[-1].startswith("entries-")
            and n.endswith(".json")
            and not n.endswith("frames.json")
        ]

        # Pass 1: parse synsets first so we have label lookup for exemplifies/domain_topic
        syn_to_label: dict[str, str] = {}
        syn_payloads: list[tuple[str, dict[str, Any]]] = []
        for sf in synset_files:
            data = json.loads(z.read(sf).decode("utf-8"))
            if not isinstance(data, dict):
                continue
            for sk, sdata in data.items():
                if not isinstance(sdata, dict):
                    continue
                ms = sdata.get("members") or []
                if ms:
                    syn_to_label[sk] = ms[0]
                syn_payloads.append((sk, sdata))

        # Pass 2: entries (IPA + sense->lemma + derivation/antonym)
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

        # Pass 3: synset members -> syn edges, definitions, register, usage examples, phrase candidates
        for _sk, sdata in syn_payloads:
            raw_ms = sdata.get("members") or []
            ms = [m.strip().lower() for m in raw_ms]
            pos = normalize_pos_tag(sdata.get("partOfSpeech") or "n")
            defn_list = sdata.get("definition") or []
            defn = defn_list[0].strip() if defn_list else ""
            exs = [e.strip() for e in (sdata.get("example") or []) if isinstance(e, str) and e.strip()]
            ex_labels = [syn_to_label.get(x, "") for x in (sdata.get("exemplifies") or [])]
            tp_labels = [syn_to_label.get(x, "") for x in (sdata.get("domain_topic") or [])]
            regs = [l for l in ex_labels if l in KEEP_OEWN_REGISTERS]
            doms = [l for l in tp_labels if l][:2]
            reg_str = "; ".join(regs + doms) if (regs or doms) else None
            is_bad_reg = any(l in BAD_OEWN_REGISTERS for l in ex_labels)

            in_v = [m for m in ms if m in vocab_set]
            if len(in_v) >= 2:
                for a in in_v:
                    for b in in_v:
                        if a != b:
                            syn_edges[a].add(b)

            for raw_m, ml in zip(raw_ms, ms):
                if ml in vocab_set:
                    if defn and len(oewn_defs[ml]) < 6:
                        oewn_defs[ml].append({
                            "pos": pos,
                            "def_en": defn,
                            "register": reg_str,
                            "is_bad_reg": is_bad_reg,
                        })
                    for ex in exs:
                        if len(oewn_examples[ml]) < 3:
                            oewn_examples[ml].append((pos, ex))

                if " " in ml and re.match(r"^[a-z]+(?: [a-z\-]+){1,3}$", ml):
                    ent = oewn_phrases.setdefault(ml, {
                        "has_upper": False,
                        "bad_reg": False,
                        "defs": [],
                        "examples": [],
                        "pos_set": set(),
                    })
                    if any(ch.isupper() for ch in raw_m):
                        ent["has_upper"] = True
                    if is_bad_reg:
                        ent["bad_reg"] = True
                    ent["pos_set"].add(pos)
                    if defn and len(ent["defs"]) < 4:
                        ent["defs"].append({"pos": pos, "def_en": defn, "register": reg_str})
                    for ex in exs:
                        if len(ent["examples"]) < 3:
                            ent["examples"].append((pos, ex))

    return {
        "derivation_edges": derivation_edges,
        "syn_edges": syn_edges,
        "antonym_edges": antonym_edges,
        "oewn_ipa": oewn_ipa,
        "oewn_defs": oewn_defs,
        "oewn_examples": oewn_examples,
        "oewn_phrases": oewn_phrases,
    }


def load_kaikki_en_defs(kaikki_cache: pathlib.Path) -> dict[str, list[dict[str, Any]]]:
    """Extracts concise non-obsolete English Wiktionary glosses from local `kaikki_230` cache (CC BY-SA 4.0)."""
    out: dict[str, list[dict[str, Any]]] = {}
    if not kaikki_cache.exists():
        return out
    for cf in sorted(kaikki_cache.glob("*.jsonl")):
        wl = cf.stem.lower()
        raw = cf.read_text(encoding="utf-8", errors="replace")
        if not raw or raw == "__404__":
            continue
        collected: list[dict[str, Any]] = []
        seen_gloss: set[str] = set()
        for line in raw.splitlines():
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            pos = normalize_pos_tag(obj.get("pos") or "n")
            for s in obj.get("senses") or []:
                tags = [str(t) for t in (s.get("tags") or [])]
                if any(t in ("obsolete", "archaic", "historical", "dated") for t in tags):
                    continue
                glosses = s.get("glosses") or []
                if not glosses:
                    continue
                g = str(glosses[0]).strip()
                if not g or len(g) < 6 or len(g) > 260 or g.lower() in seen_gloss:
                    continue
                if re.match(r"^(?:plural|past|present|third-person|alternative|misspelling|obsolete)\b", g, re.I):
                    continue
                seen_gloss.add(g.lower())
                reg_tags = [t for t in tags if t in ("formal", "informal", "colloquial", "slang", "literary", "technical", "law", "medicine", "computing", "economics", "figurative")]
                collected.append({
                    "pos": pos,
                    "def_en": g,
                    "register": "; ".join(reg_tags[:3]) if reg_tags else None,
                })
                if len(collected) >= 3:
                    break
            if len(collected) >= 3:
                break
        if collected:
            out[wl] = collected
    return out


def parse_ecdict_en_defs(def_raw: str) -> list[dict[str, Any]]:
    """Fallback English defs from ECDICT MIT `definition` field."""
    text = (def_raw or "").replace("\\n", "\n")
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw_line in text.split("\n"):
        line = raw_line.strip()
        if not line:
            continue
        m = re.match(r"^([a-z]{1,4})\.?\s+(.+)$", line)
        if m and m.group(1) in ("n", "v", "vt", "vi", "a", "s", "r", "adv", "adj"):
            pos = normalize_pos_tag(m.group(1))
            d = m.group(2).strip()
        else:
            pos = "n"
            d = line
        if len(d) < 5 or d.lower() in seen:
            continue
        seen.add(d.lower())
        out.append({"pos": pos, "def_en": d[:300], "register": None})
        if len(out) >= 3:
            break
    return out


def build_en_defs_rows(
    word_id: int,
    wl: str,
    entry_type: str,
    oewn_defs_map: dict[str, list[dict[str, Any]]],
    oewn_phrases_map: dict[str, dict[str, Any]],
    kaikki_defs_map: dict[str, list[dict[str, Any]]],
    ecdict_def_raw: str,
) -> list[tuple[int, str | None, str, str | None, str, str, int]]:
    """Returns rows `(word_id, pos, def_en, register, source, license, ord)` with strict license tags."""
    rows: list[tuple[int, str | None, str, str | None, str, str, int]] = []
    ord_idx = 0

    # 1. Primary: OEWN 2026 (CC BY 4.0) — concise learner-friendly synsets + register/domain tags
    wn_items: list[dict[str, Any]] = []
    if entry_type == "phrase" and wl in oewn_phrases_map:
        wn_items = oewn_phrases_map[wl]["defs"]
    elif wl in oewn_defs_map:
        wn_items = [x for x in oewn_defs_map[wl] if not x.get("is_bad_reg")] or oewn_defs_map[wl]

    seen_pos: set[str] = set()
    chosen_wn: list[dict[str, Any]] = []
    # First pick one per distinct POS, then fill up to 3
    for item in wn_items:
        if item["pos"] not in seen_pos:
            seen_pos.add(item["pos"])
            chosen_wn.append(item)
            if len(chosen_wn) >= 3:
                break
    if len(chosen_wn) < 3:
        for item in wn_items:
            if item not in chosen_wn:
                chosen_wn.append(item)
                if len(chosen_wn) >= 3:
                    break
    for item in chosen_wn:
        rows.append((word_id, item["pos"], item["def_en"][:400], item.get("register"), "oewn-2026", "CC-BY-4.0", ord_idx))
        ord_idx += 1

    # 2. Supplemental / CC BY-SA 4.0: Kaikki English Wiktionary cache (when available)
    if wl in kaikki_defs_map:
        limit_k = 2 if rows else 3
        for item in kaikki_defs_map[wl][:limit_k]:
            rows.append((word_id, item["pos"], item["def_en"][:400], item.get("register"), "kaikki-en-wiktionary", "CC-BY-SA-4.0", ord_idx))
            ord_idx += 1

    # 3. Fallback: ECDICT (MIT) if neither OEWN nor Kaikki yielded any definition
    if not rows and ecdict_def_raw:
        for item in parse_ecdict_en_defs(ecdict_def_raw):
            rows.append((word_id, item["pos"], item["def_en"][:400], item.get("register"), "ecdict", "MIT", ord_idx))
            ord_idx += 1

    return rows


def load_wordroots(wordroot_path: pathlib.Path) -> list[tuple[str, str, str, str, str | None, str | None, str, str]]:
    """Loads ECDICT MIT `wordroot.txt` (611 Greek/Latin/English roots & affixes)."""
    if not wordroot_path.exists():
        return []
    data = json.loads(wordroot_path.read_text(encoding="utf-8", errors="replace"))
    rows: list[tuple[str, str, str, str, str | None, str | None, str, str]] = []
    for key, val in data.items():
        if not isinstance(val, dict):
            continue
        meaning = str(val.get("meaning") or "").strip()
        cls = str(val.get("class") or "root").strip()
        origin = str(val.get("origin") or "").strip()
        func = str(val.get("function") or "").strip() or None
        exs = val.get("example") or []
        ex_json = json.dumps([str(e).strip() for e in exs[:20] if str(e).strip()], ensure_ascii=False) if exs else None
        if key.strip() and meaning:
            rows.append((key.strip(), meaning, cls, origin, func, ex_json, "ecdict-wordroot", "MIT"))
    return rows


def load_discriminations(
    resemble_path: pathlib.Path,
    word_to_id: dict[str, int],
) -> list[tuple[str, int, str, str, str, str]]:
    """Loads ECDICT MIT `resemble.txt` near-synonym Chinese discriminations mapped to words.id."""
    if not resemble_path.exists():
        return []
    raw = resemble_path.read_text(encoding="utf-8", errors="replace")
    rows: list[tuple[str, int, str, str, str, str]] = []
    seen: set[tuple[str, int]] = set()
    for blk in raw.split("%"):
        lines = [ln.strip() for ln in blk.splitlines() if ln.strip()]
        if len(lines) < 2:
            continue
        head = lines[0]
        body = zhconv.convert("\n".join(lines[1:]), "zh-hans").strip()
        if not body:
            continue
        head_tokens = [t.strip().lower() for t in re.split(r"[,，、/;\s]+", head) if t.strip()]
        matched_ids: list[int] = []
        for t in head_tokens:
            wid = word_to_id.get(t)
            if wid is not None and wid not in matched_ids:
                matched_ids.append(wid)
        if not matched_ids:
            continue
        group_key = "|".join(head_tokens[:6])
        for wid in matched_ids:
            if (group_key, wid) not in seen:
                seen.add((group_key, wid))
                rows.append((group_key, wid, head[:200], body[:2000], "ecdict-resemble", "MIT"))
    return rows


def select_curated_phrases(
    ecdict_csv: pathlib.Path,
    tatoeba_dir: pathlib.Path,
    oewn_phrases: dict[str, dict[str, Any]],
    single_word_to_id: dict[str, int],
    single_word_frq: dict[str, int],
    core_limit: int = 600,
    academic_limit: int = 800,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Selects ~600 core + ~800 academic clean phrases from ECDICT + OEWN + Tatoeba/WikiMatrix.

    Returns `(core_list, academic_list)`, mutually exclusive.
    """
    import pyarrow.parquet as pq

    seed_core = set(SEED_CORE_PHRASES)
    seed_acad = set(SEED_ACADEMIC_PHRASES) - seed_core
    all_seed = seed_core | seed_acad

    # Pass 1: collect clean candidate phrases from ECDICT
    candidates: dict[str, dict[str, Any]] = {}
    with open(ecdict_csv, "r", encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            raw_w = (row.get("word") or "").strip()
            wl = raw_w.lower()
            if " " not in wl or wl in single_word_to_id:
                continue
            trans = (row.get("translation") or "").strip()
            if not trans:
                continue
            is_seed = wl in all_seed
            if not is_seed:
                if not re.match(r"^[a-z]+(?: [a-z\-]+){1,3}$", wl):
                    continue
                if any(ch.isupper() for ch in raw_w):
                    continue
                toks = wl.split()
                if toks[0] in BAD_FIRST_TOKENS or toks[-1] in BAD_LAST_TOKENS:
                    continue
                if not any(t not in FUNC_WORDS for t in toks):
                    continue
                # Reject specialist-only translations
                if trans.startswith("[") and "\\n" not in trans and "\n" not in trans:
                    continue
                if any(trans.startswith(bd) for bd in BAD_PHRASE_DOMAINS):
                    continue
                # Require OEWN entry OR ECDICT tag OR core-vocab preposition/particle pattern
                tags = (row.get("tag") or "").split()
                wn = oewn_phrases.get(wl)
                if wn is not None:
                    if wn["has_upper"] or wn["bad_reg"]:
                        continue
                else:
                    if not tags and not any(t in FUNC_WORDS for t in toks):
                        continue
                    if not tags and not all((t in FUNC_WORDS or (0 < single_word_frq.get(t, 0) <= 3000)) for t in toks):
                        continue
            else:
                tags = (row.get("tag") or "").split()
                wn = oewn_phrases.get(wl)

            defs, dom_notes, prim_pos = parse_ecdict_translation(trans, wl)
            if not defs:
                continue
            if not is_seed and wn is not None and wn["pos_set"]:
                # Map OEWN primary POS when unambiguous
                if "v" in wn["pos_set"]:
                    prim_pos = "v"
                elif "adv" in wn["pos_set"]:
                    prim_pos = "adv"
                elif "adj" in wn["pos_set"]:
                    prim_pos = "adj"
                elif "n" in wn["pos_set"] and prim_pos in ("n", "phr"):
                    prim_pos = "n"
            # Skip plain 2-noun compounds unless seeded
            if not is_seed and prim_pos == "n" and not any(t in FUNC_WORDS for t in wl.split()):
                continue

            candidates[wl] = {
                "word": wl,
                "wl": wl,
                "raw_word": raw_w,
                "translation": trans,
                "definition": (row.get("definition") or "").strip(),
                "defs": defs,
                "domain_notes": dom_notes,
                "primary_pos": prim_pos if prim_pos != "n" or (wn and "n" in wn["pos_set"]) else "phr",
                "tags": sorted(set(tags)),
                "in_oewn": wn is not None,
                "oewn_pos_set": sorted(wn["pos_set"]) if wn else [],
                "oewn_examples": list(wn["examples"]) if wn else [],
                "tatoeba_hits": 0,
                "wiki_hits": 0,
                "ex_tatoeba": [],
                "ex_wiki": [],
            }

    # Pass 2: scan Tatoeba (CC BY 2.0) and WikiMatrix (CC BY-SA 4.0) for exact counts + best bilingual examples
    def scan_pairs(en_zh_iter: Any, bucket: str) -> None:
        seen_en: set[str] = set()
        for en_raw, zh_raw in en_zh_iter:
            en = en_raw.strip()
            if not en or en.lower() in seen_en:
                continue
            toks_lower = [t.lower() for t in WORD_TOKEN_RE.findall(en)]
            n = len(toks_lower)
            if n < 5 or n > 28:
                continue
            matched_here: set[str] = set()
            for k in (2, 3, 4):
                for i in range(n - k + 1):
                    ph = " ".join(toks_lower[i:i + k])
                    if ph in candidates and ph not in matched_here:
                        matched_here.add(ph)
            if not matched_here:
                continue
            seen_en.add(en.lower())
            # Score sentence lazily
            zh = zhconv.convert(zh_raw.strip(), "zh-hans")
            cjk_cnt = len(HAS_CJK_RE.findall(zh))
            good_len = 7 <= n <= 22
            good_punct = en[0].isupper() and en[-1] in ".?"
            sc = 50.0 + (20.0 if good_len else 0.0) + (8.0 if good_punct else -10.0)
            if bucket == "tatoeba":
                sc += 6.0
            if cjk_cnt == 0:
                sc -= 100.0
            elif 0.8 <= cjk_cnt / max(n, 1) <= 3.6:
                sc += 6.0
            if re.search(r"\b(?:Tom|Mary|John|Bob|Bill|Alice|Jack|Jane|Kate|Sami|Layla)\b", en):
                sc -= 30.0
            for ph in matched_here:
                c = candidates[ph]
                if bucket == "tatoeba":
                    c["tatoeba_hits"] += 1
                    ex_list = c["ex_tatoeba"]
                else:
                    c["wiki_hits"] += 1
                    ex_list = c["ex_wiki"]
                if cjk_cnt > 0 and (len(ex_list) < 2 or sc > ex_list[-1][0]):
                    ex_list.append((round(sc, 1), en, zh))
                    ex_list.sort(key=lambda x: x[0], reverse=True)
                    del ex_list[2:]

    mt_zip = tatoeba_dir / "cmn-eng.zip"
    if mt_zip.exists():
        with zipfile.ZipFile(mt_zip) as z:
            lines = z.read("cmn.txt").decode("utf-8").splitlines()
            scan_pairs((ln.split("\t")[:2] for ln in lines if len(ln.split("\t")) >= 2), "tatoeba")

    for fname, bkt in [
        ("hf_tatoeba_enzh_train.parquet", "tatoeba"),
        ("hf_tatoeba_enzh_dev.parquet", "tatoeba"),
        ("wikimatrix_enzh_train.parquet", "wiki"),
        ("wikimatrix_enzh_dev.parquet", "wiki"),
    ]:
        pf = tatoeba_dir / fname
        if pf.exists():
            tbl = pq.read_table(pf)
            cols = tbl.column_names
            scan_pairs(
                ((str(e), str(z)) for e, z in zip(tbl[cols[0]].to_pylist(), tbl[cols[1]].to_pylist()) if e and z),
                bkt,
            )

    # Pass 3: rank & split into mutually exclusive core (600) and academic (800)
    core_chosen: list[dict[str, Any]] = []
    used: set[str] = set()

    # Seed core first
    for wl in SEED_CORE_PHRASES:
        if wl in candidates and wl not in used:
            candidates[wl]["book"] = "phrases-core"
            core_chosen.append(candidates[wl])
            used.add(wl)

    # Score remaining for phrases-core: favor phrasal verbs + high Tatoeba hits + OEWN examples
    core_pool: list[tuple[float, str]] = []
    for wl, c in candidates.items():
        if wl in used or wl in seed_acad:
            continue
        toks = wl.split()
        is_phrasal_verb = ("v" in c["oewn_pos_set"]) and any(t in PARTICLES for t in toks[1:])
        is_adv_prep = any(p in c["oewn_pos_set"] for p in ("adv", "adj")) and any(t in FUNC_WORDS for t in toks)
        has_bi_ex = bool(c["ex_tatoeba"] or c["ex_wiki"])
        if not has_bi_ex and not c["oewn_examples"]:
            continue
        if not (is_phrasal_verb or is_adv_prep or c["tags"]):
            continue
        if (c["tatoeba_hits"] * 2 + c["wiki_hits"]) < 2 and not c["tags"]:
            continue
        # Penalize 2-word literal noun combos
        if c["primary_pos"] == "n" and not is_phrasal_verb and not is_adv_prep:
            continue
        score = (
            c["tatoeba_hits"] * 3.0
            + min(c["wiki_hits"], 120) * 0.8
            + (45.0 if is_phrasal_verb else 0.0)
            + (25.0 if is_adv_prep else 0.0)
            + (20.0 if c["in_oewn"] else 0.0)
            + (15.0 if c["ex_tatoeba"] else 0.0)
            + (30.0 if c["tags"] else 0.0)
        )
        core_pool.append((score, wl))

    core_pool.sort(reverse=True)
    for _sc, wl in core_pool:
        if len(core_chosen) >= core_limit:
            break
        candidates[wl]["book"] = "phrases-core"
        core_chosen.append(candidates[wl])
        used.add(wl)

    # Academic: seed first, then WikiMatrix-weighted formal phrasal/prep/adj/adv expressions
    acad_chosen: list[dict[str, Any]] = []
    for wl in SEED_ACADEMIC_PHRASES:
        if wl in candidates and wl not in used:
            candidates[wl]["book"] = "phrases-academic"
            acad_chosen.append(candidates[wl])
            used.add(wl)

    acad_pool: list[tuple[float, str]] = []
    for wl, c in candidates.items():
        if wl in used:
            continue
        toks = wl.split()
        is_phrasal_verb = ("v" in c["oewn_pos_set"]) and any(t in PARTICLES for t in toks[1:])
        is_mod_expr = any(p in c["oewn_pos_set"] for p in ("adv", "adj")) and any(t in FUNC_WORDS for t in toks)
        has_bi_ex = bool(c["ex_wiki"] or c["ex_tatoeba"])
        has_any_ex = has_bi_ex or bool(c["oewn_examples"])
        if not has_any_ex:
            continue
        if not (c["in_oewn"] or (any(t in FUNC_WORDS for t in toks) and c["wiki_hits"] >= 3)):
            continue
        # Academic prefers WikiMatrix written register + OEWN-verified entries + non-noun expressions
        if c["primary_pos"] == "n" and not (is_phrasal_verb or is_mod_expr or c["wiki_hits"] >= 5):
            continue
        if c["wiki_hits"] == 0 and c["tatoeba_hits"] == 0 and not c["oewn_examples"]:
            continue
        score = (
            c["wiki_hits"] * 2.5
            + c["tatoeba_hits"] * 0.8
            + (35.0 if is_phrasal_verb else 0.0)
            + (30.0 if is_mod_expr else 0.0)
            + (25.0 if c["in_oewn"] else 0.0)
            + (15.0 if c["ex_wiki"] else 0.0)
            + (10.0 if any(t in {"to", "of", "with", "in", "on", "for", "from", "by", "against"} for t in toks) else 0.0)
            - (20.0 if c["primary_pos"] == "n" else 0.0)
        )
        acad_pool.append((score, wl))

    acad_pool.sort(reverse=True)
    for _sc, wl in acad_pool:
        if len(acad_chosen) >= academic_limit:
            break
        candidates[wl]["book"] = "phrases-academic"
        acad_chosen.append(candidates[wl])
        used.add(wl)

    # Attach best selected examples (max 2: prefer bilingual Tatoeba/WikiMatrix, fallback OEWN English)
    for grp in (core_chosen, acad_chosen):
        for c in grp:
            merged_ex: list[dict[str, Any]] = []
            # Core prefers Tatoeba first; Academic prefers WikiMatrix when Tatoeba is absent/weaker
            primary_list = c["ex_tatoeba"] if c["book"] == "phrases-core" else c["ex_wiki"]
            secondary_list = c["ex_wiki"] if c["book"] == "phrases-core" else c["ex_tatoeba"]
            p_src, p_lic = ("tatoeba", "CC-BY-2.0") if c["book"] == "phrases-core" else ("wikimatrix", "CC-BY-SA-4.0")
            s_src, s_lic = ("wikimatrix", "CC-BY-SA-4.0") if c["book"] == "phrases-core" else ("tatoeba", "CC-BY-2.0")
            seen_sent: set[str] = set()
            for sc, en, zh in primary_list:
                if en.lower() not in seen_sent and len(merged_ex) < 2:
                    seen_sent.add(en.lower())
                    merged_ex.append({
                        "en_text": en,
                        "zh_text": zh,
                        "register_score": sc,
                        "is_primary": 1 if not merged_ex else 0,
                        "source": p_src,
                        "license_tag": p_lic,
                    })
            for sc, en, zh in secondary_list:
                if en.lower() not in seen_sent and len(merged_ex) < 2:
                    seen_sent.add(en.lower())
                    merged_ex.append({
                        "en_text": en,
                        "zh_text": zh,
                        "register_score": sc,
                        "is_primary": 1 if not merged_ex else 0,
                        "source": s_src,
                        "license_tag": s_lic,
                    })
            if not merged_ex and c["oewn_examples"]:
                _pos, ex_en = c["oewn_examples"][0]
                if ex_en and len(ex_en) >= 8:
                    ex_disp = ex_en[0].upper() + ex_en[1:]
                    if ex_disp[-1] not in ".?!":
                        ex_disp += "."
                    merged_ex.append({
                        "en_text": ex_disp,
                        "zh_text": None,
                        "register_score": 55.0,
                        "is_primary": 1,
                        "source": "oewn-2026",
                        "license_tag": "CC-BY-4.0",
                    })
            c["selected_examples"] = merged_ex
            # Assign transparent freq_stars based on corpus hit rate for phrases
            hits = c["tatoeba_hits"] * 2 + c["wiki_hits"]
            if hits >= 80:
                c["freq_stars"] = 5
            elif hits >= 30:
                c["freq_stars"] = 4
            elif hits >= 10:
                c["freq_stars"] = 3
            elif hits >= 2:
                c["freq_stars"] = 2
            else:
                c["freq_stars"] = 1

    return core_chosen, acad_chosen
