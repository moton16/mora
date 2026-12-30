import { type DbExecutor, initializeUserDb, type SqlStatement } from '@mora/core/db';
import {
  type DeviceId,
  type GlobalWordId,
  makeBuiltinWordId,
  parseBuiltinWordId,
  sha256Hex,
} from '@mora/core/domain';
import {
  DAY_MS,
  FSRS_MODEL_VERSION,
  MORA_FSRS6_DEFAULT_WEIGHTS,
  type MoraFsrsCard,
  type ReviewLogRecord,
  type ReviewRating,
} from '@mora/core/fsrs';
import {
  generateUuidV7,
  type HlcClock,
  parseHlc,
  revertAuditOperation,
  SYNC_PROTOCOL_VERSION,
  type SyncEventEnvelope,
} from '@mora/core/sync';
import type { PreviewWordCard, RelatedWordItem, WordBookOption } from '../data/sampleWords.ts';
import { setDesktopAudioWordsDb } from './audioPlayer.ts';
import {
  isTauriRuntime,
  type TauriAudioPackInfo,
  type TauriDbInfo,
  tauriDbInfo,
  tauriListAudioPacks,
} from './tauriBridge.ts';
import { TauriDbExecutor } from './tauriDbExecutor.ts';

export interface DesktopArticleItem {
  id: string;
  title: string;
  articleType: 'story' | 'dialogue' | 'confusion_guide' | 'quiz';
  contentMd: string;
  targetWordIds: string[];
  isRead: boolean;
  createdAt: number;
}

export interface DesktopAuditLogItem {
  opId: string;
  toolName: string;
  reason: string;
  summary: string;
  affectedCount: number;
  revertStatus: 'active' | 'partial' | 'full';
  revertedAt: number | null;
  createdAt: number;
}

export interface DesktopRuntimeHandles {
  info: TauriDbInfo;
  userDb: DbExecutor;
  wordsDb: DbExecutor | null;
  deviceId: DeviceId;
  audioPacks: TauriAudioPackInfo[];
}

export interface DesktopUserSnapshot {
  cardsById: Record<string, MoraFsrsCard>;
  reviewLogs: ReviewLogRecord[];
  notesById: Record<string, string>;
  articles: DesktopArticleItem[];
  auditLogs: DesktopAuditLogItem[];
  settingsMap: Record<string, unknown>;
  hlcSeq: number;
  maxHlc: string | null;
  dataVersion: number;
}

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
  is_primary: number;
}

interface RawDistractorRow {
  word_id: number;
  distractor_word_id: number;
  word: string;
  primary_pos: string | null;
  pos_defs_json: string;
  rank: number;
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

function generateDesktopDeviceId(): DeviceId {
  const bytes = new Uint8Array(4);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    const seed = Date.now();
    bytes[0] = (seed >>> 24) & 0xff;
    bytes[1] = (seed >>> 16) & 0xff;
    bytes[2] = (seed >>> 8) & 0xff;
    bytes[3] = seed & 0xff;
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `win-${hex}` as DeviceId;
}

/**
 * Opens Tauri SQLite connections (`user.db` + read-only `words.db`), applies v1 DDL,
 * and ensures a stable `device_id` is registered.
 */
export async function bootstrapDesktopDatabases(): Promise<DesktopRuntimeHandles | null> {
  if (!isTauriRuntime()) return null;

  const info = await tauriDbInfo();
  const userDb = new TauriDbExecutor('user');
  const wordsDb = info.wordsAvailable ? new TauriDbExecutor('words') : null;

  await initializeUserDb(userDb);
  setDesktopAudioWordsDb(wordsDb);

  // Resolve or persist stable desktop device_id
  let deviceId: DeviceId;
  const savedDev = await userDb.queryOne<{ value_json: string }>(
    `SELECT value_json FROM user_settings WHERE key = 'desktop_device_id' AND deleted_at IS NULL;`,
  );
  if (savedDev?.value_json) {
    try {
      const parsed = JSON.parse(savedDev.value_json);
      deviceId =
        typeof parsed === 'string' && parsed.length >= 6 ? parsed : generateDesktopDeviceId();
    } catch {
      deviceId = generateDesktopDeviceId();
    }
  } else {
    deviceId = generateDesktopDeviceId();
    const now = Date.now();
    await userDb.atomicBatch([
      {
        sql: `INSERT OR REPLACE INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
              VALUES ('desktop_device_id', ?, '', ?, NULL);`,
        params: [JSON.stringify(deviceId), now],
      },
    ]);
  }

  await userDb.execute(
    `INSERT INTO device_registry (device_id, platform, display_name, app_version, last_sync_at, is_self, status)
     VALUES (?, 'desktop_win', 'Mora Windows Desktop', '0.1.0-alpha.1', ?, 1, 'active')
     ON CONFLICT(device_id) DO UPDATE SET app_version = excluded.app_version, is_self = 1, status = 'active';`,
    [deviceId, Date.now()],
  );

  const audioPacks = await tauriListAudioPacks().catch(() => []);

  return {
    info,
    userDb,
    wordsDb,
    deviceId,
    audioPacks,
  };
}

export async function loadWordbooksFromDb(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor,
): Promise<WordBookOption[]> {
  const learnedRows = await userDb.query<{ word_id: string }>(
    `SELECT word_id FROM fsrs_cards WHERE state != 0 OR reps > 0 OR is_mastered = 1;`,
  );
  const learnedSet = new Set(learnedRows.map((r) => r.word_id));
  const books: WordBookOption[] = [];

  if (wordsDb) {
    const builtinBooks = await wordsDb.query<{
      id: string;
      name: string;
      total_count: number;
    }>(`SELECT id, name, total_count FROM wordbooks ORDER BY total_count DESC;`);

    for (const b of builtinBooks) {
      let learned = 0;
      if (learnedSet.size > 0) {
        const items = await wordsDb.query<{ word_id: number }>(
          `SELECT word_id FROM wordbook_items WHERE book_id = ?;`,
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

  const userBooks = await userDb.query<{
    id: string;
    name: string;
    total: number;
  }>(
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
      `SELECT word_id FROM wordbook_items WHERE book_id = ? AND deleted_at IS NULL;`,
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

  return books;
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

/**
 * Hydrates a batch of built-in numeric word IDs from `words.db` merged with
 * `user.db` notes and Agent overlays into `PreviewWordCard` objects.
 */
export async function hydrateBuiltinWords(
  wordsDb: DbExecutor,
  userDb: DbExecutor,
  numericIds: readonly number[],
  cardsById: Record<string, MoraFsrsCard>,
): Promise<PreviewWordCard[]> {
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
    `SELECT id, word_id, en_text, zh_text, is_primary
     FROM word_examples WHERE word_id IN (${ph})
     ORDER BY is_primary DESC, register_score DESC, id ASC;`,
    uniqueIds,
  );

  const distractorRows = await wordsDb.query<RawDistractorRow>(
    `SELECT d.word_id, d.distractor_word_id, w.word, w.primary_pos, w.pos_defs_json, d.rank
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

  const noteRows = await userDb.query<{
    word_id: string;
    content_md: string;
    origin: string;
  }>(
    `SELECT word_id, content_md, origin FROM user_notes
     WHERE word_id IN (${gPh}) AND deleted_at IS NULL
     ORDER BY CASE WHEN origin = 'user' THEN 0 ELSE 1 END, updated_at DESC;`,
    globalIds,
  );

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

  const overlaysByGlobal = new Map<string, Array<{ kind: string; payload: unknown }>>();
  for (const ov of overlayRows) {
    try {
      const list = overlaysByGlobal.get(ov.word_id) ?? [];
      list.push({ kind: ov.kind, payload: JSON.parse(ov.payload_json) });
      overlaysByGlobal.set(ov.word_id, list);
    } catch {
      // ignore invalid overlay payload
    }
  }

  const noteByGlobal = new Map<string, string>();
  for (const n of noteRows) {
    if (!noteByGlobal.has(n.word_id)) {
      noteByGlobal.set(n.word_id, n.content_md);
    }
  }

  const rowMap = new Map(wordRows.map((r) => [r.id, r]));
  const result: PreviewWordCard[] = [];

  for (const id of uniqueIds) {
    const r = rowMap.get(id);
    if (!r) continue;
    const gid = makeBuiltinWordId(r.id);
    const defs = parsePosDefs(r.pos_defs_json, r.primary_pos);
    const primaryPos = defs[0]?.pos ?? `${(r.primary_pos ?? 'n').replace(/\.$/, '')}.`;
    const primaryZh = defs[0]?.zh ?? r.word;

    const exList: Array<{ id?: number; en: string; zh: string }> = (examplesByWord.get(r.id) ?? [])
      .slice(0, 4)
      .map((e) => ({
        id: e.id,
        en: e.en_text,
        zh: e.zh_text ?? primaryZh,
      }));

    const overlays = overlaysByGlobal.get(gid) ?? [];
    for (const ov of overlays) {
      if (ov.kind === 'example' && ov.payload && typeof ov.payload === 'object') {
        const p = ov.payload as { en_text?: string; zh_text?: string };
        if (p.en_text) {
          exList.unshift({ en: p.en_text, zh: p.zh_text ?? primaryZh });
        }
      }
    }

    const firstEx: { id?: number; en: string; zh: string } = exList[0] ?? {
      en: `Review the usage of ${r.word} in reading contexts.`,
      zh: primaryZh,
    };

    const distItems: { id: string; pos: string; zh: string }[] = [
      { id: 'correct', pos: primaryPos, zh: primaryZh },
    ];
    for (const d of distractorsByWord.get(r.id) ?? []) {
      const dDefs = parsePosDefs(d.pos_defs_json, d.primary_pos);
      distItems.push({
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
        // keep raw text
      }
    }

    const rels = relsByWord.get(r.id) ?? [];
    const derivations: RelatedWordItem[] = [];
    const confusions: { word: string; diff: string }[] = [];
    const collocations: { phrase: string; zh: string }[] = [];

    for (const rel of rels) {
      if (rel.rel_type === 'derive' && derivations.length < 6) {
        const targetGid = rel.target_word_id
          ? makeBuiltinWordId(rel.target_word_id)
          : `rel:${rel.target_text}`;
        const relCard = rel.target_word_id ? cardsById[targetGid] : undefined;
        const status: RelatedWordItem['status'] =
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
        if (desc) {
          confusions.push({ word: rel.target_text, diff: `${label}${desc}` });
        }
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
        const p = ov.payload as { summary_zh?: string; chain?: string };
        if (p.summary_zh || p.chain) chain = p.summary_zh ?? p.chain ?? chain;
      }
    }

    const card = cardsById[gid];
    result.push({
      id: gid,
      numericId: r.id,
      word: r.word,
      syllables: r.syllable_display || r.word,
      phoneticUs: r.phonetic_us ? `/${r.phonetic_us.replace(/^\/|\/$/g, '')}/` : '',
      phoneticUk: r.phonetic_uk ? `/${r.phonetic_uk.replace(/^\/|\/$/g, '')}/` : '',
      primaryPos,
      familyRootId: r.family_root_id ?? r.word,
      etymSpreadKey: r.etym_spread_key ?? undefined,
      correctOptionId: 'correct',
      defs: defs.length > 0 ? defs : [{ pos: primaryPos, zh: primaryZh, isKey: true }],
      distractors: distItems,
      exampleId: firstEx.id ?? null,
      exampleEn: firstEx.en,
      exampleZh: firstEx.zh,
      examples: exList,
      etymology: {
        origin: etym?.origin_lang ?? '',
        morphemes,
        chain: chain || '暂无词根拆解说明',
      },
      derivations,
      collocations,
      confusions,
      noteMd: noteByGlobal.get(gid) ?? '',
      stabilityDays: card ? Math.round(card.stability * 10) / 10 : 1,
      retrievability: 0.87,
      nextIntervalDays: 1,
    });
  }

  return result;
}

/**
 * Loads active working cohort for the selected wordbook + due review cards.
 */
export async function loadWorkingWordsFromDb(
  wordsDb: DbExecutor,
  userDb: DbExecutor,
  bookId: string,
  cardsById: Record<string, MoraFsrsCard>,
  limit = 90,
): Promise<PreviewWordCard[]> {
  const wantedIds: number[] = [];

  // 1. Prioritize existing due/learning cards first so Review sessions always resolve real cards
  const nowMs = Date.now();
  const activeCards = Object.values(cardsById)
    .filter((c) => c.is_mastered === 0 && c.state !== 0)
    .sort((a, b) => (a.due_at ?? nowMs) - (b.due_at ?? nowMs));

  for (const c of activeCards.slice(0, 50)) {
    const numId = parseBuiltinWordId(c.word_id);
    if (numId !== null) wantedIds.push(numId);
  }

  // 2. Pull unlearned words from the active wordbook
  const isBuiltinBook = await wordsDb.queryOne<{ id: string }>(
    `SELECT id FROM wordbooks WHERE id = ?;`,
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
  } else {
    const userBookItems = await userDb.query<{ word_id: string }>(
      `SELECT word_id FROM wordbook_items WHERE book_id = ? AND deleted_at IS NULL ORDER BY ord ASC LIMIT ?;`,
      [bookId, limit],
    );
    for (const r of userBookItems) {
      const numId = parseBuiltinWordId(r.word_id);
      if (numId !== null && !wantedIds.includes(numId)) wantedIds.push(numId);
    }
  }

  if (wantedIds.length === 0) {
    const fallbackRows = await wordsDb.query<{ id: number }>(
      `SELECT id FROM words ORDER BY CASE WHEN frq_rank > 0 THEN frq_rank ELSE 999999 END ASC LIMIT ?;`,
      [limit],
    );
    for (const r of fallbackRows) wantedIds.push(r.id);
  }

  return hydrateBuiltinWords(wordsDb, userDb, wantedIds.slice(0, limit + 40), cardsById);
}

/**
 * Loads the complete materialized state snapshot from `user.db`.
 */
export async function loadDesktopUserSnapshot(
  userDb: DbExecutor,
  deviceId: DeviceId,
): Promise<DesktopUserSnapshot> {
  const cards = await userDb.query<MoraFsrsCard>(`SELECT * FROM fsrs_cards;`);
  const cardsById: Record<string, MoraFsrsCard> = {};
  for (const c of cards) {
    cardsById[c.word_id] = c;
  }

  const cutoffMs = Date.now() - 150 * DAY_MS;
  const logRows = await userDb.query<{
    reviewed_at: number;
    mode: 'learn' | 'review' | 'dictation_boost';
    rating: number;
  }>(
    `SELECT reviewed_at, mode, rating FROM review_logs WHERE reviewed_at >= ? ORDER BY reviewed_at ASC;`,
    [cutoffMs],
  );

  const noteRows = await userDb.query<{ word_id: string; content_md: string; origin: string }>(
    `SELECT word_id, content_md, origin FROM user_notes
     WHERE deleted_at IS NULL
     ORDER BY CASE WHEN origin = 'user' THEN 0 ELSE 1 END, updated_at DESC;`,
  );
  const notesById: Record<string, string> = {};
  for (const n of noteRows) {
    if (!(n.word_id in notesById)) {
      notesById[n.word_id] = n.content_md;
    }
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
     LIMIT 20;`,
  );
  const articles: DesktopArticleItem[] = articleRows.map((a) => {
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
  const auditLogs: DesktopAuditLogItem[] = auditRows.map((a) => {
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

  const settingRows = await userDb.query<{ key: string; value_json: string }>(
    `SELECT key, value_json FROM user_settings WHERE deleted_at IS NULL;`,
  );
  const settingsMap: Record<string, unknown> = {};
  for (const s of settingRows) {
    try {
      settingsMap[s.key] = JSON.parse(s.value_json);
    } catch {
      settingsMap[s.key] = s.value_json;
    }
  }

  const seqRow = await userDb.queryOne<{ max_seq: number | null; max_hlc: string | null }>(
    `SELECT MAX(seq) AS max_seq, MAX(hlc) AS max_hlc FROM sync_events WHERE device_id = ?;`,
    [deviceId],
  );
  const globalHlcRow = await userDb.queryOne<{ max_hlc: string | null }>(
    `SELECT MAX(hlc) AS max_hlc FROM sync_events;`,
  );
  const maxHlc =
    globalHlcRow?.max_hlc && (!seqRow?.max_hlc || globalHlcRow.max_hlc > seqRow.max_hlc)
      ? globalHlcRow.max_hlc
      : (seqRow?.max_hlc ?? null);

  const dataVersion = await userDb.getDataVersion();

  return {
    cardsById,
    reviewLogs: logRows,
    notesById,
    articles,
    auditLogs,
    settingsMap,
    hlcSeq: Number(seqRow?.max_seq ?? 0),
    maxHlc,
    dataVersion,
  };
}

export async function persistDesktopCardEvent(
  userDb: DbExecutor,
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
        state = excluded.state, due_at = excluded.due_at, stability = excluded.stability,
        difficulty = excluded.difficulty, reps = excluded.reps, lapses = excluded.lapses,
        last_review_at = excluded.last_review_at, is_mastered = excluded.is_mastered,
        is_starred = excluded.is_starred, is_leech = excluded.is_leech,
        boost_until = excluded.boost_until, due_override_event_id = excluded.due_override_event_id,
        last_hlc = excluded.last_hlc, last_event_id = excluded.last_event_id,
        updated_at = excluded.updated_at;`,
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

  await userDb.atomicBatch(stmts);
}

export async function persistDesktopUserNote(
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

export async function persistDesktopArticleRead(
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

export async function persistLocalSettings(
  userDb: DbExecutor,
  entries: Record<string, unknown>,
): Promise<void> {
  const nowMs = Date.now();
  const stmts: SqlStatement[] = Object.entries(entries).map(([key, value]) => ({
    sql: `INSERT INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
          VALUES (?, ?, '', ?, NULL)
          ON CONFLICT(key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = excluded.updated_at,
            deleted_at = NULL;`,
    params: [key, JSON.stringify(value), nowMs],
  }));
  if (stmts.length > 0) {
    await userDb.atomicBatch(stmts);
  }
}

export async function loadReviewLogsForFitting(userDb: DbExecutor): Promise<
  Array<{
    wordId: string;
    rating: ReviewRating;
    reviewedAt: number;
    usedHint: boolean;
  }>
> {
  const rows = await userDb.query<{
    word_id: string;
    rating: ReviewRating;
    used_hint: number;
    reviewed_at: number;
  }>(
    `SELECT word_id, rating, used_hint, reviewed_at
     FROM review_logs
     WHERE used_hint = 0
     ORDER BY reviewed_at ASC;`,
  );
  return rows.map((r) => ({
    wordId: r.word_id,
    rating: r.rating,
    reviewedAt: r.reviewed_at,
    usedHint: r.used_hint === 1,
  }));
}

export async function persistDesktopFsrsWeights(
  userDb: DbExecutor,
  deviceId: DeviceId,
  clock: HlcClock,
  seq: number,
  params: {
    candidateWeights: number[];
    previousWeights: number[] | null;
    sampleSize: number;
    baselineLogLoss: number;
    candidateLogLoss: number;
    candidateRmse: number;
  },
): Promise<{ opId: string }> {
  const nowMs = Date.now();
  const hlc = clock.tick(nowMs);
  const parsed = parseHlc(hlc);
  const eventId = generateUuidV7(nowMs);
  const opId = generateUuidV7(nowMs);

  const payload = {
    weights: params.candidateWeights,
    version: FSRS_MODEL_VERSION,
    sample_size: params.sampleSize,
    metrics: {
      logloss: params.candidateLogLoss,
      rmse: params.candidateRmse,
    },
  };

  await userDb.atomicBatch([
    {
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, op_id, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'fsrs_params.updated', 'fsrs_params', 'global', ?, ?, ?, ?, 'user', ?, ?, ?, ?);`,
      params: [
        eventId,
        SYNC_PROTOCOL_VERSION,
        deviceId,
        seq,
        hlc,
        parsed.ts,
        parsed.counter,
        nowMs,
        opId,
        JSON.stringify(payload),
        nowMs,
        nowMs,
      ],
    },
    {
      sql: `INSERT INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
            VALUES ('fsrs_weights', ?, ?, ?, NULL)
            ON CONFLICT(key) DO UPDATE SET
              value_json = excluded.value_json,
              hlc = excluded.hlc,
              updated_at = excluded.updated_at,
              deleted_at = NULL;`,
      params: [JSON.stringify(params.candidateWeights), hlc, nowMs],
    },
    {
      sql: `INSERT INTO agent_audit_logs (
        op_id, tool_name, device_id, reason, summary,
        before_snapshot_json, after_snapshot_json,
        affected_event_ids_json, affected_entity_ids_json,
        revert_status, reverted_at, created_at
      ) VALUES (?, 'desktop_memory_calibration', ?, '桌面端记忆曲线校准', ?, ?, ?, ?, ?, 'active', NULL, ?);`,
      params: [
        opId,
        deviceId,
        `根据 ${params.sampleSize} 条复习记录校准记忆间隔`,
        JSON.stringify({
          kind: 'fsrs_params',
          event_id: eventId,
          event_type: 'fsrs_params.updated',
          weights: params.previousWeights ?? [...MORA_FSRS6_DEFAULT_WEIGHTS],
          version: FSRS_MODEL_VERSION,
        }),
        JSON.stringify({
          kind: 'fsrs_params',
          weights: params.candidateWeights,
          version: FSRS_MODEL_VERSION,
        }),
        JSON.stringify([eventId]),
        JSON.stringify(['global']),
        nowMs,
      ],
    },
  ]);

  return { opId };
}

/**
 * Desktop UI one-click revert for `agent_audit_logs` matching Agent Bridge B1/B2 semantics:
 * - Emits `op.reverted` sync event (syncs across devices via WebDAV)
 * - Skips entities modified by user afterwards and NEVER cancels user `review.logged`
 * - Deterministically re-materializes affected entities in a single `atomicBatch()`
 */
export async function revertAuditOperationDesktop(
  userDb: DbExecutor,
  deviceId: DeviceId,
  clock: HlcClock,
  seq: number,
  opId: string,
): Promise<{
  ok: boolean;
  revertedCount: number;
  skippedCount: number;
  status: 'active' | 'partial' | 'full';
}> {
  const res = await revertAuditOperation(userDb, {
    deviceId,
    clock,
    seq,
    opId,
  });
  return {
    ok: res.ok,
    revertedCount: res.revertedCount,
    skippedCount: res.skippedCount,
    status: res.status,
  };
}
