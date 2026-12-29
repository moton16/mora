import { clipFSRS6Parameters } from 'ts-fsrs/models/fsrs-6';
import {
  createMoraFsrs6Engine,
  MORA_FSRS6_DEFAULT_WEIGHTS,
  validateFsrs6Weights,
} from './engine.ts';
import {
  CARD_STATE,
  DAY_MS,
  FSRS_MODEL_VERSION,
  type MoraFsrsCard,
  type ReviewRating,
} from './types.ts';

export const MIN_FSRS_FIT_LOGS = 500 as const;

export interface FitReviewSample {
  wordId: string;
  rating: ReviewRating;
  reviewedAt: number;
  usedHint?: boolean;
}

export interface FitFsrsMetrics {
  baseline_log_loss: number;
  candidate_log_loss: number;
  baseline_brier: number;
  candidate_brier: number;
  baseline_rmse_bins: number;
  candidate_rmse_bins: number;
}

export interface FitFsrsWeightsOptions {
  baselineWeights?: readonly number[];
  excludeHintReviews?: boolean;
  minImprovementDelta?: number;
  desiredRetention?: number;
  maxIterations?: number;
}

export interface FitFsrsWeightsResult {
  applied: boolean;
  rejected_reason: 'OVERFIT_GUARD_TRIGGERED' | 'IMPROVEMENT_BELOW_THRESHOLD' | null;
  valid_log_count: number;
  train_size: number;
  val_size: number;
  metrics: FitFsrsMetrics;
  candidate_weights: number[];
  fsrs_version: typeof FSRS_MODEL_VERSION;
}

interface PreparedObservation {
  wordId: string;
  rating: ReviewRating;
  reviewedAt: number;
  recalled: number; // 1 if Hard/Good/Easy, 0 if Again
  isFirstForCard: boolean;
}

function prepareObservations(
  logs: readonly FitReviewSample[],
  excludeHintReviews: boolean,
): PreparedObservation[] {
  const filtered = excludeHintReviews ? logs.filter((l) => !l.usedHint) : [...logs];
  // Chronological order for 80/20 temporal split (spec B2 §2.6)
  filtered.sort((a, b) => a.reviewedAt - b.reviewedAt);

  const seenWords = new Set<string>();
  const obs: PreparedObservation[] = [];
  for (const log of filtered) {
    const isFirstForCard = !seenWords.has(log.wordId);
    seenWords.add(log.wordId);
    obs.push({
      wordId: log.wordId,
      rating: log.rating,
      reviewedAt: log.reviewedAt,
      recalled: log.rating === 1 ? 0 : 1,
      isFirstForCard,
    });
  }
  return obs;
}

interface SplitEvalMetrics {
  logLoss: number;
  brier: number;
  rmseBins: number;
}

function evaluateSplit(
  allObs: readonly PreparedObservation[],
  splitStartIndex: number,
  splitEndIndex: number,
  weights: readonly number[],
  desiredRetention: number,
): SplitEvalMetrics {
  const engine = createMoraFsrs6Engine({
    weights,
    clipWeights: true,
    desiredRetention,
  });

  const cards = new Map<string, MoraFsrsCard>();
  let logLossSum = 0;
  let brierSum = 0;
  let evalCount = 0;

  // 10 probability calibration bins [0..9]
  const binPredSum = new Float64Array(10);
  const binActualSum = new Float64Array(10);
  const binCounts = new Int32Array(10);

  for (let i = 0; i < splitEndIndex; i++) {
    const item = allObs[i];
    if (!item) continue;

    const prevCard = cards.get(item.wordId) ?? {
      word_id: item.wordId as MoraFsrsCard['word_id'],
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

    if (
      i >= splitStartIndex &&
      prevCard.state !== CARD_STATE.New &&
      prevCard.stability > 0 &&
      prevCard.last_review_at !== null
    ) {
      const elapsedDays = Math.max(0, (item.reviewedAt - prevCard.last_review_at) / DAY_MS);
      const rawP = engine.forgettingCurve(elapsedDays, prevCard.stability);
      const p = Math.min(1 - 1e-6, Math.max(1e-6, rawP));
      const y = item.recalled;
      logLossSum += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
      brierSum += (p - y) * (p - y);
      evalCount += 1;

      const bin = Math.min(9, Math.max(0, Math.floor(p * 10)));
      binPredSum[bin] = (binPredSum[bin] ?? 0) + p;
      binActualSum[bin] = (binActualSum[bin] ?? 0) + y;
      binCounts[bin] = (binCounts[bin] ?? 0) + 1;
    }

    const outcome = engine.review(prevCard, item.rating, item.reviewedAt);
    cards.set(item.wordId, outcome.card);
  }

  if (evalCount === 0) {
    return { logLoss: Math.LN2, brier: 0.25, rmseBins: 0.5 };
  }

  let sqBinErrSum = 0;
  for (let b = 0; b < 10; b++) {
    const cnt = binCounts[b] ?? 0;
    if (cnt === 0) continue;
    const meanP = (binPredSum[b] ?? 0) / cnt;
    const meanY = (binActualSum[b] ?? 0) / cnt;
    sqBinErrSum += cnt * (meanP - meanY) * (meanP - meanY);
  }

  return {
    logLoss: logLossSum / evalCount,
    brier: brierSum / evalCount,
    rmseBins: Math.sqrt(sqBinErrSum / evalCount),
  };
}

/**
 * Fits 21-dimensional FSRS-6 parameters using chronological 80/20 cross-validation
 * with strict overfitting guardrails (spec B2 §2.6).
 */
export function fitFsrs6Weights(
  logs: readonly FitReviewSample[],
  options: FitFsrsWeightsOptions = {},
): FitFsrsWeightsResult {
  const excludeHintReviews = options.excludeHintReviews ?? true;
  const minImprovementDelta = options.minImprovementDelta ?? 0.002;
  const desiredRetention = options.desiredRetention ?? 0.87;
  const maxIterations = options.maxIterations ?? 3;

  const obs = prepareObservations(logs, excludeHintReviews);
  const validCount = obs.length;
  if (validCount < MIN_FSRS_FIT_LOGS) {
    throw new RangeError(
      `INSUFFICIENT_LOGS: need >= ${MIN_FSRS_FIT_LOGS} valid review logs, got ${validCount}`,
    );
  }

  const splitIdx = Math.floor(validCount * 0.8);
  const trainSize = splitIdx;
  const valSize = validCount - splitIdx;

  const baselineWeights = options.baselineWeights
    ? Array.from(validateFsrs6Weights(options.baselineWeights, { clip: true }))
    : Array.from(MORA_FSRS6_DEFAULT_WEIGHTS);

  const baselineVal = evaluateSplit(obs, splitIdx, validCount, baselineWeights, desiredRetention);

  // Bounded coordinate search over FSRS-6 21D weights minimizing training log-loss
  let bestWeights = [...baselineWeights];
  let bestTrainLoss = evaluateSplit(obs, 0, splitIdx, bestWeights, desiredRetention).logLoss;

  // Step scales tuned per parameter magnitude across FSRS-6 indices 0..20
  const baseSteps = [
    0.15, 0.25, 0.4, 0.8, 0.35, 0.15, 0.25, 0.02, 0.18, 0.04, 0.15, 0.18, 0.02, 0.05, 0.2, 0.08,
    0.25, 0.08, 0.08, 0.04, 0.04,
  ];

  for (let iter = 0; iter < maxIterations; iter++) {
    const scale = 1 / (1 + iter * 0.8);
    let improvedAny = false;

    for (let idx = 0; idx < 21; idx++) {
      const step = (baseSteps[idx] ?? 0.1) * scale;
      for (const dir of [-1, 1] as const) {
        const trial = [...bestWeights];
        trial[idx] = (trial[idx] ?? 0) + dir * step;
        const clipped = clipFSRS6Parameters(trial, 0, true);
        const evalRes = evaluateSplit(obs, 0, splitIdx, clipped, desiredRetention);
        if (evalRes.logLoss + 1e-6 < bestTrainLoss) {
          bestTrainLoss = evalRes.logLoss;
          bestWeights = Array.from(clipped);
          improvedAny = true;
        }
      }
    }
    if (!improvedAny) break;
  }

  const candidateVal = evaluateSplit(obs, splitIdx, validCount, bestWeights, desiredRetention);
  const improvement = baselineVal.logLoss - candidateVal.logLoss;

  let applied = false;
  let rejectedReason: FitFsrsWeightsResult['rejected_reason'] = null;

  if (candidateVal.logLoss > baselineVal.logLoss || candidateVal.brier > baselineVal.brier + 1e-4) {
    applied = false;
    rejectedReason = 'OVERFIT_GUARD_TRIGGERED';
  } else if (improvement < minImprovementDelta) {
    applied = false;
    rejectedReason = 'IMPROVEMENT_BELOW_THRESHOLD';
  } else {
    applied = true;
  }

  const round6 = (n: number) => Math.round(n * 1_000_000) / 1_000_000;

  return {
    applied,
    rejected_reason: rejectedReason,
    valid_log_count: validCount,
    train_size: trainSize,
    val_size: valSize,
    metrics: {
      baseline_log_loss: round6(baselineVal.logLoss),
      candidate_log_loss: round6(candidateVal.logLoss),
      baseline_brier: round6(baselineVal.brier),
      candidate_brier: round6(candidateVal.brier),
      baseline_rmse_bins: round6(baselineVal.rmseBins),
      candidate_rmse_bins: round6(candidateVal.rmseBins),
    },
    candidate_weights: bestWeights.map((w) => Math.round(w * 10_000) / 10_000),
    fsrs_version: FSRS_MODEL_VERSION,
  };
}
