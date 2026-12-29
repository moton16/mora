import { describe, expect, it } from 'vitest';
import { makeBuiltinWordId } from '../domain/wordId.ts';
import { REVIEW_RATING } from '../fsrs/types.ts';
import {
  areOrthographicSiblings,
  createLearnSession,
  createReviewSession,
  damerauLevenshtein,
  getCurrentLearnWord,
  getCurrentReviewEntry,
  isReviewSpoilerAllowed,
  type LearnWordInput,
  reduceLearnSession,
  reduceReviewSession,
  type SpreadCandidate,
  selectSpreadNewWords,
} from './index.ts';

function makeLearnWord(id: number): LearnWordInput {
  return {
    wordId: makeBuiltinWordId(id),
    choices: [
      { id: `${id}-a`, label: '正确释义', isCorrect: true },
      { id: `${id}-b`, label: '干扰项 1', isCorrect: false },
      { id: `${id}-c`, label: '干扰项 2', isCorrect: false },
      { id: `${id}-d`, label: '干扰项 3', isCorrect: false },
    ],
  };
}

describe('Learn 3-stage progressive state machine', () => {
  it('graduates a clean word through Stage 1 -> 2 -> 3 with exactly ONE Good FSRS write', () => {
    let state = createLearnSession([makeLearnWord(1), makeLearnWord(2)], {
      seed: 101,
      advanceSpacing: 1,
    });
    const allEffects = [];

    // Helper to finish current word cleanly
    while (state.status === 'active') {
      const cur = getCurrentLearnWord(state);
      expect(cur).not.toBeNull();
      if (!cur) break;

      if (cur.stage === 1) {
        const correct = cur.shuffledChoices.find((c) => c.isCorrect);
        expect(correct).toBeDefined();
        const r1 = reduceLearnSession(state, {
          type: 'SELECT_CHOICE',
          choiceId: correct?.id ?? '',
        });
        expect(r1.effects).toHaveLength(0);
        const r2 = reduceLearnSession(r1.state, { type: 'NEXT' });
        state = r2.state;
        allEffects.push(...r2.effects);
      } else {
        const r1 = reduceLearnSession(state, { type: 'MARK_KNOWN' });
        expect(r1.effects).toHaveLength(0);
        const r2 = reduceLearnSession(r1.state, { type: 'NEXT' });
        state = r2.state;
        allEffects.push(...r2.effects);
      }
    }

    expect(state.status).toBe('summary');
    expect(state.graduatedCount).toBe(2);

    const fsrsWrites = allEffects.filter((e) => e.type === 'fsrs_graduate');
    expect(fsrsWrites).toHaveLength(2);
    for (const w of fsrsWrites) {
      expect(w.rating).toBe(REVIEW_RATING.Good);
      expect(w.usedHint).toBe(0);
      expect(w.mode).toBe('learn');
    }
    expect(allEffects.some((e) => e.type === 'session_completed')).toBe(true);
  });

  it('reshuffles Stage-1 choices on failure, requeues 2 words later, resets Stage 2/3 oops to Stage 1, and emits zero FSRS writes during retries', () => {
    let state = createLearnSession(
      [makeLearnWord(1), makeLearnWord(2), makeLearnWord(3), makeLearnWord(4)],
      { seed: 7, requeueOffset: 2, advanceSpacing: 1 },
    );

    const w1 = getCurrentLearnWord(state);
    expect(w1?.wordId).toBe('b:1');
    const prevCorrectIdx = w1?.shuffledChoices.findIndex((c) => c.isCorrect) ?? -1;
    const wrongChoice = w1?.shuffledChoices.find((c) => !c.isCorrect);

    // Stage 1 wrong choice -> revealed -> NEXT requeues b:1 after 2 other words & moves correct slot
    let res = reduceLearnSession(state, {
      type: 'SELECT_CHOICE',
      choiceId: wrongChoice?.id ?? '',
    });
    expect(res.effects).toHaveLength(0);
    res = reduceLearnSession(res.state, { type: 'NEXT' });
    state = res.state;
    expect(res.effects).toHaveLength(0);

    // Queue should now be [b:2, b:3, b:1, b:4]
    expect(state.queue).toEqual(['b:2', 'b:3', 'b:1', 'b:4']);
    const requeuedW1 = state.items['b:1'];
    expect(requeuedW1?.stage).toBe(1);
    expect(requeuedW1?.mistakes).toBe(1);
    const newCorrectIdx = requeuedW1?.shuffledChoices.findIndex((c) => c.isCorrect) ?? -1;
    expect(newCorrectIdx).not.toBe(prevCorrectIdx);

    // Also test Stage 2 OOPS_FORGOT ("记错了") resets cleanly back to Stage 1
    let single = createLearnSession([makeLearnWord(99)], { seed: 42 });
    const c99 = getCurrentLearnWord(single)?.shuffledChoices.find((c) => c.isCorrect);
    single = reduceLearnSession(single, { type: 'SELECT_CHOICE', choiceId: c99?.id ?? '' }).state;
    single = reduceLearnSession(single, { type: 'NEXT' }).state;
    expect(getCurrentLearnWord(single)?.stage).toBe(2);

    // User shows Chinese hint, clicks Know, then clicks "记错了" -> resets to Stage 1!
    single = reduceLearnSession(single, { type: 'SHOW_ZH_HINT' }).state;
    single = reduceLearnSession(single, { type: 'MARK_KNOWN' }).state;
    const oopsRes = reduceLearnSession(single, { type: 'OOPS_FORGOT' });
    expect(oopsRes.effects).toHaveLength(0);
    expect(getCurrentLearnWord(oopsRes.state)?.stage).toBe(1);
    expect(getCurrentLearnWord(oopsRes.state)?.mistakes).toBe(1);

    // Mark mastered & undo mastered
    const mRes = reduceLearnSession(oopsRes.state, { type: 'MARK_MASTERED' });
    expect(mRes.state.status).toBe('summary');
    expect(mRes.effects.some((e) => e.type === 'card_mastered')).toBe(true);

    const uRes = reduceLearnSession(mRes.state, { type: 'UNDO_MASTERED' });
    expect(uRes.state.status).toBe('active');
    expect(getCurrentLearnWord(uRes.state)?.wordId).toBe('b:99');
    expect(uRes.effects).toEqual([{ type: 'card_unmastered', wordId: 'b:99' }]);
  });

  it('supports configurable audio-choice prompt mode in Stage 1', () => {
    const audioSession = createLearnSession([makeLearnWord(10)], {
      audioChoiceProbability: 1,
    });
    expect(audioSession.currentPromptMode).toBe('audio_choice');
  });
});

describe('Review bare-word + example-hint downgrade state machine', () => {
  it('blocks spoilers on front, downgrades Good/Easy to Hard after example hint, and supports OOPS_FORGOT without double FSRS writes', () => {
    let state = createReviewSession(['b:10', 'b:20', 'b:30'], {
      nowMs: 1000,
      requeueAgainInSession: true,
      requeueOffset: 2,
    });

    // Card 1 (b:10): request example hint -> still front (zero spoilers), then click Good(3) -> downgraded to Hard(2)
    expect(isReviewSpoilerAllowed(state)).toBe(false);
    state = reduceReviewSession(state, { type: 'REQUEST_EXAMPLE_HINT' }).state;
    expect(state.usedExampleHint).toBe(true);
    expect(isReviewSpoilerAllowed(state)).toBe(false);

    let res = reduceReviewSession(state, { type: 'RATE', rating: REVIEW_RATING.Good, nowMs: 4200 });
    state = res.state;
    // Delayed commit: revealed, but ZERO effects emitted yet
    expect(isReviewSpoilerAllowed(state)).toBe(true);
    expect(res.effects).toHaveLength(0);
    expect(state.pendingCommit?.effectiveRating).toBe(REVIEW_RATING.Hard);
    expect(state.pendingCommit?.downgradedByHint).toBe(true);

    res = reduceReviewSession(state, { type: 'CONFIRM_NEXT', nowMs: 5000 });
    state = res.state;
    expect(res.effects).toEqual([
      {
        type: 'fsrs_review',
        wordId: 'b:10',
        rating: REVIEW_RATING.Hard,
        requestedRating: REVIEW_RATING.Good,
        downgradedByHint: true,
        usedHint: 1,
        mode: 'review',
        elapsedMs: 3200,
      },
    ]);

    // Card 2 (b:20): bare-word Good(3), then user regrets via OOPS_FORGOT ("记错了") -> commits Again(1) & requeues practice
    expect(getCurrentReviewEntry(state)?.wordId).toBe('b:20');
    state = reduceReviewSession(state, {
      type: 'RATE',
      rating: REVIEW_RATING.Good,
      nowMs: 6500,
    }).state;
    res = reduceReviewSession(state, { type: 'OOPS_FORGOT', nowMs: 7000 });
    state = res.state;
    expect(res.effects).toEqual([
      {
        type: 'fsrs_review',
        wordId: 'b:20',
        rating: REVIEW_RATING.Again,
        requestedRating: REVIEW_RATING.Again,
        downgradedByHint: false,
        usedHint: 0,
        mode: 'review',
        elapsedMs: 1500,
      },
    ]);

    // Card 3 (b:30): clean bare Good(3)
    state = reduceReviewSession(state, {
      type: 'RATE',
      rating: REVIEW_RATING.Good,
      nowMs: 8500,
    }).state;
    res = reduceReviewSession(state, { type: 'CONFIRM_NEXT', nowMs: 9000 });
    state = res.state;
    expect(res.effects[0]).toMatchObject({
      type: 'fsrs_review',
      wordId: 'b:30',
      rating: REVIEW_RATING.Good,
      usedHint: 0,
      downgradedByHint: false,
    });

    // Requeued b:20 comes back for display-only reinforcement — confirming it MUST emit ZERO second fsrs_review
    expect(getCurrentReviewEntry(state)).toEqual({ wordId: 'b:20', isRequeuePractice: true });
    state = reduceReviewSession(state, {
      type: 'RATE',
      rating: REVIEW_RATING.Good,
      nowMs: 10000,
    }).state;
    res = reduceReviewSession(state, { type: 'CONFIRM_NEXT', nowMs: 10500 });
    expect(res.state.status).toBe('completed');
    expect(res.effects.filter((e) => e.type === 'fsrs_review')).toHaveLength(0);
    expect(res.effects.some((e) => e.type === 'session_completed')).toBe(true);
  });
});

describe('Sibling Spreading (dual-key root/family + orthographic distance)', () => {
  it('detects orthographic transpositions and confusable pairs accurately', () => {
    expect(damerauLevenshtein('quiet', 'quite')).toBe(1);
    expect(areOrthographicSiblings('adapt', 'adopt')).toBe(true);
    expect(areOrthographicSiblings('affect', 'effect')).toBe(true);
    expect(areOrthographicSiblings('complement', 'compliment')).toBe(true);
    expect(areOrthographicSiblings('desert', 'dessert')).toBe(true);
    expect(areOrthographicSiblings('deposit', 'umbrella')).toBe(false);
  });

  it('prevents same-root, same-family, and orthographically confusable siblings in one batch and across recentWords', () => {
    const candidates: SpreadCandidate[] = [
      { wordId: 'b:1', word: 'compose', etymSpreadKey: 'pos', familyRootId: 'fam-compose' },
      { wordId: 'b:2', word: 'expose', etymSpreadKey: 'pos', familyRootId: 'fam-expose' },
      { wordId: 'b:3', word: 'impose', etymSpreadKey: 'pos', familyRootId: 'fam-impose' },
      { wordId: 'b:4', word: 'deposit', etymSpreadKey: 'pos', familyRootId: 'fam-deposit' },
      { wordId: 'b:5', word: 'deposition', etymSpreadKey: 'pos', familyRootId: 'fam-deposit' },
      { wordId: 'b:6', word: 'adapt', etymSpreadKey: 'apt', familyRootId: 'fam-adapt' },
      { wordId: 'b:7', word: 'adopt', etymSpreadKey: 'opt', familyRootId: 'fam-adopt' },
      { wordId: 'b:8', word: 'spectrum', etymSpreadKey: 'spec', familyRootId: 'fam-spec' },
      { wordId: 'b:9', word: 'chronicle', etymSpreadKey: 'chron', familyRootId: 'fam-chron' },
    ];

    const result = selectSpreadNewWords(candidates, 4, {
      recentWords: [
        { wordId: 'b:99', word: 'prospect', etymSpreadKey: 'spec', familyRootId: 'fam-spec' },
      ],
      allowFallbackIfShort: false,
    });

    // Only 1 from `pos` (compose), 1 from `adapt`/`adopt` (adapt), skip `spectrum` (blocked by recent `spec`), pick `chronicle`
    expect(result.selected.map((c) => c.word)).toEqual(['compose', 'adapt', 'chronicle']);
    expect(result.conflictsAvoided.etymRoot).toBeGreaterThanOrEqual(3);
    expect(result.conflictsAvoided.orthographic).toBe(1);
    expect(result.conflictsAvoided.familyRoot).toBeGreaterThanOrEqual(1);

    // With graceful fallback enabled, fills remaining slot by relaxing orthographic conflict first (adopt)
    const withFallback = selectSpreadNewWords(candidates, 4, {
      recentWords: [
        { wordId: 'b:99', word: 'prospect', etymSpreadKey: 'spec', familyRootId: 'fam-spec' },
      ],
      allowFallbackIfShort: true,
    });
    expect(withFallback.selected).toHaveLength(4);
    expect(withFallback.relaxedCount).toBe(1);
    expect(withFallback.selected[3]?.word).toBe('adopt');
  });
});
