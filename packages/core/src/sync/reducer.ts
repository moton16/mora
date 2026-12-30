import { sha256Hex } from '../domain/hash.ts';
import type { GlobalWordId } from '../domain/wordId.ts';
import {
  createNewFsrsCard,
  isCardLeech,
  MORA_FSRS6_DEFAULT_WEIGHTS,
  type MoraFsrs6Engine,
  validateFsrs6Weights,
} from '../fsrs/engine.ts';
import { CARD_STATE, FSRS_MODEL_VERSION, type MoraFsrsCard } from '../fsrs/types.ts';
import {
  type ArticleDeletedPayload,
  type ArticleReadChangedPayload,
  type ArticleUpsertedPayload,
  type CardBoostedPayload,
  type CardImportedPayload,
  CONFLICTING_USER_TYPES,
  type CustomWordDeletedPayload,
  type CustomWordUpsertedPayload,
  compareCardEvents,
  compareEventsByHlc,
  DEFAULT_MORA_USER_SETTINGS,
  type FsrsParamsUpdatedPayload,
  type MoraUserSettings,
  MoraUserSettingsPatchSchema,
  type NoteDeletedPayload,
  type NoteUpsertedPayload,
  type OpRevertedPayload,
  type OverlayDeletedPayload,
  type OverlayKind,
  type OverlayUpsertedPayload,
  type ReviewLoggedPayload,
  type ScheduleAdjustPayload,
  type ScheduleQuotaChangedPayload,
  type SettingsPatchedPayload,
  type SyncEventEnvelope,
  type ThemeDeletedPayload,
  type ThemeUpsertedPayload,
  type WordbookDeletedPayload,
  type WordbookItemAddedPayload,
  type WordbookItemRemovedPayload,
  type WordbookUpsertedPayload,
} from './events.ts';
import { clampEventTimeForFsrs, compareHlc, parseHlc } from './hlc.ts';

export interface RevertedEntry {
  eventId: string;
  revertEventIds: string[];
  /** `null` means every entity touched by `eventId` is eligible for revert; otherwise scoped set. */
  entityFilter: Set<string> | null;
  skipIfUserModified: boolean;
}

export type RevertedMap = Map<string, RevertedEntry>;

/**
 * Pure, arrival-order-independent builder of the global reverted-event index.
 * Merges live `op.reverted` events with any persisted snapshot `reverted_event_ids`
 * to permanently eliminate ghost resurrection after compaction.
 */
export function buildRevertedMap(
  allEvents: readonly SyncEventEnvelope[],
  persistedReverted?: ReadonlyMap<string, Omit<RevertedEntry, 'eventId'>>,
): RevertedMap {
  const map: RevertedMap = new Map();

  if (persistedReverted) {
    for (const [eventId, entry] of persistedReverted) {
      map.set(eventId, {
        eventId,
        revertEventIds: [...entry.revertEventIds],
        entityFilter: entry.entityFilter ? new Set(entry.entityFilter) : null,
        skipIfUserModified: entry.skipIfUserModified,
      });
    }
  }

  for (const ev of allEvents) {
    if (ev.type !== 'op.reverted') continue;
    const p = ev.payload as OpRevertedPayload;
    if (!p || !Array.isArray(p.reverted_event_ids)) continue;

    const isFullWildcard =
      p.revert_mode === 'full' &&
      (!Array.isArray(p.reverted_entity_ids) || p.reverted_entity_ids.length === 0);
    const entities = isFullWildcard ? null : new Set(p.reverted_entity_ids ?? []);
    const skipFlag = p.skip_if_user_modified ?? true;

    for (const targetEventId of p.reverted_event_ids) {
      const existing = map.get(targetEventId);
      if (!existing) {
        map.set(targetEventId, {
          eventId: targetEventId,
          revertEventIds: [ev.event_id],
          entityFilter: entities ? new Set(entities) : null,
          skipIfUserModified: skipFlag,
        });
      } else {
        if (!existing.revertEventIds.includes(ev.event_id)) {
          existing.revertEventIds.push(ev.event_id);
        }
        if (existing.entityFilter === null || entities === null) {
          existing.entityFilter = null;
        } else {
          for (const eid of entities) {
            existing.entityFilter.add(eid);
          }
        }
        // Only disable user-modification protection if an explicit force revert requested it.
        existing.skipIfUserModified = existing.skipIfUserModified && skipFlag;
      }
    }
  }

  return map;
}

function eventTargetsWord(ev: SyncEventEnvelope, wordId: GlobalWordId): boolean {
  if (ev.entity_id === wordId) return true;
  if (ev.type === 'schedule.flattened' || ev.type === 'schedule.break_applied') {
    const p = ev.payload as ScheduleAdjustPayload;
    return Array.isArray(p?.adjustments) && p.adjustments.some((a) => a.word_id === wordId);
  }
  return false;
}

/**
 * Pure semantic-domain cancellation predicate (spec B1 §3.2 & B2 §4.4).
 *
 * Hard invariants:
 * 1. `review.logged` with `origin === 'user'` is NEVER cancelled by `op.reverted`.
 * 2. Multi-word `schedule.*` events match per `(event_id, wordId)`.
 * 3. Only newer active `origin === 'user'` events in the SAME semantic conflict domain
 *    block revert (e.g., `card.starred` never blocks reverting `schedule.flattened` or `card.mastered`).
 */
export function isEffectCancelled(
  ev: SyncEventEnvelope,
  wordId: GlobalWordId,
  orderedWordEvents: readonly SyncEventEnvelope[],
  revertedMap: RevertedMap,
): boolean {
  if (ev.type === 'review.logged' && ev.origin === 'user') {
    return false;
  }

  const rev = revertedMap.get(ev.event_id);
  if (!rev) return false;

  if (rev.entityFilter !== null && !rev.entityFilter.has(wordId)) {
    return false;
  }

  if (rev.skipIfUserModified) {
    const blockers = CONFLICTING_USER_TYPES[ev.type];
    if (blockers) {
      const hasSemanticConflict = orderedWordEvents.some(
        (u) =>
          u.origin === 'user' &&
          eventTargetsWord(u, wordId) &&
          blockers.has(u.type) &&
          compareCardEvents(u, ev) > 0 &&
          !isUserBlockerItselfReverted(u, wordId, revertedMap),
      );
      if (hasSemanticConflict) return false;
    }
  }

  return true;
}

function isUserBlockerItselfReverted(
  u: SyncEventEnvelope,
  entityId: string,
  revertedMap: RevertedMap,
): boolean {
  if (u.type === 'review.logged' && u.origin === 'user') return false;
  const rev = revertedMap.get(u.event_id);
  if (!rev) return false;
  return rev.entityFilter === null || rev.entityFilter.has(entityId);
}

/**
 * Resolves the active 21-dimensional FSRS-6 parameter vector under the
 * Active-Global-Weights model (spec B1 §3.3).
 */
export function resolveActiveFsrsWeights(
  allEvents: readonly SyncEventEnvelope[],
  revertedMap: RevertedMap,
): { weights: readonly number[]; sourceEventId: string | null } {
  const candidates = allEvents
    .filter((ev) => ev.type === 'fsrs_params.updated')
    .sort(compareEventsByHlc);

  // Deduplicate by event_id
  const seen = new Set<string>();
  const unique: SyncEventEnvelope[] = [];
  for (const ev of candidates) {
    if (seen.has(ev.event_id)) continue;
    seen.add(ev.event_id);
    unique.push(ev);
  }

  for (let i = unique.length - 1; i >= 0; i--) {
    const ev = unique[i];
    if (!ev) continue;
    const rev = revertedMap.get(ev.event_id);
    if (rev && (rev.entityFilter === null || rev.entityFilter.has(ev.entity_id))) {
      continue;
    }
    const p = ev.payload as FsrsParamsUpdatedPayload;
    if (!p || p.version !== FSRS_MODEL_VERSION || !Array.isArray(p.weights)) {
      continue;
    }
    try {
      const validated = validateFsrs6Weights(p.weights);
      return { weights: validated, sourceEventId: ev.event_id };
    } catch {
      // Ignore malformed historical parameter event and fall through to previous valid weights.
    }
  }

  return { weights: MORA_FSRS6_DEFAULT_WEIGHTS, sourceEventId: null };
}

export interface ReduceCardOptions {
  /** Optional compacted baseline card from snapshot (730-day history folding). */
  anchorCard?: MoraFsrsCard | null;
}

/**
 * Deterministic Event-Sourced Reducer for a single word's `fsrs_cards` materialized state.
 *
 * Guarantees Strong Eventual Consistency (bit-identical floats across devices regardless
 * of delivery order, duplicate delivery, partial revert arrival order, or clock skew).
 */
export function reduceCardState(
  wordId: GlobalWordId,
  rawEventsForWord: readonly SyncEventEnvelope[],
  revertedMap: RevertedMap,
  engine: MoraFsrs6Engine,
  options: ReduceCardOptions = {},
): MoraFsrsCard {
  // ACI G-Set deduplication by globally unique `event_id`
  const byId = new Map<string, SyncEventEnvelope>();
  for (const ev of rawEventsForWord) {
    if (!eventTargetsWord(ev, wordId)) continue;
    if (!byId.has(ev.event_id)) {
      byId.set(ev.event_id, ev);
    }
  }

  const ordered = Array.from(byId.values()).sort(compareCardEvents);

  let card: MoraFsrsCard = options.anchorCard
    ? { ...options.anchorCard, word_id: wordId }
    : createNewFsrsCard(wordId);

  let isMastered: 0 | 1 = card.is_mastered;
  let isStarred: 0 | 1 = card.is_starred;
  let boostUntil: number | null = card.boost_until;
  let dueOverrideEventId: string | null = card.due_override_event_id;
  let lastHlc = card.last_hlc;
  let lastEventId = card.last_event_id;

  for (const ev of ordered) {
    if (isEffectCancelled(ev, wordId, ordered, revertedMap)) continue;

    if (lastHlc === '' || compareHlc(ev.hlc, lastHlc) > 0) {
      lastHlc = ev.hlc;
    }
    lastEventId = ev.event_id;

    const hlcTs = parseHlc(ev.hlc).ts;
    const safeEventTime = clampEventTimeForFsrs(ev.event_time, hlcTs);

    switch (ev.type) {
      case 'review.logged': {
        const p = ev.payload as ReviewLoggedPayload;
        const outcome = engine.review(card, p.rating, safeEventTime, {
          usedHint: p.used_hint === 1,
          fuzzOffsetDays: p.fuzz_offset_days ?? 0,
        });
        card = outcome.card;
        dueOverrideEventId = null;
        break;
      }

      case 'card.imported': {
        const p = ev.payload as CardImportedPayload;
        card = {
          ...card,
          state: p.state,
          stability: p.stability,
          difficulty: p.difficulty,
          reps: p.reps,
          lapses: p.lapses,
          due_at: p.due_at,
          last_review_at: p.last_review_at,
        };
        dueOverrideEventId = null;
        break;
      }

      case 'card.mastered':
        isMastered = 1;
        break;

      case 'card.unmastered':
        isMastered = 0;
        break;

      case 'card.starred':
        isStarred = 1;
        break;

      case 'card.unstarred':
        isStarred = 0;
        break;

      case 'card.boosted': {
        const bu = (ev.payload as CardBoostedPayload).boost_until;
        if (typeof bu === 'number' && bu > safeEventTime) {
          boostUntil = boostUntil === null ? bu : Math.max(boostUntil, bu);
        }
        break;
      }

      case 'schedule.flattened':
      case 'schedule.break_applied': {
        const p = ev.payload as ScheduleAdjustPayload;
        const adj = p.adjustments?.find((a) => a.word_id === wordId);
        if (adj) {
          // Only overrides scheduling due_at — NEVER mutates S / D / reps / lapses / last_review_at.
          card = {
            ...card,
            due_at: adj.new_due_at,
          };
          dueOverrideEventId = ev.event_id;
        }
        break;
      }

      case 'card.reset': {
        // Resets FSRS progress and clears mastery/boost/override; preserves `is_starred`.
        card = {
          ...createNewFsrsCard(wordId),
          state: CARD_STATE.New,
        };
        isMastered = 0;
        boostUntil = null;
        dueOverrideEventId = null;
        break;
      }
    }
  }

  return {
    word_id: wordId,
    state: card.state,
    due_at: card.due_at,
    stability: card.stability,
    difficulty: card.difficulty,
    reps: card.reps,
    lapses: card.lapses,
    last_review_at: card.last_review_at,
    is_mastered: isMastered,
    is_starred: isStarred,
    is_leech: isCardLeech(card) ? 1 : 0,
    boost_until: boostUntil,
    due_override_event_id: dueOverrideEventId,
    last_hlc: lastHlc,
    last_event_id: lastEventId,
    updated_at: lastHlc ? parseHlc(lastHlc).ts : 0,
  };
}

// ==================== Mutable Entity Deterministic Reducers ====================

export interface ReducedUserNote {
  id: string;
  word_id: GlobalWordId;
  content_md: string;
  content_sha256: string;
  origin: 'user' | 'ai' | 'agent';
  base_hlc: string | null;
  conflict_of_id: string | null;
  batch_id: string | null;
  last_event_id: string;
  hlc: string;
  updated_at: number;
  deleted_at: number | null;
}

/**
 * Deterministic reducer for `user_notes` (spec B1 §2.4):
 * - Physical origin isolation: `origin='agent'` NEVER overwrites an `origin='user'` note.
 * - Offline concurrent user edits on the same `note_id` preserve the losing text as a
 *   deterministic sibling note `"${noteId}__c_${sha256(losingEventId).slice(0, 8)}"`
 *   with zero silent text loss and identical IDs across all devices.
 */
export function reduceUserNotes(
  events: readonly SyncEventEnvelope[],
  revertedMap: RevertedMap,
): Map<string, ReducedUserNote> {
  const byId = new Map<string, SyncEventEnvelope>();
  for (const ev of events) {
    if (ev.type !== 'note.upserted' && ev.type !== 'note.deleted') continue;
    if (!byId.has(ev.event_id)) byId.set(ev.event_id, ev);
  }
  const ordered = Array.from(byId.values()).sort(compareEventsByHlc);
  const notes = new Map<string, ReducedUserNote>();

  for (const ev of ordered) {
    const rev = revertedMap.get(ev.event_id);
    if (rev && (rev.entityFilter === null || rev.entityFilter.has(ev.entity_id))) {
      // Skip if no newer user edit on the same note_id blocks revert.
      const blockedByNewerUser =
        rev.skipIfUserModified &&
        ordered.some(
          (u) =>
            u.origin === 'user' &&
            u.entity_id === ev.entity_id &&
            compareEventsByHlc(u, ev) > 0 &&
            !isUserBlockerItselfReverted(u, ev.entity_id, revertedMap),
        );
      if (!blockedByNewerUser) continue;
    }

    if (ev.type === 'note.upserted') {
      const p = ev.payload as NoteUpsertedPayload;
      const cur = notes.get(p.id);
      const contentHash = p.content_sha256 || sha256Hex(p.content_md);

      // Physical isolation: agent/ai NEVER overwrites an existing user note.
      if (cur && cur.origin === 'user' && p.origin !== 'user') {
        continue;
      }

      // Concurrent offline user fork detection:
      // `ordered` is sorted ascending by `(hlc, event_id)`, so `ev` is the winner and `cur`
      // is the losing concurrent edit when `p.base_hlc !== cur.hlc` and contents differ.
      if (
        cur &&
        cur.deleted_at === null &&
        cur.origin === 'user' &&
        p.origin === 'user' &&
        p.base_hlc !== cur.hlc &&
        contentHash !== cur.content_sha256
      ) {
        const conflictId = `${cur.id}__c_${sha256Hex(cur.last_event_id).slice(0, 8)}`;
        if (!notes.has(conflictId)) {
          notes.set(conflictId, {
            ...cur,
            id: conflictId,
            conflict_of_id: cur.id,
          });
        }
      }

      notes.set(p.id, {
        id: p.id,
        word_id: p.word_id,
        content_md: p.content_md,
        content_sha256: contentHash,
        origin: p.origin,
        base_hlc: p.base_hlc ?? null,
        conflict_of_id: null,
        batch_id: p.batch_id ?? ev.batch_id ?? null,
        last_event_id: ev.event_id,
        hlc: ev.hlc,
        updated_at: p.updated_at,
        deleted_at: null,
      });
    } else if (ev.type === 'note.deleted') {
      const p = ev.payload as NoteDeletedPayload;
      const cur = notes.get(p.id);
      if (cur && cur.origin === 'user' && ev.origin !== 'user') {
        continue;
      }
      if (cur) {
        notes.set(p.id, {
          ...cur,
          hlc: ev.hlc,
          last_event_id: ev.event_id,
          updated_at: p.deleted_at,
          deleted_at: p.deleted_at,
        });
      }
    }
  }

  return notes;
}

export interface ReducedSettingEntry {
  key: string;
  value: unknown;
  hlc: string;
  event_id: string;
}

/**
 * Field-level HLC LWW reducer for `user_settings` (supports both `settings.patched`
 * and `schedule.quota_changed` without unrelated keys clobbering each other).
 */
export function reduceUserSettings(
  events: readonly SyncEventEnvelope[],
  revertedMap: RevertedMap,
): Map<string, ReducedSettingEntry> {
  const byId = new Map<string, SyncEventEnvelope>();
  for (const ev of events) {
    if (ev.type !== 'settings.patched' && ev.type !== 'schedule.quota_changed') continue;
    if (!byId.has(ev.event_id)) byId.set(ev.event_id, ev);
  }
  const ordered = Array.from(byId.values()).sort(compareEventsByHlc);
  const settings = new Map<string, ReducedSettingEntry>();

  const applyField = (key: string, value: unknown, fieldHlc: string, eventId: string): void => {
    const existing = settings.get(key);
    if (
      !existing ||
      compareHlc(fieldHlc, existing.hlc) > 0 ||
      (fieldHlc === existing.hlc && eventId > existing.event_id)
    ) {
      settings.set(key, { key, value, hlc: fieldHlc, event_id: eventId });
    }
  };

  for (const ev of ordered) {
    const rev = revertedMap.get(ev.event_id);
    if (rev && (rev.entityFilter === null || rev.entityFilter.has(ev.entity_id))) {
      continue;
    }

    if (ev.type === 'settings.patched') {
      const p = ev.payload as SettingsPatchedPayload;
      if (!p?.patch) continue;
      for (const [key, entry] of Object.entries(p.patch)) {
        applyField(key, entry.value, entry.hlc || ev.hlc, ev.event_id);
      }
    } else if (ev.type === 'schedule.quota_changed') {
      const p = ev.payload as ScheduleQuotaChangedPayload;
      if (!p) continue;
      for (const [key, val] of Object.entries(p)) {
        if (val !== undefined) {
          applyField(key, val, ev.hlc, ev.event_id);
        }
      }
    }
  }

  return settings;
}

const LEGACY_SETTINGS_KEY_ALIASES: Readonly<Record<string, keyof MoraUserSettings>> = Object.freeze(
  {
    theme_id: 'themeId',
    wallpaper_id: 'wallpaperId',
    glass_alpha: 'glassAlpha',
    font_family: 'fontFamily',
    word_size_scale: 'wordSizeScale',
    group_size: 'groupSize',
    memory_pace: 'memoryPace',
    accent_mode: 'accentMode',
    show_syllables_on_reveal: 'showSyllablesOnReveal',
    auto_play_audio: 'autoPlayAudio',
    active_book_id: 'activeBookId',
    daily_new_goal: 'dailyNewGoal',
    daily_review_cap: 'dailyReviewCap',
    free_study_mode: 'freeStudyMode',
    word_order: 'wordOrder',
    onboarding_completed: 'onboardingCompleted',
  },
);

const CANONICAL_SETTINGS_KEYS = new Set<keyof MoraUserSettings>([
  'themeId',
  'wallpaperId',
  'glassAlpha',
  'fontFamily',
  'wordSizeScale',
  'groupSize',
  'memoryPace',
  'accentMode',
  'showSyllablesOnReveal',
  'autoPlayAudio',
  'activeBookId',
  'dailyNewGoal',
  'dailyReviewCap',
  'freeStudyMode',
  'wordOrder',
  'onboardingCompleted',
]);

/**
 * Resolves a field-level LWW settings map into a strongly-typed `MoraUserSettings` snapshot.
 * Safely maps legacy snake_case keys (e.g. `theme_id`, `daily_review_cap`) to camelCase while
 * keeping newer HLC writes winning and filling any missing fields with defaults.
 */
export function resolveTypedUserSettings(
  reducedSettings: ReadonlyMap<string, ReducedSettingEntry>,
): MoraUserSettings {
  const winners = new Map<keyof MoraUserSettings, ReducedSettingEntry>();

  for (const entry of reducedSettings.values()) {
    const canonical = CANONICAL_SETTINGS_KEYS.has(entry.key as keyof MoraUserSettings)
      ? (entry.key as keyof MoraUserSettings)
      : LEGACY_SETTINGS_KEY_ALIASES[entry.key];
    if (!canonical) continue;

    const prev = winners.get(canonical);
    if (
      !prev ||
      compareHlc(entry.hlc, prev.hlc) > 0 ||
      (entry.hlc === prev.hlc && entry.event_id > prev.event_id)
    ) {
      winners.set(canonical, entry);
    }
  }

  const candidate: Record<string, unknown> = {};
  for (const [key, entry] of winners) {
    const parsedField = MoraUserSettingsPatchSchema.safeParse({ [key]: entry.value });
    if (parsedField.success && parsedField.data[key] !== undefined) {
      candidate[key] = parsedField.data[key];
    }
  }

  return {
    ...DEFAULT_MORA_USER_SETTINGS,
    ...(candidate as Partial<MoraUserSettings>),
  };
}

export interface ReducedAgentArticle {
  id: string;
  title: string;
  article_type: 'story' | 'dialogue' | 'confusion_guide' | 'quiz';
  content_md: string;
  target_word_ids_json: string;
  is_read: 0 | 1;
  origin: 'ai' | 'agent';
  batch_id: string | null;
  hlc: string;
  read_hlc: string;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

/**
 * Deterministic reducer for `agent_articles` with independent `read_hlc`
 * so `article.read_changed` never gets clobbered by content sync and never blocks content revert.
 */
export function reduceAgentArticles(
  events: readonly SyncEventEnvelope[],
  revertedMap: RevertedMap,
): Map<string, ReducedAgentArticle> {
  const byId = new Map<string, SyncEventEnvelope>();
  for (const ev of events) {
    if (
      ev.type !== 'article.upserted' &&
      ev.type !== 'article.read_changed' &&
      ev.type !== 'article.deleted'
    ) {
      continue;
    }
    if (!byId.has(ev.event_id)) byId.set(ev.event_id, ev);
  }
  const ordered = Array.from(byId.values()).sort(compareEventsByHlc);
  const articles = new Map<string, ReducedAgentArticle>();

  for (const ev of ordered) {
    const rev = revertedMap.get(ev.event_id);
    if (rev && (rev.entityFilter === null || rev.entityFilter.has(ev.entity_id))) {
      const blockers = CONFLICTING_USER_TYPES[ev.type];
      const blocked =
        rev.skipIfUserModified &&
        Boolean(blockers) &&
        ordered.some(
          (u) =>
            u.origin === 'user' &&
            u.entity_id === ev.entity_id &&
            blockers?.has(u.type) &&
            compareEventsByHlc(u, ev) > 0 &&
            !isUserBlockerItselfReverted(u, ev.entity_id, revertedMap),
        );
      if (!blocked) continue;
    }

    if (ev.type === 'article.upserted') {
      const p = ev.payload as ArticleUpsertedPayload;
      const cur = articles.get(p.id);
      const keepReadState = cur && cur.read_hlc !== '' && compareHlc(cur.read_hlc, ev.hlc) >= 0;
      articles.set(p.id, {
        id: p.id,
        title: p.title,
        article_type: p.article_type,
        content_md: p.content_md,
        target_word_ids_json: p.target_word_ids_json,
        is_read: keepReadState ? cur.is_read : p.is_read,
        origin: p.origin,
        batch_id: p.batch_id ?? ev.batch_id ?? null,
        hlc: ev.hlc,
        read_hlc: keepReadState ? cur.read_hlc : '',
        created_at: p.created_at,
        updated_at: p.updated_at,
        deleted_at: null,
      });
    } else if (ev.type === 'article.read_changed') {
      const p = ev.payload as ArticleReadChangedPayload;
      const cur = articles.get(p.id);
      if (cur && (cur.read_hlc === '' || compareHlc(ev.hlc, cur.read_hlc) > 0)) {
        articles.set(p.id, {
          ...cur,
          is_read: p.is_read,
          read_hlc: ev.hlc,
        });
      }
    } else if (ev.type === 'article.deleted') {
      const p = ev.payload as ArticleDeletedPayload;
      const cur = articles.get(p.id);
      if (cur) {
        articles.set(p.id, {
          ...cur,
          hlc: ev.hlc,
          updated_at: p.deleted_at,
          deleted_at: p.deleted_at,
        });
      }
    }
  }

  return articles;
}

export interface ReducedCustomWord {
  word_id: GlobalWordId;
  word: string;
  norm_lemma: string;
  phonetic_us: string | null;
  phonetic_uk: string | null;
  syllable_display: string | null;
  pos_defs_json: string;
  source_ref: string | null;
  origin: 'user' | 'ai' | 'agent';
  license_tag: string;
  hlc: string;
  updated_at: number;
  deleted_at: number | null;
}

export function reduceCustomWords(
  events: readonly SyncEventEnvelope[],
  revertedMap: RevertedMap,
): Map<string, ReducedCustomWord> {
  const byId = new Map<string, SyncEventEnvelope>();
  for (const ev of events) {
    if (ev.type !== 'custom_word.upserted' && ev.type !== 'custom_word.deleted') continue;
    if (!byId.has(ev.event_id)) byId.set(ev.event_id, ev);
  }
  const ordered = Array.from(byId.values()).sort(compareEventsByHlc);
  const out = new Map<string, ReducedCustomWord>();

  for (const ev of ordered) {
    const rev = revertedMap.get(ev.event_id);
    if (rev && (rev.entityFilter === null || rev.entityFilter.has(ev.entity_id))) {
      continue;
    }
    if (ev.type === 'custom_word.upserted') {
      const p = ev.payload as CustomWordUpsertedPayload;
      out.set(p.word_id, {
        word_id: p.word_id,
        word: p.word,
        norm_lemma: p.norm_lemma,
        phonetic_us: p.phonetic_us ?? null,
        phonetic_uk: p.phonetic_uk ?? null,
        syllable_display: p.syllable_display ?? null,
        pos_defs_json: p.pos_defs_json,
        source_ref: p.source_ref ?? null,
        origin: p.origin,
        license_tag: p.license_tag,
        hlc: ev.hlc,
        updated_at: p.updated_at,
        deleted_at: null,
      });
    } else if (ev.type === 'custom_word.deleted') {
      const p = ev.payload as CustomWordDeletedPayload;
      const cur = out.get(p.word_id);
      if (cur) {
        out.set(p.word_id, {
          ...cur,
          hlc: ev.hlc,
          updated_at: p.deleted_at,
          deleted_at: p.deleted_at,
        });
      }
    }
  }
  return out;
}

export interface ReducedOverlay {
  id: string;
  word_id: GlobalWordId;
  kind: OverlayKind;
  payload_json: string;
  origin: 'user' | 'ai' | 'agent';
  batch_id: string | null;
  license_tag: string;
  rank_priority: number;
  hlc: string;
  updated_at: number;
  deleted_at: number | null;
}

export function reduceAgentWordOverlays(
  events: readonly SyncEventEnvelope[],
  revertedMap: RevertedMap,
): Map<string, ReducedOverlay> {
  const byId = new Map<string, SyncEventEnvelope>();
  for (const ev of events) {
    if (ev.type !== 'overlay.upserted' && ev.type !== 'overlay.deleted') continue;
    if (!byId.has(ev.event_id)) byId.set(ev.event_id, ev);
  }
  const ordered = Array.from(byId.values()).sort(compareEventsByHlc);
  const out = new Map<string, ReducedOverlay>();

  for (const ev of ordered) {
    const rev = revertedMap.get(ev.event_id);
    if (rev && (rev.entityFilter === null || rev.entityFilter.has(ev.entity_id))) {
      const blockers = CONFLICTING_USER_TYPES[ev.type];
      const blocked =
        rev.skipIfUserModified &&
        Boolean(blockers) &&
        ordered.some(
          (u) =>
            u.origin === 'user' &&
            u.entity_id === ev.entity_id &&
            blockers?.has(u.type) &&
            compareEventsByHlc(u, ev) > 0 &&
            !isUserBlockerItselfReverted(u, ev.entity_id, revertedMap),
        );
      if (!blocked) continue;
    }

    if (ev.type === 'overlay.upserted') {
      const p = ev.payload as OverlayUpsertedPayload;
      out.set(p.id, {
        id: p.id,
        word_id: p.word_id,
        kind: p.kind,
        payload_json: p.payload_json,
        origin: p.origin,
        batch_id: p.batch_id ?? ev.batch_id ?? null,
        license_tag: p.license_tag,
        rank_priority: p.rank_priority,
        hlc: ev.hlc,
        updated_at: p.updated_at,
        deleted_at: null,
      });
    } else if (ev.type === 'overlay.deleted') {
      const p = ev.payload as OverlayDeletedPayload;
      const cur = out.get(p.id);
      if (cur) {
        out.set(p.id, {
          ...cur,
          hlc: ev.hlc,
          updated_at: p.deleted_at,
          deleted_at: p.deleted_at,
        });
      }
    }
  }
  return out;
}

export interface ReducedWordbook {
  id: string;
  name: string;
  category: string | null;
  description: string | null;
  source_type: 'builtin' | 'custom' | 'agent';
  hlc: string;
  created_at: number | null;
  updated_at: number;
  deleted_at: number | null;
}

export function reduceWordbooks(
  events: readonly SyncEventEnvelope[],
  revertedMap: RevertedMap,
): Map<string, ReducedWordbook> {
  const byId = new Map<string, SyncEventEnvelope>();
  for (const ev of events) {
    if (ev.type !== 'wordbook.upserted' && ev.type !== 'wordbook.deleted') continue;
    if (!byId.has(ev.event_id)) byId.set(ev.event_id, ev);
  }
  const ordered = Array.from(byId.values()).sort(compareEventsByHlc);
  const out = new Map<string, ReducedWordbook>();

  for (const ev of ordered) {
    const rev = revertedMap.get(ev.event_id);
    if (rev && (rev.entityFilter === null || rev.entityFilter.has(ev.entity_id))) {
      continue;
    }
    if (ev.type === 'wordbook.upserted') {
      const p = ev.payload as WordbookUpsertedPayload;
      out.set(p.id, {
        id: p.id,
        name: p.name,
        category: p.category ?? null,
        description: p.description ?? null,
        source_type: p.source_type,
        hlc: ev.hlc,
        created_at: p.created_at ?? null,
        updated_at: p.updated_at,
        deleted_at: null,
      });
    } else if (ev.type === 'wordbook.deleted') {
      const p = ev.payload as WordbookDeletedPayload;
      const cur = out.get(p.id);
      if (cur) {
        out.set(p.id, {
          ...cur,
          hlc: ev.hlc,
          updated_at: p.deleted_at,
          deleted_at: p.deleted_at,
        });
      }
    }
  }
  return out;
}

export interface ReducedWordbookItem {
  book_id: string;
  word_id: GlobalWordId;
  ord: number;
  added_at: number | null;
  hlc: string;
  updated_at: number;
  deleted_at: number | null;
}

export function reduceWordbookItems(
  events: readonly SyncEventEnvelope[],
  revertedMap: RevertedMap,
): Map<string, ReducedWordbookItem> {
  const byId = new Map<string, SyncEventEnvelope>();
  for (const ev of events) {
    if (ev.type !== 'wordbook.item_added' && ev.type !== 'wordbook.item_removed') continue;
    if (!byId.has(ev.event_id)) byId.set(ev.event_id, ev);
  }
  const ordered = Array.from(byId.values()).sort(compareEventsByHlc);
  const out = new Map<string, ReducedWordbookItem>();

  for (const ev of ordered) {
    const rev = revertedMap.get(ev.event_id);
    if (rev && (rev.entityFilter === null || rev.entityFilter.has(ev.entity_id))) {
      continue;
    }
    if (ev.type === 'wordbook.item_added') {
      const p = ev.payload as WordbookItemAddedPayload;
      const key = `${p.book_id}::${p.word_id}`;
      out.set(key, {
        book_id: p.book_id,
        word_id: p.word_id,
        ord: p.ord,
        added_at: p.added_at ?? null,
        hlc: ev.hlc,
        updated_at: p.updated_at,
        deleted_at: null,
      });
    } else if (ev.type === 'wordbook.item_removed') {
      const p = ev.payload as WordbookItemRemovedPayload;
      const key = `${p.book_id}::${p.word_id}`;
      const cur = out.get(key);
      if (cur) {
        out.set(key, {
          ...cur,
          hlc: ev.hlc,
          updated_at: p.deleted_at,
          deleted_at: p.deleted_at,
        });
      }
    }
  }
  return out;
}

export interface ReducedCustomTheme {
  id: string;
  name: string;
  tokens_json: string;
  hlc: string;
  updated_at: number;
  deleted_at: number | null;
}

export function reduceCustomThemes(
  events: readonly SyncEventEnvelope[],
  revertedMap: RevertedMap,
): Map<string, ReducedCustomTheme> {
  const byId = new Map<string, SyncEventEnvelope>();
  for (const ev of events) {
    if (ev.type !== 'theme.upserted' && ev.type !== 'theme.deleted') continue;
    if (!byId.has(ev.event_id)) byId.set(ev.event_id, ev);
  }
  const ordered = Array.from(byId.values()).sort(compareEventsByHlc);
  const out = new Map<string, ReducedCustomTheme>();

  for (const ev of ordered) {
    const rev = revertedMap.get(ev.event_id);
    if (rev && (rev.entityFilter === null || rev.entityFilter.has(ev.entity_id))) {
      continue;
    }
    if (ev.type === 'theme.upserted') {
      const p = ev.payload as ThemeUpsertedPayload;
      out.set(p.id, {
        id: p.id,
        name: p.name,
        tokens_json: p.tokens_json,
        hlc: ev.hlc,
        updated_at: p.updated_at,
        deleted_at: null,
      });
    } else if (ev.type === 'theme.deleted') {
      const p = ev.payload as ThemeDeletedPayload;
      const cur = out.get(p.id);
      if (cur) {
        out.set(p.id, {
          ...cur,
          hlc: ev.hlc,
          updated_at: p.deleted_at,
          deleted_at: p.deleted_at,
        });
      }
    }
  }
  return out;
}
