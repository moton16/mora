import { makeBuiltinWordId } from '../domain/wordId.ts';
import { createMoraFsrs6Engine } from './engine.ts';
import { chooseLoadAwareFuzz } from './fuzz.ts';
import { BACKLOG_OVERDUE_THRESHOLD_DAYS, buildDailyReviewQueue } from './queue.ts';
import {
  CARD_STATE,
  DAY_MS,
  DEFAULT_DESIRED_RETENTION,
  type GateZone,
  type MoraFsrsCard,
  REVIEW_RATING,
  type ReviewRating,
  type SimulationDaySnapshot,
  type SimulationOptions,
  type SimulationResult,
} from './types.ts';

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isBreakDay(day: number, ranges: readonly { startDay: number; endDay: number }[]): boolean {
  for (const r of ranges) {
    if (day >= r.startDay && day <= r.endDay) return true;
  }
  return false;
}

function buildFutureLoadMap(
  cards: readonly MoraFsrsCard[],
  nowMs: number,
  maxOffsetDays = 400,
): Map<number, number> {
  const map = new Map<number, number>();
  for (const card of cards) {
    if (card.is_mastered === 1 || card.state === CARD_STATE.New || card.due_at === null) continue;
    const offset = Math.round((card.due_at - nowMs) / DAY_MS);
    if (offset >= 1 && offset <= maxOffsetDays) {
      map.set(offset, (map.get(offset) ?? 0) + 1);
    }
  }
  return map;
}

/**
 * Deterministic multi-day FSRS-6 Monte Carlo simulator.
 *
 * Powers both `mora_simulate_fsrs` what-if diagnostics and 180-day boundary tests
 * comparing Mora's five-layer scheduler against `fifo`, `r_asc`, and `r_desc` baselines.
 */
export function simulateFsrsHorizon(options: SimulationOptions): SimulationResult {
  const days = Math.max(1, Math.round(options.days));
  const dailyNewGoal = Math.max(0, Math.round(options.dailyNewGoal));
  const dailyReviewCap = Math.max(1, Math.round(options.dailyReviewCap));
  const desiredRetention = options.desiredRetention ?? DEFAULT_DESIRED_RETENTION;
  const weekendLightMode = options.weekendLightMode ?? false;
  const leechDailyCap = options.leechDailyCap ?? 4;
  const breakRanges = options.breakRanges ?? [];
  const startEpochMs = options.startEpochMs ?? Date.UTC(2026, 0, 1, 9, 0, 0);

  const rng = createMulberry32(options.seed ?? 20261228);
  const engine = createMoraFsrs6Engine({
    desiredRetention,
    weights: options.weights,
  });

  const cards: MoraFsrsCard[] = options.initialCards
    ? options.initialCards.map((c) => ({ ...c }))
    : [];

  let nextSyntheticId = 100_000 + cards.length;
  let consecutiveMissedDays = 0;
  let totalReviews = 0;
  let totalLapses = 0;
  let totalNewGraduated = 0;
  let peakDailyReviews = 0;
  let maxBacklog = 0;

  // Track backlog recovery duration after the last configured break range.
  const lastBreakEndDay =
    breakRanges.length > 0 ? Math.max(...breakRanges.map((b) => b.endDay)) : null;
  let backlogClearDaysAfterBreak: number | null = null;
  let sawPostBreakBacklog = false;

  const dailySnapshots: SimulationDaySnapshot[] = [];

  for (let day = 0; day < days; day++) {
    const nowMs = startEpochMs + day * DAY_MS;
    const onBreak = isBreakDay(day, breakRanges);

    let dueBeforeReview = 0;
    let backlogBeforeReview = 0;
    for (const c of cards) {
      if (c.is_mastered === 1 || c.state === CARD_STATE.New || c.due_at === null) continue;
      if (c.due_at <= nowMs) {
        dueBeforeReview++;
        if ((nowMs - c.due_at) / DAY_MS >= BACKLOG_OVERDUE_THRESHOLD_DAYS) {
          backlogBeforeReview++;
        }
      }
    }

    if (onBreak) {
      consecutiveMissedDays++;
      if (backlogBeforeReview > maxBacklog) maxBacklog = backlogBeforeReview;
      dailySnapshots.push({
        day,
        isBreakDay: true,
        reviewedCount: 0,
        newGraduatedCount: 0,
        lapsesCount: 0,
        dueBeforeReview,
        backlogBeforeReview,
        backlogAfterReview: backlogBeforeReview,
        zone: 'red',
        recoveryMode: consecutiveMissedDays >= 3,
      });
      continue;
    }

    let selectedCards: MoraFsrsCard[];
    let newQuotaToday = dailyNewGoal;
    let zone: GateZone = 'green';
    let recoveryMode = false;

    if (options.policy === 'mora') {
      const plan = buildDailyReviewQueue(cards, engine, {
        nowMs,
        consecutiveMissedDays,
        settings: {
          dailyNewGoal,
          dailyReviewCap,
          desiredRetention,
          weekendLightMode,
          leechDailyCap,
        },
        dayKey: `sim-${day}`,
      });
      selectedCards = plan.queue.map((item) => item.card);
      newQuotaToday = plan.gate.suggestedNewToday;
      zone = plan.gate.zone;
      recoveryMode = plan.recoveryMode;
    } else {
      const dueCards = cards.filter(
        (c) =>
          c.is_mastered === 0 &&
          c.state !== CARD_STATE.New &&
          c.due_at !== null &&
          c.due_at <= nowMs,
      );
      if (options.policy === 'fifo') {
        dueCards.sort((a, b) => (a.due_at ?? 0) - (b.due_at ?? 0));
      } else if (options.policy === 'r_asc') {
        dueCards.sort((a, b) => engine.retrievability(a, nowMs) - engine.retrievability(b, nowMs));
      } else {
        dueCards.sort((a, b) => engine.retrievability(b, nowMs) - engine.retrievability(a, nowMs));
      }
      selectedCards = dueCards.slice(0, dailyReviewCap);
      zone =
        dueBeforeReview >= dailyReviewCap * 0.95
          ? 'red'
          : dueBeforeReview > dailyReviewCap * 0.7
            ? 'yellow'
            : 'green';
    }

    const futureLoadMap = options.policy === 'mora' ? buildFutureLoadMap(cards, nowMs) : null;
    const cardIndexById = new Map<string, number>();
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      if (c) cardIndexById.set(c.word_id, i);
    }

    let dayLapses = 0;
    for (const card of selectedCards) {
      const r = engine.retrievability(card, nowMs);
      const u = rng();
      let grade: ReviewRating;
      if (u < r) {
        grade = r < 0.72 && u > r * 0.85 ? REVIEW_RATING.Hard : REVIEW_RATING.Good;
      } else {
        grade = REVIEW_RATING.Again;
        dayLapses++;
      }

      let fuzzOffsetDays = 0;
      if (options.policy === 'mora' && futureLoadMap !== null) {
        const preliminary = engine.review(card, grade, nowMs);
        if (preliminary.baseScheduledDays >= 3) {
          const fuzz = chooseLoadAwareFuzz({
            baseIntervalDays: preliminary.baseScheduledDays,
            elapsedDays: preliminary.elapsedDays,
            dailyLoadByDayOffset: futureLoadMap,
            reviewNowMs: nowMs,
            weekendLightMode,
          });
          fuzzOffsetDays = fuzz.fuzzOffsetDays;
          futureLoadMap.set(
            fuzz.fuzzedIntervalDays,
            (futureLoadMap.get(fuzz.fuzzedIntervalDays) ?? 0) + 1,
          );
        }
      }

      const outcome = engine.review(card, grade, nowMs, { fuzzOffsetDays });
      const idx = cardIndexById.get(card.word_id);
      if (idx !== undefined) {
        cards[idx] = outcome.card;
      }
    }

    // Graduate new words for today (1 initial FSRS write per graduated word).
    for (let n = 0; n < newQuotaToday; n++) {
      nextSyntheticId++;
      const fresh = engine.newCard(makeBuiltinWordId(nextSyntheticId));
      // Realistic initial Learn graduation mix: 82% Good, 18% Hard.
      const initGrade: ReviewRating = rng() < 0.82 ? REVIEW_RATING.Good : REVIEW_RATING.Hard;
      const outcome = engine.review(fresh, initGrade, nowMs);
      cards.push(outcome.card);
    }

    totalReviews += selectedCards.length;
    totalLapses += dayLapses;
    totalNewGraduated += newQuotaToday;
    if (selectedCards.length > peakDailyReviews) {
      peakDailyReviews = selectedCards.length;
    }

    let backlogAfterReview = 0;
    for (const c of cards) {
      if (c.is_mastered === 1 || c.state === CARD_STATE.New || c.due_at === null) continue;
      if (c.due_at <= nowMs && (nowMs - c.due_at) / DAY_MS >= BACKLOG_OVERDUE_THRESHOLD_DAYS) {
        backlogAfterReview++;
      }
    }
    if (backlogAfterReview > maxBacklog) maxBacklog = backlogAfterReview;

    if (lastBreakEndDay !== null && day > lastBreakEndDay) {
      if (backlogBeforeReview > 0) sawPostBreakBacklog = true;
      if (sawPostBreakBacklog && backlogClearDaysAfterBreak === null && backlogAfterReview === 0) {
        backlogClearDaysAfterBreak = day - lastBreakEndDay;
      }
    }

    consecutiveMissedDays = 0;

    dailySnapshots.push({
      day,
      isBreakDay: false,
      reviewedCount: selectedCards.length,
      newGraduatedCount: newQuotaToday,
      lapsesCount: dayLapses,
      dueBeforeReview,
      backlogBeforeReview,
      backlogAfterReview,
      zone,
      recoveryMode,
    });
  }

  // Final horizon health audit
  const endNowMs = startEpochMs + days * DAY_MS;
  let endBacklog = 0;
  let matureCardCount = 0;
  let starvedMatureCount = 0;
  let learnedCount = 0;
  let belowHalfRetentionCount = 0;

  for (const c of cards) {
    if (c.is_mastered === 1 || c.state === CARD_STATE.New || c.due_at === null) continue;
    learnedCount++;
    const overdueDays = endNowMs > c.due_at ? (endNowMs - c.due_at) / DAY_MS : 0;
    if (overdueDays >= BACKLOG_OVERDUE_THRESHOLD_DAYS) {
      endBacklog++;
    }
    if (c.stability >= 15) {
      matureCardCount++;
      if (overdueDays > 14) {
        starvedMatureCount++;
      }
    }
    const rEnd = engine.retrievability(c, endNowMs);
    if (rEnd < 0.5) {
      belowHalfRetentionCount++;
    }
  }

  const activeDays = Math.max(1, dailySnapshots.filter((d) => !d.isBreakDay).length);

  return {
    policy: options.policy,
    days,
    totalReviews,
    totalLapses,
    totalNewGraduated,
    avgDailyReviews: totalReviews / activeDays,
    peakDailyReviews,
    forgettingRate: totalReviews > 0 ? totalLapses / totalReviews : 0,
    endBacklog,
    maxBacklog,
    starvedMatureCount,
    matureCardCount,
    starvedMatureRatio: matureCardCount > 0 ? starvedMatureCount / matureCardCount : 0,
    belowHalfRetentionCount,
    belowHalfRetentionRatio: learnedCount > 0 ? belowHalfRetentionCount / learnedCount : 0,
    backlogClearDaysAfterBreak,
    dailySnapshots,
  };
}
