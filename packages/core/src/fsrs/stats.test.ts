import { describe, expect, it } from 'vitest';
import { createNewFsrsCard } from './engine.ts';
import { buildLoadForecast14d, buildStudyCalendar } from './stats.ts';
import { CARD_STATE, DAY_MS } from './types.ts';

describe('stats calendar & 14-day load forecast', () => {
  it('builds aligned study calendar grid, 7-day cadence, and consecutive streak', () => {
    // 2026-12-28 is a Monday (UTC)
    const nowMs = Date.UTC(2026, 11, 28, 10, 0, 0);
    const logs = [
      // Today (Mon): 2 reviews + 1 learn
      { reviewed_at: nowMs - 1000, mode: 'review' as const },
      { reviewed_at: nowMs - 2000, mode: 'review' as const },
      { reviewed_at: nowMs - 3000, mode: 'learn' as const },
      // Yesterday (Sun): 4 reviews
      { reviewed_at: nowMs - DAY_MS, mode: 'review' as const },
      { reviewed_at: nowMs - DAY_MS + 1000, mode: 'review' as const },
      { reviewed_at: nowMs - DAY_MS + 2000, mode: 'review' as const },
      { reviewed_at: nowMs - DAY_MS + 3000, mode: 'review' as const },
      // 2 days ago (Sat): 1 review
      { reviewed_at: nowMs - 2 * DAY_MS, mode: 'review' as const },
      // Gap on Fri (3 days ago), activity on Thu (4 days ago)
      { reviewed_at: nowMs - 4 * DAY_MS, mode: 'learn' as const },
    ];

    const summary = buildStudyCalendar(logs, { nowMs, weeks: 8, timezone: 'UTC' });

    expect(summary.weeks).toHaveLength(8);
    expect(summary.days).toHaveLength(56);
    expect(summary.streakDays).toBe(3);
    expect(summary.todayCompleted).toBe(3);
    expect(summary.activeDaysCount).toBe(4);
    expect(summary.totalCompletedInRange).toBe(9);
    expect(summary.last7Days).toHaveLength(7);
    expect(summary.last7Days[6]?.isToday).toBe(true);
    expect(summary.last7Days[6]?.count).toBe(3);
    expect(summary.last7Days[5]?.count).toBe(4);

    // Trailing Tue..Sun after Monday today should be marked isFuturePad
    const lastWeek = summary.weeks[7];
    expect(lastWeek?.[0]?.isToday).toBe(true);
    expect(lastWeek?.[0]?.isFuturePad).toBe(false);
    expect(lastWeek?.[1]?.isFuturePad).toBe(true);
    expect(lastWeek?.[6]?.isFuturePad).toBe(true);
  });

  it('forecasts 14-day workload with and without new cards', () => {
    const nowMs = Date.UTC(2026, 11, 28, 9, 0, 0);
    const cards = Array.from({ length: 45 }, (_, i) => ({
      ...createNewFsrsCard(`b:${1000 + i}`),
      state: CARD_STATE.Review,
      due_at: nowMs + (i % 7) * DAY_MS - DAY_MS,
      stability: 5 + (i % 10),
      difficulty: 5.0,
      reps: 3,
      lapses: 0,
      last_review_at: nowMs - 6 * DAY_MS,
      updated_at: nowMs,
    }));

    const withNew = buildLoadForecast14d(cards, {
      nowMs,
      days: 14,
      includeNewCards: true,
      settings: { dailyNewGoal: 15, dailyReviewCap: 60 },
      timezone: 'UTC',
    });
    const reviewOnly = buildLoadForecast14d(cards, {
      nowMs,
      days: 14,
      includeNewCards: false,
      settings: { dailyNewGoal: 15, dailyReviewCap: 60 },
      timezone: 'UTC',
    });

    expect(withNew.days).toHaveLength(14);
    expect(withNew.days[0]?.isToday).toBe(true);
    expect(withNew.days[0]?.weekdayLabel).toBe('一');
    expect(withNew.peakLoad).toBeGreaterThan(0);
    expect(withNew.totalProjectedNew).toBeGreaterThan(0);
    expect(reviewOnly.totalProjectedNew).toBe(0);
    expect(withNew.totalProjectedReviews + withNew.totalProjectedNew).toBeGreaterThanOrEqual(
      reviewOnly.totalProjectedReviews,
    );
  });
});
