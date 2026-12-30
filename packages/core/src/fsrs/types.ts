import type { GlobalWordId } from '../domain/wordId.ts';

export const DAY_MS = 86_400_000;

/** Locked algorithm model version (never silently drift to FSRS-7). */
export const FSRS_MODEL_VERSION = 'fsrs-6' as const;
export const FSRS6_WEIGHT_COUNT = 21 as const;

export const RETENTION_PRESETS = Object.freeze({
  easy: 0.85,
  balanced: 0.87,
  sprint: 0.9,
} as const);

export type RetentionPreset = keyof typeof RETENTION_PRESETS;
export const DEFAULT_DESIRED_RETENTION = RETENTION_PRESETS.balanced;
export const DEFAULT_MAXIMUM_INTERVAL_DAYS = 36_500;

export const MIN_DAILY_NEW_GOAL = 5 as const;
export const MAX_DAILY_NEW_GOAL = 100 as const;
export const DAILY_NEW_GOAL_PRESETS = Object.freeze([
  5, 10, 15, 20, 25, 30, 35, 50, 75, 100,
] as const);

export const WORD_ORDERS = Object.freeze(['ord', 'freq', 'random'] as const);
export type WordOrder = (typeof WORD_ORDERS)[number];

export const CARD_STATE = Object.freeze({
  New: 0,
  Learning: 1,
  Review: 2,
  Relearning: 3,
} as const);

export type CardState = (typeof CARD_STATE)[keyof typeof CARD_STATE];

export const REVIEW_RATING = Object.freeze({
  Again: 1,
  Hard: 2,
  Good: 3,
  Easy: 4,
} as const);

export type ReviewRating = (typeof REVIEW_RATING)[keyof typeof REVIEW_RATING];

/** Leech threshold locked across specs: lapses >= 6 && stability < 3. */
export const LEECH_MIN_LAPSES = 6;
export const LEECH_MAX_STABILITY = 3;

export interface MoraFsrsCard {
  word_id: GlobalWordId;
  state: CardState;
  due_at: number | null;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  last_review_at: number | null;
  is_mastered: 0 | 1;
  is_starred: 0 | 1;
  is_leech: 0 | 1;
  boost_until: number | null;
  due_override_event_id: string | null;
  last_hlc: string;
  last_event_id: string;
  updated_at: number;
}

export interface MoraFsrsEngineOptions {
  /** Target retention rate (default 0.87 balanced sweet spot). */
  desiredRetention?: number;
  /** Explicit 21-dimensional FSRS-6 parameter vector. */
  weights?: readonly number[];
  /** Clip slightly out-of-bounds weights instead of throwing (default false). */
  clipWeights?: boolean;
  /** Maximum review interval in days (default 36500). */
  maximumInterval?: number;
  /** Enable FSRS-6 same-day short-term stability update (default true). */
  enableShortTerm?: boolean;
}

export interface MoraReviewOptions {
  /** Whether the user revealed the example hint before recalling (forces Good/Easy -> Hard). */
  usedHint?: boolean;
  /** Deterministic load-aware fuzz offset in days (applied only to Review cards). */
  fuzzOffsetDays?: number;
}

export interface MoraReviewOutcome {
  card: MoraFsrsCard;
  requestedRating: ReviewRating;
  effectiveRating: ReviewRating;
  downgradedByHint: boolean;
  baseScheduledDays: number;
  finalScheduledDays: number;
  fuzzOffsetDays: number;
  elapsedDays: number;
}

export interface SchedulerSettings {
  dailyNewGoal: number;
  dailyReviewCap: number;
  desiredRetention: number;
  /** Free study mode bypasses backlog new-card throttling so users can learn without daily locks. */
  freeStudyMode?: boolean;
  /** New-word retrieval ordering strategy. */
  wordOrder?: WordOrder;
  weekendLightMode: boolean;
  /** Cap multiplier on weekends when `weekendLightMode` is enabled (default 0.6). */
  weekendCapFactor: number;
  /** Max leech cards allowed in one day's review queue (spec 3..5, default 4). */
  leechDailyCap: number;
  /** Backlog / dailyCap ratio that triggers 60/40 recovery mode (default 1.5). */
  recoveryBacklogRatio: number;
  /** Consecutive missed days that trigger 60/40 recovery mode (default 3). */
  recoveryMissedDaysThreshold: number;
}

export const DEFAULT_SCHEDULER_SETTINGS: Readonly<SchedulerSettings> = Object.freeze({
  dailyNewGoal: 20,
  dailyReviewCap: 80,
  desiredRetention: DEFAULT_DESIRED_RETENTION,
  freeStudyMode: false,
  wordOrder: 'ord',
  weekendLightMode: false,
  weekendCapFactor: 0.6,
  leechDailyCap: 4,
  recoveryBacklogRatio: 1.5,
  recoveryMissedDaysThreshold: 3,
});

export type GateZone = 'green' | 'yellow' | 'red';
export type QueuePoolKind = 'fresh' | 'relief';

export interface NewCardGateDecision {
  zone: GateZone;
  loadRatioRho: number;
  dueTodayCount: number;
  avgProjectedDue7d: number;
  backlogCount: number;
  effectiveDailyCap: number;
  suggestedNewToday: number;
  effectiveNewToday: number;
  recoveryMode: boolean;
  estimatedClearDays: number;
  freeStudyMode?: boolean;
}

export interface PlannedReviewItem {
  card: MoraFsrsCard;
  pool: QueuePoolKind;
  retrievability: number;
  overdueDays: number;
  deltaSGood: number;
  utilityAgingScore: number;
  isBoosted: boolean;
}

export interface DailyQueuePlan {
  queue: PlannedReviewItem[];
  freshSelectedCount: number;
  reliefSelectedCount: number;
  freshAvailableCount: number;
  reliefAvailableCount: number;
  backlogCount: number;
  dueTodayCount: number;
  effectiveDailyCap: number;
  recoveryMode: boolean;
  ratioLabel: '70/30' | '60/40';
  gate: NewCardGateDecision;
  deferredLeechIds: GlobalWordId[];
}

export interface LoadAwareFuzzOptions {
  baseIntervalDays: number;
  elapsedDays: number;
  maximumInterval?: number;
  /** Map of candidate day offset (relative to review day) -> currently scheduled due count. */
  dailyLoadByDayOffset: ReadonlyMap<number, number>;
  /** Reference review timestamp in ms (used for UTC weekday detection when weekendLightMode=true). */
  reviewNowMs: number;
  weekendLightMode?: boolean;
  weekendCapFactor?: number;
  /** Optional override for local-timezone weekend check. */
  isWeekendDayOffset?: (dayOffset: number) => boolean;
}

export interface LoadAwareFuzzResult {
  baseIntervalDays: number;
  fuzzedIntervalDays: number;
  fuzzOffsetDays: number;
  minInterval: number;
  maxInterval: number;
}

export type SimulationPolicy = 'mora' | 'fifo' | 'r_asc' | 'r_desc';

export interface SimulationBreakRange {
  startDay: number;
  endDay: number;
}

export interface SimulationOptions {
  policy: SimulationPolicy;
  days: number;
  dailyNewGoal: number;
  dailyReviewCap: number;
  desiredRetention?: number;
  weekendLightMode?: boolean;
  leechDailyCap?: number;
  breakRanges?: readonly SimulationBreakRange[];
  seed?: number;
  weights?: readonly number[];
  initialCards?: readonly MoraFsrsCard[];
  startEpochMs?: number;
}

export interface SimulationDaySnapshot {
  day: number;
  isBreakDay: boolean;
  reviewedCount: number;
  newGraduatedCount: number;
  lapsesCount: number;
  dueBeforeReview: number;
  backlogBeforeReview: number;
  backlogAfterReview: number;
  zone: GateZone;
  recoveryMode: boolean;
}

export interface SimulationResult {
  policy: SimulationPolicy;
  days: number;
  totalReviews: number;
  totalLapses: number;
  totalNewGraduated: number;
  avgDailyReviews: number;
  peakDailyReviews: number;
  forgettingRate: number;
  endBacklog: number;
  maxBacklog: number;
  starvedMatureCount: number;
  matureCardCount: number;
  starvedMatureRatio: number;
  belowHalfRetentionCount: number;
  belowHalfRetentionRatio: number;
  backlogClearDaysAfterBreak: number | null;
  dailySnapshots: SimulationDaySnapshot[];
}
