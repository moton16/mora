import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../domain/hash.ts';
import type { GlobalWordId } from '../domain/wordId.ts';
import { createMoraFsrs6Engine, MORA_FSRS6_DEFAULT_WEIGHTS } from '../fsrs/engine.ts';
import { CARD_STATE, DAY_MS, REVIEW_RATING } from '../fsrs/types.ts';
import {
  buildRevertedMap,
  clampEventTimeForFsrs,
  compareHlc,
  computeRateLimitCooldownUntil,
  DEFAULT_MORA_USER_SETTINGS,
  evaluateSyncRateBudget,
  formatHlc,
  generateUuidV7,
  HlcClock,
  isValidHlc,
  MoraUserSettingsPatchSchema,
  parseHlc,
  reduceAgentArticles,
  reduceCardState,
  reduceUserNotes,
  reduceUserSettings,
  resolveActiveFsrsWeights,
  resolveTypedUserSettings,
  ScheduleQuotaChangedPayloadSchema,
  SettingsPatchedPayloadSchema,
  SYNC_LIMITS,
  type SyncEventEnvelope,
  SyncEventEnvelopeSchema,
} from './index.ts';

const T0 = 1_798_400_000_000;

function makeEvent<T>(
  partial: Partial<SyncEventEnvelope<T>> &
    Pick<
      SyncEventEnvelope<T>,
      | 'event_id'
      | 'device_id'
      | 'seq'
      | 'type'
      | 'entity_type'
      | 'entity_id'
      | 'hlc'
      | 'event_time'
      | 'origin'
      | 'payload'
    >,
): SyncEventEnvelope<T> {
  return {
    v: 1,
    ...partial,
  };
}

describe('HLC clock, UUIDv7, envelope validation & rate-budget guardrails', () => {
  it('ticks monotonically, tolerates 5-minute clock drift, and handles 16-bit counter overflow', () => {
    const mob = new HlcClock('mob-a1b2c3d4');
    const tab = new HlcClock('tab-e5f6a7b8');

    const h1 = mob.tick(T0);
    const h2 = mob.tick(T0); // same ms -> counter increments
    expect(isValidHlc(h1)).toBe(true);
    expect(compareHlc(h1, h2)).toBeLessThan(0);
    expect(parseHlc(h2).counter).toBe(1);

    // Tablet clock is 5 minutes behind mobile, yet receiving mobile's HLC advances causally
    const h3 = tab.receive(h2, T0 - 5 * 60_000);
    expect(compareHlc(h2, h3)).toBeLessThan(0);
    expect(parseHlc(h3).ts).toBe(T0);
    expect(parseHlc(h3).counter).toBe(2);

    // Counter 0xffff overflow rolls into ts + 1, counter = 0
    const nearMax = new HlcClock('win-11223344', {
      ts: T0,
      counter: 0xffff,
      deviceId: 'win-11223344',
    });
    const overflowed = parseHlc(nearMax.tick(T0));
    expect(overflowed.ts).toBe(T0 + 1);
    expect(overflowed.counter).toBe(0);

    // Extreme clock drift clamping (1970 or 2099)
    expect(clampEventTimeForFsrs(T0 + 10_000, T0)).toBe(T0 + 10_000);
    expect(clampEventTimeForFsrs(1_000, T0)).toBe(1_700_000_000_000);
    expect(clampEventTimeForFsrs(4_000_000_000_000, T0)).toBe(T0 + 3_600_000);

    // UUIDv7 format check
    const u1 = generateUuidV7(T0);
    const u2 = generateUuidV7(T0 + 100);
    expect(u1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(u1 < u2).toBe(true);
  });

  it('validates event envelopes via Zod and enforces Nutstore 30-min rate budget & 35-min circuit breaker', () => {
    const valid = makeEvent({
      event_id: generateUuidV7(T0),
      device_id: 'mob-a1b2c3d4',
      seq: 1,
      type: 'review.logged',
      entity_type: 'card',
      entity_id: 'b:1042',
      hlc: formatHlc({ ts: T0, counter: 0, deviceId: 'mob-a1b2c3d4' }),
      event_time: T0,
      origin: 'user',
      payload: { rating: 3, used_hint: 0, mode: 'review', elapsed_ms: 1500, fuzz_offset_days: 0 },
    });
    expect(SyncEventEnvelopeSchema.safeParse(valid).success).toBe(true);
    expect(SyncEventEnvelopeSchema.safeParse({ ...valid, hlc: 'bad-hlc' }).success).toBe(false);

    // 120 req in 30m trips soft fuse
    const bursts = Array.from({ length: 120 }, (_, i) => T0 - i * 1000);
    const assessment = evaluateSyncRateBudget({
      reqTimestampsMs: bursts,
      circuitState: 'closed',
      cooldownUntil: null,
      nowMs: T0,
    });
    expect(assessment.softFuseTripped).toBe(true);
    expect(assessment.canSendAutoSync).toBe(false);

    // 429/503 without Retry-After cools down for 35m, then transitions to half_open
    const cooldown = computeRateLimitCooldownUntil(T0);
    expect(cooldown - T0).toBe(SYNC_LIMITS.CIRCUIT_COOLDOWN_MS);

    const stillOpen = evaluateSyncRateBudget({
      reqTimestampsMs: [],
      circuitState: 'open',
      cooldownUntil: cooldown,
      nowMs: T0 + 10 * 60_000,
    });
    expect(stillOpen.circuitState).toBe('open');
    expect(stillOpen.canSendAutoSync).toBe(false);

    const halfOpen = evaluateSyncRateBudget({
      reqTimestampsMs: [],
      circuitState: 'open',
      cooldownUntil: cooldown,
      nowMs: cooldown + 1,
    });
    expect(halfOpen.circuitState).toBe('half_open');
    expect(halfOpen.canSendAutoSync).toBe(true);
  });
});

describe('Event-Sourced Sync Reducer: Strong Eventual Consistency & Partial Revert', () => {
  it('converges bit-identically across all arrival permutations & duplicate deliveries (7-day offline dual-device review)', () => {
    const engine = createMoraFsrs6Engine();
    const wordId: GlobalWordId = 'b:1042';

    const events: SyncEventEnvelope[] = [
      makeEvent({
        event_id: '0194-ev-1',
        device_id: 'mob-a1b2c3d4',
        seq: 1,
        type: 'review.logged',
        entity_type: 'card',
        entity_id: wordId,
        hlc: formatHlc({ ts: T0, counter: 0, deviceId: 'mob-a1b2c3d4' }),
        event_time: T0,
        origin: 'user',
        payload: { rating: REVIEW_RATING.Good, used_hint: 0, mode: 'learn', fuzz_offset_days: 0 },
      }),
      makeEvent({
        event_id: '0194-ev-2',
        device_id: 'tab-e5f6a7b8',
        seq: 1,
        type: 'review.logged',
        entity_type: 'card',
        entity_id: wordId,
        // Tablet syncs late (higher HLC) but actually reviewed on Day 3
        hlc: formatHlc({ ts: T0 + 7 * DAY_MS, counter: 0, deviceId: 'tab-e5f6a7b8' }),
        event_time: T0 + 3 * DAY_MS,
        origin: 'user',
        payload: { rating: REVIEW_RATING.Good, used_hint: 1, mode: 'review', fuzz_offset_days: 1 },
      }),
      makeEvent({
        event_id: '0194-ev-3',
        device_id: 'mob-a1b2c3d4',
        seq: 2,
        type: 'review.logged',
        entity_type: 'card',
        entity_id: wordId,
        hlc: formatHlc({ ts: T0 + 6 * DAY_MS, counter: 0, deviceId: 'mob-a1b2c3d4' }),
        event_time: T0 + 6 * DAY_MS,
        origin: 'user',
        payload: { rating: REVIEW_RATING.Good, used_hint: 0, mode: 'review', fuzz_offset_days: -1 },
      }),
    ];

    const baseline = reduceCardState(wordId, events, buildRevertedMap(events), engine);

    // Reverse, rotated, and duplicated delivery orders MUST yield bit-identical state
    const [e0, e1, e2] = events;
    expect(e0 && e1 && e2).toBeTruthy();
    if (!e0 || !e1 || !e2) return;
    const permutations: SyncEventEnvelope[][] = [
      [...events].reverse(),
      [e1, e2, e0],
      [...events, ...events, e0],
    ];
    for (const perm of permutations) {
      const reduced = reduceCardState(wordId, perm, buildRevertedMap(perm), engine);
      expect(reduced).toEqual(baseline);
    }

    // Confirm defense-in-depth: ev-2 had used_hint=1 so it downgraded to Hard during replay
    const withoutHint = events.map((e) =>
      e.event_id === '0194-ev-2'
        ? { ...e, payload: { ...(e.payload as object), used_hint: 0 } }
        : e,
    );
    const reducedNoHint = reduceCardState(
      wordId,
      withoutHint,
      buildRevertedMap(withoutHint),
      engine,
    );
    expect(baseline.stability).not.toBe(reducedNoHint.stability);
  });

  it('handles B1/B2 Scenario #2: Agent Flatten -> Phone reviews word A & stars word B -> Revert protects A, reverts B and C regardless of arrival order', () => {
    const engine = createMoraFsrs6Engine();
    const wordA: GlobalWordId = 'b:101'; // reviewed offline on phone after flatten -> MUST keep user review
    const wordB: GlobalWordId = 'b:102'; // starred only on phone after flatten -> MUST revert flatten (star does not block!)
    const wordC: GlobalWordId = 'b:103'; // untouched -> MUST revert flatten

    const initReview = (wordId: GlobalWordId, id: string): SyncEventEnvelope =>
      makeEvent({
        event_id: id,
        device_id: 'mob-a1b2c3d4',
        seq: Number(id.slice(-1)),
        type: 'review.logged',
        entity_type: 'card',
        entity_id: wordId,
        hlc: formatHlc({ ts: T0, counter: Number(id.slice(-1)), deviceId: 'mob-a1b2c3d4' }),
        event_time: T0,
        origin: 'user',
        payload: { rating: REVIEW_RATING.Good, used_hint: 0, mode: 'learn', fuzz_offset_days: 0 },
      });

    const initA = initReview(wordA, 'ev-init-1');
    const initB = initReview(wordB, 'ev-init-2');
    const initC = initReview(wordC, 'ev-init-3');

    const origDue = reduceCardState(wordA, [initA], new Map(), engine).due_at;
    expect(origDue).not.toBeNull();
    if (origDue === null) return;
    const flattenedDue = origDue + 10 * DAY_MS;

    const flattenEv = makeEvent({
      event_id: 'ev-flatten-op1',
      device_id: 'agent-11223344',
      seq: 1,
      op_id: 'op-flatten-1',
      type: 'schedule.flattened',
      entity_type: 'schedule',
      entity_id: 'op-flatten-1',
      hlc: formatHlc({ ts: T0 + 1 * DAY_MS, counter: 0, deviceId: 'agent-11223344' }),
      event_time: T0 + 1 * DAY_MS,
      origin: 'agent',
      payload: {
        strategy: 'utility_aging_buckets',
        params: { cap: 60 },
        adjustments: [
          { word_id: wordA, prev_due_at: origDue, new_due_at: flattenedDue },
          { word_id: wordB, prev_due_at: origDue, new_due_at: flattenedDue },
          { word_id: wordC, prev_due_at: origDue, new_due_at: flattenedDue },
        ],
      },
    });

    // Phone offline reviews wordA and stars wordB AFTER flatten
    const phoneReviewA = makeEvent({
      event_id: 'ev-mob-review-a',
      device_id: 'mob-a1b2c3d4',
      seq: 4,
      type: 'review.logged',
      entity_type: 'card',
      entity_id: wordA,
      hlc: formatHlc({ ts: T0 + 2 * DAY_MS, counter: 0, deviceId: 'mob-a1b2c3d4' }),
      event_time: T0 + 2 * DAY_MS,
      origin: 'user',
      payload: { rating: REVIEW_RATING.Good, used_hint: 0, mode: 'review', fuzz_offset_days: 0 },
    });

    const phoneStarB = makeEvent({
      event_id: 'ev-mob-star-b',
      device_id: 'mob-a1b2c3d4',
      seq: 5,
      type: 'card.starred',
      entity_type: 'card',
      entity_id: wordB,
      hlc: formatHlc({ ts: T0 + 2 * DAY_MS, counter: 1, deviceId: 'mob-a1b2c3d4' }),
      event_time: T0 + 2 * DAY_MS,
      origin: 'user',
      payload: {},
    });

    // Desktop clicks One-Click Revert on op-flatten-1
    const revertEv = makeEvent({
      event_id: 'ev-win-revert-op1',
      device_id: 'win-11223344',
      seq: 1,
      type: 'op.reverted',
      entity_type: 'audit',
      entity_id: 'op-flatten-1',
      hlc: formatHlc({ ts: T0 + 3 * DAY_MS, counter: 0, deviceId: 'win-11223344' }),
      event_time: T0 + 3 * DAY_MS,
      origin: 'user',
      payload: {
        target_op_id: 'op-flatten-1',
        revert_mode: 'full',
        reverted_event_ids: ['ev-flatten-op1'],
        reverted_entity_ids: [],
        skip_if_user_modified: true,
        skipped_items: [],
        compensations: [],
      },
    });

    const allInOrder = [initA, initB, initC, flattenEv, phoneReviewA, phoneStarB, revertEv];
    const allScrambled = [revertEv, phoneStarB, flattenEv, phoneReviewA, initC, initA, initB];

    const revMap1 = buildRevertedMap(allInOrder);
    const revMap2 = buildRevertedMap(allScrambled);

    // Word A: user review preserved (reps === 2), converged identically in both orders
    const cardA1 = reduceCardState(wordA, allInOrder, revMap1, engine);
    const cardA2 = reduceCardState(wordA, allScrambled, revMap2, engine);
    expect(cardA1).toEqual(cardA2);
    expect(cardA1.reps).toBe(2);
    expect(cardA1.due_override_event_id).toBeNull();

    // Word B: starring did NOT block revert -> due_at restored to origDue AND is_starred === 1 preserved!
    const cardB1 = reduceCardState(wordB, allInOrder, revMap1, engine);
    const cardB2 = reduceCardState(wordB, allScrambled, revMap2, engine);
    expect(cardB1).toEqual(cardB2);
    expect(cardB1.due_at).toBe(origDue);
    expect(cardB1.is_starred).toBe(1);
    expect(cardB1.due_override_event_id).toBeNull();

    // Word C: untouched -> due_at restored to origDue cleanly
    const cardC1 = reduceCardState(wordC, allInOrder, revMap1, engine);
    const cardC2 = reduceCardState(wordC, allScrambled, revMap2, engine);
    expect(cardC1).toEqual(cardC2);
    expect(cardC1.due_at).toBe(origDue);
    expect(cardC1.due_override_event_id).toBeNull();
  });

  it('never cancels origin="user" review.logged even on force revert, supports card.imported/reset/boost, and derives is_leech + Active-Global-Weights', () => {
    const engine = createMoraFsrs6Engine();
    const w: GlobalWordId = 'b:500';

    const importedEv = makeEvent({
      event_id: 'ev-import-1',
      device_id: 'agent-11223344',
      seq: 1,
      type: 'card.imported',
      entity_type: 'card',
      entity_id: w,
      hlc: formatHlc({ ts: T0, counter: 0, deviceId: 'agent-11223344' }),
      event_time: T0,
      origin: 'agent',
      payload: {
        state: CARD_STATE.Review,
        stability: 1.8,
        difficulty: 7.5,
        reps: 10,
        lapses: 6,
        due_at: T0 + DAY_MS,
        last_review_at: T0 - DAY_MS,
        source: 'anki',
      },
    });

    const userRev = makeEvent({
      event_id: 'ev-user-rev-1',
      device_id: 'mob-a1b2c3d4',
      seq: 1,
      type: 'review.logged',
      entity_type: 'card',
      entity_id: w,
      hlc: formatHlc({ ts: T0 + DAY_MS, counter: 0, deviceId: 'mob-a1b2c3d4' }),
      event_time: T0 + DAY_MS,
      origin: 'user',
      payload: { rating: REVIEW_RATING.Again, used_hint: 0, mode: 'review', fuzz_offset_days: 0 },
    });

    // Malicious/force revert attempting to wipe user's review.logged -> MUST be ignored
    const forceRevertUserReview = makeEvent({
      event_id: 'ev-bad-rev',
      device_id: 'win-11223344',
      seq: 1,
      type: 'op.reverted',
      entity_type: 'audit',
      entity_id: 'op-x',
      hlc: formatHlc({ ts: T0 + 2 * DAY_MS, counter: 0, deviceId: 'win-11223344' }),
      event_time: T0 + 2 * DAY_MS,
      origin: 'user',
      payload: {
        target_op_id: 'op-x',
        revert_mode: 'full',
        reverted_event_ids: ['ev-user-rev-1'],
        reverted_entity_ids: [],
        skip_if_user_modified: false,
        skipped_items: [],
        compensations: [],
      },
    });

    const events = [importedEv, userRev, forceRevertUserReview];
    const reduced = reduceCardState(w, events, buildRevertedMap(events), engine);
    expect(reduced.reps).toBe(11);
    expect(reduced.lapses).toBe(7);
    expect(reduced.is_leech).toBe(1);

    // Star + Boost + Reset: reset clears FSRS progress & boost, preserves is_starred
    const starEv = makeEvent({
      event_id: 'ev-star',
      device_id: 'mob-a1b2c3d4',
      seq: 2,
      type: 'card.starred',
      entity_type: 'card',
      entity_id: w,
      hlc: formatHlc({ ts: T0 + 2 * DAY_MS, counter: 1, deviceId: 'mob-a1b2c3d4' }),
      event_time: T0 + 2 * DAY_MS,
      origin: 'user',
      payload: {},
    });
    const resetEv = makeEvent({
      event_id: 'ev-reset',
      device_id: 'mob-a1b2c3d4',
      seq: 3,
      type: 'card.reset',
      entity_type: 'card',
      entity_id: w,
      hlc: formatHlc({ ts: T0 + 3 * DAY_MS, counter: 0, deviceId: 'mob-a1b2c3d4' }),
      event_time: T0 + 3 * DAY_MS,
      origin: 'user',
      payload: { reason: 'restart word' },
    });
    const afterReset = reduceCardState(w, [importedEv, starEv, resetEv], new Map(), engine);
    expect(afterReset.state).toBe(CARD_STATE.New);
    expect(afterReset.reps).toBe(0);
    expect(afterReset.is_starred).toBe(1);
    expect(afterReset.is_leech).toBe(0);

    // Active-Global-Weights FSRS-6 update + revert rollback
    const customWeights = [...MORA_FSRS6_DEFAULT_WEIGHTS];
    customWeights[0] = 0.35;
    const paramsEv = makeEvent({
      event_id: 'ev-fsrs-fit-1',
      device_id: 'agent-11223344',
      seq: 2,
      type: 'fsrs_params.updated',
      entity_type: 'fsrs_params',
      entity_id: 'global',
      hlc: formatHlc({ ts: T0 + 4 * DAY_MS, counter: 0, deviceId: 'agent-11223344' }),
      event_time: T0 + 4 * DAY_MS,
      origin: 'agent',
      payload: {
        weights: customWeights,
        version: 'fsrs-6',
        sample_size: 620,
        metrics: { logloss: 0.39, rmse: 0.04 },
      },
    });
    const activeFit = resolveActiveFsrsWeights([paramsEv], new Map());
    expect(activeFit.sourceEventId).toBe('ev-fsrs-fit-1');
    expect(activeFit.weights[0]).toBe(0.35);

    const revertFit = makeEvent({
      event_id: 'ev-revert-fit',
      device_id: 'win-11223344',
      seq: 2,
      type: 'op.reverted',
      entity_type: 'audit',
      entity_id: 'op-fit',
      hlc: formatHlc({ ts: T0 + 5 * DAY_MS, counter: 0, deviceId: 'win-11223344' }),
      event_time: T0 + 5 * DAY_MS,
      origin: 'user',
      payload: {
        target_op_id: 'op-fit',
        revert_mode: 'full',
        reverted_event_ids: ['ev-fsrs-fit-1'],
        reverted_entity_ids: [],
        skip_if_user_modified: true,
        skipped_items: [],
        compensations: [],
      },
    });
    const rolledBack = resolveActiveFsrsWeights(
      [paramsEv, revertFit],
      buildRevertedMap([paramsEv, revertFit]),
    );
    expect(rolledBack.sourceEventId).toBeNull();
    expect(rolledBack.weights).toEqual(MORA_FSRS6_DEFAULT_WEIGHTS);
  });

  it('enforces user_notes isolation + concurrent conflict sibling preservation, field-level settings LWW, and independent article read_hlc', () => {
    const h0 = formatHlc({ ts: T0, counter: 0, deviceId: 'mob-a1b2c3d4' });
    const h1 = formatHlc({ ts: T0 + 10_000, counter: 0, deviceId: 'mob-a1b2c3d4' });
    const h2 = formatHlc({ ts: T0 + 20_000, counter: 0, deviceId: 'tab-e5f6a7b8' });
    const h3 = formatHlc({ ts: T0 + 30_000, counter: 0, deviceId: 'agent-11223344' });

    const noteEvents: SyncEventEnvelope[] = [
      makeEvent({
        event_id: 'ev-n0',
        device_id: 'mob-a1b2c3d4',
        seq: 1,
        type: 'note.upserted',
        entity_type: 'note',
        entity_id: 'note-1',
        hlc: h0,
        event_time: T0,
        origin: 'user',
        payload: {
          id: 'note-1',
          word_id: 'b:1042',
          content_md: 'v0 base',
          content_sha256: sha256Hex('v0 base'),
          origin: 'user',
          base_hlc: null,
          updated_at: T0,
          deleted_at: null,
        },
      }),
      // Phone offline edit from h0
      makeEvent({
        event_id: 'ev-n1-mob',
        device_id: 'mob-a1b2c3d4',
        seq: 2,
        type: 'note.upserted',
        entity_type: 'note',
        entity_id: 'note-1',
        hlc: h1,
        event_time: T0 + 10_000,
        origin: 'user',
        payload: {
          id: 'note-1',
          word_id: 'b:1042',
          content_md: 'phone detailed note',
          content_sha256: sha256Hex('phone detailed note'),
          origin: 'user',
          base_hlc: h0,
          updated_at: T0 + 10_000,
          deleted_at: null,
        },
      }),
      // Tablet offline concurrent edit also branching from h0 (higher HLC -> wins primary; phone preserved as conflict sibling!)
      makeEvent({
        event_id: 'ev-n2-tab',
        device_id: 'tab-e5f6a7b8',
        seq: 1,
        type: 'note.upserted',
        entity_type: 'note',
        entity_id: 'note-1',
        hlc: h2,
        event_time: T0 + 20_000,
        origin: 'user',
        payload: {
          id: 'note-1',
          word_id: 'b:1042',
          content_md: 'tablet detailed note',
          content_sha256: sha256Hex('tablet detailed note'),
          origin: 'user',
          base_hlc: h0,
          updated_at: T0 + 20_000,
          deleted_at: null,
        },
      }),
      // Agent attempting to overwrite user's note-1 -> MUST be rejected!
      makeEvent({
        event_id: 'ev-n3-agent',
        device_id: 'agent-11223344',
        seq: 1,
        type: 'note.upserted',
        entity_type: 'note',
        entity_id: 'note-1',
        hlc: h3,
        event_time: T0 + 30_000,
        origin: 'agent',
        payload: {
          id: 'note-1',
          word_id: 'b:1042',
          content_md: 'agent hijack',
          content_sha256: sha256Hex('agent hijack'),
          origin: 'agent',
          base_hlc: h2,
          updated_at: T0 + 30_000,
          deleted_at: null,
        },
      }),
    ];

    const notesA = reduceUserNotes(noteEvents, new Map());
    const notesB = reduceUserNotes([...noteEvents].reverse(), new Map());
    expect(notesA).toEqual(notesB);

    expect(notesA.get('note-1')?.content_md).toBe('tablet detailed note');
    const expectedConflictId = `note-1__c_${sha256Hex('ev-n1-mob').slice(0, 8)}`;
    expect(notesA.get(expectedConflictId)?.content_md).toBe('phone detailed note');
    expect(notesA.get(expectedConflictId)?.conflict_of_id).toBe('note-1');

    // Field-level LWW settings: phone changes theme, PC changes cap -> both survive
    const settingsEvents: SyncEventEnvelope[] = [
      makeEvent({
        event_id: 'ev-set-1',
        device_id: 'mob-a1b2c3d4',
        seq: 3,
        type: 'settings.patched',
        entity_type: 'settings',
        entity_id: 'global',
        hlc: h1,
        event_time: T0 + 10_000,
        origin: 'user',
        payload: { patch: { theme_id: { value: 'dark-focus', hlc: h1 } } },
      }),
      makeEvent({
        event_id: 'ev-set-2',
        device_id: 'win-11223344',
        seq: 1,
        type: 'schedule.quota_changed',
        entity_type: 'settings',
        entity_id: 'global',
        hlc: h2,
        event_time: T0 + 20_000,
        origin: 'user',
        payload: { daily_review_cap: 100 },
      }),
    ];
    const settings = reduceUserSettings(settingsEvents, new Map());
    expect(settings.get('theme_id')?.value).toBe('dark-focus');
    expect(settings.get('daily_review_cap')?.value).toBe(100);

    // Article independent read_hlc survives content sync & does not block reverting article.upserted
    const articleEvents: SyncEventEnvelope[] = [
      makeEvent({
        event_id: 'ev-art-1',
        device_id: 'agent-11223344',
        seq: 2,
        type: 'article.upserted',
        entity_type: 'article',
        entity_id: 'art-1',
        hlc: h0,
        event_time: T0,
        origin: 'agent',
        payload: {
          id: 'art-1',
          title: 'Story v1',
          article_type: 'story',
          content_md: 'Hello [deposit](mora://w/b:1042)',
          target_word_ids_json: '["b:1042"]',
          is_read: 0,
          origin: 'agent',
          created_at: T0,
          updated_at: T0,
          deleted_at: null,
        },
      }),
      makeEvent({
        event_id: 'ev-art-read',
        device_id: 'mob-a1b2c3d4',
        seq: 4,
        type: 'article.read_changed',
        entity_type: 'article',
        entity_id: 'art-1',
        hlc: h2,
        event_time: T0 + 20_000,
        origin: 'user',
        payload: { id: 'art-1', is_read: 1 },
      }),
    ];
    const arts = reduceAgentArticles(articleEvents, new Map());
    expect(arts.get('art-1')?.is_read).toBe(1);
    expect(arts.get('art-1')?.read_hlc).toBe(h2);

    // Reverting ev-art-1 is NOT blocked by article.read_changed
    const revertArt = makeEvent({
      event_id: 'ev-art-revert',
      device_id: 'win-11223344',
      seq: 3,
      type: 'op.reverted',
      entity_type: 'audit',
      entity_id: 'op-art-1',
      hlc: h3,
      event_time: T0 + 30_000,
      origin: 'user',
      payload: {
        target_op_id: 'op-art-1',
        revert_mode: 'full',
        reverted_event_ids: ['ev-art-1'],
        reverted_entity_ids: [],
        skip_if_user_modified: true,
        skipped_items: [],
        compensations: [],
      },
    });
    const artsAfterRevert = reduceAgentArticles(
      [...articleEvents, revertArt],
      buildRevertedMap([...articleEvents, revertArt]),
    );
    expect(artsAfterRevert.has('art-1')).toBe(false);
  });

  it('validates extended settings.patched & schedule.quota_changed schemas with legacy snake_case compatibility', () => {
    const hOld = formatHlc({ ts: T0, counter: 0, deviceId: 'mob-a1b2c3d4' });
    const hNew = formatHlc({ ts: T0 + 5_000, counter: 0, deviceId: 'win-11223344' });

    expect(
      SettingsPatchedPayloadSchema.safeParse({
        patch: {
          themeId: { value: 'songyan', hlc: hNew },
          dailyNewGoal: { value: 35, hlc: hNew },
          freeStudyMode: { value: true, hlc: hNew },
          wordOrder: { value: 'freq', hlc: hNew },
          onboardingCompleted: { value: true, hlc: hNew },
        },
      }).success,
    ).toBe(true);

    expect(
      ScheduleQuotaChangedPayloadSchema.safeParse({
        daily_new_goal: 20,
        daily_review_cap: 100,
        freeStudyMode: true,
        wordOrder: 'random',
      }).success,
    ).toBe(true);

    expect(MoraUserSettingsPatchSchema.safeParse({ dailyNewGoal: 200 }).success).toBe(false);
    expect(MoraUserSettingsPatchSchema.safeParse({ glassAlpha: 0.65 }).success).toBe(true);

    const events: SyncEventEnvelope[] = [
      makeEvent({
        event_id: 'ev-s-legacy',
        device_id: 'mob-a1b2c3d4',
        seq: 1,
        type: 'settings.patched',
        entity_type: 'settings',
        entity_id: 'global',
        hlc: hOld,
        event_time: T0,
        origin: 'user',
        payload: {
          patch: {
            theme_id: { value: 'morn', hlc: hOld },
            daily_review_cap: { value: 120, hlc: hOld },
          },
        },
      }),
      makeEvent({
        event_id: 'ev-s-new',
        device_id: 'win-11223344',
        seq: 1,
        type: 'settings.patched',
        entity_type: 'settings',
        entity_id: 'global',
        hlc: hNew,
        event_time: T0 + 5_000,
        origin: 'user',
        payload: {
          patch: {
            themeId: { value: 'songyan', hlc: hNew },
            wallpaperId: { value: 'mist', hlc: hNew },
            glassAlpha: { value: 0.68, hlc: hNew },
            fontFamily: { value: 'serif', hlc: hNew },
            wordSizeScale: { value: 1.15, hlc: hNew },
            groupSize: { value: 15, hlc: hNew },
            memoryPace: { value: 'sprint', hlc: hNew },
            accentMode: { value: 'uk', hlc: hNew },
            showSyllablesOnReveal: { value: false, hlc: hNew },
            autoPlayAudio: { value: false, hlc: hNew },
            activeBookId: { value: 'ky', hlc: hNew },
            dailyNewGoal: { value: 35, hlc: hNew },
            freeStudyMode: { value: true, hlc: hNew },
            wordOrder: { value: 'freq', hlc: hNew },
            onboardingCompleted: { value: true, hlc: hNew },
          },
        },
      }),
    ];

    const rawMap = reduceUserSettings(events, new Map());
    const typed = resolveTypedUserSettings(rawMap);
    expect(typed).toEqual({
      ...DEFAULT_MORA_USER_SETTINGS,
      themeId: 'songyan',
      wallpaperId: 'mist',
      glassAlpha: 0.68,
      fontFamily: 'serif',
      wordSizeScale: 1.15,
      groupSize: 15,
      memoryPace: 'sprint',
      accentMode: 'uk',
      showSyllablesOnReveal: false,
      autoPlayAudio: false,
      activeBookId: 'ky',
      dailyNewGoal: 35,
      dailyReviewCap: 120,
      freeStudyMode: true,
      wordOrder: 'freq',
      onboardingCompleted: true,
    });
  });
});
