"""Sharded enrichment queue exporter and idempotent `mora-enrich-v1` merger for `words.db`.

Workflow (zero third-party API glue — agent subagent driven):
  1. `export-queue`: Exports prioritized sharded JSONL anchor queues under `D:\\MoraData\\enrich-queue\\`
     (Priority 1: words lacking any HQ example; Priority 2: Top 1,000 high-frequency/polysemous words
     lacking a 3-stage Chinese etymology chain).
  2. Parallel agent subagents process shards into `mora-enrich-v1` JSON/JSONL files.
  3. `merge`: Validates every entry via `validate_enrichment.py`, resolves `b:pending` against `words.db`,
     and idempotently merges into `word_etymology_sa`, `word_examples`, and `words.pos_defs_json`.
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sqlite3
import sys
from typing import Any

from validate_enrichment import project_to_a1_words_db, validate_entry

DEFAULT_DB = pathlib.Path(r"D:\MoraData\words.db")
DEFAULT_QUEUE_DIR = pathlib.Path(r"D:\MoraData\enrich-queue")


def export_queue(
    db_path: pathlib.Path,
    out_dir: pathlib.Path,
    shard_size: int = 20,
    top_poly_limit: int = 1000,
    include_phrases: bool = False,
) -> dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row

    # Backward-compatible detection for words.db v2 entry_type & word_en_defs_sa
    w_cols = {r[1] for r in conn.execute("PRAGMA table_info(words);").fetchall()}
    has_entry_type = "entry_type" in w_cols
    has_en_defs = (
        conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='word_en_defs_sa';").fetchone()
        is not None
    )
    type_filter = "" if (include_phrases or not has_entry_type) else "AND w.entry_type = 'word'"

    # Priority 1: words missing any HQ bilingual example (register_score >= 65 or no example at all)
    gap_rows = conn.execute(
        f"""
        SELECT w.id, w.word, w.primary_pos, w.pos_defs_json, w.exchange_json, w.frq_rank, w.tags,
               e.origin_lang, e.raw_etymology_en, e.morphemes_json
        FROM words w
        LEFT JOIN word_etymology_sa e ON e.word_id = w.id
        WHERE NOT EXISTS (
          SELECT 1 FROM word_examples ex
          WHERE ex.word_id = w.id AND (ex.source = 'agent' OR ex.register_score >= 65.0)
        )
        {type_filter}
        ORDER BY CASE WHEN w.frq_rank > 0 THEN w.frq_rank ELSE 999999 END, w.id
        """
    ).fetchall()

    gap_ids = {r["id"] for r in gap_rows}

    # Priority 2: Top high-freq / multi-POS words missing Chinese 3-stage etymology_chain_json
    poly_rows = conn.execute(
        f"""
        SELECT w.id, w.word, w.primary_pos, w.pos_defs_json, w.exchange_json, w.frq_rank, w.tags,
               e.origin_lang, e.raw_etymology_en, e.morphemes_json
        FROM words w
        LEFT JOIN word_etymology_sa e ON e.word_id = w.id
        WHERE (e.etymology_chain_json IS NULL OR e.etymology_chain_json = '')
        {type_filter}
        ORDER BY
          CASE WHEN length(w.pos_defs_json) > 120 THEN 0 ELSE 1 END,
          CASE WHEN w.frq_rank > 0 THEN w.frq_rank ELSE 999999 END,
          w.id
        LIMIT ?
        """,
        (top_poly_limit + len(gap_ids),),
    ).fetchall()
    poly_filtered = [r for r in poly_rows if r["id"] not in gap_ids][:top_poly_limit]

    en_defs_map: dict[int, list[dict[str, Any]]] = {}
    if has_en_defs:
        for wid_r, pos_r, def_r, reg_r in conn.execute(
            "SELECT word_id, pos, def_en, register FROM word_en_defs_sa ORDER BY word_id, ord;"
        ).fetchall():
            lst = en_defs_map.setdefault(int(wid_r), [])
            if len(lst) < 2:
                lst.append({"pos": pos_r, "def_en": def_r, "register": reg_r})

    total_pending_etym = conn.execute(
        f"""
        SELECT COUNT(*) FROM words w
        LEFT JOIN word_etymology_sa e ON e.word_id = w.id
        WHERE (e.etymology_chain_json IS NULL OR e.etymology_chain_json = '')
        {type_filter}
        """
    ).fetchone()[0]
    conn.close()

    def row_to_anchor(r: sqlite3.Row, group: str) -> dict[str, Any]:
        ex_dict = json.loads(r["exchange_json"]) if r["exchange_json"] else {}
        exchange_flat = "/".join(f"{k}:{v}" for k, vs in ex_dict.items() for v in vs)
        raw_etym = r["raw_etymology_en"] or ""
        anc = {
            "word": r["word"],
            "word_id": f"b:{r['id']}",
            "group": group,
            "primary_pos": r["primary_pos"],
            "pos_defs": json.loads(r["pos_defs_json"]),
            "ecdict_exchange": exchange_flat,
            "frq_rank": r["frq_rank"],
            "tags": r["tags"],
            "origin_lang": r["origin_lang"] or "",
            "raw_etymology_en": raw_etym,
            "etymology_db_edge_count": 1 if raw_etym else 0,
            "morphemes_hint": json.loads(r["morphemes_json"]) if r["morphemes_json"] else [],
        }
        if has_en_defs:
            anc["en_defs_hint"] = en_defs_map.get(int(r["id"]), [])
        return anc

    def write_shards(rows: list[sqlite3.Row], group: str, prefix: str) -> list[str]:
        shard_files: list[str] = []
        for idx in range(0, len(rows), shard_size):
            chunk = rows[idx:idx + shard_size]
            fname = f"{prefix}_{idx // shard_size + 1:03d}.jsonl"
            fpath = out_dir / fname
            lines = [json.dumps(row_to_anchor(r, group), ensure_ascii=False) for r in chunk]
            fpath.write_text("\n".join(lines) + "\n", encoding="utf-8")
            shard_files.append(fname)
        return shard_files

    gap_shards = write_shards(gap_rows, "example_gap", "p1_gap")
    poly_shards = write_shards(poly_filtered, "polysemy_top", "p2_poly")

    manifest = {
        "db_path": str(db_path),
        "shard_size": shard_size,
        "has_entry_type": has_entry_type,
        "has_word_en_defs_sa": has_en_defs,
        "include_phrases": include_phrases,
        "total_pending_etymology_chain": total_pending_etym,
        "p1_example_gap": {"word_count": len(gap_rows), "shards": len(gap_shards), "files": gap_shards},
        "p2_polysemy_top": {"word_count": len(poly_filtered), "shards": len(poly_shards), "files": poly_shards},
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return manifest


def load_entries(path: pathlib.Path) -> list[dict[str, Any]]:
    raw = path.read_text(encoding="utf-8").strip()
    if not raw:
        return []
    if path.suffix.lower() == ".jsonl":
        return [json.loads(line) for line in raw.splitlines() if line.strip()]
    data = json.loads(raw)
    if isinstance(data, dict) and "entries" in data:
        return list(data["entries"])
    if isinstance(data, list):
        return data
    raise ValueError(f"Unsupported enrichment JSON structure in {path}")


def merge_enrichment(
    db_path: pathlib.Path,
    input_paths: list[pathlib.Path],
    anchors_path: pathlib.Path | None = None,
) -> dict[str, Any]:
    anchor_map: dict[str, dict[str, Any]] = {}
    if anchors_path and anchors_path.exists():
        raw_anc = json.loads(anchors_path.read_text(encoding="utf-8"))
        for a in raw_anc:
            anchor_map[a["word"].lower()] = a

    entries: list[dict[str, Any]] = []
    for p in input_paths:
        entries.extend(load_entries(p))

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    seen_sentences: set[str] = set()
    merged = 0
    rejected = 0
    not_found = 0
    examples_inserted = 0
    errors_detail: list[dict[str, Any]] = []

    for entry in entries:
        wl = str(entry.get("word", "")).strip().lower()
        row = cur.execute("SELECT id, word, pos_defs_json, exchange_json FROM words WHERE lower(word) = ?;", (wl,)).fetchone()
        if not row:
            not_found += 1
            errors_detail.append({"word": wl, "error": "not found in words.db"})
            continue

        wid_int = int(row["id"])
        # Normalize word_id to match current words.db integer id (resolves b:pending cleanly!)
        normalized_entry = {**entry, "word_id": f"b:{wid_int}"}

        anchor = anchor_map.get(wl)
        if anchor is None:
            ex_dict = json.loads(row["exchange_json"]) if row["exchange_json"] else {}
            etym_row = cur.execute("SELECT raw_etymology_en FROM word_etymology_sa WHERE word_id = ?;", (wid_int,)).fetchone()
            raw_etym = etym_row["raw_etymology_en"] if etym_row and etym_row["raw_etymology_en"] else ""
            anchor = {
                "word": wl,
                "ecdict_exchange": "/".join(f"{k}:{v}" for k, vs in ex_dict.items() for v in vs),
                "raw_etymology_en": raw_etym,
                "etymology_db_edge_count": 1 if raw_etym else 0,
                "etymology_db_edges": [],
            }

        errs = validate_entry(normalized_entry, anchor, seen_sentences)
        if errs:
            rejected += 1
            errors_detail.append({"word": wl, "errors": errs})
            continue

        a1 = project_to_a1_words_db(normalized_entry)
        et = a1["word_etymology_sa"]

        # Upsert word_etymology_sa while preserving upstream CC-BY-SA raw_etymology_en & root_key
        existing_et = cur.execute(
            "SELECT raw_etymology_en, root_key FROM word_etymology_sa WHERE word_id = ?;",
            (wid_int,),
        ).fetchone()
        raw_etym_keep = existing_et["raw_etymology_en"] if existing_et else None
        root_key_keep = existing_et["root_key"] if existing_et else None

        cur.execute(
            """
            INSERT INTO word_etymology_sa (
              word_id, origin_lang, morphemes_json, etymology_chain_json,
              raw_etymology_en, root_key, source, license_tag
            ) VALUES (?,?,?,?,?,?,?,?)
            ON CONFLICT(word_id) DO UPDATE SET
              origin_lang = excluded.origin_lang,
              morphemes_json = excluded.morphemes_json,
              etymology_chain_json = excluded.etymology_chain_json,
              source = excluded.source,
              license_tag = excluded.license_tag
            """,
            (
                wid_int,
                et["origin_lang"],
                json.dumps(et["morphemes_json"], ensure_ascii=False),
                json.dumps(et["etymology_chain_json"], ensure_ascii=False),
                raw_etym_keep,
                root_key_keep,
                et["source"],
                et["license_tag"],
            ),
        )

        # Merge key_senses into words.pos_defs_json (mark curated key senses first, preserve extra ECDICT senses)
        curated_senses = a1["words.pos_defs_json_patch"]
        cur.execute(
            "UPDATE words SET pos_defs_json = ? WHERE id = ?;",
            (json.dumps(curated_senses, ensure_ascii=False), wid_int),
        )

        # Idempotently replace prior agent examples for this word, demote non-agent primary if agent provides primary
        cur.execute("DELETE FROM word_examples WHERE word_id = ? AND source = 'agent';", (wid_int,))
        has_primary = any(ex["is_primary"] == 1 for ex in a1["word_examples"])
        if has_primary:
            cur.execute("UPDATE word_examples SET is_primary = 0 WHERE word_id = ?;", (wid_int,))
        for ex in a1["word_examples"]:
            cur.execute(
                """
                INSERT INTO word_examples (
                  word_id, en_text, zh_text, sense_pos, register_score, is_primary, source, license_tag
                ) VALUES (?,?,?,?,?,?,?,?)
                """,
                (
                    wid_int,
                    ex["en_text"],
                    ex["zh_text"],
                    ex["sense_pos"],
                    98.0 if ex["is_primary"] else 90.0,
                    ex["is_primary"],
                    ex["source"],
                    ex["license_tag"],
                ),
            )
            examples_inserted += 1

        merged += 1

    conn.commit()
    conn.close()
    return {
        "total_input": len(entries),
        "merged": merged,
        "rejected": rejected,
        "not_found": not_found,
        "examples_inserted": examples_inserted,
        "errors": errors_detail,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Export sharded enrichment queues or merge validated mora-enrich-v1 JSON into words.db.")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_exp = sub.add_parser("export-queue")
    p_exp.add_argument("--db", type=pathlib.Path, default=DEFAULT_DB)
    p_exp.add_argument("--out-dir", type=pathlib.Path, default=DEFAULT_QUEUE_DIR)
    p_exp.add_argument("--shard-size", type=int, default=20)
    p_exp.add_argument("--top-poly-limit", type=int, default=1000)
    p_exp.add_argument("--include-phrases", action="store_true")

    p_mrg = sub.add_parser("merge")
    p_mrg.add_argument("--db", type=pathlib.Path, default=DEFAULT_DB)
    p_mrg.add_argument("--input", type=pathlib.Path, nargs="+", required=True)
    p_mrg.add_argument("--anchors", type=pathlib.Path, default=None)

    args = ap.parse_args()
    if args.cmd == "export-queue":
        res = export_queue(args.db, args.out_dir, args.shard_size, args.top_poly_limit, args.include_phrases)
        print(json.dumps({
            "db_path": res["db_path"],
            "has_entry_type": res["has_entry_type"],
            "has_word_en_defs_sa": res["has_word_en_defs_sa"],
            "total_pending_etymology_chain": res["total_pending_etymology_chain"],
            "p1_example_gap_words": res["p1_example_gap"]["word_count"],
            "p1_shards": res["p1_example_gap"]["shards"],
            "p2_polysemy_top_words": res["p2_polysemy_top"]["word_count"],
            "p2_shards": res["p2_polysemy_top"]["shards"],
        }, ensure_ascii=False, indent=2))
        return 0

    res = merge_enrichment(args.db, args.input, args.anchors)
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0 if res["rejected"] == 0 and res["not_found"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
