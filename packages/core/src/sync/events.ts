import { z } from 'zod';
import { DEVICE_ID_REGEX, type DeviceId, type GlobalWordId } from '../domain/wordId.ts';
import type { CardState, ReviewRating } from '../fsrs/types.ts';
import { HLC_REGEX } from './hlc.ts';

export const SYNC_PROTOCOL_VERSION = 1 as const;

export const ENTITY_TYPES = [
  'card',
  'wordbook',
  'note',
  'article',
  'custom_word',
  'overlay',
  'settings',
  'theme',
  'schedule',
  'audit',
  'fsrs_params',
] as const;

export type EntityType = (typeof ENTITY_TYPES)[number];

export const SYNC_ORIGINS = ['user', 'ai', 'agent', 'system'] as const;
export type SyncOrigin = (typeof SYNC_ORIGINS)[number];

export const SYNC_EVENT_TYPES = [
  // Card & learning flow
  'review.logged',
  'card.imported',
  'card.mastered',
  'card.unmastered',
  'card.starred',
  'card.unstarred',
  'card.boosted',
  'card.reset',
  // Wordbooks
  'wordbook.upserted',
  'wordbook.deleted',
  'wordbook.item_added',
  'wordbook.item_removed',
  // Notes, custom words & overlays
  'note.upserted',
  'note.deleted',
  'custom_word.upserted',
  'custom_word.deleted',
  'overlay.upserted',
  'overlay.deleted',
  // Articles
  'article.upserted',
  'article.read_changed',
  'article.deleted',
  // Settings, themes & FSRS params
  'settings.patched',
  'theme.upserted',
  'theme.deleted',
  'fsrs_params.updated',
  // Schedule interventions, audit & revert
  'schedule.flattened',
  'schedule.break_applied',
  'schedule.quota_changed',
  'audit.recorded',
  'op.reverted',
] as const;

export type SyncEventType = (typeof SYNC_EVENT_TYPES)[number];

export interface SyncEventEnvelope<T = unknown> {
  v: 1;
  event_id: string;
  device_id: DeviceId;
  seq: number;
  type: SyncEventType;
  entity_type: EntityType;
  entity_id: string;
  hlc: string;
  event_time: number;
  op_id?: string;
  batch_id?: string;
  origin: SyncOrigin;
  payload: T;
}

export const SyncEventEnvelopeSchema = z.object({
  v: z.literal(1),
  event_id: z.string().min(8).max(64),
  device_id: z.string().regex(DEVICE_ID_REGEX, 'Invalid device_id'),
  seq: z.number().int().min(1),
  type: z.enum(SYNC_EVENT_TYPES),
  entity_type: z.enum(ENTITY_TYPES),
  entity_id: z.string().min(1).max(128),
  hlc: z.string().regex(HLC_REGEX, 'Invalid HLC format'),
  event_time: z.number().int().nonnegative(),
  op_id: z.string().min(1).max(64).optional(),
  batch_id: z.string().min(1).max(64).optional(),
  origin: z.enum(SYNC_ORIGINS),
  payload: z.unknown(),
});

// ==================== Typed Event Payloads ====================

export interface ReviewLoggedPayload {
  rating: ReviewRating;
  used_hint: 0 | 1;
  mode: 'learn' | 'review' | 'dictation_boost';
  elapsed_ms?: number;
  /** Deterministic load-aware fuzz offset recorded at review time (replay disables random fuzz). */
  fuzz_offset_days?: number;
}

export interface CardImportedPayload {
  state: CardState;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  due_at: number | null;
  last_review_at: number | null;
  source: 'anki' | 'csv';
}

export interface CardMasteryPayload {
  source?: 'card_top' | 'derive_inline' | 'agent_batch';
}

export interface CardBoostedPayload {
  boost_until: number;
  source: 'dictation';
}

export interface CardResetPayload {
  reason?: string;
}

export interface ScheduleAdjustment {
  word_id: GlobalWordId;
  prev_due_at: number;
  new_due_at: number;
}

export interface ScheduleAdjustPayload {
  strategy: string;
  params: Record<string, unknown>;
  adjustments: ScheduleAdjustment[];
}

export interface ScheduleQuotaChangedPayload {
  daily_new_goal?: number;
  daily_review_cap?: number;
  desired_retention?: number;
  weekend_easy?: boolean;
  dailyNewGoal?: number;
  dailyReviewCap?: number;
  freeStudyMode?: boolean;
  wordOrder?: 'ord' | 'freq' | 'random';
}

export const MemoryPaceSchema = z.enum(['easy', 'balanced', 'sprint']);
export const AccentModeSchema = z.enum(['us', 'uk']);
export const WordOrderSchema = z.enum(['ord', 'freq', 'random']);

export const MoraUserSettingsSchema = z.object({
  themeId: z.string().min(1).max(64).default('xuanzhi'),
  wallpaperId: z.string().min(1).max(64).default('none'),
  glassAlpha: z.number().min(0).max(1).default(0.72),
  fontFamily: z.string().min(1).max(64).default('sans'),
  wordSizeScale: z.number().min(0.75).max(1.6).default(1),
  groupSize: z.number().int().min(5).max(50).default(10),
  memoryPace: MemoryPaceSchema.default('balanced'),
  accentMode: AccentModeSchema.default('us'),
  showSyllablesOnReveal: z.boolean().default(true),
  autoPlayAudio: z.boolean().default(true),
  activeBookId: z.string().min(1).max(64).default('kaoyan-cet6'),
  dailyNewGoal: z.number().int().min(5).max(100).default(20),
  dailyReviewCap: z.number().int().min(1).max(1000).default(80),
  freeStudyMode: z.boolean().default(false),
  wordOrder: WordOrderSchema.default('ord'),
  onboardingCompleted: z.boolean().default(false),
});

export type MoraUserSettings = z.infer<typeof MoraUserSettingsSchema>;

export const MoraUserSettingsPatchSchema = MoraUserSettingsSchema.partial().passthrough();

export const DEFAULT_MORA_USER_SETTINGS: Readonly<MoraUserSettings> = Object.freeze(
  MoraUserSettingsSchema.parse({}),
);

export const SettingsPatchedPayloadSchema = z.object({
  patch: z.record(
    z.string(),
    z.object({
      value: z.unknown(),
      hlc: z.string().default(''),
    }),
  ),
});

export const ScheduleQuotaChangedPayloadSchema = z
  .object({
    daily_new_goal: z.number().int().min(5).max(100).optional(),
    daily_review_cap: z.number().int().min(1).max(1000).optional(),
    desired_retention: z.number().gt(0).lt(1).optional(),
    weekend_easy: z.boolean().optional(),
    dailyNewGoal: z.number().int().min(5).max(100).optional(),
    dailyReviewCap: z.number().int().min(1).max(1000).optional(),
    freeStudyMode: z.boolean().optional(),
    wordOrder: WordOrderSchema.optional(),
  })
  .passthrough();

export interface NoteUpsertedPayload {
  id: string;
  word_id: GlobalWordId;
  content_md: string;
  content_sha256: string;
  origin: 'user' | 'ai' | 'agent';
  base_hlc?: string | null;
  batch_id?: string | null;
  updated_at: number;
  deleted_at: null;
}

export interface NoteDeletedPayload {
  id: string;
  word_id: GlobalWordId;
  deleted_at: number;
}

export interface ArticleUpsertedPayload {
  id: string;
  title: string;
  article_type: 'story' | 'dialogue' | 'confusion_guide' | 'quiz';
  content_md: string;
  target_word_ids_json: string;
  is_read: 0 | 1;
  origin: 'ai' | 'agent';
  batch_id?: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: null;
}

export interface ArticleReadChangedPayload {
  id: string;
  is_read: 0 | 1;
}

export interface ArticleDeletedPayload {
  id: string;
  deleted_at: number;
}

export interface SettingsPatchedPayload {
  patch: Record<string, { value: unknown; hlc: string }>;
}

export interface FsrsParamsUpdatedPayload {
  weights: number[];
  version: 'fsrs-6';
  sample_size: number;
  metrics: {
    logloss: number;
    rmse: number;
  };
}

export interface OpRevertedSkippedItem {
  entity_type: string;
  entity_id: string;
  reason: string;
  conflicting_event_id: string;
  conflicting_event_type: string;
}

export interface OpRevertedCompensation {
  event_type: SyncEventType;
  entity_type: EntityType;
  entity_id: string;
  payload: Record<string, unknown>;
}

export interface OpRevertedPayload {
  target_op_id: string;
  revert_mode: 'partial' | 'full';
  reverted_event_ids: string[];
  reverted_entity_ids: string[];
  skip_if_user_modified: boolean;
  skipped_items: OpRevertedSkippedItem[];
  compensations: OpRevertedCompensation[];
}

export interface CustomWordUpsertedPayload {
  word_id: GlobalWordId;
  word: string;
  norm_lemma: string;
  phonetic_us?: string | null;
  phonetic_uk?: string | null;
  syllable_display?: string | null;
  pos_defs_json: string;
  source_ref?: string | null;
  origin: 'user' | 'ai' | 'agent';
  license_tag: string;
  updated_at: number;
  deleted_at: null;
}

export interface CustomWordDeletedPayload {
  word_id: GlobalWordId;
  deleted_at: number;
}

export type OverlayKind = 'example' | 'root_chain' | 'confusion' | 'derive' | 'colloc' | 'syllable';

export interface OverlayUpsertedPayload {
  id: string;
  word_id: GlobalWordId;
  kind: OverlayKind;
  payload_json: string;
  origin: 'user' | 'ai' | 'agent';
  batch_id?: string | null;
  license_tag: string;
  rank_priority: number;
  updated_at: number;
  deleted_at: null;
}

export interface OverlayDeletedPayload {
  id: string;
  word_id: GlobalWordId;
  deleted_at: number;
}

export interface WordbookUpsertedPayload {
  id: string;
  name: string;
  category?: string | null;
  description?: string | null;
  source_type: 'builtin' | 'custom' | 'agent';
  created_at?: number | null;
  updated_at: number;
  deleted_at: null;
}

export interface WordbookDeletedPayload {
  id: string;
  deleted_at: number;
}

export interface WordbookItemAddedPayload {
  book_id: string;
  word_id: GlobalWordId;
  ord: number;
  added_at?: number | null;
  updated_at: number;
  deleted_at: null;
}

export interface WordbookItemRemovedPayload {
  book_id: string;
  word_id: GlobalWordId;
  deleted_at: number;
}

export interface ThemeUpsertedPayload {
  id: string;
  name: string;
  tokens_json: string;
  updated_at: number;
  deleted_at: null;
}

export interface ThemeDeletedPayload {
  id: string;
  deleted_at: number;
}

// ==================== Strict Total Orders & Unified Conflict Domains ====================

/**
 * Strict total order for card state replay: `(event_time, hlc, event_id)`.
 * `event_time` comes first so offline reviews on another device replay at the true
 * physiological memory timestamp rather than sync arrival time.
 */
export function compareCardEvents(a: SyncEventEnvelope, b: SyncEventEnvelope): number {
  if (a.event_time !== b.event_time) return a.event_time - b.event_time;
  if (a.hlc !== b.hlc) return a.hlc < b.hlc ? -1 : 1;
  return a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0;
}

/**
 * Strict total order for LWW mutable entities: `(hlc, event_id)`.
 */
export function compareEventsByHlc(a: SyncEventEnvelope, b: SyncEventEnvelope): number {
  if (a.hlc !== b.hlc) return a.hlc < b.hlc ? -1 : 1;
  return a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0;
}

/**
 * Unified semantic conflict-domain matrix (locked across B1 §3.2 & B2 §4.4).
 *
 * Prevents unrelated user actions (e.g., starring a word or reading an article) from
 * falsely blocking partial revert of `schedule.flattened`, `card.mastered`, or `article.upserted`.
 */
export const CONFLICTING_USER_TYPES: Readonly<
  Partial<Record<SyncEventType, ReadonlySet<SyncEventType>>>
> = Object.freeze({
  'schedule.flattened': new Set<SyncEventType>([
    'review.logged',
    'schedule.flattened',
    'schedule.break_applied',
    'card.reset',
  ]),
  'schedule.break_applied': new Set<SyncEventType>([
    'review.logged',
    'schedule.flattened',
    'schedule.break_applied',
    'card.reset',
  ]),
  'card.mastered': new Set<SyncEventType>([
    'review.logged',
    'card.mastered',
    'card.unmastered',
    'card.reset',
  ]),
  'card.unmastered': new Set<SyncEventType>([
    'review.logged',
    'card.mastered',
    'card.unmastered',
    'card.reset',
  ]),
  'card.starred': new Set<SyncEventType>(['card.starred', 'card.unstarred']),
  'card.unstarred': new Set<SyncEventType>(['card.starred', 'card.unstarred']),
  'card.boosted': new Set<SyncEventType>(['review.logged', 'card.boosted', 'card.reset']),
  'card.imported': new Set<SyncEventType>(['review.logged', 'card.imported', 'card.reset']),
  'card.reset': new Set<SyncEventType>(['review.logged', 'card.reset']),
  'overlay.upserted': new Set<SyncEventType>(['overlay.upserted', 'overlay.deleted']),
  'overlay.deleted': new Set<SyncEventType>(['overlay.upserted', 'overlay.deleted']),
  'note.upserted': new Set<SyncEventType>(['note.upserted', 'note.deleted']),
  'note.deleted': new Set<SyncEventType>(['note.upserted', 'note.deleted']),
  'article.upserted': new Set<SyncEventType>(['article.upserted', 'article.deleted']),
  'article.deleted': new Set<SyncEventType>(['article.upserted', 'article.deleted']),
  'fsrs_params.updated': new Set<SyncEventType>(['fsrs_params.updated']),
  'schedule.quota_changed': new Set<SyncEventType>(['schedule.quota_changed', 'settings.patched']),
});
