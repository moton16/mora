import {
  type DbExecutor,
  type DbTarget,
  MoraDbError,
  type MoraDbErrorCode,
  runBufferedWriteTransaction,
  type SqlParams,
  type SqlRunResult,
  type SqlStatement,
  TAURI_TX_READ_UNSUPPORTED,
  type TxExecutor,
  type WriteTxExecutor,
} from '@mora/core/db';
import {
  decodeRowBlobs,
  tauriDbAtomicBatch,
  tauriDbDataVersion,
  tauriDbExecute,
  tauriDbQuery,
} from './tauriBridge.ts';

export interface TauriDbInvoker {
  query(target: DbTarget, sql: string, params?: SqlParams): Promise<Record<string, unknown>[]>;
  execute(target: DbTarget, sql: string, params?: SqlParams): Promise<SqlRunResult>;
  atomicBatch(target: DbTarget, stmts: readonly SqlStatement[]): Promise<SqlRunResult[]>;
  getDataVersion(target: DbTarget): Promise<number>;
}

const DEFAULT_TAURI_INVOKER: TauriDbInvoker = {
  query: tauriDbQuery,
  execute: tauriDbExecute,
  atomicBatch: tauriDbAtomicBatch,
  getDataVersion: tauriDbDataVersion,
};

function wrapTauriDbError(err: unknown): MoraDbError {
  if (err instanceof MoraDbError) return err;
  if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
    const rawCode = String((err as { code: unknown }).code);
    const message = String((err as { message: unknown }).message);
    const allowed: MoraDbErrorCode[] = [
      TAURI_TX_READ_UNSUPPORTED,
      'DB_LOCKED',
      'SQL_ERROR',
      'INVALID_PARAM_TYPE',
      'SCHEMA_MISMATCH',
      'READONLY_TARGET',
    ];
    const code: MoraDbErrorCode = allowed.includes(rawCode as MoraDbErrorCode)
      ? (rawCode as MoraDbErrorCode)
      : 'SQL_ERROR';
    return new MoraDbError(code, message, { cause: err });
  }
  return new MoraDbError('SQL_ERROR', err instanceof Error ? err.message : String(err), {
    cause: err,
  });
}

/**
 * Windows Tauri 2 `DbExecutor` backed by custom Rust `rusqlite` IPC commands
 * (`db_query`, `db_execute`, `db_atomic_batch`, `db_data_version`).
 *
 * Strictly obeys contract C2:
 * - Single-IPC `BEGIN IMMEDIATE` atomic writes via `atomicBatch()` & `writeTransaction()`
 * - Rejects read-write `transaction()` with `TAURI_TX_READ_UNSUPPORTED`
 */
export class TauriDbExecutor implements DbExecutor {
  readonly kind = 'tauri-rusqlite' as const;
  readonly target: DbTarget;
  private readonly invoker: TauriDbInvoker;

  constructor(target: DbTarget, invoker: TauriDbInvoker = DEFAULT_TAURI_INVOKER) {
    this.target = target;
    this.invoker = invoker;
  }

  async query<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T[]> {
    try {
      const rows = await this.invoker.query(this.target, sql, params);
      return rows.map((r) => decodeRowBlobs<T>(r));
    } catch (err) {
      throw wrapTauriDbError(err);
    }
  }

  async queryOne<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows[0] ?? null;
  }

  async execute(sql: string, params?: SqlParams): Promise<SqlRunResult> {
    if (this.target === 'words') {
      throw new MoraDbError('READONLY_TARGET', 'words.db is read-only on Tauri Desktop');
    }
    try {
      return await this.invoker.execute(this.target, sql, params);
    } catch (err) {
      throw wrapTauriDbError(err);
    }
  }

  async batch(stmts: readonly SqlStatement[]): Promise<SqlRunResult[]> {
    return this.atomicBatch(stmts);
  }

  async atomicBatch(stmts: readonly SqlStatement[]): Promise<SqlRunResult[]> {
    if (this.target === 'words') {
      throw new MoraDbError('READONLY_TARGET', 'words.db is read-only on Tauri Desktop');
    }
    if (stmts.length === 0) return [];
    try {
      return await this.invoker.atomicBatch(this.target, stmts);
    } catch (err) {
      throw wrapTauriDbError(err);
    }
  }

  async writeTransaction<T>(fn: (tx: WriteTxExecutor) => Promise<T>): Promise<T> {
    if (this.target === 'words') {
      throw new MoraDbError('READONLY_TARGET', 'words.db is read-only on Tauri Desktop');
    }
    return runBufferedWriteTransaction((stmts) => this.atomicBatch(stmts), fn);
  }

  async transaction<T>(_fn: (tx: TxExecutor) => Promise<T>): Promise<T> {
    throw new MoraDbError(
      TAURI_TX_READ_UNSUPPORTED,
      'Tauri Rust rusqlite adapter does not support interactive read-write transactions; separate reads and commit writes via atomicBatch() or writeTransaction().',
    );
  }

  async getDataVersion(): Promise<number> {
    if (this.target === 'words') return 0;
    try {
      return await this.invoker.getDataVersion(this.target);
    } catch (err) {
      throw wrapTauriDbError(err);
    }
  }

  async close(): Promise<void> {
    // Rust AppState owns the SQLite connection lifetime for the desktop window.
  }
}
