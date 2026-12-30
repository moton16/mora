import fs from 'node:fs';
import { parseBuiltinWordId } from '@mora/core/domain';
import type { NodeSqliteExecutor } from '../db/nodeSqliteExecutor.ts';
import { getWordsSchemaCaps, resolvePosDefsWithFallback } from '../db/wordsSchemaCompat.ts';
import type { WordsService } from '../services/words.service.ts';

function escapeCsvCell(val: string, sep: string): string {
  const clean = val.replace(/\r?\n/g, '<br>');
  if (clean.includes(sep) || clean.includes('"') || clean.includes('\n')) {
    return `"${clean.replace(/"/g, '""')}"`;
  }
  return clean;
}

function parseDelimitedLine(line: string, sep: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i);
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === sep) {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

export async function exportAnkiCsv(params: {
  outPath: string;
  deck?: string;
  bookId?: string;
  userDb: NodeSqliteExecutor;
  wordsDb: NodeSqliteExecutor | null;
}) {
  const deck = params.deck?.trim() || 'Mora::Export';
  const cards = params.bookId
    ? await params.userDb.query<{ word_id: string }>(
        `SELECT word_id FROM wordbook_items WHERE book_id = ? AND deleted_at IS NULL ORDER BY ord ASC;`,
        [params.bookId],
      )
    : await params.userDb.query<{ word_id: string }>(`SELECT word_id FROM fsrs_cards;`);

  const rows: string[] = [
    '#separator:Tab',
    '#html:true',
    '#notetype:MoraVocab',
    `#deck:${deck}`,
    `#tags:mora export_${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`,
    [
      'word_id',
      'word',
      'phonetic_us',
      'phonetic_uk',
      'syllable',
      'pos_defs',
      'example_en',
      'example_zh',
      'root_chain',
      'notes_md',
      'tags',
    ].join('\t'),
  ];

  const wordsCaps = await getWordsSchemaCaps(params.wordsDb);
  const bwCols = [
    'word',
    'phonetic_us',
    'phonetic_uk',
    'syllable_display',
    'pos_defs_json',
    'tags',
    ...(wordsCaps.hasDomainNotes ? ['domain_notes_json'] : []),
  ].join(', ');

  let count = 0;
  for (const c of cards) {
    let word = c.word_id;
    let phUs = '';
    let phUk = '';
    let syl = '';
    let posDefs = '';
    let exEn = '';
    let exZh = '';
    let rootChain = '';
    let tags = 'mora';

    if (c.word_id.startsWith('c:')) {
      const cw = await params.userDb.queryOne<{
        word: string;
        phonetic_us: string | null;
        phonetic_uk: string | null;
        syllable_display: string | null;
        pos_defs_json: string;
      }>(
        `SELECT word, phonetic_us, phonetic_uk, syllable_display, pos_defs_json FROM custom_words WHERE word_id = ? AND deleted_at IS NULL;`,
        [c.word_id],
      );
      if (!cw) continue;
      word = cw.word;
      phUs = cw.phonetic_us ?? '';
      phUk = cw.phonetic_uk ?? '';
      syl = cw.syllable_display ?? cw.word;
      const parsed = JSON.parse(cw.pos_defs_json || '[]') as Array<{ pos?: string; zh?: string }>;
      posDefs = parsed.map((d) => `${d.pos ?? ''} ${d.zh ?? ''}`.trim()).join('<br>');
    } else {
      const bId = parseBuiltinWordId(c.word_id);
      if (bId === null || !params.wordsDb) continue;
      const bw = await params.wordsDb.queryOne<{
        word: string;
        phonetic_us: string | null;
        phonetic_uk: string | null;
        syllable_display: string;
        pos_defs_json: string;
        domain_notes_json?: string | null;
        tags: string | null;
      }>(`SELECT ${bwCols} FROM words WHERE id = ?;`, [bId]);
      if (!bw) continue;
      word = bw.word;
      phUs = bw.phonetic_us ? `/${bw.phonetic_us}/` : '';
      phUk = bw.phonetic_uk ? `/${bw.phonetic_uk}/` : '';
      syl = bw.syllable_display;
      tags = bw.tags || 'mora';
      const parsed = resolvePosDefsWithFallback(
        bw.pos_defs_json,
        wordsCaps.hasDomainNotes ? bw.domain_notes_json : null,
      ).posDefs;
      posDefs = parsed.map((d) => `${d.pos ?? ''} ${d.zh ?? ''}`.trim()).join('<br>');

      const ex = await params.wordsDb.queryOne<{ en_text: string; zh_text: string | null }>(
        `SELECT en_text, zh_text FROM word_examples WHERE word_id = ? ORDER BY is_primary DESC, register_score DESC LIMIT 1;`,
        [bId],
      );
      if (ex) {
        exEn = ex.en_text;
        exZh = ex.zh_text ?? '';
      }
      const et = await params.wordsDb.queryOne<{ etymology_chain_json: string | null }>(
        `SELECT etymology_chain_json FROM word_etymology_sa WHERE word_id = ?;`,
        [bId],
      );
      if (et?.etymology_chain_json) {
        try {
          rootChain =
            (JSON.parse(et.etymology_chain_json) as { summary_zh?: string }).summary_zh ?? '';
        } catch {
          rootChain = '';
        }
      }
    }

    const noteRows = await params.userDb.query<{ content_md: string; origin: string }>(
      `SELECT content_md, origin FROM user_notes
       WHERE word_id = ? AND deleted_at IS NULL
       ORDER BY CASE WHEN origin = 'user' THEN 0 ELSE 1 END, updated_at DESC;`,
      [c.word_id],
    );
    const notesText =
      noteRows.length <= 1
        ? (noteRows[0]?.content_md ?? '')
        : noteRows.map((n) => `[${n.origin}] ${n.content_md}`).join('<br>');

    const cells = [
      c.word_id,
      word,
      phUs,
      phUk,
      syl,
      posDefs,
      exEn,
      exZh,
      rootChain,
      notesText,
      tags,
    ].map((cell) => escapeCsvCell(cell, '\t'));
    rows.push(cells.join('\t'));
    count += 1;
  }

  // Write UTF-8 with BOM for Excel & Anki 2.1.54+
  const content = `\uFEFF${rows.join('\n')}\n`;
  fs.writeFileSync(params.outPath, content, 'utf8');
  return { ok: true as const, out_path: params.outPath, exported_count: count };
}

export async function importAnkiCsv(params: {
  filePath: string;
  bookId?: string;
  wordsService: WordsService;
}) {
  const raw = fs.readFileSync(params.filePath, 'utf8').replace(/^\uFEFF/, '');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  let sep = '\t';
  const dataLines: string[] = [];

  for (const l of lines) {
    if (l.startsWith('#')) {
      const m = /^#separator:(Tab|Comma|Semicolon)/i.exec(l.trim());
      if (m?.[1]) {
        const kind = m[1].toLowerCase();
        sep = kind === 'comma' ? ',' : kind === 'semicolon' ? ';' : '\t';
      }
      continue;
    }
    dataLines.push(l);
  }

  const firstLine = dataLines[0];
  if (!firstLine) {
    return { ok: true as const, imported_count: 0 };
  }

  const firstCells = parseDelimitedLine(firstLine, sep).map((c) => c.trim().toLowerCase());
  const wordColIdx = firstCells.indexOf('word');
  const hasHeader = wordColIdx >= 0;
  const targetCol = hasHeader ? wordColIdx : 0;
  const meaningCol = hasHeader ? firstCells.indexOf('pos_defs') : -1;
  const exEnCol = hasHeader ? firstCells.indexOf('example_en') : -1;
  const exZhCol = hasHeader ? firstCells.indexOf('example_zh') : -1;
  const rowsToParse = hasHeader ? dataLines.slice(1) : dataLines;

  const items = rowsToParse
    .map((line) => {
      const cells = parseDelimitedLine(line, sep);
      const word = (cells[targetCol] ?? '').replace(/<[^>]+>/g, '').trim();
      if (!word) return null;
      return {
        word,
        custom_meaning_zh:
          meaningCol >= 0
            ? (cells[meaningCol] ?? '').replace(/<br\s*\/?>/gi, '; ').trim()
            : undefined,
        context_en: exEnCol >= 0 ? (cells[exEnCol] ?? '').trim() : undefined,
        context_zh: exZhCol >= 0 ? (cells[exZhCol] ?? '').trim() : undefined,
        source_ref: `csv:${params.filePath}`,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  let imported = 0;
  for (let i = 0; i < items.length; i += 100) {
    const chunk = items.slice(i, i + 100);
    const res = await params.wordsService.addWords({
      target_wordbook_id: params.bookId || 'wb_csv_import',
      target_wordbook_name: 'CSV Import',
      reason: `Import CSV from ${params.filePath}`,
      items: chunk,
    });
    imported += res.summary.total;
  }

  return { ok: true as const, imported_count: imported };
}
