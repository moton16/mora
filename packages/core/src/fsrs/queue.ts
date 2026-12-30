import { fnv1a32 } from '../domain/hash.ts';
import type { GlobalWordId } from '../domain/wordId.ts';
import { isCardLeech, type MoraFsrs6Engine } from './engine.ts';
import {
  CARD_STATE,
  DAY_MS,
  type DailyQueuePlan,
  DEFAULT_SCHEDULER_SETTINGS,
  type GateZone,
  MAX_DAILY_NEW_GOAL,
  MIN_DAILY_NEW_GOAL,
  type MoraFsrsCard,
  type NewCardGateDecision,
  type PlannedReviewItem,
  type SchedulerSettings,
} from './types.ts';

/**
 * Normalizes a configured daily new-word goal into the supported 5..100 range.
 */
export function clampDailyNewGoal(goal: number): number {
  if (!Number.isFinite(goal)) return DEFAULT_SCHEDULER_SETTINGS.dailyNewGoal;
  return Math.max(MIN_DAILY_NEW_GOAL, Math.min(MAX_DAILY_NEW_GOAL, Math.round(goal)));
}

/**
 * Estimates the UTC completion date (`YYYY-MM-DD`) for finishing `remainingWords`
 * at `dailyNewGoal` words per day (`todayIso + ceil(remainingWords / goal)` days).
 * Returns `null` when in free study mode or when `dailyNewGoal <= 0`.
 */
export function estimateCompletionDate(
  remainingWords: number,
  dailyNewGoal: number,
  todayIso?: string,
  options?: { freeStudyMode?: boolean },
): string | null {
  if (options?.freeStudyMode) return null;
  if (!Number.isFinite(dailyNewGoal) || dailyNewGoal <= 0) return null;
  if (!Number.isFinite(remainingWords) || remainingWords < 0) return null;

  const baseIso = todayIso?.trim() || new Date().toISOString().slice(0, 10);
  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(baseIso);
  let baseMs: number;
  if (dateOnlyMatch?.[1] && dateOnlyMatch[2] && dateOnlyMatch[3]) {
    baseMs = Date.UTC(
      Number(dateOnlyMatch[1]),
      Number(dateOnlyMatch[2]) - 1,
      Number(dateOnlyMatch[3]),
    );
  } else {
    const parsed = Date.parse(baseIso);
    if (!Number.isFinite(parsed)) return null;
    const d = new Date(parsed);
    baseMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }

  const normalizedRemaining = Math.max(0, Math.ceil(remainingWords));
  const normalizedGoal = Math.max(1, Math.round(dailyNewGoal));
  const daysNeeded =
    normalizedRemaining === 0 ? 0 : Math.ceil(normalizedRemaining / normalizedGoal);
  const target = new Date(baseMs + daysNeeded * DAY_MS);
  return target.toISOString().slice(0, 10);
}

/** Overdue threshold separating Fresh Pool (<= 1d / < 2d) and Backlog Relief Pool (>= 2d). */
export const BACKLOG_OVERDUE_THRESHOLD_DAYS = 2;

/** Number of high-R Fresh warm-up cards pinned at the front of each session. */
export const SESSION_WARMUP_FRESH_COUNT = 3;

/** Session interleaving cadence: 3 Fresh : 1 Backlog Relief. */
export const INTERLEAVE_FRESH_PER_RELIEF = 3;

/**
 * Utility-Aging Score for the Backlog Relief Pool (spec §二.3 exact equation):
 *
 * Score(c) = R(t, S)
 *          + 0.12 * ln(1 + R * deltaS_good)
 *          + min(0.75, 0.35 * overdueDays / max(5, S))
 *          + 0.25 * I(S >= 10 && overdueDays >= 3 && R >= 0.50)
 */
export function computeUtilityAgingScore(params: {
  retrievability: number;
  deltaSGood: number;
  overdueDays: number;
  stability: number;
}): number {
  const r = Math.min(1, Math.max(0, params.retrievability));
  const deltaSGood = Math.max(0, params.deltaSGood);
  const overdueDays = Math.max(0, params.overdueDays);
  const stability = Math.max(0, params.stability);

  const delayedStabilityBonus = 0.12 * Math.log(1 + r * deltaSGood);
  const agingBonus = Math.min(0.75, 0.35 * (overdueDays / Math.max(5, stability)));
  const matureRescueBonus = stability >= 10 && overdueDays >= 3 && r >= 0.5 ? 0.25 : 0;

  return r + delayedStabilityBonus + agingBonus + matureRescueBonus;
}

export interface BuildDailyQueueOptions {
  nowMs: number;
  settings?: Partial<SchedulerSettings>;
  /** Consecutive missed days prior to today (triggers 60/40 recovery mode when >= 3). */
  consecutiveMissedDays?: number;
  /** Optional user soft-override on red-zone days (e.g., "+5 still want to learn"). */
  softOverrideNewCount?: number;
  /** Override weekend detection (defaults to UTC Saturday/Sunday of `nowMs`). */
  isWeekend?: boolean;
  /** Day identifier string used to seed subtle Fresh-pool tie-breaking jitter. */
  dayKey?: string;
}

function defaultIsUtcWeekend(nowMs: number): boolean {
  const dow = new Date(nowMs).getUTCDay();
  return dow === 0 || dow === 6;
}

function defaultDayKey(nowMs: number): string {
  return String(Math.floor(nowMs / DAY_MS));
}

function resolveEffectiveCap(settings: SchedulerSettings, isWeekend: boolean): number {
  if (isWeekend && settings.weekendLightMode) {
    return Math.max(1, Math.round(settings.dailyReviewCap * settings.weekendCapFactor));
  }
  return Math.max(1, Math.round(settings.dailyReviewCap));
}

/**
 * Layer 2: Dynamic New-Card Gate.
 *
 * Computes composite load ratio:
 *   rho = max(dueToday / dailyCap, 0.85 * avgProjectedDue7d / dailyCap)
 * - Green (rho <= 0.70): 100% dailyNewGoal
 * - Yellow (0.70 < rho < 0.95): linear throttle from 100% down to 20%
 * - Red (rho >= 0.95 or backlog > 0.3 * dailyCap): suggestedNewToday = 0
 *   (soft-overridable via `softOverrideNewCount`)
 */
export function evaluateNewCardGate(params: {
  dueTodayCount: number;
  avgProjectedDue7d: number;
  backlogCount: number;
  settings: SchedulerSettings;
  isWeekend: boolean;
  consecutiveMissedDays: number;
  softOverrideNewCount?: number;
}): NewCardGateDecision {
  const effectiveDailyCap = resolveEffectiveCap(params.settings, params.isWeekend);
  const dueTodayRatio = params.dueTodayCount / effectiveDailyCap;
  const projected7dRatio = 0.85 * (params.avgProjectedDue7d / effectiveDailyCap);
  const loadRatioRho = Math.max(dueTodayRatio, projected7dRatio);

  const recoveryMode =
    params.consecutiveMissedDays >= params.settings.recoveryMissedDaysThreshold ||
    params.backlogCount >= params.settings.recoveryBacklogRatio * effectiveDailyCap;

  const reliefRatio = recoveryMode ? 0.4 : 0.3;
  const reliefBudgetPerDay = Math.max(1, Math.round(effectiveDailyCap * reliefRatio));
  const estimatedClearDays =
    params.backlogCount === 0 ? 0 : Math.ceil(params.backlogCount / reliefBudgetPerDay);

  let zone: GateZone;
  let suggestedNewToday: number;
  const freeStudyMode = Boolean(params.settings.freeStudyMode);

  if (loadRatioRho >= 0.95 || params.backlogCount > 0.3 * effectiveDailyCap) {
    zone = 'red';
    suggestedNewToday = 0;
  } else if (loadRatioRho > 0.7) {
    zone = 'yellow';
    const progress = (loadRatioRho - 0.7) / (0.95 - 0.7);
    const factor = Math.max(0.2, Math.min(1, 1 - progress * 0.8));
    suggestedNewToday = Math.round(params.settings.dailyNewGoal * factor);
  } else {
    zone = 'green';
    suggestedNewToday = Math.max(0, Math.round(params.settings.dailyNewGoal));
  }

  if (freeStudyMode) {
    suggestedNewToday = Math.max(0, Math.round(params.settings.dailyNewGoal));
  }

  const softOverride = Math.max(0, Math.round(params.softOverrideNewCount ?? 0));
  const effectiveNewToday = Math.max(suggestedNewToday, softOverride);

  return {
    zone,
    loadRatioRho,
    dueTodayCount: params.dueTodayCount,
    avgProjectedDue7d: params.avgProjectedDue7d,
    backlogCount: params.backlogCount,
    effectiveDailyCap,
    suggestedNewToday,
    effectiveNewToday,
    recoveryMode,
    estimatedClearDays,
    freeStudyMode,
  };
}

/**
 * Builds today's complete five-layer anti-loan-shark & anti-starvation review plan.
 * Pure virtual queue orchestration: NEVER mutates input `cards` or their `due_at`/`S`/`D`.
 */
export function buildDailyReviewQueue(
  cards: readonly MoraFsrsCard[],
  engine: MoraFsrs6Engine,
  options: BuildDailyQueueOptions,
): DailyQueuePlan {
  const settings: SchedulerSettings = {
    ...DEFAULT_SCHEDULER_SETTINGS,
    ...options.settings,
  };
  const nowMs = options.nowMs;
  const isWeekend = options.isWeekend ?? defaultIsUtcWeekend(nowMs);
  const consecutiveMissedDays = Math.max(0, options.consecutiveMissedDays ?? 0);
  const dayKey = options.dayKey ?? defaultDayKey(nowMs);

  const horizon7dEndMs = nowMs + 7 * DAY_MS;
  let projectedNext7dTotal = 0;

  const freshCandidates: PlannedReviewItem[] = [];
  const reliefCandidates: PlannedReviewItem[] = [];

  for (const card of cards) {
    if (card.is_mastered === 1 || card.state === CARD_STATE.New) continue;

    const isDueNow = card.due_at !== null && card.due_at <= nowMs;
    const isBoosted = card.boost_until !== null && card.boost_until > nowMs;

    if (!isDueNow && card.due_at !== null && card.due_at <= horizon7dEndMs) {
      projectedNext7dTotal++;
    }

    if (!isDueNow && !isBoosted) continue;

    const overdueDays =
      card.due_at !== null && nowMs > card.due_at ? (nowMs - card.due_at) / DAY_MS : 0;
    const retrievability = engine.retrievability(card, nowMs);
    const deltaSGood = engine.deltaStabilityOnGood(card, nowMs);
    const utilityAgingScore = computeUtilityAgingScore({
      retrievability,
      deltaSGood,
      overdueDays,
      stability: card.stability,
    });

    const isBacklog = overdueDays >= BACKLOG_OVERDUE_THRESHOLD_DAYS;
    const item: PlannedReviewItem = {
      card,
      pool: isBacklog ? 'relief' : 'fresh',
      retrievability,
      overdueDays,
      deltaSGood,
      utilityAgingScore,
      isBoosted: !isDueNow && isBoosted,
    };

    if (isBacklog) {
      reliefCandidates.push(item);
    } else {
      freshCandidates.push(item);
    }
  }

  const dueTodayCount = freshCandidates.length + reliefCandidates.length;
  const backlogCount = reliefCandidates.length;
  const avgProjectedDue7d = projectedNext7dTotal / 7;

  const gate = evaluateNewCardGate({
    dueTodayCount,
    avgProjectedDue7d,
    backlogCount,
    settings,
    isWeekend,
    consecutiveMissedDays,
    softOverrideNewCount: options.softOverrideNewCount,
  });

  // Fresh Pool: sort by R descending + tiny deterministic micro-jitter (<= 0.015)
  // to scatter adjacent words from the same wordbook without distorting R ordering.
  const freshScores = new Map<GlobalWordId, number>();
  for (const item of freshCandidates) {
    const hashUnit = fnv1a32(`${dayKey}:${item.card.word_id}`) / 0xffffffff;
    const microJitter = (hashUnit - 0.5) * 0.015;
    freshScores.set(item.card.word_id, item.retrievability + microJitter);
  }
  freshCandidates.sort((a, b) => {
    const diff = (freshScores.get(b.card.word_id) ?? 0) - (freshScores.get(a.card.word_id) ?? 0);
    if (diff !== 0) return diff;
    return a.card.word_id < b.card.word_id ? -1 : a.card.word_id > b.card.word_id ? 1 : 0;
  });

  // Backlog Relief Pool: sort by Utility-Aging Score descending.
  reliefCandidates.sort((a, b) => {
    const diff = b.utilityAgingScore - a.utilityAgingScore;
    if (Math.abs(diff) > 1e-12) return diff;
    const overdueDiff = b.overdueDays - a.overdueDays;
    if (Math.abs(overdueDiff) > 1e-12) return overdueDiff;
    return a.card.word_id < b.card.word_id ? -1 : a.card.word_id > b.card.word_id ? 1 : 0;
  });

  // Dual-pool quota split: 70/30 normal, 60/40 recovery mode.
  const effectiveDailyCap = gate.effectiveDailyCap;
  const freshRatio = gate.recoveryMode ? 0.6 : 0.7;
  const ratioLabel: '70/30' | '60/40' = gate.recoveryMode ? '60/40' : '70/30';
  const freshTarget = Math.round(effectiveDailyCap * freshRatio);
  const reliefTarget = effectiveDailyCap - freshTarget;

  // Leech Guard (Layer 5): cap leeches across the entire daily queue.
  const leechDailyCap = Math.max(0, Math.round(settings.leechDailyCap));
  let leechesSelected = 0;
  const deferredLeechIds: GlobalWordId[] = [];
  const deferredLeechSet = new Set<GlobalWordId>();

  const selectedFresh: PlannedReviewItem[] = [];
  const selectedRelief: PlannedReviewItem[] = [];

  const pullFromPool = (
    source: readonly PlannedReviewItem[],
    cursorRef: { idx: number },
    dest: PlannedReviewItem[],
    maxAdd: number,
  ): number => {
    let added = 0;
    while (cursorRef.idx < source.length && added < maxAdd) {
      const item = source[cursorRef.idx];
      cursorRef.idx++;
      if (!item) break;
      const leech = item.card.is_leech === 1 || isCardLeech(item.card);
      if (leech) {
        if (leechesSelected >= leechDailyCap) {
          if (!deferredLeechSet.has(item.card.word_id)) {
            deferredLeechSet.add(item.card.word_id);
            deferredLeechIds.push(item.card.word_id);
          }
          continue;
        }
        leechesSelected++;
      }
      dest.push(item);
      added++;
    }
    return added;
  };

  const fCursorObj = { idx: 0 };
  const rCursorObj = { idx: 0 };

  // Pass 1: primary 70/30 or 60/40 quota allocation.
  pullFromPool(freshCandidates, fCursorObj, selectedFresh, freshTarget);
  pullFromPool(reliefCandidates, rCursorObj, selectedRelief, reliefTarget);

  // Pass 2: dynamic overflow — unused Relief budget flows to Fresh (up to 100%),
  // and unused Fresh budget flows to Relief so no review capacity is wasted.
  const remainingAfterPass1 = effectiveDailyCap - (selectedFresh.length + selectedRelief.length);
  if (remainingAfterPass1 > 0) {
    const addedFresh = pullFromPool(
      freshCandidates,
      fCursorObj,
      selectedFresh,
      remainingAfterPass1,
    );
    const remainingAfterFresh = remainingAfterPass1 - addedFresh;
    if (remainingAfterFresh > 0) {
      pullFromPool(reliefCandidates, rCursorObj, selectedRelief, remainingAfterFresh);
    }
  }

  // Record any remaining leeches left in the candidate pools beyond the cap.
  for (let i = fCursorObj.idx; i < freshCandidates.length; i++) {
    const c = freshCandidates[i]?.card;
    if (c && (c.is_leech === 1 || isCardLeech(c)) && !deferredLeechSet.has(c.word_id)) {
      deferredLeechSet.add(c.word_id);
      deferredLeechIds.push(c.word_id);
    }
  }
  for (let i = rCursorObj.idx; i < reliefCandidates.length; i++) {
    const c = reliefCandidates[i]?.card;
    if (c && (c.is_leech === 1 || isCardLeech(c)) && !deferredLeechSet.has(c.word_id)) {
      deferredLeechSet.add(c.word_id);
      deferredLeechIds.push(c.word_id);
    }
  }

  // Session micro-rhythm interleaving:
  // First 3 slots pinned to high-R Fresh warm-up cards, then 3 Fresh : 1 Relief cadence.
  const queue: PlannedReviewItem[] = [];
  let fi = 0;
  let ri = 0;

  while (fi < selectedFresh.length && queue.length < SESSION_WARMUP_FRESH_COUNT) {
    const item = selectedFresh[fi];
    fi++;
    if (item) queue.push(item);
  }

  while (fi < selectedFresh.length || ri < selectedRelief.length) {
    if (ri < selectedRelief.length) {
      const rItem = selectedRelief[ri];
      ri++;
      if (rItem) queue.push(rItem);
    }
    for (let k = 0; k < INTERLEAVE_FRESH_PER_RELIEF && fi < selectedFresh.length; k++) {
      const fItem = selectedFresh[fi];
      fi++;
      if (fItem) queue.push(fItem);
    }
  }

  return {
    queue,
    freshSelectedCount: selectedFresh.length,
    reliefSelectedCount: selectedRelief.length,
    freshAvailableCount: freshCandidates.length,
    reliefAvailableCount: reliefCandidates.length,
    backlogCount,
    dueTodayCount,
    effectiveDailyCap,
    recoveryMode: gate.recoveryMode,
    ratioLabel,
    gate,
    deferredLeechIds,
  };
}
