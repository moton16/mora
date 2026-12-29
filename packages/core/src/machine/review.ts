import type { GlobalWordId } from '../domain/wordId.ts';
import { resolveEffectiveReviewRating } from '../fsrs/engine.ts';
import { REVIEW_RATING, type ReviewRating } from '../fsrs/types.ts';

export interface ReviewQueueEntry {
  wordId: GlobalWordId;
  /** True when a forgotten card is re-shown later in the same session (display-only, no 2nd FSRS write). */
  isRequeuePractice: boolean;
}

export interface ReviewSessionConfig {
  /** Re-show cards rated Again later in the session for active reinforcement without double-writing FSRS. */
  requeueAgainInSession: boolean;
  /** Number of other cards before a forgotten card reappears in session (default 3). */
  requeueOffset: number;
}

export interface PendingReviewCommit {
  wordId: GlobalWordId;
  requestedRating: ReviewRating;
  effectiveRating: ReviewRating;
  downgradedByHint: boolean;
  usedHint: 0 | 1;
  elapsedMs: number;
  isRequeuePractice: boolean;
}

export interface ReviewSessionState {
  status: 'active' | 'completed';
  config: ReviewSessionConfig;
  queue: ReviewQueueEntry[];
  phase: 'front' | 'revealed';
  usedExampleHint: boolean;
  cardShownAtMs: number;
  pendingCommit: PendingReviewCommit | null;
  committedWordIds: GlobalWordId[];
  masteredWordIds: GlobalWordId[];
  totalInitialCount: number;
  lastMasteredUndo: {
    entry: ReviewQueueEntry;
  } | null;
}

export type ReviewSessionAction =
  | { type: 'REQUEST_EXAMPLE_HINT' }
  | { type: 'RATE'; rating: ReviewRating; nowMs: number }
  | { type: 'OOPS_FORGOT'; nowMs: number }
  | { type: 'CONFIRM_NEXT'; nowMs: number }
  | { type: 'MARK_MASTERED'; nowMs: number }
  | { type: 'UNDO_MASTERED'; nowMs: number };

export type ReviewSessionEffect =
  | {
      type: 'fsrs_review';
      wordId: GlobalWordId;
      rating: ReviewRating;
      requestedRating: ReviewRating;
      downgradedByHint: boolean;
      usedHint: 0 | 1;
      mode: 'review';
      elapsedMs: number;
    }
  | { type: 'card_mastered'; wordId: GlobalWordId }
  | { type: 'card_unmastered'; wordId: GlobalWordId }
  | {
      type: 'session_completed';
      committedWordIds: GlobalWordId[];
      masteredWordIds: GlobalWordId[];
    };

export interface ReviewTransitionResult {
  state: ReviewSessionState;
  effects: ReviewSessionEffect[];
}

/**
 * Zero-spoiler gate: Chinese meaning, roots, derivations, and mnemonics MUST remain hidden
 * while `phase === 'front'` on every form factor (phone, tablet, desktop).
 */
export function isReviewSpoilerAllowed(state: ReviewSessionState): boolean {
  return state.phase === 'revealed';
}

export function getCurrentReviewEntry(state: ReviewSessionState): ReviewQueueEntry | null {
  if (state.status !== 'active') return null;
  return state.queue[0] ?? null;
}

export function createReviewSession(
  wordIds: readonly GlobalWordId[],
  options: Partial<ReviewSessionConfig> & { nowMs?: number } = {},
): ReviewSessionState {
  const config: ReviewSessionConfig = {
    requeueAgainInSession: options.requeueAgainInSession ?? true,
    requeueOffset: Math.max(1, options.requeueOffset ?? 3),
  };

  const queue: ReviewQueueEntry[] = wordIds.map((wordId) => ({
    wordId,
    isRequeuePractice: false,
  }));

  return {
    status: queue.length === 0 ? 'completed' : 'active',
    config,
    queue,
    phase: 'front',
    usedExampleHint: false,
    cardShownAtMs: options.nowMs ?? 0,
    pendingCommit: null,
    committedWordIds: [],
    masteredWordIds: [],
    totalInitialCount: queue.length,
    lastMasteredUndo: null,
  };
}

function commitAndAdvance(
  state: ReviewSessionState,
  commit: PendingReviewCommit,
  nowMs: number,
): ReviewTransitionResult {
  const effects: ReviewSessionEffect[] = [];
  const committedSet = new Set(state.committedWordIds);
  const nextCommitted = [...state.committedWordIds];

  // Emit at most ONE authentic FSRS review log per card per session.
  if (!commit.isRequeuePractice && !committedSet.has(commit.wordId)) {
    nextCommitted.push(commit.wordId);
    effects.push({
      type: 'fsrs_review',
      wordId: commit.wordId,
      rating: commit.effectiveRating,
      requestedRating: commit.requestedRating,
      downgradedByHint: commit.downgradedByHint,
      usedHint: commit.usedHint,
      mode: 'review',
      elapsedMs: commit.elapsedMs,
    });
  }

  let nextQueue = state.queue.slice(1);
  if (commit.effectiveRating === REVIEW_RATING.Again && state.config.requeueAgainInSession) {
    const pos = Math.min(nextQueue.length, state.config.requeueOffset);
    nextQueue = [
      ...nextQueue.slice(0, pos),
      { wordId: commit.wordId, isRequeuePractice: true },
      ...nextQueue.slice(pos),
    ];
  }

  if (nextQueue.length === 0) {
    effects.push({
      type: 'session_completed',
      committedWordIds: nextCommitted,
      masteredWordIds: state.masteredWordIds,
    });
    return {
      state: {
        ...state,
        status: 'completed',
        queue: [],
        phase: 'front',
        usedExampleHint: false,
        pendingCommit: null,
        committedWordIds: nextCommitted,
      },
      effects,
    };
  }

  return {
    state: {
      ...state,
      status: 'active',
      queue: nextQueue,
      phase: 'front',
      usedExampleHint: false,
      cardShownAtMs: nowMs,
      pendingCommit: null,
      committedWordIds: nextCommitted,
    },
    effects,
  };
}

/**
 * Pure reducer for Mora's Review flow:
 * - Bare-word front with zero spoilers.
 * - Optional single-sentence English example scaffold (`REQUEST_EXAMPLE_HINT`).
 * - Anti-inflation hard rule: using the example hint automatically downgrades Good/Easy -> Hard(2).
 * - Delayed commit with symmetric "Next | Oops, forgot" (`OOPS_FORGOT`) regret channel.
 */
export function reduceReviewSession(
  state: ReviewSessionState,
  action: ReviewSessionAction,
): ReviewTransitionResult {
  if (action.type === 'UNDO_MASTERED') {
    const undo = state.lastMasteredUndo;
    if (!undo) return { state, effects: [] };
    return {
      state: {
        ...state,
        status: 'active',
        queue: [undo.entry, ...state.queue],
        phase: 'front',
        usedExampleHint: false,
        cardShownAtMs: action.nowMs,
        pendingCommit: null,
        masteredWordIds: state.masteredWordIds.filter((id) => id !== undo.entry.wordId),
        lastMasteredUndo: null,
      },
      effects: [{ type: 'card_unmastered', wordId: undo.entry.wordId }],
    };
  }

  const current = getCurrentReviewEntry(state);
  if (!current || state.status !== 'active') {
    return { state, effects: [] };
  }

  switch (action.type) {
    case 'REQUEST_EXAMPLE_HINT': {
      if (state.phase !== 'front') return { state, effects: [] };
      return {
        state: {
          ...state,
          usedExampleHint: true,
        },
        effects: [],
      };
    }

    case 'RATE': {
      if (state.phase !== 'front') return { state, effects: [] };
      const { effectiveRating, downgradedByHint } = resolveEffectiveReviewRating(
        action.rating,
        state.usedExampleHint,
      );
      const elapsedMs = Math.max(0, action.nowMs - state.cardShownAtMs);
      return {
        state: {
          ...state,
          phase: 'revealed',
          pendingCommit: {
            wordId: current.wordId,
            requestedRating: action.rating,
            effectiveRating,
            downgradedByHint,
            usedHint: state.usedExampleHint ? 1 : 0,
            elapsedMs,
            isRequeuePractice: current.isRequeuePractice,
          },
        },
        effects: [],
      };
    }

    case 'OOPS_FORGOT': {
      // Regret override after reveal ("记错了"): downgrade to Again(1) and commit immediately.
      if (state.phase !== 'revealed' || !state.pendingCommit) {
        return { state, effects: [] };
      }
      const overridden: PendingReviewCommit = {
        ...state.pendingCommit,
        requestedRating: REVIEW_RATING.Again,
        effectiveRating: REVIEW_RATING.Again,
        downgradedByHint: false,
      };
      return commitAndAdvance(state, overridden, action.nowMs);
    }

    case 'CONFIRM_NEXT': {
      if (state.phase !== 'revealed' || !state.pendingCommit) {
        return { state, effects: [] };
      }
      return commitAndAdvance(state, state.pendingCommit, action.nowMs);
    }

    case 'MARK_MASTERED': {
      const nextQueue = state.queue.slice(1);
      const nextMastered = [...state.masteredWordIds, current.wordId];
      const effects: ReviewSessionEffect[] = [{ type: 'card_mastered', wordId: current.wordId }];
      if (nextQueue.length === 0) {
        effects.push({
          type: 'session_completed',
          committedWordIds: state.committedWordIds,
          masteredWordIds: nextMastered,
        });
        return {
          state: {
            ...state,
            status: 'completed',
            queue: [],
            phase: 'front',
            usedExampleHint: false,
            pendingCommit: null,
            masteredWordIds: nextMastered,
            lastMasteredUndo: { entry: current },
          },
          effects,
        };
      }
      return {
        state: {
          ...state,
          queue: nextQueue,
          phase: 'front',
          usedExampleHint: false,
          cardShownAtMs: action.nowMs,
          pendingCommit: null,
          masteredWordIds: nextMastered,
          lastMasteredUndo: { entry: current },
        },
        effects,
      };
    }
  }
}
