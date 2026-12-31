import { type DbExecutor, initializeUserDb, type SqlStatement } from '@mora/core/db';
import {
  type DeviceId,
  detectWordEntryType,
  type FreqStars,
  type GlobalWordId,
  type KnownWordLookupEntry,
  makeBuiltinWordId,
  makeCustomWordId,
  normalizeLemma,
  parseBuiltinWordId,
  parseCustomWordId,
  resolveWordMeaningFallback,
  sha256Hex,
  splitDualWordNotes,
  type WordEnDef,
  type WordNoteRecord,
} from '@mora/core/domain';
import {
  DAY_MS,
  FSRS_MODEL_VERSION,
  MORA_FSRS6_DEFAULT_WEIGHTS,
  type MoraFsrsCard,
  type ReviewLogRecord,
  type ReviewRating,
  type WordOrder,
} from '@mora/core/fsrs';
import {
  generateUuidV7,
  type HlcClock,
  type MoraUserSettings,
  parseHlc,
  type ReducedSettingEntry,
  resolveTypedUserSettings,
  revertAuditOperation,
  SYNC_PROTOCOL_VERSION,
  type SyncEventEnvelope,
} from '@mora/core/sync';
import type {
  AgentNoteItem,
  PreviewWordCard,
  RelatedWordItem,
  WordBookOption,
  WordEnDefItem,
} from '../data/sampleWords.ts';
import { setDesktopAudioWordsDb } from './audioPlayer.ts';
import {
  isTauriRuntime,
  type TauriAudioPackInfo,
  type TauriDataDirInfo,
  type TauriDbInfo,
  tauriDbInfo,
  tauriGetDataDirInfo,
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
  dataDirInfo: TauriDataDirInfo;
  userDb: DbExecutor;
  wordsDb: DbExecutor | null;
  deviceId: DeviceId;
  audioPacks: TauriAudioPackInfo[];
}

export interface DesktopUserSnapshot {
  cardsById: Record<string, MoraFsrsCard>;
  reviewLogs: ReviewLogRecord[];
  notesById: Record<string, string>;
  agentNotesById: Record<string, AgentNoteItem[]>;
  articles: DesktopArticleItem[];
  auditLogs: DesktopAuditLogItem[];
  settingsMap: Record<string, unknown>;
  typedSettings: MoraUserSettings;
  hlcSeq: number;
  maxHlc: string | null;
  dataVersion: number;
}

interface WordsDbSchemaCaps {
  hasDomainNotesJson: boolean;
  hasEntryType: boolean;
  hasFreqStars: boolean;
  hasWordbookMeta: boolean;
  hasEnDefsSa: boolean;
  hasDiscriminations: boolean;
}

let cachedWordsCaps: { db: DbExecutor | null; caps: WordsDbSchemaCaps } = {
  db: null,
  caps: {
    hasDomainNotesJson: false,
    hasEntryType: false,
    hasFreqStars: false,
    hasWordbookMeta: false,
    hasEnDefsSa: false,
    hasDiscriminations: false,
  },
};

export async function probeWordsDbSchema(wordsDb: DbExecutor): Promise<WordsDbSchemaCaps> {
  if (cachedWordsCaps.db === wordsDb) return cachedWordsCaps.caps;
  const caps: WordsDbSchemaCaps = {
    hasDomainNotesJson: false,
    hasEntryType: false,
    hasFreqStars: false,
    hasWordbookMeta: false,
    hasEnDefsSa: false,
    hasDiscriminations: false,
  };
  try {
    const wordCols = await wordsDb.query<{ name: string }>(`PRAGMA table_info(words);`);
    const wNames = new Set(wordCols.map((c) => c.name));
    caps.hasDomainNotesJson = wNames.has('domain_notes_json');
    caps.hasEntryType = wNames.has('entry_type');
    caps.hasFreqStars = wNames.has('freq_stars');

    const wbCols = await wordsDb.query<{ name: string }>(`PRAGMA table_info(wordbooks);`);
    const wbNames = new Set(wbCols.map((c) => c.name));
    caps.hasWordbookMeta = wbNames.has('source') && wbNames.has('license');

    const tables = await wordsDb.query<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('word_en_defs_sa', 'word_discriminations');`,
    );
    const tNames = new Set(tables.map((t) => t.name));
    caps.hasEnDefsSa = tNames.has('word_en_defs_sa');
    caps.hasDiscriminations = tNames.has('word_discriminations');
  } catch {
    // keep conservative defaults for older or partial words.db
  }
  cachedWordsCaps = { db: wordsDb, caps };
  return caps;
}

export function resetWordsDbSchemaCache(): void {
  cachedWordsCaps = {
    db: null,
    caps: {
      hasDomainNotesJson: false,
      hasEntryType: false,
      hasFreqStars: false,
      hasWordbookMeta: false,
      hasEnDefsSa: false,
      hasDiscriminations: false,
    },
  };
}

interface RawWordRow {
  id: number;
  word: string;
  phonetic_us: string | null;
  phonetic_uk: string | null;
  syllable_display: string;
  primary_pos: string | null;
  pos_defs_json: string;
  domain_notes_json?: string | null;
  entry_type?: string | null;
  freq_stars?: number | null;
  family_root_id: string | null;
  etym_spread_key: string | null;
}

interface RawCustomWordRow {
  word_id: string;
  word: string;
  norm_lemma: string;
  phonetic_us: string | null;
  phonetic_uk: string | null;
  syllable_display: string | null;
  pos_defs_json: string;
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
  domain_notes_json?: string | null;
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

interface RawEnDefRow {
  word_id: number;
  pos: string | null;
  def_en: string;
  register: string | null;
  source: string;
  license: string;
}

interface RawDiscrimRow {
  word_id: number;
  head_words: string;
  content_zh: string;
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

function toFreqStars(raw: number | null | undefined): FreqStars | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const rounded = Math.round(raw);
  if (rounded < 1 || rounded > 5) return null;
  return rounded as FreqStars;
}

/**
 * Opens Tauri SQLite connections (`user.db` + optional read-only `words.db`),
 * applies v1 DDL, and resolves data directory status without fabricating sample data.
 */
export async function bootstrapDesktopDatabases(): Promise<DesktopRuntimeHandles | null> {
  if (!isTauriRuntime()) return null;

  resetWordsDbSchemaCache();
  const dataDirInfo = await tauriGetDataDirInfo();
  const info = await tauriDbInfo();
  const userDb = new TauriDbExecutor('user');
  const wordsDb = info.wordsAvailable ? new TauriDbExecutor('words') : null;

  if (dataDirInfo.needsSetup) {
    setDesktopAudioWordsDb(null);
    return {
      info,
      dataDirInfo,
      userDb,
      wordsDb: null,
      deviceId: generateDesktopDeviceId(),
      audioPacks: [],
    };
  }

  await initializeUserDb(userDb);
  setDesktopAudioWordsDb(wordsDb);
  if (wordsDb) {
    await probeWordsDbSchema(wordsDb);
  }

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
     VALUES (?, 'desktop_win', 'Mora Windows Desktop', '0.1.0-alpha.3', ?, 1, 'active')
     ON CONFLICT(device_id) DO UPDATE SET app_version = excluded.app_version, is_self = 1, status = 'active';`,
    [deviceId, Date.now()],
  );

  const audioPacks = await tauriListAudioPacks().catch(() => []);

  return {
    info,
    dataDirInfo,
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
    const caps = await probeWordsDbSchema(wordsDb);
    const metaSelect = caps.hasWordbookMeta
      ? ', source, license, year, inclusion_rule, entry_type, recommended_order'
      : '';
    const orderSql = caps.hasWordbookMeta
      ? 'ORDER BY COALESCE(recommended_order, 100) ASC, total_count DESC'
      : 'ORDER BY total_count DESC';
    const builtinBooks = await wordsDb.query<{
      id: string;
      name: string;
      total_count: number;
      source?: string | null;
      license?: string | null;
      year?: number | null;
      inclusion_rule?: string | null;
      entry_type?: string | null;
      recommended_order?: number | null;
    }>(`SELECT id, name, total_count${metaSelect} FROM wordbooks ${orderSql};`);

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
        source: b.source ?? undefined,
        license: b.license ?? undefined,
        year: b.year ?? undefined,
        inclusionRule: b.inclusion_rule ?? undefined,
        entryType: b.entry_type === 'phrase' ? 'phrase' : 'word',
        sourceType: 'builtin',
        recommendedOrder: b.recommended_order ?? 100,
      });
    }
  }

  const userBooks = await userDb.query<{
    id: string;
    name: string;
    description: string | null;
    source_type: 'builtin' | 'custom' | 'agent';
    total: number;
  }>(
    `SELECT w.id, w.name, w.description, w.source_type, COUNT(wi.word_id) AS total
     FROM wordbooks w
     LEFT JOIN wordbook_items wi ON wi.book_id = w.id AND wi.deleted_at IS NULL
     WHERE w.deleted_at IS NULL
     GROUP BY w.id, w.name, w.description, w.source_type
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
      description: ub.description ?? undefined,
      source: ub.source_type === 'agent' ? 'AI 助手自建词本' : '我的自建词本',
      license: '用户私有',
      sourceType: ub.source_type,
      entryType: 'word',
    });
  }

  return books;
}

function parsePosDefs(
  rawJson: string | null | undefined,
  fallbackPos: string | null,
  domainNotesJson?: string | null,
  wordFallback?: string,
): { pos: string; zh: string; isKey?: boolean }[] {
  const out: { pos: string; zh: string; isKey?: boolean }[] = [];
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as Array<{
        pos?: string;
        zh?: string;
        meaning_zh?: string;
        def?: string;
        meaning?: string;
        is_key?: boolean;
      }>;
      if (Array.isArray(parsed)) {
        for (const d of parsed) {
          const rawPos = (d.pos ?? fallbackPos ?? 'n').trim();
          const pos = rawPos ? (rawPos.endsWith('.') ? rawPos : `${rawPos}.`) : 'n.';
          const zh = (d.zh ?? d.meaning_zh ?? d.def ?? d.meaning ?? '').trim();
          if (zh.length > 0) {
            out.push({ pos, zh, isKey: Boolean(d.is_key) });
          }
        }
      }
    } catch {
      // fall through to domain_notes_json fallback
    }
  }
  if (out.length > 0) return out;

  const fallbackZh = resolveWordMeaningFallback(rawJson, domainNotesJson, '');
  if (fallbackZh) {
    const rawPos = (fallbackPos ?? 'n').trim();
    const pos = rawPos ? (rawPos.endsWith('.') ? rawPos : `${rawPos}.`) : 'n.';
    return [{ pos, zh: fallbackZh, isKey: true }];
  }

  if (wordFallback) {
    const rawPos = (fallbackPos ?? '').trim();
    return [
      { pos: rawPos ? (rawPos.endsWith('.') ? rawPos : `${rawPos}.`) : '', zh: wordFallback },
    ];
  }
  return [];
}

function buildDualNotesMap(
  noteRows: ReadonlyArray<{
    id: string;
    word_id: string;
    content_md: string;
    origin: string;
    updated_at: number;
    conflict_of_id?: string | null;
  }>,
): {
  notesById: Record<string, string>;
  agentNotesById: Record<string, AgentNoteItem[]>;
} {
  const grouped = new Map<string, WordNoteRecord[]>();
  for (const row of noteRows) {
    const list = grouped.get(row.word_id) ?? [];
    list.push({
      id: row.id,
      contentMd: row.content_md,
      origin: row.origin === 'agent' ? 'agent' : row.origin === 'ai' ? 'ai' : 'user',
      updatedAt: row.updated_at,
      conflictOfId: row.conflict_of_id ?? null,
    });
    grouped.set(row.word_id, list);
  }

  const notesById: Record<string, string> = {};
  const agentNotesById: Record<string, AgentNoteItem[]> = {};
  for (const [wid, recs] of grouped.entries()) {
    const split = splitDualWordNotes(recs);
    notesById[wid] = split.userNote?.contentMd ?? '';
    if (split.agentNotes.length > 0) {
      agentNotesById[wid] = split.agentNotes.map((n) => ({
        id: n.id,
        contentMd: n.contentMd,
        origin: n.origin === 'ai' ? 'ai' : 'agent',
        updatedAt: n.updatedAt,
      }));
    }
  }
  return { notesById, agentNotesById };
}

/**
 * Dynamically pads missing distractors for `c:*` custom words (or sparse rows)
 * using same-POS candidates from `words.db` or the already-hydrated pool so Stage 1
 * always renders 4 fair options.
 */
async function fillDynamicDistractors(
  wordsDb: DbExecutor | null,
  targetWord: string,
  primaryPos: string,
  primaryZh: string,
  existing: Array<{ id: string; pos: string; zh: string }>,
): Promise<Array<{ id: string; pos: string; zh: string }>> {
  const out = [...existing];
  const seenZh = new Set(out.map((d) => d.zh.trim().toLowerCase()));
  if (out.length >= 4) return out.slice(0, 4);

  if (wordsDb) {
    const caps = await probeWordsDbSchema(wordsDb);
    const domainCol = caps.hasDomainNotesJson ? ', domain_notes_json' : '';
    const cleanPos = primaryPos.replace(/\.$/, '').trim();
    const candidates = await wordsDb.query<{
      id: number;
      word: string;
      primary_pos: string | null;
      pos_defs_json: string;
      domain_notes_json?: string | null;
    }>(
      `SELECT id, word, primary_pos, pos_defs_json${domainCol}
       FROM words
       WHERE lower(word) != lower(?)
       ORDER BY CASE WHEN primary_pos = ? THEN 0 ELSE 1 END, RANDOM()
       LIMIT 18;`,
      [targetWord, cleanPos],
    );

    for (const c of candidates) {
      if (out.length >= 4) break;
      const cDefs = parsePosDefs(c.pos_defs_json, c.primary_pos, c.domain_notes_json, c.word);
      const zh = cDefs[0]?.zh ?? '';
      const key = zh.trim().toLowerCase();
      if (!zh || key === primaryZh.trim().toLowerCase() || seenZh.has(key)) continue;
      seenZh.add(key);
      out.push({
        id: `d_${c.id}`,
        pos: cDefs[0]?.pos ?? primaryPos,
        zh,
      });
    }
  }

  return out;
}

/**
 * Hydrates a batch of built-in numeric word IDs from `words.db` (v1 or v2 additive schema)
 * merged with `user.db` dual notes and Agent overlays.
 */
export async function hydrateBuiltinWords(
  wordsDb: DbExecutor,
  userDb: DbExecutor,
  numericIds: readonly number[],
  cardsById: Record<string, MoraFsrsCard>,
): Promise<PreviewWordCard[]> {
  const uniqueIds = Array.from(new Set(numericIds.filter((n) => Number.isInteger(n) && n > 0)));
  if (uniqueIds.length === 0) return [];

  const caps = await probeWordsDbSchema(wordsDb);
  const ph = uniqueIds.map(() => '?').join(',');
  const extraWordCols = [
    caps.hasDomainNotesJson ? 'domain_notes_json' : '',
    caps.hasEntryType ? 'entry_type' : '',
    caps.hasFreqStars ? 'freq_stars' : '',
  ]
    .filter(Boolean)
    .join(', ');

  const wordRows = await wordsDb.query<RawWordRow>(
    `SELECT id, word, phonetic_us, phonetic_uk, syllable_display, primary_pos,
            pos_defs_json, family_root_id, etym_spread_key${extraWordCols ? `, ${extraWordCols}` : ''}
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

  const distDomainCol = caps.hasDomainNotesJson ? ', w.domain_notes_json' : '';
  const distractorRows = await wordsDb.query<RawDistractorRow>(
    `SELECT d.word_id, d.distractor_word_id, w.word, w.primary_pos, w.pos_defs_json${distDomainCol}, d.rank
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
        .query<RawEnDefRow>(
          `SELECT word_id, pos, def_en, register, source, license
           FROM word_en_defs_sa WHERE word_id IN (${ph})
           ORDER BY ord ASC, id ASC;`,
          uniqueIds,
        )
        .catch(() => [])
    : [];

  const discrimRows = caps.hasDiscriminations
    ? await wordsDb
        .query<RawDiscrimRow>(
          `SELECT word_id, head_words, content_zh
           FROM word_discriminations WHERE word_id IN (${ph})
           ORDER BY id ASC;`,
          uniqueIds,
        )
        .catch(() => [])
    : [];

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
    id: string;
    word_id: string;
    content_md: string;
    origin: string;
    updated_at: number;
    conflict_of_id: string | null;
  }>(
    `SELECT id, word_id, content_md, origin, updated_at, conflict_of_id FROM user_notes
     WHERE word_id IN (${gPh}) AND deleted_at IS NULL
     ORDER BY updated_at DESC;`,
    globalIds,
  );
  const { notesById, agentNotesById } = buildDualNotesMap(noteRows);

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

  const enDefsByWord = new Map<number, WordEnDefItem[]>();
  for (const ed of enDefRows) {
    const list = enDefsByWord.get(ed.word_id) ?? [];
    if (list.length < 8) {
      const normalized: WordEnDef = {
        pos: ed.pos ?? '',
        def: ed.def_en,
        register: ed.register ?? undefined,
        source: ed.source,
        license: ed.license,
      };
      list.push(normalized);
    }
    enDefsByWord.set(ed.word_id, list);
  }

  const discrimByWord = new Map<number, RawDiscrimRow[]>();
  for (const dc of discrimRows) {
    const list = discrimByWord.get(dc.word_id) ?? [];
    if (list.length < 6) list.push(dc);
    discrimByWord.set(dc.word_id, list);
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

  const rowMap = new Map(wordRows.map((r) => [r.id, r]));
  const result: PreviewWordCard[] = [];

  for (const id of uniqueIds) {
    const r = rowMap.get(id);
    if (!r) continue;
    const gid = makeBuiltinWordId(r.id);
    const defs = parsePosDefs(r.pos_defs_json, r.primary_pos, r.domain_notes_json, r.word);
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
      const dDefs = parsePosDefs(d.pos_defs_json, d.primary_pos, d.domain_notes_json, d.word);
      distItems.push({
        id: `d_${d.distractor_word_id}`,
        pos: dDefs[0]?.pos ?? primaryPos,
        zh: dDefs[0]?.zh ?? d.word,
      });
    }
    const finalDistractors =
      distItems.length >= 4
        ? distItems
        : await fillDynamicDistractors(wordsDb, r.word, primaryPos, primaryZh, distItems);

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

    for (const dc of discrimByWord.get(r.id) ?? []) {
      if (dc.content_zh.trim()) {
        confusions.push({ word: dc.head_words, diff: dc.content_zh.trim() });
      }
    }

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
      } else if (rel.rel_type === 'colloc' && collocations.length < 8) {
        const tDefs = parsePosDefs(rel.target_defs_json, rel.target_pos);
        const zh = (rel.meaning_zh ?? tDefs[0]?.zh ?? '').trim();
        if (zh) collocations.push({ phrase: rel.target_text, zh });
      } else if (
        (rel.rel_type === 'confusion' || rel.rel_type === 'syn' || rel.rel_type === 'ant') &&
        confusions.length < 6
      ) {
        const tDefs = parsePosDefs(rel.target_defs_json, rel.target_pos);
        const desc = (rel.meaning_zh ?? tDefs[0]?.zh ?? '').trim();
        if (desc) {
          const prefix =
            rel.rel_type === 'confusion' ? '' : rel.rel_type === 'ant' ? '反义：' : '近义：';
          confusions.push({ word: rel.target_text, diff: `${prefix}${desc}` });
        }
      }
    }

    for (const ov of overlays) {
      if (ov.kind === 'colloc' && ov.payload && typeof ov.payload === 'object') {
        const p = ov.payload as { phrase?: string; zh?: string };
        if (p.phrase && p.zh) collocations.unshift({ phrase: p.phrase, zh: p.zh });
      } else if (ov.kind === 'confusion' && ov.payload && typeof ov.payload === 'object') {
        const p = ov.payload as { word?: string; diff?: string };
        if (p.word && p.diff) confusions.unshift({ word: p.word, diff: p.diff });
      } else if (ov.kind === 'root_chain' && ov.payload && typeof ov.payload === 'object') {
        const p = ov.payload as { summary_zh?: string; chain?: string };
        if (p.summary_zh || p.chain) chain = p.summary_zh ?? p.chain ?? chain;
      }
    }

    const card = cardsById[gid];
    const entryType =
      r.entry_type === 'phrase' || r.entry_type === 'word'
        ? r.entry_type
        : detectWordEntryType(r.word);

    result.push({
      id: gid,
      numericId: r.id,
      word: r.word,
      entryType,
      freqStars: toFreqStars(r.freq_stars),
      syllables: r.syllable_display || r.word,
      phoneticUs: r.phonetic_us ? `/${r.phonetic_us.replace(/^\/|\/$/g, '')}/` : '',
      phoneticUk: r.phonetic_uk ? `/${r.phonetic_uk.replace(/^\/|\/$/g, '')}/` : '',
      primaryPos,
      familyRootId: r.family_root_id ?? r.word,
      etymSpreadKey: r.etym_spread_key ?? undefined,
      correctOptionId: 'correct',
      defs: defs.length > 0 ? defs : [{ pos: primaryPos, zh: primaryZh, isKey: true }],
      enDefs: enDefsByWord.get(r.id) ?? [],
      distractors: finalDistractors,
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
      noteMd: notesById[gid] ?? '',
      agentNotes: agentNotesById[gid] ?? [],
      stabilityDays: card ? Math.round(card.stability * 10) / 10 : 1,
      retrievability: 0.87,
      nextIntervalDays: 1,
    });
  }

  return result;
}

/**
 * Hydrates `c:<sha256_12>` custom words from `user.db.custom_words`, dynamically padding
 * 3 same-POS distractors when possible so custom words work smoothly in Learn/Review.
 */
export async function hydrateCustomWords(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor,
  customIds: readonly string[],
  cardsById: Record<string, MoraFsrsCard>,
): Promise<PreviewWordCard[]> {
  const uniqueIds = Array.from(new Set(customIds.filter((id) => parseCustomWordId(id) !== null)));
  if (uniqueIds.length === 0) return [];

  const ph = uniqueIds.map(() => '?').join(',');
  const rows = await userDb.query<RawCustomWordRow>(
    `SELECT word_id, word, norm_lemma, phonetic_us, phonetic_uk, syllable_display, pos_defs_json
     FROM custom_words WHERE word_id IN (${ph}) AND deleted_at IS NULL;`,
    uniqueIds,
  );
  if (rows.length === 0) return [];

  const noteRows = await userDb.query<{
    id: string;
    word_id: string;
    content_md: string;
    origin: string;
    updated_at: number;
    conflict_of_id: string | null;
  }>(
    `SELECT id, word_id, content_md, origin, updated_at, conflict_of_id FROM user_notes
     WHERE word_id IN (${ph}) AND deleted_at IS NULL
     ORDER BY updated_at DESC;`,
    uniqueIds,
  );
  const { notesById, agentNotesById } = buildDualNotesMap(noteRows);

  const out: PreviewWordCard[] = [];
  for (const r of rows) {
    const defs = parsePosDefs(r.pos_defs_json, 'n', null, r.word);
    const primaryPos = defs[0]?.pos ?? 'n.';
    const primaryZh = defs[0]?.zh ?? r.word;
    const baseDistractors = [{ id: 'correct', pos: primaryPos, zh: primaryZh }];
    const distractors = await fillDynamicDistractors(
      wordsDb,
      r.word,
      primaryPos,
      primaryZh,
      baseDistractors,
    );
    const card = cardsById[r.word_id];
    out.push({
      id: r.word_id as `c:${string}`,
      word: r.word,
      entryType: detectWordEntryType(r.word),
      freqStars: null,
      syllables: r.syllable_display || r.word,
      phoneticUs: r.phonetic_us ? `/${r.phonetic_us.replace(/^\/|\/$/g, '')}/` : '',
      phoneticUk: r.phonetic_uk ? `/${r.phonetic_uk.replace(/^\/|\/$/g, '')}/` : '',
      primaryPos,
      familyRootId: r.norm_lemma || r.word,
      correctOptionId: 'correct',
      defs,
      enDefs: [],
      distractors,
      exampleId: null,
      exampleEn: `Practice using "${r.word}" in your own sentence.`,
      exampleZh: primaryZh,
      examples: [],
      etymology: {
        origin: '自定义词条',
        morphemes: [],
        chain: '暂无词根拆解说明',
      },
      derivations: [],
      collocations: [],
      confusions: [],
      noteMd: notesById[r.word_id] ?? '',
      agentNotes: agentNotesById[r.word_id] ?? [],
      stabilityDays: card ? Math.round(card.stability * 10) / 10 : 1,
      retrievability: 0.87,
      nextIntervalDays: 1,
    });
  }

  return out;
}

/**
 * Hydrates a mixed list of `b:<id>` and `c:<hash>` global word IDs in order.
 */
export async function hydrateWordsByGlobalIds(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor,
  globalIds: readonly string[],
  cardsById: Record<string, MoraFsrsCard>,
): Promise<PreviewWordCard[]> {
  const builtinIds: number[] = [];
  const customIds: string[] = [];
  for (const gid of globalIds) {
    const bid = parseBuiltinWordId(gid);
    if (bid !== null) {
      builtinIds.push(bid);
    } else if (parseCustomWordId(gid) !== null) {
      customIds.push(gid);
    }
  }
  const [builtinWords, customWords] = await Promise.all([
    wordsDb && builtinIds.length > 0
      ? hydrateBuiltinWords(wordsDb, userDb, builtinIds, cardsById)
      : Promise.resolve([]),
    customIds.length > 0
      ? hydrateCustomWords(wordsDb, userDb, customIds, cardsById)
      : Promise.resolve([]),
  ]);
  const map = new Map<string, PreviewWordCard>();
  for (const w of builtinWords) map.set(w.id, w);
  for (const w of customWords) map.set(w.id, w);
  const ordered: PreviewWordCard[] = [];
  const seen = new Set<string>();
  for (const gid of globalIds) {
    if (seen.has(gid)) continue;
    const found = map.get(gid);
    if (found) {
      seen.add(gid);
      ordered.push(found);
    }
  }
  return ordered;
}

/**
 * Loads unlearned candidates from the selected wordbook (excluding cards already learned
 * or mastered in `fsrs_cards`) so learners never loop on the first 90 words.
 * Supports `ord` / `freq` / `random` selection ordering.
 */
export async function loadWorkingWordsFromDb(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor,
  bookId: string,
  cardsById: Record<string, MoraFsrsCard>,
  limit = 120,
  wordOrder: WordOrder = 'ord',
  extraGlobalIds: readonly string[] = [],
): Promise<PreviewWordCard[]> {
  const excludedGlobal = new Set<string>();
  for (const c of Object.values(cardsById)) {
    if (c.state !== 0 || c.reps > 0 || c.is_mastered === 1) {
      excludedGlobal.add(c.word_id);
    }
  }

  const wantedGlobal: string[] = [];
  const seen = new Set<string>();
  const pushId = (gid: string) => {
    if (!seen.has(gid)) {
      seen.add(gid);
      wantedGlobal.push(gid);
    }
  };

  // Exact queue words requested for current review session (no slice(0, 50) truncation!)
  for (const gid of extraGlobalIds) {
    pushId(gid);
  }

  const newGlobalIds: string[] = [];
  const isBuiltinBook = wordsDb
    ? await wordsDb.queryOne<{ id: string }>(`SELECT id FROM wordbooks WHERE id = ?;`, [bookId])
    : null;

  if (wordsDb && isBuiltinBook) {
    const orderSql =
      wordOrder === 'freq'
        ? 'CASE WHEN w.frq_rank > 0 THEN w.frq_rank ELSE 999999 END ASC, wi.ord ASC'
        : wordOrder === 'random'
          ? 'RANDOM()'
          : 'wi.ord ASC, CASE WHEN w.frq_rank > 0 THEN w.frq_rank ELSE 999999 END ASC';

    const rows = await wordsDb.query<{ word_id: number }>(
      `SELECT wi.word_id FROM wordbook_items wi
       INNER JOIN words w ON w.id = wi.word_id
       WHERE wi.book_id = ?
       ORDER BY ${orderSql};`,
      [bookId],
    );
    for (const r of rows) {
      const gid = makeBuiltinWordId(r.word_id);
      if (excludedGlobal.has(gid)) continue;
      newGlobalIds.push(gid);
      if (newGlobalIds.length >= limit) break;
    }
  } else {
    const orderSql =
      wordOrder === 'random' ? 'RANDOM()' : 'ord ASC, COALESCE(added_at, updated_at) ASC';
    const userBookItems = await userDb.query<{ word_id: string }>(
      `SELECT word_id FROM wordbook_items
       WHERE book_id = ? AND deleted_at IS NULL
       ORDER BY ${orderSql};`,
      [bookId],
    );
    for (const r of userBookItems) {
      if (excludedGlobal.has(r.word_id)) continue;
      newGlobalIds.push(r.word_id);
      if (newGlobalIds.length >= limit) break;
    }
  }

  for (const gid of newGlobalIds) pushId(gid);

  if (wantedGlobal.length === 0 && wordsDb) {
    const fallbackRows = await wordsDb.query<{ id: number }>(
      `SELECT id FROM words ORDER BY CASE WHEN frq_rank > 0 THEN frq_rank ELSE 999999 END ASC LIMIT ?;`,
      [limit],
    );
    for (const r of fallbackRows) {
      const gid = makeBuiltinWordId(r.id);
      if (!excludedGlobal.has(gid)) pushId(gid);
    }
  }

  return hydrateWordsByGlobalIds(wordsDb, userDb, wantedGlobal, cardsById);
}

/**
 * Counts how many words remain unlearned in a wordbook.
 */
export async function searchDesktopDictionary(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor,
  query: string,
  cardsById: Record<string, MoraFsrsCard>,
  limit = 30,
): Promise<PreviewWordCard[]> {
  const q = query.trim();
  if (!q) return [];
  const norm = normalizeLemma(q) || q.toLowerCase();
  const prefix = `${norm}%`;
  const contains = `%${q}%`;

  const globalIds: string[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    if (!seen.has(id)) {
      seen.add(id);
      globalIds.push(id);
    }
  };

  if (wordsDb) {
    const caps = await probeWordsDbSchema(wordsDb);
    const domainWhere = caps.hasDomainNotesJson ? ' OR domain_notes_json LIKE ?' : '';
    const params: Array<string | number> = caps.hasDomainNotesJson
      ? [prefix, contains, contains, norm, prefix, limit]
      : [prefix, contains, norm, prefix, limit];
    const rows = await wordsDb.query<{ id: number }>(
      `SELECT id FROM words
       WHERE lower(word) LIKE ? OR pos_defs_json LIKE ?${domainWhere}
       ORDER BY
         CASE WHEN lower(word) = ? THEN 0 WHEN lower(word) LIKE ? THEN 1 ELSE 2 END,
         CASE WHEN frq_rank > 0 THEN frq_rank ELSE 999999 END ASC
       LIMIT ?;`,
      params,
    );
    for (const r of rows) push(makeBuiltinWordId(r.id));
  }

  const customRows = await userDb.query<{ word_id: string }>(
    `SELECT word_id FROM custom_words
     WHERE deleted_at IS NULL AND (lower(word) LIKE ? OR pos_defs_json LIKE ?)
     ORDER BY CASE WHEN lower(word) = ? THEN 0 ELSE 1 END, updated_at DESC
     LIMIT ?;`,
    [prefix, contains, norm, Math.max(10, limit)],
  );
  for (const r of customRows) push(r.word_id);

  return hydrateWordsByGlobalIds(wordsDb, userDb, globalIds.slice(0, limit), cardsById);
}

/**
 * Loads known built-in word entries from `words.db` for 3-level lemma matching on import.
 */
export async function loadKnownWordLookup(
  wordsDb: DbExecutor | null,
): Promise<Map<string, KnownWordLookupEntry>> {
  const map = new Map<string, KnownWordLookupEntry>();
  if (!wordsDb) return map;
  const rows = await wordsDb.query<{ id: number; word: string; primary_pos: string | null }>(
    `SELECT id, word, primary_pos FROM words;`,
  );
  for (const r of rows) {
    const key = normalizeLemma(r.word) || r.word.trim().toLowerCase();
    if (!map.has(key)) {
      map.set(key, {
        wordId: makeBuiltinWordId(r.id),
        word: r.word,
        numericId: r.id,
      });
    }
  }
  return map;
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

  const noteRows = await userDb.query<{
    id: string;
    word_id: string;
    content_md: string;
    origin: string;
    updated_at: number;
    conflict_of_id: string | null;
  }>(
    `SELECT id, word_id, content_md, origin, updated_at, conflict_of_id FROM user_notes
     WHERE deleted_at IS NULL
     ORDER BY updated_at DESC;`,
  );
  const { notesById, agentNotesById } = buildDualNotesMap(noteRows);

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
     LIMIT 40;`,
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

  const settingRows = await userDb.query<{
    key: string;
    value_json: string;
    hlc: string;
    updated_at: number;
  }>(`SELECT key, value_json, hlc, updated_at FROM user_settings WHERE deleted_at IS NULL;`);
  const settingsMap: Record<string, unknown> = {};
  const reducedSettings = new Map<string, ReducedSettingEntry>();
  for (const s of settingRows) {
    let parsed: unknown = s.value_json;
    try {
      parsed = JSON.parse(s.value_json);
    } catch {
      parsed = s.value_json;
    }
    settingsMap[s.key] = parsed;
    reducedSettings.set(s.key, {
      key: s.key,
      value: parsed,
      hlc: s.hlc ?? '',
      event_id: '',
    });
  }
  const typedSettings = resolveTypedUserSettings(reducedSettings);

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
    agentNotesById,
    articles,
    auditLogs,
    settingsMap,
    typedSettings,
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
    base_hlc: null,
    batch_id: null,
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

export async function persistImportedArticle(
  userDb: DbExecutor,
  deviceId: DeviceId,
  clock: HlcClock,
  seq: number,
  input: {
    title: string;
    contentMd: string;
    articleType?: 'story' | 'dialogue' | 'confusion_guide' | 'quiz';
    targetWordIds: string[];
  },
): Promise<DesktopArticleItem> {
  const nowMs = Date.now();
  const hlc = clock.tick(nowMs);
  const parsed = parseHlc(hlc);
  const eventId = generateUuidV7(nowMs);
  const articleId = `art_${generateUuidV7(nowMs).slice(0, 12)}`;
  const articleType = input.articleType ?? 'story';
  const targetWordIdsJson = JSON.stringify(input.targetWordIds);

  // Align strictly with `agent_articles` DDL (`origin IN ('ai', 'agent')` + NOT NULL `updated_at`)
  // and `ArticleUpsertedPayload` (`target_word_ids_json`, `is_read`, `origin`, `created_at`, `updated_at`, `deleted_at`).
  await userDb.atomicBatch([
    {
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'article.upserted', 'article', ?, ?, ?, ?, ?, 'ai', ?, ?, ?);`,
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
        JSON.stringify({
          id: articleId,
          title: input.title,
          article_type: articleType,
          content_md: input.contentMd,
          target_word_ids_json: targetWordIdsJson,
          is_read: 0,
          origin: 'ai',
          batch_id: null,
          created_at: nowMs,
          updated_at: nowMs,
          deleted_at: null,
        }),
        nowMs,
        nowMs,
      ],
    },
    {
      sql: `INSERT INTO agent_articles (
        id, title, article_type, content_md, target_word_ids_json,
        is_read, origin, batch_id, hlc, read_hlc, created_at, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, 0, 'ai', NULL, ?, '', ?, ?, NULL);`,
      params: [
        articleId,
        input.title,
        articleType,
        input.contentMd,
        targetWordIdsJson,
        hlc,
        nowMs,
        nowMs,
      ],
    },
  ]);

  return {
    id: articleId,
    title: input.title,
    articleType,
    contentMd: input.contentMd,
    targetWordIds: input.targetWordIds,
    isRead: false,
    createdAt: nowMs,
  };
}

export async function persistLocalSettings(
  userDb: DbExecutor,
  entries: Record<string, unknown>,
  syncCtx?: { deviceId: DeviceId; clock: HlcClock; nextSeq: () => number },
): Promise<void> {
  const nowMs = Date.now();
  const hlc = syncCtx ? syncCtx.clock.tick(nowMs) : '';
  const stmts: SqlStatement[] = Object.entries(entries).map(([key, value]) => ({
    sql: `INSERT INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
          VALUES (?, ?, ?, ?, NULL)
          ON CONFLICT(key) DO UPDATE SET
            value_json = excluded.value_json,
            hlc = CASE WHEN excluded.hlc != '' THEN excluded.hlc ELSE user_settings.hlc END,
            updated_at = excluded.updated_at,
            deleted_at = NULL;`,
    params: [key, JSON.stringify(value), hlc, nowMs],
  }));

  if (syncCtx && Object.keys(entries).length > 0) {
    const parsed = parseHlc(hlc);
    const eventId = generateUuidV7(nowMs);
    // Wrap each setting in `{ value, hlc }` matching `SettingsPatchedPayloadSchema` & `reduceUserSettings`
    const patch: Record<string, { value: unknown; hlc: string }> = {};
    for (const [k, v] of Object.entries(entries)) {
      patch[k] = { value: v, hlc };
    }
    stmts.unshift({
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'settings.patched', 'settings', 'global', ?, ?, ?, ?, 'user', ?, ?, ?);`,
      params: [
        eventId,
        SYNC_PROTOCOL_VERSION,
        syncCtx.deviceId,
        syncCtx.nextSeq(),
        hlc,
        parsed.ts,
        parsed.counter,
        nowMs,
        JSON.stringify({ patch }),
        nowMs,
        nowMs,
      ],
    });
  }

  if (stmts.length > 0) {
    await userDb.atomicBatch(stmts);
  }
}

export async function createCustomWordbook(
  userDb: DbExecutor,
  deviceId: DeviceId,
  clock: HlcClock,
  nextSeq: () => number,
  name: string,
  description?: string,
): Promise<string> {
  const nowMs = Date.now();
  const id = `ub_${generateUuidV7(nowMs).slice(0, 12)}`;
  const hlc = clock.tick(nowMs);
  const parsed = parseHlc(hlc);
  const eventId = generateUuidV7(nowMs);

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
        nextSeq(),
        id,
        hlc,
        parsed.ts,
        parsed.counter,
        nowMs,
        JSON.stringify({
          id,
          name,
          category: 'custom',
          description: description ?? null,
          source_type: 'custom',
          created_at: nowMs,
          updated_at: nowMs,
          deleted_at: null,
        }),
        nowMs,
        nowMs,
      ],
    },
    {
      sql: `INSERT INTO wordbooks (id, name, category, description, source_type, hlc, created_at, updated_at, deleted_at)
            VALUES (?, ?, 'custom', ?, 'custom', ?, ?, ?, NULL);`,
      params: [id, name, description ?? null, hlc, nowMs, nowMs],
    },
  ]);
  return id;
}

export async function renameCustomWordbook(
  userDb: DbExecutor,
  deviceId: DeviceId,
  clock: HlcClock,
  nextSeq: () => number,
  bookId: string,
  name: string,
): Promise<void> {
  const nowMs = Date.now();
  const hlc = clock.tick(nowMs);
  const parsed = parseHlc(hlc);
  await userDb.atomicBatch([
    {
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'wordbook.upserted', 'wordbook', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
      params: [
        generateUuidV7(nowMs),
        SYNC_PROTOCOL_VERSION,
        deviceId,
        nextSeq(),
        bookId,
        hlc,
        parsed.ts,
        parsed.counter,
        nowMs,
        JSON.stringify({
          id: bookId,
          name,
          source_type: 'custom',
          updated_at: nowMs,
          deleted_at: null,
        }),
        nowMs,
        nowMs,
      ],
    },
    {
      sql: `UPDATE wordbooks SET name = ?, hlc = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL;`,
      params: [name, hlc, nowMs, bookId],
    },
  ]);
}

export async function deleteCustomWordbook(
  userDb: DbExecutor,
  deviceId: DeviceId,
  clock: HlcClock,
  nextSeq: () => number,
  bookId: string,
): Promise<void> {
  const nowMs = Date.now();
  const hlc = clock.tick(nowMs);
  const parsed = parseHlc(hlc);
  await userDb.atomicBatch([
    {
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'wordbook.deleted', 'wordbook', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
      params: [
        generateUuidV7(nowMs),
        SYNC_PROTOCOL_VERSION,
        deviceId,
        nextSeq(),
        bookId,
        hlc,
        parsed.ts,
        parsed.counter,
        nowMs,
        JSON.stringify({ id: bookId, deleted_at: nowMs }),
        nowMs,
        nowMs,
      ],
    },
    {
      sql: `UPDATE wordbooks SET deleted_at = ?, hlc = ?, updated_at = ? WHERE id = ?;`,
      params: [nowMs, hlc, nowMs, bookId],
    },
  ]);
}

export async function addWordsToCustomWordbook(
  userDb: DbExecutor,
  deviceId: DeviceId,
  clock: HlcClock,
  nextSeq: () => number,
  bookId: string,
  builtinWordIds: readonly string[],
  customWordsToCreate: ReadonlyArray<{ word: string; meaning?: string; pos?: string }>,
): Promise<{ addedCount: number; createdCustomCount: number }> {
  const nowMs = Date.now();
  const existingOrdRow = await userDb.queryOne<{ max_ord: number | null }>(
    `SELECT MAX(ord) AS max_ord FROM wordbook_items WHERE book_id = ?;`,
    [bookId],
  );
  let nextOrd = Number(existingOrdRow?.max_ord ?? 0) + 1;
  const stmts: SqlStatement[] = [];
  let createdCustomCount = 0;

  for (const item of customWordsToCreate) {
    const clean = item.word.trim();
    if (!clean) continue;
    const gid = makeCustomWordId(clean);
    const norm = normalizeLemma(clean) || clean.toLowerCase();
    const hlc = clock.tick(nowMs);
    const parsed = parseHlc(hlc);
    const posDefs = JSON.stringify([
      { pos: (item.pos || 'n.').trim(), zh: (item.meaning || clean).trim(), is_key: true },
    ]);
    stmts.push({
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'custom_word.upserted', 'custom_word', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
      params: [
        generateUuidV7(nowMs),
        SYNC_PROTOCOL_VERSION,
        deviceId,
        nextSeq(),
        gid,
        hlc,
        parsed.ts,
        parsed.counter,
        nowMs,
        JSON.stringify({
          word_id: gid,
          word: clean,
          norm_lemma: norm,
          phonetic_us: null,
          phonetic_uk: null,
          syllable_display: clean,
          pos_defs_json: posDefs,
          source_ref: 'manual',
          origin: 'user',
          license_tag: 'user-private',
          updated_at: nowMs,
          deleted_at: null,
        }),
        nowMs,
        nowMs,
      ],
    });
    stmts.push({
      sql: `INSERT INTO custom_words (
        word_id, word, norm_lemma, phonetic_us, phonetic_uk, syllable_display,
        pos_defs_json, source_ref, origin, license_tag, hlc, updated_at, deleted_at
      ) VALUES (?, ?, ?, NULL, NULL, ?, ?, 'manual', 'user', 'user-private', ?, ?, NULL)
      ON CONFLICT(word_id) DO UPDATE SET
        word = excluded.word, pos_defs_json = excluded.pos_defs_json,
        hlc = excluded.hlc, updated_at = excluded.updated_at, deleted_at = NULL;`,
      params: [gid, clean, norm, clean, posDefs, hlc, nowMs],
    });
    stmts.push({
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'wordbook.item_added', 'wordbook', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
      params: [
        generateUuidV7(nowMs),
        SYNC_PROTOCOL_VERSION,
        deviceId,
        nextSeq(),
        bookId,
        hlc,
        parsed.ts,
        parsed.counter,
        nowMs,
        JSON.stringify({
          book_id: bookId,
          word_id: gid,
          ord: nextOrd,
          added_at: nowMs,
          updated_at: nowMs,
          deleted_at: null,
        }),
        nowMs,
        nowMs,
      ],
    });
    stmts.push({
      sql: `INSERT INTO wordbook_items (book_id, word_id, ord, added_at, hlc, updated_at, deleted_at)
            VALUES (?, ?, ?, ?, ?, ?, NULL)
            ON CONFLICT(book_id, word_id) DO UPDATE SET deleted_at = NULL, hlc = excluded.hlc, updated_at = excluded.updated_at;`,
      params: [bookId, gid, nextOrd, nowMs, hlc, nowMs],
    });
    nextOrd += 1;
    createdCustomCount += 1;
  }

  let addedBuiltin = 0;
  for (const gid of builtinWordIds) {
    const hlc = clock.tick(nowMs);
    const parsed = parseHlc(hlc);
    stmts.push({
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?, 'wordbook.item_added', 'wordbook', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
      params: [
        generateUuidV7(nowMs),
        SYNC_PROTOCOL_VERSION,
        deviceId,
        nextSeq(),
        bookId,
        hlc,
        parsed.ts,
        parsed.counter,
        nowMs,
        JSON.stringify({
          book_id: bookId,
          word_id: gid,
          ord: nextOrd,
          added_at: nowMs,
          updated_at: nowMs,
          deleted_at: null,
        }),
        nowMs,
        nowMs,
      ],
    });
    stmts.push({
      sql: `INSERT INTO wordbook_items (book_id, word_id, ord, added_at, hlc, updated_at, deleted_at)
            VALUES (?, ?, ?, ?, ?, ?, NULL)
            ON CONFLICT(book_id, word_id) DO UPDATE SET deleted_at = NULL, hlc = excluded.hlc, updated_at = excluded.updated_at;`,
      params: [bookId, gid, nextOrd, nowMs, hlc, nowMs],
    });
    nextOrd += 1;
    addedBuiltin += 1;
  }

  if (stmts.length > 0) {
    await userDb.atomicBatch(stmts);
  }
  return { addedCount: addedBuiltin + createdCustomCount, createdCustomCount };
}

export async function loadWordbookItemIds(
  wordsDb: DbExecutor | null,
  userDb: DbExecutor,
  bookId: string,
  limit = 200,
): Promise<string[]> {
  if (wordsDb) {
    const isBuiltin = await wordsDb.queryOne<{ id: string }>(
      `SELECT id FROM wordbooks WHERE id = ?;`,
      [bookId],
    );
    if (isBuiltin) {
      const rows = await wordsDb.query<{ word_id: number }>(
        `SELECT word_id FROM wordbook_items WHERE book_id = ? ORDER BY ord ASC LIMIT ?;`,
        [bookId, limit],
      );
      return rows.map((r) => makeBuiltinWordId(r.word_id));
    }
  }
  const rows = await userDb.query<{ word_id: string }>(
    `SELECT word_id FROM wordbook_items WHERE book_id = ? AND deleted_at IS NULL ORDER BY ord ASC LIMIT ?;`,
    [bookId, limit],
  );
  return rows.map((r) => r.word_id);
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
