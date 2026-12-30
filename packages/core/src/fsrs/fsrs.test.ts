import { describe, expect, it } from 'vitest';
import { makeBuiltinWordId } from '../domain/wordId.ts';
import {
  buildDailyReviewQueue,
  CARD_STATE,
  chooseLoadAwareFuzz,
  clampDailyNewGoal,
  computeUtilityAgingScore,
  createMoraFsrs6Engine,
  DAY_MS,
  DEFAULT_DESIRED_RETENTION,
  estimateCompletionDate,
  FSRS_MODEL_VERSION,
  FSRS6_WEIGHT_COUNT,
  isCardLeech,
  MORA_FSRS6_DEFAULT_WEIGHTS,
  type MoraFsrsCard,
  REVIEW_RATING,
  simulateFsrsHorizon,
  validateFsrs6Weights,
} from './index.ts';

const BASE_NOW = Date.UTC(2026, 5, 10, 9, 0, 0); // Wednesday

function makeReviewCard(id: number, overrides: Partial<MoraFsrsCard> = {}): MoraFsrsCard {
  const stability = overrides.stability ?? 10;
  const dueAt = overrides.due_at !== undefined ? overrides.due_at : BASE_NOW;
  const lastReviewAt =
    overrides.last_review_at !== undefined
      ? overrides.last_review_at
      : (dueAt ?? BASE_NOW) - Math.round(stability * DAY_MS);

  return {
    word_id: makeBuiltinWordId(id),
    state: CARD_STATE.Review,
    due_at: dueAt,
    stability,
    difficulty: 5,
    reps: 4,
    lapses: 0,
    last_review_at: lastReviewAt,
    is_mastered: 0,
    is_starred: 0,
    is_leech: 0,
    boost_until: null,
    due_override_event_id: null,
    last_hlc: '',
    last_event_id: '',
    updated_at: lastReviewAt ?? BASE_NOW,
    ...overrides,
  };
}

describe('FSRS-6 locked 21-weight engine', () => {
  it('locks model to fsrs-6 with 21 weights and default DR=0.87, rejecting other lengths', () => {
    const engine = createMoraFsrs6Engine();
    expect(engine.modelVersion).toBe(FSRS_MODEL_VERSION);
    expect(engine.weights).toHaveLength(FSRS6_WEIGHT_COUNT);
    expect(engine.desiredRetention).toBe(DEFAULT_DESIRED_RETENTION);
    expect(engine.desiredRetention).toBe(0.87);

    // Reject FSRS-4 (17), FSRS-5 (19), and non-21 vectors
    expect(() => validateFsrs6Weights(MORA_FSRS6_DEFAULT_WEIGHTS.slice(0, 19))).toThrow();
    expect(() => validateFsrs6Weights([...MORA_FSRS6_DEFAULT_WEIGHTS, 0.5])).toThrow();
    expect(() => createMoraFsrs6Engine({ desiredRetention: 1 })).toThrow();
    expect(() => createMoraFsrs6Engine({ desiredRetention: 0 })).toThrow();
  });

  it('produces 100% deterministic reviews (no hidden random fuzz) and enforces hint->Hard downgrade', () => {
    const engine = createMoraFsrs6Engine();
    const fresh = engine.newCard(makeBuiltinWordId(1));

    const r1 = engine.review(fresh, REVIEW_RATING.Good, BASE_NOW);
    const r2 = engine.review(fresh, REVIEW_RATING.Good, BASE_NOW);
    expect(r1.card).toEqual(r2.card);
    expect(r1.card.state).toBe(CARD_STATE.Review);
    expect(r1.baseScheduledDays).toBeGreaterThanOrEqual(2);

    // Hint downgrade: Good(3) and Easy(4) with usedHint=true MUST downgrade to Hard(2)
    const dayLater = BASE_NOW + 3 * DAY_MS;
    const goodWithHint = engine.review(r1.card, REVIEW_RATING.Good, dayLater, { usedHint: true });
    const easyWithHint = engine.review(r1.card, REVIEW_RATING.Easy, dayLater, { usedHint: true });
    const pureHard = engine.review(r1.card, REVIEW_RATING.Hard, dayLater, { usedHint: false });

    expect(goodWithHint.effectiveRating).toBe(REVIEW_RATING.Hard);
    expect(goodWithHint.downgradedByHint).toBe(true);
    expect(easyWithHint.effectiveRating).toBe(REVIEW_RATING.Hard);
    expect(easyWithHint.downgradedByHint).toBe(true);
    expect(goodWithHint.card.stability).toBe(pureHard.card.stability);
    expect(goodWithHint.card.difficulty).toBe(pureHard.card.difficulty);
    expect(goodWithHint.card.due_at).toBe(pureHard.card.due_at);

    // Again(1) with hint stays Again(1)
    const againWithHint = engine.review(r1.card, REVIEW_RATING.Again, dayLater, { usedHint: true });
    expect(againWithHint.effectiveRating).toBe(REVIEW_RATING.Again);
    expect(againWithHint.downgradedByHint).toBe(false);
  });

  it('demonstrates FSRS delayed-stability bonus and deterministic Leech predicate', () => {
    const engine = createMoraFsrs6Engine();
    const mature = makeReviewCard(10, {
      stability: 20,
      difficulty: 5,
      last_review_at: BASE_NOW - 20 * DAY_MS,
      due_at: BASE_NOW,
    });

    const onTimeDelta = engine.deltaStabilityOnGood(mature, BASE_NOW);
    const overdueNow = BASE_NOW + 80 * DAY_MS; // elapsed = 100d -> R ~ 0.76
    const delayedDelta = engine.deltaStabilityOnGood(mature, overdueNow);
    expect(delayedDelta).toBeGreaterThan(onTimeDelta * 1.8);

    expect(isCardLeech({ lapses: 6, stability: 2.99 })).toBe(true);
    expect(isCardLeech({ lapses: 5, stability: 0.5 })).toBe(false);
    expect(isCardLeech({ lapses: 6, stability: 3.0 })).toBe(false);
  });
});

describe('Five-layer anti-loan-shark & anti-starvation queue', () => {
  it('throttles new cards across Green / Yellow / Red zones and honors soft override', () => {
    const engine = createMoraFsrs6Engine();

    // Green zone: 30 due / 80 cap (rho = 0.375 <= 0.70) -> full 20 new
    const greenCards = Array.from({ length: 30 }, (_, i) => makeReviewCard(i + 1));
    const greenPlan = buildDailyReviewQueue(greenCards, engine, {
      nowMs: BASE_NOW,
      settings: { dailyNewGoal: 20, dailyReviewCap: 80 },
    });
    expect(greenPlan.gate.zone).toBe('green');
    expect(greenPlan.gate.suggestedNewToday).toBe(20);

    // Yellow zone: 66 due / 80 cap (rho = 0.825 in (0.70, 0.95)) -> ~60% = 12 new
    const yellowCards = Array.from({ length: 66 }, (_, i) => makeReviewCard(i + 1));
    const yellowPlan = buildDailyReviewQueue(yellowCards, engine, {
      nowMs: BASE_NOW,
      settings: { dailyNewGoal: 20, dailyReviewCap: 80 },
    });
    expect(yellowPlan.gate.zone).toBe('yellow');
    expect(yellowPlan.gate.suggestedNewToday).toBeGreaterThan(4);
    expect(yellowPlan.gate.suggestedNewToday).toBeLessThan(20);

    // Red zone via backlog > 0.3 * cap (30 backlog > 24) -> suggested 0, soft override +5
    const redBacklog = Array.from({ length: 30 }, (_, i) =>
      makeReviewCard(i + 1, { due_at: BASE_NOW - 5 * DAY_MS }),
    );
    const redPlan = buildDailyReviewQueue(redBacklog, engine, {
      nowMs: BASE_NOW,
      settings: { dailyNewGoal: 20, dailyReviewCap: 80 },
      softOverrideNewCount: 5,
    });
    expect(redPlan.gate.zone).toBe('red');
    expect(redPlan.gate.suggestedNewToday).toBe(0);
    expect(redPlan.gate.effectiveNewToday).toBe(5);

    // Proactive brake via 7-day projected wave (0.85 * avgProjectedDue7d / cap >= 0.95)
    const futureWave = Array.from({ length: 640 }, (_, i) =>
      makeReviewCard(i + 1, { due_at: BASE_NOW + ((i % 7) + 1) * DAY_MS }),
    );
    const wavePlan = buildDailyReviewQueue(futureWave, engine, {
      nowMs: BASE_NOW,
      settings: { dailyNewGoal: 20, dailyReviewCap: 80 },
    });
    expect(wavePlan.gate.zone).toBe('red');
    expect(wavePlan.gate.suggestedNewToday).toBe(0);
  });

  it('splits 70/30 normal & 60/40 recovery, interleaves 3 Fresh : 1 Relief with 3 high-R warm-up, and guards leeches', () => {
    const engine = createMoraFsrs6Engine();

    // 60 Fresh + 40 Backlog (100 total, cap 40 -> 70/30 => 28 Fresh / 12 Relief)
    const freshCards = Array.from({ length: 60 }, (_, i) =>
      makeReviewCard(i + 1, {
        stability: 15,
        due_at: BASE_NOW,
        last_review_at: BASE_NOW - (8 + (i % 12)) * DAY_MS,
      }),
    );
    const reliefCards = Array.from({ length: 40 }, (_, i) =>
      makeReviewCard(1000 + i, {
        stability: 18,
        due_at: BASE_NOW - (4 + (i % 6)) * DAY_MS,
        last_review_at: BASE_NOW - 24 * DAY_MS,
      }),
    );
    const allCards = [...freshCards, ...reliefCards];
    const snapshotDueBefore = allCards.map((c) => c.due_at);

    const normalPlan = buildDailyReviewQueue(allCards, engine, {
      nowMs: BASE_NOW,
      settings: { dailyReviewCap: 40, dailyNewGoal: 20 },
      consecutiveMissedDays: 0,
    });

    expect(normalPlan.ratioLabel).toBe('70/30');
    expect(normalPlan.recoveryMode).toBe(false);
    expect(normalPlan.queue).toHaveLength(40);
    expect(normalPlan.freshSelectedCount).toBe(28);
    expect(normalPlan.reliefSelectedCount).toBe(12);

    // Virtual queue MUST NEVER mutate underlying due_at
    expect(allCards.map((c) => c.due_at)).toEqual(snapshotDueBefore);

    // First 3 cards are high-R Fresh warm-up, position 3 is Relief, positions 4..6 Fresh, position 7 Relief
    expect(normalPlan.queue.slice(0, 3).map((x) => x.pool)).toEqual(['fresh', 'fresh', 'fresh']);
    expect(normalPlan.queue[3]?.pool).toBe('relief');
    expect(normalPlan.queue.slice(4, 7).map((x) => x.pool)).toEqual(['fresh', 'fresh', 'fresh']);
    expect(normalPlan.queue[7]?.pool).toBe('relief');

    // Recovery mode triggered by consecutiveMissedDays >= 3 -> 60/40 (24 Fresh / 16 Relief)
    const recoveryPlan = buildDailyReviewQueue(allCards, engine, {
      nowMs: BASE_NOW,
      settings: { dailyReviewCap: 40, dailyNewGoal: 20 },
      consecutiveMissedDays: 3,
    });
    expect(recoveryPlan.recoveryMode).toBe(true);
    expect(recoveryPlan.ratioLabel).toBe('60/40');
    expect(recoveryPlan.freshSelectedCount).toBe(24);
    expect(recoveryPlan.reliefSelectedCount).toBe(16);

    // Zero backlog lets Fresh consume 100% of daily cap
    const freshOnlyPlan = buildDailyReviewQueue(freshCards, engine, {
      nowMs: BASE_NOW,
      settings: { dailyReviewCap: 40 },
    });
    expect(freshOnlyPlan.freshSelectedCount).toBe(40);
    expect(freshOnlyPlan.reliefSelectedCount).toBe(0);

    // Leech guard: 10 due leeches capped at leechDailyCap = 4
    const leeches = Array.from({ length: 10 }, (_, i) =>
      makeReviewCard(5000 + i, {
        lapses: 7,
        stability: 1.5,
        is_leech: 1,
        due_at: BASE_NOW,
        last_review_at: BASE_NOW - 2 * DAY_MS,
      }),
    );
    const leechPlan = buildDailyReviewQueue([...leeches, ...freshCards.slice(0, 10)], engine, {
      nowMs: BASE_NOW,
      settings: { dailyReviewCap: 30, leechDailyCap: 4 },
    });
    const selectedLeeches = leechPlan.queue.filter((x) => x.card.is_leech === 1);
    expect(selectedLeeches).toHaveLength(4);
    expect(leechPlan.deferredLeechIds).toHaveLength(6);
  });

  it('scores Utility-Aging accurately so mature overdue cards in the golden window are rescued', () => {
    const matureGolden = computeUtilityAgingScore({
      retrievability: 0.72,
      deltaSGood: 90,
      overdueDays: 6,
      stability: 20,
    });
    const fragileLowR = computeUtilityAgingScore({
      retrievability: 0.25,
      deltaSGood: 2,
      overdueDays: 4,
      stability: 1.5,
    });
    expect(matureGolden).toBeGreaterThan(fragileLowR);

    // Verify exact equation terms
    const exact = computeUtilityAgingScore({
      retrievability: 0.7,
      deltaSGood: 100,
      overdueDays: 10,
      stability: 20,
    });
    const expected = 0.7 + 0.12 * Math.log(1 + 70) + 0.35 * (10 / 20) + 0.25;
    expect(exact).toBeCloseTo(expected, 10);
  });

  it('flattens future peaks and respects weekend light mode in Load-Aware Fuzzing', () => {
    // ivl < 3 -> zero fuzz
    const shortRes = chooseLoadAwareFuzz({
      baseIntervalDays: 2,
      elapsedDays: 1,
      dailyLoadByDayOffset: new Map([[2, 99]]),
      reviewNowMs: BASE_NOW,
    });
    expect(shortRes.fuzzOffsetDays).toBe(0);
    expect(shortRes.fuzzedIntervalDays).toBe(2);

    // ivl = 20 -> standard fuzz window spans [17, 23]; spike on day 20 shifts to quietest day (19)
    const loadMap = new Map<number, number>([
      [17, 42],
      [18, 45],
      [19, 12],
      [20, 80],
      [21, 50],
      [22, 40],
      [23, 38],
    ]);
    const flattened = chooseLoadAwareFuzz({
      baseIntervalDays: 20,
      elapsedDays: 10,
      dailyLoadByDayOffset: loadMap,
      reviewNowMs: BASE_NOW,
    });
    expect(flattened.fuzzedIntervalDays).toBe(19);
    expect(flattened.fuzzOffsetDays).toBe(-1);

    // Weekend light mode steers off Saturday/Sunday onto weekday when raw loads are equal
    // BASE_NOW is Wednesday (2026-06-10); +3d = Saturday, +4d = Sunday, +5d = Monday
    const weekendAvoid = chooseLoadAwareFuzz({
      baseIntervalDays: 4, // Sunday
      elapsedDays: 1,
      dailyLoadByDayOffset: new Map([
        [3, 10], // Saturday
        [4, 10], // Sunday
        [5, 10], // Monday
      ]),
      reviewNowMs: BASE_NOW,
      weekendLightMode: true,
      weekendCapFactor: 0.6,
    });
    expect(weekendAvoid.fuzzedIntervalDays).toBe(5);
    expect(weekendAvoid.fuzzOffsetDays).toBe(1);
  });
});

describe('180-day long-term simulation: anti-loan-shark & anti-starvation proof', () => {
  it('prevents backlog collapse, forgetting spikes, mature starvation, and silent abandonment over 180 overloaded days', () => {
    const common = {
      days: 180,
      dailyNewGoal: 20,
      dailyReviewCap: 60,
      desiredRetention: 0.87,
      seed: 42,
    };

    const mora = simulateFsrsHorizon({ ...common, policy: 'mora' });
    const fifo = simulateFsrsHorizon({ ...common, policy: 'fifo' });
    const rAsc = simulateFsrsHorizon({ ...common, policy: 'r_asc' });
    const rDesc = simulateFsrsHorizon({ ...common, policy: 'r_desc' });

    // 1. Anti-loan-shark: Mora eliminates FIFO's structural debt avalanche
    expect(fifo.endBacklog).toBeGreaterThan(300);
    expect(mora.endBacklog).toBeLessThan(30);
    expect(mora.forgettingRate).toBeLessThan(0.18);
    expect(mora.forgettingRate).toBeLessThan(fifo.forgettingRate);

    // 2. Anti-starvation vs R-asc trap: R-asc starves mature cards; Mora protects them
    expect(rAsc.starvedMatureRatio).toBeGreaterThan(0.2);
    expect(mora.starvedMatureRatio).toBeLessThan(0.05);

    // 3. Anti-silent-abandonment vs pure R-desc: R-desc lets hundreds of overdue cards rot
    //    (even under FSRS-6's flatter w[20]=0.1542 decay curve, R-desc accumulates >400 backlog
    //    and non-zero R<0.5 cards, whereas Mora keeps both at 0 / near-0)
    expect(rDesc.endBacklog).toBeGreaterThan(400);
    expect(rDesc.belowHalfRetentionRatio).toBeGreaterThan(mora.belowHalfRetentionRatio);
    expect(mora.belowHalfRetentionRatio).toBeLessThan(0.01);

    // 4. Mora still delivers substantial long-term vocabulary growth without exceeding daily cap
    expect(mora.peakDailyReviews).toBeLessThanOrEqual(60);
    expect(mora.totalNewGraduated).toBeGreaterThan(1000);
  });

  it('recovers swiftly from a 7-day mid-semester break without debt snowballing', () => {
    const breakSpec = [{ startDay: 60, endDay: 66 }];
    const moraBreak = simulateFsrsHorizon({
      policy: 'mora',
      days: 120,
      dailyNewGoal: 20,
      dailyReviewCap: 60,
      desiredRetention: 0.87,
      breakRanges: breakSpec,
      seed: 2026,
    });

    const fifoBreak = simulateFsrsHorizon({
      policy: 'fifo',
      days: 120,
      dailyNewGoal: 20,
      dailyReviewCap: 60,
      desiredRetention: 0.87,
      breakRanges: breakSpec,
      seed: 2026,
    });

    // Immediately after the 7-day break, Mora throttles new cards to 0 and enters recovery mode
    const dayAfterBreak = moraBreak.dailySnapshots[67];
    expect(dayAfterBreak?.recoveryMode).toBe(true);
    expect(dayAfterBreak?.newGraduatedCount).toBe(0);

    // Backlog clears swiftly (<= 8 days vs FIFO's 30+ days) and ends at 0 while FIFO snowballs
    expect(moraBreak.backlogClearDaysAfterBreak).not.toBeNull();
    expect(moraBreak.backlogClearDaysAfterBreak ?? 99).toBeLessThanOrEqual(8);
    expect(moraBreak.backlogClearDaysAfterBreak ?? 99).toBeLessThan(
      fifoBreak.backlogClearDaysAfterBreak ?? 99,
    );
    expect(moraBreak.endBacklog).toBe(0);
    expect(fifoBreak.endBacklog).toBeGreaterThan(150);
  });

  it('bypasses backlog new-card locks in freeStudyMode and estimates completion date accurately', () => {
    const engine = createMoraFsrs6Engine();
    const heavyBacklog = Array.from({ length: 120 }, (_, i) =>
      makeReviewCard(i + 1, { due_at: BASE_NOW - 5 * DAY_MS }),
    );
    const lockedPlan = buildDailyReviewQueue(heavyBacklog, engine, {
      nowMs: BASE_NOW,
      settings: { dailyNewGoal: 30, dailyReviewCap: 80, freeStudyMode: false, wordOrder: 'freq' },
    });
    expect(lockedPlan.gate.zone).toBe('red');
    expect(lockedPlan.gate.suggestedNewToday).toBe(0);

    const freePlan = buildDailyReviewQueue(heavyBacklog, engine, {
      nowMs: BASE_NOW,
      settings: { dailyNewGoal: 30, dailyReviewCap: 80, freeStudyMode: true, wordOrder: 'random' },
    });
    expect(freePlan.gate.freeStudyMode).toBe(true);
    expect(freePlan.gate.suggestedNewToday).toBe(30);
    expect(freePlan.gate.effectiveNewToday).toBe(30);

    expect(clampDailyNewGoal(2)).toBe(5);
    expect(clampDailyNewGoal(150)).toBe(100);
    expect(clampDailyNewGoal(25.4)).toBe(25);

    expect(estimateCompletionDate(100, 20, '2026-12-30')).toBe('2027-01-04');
    expect(estimateCompletionDate(0, 20, '2026-12-30')).toBe('2026-12-30');
    expect(estimateCompletionDate(100, 20, '2026-12-30', { freeStudyMode: true })).toBeNull();
    expect(estimateCompletionDate(100, 0, '2026-12-30')).toBeNull();
  });
});
