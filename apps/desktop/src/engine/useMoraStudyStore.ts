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
  type WordOrder,
} from '@mora/core';
import { create } from 'zustand';
import {
  type AgentNoteItem,
  buildSamplePreviewReviewLogs,
  DEFAULT_SAMPLE_WORD,
  type PreviewWordCard,
  SAMPLE_WORDS,
  WORD_BOOKS,
  type WordBookOption,
  type WordStatus,
} from '../data/sampleWords.ts';
import {
  addWordsToCustomWordbook,
  bootstrapDesktopDatabases,
  createCustomWordbook,
  type DesktopArticleItem,
  type DesktopAuditLogItem,
  deleteCustomWordbook,
  hydrateWordsByGlobalIds,
  loadDesktopUserSnapshot,
  loadReviewLogsForFitting,
  loadWordbooksFromDb,
  loadWorkingWordsFromDb,
  persistDesktopArticleRead,
  persistDesktopCardEvent,
  persistDesktopFsrsWeights,
  persistDesktopUserNote,
  persistImportedArticle,
  persistLocalSettings,
  renameCustomWordbook,
  revertAuditOperationDesktop,
} from '../platform/desktopRepo.ts';
import {
  describeTauriError,
  isTauriRuntime,
  listenUserDbChanged,
  type TauriAudioPackInfo,
  type TauriDataDirInfo,
  tauriListAudioPacks,
  tauriSetDataDir,
} from '../platform/tauriBridge.ts';
import {
  DEFAULT_WEBDAV_URL,
  type DesktopSyncConfig,
  type DesktopSyncMode,
  DesktopSyncService,
  type TestConnectionResult,
} from '../sync/desktopSyncService.ts';
import {
  type LoadState,
  type MemoryPace,
  type PersistedUiPrefs,
  setUiSettingsPersistenceHook,
  useMoraUiStore,
} from '../theme/useMoraUiStore.ts';

const FALLBACK_DEVICE_ID = 'win-d35k7001' as const;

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
  isStarred: boolean;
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

export type NoteSaveState = 'idle' | 'saving' | 'saved' | 'error';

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
  isRealDb: boolean,
): LearnSessionState {
  const unlearned = words.filter((w) => {
    const c = cardsById[w.id];
    return !c || (c.state === CARD_STATE.New && c.reps === 0 && c.is_mastered === 0);
  });

  // In real DB mode, never silently re-teach already learned words when unlearned is empty
  const candidateSource = isRealDb
    ? unlearned
    : unlearned.length > 0
      ? unlearned
      : words.filter((w) => cardsById[w.id]?.is_mastered !== 1);

  if (candidateSource.length === 0) {
    return createLearnSession([], {
      requeueOffset: 2,
      advanceSpacing: 2,
      audioChoiceProbability: 0,
      seed,
    });
  }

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
  wordsById: Record<string, PreviewWordCard>,
  cardsById: Record<string, MoraFsrsCard>,
  nowMs: number,
  isRealDb: boolean,
): ReviewSessionState {
  const plannedIds = plan.queue
    .map((item) => item.card.word_id)
    .filter((id) => Boolean(wordsById[id]) && cardsById[id]?.is_mastered !== 1);

  // Real DB mode: NEVER inject unlearned words into review queue when plannedIds is empty
  if (isRealDb) {
    return createReviewSession(plannedIds, {
      requeueAgainInSession: true,
      requeueOffset: 2,
      nowMs,
    });
  }

  const wordIds: GlobalWordId[] =
    plannedIds.length > 0
      ? plannedIds
      : Object.values(wordsById)
          .filter((w) => cardsById[w.id]?.is_mastered !== 1)
          .slice(0, 10)
          .map((w) => w.id as GlobalWordId);

  return createReviewSession(wordIds, {
    requeueAgainInSession: true,
    requeueOffset: 2,
    nowMs,
  });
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

function buildSchedulerSettingsFromUi(): SchedulerSettings {
  const ui = useMoraUiStore.getState();
  return {
    ...DEFAULT_SCHEDULER_SETTINGS,
    dailyNewGoal: ui.dailyNewGoal,
    dailyReviewCap: ui.dailyReviewCap,
    freeStudyMode: ui.freeStudyMode,
    wordOrder: ui.wordOrder,
  };
}

interface MoraStudyStoreState {
  runtimeMode: 'web-preview' | 'tauri-db' | 'tauri-setup' | 'tauri-error';
  bootstrapped: boolean;
  startupError: string | null;
  dataDirInfo: TauriDataDirInfo | null;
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
  dailyNewGoal: number;
  dailyReviewCap: number;
  freeStudyMode: boolean;
  wordOrder: WordOrder;
  anchorCardsById: Record<string, MoraFsrsCard>;
  cardsById: Record<string, MoraFsrsCard>;
  events: SyncEventEnvelope[];
  hlcSeq: number;
  sessionSeed: number;
  completedToday: number;
  notesById: Record<string, string>;
  agentNotesById: Record<string, AgentNoteItem[]>;
  noteSaveStateById: Record<string, NoteSaveState>;
  derivationStatuses: Record<string, WordStatus>;
  learnSession: LearnSessionState;
  reviewSession: ReviewSessionState;
  lastToast: string | null;

  // WebDAV sync UI state
  syncConfig: DesktopSyncConfig;
  syncStatus: SyncStatus | null;
  syncBusy: boolean;

  bootstrapDesktop: () => Promise<void>;
  retryBootstrap: () => Promise<void>;
  changeDataDir: (dirPath: string) => Promise<TauriDataDirInfo>;
  reloadFromUserDb: (reason?: string) => Promise<void>;
  selectWordbook: (bookId: string) => Promise<void>;
  ensureWordHydrated: (wordId: string) => Promise<PreviewWordCard | null>;
  hydrateWordIds: (wordIds: readonly string[]) => Promise<PreviewWordCard[]>;

  syncPreferences: (
    loadState: LoadState,
    pace: MemoryPace,
    groupSize?: number,
    plan?: {
      dailyNewGoal: number;
      dailyReviewCap: number;
      freeStudyMode: boolean;
      wordOrder: WordOrder;
    },
  ) => void;
  startLearnSession: () => Promise<void>;
  startReviewSession: (softOverrideNew: number) => Promise<boolean>;
  dispatchLearn: (action: LearnSessionAction) => void;
  dispatchReview: (action: ReviewSessionAction) => void;
  toggleStarWord: (wordId: GlobalWordId) => void;
  unmasterWord: (wordId: GlobalWordId) => void;
  setWordNote: (wordId: string, contentMd: string) => void;
  flushWordNote: (wordId?: string) => Promise<void>;
  adoptAgentNote: (wordId: string, contentMd: string) => void;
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
  importArticleMarkdown: (input: {
    title: string;
    contentMd: string;
    targetWordIds: string[];
    articleType?: 'story' | 'dialogue' | 'confusion_guide' | 'quiz';
  }) => Promise<DesktopArticleItem | null>;
  createBook: (name: string, description?: string) => Promise<string | null>;
  renameBook: (bookId: string, name: string) => Promise<void>;
  deleteBook: (bookId: string) => Promise<void>;
  addWordsToBook: (
    bookId: string,
    builtinWordIds: readonly string[],
    customWords: ReadonlyArray<{ word: string; meaning?: string; pos?: string }>,
  ) => Promise<{ addedCount: number; createdCustomCount: number }>;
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
const pendingNoteDrafts: Record<string, string> = {};

function createEmptyNativeState(dataDirInfo: TauriDataDirInfo | null, error: string | null) {
  const nowMs = Date.now();
  return {
    runtimeMode: error ? ('tauri-error' as const) : ('tauri-setup' as const),
    bootstrapped: true,
    startupError: error,
    dataDirInfo,
    dataDirPath: dataDirInfo?.dataDir ?? null,
    userDb: null,
    wordsDb: null,
    audioPacks: [],
    wordbooks: [],
    activeBookId: '',
    words: [],
    wordsById: {},
    articles: [],
    auditLogs: [],
    reviewLogs: [],
    anchorNowMs: nowMs,
    anchorCardsById: {},
    cardsById: {},
    events: [],
    hlcSeq: 0,
    completedToday: 0,
    notesById: {},
    agentNotesById: {},
    noteSaveStateById: {},
    learnSession: createLearnSession([], { seed: 1 }),
    reviewSession: createReviewSession([], { nowMs }),
  };
}

function createInitialState(): Pick<
  MoraStudyStoreState,
  | 'runtimeMode'
  | 'bootstrapped'
  | 'startupError'
  | 'dataDirInfo'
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
  | 'dailyNewGoal'
  | 'dailyReviewCap'
  | 'freeStudyMode'
  | 'wordOrder'
  | 'anchorCardsById'
  | 'cardsById'
  | 'events'
  | 'hlcSeq'
  | 'sessionSeed'
  | 'completedToday'
  | 'notesById'
  | 'agentNotesById'
  | 'noteSaveStateById'
  | 'derivationStatuses'
  | 'learnSession'
  | 'reviewSession'
  | 'lastToast'
  | 'syncConfig'
  | 'syncStatus'
  | 'syncBusy'
> {
  const anchorNowMs = Date.now();
  const ui = useMoraUiStore.getState();
  const desiredRetention = paceToDesiredRetention(ui.memoryPace);

  // On native Tauri runtime, NEVER populate fake progress or SAMPLE_WORDS before real DB loads
  if (isTauriRuntime()) {
    return {
      runtimeMode: 'tauri-setup',
      bootstrapped: false,
      startupError: null,
      dataDirInfo: null,
      dataDirPath: null,
      deviceId: FALLBACK_DEVICE_ID,
      userDb: null,
      wordsDb: null,
      audioPacks: [],
      lastDataVersion: 0,
      wordbooks: [],
      activeBookId: ui.activeBookId || '',
      words: [],
      wordsById: {},
      articles: [],
      auditLogs: [],
      reviewLogs: [],
      anchorNowMs,
      activeLoadScenario: 'normal',
      desiredRetention,
      fsrsWeights: null,
      groupSize: ui.groupSize,
      dailyNewGoal: ui.dailyNewGoal,
      dailyReviewCap: ui.dailyReviewCap,
      freeStudyMode: ui.freeStudyMode,
      wordOrder: ui.wordOrder,
      anchorCardsById: {},
      cardsById: {},
      events: [],
      hlcSeq: 0,
      sessionSeed: 42,
      completedToday: 0,
      notesById: {},
      agentNotesById: {},
      noteSaveStateById: {},
      derivationStatuses: {},
      learnSession: createLearnSession([], { seed: 42 }),
      reviewSession: createReviewSession([], { nowMs: anchorNowMs }),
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

  // Browser web-preview mode only
  const seedCards = makeRichSeedCards(anchorNowMs, 'normal');
  const cardsById: Record<string, MoraFsrsCard> = {};
  for (const c of seedCards) {
    cardsById[c.word_id] = c;
  }

  const engine = createMoraFsrs6Engine({ desiredRetention });
  const plan = buildDailyReviewQueue(seedCards, engine, {
    nowMs: anchorNowMs,
    settings: buildSchedulerSettingsFromUi(),
    isWeekend: false,
  });

  const sampleWords = [...SAMPLE_WORDS];
  const wordsById = indexWords(sampleWords);
  const sampleLogs = buildSamplePreviewReviewLogs(anchorNowMs, 34);

  return {
    runtimeMode: 'web-preview',
    bootstrapped: false,
    startupError: null,
    dataDirInfo: null,
    dataDirPath: null,
    deviceId: FALLBACK_DEVICE_ID,
    userDb: null,
    wordsDb: null,
    audioPacks: [],
    lastDataVersion: 0,

    wordbooks: [...WORD_BOOKS],
    activeBookId: ui.activeBookId || WORD_BOOKS[0]?.id || 'kaoyan-cet6',
    words: sampleWords,
    wordsById,
    articles: [],
    auditLogs: [],
    reviewLogs: sampleLogs,

    anchorNowMs,
    activeLoadScenario: 'normal',
    desiredRetention,
    fsrsWeights: null,
    groupSize: ui.groupSize,
    dailyNewGoal: ui.dailyNewGoal,
    dailyReviewCap: ui.dailyReviewCap,
    freeStudyMode: ui.freeStudyMode,
    wordOrder: ui.wordOrder,
    anchorCardsById: { ...cardsById },
    cardsById,
    events: [],
    hlcSeq: 0,
    sessionSeed: 42,
    completedToday: 34,
    notesById: {},
    agentNotesById: {},
    noteSaveStateById: {},
    derivationStatuses: {},
    learnSession: buildLearnSessionFromWords(sampleWords, {}, ui.groupSize, 42, false),
    reviewSession: buildReviewSessionFromPlan(plan, wordsById, cardsById, anchorNowMs, false),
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
  eventType:
    | 'review.logged'
    | 'card.mastered'
    | 'card.unmastered'
    | 'card.starred'
    | 'card.unstarred'
    | 'card.boosted',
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

function typedSettingsToUiPatch(
  typed: ReturnType<typeof loadDesktopUserSnapshot> extends Promise<infer T>
    ? T extends { typedSettings: infer S }
      ? S
      : never
    : never,
  settingsMap: Record<string, unknown>,
): Partial<PersistedUiPrefs> {
  const patch: Partial<PersistedUiPrefs> = {};
  if (settingsMap.themeId !== undefined || settingsMap.theme_id !== undefined) {
    patch.activeThemeId = typed.themeId;
  }
  if (settingsMap.wallpaperId !== undefined || settingsMap.wallpaper_id !== undefined) {
    patch.wallpaperId = typed.wallpaperId;
  }
  if (settingsMap.glassAlpha !== undefined || settingsMap.glass_alpha !== undefined) {
    patch.manualGlassAlpha = typed.glassAlpha;
  }
  if (settingsMap.fontFamily !== undefined || settingsMap.font_family !== undefined) {
    patch.fontStyle = typed.fontFamily === 'serif' ? 'serif' : 'sans';
  }
  if (settingsMap.wordSizeScale !== undefined || settingsMap.word_size_scale !== undefined) {
    patch.wordSize = typed.wordSizeScale >= 1.1 ? 'large' : 'normal';
  }
  if (settingsMap.groupSize !== undefined || settingsMap.group_size !== undefined) {
    patch.groupSize = typed.groupSize === 15 || typed.groupSize === 20 ? typed.groupSize : 10;
  }
  if (settingsMap.memoryPace !== undefined || settingsMap.memory_pace !== undefined) {
    patch.memoryPace =
      typed.memoryPace === 'easy'
        ? 'relaxed'
        : typed.memoryPace === 'sprint'
          ? 'solid'
          : 'balanced';
  }
  if (settingsMap.accentMode !== undefined || settingsMap.accent_mode !== undefined) {
    patch.accentMode = typed.accentMode;
  }
  if (
    settingsMap.showSyllablesOnReveal !== undefined ||
    settingsMap.show_syllables_on_reveal !== undefined
  ) {
    patch.showSyllablesOnReveal = typed.showSyllablesOnReveal;
  }
  if (settingsMap.autoPlayAudio !== undefined || settingsMap.auto_play_audio !== undefined) {
    patch.autoPlayAudio = typed.autoPlayAudio;
  }
  if (settingsMap.activeBookId !== undefined || settingsMap.active_book_id !== undefined) {
    patch.activeBookId = typed.activeBookId;
  }
  if (settingsMap.dailyNewGoal !== undefined || settingsMap.daily_new_goal !== undefined) {
    patch.dailyNewGoal = typed.dailyNewGoal;
  }
  if (settingsMap.dailyReviewCap !== undefined || settingsMap.daily_review_cap !== undefined) {
    patch.dailyReviewCap = typed.dailyReviewCap;
  }
  if (settingsMap.freeStudyMode !== undefined || settingsMap.free_study_mode !== undefined) {
    patch.freeStudyMode = typed.freeStudyMode;
  }
  if (settingsMap.wordOrder !== undefined || settingsMap.word_order !== undefined) {
    patch.wordOrder = typed.wordOrder;
  }
  if (
    settingsMap.onboardingCompleted !== undefined ||
    settingsMap.onboarding_completed !== undefined
  ) {
    patch.onboardingCompleted = typed.onboardingCompleted;
  }
  return patch;
}

function uiPatchToDbEntries(patch: Partial<PersistedUiPrefs>): Record<string, unknown> {
  const db: Record<string, unknown> = {};
  if (patch.activeThemeId !== undefined) db.themeId = patch.activeThemeId;
  if (patch.wallpaperId !== undefined) db.wallpaperId = patch.wallpaperId;
  if (patch.manualGlassAlpha !== undefined) db.glassAlpha = patch.manualGlassAlpha;
  if (patch.fontStyle !== undefined) db.fontFamily = patch.fontStyle;
  if (patch.wordSize !== undefined) db.wordSizeScale = patch.wordSize === 'large' ? 1.15 : 1;
  if (patch.groupSize !== undefined) db.groupSize = patch.groupSize;
  if (patch.memoryPace !== undefined) {
    db.memoryPace =
      patch.memoryPace === 'relaxed'
        ? 'easy'
        : patch.memoryPace === 'solid'
          ? 'sprint'
          : 'balanced';
  }
  if (patch.accentMode !== undefined) db.accentMode = patch.accentMode;
  if (patch.showSyllablesOnReveal !== undefined) {
    db.showSyllablesOnReveal = patch.showSyllablesOnReveal;
  }
  if (patch.autoPlayAudio !== undefined) db.autoPlayAudio = patch.autoPlayAudio;
  if (patch.activeBookId !== undefined) db.activeBookId = patch.activeBookId;
  if (patch.dailyNewGoal !== undefined) db.dailyNewGoal = patch.dailyNewGoal;
  if (patch.dailyReviewCap !== undefined) db.dailyReviewCap = patch.dailyReviewCap;
  if (patch.freeStudyMode !== undefined) db.freeStudyMode = patch.freeStudyMode;
  if (patch.wordOrder !== undefined) db.wordOrder = patch.wordOrder;
  if (patch.onboardingCompleted !== undefined) {
    db.onboardingCompleted = patch.onboardingCompleted;
  }
  return db;
}

async function runPersistNote(
  wordId: string,
  contentMd: string,
  getState: () => MoraStudyStoreState,
  setState: (
    partial:
      | Partial<MoraStudyStoreState>
      | ((s: MoraStudyStoreState) => Partial<MoraStudyStoreState>),
  ) => void,
): Promise<void> {
  const latest = getState();
  if (latest.runtimeMode !== 'tauri-db' || !latest.userDb) return;
  const nextSeq = latest.hlcSeq + 1;
  setState((s) => ({
    hlcSeq: nextSeq,
    noteSaveStateById: { ...s.noteSaveStateById, [wordId]: 'saving' },
  }));
  try {
    await persistDesktopUserNote(
      latest.userDb,
      latest.deviceId,
      activeClock,
      nextSeq,
      wordId as GlobalWordId,
      contentMd,
    );
    delete pendingNoteDrafts[wordId];
    setState((s) => ({
      noteSaveStateById: { ...s.noteSaveStateById, [wordId]: 'saved' },
    }));
    await activeSyncService?.notifyLocalWrite();
    await getState().refreshSyncStatus();
  } catch (err) {
    setState((s) => ({
      noteSaveStateById: { ...s.noteSaveStateById, [wordId]: 'error' },
      lastToast: `笔记保存失败：${describeTauriError(err)}`,
    }));
  }
}

export const useMoraStudyStore = create<MoraStudyStoreState>((set, get) => {
  // Wire UI store setting changes into `user.db` `user_settings` + HLC sync events
  setUiSettingsPersistenceHook((patch) => {
    const s = get();
    if (s.runtimeMode !== 'tauri-db' || !s.userDb) return;
    const entries = uiPatchToDbEntries(patch);
    if (Object.keys(entries).length === 0) return;
    let seq = s.hlcSeq;
    const db = s.userDb;
    const deviceId = s.deviceId;
    void persistLocalSettings(db, entries, {
      deviceId,
      clock: activeClock,
      nextSeq: () => {
        seq += 1;
        return seq;
      },
    })
      .then(() => {
        set({ hlcSeq: Math.max(get().hlcSeq, seq) });
        return activeSyncService?.notifyLocalWrite();
      })
      .catch((err) => {
        set({ lastToast: `设置保存失败：${describeTauriError(err)}` });
      });
  });

  // Flush pending note edits on window unload
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', () => {
      void get().flushWordNote();
    });
  }

  return {
    ...createInitialState(),

    bootstrapDesktop: async () => {
      if (get().bootstrapped && get().runtimeMode !== 'tauri-error') return;
      if (!isTauriRuntime()) {
        set({ bootstrapped: true, runtimeMode: 'web-preview' });
        return;
      }

      try {
        const handles = await bootstrapDesktopDatabases();
        if (!handles) {
          set({ bootstrapped: true });
          return;
        }

        // First-launch / no D: drive / missing setup -> clean setup state, zero fake data!
        if (handles.dataDirInfo.needsSetup) {
          set(createEmptyNativeState(handles.dataDirInfo, null));
          return;
        }

        const snapshot = await loadDesktopUserSnapshot(handles.userDb, handles.deviceId);
        activeClock = new HlcClock(handles.deviceId, snapshot.maxHlc);

        // Hydrate UI prefs from user_settings (merged cleanly with localStorage)
        const uiPatch = typedSettingsToUiPatch(snapshot.typedSettings, snapshot.settingsMap);
        if (Object.keys(uiPatch).length > 0) {
          useMoraUiStore.getState().hydratePersistedSettings(uiPatch);
        }
        const ui = useMoraUiStore.getState();

        const wordbooks = await loadWordbooksFromDb(handles.wordsDb, handles.userDb);
        const preferredBook = wordbooks.find((b) => b.id === ui.activeBookId);
        const activeBookId = preferredBook?.id ?? wordbooks[0]?.id ?? '';
        if (activeBookId && activeBookId !== ui.activeBookId) {
          ui.setActiveBookId(activeBookId);
        }

        const nowMs = Date.now();
        const cal = buildStudyCalendar(snapshot.reviewLogs, { nowMs, weeks: 12 });
        const fsrsWeights = parseStoredWeights(snapshot.settingsMap.fsrs_weights);
        const desiredRetention = paceToDesiredRetention(ui.memoryPace);
        const engine = buildEngine(desiredRetention, fsrsWeights);
        const schedulerSettings: SchedulerSettings = {
          ...DEFAULT_SCHEDULER_SETTINGS,
          dailyNewGoal: ui.dailyNewGoal,
          dailyReviewCap: ui.dailyReviewCap,
          freeStudyMode: ui.freeStudyMode,
          wordOrder: ui.wordOrder,
        };
        const plan = buildDailyReviewQueue(Object.values(snapshot.cardsById), engine, {
          nowMs,
          settings: schedulerSettings,
          isWeekend: false,
        });

        // Exact batch hydration for ALL planned review queue words (no slice(0, 50) cap!)
        const queueWordIds = plan.queue.map((item) => item.card.word_id);
        const words =
          handles.wordsDb || activeBookId
            ? await loadWorkingWordsFromDb(
                handles.wordsDb,
                handles.userDb,
                activeBookId,
                snapshot.cardsById,
                Math.max(120, ui.groupSize * 4),
                ui.wordOrder,
                queueWordIds,
              )
            : [];
        const wordsById = indexWords(words);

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
          startupError: null,
          dataDirInfo: handles.dataDirInfo,
          dataDirPath: handles.info.dataDir,
          deviceId: handles.deviceId,
          userDb: handles.userDb,
          wordsDb: handles.wordsDb,
          audioPacks: handles.audioPacks,
          lastDataVersion: snapshot.dataVersion,
          wordbooks,
          activeBookId,
          words,
          wordsById,
          articles: snapshot.articles,
          auditLogs: snapshot.auditLogs,
          reviewLogs: snapshot.reviewLogs,
          anchorNowMs: nowMs,
          desiredRetention,
          fsrsWeights,
          groupSize: ui.groupSize,
          dailyNewGoal: ui.dailyNewGoal,
          dailyReviewCap: ui.dailyReviewCap,
          freeStudyMode: ui.freeStudyMode,
          wordOrder: ui.wordOrder,
          anchorCardsById: { ...snapshot.cardsById },
          cardsById: snapshot.cardsById,
          events: [],
          hlcSeq: snapshot.hlcSeq,
          completedToday: cal.todayCompleted,
          notesById: snapshot.notesById,
          agentNotesById: snapshot.agentNotesById,
          learnSession: buildLearnSessionFromWords(
            words,
            snapshot.cardsById,
            ui.groupSize,
            get().sessionSeed + 1,
            true,
          ),
          reviewSession: buildReviewSessionFromPlan(
            plan,
            wordsById,
            snapshot.cardsById,
            nowMs,
            true,
          ),
          syncConfig,
          syncStatus,
        });

        if (unlistenDbChanged) unlistenDbChanged();
        unlistenDbChanged = await listenUserDbChanged(() => {
          void get().reloadFromUserDb('检测到外部数据更新，已自动刷新');
        });

        window.setTimeout(() => {
          activeSyncService?.triggerForegroundPull();
        }, 2000);
        window.addEventListener('focus', () => {
          activeSyncService?.triggerForegroundPull();
        });
      } catch (err) {
        // NEVER silently swallow Tauri startup errors into fake web-preview data!
        set(createEmptyNativeState(null, describeTauriError(err)));
      }
    },

    retryBootstrap: async () => {
      set({ bootstrapped: false, startupError: null });
      await get().bootstrapDesktop();
    },

    changeDataDir: async (dirPath) => {
      const updated = await tauriSetDataDir(dirPath);
      set({
        dataDirInfo: updated,
        dataDirPath: updated.dataDir,
        bootstrapped: false,
        startupError: null,
      });
      await get().bootstrapDesktop();
      return updated;
    },

    reloadFromUserDb: async (toastMessage) => {
      const s = get();
      if (s.runtimeMode !== 'tauri-db' || !s.userDb) return;

      const snapshot = await loadDesktopUserSnapshot(s.userDb, s.deviceId);
      activeClock = new HlcClock(s.deviceId, snapshot.maxHlc);
      const wordbooks = await loadWordbooksFromDb(s.wordsDb, s.userDb);
      const ui = useMoraUiStore.getState();
      const nowMs = Date.now();
      const cal = buildStudyCalendar(snapshot.reviewLogs, { nowMs, weeks: 12 });
      const syncStatus = activeSyncService ? await activeSyncService.getStatus() : s.syncStatus;
      const fsrsWeights = parseStoredWeights(snapshot.settingsMap.fsrs_weights);
      const engine = buildEngine(s.desiredRetention, fsrsWeights);
      const plan = buildDailyReviewQueue(Object.values(snapshot.cardsById), engine, {
        nowMs,
        settings: {
          ...DEFAULT_SCHEDULER_SETTINGS,
          dailyNewGoal: ui.dailyNewGoal,
          dailyReviewCap: ui.dailyReviewCap,
          freeStudyMode: ui.freeStudyMode,
          wordOrder: ui.wordOrder,
        },
        isWeekend: false,
      });

      const refreshed = await loadWorkingWordsFromDb(
        s.wordsDb,
        s.userDb,
        s.activeBookId || wordbooks[0]?.id || '',
        snapshot.cardsById,
        Math.max(120, s.groupSize * 4),
        ui.wordOrder,
        plan.queue.map((item) => item.card.word_id),
      );
      const nextWords = refreshed.length > 0 ? refreshed : s.words;
      const nextWordsById =
        refreshed.length > 0 ? { ...s.wordsById, ...indexWords(refreshed) } : s.wordsById;

      set({
        lastDataVersion: snapshot.dataVersion,
        wordbooks,
        words: nextWords,
        wordsById: nextWordsById,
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
        agentNotesById: snapshot.agentNotesById,
        syncStatus,
        lastToast: toastMessage ?? s.lastToast,
      });
    },

    selectWordbook: async (bookId) => {
      const s = get();
      set({ activeBookId: bookId });
      useMoraUiStore.getState().setActiveBookId(bookId);
      if (s.runtimeMode !== 'tauri-db' || !s.userDb) return;

      const ui = useMoraUiStore.getState();
      const loaded = await loadWorkingWordsFromDb(
        s.wordsDb,
        s.userDb,
        bookId,
        s.cardsById,
        Math.max(120, s.groupSize * 4),
        ui.wordOrder,
      );
      const mergedMap = { ...s.wordsById, ...indexWords(loaded) };
      const nextSeed = s.sessionSeed + 1;
      set({
        words: loaded,
        wordsById: mergedMap,
        sessionSeed: nextSeed,
        learnSession: buildLearnSessionFromWords(loaded, s.cardsById, s.groupSize, nextSeed, true),
      });
    },

    ensureWordHydrated: async (wordId) => {
      const s = get();
      const existing = s.wordsById[wordId];
      if (existing) return existing;
      if (s.runtimeMode !== 'tauri-db' || !s.userDb) return null;

      const hydrated = await hydrateWordsByGlobalIds(s.wordsDb, s.userDb, [wordId], s.cardsById);
      const card = hydrated[0];
      if (!card) return null;
      set((prev) => ({
        wordsById: { ...prev.wordsById, [card.id]: card },
      }));
      return card;
    },

    hydrateWordIds: async (wordIds) => {
      const s = get();
      if (wordIds.length === 0) return [];
      if (s.runtimeMode !== 'tauri-db' || !s.userDb) {
        return wordIds.map((id) => s.wordsById[id]).filter((w): w is PreviewWordCard => Boolean(w));
      }
      const missing = wordIds.filter((id) => !s.wordsById[id]);
      if (missing.length > 0) {
        const fetched = await hydrateWordsByGlobalIds(s.wordsDb, s.userDb, missing, s.cardsById);
        if (fetched.length > 0) {
          set((prev) => ({
            wordsById: { ...prev.wordsById, ...indexWords(fetched) },
          }));
        }
      }
      const latest = get().wordsById;
      return wordIds.map((id) => latest[id]).filter((w): w is PreviewWordCard => Boolean(w));
    },

    syncPreferences: (loadState, pace, groupSize, plan) => {
      const nextDr = paceToDesiredRetention(pace);
      const cur = get();
      const nextGroupSize = groupSize ?? cur.groupSize;
      const nextDailyNew = plan?.dailyNewGoal ?? cur.dailyNewGoal;
      const nextDailyReview = plan?.dailyReviewCap ?? cur.dailyReviewCap;
      const nextFreeStudy = plan?.freeStudyMode ?? cur.freeStudyMode;
      const nextWordOrder = plan?.wordOrder ?? cur.wordOrder;

      if (cur.runtimeMode !== 'web-preview') {
        const changedOrder = cur.wordOrder !== nextWordOrder;
        set({
          desiredRetention: nextDr,
          groupSize: nextGroupSize,
          dailyNewGoal: nextDailyNew,
          dailyReviewCap: nextDailyReview,
          freeStudyMode: nextFreeStudy,
          wordOrder: nextWordOrder,
        });
        if (changedOrder && cur.runtimeMode === 'tauri-db' && cur.activeBookId) {
          void cur.selectWordbook(cur.activeBookId);
        }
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
        const qPlan = buildDailyReviewQueue(seedCards, engine, {
          nowMs,
          settings: {
            ...DEFAULT_SCHEDULER_SETTINGS,
            dailyNewGoal: nextDailyNew,
            dailyReviewCap: nextDailyReview,
            freeStudyMode: nextFreeStudy,
            wordOrder: nextWordOrder,
          },
          consecutiveMissedDays: loadState === 'backlog' ? 4 : 0,
          isWeekend: false,
        });
        set({
          anchorNowMs: nowMs,
          activeLoadScenario: loadState,
          desiredRetention: nextDr,
          groupSize: nextGroupSize,
          dailyNewGoal: nextDailyNew,
          dailyReviewCap: nextDailyReview,
          freeStudyMode: nextFreeStudy,
          wordOrder: nextWordOrder,
          anchorCardsById: { ...cardsById },
          cardsById,
          events: [],
          hlcSeq: 0,
          completedToday: 34,
          reviewLogs: buildSamplePreviewReviewLogs(nowMs, 34),
          learnSession: buildLearnSessionFromWords(
            cur.words,
            {},
            nextGroupSize,
            cur.sessionSeed + 1,
            false,
          ),
          reviewSession: buildReviewSessionFromPlan(qPlan, cur.wordsById, cardsById, nowMs, false),
          sessionSeed: cur.sessionSeed + 1,
        });
        return;
      }

      set({
        desiredRetention: nextDr,
        groupSize: nextGroupSize,
        dailyNewGoal: nextDailyNew,
        dailyReviewCap: nextDailyReview,
        freeStudyMode: nextFreeStudy,
        wordOrder: nextWordOrder,
      });
    },

    startLearnSession: async () => {
      const s = get();
      const nextSeed = s.sessionSeed + 1;
      const isRealDb = s.runtimeMode === 'tauri-db';
      let poolWords = s.words;

      if (isRealDb && s.userDb && s.activeBookId) {
        const loaded = await loadWorkingWordsFromDb(
          s.wordsDb,
          s.userDb,
          s.activeBookId,
          s.cardsById,
          Math.max(120, s.groupSize * 4),
          s.wordOrder,
        );
        poolWords = loaded;
        set({ words: loaded, wordsById: { ...s.wordsById, ...indexWords(loaded) } });
      }

      set({
        sessionSeed: nextSeed,
        learnSession: buildLearnSessionFromWords(
          poolWords,
          get().cardsById,
          s.groupSize,
          nextSeed,
          isRealDb,
        ),
      });
    },

    startReviewSession: async (softOverrideNew) => {
      const s = get();
      const isRealDb = s.runtimeMode === 'tauri-db';
      const nowMs = Date.now();
      const engine = buildEngine(s.desiredRetention, s.fsrsWeights);
      const plan = buildDailyReviewQueue(Object.values(s.cardsById), engine, {
        nowMs,
        settings: {
          ...DEFAULT_SCHEDULER_SETTINGS,
          dailyNewGoal: s.dailyNewGoal,
          dailyReviewCap: s.dailyReviewCap,
          freeStudyMode: s.freeStudyMode,
          wordOrder: s.wordOrder,
        },
        consecutiveMissedDays:
          s.runtimeMode === 'web-preview' && s.activeLoadScenario === 'backlog' ? 4 : 0,
        softOverrideNewCount: softOverrideNew,
        isWeekend: false,
      });

      const queueIds = plan.queue.map((item) => item.card.word_id);
      if (isRealDb && queueIds.length === 0) {
        set({
          anchorNowMs: nowMs,
          reviewSession: createReviewSession([], { nowMs }),
          lastToast: '今日暂无待复习词，去新学一组或听听随身听吧',
        });
        return false;
      }

      let wordsById = s.wordsById;
      if (isRealDb && s.userDb && queueIds.length > 0) {
        const missing = queueIds.filter((id) => !wordsById[id]);
        if (missing.length > 0) {
          const hydrated = await hydrateWordsByGlobalIds(s.wordsDb, s.userDb, missing, s.cardsById);
          if (hydrated.length > 0) {
            wordsById = { ...wordsById, ...indexWords(hydrated) };
          }
        }
      }

      set({
        anchorNowMs: nowMs,
        wordsById,
        reviewSession: buildReviewSessionFromPlan(plan, wordsById, s.cardsById, nowMs, isRealDb),
      });
      return true;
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
            try {
              await fn();
            } catch (err) {
              set({ lastToast: `学习记录保存失败：${describeTauriError(err)}` });
            }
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
            try {
              await fn();
            } catch (err) {
              set({ lastToast: `复习记录保存失败：${describeTauriError(err)}` });
            }
          }
          await activeSyncService?.notifyLocalWrite();
          await get().refreshSyncStatus();
        })();
      }
    },

    toggleStarWord: (wordId) => {
      const cur = get();
      const currentlyStarred = cur.cardsById[wordId]?.is_starred === 1;
      const nowMs = Date.now();
      const res = appendEventAndReduceCard(
        cur,
        wordId,
        currentlyStarred ? 'card.unstarred' : 'card.starred',
        { source: 'ui_star' },
        nowMs,
      );
      set({
        cardsById: { ...cur.cardsById, [wordId]: res.nextCard },
        events: res.nextEvents,
        hlcSeq: res.nextSeq,
        lastToast: currentlyStarred ? '已移出生词本' : '已收藏到生词本',
      });
      if (cur.userDb) {
        const db = cur.userDb;
        void persistDesktopCardEvent(db, res.nextCard, res.event)
          .then(() => activeSyncService?.notifyLocalWrite())
          .then(() => get().refreshSyncStatus())
          .catch((err) => set({ lastToast: `收藏状态保存失败：${describeTauriError(err)}` }));
      }
    },

    unmasterWord: (wordId) => {
      const cur = get();
      const nowMs = Date.now();
      const res = appendEventAndReduceCard(
        cur,
        wordId,
        'card.unmastered',
        { source: 'mastered_list' },
        nowMs,
      );
      set({
        cardsById: { ...cur.cardsById, [wordId]: res.nextCard },
        events: res.nextEvents,
        hlcSeq: res.nextSeq,
        lastToast: '已取消标熟，词条将重新参与复习',
      });
      if (cur.userDb) {
        const db = cur.userDb;
        void persistDesktopCardEvent(db, res.nextCard, res.event)
          .then(() => activeSyncService?.notifyLocalWrite())
          .then(() => get().refreshSyncStatus())
          .catch((err) => set({ lastToast: `取消标熟失败：${describeTauriError(err)}` }));
      }
    },

    setWordNote: (wordId, contentMd) => {
      pendingNoteDrafts[wordId] = contentMd;
      set((s) => ({
        notesById: { ...s.notesById, [wordId]: contentMd },
        noteSaveStateById: {
          ...s.noteSaveStateById,
          [wordId]: s.runtimeMode === 'tauri-db' ? 'saving' : 'saved',
        },
      }));

      const s = get();
      if (s.runtimeMode !== 'tauri-db' || !s.userDb) return;
      if (noteSaveTimers[wordId]) clearTimeout(noteSaveTimers[wordId]);
      noteSaveTimers[wordId] = setTimeout(() => {
        delete noteSaveTimers[wordId];
        const draft = pendingNoteDrafts[wordId] ?? contentMd;
        void runPersistNote(wordId, draft, get, set);
      }, 650);
    },

    flushWordNote: async (wordId) => {
      const ids = wordId ? [wordId] : Object.keys(pendingNoteDrafts);
      for (const id of ids) {
        if (noteSaveTimers[id]) {
          clearTimeout(noteSaveTimers[id]);
          delete noteSaveTimers[id];
        }
        const draft = pendingNoteDrafts[id];
        if (draft !== undefined) {
          await runPersistNote(id, draft, get, set);
        }
      }
    },

    adoptAgentNote: (wordId, contentMd) => {
      const cur = get().notesById[wordId] ?? '';
      const merged = cur.trim() ? `${cur.trim()}\n\n${contentMd.trim()}` : contentMd.trim();
      get().setWordNote(wordId, merged);
      void get().flushWordNote(wordId);
      set({ lastToast: '已采纳到我的笔记' });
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
          .catch((err) => set({ lastToast: `更新派生词状态失败：${describeTauriError(err)}` }));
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
          try {
            await fn();
          } catch (err) {
            set({ lastToast: `加强队列写入失败：${describeTauriError(err)}` });
          }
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
      set({ audioPacks: packs, bootstrapped: false });
      await get().bootstrapDesktop();
      if (toastMessage) {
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
        await persistDesktopArticleRead(
          s.userDb,
          s.deviceId,
          activeClock,
          nextSeq,
          articleId,
        ).catch((err) => set({ lastToast: `短文已读状态保存失败：${describeTauriError(err)}` }));
        await activeSyncService?.notifyLocalWrite();
      }
    },

    importArticleMarkdown: async (input) => {
      const s = get();
      if (s.runtimeMode !== 'tauri-db' || !s.userDb) {
        const fake: DesktopArticleItem = {
          id: `art_preview_${Date.now()}`,
          title: input.title,
          articleType: input.articleType ?? 'story',
          contentMd: input.contentMd,
          targetWordIds: input.targetWordIds,
          isRead: false,
          createdAt: Date.now(),
        };
        set((prev) => ({
          articles: [fake, ...prev.articles],
          lastToast: '已导入短文（预览模式）',
        }));
        return fake;
      }
      const nextSeq = s.hlcSeq + 1;
      set({ hlcSeq: nextSeq });
      const created = await persistImportedArticle(
        s.userDb,
        s.deviceId,
        activeClock,
        nextSeq,
        input,
      );
      set((prev) => ({
        articles: [created, ...prev.articles],
        lastToast: `已导入短文「${created.title}」`,
      }));
      await activeSyncService?.notifyLocalWrite();
      return created;
    },

    createBook: async (name, description) => {
      const s = get();
      const clean = name.trim();
      if (!clean) return null;
      if (s.runtimeMode !== 'tauri-db' || !s.userDb) {
        const id = `ub_preview_${Date.now()}`;
        set((prev) => ({
          wordbooks: [
            ...prev.wordbooks,
            {
              id,
              name: clean,
              learned: 0,
              total: 0,
              source: '我的自建词本',
              license: '用户私有',
              sourceType: 'custom',
              description,
            },
          ],
          lastToast: `已创建词本「${clean}」`,
        }));
        return id;
      }
      let seq = s.hlcSeq;
      const id = await createCustomWordbook(
        s.userDb,
        s.deviceId,
        activeClock,
        () => {
          seq += 1;
          return seq;
        },
        clean,
        description,
      );
      set({ hlcSeq: seq });
      await get().reloadFromUserDb(`已创建词本「${clean}」`);
      await activeSyncService?.notifyLocalWrite();
      return id;
    },

    renameBook: async (bookId, name) => {
      const s = get();
      const clean = name.trim();
      if (!clean) return;
      if (s.runtimeMode !== 'tauri-db' || !s.userDb) {
        set((prev) => ({
          wordbooks: prev.wordbooks.map((b) => (b.id === bookId ? { ...b, name: clean } : b)),
          lastToast: '已重命名词本',
        }));
        return;
      }
      let seq = s.hlcSeq;
      await renameCustomWordbook(
        s.userDb,
        s.deviceId,
        activeClock,
        () => {
          seq += 1;
          return seq;
        },
        bookId,
        clean,
      );
      set({ hlcSeq: seq });
      await get().reloadFromUserDb('已重命名词本');
      await activeSyncService?.notifyLocalWrite();
    },

    deleteBook: async (bookId) => {
      const s = get();
      if (s.runtimeMode !== 'tauri-db' || !s.userDb) {
        set((prev) => ({
          wordbooks: prev.wordbooks.filter((b) => b.id !== bookId),
          lastToast: '已删除词本',
        }));
        return;
      }
      let seq = s.hlcSeq;
      await deleteCustomWordbook(
        s.userDb,
        s.deviceId,
        activeClock,
        () => {
          seq += 1;
          return seq;
        },
        bookId,
      );
      set({ hlcSeq: seq });
      await get().reloadFromUserDb('已删除词本');
      await activeSyncService?.notifyLocalWrite();
    },

    addWordsToBook: async (bookId, builtinWordIds, customWords) => {
      const s = get();
      if (s.runtimeMode !== 'tauri-db' || !s.userDb) {
        set({
          lastToast: `已预览加入 ${builtinWordIds.length + customWords.length} 个词`,
        });
        return {
          addedCount: builtinWordIds.length + customWords.length,
          createdCustomCount: customWords.length,
        };
      }
      let seq = s.hlcSeq;
      const res = await addWordsToCustomWordbook(
        s.userDb,
        s.deviceId,
        activeClock,
        () => {
          seq += 1;
          return seq;
        },
        bookId,
        builtinWordIds,
        customWords,
      );
      set({ hlcSeq: seq });
      await get().reloadFromUserDb(
        `已加入 ${res.addedCount} 个词（新建自定义词 ${res.createdCustomCount} 个）`,
      );
      await activeSyncService?.notifyLocalWrite();
      return res;
    },

    revertAuditOp: async (opId) => {
      const s = get();
      if (s.runtimeMode !== 'tauri-db' || !s.userDb) return;
      const nextSeq = s.hlcSeq + 1;
      set({ hlcSeq: nextSeq });
      const res = await revertAuditOperationDesktop(
        s.userDb,
        s.deviceId,
        activeClock,
        nextSeq,
        opId,
      );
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
  };
});

export function computeHomeSummary(
  state: MoraStudyStoreState,
  softOverrideNewCount: number,
): HomeComputedSummary {
  const settings: SchedulerSettings = {
    ...DEFAULT_SCHEDULER_SETTINGS,
    dailyNewGoal: state.dailyNewGoal,
    dailyReviewCap: state.dailyReviewCap,
    freeStudyMode: state.freeStudyMode,
    wordOrder: state.wordOrder,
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
  if (state.freeStudyMode) {
    statusLine = reviewCount > 0 ? `自由学 · 预计 ${etaMinutes} 分钟` : '自由学 · 随时开始';
  } else if (plan.gate.zone === 'red') {
    statusLine = '先消化手头复习，今天暂缓新词';
  } else if (plan.gate.zone === 'yellow') {
    statusLine = '今天复习略多，新词已适当减少';
  } else if (reviewCount === 0 && newCount === 0) {
    statusLine = '今日任务已完成';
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
    canSoftOverrideNew: !state.freeStudyMode && plan.gate.zone === 'red',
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
      isStarred: card?.is_starred === 1,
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
    isStarred: card.is_starred === 1,
  };
}

export function findStudyWordById(
  wordsById: Record<string, PreviewWordCard>,
  wordId: string,
): PreviewWordCard | null {
  return wordsById[wordId] ?? null;
}
