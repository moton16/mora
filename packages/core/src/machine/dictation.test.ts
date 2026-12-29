import { describe, expect, it } from 'vitest';
import {
  createDictationSession,
  getCurrentDictationEntry,
  getDictationSummary,
  reduceDictationSession,
} from './dictation.ts';

describe('dictation session machine', () => {
  it('progresses through writing, checking, self-marking, and emits boost effects for wrong words', () => {
    let state = createDictationSession(['b:1517', 'b:5671', 'b:1105'], { nowMs: 1000 });
    expect(state.phase).toBe('writing');
    expect(getCurrentDictationEntry(state)?.wordId).toBe('b:1517');

    // Navigate & toggle meaning hint
    ({ state } = reduceDictationSession(state, { type: 'TOGGLE_MEANING_HINT' }));
    expect(state.showMeaningHint).toBe(true);
    ({ state } = reduceDictationSession(state, { type: 'NEXT_WORD' }));
    expect(state.currentIndex).toBe(1);
    ({ state } = reduceDictationSession(state, { type: 'PREV_WORD' }));
    expect(state.currentIndex).toBe(0);
    ({ state } = reduceDictationSession(state, { type: 'JUMP_WORD', index: 2 }));
    expect(state.currentIndex).toBe(2);

    // Marking is ignored during writing phase
    ({ state } = reduceDictationSession(state, {
      type: 'MARK_RESULT',
      wordId: 'b:1517',
      mark: 'wrong',
    }));
    expect(getDictationSummary(state).wrongCount).toBe(0);

    // Enter check phase (ink locks readOnly in UI, right column reveals standard spelling)
    ({ state } = reduceDictationSession(state, { type: 'ENTER_CHECK' }));
    expect(state.phase).toBe('checking');

    ({ state } = reduceDictationSession(state, {
      type: 'MARK_RESULT',
      wordId: 'b:1517',
      mark: 'correct',
    }));
    ({ state } = reduceDictationSession(state, {
      type: 'MARK_RESULT',
      wordId: 'b:5671',
      mark: 'wrong',
    }));
    // Tapping same mark toggles back to unmarked
    ({ state } = reduceDictationSession(state, {
      type: 'MARK_RESULT',
      wordId: 'b:1105',
      mark: 'wrong',
    }));
    ({ state } = reduceDictationSession(state, {
      type: 'MARK_RESULT',
      wordId: 'b:1105',
      mark: 'wrong',
    }));

    const summary = getDictationSummary(state);
    expect(summary).toEqual({
      total: 3,
      correctCount: 1,
      wrongCount: 1,
      unmarkedCount: 1,
      wrongWordIds: ['b:5671'],
    });

    const finished = reduceDictationSession(state, { type: 'FINISH', nowMs: 5000 });
    expect(finished.state.phase).toBe('completed');
    expect(finished.effects).toEqual([{ type: 'boost_wrong_words', wordIds: ['b:5671'] }]);
  });
});
