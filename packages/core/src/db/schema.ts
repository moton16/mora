import type { DbExecutor, SqlStatement } from './executor.ts';
import { MoraDbError } from './executor.ts';

/** Current `user.db` schema version locked by B1 / B2 / C2 specs. */
export const USER_DB_SCHEMA_VERSION = 1 as const;

export const USER_DB_TABLE_NAMES = Object.freeze([
  'sync_events',
  'sync_schedule_targets',
  'sync_cursors',
  'sync_outbox_segments',
  'device_registry',
  'fsrs_cards',
  'review_logs',
  'user_notes',
  'agent_articles',
  'agent_audit_logs',
  'custom_words',
  'agent_word_overlays',
  'wordbooks',
  'wordbook_items',
  'custom_themes',
  'user_settings',
] as const);

export type UserDbTableName = (typeof USER_DB_TABLE_NAMES)[number];

/**
 * Complete idempotent SQLite DDL for `user.db` (v1).
 *
 * Cross-spec invariants locked here:
 * - All tables use `word_id TEXT` (`"b:<int>"` or `"c:<sha256_12>"`).
 * - `sync_events` uses `v`, `hlc`, `hlc_ts`, `hlc_counter` matching JSONL envelopes 1:1.
 * - `agent_audit_logs` locks exact 13 columns for optimistic-pass + partial revert.
 * - `user_notes` preserves `origin` isolation + `base_hlc` / `content_sha256` / `conflict_of_id`.
 * - `agent_articles` separates `read_hlc` from content `hlc`.
 */
export const USER_DB_DDL_STATEMENTS: readonly string[] = Object.freeze([
  // ==================== 1. Sync Event Log & Local Outbox ====================
  `CREATE TABLE IF NOT EXISTS sync_events (
    event_id TEXT PRIMARY KEY,
    v INTEGER NOT NULL DEFAULT 1,
    device_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    type TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    hlc TEXT NOT NULL,
    hlc_ts INTEGER NOT NULL,
    hlc_counter INTEGER NOT NULL,
    event_time INTEGER NOT NULL,
    op_id TEXT,
    batch_id TEXT,
    origin TEXT NOT NULL CHECK (origin IN ('user', 'ai', 'agent', 'system')),
    payload_json TEXT NOT NULL,
    pushed_segment_id TEXT,
    applied_at INTEGER,
    received_at INTEGER NOT NULL,
    UNIQUE (device_id, seq)
  );`,

  `CREATE INDEX IF NOT EXISTS idx_sync_events_word_order
    ON sync_events (entity_type, entity_id, event_time, hlc, event_id);`,

  `CREATE INDEX IF NOT EXISTS idx_sync_events_outbox
    ON sync_events (device_id, pushed_segment_id, seq)
    WHERE pushed_segment_id IS NULL;`,

  `CREATE INDEX IF NOT EXISTS idx_sync_events_op
    ON sync_events (op_id)
    WHERE op_id IS NOT NULL;`,

  `CREATE INDEX IF NOT EXISTS idx_sync_events_type_hlc
    ON sync_events (type, hlc);`,

  `CREATE TABLE IF NOT EXISTS sync_schedule_targets (
    event_id TEXT NOT NULL,
    word_id TEXT NOT NULL,
    PRIMARY KEY (event_id, word_id)
  );`,

  `CREATE INDEX IF NOT EXISTS idx_sched_targets_word
    ON sync_schedule_targets (word_id);`,

  // ==================== 2. Sync Cursors, Rate-Limit State & Segments ====================
  `CREATE TABLE IF NOT EXISTS sync_cursors (
    device_id TEXT PRIMARY KEY,
    last_pulled_seg_seq INTEGER NOT NULL DEFAULT 0,
    last_pulled_event_seq INTEGER NOT NULL DEFAULT 0,
    last_pushed_seg_seq INTEGER NOT NULL DEFAULT 0,
    last_pushed_event_seq INTEGER NOT NULL DEFAULT 0,
    last_hlc TEXT NOT NULL DEFAULT '',
    last_etag TEXT,
    last_pull_at INTEGER,
    last_push_at INTEGER,
    last_success_at INTEGER,
    circuit_breaker_state TEXT NOT NULL DEFAULT 'closed'
      CHECK (circuit_breaker_state IN ('closed', 'open', 'half_open')),
    cooldown_until INTEGER,
    req_timestamps_json TEXT NOT NULL DEFAULT '[]',
    last_snapshot_epoch INTEGER NOT NULL DEFAULT 0,
    last_error_json TEXT
  );`,

  `CREATE TABLE IF NOT EXISTS sync_outbox_segments (
    segment_id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    seg_seq INTEGER NOT NULL,
    remote_path TEXT NOT NULL,
    min_event_seq INTEGER NOT NULL,
    max_event_seq INTEGER NOT NULL,
    event_count INTEGER NOT NULL,
    bytes_gz INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('prepared', 'uploading', 'uploaded', 'head_updated')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (device_id, seg_seq)
  );`,

  `CREATE TABLE IF NOT EXISTS device_registry (
    device_id TEXT PRIMARY KEY,
    platform TEXT NOT NULL,
    display_name TEXT NOT NULL,
    app_version TEXT,
    last_seen_hlc TEXT,
    last_sync_at INTEGER,
    is_self INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired'))
  );`,

  // ==================== 3. Core Materialized Learning State ====================
  `CREATE TABLE IF NOT EXISTS fsrs_cards (
    word_id TEXT PRIMARY KEY,
    state INTEGER NOT NULL DEFAULT 0 CHECK (state IN (0, 1, 2, 3)),
    due_at INTEGER,
    stability REAL NOT NULL DEFAULT 0,
    difficulty REAL NOT NULL DEFAULT 0,
    reps INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    last_review_at INTEGER,
    is_mastered INTEGER NOT NULL DEFAULT 0 CHECK (is_mastered IN (0, 1)),
    is_starred INTEGER NOT NULL DEFAULT 0 CHECK (is_starred IN (0, 1)),
    is_leech INTEGER NOT NULL DEFAULT 0 CHECK (is_leech IN (0, 1)),
    boost_until INTEGER,
    due_override_event_id TEXT,
    last_hlc TEXT NOT NULL DEFAULT '',
    last_event_id TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL DEFAULT 0
  );`,

  `CREATE INDEX IF NOT EXISTS idx_fsrs_cards_due
    ON fsrs_cards (is_mastered, due_at);`,

  `CREATE TABLE IF NOT EXISTS review_logs (
    event_id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    word_id TEXT NOT NULL,
    rating INTEGER NOT NULL CHECK (rating IN (1, 2, 3, 4)),
    used_hint INTEGER NOT NULL DEFAULT 0 CHECK (used_hint IN (0, 1)),
    mode TEXT NOT NULL CHECK (mode IN ('learn', 'review', 'dictation_boost')),
    origin TEXT NOT NULL DEFAULT 'user' CHECK (origin IN ('user', 'ai', 'agent', 'system')),
    elapsed_ms INTEGER,
    fuzz_offset_days INTEGER NOT NULL DEFAULT 0,
    hlc TEXT NOT NULL,
    reviewed_at INTEGER NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_review_logs_word_time
    ON review_logs (word_id, reviewed_at);`,

  // ==================== 4. Notes, Articles, Audit, Custom Words & Overlays ====================
  `CREATE TABLE IF NOT EXISTS user_notes (
    id TEXT PRIMARY KEY,
    word_id TEXT NOT NULL,
    content_md TEXT NOT NULL,
    content_sha256 TEXT NOT NULL DEFAULT '',
    origin TEXT NOT NULL CHECK (origin IN ('user', 'ai', 'agent')),
    base_hlc TEXT,
    conflict_of_id TEXT,
    batch_id TEXT,
    last_event_id TEXT NOT NULL DEFAULT '',
    hlc TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );`,

  `CREATE INDEX IF NOT EXISTS idx_user_notes_word
    ON user_notes (word_id, origin, deleted_at);`,

  `CREATE TABLE IF NOT EXISTS agent_articles (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    article_type TEXT NOT NULL CHECK (article_type IN ('story', 'dialogue', 'confusion_guide', 'quiz')),
    content_md TEXT NOT NULL,
    target_word_ids_json TEXT NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
    origin TEXT NOT NULL DEFAULT 'agent' CHECK (origin IN ('ai', 'agent')),
    batch_id TEXT,
    hlc TEXT NOT NULL,
    read_hlc TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );`,

  // Strictly locked 13 columns (B1/B2 contract C3)
  `CREATE TABLE IF NOT EXISTS agent_audit_logs (
    op_id TEXT PRIMARY KEY,
    tool_name TEXT NOT NULL,
    device_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    summary TEXT NOT NULL,
    before_snapshot_json TEXT NOT NULL,
    after_snapshot_json TEXT NOT NULL,
    affected_event_ids_json TEXT NOT NULL,
    affected_entity_ids_json TEXT NOT NULL,
    revert_status TEXT NOT NULL DEFAULT 'active' CHECK (revert_status IN ('active', 'partial', 'full')),
    revert_summary_json TEXT,
    reverted_at INTEGER,
    created_at INTEGER NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_audit_created
    ON agent_audit_logs (created_at DESC);`,

  `CREATE INDEX IF NOT EXISTS idx_audit_status
    ON agent_audit_logs (revert_status, created_at DESC);`,

  `CREATE TABLE IF NOT EXISTS custom_words (
    word_id TEXT PRIMARY KEY,
    word TEXT NOT NULL,
    norm_lemma TEXT NOT NULL UNIQUE,
    phonetic_us TEXT,
    phonetic_uk TEXT,
    syllable_display TEXT,
    pos_defs_json TEXT NOT NULL,
    source_ref TEXT,
    origin TEXT NOT NULL CHECK (origin IN ('user', 'ai', 'agent')),
    license_tag TEXT NOT NULL DEFAULT 'user-private',
    hlc TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );`,

  `CREATE TABLE IF NOT EXISTS agent_word_overlays (
    id TEXT PRIMARY KEY,
    word_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('example', 'root_chain', 'confusion', 'derive', 'colloc', 'syllable')),
    payload_json TEXT NOT NULL,
    origin TEXT NOT NULL CHECK (origin IN ('user', 'ai', 'agent')),
    batch_id TEXT,
    license_tag TEXT NOT NULL DEFAULT 'agent-generated',
    rank_priority INTEGER NOT NULL DEFAULT 50,
    hlc TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );`,

  `CREATE INDEX IF NOT EXISTS idx_overlays_word_kind
    ON agent_word_overlays (word_id, kind)
    WHERE deleted_at IS NULL;`,

  `CREATE INDEX IF NOT EXISTS idx_overlays_batch
    ON agent_word_overlays (batch_id);`,

  // ==================== 5. Wordbooks, Custom Themes & Settings ====================
  `CREATE TABLE IF NOT EXISTS wordbooks (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT,
    description TEXT,
    source_type TEXT NOT NULL CHECK (source_type IN ('builtin', 'custom', 'agent')),
    hlc TEXT NOT NULL,
    created_at INTEGER,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );`,

  `CREATE TABLE IF NOT EXISTS wordbook_items (
    book_id TEXT NOT NULL,
    word_id TEXT NOT NULL,
    ord INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER,
    hlc TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    PRIMARY KEY (book_id, word_id)
  );`,

  `CREATE TABLE IF NOT EXISTS custom_themes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    tokens_json TEXT NOT NULL,
    hlc TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );`,

  `CREATE TABLE IF NOT EXISTS user_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    hlc TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );`,
]);

export const USER_DB_FULL_DDL = USER_DB_DDL_STATEMENTS.join('\n\n');

export interface UserDbInitResult {
  previousVersion: number;
  currentVersion: number;
  migrated: boolean;
}

/**
 * Applies `user.db` v1 DDL atomically via `atomicBatch()` and records `PRAGMA user_version`.
 * Safe to invoke repeatedly on startup across all three platforms (including Tauri).
 */
export async function initializeUserDb(db: DbExecutor): Promise<UserDbInitResult> {
  if (db.target !== 'user') {
    throw new MoraDbError('READONLY_TARGET', 'initializeUserDb requires a target="user" executor');
  }

  const row = await db.queryOne<{ user_version: number }>('PRAGMA user_version;');
  const previousVersion = Number(row?.user_version ?? 0);

  if (previousVersion > USER_DB_SCHEMA_VERSION) {
    throw new MoraDbError(
      'SCHEMA_MISMATCH',
      `user.db schema version ${previousVersion} is newer than supported version ${USER_DB_SCHEMA_VERSION}`,
    );
  }

  if (previousVersion === USER_DB_SCHEMA_VERSION) {
    return {
      previousVersion,
      currentVersion: USER_DB_SCHEMA_VERSION,
      migrated: false,
    };
  }

  const stmts: SqlStatement[] = [
    ...USER_DB_DDL_STATEMENTS.map((sql) => ({ sql })),
    { sql: `PRAGMA user_version = ${USER_DB_SCHEMA_VERSION};` },
  ];

  await db.atomicBatch(stmts);

  return {
    previousVersion,
    currentVersion: USER_DB_SCHEMA_VERSION,
    migrated: true,
  };
}
