import type { DbExecutor, SqlStatement } from '@mora/core/db';
import {
  type CustomWordId,
  type DeviceId,
  detectWordEntryType,
  type FreqStars,
  type GlobalWordId,
  isBuiltinWordId,
  type KnownWordLookupEntry,
  makeBuiltinWordId,
  makeCustomWordId,
  normalizeLemma,
  parseBuiltinWordId,
  resolveWordMeaningFallback,
  sha256Hex,
  splitDualWordNotes,
  type WordEnDef,
  type WordEntryType,
  type WordListParseResult,
  type WordNoteRecord,
} from '@mora/core/domain';
import {
  DAY_MS,
  type MoraFsrsCard,
  type ReviewLogRecord,
  type ReviewRating,
  type WordOrder,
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
import type { WallpaperLumaSample } from '@mora/core/theme';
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
  domain_notes_json?: string | null;
  family_root_id: string | null;
  etym_spread_key: string | null;
  entry_type?: string | null;
  freq_stars?: number | null;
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
  domain_notes_json?: string | null;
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

interface RawEnDefSaRow {
  word_id: number;
  pos: string | null;
  def_en: string;
  register: string | null;
  source: string;
  license: string;
  ord: number;
}

interface RawCustomWordRow {
  word_id: GlobalWordId;
  word: string;
  phonetic_us: string | null;
  phonetic_uk: string | null;
  syllable_display: string | null;
  pos_defs_json: string;
  updated_at: number;
}

export interface WordsDbCapabilities {
  hasDomainNotesJson: boolean;
  hasWordEntryType: boolean;
  hasFreqStars: boolean;
  hasEnDefsSa: boolean;
  hasBookSource: boolean;
  hasBookLicense: boolean;
  hasBookYear: boolean;
  hasBookInclusionRule: boolean;
  hasBookEntryType: boolean;
  hasBookRecommendedOrder: boolean;
  hasDiscriminations: boolean;
}

const capsCache = new WeakMap<DbExecutor, WordsDbCapabilities>();

export async function detectWordsDbCapabilities(wordsDb: DbExecutor): Promise<WordsDbCapabilities> {
  const cached = capsCache.get(wordsDb);
  if (cached) return cached;

  const [wordCols, bookCols, tables] = await Promise.all([
    wordsDb.query<{ name: string }>('PRAGMA table_info(words);').catch(() => []),
    wordsDb.query<{ name: string }>('PRAGMA table_info(wordbooks);').catch(() => []),
    wordsDb
      .query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table';")
      .catch(() => []),
  ]);

  const wSet = new Set(wordCols.map((c) => c.name));
  const bSet = new Set(bookCols.map((c) => c.name));
  const tSet = new Set(tables.map((t) => t.name));

  const caps: WordsDbCapabilities = {
    hasDomainNotesJson: wSet.has('domain_notes_json'),
    hasWordEntryType: wSet.has('entry_type'),
    hasFreqStars: wSet.has('freq_stars'),
    hasEnDefsSa: tSet.has('word_en_defs_sa'),
    hasBookSource: bSet.has('source'),
    hasBookLicense: bSet.has('license'),
    hasBookYear: bSet.has('year'),
    hasBookInclusionRule: bSet.has('inclusion_rule'),
    hasBookEntryType: bSet.has('entry_type'),
    hasBookRecommendedOrder: bSet.has('recommended_order'),
    hasDiscriminations: tSet.has('word_discriminations'),
  };
  capsCache.set(wordsDb, caps);
  return caps;
}

function normalizeFreqStars(raw: number | null | undefined): FreqStars | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const r = Math.round(raw);
  if (r < 1 || r > 5) return null;
  return r as FreqStars;
}

function normalizeEntryType(raw: string | null | undefined, word: string): WordEntryType {
  if (raw === 'phrase' || raw === 'word') return raw;
  return detectWordEntryType(word);
}

function parsePosDefs(
  rawJson: string | null | undefined,
  fallbackPos: string | null,
  domainNotesJson?: string | null,
): { pos: string; zh: string; isKey?: boolean }[] {
  const result: { pos: string; zh: string; isKey?: boolean }[] = [];
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as Array<{
        pos?: string;
        zh?: string;
        meaning_zh?: string;
        def?: string;
        is_key?: boolean;
      }>;
      if (Array.isArray(parsed)) {
        for (const d of parsed) {
          const rawPos = (d.pos ?? fallbackPos ?? 'n').trim();
          const pos = rawPos.endsWith('.') ? rawPos : `${rawPos}.`;
          const zh = (d.zh ?? d.meaning_zh ?? d.def ?? '').trim();
          if (zh.length > 0) result.push({ pos, zh, isKey: Boolean(d.is_key) });
        }
      }
    } catch {
      // fall through to fallback resolver
    }
  }

  if (result.length > 0) return result;

  // Fallback for words tagged [计]/[经] whose definitions sit in domain_notes_json
  const resolved = resolveWordMeaningFallback(rawJson, domainNotesJson, '');
  if (resolved) {
    const rawPos = (fallbackPos ?? 'n').trim();
    const pos = rawPos.endsWith('.') ? rawPos : `${rawPos}.`;
    return [{ pos, zh: resolved, isKey: true }];
  }
  return [];
}

function seedShuffle<T>(items: T[], seed: number): T[] {
  const arr = [...items];
  let s = seed >>> 0 || 1;
  for (let i = arr.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    const tmp = arr[i];
    if (tmp !== undefined && arr[j] !== undefined) {
      arr[i] = arr[j];
      arr[j] = tmp;
    }
  }
  return arr;
}

export interface MobilePersistedPrefs {
  themeId: string;
  wallpaperId: string;
  customWallpaperUri: string | null;
  customWallpaperSample: WallpaperLumaSample | null;
  manualGlassAlpha: number | null;
  customThemesJson: string[];
  memoryPace: 'relaxed' | 'balanced' | 'solid';
  accentMode: 'us' | 'uk';
  showSyllablesOnReveal: boolean;
  groupSize: number;
  wordSizeScale: number;
  autoPlayAudio: boolean;
  soundEffectsEnabled: boolean;
  hapticsEnabled: boolean;
  reducedMotion: boolean;
  activeBookId: string;
  dailyNewGoal: number;
  dailyReviewCap: number;
  freeStudyMode: boolean;
  wordOrder: WordOrder;
  onboardingCompleted: boolean;
}

export const DEFAULT_MOBILE_PERSISTED_PREFS: MobilePersistedPrefs = {
  themeId: 'paper-light',
  wallpaperId: 'mist-mountain',
  customWallpaperUri: null,
  customWallpaperSample: null,
  manualGlassAlpha: null,
  customThemesJson: [],
  memoryPace: 'balanced',
  accentMode: 'us',
  showSyllablesOnReveal: true,
  groupSize: 10,
  wordSizeScale: 1,
  autoPlayAudio: true,
  soundEffectsEnabled: true,
  hapticsEnabled: true,
  reducedMotion: false,
  activeBookId: 'kaoyan-cet6',
  dailyNewGoal: 20,
  dailyReviewCap: 80,
  freeStudyMode: false,
  wordOrder: 'freq',
  onboardingCompleted: false,
};

function parseSavedPace(raw: unknown): MobilePersistedPrefs['memoryPace'] {
  if (raw === 'relaxed' || raw === 'easy') return 'relaxed';
  if (raw === 'solid' || raw === 'sprint') return 'solid';
  return 'balanced';
}

function paceToSyncPace(pace: MobilePersistedPrefs['memoryPace']): 'easy' | 'balanced' | 'sprint' {
  if (pace === 'relaxed') return 'easy';
  if (pace === 'solid') return 'sprint';
  return 'balanced';
}

export async function loadMobilePersistedPrefs(userDb: DbExecutor): Promise<MobilePersistedPrefs> {
  const out: MobilePersistedPrefs = { ...DEFAULT_MOBILE_PERSISTED_PREFS };
  const row = await userDb.queryOne<{ value_json: string }>(
    `SELECT value_json FROM user_settings WHERE key = 'local_ui_prefs' AND deleted_at IS NULL;`,
  );
  if (row?.value_json) {
    try {
      const p = JSON.parse(row.value_json) as Record<string, unknown>;
      if (typeof p.themeId === 'string' && p.themeId) out.themeId = p.themeId;
      if (typeof p.wallpaperId === 'string' && p.wallpaperId) out.wallpaperId = p.wallpaperId;
      if (typeof p.customWallpaperUri === 'string' && p.customWallpaperUri) {
        out.customWallpaperUri = p.customWallpaperUri;
      }
      if (p.customWallpaperSample && typeof p.customWallpaperSample === 'object') {
        out.customWallpaperSample = p.customWallpaperSample as WallpaperLumaSample;
      }
      if (typeof p.manualGlassAlpha === 'number' && Number.isFinite(p.manualGlassAlpha)) {
        out.manualGlassAlpha = p.manualGlassAlpha;
      }
      if (Array.isArray(p.customThemesJson)) {
        out.customThemesJson = p.customThemesJson.filter((v): v is string => typeof v === 'string');
      }
      if (p.memoryPace !== undefined) out.memoryPace = parseSavedPace(p.memoryPace);
      if (p.accentMode === 'us' || p.accentMode === 'uk') out.accentMode = p.accentMode;
      if (typeof p.showSyllablesOnReveal === 'boolean') {
        out.showSyllablesOnReveal = p.showSyllablesOnReveal;
      }
      if (typeof p.groupSize === 'number' && p.groupSize >= 5 && p.groupSize <= 50) {
        out.groupSize = Math.round(p.groupSize);
      }
      if (
        typeof p.wordSizeScale === 'number' &&
        p.wordSizeScale >= 0.75 &&
        p.wordSizeScale <= 1.6
      ) {
        out.wordSizeScale = p.wordSizeScale;
      }
      if (typeof p.autoPlayAudio === 'boolean') out.autoPlayAudio = p.autoPlayAudio;
      if (typeof p.soundEffectsEnabled === 'boolean') {
        out.soundEffectsEnabled = p.soundEffectsEnabled;
      }
      if (typeof p.hapticsEnabled === 'boolean') out.hapticsEnabled = p.hapticsEnabled;
      if (typeof p.reducedMotion === 'boolean') out.reducedMotion = p.reducedMotion;
      if (typeof p.activeBookId === 'string' && p.activeBookId) out.activeBookId = p.activeBookId;
      if (typeof p.dailyNewGoal === 'number' && Number.isFinite(p.dailyNewGoal)) {
        out.dailyNewGoal = Math.max(5, Math.min(100, Math.round(p.dailyNewGoal)));
      }
      if (typeof p.dailyReviewCap === 'number' && Number.isFinite(p.dailyReviewCap)) {
        out.dailyReviewCap = Math.max(10, Math.min(1000, Math.round(p.dailyReviewCap)));
      }
      if (typeof p.freeStudyMode === 'boolean') out.freeStudyMode = p.freeStudyMode;
      if (p.wordOrder === 'ord' || p.wordOrder === 'freq' || p.wordOrder === 'random') {
        out.wordOrder = p.wordOrder;
      }
      if (typeof p.onboardingCompleted === 'boolean') {
        out.onboardingCompleted = p.onboardingCompleted;
      }
    } catch {
      // keep defaults if local_ui_prefs JSON is corrupt
    }
  }

  // Backward compatibility with legacy standalone active_book_id row
  if (!row?.value_json) {
    const legacyBook = await userDb.queryOne<{ value_json: string }>(
      `SELECT value_json FROM user_settings WHERE key = 'active_book_id' AND deleted_at IS NULL;`,
    );
    if (legacyBook?.value_json) {
      try {
        const parsedBook = JSON.parse(legacyBook.value_json);
        if (typeof parsedBook === 'string' && parsedBook.length > 0) {
          out.activeBookId = parsedBook;
        }
      } catch {
        // ignore
      }
    }
  }

  return out;
}

export async function saveMobilePersistedPrefs(
  userDb: DbExecutor,
  prefs: MobilePersistedPrefs,
): Promise<void> {
  const nowMs = Date.now();
  await userDb.atomicBatch([
    {
      sql: `INSERT OR REPLACE INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
            VALUES ('local_ui_prefs', ?, '', ?, NULL);`,
      params: [JSON.stringify(prefs), nowMs],
    },
    {
      sql: `INSERT OR REPLACE INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
            VALUES ('active_book_id', ?, '', ?, NULL);`,
      params: [JSON.stringify(prefs.activeBookId), nowMs],
    },
  ]);
}

export async function persistSettingsPatchedEvent(
  userDb: DbExecutor,
  deviceId: DeviceId,
  hlcClock: HlcClock,
  seq: number,
  patchValues: Record<string, unknown>,
): Promise<SyncEventEnvelope> {
  const nowMs = Date.now();
  const hlc = hlcClock.tick(nowMs);
  const parsed = parseHlc(hlc);
  const eventId = generateUuidV7(nowMs);
  const normalizedPatch: Record<string, { value: unknown; hlc: string }> = {};
  for (const [k, v] of Object.entries(patchValues)) {
    normalizedPatch[k] = {
      value: k === 'memoryPace' ? paceToSyncPace(parseSavedPace(v)) : v,
      hlc,
    };
  }
  const env: SyncEventEnvelope = {
    v: SYNC_PROTOCOL_VERSION,
    event_id: eventId,
    device_id: deviceId,
    seq,
    type: 'settings.patched',
    entity_type: 'settings',
    entity_id: 'global',
    hlc,
    event_time: nowMs,
    origin: 'user',
    payload: { patch: normalizedPatch },
  };
  await userDb.execute(
    `INSERT OR IGNORE INTO sync_events (
      event_id, v, device_id, seq, type, entity_type, entity_id,
      hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?);`,
    [
      env.event_id,
      env.v,
      env.device_id,
      env.seq,
      env.type,
      env.entity_type,
      env.entity_id,
      env.hlc,
      parsed.ts,
      parsed.counter,
      env.event_time,
      env.origin,
      JSON.stringify(env.payload),
      nowMs,
      nowMs,
    ],
  );
  return env;
}

export async function persistScheduleQuotaEvent(
  userDb: DbExecutor,
  deviceId: DeviceId,
  hlcClock: HlcClock,
  seq: number,
  quota: {
    dailyNewGoal: number;
    dailyReviewCap: number;
    desiredRetention: number;
    freeStudyMode: boolean;
    wordOrder: WordOrder;
  },
): Promise<SyncEventEnvelope> {
  const nowMs = Date.now();
  const hlc = hlcClock.tick(nowMs);
  const parsed = parseHlc(hlc);
  const eventId = generateUuidV7(nowMs);
  const env: SyncEventEnvelope = {
    v: SYNC_PROTOCOL_VERSION,
    event_id: eventId,
    device_id: deviceId,
    seq,
    type: 'schedule.quota_changed',
    entity_type: 'schedule',
    entity_id: 'daily_quota',
    hlc,
    event_time: nowMs,
    origin: 'user',
    payload: {
      daily_new_goal: quota.dailyNewGoal,
      daily_review_cap: quota.dailyReviewCap,
      desired_retention: quota.desiredRetention,
      dailyNewGoal: quota.dailyNewGoal,
      dailyReviewCap: quota.dailyReviewCap,
      freeStudyMode: quota.freeStudyMode,
      wordOrder: quota.wordOrder,
    },
  };
  await userDb.execute(
    `INSERT OR IGNORE INTO sync_events (
      event_id, v, device_id, seq, type, entity_type, entity_id,
      hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?);`,
    [
      env.event_id,
      env.v,
      env.device_id,
      env.seq,
      env.type,
      env.entity_type,
      env.entity_id,
      env.hlc,
      parsed.ts,
      parsed.counter,
      env.event_time,
      env.origin,
      JSON.stringify(env.payload),
      nowMs,
      nowMs,
    ],
  );
  return env;
}

export async function loadSyncedFsrsWeights(userDb: DbExecutor): Promise<number[] | null> {
  const rows = await userDb.query<{ key: string; value_json: string }>(
    `SELECT key, value_json FROM user_settings
     WHERE key IN ('fsrs_weights', 'fsrs_params', 'fsrsWeights') AND deleted_at IS NULL
     ORDER BY updated_at DESC;`,
  );
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.value_json) as unknown;
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === 'object' &&
            Array.isArray((parsed as { weights?: unknown }).weights)
          ? (parsed as { weights: unknown[] }).weights
          : null;
      if (
        arr &&
        arr.length >= 21 &&
        arr.slice(0, 21).every((n) => typeof n === 'number' && Number.isFinite(n))
      ) {
        return arr.slice(0, 21) as number[];
      }
    } catch {
      // skip invalid row
    }
  }
  return null;
}

export interface MobileUserSnapshot {
  cardsById: Record<string, MoraFsrsCard>;
  reviewLogs: ReviewLogRecord[];
  notesById: Record<string, string>;
  agentNotesById: Record<string, WordNoteRecord[]>;
  articles: MobileArticleItem[];
  auditLogs: MobileAuditLogItem[];
  fsrsWeights: number[] | null;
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

  const noteRows = await userDb.query<{
    id: string;
    word_id: string;
    content_md: string;
    origin: 'user' | 'ai' | 'agent';
    updated_at: number;
    conflict_of_id: string | null;
  }>(
    `SELECT id, word_id, content_md, origin, updated_at, conflict_of_id
     FROM user_notes
     WHERE deleted_at IS NULL
     ORDER BY updated_at DESC;`,
  );

  const groupedNotes = new Map<string, WordNoteRecord[]>();
  for (const n of noteRows) {
    const list = groupedNotes.get(n.word_id) ?? [];
    list.push({
      id: n.id,
      contentMd: n.content_md,
      origin: n.origin,
      updatedAt: n.updated_at,
      conflictOfId: n.conflict_of_id,
    });
    groupedNotes.set(n.word_id, list);
  }

  const notesById: Record<string, string> = {};
  const agentNotesById: Record<string, WordNoteRecord[]> = {};
  for (const [wordId, list] of groupedNotes) {
    const split = splitDualWordNotes(list);
    notesById[wordId] = split.userNote?.contentMd ?? '';
    if (split.agentNotes.length > 0) {
      agentNotesById[wordId] = split.agentNotes;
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
     LIMIT 40;`,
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

  const fsrsWeights = await loadSyncedFsrsWeights(userDb);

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
    agentNotesById,
    articles,
    auditLogs,
    fsrsWeights,
    hlcSeq: Number(seqRow?.max_seq ?? 0),
    maxHlc,
  };
}

/**
 * Picks up to `needed` dynamic distractors (preferring matching POS) from `words.db` / `custom_words`
 * so custom words or sparse entries never degrade Learn Stage 1 four-choice into 1-choice.
 */
async function fillDynamicDistractors(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor | null,
  targetWordId: GlobalWordId,
  targetPos: string,
  existing: { id: string; pos: string; zh: string }[],
): Promise<{ id: string; pos: string; zh: string }[]> {
  const out = [...existing];
  const seenLabels = new Set(out.map((d) => d.zh.trim()));
  const needed = 4 - out.length;
  if (needed <= 0) return out;

  const cleanPos = targetPos.replace(/\.$/, '').trim().toLowerCase();
  const seedHash = Math.abs(sha256Hex(targetWordId).charCodeAt(0) + targetWordId.length * 17);

  if (wordsDb) {
    const caps = await detectWordsDbCapabilities(wordsDb);
    const domainCol = caps.hasDomainNotesJson ? ', domain_notes_json' : '';
    const samePosRows = cleanPos
      ? await wordsDb.query<{
          id: number;
          word: string;
          primary_pos: string | null;
          pos_defs_json: string;
          domain_notes_json?: string | null;
        }>(
          `SELECT id, word, primary_pos, pos_defs_json${domainCol}
           FROM words
           WHERE LOWER(REPLACE(COALESCE(primary_pos, ''), '.', '')) = ?
           ORDER BY (id * 31 + ?) % 997 ASC
           LIMIT 24;`,
          [cleanPos, seedHash],
        )
      : [];

    const fallbackRows =
      samePosRows.length < needed + 4
        ? await wordsDb.query<{
            id: number;
            word: string;
            primary_pos: string | null;
            pos_defs_json: string;
            domain_notes_json?: string | null;
          }>(
            `SELECT id, word, primary_pos, pos_defs_json${domainCol}
             FROM words
             ORDER BY (id * 17 + ?) % 997 ASC
             LIMIT 24;`,
            [seedHash],
          )
        : [];

    for (const r of [...samePosRows, ...fallbackRows]) {
      if (out.length >= 4) break;
      const gid = makeBuiltinWordId(r.id);
      if (gid === targetWordId) continue;
      const defs = parsePosDefs(r.pos_defs_json, r.primary_pos, r.domain_notes_json);
      const zh = defs[0]?.zh;
      if (!zh || seenLabels.has(zh)) continue;
      seenLabels.add(zh);
      out.push({ id: `dyn_b_${r.id}`, pos: defs[0]?.pos ?? targetPos, zh });
    }
  }

  if (out.length < 4 && userDb) {
    const customRows = await userDb.query<RawCustomWordRow>(
      `SELECT word_id, word, phonetic_us, phonetic_uk, syllable_display, pos_defs_json, updated_at
       FROM custom_words WHERE deleted_at IS NULL AND word_id != ? LIMIT 16;`,
      [targetWordId],
    );
    for (const r of customRows) {
      if (out.length >= 4) break;
      const defs = parsePosDefs(r.pos_defs_json, 'n');
      const zh = defs[0]?.zh;
      if (!zh || seenLabels.has(zh)) continue;
      seenLabels.add(zh);
      out.push({ id: `dyn_${r.word_id}`, pos: defs[0]?.pos ?? targetPos, zh });
    }
  }

  return out;
}

/**
 * Batch-hydrates built-in words from offline `words.db` (v1 or v2), merged with `user.db`
 * overlays, dual notes (`origin='user'` + `origin='agent'|'ai'`), and `word_en_defs_sa`.
 */
export async function hydrateMobileBuiltinWords(
  wordsDb: DbExecutor,
  userDb: DbExecutor | null,
  numericIds: readonly number[],
  cardsById: Record<string, MoraFsrsCard>,
): Promise<MobileWordCard[]> {
  const uniqueIds = Array.from(new Set(numericIds.filter((n) => Number.isInteger(n) && n > 0)));
  if (uniqueIds.length === 0) return [];

  const caps = await detectWordsDbCapabilities(wordsDb);
  const ph = uniqueIds.map(() => '?').join(',');
  const extraWordCols = [
    caps.hasDomainNotesJson ? 'domain_notes_json' : null,
    caps.hasWordEntryType ? 'entry_type' : null,
    caps.hasFreqStars ? 'freq_stars' : null,
  ]
    .filter(Boolean)
    .join(', ');
  const selectExtra = extraWordCols ? `, ${extraWordCols}` : '';

  const wordRows = await wordsDb.query<RawWordRow>(
    `SELECT id, word, phonetic_us, phonetic_uk, syllable_display, primary_pos,
            pos_defs_json, family_root_id, etym_spread_key${selectExtra}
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
  const distractorDomainCol = caps.hasDomainNotesJson ? ', w.domain_notes_json' : '';
  const distractorRows = await wordsDb.query<RawDistractorRow>(
    `SELECT d.word_id, d.distractor_word_id, w.word, w.primary_pos, w.pos_defs_json${distractorDomainCol}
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
  const enDefRows = caps.hasEnDefsSa
    ? await wordsDb
        .query<RawEnDefSaRow>(
          `SELECT word_id, pos, def_en, register, source, license, ord
           FROM word_en_defs_sa WHERE word_id IN (${ph})
           ORDER BY word_id ASC, ord ASC;`,
          uniqueIds,
        )
        .catch(() => [])
    : [];

  const overlaysByGlobal = new Map<string, Array<{ kind: string; payload: unknown }>>();
  const notesGroupedByGlobal = new Map<string, WordNoteRecord[]>();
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

    const noteRows = await userDb.query<{
      id: string;
      word_id: string;
      content_md: string;
      origin: 'user' | 'ai' | 'agent';
      updated_at: number;
      conflict_of_id: string | null;
    }>(
      `SELECT id, word_id, content_md, origin, updated_at, conflict_of_id
       FROM user_notes
       WHERE word_id IN (${gPh}) AND deleted_at IS NULL
       ORDER BY updated_at DESC;`,
      globalIds,
    );
    for (const n of noteRows) {
      const list = notesGroupedByGlobal.get(n.word_id) ?? [];
      list.push({
        id: n.id,
        contentMd: n.content_md,
        origin: n.origin,
        updatedAt: n.updated_at,
        conflictOfId: n.conflict_of_id,
      });
      notesGroupedByGlobal.set(n.word_id, list);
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
  const enDefsByWord = new Map<number, WordEnDef[]>();
  for (const ed of enDefRows) {
    const list = enDefsByWord.get(ed.word_id) ?? [];
    if (list.length < 6) {
      list.push({
        pos: ed.pos ?? '',
        def: ed.def_en,
        ...(ed.register ? { register: ed.register } : {}),
        source: ed.source,
        license: ed.license,
      });
      enDefsByWord.set(ed.word_id, list);
    }
  }

  const rowMap = new Map(wordRows.map((r) => [r.id, r]));
  const result: MobileWordCard[] = [];

  for (const id of uniqueIds) {
    const r = rowMap.get(id);
    if (!r) continue;
    const gid = makeBuiltinWordId(r.id);
    const defs = parsePosDefs(r.pos_defs_json, r.primary_pos, r.domain_notes_json);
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
      const dDefs = parsePosDefs(d.pos_defs_json, d.primary_pos, d.domain_notes_json);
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
    const confusions: { word: string; diff: string; meaningZh?: string }[] = [];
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
      } else if (rel.rel_type === 'colloc' && collocations.length < 6) {
        const tDefs = parsePosDefs(rel.target_defs_json, rel.target_pos);
        const zh = rel.meaning_zh ?? tDefs[0]?.zh ?? '';
        if (zh) collocations.push({ phrase: rel.target_text, zh });
      } else if ((rel.rel_type === 'syn' || rel.rel_type === 'ant') && confusions.length < 6) {
        const label = rel.rel_type === 'ant' ? '反义：' : '近义：';
        const tDefs = parsePosDefs(rel.target_defs_json, rel.target_pos);
        const meaningZh = rel.meaning_zh ?? tDefs[0]?.zh ?? '';
        if (meaningZh) {
          confusions.push({
            word: rel.target_text,
            diff: `${label}${meaningZh}`,
            meaningZh,
          });
        }
      }
    }

    for (const ov of overlays) {
      if (ov.kind === 'colloc' && ov.payload && typeof ov.payload === 'object') {
        const p = ov.payload as { phrase?: string; zh?: string };
        if (p.phrase && p.zh) collocations.push({ phrase: p.phrase, zh: p.zh });
      } else if (ov.kind === 'confusion' && ov.payload && typeof ov.payload === 'object') {
        const p = ov.payload as { word?: string; diff?: string; meaningZh?: string };
        if (p.word && (p.diff || p.meaningZh)) {
          confusions.unshift({
            word: p.word,
            diff: p.diff ?? p.meaningZh ?? '',
            meaningZh: p.meaningZh,
          });
        }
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

    const dualNotes = splitDualWordNotes(notesGroupedByGlobal.get(gid) ?? []);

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
      distractors:
        distractors.length >= 4
          ? distractors
          : await fillDynamicDistractors(wordsDb, userDb, gid, primaryPos, distractors),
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
      noteMd: dualNotes.userNote?.contentMd ?? '',
      userNoteMd: dualNotes.userNote?.contentMd ?? '',
      agentNotes: dualNotes.agentNotes,
      entryType: normalizeEntryType(r.entry_type, r.word),
      freqStars: normalizeFreqStars(r.freq_stars),
      enDefsSa: enDefsByWord.get(r.id) ?? [],
      isCustomWord: false,
      seedStabilityDays: 10,
    });
  }

  return result;
}

/**
 * Batch-hydrates custom `c:<sha256_12>` words from `user.db.custom_words`,
 * filling dynamic same-POS distractors so 4-choice Learn Stage 1 works seamlessly.
 */
export async function hydrateMobileCustomWords(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor,
  customIds: readonly string[],
): Promise<MobileWordCard[]> {
  const uniqueIds = Array.from(new Set(customIds.filter((id) => id.startsWith('c:'))));
  if (uniqueIds.length === 0) return [];

  const ph = uniqueIds.map(() => '?').join(',');
  const rows = await userDb.query<RawCustomWordRow>(
    `SELECT word_id, word, phonetic_us, phonetic_uk, syllable_display, pos_defs_json, updated_at
     FROM custom_words WHERE word_id IN (${ph}) AND deleted_at IS NULL;`,
    uniqueIds,
  );
  if (rows.length === 0) return [];

  const noteRows = await userDb.query<{
    id: string;
    word_id: string;
    content_md: string;
    origin: 'user' | 'ai' | 'agent';
    updated_at: number;
    conflict_of_id: string | null;
  }>(
    `SELECT id, word_id, content_md, origin, updated_at, conflict_of_id
     FROM user_notes WHERE word_id IN (${ph}) AND deleted_at IS NULL ORDER BY updated_at DESC;`,
    uniqueIds,
  );
  const notesByWord = new Map<string, WordNoteRecord[]>();
  for (const n of noteRows) {
    const list = notesByWord.get(n.word_id) ?? [];
    list.push({
      id: n.id,
      contentMd: n.content_md,
      origin: n.origin,
      updatedAt: n.updated_at,
      conflictOfId: n.conflict_of_id,
    });
    notesByWord.set(n.word_id, list);
  }

  const out: MobileWordCard[] = [];
  for (const cw of rows) {
    const defs = parsePosDefs(cw.pos_defs_json, 'n');
    const primaryPos = defs[0]?.pos ?? 'n.';
    const primaryZh = defs[0]?.zh ?? cw.word;
    const baseDistractors = [{ id: 'correct', pos: primaryPos, zh: primaryZh }];
    const distractors = await fillDynamicDistractors(
      wordsDb,
      userDb,
      cw.word_id,
      primaryPos,
      baseDistractors,
    );
    const dualNotes = splitDualWordNotes(notesByWord.get(cw.word_id) ?? []);

    out.push({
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
      distractors,
      exampleId: null,
      exampleEn: `Review ${cw.word} in your reading notes.`,
      exampleZh: primaryZh,
      etymology: { origin: '', morphemes: [], chain: '' },
      derivations: [],
      collocations: [],
      confusions: [],
      noteMd: dualNotes.userNote?.contentMd ?? '',
      userNoteMd: dualNotes.userNote?.contentMd ?? '',
      agentNotes: dualNotes.agentNotes,
      entryType: detectWordEntryType(cw.word),
      freqStars: null,
      enDefsSa: [],
      isCustomWord: true,
      seedStabilityDays: 6,
    });
  }
  return out;
}

/**
 * Hydrates any mix of `b:*` built-in and `c:*` custom IDs.
 */
export async function hydrateMobileWordsByIds(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor | null,
  wordIds: readonly string[],
  cardsById: Record<string, MoraFsrsCard>,
): Promise<MobileWordCard[]> {
  const builtinNums: number[] = [];
  const customIds: string[] = [];
  for (const wid of wordIds) {
    const n = parseBuiltinWordId(wid);
    if (n !== null) builtinNums.push(n);
    else if (wid.startsWith('c:')) customIds.push(wid);
  }
  const [builtinCards, customCards] = await Promise.all([
    wordsDb && builtinNums.length > 0
      ? hydrateMobileBuiltinWords(wordsDb, userDb, builtinNums, cardsById)
      : Promise.resolve([]),
    userDb && customIds.length > 0
      ? hydrateMobileCustomWords(wordsDb, userDb, customIds)
      : Promise.resolve([]),
  ]);
  const map = new Map<string, MobileWordCard>();
  for (const c of builtinCards) map.set(c.id, c);
  for (const c of customCards) map.set(c.id, c);
  return wordIds.map((id) => map.get(id)).filter((c): c is MobileWordCard => Boolean(c));
}

export interface MobileWordbookOption {
  id: string;
  name: string;
  learned: number;
  total: number;
  isCustom?: boolean;
  description?: string;
  source?: string;
  license?: string;
  year?: number;
  inclusionRule?: string;
  entryType?: WordEntryType;
  recommendedOrder?: WordOrder;
  recommendedSortOrder?: number;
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
    const caps = await detectWordsDbCapabilities(wordsDb);
    const metaCols = [
      caps.hasBookSource ? 'source' : null,
      caps.hasBookLicense ? 'license' : null,
      caps.hasBookYear ? 'year' : null,
      caps.hasBookInclusionRule ? 'inclusion_rule' : null,
      caps.hasBookEntryType ? 'entry_type' : null,
      caps.hasBookRecommendedOrder ? 'recommended_order' : null,
    ]
      .filter(Boolean)
      .join(', ');
    const orderClause = caps.hasBookRecommendedOrder
      ? 'ORDER BY recommended_order ASC, total_count DESC;'
      : 'ORDER BY total_count DESC;';

    const builtinBooks = await wordsDb.query<{
      id: string;
      name: string;
      total_count: number;
      description?: string | null;
      source?: string | null;
      license?: string | null;
      year?: number | null;
      inclusion_rule?: string | null;
      entry_type?: string | null;
      recommended_order?: number | string | null;
    }>(
      `SELECT id, name, total_count${metaCols ? `, ${metaCols}` : ''} FROM wordbooks ${orderClause}`,
    );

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
        isCustom: false,
        ...(b.source ? { source: b.source } : {}),
        ...(b.license ? { license: b.license } : {}),
        ...(typeof b.year === 'number' ? { year: b.year } : {}),
        ...(b.inclusion_rule ? { inclusionRule: b.inclusion_rule } : {}),
        ...(b.entry_type === 'phrase' || b.entry_type === 'word'
          ? { entryType: b.entry_type }
          : {}),
        ...(typeof b.recommended_order === 'number' && Number.isFinite(b.recommended_order)
          ? { recommendedSortOrder: b.recommended_order }
          : b.recommended_order === 'ord' ||
              b.recommended_order === 'freq' ||
              b.recommended_order === 'random'
            ? { recommendedOrder: b.recommended_order }
            : {}),
      });
    }
  }

  if (userDb) {
    const userBooks = await userDb.query<{
      id: string;
      name: string;
      description: string | null;
      total: number;
    }>(
      `SELECT w.id, w.name, w.description, COUNT(wi.word_id) AS total
       FROM wordbooks w
       LEFT JOIN wordbook_items wi ON wi.book_id = w.id AND wi.deleted_at IS NULL
       WHERE w.deleted_at IS NULL
       GROUP BY w.id, w.name, w.description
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
        isCustom: true,
        ...(ub.description ? { description: ub.description } : {}),
      });
    }
  }

  return books;
}

/**
 * Loads unlearned new-word candidates (strictly excluding already learned/mastered `fsrs_cards`,
 * fixing the 60-word permanent loop!) plus exact `requiredReviewIds` (fixing the 30-word truncation!).
 */
export async function loadInitialMobileWords(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor | null,
  cardsById: Record<string, MoraFsrsCard>,
  options: {
    bookId: string;
    newLimit?: number;
    wordOrder?: WordOrder;
    randomSeed?: number;
    requiredReviewIds?: readonly string[];
  },
): Promise<MobileWordCard[]> {
  const newLimit = options.newLimit ?? 60;
  const wordOrder = options.wordOrder ?? 'freq';
  const bookId = options.bookId;

  const learnedGlobalSet = new Set<string>();
  const learnedBuiltinSet = new Set<number>();
  for (const c of Object.values(cardsById)) {
    if (c.state !== 0 || c.reps > 0 || c.is_mastered === 1) {
      learnedGlobalSet.add(c.word_id);
      const n = parseBuiltinWordId(c.word_id);
      if (n !== null) learnedBuiltinSet.add(n);
    }
  }

  const wantedGlobalIds: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (id: string) => {
    if (!seen.has(id)) {
      seen.add(id);
      wantedGlobalIds.push(id);
    }
  };

  // 1) Exact hydration of ALL required due review cards (zero 30-word cap!)
  for (const rid of options.requiredReviewIds ?? []) {
    pushUnique(rid);
  }

  // 2) Pull unlearned words from active wordbook (builtin or custom), strictly excluding learned cards
  let foundCustomBook = false;
  if (userDb) {
    const ub = await userDb.queryOne<{ id: string }>(
      'SELECT id FROM wordbooks WHERE id = ? AND deleted_at IS NULL;',
      [bookId],
    );
    if (ub) {
      foundCustomBook = true;
      const items = await userDb.query<{ word_id: string }>(
        `SELECT word_id FROM wordbook_items
         WHERE book_id = ? AND deleted_at IS NULL
         ORDER BY ord ASC;`,
        [bookId],
      );
      let unlearned = items.map((r) => r.word_id).filter((id) => !learnedGlobalSet.has(id));
      if (wordOrder === 'random') {
        unlearned = seedShuffle(unlearned, options.randomSeed ?? Date.now());
      }
      for (const id of unlearned.slice(0, newLimit)) {
        pushUnique(id);
      }
    }
  }

  if (!foundCustomBook && wordsDb) {
    const isBuiltinBook = await wordsDb.queryOne<{ id: string }>(
      'SELECT id FROM wordbooks WHERE id = ?;',
      [bookId],
    );

    const orderBy =
      wordOrder === 'ord'
        ? 'wi.ord ASC, w.id ASC'
        : 'CASE WHEN w.frq_rank > 0 THEN w.frq_rank ELSE 999999 END ASC, wi.ord ASC, w.id ASC';

    if (isBuiltinBook) {
      const candidateRows = await wordsDb.query<{ word_id: number }>(
        `SELECT wi.word_id FROM wordbook_items wi
         INNER JOIN words w ON w.id = wi.word_id
         WHERE wi.book_id = ?
         ORDER BY ${orderBy};`,
        [bookId],
      );
      let unlearnedNums = candidateRows
        .map((r) => r.word_id)
        .filter((n) => !learnedBuiltinSet.has(n));
      if (wordOrder === 'random') {
        unlearnedNums = seedShuffle(unlearnedNums, options.randomSeed ?? Date.now());
      }
      for (const n of unlearnedNums.slice(0, newLimit)) {
        pushUnique(makeBuiltinWordId(n));
      }
    } else {
      const candidateRows = await wordsDb.query<{ id: number }>(
        `SELECT id FROM words
         ORDER BY CASE WHEN frq_rank > 0 THEN frq_rank ELSE 999999 END ASC, id ASC;`,
      );
      let unlearnedNums = candidateRows.map((r) => r.id).filter((n) => !learnedBuiltinSet.has(n));
      if (wordOrder === 'random') {
        unlearnedNums = seedShuffle(unlearnedNums, options.randomSeed ?? Date.now());
      }
      for (const n of unlearnedNums.slice(0, newLimit)) {
        pushUnique(makeBuiltinWordId(n));
      }
    }
  }

  if (wantedGlobalIds.length === 0) return [];
  return hydrateMobileWordsByIds(wordsDb, userDb, wantedGlobalIds, cardsById);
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
  const list = await hydrateMobileWordsByIds(wordsDb, userDb, [wordId], cardsById);
  return list[0] ?? null;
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

  await userDb.atomicBatch(stmts);
}

export async function persistMobileUserNote(
  userDb: DbExecutor,
  deviceId: DeviceId,
  hlcClock: HlcClock,
  seq: number,
  wordId: GlobalWordId,
  contentMd: string,
): Promise<void> {
  const nowMs = Date.now();
  const hlc = hlcClock.tick(nowMs);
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
  hlcClock: HlcClock,
  seq: number,
  articleId: string,
): Promise<void> {
  const nowMs = Date.now();
  const hlc = hlcClock.tick(nowMs);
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

export async function persistMobileImportedArticle(
  userDb: DbExecutor,
  deviceId: DeviceId,
  hlcClock: HlcClock,
  seq: number,
  input: {
    title: string;
    articleType: MobileArticleItem['articleType'];
    contentMd: string;
    targetWordIds: string[];
  },
): Promise<MobileArticleItem> {
  const nowMs = Date.now();
  const hlc = hlcClock.tick(nowMs);
  const parsed = parseHlc(hlc);
  const eventId = generateUuidV7(nowMs);
  const id = `art_${generateUuidV7(nowMs).slice(0, 16)}`;
  const targetsJson = JSON.stringify(input.targetWordIds);

  const payload = {
    id,
    title: input.title,
    article_type: input.articleType,
    content_md: input.contentMd,
    target_word_ids_json: targetsJson,
    is_read: 0 as const,
    origin: 'ai' as const,
    created_at: nowMs,
    updated_at: nowMs,
    deleted_at: null,
  };

  await userDb.atomicBatch([
    {
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'article.upserted', 'article', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
      params: [
        eventId,
        SYNC_PROTOCOL_VERSION,
        deviceId,
        seq,
        id,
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
      sql: `INSERT INTO agent_articles (
        id, title, article_type, content_md, target_word_ids_json,
        is_read, origin, batch_id, hlc, read_hlc, created_at, updated_at, deleted_at
      ) VALUES (?,?,?,?,?, 0, 'ai', NULL, ?, '', ?, ?, NULL);`,
      params: [id, input.title, input.articleType, input.contentMd, targetsJson, hlc, nowMs, nowMs],
    },
  ]);

  return {
    id,
    title: input.title,
    articleType: input.articleType,
    contentMd: input.contentMd,
    targetWordIds: input.targetWordIds,
    isRead: false,
    createdAt: nowMs,
  };
}

export async function revertMobileAuditOp(
  userDb: DbExecutor,
  deviceId: DeviceId,
  hlcClock: HlcClock,
  seq: number,
  opId: string,
): Promise<RevertAuditOperationResult> {
  return revertAuditOperation(userDb, { deviceId, clock: hlcClock, seq, opId });
}

// ==================== Global Search & Real Content Lists ====================

export interface MobileSearchResultItem {
  id: GlobalWordId;
  word: string;
  phonetic: string;
  meaningZh: string;
  entryType: WordEntryType;
  freqStars: FreqStars | null;
  isCustom: boolean;
}

export async function searchMobileWords(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor | null,
  rawQuery: string,
  limit = 40,
): Promise<MobileSearchResultItem[]> {
  const q = normalizeLemma(rawQuery);
  if (!q) return [];
  const prefix = `${q}%`;
  const contains = `%${q}%`;
  const results: MobileSearchResultItem[] = [];
  const seen = new Set<string>();

  if (wordsDb) {
    const caps = await detectWordsDbCapabilities(wordsDb);
    const extra = [
      caps.hasDomainNotesJson ? 'domain_notes_json' : null,
      caps.hasWordEntryType ? 'entry_type' : null,
      caps.hasFreqStars ? 'freq_stars' : null,
    ]
      .filter(Boolean)
      .join(', ');
    const rows = await wordsDb.query<{
      id: number;
      word: string;
      phonetic_us: string | null;
      primary_pos: string | null;
      pos_defs_json: string;
      domain_notes_json?: string | null;
      entry_type?: string | null;
      freq_stars?: number | null;
    }>(
      `SELECT id, word, phonetic_us, primary_pos, pos_defs_json${extra ? `, ${extra}` : ''}
       FROM words
       WHERE LOWER(word) LIKE ? OR pos_defs_json LIKE ?
       ORDER BY
         CASE WHEN LOWER(word) = ? THEN 0
              WHEN LOWER(word) LIKE ? THEN 1
              ELSE 2 END,
         CASE WHEN frq_rank > 0 THEN frq_rank ELSE 999999 END ASC
       LIMIT ?;`,
      [contains, contains, q, prefix, limit],
    );
    for (const r of rows) {
      const gid = makeBuiltinWordId(r.id);
      if (seen.has(gid)) continue;
      seen.add(gid);
      const defs = parsePosDefs(r.pos_defs_json, r.primary_pos, r.domain_notes_json);
      results.push({
        id: gid,
        word: r.word,
        phonetic: r.phonetic_us ? `/${r.phonetic_us.replace(/^\/|\/$/g, '')}/` : '',
        meaningZh: defs.map((d) => `${d.pos} ${d.zh}`).join('；') || r.word,
        entryType: normalizeEntryType(r.entry_type, r.word),
        freqStars: normalizeFreqStars(r.freq_stars),
        isCustom: false,
      });
    }
  }

  if (userDb) {
    const customRows = await userDb.query<RawCustomWordRow>(
      `SELECT word_id, word, phonetic_us, phonetic_uk, syllable_display, pos_defs_json, updated_at
       FROM custom_words
       WHERE deleted_at IS NULL AND (norm_lemma LIKE ? OR pos_defs_json LIKE ?)
       ORDER BY updated_at DESC
       LIMIT ?;`,
      [contains, contains, Math.max(10, limit)],
    );
    for (const cw of customRows) {
      if (seen.has(cw.word_id)) continue;
      seen.add(cw.word_id);
      const defs = parsePosDefs(cw.pos_defs_json, 'n');
      results.push({
        id: cw.word_id,
        word: cw.word,
        phonetic: cw.phonetic_us ? `/${cw.phonetic_us.replace(/^\/|\/$/g, '')}/` : '',
        meaningZh: defs.map((d) => `${d.pos} ${d.zh}`).join('；') || cw.word,
        entryType: detectWordEntryType(cw.word),
        freqStars: null,
        isCustom: true,
      });
    }
  }

  return results.slice(0, limit);
}

export type MobileContentListKind =
  'book' | 'learned' | 'starred' | 'mastered' | 'sentences' | 'notes';

export interface MobileContentListItem {
  key: string;
  wordId: GlobalWordId;
  title: string;
  subtitle: string;
  meta?: string;
  entryType?: WordEntryType;
  isStarred?: boolean;
  isMastered?: boolean;
  origin?: 'user' | 'ai' | 'agent';
}

export async function loadMobileContentList(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor | null,
  kind: MobileContentListKind,
  query: string,
  cardsById: Record<string, MoraFsrsCard>,
  activeBookId: string,
): Promise<MobileContentListItem[]> {
  const q = normalizeLemma(query);

  if (kind === 'notes') {
    if (!userDb) return [];
    const rows = await userDb.query<{
      id: string;
      word_id: GlobalWordId;
      content_md: string;
      origin: 'user' | 'ai' | 'agent';
      updated_at: number;
    }>(
      `SELECT id, word_id, content_md, origin, updated_at
       FROM user_notes WHERE deleted_at IS NULL
       ORDER BY updated_at DESC LIMIT 120;`,
    );
    const hydrated = await hydrateMobileWordsByIds(
      wordsDb,
      userDb,
      Array.from(new Set(rows.map((r) => r.word_id))),
      cardsById,
    );
    const wMap = new Map(hydrated.map((w) => [w.id, w]));
    return rows
      .map((r) => ({
        key: r.id,
        wordId: r.word_id,
        title: wMap.get(r.word_id)?.word ?? r.word_id,
        subtitle: r.content_md,
        meta: r.origin === 'user' ? '我的笔记' : 'AI 助记',
        origin: r.origin,
      }))
      .filter(
        (item) =>
          !q || item.title.toLowerCase().includes(q) || item.subtitle.toLowerCase().includes(q),
      );
  }

  if (kind === 'sentences') {
    const sampleIds = Object.values(cardsById)
      .slice(0, 60)
      .map((c) => c.word_id);
    const targetIds = sampleIds.length > 0 ? sampleIds : [];
    let cards: MobileWordCard[] = [];
    if (targetIds.length > 0) {
      cards = await hydrateMobileWordsByIds(wordsDb, userDb, targetIds, cardsById);
    } else if (wordsDb) {
      cards = await loadInitialMobileWords(wordsDb, userDb, cardsById, {
        bookId: activeBookId,
        newLimit: 40,
        wordOrder: 'freq',
      });
    }
    const items: MobileContentListItem[] = [];
    for (const w of cards) {
      for (const ex of w.examples && w.examples.length > 0
        ? w.examples
        : [{ id: w.exampleId, en: w.exampleEn, zh: w.exampleZh }]) {
        if (!ex.en) continue;
        if (
          q &&
          !ex.en.toLowerCase().includes(q) &&
          !ex.zh.toLowerCase().includes(q) &&
          !w.word.toLowerCase().includes(q)
        ) {
          continue;
        }
        items.push({
          key: `${w.id}-${ex.id ?? ex.en.slice(0, 12)}`,
          wordId: w.id,
          title: ex.en,
          subtitle: ex.zh,
          meta: w.word,
        });
      }
    }
    return items.slice(0, 120);
  }

  let ids: GlobalWordId[] = [];
  if (kind === 'learned') {
    ids = Object.values(cardsById)
      .filter((c) => c.state !== 0 || c.reps > 0 || c.is_mastered === 1)
      .sort((a, b) => b.updated_at - a.updated_at)
      .slice(0, 150)
      .map((c) => c.word_id);
  } else if (kind === 'starred') {
    ids = Object.values(cardsById)
      .filter((c) => c.is_starred === 1)
      .sort((a, b) => b.updated_at - a.updated_at)
      .slice(0, 150)
      .map((c) => c.word_id);
  } else if (kind === 'mastered') {
    ids = Object.values(cardsById)
      .filter((c) => c.is_mastered === 1)
      .sort((a, b) => b.updated_at - a.updated_at)
      .slice(0, 150)
      .map((c) => c.word_id);
  } else {
    // 'book'
    if (userDb) {
      const ub = await userDb.queryOne<{ id: string }>(
        'SELECT id FROM wordbooks WHERE id = ? AND deleted_at IS NULL;',
        [activeBookId],
      );
      if (ub) {
        const rows = await userDb.query<{ word_id: GlobalWordId }>(
          'SELECT word_id FROM wordbook_items WHERE book_id = ? AND deleted_at IS NULL ORDER BY ord ASC LIMIT 150;',
          [activeBookId],
        );
        ids = rows.map((r) => r.word_id);
      }
    }
    if (ids.length === 0 && wordsDb) {
      const rows = await wordsDb.query<{ word_id: number }>(
        `SELECT wi.word_id FROM wordbook_items wi
         INNER JOIN words w ON w.id = wi.word_id
         WHERE wi.book_id = ?
         ORDER BY CASE WHEN w.frq_rank > 0 THEN w.frq_rank ELSE 999999 END ASC, wi.ord ASC
         LIMIT 150;`,
        [activeBookId],
      );
      ids = rows.map((r) => makeBuiltinWordId(r.word_id));
    }
  }

  if (ids.length === 0) return [];
  const hydrated = await hydrateMobileWordsByIds(wordsDb, userDb, ids, cardsById);
  return hydrated
    .map((w) => {
      const card = cardsById[w.id];
      return {
        key: w.id,
        wordId: w.id,
        title: w.word,
        subtitle: w.defs[0]?.zh ?? '',
        meta: w.primaryPos,
        entryType: w.entryType,
        isStarred: card?.is_starred === 1,
        isMastered: card?.is_mastered === 1,
      };
    })
    .filter(
      (item) =>
        !q || item.title.toLowerCase().includes(q) || item.subtitle.toLowerCase().includes(q),
    );
}

// ==================== Custom Wordbooks & Word List Import ====================

export async function buildKnownWordLookupMap(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor | null,
): Promise<Map<string, KnownWordLookupEntry>> {
  const map = new Map<string, KnownWordLookupEntry>();
  if (wordsDb) {
    const rows = await wordsDb.query<{ id: number; word: string }>('SELECT id, word FROM words;');
    for (const r of rows) {
      const norm = normalizeLemma(r.word);
      if (norm && !map.has(norm)) {
        map.set(norm, { wordId: makeBuiltinWordId(r.id), word: r.word, numericId: r.id });
      }
    }
  }
  if (userDb) {
    const customRows = await userDb.query<{
      word_id: GlobalWordId;
      word: string;
      norm_lemma: string;
    }>('SELECT word_id, word, norm_lemma FROM custom_words WHERE deleted_at IS NULL;');
    for (const cw of customRows) {
      if (cw.norm_lemma && !map.has(cw.norm_lemma)) {
        map.set(cw.norm_lemma, { wordId: cw.word_id, word: cw.word, numericId: null });
      }
    }
  }
  return map;
}

export async function createCustomWordbook(
  userDb: DbExecutor,
  deviceId: DeviceId,
  hlcClock: HlcClock,
  seqStart: number,
  name: string,
  description = '',
): Promise<{ bookId: string; seq: number }> {
  const nowMs = Date.now();
  const seq = seqStart + 1;
  const hlc = hlcClock.tick(nowMs);
  const parsed = parseHlc(hlc);
  const bookId = `wb_${generateUuidV7(nowMs).slice(0, 12)}`;
  const eventId = generateUuidV7(nowMs);
  const payload = {
    id: bookId,
    name: name.trim(),
    category: 'custom',
    description: description.trim() || null,
    source_type: 'custom' as const,
    created_at: nowMs,
    updated_at: nowMs,
    deleted_at: null,
  };

  await userDb.atomicBatch([
    {
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'wordbook.upserted', 'wordbook', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
      params: [
        eventId,
        SYNC_PROTOCOL_VERSION,
        deviceId,
        seq,
        bookId,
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
      sql: `INSERT INTO wordbooks (
        id, name, category, description, source_type, hlc, created_at, updated_at, deleted_at
      ) VALUES (?, ?, 'custom', ?, 'custom', ?, ?, ?, NULL);`,
      params: [bookId, name.trim(), description.trim() || null, hlc, nowMs, nowMs],
    },
  ]);

  return { bookId, seq };
}

export async function renameCustomWordbook(
  userDb: DbExecutor,
  deviceId: DeviceId,
  hlcClock: HlcClock,
  seqStart: number,
  bookId: string,
  newName: string,
): Promise<number> {
  const nowMs = Date.now();
  const seq = seqStart + 1;
  const hlc = hlcClock.tick(nowMs);
  const parsed = parseHlc(hlc);
  const eventId = generateUuidV7(nowMs);
  const existing = await userDb.queryOne<{ description: string | null; created_at: number | null }>(
    'SELECT description, created_at FROM wordbooks WHERE id = ?;',
    [bookId],
  );
  const payload = {
    id: bookId,
    name: newName.trim(),
    category: 'custom',
    description: existing?.description ?? null,
    source_type: 'custom' as const,
    created_at: existing?.created_at ?? nowMs,
    updated_at: nowMs,
    deleted_at: null,
  };

  await userDb.atomicBatch([
    {
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'wordbook.upserted', 'wordbook', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
      params: [
        eventId,
        SYNC_PROTOCOL_VERSION,
        deviceId,
        seq,
        bookId,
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
      sql: 'UPDATE wordbooks SET name = ?, hlc = ?, updated_at = ? WHERE id = ?;',
      params: [newName.trim(), hlc, nowMs, bookId],
    },
  ]);

  return seq;
}

export async function deleteCustomWordbook(
  userDb: DbExecutor,
  deviceId: DeviceId,
  hlcClock: HlcClock,
  seqStart: number,
  bookId: string,
): Promise<number> {
  const nowMs = Date.now();
  const seq = seqStart + 1;
  const hlc = hlcClock.tick(nowMs);
  const parsed = parseHlc(hlc);
  const eventId = generateUuidV7(nowMs);
  const payload = { id: bookId, deleted_at: nowMs };

  await userDb.atomicBatch([
    {
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'wordbook.deleted', 'wordbook', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
      params: [
        eventId,
        SYNC_PROTOCOL_VERSION,
        deviceId,
        seq,
        bookId,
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
      sql: 'UPDATE wordbooks SET hlc = ?, updated_at = ?, deleted_at = ? WHERE id = ?;',
      params: [hlc, nowMs, nowMs, bookId],
    },
  ]);

  return seq;
}

export async function addWordToCustomWordbook(
  userDb: DbExecutor,
  deviceId: DeviceId,
  hlcClock: HlcClock,
  seqStart: number,
  bookId: string,
  wordId: GlobalWordId,
): Promise<number> {
  const nowMs = Date.now();
  const maxRow = await userDb.queryOne<{ max_ord: number | null }>(
    'SELECT MAX(ord) AS max_ord FROM wordbook_items WHERE book_id = ?;',
    [bookId],
  );
  const ord = Number(maxRow?.max_ord ?? 0) + 1;
  const seq = seqStart + 1;
  const hlc = hlcClock.tick(nowMs);
  const parsed = parseHlc(hlc);
  const eventId = generateUuidV7(nowMs);
  const payload = {
    book_id: bookId,
    word_id: wordId,
    ord,
    added_at: nowMs,
    updated_at: nowMs,
    deleted_at: null,
  };

  await userDb.atomicBatch([
    {
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'wordbook.item_added', 'wordbook', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
      params: [
        eventId,
        SYNC_PROTOCOL_VERSION,
        deviceId,
        seq,
        bookId,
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
      sql: `INSERT INTO wordbook_items (book_id, word_id, ord, added_at, hlc, updated_at, deleted_at)
            VALUES (?, ?, ?, ?, ?, ?, NULL)
            ON CONFLICT(book_id, word_id) DO UPDATE SET
              ord = excluded.ord, hlc = excluded.hlc, updated_at = excluded.updated_at, deleted_at = NULL;`,
      params: [bookId, wordId, ord, nowMs, hlc, nowMs],
    },
  ]);

  return seq;
}

export async function importParsedWordListToBook(
  userDb: DbExecutor,
  deviceId: DeviceId,
  hlcClock: HlcClock,
  seqStart: number,
  bookId: string,
  parsed: WordListParseResult,
): Promise<{ seq: number; addedCount: number; createdCustomCount: number }> {
  const nowMs = Date.now();
  let seq = seqStart;
  const maxRow = await userDb.queryOne<{ max_ord: number | null }>(
    'SELECT MAX(ord) AS max_ord FROM wordbook_items WHERE book_id = ?;',
    [bookId],
  );
  let ord = Number(maxRow?.max_ord ?? 0);
  const stmts: SqlStatement[] = [];
  let createdCustomCount = 0;

  for (const item of parsed.customToCreate) {
    if (!item.existingCustom) {
      seq += 1;
      const hlc = hlcClock.tick(nowMs);
      const parsedHlc = parseHlc(hlc);
      const evId = generateUuidV7(nowMs);
      const wordId: CustomWordId = item.wordId || makeCustomWordId(item.word);
      const defsJson = JSON.stringify([
        { pos: 'n.', zh: item.meaning?.trim() || item.word, is_key: true },
      ]);
      const cwPayload = {
        word_id: wordId,
        word: item.word,
        norm_lemma: item.normLemma,
        phonetic_us: item.phonetic ?? null,
        phonetic_uk: null,
        syllable_display: item.word,
        pos_defs_json: defsJson,
        source_ref: 'user_import',
        origin: 'user' as const,
        license_tag: 'user-private',
        updated_at: nowMs,
        deleted_at: null,
      };
      stmts.push(
        {
          sql: `INSERT INTO sync_events (
            event_id, v, device_id, seq, type, entity_type, entity_id,
            hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
          ) VALUES (?,?,?,?, 'custom_word.upserted', 'custom_word', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
          params: [
            evId,
            SYNC_PROTOCOL_VERSION,
            deviceId,
            seq,
            wordId,
            hlc,
            parsedHlc.ts,
            parsedHlc.counter,
            nowMs,
            JSON.stringify(cwPayload),
            nowMs,
            nowMs,
          ],
        },
        {
          sql: `INSERT INTO custom_words (
            word_id, word, norm_lemma, phonetic_us, phonetic_uk, syllable_display,
            pos_defs_json, source_ref, origin, license_tag, hlc, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL)
          ON CONFLICT(word_id) DO UPDATE SET
            pos_defs_json = excluded.pos_defs_json, hlc = excluded.hlc,
            updated_at = excluded.updated_at, deleted_at = NULL;`,
          params: [
            wordId,
            item.word,
            item.normLemma,
            item.phonetic ?? null,
            null,
            item.word,
            defsJson,
            'user_import',
            'user',
            'user-private',
            hlc,
            nowMs,
          ],
        },
      );
      createdCustomCount += 1;
    }
  }

  const allIds: GlobalWordId[] = [
    ...parsed.matchedBuiltin.map((m) => m.wordId),
    ...parsed.customToCreate.map((c) => c.wordId),
  ];

  for (const wid of allIds) {
    if (!isBuiltinWordId(wid) && !wid.startsWith('c:')) continue;
    ord += 1;
    seq += 1;
    const hlc = hlcClock.tick(nowMs);
    const parsedHlc = parseHlc(hlc);
    const evId = generateUuidV7(nowMs);
    const payload = {
      book_id: bookId,
      word_id: wid,
      ord,
      added_at: nowMs,
      updated_at: nowMs,
      deleted_at: null,
    };
    stmts.push(
      {
        sql: `INSERT INTO sync_events (
          event_id, v, device_id, seq, type, entity_type, entity_id,
          hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
        ) VALUES (?,?,?,?, 'wordbook.item_added', 'wordbook', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
        params: [
          evId,
          SYNC_PROTOCOL_VERSION,
          deviceId,
          seq,
          bookId,
          hlc,
          parsedHlc.ts,
          parsedHlc.counter,
          nowMs,
          JSON.stringify(payload),
          nowMs,
          nowMs,
        ],
      },
      {
        sql: `INSERT INTO wordbook_items (book_id, word_id, ord, added_at, hlc, updated_at, deleted_at)
              VALUES (?, ?, ?, ?, ?, ?, NULL)
              ON CONFLICT(book_id, word_id) DO UPDATE SET
                ord = excluded.ord, hlc = excluded.hlc, updated_at = excluded.updated_at, deleted_at = NULL;`,
        params: [bookId, wid, ord, nowMs, hlc, nowMs],
      },
    );
  }

  if (stmts.length > 0) {
    await userDb.atomicBatch(stmts);
  }

  return { seq, addedCount: allIds.length, createdCustomCount };
}

export async function exportWordListEntriesForPdf(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor | null,
  sourceBookId: string,
  cardsById: Record<string, MoraFsrsCard>,
  limit = 300,
): Promise<{
  title: string;
  entries: Array<{
    word: string;
    phonetic?: string;
    meaning: string;
    exampleEn?: string;
    exampleZh?: string;
    entryType?: WordEntryType;
    freqStars?: FreqStars;
    pos?: string;
    note?: string;
  }>;
}> {
  let title = '在学词单';
  let wordIds: GlobalWordId[] = [];

  if (sourceBookId === '__starred__') {
    title = '生词本';
    wordIds = Object.values(cardsById)
      .filter((c) => c.is_starred === 1)
      .slice(0, limit)
      .map((c) => c.word_id);
  } else if (sourceBookId === '__learned__') {
    title = '已学词表';
    wordIds = Object.values(cardsById)
      .filter((c) => c.state !== 0 || c.reps > 0 || c.is_mastered === 1)
      .slice(0, limit)
      .map((c) => c.word_id);
  } else {
    if (userDb) {
      const ub = await userDb.queryOne<{ name: string }>(
        'SELECT name FROM wordbooks WHERE id = ? AND deleted_at IS NULL;',
        [sourceBookId],
      );
      if (ub) {
        title = ub.name;
        const rows = await userDb.query<{ word_id: GlobalWordId }>(
          'SELECT word_id FROM wordbook_items WHERE book_id = ? AND deleted_at IS NULL ORDER BY ord ASC LIMIT ?;',
          [sourceBookId, limit],
        );
        wordIds = rows.map((r) => r.word_id);
      }
    }
    if (wordIds.length === 0 && wordsDb) {
      const bb = await wordsDb.queryOne<{ name: string }>(
        'SELECT name FROM wordbooks WHERE id = ?;',
        [sourceBookId],
      );
      if (bb) title = bb.name;
      const rows = await wordsDb.query<{ word_id: number }>(
        'SELECT word_id FROM wordbook_items WHERE book_id = ? ORDER BY ord ASC LIMIT ?;',
        [sourceBookId, limit],
      );
      wordIds = rows.map((r) => makeBuiltinWordId(r.word_id));
    }
  }

  if (wordIds.length === 0) return { title, entries: [] };
  const cards = await hydrateMobileWordsByIds(wordsDb, userDb, wordIds, cardsById);
  return {
    title,
    entries: cards.map((w) => ({
      word: w.word,
      ...(w.phoneticUs ? { phonetic: w.phoneticUs } : {}),
      meaning: w.defs.map((d) => `${d.pos} ${d.zh}`).join('；'),
      ...(w.exampleEn ? { exampleEn: w.exampleEn } : {}),
      ...(w.exampleZh ? { exampleZh: w.exampleZh } : {}),
      ...(w.entryType ? { entryType: w.entryType } : {}),
      ...(w.freqStars ? { freqStars: w.freqStars } : {}),
      pos: w.primaryPos,
      ...(w.userNoteMd ? { note: w.userNoteMd } : {}),
    })),
  };
}
