import type { DbExecutor, SqlStatement } from '@mora/core/db';
import {
  type DeviceId,
  type GlobalWordId,
  makeBuiltinWordId,
  parseBuiltinWordId,
  sha256Hex,
} from '@mora/core/domain';
import {
  DAY_MS,
  type MoraFsrsCard,
  type ReviewLogRecord,
  type ReviewRating,
} from '@mora/core/fsrs';
import {
  generateUuidV7,
  type HlcClock,
  parseHlc,
  type RevertAuditOperationResult,
  revertAuditOperation,
  SYNC_PROTOCOL_VERSION,
  type SyncEventEnvelope,
} from '@mora/core/sync';
import type {
  MobileArticleItem,
  MobileAuditLogItem,
  MobileDerivationItem,
  MobileWordCard,
  MobileWordExample,
} from '../data/starterWords.ts';

interface RawWordRow {
  id: number;
  word: string;
  phonetic_us: string | null;
  phonetic_uk: string | null;
  syllable_display: string;
  primary_pos: string | null;
  pos_defs_json: string;
  family_root_id: string | null;
  etym_spread_key: string | null;
}

interface RawExampleRow {
  id: number;
  word_id: number;
  en_text: string;
  zh_text: string | null;
}

interface RawDistractorRow {
  word_id: number;
  distractor_word_id: number;
  word: string;
  primary_pos: string | null;
  pos_defs_json: string;
}

interface RawEtymRow {
  word_id: number;
  origin_lang: string | null;
  morphemes_json: string | null;
  etymology_chain_json: string | null;
  raw_etymology_en: string | null;
}

interface RawRelationRow {
  word_id: number;
  rel_type: string;
  target_word_id: number | null;
  target_text: string;
  meaning_zh: string | null;
  target_pos: string | null;
  target_defs_json: string | null;
}

function parsePosDefs(
  rawJson: string | null | undefined,
  fallbackPos: string | null,
): { pos: string; zh: string; isKey?: boolean }[] {
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson) as Array<{
      pos?: string;
      zh?: string;
      meaning_zh?: string;
      is_key?: boolean;
    }>;
    return parsed
      .map((d) => {
        const rawPos = (d.pos ?? fallbackPos ?? 'n').trim();
        const pos = rawPos.endsWith('.') ? rawPos : `${rawPos}.`;
        const zh = (d.zh ?? d.meaning_zh ?? '').trim();
        return { pos, zh, isKey: Boolean(d.is_key) };
      })
      .filter((d) => d.zh.length > 0);
  } catch {
    return [];
  }
}

export interface MobileUserSnapshot {
  cardsById: Record<string, MoraFsrsCard>;
  reviewLogs: ReviewLogRecord[];
  notesById: Record<string, string>;
  articles: MobileArticleItem[];
  auditLogs: MobileAuditLogItem[];
  hlcSeq: number;
  maxHlc: string | null;
}

export async function loadMobileUserSnapshot(
  userDb: DbExecutor,
  deviceId: DeviceId,
  nowMs = Date.now(),
): Promise<MobileUserSnapshot> {
  const existingCards = await userDb.query<MoraFsrsCard>('SELECT * FROM fsrs_cards;');
  const cardsById: Record<string, MoraFsrsCard> = {};
  for (const c of existingCards) cardsById[c.word_id] = c;

  const cutoffMs = nowMs - 150 * DAY_MS;
  const reviewLogs = await userDb.query<ReviewLogRecord>(
    'SELECT reviewed_at, mode, rating FROM review_logs WHERE reviewed_at >= ? ORDER BY reviewed_at ASC;',
    [cutoffMs],
  );

  const noteRows = await userDb.query<{ word_id: string; content_md: string; origin: string }>(
    `SELECT word_id, content_md, origin FROM user_notes
     WHERE deleted_at IS NULL
     ORDER BY CASE WHEN origin = 'user' THEN 0 ELSE 1 END, updated_at DESC;`,
  );
  const notesById: Record<string, string> = {};
  for (const n of noteRows) {
    if (!(n.word_id in notesById)) notesById[n.word_id] = n.content_md;
  }

  const articleRows = await userDb.query<{
    id: string;
    title: string;
    article_type: 'story' | 'dialogue' | 'confusion_guide' | 'quiz';
    content_md: string;
    target_word_ids_json: string;
    is_read: number;
    created_at: number;
  }>(
    `SELECT id, title, article_type, content_md, target_word_ids_json, is_read, created_at
     FROM agent_articles
     WHERE deleted_at IS NULL
     ORDER BY created_at DESC
     LIMIT 30;`,
  );
  const articles: MobileArticleItem[] = articleRows.map((a) => {
    let targetWordIds: string[] = [];
    try {
      const parsed = JSON.parse(a.target_word_ids_json);
      if (Array.isArray(parsed)) targetWordIds = parsed.map(String);
    } catch {
      targetWordIds = [];
    }
    return {
      id: a.id,
      title: a.title,
      articleType: a.article_type,
      contentMd: a.content_md,
      targetWordIds,
      isRead: a.is_read === 1,
      createdAt: a.created_at,
    };
  });

  const auditRows = await userDb.query<{
    op_id: string;
    tool_name: string;
    reason: string;
    summary: string;
    affected_entity_ids_json: string;
    revert_status: 'active' | 'partial' | 'full';
    reverted_at: number | null;
    created_at: number;
  }>(
    `SELECT op_id, tool_name, reason, summary, affected_entity_ids_json,
            revert_status, reverted_at, created_at
     FROM agent_audit_logs
     ORDER BY created_at DESC
     LIMIT 30;`,
  );
  const auditLogs: MobileAuditLogItem[] = auditRows.map((a) => {
    let affectedCount = 0;
    try {
      const parsed = JSON.parse(a.affected_entity_ids_json);
      if (Array.isArray(parsed)) affectedCount = parsed.length;
    } catch {
      affectedCount = 0;
    }
    return {
      opId: a.op_id,
      toolName: a.tool_name,
      reason: a.reason,
      summary: a.summary,
      affectedCount,
      revertStatus: a.revert_status,
      revertedAt: a.reverted_at,
      createdAt: a.created_at,
    };
  });

  const seqRow = await userDb.queryOne<{ max_seq: number | null; max_hlc: string | null }>(
    'SELECT MAX(seq) AS max_seq, MAX(hlc) AS max_hlc FROM sync_events WHERE device_id = ?;',
    [deviceId],
  );
  const globalHlc = await userDb.queryOne<{ max_hlc: string | null }>(
    'SELECT MAX(hlc) AS max_hlc FROM sync_events;',
  );
  const maxHlc =
    globalHlc?.max_hlc && (!seqRow?.max_hlc || globalHlc.max_hlc > seqRow.max_hlc)
      ? globalHlc.max_hlc
      : (seqRow?.max_hlc ?? null);

  return {
    cardsById,
    reviewLogs,
    notesById,
    articles,
    auditLogs,
    hlcSeq: Number(seqRow?.max_seq ?? 0),
    maxHlc,
  };
}

/**
 * Batch-hydrates built-in words from offline `words.db`, merged with `user.db`
 * overlays (`example`/`colloc`/`confusion`/`root_chain`/`derive`) and `user_notes`.
 */
export async function hydrateMobileBuiltinWords(
  wordsDb: DbExecutor,
  userDb: DbExecutor | null,
  numericIds: readonly number[],
  cardsById: Record<string, MoraFsrsCard>,
): Promise<MobileWordCard[]> {
  const uniqueIds = Array.from(new Set(numericIds.filter((n) => Number.isInteger(n) && n > 0)));
  if (uniqueIds.length === 0) return [];

  const ph = uniqueIds.map(() => '?').join(',');
  const wordRows = await wordsDb.query<RawWordRow>(
    `SELECT id, word, phonetic_us, phonetic_uk, syllable_display, primary_pos,
            pos_defs_json, family_root_id, etym_spread_key
     FROM words WHERE id IN (${ph});`,
    uniqueIds,
  );
  if (wordRows.length === 0) return [];

  const exampleRows = await wordsDb.query<RawExampleRow>(
    `SELECT id, word_id, en_text, zh_text
     FROM word_examples WHERE word_id IN (${ph})
     ORDER BY is_primary DESC, register_score DESC, id ASC;`,
    uniqueIds,
  );
  const distractorRows = await wordsDb.query<RawDistractorRow>(
    `SELECT d.word_id, d.distractor_word_id, w.word, w.primary_pos, w.pos_defs_json
     FROM word_distractors d
     INNER JOIN words w ON w.id = d.distractor_word_id
     WHERE d.word_id IN (${ph})
     ORDER BY d.word_id ASC, d.rank ASC;`,
    uniqueIds,
  );
  const etymRows = await wordsDb.query<RawEtymRow>(
    `SELECT word_id, origin_lang, morphemes_json, etymology_chain_json, raw_etymology_en
     FROM word_etymology_sa WHERE word_id IN (${ph});`,
    uniqueIds,
  );
  const relRows = await wordsDb.query<RawRelationRow>(
    `SELECT r.word_id, r.rel_type, r.target_word_id, r.target_text, r.meaning_zh,
            w.primary_pos AS target_pos, w.pos_defs_json AS target_defs_json
     FROM word_relations r
     LEFT JOIN words w ON w.id = r.target_word_id
     WHERE r.word_id IN (${ph})
     ORDER BY r.id ASC;`,
    uniqueIds,
  );

  const overlaysByGlobal = new Map<string, Array<{ kind: string; payload: unknown }>>();
  const noteByGlobal = new Map<string, string>();
  if (userDb) {
    const globalIds = uniqueIds.map((id) => makeBuiltinWordId(id));
    const gPh = globalIds.map(() => '?').join(',');
    const overlayRows = await userDb.query<{
      word_id: string;
      kind: string;
      payload_json: string;
    }>(
      `SELECT word_id, kind, payload_json FROM agent_word_overlays
       WHERE word_id IN (${gPh}) AND deleted_at IS NULL
       ORDER BY rank_priority DESC, updated_at DESC;`,
      globalIds,
    );
    for (const ov of overlayRows) {
      try {
        const list = overlaysByGlobal.get(ov.word_id) ?? [];
        list.push({ kind: ov.kind, payload: JSON.parse(ov.payload_json) });
        overlaysByGlobal.set(ov.word_id, list);
      } catch {
        // ignore malformed overlay
      }
    }

    const noteRows = await userDb.query<{ word_id: string; content_md: string }>(
      `SELECT word_id, content_md FROM user_notes
       WHERE word_id IN (${gPh}) AND deleted_at IS NULL
       ORDER BY CASE WHEN origin = 'user' THEN 0 ELSE 1 END, updated_at DESC;`,
      globalIds,
    );
    for (const n of noteRows) {
      if (!noteByGlobal.has(n.word_id)) noteByGlobal.set(n.word_id, n.content_md);
    }
  }

  const examplesByWord = new Map<number, RawExampleRow[]>();
  for (const ex of exampleRows) {
    const list = examplesByWord.get(ex.word_id) ?? [];
    list.push(ex);
    examplesByWord.set(ex.word_id, list);
  }
  const distractorsByWord = new Map<number, RawDistractorRow[]>();
  for (const d of distractorRows) {
    const list = distractorsByWord.get(d.word_id) ?? [];
    if (list.length < 3) list.push(d);
    distractorsByWord.set(d.word_id, list);
  }
  const etymByWord = new Map<number, RawEtymRow>();
  for (const e of etymRows) etymByWord.set(e.word_id, e);
  const relsByWord = new Map<number, RawRelationRow[]>();
  for (const r of relRows) {
    const list = relsByWord.get(r.word_id) ?? [];
    list.push(r);
    relsByWord.set(r.word_id, list);
  }

  const rowMap = new Map(wordRows.map((r) => [r.id, r]));
  const result: MobileWordCard[] = [];

  for (const id of uniqueIds) {
    const r = rowMap.get(id);
    if (!r) continue;
    const gid = makeBuiltinWordId(r.id);
    const defs = parsePosDefs(r.pos_defs_json, r.primary_pos);
    const primaryPos = defs[0]?.pos ?? `${(r.primary_pos ?? 'n').replace(/\.$/, '')}.`;
    const primaryZh = defs[0]?.zh ?? r.word;

    const exList: MobileWordExample[] = (examplesByWord.get(r.id) ?? []).slice(0, 4).map((e) => ({
      id: e.id,
      en: e.en_text,
      zh: e.zh_text ?? primaryZh,
    }));

    const overlays = overlaysByGlobal.get(gid) ?? [];
    for (const ov of overlays) {
      if (ov.kind === 'example' && ov.payload && typeof ov.payload === 'object') {
        const p = ov.payload as { en_text?: string; zh_text?: string };
        if (p.en_text) {
          exList.unshift({ id: null, en: p.en_text, zh: p.zh_text ?? primaryZh });
        }
      }
    }

    const firstEx: MobileWordExample = exList[0] ?? {
      id: null,
      en: `Review the usage of ${r.word} in reading contexts.`,
      zh: primaryZh,
    };

    const distractors: { id: string; pos: string; zh: string }[] = [
      { id: 'correct', pos: primaryPos, zh: primaryZh },
    ];
    for (const d of distractorsByWord.get(r.id) ?? []) {
      const dDefs = parsePosDefs(d.pos_defs_json, d.primary_pos);
      distractors.push({
        id: `d_${d.distractor_word_id}`,
        pos: dDefs[0]?.pos ?? primaryPos,
        zh: dDefs[0]?.zh ?? d.word,
      });
    }

    const etym = etymByWord.get(r.id);
    let morphemes: string[] = [];
    let chain = etym?.raw_etymology_en ?? '';
    if (etym?.morphemes_json) {
      try {
        const ms = JSON.parse(etym.morphemes_json) as Array<{
          part?: string;
          gloss_zh?: string;
        }>;
        morphemes = ms
          .filter((m) => m.part)
          .map((m) => (m.gloss_zh ? `${m.part} ${m.gloss_zh}` : String(m.part)));
      } catch {
        morphemes = [];
      }
    }
    if (etym?.etymology_chain_json) {
      try {
        const ec = JSON.parse(etym.etymology_chain_json) as { summary_zh?: string };
        if (ec.summary_zh) chain = ec.summary_zh;
      } catch {
        // keep raw_etymology_en
      }
    }

    const derivations: MobileDerivationItem[] = [];
    const confusions: { word: string; diff: string }[] = [];
    const collocations: { phrase: string; zh: string }[] = [];

    for (const rel of relsByWord.get(r.id) ?? []) {
      if (rel.rel_type === 'derive' && derivations.length < 6) {
        const targetGid = rel.target_word_id
          ? makeBuiltinWordId(rel.target_word_id)
          : `rel:${rel.target_text}`;
        const relCard = rel.target_word_id ? cardsById[targetGid] : undefined;
        const status: MobileDerivationItem['status'] =
          relCard?.is_mastered === 1
            ? 'mastered'
            : relCard?.is_leech === 1
              ? 'leech'
              : relCard && relCard.reps > 0
                ? 'learning'
                : 'new';
        const tDefs = parsePosDefs(rel.target_defs_json, rel.target_pos);
        derivations.push({
          id: targetGid,
          word: rel.target_text,
          pos: tDefs[0]?.pos ?? `${(rel.target_pos ?? 'n').replace(/\.$/, '')}.`,
          zh: rel.meaning_zh ?? tDefs[0]?.zh ?? '',
          status,
        });
      } else if ((rel.rel_type === 'syn' || rel.rel_type === 'ant') && confusions.length < 5) {
        const label = rel.rel_type === 'ant' ? '反义：' : '近义：';
        const tDefs = parsePosDefs(rel.target_defs_json, rel.target_pos);
        const desc = rel.meaning_zh ?? tDefs[0]?.zh ?? '';
        if (desc) confusions.push({ word: rel.target_text, diff: `${label}${desc}` });
      }
    }

    for (const ov of overlays) {
      if (ov.kind === 'colloc' && ov.payload && typeof ov.payload === 'object') {
        const p = ov.payload as { phrase?: string; zh?: string };
        if (p.phrase && p.zh) collocations.push({ phrase: p.phrase, zh: p.zh });
      } else if (ov.kind === 'confusion' && ov.payload && typeof ov.payload === 'object') {
        const p = ov.payload as { word?: string; diff?: string };
        if (p.word && p.diff) confusions.unshift({ word: p.word, diff: p.diff });
      } else if (ov.kind === 'root_chain' && ov.payload && typeof ov.payload === 'object') {
        const p = ov.payload as {
          summary_zh?: string;
          chain?: string;
          evolution_logic?: string;
          modern_meaning_zh?: string;
        };
        const resolved =
          p.summary_zh ??
          p.chain ??
          [p.evolution_logic, p.modern_meaning_zh].filter(Boolean).join(' → ');
        if (resolved) chain = resolved;
      } else if (ov.kind === 'derive' && ov.payload && typeof ov.payload === 'object') {
        const p = ov.payload as { word?: string; pos?: string; zh?: string; word_id?: string };
        if (p.word && !derivations.some((d) => d.word === p.word)) {
          derivations.push({
            id: p.word_id ?? `rel:${p.word}`,
            word: p.word,
            pos: p.pos ?? 'n.',
            zh: p.zh ?? '',
            status: 'new',
          });
        }
      }
    }

    result.push({
      id: gid,
      numericId: r.id,
      word: r.word,
      syllables: r.syllable_display || r.word,
      phoneticUs: r.phonetic_us ? `/${r.phonetic_us.replace(/^\/|\/$/g, '')}/` : '',
      phoneticUk: r.phonetic_uk ? `/${r.phonetic_uk.replace(/^\/|\/$/g, '')}/` : '',
      primaryPos,
      familyRootId: r.family_root_id ?? r.word,
      etymSpreadKey: r.etym_spread_key,
      correctOptionId: 'correct',
      defs: defs.length > 0 ? defs : [{ pos: primaryPos, zh: primaryZh, isKey: true }],
      distractors,
      exampleId: firstEx.id,
      exampleEn: firstEx.en,
      exampleZh: firstEx.zh,
      examples: exList.length > 0 ? exList : undefined,
      etymology: {
        origin: etym?.origin_lang ?? '',
        morphemes,
        chain,
      },
      derivations,
      collocations,
      confusions,
      noteMd: noteByGlobal.get(gid) ?? '',
      seedStabilityDays: 10,
    });
  }

  return result;
}

export interface MobileWordbookOption {
  id: string;
  name: string;
  learned: number;
  total: number;
}

export async function loadMobileWordbooks(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor | null,
  cardsById: Record<string, MoraFsrsCard>,
): Promise<MobileWordbookOption[]> {
  const learnedSet = new Set<string>();
  for (const c of Object.values(cardsById)) {
    if (c.state !== 0 || c.reps > 0 || c.is_mastered === 1) {
      learnedSet.add(c.word_id);
    }
  }

  const books: MobileWordbookOption[] = [];

  if (wordsDb) {
    const builtinBooks = await wordsDb.query<{
      id: string;
      name: string;
      total_count: number;
    }>('SELECT id, name, total_count FROM wordbooks ORDER BY total_count DESC;');

    for (const b of builtinBooks) {
      let learned = 0;
      if (learnedSet.size > 0) {
        const items = await wordsDb.query<{ word_id: number }>(
          'SELECT word_id FROM wordbook_items WHERE book_id = ?;',
          [b.id],
        );
        for (const item of items) {
          if (learnedSet.has(makeBuiltinWordId(item.word_id))) learned += 1;
        }
      }
      books.push({
        id: b.id,
        name: b.name,
        learned,
        total: b.total_count,
      });
    }
  }

  if (userDb) {
    const userBooks = await userDb.query<{ id: string; name: string; total: number }>(
      `SELECT w.id, w.name, COUNT(wi.word_id) AS total
       FROM wordbooks w
       LEFT JOIN wordbook_items wi ON wi.book_id = w.id AND wi.deleted_at IS NULL
       WHERE w.deleted_at IS NULL
       GROUP BY w.id, w.name
       ORDER BY w.updated_at DESC;`,
    );
    for (const ub of userBooks) {
      if (books.some((b) => b.id === ub.id)) continue;
      const itemRows = await userDb.query<{ word_id: string }>(
        'SELECT word_id FROM wordbook_items WHERE book_id = ? AND deleted_at IS NULL;',
        [ub.id],
      );
      const learned = itemRows.filter((i) => learnedSet.has(i.word_id)).length;
      books.push({
        id: ub.id,
        name: ub.name,
        learned,
        total: Number(ub.total ?? itemRows.length),
      });
    }
  }

  return books;
}

export async function loadInitialMobileWords(
  wordsDb: DbExecutor,
  userDb: DbExecutor | null,
  cardsById: Record<string, MoraFsrsCard>,
  limit = 60,
  bookId = 'kaoyan-cet6',
): Promise<MobileWordCard[]> {
  const wantedIds: number[] = [];
  const activeCards = Object.values(cardsById)
    .filter((c) => c.is_mastered === 0 && c.state !== 0)
    .sort((a, b) => (a.due_at ?? Date.now()) - (b.due_at ?? Date.now()));
  for (const c of activeCards.slice(0, 30)) {
    const n = parseBuiltinWordId(c.word_id);
    if (n !== null && !wantedIds.includes(n)) wantedIds.push(n);
  }

  const isBuiltinBook = await wordsDb.queryOne<{ id: string }>(
    'SELECT id FROM wordbooks WHERE id = ?;',
    [bookId],
  );
  if (isBuiltinBook) {
    const bookRows = await wordsDb.query<{ word_id: number }>(
      `SELECT wi.word_id FROM wordbook_items wi
       INNER JOIN words w ON w.id = wi.word_id
       WHERE wi.book_id = ?
       ORDER BY wi.ord ASC, CASE WHEN w.frq_rank > 0 THEN w.frq_rank ELSE 999999 END ASC
       LIMIT ?;`,
      [bookId, limit],
    );
    for (const r of bookRows) {
      if (!wantedIds.includes(r.word_id)) wantedIds.push(r.word_id);
    }
  } else if (userDb) {
    const userBookItems = await userDb.query<{ word_id: string }>(
      'SELECT word_id FROM wordbook_items WHERE book_id = ? AND deleted_at IS NULL ORDER BY ord ASC LIMIT ?;',
      [bookId, limit],
    );
    for (const r of userBookItems) {
      const n = parseBuiltinWordId(r.word_id);
      if (n !== null && !wantedIds.includes(n)) wantedIds.push(n);
    }
  }

  if (wantedIds.length === 0) {
    const rows = await wordsDb.query<{ id: number }>(
      `SELECT id FROM words
       ORDER BY CASE WHEN frq_rank > 0 THEN frq_rank ELSE 999999 END ASC, id ASC
       LIMIT ?;`,
      [limit],
    );
    for (const r of rows) {
      if (!wantedIds.includes(r.id)) wantedIds.push(r.id);
    }
  }

  return hydrateMobileBuiltinWords(wordsDb, userDb, wantedIds.slice(0, limit + 30), cardsById);
}

/**
 * Hydrates a single word (`b:<int>` from `words.db` or `c:<sha256_12>` from `user.db.custom_words`)
 * on demand for inline article lookup (`mora://w/<word_id>`).
 */
export async function hydrateMobileWordById(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor | null,
  wordId: string,
  cardsById: Record<string, MoraFsrsCard>,
): Promise<MobileWordCard | null> {
  const numId = parseBuiltinWordId(wordId);
  if (numId !== null && wordsDb) {
    const list = await hydrateMobileBuiltinWords(wordsDb, userDb, [numId], cardsById);
    return list[0] ?? null;
  }

  if (wordId.startsWith('c:') && userDb) {
    const cw = await userDb.queryOne<{
      word_id: GlobalWordId;
      word: string;
      phonetic_us: string | null;
      phonetic_uk: string | null;
      syllable_display: string | null;
      pos_defs_json: string;
    }>(
      `SELECT word_id, word, phonetic_us, phonetic_uk, syllable_display, pos_defs_json
       FROM custom_words WHERE word_id = ? AND deleted_at IS NULL;`,
      [wordId],
    );
    if (!cw) return null;
    const defs = parsePosDefs(cw.pos_defs_json, 'n');
    const primaryPos = defs[0]?.pos ?? 'n.';
    const primaryZh = defs[0]?.zh ?? cw.word;
    const noteRow = await userDb.queryOne<{ content_md: string }>(
      `SELECT content_md FROM user_notes WHERE word_id = ? AND deleted_at IS NULL
       ORDER BY CASE WHEN origin = 'user' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1;`,
      [wordId],
    );
    return {
      id: cw.word_id,
      numericId: null,
      word: cw.word,
      syllables: cw.syllable_display || cw.word,
      phoneticUs: cw.phonetic_us ? `/${cw.phonetic_us.replace(/^\/|\/$/g, '')}/` : '',
      phoneticUk: cw.phonetic_uk ? `/${cw.phonetic_uk.replace(/^\/|\/$/g, '')}/` : '',
      primaryPos,
      familyRootId: cw.word,
      etymSpreadKey: null,
      correctOptionId: 'correct',
      defs: defs.length > 0 ? defs : [{ pos: primaryPos, zh: primaryZh, isKey: true }],
      distractors: [{ id: 'correct', pos: primaryPos, zh: primaryZh }],
      exampleId: null,
      exampleEn: `Review ${cw.word} in your reading notes.`,
      exampleZh: primaryZh,
      etymology: { origin: '', morphemes: [], chain: '' },
      derivations: [],
      collocations: [],
      confusions: [],
      noteMd: noteRow?.content_md ?? '',
      seedStabilityDays: 6,
    };
  }

  return null;
}

export async function persistMobileCardEvent(
  userDb: DbExecutor | null,
  card: MoraFsrsCard,
  event: SyncEventEnvelope,
  reviewLog?: {
    rating: ReviewRating;
    usedHint: 0 | 1;
    mode: 'learn' | 'review';
    elapsedMs?: number;
    fuzzOffsetDays: number;
  },
): Promise<void> {
  if (!userDb) return;
  const parsedHlc = parseHlc(event.hlc);
  const stmts: SqlStatement[] = [
    {
      sql: `INSERT OR IGNORE INTO sync_events (
              event_id, v, device_id, seq, type, entity_type, entity_id,
              hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?);`,
      params: [
        event.event_id,
        event.v,
        event.device_id,
        event.seq,
        event.type,
        event.entity_type,
        event.entity_id,
        event.hlc,
        parsedHlc.ts,
        parsedHlc.counter,
        event.event_time,
        event.origin,
        JSON.stringify(event.payload),
        event.event_time,
        event.event_time,
      ],
    },
    {
      sql: `INSERT INTO fsrs_cards (
              word_id, state, due_at, stability, difficulty, reps, lapses, last_review_at,
              is_mastered, is_starred, is_leech, boost_until, due_override_event_id,
              last_hlc, last_event_id, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(word_id) DO UPDATE SET
              state=excluded.state, due_at=excluded.due_at, stability=excluded.stability,
              difficulty=excluded.difficulty, reps=excluded.reps, lapses=excluded.lapses,
              last_review_at=excluded.last_review_at, is_mastered=excluded.is_mastered,
              is_starred=excluded.is_starred, is_leech=excluded.is_leech,
              boost_until=excluded.boost_until, due_override_event_id=excluded.due_override_event_id,
              last_hlc=excluded.last_hlc, last_event_id=excluded.last_event_id,
              updated_at=excluded.updated_at;`,
      params: [
        card.word_id,
        card.state,
        card.due_at,
        card.stability,
        card.difficulty,
        card.reps,
        card.lapses,
        card.last_review_at,
        card.is_mastered,
        card.is_starred,
        card.is_leech,
        card.boost_until,
        card.due_override_event_id,
        card.last_hlc,
        card.last_event_id,
        card.updated_at,
      ],
    },
  ];

  if (reviewLog) {
    stmts.push({
      sql: `INSERT OR IGNORE INTO review_logs (
              event_id, device_id, word_id, rating, used_hint, mode, origin,
              elapsed_ms, fuzz_offset_days, hlc, reviewed_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?);`,
      params: [
        event.event_id,
        event.device_id,
        card.word_id,
        reviewLog.rating,
        reviewLog.usedHint,
        reviewLog.mode,
        event.origin,
        reviewLog.elapsedMs ?? null,
        reviewLog.fuzzOffsetDays,
        event.hlc,
        event.event_time,
      ],
    });
  }

  await userDb.atomicBatch(stmts).catch(() => undefined);
}

export async function persistMobileUserNote(
  userDb: DbExecutor,
  deviceId: DeviceId,
  clock: HlcClock,
  seq: number,
  wordId: GlobalWordId,
  contentMd: string,
): Promise<void> {
  const nowMs = Date.now();
  const hlc = clock.tick(nowMs);
  const parsed = parseHlc(hlc);
  const noteId = `note_user_${wordId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const contentSha = sha256Hex(contentMd);
  const eventId = generateUuidV7(nowMs);

  const payload = {
    id: noteId,
    word_id: wordId,
    content_md: contentMd,
    content_sha256: contentSha,
    origin: 'user' as const,
    updated_at: nowMs,
    deleted_at: null,
  };

  await userDb.atomicBatch([
    {
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'note.upserted', 'note', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
      params: [
        eventId,
        SYNC_PROTOCOL_VERSION,
        deviceId,
        seq,
        noteId,
        hlc,
        parsed.ts,
        parsed.counter,
        nowMs,
        JSON.stringify(payload),
        nowMs,
        nowMs,
      ],
    },
    {
      sql: `INSERT INTO user_notes (
        id, word_id, content_md, content_sha256, origin, base_hlc, conflict_of_id,
        batch_id, last_event_id, hlc, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, 'user', NULL, NULL, NULL, ?, ?, ?, NULL)
      ON CONFLICT(id) DO UPDATE SET
        content_md = excluded.content_md,
        content_sha256 = excluded.content_sha256,
        last_event_id = excluded.last_event_id,
        hlc = excluded.hlc,
        updated_at = excluded.updated_at,
        deleted_at = NULL;`,
      params: [noteId, wordId, contentMd, contentSha, eventId, hlc, nowMs],
    },
  ]);
}

export async function persistMobileArticleRead(
  userDb: DbExecutor,
  deviceId: DeviceId,
  clock: HlcClock,
  seq: number,
  articleId: string,
): Promise<void> {
  const nowMs = Date.now();
  const hlc = clock.tick(nowMs);
  const parsed = parseHlc(hlc);
  const eventId = generateUuidV7(nowMs);

  await userDb.atomicBatch([
    {
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'article.read_changed', 'article', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
      params: [
        eventId,
        SYNC_PROTOCOL_VERSION,
        deviceId,
        seq,
        articleId,
        hlc,
        parsed.ts,
        parsed.counter,
        nowMs,
        JSON.stringify({ id: articleId, is_read: 1 }),
        nowMs,
        nowMs,
      ],
    },
    {
      sql: `UPDATE agent_articles SET is_read = 1, read_hlc = ? WHERE id = ?;`,
      params: [hlc, articleId],
    },
  ]);
}

export async function revertMobileAuditOp(
  userDb: DbExecutor,
  deviceId: DeviceId,
  clock: HlcClock,
  seq: number,
  opId: string,
): Promise<RevertAuditOperationResult> {
  return revertAuditOperation(userDb, { deviceId, clock, seq, opId });
}
