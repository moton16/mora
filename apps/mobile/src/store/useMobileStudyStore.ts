import {
  buildDailyReviewQueue,
  buildRevertedMap,
  buildStudyCalendar,
  CARD_STATE,
  chooseLoadAwareFuzz,
  clampDailyNewGoal,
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
  type MoraFsrs6Engine,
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
  type WordOrder,
} from '@mora/core';
import { validateImportedArticleMarkdown } from '@mora/core/article';
import {
  createMoraDictLookup,
  type MoraDictEntry,
  type MoraDictLookup,
  type MoraDictPackV1,
} from '@mora/core/dict';
import type { KnownWordLookupEntry, WordListParseResult, WordNoteRecord } from '@mora/core/domain';
import { File, Paths } from 'expo-file-system';
import { AppState } from 'react-native';
import { create } from 'zustand';
import { type InstalledMpackInfo, MoraAudio } from '../../modules/mora-native/src/index.ts';
import { playWordOrExampleAudio, stopWordOrExampleAudio } from '../audio/audioResolver.ts';
import type {
  MobileArticleItem,
  MobileAuditLogItem,
  MobileWordCard,
  MobileWordExample,
  WordStatus,
} from '../data/starterWords.ts';
import { ExpoDbExecutor } from '../db/expoDbExecutor.ts';
import {
  addWordToCustomWordbook,
  buildKnownWordLookupMap,
  createCustomWordbook,
  DEFAULT_MOBILE_PERSISTED_PREFS,
  deleteCustomWordbook,
  hydrateMobileWordById,
  hydrateMobileWordsByIds,
  importParsedWordListToBook,
  loadInitialMobileWords,
  loadMobilePersistedPrefs,
  loadMobileUserSnapshot,
  loadMobileWordbooks,
  type MobilePersistedPrefs,
  type MobileWordbookOption,
  persistMobileArticleRead,
  persistMobileCardEvent,
  persistMobileImportedArticle,
  persistMobileUserNote,
  persistScheduleQuotaEvent,
  persistSettingsPatchedEvent,
  renameCustomWordbook,
  revertMobileAuditOp,
  saveMobilePersistedPrefs,
} from '../db/mobileRepo.ts';
import {
  deleteByodDictPack,
  deleteInstalledAudioPack,
  loadAllByodDictPacks,
  saveByodDictPack,
} from '../sync/catalogDownload.ts';
import {
  DEFAULT_MOBILE_WEBDAV_URL,
  type MobileSyncConfig,
  type MobileSyncMode,
  MobileSyncService,
  type MobileTestConnectionResult,
} from '../sync/mobileSyncService.ts';
import { registerThemePersistListener, useMobileThemeStore } from '../theme/ThemeProvider.tsx';

export type MemoryPace = 'relaxed' | 'balanced' | 'solid';
export type NoteSaveState = 'idle' | 'saving' | 'saved' | 'error';

const DEFAULT_MOBILE_DEVICE_ID = 'mob-a1b2c3d4' as const;
const DICTATION_BOOST_DAYS = 7;

let clock = new HlcClock(DEFAULT_MOBILE_DEVICE_ID);
let activeMobileSync: MobileSyncService | null = null;
let appStateSub: { remove(): void } | null = null;
let byodLookups: MoraDictLookup[] = [];
const noteSaveTimers: Record<string, ReturnType<typeof setTimeout>> = {};
const pendingNoteContents: Record<string, string> = {};

export function paceToDesiredRetention(pace: MemoryPace): number {
  if (pace === 'relaxed') return 0.85;
  if (pace === 'solid') return 0.9;
  return 0.87;
}

function buildEngine(pace: MemoryPace, weights?: readonly number[] | null): MoraFsrs6Engine {
  const desiredRetention = paceToDesiredRetention(pace);
  if (weights && weights.length >= 21) {
    const vec = weights.slice(0, 21);
    if (vec.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      try {
        return createMoraFsrs6Engine({ desiredRetention, weights: vec, clipWeights: true });
      } catch {
        // fallback cleanly to default FSRS-6 weights
      }
    }
  }
  return createMoraFsrs6Engine({ desiredRetention });
}

function indexWords(words: readonly MobileWordCard[]): Record<string, MobileWordCard> {
  const map: Record<string, MobileWordCard> = {};
  for (const w of words) map[w.id] = w;
  return map;
}

function buildLearnSessionForWords(
  words: readonly MobileWordCard[],
  cardsById: Record<string, MoraFsrsCard>,
  groupSize: number,
  seed: number,
): LearnSessionState {
  const targetSize = Math.max(5, Math.min(30, groupSize));
  const unlearned = words.filter((w) => {
    const c = cardsById[w.id];
    return !c || (c.state === CARD_STATE.New && c.is_mastered === 0);
  });
  if (unlearned.length === 0) {
    return createLearnSession([], {
      requeueOffset: 2,
      advanceSpacing: 2,
      audioChoiceProbability: 0,
      seed,
    });
  }
  const pool = unlearned.slice(0, targetSize * 2);
  const spread = selectSpreadNewWords(
    pool.map((w) => ({
      wordId: w.id,
      word: w.word,
      familyRootId: w.familyRootId,
      etymSpreadKey: w.etymSpreadKey,
      source: w,
    })),
    Math.min(targetSize, pool.length),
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

function extractCurrentPrefs(s: MobileStudyState): MobilePersistedPrefs {
  const t = useMobileThemeStore.getState();
  const customThemesJson = t.themes
    .filter(
      (th) =>
        th.id !== 'paper-light' &&
        th.id !== 'dark-focus' &&
        th.id !== 'glass-warm' &&
        th.id !== 'glass-dusk',
    )
    .map((th) => JSON.stringify(th));

  return {
    themeId: t.activeThemeId,
    wallpaperId: t.wallpaperId,
    customWallpaperUri: t.customWallpaperUri,
    customWallpaperSample: t.customWallpaperSample,
    manualGlassAlpha: t.manualGlassAlpha,
    customThemesJson,
    memoryPace: s.memoryPace,
    accentMode: s.accentMode,
    showSyllablesOnReveal: s.showSyllablesOnReveal,
    groupSize: s.groupSize,
    wordSizeScale: s.wordSizeScale,
    autoPlayAudio: s.autoPlayAudio,
    soundEffectsEnabled: s.soundEffectsEnabled,
    hapticsEnabled: s.hapticsEnabled,
    reducedMotion: s.reducedMotion,
    activeBookId: s.activeBookId,
    dailyNewGoal: s.dailyNewGoal,
    dailyReviewCap: s.dailyReviewCap,
    freeStudyMode: s.freeStudyMode,
    wordOrder: s.wordOrder,
    onboardingCompleted: s.onboardingCompleted,
  };
}

interface MobileStudyState {
  initialized: boolean;
  bootstrapError: string | null;
  deviceId: DeviceId;
  wordsSource: 'empty' | 'words.db';
  wordsTotalInDb: number;
  wordbooks: MobileWordbookOption[];
  activeBookId: string;
  installedPacks: InstalledMpackInfo[];
  byodDicts: MoraDictPackV1[];
  userDb: DbExecutor | null;
  wordsDb: DbExecutor | null;

  words: MobileWordCard[];
  wordsById: Record<string, MobileWordCard>;
  cardsById: Record<string, MoraFsrsCard>;
  notesById: Record<string, string>;
  agentNotesById: Record<string, WordNoteRecord[]>;
  noteSaveStatus: Record<string, NoteSaveState>;
  derivationStatuses: Record<string, WordStatus>;
  articles: MobileArticleItem[];
  auditLogs: MobileAuditLogItem[];
  reviewLogs: ReviewLogRecord[];
  fsrsWeights: number[] | null;
  events: SyncEventEnvelope[];
  hlcSeq: number;
  completedToday: number;
  extraNewCount: number;

  // Fully persisted preferences & daily plan
  memoryPace: MemoryPace;
  accentMode: 'us' | 'uk';
  showSyllablesOnReveal: boolean;
  groupSize: number;
  wordSizeScale: number;
  soundEffectsEnabled: boolean;
  hapticsEnabled: boolean;
  autoPlayAudio: boolean;
  reducedMotion: boolean;
  dailyNewGoal: number;
  dailyReviewCap: number;
  freeStudyMode: boolean;
  wordOrder: WordOrder;
  onboardingCompleted: boolean;
  sessionSeed: number;

  syncConfig: MobileSyncConfig;
  syncStatus: SyncStatus | null;
  syncBusy: boolean;

  learnSession: LearnSessionState;
  reviewSession: ReviewSessionState;
  toast: string | null;

  bootstrap: () => Promise<void>;
  retryBootstrap: () => Promise<void>;
  reloadFromUserDb: (toastMsg?: string) => Promise<void>;
  closeWordsDbForReplace: () => Promise<void>;
  closeUserDbForRestore: () => Promise<void>;
  reloadOfflineAssets: (toastMsg?: string, preferredBookId?: string) => Promise<void>;
  selectWordbook: (bookId: string) => Promise<void>;
  removeAudioPack: (packId: string) => Promise<void>;
  ensureWordHydrated: (wordId: string) => Promise<MobileWordCard | null>;
  hydrateWordsBatch: (wordIds: readonly string[]) => Promise<MobileWordCard[]>;

  // Persisted settings & daily plan
  setMemoryPace: (pace: MemoryPace) => void;
  toggleAccentMode: () => void;
  toggleSyllablesOnReveal: () => void;
  setGroupSize: (size: number) => void;
  setWordSizeScale: (scale: number) => void;
  setSoundEffectsEnabled: (enabled: boolean) => void;
  setHapticsEnabled: (enabled: boolean) => void;
  setAutoPlayAudio: (enabled: boolean) => void;
  setReducedMotion: (enabled: boolean) => void;
  setDailyPlan: (plan: {
    dailyNewGoal?: number;
    dailyReviewCap?: number;
    freeStudyMode?: boolean;
    wordOrder?: WordOrder;
  }) => Promise<void>;
  completeOnboarding: (opts?: { bookId?: string }) => Promise<void>;
  addExtraNew: (delta: number) => void;

  // Sessions & card actions
  startLearn: () => void;
  startReview: () => Promise<void>;
  dispatchLearn: (action: LearnSessionAction) => Promise<void>;
  dispatchReview: (action: ReviewSessionAction) => Promise<void>;
  toggleStarWord: (wordId: GlobalWordId) => Promise<void>;
  undoMasteredWord: (wordId: GlobalWordId) => Promise<void>;
  setWordNote: (wordId: string, contentMd: string) => void;
  flushWordNote: (wordId: string) => Promise<void>;
  flushAllPendingNotes: () => Promise<void>;
  adoptAgentNote: (wordId: string, contentMd: string) => Promise<void>;
  toggleMasterDerivation: (wordId: string) => Promise<void>;

  // Articles & audit
  markArticleRead: (articleId: string) => Promise<void>;
  importArticleMarkdown: (input: {
    title?: string;
    contentMd: string;
    articleType?: MobileArticleItem['articleType'];
  }) => Promise<{
    ok: boolean;
    errors?: string[];
    warnings?: string[];
    article?: MobileArticleItem;
  }>;
  revertAuditOp: (opId: string) => Promise<void>;
  applyDictationBoost: (wordIds: readonly GlobalWordId[]) => Promise<void>;

  // Custom wordbooks & import
  getKnownWordLookup: () => Promise<Map<string, KnownWordLookupEntry>>;
  createWordbook: (name: string, description?: string) => Promise<string | null>;
  renameWordbook: (bookId: string, newName: string) => Promise<void>;
  deleteWordbook: (bookId: string) => Promise<void>;
  addWordToWordbook: (bookId: string, wordId: GlobalWordId) => Promise<void>;
  importWordListToBook: (
    bookId: string,
    parsed: WordListParseResult,
  ) => Promise<{ addedCount: number; createdCustomCount: number }>;
  createWordbookFromStarred: (name?: string) => Promise<string | null>;

  // BYOD local dictionaries
  importByodDictJson: (rawJson: string) => Promise<MoraDictPackV1>;
  removeByodDict: (id: string) => void;
  lookupByodDict: (query: string) => Array<{ dictName: string; entry: MoraDictEntry }>;

  // Audio & speech
  speakWord: (word: MobileWordCard, accent?: 'us' | 'uk') => Promise<void>;
  speakText: (text: string, accent?: 'us' | 'uk') => Promise<void>;
  speakExample: (word: MobileWordCard, example?: MobileWordExample) => Promise<void>;
  stopSpeech: () => void;

  // Cloud sync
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
  showToast: (msg: string) => void;
  clearToast: () => void;
}

function rebuildByodLookups(packs: readonly MoraDictPackV1[]): void {
  byodLookups = packs.map((p) => createMoraDictLookup(p));
}

function computePlan(state: {
  cardsById: Record<string, MoraFsrsCard>;
  memoryPace: MemoryPace;
  fsrsWeights: number[] | null;
  dailyReviewCap: number;
  dailyNewGoal: number;
  freeStudyMode: boolean;
  wordOrder: WordOrder;
  extraNewCount: number;
}): DailyQueuePlan {
  const engine = buildEngine(state.memoryPace, state.fsrsWeights);
  return buildDailyReviewQueue(Object.values(state.cardsById), engine, {
    nowMs: Date.now(),
    settings: {
      ...DEFAULT_SCHEDULER_SETTINGS,
      dailyReviewCap: state.dailyReviewCap,
      dailyNewGoal: state.dailyNewGoal,
      desiredRetention: paceToDesiredRetention(state.memoryPace),
      freeStudyMode: state.freeStudyMode,
      wordOrder: state.wordOrder,
    },
    softOverrideNewCount: state.extraNewCount,
  });
}

async function persistSettingsChange(
  get: () => MobileStudyState,
  set: (partial: Partial<MobileStudyState>) => void,
  syncPatch?: Record<string, unknown>,
): Promise<void> {
  const s = get();
  if (!s.userDb) return;
  try {
    await saveMobilePersistedPrefs(s.userDb, extractCurrentPrefs(s));
    if (syncPatch && Object.keys(syncPatch).length > 0) {
      const nextSeq = get().hlcSeq + 1;
      set({ hlcSeq: nextSeq });
      await persistSettingsPatchedEvent(s.userDb, s.deviceId, clock, nextSeq, syncPatch);
      void activeMobileSync?.notifyLocalWrite();
    }
  } catch (err) {
    set({
      toast: `保存设置失败：${err instanceof Error ? err.message : '请检查存储空间'}`,
    });
  }
}

export const useMobileStudyStore = create<MobileStudyState>((set, get) => ({
  initialized: false,
  bootstrapError: null,
  deviceId: DEFAULT_MOBILE_DEVICE_ID,
  wordsSource: 'empty',
  wordsTotalInDb: 0,
  wordbooks: [],
  activeBookId: DEFAULT_MOBILE_PERSISTED_PREFS.activeBookId,
  installedPacks: [],
  byodDicts: [],
  userDb: null,
  wordsDb: null,

  // ZERO fake seeded cards or fake articles on real empty databases!
  words: [],
  wordsById: {},
  cardsById: {},
  notesById: {},
  agentNotesById: {},
  noteSaveStatus: {},
  derivationStatuses: {},
  articles: [],
  auditLogs: [],
  reviewLogs: [],
  fsrsWeights: null,
  events: [],
  hlcSeq: 0,
  completedToday: 0,
  extraNewCount: 0,

  memoryPace: DEFAULT_MOBILE_PERSISTED_PREFS.memoryPace,
  accentMode: DEFAULT_MOBILE_PERSISTED_PREFS.accentMode,
  showSyllablesOnReveal: DEFAULT_MOBILE_PERSISTED_PREFS.showSyllablesOnReveal,
  groupSize: DEFAULT_MOBILE_PERSISTED_PREFS.groupSize,
  wordSizeScale: DEFAULT_MOBILE_PERSISTED_PREFS.wordSizeScale,
  soundEffectsEnabled: DEFAULT_MOBILE_PERSISTED_PREFS.soundEffectsEnabled,
  hapticsEnabled: DEFAULT_MOBILE_PERSISTED_PREFS.hapticsEnabled,
  autoPlayAudio: DEFAULT_MOBILE_PERSISTED_PREFS.autoPlayAudio,
  reducedMotion: DEFAULT_MOBILE_PERSISTED_PREFS.reducedMotion,
  dailyNewGoal: DEFAULT_MOBILE_PERSISTED_PREFS.dailyNewGoal,
  dailyReviewCap: DEFAULT_MOBILE_PERSISTED_PREFS.dailyReviewCap,
  freeStudyMode: DEFAULT_MOBILE_PERSISTED_PREFS.freeStudyMode,
  wordOrder: DEFAULT_MOBILE_PERSISTED_PREFS.wordOrder,
  onboardingCompleted: DEFAULT_MOBILE_PERSISTED_PREFS.onboardingCompleted,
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

  learnSession: createLearnSession([]),
  reviewSession: createReviewSession([]),
  toast: null,

  bootstrap: async () => {
    if (get().initialized) return;
    const nowMs = Date.now();
    let userDb: DbExecutor | null = null;
    let wordsDb: DbExecutor | null = null;
    let bootstrapError: string | null = null;

    let words: MobileWordCard[] = [];
    let wordsSource: 'empty' | 'words.db' = 'empty';
    let wordsTotalInDb = 0;
    let wordbooks: MobileWordbookOption[] = [];
    let cardsById: Record<string, MoraFsrsCard> = {};
    let notesById: Record<string, string> = {};
    let agentNotesById: Record<string, WordNoteRecord[]> = {};
    let articles: MobileArticleItem[] = [];
    let auditLogs: MobileAuditLogItem[] = [];
    let reviewLogs: ReviewLogRecord[] = [];
    let fsrsWeights: number[] | null = null;
    let completedToday = 0;
    let deviceId: DeviceId = DEFAULT_MOBILE_DEVICE_ID;
    let hlcSeq = 0;
    let prefs: MobilePersistedPrefs = { ...DEFAULT_MOBILE_PERSISTED_PREFS };

    try {
      userDb = await ExpoDbExecutor.open('user.db', 'user');
      prefs = await loadMobilePersistedPrefs(userDb);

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
        await userDb.execute(
          `INSERT OR REPLACE INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
           VALUES ('mobile_device_id', ?, '', ?, NULL);`,
          [JSON.stringify(deviceId), nowMs],
        );
      }

      // Hydrate ThemeProvider before rendering user screens
      useMobileThemeStore.getState().hydrateThemePrefs({
        activeThemeId: prefs.themeId,
        wallpaperId: prefs.wallpaperId,
        customWallpaperUri: prefs.customWallpaperUri,
        customWallpaperSample: prefs.customWallpaperSample,
        manualGlassAlpha: prefs.manualGlassAlpha,
        customThemesJson: prefs.customThemesJson,
      });

      const snap = await loadMobileUserSnapshot(userDb, deviceId, nowMs);
      hlcSeq = snap.hlcSeq;
      clock = new HlcClock(deviceId, snap.maxHlc);
      cardsById = snap.cardsById;
      reviewLogs = snap.reviewLogs;
      notesById = snap.notesById;
      agentNotesById = snap.agentNotesById;
      articles = snap.articles;
      auditLogs = snap.auditLogs;
      fsrsWeights = snap.fsrsWeights;
      completedToday = buildStudyCalendar(reviewLogs, { nowMs, weeks: 12 }).todayCompleted;
    } catch (err) {
      userDb = null;
      bootstrapError = `打开本地学习数据库失败：${err instanceof Error ? err.message : String(err)}`;
    }

    try {
      const wordsFile = new File(Paths.document, 'words.db');
      if (wordsFile.exists) {
        wordsDb = await ExpoDbExecutor.open('words.db', 'words', Paths.document.uri);
        const countRow = await wordsDb.queryOne<{ cnt: number }>(
          'SELECT COUNT(*) AS cnt FROM words;',
        );
        wordsTotalInDb = Number(countRow?.cnt ?? 0);
        wordsSource = 'words.db';
      }
    } catch (err) {
      wordsDb = null;
      bootstrapError =
        bootstrapError ??
        `打开离线词典失败：${err instanceof Error ? err.message : String(err)}，请在设置重新下载`;
    }

    wordbooks = await loadMobileWordbooks(wordsDb, userDb, cardsById).catch(() => []);
    let activeBookId = prefs.activeBookId;
    if (wordbooks.length > 0 && !wordbooks.some((b) => b.id === activeBookId)) {
      activeBookId = wordbooks[0]?.id ?? activeBookId;
    }

    // Build real due queue FIRST so exact review cards are hydrated (no 30-word cap!)
    const plan = computePlan({
      cardsById,
      memoryPace: prefs.memoryPace,
      fsrsWeights,
      dailyReviewCap: prefs.dailyReviewCap,
      dailyNewGoal: prefs.dailyNewGoal,
      freeStudyMode: prefs.freeStudyMode,
      wordOrder: prefs.wordOrder,
      extraNewCount: 0,
    });
    const requiredReviewIds = plan.queue.map((item) => item.card.word_id);

    if (wordsDb || userDb) {
      try {
        words = await loadInitialMobileWords(wordsDb, userDb, cardsById, {
          bookId: activeBookId,
          newLimit: Math.max(60, prefs.groupSize * 3, prefs.dailyNewGoal),
          wordOrder: prefs.wordOrder,
          randomSeed: 1,
          requiredReviewIds,
        });
      } catch (err) {
        bootstrapError =
          bootstrapError ?? `加载词表失败：${err instanceof Error ? err.message : String(err)}`;
      }
    }

    const byodDicts = await loadAllByodDictPacks().catch(() => []);
    rebuildByodLookups(byodDicts);

    // Wire ThemeProvider edits straight into SQLite + sync events
    registerThemePersistListener((themeSnap) => {
      void persistSettingsChange(get, set, {
        themeId: themeSnap.activeThemeId,
        wallpaperId: themeSnap.wallpaperId,
        glassAlpha: themeSnap.manualGlassAlpha ?? 0.72,
      });
    });

    let syncConfig = get().syncConfig;
    let syncStatus: SyncStatus | null = null;
    if (userDb) {
      activeMobileSync?.dispose();
      activeMobileSync = new MobileSyncService({
        userDb,
        deviceId,
        getDesiredRetention: () => paceToDesiredRetention(get().memoryPace),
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
    const wordMap = indexWords(words);
    const hydratedReviewIds = requiredReviewIds.filter((id) => Boolean(wordMap[id]));
    const learnSession = buildLearnSessionForWords(words, cardsById, prefs.groupSize, 2);

    set({
      initialized: true,
      bootstrapError,
      deviceId,
      wordsSource,
      wordsTotalInDb,
      wordbooks,
      activeBookId,
      installedPacks,
      byodDicts,
      userDb,
      wordsDb,
      words,
      wordsById: wordMap,
      cardsById,
      notesById,
      agentNotesById,
      articles,
      auditLogs,
      reviewLogs,
      fsrsWeights,
      completedToday,
      hlcSeq,
      memoryPace: prefs.memoryPace,
      accentMode: prefs.accentMode,
      showSyllablesOnReveal: prefs.showSyllablesOnReveal,
      groupSize: prefs.groupSize,
      wordSizeScale: prefs.wordSizeScale,
      soundEffectsEnabled: prefs.soundEffectsEnabled,
      hapticsEnabled: prefs.hapticsEnabled,
      autoPlayAudio: prefs.autoPlayAudio,
      reducedMotion: prefs.reducedMotion,
      dailyNewGoal: prefs.dailyNewGoal,
      dailyReviewCap: prefs.dailyReviewCap,
      freeStudyMode: prefs.freeStudyMode,
      wordOrder: prefs.wordOrder,
      onboardingCompleted: prefs.onboardingCompleted,
      syncConfig,
      syncStatus,
      learnSession,
      reviewSession: createReviewSession(hydratedReviewIds, {
        requeueAgainInSession: true,
        requeueOffset: 2,
        nowMs,
      }),
    });
  },

  retryBootstrap: async () => {
    set({ initialized: false, bootstrapError: null });
    await get().bootstrap();
  },

  reloadFromUserDb: async (toastMsg) => {
    const s = get();
    if (!s.userDb) return;
    const nowMs = Date.now();
    const snap = await loadMobileUserSnapshot(s.userDb, s.deviceId, nowMs);
    clock = new HlcClock(s.deviceId, snap.maxHlc);
    const completedToday = buildStudyCalendar(snap.reviewLogs, { nowMs, weeks: 12 }).todayCompleted;
    const syncStatus = activeMobileSync ? await activeMobileSync.getStatus() : s.syncStatus;
    const wordbooks = await loadMobileWordbooks(s.wordsDb, s.userDb, snap.cardsById);

    const plan = computePlan({
      cardsById: snap.cardsById,
      memoryPace: s.memoryPace,
      fsrsWeights: snap.fsrsWeights ?? s.fsrsWeights,
      dailyReviewCap: s.dailyReviewCap,
      dailyNewGoal: s.dailyNewGoal,
      freeStudyMode: s.freeStudyMode,
      wordOrder: s.wordOrder,
      extraNewCount: s.extraNewCount,
    });
    const requiredReviewIds = plan.queue.map((i) => i.card.word_id);

    let words = s.words;
    let wordsById = s.wordsById;
    if (s.wordsDb || s.userDb) {
      const refreshed = await loadInitialMobileWords(s.wordsDb, s.userDb, snap.cardsById, {
        bookId: s.activeBookId,
        newLimit: Math.max(60, s.groupSize * 3, s.dailyNewGoal),
        wordOrder: s.wordOrder,
        randomSeed: s.sessionSeed,
        requiredReviewIds,
      });
      words = refreshed;
      wordsById = { ...s.wordsById, ...indexWords(refreshed) };
    }

    set({
      words,
      wordsById,
      wordbooks,
      cardsById: snap.cardsById,
      notesById: snap.notesById,
      agentNotesById: snap.agentNotesById,
      articles: snap.articles,
      auditLogs: snap.auditLogs,
      reviewLogs: snap.reviewLogs,
      fsrsWeights: snap.fsrsWeights ?? s.fsrsWeights,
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

  closeUserDbForRestore: async () => {
    activeMobileSync?.dispose();
    activeMobileSync = null;
    const cur = get().userDb;
    if (cur) {
      await cur.close().catch(() => undefined);
      set({ userDb: null });
    }
  },

  reloadOfflineAssets: async (toastMsg, preferredBookId) => {
    const s = get();
    if (s.wordsDb) {
      await s.wordsDb.close().catch(() => undefined);
    }
    let wordsDb: DbExecutor | null = null;
    let words: MobileWordCard[] = [];
    let wordsSource: 'empty' | 'words.db' = 'empty';
    let wordsTotalInDb = 0;
    let activeBookId = preferredBookId ?? s.activeBookId;

    try {
      const wordsFile = new File(Paths.document, 'words.db');
      if (wordsFile.exists) {
        wordsDb = await ExpoDbExecutor.open('words.db', 'words', Paths.document.uri);
        const countRow = await wordsDb.queryOne<{ cnt: number }>(
          'SELECT COUNT(*) AS cnt FROM words;',
        );
        wordsTotalInDb = Number(countRow?.cnt ?? 0);
        wordsSource = 'words.db';
      }
    } catch (err) {
      wordsDb = null;
      set({
        toast: `读取离线词典失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }

    const wordbooks = await loadMobileWordbooks(wordsDb, s.userDb, s.cardsById);
    if (wordbooks.length > 0 && !wordbooks.some((b) => b.id === activeBookId)) {
      activeBookId = wordbooks[0]?.id ?? activeBookId;
    }

    const plan = computePlan({
      cardsById: s.cardsById,
      memoryPace: s.memoryPace,
      fsrsWeights: s.fsrsWeights,
      dailyReviewCap: s.dailyReviewCap,
      dailyNewGoal: s.dailyNewGoal,
      freeStudyMode: s.freeStudyMode,
      wordOrder: s.wordOrder,
      extraNewCount: s.extraNewCount,
    });
    const requiredReviewIds = plan.queue.map((item) => item.card.word_id);

    if (wordsDb || s.userDb) {
      words = await loadInitialMobileWords(wordsDb, s.userDb, s.cardsById, {
        bookId: activeBookId,
        newLimit: Math.max(60, s.groupSize * 3, s.dailyNewGoal),
        wordOrder: s.wordOrder,
        randomSeed: s.sessionSeed + 1,
        requiredReviewIds,
      });
    }

    const installedPacks = await MoraAudio.listInstalledPacks().catch(() => []);
    const nextSeed = s.sessionSeed + 1;
    const wordMap = indexWords(words);
    const hydratedReviewIds = requiredReviewIds.filter((id) => Boolean(wordMap[id]));

    set({
      wordsDb,
      words,
      wordsById: wordMap,
      wordsSource,
      wordsTotalInDb,
      wordbooks,
      activeBookId,
      installedPacks,
      sessionSeed: nextSeed,
      bootstrapError: null,
      learnSession: buildLearnSessionForWords(words, s.cardsById, s.groupSize, nextSeed),
      reviewSession: createReviewSession(hydratedReviewIds, {
        requeueAgainInSession: true,
        requeueOffset: 2,
        nowMs: Date.now(),
      }),
      toast: toastMsg ?? s.toast,
    });
    if (preferredBookId) {
      void persistSettingsChange(get, set, { activeBookId });
    }
  },

  selectWordbook: async (bookId) => {
    const s = get();
    const nextSeed = s.sessionSeed + 1;
    const plan = computePlan({
      cardsById: s.cardsById,
      memoryPace: s.memoryPace,
      fsrsWeights: s.fsrsWeights,
      dailyReviewCap: s.dailyReviewCap,
      dailyNewGoal: s.dailyNewGoal,
      freeStudyMode: s.freeStudyMode,
      wordOrder: s.wordOrder,
      extraNewCount: s.extraNewCount,
    });
    const requiredReviewIds = plan.queue.map((i) => i.card.word_id);

    let words = s.words;
    if (s.wordsDb || s.userDb) {
      words = await loadInitialMobileWords(s.wordsDb, s.userDb, s.cardsById, {
        bookId,
        newLimit: Math.max(60, s.groupSize * 3, s.dailyNewGoal),
        wordOrder: s.wordOrder,
        randomSeed: nextSeed,
        requiredReviewIds,
      });
    }
    const wordMap = indexWords(words);
    const hydratedReviewIds = requiredReviewIds.filter((id) => Boolean(wordMap[id]));
    const chosen = s.wordbooks.find((b) => b.id === bookId);

    set({
      activeBookId: bookId,
      words,
      wordsById: wordMap,
      sessionSeed: nextSeed,
      learnSession: buildLearnSessionForWords(words, s.cardsById, s.groupSize, nextSeed),
      reviewSession: createReviewSession(hydratedReviewIds, {
        requeueAgainInSession: true,
        requeueOffset: 2,
        nowMs: Date.now(),
      }),
      toast: chosen ? `已切换至「${chosen.name}」` : '已切换在学词书',
    });
    await persistSettingsChange(get, set, { activeBookId: bookId });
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

  hydrateWordsBatch: async (wordIds) => {
    const s = get();
    const missing = wordIds.filter((id) => !s.wordsById[id]);
    if (missing.length > 0 && (s.wordsDb || s.userDb)) {
      const fetched = await hydrateMobileWordsByIds(s.wordsDb, s.userDb, missing, s.cardsById);
      if (fetched.length > 0) {
        set((prev) => ({
          wordsById: { ...prev.wordsById, ...indexWords(fetched) },
        }));
      }
    }
    const latestMap = get().wordsById;
    return wordIds.map((id) => latestMap[id]).filter((w): w is MobileWordCard => Boolean(w));
  },

  setMemoryPace: (pace) => {
    set({ memoryPace: pace });
    void persistSettingsChange(get, set, { memoryPace: pace });
  },

  toggleAccentMode: () => {
    const next = get().accentMode === 'us' ? 'uk' : 'us';
    set({ accentMode: next });
    void persistSettingsChange(get, set, { accentMode: next });
  },

  toggleSyllablesOnReveal: () => {
    const next = !get().showSyllablesOnReveal;
    set({ showSyllablesOnReveal: next });
    void persistSettingsChange(get, set, { showSyllablesOnReveal: next });
  },

  setGroupSize: (size) => {
    const clamped = Math.max(5, Math.min(30, Math.round(size)));
    set({ groupSize: clamped });
    void persistSettingsChange(get, set, { groupSize: clamped });
  },

  setWordSizeScale: (scale) => {
    const clamped = Math.max(0.8, Math.min(1.4, Math.round(scale * 100) / 100));
    set({ wordSizeScale: clamped });
    void persistSettingsChange(get, set, { wordSizeScale: clamped });
  },

  setSoundEffectsEnabled: (enabled) => {
    set({ soundEffectsEnabled: enabled });
    void persistSettingsChange(get, set);
  },

  setHapticsEnabled: (enabled) => {
    set({ hapticsEnabled: enabled });
    void persistSettingsChange(get, set);
  },

  setAutoPlayAudio: (enabled) => {
    set({ autoPlayAudio: enabled });
    void persistSettingsChange(get, set, { autoPlayAudio: enabled });
  },

  setReducedMotion: (enabled) => {
    set({ reducedMotion: enabled });
    void persistSettingsChange(get, set);
  },

  setDailyPlan: async (patch) => {
    const s = get();
    const dailyNewGoal =
      patch.dailyNewGoal !== undefined ? clampDailyNewGoal(patch.dailyNewGoal) : s.dailyNewGoal;
    const dailyReviewCap =
      patch.dailyReviewCap !== undefined
        ? Math.max(10, Math.min(500, Math.round(patch.dailyReviewCap)))
        : s.dailyReviewCap;
    const freeStudyMode = patch.freeStudyMode ?? s.freeStudyMode;
    const wordOrder = patch.wordOrder ?? s.wordOrder;
    const orderChanged = wordOrder !== s.wordOrder;

    set({
      dailyNewGoal,
      dailyReviewCap,
      freeStudyMode,
      wordOrder,
    });

    if (s.userDb) {
      await saveMobilePersistedPrefs(s.userDb, extractCurrentPrefs(get()));
      const nextSeq = get().hlcSeq + 1;
      set({ hlcSeq: nextSeq });
      await persistScheduleQuotaEvent(s.userDb, s.deviceId, clock, nextSeq, {
        dailyNewGoal,
        dailyReviewCap,
        desiredRetention: paceToDesiredRetention(get().memoryPace),
        freeStudyMode,
        wordOrder,
      });
      void activeMobileSync?.notifyLocalWrite();
    }

    if (orderChanged && (s.wordsDb || s.userDb)) {
      const nextSeed = s.sessionSeed + 1;
      const plan = computePlan({
        cardsById: s.cardsById,
        memoryPace: s.memoryPace,
        fsrsWeights: s.fsrsWeights,
        dailyReviewCap,
        dailyNewGoal,
        freeStudyMode,
        wordOrder,
        extraNewCount: s.extraNewCount,
      });
      const requiredReviewIds = plan.queue.map((i) => i.card.word_id);
      const refreshed = await loadInitialMobileWords(s.wordsDb, s.userDb, s.cardsById, {
        bookId: s.activeBookId,
        newLimit: Math.max(60, s.groupSize * 3, dailyNewGoal),
        wordOrder,
        randomSeed: nextSeed,
        requiredReviewIds,
      });
      set({
        words: refreshed,
        wordsById: { ...s.wordsById, ...indexWords(refreshed) },
        sessionSeed: nextSeed,
        learnSession: buildLearnSessionForWords(refreshed, s.cardsById, s.groupSize, nextSeed),
      });
    }
  },

  completeOnboarding: async (opts) => {
    set({ onboardingCompleted: true });
    if (opts?.bookId && opts.bookId !== get().activeBookId) {
      await get().selectWordbook(opts.bookId);
    }
    await persistSettingsChange(get, set, { onboardingCompleted: true });
  },

  addExtraNew: (delta) => set((s) => ({ extraNewCount: s.extraNewCount + delta })),

  startLearn: () => {
    const s = get();
    const nextSeed = s.sessionSeed + 1;
    set({
      sessionSeed: nextSeed,
      learnSession: buildLearnSessionForWords(s.words, s.cardsById, s.groupSize, nextSeed),
    });
  },

  startReview: async () => {
    const s = get();
    const nowMs = Date.now();
    const plan = computePlan({
      cardsById: s.cardsById,
      memoryPace: s.memoryPace,
      fsrsWeights: s.fsrsWeights,
      dailyReviewCap: s.dailyReviewCap,
      dailyNewGoal: s.dailyNewGoal,
      freeStudyMode: s.freeStudyMode,
      wordOrder: s.wordOrder,
      extraNewCount: s.extraNewCount,
    });
    const reviewIds = plan.queue.map((item) => item.card.word_id);

    // Zero fake fallback when review queue is empty!
    if (reviewIds.length === 0) {
      set({
        reviewSession: createReviewSession([], { nowMs }),
        toast: '今日暂无待复习词条',
      });
      return;
    }

    await get().hydrateWordsBatch(reviewIds);
    const wordMap = get().wordsById;
    const validIds = reviewIds.filter((id) => Boolean(wordMap[id]));

    set({
      reviewSession: createReviewSession(validIds, {
        requeueAgainInSession: true,
        requeueOffset: 2,
        nowMs,
      }),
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
    const engine = buildEngine(s.memoryPace, s.fsrsWeights);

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
        try {
          await persistMobileCardEvent(s.userDb, reduced, env, {
            rating: eff.rating,
            usedHint: 0,
            mode: 'learn',
            fuzzOffsetDays: fuzz.fuzzOffsetDays,
          });
          wroteDb = true;
        } catch (err) {
          toast = `保存学习记录失败：${err instanceof Error ? err.message : '请重试'}`;
        }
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
        try {
          await persistMobileCardEvent(s.userDb, reduced, env);
          wroteDb = true;
        } catch (err) {
          toast = `更新熟词状态失败：${err instanceof Error ? err.message : '请重试'}`;
        }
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
    const engine = buildEngine(s.memoryPace, s.fsrsWeights);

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
        try {
          await persistMobileCardEvent(s.userDb, reduced, env, {
            rating: eff.rating,
            usedHint: eff.usedHint,
            mode: 'review',
            elapsedMs: eff.elapsedMs,
            fuzzOffsetDays: fuzz.fuzzOffsetDays,
          });
          wroteDb = true;
        } catch (err) {
          toast = `保存复习记录失败：${err instanceof Error ? err.message : '请重试'}`;
        }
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
        try {
          await persistMobileCardEvent(s.userDb, reduced, env);
          wroteDb = true;
        } catch (err) {
          toast = `标熟保存失败：${err instanceof Error ? err.message : '请重试'}`;
        }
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

  toggleStarWord: async (wordId) => {
    const s = get();
    if (!isGlobalWordId(wordId)) return;
    const base = s.cardsById[wordId] ?? createNewFsrsCard(wordId);
    const nextStarred = base.is_starred !== 1;
    const nowMs = Date.now();
    const nextSeq = s.hlcSeq + 1;
    const hlc = clock.tick(nowMs);
    const env: SyncEventEnvelope = {
      v: SYNC_PROTOCOL_VERSION,
      event_id: generateUuidV7(nowMs),
      device_id: s.deviceId,
      seq: nextSeq,
      type: nextStarred ? 'card.starred' : 'card.unstarred',
      entity_type: 'card',
      entity_id: wordId,
      hlc,
      event_time: nowMs,
      origin: 'user',
      payload: { source: 'card_top' },
    };
    const nextEvents = [...s.events, env];
    const engine = buildEngine(s.memoryPace, s.fsrsWeights);
    const reduced = reduceCardState(wordId, [env], buildRevertedMap(nextEvents), engine, {
      anchorCard: base,
    });
    set((prev) => ({
      cardsById: { ...prev.cardsById, [wordId]: reduced },
      events: nextEvents,
      hlcSeq: nextSeq,
      toast: nextStarred ? '已收藏至生词本' : '已取消收藏',
    }));
    try {
      await persistMobileCardEvent(s.userDb, reduced, env);
      void activeMobileSync?.notifyLocalWrite();
    } catch (err) {
      set({ toast: `收藏保存失败：${err instanceof Error ? err.message : '请重试'}` });
    }
  },

  undoMasteredWord: async (wordId) => {
    const s = get();
    if (!isGlobalWordId(wordId)) return;
    const base = s.cardsById[wordId] ?? createNewFsrsCard(wordId);
    const nowMs = Date.now();
    const nextSeq = s.hlcSeq + 1;
    const hlc = clock.tick(nowMs);
    const env: SyncEventEnvelope = {
      v: SYNC_PROTOCOL_VERSION,
      event_id: generateUuidV7(nowMs),
      device_id: s.deviceId,
      seq: nextSeq,
      type: 'card.unmastered',
      entity_type: 'card',
      entity_id: wordId,
      hlc,
      event_time: nowMs,
      origin: 'user',
      payload: { source: 'card_top' },
    };
    const nextEvents = [...s.events, env];
    const engine = buildEngine(s.memoryPace, s.fsrsWeights);
    const reduced = reduceCardState(wordId, [env], buildRevertedMap(nextEvents), engine, {
      anchorCard: base,
    });
    set((prev) => ({
      cardsById: { ...prev.cardsById, [wordId]: reduced },
      derivationStatuses: { ...prev.derivationStatuses, [wordId]: 'learning' },
      events: nextEvents,
      hlcSeq: nextSeq,
      toast: '已取消熟词标记',
    }));
    try {
      await persistMobileCardEvent(s.userDb, reduced, env);
      void activeMobileSync?.notifyLocalWrite();
    } catch (err) {
      set({ toast: `撤销标熟失败：${err instanceof Error ? err.message : '请重试'}` });
    }
  },

  setWordNote: (wordId, contentMd) => {
    pendingNoteContents[wordId] = contentMd;
    set((s) => ({
      notesById: { ...s.notesById, [wordId]: contentMd },
      noteSaveStatus: { ...s.noteSaveStatus, [wordId]: 'saving' },
    }));
    const cur = get();
    if (!cur.userDb || !isGlobalWordId(wordId)) return;

    if (noteSaveTimers[wordId]) clearTimeout(noteSaveTimers[wordId]);
    noteSaveTimers[wordId] = setTimeout(() => {
      void get().flushWordNote(wordId);
    }, 500);
  },

  flushWordNote: async (wordId) => {
    if (noteSaveTimers[wordId]) {
      clearTimeout(noteSaveTimers[wordId]);
      delete noteSaveTimers[wordId];
    }
    const contentMd = pendingNoteContents[wordId];
    if (contentMd === undefined) return;
    delete pendingNoteContents[wordId];

    const latest = get();
    if (!latest.userDb || !isGlobalWordId(wordId)) return;
    const nextSeq = latest.hlcSeq + 1;
    set({ hlcSeq: nextSeq });
    try {
      await persistMobileUserNote(
        latest.userDb,
        latest.deviceId,
        clock,
        nextSeq,
        wordId,
        contentMd,
      );
      set((s) => ({
        noteSaveStatus: { ...s.noteSaveStatus, [wordId]: 'saved' },
      }));
      void activeMobileSync?.notifyLocalWrite();
    } catch {
      set((s) => ({
        noteSaveStatus: { ...s.noteSaveStatus, [wordId]: 'error' },
      }));
    }
  },

  flushAllPendingNotes: async () => {
    const ids = Object.keys(pendingNoteContents);
    await Promise.all(ids.map((id) => get().flushWordNote(id)));
  },

  adoptAgentNote: async (wordId, contentMd) => {
    const current = get().notesById[wordId]?.trim() ?? '';
    const merged = current ? `${current}\n\n${contentMd.trim()}` : contentMd.trim();
    get().setWordNote(wordId, merged);
    await get().flushWordNote(wordId);
    set({ toast: '已采纳至我的笔记' });
  },

  toggleMasterDerivation: async (wordId) => {
    const s = get();
    const isCurrentlyMastered =
      s.cardsById[wordId]?.is_mastered === 1 || s.derivationStatuses[wordId] === 'mastered';
    if (isCurrentlyMastered) {
      await get().undoMasteredWord(wordId as GlobalWordId);
      return;
    }

    set((prev) => ({
      derivationStatuses: { ...prev.derivationStatuses, [wordId]: 'mastered' },
      toast: '已标为熟词',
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
      type: 'card.mastered',
      entity_type: 'card',
      entity_id: wordId,
      hlc,
      event_time: nowMs,
      origin: 'user',
      payload: { source: 'derive_inline' },
    };
    const nextEvents = [...s.events, env];
    const engine = buildEngine(s.memoryPace, s.fsrsWeights);
    const reduced = reduceCardState(wordId, [env], buildRevertedMap(nextEvents), engine, {
      anchorCard: base,
    });

    set((prev) => ({
      cardsById: { ...prev.cardsById, [wordId]: reduced },
      events: nextEvents,
      hlcSeq: nextSeq,
    }));

    try {
      await persistMobileCardEvent(s.userDb, reduced, env);
      void activeMobileSync?.notifyLocalWrite();
    } catch (err) {
      set({ toast: `标熟保存失败：${err instanceof Error ? err.message : '请重试'}` });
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
      await persistMobileArticleRead(s.userDb, s.deviceId, clock, nextSeq, articleId);
      void activeMobileSync?.notifyLocalWrite();
    }
  },

  importArticleMarkdown: async ({ title, contentMd, articleType = 'story' }) => {
    const validation = validateImportedArticleMarkdown(contentMd);
    if (!validation.valid) {
      return { ok: false, errors: validation.errors, warnings: validation.warnings };
    }
    const s = get();
    if (!s.userDb) {
      return { ok: false, errors: ['本地学习数据库未就绪'] };
    }

    const headingMatch = /^#\s+(.+)$/m.exec(contentMd);
    const resolvedTitle = title?.trim() || headingMatch?.[1]?.trim() || '巩固短文';
    const nextSeq = s.hlcSeq + 1;
    set({ hlcSeq: nextSeq });
    const created = await persistMobileImportedArticle(s.userDb, s.deviceId, clock, nextSeq, {
      title: resolvedTitle,
      articleType,
      contentMd: contentMd.trim(),
      targetWordIds: validation.stats.wordIds,
    });
    set((prev) => ({
      articles: [created, ...prev.articles],
      toast: `已导入短文「${created.title}」`,
    }));
    void activeMobileSync?.notifyLocalWrite();
    return { ok: true, warnings: validation.warnings, article: created };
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
    const engine = buildEngine(s.memoryPace, s.fsrsWeights);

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

  getKnownWordLookup: async () => {
    const s = get();
    return buildKnownWordLookupMap(s.wordsDb, s.userDb);
  },

  createWordbook: async (name, description = '') => {
    const s = get();
    if (!s.userDb || !name.trim()) return null;
    const res = await createCustomWordbook(
      s.userDb,
      s.deviceId,
      clock,
      s.hlcSeq,
      name,
      description,
    );
    const wordbooks = await loadMobileWordbooks(s.wordsDb, s.userDb, s.cardsById);
    set({ hlcSeq: res.seq, wordbooks, toast: `已创建词本「${name.trim()}」` });
    void activeMobileSync?.notifyLocalWrite();
    return res.bookId;
  },

  renameWordbook: async (bookId, newName) => {
    const s = get();
    if (!s.userDb || !newName.trim()) return;
    const seq = await renameCustomWordbook(s.userDb, s.deviceId, clock, s.hlcSeq, bookId, newName);
    const wordbooks = await loadMobileWordbooks(s.wordsDb, s.userDb, s.cardsById);
    set({ hlcSeq: seq, wordbooks, toast: '词本名称已更新' });
    void activeMobileSync?.notifyLocalWrite();
  },

  deleteWordbook: async (bookId) => {
    const s = get();
    if (!s.userDb) return;
    const seq = await deleteCustomWordbook(s.userDb, s.deviceId, clock, s.hlcSeq, bookId);
    const wordbooks = await loadMobileWordbooks(s.wordsDb, s.userDb, s.cardsById);
    const nextActive =
      s.activeBookId === bookId ? (wordbooks[0]?.id ?? 'kaoyan-cet6') : s.activeBookId;
    set({ hlcSeq: seq, wordbooks, activeBookId: nextActive, toast: '已删除自建词本' });
    if (nextActive !== s.activeBookId) {
      await get().selectWordbook(nextActive);
    }
    void activeMobileSync?.notifyLocalWrite();
  },

  addWordToWordbook: async (bookId, wordId) => {
    const s = get();
    if (!s.userDb) return;
    const seq = await addWordToCustomWordbook(
      s.userDb,
      s.deviceId,
      clock,
      s.hlcSeq,
      bookId,
      wordId,
    );
    const wordbooks = await loadMobileWordbooks(s.wordsDb, s.userDb, s.cardsById);
    set({ hlcSeq: seq, wordbooks, toast: '已加入词本' });
    void activeMobileSync?.notifyLocalWrite();
  },

  importWordListToBook: async (bookId, parsed) => {
    const s = get();
    if (!s.userDb) return { addedCount: 0, createdCustomCount: 0 };
    const res = await importParsedWordListToBook(
      s.userDb,
      s.deviceId,
      clock,
      s.hlcSeq,
      bookId,
      parsed,
    );
    const wordbooks = await loadMobileWordbooks(s.wordsDb, s.userDb, s.cardsById);
    set({
      hlcSeq: res.seq,
      wordbooks,
      toast: `已导入 ${res.addedCount} 词（新建自定义词 ${res.createdCustomCount}）`,
    });
    if (bookId === s.activeBookId) {
      await get().selectWordbook(bookId);
    }
    void activeMobileSync?.notifyLocalWrite();
    return { addedCount: res.addedCount, createdCustomCount: res.createdCustomCount };
  },

  createWordbookFromStarred: async (name) => {
    const s = get();
    if (!s.userDb) return null;
    const starredIds = Object.values(s.cardsById)
      .filter((c) => c.is_starred === 1)
      .map((c) => c.word_id);
    if (starredIds.length === 0) {
      set({ toast: '生词本暂无收藏词条' });
      return null;
    }
    const label = name?.trim() || `生词本 ${new Date().toISOString().slice(5, 10)}`;
    const created = await createCustomWordbook(
      s.userDb,
      s.deviceId,
      clock,
      s.hlcSeq,
      label,
      '由生词本一键生成',
    );
    let seq = created.seq;
    for (const wid of starredIds) {
      seq = await addWordToCustomWordbook(s.userDb, s.deviceId, clock, seq, created.bookId, wid);
    }
    const wordbooks = await loadMobileWordbooks(s.wordsDb, s.userDb, s.cardsById);
    set({ hlcSeq: seq, wordbooks, toast: `已将 ${starredIds.length} 个生词转为词本「${label}」` });
    void activeMobileSync?.notifyLocalWrite();
    return created.bookId;
  },

  importByodDictJson: async (rawJson) => {
    const pack = await saveByodDictPack(rawJson);
    const next = [...get().byodDicts.filter((p) => p.id !== pack.id), pack];
    rebuildByodLookups(next);
    set({ byodDicts: next, toast: `已导入本地词典「${pack.name}」` });
    return pack;
  },

  removeByodDict: (id) => {
    deleteByodDictPack(id);
    const next = get().byodDicts.filter((p) => p.id !== id);
    rebuildByodLookups(next);
    set({ byodDicts: next, toast: '已移除本地扩展词典' });
  },

  lookupByodDict: (query) => {
    const hits: Array<{ dictName: string; entry: MoraDictEntry }> = [];
    for (const lookup of byodLookups) {
      const entry = lookup.lookup(query);
      if (entry) hits.push({ dictName: lookup.name, entry });
    }
    return hits;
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

  showToast: (msg) => set({ toast: msg }),
  clearToast: () => set({ toast: null }),
}));

export function selectMobileHomePlan(state: MobileStudyState): DailyQueuePlan {
  return computePlan({
    cardsById: state.cardsById,
    memoryPace: state.memoryPace,
    fsrsWeights: state.fsrsWeights,
    dailyReviewCap: state.dailyReviewCap,
    dailyNewGoal: state.dailyNewGoal,
    freeStudyMode: state.freeStudyMode,
    wordOrder: state.wordOrder,
    extraNewCount: state.extraNewCount,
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
  const engine = buildEngine(state.memoryPace, state.fsrsWeights);
  const nowMs = Date.now();
  const r = engine.retrievability(card, nowMs);
  const nextGood = engine.review(card, REVIEW_RATING.Good as ReviewRating, nowMs);
  return {
    stabilityDays: Math.round(card.stability * 10) / 10,
    retrievabilityPct: Math.round(r * 100),
    nextIntervalDays: Math.max(1, Math.round(nextGood.finalScheduledDays)),
  };
}
