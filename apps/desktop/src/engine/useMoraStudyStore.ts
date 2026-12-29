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
  fitFsrs6Weights,
  type GlobalWordId,
  generateUuidV7,
  HlcClock,
  type LearnChoiceOption,
  type LearnSessionAction,
  type LearnSessionState,
  MIN_FSRS_FIT_LOGS,
  type MoraFsrs6Engine,
  type MoraFsrsCard,
  parseBuiltinWordId,
  REVIEW_RATING,
  type ReviewLogRecord,
  type ReviewRating,
  type ReviewSessionAction,
  type ReviewSessionState,
  reduceCardState,
  reduceLearnSession,
  reduceReviewSession,
  type SchedulerSettings,
  SYNC_PROTOCOL_VERSION,
  type SyncEventEnvelope,
  type SyncRunOutcome,
  type SyncStatus,
  selectSpreadNewWords,
} from '@mora/core';
import { create } from 'zustand';
import {
  buildSamplePreviewReviewLogs,
  DEFAULT_SAMPLE_WORD,
  type PreviewWordCard,
  SAMPLE_WORDS,
  WORD_BOOKS,
  type WordBookOption,
  type WordStatus,
} from '../data/sampleWords.ts';
import {
  bootstrapDesktopDatabases,
  type DesktopArticleItem,
  type DesktopAuditLogItem,
  hydrateBuiltinWords,
  loadDesktopUserSnapshot,
  loadReviewLogsForFitting,
  loadWordbooksFromDb,
  loadWorkingWordsFromDb,
  persistDesktopArticleRead,
  persistDesktopCardEvent,
  persistDesktopFsrsWeights,
  persistDesktopUserNote,
  revertAuditOperationDesktop,
} from '../platform/desktopRepo.ts';
import {
  isTauriRuntime,
  listenUserDbChanged,
  type TauriAudioPackInfo,
  tauriListAudioPacks,
} from '../platform/tauriBridge.ts';
import {
  DEFAULT_WEBDAV_URL,
  type DesktopSyncConfig,
  type DesktopSyncMode,
  DesktopSyncService,
  type TestConnectionResult,
} from '../sync/desktopSyncService.ts';
import type { LoadState, MemoryPace } from '../theme/useMoraUiStore.ts';

const FALLBACK_DEVICE_ID = 'win-d35k7001' as const;
const DAILY_REVIEW_CAP = 80;
const DAILY_NEW_GOAL = 20;

export function paceToDesiredRetention(pace: MemoryPace): number {
  switch (pace) {
    case 'relaxed':
      return 0.85;
    case 'solid':
      return 0.9;
    case 'balanced':
      return 0.87;
  }
}

export interface LiveCardMemoryStats {
  stabilityDays: number;
  retrievability: number;
  nextIntervalDays: number;
  reps: number;
  lapses: number;
  isMastered: boolean;
}

export interface HomeComputedSummary {
  plan: DailyQueuePlan;
  completedToday: number;
  reviewCount: number;
  backlogReliefCount: number;
  newCount: number;
  dailyTotal: number;
  progressPct: number;
  etaMinutes: number;
  statusLine: string;
  canSoftOverrideNew: boolean;
}

function makeRichSeedCards(nowMs: number, loadState: LoadState): MoraFsrsCard[] {
  const cards: MoraFsrsCard[] = [];

  const richSeeds: Array<{
    word: PreviewWordCard;
    overdueDays: number;
    reps: number;
    lapses: number;
  }> = [
    {
      word: SAMPLE_WORDS[0] ?? DEFAULT_SAMPLE_WORD,
      overdueDays: loadState === 'backlog' ? 4 : 0.3,
      reps: 5,
      lapses: 1,
    },
    {
      word: SAMPLE_WORDS[1] ?? DEFAULT_SAMPLE_WORD,
      overdueDays: loadState === 'normal' ? 0.5 : 3,
      reps: 4,
      lapses: 2,
    },
    {
      word: SAMPLE_WORDS[2] ?? DEFAULT_SAMPLE_WORD,
      overdueDays: 0.2,
      reps: 7,
      lapses: 0,
    },
    {
      word: SAMPLE_WORDS[3] ?? DEFAULT_SAMPLE_WORD,
      overdueDays: loadState === 'backlog' ? 5 : 0.4,
      reps: 4,
      lapses: 1,
    },
  ];

  for (const seed of richSeeds) {
    const dueAt = nowMs - Math.round(seed.overdueDays * DAY_MS);
    const stability = seed.word.stabilityDays;
    const elapsedDays = Math.max(1, Math.round(stability * 0.9));
    cards.push({
      ...createNewFsrsCard(seed.word.id),
      state: CARD_STATE.Review,
      due_at: dueAt,
      stability,
      difficulty: 5.2,
      reps: seed.reps,
      lapses: seed.lapses,
      last_review_at: dueAt - elapsedDays * DAY_MS,
      updated_at: nowMs,
    });
  }

  const freshExtra = loadState === 'normal' ? 42 : loadState === 'busy' ? 50 : 53;
  const backlogExtra = loadState === 'normal' ? 0 : loadState === 'busy' ? 11 : 53;

  for (let i = 0; i < freshExtra; i++) {
    const wid = `b:${10000 + i}` as GlobalWordId;
    const stability = 6 + (i % 18);
    const overdueHours = 1 + (i % 20);
    const dueAt = nowMs - overdueHours * 3600 * 1000;
    cards.push({
      ...createNewFsrsCard(wid),
      state: CARD_STATE.Review,
      due_at: dueAt,
      stability,
      difficulty: 4.5 + (i % 4) * 0.6,
      reps: 3 + (i % 6),
      lapses: i % 5 === 0 ? 1 : 0,
      last_review_at: dueAt - Math.round(stability * 0.85) * DAY_MS,
      updated_at: nowMs,
    });
  }

  for (let i = 0; i < backlogExtra; i++) {
    const wid = `b:${20000 + i}` as GlobalWordId;
    const stability = 5 + (i % 24);
    const overdueDays = 2 + (i % 9);
    const dueAt = nowMs - overdueDays * DAY_MS;
    cards.push({
      ...createNewFsrsCard(wid),
      state: CARD_STATE.Review,
      due_at: dueAt,
      stability,
      difficulty: 5.0 + (i % 4) * 0.6,
      reps: 4 + (i % 5),
      lapses: i % 4 === 0 ? 2 : 0,
      last_review_at: dueAt - Math.round(stability * 0.9) * DAY_MS,
      updated_at: nowMs,
    });
  }

  return cards;
}

function buildLearnSessionFromWords(
  words: readonly PreviewWordCard[],
  cardsById: Record<string, MoraFsrsCard>,
  groupSize: number,
  seed: number,
): LearnSessionState {
  const unlearned = words.filter((w) => {
    const c = cardsById[w.id];
    return !c || (c.state === CARD_STATE.New && c.is_mastered === 0);
  });
  const nonMastered = words.filter((w) => cardsById[w.id]?.is_mastered !== 1);
  const candidateSource =
    unlearned.length > 0 ? unlearned : nonMastered.length > 0 ? nonMastered : words;
  const targetCount = Math.min(groupSize, candidateSource.length);

  const pool = candidateSource.slice(0, Math.max(targetCount * 3, 24)).map((w) => ({
    wordId: w.id as GlobalWordId,
    word: w.word,
    familyRootId: w.familyRootId ?? w.word,
    etymSpreadKey: w.etymSpreadKey ?? null,
    source: w,
  }));

  const spread = selectSpreadNewWords(pool, targetCount, { allowFallbackIfShort: true });
  const inputs = spread.selected.map((c) => {
    const choices: LearnChoiceOption[] = c.source.distractors.map((d) => ({
      id: d.id,
      label: d.zh,
      isCorrect: d.id === c.source.correctOptionId,
    }));
    return {
      wordId: c.wordId,
      choices,
    };
  });

  return createLearnSession(inputs, {
    requeueOffset: 2,
    advanceSpacing: 2,
    audioChoiceProbability: 0,
    seed,
  });
}

function buildReviewSessionFromPlan(
  plan: DailyQueuePlan,
  words: readonly PreviewWordCard[],
  cardsById: Record<string, MoraFsrsCard>,
  nowMs: number,
): ReviewSessionState {
  const richSet = new Set<string>(words.map((w) => w.id));
  const plannedRich = plan.queue
    .map((item) => item.card.word_id)
    .filter((id) => richSet.has(id) && cardsById[id]?.is_mastered !== 1);

  const wordIds: GlobalWordId[] =
    plannedRich.length > 0
      ? plannedRich
      : words
          .filter((w) => cardsById[w.id]?.is_mastered !== 1)
          .slice(0, 10)
          .map((w) => w.id as GlobalWordId);

  return createReviewSession(
    wordIds.length > 0 ? wordIds : [(words[0] ?? DEFAULT_SAMPLE_WORD).id as GlobalWordId],
    { requeueAgainInSession: true, requeueOffset: 2, nowMs },
  );
}

function computeFutureLoadMap(cards: readonly MoraFsrsCard[], nowMs: number): Map<number, number> {
  const map = new Map<number, number>();
  for (const c of cards) {
    if (c.is_mastered === 1 || c.due_at === null || c.due_at <= nowMs) continue;
    const offsetDays = Math.max(1, Math.round((c.due_at - nowMs) / DAY_MS));
    map.set(offsetDays, (map.get(offsetDays) ?? 0) + 1);
  }
  return map;
}

function indexWords(words: readonly PreviewWordCard[]): Record<string, PreviewWordCard> {
  const map: Record<string, PreviewWordCard> = {};
  for (const w of words) {
    map[w.id] = w;
  }
  return map;
}

interface MoraStudyStoreState {
  runtimeMode: 'web-preview' | 'tauri-db';
  bootstrapped: boolean;
  dataDirPath: string | null;
  deviceId: DeviceId;
  userDb: DbExecutor | null;
  wordsDb: DbExecutor | null;
  audioPacks: TauriAudioPackInfo[];
  lastDataVersion: number;

  wordbooks: WordBookOption[];
  activeBookId: string;
  words: PreviewWordCard[];
  wordsById: Record<string, PreviewWordCard>;
  articles: DesktopArticleItem[];
  auditLogs: DesktopAuditLogItem[];
  reviewLogs: ReviewLogRecord[];

  anchorNowMs: number;
  activeLoadScenario: LoadState;
  desiredRetention: number;
  fsrsWeights: number[] | null;
  groupSize: number;
  anchorCardsById: Record<string, MoraFsrsCard>;
  cardsById: Record<string, MoraFsrsCard>;
  events: SyncEventEnvelope[];
  hlcSeq: number;
  sessionSeed: number;
  completedToday: number;
  notesById: Record<string, string>;
  derivationStatuses: Record<string, WordStatus>;
  learnSession: LearnSessionState;
  reviewSession: ReviewSessionState;
  lastToast: string | null;

  // WebDAV sync UI state
  syncConfig: DesktopSyncConfig;
  syncStatus: SyncStatus | null;
  syncBusy: boolean;

  bootstrapDesktop: () => Promise<void>;
  reloadFromUserDb: (reason?: string) => Promise<void>;
  selectWordbook: (bookId: string) => Promise<void>;
  ensureWordHydrated: (wordId: string) => Promise<PreviewWordCard | null>;

  syncPreferences: (loadState: LoadState, pace: MemoryPace, groupSize?: number) => void;
  startLearnSession: () => void;
  startReviewSession: (softOverrideNew: number) => void;
  dispatchLearn: (action: LearnSessionAction) => void;
  dispatchReview: (action: ReviewSessionAction) => void;
  setWordNote: (wordId: string, contentMd: string) => void;
  toggleMasterDerivation: (wordId: string) => void;
  applyDictationBoost: (wordIds: readonly GlobalWordId[]) => Promise<void>;
  fitMemoryWeights: () => Promise<{
    status: 'applied' | 'kept' | 'insufficient' | 'preview';
    validLogCount: number;
    required: number;
    message: string;
  }>;
  reloadOfflineAssets: (toastMessage?: string) => Promise<void>;
  markDesktopArticleRead: (articleId: string) => Promise<void>;
  revertAuditOp: (opId: string) => Promise<void>;

  saveSyncConfig: (input: {
    enabled: boolean;
    baseUrl: string;
    username: string;
    syncMode: DesktopSyncMode;
    password?: string;
  }) => Promise<void>;
  clearSyncPassword: () => Promise<void>;
  testSyncConnection: (input: {
    baseUrl: string;
    username: string;
    passwordOverride?: string;
  }) => Promise<TestConnectionResult>;
  runSyncNow: (direction?: 'both' | 'pull' | 'push') => Promise<SyncRunOutcome | null>;
  refreshSyncStatus: () => Promise<void>;
  clearToast: () => void;
}

let activeClock = new HlcClock(FALLBACK_DEVICE_ID);
let activeSyncService: DesktopSyncService | null = null;
let unlistenDbChanged: (() => void) | null = null;
const noteSaveTimers: Record<string, ReturnType<typeof setTimeout>> = {};

function createInitialState(): Pick<
  MoraStudyStoreState,
  | 'runtimeMode'
  | 'bootstrapped'
  | 'dataDirPath'
  | 'deviceId'
  | 'userDb'
  | 'wordsDb'
  | 'audioPacks'
  | 'lastDataVersion'
  | 'wordbooks'
  | 'activeBookId'
  | 'words'
  | 'wordsById'
  | 'articles'
  | 'auditLogs'
  | 'reviewLogs'
  | 'anchorNowMs'
  | 'activeLoadScenario'
  | 'desiredRetention'
  | 'fsrsWeights'
  | 'groupSize'
  | 'anchorCardsById'
  | 'cardsById'
  | 'events'
  | 'hlcSeq'
  | 'sessionSeed'
  | 'completedToday'
  | 'notesById'
  | 'derivationStatuses'
  | 'learnSession'
  | 'reviewSession'
  | 'lastToast'
  | 'syncConfig'
  | 'syncStatus'
  | 'syncBusy'
> {
  const anchorNowMs = Date.now();
  const desiredRetention = 0.87;
  const seedCards = makeRichSeedCards(anchorNowMs, 'normal');
  const cardsById: Record<string, MoraFsrsCard> = {};
  for (const c of seedCards) {
    cardsById[c.word_id] = c;
  }

  const engine = createMoraFsrs6Engine({ desiredRetention });
  const plan = buildDailyReviewQueue(seedCards, engine, {
    nowMs: anchorNowMs,
    settings: { dailyReviewCap: DAILY_REVIEW_CAP, dailyNewGoal: DAILY_NEW_GOAL },
    isWeekend: false,
  });

  const sampleWords = [...SAMPLE_WORDS];
  const sampleLogs = buildSamplePreviewReviewLogs(anchorNowMs, 34);

  return {
    runtimeMode: 'web-preview',
    bootstrapped: false,
    dataDirPath: null,
    deviceId: FALLBACK_DEVICE_ID,
    userDb: null,
    wordsDb: null,
    audioPacks: [],
    lastDataVersion: 0,

    wordbooks: [...WORD_BOOKS],
    activeBookId: WORD_BOOKS[0]?.id ?? 'kaoyan-cet6',
    words: sampleWords,
    wordsById: indexWords(sampleWords),
    articles: [],
    auditLogs: [],
    reviewLogs: sampleLogs,

    anchorNowMs,
    activeLoadScenario: 'normal',
    desiredRetention,
    fsrsWeights: null,
    groupSize: 10,
    anchorCardsById: { ...cardsById },
    cardsById,
    events: [],
    hlcSeq: 0,
    sessionSeed: 42,
    completedToday: 34,
    notesById: {},
    derivationStatuses: {},
    learnSession: buildLearnSessionFromWords(sampleWords, {}, 10, 42),
    reviewSession: buildReviewSessionFromPlan(plan, sampleWords, cardsById, anchorNowMs),
    lastToast: null,

    syncConfig: {
      enabled: false,
      baseUrl: DEFAULT_WEBDAV_URL,
      username: '',
      syncMode: 'auto',
      hasStoredPassword: false,
    },
    syncStatus: null,
    syncBusy: false,
  };
}

function parseStoredWeights(raw: unknown): number[] | null {
  if (
    Array.isArray(raw) &&
    raw.length === 21 &&
    raw.every((n) => typeof n === 'number' && Number.isFinite(n))
  ) {
    return raw;
  }
  return null;
}

function buildEngine(
  desiredRetention: number,
  weights?: readonly number[] | null,
): MoraFsrs6Engine {
  return createMoraFsrs6Engine({
    desiredRetention,
    weights: weights && weights.length === 21 ? weights : undefined,
  });
}

function appendEventAndReduceCard(
  state: MoraStudyStoreState,
  wordId: GlobalWordId,
  eventType: 'review.logged' | 'card.mastered' | 'card.unmastered' | 'card.boosted',
  payload: unknown,
  nowMs: number,
): {
  event: SyncEventEnvelope;
  nextCard: MoraFsrsCard;
  nextEvents: SyncEventEnvelope[];
  nextSeq: number;
} {
  const nextSeq = state.hlcSeq + 1;
  const hlc = activeClock.tick(nowMs);
  const env: SyncEventEnvelope = {
    v: SYNC_PROTOCOL_VERSION,
    event_id: generateUuidV7(nowMs),
    device_id: state.deviceId,
    seq: nextSeq,
    type: eventType,
    entity_type: 'card',
    entity_id: wordId,
    hlc,
    event_time: nowMs,
    origin: 'user',
    payload,
  };

  const nextEvents = [...state.events, env];
  const wordEvents = nextEvents.filter((e) => e.entity_id === wordId);
  const engine = buildEngine(state.desiredRetention, state.fsrsWeights);
  const revertedMap = buildRevertedMap(nextEvents);
  const anchorCard = state.anchorCardsById[wordId] ?? state.cardsById[wordId] ?? null;

  const reduced = reduceCardState(wordId, wordEvents, revertedMap, engine, {
    anchorCard,
  });

  return {
    event: env,
    nextCard: reduced,
    nextEvents,
    nextSeq,
  };
}

export const useMoraStudyStore = create<MoraStudyStoreState>((set, get) => ({
  ...createInitialState(),

  bootstrapDesktop: async () => {
    if (get().bootstrapped) return;
    if (!isTauriRuntime()) {
      set({ bootstrapped: true });
      return;
    }

    try {
      const handles = await bootstrapDesktopDatabases();
      if (!handles) {
        set({ bootstrapped: true });
        return;
      }

      const snapshot = await loadDesktopUserSnapshot(handles.userDb, handles.deviceId);
      activeClock = new HlcClock(handles.deviceId, snapshot.maxHlc);

      const wordbooks = await loadWordbooksFromDb(handles.wordsDb, handles.userDb);
      const activeBookId = wordbooks[0]?.id ?? 'kaoyan-cet6';
      const words = handles.wordsDb
        ? await loadWorkingWordsFromDb(
            handles.wordsDb,
            handles.userDb,
            activeBookId,
            snapshot.cardsById,
            90,
          )
        : [...SAMPLE_WORDS];

      const effectiveWords = words.length > 0 ? words : [...SAMPLE_WORDS];
      const nowMs = Date.now();
      const cal = buildStudyCalendar(snapshot.reviewLogs, { nowMs, weeks: 12 });
      const fsrsWeights = parseStoredWeights(snapshot.settingsMap.fsrs_weights);
      const engine = buildEngine(get().desiredRetention, fsrsWeights);
      const plan = buildDailyReviewQueue(Object.values(snapshot.cardsById), engine, {
        nowMs,
        settings: { dailyReviewCap: DAILY_REVIEW_CAP, dailyNewGoal: DAILY_NEW_GOAL },
        isWeekend: false,
      });

      activeSyncService?.dispose();
      activeSyncService = new DesktopSyncService({
        userDb: handles.userDb,
        deviceId: handles.deviceId,
        onRemoteDataPulled: async () => {
          await get().reloadFromUserDb('已从云端同步最新记录');
        },
      });
      const syncConfig = await activeSyncService.loadConfig();
      const syncStatus = await activeSyncService.getStatus();

      set({
        runtimeMode: 'tauri-db',
        bootstrapped: true,
        dataDirPath: handles.info.dataDir,
        deviceId: handles.deviceId,
        userDb: handles.userDb,
        wordsDb: handles.wordsDb,
        audioPacks: handles.audioPacks,
        lastDataVersion: snapshot.dataVersion,
        wordbooks: wordbooks.length > 0 ? wordbooks : [...WORD_BOOKS],
        activeBookId,
        words: effectiveWords,
        wordsById: indexWords(effectiveWords),
        articles: snapshot.articles,
        auditLogs: snapshot.auditLogs,
        reviewLogs: snapshot.reviewLogs,
        anchorNowMs: nowMs,
        fsrsWeights,
        anchorCardsById: { ...snapshot.cardsById },
        cardsById: snapshot.cardsById,
        events: [],
        hlcSeq: snapshot.hlcSeq,
        completedToday: cal.todayCompleted,
        notesById: snapshot.notesById,
        learnSession: buildLearnSessionFromWords(
          effectiveWords,
          snapshot.cardsById,
          get().groupSize,
          get().sessionSeed + 1,
        ),
        reviewSession: buildReviewSessionFromPlan(plan, effectiveWords, snapshot.cardsById, nowMs),
        syncConfig,
        syncStatus,
      });

      // Listen for cross-process SQLite changes via Rust notify + PRAGMA data_version
      if (unlistenDbChanged) unlistenDbChanged();
      unlistenDbChanged = await listenUserDbChanged(() => {
        void get().reloadFromUserDb('检测到外部数据更新，已自动刷新');
      });

      // Foreground pull on startup & window focus (subject to 5-min cooldown in SyncEngine)
      window.setTimeout(() => {
        activeSyncService?.triggerForegroundPull();
      }, 2000);
      window.addEventListener('focus', () => {
        activeSyncService?.triggerForegroundPull();
      });
    } catch {
      set({ bootstrapped: true });
    }
  },

  reloadFromUserDb: async (toastMessage) => {
    const s = get();
    if (s.runtimeMode !== 'tauri-db' || !s.userDb) return;

    const snapshot = await loadDesktopUserSnapshot(s.userDb, s.deviceId);
    activeClock = new HlcClock(s.deviceId, snapshot.maxHlc);
    const wordbooks = await loadWordbooksFromDb(s.wordsDb, s.userDb);
    const nowMs = Date.now();
    const cal = buildStudyCalendar(snapshot.reviewLogs, { nowMs, weeks: 12 });
    const syncStatus = activeSyncService ? await activeSyncService.getStatus() : s.syncStatus;

    let nextWords = s.words;
    let nextWordsById = s.wordsById;
    if (s.wordsDb) {
      const refreshed = await loadWorkingWordsFromDb(
        s.wordsDb,
        s.userDb,
        s.activeBookId,
        snapshot.cardsById,
        90,
      );
      if (refreshed.length > 0) {
        nextWords = refreshed;
        nextWordsById = { ...s.wordsById, ...indexWords(refreshed) };
      }
    }

    set({
      lastDataVersion: snapshot.dataVersion,
      wordbooks: wordbooks.length > 0 ? wordbooks : s.wordbooks,
      words: nextWords,
      wordsById: nextWordsById,
      articles: snapshot.articles,
      auditLogs: snapshot.auditLogs,
      reviewLogs: snapshot.reviewLogs,
      anchorNowMs: nowMs,
      fsrsWeights: parseStoredWeights(snapshot.settingsMap.fsrs_weights),
      anchorCardsById: { ...snapshot.cardsById },
      cardsById: snapshot.cardsById,
      events: [],
      hlcSeq: snapshot.hlcSeq,
      completedToday: cal.todayCompleted,
      notesById: snapshot.notesById,
      syncStatus,
      lastToast: toastMessage ?? s.lastToast,
    });
  },

  selectWordbook: async (bookId) => {
    const s = get();
    set({ activeBookId: bookId });
    if (s.runtimeMode !== 'tauri-db' || !s.wordsDb || !s.userDb) return;

    const loaded = await loadWorkingWordsFromDb(s.wordsDb, s.userDb, bookId, s.cardsById, 90);
    if (loaded.length === 0) return;
    const mergedMap = { ...s.wordsById, ...indexWords(loaded) };
    const nextSeed = s.sessionSeed + 1;
    set({
      words: loaded,
      wordsById: mergedMap,
      sessionSeed: nextSeed,
      learnSession: buildLearnSessionFromWords(loaded, s.cardsById, s.groupSize, nextSeed),
    });
  },

  ensureWordHydrated: async (wordId) => {
    const s = get();
    const existing = s.wordsById[wordId];
    if (existing) return existing;
    if (s.runtimeMode !== 'tauri-db' || !s.wordsDb || !s.userDb) return null;

    const numId = parseBuiltinWordId(wordId);
    if (numId === null) return null;
    const hydrated = await hydrateBuiltinWords(s.wordsDb, s.userDb, [numId], s.cardsById);
    const card = hydrated[0];
    if (!card) return null;
    set((prev) => ({
      wordsById: { ...prev.wordsById, [card.id]: card },
    }));
    return card;
  },

  syncPreferences: (loadState, pace, groupSize) => {
    const nextDr = paceToDesiredRetention(pace);
    const cur = get();
    const nextGroupSize = groupSize ?? cur.groupSize;

    // In Tauri real-DB mode, never overwrite real cards with synthetic scenario seeds
    if (cur.runtimeMode === 'tauri-db') {
      if (cur.desiredRetention !== nextDr || cur.groupSize !== nextGroupSize) {
        set({ desiredRetention: nextDr, groupSize: nextGroupSize });
      }
      return;
    }

    if (
      cur.activeLoadScenario === loadState &&
      cur.desiredRetention === nextDr &&
      cur.groupSize === nextGroupSize
    ) {
      return;
    }

    const nowMs = Date.now();
    if (cur.activeLoadScenario !== loadState) {
      const seedCards = makeRichSeedCards(nowMs, loadState);
      const cardsById: Record<string, MoraFsrsCard> = {};
      for (const c of seedCards) {
        cardsById[c.word_id] = c;
      }
      const engine = buildEngine(nextDr);
      const plan = buildDailyReviewQueue(seedCards, engine, {
        nowMs,
        settings: { dailyReviewCap: DAILY_REVIEW_CAP, dailyNewGoal: DAILY_NEW_GOAL },
        consecutiveMissedDays: loadState === 'backlog' ? 4 : 0,
        isWeekend: false,
      });
      set({
        anchorNowMs: nowMs,
        activeLoadScenario: loadState,
        desiredRetention: nextDr,
        groupSize: nextGroupSize,
        anchorCardsById: { ...cardsById },
        cardsById,
        events: [],
        hlcSeq: 0,
        completedToday: 34,
        reviewLogs: buildSamplePreviewReviewLogs(nowMs, 34),
        learnSession: buildLearnSessionFromWords(cur.words, {}, nextGroupSize, cur.sessionSeed + 1),
        reviewSession: buildReviewSessionFromPlan(plan, cur.words, cardsById, nowMs),
        sessionSeed: cur.sessionSeed + 1,
      });
      return;
    }

    set({ desiredRetention: nextDr, groupSize: nextGroupSize });
  },

  startLearnSession: () => {
    const s = get();
    const nextSeed = s.sessionSeed + 1;
    set({
      sessionSeed: nextSeed,
      learnSession: buildLearnSessionFromWords(s.words, s.cardsById, s.groupSize, nextSeed),
    });
  },

  startReviewSession: (softOverrideNew) => {
    const s = get();
    const nowMs = Date.now();
    const engine = buildEngine(s.desiredRetention, s.fsrsWeights);
    const plan = buildDailyReviewQueue(Object.values(s.cardsById), engine, {
      nowMs,
      settings: { dailyReviewCap: DAILY_REVIEW_CAP, dailyNewGoal: DAILY_NEW_GOAL },
      consecutiveMissedDays:
        s.runtimeMode === 'web-preview' && s.activeLoadScenario === 'backlog' ? 4 : 0,
      softOverrideNewCount: softOverrideNew,
      isWeekend: false,
    });
    set({
      anchorNowMs: nowMs,
      reviewSession: buildReviewSessionFromPlan(plan, s.words, s.cardsById, nowMs),
    });
  },

  dispatchLearn: (action) => {
    const s = get();
    const nowMs = Date.now();
    const { state: nextSession, effects } = reduceLearnSession(s.learnSession, action);
    let cardsById = s.cardsById;
    let events = s.events;
    let hlcSeq = s.hlcSeq;
    let completedToday = s.completedToday;
    let reviewLogs = s.reviewLogs;
    let lastToast: string | null = null;
    const persistQueue: Array<() => Promise<void>> = [];

    const engine = buildEngine(s.desiredRetention, s.fsrsWeights);

    for (const eff of effects) {
      if (eff.type === 'fsrs_graduate') {
        const card = cardsById[eff.wordId] ?? createNewFsrsCard(eff.wordId);
        const preview = engine.review(card, eff.rating, nowMs, { usedHint: false });
        const fuzz = chooseLoadAwareFuzz({
          baseIntervalDays: preview.baseScheduledDays,
          elapsedDays: 0,
          reviewNowMs: nowMs,
          dailyLoadByDayOffset: computeFutureLoadMap(Object.values(cardsById), nowMs),
        });
        const res = appendEventAndReduceCard(
          { ...s, cardsById, events, hlcSeq },
          eff.wordId,
          'review.logged',
          {
            rating: eff.rating,
            used_hint: 0,
            mode: 'learn',
            fuzz_offset_days: fuzz.fuzzOffsetDays,
          },
          nowMs,
        );
        cardsById = { ...cardsById, [eff.wordId]: res.nextCard };
        events = res.nextEvents;
        hlcSeq = res.nextSeq;
        completedToday += 1;
        reviewLogs = [...reviewLogs, { reviewed_at: nowMs, mode: 'learn', rating: eff.rating }];
        const wordLabel = s.wordsById[eff.wordId]?.word ?? eff.wordId;
        lastToast = `已学会「${wordLabel}」`;

        if (s.userDb) {
          const db = s.userDb;
          persistQueue.push(() =>
            persistDesktopCardEvent(db, res.nextCard, res.event, {
              rating: eff.rating,
              usedHint: 0,
              mode: 'learn',
              fuzzOffsetDays: fuzz.fuzzOffsetDays,
            }),
          );
        }
      } else if (eff.type === 'card_mastered') {
        const res = appendEventAndReduceCard(
          { ...s, cardsById, events, hlcSeq },
          eff.wordId,
          'card.mastered',
          { source: 'card_top' },
          nowMs,
        );
        cardsById = { ...cardsById, [eff.wordId]: res.nextCard };
        events = res.nextEvents;
        hlcSeq = res.nextSeq;
        const wordLabel = s.wordsById[eff.wordId]?.word ?? eff.wordId;
        lastToast = `已将「${wordLabel}」标为熟词`;
        if (s.userDb) {
          const db = s.userDb;
          persistQueue.push(() => persistDesktopCardEvent(db, res.nextCard, res.event));
        }
      } else if (eff.type === 'card_unmastered') {
        const res = appendEventAndReduceCard(
          { ...s, cardsById, events, hlcSeq },
          eff.wordId,
          'card.unmastered',
          { source: 'card_top' },
          nowMs,
        );
        cardsById = { ...cardsById, [eff.wordId]: res.nextCard };
        events = res.nextEvents;
        hlcSeq = res.nextSeq;
        lastToast = '已撤销标熟';
        if (s.userDb) {
          const db = s.userDb;
          persistQueue.push(() => persistDesktopCardEvent(db, res.nextCard, res.event));
        }
      }
    }

    if (action.type === 'OOPS_FORGOT') {
      lastToast = '已记为未掌握，稍后重练';
    }

    set({
      learnSession: nextSession,
      cardsById,
      events,
      hlcSeq,
      completedToday,
      reviewLogs,
      lastToast: lastToast ?? s.lastToast,
    });

    if (persistQueue.length > 0) {
      void (async () => {
        for (const fn of persistQueue) {
          await fn().catch(() => undefined);
        }
        await activeSyncService?.notifyLocalWrite();
        await get().refreshSyncStatus();
      })();
    }
  },

  dispatchReview: (action) => {
    const s = get();
    const nowMs = Date.now();
    const { state: nextSession, effects } = reduceReviewSession(s.reviewSession, action);
    let cardsById = s.cardsById;
    let events = s.events;
    let hlcSeq = s.hlcSeq;
    let completedToday = s.completedToday;
    let reviewLogs = s.reviewLogs;
    let lastToast: string | null = null;
    const persistQueue: Array<() => Promise<void>> = [];

    const engine = buildEngine(s.desiredRetention, s.fsrsWeights);

    for (const eff of effects) {
      if (eff.type === 'fsrs_review') {
        const card = cardsById[eff.wordId] ?? createNewFsrsCard(eff.wordId);
        const elapsedDays =
          card.last_review_at !== null ? Math.max(0, (nowMs - card.last_review_at) / DAY_MS) : 0;
        const preview = engine.review(card, eff.rating, nowMs, {
          usedHint: eff.usedHint === 1,
        });
        const fuzz = chooseLoadAwareFuzz({
          baseIntervalDays: preview.baseScheduledDays,
          elapsedDays,
          reviewNowMs: nowMs,
          dailyLoadByDayOffset: computeFutureLoadMap(Object.values(cardsById), nowMs),
        });
        const res = appendEventAndReduceCard(
          { ...s, cardsById, events, hlcSeq },
          eff.wordId,
          'review.logged',
          {
            rating: eff.rating,
            used_hint: eff.usedHint,
            mode: 'review',
            elapsed_ms: eff.elapsedMs,
            fuzz_offset_days: fuzz.fuzzOffsetDays,
          },
          nowMs,
        );
        cardsById = { ...cardsById, [eff.wordId]: res.nextCard };
        events = res.nextEvents;
        hlcSeq = res.nextSeq;
        completedToday += 1;
        reviewLogs = [...reviewLogs, { reviewed_at: nowMs, mode: 'review', rating: eff.rating }];

        if (s.userDb) {
          const db = s.userDb;
          persistQueue.push(() =>
            persistDesktopCardEvent(db, res.nextCard, res.event, {
              rating: eff.rating,
              usedHint: eff.usedHint,
              mode: 'review',
              elapsedMs: eff.elapsedMs,
              fuzzOffsetDays: fuzz.fuzzOffsetDays,
            }),
          );
        }
      } else if (eff.type === 'card_mastered') {
        const res = appendEventAndReduceCard(
          { ...s, cardsById, events, hlcSeq },
          eff.wordId,
          'card.mastered',
          { source: 'card_top' },
          nowMs,
        );
        cardsById = { ...cardsById, [eff.wordId]: res.nextCard };
        events = res.nextEvents;
        hlcSeq = res.nextSeq;
        const wordLabel = s.wordsById[eff.wordId]?.word ?? eff.wordId;
        lastToast = `已将「${wordLabel}」标为熟词`;
        if (s.userDb) {
          const db = s.userDb;
          persistQueue.push(() => persistDesktopCardEvent(db, res.nextCard, res.event));
        }
      }
    }

    if (action.type === 'OOPS_FORGOT') {
      lastToast = '已改为「忘记了」，稍后再次复习';
    }

    set({
      reviewSession: nextSession,
      cardsById,
      events,
      hlcSeq,
      completedToday,
      reviewLogs,
      lastToast: lastToast ?? s.lastToast,
    });

    if (persistQueue.length > 0) {
      void (async () => {
        for (const fn of persistQueue) {
          await fn().catch(() => undefined);
        }
        await activeSyncService?.notifyLocalWrite();
        await get().refreshSyncStatus();
      })();
    }
  },

  setWordNote: (wordId, contentMd) => {
    set((s) => ({
      notesById: { ...s.notesById, [wordId]: contentMd },
    }));

    const s = get();
    if (s.runtimeMode !== 'tauri-db' || !s.userDb) return;
    if (noteSaveTimers[wordId]) clearTimeout(noteSaveTimers[wordId]);
    noteSaveTimers[wordId] = setTimeout(() => {
      delete noteSaveTimers[wordId];
      const latest = get();
      if (!latest.userDb) return;
      const nextSeq = latest.hlcSeq + 1;
      set({ hlcSeq: nextSeq });
      void persistDesktopUserNote(
        latest.userDb,
        latest.deviceId,
        activeClock,
        nextSeq,
        wordId as GlobalWordId,
        contentMd,
      )
        .then(() => activeSyncService?.notifyLocalWrite())
        .then(() => get().refreshSyncStatus())
        .catch(() => undefined);
    }, 650);
  },

  toggleMasterDerivation: (wordId) => {
    const cur = get();
    const isCurrentlyMastered =
      cur.cardsById[wordId]?.is_mastered === 1 || cur.derivationStatuses[wordId] === 'mastered';
    const nextStatus: WordStatus = isCurrentlyMastered ? 'learning' : 'mastered';

    set((s) => ({
      derivationStatuses: { ...s.derivationStatuses, [wordId]: nextStatus },
    }));

    if (cur.runtimeMode === 'tauri-db' && cur.userDb && /^b:\d+$|^c:[0-9a-f]{12}$/.test(wordId)) {
      const nowMs = Date.now();
      const res = appendEventAndReduceCard(
        get(),
        wordId as GlobalWordId,
        isCurrentlyMastered ? 'card.unmastered' : 'card.mastered',
        { source: 'derive_tab' },
        nowMs,
      );
      set((s) => ({
        cardsById: { ...s.cardsById, [wordId]: res.nextCard },
        events: res.nextEvents,
        hlcSeq: res.nextSeq,
      }));
      const db = cur.userDb;
      void persistDesktopCardEvent(db, res.nextCard, res.event)
        .then(() => activeSyncService?.notifyLocalWrite())
        .then(() => get().refreshSyncStatus())
        .catch(() => undefined);
    }
  },

  applyDictationBoost: async (wordIds) => {
    if (wordIds.length === 0) return;
    const nowMs = Date.now();
    const boostUntil = nowMs + 7 * DAY_MS;
    const persistQueue: Array<() => Promise<void>> = [];

    let cur = get();
    let cardsById = cur.cardsById;
    let events = cur.events;
    let hlcSeq = cur.hlcSeq;

    for (const wordId of wordIds) {
      const res = appendEventAndReduceCard(
        { ...cur, cardsById, events, hlcSeq },
        wordId,
        'card.boosted',
        { boost_until: boostUntil, source: 'dictation' },
        nowMs,
      );
      cardsById = { ...cardsById, [wordId]: res.nextCard };
      events = res.nextEvents;
      hlcSeq = res.nextSeq;
      if (cur.userDb) {
        const db = cur.userDb;
        persistQueue.push(() => persistDesktopCardEvent(db, res.nextCard, res.event));
      }
      cur = { ...cur, cardsById, events, hlcSeq };
    }

    set({
      cardsById,
      events,
      hlcSeq,
      lastToast: `已将 ${wordIds.length} 个听写待加强词加入近期优先复习`,
    });

    if (persistQueue.length > 0) {
      for (const fn of persistQueue) {
        await fn().catch(() => undefined);
      }
      await activeSyncService?.notifyLocalWrite();
      await get().refreshSyncStatus();
    }
  },

  fitMemoryWeights: async () => {
    const s = get();
    if (s.runtimeMode !== 'tauri-db' || !s.userDb) {
      return {
        status: 'preview',
        validLogCount: s.reviewLogs.length,
        required: MIN_FSRS_FIT_LOGS,
        message: '浏览器预览模式无法读写本地库，请在桌面端使用记忆曲线校准',
      };
    }

    const samples = await loadReviewLogsForFitting(s.userDb);
    if (samples.length < MIN_FSRS_FIT_LOGS) {
      return {
        status: 'insufficient',
        validLogCount: samples.length,
        required: MIN_FSRS_FIT_LOGS,
        message: `当前已累计 ${samples.length} 条有效复习记录，达到 ${MIN_FSRS_FIT_LOGS} 条后即可自动校准`,
      };
    }

    const fitRes = fitFsrs6Weights(samples, {
      baselineWeights: s.fsrsWeights ?? undefined,
      excludeHintReviews: true,
      desiredRetention: s.desiredRetention,
    });

    if (!fitRes.applied) {
      return {
        status: 'kept',
        validLogCount: fitRes.valid_log_count,
        required: MIN_FSRS_FIT_LOGS,
        message: '已完成校验，当前记忆节奏已贴合你的遗忘习惯，无需调整',
      };
    }

    const nextSeq = s.hlcSeq + 1;
    set({ hlcSeq: nextSeq });
    await persistDesktopFsrsWeights(s.userDb, s.deviceId, activeClock, nextSeq, {
      candidateWeights: fitRes.candidate_weights,
      previousWeights: s.fsrsWeights,
      sampleSize: fitRes.valid_log_count,
      baselineLogLoss: fitRes.metrics.baseline_log_loss,
      candidateLogLoss: fitRes.metrics.candidate_log_loss,
      candidateRmse: fitRes.metrics.candidate_rmse_bins,
    });

    await get().reloadFromUserDb('已根据你的历史记录完成记忆曲线校准');
    await activeSyncService?.notifyLocalWrite();
    await get().refreshSyncStatus();

    return {
      status: 'applied',
      validLogCount: fitRes.valid_log_count,
      required: MIN_FSRS_FIT_LOGS,
      message: `已基于 ${fitRes.valid_log_count} 条复习记录校准记忆间隔，可在整理记录中随时撤回`,
    };
  },

  reloadOfflineAssets: async (toastMessage) => {
    if (!isTauriRuntime()) return;
    const packs = await tauriListAudioPacks().catch(() => []);
    set({ audioPacks: packs });
    const handles = await bootstrapDesktopDatabases().catch(() => null);
    if (handles) {
      set({
        dataDirPath: handles.info.dataDir,
        userDb: handles.userDb,
        wordsDb: handles.wordsDb,
        audioPacks: handles.audioPacks,
      });
      await get().reloadFromUserDb(toastMessage ?? '已刷新本地词库与语音包');
    } else if (toastMessage) {
      set({ lastToast: toastMessage });
    }
  },

  markDesktopArticleRead: async (articleId) => {
    const s = get();
    const target = s.articles.find((a) => a.id === articleId);
    if (!target || target.isRead) return;

    set((prev) => ({
      articles: prev.articles.map((a) => (a.id === articleId ? { ...a, isRead: true } : a)),
    }));

    if (s.runtimeMode === 'tauri-db' && s.userDb) {
      const nextSeq = s.hlcSeq + 1;
      set({ hlcSeq: nextSeq });
      await persistDesktopArticleRead(s.userDb, s.deviceId, activeClock, nextSeq, articleId).catch(
        () => undefined,
      );
      await activeSyncService?.notifyLocalWrite();
    }
  },

  revertAuditOp: async (opId) => {
    const s = get();
    if (s.runtimeMode !== 'tauri-db' || !s.userDb) return;
    const nextSeq = s.hlcSeq + 1;
    set({ hlcSeq: nextSeq });
    const res = await revertAuditOperationDesktop(s.userDb, s.deviceId, activeClock, nextSeq, opId);
    if (res.ok) {
      const msg =
        res.skippedCount > 0
          ? `已撤回 ${res.revertedCount} 项（跳过 ${res.skippedCount} 项已有新学习记录）`
          : `已撤回该次整理（${res.revertedCount} 项）`;
      await get().reloadFromUserDb(msg);
      await activeSyncService?.notifyLocalWrite();
    }
  },

  saveSyncConfig: async (input) => {
    if (!activeSyncService) {
      set((s) => ({
        syncConfig: {
          ...s.syncConfig,
          enabled: input.enabled,
          baseUrl: input.baseUrl.trim() || DEFAULT_WEBDAV_URL,
          username: input.username.trim(),
          syncMode: input.syncMode,
          hasStoredPassword: s.syncConfig.hasStoredPassword || Boolean(input.password?.trim()),
        },
        lastToast: '已保存同步配置（预览模式）',
      }));
      return;
    }

    const updated = await activeSyncService.saveConfig(input);
    const status = await activeSyncService.getStatus();
    set({
      syncConfig: updated,
      syncStatus: status,
      lastToast: '同步配置已安全保存',
    });
  },

  clearSyncPassword: async () => {
    if (!activeSyncService) {
      set((s) => ({
        syncConfig: { ...s.syncConfig, hasStoredPassword: false },
        lastToast: '已清除保存的密码',
      }));
      return;
    }
    const updated = await activeSyncService.clearStoredPassword();
    const status = await activeSyncService.getStatus();
    set({
      syncConfig: updated,
      syncStatus: status,
      lastToast: '已从系统凭据库移除密码',
    });
  },

  testSyncConnection: async (input) => {
    if (!activeSyncService) {
      return { ok: false, message: '浏览器预览模式暂不支持直连同步，请在桌面端运行测试' };
    }
    return activeSyncService.testConnection(input);
  },

  runSyncNow: async (direction = 'both') => {
    if (!activeSyncService) return null;
    set({ syncBusy: true });
    try {
      const outcome = await activeSyncService.syncNow(direction, true);
      set({
        syncStatus: outcome.status,
        lastToast: outcome.ok
          ? outcome.deferred
            ? '当前已暂停自动同步，稍后再试'
            : `同步完成：拉取 ${outcome.pulled_events} 条，上传 ${outcome.pushed_events} 条`
          : '同步未完成，请检查网络或账号配置',
      });
      return outcome;
    } finally {
      set({ syncBusy: false });
    }
  },

  refreshSyncStatus: async () => {
    if (!activeSyncService) return;
    const status = await activeSyncService.getStatus();
    set({ syncStatus: status });
  },

  clearToast: () => set({ lastToast: null }),
}));

export function computeHomeSummary(
  state: MoraStudyStoreState,
  softOverrideNewCount: number,
): HomeComputedSummary {
  const settings: SchedulerSettings = {
    ...DEFAULT_SCHEDULER_SETTINGS,
    dailyReviewCap: DAILY_REVIEW_CAP,
    dailyNewGoal: DAILY_NEW_GOAL,
  };
  const engine = buildEngine(state.desiredRetention, state.fsrsWeights);
  const plan = buildDailyReviewQueue(Object.values(state.cardsById), engine, {
    nowMs: state.anchorNowMs,
    settings,
    consecutiveMissedDays:
      state.runtimeMode === 'web-preview' && state.activeLoadScenario === 'backlog' ? 4 : 0,
    softOverrideNewCount,
    isWeekend: false,
  });

  const reviewCount = plan.queue.length;
  const backlogReliefCount = plan.reliefSelectedCount;
  const newCount = plan.gate.effectiveNewToday;
  const completedToday = state.completedToday;
  const dailyTotal = completedToday + reviewCount + newCount;
  const progressPct = Math.min(100, Math.round((completedToday / Math.max(1, dailyTotal)) * 100));
  const etaMinutes = Math.max(1, Math.round(reviewCount * 0.2 + newCount * 0.3));

  let statusLine: string;
  if (plan.gate.zone === 'red') {
    statusLine = '先消化手头复习，今天暂缓新词';
  } else if (plan.gate.zone === 'yellow') {
    statusLine = '今天复习略多，新词已适当减少';
  } else {
    statusLine = `预计还需 ${etaMinutes} 分钟`;
  }

  return {
    plan,
    completedToday,
    reviewCount,
    backlogReliefCount,
    newCount,
    dailyTotal,
    progressPct,
    etaMinutes,
    statusLine,
    canSoftOverrideNew: plan.gate.zone === 'red',
  };
}

export function getLiveCardMemoryStats(
  state: MoraStudyStoreState,
  word: PreviewWordCard,
): LiveCardMemoryStats {
  const card = state.cardsById[word.id];
  if (!card || card.state === CARD_STATE.New) {
    return {
      stabilityDays: word.stabilityDays,
      retrievability: word.retrievability,
      nextIntervalDays: word.nextIntervalDays,
      reps: 0,
      lapses: 0,
      isMastered: card?.is_mastered === 1,
    };
  }
  const engine = buildEngine(state.desiredRetention, state.fsrsWeights);
  const nowMs = Date.now();
  const r = engine.retrievability(card, nowMs);
  const nextGood = engine.review(card, REVIEW_RATING.Good as ReviewRating, nowMs);

  return {
    stabilityDays: Math.round(card.stability * 10) / 10,
    retrievability: Math.round(r * 100) / 100,
    nextIntervalDays: Math.max(1, Math.round(nextGood.finalScheduledDays)),
    reps: card.reps,
    lapses: card.lapses,
    isMastered: card.is_mastered === 1,
  };
}

export function findStudyWordById(
  wordsById: Record<string, PreviewWordCard>,
  wordId: string,
): PreviewWordCard {
  return wordsById[wordId] ?? SAMPLE_WORDS.find((w) => w.id === wordId) ?? DEFAULT_SAMPLE_WORD;
}
