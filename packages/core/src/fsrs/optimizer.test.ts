import { describe, expect, it } from 'vitest';
import { makeBuiltinWordId } from '../domain/wordId.ts';
import {
  createMoraFsrs6Engine,
  createNewFsrsCard,
  DAY_MS,
  type FitReviewSample,
  fitFsrs6Weights,
  MIN_FSRS_FIT_LOGS,
  MORA_FSRS6_DEFAULT_WEIGHTS,
  REVIEW_RATING,
} from './index.ts';

describe('fitFsrs6Weights', () => {
  it('rejects fitting when valid review logs are below 500', () => {
    const samples: FitReviewSample[] = Array.from({ length: 499 }, (_, i) => ({
      wordId: `b:${(i % 50) + 1}`,
      rating: REVIEW_RATING.Good,
      reviewedAt: 1_700_000_000_000 + i * DAY_MS,
    }));

    expect(() => fitFsrs6Weights(samples)).toThrow(/INSUFFICIENT_LOGS/);
  });

  it('excludes hint-assisted logs and enforces chronological 80/20 CV + overfit guard', () => {
    const engine = createMoraFsrs6Engine();
    const startMs = 1_700_000_000_000;
    const logs: FitReviewSample[] = [];

    // Generate 540 clean logs + 20 hint-assisted logs across 90 words
    for (let w = 1; w <= 90; w++) {
      const wid = makeBuiltinWordId(w);
      let card = createNewFsrsCard(wid);
      let t = startMs + w * 3_600_000;
      for (let r = 0; r < 6; r++) {
        const rating = (w + r) % 7 === 0 ? REVIEW_RATING.Again : REVIEW_RATING.Good;
        logs.push({ wordId: wid, rating, reviewedAt: t, usedHint: false });
        card = engine.review(card, rating, t).card;
        t += Math.max(DAY_MS, Math.round(card.stability * DAY_MS));
      }
      if (w <= 20) {
        logs.push({
          wordId: wid,
          rating: REVIEW_RATING.Good,
          reviewedAt: t + DAY_MS,
          usedHint: true,
        });
      }
    }

    const res = fitFsrs6Weights(logs, {
      baselineWeights: MORA_FSRS6_DEFAULT_WEIGHTS,
      excludeHintReviews: true,
      maxIterations: 2,
    });

    expect(res.valid_log_count).toBe(540);
    expect(res.valid_log_count).toBeGreaterThanOrEqual(MIN_FSRS_FIT_LOGS);
    expect(res.train_size + res.val_size).toBe(res.valid_log_count);
    expect(res.train_size).toBe(Math.floor(540 * 0.8));
    expect(res.candidate_weights).toHaveLength(21);
    expect(res.fsrs_version).toBe('fsrs-6');
    expect(res.metrics.baseline_log_loss).toBeGreaterThan(0);
    expect(res.metrics.candidate_log_loss).toBeGreaterThan(0);
  });
});
