import { getFuzzRange } from 'ts-fsrs/middlewares';
import {
  DAY_MS,
  DEFAULT_MAXIMUM_INTERVAL_DAYS,
  type LoadAwareFuzzOptions,
  type LoadAwareFuzzResult,
} from './types.ts';

/** Minimum base interval (days) eligible for Load-Aware Fuzzing. */
export const MIN_FUZZ_INTERVAL_DAYS = 3;

function isUtcWeekend(epochMs: number): boolean {
  const dow = new Date(epochMs).getUTCDay();
  return dow === 0 || dow === 6;
}

/**
 * Layer 5: Deterministic Load-Aware Fuzzing.
 *
 * Replaces blind random fuzzing (`enableFuzz: false` in ts-fsrs) by picking the
 * least-loaded day inside the standard FSRS/Anki fuzz window `[minInterval, maxInterval]`,
 * while honoring `weekendLightMode` capacity weighting so future spikes are automatically
 * smoothed and weekends stay lighter.
 */
export function chooseLoadAwareFuzz(options: LoadAwareFuzzOptions): LoadAwareFuzzResult {
  const baseInterval = Math.max(1, Math.round(options.baseIntervalDays));
  const maxInterval = options.maximumInterval ?? DEFAULT_MAXIMUM_INTERVAL_DAYS;

  if (baseInterval < MIN_FUZZ_INTERVAL_DAYS) {
    return {
      baseIntervalDays: baseInterval,
      fuzzedIntervalDays: baseInterval,
      fuzzOffsetDays: 0,
      minInterval: baseInterval,
      maxInterval: baseInterval,
    };
  }

  const rawRange = getFuzzRange(baseInterval, Math.max(0, options.elapsedDays), maxInterval);
  const minInterval = Math.max(1, Math.min(rawRange.minInterval, baseInterval));
  const upperInterval = Math.min(maxInterval, Math.max(rawRange.maxInterval, baseInterval));

  const weekendLightMode = options.weekendLightMode ?? false;
  const weekendCapFactor = Math.max(0.1, options.weekendCapFactor ?? 0.6);
  const checkWeekend =
    options.isWeekendDayOffset ??
    ((dayOffset: number) => isUtcWeekend(options.reviewNowMs + dayOffset * DAY_MS));

  let bestDay = baseInterval;
  let bestEffectiveLoad = Number.POSITIVE_INFINITY;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (let day = minInterval; day <= upperInterval; day++) {
    const rawLoad = options.dailyLoadByDayOffset.get(day) ?? 0;
    const weekend = weekendLightMode && checkWeekend(day);
    // Weight weekend load inversely by its reduced capacity, plus a small 0.5 tie-break
    // penalty so an empty weekday is preferred over an empty weekend day.
    const effectiveLoad = weekend ? rawLoad / weekendCapFactor + 0.5 : rawLoad;
    const distance = Math.abs(day - baseInterval);

    if (
      effectiveLoad < bestEffectiveLoad - 1e-9 ||
      (Math.abs(effectiveLoad - bestEffectiveLoad) <= 1e-9 &&
        (distance < bestDistance || (distance === bestDistance && day < bestDay)))
    ) {
      bestEffectiveLoad = effectiveLoad;
      bestDistance = distance;
      bestDay = day;
    }
  }

  return {
    baseIntervalDays: baseInterval,
    fuzzedIntervalDays: bestDay,
    fuzzOffsetDays: bestDay - baseInterval,
    minInterval,
    maxInterval: upperInterval,
  };
}
