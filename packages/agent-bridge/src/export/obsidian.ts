import fs from 'node:fs';
import path from 'node:path';
import { type GlobalWordId, parseBuiltinWordId, sha256Hex } from '@mora/core/domain';
import { CARD_STATE, createMoraFsrs6Engine } from '@mora/core/fsrs';
import { MoraBridgeError } from '../config/errors.ts';
import type { NodeSqliteExecutor } from '../db/nodeSqliteExecutor.ts';
import {
  getWordsSchemaCaps,
  loadWordEnDefs,
  resolvePosDefsWithFallback,
} from '../db/wordsSchemaCompat.ts';
import { loadSchedulerSettings } from '../services/diagnose.service.ts';

const BEGIN_MARKER = '<!-- mora:begin -->';
const END_MARKER = '<!-- mora:end -->';
const WINDOWS_RESERVED_NAMES = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
]);

export function sanitizeObsidianStem(word: string): string {
  let cleaned = word
    .trim()
    .toLowerCase()
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/[. ]+$/g, '');
  if (!cleaned) cleaned = 'word';
  if (WINDOWS_RESERVED_NAMES.has(cleaned)) cleaned = `${cleaned}_`;
  return cleaned;
}

/**
 * Replaces `[surface](mora://w/<word_id>)` with `[[lemma]]` / `[[lemma|surface]]`
 * while skipping fenced code blocks and inline code spans, and converts
 * ```` ```mora-quiz ```` blocks into Obsidian foldable callouts (spec B2 §6.4).
 */
export function convertArticleMarkdownForObsidian(
  contentMd: string,
  wordIdToLemma: ReadonlyMap<string, string>,
): string {
  const lines = contentMd.split(/\r?\n/);
  const outLines: string[] = [];
  let inFence = false;
  let fenceMarker = '';
  let inQuiz = false;
  let quizBuffer: string[] = [];

  const replaceInline = (line: string): string => {
    const parts = line.split(/(`[^`\n]*`)/g);
    return parts
      .map((part, idx) => {
        if (idx % 2 === 1) return part;
        return part.replace(
          /(?<!\\)\[([^\]\n]+)\]\(mora:\/\/w\/((?:b:[0-9]+|c:[0-9a-f]{12}))\)/g,
          (_m, surface: string, wid: string) => {
            const lemma = wordIdToLemma.get(wid);
            if (!lemma) return surface;
            return lemma.toLowerCase() === surface.toLowerCase()
              ? `[[${lemma}]]`
              : `[[${lemma}|${surface}]]`;
          },
        );
      })
      .join('');
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!inFence) {
      const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
      if (fenceMatch) {
        inFence = true;
        fenceMarker = (fenceMatch[1] ?? '```').slice(0, 3);
        const lang = (fenceMatch[2] ?? '').trim().toLowerCase();
        if (lang === 'mora-quiz') {
          inQuiz = true;
          quizBuffer = [];
          continue;
        }
        outLines.push(line);
        continue;
      }
      outLines.push(replaceInline(line));
    } else {
      if (trimmed.startsWith(fenceMarker)) {
        if (inQuiz) {
          try {
            const items = JSON.parse(quizBuffer.join('\n')) as Array<{
              stem?: string;
              options?: string[];
              answer_index?: number;
              explanation_md?: string;
            }>;
            outLines.push('> [!question]- 专项测验（点击展开答案）');
            for (let i = 0; i < items.length; i++) {
              const q = items[i];
              if (!q) continue;
              outLines.push(`> **Q${i + 1}.** ${replaceInline(q.stem ?? '')}`);
              const opts = q.options ?? [];
              for (let j = 0; j < opts.length; j++) {
                outLines.push(`> - ${String.fromCharCode(65 + j)}. ${opts[j] ?? ''}`);
              }
              const ansChar =
                typeof q.answer_index === 'number' ? String.fromCharCode(65 + q.answer_index) : '?';
              outLines.push(`> > [!success]- 答案：${ansChar}`);
              if (q.explanation_md) {
                outLines.push(`> > ${replaceInline(q.explanation_md)}`);
              }
            }
          } catch {
            outLines.push('```mora-quiz', ...quizBuffer, '```');
          }
          inQuiz = false;
          quizBuffer = [];
        } else {
          outLines.push(line);
        }
        inFence = false;
        fenceMarker = '';
      } else if (inQuiz) {
        quizBuffer.push(line);
      } else {
        outLines.push(line);
      }
    }
  }
  return outLines.join('\n');
}

function writeAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.mora.tmp`);
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

function splitFrontmatter(raw: string): { yamlLines: string[]; body: string } | null {
  if (!raw.startsWith('---\n') && !raw.startsWith('---\r\n')) return null;
  const endIdx = raw.indexOf('\n---', 3);
  if (endIdx < 0) return null;
  const yamlBlock = raw.slice(4, endIdx).replace(/\r\n/g, '\n');
  const after = raw.slice(endIdx + 4).replace(/^\r?\n/, '');
  return { yamlLines: yamlBlock.split('\n'), body: after };
}

export interface ObsidianExportOptions {
  vaultPath: string;
  vaultSub?: string;
  stateDir: string;
  scope?: 'learned' | 'all-active' | 'all-dict';
  linkScope?: 'exported' | 'all-active' | 'all-dict';
  recreateDeleted?: boolean;
  force?: boolean;
  userDb: NodeSqliteExecutor;
  wordsDb: NodeSqliteExecutor | null;
}

export interface ObsidianExportResult {
  ok: true;
  target_dir: string;
  written: number;
  skipped_unchanged: number;
  skipped_deleted: string[];
  skipped_missing_markers: string[];
  articles_written: number;
}

export async function exportObsidianVault(
  opts: ObsidianExportOptions,
): Promise<ObsidianExportResult> {
  if (!opts.vaultPath || !fs.existsSync(opts.vaultPath)) {
    throw new MoraBridgeError(
      'INVALID_INPUT',
      `Obsidian vault path does not exist: ${opts.vaultPath}`,
    );
  }
  const vaultSub = opts.vaultSub?.trim() || 'Mora Archive';
  const rootDir = path.join(opts.vaultPath, vaultSub);
  const cachePath = path.join(opts.stateDir, 'export-cache.json');
  const scope = opts.scope ?? 'learned';

  let cache: Record<string, { path: string; hash: string }> = {};
  if (fs.existsSync(cachePath)) {
    try {
      cache = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as Record<
        string,
        { path: string; hash: string }
      >;
    } catch {
      cache = {};
    }
  }

  const { scheduler, activeWeights } = await loadSchedulerSettings(opts.userDb);
  const engine = createMoraFsrs6Engine({
    desiredRetention: scheduler.desiredRetention,
    weights: activeWeights,
  });

  const cards = await opts.userDb.query<{
    word_id: GlobalWordId;
    state: number;
    due_at: number | null;
    stability: number;
    difficulty: number;
    reps: number;
    lapses: number;
    last_review_at: number | null;
    is_mastered: number;
    is_leech: number;
  }>(`SELECT * FROM fsrs_cards;`);

  const targetCards = cards.filter((c) => {
    if (scope === 'learned') return c.state !== CARD_STATE.New || c.reps > 0 || c.is_mastered === 1;
    return true;
  });

  const customMap = new Map(
    (
      await opts.userDb.query<{
        word_id: string;
        word: string;
        phonetic_us: string | null;
        phonetic_uk: string | null;
        syllable_display: string | null;
        pos_defs_json: string;
      }>(
        `SELECT word_id, word, phonetic_us, phonetic_uk, syllable_display, pos_defs_json FROM custom_words WHERE deleted_at IS NULL;`,
      )
    ).map((r) => [r.word_id, r]),
  );

  const wordIdToLemma = new Map<string, string>();
  for (const [wid, row] of customMap) wordIdToLemma.set(wid, row.word);
  if (opts.wordsDb) {
    const allBuiltin = await opts.wordsDb.query<{ id: number; word: string }>(
      `SELECT id, word FROM words;`,
    );
    for (const r of allBuiltin) wordIdToLemma.set(`b:${r.id}`, r.word);
  }

  const nowMs = Date.now();
  let written = 0;
  let skippedUnchanged = 0;
  const skippedDeleted: string[] = [];
  const skippedMissingMarkers: string[] = [];
  const exportedLemmas = new Set<string>();

  for (const c of targetCards) {
    const lemma = wordIdToLemma.get(c.word_id);
    if (lemma) exportedLemmas.add(lemma.toLowerCase());
  }

  const wordsCaps = await getWordsSchemaCaps(opts.wordsDb);
  const builtinWordCols = [
    'word',
    'phonetic_us',
    'phonetic_uk',
    'syllable_display',
    'pos_defs_json',
    'exchange_json',
    ...(wordsCaps.hasDomainNotes ? ['domain_notes_json'] : []),
  ].join(', ');

  for (const c of targetCards) {
    const isCustom = c.word_id.startsWith('c:');
    const bId = parseBuiltinWordId(c.word_id);
    let word = c.word_id as string;
    let phUs = '';
    let phUk = '';
    let syllable = '';
    let posDefs: Array<{ pos?: string; zh?: string; is_key?: boolean }> = [];
    let enDefs: Array<{ pos: string | null; def_en: string; register: string | null }> = [];
    let examples: Array<{ en_text: string; zh_text: string; source?: string }> = [];
    let etymLine = '';
    let aliases: string[] = [];

    if (isCustom) {
      const crow = customMap.get(c.word_id);
      if (!crow) continue;
      word = crow.word;
      phUs = crow.phonetic_us ?? '';
      phUk = crow.phonetic_uk ?? '';
      syllable = crow.syllable_display ?? crow.word;
      posDefs = JSON.parse(crow.pos_defs_json || '[]');
    } else if (bId !== null && opts.wordsDb) {
      const brow = await opts.wordsDb.queryOne<{
        word: string;
        phonetic_us: string | null;
        phonetic_uk: string | null;
        syllable_display: string;
        pos_defs_json: string;
        domain_notes_json?: string | null;
        exchange_json: string | null;
      }>(`SELECT ${builtinWordCols} FROM words WHERE id = ?;`, [bId]);
      if (!brow) continue;
      word = brow.word;
      phUs = brow.phonetic_us ? `/${brow.phonetic_us}/` : '';
      phUk = brow.phonetic_uk ? `/${brow.phonetic_uk}/` : '';
      syllable = brow.syllable_display;
      posDefs = resolvePosDefsWithFallback(
        brow.pos_defs_json,
        wordsCaps.hasDomainNotes ? brow.domain_notes_json : null,
      ).posDefs;
      enDefs = await loadWordEnDefs(opts.wordsDb, wordsCaps, bId, 3);
      if (brow.exchange_json) {
        try {
          const exMap = JSON.parse(brow.exchange_json) as Record<string, string | string[]>;
          const forms = Object.entries(exMap)
            .filter(([k]) => k !== '0' && k !== '1')
            .flatMap(([, v]) => (Array.isArray(v) ? v : [v]))
            .filter((s) => s && s.toLowerCase() !== word.toLowerCase());
          aliases = [...new Set(forms)].slice(0, 6);
        } catch {
          aliases = [];
        }
      }
      examples = (
        await opts.wordsDb.query<{ en_text: string; zh_text: string | null; source: string }>(
          `SELECT en_text, zh_text, source FROM word_examples WHERE word_id = ? ORDER BY is_primary DESC, register_score DESC LIMIT 3;`,
          [bId],
        )
      ).map((e) => ({ en_text: e.en_text, zh_text: e.zh_text ?? '', source: e.source }));
      const et = await opts.wordsDb.queryOne<{
        etymology_chain_json: string | null;
        raw_etymology_en: string | null;
      }>(
        `SELECT etymology_chain_json, raw_etymology_en FROM word_etymology_sa WHERE word_id = ?;`,
        [bId],
      );
      if (et?.etymology_chain_json) {
        try {
          const ec = JSON.parse(et.etymology_chain_json) as { summary_zh?: string };
          etymLine = ec.summary_zh ?? '';
        } catch {
          etymLine = et.raw_etymology_en ?? '';
        }
      } else if (et?.raw_etymology_en) {
        etymLine = et.raw_etymology_en;
      }
    }

    const overlays = await opts.userDb.query<{ kind: string; payload_json: string }>(
      `SELECT kind, payload_json FROM agent_word_overlays WHERE word_id = ? AND deleted_at IS NULL ORDER BY rank_priority DESC;`,
      [c.word_id],
    );
    for (const ov of overlays) {
      if (ov.kind === 'example') {
        try {
          const p = JSON.parse(ov.payload_json) as { en_text?: string; zh_text?: string };
          if (p.en_text)
            examples.unshift({ en_text: p.en_text, zh_text: p.zh_text ?? '', source: 'agent' });
        } catch {
          // ignore
        }
      } else if (ov.kind === 'root_chain' && !etymLine) {
        try {
          const p = JSON.parse(ov.payload_json) as {
            evolution_logic?: string;
            modern_meaning_zh?: string;
          };
          etymLine = [p.evolution_logic, p.modern_meaning_zh].filter(Boolean).join(' → ');
        } catch {
          // ignore
        }
      }
    }

    const notes = await opts.userDb.query<{ content_md: string; origin: string }>(
      `SELECT content_md, origin FROM user_notes WHERE word_id = ? AND deleted_at IS NULL ORDER BY CASE WHEN origin='user' THEN 0 ELSE 1 END, updated_at DESC;`,
      [c.word_id],
    );

    const stem = sanitizeObsidianStem(word);
    const bucket = isCustom ? '_custom' : (stem[0] ?? 'a');
    const relPath = path.join('words', bucket, `${stem}.md`);
    const absPath = path.join(rootDir, relPath);

    const stateLabel =
      c.is_mastered === 1
        ? 'Mastered'
        : c.state === 0
          ? 'New'
          : c.state === 1
            ? 'Learning'
            : c.state === 3
              ? 'Relearning'
              : 'Review';
    const r =
      c.state === 0
        ? 1
        : Math.round(
            engine.retrievability(
              {
                state: c.state as 0 | 1 | 2 | 3,
                stability: c.stability,
                last_review_at: c.last_review_at,
              },
              nowMs,
            ) * 100,
          ) / 100;

    const controlledLines: string[] = [
      BEGIN_MARKER,
      `# ${word}`,
      '',
      `**音节**：\`${syllable || word}\` ｜ **美** \`${phUs || '-'}\` ｜ **英** \`${phUk || '-'}\``,
      '',
      '## 释义',
      ...posDefs.map((d) => `- **${d.pos ?? ''}** ${d.zh ?? ''}`),
    ];
    if (enDefs.length > 0) {
      controlledLines.push('', '## 英英释义');
      for (const d of enDefs) {
        const reg = d.register ? ` *(${d.register})*` : '';
        controlledLines.push(`- **${d.pos ?? ''}**${reg} ${d.def_en}`);
      }
    }
    if (examples.length > 0) {
      controlledLines.push('', '## 例句');
      for (const ex of examples.slice(0, 4)) {
        controlledLines.push(`- ${ex.en_text}`);
        if (ex.zh_text) controlledLines.push(`  ${ex.zh_text}`);
      }
    }
    if (etymLine) {
      controlledLines.push('', '## 词根演变', etymLine);
    }
    if (notes.length > 0) {
      controlledLines.push('', '## Mora 内助记');
      for (const n of notes) {
        controlledLines.push(`- *[${n.origin}]* ${n.content_md}`);
      }
    }
    controlledLines.push(END_MARKER);
    const controlledBlock = controlledLines.join('\n');
    const contentHash = sha256Hex(controlledBlock).slice(0, 12);

    const cached = cache[c.word_id];
    const fileExists = fs.existsSync(absPath);

    // Case 4: User deleted previously exported file
    if (!fileExists && cached && !opts.recreateDeleted) {
      skippedDeleted.push(relPath);
      continue;
    }

    // Incremental skip
    if (!opts.force && fileExists && cached && cached.hash === contentHash) {
      skippedUnchanged += 1;
      continue;
    }

    const managedYaml: Array<[string, string]> = [
      ['word', JSON.stringify(word)],
      ['word_id', JSON.stringify(c.word_id)],
      ['source', JSON.stringify(isCustom ? 'custom' : 'builtin')],
      ['phonetic_us', JSON.stringify(phUs)],
      ['phonetic_uk', JSON.stringify(phUk)],
      ['syllable', JSON.stringify(syllable)],
      ['fsrs_state', JSON.stringify(stateLabel)],
      ['stability', String(Math.round(c.stability * 100) / 100)],
      ['difficulty', String(Math.round(c.difficulty * 100) / 100)],
      ['retrievability', String(r)],
      ['reps', String(c.reps)],
      ['lapses', String(c.lapses)],
      ['is_mastered', String(c.is_mastered === 1)],
      ['is_leech', String(c.is_leech === 1)],
      ['due_at', JSON.stringify(c.due_at ? new Date(c.due_at).toISOString().slice(0, 10) : '')],
      ['mora_updated_at', JSON.stringify(new Date(nowMs).toISOString())],
      ['mora_content_hash', JSON.stringify(contentHash)],
    ];

    if (fileExists) {
      const existingRaw = fs.readFileSync(absPath, 'utf8');
      const bIdx = existingRaw.indexOf(BEGIN_MARKER);
      const eIdx = existingRaw.indexOf(END_MARKER);
      // Case 2: Missing or corrupted markers -> write .mora-conflict.md instead of clobbering
      if (bIdx < 0 || eIdx < 0 || eIdx < bIdx) {
        const conflictPath = absPath.replace(/\.md$/, '.mora-conflict.md');
        writeAtomic(conflictPath, controlledBlock);
        skippedMissingMarkers.push(relPath);
        continue;
      }

      // Case 1: Preserve user YAML keys and everything outside <!-- mora:begin/end -->
      const fm = splitFrontmatter(existingRaw);
      const afterEnd = existingRaw.slice(eIdx + END_MARKER.length);
      const beforeBegin = fm
        ? fm.body.slice(0, Math.max(0, fm.body.indexOf(BEGIN_MARKER)))
        : existingRaw.slice(0, bIdx);

      const managedKeys = new Set(managedYaml.map(([k]) => k));
      const userYamlLines = fm
        ? fm.yamlLines.filter((l) => !managedKeys.has(l.split(':')[0]?.trim() ?? ''))
        : [];
      const yamlSection = [
        '---',
        ...managedYaml.map(([k, v]) => `${k}: ${v}`),
        ...userYamlLines,
        '---',
      ].join('\n');

      const merged = `${yamlSection}\n${beforeBegin}${controlledBlock}${afterEnd}`;
      writeAtomic(absPath, merged);
    } else {
      const yamlLines = [
        '---',
        ...managedYaml.map(([k, v]) => `${k}: ${v}`),
        'aliases:',
        ...(aliases.length > 0 ? aliases.map((a) => `  - ${JSON.stringify(a)}`) : ['  - ""']),
        'tags:',
        '  - mora/word',
        `  - mora/state/${stateLabel.toLowerCase()}`,
        '---',
      ].join('\n');
      const fullContent = `${yamlLines}\n\n${controlledBlock}\n\n## 我的 Obsidian 延伸笔记\n`;
      writeAtomic(absPath, fullContent);
    }

    cache[c.word_id] = { path: relPath, hash: contentHash };
    written += 1;
  }

  // Export Agent consolidation articles
  const articles = await opts.userDb.query<{
    id: string;
    title: string;
    article_type: string;
    content_md: string;
    created_at: number;
  }>(
    `SELECT id, title, article_type, content_md, created_at FROM agent_articles WHERE deleted_at IS NULL ORDER BY created_at DESC;`,
  );

  let articlesWritten = 0;
  for (const art of articles) {
    const datePrefix = new Date(art.created_at).toISOString().slice(0, 10);
    const shortId = art.id.slice(-8);
    const relArtPath = path.join('articles', `${datePrefix}_${art.article_type}_${shortId}.md`);
    const artPath = path.join(rootDir, relArtPath);
    const body = convertArticleMarkdownForObsidian(art.content_md, wordIdToLemma);
    const controlledBlock = [BEGIN_MARKER, `# ${art.title}`, '', body, END_MARKER].join('\n');
    const managedArtYaml: Array<[string, string]> = [
      ['title', JSON.stringify(art.title)],
      ['article_type', JSON.stringify(art.article_type)],
      ['article_id', JSON.stringify(art.id)],
    ];

    if (fs.existsSync(artPath)) {
      const existingRaw = fs.readFileSync(artPath, 'utf8');
      const bIdx = existingRaw.indexOf(BEGIN_MARKER);
      const eIdx = existingRaw.indexOf(END_MARKER);
      if (bIdx < 0 || eIdx < 0 || eIdx < bIdx) {
        const conflictPath = artPath.replace(/\.md$/, '.mora-conflict.md');
        writeAtomic(conflictPath, controlledBlock);
        skippedMissingMarkers.push(relArtPath);
        continue;
      }
      const fm = splitFrontmatter(existingRaw);
      const afterEnd = existingRaw.slice(eIdx + END_MARKER.length);
      const beforeBegin = fm
        ? fm.body.slice(0, Math.max(0, fm.body.indexOf(BEGIN_MARKER)))
        : existingRaw.slice(0, bIdx);
      const managedKeys = new Set(managedArtYaml.map(([k]) => k));
      const userYamlLines = fm
        ? fm.yamlLines.filter((l) => !managedKeys.has(l.split(':')[0]?.trim() ?? ''))
        : [];
      const yamlSection = [
        '---',
        ...managedArtYaml.map(([k, v]) => `${k}: ${v}`),
        ...userYamlLines,
        '---',
      ].join('\n');
      writeAtomic(artPath, `${yamlSection}\n${beforeBegin}${controlledBlock}${afterEnd}`);
    } else {
      const content = [
        '---',
        ...managedArtYaml.map(([k, v]) => `${k}: ${v}`),
        'tags:',
        '  - mora/article',
        `  - mora/article/${art.article_type}`,
        '---',
        '',
        controlledBlock,
        '',
      ].join('\n');
      writeAtomic(artPath, content);
    }
    articlesWritten += 1;
  }

  writeAtomic(cachePath, JSON.stringify(cache, null, 2));

  return {
    ok: true,
    target_dir: rootDir,
    written,
    skipped_unchanged: skippedUnchanged,
    skipped_deleted: skippedDeleted,
    skipped_missing_markers: skippedMissingMarkers,
    articles_written: articlesWritten,
  };
}
