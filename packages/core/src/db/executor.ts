/**
 * Cross-platform SQLite asynchronous execution contracts (Mobile expo-sqlite,
 * Headless node:sqlite, Desktop Tauri Rust rusqlite).
 *
 * Strictly zero platform IO / Node / DOM dependencies.
 */

export type SqlParam = string | number | bigint | Uint8Array | null;
export type SqlParams = readonly SqlParam[];

export interface SqlRunResult {
  changes: number;
  lastInsertRowId: number | bigint;
}

export interface SqlStatement {
  sql: string;
  params?: SqlParams;
}

export type DbTarget = 'user' | 'words';
export type DbExecutorKind = 'expo-sqlite' | 'node-sqlite' | 'tauri-rusqlite';

export const TAURI_TX_READ_UNSUPPORTED = 'TAURI_TX_READ_UNSUPPORTED' as const;

export type MoraDbErrorCode =
  | typeof TAURI_TX_READ_UNSUPPORTED
  | 'DB_LOCKED'
  | 'SQL_ERROR'
  | 'INVALID_PARAM_TYPE'
  | 'SCHEMA_MISMATCH'
  | 'READONLY_TARGET';

export class MoraDbError extends Error {
  readonly code: MoraDbErrorCode;

  constructor(code: MoraDbErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'MoraDbError';
    this.code = code;
  }
}

/**
 * Write-only transaction surface shared across all three runtimes.
 * On Tauri Desktop, statements are collected and submitted in a single Rust IPC
 * `BEGIN IMMEDIATE ... COMMIT` batch; callers MUST NOT perform HTTP/TTS/file IO inside.
 */
export interface WriteTxExecutor {
  execute(sql: string, params?: SqlParams): Promise<SqlRunResult>;
  batch(stmts: readonly SqlStatement[]): Promise<SqlRunResult[]>;
}

/**
 * Full read-write transaction surface (supported by Mobile expo-sqlite and Node node:sqlite).
 */
export interface TxExecutor extends WriteTxExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T | null>;
}

/**
 * Unified cross-platform SQLite executor contract.
 */
export interface DbExecutor extends TxExecutor {
  readonly kind: DbExecutorKind;
  readonly target: DbTarget;

  /**
   * Recommended atomic write entry across all three platforms (`BEGIN IMMEDIATE` +
   * 3× BUSY/LOCKED jittered retries). Single IPC round-trip on Tauri Desktop.
   */
  atomicBatch(stmts: readonly SqlStatement[]): Promise<SqlRunResult[]>;

  /**
   * Restricted write-only transaction (`BEGIN IMMEDIATE` + retry).
   * Tauri collects statements and commits in a single IPC call.
   */
  writeTransaction<T>(fn: (tx: WriteTxExecutor) => Promise<T>): Promise<T>;

  /**
   * Full read-write transaction (Mobile expo-sqlite & Node node:sqlite).
   * Tauri adapter MUST reject with `MoraDbError('TAURI_TX_READ_UNSUPPORTED', ...)`.
   */
  transaction<T>(fn: (tx: TxExecutor) => Promise<T>): Promise<T>;

  /** Reads connection-local `PRAGMA data_version` for cross-process hot refresh (`0` on words.db). */
  getDataVersion(): Promise<number>;

  /** Releases database handles. */
  close(): Promise<void>;
}

/**
 * Connection-level PRAGMAs required on every `user.db` connection across all runtimes.
 */
export const USER_DB_INIT_PRAGMAS: readonly string[] = Object.freeze([
  'PRAGMA journal_mode = WAL;',
  'PRAGMA synchronous = NORMAL;',
  'PRAGMA busy_timeout = 5000;',
  'PRAGMA foreign_keys = ON;',
  'PRAGMA temp_store = MEMORY;',
]);

/**
 * Connection-level PRAGMAs for read-only `words.db` handles.
 */
export const WORDS_DB_INIT_PRAGMAS: readonly string[] = Object.freeze([
  'PRAGMA busy_timeout = 5000;',
  'PRAGMA temp_store = MEMORY;',
]);

/** Standard exponential backoff delays (ms) for `SQLITE_BUSY` / `SQLITE_LOCKED` retries. */
export const BUSY_RETRY_DELAYS_MS = Object.freeze([50, 150, 450] as const);
export const BUSY_RETRY_JITTER_RATIO = 0.25;

/**
 * Computes jittered retry delay (`baseMs * [0.75, 1.25]`) to prevent lock-step retry storms
 * between Tauri Desktop and headless `agent-bridge`.
 */
export function computeBusyRetryDelayMs(attempt: number, randomUnit = Math.random()): number {
  const base = BUSY_RETRY_DELAYS_MS[attempt];
  if (base === undefined) return 0;
  const clampedUnit = Math.min(1, Math.max(0, randomUnit));
  const multiplier = 1 - BUSY_RETRY_JITTER_RATIO + clampedUnit * (2 * BUSY_RETRY_JITTER_RATIO);
  return Math.round(base * multiplier);
}

/**
 * Helper for implementing `writeTransaction()` on platforms that commit via a single
 * `atomicBatch()` IPC call (such as Tauri Rust `rusqlite`).
 *
 * Buffers all `execute()` / `batch()` calls inside `fn` and submits them atomically once `fn`
 * resolves; if `fn` throws, nothing is committed.
 */
export async function runBufferedWriteTransaction<T>(
  commitBatch: (stmts: readonly SqlStatement[]) => Promise<SqlRunResult[]>,
  fn: (tx: WriteTxExecutor) => Promise<T>,
): Promise<T> {
  const buffered: SqlStatement[] = [];

  const tx: WriteTxExecutor = {
    async execute(sql: string, params?: SqlParams): Promise<SqlRunResult> {
      buffered.push(params === undefined ? { sql } : { sql, params });
      return { changes: 0, lastInsertRowId: 0 };
    },
    async batch(stmts: readonly SqlStatement[]): Promise<SqlRunResult[]> {
      for (const s of stmts) {
        buffered.push(s);
      }
      return stmts.map(() => ({ changes: 0, lastInsertRowId: 0 }));
    },
  };

  const result = await fn(tx);
  if (buffered.length > 0) {
    await commitBatch(buffered);
  }
  return result;
}
