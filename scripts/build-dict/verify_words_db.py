"""Comprehensive SQL verification comparing upgraded `words.db` against `words.db.bak-alpha1`."""
from __future__ import annotations

import argparse
import json
import pathlib
import sqlite3
import sys
from typing import Any


def verify(db_path: pathlib.Path, backup_path: pathlib.Path) -> dict[str, Any]:
    assert db_path.exists(), f"Missing DB: {db_path}"
    assert backup_path.exists(), f"Missing backup DB: {backup_path}"

    old = sqlite3.connect(f"file:{backup_path}?mode=ro", uri=True)
    new = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)

    # 1. SQLite integrity
    integrity = new.execute("PRAGMA integrity_check;").fetchone()[0]
    assert integrity == "ok", f"integrity_check failed: {integrity}"

    # 2. Exact ID stability for ALL 6,559 legacy words
    old_words = dict(old.execute("SELECT id, word FROM words;").fetchall())
    new_words_by_id = dict(new.execute("SELECT id, word FROM words;").fetchall())
    id_drifts = [
        (wid, old_w, new_words_by_id.get(wid))
        for wid, old_w in old_words.items()
        if new_words_by_id.get(wid) != old_w
    ]
    new_only_min_id = new.execute(
        "SELECT MIN(id) FROM words WHERE id > ?;",
        (max(old_words.keys()),),
    ).fetchone()[0]

    # 3. Empty pos_defs_json = 0
    empty_defs = []
    for wid, w, pj in new.execute("SELECT id, word, pos_defs_json FROM words;"):
        try:
            arr = json.loads(pj)
            if not isinstance(arr, list) or len(arr) == 0 or any(not (x.get("zh") or "").strip() for x in arr):
                empty_defs.append((wid, w, pj))
        except Exception:
            empty_defs.append((wid, w, pj))

    # 4. 9 P0 words specifically verified
    p0_9 = ["cyberspace", "emerging", "funding", "grants", "internet", "laptop", "online", "processing", "rainforest"]
    p0_check = {}
    for pw in p0_9:
        r = new.execute(
            "SELECT id, pos_defs_json, domain_notes_json, phonetic_us, phonetic_uk FROM words WHERE word = ?;",
            (pw,),
        ).fetchone()
        p0_check[pw] = {
            "id": r[0],
            "pos_defs": json.loads(r[1]),
            "domain_notes": json.loads(r[2]) if r[2] else None,
            "has_dual_ipa": bool(r[3] and r[4]),
        }

    # 5. reservior / reservoir / uptodate / up-to-date check
    var_check = {}
    for vw in ("reservior", "reservoir", "uptodate", "up-to-date"):
        r = new.execute(
            "SELECT id, lemma, phonetic_us, phonetic_uk, domain_notes_json FROM words WHERE word = ?;",
            (vw,),
        ).fetchone()
        var_check[vw] = {
            "id": r[0],
            "lemma": r[1],
            "has_dual_ipa": bool(r[2] and r[3]),
            "domain_notes": json.loads(r[4]) if r[4] else None,
        }

    # 6. Missing dual IPA check (all 6,559 legacy words MUST be 0; report any unlisted rare new words honestly)
    legacy_max_id = max(old_words.keys())
    legacy_miss_ipa_words = new.execute(
        """
        SELECT id, word, phonetic_us, phonetic_uk FROM words
        WHERE id <= ? AND entry_type = 'word'
          AND (phonetic_us IS NULL OR phonetic_us = '' OR phonetic_uk IS NULL OR phonetic_uk = '');
        """,
        (legacy_max_id,),
    ).fetchall()
    miss_ipa_words = new.execute(
        """
        SELECT id, word, phonetic_us, phonetic_uk FROM words
        WHERE entry_type = 'word'
          AND (phonetic_us IS NULL OR phonetic_us = '' OR phonetic_uk IS NULL OR phonetic_uk = '');
        """
    ).fetchall()
    miss_ipa_phrases = new.execute(
        """
        SELECT id, word FROM words
        WHERE entry_type = 'phrase'
          AND (phonetic_us IS NULL OR phonetic_us = '' OR phonetic_uk IS NULL OR phonetic_uk = '');
        """
    ).fetchall()

    # 7. 252 Agent-enriched entries & 475 agent examples preserved 100%
    old_agent_et = {
        r[0]: r[1:]
        for r in old.execute(
            "SELECT word_id, origin_lang, morphemes_json, etymology_chain_json, license_tag "
            "FROM word_etymology_sa WHERE source = 'agent';"
        )
    }
    new_agent_et = {
        r[0]: r[1:]
        for r in new.execute(
            "SELECT word_id, origin_lang, morphemes_json, etymology_chain_json, license_tag "
            "FROM word_etymology_sa WHERE source = 'agent';"
        )
    }
    agent_et_preserved = sum(1 for k, v in old_agent_et.items() if new_agent_et.get(k) == v)

    old_agent_ex_cnt = old.execute("SELECT COUNT(*) FROM word_examples WHERE source = 'agent';").fetchone()[0]
    new_agent_ex_cnt = new.execute("SELECT COUNT(*) FROM word_examples WHERE source = 'agent';").fetchone()[0]

    # 8. audio_entries 100% preserved
    old_audio_cnt = old.execute("SELECT COUNT(*) FROM audio_entries;").fetchone()[0]
    new_audio_cnt = new.execute("SELECT COUNT(*) FROM audio_entries;").fetchone()[0]

    # 9. Wordbooks
    wb_rows = [
        {
            "id": r[0],
            "name": r[1],
            "entry_type": r[2],
            "total_count": r[3],
            "actual_items": new.execute("SELECT COUNT(*) FROM wordbook_items WHERE book_id = ?;", (r[0],)).fetchone()[0],
            "source": r[4],
            "license": r[5],
            "year": r[6],
            "recommended_order": r[7],
        }
        for r in new.execute(
            "SELECT id, name, entry_type, total_count, source, license, year, recommended_order "
            "FROM wordbooks ORDER BY recommended_order, id;"
        )
    ]

    # 10. Coverage stats
    single_cnt = new.execute("SELECT COUNT(*) FROM words WHERE entry_type = 'word';").fetchone()[0]
    phrase_cnt = new.execute("SELECT COUNT(*) FROM words WHERE entry_type = 'phrase';").fetchone()[0]
    total_cnt = single_cnt + phrase_cnt

    en_defs_total_rows = new.execute("SELECT COUNT(*) FROM word_en_defs_sa;").fetchone()[0]
    en_defs_words = new.execute(
        "SELECT COUNT(DISTINCT word_id) FROM word_en_defs_sa ed JOIN words w ON w.id = ed.word_id WHERE w.entry_type = 'word';"
    ).fetchone()[0]
    en_defs_phrases = new.execute(
        "SELECT COUNT(DISTINCT word_id) FROM word_en_defs_sa ed JOIN words w ON w.id = ed.word_id WHERE w.entry_type = 'phrase';"
    ).fetchone()[0]
    en_defs_by_src = [
        list(r) for r in new.execute("SELECT source, license, COUNT(*) FROM word_en_defs_sa GROUP BY 1,2 ORDER BY 3 DESC;")
    ]

    freq_dist_words = dict(
        new.execute("SELECT freq_stars, COUNT(*) FROM words WHERE entry_type='word' GROUP BY 1 ORDER BY 1;").fetchall()
    )
    freq_dist_phrases = dict(
        new.execute("SELECT freq_stars, COUNT(*) FROM words WHERE entry_type='phrase' GROUP BY 1 ORDER BY 1;").fetchall()
    )

    rel_by_type = dict(new.execute("SELECT rel_type, COUNT(*) FROM word_relations GROUP BY 1 ORDER BY 1;").fetchall())
    derive_cov = new.execute("SELECT COUNT(DISTINCT word_id) FROM word_relations WHERE rel_type='derive';").fetchone()[0]
    colloc_cov = new.execute("SELECT COUNT(DISTINCT word_id) FROM word_relations WHERE rel_type='colloc';").fetchone()[0]
    syn_cov = new.execute("SELECT COUNT(DISTINCT word_id) FROM word_relations WHERE rel_type='syn';").fetchone()[0]
    ant_cov = new.execute("SELECT COUNT(DISTINCT word_id) FROM word_relations WHERE rel_type='ant';").fetchone()[0]

    etym_total = new.execute("SELECT COUNT(*) FROM word_etymology_sa;").fetchone()[0]
    etym_zh_chain = new.execute(
        "SELECT COUNT(*) FROM word_etymology_sa WHERE etymology_chain_json IS NOT NULL AND etymology_chain_json != '';"
    ).fetchone()[0]
    etym_pending_words = new.execute(
        """
        SELECT COUNT(*) FROM words w
        LEFT JOIN word_etymology_sa e ON e.word_id = w.id
        WHERE w.entry_type = 'word'
          AND (e.etymology_chain_json IS NULL OR e.etymology_chain_json = '');
        """
    ).fetchone()[0]

    ex_words = new.execute(
        "SELECT COUNT(DISTINCT ex.word_id) FROM word_examples ex JOIN words w ON w.id = ex.word_id WHERE w.entry_type='word';"
    ).fetchone()[0]
    ex_words_bi = new.execute(
        "SELECT COUNT(DISTINCT ex.word_id) FROM word_examples ex JOIN words w ON w.id = ex.word_id "
        "WHERE w.entry_type='word' AND ex.zh_text IS NOT NULL AND ex.zh_text != '';"
    ).fetchone()[0]
    ex_phrases = new.execute(
        "SELECT COUNT(DISTINCT ex.word_id) FROM word_examples ex JOIN words w ON w.id = ex.word_id WHERE w.entry_type='phrase';"
    ).fetchone()[0]
    ex_phrases_bi = new.execute(
        "SELECT COUNT(DISTINCT ex.word_id) FROM word_examples ex JOIN words w ON w.id = ex.word_id "
        "WHERE w.entry_type='phrase' AND ex.zh_text IS NOT NULL AND ex.zh_text != '';"
    ).fetchone()[0]
    ex_by_src = [list(r) for r in new.execute("SELECT source, license_tag, COUNT(*) FROM word_examples GROUP BY 1,2 ORDER BY 3 DESC;")]

    discrim_rows = new.execute("SELECT COUNT(*) FROM word_discriminations;").fetchone()[0]
    discrim_words = new.execute("SELECT COUNT(DISTINCT word_id) FROM word_discriminations;").fetchone()[0]
    roots_rows = new.execute("SELECT COUNT(*) FROM word_roots;").fetchone()[0]

    under_3_dist = new.execute(
        "SELECT COUNT(*) FROM words w WHERE w.entry_type='word' AND "
        "(SELECT COUNT(*) FROM word_distractors d WHERE d.word_id = w.id) < 3;"
    ).fetchone()[0]

    cyr_schwa = new.execute(
        "SELECT COUNT(*) FROM words WHERE phonetic_us LIKE '%' || char(0x04d9) || '%' OR phonetic_uk LIKE '%' || char(0x04d9) || '%';"
    ).fetchone()[0]

    # Sample forbidden source check in meta/tables
    forbidden_hits = 0
    for tbl, col in [("meta", "value"), ("wordbooks", "source"), ("word_en_defs_sa", "source"), ("word_etymology_sa", "source"), ("word_examples", "source")]:
        c = new.execute(
            f"SELECT COUNT(*) FROM {tbl} WHERE lower({col}) LIKE '%kylebing%' OR lower({col}) LIKE '%kajweb%' "
            f"OR lower({col}) LIKE '%etymonline%' OR lower({col}) LIKE '%opensubtitles%' OR lower({col}) LIKE '%mahavivo%';"
        ).fetchone()[0]
        forbidden_hits += c

    # Sample FTS lookup check
    fts_laptop = new.execute("SELECT rowid FROM words_fts WHERE words_fts MATCH '笔记本电脑';").fetchall()
    fts_phrase = new.execute("SELECT rowid FROM words_fts WHERE words_fts MATCH '\"account for\"';").fetchall()

    # Check phrase sample
    phrase_samples = [
        {"id": r[0], "word": r[1], "pos": r[2], "defs": json.loads(r[3]), "stars": r[4]}
        for r in new.execute(
            "SELECT id, word, primary_pos, pos_defs_json, freq_stars FROM words WHERE entry_type='phrase' LIMIT 8;"
        )
    ]

    old.close()
    new.close()

    res = {
        "integrity_check": integrity,
        "db_size_mb": round(db_path.stat().st_size / (1024 * 1024), 2),
        "legacy_words_count": len(old_words),
        "legacy_id_changes": len(id_drifts),
        "id_drifts_sample": id_drifts[:5],
        "new_entries_min_id": new_only_min_id,
        "total_entries": total_cnt,
        "single_words": single_cnt,
        "phrases": phrase_cnt,
        "empty_pos_defs_count": len(empty_defs),
        "empty_pos_defs_sample": empty_defs[:10],
        "legacy_missing_dual_ipa_words": len(legacy_miss_ipa_words),
        "missing_dual_ipa_single_words": len(miss_ipa_words),
        "missing_dual_ipa_words_list": [r[1] for r in miss_ipa_words],
        "missing_dual_ipa_phrases": len(miss_ipa_phrases),
        "missing_dual_ipa_phrases_list": [r[1] for r in miss_ipa_phrases],
        "legacy_agent_etym_count": len(old_agent_et),
        "preserved_agent_etym_count": agent_et_preserved,
        "legacy_agent_examples_count": old_agent_ex_cnt,
        "preserved_agent_examples_count": new_agent_ex_cnt,
        "legacy_audio_entries": old_audio_cnt,
        "preserved_audio_entries": new_audio_cnt,
        "single_words_lt3_distractors": under_3_dist,
        "cyrillic_schwa_remaining": cyr_schwa,
        "forbidden_source_hits": forbidden_hits,
        "wordbooks_count": len(wb_rows),
        "wordbooks": wb_rows,
        "word_en_defs_sa": {
            "total_rows": en_defs_total_rows,
            "single_words_covered": en_defs_words,
            "single_words_pct": round(en_defs_words / max(single_cnt, 1) * 100, 2),
            "phrases_covered": en_defs_phrases,
            "phrases_pct": round(en_defs_phrases / max(phrase_cnt, 1) * 100, 2),
            "by_source": en_defs_by_src,
        },
        "freq_stars": {
            "words": freq_dist_words,
            "phrases": freq_dist_phrases,
        },
        "relations": {
            "by_type": rel_by_type,
            "derive_words_covered": derive_cov,
            "colloc_words_covered": colloc_cov,
            "syn_words_covered": syn_cov,
            "ant_words_covered": ant_cov,
        },
        "etymology_sa": {
            "total_rows": etym_total,
            "zh_chain_done": etym_zh_chain,
            "single_words_pending_zh_chain": etym_pending_words,
        },
        "examples": {
            "single_words_covered": ex_words,
            "single_words_bilingual": ex_words_bi,
            "phrases_covered": ex_phrases,
            "phrases_bilingual": ex_phrases_bi,
            "by_source": ex_by_src,
        },
        "discriminations": {
            "rows": discrim_rows,
            "words_covered": discrim_words,
        },
        "word_roots_rows": roots_rows,
        "fts_laptop_hits": len(fts_laptop),
        "fts_account_for_hits": len(fts_phrase),
        "p0_9_check": p0_check,
        "variant_check": var_check,
        "phrase_samples": phrase_samples,
    }
    return res


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", type=pathlib.Path, default=pathlib.Path(r"D:\MoraData\words.db"))
    ap.add_argument("--backup", type=pathlib.Path, default=pathlib.Path(r"D:\MoraData\words.db.bak-alpha1"))
    args = ap.parse_args()
    res = verify(args.db, args.backup)
    print(json.dumps(res, ensure_ascii=False, indent=2))

    # Hard gates
    assert res["integrity_check"] == "ok"
    assert res["legacy_id_changes"] == 0, f"ID drift detected: {res['id_drifts_sample']}"
    assert res["empty_pos_defs_count"] == 0, f"Empty defs remaining: {res['empty_pos_defs_sample']}"
    assert res["legacy_missing_dual_ipa_words"] == 0, f"Legacy missing IPA: {res['legacy_missing_dual_ipa_words']}"
    assert res["preserved_agent_etym_count"] == 252
    assert res["preserved_agent_examples_count"] == 475
    assert res["preserved_audio_entries"] == res["legacy_audio_entries"]
    assert res["single_words_lt3_distractors"] == 0
    assert res["cyrillic_schwa_remaining"] == 0
    assert res["forbidden_source_hits"] == 0
    assert all(wb["total_count"] == wb["actual_items"] for wb in res["wordbooks"])
    print("\nALL HARD VERIFICATION GATES PASSED!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
