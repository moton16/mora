import {
  buildDailyReviewQueue,
  buildRevertedMap,
  CARD_STATE,
  chooseLoadAwareFuzz,
  createLearnSession,
  createMoraFsrs6Engine,
  createNewFsrsCard,
  createReviewSession,
  DAY_MS,
  type DailyQueuePlan,
  DEFAULT_SCHEDULER_SETTINGS,
  type GlobalWordId,
  generateUuidV7,
  HlcClock,
  type LearnChoiceOption,
  type LearnSessionAction,
  type LearnSessionState,
  type MoraFsrs6Engine,
  type MoraFsrsCard,
  REVIEW_RATING,
  type ReviewRating,
  type ReviewSessionAction,
  type ReviewSessionState,
  reduceCardState,
  reduceLearnSession,
  reduceReviewSession,
  type SchedulerSettings,
  SYNC_PROTOCOL_VERSION,
  type SyncEventEnvelope,
  selectSpreadNewWords,
} from '@mora/core';
import { create } from 'zustand';
import {
  DEFAULT_SAMPLE_WORD,
  type PreviewWordCard,
  SAMPLE_WORDS,
  type WordStatus,
} from '../data/sampleWords.ts';
import type { LoadState, MemoryPace } from '../theme/useMoraUiStore.ts';

const DESKTOP_DEVICE_ID = 'win-d35k7001' as const;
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

  // 1. Seed the 4 interactive rich sample cards with realistic due/stability states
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

  // 2. Seed background synthetic cohort to exercise the real five-layer FSRS-6 queue & gate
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

function buildLearnSessionFromSampleWords(
  masteredIds: ReadonlySet<string>,
  seed: number,
): LearnSessionState {
  const candidates = SAMPLE_WORDS.filter((w) => !masteredIds.has(w.id)).map((w) => ({
    wordId: w.id as GlobalWordId,
    word: w.word,
    familyRootId: w.familyRootId ?? w.word,
    etymSpreadKey: w.etymSpreadKey ?? null,
    source: w,
  }));

  const pool =
    candidates.length > 0
      ? candidates
      : SAMPLE_WORDS.map((w) => ({
          wordId: w.id as GlobalWordId,
          word: w.word,
          familyRootId: w.familyRootId ?? w.word,
          etymSpreadKey: w.etymSpreadKey ?? null,
          source: w,
        }));

  const spread = selectSpreadNewWords(pool, pool.length, { allowFallbackIfShort: true });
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
  cardsById: Record<string, MoraFsrsCard>,
  nowMs: number,
): ReviewSessionState {
  const richSet = new Set<string>(SAMPLE_WORDS.map((w) => w.id));
  const plannedRich = plan.queue
    .map((item) => item.card.word_id)
    .filter((id) => richSet.has(id) && cardsById[id]?.is_mastered !== 1);

  const wordIds: GlobalWordId[] =
    plannedRich.length > 0
      ? plannedRich
      : SAMPLE_WORDS.filter((w) => cardsById[w.id]?.is_mastered !== 1).map(
          (w) => w.id as GlobalWordId,
        );

  return createReviewSession(
    wordIds.length > 0 ? wordIds : [DEFAULT_SAMPLE_WORD.id as GlobalWordId],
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

interface MoraStudyStoreState {
  anchorNowMs: number;
  activeLoadScenario: LoadState;
  desiredRetention: number;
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

  syncPreferences: (loadState: LoadState, pace: MemoryPace) => void;
  startLearnSession: () => void;
  startReviewSession: (softOverrideNew: number) => void;
  dispatchLearn: (action: LearnSessionAction) => void;
  dispatchReview: (action: ReviewSessionAction) => void;
  setWordNote: (wordId: string, contentMd: string) => void;
  toggleMasterDerivation: (wordId: string) => void;
  clearToast: () => void;
}

const clock = new HlcClock(DESKTOP_DEVICE_ID);

function createInitialState(): Pick<
  MoraStudyStoreState,
  | 'anchorNowMs'
  | 'activeLoadScenario'
  | 'desiredRetention'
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

  return {
    anchorNowMs,
    activeLoadScenario: 'normal',
    desiredRetention,
    anchorCardsById: { ...cardsById },
    cardsById,
    events: [],
    hlcSeq: 0,
    sessionSeed: 42,
    completedToday: 34,
    notesById: {},
    derivationStatuses: {},
    learnSession: buildLearnSessionFromSampleWords(new Set(), 42),
    reviewSession: buildReviewSessionFromPlan(plan, cardsById, anchorNowMs),
    lastToast: null,
  };
}

function buildEngine(desiredRetention: number): MoraFsrs6Engine {
  return createMoraFsrs6Engine({ desiredRetention });
}

function appendEventAndReduceCard(
  state: MoraStudyStoreState,
  wordId: GlobalWordId,
  eventType: 'review.logged' | 'card.mastered' | 'card.unmastered',
  payload: unknown,
  nowMs: number,
): {
  nextCard: MoraFsrsCard;
  nextEvents: SyncEventEnvelope[];
  nextSeq: number;
} {
  const nextSeq = state.hlcSeq + 1;
  const hlc = clock.tick(nowMs);
  const env: SyncEventEnvelope = {
    v: SYNC_PROTOCOL_VERSION,
    event_id: generateUuidV7(nowMs),
    device_id: DESKTOP_DEVICE_ID,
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
  const engine = buildEngine(state.desiredRetention);
  const revertedMap = buildRevertedMap(nextEvents);
  const anchorCard = state.anchorCardsById[wordId] ?? null;

  const reduced = reduceCardState(wordId, wordEvents, revertedMap, engine, {
    anchorCard,
  });

  return {
    nextCard: reduced,
    nextEvents,
    nextSeq,
  };
}

export const useMoraStudyStore = create<MoraStudyStoreState>((set, get) => ({
  ...createInitialState(),

  syncPreferences: (loadState, pace) => {
    const nextDr = paceToDesiredRetention(pace);
    const cur = get();
    if (cur.activeLoadScenario === loadState && cur.desiredRetention === nextDr) {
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
        anchorCardsById: { ...cardsById },
        cardsById,
        events: [],
        hlcSeq: 0,
        completedToday: 34,
        learnSession: buildLearnSessionFromSampleWords(new Set(), cur.sessionSeed + 1),
        reviewSession: buildReviewSessionFromPlan(plan, cardsById, nowMs),
        sessionSeed: cur.sessionSeed + 1,
      });
      return;
    }

    set({ desiredRetention: nextDr });
  },

  startLearnSession: () => {
    const s = get();
    const mastered = new Set(
      Object.values(s.cardsById)
        .filter((c) => c.is_mastered === 1)
        .map((c) => c.word_id),
    );
    const nextSeed = s.sessionSeed + 1;
    set({
      sessionSeed: nextSeed,
      learnSession: buildLearnSessionFromSampleWords(mastered, nextSeed),
    });
  },

  startReviewSession: (softOverrideNew) => {
    const s = get();
    const nowMs = Date.now();
    const engine = buildEngine(s.desiredRetention);
    const plan = buildDailyReviewQueue(Object.values(s.cardsById), engine, {
      nowMs,
      settings: { dailyReviewCap: DAILY_REVIEW_CAP, dailyNewGoal: DAILY_NEW_GOAL },
      consecutiveMissedDays: s.activeLoadScenario === 'backlog' ? 4 : 0,
      softOverrideNewCount: softOverrideNew,
      isWeekend: false,
    });
    set({
      anchorNowMs: nowMs,
      reviewSession: buildReviewSessionFromPlan(plan, s.cardsById, nowMs),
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
    let lastToast: string | null = null;

    const engine = buildEngine(s.desiredRetention);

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
        const wordLabel = SAMPLE_WORDS.find((w) => w.id === eff.wordId)?.word ?? eff.wordId;
        lastToast = `已学会「${wordLabel}」`;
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
        const wordLabel = SAMPLE_WORDS.find((w) => w.id === eff.wordId)?.word ?? eff.wordId;
        lastToast = `已将「${wordLabel}」标为熟词`;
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
      lastToast: lastToast ?? s.lastToast,
    });
  },

  dispatchReview: (action) => {
    const s = get();
    const nowMs = Date.now();
    const { state: nextSession, effects } = reduceReviewSession(s.reviewSession, action);
    let cardsById = s.cardsById;
    let events = s.events;
    let hlcSeq = s.hlcSeq;
    let completedToday = s.completedToday;
    let lastToast: string | null = null;

    const engine = buildEngine(s.desiredRetention);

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
        const wordLabel = SAMPLE_WORDS.find((w) => w.id === eff.wordId)?.word ?? eff.wordId;
        lastToast = `已将「${wordLabel}」标为熟词`;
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
      lastToast: lastToast ?? s.lastToast,
    });
  },

  setWordNote: (wordId, contentMd) =>
    set((s) => ({
      notesById: { ...s.notesById, [wordId]: contentMd },
    })),

  toggleMasterDerivation: (wordId) =>
    set((s) => ({
      derivationStatuses: {
        ...s.derivationStatuses,
        [wordId]: s.derivationStatuses[wordId] === 'mastered' ? 'learning' : 'mastered',
      },
    })),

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
  const engine = buildEngine(state.desiredRetention);
  const plan = buildDailyReviewQueue(Object.values(state.cardsById), engine, {
    nowMs: state.anchorNowMs,
    settings,
    consecutiveMissedDays: state.activeLoadScenario === 'backlog' ? 4 : 0,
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

  // Human-friendly copy strictly following Design System v2 §1 Principle 4 (zero jargon)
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
  const engine = buildEngine(state.desiredRetention);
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

export function findSampleWordById(wordId: string): PreviewWordCard {
  return SAMPLE_WORDS.find((w) => w.id === wordId) ?? DEFAULT_SAMPLE_WORD;
}
