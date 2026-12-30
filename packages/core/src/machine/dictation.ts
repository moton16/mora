import type { GlobalWordId } from '../domain/wordId.ts';

export type DictationPhase = 'writing' | 'checking' | 'completed';
export type DictationMark = 'unmarked' | 'correct' | 'wrong';

export interface DictationWordEntry {
  wordId: GlobalWordId;
  lineNumber: number;
  mark: DictationMark;
}

export interface DictationSessionState {
  phase: DictationPhase;
  items: DictationWordEntry[];
  currentIndex: number;
  showMeaningHint: boolean;
  startedAtMs: number;
  completedAtMs: number | null;
}

export type DictationSessionAction =
  | { type: 'NEXT_WORD' }
  | { type: 'PREV_WORD' }
  | { type: 'JUMP_WORD'; index: number }
  | { type: 'TOGGLE_MEANING_HINT' }
  | { type: 'ENTER_CHECK' }
  | { type: 'BACK_TO_WRITE' }
  | { type: 'MARK_RESULT'; wordId: GlobalWordId; mark: Exclude<DictationMark, 'unmarked'> }
  | { type: 'FINISH'; nowMs?: number };

export type DictationSessionEffect = {
  type: 'boost_wrong_words';
  wordIds: GlobalWordId[];
};

export interface DictationReduceResult {
  state: DictationSessionState;
  effects: DictationSessionEffect[];
}

export interface CreateDictationOptions {
  nowMs?: number;
  showMeaningHint?: boolean;
}

/**
 * Pure handwriting dictation state machine (zero OCR, zero ink persistence).
 *
 * Flow:
 * 1. `writing`: user listens to audio and writes on ruled native ink canvas (`readOnly=false`).
 * 2. `checking`: ink locks (`readOnly=true`) while right 40% reveals standard spelling side-by-side
 *    for honest human self-verification (`correct` / `wrong`).
 * 3. `completed`: emits `boost_wrong_words` effect so missed words get a 7-day `card.boosted` priority
 *    without distorting FSRS review intervals.
 */
export function createDictationSession(
  wordIds: readonly GlobalWordId[],
  options: CreateDictationOptions = {},
): DictationSessionState {
  const uniqueIds = Array.from(new Set(wordIds));
  return {
    phase: uniqueIds.length === 0 ? 'completed' : 'writing',
    items: uniqueIds.map((wordId, idx) => ({
      wordId,
      lineNumber: idx + 1,
      mark: 'unmarked',
    })),
    currentIndex: 0,
    showMeaningHint: options.showMeaningHint ?? false,
    startedAtMs: options.nowMs ?? Date.now(),
    completedAtMs: uniqueIds.length === 0 ? (options.nowMs ?? Date.now()) : null,
  };
}

export function getCurrentDictationEntry(state: DictationSessionState): DictationWordEntry | null {
  return state.items[state.currentIndex] ?? null;
}

export function getDictationSummary(state: DictationSessionState): {
  total: number;
  correctCount: number;
  wrongCount: number;
  unmarkedCount: number;
  wrongWordIds: GlobalWordId[];
} {
  let correctCount = 0;
  let wrongCount = 0;
  let unmarkedCount = 0;
  const wrongWordIds: GlobalWordId[] = [];
  for (const item of state.items) {
    if (item.mark === 'correct') correctCount += 1;
    else if (item.mark === 'wrong') {
      wrongCount += 1;
      wrongWordIds.push(item.wordId);
    } else unmarkedCount += 1;
  }
  return {
    total: state.items.length,
    correctCount,
    wrongCount,
    unmarkedCount,
    wrongWordIds,
  };
}

export function reduceDictationSession(
  state: DictationSessionState,
  action: DictationSessionAction,
): DictationReduceResult {
  if (state.items.length === 0) {
    return { state, effects: [] };
  }

  switch (action.type) {
    case 'NEXT_WORD': {
      const nextIdx = Math.min(state.items.length - 1, state.currentIndex + 1);
      return { state: { ...state, currentIndex: nextIdx }, effects: [] };
    }
    case 'PREV_WORD': {
      const prevIdx = Math.max(0, state.currentIndex - 1);
      return { state: { ...state, currentIndex: prevIdx }, effects: [] };
    }
    case 'JUMP_WORD': {
      const clamped = Math.max(0, Math.min(state.items.length - 1, Math.trunc(action.index)));
      return { state: { ...state, currentIndex: clamped }, effects: [] };
    }
    case 'TOGGLE_MEANING_HINT':
      return { state: { ...state, showMeaningHint: !state.showMeaningHint }, effects: [] };
    case 'ENTER_CHECK':
      return { state: { ...state, phase: 'checking' }, effects: [] };
    case 'BACK_TO_WRITE':
      return {
        state: state.phase === 'checking' ? { ...state, phase: 'writing' } : state,
        effects: [],
      };
    case 'MARK_RESULT': {
      if (state.phase !== 'checking') return { state, effects: [] };
      const items: DictationWordEntry[] = state.items.map((item) => {
        if (item.wordId !== action.wordId) return item;
        const nextMark: DictationMark = item.mark === action.mark ? 'unmarked' : action.mark;
        return { ...item, mark: nextMark };
      });
      return { state: { ...state, items }, effects: [] };
    }
    case 'FINISH': {
      if (state.phase === 'completed') return { state, effects: [] };
      const wrongWordIds = state.items.filter((i) => i.mark === 'wrong').map((i) => i.wordId);
      const effects: DictationSessionEffect[] =
        wrongWordIds.length > 0 ? [{ type: 'boost_wrong_words', wordIds: wrongWordIds }] : [];
      return {
        state: {
          ...state,
          phase: 'completed',
          completedAtMs: action.nowMs ?? Date.now(),
        },
        effects,
      };
    }
  }
}

export type SpellingDiffKind = 'match' | 'wrong' | 'missing' | 'extra';

export interface SpellingDiffSegment {
  kind: SpellingDiffKind;
  expected: string;
  actual: string;
}

export interface SpellingDiffResult {
  normalizedInput: string;
  normalizedTarget: string;
  segments: SpellingDiffSegment[];
  isExactMatch: boolean;
  accuracy: number;
}

function normalizeSpellingText(raw: string): string {
  return raw.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

function pushSegment(
  segments: SpellingDiffSegment[],
  kind: SpellingDiffKind,
  expected: string,
  actual: string,
): void {
  const prev = segments[segments.length - 1];
  if (prev && prev.kind === kind) {
    prev.expected += expected;
    prev.actual += actual;
    return;
  }
  segments.push({ kind, expected, actual });
}

/**
 * Pure TypeScript character/segment-level spelling comparison for keyboard dictation.
 * Zero OCR dependencies; preserves space boundaries for multi-word phrases.
 */
export function diffSpelling(input: string, target: string): SpellingDiffResult {
  const a = normalizeSpellingText(input);
  const b = normalizeSpellingText(target);

  if (a === b) {
    return {
      normalizedInput: a,
      normalizedTarget: b,
      segments: a.length > 0 ? [{ kind: 'match', expected: b, actual: a }] : [],
      isExactMatch: true,
      accuracy: 1,
    };
  }

  const m = a.length;
  const n = b.length;
  const stride = n + 1;
  const dp = new Int32Array((m + 1) * stride);

  for (let i = 1; i <= m; i++) dp[i * stride] = i;
  for (let j = 1; j <= n; j++) dp[j] = j;

  for (let i = 1; i <= m; i++) {
    const chA = a[i - 1];
    for (let j = 1; j <= n; j++) {
      const cost = chA === b[j - 1] ? 0 : 1;
      const diag = (dp[(i - 1) * stride + (j - 1)] ?? 0) + cost;
      const del = (dp[(i - 1) * stride + j] ?? 0) + 1;
      const ins = (dp[i * stride + (j - 1)] ?? 0) + 1;
      dp[i * stride + j] = Math.min(diag, del, ins);
    }
  }

  const revOps: Array<{ kind: SpellingDiffKind; expected: string; actual: string }> = [];
  let i = m;
  let j = n;
  let matchCount = 0;

  while (i > 0 || j > 0) {
    const cur = dp[i * stride + j] ?? 0;
    if (i > 0 && j > 0) {
      const chA = a[i - 1] ?? '';
      const chB = b[j - 1] ?? '';
      const cost = chA === chB ? 0 : 1;
      if (cur === (dp[(i - 1) * stride + (j - 1)] ?? 0) + cost) {
        if (cost === 0) {
          matchCount += 1;
          revOps.push({ kind: 'match', expected: chB, actual: chA });
        } else {
          revOps.push({ kind: 'wrong', expected: chB, actual: chA });
        }
        i -= 1;
        j -= 1;
        continue;
      }
    }
    if (j > 0 && cur === (dp[i * stride + (j - 1)] ?? 0) + 1) {
      revOps.push({ kind: 'missing', expected: b[j - 1] ?? '', actual: '' });
      j -= 1;
      continue;
    }
    revOps.push({ kind: 'extra', expected: '', actual: a[i - 1] ?? '' });
    i -= 1;
  }

  const segments: SpellingDiffSegment[] = [];
  for (let k = revOps.length - 1; k >= 0; k--) {
    const op = revOps[k];
    if (op) pushSegment(segments, op.kind, op.expected, op.actual);
  }

  const maxLen = Math.max(m, n);
  const accuracy = maxLen === 0 ? 1 : Number((matchCount / maxLen).toFixed(4));

  return {
    normalizedInput: a,
    normalizedTarget: b,
    segments,
    isExactMatch: false,
    accuracy,
  };
}
