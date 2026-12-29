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
  type GlobalWordId,
  generateUuidV7,
  HlcClock,
  isGlobalWordId,
  type LearnChoiceOption,
  type LearnSessionAction,
  type LearnSessionState,
  type MoraFsrsCard,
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
import { playWordOrExampleAudio, stopWordOrExampleAudio } from '../audio/audioResolver.ts';
import {
  type MobileArticleItem,
  type MobileAuditLogItem,
  type MobileWordCard,
  type MobileWordExample,
  STARTER_WORDS,
  type WordStatus,
} from '../data/starterWords.ts';
import { ExpoDbExecutor } from '../db/expoDbExecutor.ts';
import {
  hydrateMobileWordById,
  loadInitialMobileWords,
  loadMobileUserSnapshot,
  loadMobileWordbooks,
  type MobileWordbookOption,
  persistMobileArticleRead,
  persistMobileCardEvent,
  persistMobileUserNote,
  revertMobileAuditOp,
} from '../db/mobileRepo.ts';
import {
  DEFAULT_MOBILE_FEEDBACK_PREFS,
  type MobileFeedbackPrefs,
  parseMobileFeedbackPrefs,
} from '../feedback/feedbackCore.ts';
import { deleteInstalledAudioPack } from '../sync/catalogDownload.ts';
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
const DICTATION_BOOST_DAYS = 7;

let clock = new HlcClock(DEFAULT_MOBILE_DEVICE_ID);
let activeMobileSync: MobileSyncService | null = null;
let appStateSub: { remove(): void } | null = null;
const noteSaveTimers: Record<string, ReturnType<typeof setTimeout>> = {};

export function paceToDesiredRetention(pace: MemoryPace): number {
  if (pace === 'relaxed') return 0.85;
  if (pace === 'solid') return 0.9;
  return 0.87;
}

function paceToDr(pace: MemoryPace): number {
  return paceToDesiredRetention(pace);
}

async function persistLocalFeedbackPrefs(
  userDb: DbExecutor | null,
  prefs: MobileFeedbackPrefs,
): Promise<void> {
  if (!userDb) return;
  await userDb
    .execute(
      `INSERT OR REPLACE INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
       VALUES ('local_ui_prefs', ?, '', ?, NULL);`,
      [JSON.stringify(prefs), Date.now()],
    )
    .catch(() => undefined);
}

function indexWords(words: readonly MobileWordCard[]): Record<string, MobileWordCard> {
  const map: Record<string, MobileWordCard> = {};
  for (const w of words) map[w.id] = w;
  return map;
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
  wordbooks: MobileWordbookOption[];
  activeBookId: string;
  installedPacks: InstalledMpackInfo[];
  userDb: DbExecutor | null;
  wordsDb: DbExecutor | null;

  words: MobileWordCard[];
  wordsById: Record<string, MobileWordCard>;
  cardsById: Record<string, MoraFsrsCard>;
  notesById: Record<string, string>;
  derivationStatuses: Record<string, WordStatus>;
  articles: MobileArticleItem[];
  auditLogs: MobileAuditLogItem[];
  reviewLogs: ReviewLogRecord[];
  events: SyncEventEnvelope[];
  hlcSeq: number;
  completedToday: number;
  extraNewCount: number;
  memoryPace: MemoryPace;
  accentMode: 'us' | 'uk';
  showSyllablesOnReveal: boolean;
  soundEffectsEnabled: boolean;
  hapticsEnabled: boolean;
  autoPlayAudio: boolean;
  reducedMotion: boolean;
  sessionSeed: number;

  syncConfig: MobileSyncConfig;
  syncStatus: SyncStatus | null;
  syncBusy: boolean;

  learnSession: LearnSessionState;
  reviewSession: ReviewSessionState;
  toast: string | null;

  bootstrap: () => Promise<void>;
  reloadFromUserDb: (toastMsg?: string) => Promise<void>;
  closeWordsDbForReplace: () => Promise<void>;
  reloadOfflineAssets: (toastMsg?: string, preferredBookId?: string) => Promise<void>;
  selectWordbook: (bookId: string) => Promise<void>;
  removeAudioPack: (packId: string) => Promise<void>;
  ensureWordHydrated: (wordId: string) => Promise<MobileWordCard | null>;
  setMemoryPace: (pace: MemoryPace) => void;
  toggleAccentMode: () => void;
  toggleSyllablesOnReveal: () => void;
  setSoundEffectsEnabled: (enabled: boolean) => void;
  setHapticsEnabled: (enabled: boolean) => void;
  setAutoPlayAudio: (enabled: boolean) => void;
  setReducedMotion: (enabled: boolean) => void;
  addExtraNew: (delta: number) => void;
  startLearn: () => void;
  startReview: () => void;
  dispatchLearn: (action: LearnSessionAction) => Promise<void>;
  dispatchReview: (action: ReviewSessionAction) => Promise<void>;
  setWordNote: (wordId: string, contentMd: string) => void;
  toggleMasterDerivation: (wordId: string) => Promise<void>;
  markArticleRead: (articleId: string) => Promise<void>;
  revertAuditOp: (opId: string) => Promise<void>;
  applyDictationBoost: (wordIds: readonly GlobalWordId[]) => Promise<void>;
  speakWord: (word: MobileWordCard, accent?: 'us' | 'uk') => Promise<void>;
  speakText: (text: string, accent?: 'us' | 'uk') => Promise<void>;
  speakExample: (word: MobileWordCard, example?: MobileWordExample) => Promise<void>;
  stopSpeech: () => void;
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
  wordbooks: [],
  activeBookId: 'kaoyan-cet6',
  installedPacks: [],
  userDb: null,
  wordsDb: null,

  words: [...STARTER_WORDS],
  wordsById: indexWords(STARTER_WORDS),
  cardsById: initialCards,
  notesById: {},
  derivationStatuses: {},
  articles: [],
  auditLogs: [],
  reviewLogs: [],
  events: [],
  hlcSeq: 0,
  completedToday: 0,
  extraNewCount: 0,
  memoryPace: 'balanced',
  accentMode: 'us',
  showSyllablesOnReveal: true,
  soundEffectsEnabled: DEFAULT_MOBILE_FEEDBACK_PREFS.soundEffectsEnabled,
  hapticsEnabled: DEFAULT_MOBILE_FEEDBACK_PREFS.hapticsEnabled,
  autoPlayAudio: DEFAULT_MOBILE_FEEDBACK_PREFS.autoPlayAudio,
  reducedMotion: DEFAULT_MOBILE_FEEDBACK_PREFS.reducedMotion,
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
    let wordbooks: MobileWordbookOption[] = [];
    let activeBookId = 'kaoyan-cet6';
    let cardsById: Record<string, MoraFsrsCard> = seedStarterCards(nowMs);
    let notesById: Record<string, string> = {};
    let articles: MobileArticleItem[] = [];
    let auditLogs: MobileAuditLogItem[] = [];
    let reviewLogs: ReviewLogRecord[] = [];
    let completedToday = 0;
    let deviceId: DeviceId = DEFAULT_MOBILE_DEVICE_ID;
    let hlcSeq = 0;
    let feedbackPrefs: MobileFeedbackPrefs = { ...DEFAULT_MOBILE_FEEDBACK_PREFS };

    try {
      userDb = await ExpoDbExecutor.open('user.db', 'user');

      const savedPrefs = await userDb.queryOne<{ value_json: string }>(
        `SELECT value_json FROM user_settings WHERE key = 'local_ui_prefs' AND deleted_at IS NULL;`,
      );
      feedbackPrefs = parseMobileFeedbackPrefs(savedPrefs?.value_json);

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

      const savedBook = await userDb.queryOne<{ value_json: string }>(
        `SELECT value_json FROM user_settings WHERE key = 'active_book_id' AND deleted_at IS NULL;`,
      );
      if (savedBook?.value_json) {
        try {
          const parsedBook = JSON.parse(savedBook.value_json);
          if (typeof parsedBook === 'string' && parsedBook.length > 0) activeBookId = parsedBook;
        } catch {
          // keep default
        }
      }

      const snap = await loadMobileUserSnapshot(userDb, deviceId, nowMs);
      hlcSeq = snap.hlcSeq;
      clock = new HlcClock(deviceId, snap.maxHlc);
      reviewLogs = snap.reviewLogs;
      notesById = snap.notesById;
      articles = snap.articles;
      auditLogs = snap.auditLogs;
      completedToday = buildStudyCalendar(reviewLogs, { nowMs, weeks: 12 }).todayCompleted;
      if (Object.keys(snap.cardsById).length > 0) {
        cardsById = snap.cardsById;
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
        wordbooks = await loadMobileWordbooks(wordsDb, userDb, cardsById);
        if (wordbooks.length > 0 && !wordbooks.some((b) => b.id === activeBookId)) {
          activeBookId = wordbooks[0]?.id ?? activeBookId;
        }
        const loaded = await loadInitialMobileWords(wordsDb, userDb, cardsById, 60, activeBookId);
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
          await get().reloadFromUserDb('已同步最新学习记录');
        },
      });
      syncConfig = await activeMobileSync.loadConfig();
      syncStatus = await activeMobileSync.getStatus();

      appStateSub?.remove();
      appStateSub = AppState.addEventListener('change', (state) => {
        activeMobileSync?.handleAppStateChange(state);
      });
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
      wordbooks,
      activeBookId,
      installedPacks,
      userDb,
      wordsDb,
      words,
      wordsById: indexWords(words),
      cardsById,
      notesById,
      articles,
      auditLogs,
      reviewLogs,
      completedToday,
      hlcSeq,
      soundEffectsEnabled: feedbackPrefs.soundEffectsEnabled,
      hapticsEnabled: feedbackPrefs.hapticsEnabled,
      autoPlayAudio: feedbackPrefs.autoPlayAudio,
      reducedMotion: feedbackPrefs.reducedMotion,
      syncConfig,
      syncStatus,
      learnSession,
      reviewSession: createReviewSession(
        reviewIds.length > 0 ? reviewIds : words.slice(0, 10).map((w) => w.id),
        { requeueAgainInSession: true, requeueOffset: 2, nowMs },
      ),
    });
  },

  reloadFromUserDb: async (toastMsg) => {
    const s = get();
    if (!s.userDb) return;
    const nowMs = Date.now();
    const snap = await loadMobileUserSnapshot(s.userDb, s.deviceId, nowMs);
    clock = new HlcClock(s.deviceId, snap.maxHlc);
    const completedToday = buildStudyCalendar(snap.reviewLogs, { nowMs, weeks: 12 }).todayCompleted;
    const syncStatus = activeMobileSync ? await activeMobileSync.getStatus() : s.syncStatus;

    let words = s.words;
    let wordsById = s.wordsById;
    let wordbooks = s.wordbooks;
    if (s.wordsDb) {
      wordbooks = await loadMobileWordbooks(s.wordsDb, s.userDb, snap.cardsById);
      const refreshed = await loadInitialMobileWords(
        s.wordsDb,
        s.userDb,
        snap.cardsById,
        60,
        s.activeBookId,
      );
      if (refreshed.length > 0) {
        words = refreshed;
        wordsById = { ...s.wordsById, ...indexWords(refreshed) };
      }
    }

    set({
      words,
      wordsById,
      wordbooks,
      cardsById: Object.keys(snap.cardsById).length > 0 ? snap.cardsById : s.cardsById,
      notesById: snap.notesById,
      articles: snap.articles,
      auditLogs: snap.auditLogs,
      reviewLogs: snap.reviewLogs,
      hlcSeq: snap.hlcSeq,
      completedToday,
      syncStatus,
      toast: toastMsg ?? s.toast,
    });
  },

  closeWordsDbForReplace: async () => {
    const cur = get().wordsDb;
    if (cur) {
      await cur.close().catch(() => undefined);
      set({ wordsDb: null });
    }
  },

  reloadOfflineAssets: async (toastMsg, preferredBookId) => {
    const s = get();
    if (s.wordsDb) {
      await s.wordsDb.close().catch(() => undefined);
    }
    let wordsDb: DbExecutor | null = null;
    let words = s.words;
    let wordsSource = s.wordsSource;
    let wordsTotalInDb = s.wordsTotalInDb;
    let wordbooks = s.wordbooks;
    let activeBookId = preferredBookId ?? s.activeBookId;

    try {
      const wordsFile = new File(Paths.document, 'words.db');
      if (wordsFile.exists) {
        wordsDb = await ExpoDbExecutor.open('words.db', 'words', Paths.document.uri);
        const countRow = await wordsDb.queryOne<{ cnt: number }>(
          'SELECT COUNT(*) AS cnt FROM words;',
        );
        wordsTotalInDb = Number(countRow?.cnt ?? 0);
        wordbooks = await loadMobileWordbooks(wordsDb, s.userDb, s.cardsById);
        if (wordbooks.length > 0 && !wordbooks.some((b) => b.id === activeBookId)) {
          activeBookId = wordbooks[0]?.id ?? activeBookId;
        }
        if (preferredBookId && s.userDb) {
          await s.userDb
            .execute(
              `INSERT OR REPLACE INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
               VALUES ('active_book_id', ?, '', ?, NULL);`,
              [JSON.stringify(activeBookId), Date.now()],
            )
            .catch(() => undefined);
        }
        const loaded = await loadInitialMobileWords(
          wordsDb,
          s.userDb,
          s.cardsById,
          60,
          activeBookId,
        );
        if (loaded.length > 0) {
          words = loaded;
          wordsSource = 'words.db';
        }
      }
    } catch {
      wordsDb = null;
    }

    const installedPacks = await MoraAudio.listInstalledPacks().catch(() => []);
    const nextSeed = s.sessionSeed + 1;
    const nowMs = Date.now();
    const engine = createMoraFsrs6Engine({ desiredRetention: paceToDr(s.memoryPace) });
    const plan = buildDailyReviewQueue(Object.values(s.cardsById), engine, {
      nowMs,
      settings: { dailyReviewCap: DAILY_REVIEW_CAP, dailyNewGoal: DAILY_NEW_GOAL },
    });
    const wordSet = new Set(words.map((w) => w.id));
    const reviewIds = plan.queue.map((item) => item.card.word_id).filter((id) => wordSet.has(id));

    set({
      wordsDb,
      words,
      wordsById: indexWords(words),
      wordsSource,
      wordsTotalInDb,
      wordbooks,
      activeBookId,
      installedPacks,
      sessionSeed: nextSeed,
      learnSession: buildLearnSessionForWords(words, s.cardsById, nextSeed),
      reviewSession: createReviewSession(
        reviewIds.length > 0 ? reviewIds : words.slice(0, 10).map((w) => w.id),
        { requeueAgainInSession: true, requeueOffset: 2, nowMs },
      ),
      toast: toastMsg ?? s.toast,
    });
  },

  selectWordbook: async (bookId) => {
    const s = get();
    if (s.userDb) {
      await s.userDb
        .execute(
          `INSERT OR REPLACE INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
           VALUES ('active_book_id', ?, '', ?, NULL);`,
          [JSON.stringify(bookId), Date.now()],
        )
        .catch(() => undefined);
    }
    let words = s.words;
    if (s.wordsDb) {
      const loaded = await loadInitialMobileWords(s.wordsDb, s.userDb, s.cardsById, 60, bookId);
      if (loaded.length > 0) words = loaded;
    }
    const nextSeed = s.sessionSeed + 1;
    const nowMs = Date.now();
    const engine = createMoraFsrs6Engine({ desiredRetention: paceToDr(s.memoryPace) });
    const plan = buildDailyReviewQueue(Object.values(s.cardsById), engine, {
      nowMs,
      settings: { dailyReviewCap: DAILY_REVIEW_CAP, dailyNewGoal: DAILY_NEW_GOAL },
    });
    const wordSet = new Set(words.map((w) => w.id));
    const reviewIds = plan.queue.map((item) => item.card.word_id).filter((id) => wordSet.has(id));
    const chosen = s.wordbooks.find((b) => b.id === bookId);

    set({
      activeBookId: bookId,
      words,
      wordsById: indexWords(words),
      sessionSeed: nextSeed,
      learnSession: buildLearnSessionForWords(words, s.cardsById, nextSeed),
      reviewSession: createReviewSession(
        reviewIds.length > 0 ? reviewIds : words.slice(0, 10).map((w) => w.id),
        { requeueAgainInSession: true, requeueOffset: 2, nowMs },
      ),
      toast: chosen ? `已切换至「${chosen.name}」` : '已切换在学词书',
    });
  },

  removeAudioPack: async (packId) => {
    await deleteInstalledAudioPack(packId);
    const installedPacks = await MoraAudio.listInstalledPacks().catch(() => []);
    set({
      installedPacks,
      toast: '已移除离线语音包并释放空间',
    });
  },

  ensureWordHydrated: async (wordId) => {
    const s = get();
    const existing = s.wordsById[wordId];
    if (existing) return existing;

    const hydrated = await hydrateMobileWordById(s.wordsDb, s.userDb, wordId, s.cardsById);
    if (!hydrated) return null;
    set((prev) => ({
      wordsById: { ...prev.wordsById, [hydrated.id]: hydrated },
    }));
    return hydrated;
  },

  setMemoryPace: (pace) => set({ memoryPace: pace }),
  toggleAccentMode: () => set((s) => ({ accentMode: s.accentMode === 'us' ? 'uk' : 'us' })),
  toggleSyllablesOnReveal: () => set((s) => ({ showSyllablesOnReveal: !s.showSyllablesOnReveal })),
  setSoundEffectsEnabled: (enabled) => {
    set({ soundEffectsEnabled: enabled });
    const s = get();
    void persistLocalFeedbackPrefs(s.userDb, {
      soundEffectsEnabled: enabled,
      hapticsEnabled: s.hapticsEnabled,
      autoPlayAudio: s.autoPlayAudio,
      reducedMotion: s.reducedMotion,
    });
  },
  setHapticsEnabled: (enabled) => {
    set({ hapticsEnabled: enabled });
    const s = get();
    void persistLocalFeedbackPrefs(s.userDb, {
      soundEffectsEnabled: s.soundEffectsEnabled,
      hapticsEnabled: enabled,
      autoPlayAudio: s.autoPlayAudio,
      reducedMotion: s.reducedMotion,
    });
  },
  setAutoPlayAudio: (enabled) => {
    set({ autoPlayAudio: enabled });
    const s = get();
    void persistLocalFeedbackPrefs(s.userDb, {
      soundEffectsEnabled: s.soundEffectsEnabled,
      hapticsEnabled: s.hapticsEnabled,
      autoPlayAudio: enabled,
      reducedMotion: s.reducedMotion,
    });
  },
  setReducedMotion: (enabled) => {
    set({ reducedMotion: enabled });
    const s = get();
    void persistLocalFeedbackPrefs(s.userDb, {
      soundEffectsEnabled: s.soundEffectsEnabled,
      hapticsEnabled: s.hapticsEnabled,
      autoPlayAudio: s.autoPlayAudio,
      reducedMotion: enabled,
    });
  },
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
        const label = s.wordsById[eff.wordId]?.word ?? eff.wordId;
        toast = `已学会「${label}」`;
        await persistMobileCardEvent(s.userDb, reduced, env, {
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
        await persistMobileCardEvent(s.userDb, reduced, env);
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
        await persistMobileCardEvent(s.userDb, reduced, env, {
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
        await persistMobileCardEvent(s.userDb, reduced, env);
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

  setWordNote: (wordId, contentMd) => {
    set((s) => ({
      notesById: { ...s.notesById, [wordId]: contentMd },
    }));
    const cur = get();
    if (!cur.userDb || !isGlobalWordId(wordId)) return;

    if (noteSaveTimers[wordId]) clearTimeout(noteSaveTimers[wordId]);
    noteSaveTimers[wordId] = setTimeout(() => {
      delete noteSaveTimers[wordId];
      const latest = get();
      if (!latest.userDb) return;
      const nextSeq = latest.hlcSeq + 1;
      set({ hlcSeq: nextSeq });
      void persistMobileUserNote(latest.userDb, latest.deviceId, clock, nextSeq, wordId, contentMd)
        .then(() => activeMobileSync?.notifyLocalWrite())
        .catch(() => undefined);
    }, 650);
  },

  toggleMasterDerivation: async (wordId) => {
    const s = get();
    const isCurrentlyMastered =
      s.cardsById[wordId]?.is_mastered === 1 || s.derivationStatuses[wordId] === 'mastered';
    const nextStatus: WordStatus = isCurrentlyMastered ? 'learning' : 'mastered';

    set((prev) => ({
      derivationStatuses: { ...prev.derivationStatuses, [wordId]: nextStatus },
      toast: isCurrentlyMastered ? '已取消熟词标记' : '已标为熟词',
    }));

    if (!isGlobalWordId(wordId)) return;
    const nowMs = Date.now();
    const base = s.cardsById[wordId] ?? createNewFsrsCard(wordId);
    const nextSeq = s.hlcSeq + 1;
    const hlc = clock.tick(nowMs);
    const env: SyncEventEnvelope = {
      v: SYNC_PROTOCOL_VERSION,
      event_id: generateUuidV7(nowMs),
      device_id: s.deviceId,
      seq: nextSeq,
      type: isCurrentlyMastered ? 'card.unmastered' : 'card.mastered',
      entity_type: 'card',
      entity_id: wordId,
      hlc,
      event_time: nowMs,
      origin: 'user',
      payload: { source: 'derive_inline' },
    };
    const nextEvents = [...s.events, env];
    const engine = createMoraFsrs6Engine({ desiredRetention: paceToDr(s.memoryPace) });
    const reduced = reduceCardState(wordId, [env], buildRevertedMap(nextEvents), engine, {
      anchorCard: base,
    });

    set((prev) => ({
      cardsById: { ...prev.cardsById, [wordId]: reduced },
      events: nextEvents,
      hlcSeq: nextSeq,
    }));

    await persistMobileCardEvent(s.userDb, reduced, env);
    if (s.userDb) {
      void activeMobileSync?.notifyLocalWrite();
    }
  },

  markArticleRead: async (articleId) => {
    const s = get();
    const target = s.articles.find((a) => a.id === articleId);
    if (!target || target.isRead || target.isSample) return;

    set((prev) => ({
      articles: prev.articles.map((a) => (a.id === articleId ? { ...a, isRead: true } : a)),
    }));

    if (s.userDb) {
      const nextSeq = s.hlcSeq + 1;
      set({ hlcSeq: nextSeq });
      await persistMobileArticleRead(s.userDb, s.deviceId, clock, nextSeq, articleId).catch(
        () => undefined,
      );
      void activeMobileSync?.notifyLocalWrite();
    }
  },

  revertAuditOp: async (opId) => {
    const s = get();
    if (!s.userDb) return;
    const nextSeq = s.hlcSeq + 1;
    set({ hlcSeq: nextSeq });
    const res = await revertMobileAuditOp(s.userDb, s.deviceId, clock, nextSeq, opId);
    if (res.ok) {
      const msg =
        res.revertedCount === 0
          ? '涉及词条均已有新学习记录，无需撤回'
          : res.skippedCount > 0
            ? `已撤回 ${res.revertedCount} 项（跳过 ${res.skippedCount} 项已有新记录）`
            : `已撤回该次整理（${res.revertedCount} 项）`;
      await get().reloadFromUserDb(msg);
      void activeMobileSync?.notifyLocalWrite();
    }
  },

  applyDictationBoost: async (wordIds) => {
    const s = get();
    if (wordIds.length === 0) return;
    const nowMs = Date.now();
    const boostUntil = nowMs + DICTATION_BOOST_DAYS * DAY_MS;
    const engine = createMoraFsrs6Engine({ desiredRetention: paceToDr(s.memoryPace) });

    let cardsById = s.cardsById;
    let events = s.events;
    let hlcSeq = s.hlcSeq;

    for (const wid of wordIds) {
      const base = cardsById[wid] ?? createNewFsrsCard(wid);
      hlcSeq += 1;
      const hlc = clock.tick(nowMs);
      const env: SyncEventEnvelope = {
        v: SYNC_PROTOCOL_VERSION,
        event_id: generateUuidV7(nowMs),
        device_id: s.deviceId,
        seq: hlcSeq,
        type: 'card.boosted',
        entity_type: 'card',
        entity_id: wid,
        hlc,
        event_time: nowMs,
        origin: 'user',
        payload: {
          boost_until: boostUntil,
          source: 'dictation',
        },
      };
      events = [...events, env];
      const reduced = reduceCardState(wid, [env], buildRevertedMap(events), engine, {
        anchorCard: base,
      });
      cardsById = { ...cardsById, [wid]: reduced };
      await persistMobileCardEvent(s.userDb, reduced, env);
    }

    set({
      cardsById,
      events,
      hlcSeq,
      toast: `已将 ${wordIds.length} 个易错词加入近期重点复习`,
    });
    if (s.userDb) {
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
      targetId: word.numericId ?? undefined,
    });
  },

  speakText: async (text, accent) => {
    const s = get();
    await playWordOrExampleAudio({
      text,
      accent: accent ?? s.accentMode,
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

  stopSpeech: () => {
    stopWordOrExampleAudio();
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
