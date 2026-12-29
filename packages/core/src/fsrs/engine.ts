import {
  dateChrono,
  defineScheduler,
  type Grade,
  Rating,
  State,
  schedulerDesiredRetentionMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerStatsMiddleware,
} from 'ts-fsrs';
import {
  checkFSRS6Parameters,
  clipFSRS6Parameters,
  FSRS6_DEFAULT_WEIGHTS,
  FSRS6Model,
  forgettingCurve as fsrs6ForgettingCurve,
} from 'ts-fsrs/models/fsrs-6';
import type { GlobalWordId } from '../domain/wordId.ts';
import {
  CARD_STATE,
  type CardState,
  DAY_MS,
  DEFAULT_DESIRED_RETENTION,
  DEFAULT_MAXIMUM_INTERVAL_DAYS,
  FSRS_MODEL_VERSION,
  FSRS6_WEIGHT_COUNT,
  LEECH_MAX_STABILITY,
  LEECH_MIN_LAPSES,
  type MoraFsrsCard,
  type MoraFsrsEngineOptions,
  type MoraReviewOptions,
  type MoraReviewOutcome,
  REVIEW_RATING,
  type ReviewRating,
} from './types.ts';

/**
 * Synchronous FSRS-6 scheduler definition built explicitly on `FSRS6Model` (21 weights).
 *
 * Critical guarantees:
 * 1. NEVER uses `DefaultScheduler()` (which defaults to FSRS-7 in `ts-fsrs` v6).
 * 2. Omits random fuzzing middleware completely so every review/replay is 100% deterministic.
 * 3. Uses `learningSteps: []` / `relearningSteps: []` because Mora decouples intraday
 *    Learn 3-stage / Review session retries from FSRS memory state writes.
 */
const fsrs6SchedulerDefinition = defineScheduler({
  model: FSRS6Model,
  chrono: dateChrono,
}).use(
  schedulerDesiredRetentionMiddleware,
  schedulerStatsMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware,
);

export const MORA_FSRS6_DEFAULT_WEIGHTS: readonly number[] = Object.freeze([
  ...FSRS6_DEFAULT_WEIGHTS,
]);

/**
 * Validates and normalizes an explicit 21-dimensional FSRS-6 weight vector.
 */
export function validateFsrs6Weights(
  weights: readonly number[],
  options: { clip?: boolean; enableShortTerm?: boolean } = {},
): readonly number[] {
  const enableShortTerm = options.enableShortTerm ?? true;
  if (!Array.isArray(weights) || weights.length !== FSRS6_WEIGHT_COUNT) {
    throw new RangeError(
      `Mora locks ${FSRS_MODEL_VERSION} (${FSRS6_WEIGHT_COUNT} weights), received ${weights.length}`,
    );
  }
  for (let i = 0; i < weights.length; i++) {
    if (!Number.isFinite(weights[i])) {
      throw new RangeError(`FSRS-6 weight[${i}] must be finite, received ${String(weights[i])}`);
    }
  }
  const copy = Array.from(weights);
  if (options.clip) {
    return Object.freeze(clipFSRS6Parameters(copy, 0, enableShortTerm));
  }
  checkFSRS6Parameters(copy, 0, enableShortTerm);
  return Object.freeze(copy);
}

/**
 * Single source of truth for the Review example-hint anti-inflation rule:
 * once the user reveals the English example scaffold, Good(3) or Easy(4) is
 * automatically downgraded to Hard(2).
 */
export function resolveEffectiveReviewRating(
  rating: ReviewRating,
  usedHint: boolean,
): { effectiveRating: ReviewRating; downgradedByHint: boolean } {
  if (usedHint && rating >= REVIEW_RATING.Good) {
    return {
      effectiveRating: REVIEW_RATING.Hard,
      downgradedByHint: true,
    };
  }
  return {
    effectiveRating: rating,
    downgradedByHint: false,
  };
}

/**
 * Deterministic Leech predicate (`lapses >= 6 && stability < 3`).
 */
export function isCardLeech(card: Pick<MoraFsrsCard, 'lapses' | 'stability'>): boolean {
  return card.lapses >= LEECH_MIN_LAPSES && card.stability < LEECH_MAX_STABILITY;
}

export function createNewFsrsCard(wordId: GlobalWordId): MoraFsrsCard {
  return {
    word_id: wordId,
    state: CARD_STATE.New,
    due_at: null,
    stability: 0,
    difficulty: 0,
    reps: 0,
    lapses: 0,
    last_review_at: null,
    is_mastered: 0,
    is_starred: 0,
    is_leech: 0,
    boost_until: null,
    due_override_event_id: null,
    last_hlc: '',
    last_event_id: '',
    updated_at: 0,
  };
}

function toTsFsrsGrade(rating: ReviewRating): Grade {
  switch (rating) {
    case 1:
      return Rating.Again;
    case 2:
      return Rating.Hard;
    case 3:
      return Rating.Good;
    case 4:
      return Rating.Easy;
  }
}

function toCardState(state: State): CardState {
  switch (state) {
    case State.New:
      return CARD_STATE.New;
    case State.Learning:
      return CARD_STATE.Learning;
    case State.Review:
      return CARD_STATE.Review;
    case State.Relearning:
      return CARD_STATE.Relearning;
  }
}

function toScheduleStatus(state: CardState): 'new' | 'learning' | 'review' {
  switch (state) {
    case CARD_STATE.New:
      return 'new';
    case CARD_STATE.Learning:
    case CARD_STATE.Relearning:
      return 'learning';
    case CARD_STATE.Review:
      return 'review';
  }
}

export interface MoraFsrs6Engine {
  readonly modelVersion: typeof FSRS_MODEL_VERSION;
  readonly weights: readonly number[];
  readonly desiredRetention: number;
  readonly maximumInterval: number;
  readonly enableShortTerm: boolean;

  newCard(wordId: GlobalWordId): MoraFsrsCard;
  review(
    card: MoraFsrsCard,
    rating: ReviewRating,
    nowMs: number,
    options?: MoraReviewOptions,
  ): MoraReviewOutcome;
  preview(
    card: MoraFsrsCard,
    nowMs: number,
    options?: Pick<MoraReviewOptions, 'usedHint'>,
  ): Record<ReviewRating, MoraReviewOutcome>;
  forgettingCurve(elapsedDays: number, stability: number): number;
  retrievability(
    card: Pick<MoraFsrsCard, 'state' | 'stability' | 'last_review_at'>,
    nowMs: number,
  ): number;
  deltaStabilityOnGood(
    card: Pick<MoraFsrsCard, 'state' | 'stability' | 'difficulty' | 'last_review_at'>,
    nowMs: number,
  ): number;
  nextIntervalDays(stability: number, desiredRetention?: number): number;
}

/**
 * Instantiates a synchronous, deterministic FSRS-6 (21-weight) scheduling engine.
 */
export function createMoraFsrs6Engine(options: MoraFsrsEngineOptions = {}): MoraFsrs6Engine {
  const desiredRetention = options.desiredRetention ?? DEFAULT_DESIRED_RETENTION;
  if (!Number.isFinite(desiredRetention) || desiredRetention <= 0 || desiredRetention >= 1) {
    throw new RangeError(
      `desiredRetention must be strictly in (0, 1), received ${String(desiredRetention)}`,
    );
  }

  const maximumInterval = options.maximumInterval ?? DEFAULT_MAXIMUM_INTERVAL_DAYS;
  const enableShortTerm = options.enableShortTerm ?? true;
  const weights = options.weights
    ? validateFsrs6Weights(options.weights, {
        clip: options.clipWeights,
        enableShortTerm,
      })
    : MORA_FSRS6_DEFAULT_WEIGHTS;

  const scheduler = fsrs6SchedulerDefinition.create({
    config: {
      fractionalDays: false,
      weights: Array.from(weights),
      enableShortTerm,
      numRelearningSteps: 0,
      desiredRetention,
      learningSteps: [],
      relearningSteps: [],
      allowModelOverride: false,
      maximumInterval,
    },
  });

  if (scheduler.definition.model.name !== FSRS_MODEL_VERSION) {
    throw new Error(
      `Expected locked model "${FSRS_MODEL_VERSION}", got "${scheduler.definition.model.name}"`,
    );
  }

  const forgettingCurve = (elapsedDays: number, stability: number): number => {
    if (!Number.isFinite(stability) || stability <= 0) return 0;
    const t = Math.max(0, elapsedDays);
    return fsrs6ForgettingCurve(weights, t, stability);
  };

  const retrievability = (
    card: Pick<MoraFsrsCard, 'state' | 'stability' | 'last_review_at'>,
    nowMs: number,
  ): number => {
    if (card.state === CARD_STATE.New || card.stability <= 0 || card.last_review_at === null) {
      return 0;
    }
    const elapsedDays = Math.max(0, (nowMs - card.last_review_at) / DAY_MS);
    return forgettingCurve(elapsedDays, card.stability);
  };

  const deltaStabilityOnGood = (
    card: Pick<MoraFsrsCard, 'state' | 'stability' | 'difficulty' | 'last_review_at'>,
    nowMs: number,
  ): number => {
    if (card.state === CARD_STATE.New || card.stability <= 0 || card.last_review_at === null) {
      return 0;
    }
    const elapsedDays = Math.max(0, (nowMs - card.last_review_at) / DAY_MS);
    const r = forgettingCurve(elapsedDays, card.stability);
    const nextMemory = scheduler.model.step({
      memoryState: {
        stability: card.stability,
        difficulty: Math.min(10, Math.max(1, card.difficulty)),
      },
      rating: Rating.Good,
      elapsedDays,
      retrievability: r,
    });
    return Math.max(0, nextMemory.stability - card.stability);
  };

  const nextIntervalDays = (stability: number, targetRetention = desiredRetention): number => {
    if (!Number.isFinite(stability) || stability <= 0) return 1;
    const raw = scheduler.model.nextInterval({ stability, difficulty: 5 }, targetRetention);
    return Math.min(maximumInterval, Math.max(1, Math.round(raw)));
  };

  const review = (
    card: MoraFsrsCard,
    rating: ReviewRating,
    nowMs: number,
    reviewOptions: MoraReviewOptions = {},
  ): MoraReviewOutcome => {
    const usedHint = reviewOptions.usedHint ?? false;
    const { effectiveRating, downgradedByHint } = resolveEffectiveReviewRating(rating, usedHint);

    // Protect against clock rollback producing negative elapsed intervals.
    const reviewTime = card.last_review_at !== null ? Math.max(nowMs, card.last_review_at) : nowMs;
    const reviewDate = new Date(reviewTime);

    const isFreshNew =
      card.state === CARD_STATE.New || (card.stability <= 0 && card.difficulty <= 0);

    const tsCard = isFreshNew
      ? scheduler.newCard({ now: reviewDate })
      : {
          stability: Math.max(0.001, card.stability),
          difficulty: Math.min(10, Math.max(1, card.difficulty)),
          dueAt: new Date(card.due_at ?? reviewTime),
          lastReviewAt: card.last_review_at !== null ? new Date(card.last_review_at) : null,
          state: card.state as State,
          scheduleStatus: toScheduleStatus(card.state),
          reps: card.reps,
          lapses: card.lapses,
          scheduledDays: 0,
          learningStep: 0,
        };

    const elapsedDays =
      !isFreshNew && card.last_review_at !== null
        ? Math.max(0, (reviewTime - card.last_review_at) / DAY_MS)
        : 0;

    const result = scheduler.review({
      card: tsCard,
      grade: toTsFsrsGrade(effectiveRating),
      now: reviewDate,
    });

    const nextState = toCardState(result.card.state);
    const baseScheduledDays = result.card.scheduledDays;
    const requestedFuzz = Math.trunc(reviewOptions.fuzzOffsetDays ?? 0);
    const appliedFuzz = nextState === CARD_STATE.Review ? requestedFuzz : 0;

    let dueAt = result.card.dueAt.getTime();
    if (appliedFuzz !== 0) {
      dueAt = Math.max(reviewTime + DAY_MS, dueAt + appliedFuzz * DAY_MS);
    }

    const finalScheduledDays = Math.max(1, Math.round((dueAt - reviewTime) / DAY_MS));

    const nextCard: MoraFsrsCard = {
      ...card,
      state: nextState,
      due_at: dueAt,
      stability: result.card.stability,
      difficulty: result.card.difficulty,
      reps: result.card.reps,
      lapses: result.card.lapses,
      last_review_at: reviewTime,
      is_leech: isCardLeech({
        lapses: result.card.lapses,
        stability: result.card.stability,
      })
        ? 1
        : 0,
      due_override_event_id: null,
      updated_at: reviewTime,
    };

    return {
      card: nextCard,
      requestedRating: rating,
      effectiveRating,
      downgradedByHint,
      baseScheduledDays,
      finalScheduledDays,
      fuzzOffsetDays: appliedFuzz,
      elapsedDays,
    };
  };

  const preview = (
    card: MoraFsrsCard,
    nowMs: number,
    previewOptions: Pick<MoraReviewOptions, 'usedHint'> = {},
  ): Record<ReviewRating, MoraReviewOutcome> => ({
    [REVIEW_RATING.Again]: review(card, REVIEW_RATING.Again, nowMs, previewOptions),
    [REVIEW_RATING.Hard]: review(card, REVIEW_RATING.Hard, nowMs, previewOptions),
    [REVIEW_RATING.Good]: review(card, REVIEW_RATING.Good, nowMs, previewOptions),
    [REVIEW_RATING.Easy]: review(card, REVIEW_RATING.Easy, nowMs, previewOptions),
  });

  return {
    modelVersion: FSRS_MODEL_VERSION,
    weights,
    desiredRetention,
    maximumInterval,
    enableShortTerm,
    newCard: createNewFsrsCard,
    review,
    preview,
    forgettingCurve,
    retrievability,
    deltaStabilityOnGood,
    nextIntervalDays,
  };
}
