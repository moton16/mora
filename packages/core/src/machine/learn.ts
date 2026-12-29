import type { GlobalWordId } from '../domain/wordId.ts';
import { REVIEW_RATING, type ReviewRating } from '../fsrs/types.ts';

export type LearnStage = 1 | 2 | 3;

export interface LearnChoiceOption {
  id: string;
  label: string;
  isCorrect: boolean;
}

export interface LearnWordInput {
  wordId: GlobalWordId;
  /** Stage-1 four-choice options (same-POS distractors + 1 correct answer). */
  choices: readonly LearnChoiceOption[];
}

export interface LearnWordItem {
  wordId: GlobalWordId;
  stage: LearnStage;
  status: 'active' | 'graduated' | 'mastered';
  /** Current Stage-1 option permutation (reshuffled on every retry to prevent slot memorization). */
  shuffledChoices: readonly LearnChoiceOption[];
  mistakes: number;
  usedZhHint: boolean;
  attempts: number;
}

export type LearnPromptMode = 'choice' | 'audio_choice' | 'example' | 'bare';

export interface LearnSessionConfig {
  /** Number of other cards inserted before a failed word returns (default 2). */
  requeueOffset: number;
  /** Number of other cards inserted before an advancing word returns for the next stage (default 3). */
  advanceSpacing: number;
  /** Probability [0, 1] of Stage-1 presenting audio-only choice mode (default 0). */
  audioChoiceProbability: number;
}

export interface LearnSessionState {
  status: 'active' | 'summary';
  config: LearnSessionConfig;
  queue: GlobalWordId[];
  items: Record<string, LearnWordItem>;
  phase: 'prompt' | 'revealed';
  currentPromptMode: LearnPromptMode;
  currentZhHintVisible: boolean;
  pendingOutcome: 'advance' | 'fail' | null;
  selectedChoiceId: string | null;
  graduatedCount: number;
  masteredCount: number;
  totalCount: number;
  lastMasteredUndo: {
    wordId: GlobalWordId;
    prevItem: LearnWordItem;
  } | null;
  rngState: number;
}

export type LearnSessionAction =
  | { type: 'SELECT_CHOICE'; choiceId: string }
  | { type: 'PEEK_ANSWER' }
  | { type: 'SHOW_ZH_HINT' }
  | { type: 'MARK_KNOWN' }
  | { type: 'MARK_UNKNOWN' }
  | { type: 'OOPS_FORGOT' }
  | { type: 'NEXT' }
  | { type: 'MARK_MASTERED' }
  | { type: 'UNDO_MASTERED' };

export type LearnSessionEffect =
  | {
      type: 'fsrs_graduate';
      wordId: GlobalWordId;
      rating: ReviewRating;
      mode: 'learn';
      usedHint: 0;
      mistakes: number;
      usedZhHint: boolean;
    }
  | { type: 'card_mastered'; wordId: GlobalWordId }
  | { type: 'card_unmastered'; wordId: GlobalWordId }
  | {
      type: 'session_completed';
      graduatedWordIds: GlobalWordId[];
      masteredWordIds: GlobalWordId[];
    };

export interface LearnTransitionResult {
  state: LearnSessionState;
  effects: LearnSessionEffect[];
}

function nextRandom(rngState: number): { value: number; nextState: number } {
  const nextState = (rngState + 0x6d2b79f5) >>> 0;
  let t = Math.imul(nextState ^ (nextState >>> 15), 1 | nextState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return {
    value: ((t ^ (t >>> 14)) >>> 0) / 4294967296,
    nextState,
  };
}

function shuffleChoices(
  choices: readonly LearnChoiceOption[],
  rngState: number,
  avoidCorrectIndex?: number,
): { shuffled: LearnChoiceOption[]; nextRngState: number } {
  const copy = [...choices];
  let state = rngState;

  for (let i = copy.length - 1; i > 0; i--) {
    const r = nextRandom(state);
    state = r.nextState;
    const j = Math.floor(r.value * (i + 1));
    const tmp = copy[i];
    const swap = copy[j];
    if (tmp && swap) {
      copy[i] = swap;
      copy[j] = tmp;
    }
  }

  // Anti-positional-memorization guard: on retries, guarantee the correct answer
  // moves away from its previous slot whenever there are >= 2 choices.
  if (avoidCorrectIndex !== undefined && copy.length > 1) {
    const currentCorrectIdx = copy.findIndex((c) => c.isCorrect);
    if (currentCorrectIdx === avoidCorrectIndex && currentCorrectIdx >= 0) {
      const targetIdx = (currentCorrectIdx + 1) % copy.length;
      const a = copy[currentCorrectIdx];
      const b = copy[targetIdx];
      if (a && b) {
        copy[currentCorrectIdx] = b;
        copy[targetIdx] = a;
      }
    }
  }

  return { shuffled: copy, nextRngState: state };
}

function resolvePromptMode(
  stage: LearnStage,
  audioChoiceProbability: number,
  rngState: number,
): { mode: LearnPromptMode; nextRngState: number } {
  if (stage === 2) return { mode: 'example', nextRngState: rngState };
  if (stage === 3) return { mode: 'bare', nextRngState: rngState };
  if (audioChoiceProbability <= 0) return { mode: 'choice', nextRngState: rngState };
  const r = nextRandom(rngState);
  return {
    mode: r.value < audioChoiceProbability ? 'audio_choice' : 'choice',
    nextRngState: r.nextState,
  };
}

function insertAtOffset(
  queue: readonly GlobalWordId[],
  wordId: GlobalWordId,
  offset: number,
): GlobalWordId[] {
  const without = queue.filter((id) => id !== wordId);
  const pos = Math.min(without.length, Math.max(0, offset));
  return [...without.slice(0, pos), wordId, ...without.slice(pos)];
}

/**
 * Maps a word's intra-session struggle profile into its single initial FSRS graduation rating.
 */
export function resolveLearnGraduationRating(mistakes: number, usedZhHint: boolean): ReviewRating {
  if (mistakes === 0 && !usedZhHint) return REVIEW_RATING.Good;
  if (mistakes <= 1) return REVIEW_RATING.Hard;
  return REVIEW_RATING.Again;
}

export function getCurrentLearnWord(state: LearnSessionState): LearnWordItem | null {
  if (state.status !== 'active') return null;
  const head = state.queue[0];
  if (!head) return null;
  return state.items[head] ?? null;
}

export function createLearnSession(
  words: readonly LearnWordInput[],
  options: Partial<LearnSessionConfig> & { seed?: number } = {},
): LearnSessionState {
  const config: LearnSessionConfig = {
    requeueOffset: Math.max(1, options.requeueOffset ?? 2),
    advanceSpacing: Math.max(1, options.advanceSpacing ?? 3),
    audioChoiceProbability: Math.min(1, Math.max(0, options.audioChoiceProbability ?? 0)),
  };

  let rngState = (options.seed ?? 0x51a7c0de) >>> 0;
  const items: Record<string, LearnWordItem> = {};
  const queue: GlobalWordId[] = [];

  for (const w of words) {
    const { shuffled, nextRngState } = shuffleChoices(w.choices, rngState);
    rngState = nextRngState;
    items[w.wordId] = {
      wordId: w.wordId,
      stage: 1,
      status: 'active',
      shuffledChoices: shuffled,
      mistakes: 0,
      usedZhHint: false,
      attempts: 0,
    };
    queue.push(w.wordId);
  }

  const head = queue[0];
  const headItem = head ? items[head] : undefined;
  const promptInfo = headItem
    ? resolvePromptMode(headItem.stage, config.audioChoiceProbability, rngState)
    : { mode: 'choice' as LearnPromptMode, nextRngState: rngState };

  return {
    status: queue.length === 0 ? 'summary' : 'active',
    config,
    queue,
    items,
    phase: 'prompt',
    currentPromptMode: promptInfo.mode,
    currentZhHintVisible: false,
    pendingOutcome: null,
    selectedChoiceId: null,
    graduatedCount: 0,
    masteredCount: 0,
    totalCount: queue.length,
    lastMasteredUndo: null,
    rngState: promptInfo.nextRngState,
  };
}

function advanceToHead(
  baseState: LearnSessionState,
  nextQueue: GlobalWordId[],
  nextItems: Record<string, LearnWordItem>,
  rngState: number,
  effects: LearnSessionEffect[],
): LearnTransitionResult {
  if (nextQueue.length === 0) {
    const graduatedWordIds: GlobalWordId[] = [];
    const masteredWordIds: GlobalWordId[] = [];
    for (const item of Object.values(nextItems)) {
      if (item.status === 'graduated') graduatedWordIds.push(item.wordId);
      if (item.status === 'mastered') masteredWordIds.push(item.wordId);
    }
    effects.push({
      type: 'session_completed',
      graduatedWordIds,
      masteredWordIds,
    });
    return {
      state: {
        ...baseState,
        status: 'summary',
        queue: [],
        items: nextItems,
        phase: 'prompt',
        currentZhHintVisible: false,
        pendingOutcome: null,
        selectedChoiceId: null,
        graduatedCount: graduatedWordIds.length,
        masteredCount: masteredWordIds.length,
        rngState,
      },
      effects,
    };
  }

  const nextHeadId = nextQueue[0];
  const nextHeadItem = nextHeadId ? nextItems[nextHeadId] : undefined;
  const promptInfo = nextHeadItem
    ? resolvePromptMode(nextHeadItem.stage, baseState.config.audioChoiceProbability, rngState)
    : { mode: 'choice' as LearnPromptMode, nextRngState: rngState };

  let graduatedCount = 0;
  let masteredCount = 0;
  for (const item of Object.values(nextItems)) {
    if (item.status === 'graduated') graduatedCount++;
    if (item.status === 'mastered') masteredCount++;
  }

  return {
    state: {
      ...baseState,
      status: 'active',
      queue: nextQueue,
      items: nextItems,
      phase: 'prompt',
      currentPromptMode: promptInfo.mode,
      currentZhHintVisible: false,
      pendingOutcome: null,
      selectedChoiceId: null,
      graduatedCount,
      masteredCount,
      rngState: promptInfo.nextRngState,
    },
    effects,
  };
}

function requeueResetToStage1(
  state: LearnSessionState,
  current: LearnWordItem,
  incrementMistake: boolean,
): LearnTransitionResult {
  const prevCorrectIdx = current.shuffledChoices.findIndex((c) => c.isCorrect);
  const { shuffled, nextRngState } = shuffleChoices(
    current.shuffledChoices,
    state.rngState,
    prevCorrectIdx >= 0 ? prevCorrectIdx : undefined,
  );

  const resetItem: LearnWordItem = {
    ...current,
    stage: 1,
    shuffledChoices: shuffled,
    mistakes: incrementMistake ? current.mistakes + 1 : current.mistakes,
  };

  const nextItems = {
    ...state.items,
    [current.wordId]: resetItem,
  };
  const nextQueue = insertAtOffset(state.queue, current.wordId, state.config.requeueOffset);
  return advanceToHead(state, nextQueue, nextItems, nextRngState, []);
}

/**
 * Pure reducer for Mora's 3-stage progressive Learn flow.
 *
 * Critical invariant: intra-session retries and resets emit ZERO FSRS writes;
 * a single `fsrs_graduate` effect is emitted ONLY when a word passes Stage 3 (3/3).
 */
export function reduceLearnSession(
  state: LearnSessionState,
  action: LearnSessionAction,
): LearnTransitionResult {
  if (action.type === 'UNDO_MASTERED') {
    const undo = state.lastMasteredUndo;
    if (!undo) return { state, effects: [] };
    const nextItems = {
      ...state.items,
      [undo.wordId]: undo.prevItem,
    };
    const nextQueue: GlobalWordId[] = [
      undo.wordId,
      ...state.queue.filter((id) => id !== undo.wordId),
    ];
    const effects: LearnSessionEffect[] = [{ type: 'card_unmastered', wordId: undo.wordId }];
    return advanceToHead(
      { ...state, lastMasteredUndo: null },
      nextQueue,
      nextItems,
      state.rngState,
      effects,
    );
  }

  const current = getCurrentLearnWord(state);
  if (!current || state.status !== 'active') {
    return { state, effects: [] };
  }

  switch (action.type) {
    case 'SELECT_CHOICE': {
      if (state.phase !== 'prompt' || current.stage !== 1) {
        return { state, effects: [] };
      }
      const chosen = current.shuffledChoices.find((c) => c.id === action.choiceId);
      if (!chosen) return { state, effects: [] };
      const isCorrect = chosen.isCorrect;
      const updatedItem: LearnWordItem = {
        ...current,
        attempts: current.attempts + 1,
        mistakes: isCorrect ? current.mistakes : current.mistakes + 1,
      };
      return {
        state: {
          ...state,
          items: { ...state.items, [current.wordId]: updatedItem },
          phase: 'revealed',
          pendingOutcome: isCorrect ? 'advance' : 'fail',
          selectedChoiceId: chosen.id,
        },
        effects: [],
      };
    }

    case 'PEEK_ANSWER': {
      if (state.phase !== 'prompt' || current.stage !== 1) {
        return { state, effects: [] };
      }
      const updatedItem: LearnWordItem = {
        ...current,
        attempts: current.attempts + 1,
        mistakes: current.mistakes + 1,
      };
      return {
        state: {
          ...state,
          items: { ...state.items, [current.wordId]: updatedItem },
          phase: 'revealed',
          pendingOutcome: 'fail',
          selectedChoiceId: null,
        },
        effects: [],
      };
    }

    case 'SHOW_ZH_HINT': {
      if (state.phase !== 'prompt' || current.stage !== 2) {
        return { state, effects: [] };
      }
      const updatedItem: LearnWordItem = {
        ...current,
        usedZhHint: true,
      };
      return {
        state: {
          ...state,
          items: { ...state.items, [current.wordId]: updatedItem },
          currentZhHintVisible: true,
        },
        effects: [],
      };
    }

    case 'MARK_KNOWN': {
      if (state.phase !== 'prompt' || (current.stage !== 2 && current.stage !== 3)) {
        return { state, effects: [] };
      }
      const updatedItem: LearnWordItem = {
        ...current,
        attempts: current.attempts + 1,
      };
      return {
        state: {
          ...state,
          items: { ...state.items, [current.wordId]: updatedItem },
          phase: 'revealed',
          pendingOutcome: 'advance',
        },
        effects: [],
      };
    }

    case 'MARK_UNKNOWN': {
      if (state.phase !== 'prompt' || (current.stage !== 2 && current.stage !== 3)) {
        return { state, effects: [] };
      }
      const updatedItem: LearnWordItem = {
        ...current,
        attempts: current.attempts + 1,
        mistakes: current.mistakes + 1,
      };
      return {
        state: {
          ...state,
          items: { ...state.items, [current.wordId]: updatedItem },
          phase: 'revealed',
          pendingOutcome: 'fail',
        },
        effects: [],
      };
    }

    case 'OOPS_FORGOT': {
      // Delayed-commit regret button ("记错了"): valid when user tentatively marked known/correct.
      if (state.phase !== 'revealed' || state.pendingOutcome !== 'advance') {
        return { state, effects: [] };
      }
      return requeueResetToStage1(state, current, true);
    }

    case 'NEXT': {
      if (state.phase !== 'revealed' || state.pendingOutcome === null) {
        return { state, effects: [] };
      }
      if (state.pendingOutcome === 'fail') {
        return requeueResetToStage1(state, current, false);
      }

      // Advance stage: 1 -> 2, 2 -> 3, 3 -> graduated (single FSRS write!)
      if (current.stage === 1 || current.stage === 2) {
        const nextStage: LearnStage = current.stage === 1 ? 2 : 3;
        const advancedItem: LearnWordItem = {
          ...current,
          stage: nextStage,
        };
        const nextItems = {
          ...state.items,
          [current.wordId]: advancedItem,
        };
        const nextQueue = insertAtOffset(state.queue, current.wordId, state.config.advanceSpacing);
        return advanceToHead(state, nextQueue, nextItems, state.rngState, []);
      }

      // Stage 3 passed -> Graduate word & emit exactly ONE FSRS initial review log!
      const graduatedItem: LearnWordItem = {
        ...current,
        status: 'graduated',
      };
      const nextItems = {
        ...state.items,
        [current.wordId]: graduatedItem,
      };
      const nextQueue = state.queue.filter((id) => id !== current.wordId);
      const graduationRating = resolveLearnGraduationRating(current.mistakes, current.usedZhHint);
      const effects: LearnSessionEffect[] = [
        {
          type: 'fsrs_graduate',
          wordId: current.wordId,
          rating: graduationRating,
          mode: 'learn',
          usedHint: 0,
          mistakes: current.mistakes,
          usedZhHint: current.usedZhHint,
        },
      ];
      return advanceToHead(state, nextQueue, nextItems, state.rngState, effects);
    }

    case 'MARK_MASTERED': {
      const masteredItem: LearnWordItem = {
        ...current,
        status: 'mastered',
      };
      const nextItems = {
        ...state.items,
        [current.wordId]: masteredItem,
      };
      const nextQueue = state.queue.filter((id) => id !== current.wordId);
      const effects: LearnSessionEffect[] = [{ type: 'card_mastered', wordId: current.wordId }];
      return advanceToHead(
        {
          ...state,
          lastMasteredUndo: { wordId: current.wordId, prevItem: current },
        },
        nextQueue,
        nextItems,
        state.rngState,
        effects,
      );
    }
  }
}
