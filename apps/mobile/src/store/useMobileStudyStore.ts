import {
  buildDailyReviewQueue,
  buildRevertedMap,
  buildStudyCalendar,
  CARD_STATE,
  chooseLoadAwareFuzz,
  createLearnSession,
  createMoraFsrs6Engine,
  createNewFsrsCard,
  createReviewSession,
  DAY_MS,
  type DailyQueuePlan,
  type DbExecutor,
  DEFAULT_SCHEDULER_SETTINGS,
  type DeviceId,
  generateUuidV7,
  HlcClock,
  type LearnChoiceOption,
  type LearnSessionAction,
  type LearnSessionState,
  type MoraFsrsCard,
  makeBuiltinWordId,
  parseHlc,
  REVIEW_RATING,
  type ReviewLogRecord,
  type ReviewRating,
  type ReviewSessionAction,
  type ReviewSessionState,
  reduceCardState,
  reduceLearnSession,
  reduceReviewSession,
  SYNC_PROTOCOL_VERSION,
  type SyncEventEnvelope,
  type SyncRunOutcome,
  type SyncStatus,
  selectSpreadNewWords,
} from '@mora/core';
import { File, Paths } from 'expo-file-system';
import { AppState } from 'react-native';
import { create } from 'zustand';
import { type InstalledMpackInfo, MoraAudio } from '../../modules/mora-native/src/index.ts';
import { playWordOrExampleAudio } from '../audio/audioResolver.ts';
import {
  type MobileWordCard,
  type MobileWordExample,
  STARTER_WORDS,
} from '../data/starterWords.ts';
import { ExpoDbExecutor } from '../db/expoDbExecutor.ts';
import {
  DEFAULT_MOBILE_WEBDAV_URL,
  type MobileSyncConfig,
  type MobileSyncMode,
  MobileSyncService,
  type MobileTestConnectionResult,
} from '../sync/mobileSyncService.ts';

export type MemoryPace = 'relaxed' | 'balanced' | 'solid';

const DEFAULT_MOBILE_DEVICE_ID = 'mob-a1b2c3d4' as const;
const DAILY_REVIEW_CAP = 80;
const DAILY_NEW_GOAL = 20;

let clock = new HlcClock(DEFAULT_MOBILE_DEVICE_ID);
let activeMobileSync: MobileSyncService | null = null;
let appStateSub: { remove(): void } | null = null;

export function paceToDesiredRetention(pace: MemoryPace): number {
  if (pace === 'relaxed') return 0.85;
  if (pace === 'solid') return 0.9;
  return 0.87;
}

function paceToDr(pace: MemoryPace): number {
  return paceToDesiredRetention(pace);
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
  en_text: string;
  zh_text: string | null;
}

interface RawDistractorRow {
  distractor_word_id: number;
  word: string;
  primary_pos: string | null;
  pos_defs_json: string;
}

interface RawEtymRow {
  origin_lang: string | null;
  morphemes_json: string | null;
  etymology_chain_json: string | null;
  raw_etymology_en: string | null;
}

async function loadWordsFromOfflineDb(wordsDb: DbExecutor, limit = 60): Promise<MobileWordCard[]> {
  const rows = await wordsDb.query<RawWordRow>(
    `SELECT id, word, phonetic_us, phonetic_uk, syllable_display, primary_pos,
            pos_defs_json, family_root_id, etym_spread_key
     FROM words
     ORDER BY CASE WHEN frq_rank > 0 THEN frq_rank ELSE 999999 END ASC, id ASC
     LIMIT ?;`,
    [limit],
  );

  const cards: MobileWordCard[] = [];
  for (const r of rows) {
    let defs: { pos: string; zh: string; isKey?: boolean }[] = [];
    try {
      const parsed = JSON.parse(r.pos_defs_json) as Array<{
        pos?: string;
        zh?: string;
        is_key?: boolean;
      }>;
      defs = parsed
        .filter((d) => d.zh)
        .map((d) => ({
          pos: `${d.pos ?? r.primary_pos ?? 'n'}.`,
          zh: d.zh ?? '',
          isKey: d.is_key,
        }));
    } catch {
      defs = [];
    }
    const primaryZh = defs[0]?.zh ?? r.word;
    const primaryPos = defs[0]?.pos ?? `${r.primary_pos ?? 'n'}.`;

    const exRows = await wordsDb.query<RawExampleRow>(
      `SELECT id, en_text, zh_text FROM word_examples
       WHERE word_id = ?
       ORDER BY is_primary DESC, register_score DESC, id ASC;`,
      [r.id],
    );
    const examples: MobileWordExample[] = exRows.map((row) => ({
      id: row.id,
      en: row.en_text,
      zh: row.zh_text ?? primaryZh,
    }));
    const ex = examples[0];

    const distRows = await wordsDb.query<RawDistractorRow>(
      `SELECT d.distractor_word_id, w.word, w.primary_pos, w.pos_defs_json
       FROM word_distractors d
       JOIN words w ON w.id = d.distractor_word_id
       WHERE d.word_id = ?
       ORDER BY d.rank ASC
       LIMIT 3;`,
      [r.id],
    );

    const distractors: { id: string; pos: string; zh: string }[] = [
      { id: 'correct', pos: primaryPos, zh: primaryZh },
    ];
    for (const d of distRows) {
      let dZh = d.word;
      try {
        const parsed = JSON.parse(d.pos_defs_json) as Array<{ zh?: string }>;
        if (parsed[0]?.zh) dZh = parsed[0].zh;
      } catch {
        // fallback to headword
      }
      distractors.push({
        id: `d_${d.distractor_word_id}`,
        pos: `${d.primary_pos ?? r.primary_pos ?? 'n'}.`,
        zh: dZh,
      });
    }

    const etym = await wordsDb.queryOne<RawEtymRow>(
      'SELECT origin_lang, morphemes_json, etymology_chain_json, raw_etymology_en FROM word_etymology_sa WHERE word_id = ?;',
      [r.id],
    );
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

    cards.push({
      id: makeBuiltinWordId(r.id),
      numericId: r.id,
      word: r.word,
      syllables: r.syllable_display,
      phoneticUs: r.phonetic_us ? `/${r.phonetic_us}/` : '',
      phoneticUk: r.phonetic_uk ? `/${r.phonetic_uk}/` : '',
      primaryPos,
      familyRootId: r.family_root_id ?? r.word,
      etymSpreadKey: r.etym_spread_key,
      correctOptionId: 'correct',
      defs: defs.length > 0 ? defs : [{ pos: primaryPos, zh: primaryZh, isKey: true }],
      distractors,
      exampleId: ex?.id ?? null,
      exampleEn: ex?.en ?? `Review the usage of ${r.word} in academic contexts.`,
      exampleZh: ex?.zh ?? primaryZh,
      examples: examples.length > 0 ? examples : undefined,
      etymology: {
        origin: etym?.origin_lang ?? '',
        morphemes,
        chain,
      },
      derivations: [],
      collocations: [],
      noteMd: '',
      seedStabilityDays: 10,
    });
  }

  return cards;
}

function buildLearnSessionForWords(
  words: readonly MobileWordCard[],
  cardsById: Record<string, MoraFsrsCard>,
  seed: number,
): LearnSessionState {
  const unlearned = words.filter((w) => {
    const c = cardsById[w.id];
    return !c || (c.state === CARD_STATE.New && c.is_mastered === 0);
  });
  const pool = (unlearned.length > 0 ? unlearned : words).slice(0, 10);
  const spread = selectSpreadNewWords(
    pool.map((w) => ({
      wordId: w.id,
      word: w.word,
      familyRootId: w.familyRootId,
      etymSpreadKey: w.etymSpreadKey,
      source: w,
    })),
    Math.min(10, pool.length),
    { allowFallbackIfShort: true },
  );

  const inputs = spread.selected.map((item) => {
    const choices: LearnChoiceOption[] = item.source.distractors.map((d) => ({
      id: d.id,
      label: d.zh,
      isCorrect: d.id === item.source.correctOptionId,
    }));
    return { wordId: item.wordId, choices };
  });

  return createLearnSession(inputs, {
    requeueOffset: 2,
    advanceSpacing: 2,
    audioChoiceProbability: 0,
    seed,
  });
}

function buildFutureLoadMap(cards: readonly MoraFsrsCard[], nowMs: number): Map<number, number> {
  const map = new Map<number, number>();
  for (const c of cards) {
    if (c.is_mastered === 1 || c.due_at === null || c.due_at <= nowMs) continue;
    const offset = Math.max(1, Math.round((c.due_at - nowMs) / DAY_MS));
    map.set(offset, (map.get(offset) ?? 0) + 1);
  }
  return map;
}

interface MobileStudyState {
  initialized: boolean;
  deviceId: DeviceId;
  wordsSource: 'starter' | 'words.db';
  wordsTotalInDb: number;
  installedPacks: InstalledMpackInfo[];
  userDb: DbExecutor | null;
  wordsDb: DbExecutor | null;

  words: MobileWordCard[];
  cardsById: Record<string, MoraFsrsCard>;
  reviewLogs: ReviewLogRecord[];
  events: SyncEventEnvelope[];
  hlcSeq: number;
  completedToday: number;
  extraNewCount: number;
  memoryPace: MemoryPace;
  accentMode: 'us' | 'uk';
  showSyllablesOnReveal: boolean;
  sessionSeed: number;

  syncConfig: MobileSyncConfig;
  syncStatus: SyncStatus | null;
  syncBusy: boolean;

  learnSession: LearnSessionState;
  reviewSession: ReviewSessionState;
  toast: string | null;

  bootstrap: () => Promise<void>;
  reloadFromUserDb: () => Promise<void>;
  setMemoryPace: (pace: MemoryPace) => void;
  toggleAccentMode: () => void;
  toggleSyllablesOnReveal: () => void;
  addExtraNew: (delta: number) => void;
  startLearn: () => void;
  startReview: () => void;
  dispatchLearn: (action: LearnSessionAction) => Promise<void>;
  dispatchReview: (action: ReviewSessionAction) => Promise<void>;
  speakWord: (word: MobileWordCard, accent?: 'us' | 'uk') => Promise<void>;
  speakExample: (word: MobileWordCard, example?: MobileWordExample) => Promise<void>;
  saveSyncConfig: (input: {
    enabled: boolean;
    baseUrl: string;
    username: string;
    syncMode: MobileSyncMode;
    password?: string;
  }) => Promise<void>;
  clearSyncPassword: () => Promise<void>;
  testSyncConnection: (input: {
    baseUrl: string;
    username: string;
    passwordOverride?: string;
  }) => Promise<MobileTestConnectionResult>;
  runSyncNow: (direction?: 'both' | 'pull' | 'push') => Promise<SyncRunOutcome | null>;
  clearToast: () => void;
}

function seedStarterCards(nowMs: number): Record<string, MoraFsrsCard> {
  const map: Record<string, MoraFsrsCard> = {};
  for (let i = 0; i < STARTER_WORDS.length; i++) {
    const w = STARTER_WORDS[i];
    if (!w) continue;
    const dueAt = nowMs - (i === 0 ? 4 : 1) * 3600 * 1000;
    map[w.id] = {
      ...createNewFsrsCard(w.id),
      state: CARD_STATE.Review,
      due_at: dueAt,
      stability: w.seedStabilityDays,
      difficulty: 5.1,
      reps: 3 + i,
      lapses: i === 1 ? 1 : 0,
      last_review_at: dueAt - Math.round(w.seedStabilityDays * 0.85) * DAY_MS,
      updated_at: nowMs,
    };
  }
  return map;
}

const initialNow = Date.now();
const initialCards = seedStarterCards(initialNow);

export const useMobileStudyStore = create<MobileStudyState>((set, get) => ({
  initialized: false,
  deviceId: DEFAULT_MOBILE_DEVICE_ID,
  wordsSource: 'starter',
  wordsTotalInDb: STARTER_WORDS.length,
  installedPacks: [],
  userDb: null,
  wordsDb: null,

  words: [...STARTER_WORDS],
  cardsById: initialCards,
  reviewLogs: [],
  events: [],
  hlcSeq: 0,
  completedToday: 0,
  extraNewCount: 0,
  memoryPace: 'balanced',
  accentMode: 'us',
  showSyllablesOnReveal: true,
  sessionSeed: 1,

  syncConfig: {
    enabled: false,
    baseUrl: DEFAULT_MOBILE_WEBDAV_URL,
    username: '',
    syncMode: 'auto',
    hasStoredPassword: false,
  },
  syncStatus: null,
  syncBusy: false,

  learnSession: buildLearnSessionForWords(STARTER_WORDS, {}, 1),
  reviewSession: createReviewSession(
    STARTER_WORDS.map((w) => w.id),
    { requeueAgainInSession: true, requeueOffset: 2, nowMs: initialNow },
  ),
  toast: null,

  bootstrap: async () => {
    if (get().initialized) return;
    const nowMs = Date.now();
    let userDb: DbExecutor | null = null;
    let wordsDb: DbExecutor | null = null;
    let words: MobileWordCard[] = [...STARTER_WORDS];
    let wordsSource: 'starter' | 'words.db' = 'starter';
    let wordsTotalInDb = STARTER_WORDS.length;
    let cardsById: Record<string, MoraFsrsCard> = seedStarterCards(nowMs);
    let reviewLogs: ReviewLogRecord[] = [];
    let completedToday = 0;
    let deviceId: DeviceId = DEFAULT_MOBILE_DEVICE_ID;
    let hlcSeq = 0;

    try {
      userDb = await ExpoDbExecutor.open('user.db', 'user');

      // Load or persist stable mobile device_id
      const savedDev = await userDb.queryOne<{ value_json: string }>(
        `SELECT value_json FROM user_settings WHERE key = 'mobile_device_id' AND deleted_at IS NULL;`,
      );
      if (savedDev?.value_json) {
        try {
          const parsed = JSON.parse(savedDev.value_json);
          if (typeof parsed === 'string' && parsed.length >= 6) deviceId = parsed;
        } catch {
          // keep default
        }
      } else {
        const rand = Math.floor(Math.random() * 0xffffffff)
          .toString(16)
          .padStart(8, '0');
        deviceId = `mob-${rand}`;
        await userDb
          .execute(
            `INSERT OR REPLACE INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
             VALUES ('mobile_device_id', ?, '', ?, NULL);`,
            [JSON.stringify(deviceId), nowMs],
          )
          .catch(() => undefined);
      }

      const existingCards = await userDb.query<MoraFsrsCard>('SELECT * FROM fsrs_cards;');
      const seqRow = await userDb.queryOne<{ max_seq: number | null; max_hlc: string | null }>(
        'SELECT MAX(seq) AS max_seq, MAX(hlc) AS max_hlc FROM sync_events WHERE device_id = ?;',
        [deviceId],
      );
      const globalHlc = await userDb.queryOne<{ max_hlc: string | null }>(
        'SELECT MAX(hlc) AS max_hlc FROM sync_events;',
      );
      hlcSeq = Number(seqRow?.max_seq ?? 0);
      const seedHlc =
        globalHlc?.max_hlc && (!seqRow?.max_hlc || globalHlc.max_hlc > seqRow.max_hlc)
          ? globalHlc.max_hlc
          : (seqRow?.max_hlc ?? null);
      clock = new HlcClock(deviceId, seedHlc);

      const cutoffMs = nowMs - 150 * DAY_MS;
      reviewLogs = await userDb.query<ReviewLogRecord>(
        'SELECT reviewed_at, mode, rating FROM review_logs WHERE reviewed_at >= ? ORDER BY reviewed_at ASC;',
        [cutoffMs],
      );
      completedToday = buildStudyCalendar(reviewLogs, { nowMs, weeks: 12 }).todayCompleted;

      if (existingCards.length > 0) {
        cardsById = {};
        for (const c of existingCards) {
          cardsById[c.word_id] = c;
        }
      }
    } catch {
      userDb = null;
    }

    try {
      const wordsFile = new File(Paths.document, 'words.db');
      if (wordsFile.exists) {
        wordsDb = await ExpoDbExecutor.open('words.db', 'words', Paths.document.uri);
        const countRow = await wordsDb.queryOne<{ cnt: number }>(
          'SELECT COUNT(*) AS cnt FROM words;',
        );
        wordsTotalInDb = Number(countRow?.cnt ?? 0);
        const loaded = await loadWordsFromOfflineDb(wordsDb, 60);
        if (loaded.length > 0) {
          words = loaded;
          wordsSource = 'words.db';
        }
      }
    } catch {
      wordsDb = null;
    }

    let syncConfig = get().syncConfig;
    let syncStatus: SyncStatus | null = null;
    if (userDb) {
      activeMobileSync?.dispose();
      activeMobileSync = new MobileSyncService({
        userDb,
        deviceId,
        onRemoteDataPulled: async () => {
          await get().reloadFromUserDb();
        },
      });
      syncConfig = await activeMobileSync.loadConfig();
      syncStatus = await activeMobileSync.getStatus();

      appStateSub?.remove();
      appStateSub = AppState.addEventListener('change', (state) => {
        activeMobileSync?.handleAppStateChange(state);
      });
      // Kick off a cooldown-protected foreground pull shortly after launch
      setTimeout(() => {
        activeMobileSync?.handleAppStateChange('active');
      }, 2500);
    }

    const installedPacks = await MoraAudio.listInstalledPacks().catch(() => []);
    const learnSession = buildLearnSessionForWords(words, cardsById, 2);
    const engine = createMoraFsrs6Engine({ desiredRetention: paceToDr(get().memoryPace) });
    const plan = buildDailyReviewQueue(Object.values(cardsById), engine, {
      nowMs,
      settings: { dailyReviewCap: DAILY_REVIEW_CAP, dailyNewGoal: DAILY_NEW_GOAL },
    });
    const wordSet = new Set(words.map((w) => w.id));
    const reviewIds = plan.queue.map((item) => item.card.word_id).filter((id) => wordSet.has(id));

    set({
      initialized: true,
      deviceId,
      wordsSource,
      wordsTotalInDb,
      installedPacks,
      userDb,
      wordsDb,
      words,
      cardsById,
      reviewLogs,
      completedToday,
      hlcSeq,
      syncConfig,
      syncStatus,
      learnSession,
      reviewSession: createReviewSession(
        reviewIds.length > 0 ? reviewIds : words.slice(0, 10).map((w) => w.id),
        { requeueAgainInSession: true, requeueOffset: 2, nowMs },
      ),
    });
  },

  reloadFromUserDb: async () => {
    const s = get();
    if (!s.userDb) return;
    const nowMs = Date.now();
    const existingCards = await s.userDb.query<MoraFsrsCard>('SELECT * FROM fsrs_cards;');
    const cardsById: Record<string, MoraFsrsCard> = {};
    for (const c of existingCards) cardsById[c.word_id] = c;

    const cutoffMs = nowMs - 150 * DAY_MS;
    const reviewLogs = await s.userDb.query<ReviewLogRecord>(
      'SELECT reviewed_at, mode, rating FROM review_logs WHERE reviewed_at >= ? ORDER BY reviewed_at ASC;',
      [cutoffMs],
    );
    const completedToday = buildStudyCalendar(reviewLogs, { nowMs, weeks: 12 }).todayCompleted;
    const syncStatus = activeMobileSync ? await activeMobileSync.getStatus() : s.syncStatus;

    set({
      cardsById: existingCards.length > 0 ? cardsById : s.cardsById,
      reviewLogs,
      completedToday,
      syncStatus,
      toast: '已同步最新学习记录',
    });
  },

  setMemoryPace: (pace) => set({ memoryPace: pace }),
  toggleAccentMode: () => set((s) => ({ accentMode: s.accentMode === 'us' ? 'uk' : 'us' })),
  toggleSyllablesOnReveal: () => set((s) => ({ showSyllablesOnReveal: !s.showSyllablesOnReveal })),
  addExtraNew: (delta) => set((s) => ({ extraNewCount: s.extraNewCount + delta })),

  startLearn: () => {
    const s = get();
    const nextSeed = s.sessionSeed + 1;
    set({
      sessionSeed: nextSeed,
      learnSession: buildLearnSessionForWords(s.words, s.cardsById, nextSeed),
    });
  },

  startReview: () => {
    const s = get();
    const nowMs = Date.now();
    const engine = createMoraFsrs6Engine({ desiredRetention: paceToDr(s.memoryPace) });
    const plan = buildDailyReviewQueue(Object.values(s.cardsById), engine, {
      nowMs,
      settings: { dailyReviewCap: DAILY_REVIEW_CAP, dailyNewGoal: DAILY_NEW_GOAL },
      softOverrideNewCount: s.extraNewCount,
    });
    const wordSet = new Set(s.words.map((w) => w.id));
    const reviewIds = plan.queue.map((item) => item.card.word_id).filter((id) => wordSet.has(id));
    set({
      reviewSession: createReviewSession(
        reviewIds.length > 0 ? reviewIds : s.words.slice(0, 10).map((w) => w.id),
        { requeueAgainInSession: true, requeueOffset: 2, nowMs },
      ),
    });
  },

  dispatchLearn: async (action) => {
    const s = get();
    const nowMs = Date.now();
    const { state: nextSession, effects } = reduceLearnSession(s.learnSession, action);
    let cardsById = s.cardsById;
    let reviewLogs = s.reviewLogs;
    let events = s.events;
    let hlcSeq = s.hlcSeq;
    let completedToday = s.completedToday;
    let wroteDb = false;
    let toast: string | null = action.type === 'OOPS_FORGOT' ? '已记为未掌握，稍后重练' : null;
    const engine = createMoraFsrs6Engine({ desiredRetention: paceToDr(s.memoryPace) });

    for (const eff of effects) {
      if (eff.type === 'fsrs_graduate') {
        const base = cardsById[eff.wordId] ?? createNewFsrsCard(eff.wordId);
        const preview = engine.review(base, eff.rating, nowMs, { usedHint: false });
        const fuzz = chooseLoadAwareFuzz({
          baseIntervalDays: preview.baseScheduledDays,
          elapsedDays: 0,
          reviewNowMs: nowMs,
          dailyLoadByDayOffset: buildFutureLoadMap(Object.values(cardsById), nowMs),
        });
        hlcSeq += 1;
        const hlc = clock.tick(nowMs);
        const env: SyncEventEnvelope = {
          v: SYNC_PROTOCOL_VERSION,
          event_id: generateUuidV7(nowMs),
          device_id: s.deviceId,
          seq: hlcSeq,
          type: 'review.logged',
          entity_type: 'card',
          entity_id: eff.wordId,
          hlc,
          event_time: nowMs,
          origin: 'user',
          payload: {
            rating: eff.rating,
            used_hint: 0,
            mode: 'learn',
            fuzz_offset_days: fuzz.fuzzOffsetDays,
          },
        };
        events = [...events, env];
        const reduced = reduceCardState(eff.wordId, [env], buildRevertedMap(events), engine, {
          anchorCard: base,
        });
        cardsById = { ...cardsById, [eff.wordId]: reduced };
        reviewLogs = [...reviewLogs, { reviewed_at: nowMs, mode: 'learn', rating: eff.rating }];
        completedToday += 1;
        const label = s.words.find((w) => w.id === eff.wordId)?.word ?? eff.wordId;
        toast = `已学会「${label}」`;
        await persistCardAndEvent(s.userDb, reduced, env, {
          rating: eff.rating,
          usedHint: 0,
          mode: 'learn',
          fuzzOffsetDays: fuzz.fuzzOffsetDays,
        });
        wroteDb = true;
      } else if (eff.type === 'card_mastered' || eff.type === 'card_unmastered') {
        const base = cardsById[eff.wordId] ?? createNewFsrsCard(eff.wordId);
        hlcSeq += 1;
        const hlc = clock.tick(nowMs);
        const env: SyncEventEnvelope = {
          v: SYNC_PROTOCOL_VERSION,
          event_id: generateUuidV7(nowMs),
          device_id: s.deviceId,
          seq: hlcSeq,
          type: eff.type === 'card_mastered' ? 'card.mastered' : 'card.unmastered',
          entity_type: 'card',
          entity_id: eff.wordId,
          hlc,
          event_time: nowMs,
          origin: 'user',
          payload: { source: 'card_top' },
        };
        events = [...events, env];
        const reduced = reduceCardState(eff.wordId, [env], buildRevertedMap(events), engine, {
          anchorCard: base,
        });
        cardsById = { ...cardsById, [eff.wordId]: reduced };
        toast = eff.type === 'card_mastered' ? '已标为熟词' : '已撤销标熟';
        await persistCardAndEvent(s.userDb, reduced, env);
        wroteDb = true;
      }
    }

    set({
      learnSession: nextSession,
      cardsById,
      reviewLogs,
      events,
      hlcSeq,
      completedToday,
      toast,
    });
    if (wroteDb) {
      void activeMobileSync?.notifyLocalWrite();
    }
  },

  dispatchReview: async (action) => {
    const s = get();
    const nowMs = Date.now();
    const { state: nextSession, effects } = reduceReviewSession(s.reviewSession, action);
    let cardsById = s.cardsById;
    let reviewLogs = s.reviewLogs;
    let events = s.events;
    let hlcSeq = s.hlcSeq;
    let completedToday = s.completedToday;
    let wroteDb = false;
    let toast: string | null =
      action.type === 'OOPS_FORGOT' ? '已改为「忘记了」，稍后再次复习' : null;
    const engine = createMoraFsrs6Engine({ desiredRetention: paceToDr(s.memoryPace) });

    for (const eff of effects) {
      if (eff.type === 'fsrs_review') {
        const base = cardsById[eff.wordId] ?? createNewFsrsCard(eff.wordId);
        const elapsedDays =
          base.last_review_at !== null ? Math.max(0, (nowMs - base.last_review_at) / DAY_MS) : 0;
        const preview = engine.review(base, eff.rating, nowMs, { usedHint: eff.usedHint === 1 });
        const fuzz = chooseLoadAwareFuzz({
          baseIntervalDays: preview.baseScheduledDays,
          elapsedDays,
          reviewNowMs: nowMs,
          dailyLoadByDayOffset: buildFutureLoadMap(Object.values(cardsById), nowMs),
        });
        hlcSeq += 1;
        const hlc = clock.tick(nowMs);
        const env: SyncEventEnvelope = {
          v: SYNC_PROTOCOL_VERSION,
          event_id: generateUuidV7(nowMs),
          device_id: s.deviceId,
          seq: hlcSeq,
          type: 'review.logged',
          entity_type: 'card',
          entity_id: eff.wordId,
          hlc,
          event_time: nowMs,
          origin: 'user',
          payload: {
            rating: eff.rating,
            used_hint: eff.usedHint,
            mode: 'review',
            elapsed_ms: eff.elapsedMs,
            fuzz_offset_days: fuzz.fuzzOffsetDays,
          },
        };
        events = [...events, env];
        const reduced = reduceCardState(eff.wordId, [env], buildRevertedMap(events), engine, {
          anchorCard: base,
        });
        cardsById = { ...cardsById, [eff.wordId]: reduced };
        reviewLogs = [...reviewLogs, { reviewed_at: nowMs, mode: 'review', rating: eff.rating }];
        completedToday += 1;
        await persistCardAndEvent(s.userDb, reduced, env, {
          rating: eff.rating,
          usedHint: eff.usedHint,
          mode: 'review',
          elapsedMs: eff.elapsedMs,
          fuzzOffsetDays: fuzz.fuzzOffsetDays,
        });
        wroteDb = true;
      } else if (eff.type === 'card_mastered') {
        const base = cardsById[eff.wordId] ?? createNewFsrsCard(eff.wordId);
        hlcSeq += 1;
        const hlc = clock.tick(nowMs);
        const env: SyncEventEnvelope = {
          v: SYNC_PROTOCOL_VERSION,
          event_id: generateUuidV7(nowMs),
          device_id: s.deviceId,
          seq: hlcSeq,
          type: 'card.mastered',
          entity_type: 'card',
          entity_id: eff.wordId,
          hlc,
          event_time: nowMs,
          origin: 'user',
          payload: { source: 'card_top' },
        };
        events = [...events, env];
        const reduced = reduceCardState(eff.wordId, [env], buildRevertedMap(events), engine, {
          anchorCard: base,
        });
        cardsById = { ...cardsById, [eff.wordId]: reduced };
        toast = '已标为熟词';
        await persistCardAndEvent(s.userDb, reduced, env);
        wroteDb = true;
      }
    }

    set({
      reviewSession: nextSession,
      cardsById,
      reviewLogs,
      events,
      hlcSeq,
      completedToday,
      toast,
    });
    if (wroteDb) {
      void activeMobileSync?.notifyLocalWrite();
    }
  },

  speakWord: async (word, accent) => {
    const s = get();
    await playWordOrExampleAudio({
      text: word.word,
      accent: accent ?? s.accentMode,
      wordsDb: s.wordsDb,
      targetType: 'word',
      targetId: word.numericId,
    });
  },

  speakExample: async (word, example) => {
    const s = get();
    const targetEx = example ?? { id: word.exampleId, en: word.exampleEn, zh: word.exampleZh };
    await playWordOrExampleAudio({
      text: targetEx.en,
      accent: 'us',
      wordsDb: s.wordsDb,
      targetType: 'example',
      targetId: targetEx.id ?? undefined,
    });
  },

  saveSyncConfig: async (input) => {
    if (!activeMobileSync) {
      set((s) => ({
        syncConfig: {
          ...s.syncConfig,
          enabled: input.enabled,
          baseUrl: input.baseUrl.trim() || DEFAULT_MOBILE_WEBDAV_URL,
          username: input.username.trim(),
          syncMode: input.syncMode,
          hasStoredPassword: s.syncConfig.hasStoredPassword || Boolean(input.password?.trim()),
        },
        toast: '同步配置已保存',
      }));
      return;
    }
    const updated = await activeMobileSync.saveConfig(input);
    const syncStatus = await activeMobileSync.getStatus();
    set({ syncConfig: updated, syncStatus, toast: '同步配置已加密保存' });
  },

  clearSyncPassword: async () => {
    if (!activeMobileSync) return;
    const updated = await activeMobileSync.clearStoredPassword();
    const syncStatus = await activeMobileSync.getStatus();
    set({ syncConfig: updated, syncStatus, toast: '已移除本地保存的密码' });
  },

  testSyncConnection: async (input) => {
    if (!activeMobileSync) {
      return { ok: false, message: '本地数据库初始化完成后即可测试连接' };
    }
    return activeMobileSync.testConnection(input);
  },

  runSyncNow: async (direction = 'both') => {
    if (!activeMobileSync) return null;
    set({ syncBusy: true });
    try {
      const outcome = await activeMobileSync.syncNow(direction, true);
      set({
        syncStatus: outcome.status,
        toast: outcome.ok
          ? outcome.deferred
            ? '当前已暂停自动同步，稍后再试'
            : `同步完成：拉取 ${outcome.pulled_events} 条，上传 ${outcome.pushed_events} 条`
          : '同步未完成，请检查网络或密码',
      });
      return outcome;
    } finally {
      set({ syncBusy: false });
    }
  },

  clearToast: () => set({ toast: null }),
}));

async function persistCardAndEvent(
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
  const stmts: { sql: string; params: (string | number | null)[] }[] = [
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

export function selectMobileHomePlan(state: MobileStudyState): DailyQueuePlan {
  const engine = createMoraFsrs6Engine({ desiredRetention: paceToDr(state.memoryPace) });
  return buildDailyReviewQueue(Object.values(state.cardsById), engine, {
    nowMs: Date.now(),
    settings: {
      ...DEFAULT_SCHEDULER_SETTINGS,
      dailyReviewCap: DAILY_REVIEW_CAP,
      dailyNewGoal: DAILY_NEW_GOAL,
    },
    softOverrideNewCount: state.extraNewCount,
  });
}

export function selectLiveMemoryStats(state: MobileStudyState, word: MobileWordCard) {
  const card = state.cardsById[word.id];
  if (!card || card.state === CARD_STATE.New) {
    return {
      stabilityDays: word.seedStabilityDays,
      retrievabilityPct: 87,
      nextIntervalDays: 1,
    };
  }
  const engine = createMoraFsrs6Engine({ desiredRetention: paceToDr(state.memoryPace) });
  const nowMs = Date.now();
  const r = engine.retrievability(card, nowMs);
  const nextGood = engine.review(card, REVIEW_RATING.Good as ReviewRating, nowMs);
  return {
    stabilityDays: Math.round(card.stability * 10) / 10,
    retrievabilityPct: Math.round(r * 100),
    nextIntervalDays: Math.max(1, Math.round(nextGood.finalScheduledDays)),
  };
}
