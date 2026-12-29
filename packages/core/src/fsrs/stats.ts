import { evaluateNewCardGate } from './queue.ts';
import { simulateFsrsHorizon } from './simulator.ts';
import {
  DEFAULT_SCHEDULER_SETTINGS,
  type GateZone,
  type MoraFsrsCard,
  type SchedulerSettings,
} from './types.ts';

export interface ReviewLogRecord {
  reviewed_at: number;
  mode: 'learn' | 'review' | 'dictation_boost';
  rating?: number;
}

export interface StudyCalendarDay {
  /** YYYY-MM-DD in target timezone */
  dateIso: string;
  /** Month (1..12) */
  month: number;
  /** Day of month (1..31) */
  dayOfMonth: number;
  /** 0 = Sunday .. 6 = Saturday */
  dayOfWeek: number;
  reviewCount: number;
  learnCount: number;
  totalCount: number;
  /** 0 = none, 1 = light, 2 = medium, 3 = strong, 4 = peak */
  level: 0 | 1 | 2 | 3 | 4;
  isToday: boolean;
  /** True for trailing padding cells after today to complete the final week column */
  isFuturePad: boolean;
}

export interface CadencePoint {
  dateIso: string;
  dayLabel: string;
  count: number;
  isToday: boolean;
}

export interface StudyCalendarSummary {
  days: StudyCalendarDay[];
  weeks: StudyCalendarDay[][];
  last7Days: CadencePoint[];
  streakDays: number;
  activeDaysCount: number;
  totalCompletedInRange: number;
  todayCompleted: number;
  maxDailyCount: number;
}

export interface ForecastDayPoint {
  dayOffset: number;
  dateIso: string;
  shortDate: string;
  weekdayLabel: string;
  isToday: boolean;
  isWeekend: boolean;
  dueExisting: number;
  projectedNew: number;
  totalLoad: number;
  effectiveCap: number;
  estimatedMinutes: number;
  backlogRemaining: number;
  zone: GateZone;
}

export interface LoadForecastSummary {
  days: ForecastDayPoint[];
  peakDateIso: string;
  peakShortDate: string;
  peakLoad: number;
  totalProjectedReviews: number;
  totalProjectedNew: number;
  avgDailyLoad: number;
  avgDailyMinutes: number;
  backlogClearedOnDay: number | null;
}

const WEEKDAY_ZH = ['日', '一', '二', '三', '四', '五', '六'] as const;

/**
 * Formats a timestamp into `YYYY-MM-DD` for an optional IANA timezone or fixed offset.
 * Pure JS/Intl without platform dependencies.
 */
export function formatDateIsoInTz(ms: number, timezone?: string): string {
  try {
    if (timezone) {
      const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
      return fmt.format(new Date(ms));
    }
  } catch {
    // fallback to local date below
  }
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseIsoDateParts(dateIso: string): { year: number; month: number; day: number } {
  const [yStr, mStr, dStr] = dateIso.split('-');
  return {
    year: Number(yStr) || 2026,
    month: Number(mStr) || 1,
    day: Number(dStr) || 1,
  };
}

function addDaysToIso(dateIso: string, deltaDays: number): string {
  const { year, month, day } = parseIsoDateParts(dateIso);
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function dayOfWeekFromIso(dateIso: string): number {
  const { year, month, day } = parseIsoDateParts(dateIso);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function computeHeatLevel(count: number, scaleMax: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  const denom = Math.max(scaleMax, 20);
  const ratio = count / denom;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.55) return 2;
  if (ratio <= 0.85) return 3;
  return 4;
}

/**
 * Aggregates review/learn activity logs into a week-aligned study calendar heatmap,
 * 7-day cadence strip, and continuous study streak.
 */
export function buildStudyCalendar(
  logs: readonly ReviewLogRecord[],
  options: {
    nowMs: number;
    weeks?: number;
    timezone?: string;
  },
): StudyCalendarSummary {
  const weeksCount = Math.min(26, Math.max(4, Math.round(options.weeks ?? 12)));
  const todayIso = formatDateIsoInTz(options.nowMs, options.timezone);

  const byDate = new Map<string, { review: number; learn: number }>();
  for (const log of logs) {
    if (!Number.isFinite(log.reviewed_at)) continue;
    const key = formatDateIsoInTz(log.reviewed_at, options.timezone);
    const bucket = byDate.get(key) ?? { review: 0, learn: 0 };
    if (log.mode === 'learn') {
      bucket.learn += 1;
    } else {
      bucket.review += 1;
    }
    byDate.set(key, bucket);
  }

  // Align grid: columns are Monday..Sunday (Mon=0 .. Sun=6)
  const todayDow = dayOfWeekFromIso(todayIso);
  const mondayOffsetOfToday = (todayDow + 6) % 7; // 0 for Mon, 6 for Sun
  const currentWeekMondayIso = addDaysToIso(todayIso, -mondayOffsetOfToday);
  const gridStartIso = addDaysToIso(currentWeekMondayIso, -(weeksCount - 1) * 7);
  const totalCells = weeksCount * 7;

  let maxDailyCount = 0;
  for (let i = 0; i < totalCells; i++) {
    const iso = addDaysToIso(gridStartIso, i);
    if (iso > todayIso) continue;
    const b = byDate.get(iso);
    const total = b ? b.review + b.learn : 0;
    if (total > maxDailyCount) maxDailyCount = total;
  }

  const days: StudyCalendarDay[] = [];
  const weeks: StudyCalendarDay[][] = [];
  let activeDaysCount = 0;
  let totalCompletedInRange = 0;

  for (let w = 0; w < weeksCount; w++) {
    const weekCol: StudyCalendarDay[] = [];
    for (let d = 0; d < 7; d++) {
      const idx = w * 7 + d;
      const dateIso = addDaysToIso(gridStartIso, idx);
      const isFuturePad = dateIso > todayIso;
      const parts = parseIsoDateParts(dateIso);
      const b = isFuturePad ? undefined : byDate.get(dateIso);
      const reviewCount = b?.review ?? 0;
      const learnCount = b?.learn ?? 0;
      const totalCount = reviewCount + learnCount;

      if (!isFuturePad && totalCount > 0) {
        activeDaysCount += 1;
        totalCompletedInRange += totalCount;
      }

      const cell: StudyCalendarDay = {
        dateIso,
        month: parts.month,
        dayOfMonth: parts.day,
        dayOfWeek: dayOfWeekFromIso(dateIso),
        reviewCount,
        learnCount,
        totalCount,
        level: isFuturePad ? 0 : computeHeatLevel(totalCount, maxDailyCount),
        isToday: dateIso === todayIso,
        isFuturePad,
      };
      days.push(cell);
      weekCol.push(cell);
    }
    weeks.push(weekCol);
  }

  // Last 7 days cadence (6 days ago -> today)
  const last7Days: CadencePoint[] = [];
  for (let offset = -6; offset <= 0; offset++) {
    const iso = addDaysToIso(todayIso, offset);
    const b = byDate.get(iso);
    const count = b ? b.review + b.learn : 0;
    const dow = dayOfWeekFromIso(iso);
    last7Days.push({
      dateIso: iso,
      dayLabel: offset === 0 ? '今' : (WEEKDAY_ZH[dow] ?? ''),
      count,
      isToday: offset === 0,
    });
  }

  // Continuous study streak (counts today if active, or yesterday if today not yet studied)
  let streakDays = 0;
  const todayBucket = byDate.get(todayIso);
  const todayCompleted = todayBucket ? todayBucket.review + todayBucket.learn : 0;
  let cursorIso = todayCompleted > 0 ? todayIso : addDaysToIso(todayIso, -1);

  for (let guard = 0; guard < 730; guard++) {
    const b = byDate.get(cursorIso);
    if (!b || b.review + b.learn <= 0) break;
    streakDays += 1;
    cursorIso = addDaysToIso(cursorIso, -1);
  }

  return {
    days,
    weeks,
    last7Days,
    streakDays,
    activeDaysCount,
    totalCompletedInRange,
    todayCompleted,
    maxDailyCount,
  };
}

/**
 * Forecasts the next `days` (default 14) of daily review + projected new-word workload
 * using Mora's real five-layer FSRS-6 simulator.
 */
export function buildLoadForecast14d(
  cards: readonly MoraFsrsCard[],
  options: {
    nowMs: number;
    days?: number;
    includeNewCards?: boolean;
    settings?: Partial<SchedulerSettings>;
    weights?: readonly number[];
    timezone?: string;
    seed?: number;
  },
): LoadForecastSummary {
  const daysCount = Math.min(30, Math.max(7, Math.round(options.days ?? 14)));
  const includeNew = options.includeNewCards ?? true;
  const settings: SchedulerSettings = {
    ...DEFAULT_SCHEDULER_SETTINGS,
    ...options.settings,
  };

  const sim = simulateFsrsHorizon({
    policy: 'mora',
    days: daysCount,
    dailyNewGoal: includeNew ? settings.dailyNewGoal : 0,
    dailyReviewCap: settings.dailyReviewCap,
    desiredRetention: settings.desiredRetention,
    weekendLightMode: settings.weekendLightMode,
    leechDailyCap: settings.leechDailyCap,
    weights: options.weights,
    initialCards: cards,
    startEpochMs: options.nowMs,
    seed: options.seed ?? 20261228,
  });

  const todayIso = formatDateIsoInTz(options.nowMs, options.timezone);
  let peakDateIso = todayIso;
  let peakShortDate = '';
  let peakLoad = -1;
  let totalProjectedReviews = 0;
  let totalProjectedNew = 0;
  let totalMinutes = 0;
  let backlogClearedOnDay: number | null = null;

  const days: ForecastDayPoint[] = sim.dailySnapshots.map((snap) => {
    const dateIso = addDaysToIso(todayIso, snap.day);
    const parts = parseIsoDateParts(dateIso);
    const dow = dayOfWeekFromIso(dateIso);
    const isWeekend = dow === 0 || dow === 6;
    const effectiveCap =
      settings.weekendLightMode && isWeekend
        ? Math.max(1, Math.round(settings.dailyReviewCap * settings.weekendCapFactor))
        : settings.dailyReviewCap;

    const dueExisting = snap.dueBeforeReview;
    const projectedNew = snap.newGraduatedCount;
    const totalLoad = dueExisting + projectedNew;
    const shortDate = `${parts.month}/${parts.day}`;
    const weekdayLabel = WEEKDAY_ZH[dow] ?? '';

    const estimatedMinutes = Math.max(
      totalLoad > 0 ? 1 : 0,
      Math.round((Math.min(dueExisting, effectiveCap) * 8 + projectedNew * 22) / 60),
    );

    const gate = evaluateNewCardGate({
      dueTodayCount: dueExisting,
      avgProjectedDue7d: dueExisting,
      backlogCount: snap.backlogBeforeReview,
      settings: {
        ...settings,
        dailyNewGoal: includeNew ? settings.dailyNewGoal : 0,
        dailyReviewCap: effectiveCap,
      },
      isWeekend: false,
      consecutiveMissedDays: 0,
    });

    if (totalLoad > peakLoad) {
      peakLoad = totalLoad;
      peakDateIso = dateIso;
      peakShortDate = shortDate;
    }
    if (backlogClearedOnDay === null && snap.backlogAfterReview === 0) {
      backlogClearedOnDay = snap.day + 1;
    }

    totalProjectedReviews += dueExisting;
    totalProjectedNew += projectedNew;
    totalMinutes += estimatedMinutes;

    return {
      dayOffset: snap.day,
      dateIso,
      shortDate,
      weekdayLabel,
      isToday: snap.day === 0,
      isWeekend,
      dueExisting,
      projectedNew,
      totalLoad,
      effectiveCap,
      estimatedMinutes,
      backlogRemaining: snap.backlogAfterReview,
      zone: gate.zone ?? snap.zone,
    };
  });

  const denom = Math.max(1, days.length);
  return {
    days,
    peakDateIso,
    peakShortDate: peakShortDate || days[0]?.shortDate || '',
    peakLoad: Math.max(0, peakLoad),
    totalProjectedReviews,
    totalProjectedNew,
    avgDailyLoad: Math.round((totalProjectedReviews + totalProjectedNew) / denom),
    avgDailyMinutes: Math.round(totalMinutes / denom),
    backlogClearedOnDay,
  };
}
