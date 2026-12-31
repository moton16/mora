"""Deterministic, zero-hallucination Chinese etymology lineage translator for `words.db`.

Translates structured `word_etymology_sa.raw_etymology_en` entries (from `etymology-db` /
Kaikki, CC-BY-SA-4.0) into readable Simplified Chinese `etymology_chain_json` without
fabricating semantic stories or altering the 252 existing `source='agent'` entries.

Usage:
  python translate_etymology_zh.py --db D:\\MoraData\\words.db --report D:\\MoraData\\words_build_report.json
"""
from __future__ import annotations

import argparse
import json
import pathlib
import re
import sqlite3
import sys
from typing import Any

DEFAULT_DB = pathlib.Path(r"D:\MoraData\words.db")
DEFAULT_REPORT = pathlib.Path(r"D:\MoraData\words_build_report.json")

LANG_ZH: dict[str, str] = {
    "Abenaki": "阿贝纳基语",
    "Afrikaans": "南非荷兰语",
    "Albanian": "阿尔巴尼亚语",
    "Alemannic German": "阿勒曼尼德语",
    "Aleut": "阿留申语",
    "Ancient Greek": "古希腊语",
    "Andalusian Arabic": "安达卢西亚阿拉伯语",
    "Anglo-Norman": "盎格鲁-诺曼语",
    "Angloromani": "盎格鲁-罗姆语",
    "Arabic": "阿拉伯语",
    "Aramaic": "阿拉姆语",
    "Arawak": "阿拉瓦克语",
    "Basque": "巴斯克语",
    "Bavarian": "巴伐利亚德语",
    "Bengali": "孟加拉语",
    "Biblical Hebrew": "圣经希伯来语",
    "Brazilian Portuguese": "巴西葡萄牙语",
    "Breton": "布列塔尼语",
    "Byzantine Greek": "拜占庭希腊语",
    "Canadian French": "加拿大法语",
    "Cantonese": "粤语",
    "Catalan": "加泰罗尼亚语",
    "Chinese": "汉语",
    "Choctaw": "乔克托语",
    "Classical Nahuatl": "古典纳瓦特尔语",
    "Classical Persian": "古典波斯语",
    "Coptic": "科普特语",
    "Cornish": "康沃尔语",
    "Cree": "克里语",
    "Czech": "捷克语",
    "Danish": "丹麦语",
    "Demotic": "埃及世俗体",
    "Dutch": "荷兰语",
    "Ecclesiastical Latin": "教会拉丁语",
    "Egyptian": "古埃及语",
    "English": "英语",
    "Faroese": "法罗语",
    "Finnish": "芬兰语",
    "Frankish": "法兰克语",
    "French": "法语",
    "Gaulish": "高卢语",
    "German": "德语",
    "German Low German": "德意志低地德语",
    "Gothic": "哥特语",
    "Gujarati": "古吉拉特语",
    "Guugu Yimidhirr": "古古依米德语",
    "Hausa": "豪萨语",
    "Hebrew": "希伯来语",
    "Hindi": "印地语",
    "Hungarian": "匈牙利语",
    "Hunsrik": "洪斯吕克德语",
    "Ibibio": "伊比比奥语",
    "Icelandic": "冰岛语",
    "Irish": "爱尔兰语",
    "Italian": "意大利语",
    "Japanese": "日语",
    "Kannada": "卡纳达语",
    "Khmer": "高棉语",
    "Kildin Sami": "基尔丁萨米语",
    "Late Latin": "晚期拉丁语",
    "Latin": "拉丁语",
    "Laurentian": "劳伦琴语",
    "Lithuanian": "立陶宛语",
    "Lombardic": "伦巴第语",
    "Low German": "低地德语",
    "Malay": "马来语",
    "Malayalam": "马拉雅拉姆语",
    "Mandarin": "汉语普通话",
    "Mandinka": "曼丁卡语",
    "Mansi": "曼西语",
    "Maori": "毛利语",
    "Marathi": "马拉地语",
    "Medieval Latin": "中世纪拉丁语",
    "Miami": "迈阿密语",
    "Middle Chinese": "中古汉语",
    "Middle Dutch": "中古荷兰语",
    "Middle English": "中古英语",
    "Middle French": "中古法语",
    "Middle High German": "中古高地德语",
    "Middle Irish": "中古爱尔兰语",
    "Middle Low German": "中古低地德语",
    "Middle Persian": "中古波斯语",
    "Middle Scots": "中古苏格兰语",
    "Min Nan": "闽南语",
    "Nafaanra": "纳凡拉语",
    "Nahuatl": "纳瓦特尔语",
    "Neapolitan": "那不勒斯语",
    "Nepali": "尼泊尔语",
    "New Latin": "新拉丁语",
    "Norman": "诺曼语",
    "Norn": "诺恩语",
    "North Frisian": "北弗里西亚语",
    "Northern Middle English": "北部中古英语",
    "Norwegian": "挪威语",
    "Norwegian Bokmål": "书面挪威语",
    "Norwegian Nynorsk": "新挪威语",
    "Occitan": "奥克语",
    "Ojibwe": "奥吉布瓦语",
    "Old Breton": "古布列塔尼语",
    "Old Catalan": "古加泰罗尼亚语",
    "Old Church Slavonic": "古教会斯拉夫语",
    "Old Danish": "古丹麦语",
    "Old Dutch": "古荷兰语",
    "Old East Slavic": "古东斯拉夫语",
    "Old English": "古英语",
    "Old French": "古法语",
    "Old Frisian": "古弗里西亚语",
    "Old High German": "古高地德语",
    "Old Irish": "古爱尔兰语",
    "Old Italian": "古意大利语",
    "Old Norse": "古诺尔斯语",
    "Old Northern French": "古北法语",
    "Old Occitan": "古奥克语",
    "Old Saxon": "古撒克逊语",
    "Old Spanish": "古西班牙语",
    "Old Swedish": "古瑞典语",
    "Old Tupi": "古图皮语",
    "Old Turkic": "古突厥语",
    "Oriya": "奥里亚语",
    "Ottoman Turkish": "奥斯曼土耳其语",
    "Pennsylvania German": "宾夕法尼亚德语",
    "Persian": "波斯语",
    "Picard": "皮卡第语",
    "Polish": "波兰语",
    "Portuguese": "葡萄牙语",
    "Proto-Algonquian": "原始阿尔冈昆语",
    "Proto-Arawak": "原始阿拉瓦克语",
    "Proto-Balto-Slavic": "原始波罗的-斯拉夫语",
    "Proto-Brythonic": "原始布立吞语",
    "Proto-Celtic": "原始凯尔特语",
    "Proto-Eastern Malayo-Polynesian": "原始东马来-波利尼西亚语",
    "Proto-Germanic": "原始日耳曼语",
    "Proto-Indo-Aryan": "原始印度-雅利安语",
    "Proto-Indo-European": "原始印欧语",
    "Proto-Indo-Iranian": "原始印度-伊朗语",
    "Proto-Nahuan": "原始纳瓦语",
    "Proto-Norse": "原始诺尔斯语",
    "Proto-Oceanic": "原始大洋洲语",
    "Proto-Polynesian": "原始波利尼西亚语",
    "Proto-Sino-Tibetan": "原始汉藏语",
    "Proto-Slavic": "原始斯拉夫语",
    "Proto-Turkic": "原始突厥语",
    "Proto-West Germanic": "原始西日耳曼语",
    "Punjabi": "旁遮普语",
    "Quechua": "克丘亚语",
    "Rioplatense Spanish": "拉普拉塔西班牙语",
    "Romani": "罗姆语",
    "Romanian": "罗马尼亚语",
    "Russian": "俄语",
    "Sanskrit": "梵语",
    "Saterland Frisian": "沙特弗里西亚语",
    "Sauraseni Prakrit": "首罗色尼俗语",
    "Scots": "苏格兰语",
    "Scottish Gaelic": "苏格兰盖尔语",
    "Serbo-Croatian": "塞尔维亚-克罗地亚语",
    "Slovak": "斯洛伐克语",
    "Spanish": "西班牙语",
    "Swahili": "斯瓦希里语",
    "Swedish": "瑞典语",
    "Tamil": "泰米尔语",
    "Tatar": "鞑靼语",
    "Taíno": "泰诺语",
    "Telugu": "泰卢固语",
    "Temne": "泰姆奈语",
    "Tibetan": "藏语",
    "Tocharian B": "吐火罗语 B",
    "Translingual": "跨语言",
    "Tundra Enets": "冻土埃涅茨语",
    "Tundra Nenets": "冻土涅涅茨语",
    "Turkish": "土耳其语",
    "Undetermined": "未明语源",
    "Urdu": "乌尔都语",
    "Venetian": "威尼斯语",
    "Vietnamese": "越南语",
    "Vili": "维利语",
    "Vulgar Latin": "通俗拉丁语",
    "Walloon": "瓦隆语",
    "Wayuu": "瓦尤语",
    "Welsh": "威尔士语",
    "West Flemish": "西佛兰芒语",
    "West Frisian": "西弗里西亚语",
    "Wolof": "沃洛夫语",
    "Yiddish": "意第绪语",
    "Yucatec Maya": "尤卡坦玛雅语",
}

REL_ORDER: list[str] = [
    "inherited_from",
    "borrowed_from",
    "unadapted_borrowing_from",
    "learned_borrowing_from",
    "derived_from",
    "calque_of",
    "back-formation_from",
    "clipping_of",
    "abbreviation_of",
    "blend_of",
    "compound_of",
    "named_after",
    "has_root",
    "has_prefix",
    "has_prefix_with_root",
    "has_confix",
    "has_suffix",
    "has_affix",
    "is_onomatopoeic",
    "doublet_with",
    "cognate_of",
    "etymologically_related_to",
]

REL_LABEL_ZH: dict[str, str] = {
    "inherited_from": "继承自",
    "borrowed_from": "借自",
    "unadapted_borrowing_from": "直接借自",
    "learned_borrowing_from": "书卷借自",
    "derived_from": "派生自",
    "calque_of": "仿译自",
    "back-formation_from": "逆构自",
    "clipping_of": "缩略自",
    "abbreviation_of": "缩写自",
    "blend_of": "混成自",
    "compound_of": "复合自",
    "named_after": "得名于",
    "has_root": "词根",
    "has_prefix": "前缀",
    "has_prefix_with_root": "构词",
    "has_confix": "前后缀",
    "has_suffix": "后缀",
    "has_affix": "词缀",
    "is_onomatopoeic": "拟声词",
    "doublet_with": "双式词",
    "cognate_of": "同源词",
    "etymologically_related_to": "词源相关",
}

SEMICOLON_RE = re.compile(r"^([a-z_-]+)\s+([^:]+):(.*)$")


def tr_lang(lang: str) -> str:
    cleaned = lang.strip()
    if cleaned not in LANG_ZH:
        raise ValueError(f"Unmapped etymology language: {cleaned!r}")
    return LANG_ZH[cleaned]


def fmt_term(lang: str, term: str) -> str:
    term_clean = term.strip()
    lang_zh = tr_lang(lang)
    if lang.strip() == "English":
        return term_clean
    return f"{lang_zh} {term_clean}" if term_clean else lang_zh


def dedupe_preserve(items: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for it in items:
        if it and it not in seen:
            seen.add(it)
            out.append(it)
    return out


def translate_raw_etymology(word: str, raw: str) -> dict[str, Any]:
    raw_clean = raw.strip()
    wl = word.strip().lower()

    # Case 1: arrow lineage format, e.g. "English:abandon → Late Latin:bannum"
    if "→" in raw_clean and ";" not in raw_clean:
        segs: list[str] = []
        for idx, seg in enumerate(raw_clean.split("→")):
            seg = seg.strip()
            if ":" not in seg:
                continue
            lang, term = seg.split(":", 1)
            lang_s = lang.strip()
            term_s = term.strip()
            # Drop redundant leading "English:<self>" when subsequent steps exist
            if idx == 0 and lang_s == "English" and term_s.lower() == wl:
                continue
            segs.append(fmt_term(lang_s, term_s))
        segs = dedupe_preserve(segs)
        if not segs:
            # Fallback if only self appeared
            segs = [f"英语 {word.strip()}"]
        stage_origin = " → ".join(segs)
        summary_zh = f"源自{stage_origin}。"
        return {
            "stage_origin": stage_origin[:200],
            "stage_literal": "",
            "stage_modern": "",
            "summary_zh": summary_zh[:300],
            "mode": "lineage_translated",
            "source": "etymology-db",
        }

    # Case 2: semicolon-delimited relation triples
    grouped: dict[str, list[str]] = {}
    has_onomatopoeic = False
    for part in raw_clean.split(";"):
        part = part.strip()
        if not part:
            continue
        if part == "is_onomatopoeic":
            has_onomatopoeic = True
            continue
        m = SEMICOLON_RE.match(part)
        if not m:
            raise ValueError(f"Unmatched etymology segment for {word!r}: {part!r}")
        rel, lang, term = m.group(1), m.group(2).strip(), m.group(3).strip()
        if rel not in REL_LABEL_ZH:
            raise ValueError(f"Unmapped relation {rel!r} for {word!r}")
        if rel == "is_onomatopoeic":
            has_onomatopoeic = True
            continue
        # Skip self-referential "English:<self>" in related lists to avoid noise
        if rel == "etymologically_related_to" and lang == "English" and term.lower() == wl:
            continue
        label = fmt_term(lang, term)
        grouped.setdefault(rel, [])
        if label not in grouped[rel]:
            grouped[rel].append(label)

    clauses: list[str] = []
    origin_parts: list[str] = []

    if has_onomatopoeic:
        clauses.append("拟声词")

    for rel in REL_ORDER:
        if rel == "is_onomatopoeic":
            continue
        vals = grouped.get(rel)
        if not vals:
            continue
        # Cap noisy cognate/related lists while keeping core lineage intact
        limit = 3 if rel in {"cognate_of", "etymologically_related_to", "doublet_with"} else 4
        picked = vals[:limit]
        label_zh = REL_LABEL_ZH[rel]
        if rel in {
            "inherited_from",
            "borrowed_from",
            "unadapted_borrowing_from",
            "learned_borrowing_from",
            "derived_from",
            "calque_of",
            "back-formation_from",
            "clipping_of",
            "abbreviation_of",
            "named_after",
        }:
            joined = "、".join(picked)
            sep = " " if joined and joined[0].isascii() else ""
            clause = f"{label_zh}{sep}{joined}"
            origin_parts.append(clause)
            clauses.append(clause)
        elif rel in {"blend_of", "compound_of"}:
            clause = f"{label_zh} {' + '.join(picked)}"
            origin_parts.append(clause)
            clauses.append(clause)
        elif rel in {
            "has_root",
            "has_prefix",
            "has_prefix_with_root",
            "has_confix",
            "has_suffix",
            "has_affix",
        }:
            clauses.append(f"{label_zh}：{' + '.join(picked)}")
        else:
            clauses.append(f"{label_zh}：{'、'.join(picked)}")

    # Keep summary crisp and readable
    summary_body = "；".join(clauses[:4]) if clauses else "词源记录见原词典条目"
    if not summary_body.endswith("。"):
        summary_zh = f"{summary_body}。"
    else:
        summary_zh = summary_body

    stage_origin = "；".join(origin_parts[:3]) if origin_parts else summary_body
    return {
        "stage_origin": stage_origin[:200],
        "stage_literal": "",
        "stage_modern": "",
        "summary_zh": summary_zh[:300],
        "mode": "lineage_translated",
        "source": "etymology-db",
    }


def run(db_path: pathlib.Path, report_path: pathlib.Path | None = None, dry_run: bool = False) -> dict[str, Any]:
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    rows = cur.execute(
        """
        SELECT e.word_id, w.word, e.source, e.etymology_chain_json, e.raw_etymology_en
        FROM word_etymology_sa e
        JOIN words w ON w.id = e.word_id
        WHERE (e.etymology_chain_json IS NULL OR e.etymology_chain_json = '')
          AND e.raw_etymology_en IS NOT NULL AND e.raw_etymology_en != ''
          AND COALESCE(e.source, '') != 'agent'
        ORDER BY e.word_id ASC
        """
    ).fetchall()

    updates: list[tuple[str, int]] = []
    samples: list[dict[str, str]] = []
    for wid, word, _src, _existing, raw in rows:
        chain_obj = translate_raw_etymology(word, raw)
        updates.append((json.dumps(chain_obj, ensure_ascii=False), int(wid)))
        if len(samples) < 8 or word in {"abandon", "abide", "accelerate", "ability"}:
            samples.append({"word": word, "raw": raw[:120], "summary_zh": chain_obj["summary_zh"]})

    if not dry_run:
        cur.executemany(
            "UPDATE word_etymology_sa SET etymology_chain_json = ? WHERE word_id = ?;",
            updates,
        )
        conn.commit()

    agent_cnt = cur.execute("SELECT COUNT(*) FROM word_etymology_sa WHERE source = 'agent';").fetchone()[0]
    with_chain_cnt = cur.execute(
        "SELECT COUNT(*) FROM word_etymology_sa WHERE etymology_chain_json IS NOT NULL AND etymology_chain_json != '';"
    ).fetchone()[0]
    remaining_no_chain = cur.execute(
        """
        SELECT COUNT(*) FROM words w
        LEFT JOIN word_etymology_sa e ON e.word_id = w.id
        WHERE w.entry_type = 'word'
          AND (e.etymology_chain_json IS NULL OR e.etymology_chain_json = '')
        """
    ).fetchone()[0]
    conn.close()

    if not dry_run and report_path and report_path.exists():
        rep = json.loads(report_path.read_text(encoding="utf-8"))
        rep["etymology_agent_count"] = agent_cnt
        rep["etymology_lineage_zh_count"] = len(updates) if updates else rep.get("etymology_lineage_zh_count", 0)
        rep["etymology_with_zh_chain_total"] = with_chain_cnt
        rep["etymology_pending_zh_chain_words"] = remaining_no_chain
        report_path.write_text(json.dumps(rep, ensure_ascii=False, indent=2), encoding="utf-8")

    return {
        "translated_rows": len(updates),
        "agent_rows_preserved": agent_cnt,
        "etymology_with_zh_chain_total": with_chain_cnt,
        "remaining_words_without_chain": remaining_no_chain,
        "dry_run": dry_run,
        "samples": samples[:12],
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", type=pathlib.Path, default=DEFAULT_DB)
    ap.add_argument("--report", type=pathlib.Path, default=DEFAULT_REPORT)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    res = run(args.db, args.report, dry_run=args.dry_run)
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
