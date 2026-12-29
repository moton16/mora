import {
  computeBusyRetryDelayMs,
  type DbExecutor,
  type DbTarget,
  initializeUserDb,
  MoraDbError,
  runBufferedWriteTransaction,
  type SqlParam,
  type SqlParams,
  type SqlRunResult,
  type SqlStatement,
  type TxExecutor,
  USER_DB_INIT_PRAGMAS,
  WORDS_DB_INIT_PRAGMAS,
  type WriteTxExecutor,
} from '@mora/core/db';
import type { SQLiteBindValue, SQLiteDatabase } from 'expo-sqlite';
import * as SQLite from 'expo-sqlite';

class AsyncMutex {
  private chain: Promise<void> = Promise.resolve();

  async run<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.chain;
    this.chain = prev.then(() => gate);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

function toExpoBindParams(params?: SqlParams): SQLiteBindValue[] {
  if (!params || params.length === 0) return [];
  return params.map((p: SqlParam) => {
    if (typeof p === 'bigint') return Number(p);
    return p;
  });
}

function isBusyError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(msg);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withBusyRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt <= 3; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (isBusyError(err) && attempt < 3) {
        const delay = computeBusyRetryDelayMs(attempt);
        await sleep(delay);
        continue;
      }
      if (isBusyError(err)) {
        throw new MoraDbError('DB_LOCKED', `SQLite busy retries exhausted: ${String(err)}`);
      }
      throw err;
    }
  }
  throw new MoraDbError('DB_LOCKED', 'SQLite busy retries exhausted');
}

/**
 * Contract C15 mobile SQLite adapter wrapping `expo-sqlite`.
 * Enforces WAL + synchronous=NORMAL + busy_timeout=5000 + foreign_keys=ON + temp_store=MEMORY
 * and serializes write transactions on the primary connection with `BEGIN IMMEDIATE`
 * (avoiding `withExclusiveTransactionAsync` temporary connections dropping foreign_keys PRAGMA).
 */
export class ExpoDbExecutor implements DbExecutor {
  readonly kind = 'expo-sqlite' as const;
  readonly target: DbTarget;
  private readonly db: SQLiteDatabase;
  private readonly writeLock = new AsyncMutex();

  private constructor(db: SQLiteDatabase, target: DbTarget) {
    this.db = db;
    this.target = target;
  }

  static async open(
    databaseName: string,
    target: DbTarget,
    directory?: string,
  ): Promise<ExpoDbExecutor> {
    const db = directory
      ? await SQLite.openDatabaseAsync(databaseName, {}, directory)
      : await SQLite.openDatabaseAsync(databaseName);

    const pragmas = target === 'user' ? USER_DB_INIT_PRAGMAS : WORDS_DB_INIT_PRAGMAS;
    for (const pragma of pragmas) {
      await db.execAsync(pragma);
    }

    const executor = new ExpoDbExecutor(db, target);
    if (target === 'user') {
      await initializeUserDb(executor);
    }
    return executor;
  }

  async query<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T[]> {
    const rows = await this.db.getAllAsync<T>(sql, toExpoBindParams(params));
    return rows;
  }

  async queryOne<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T | null> {
    const row = await this.db.getFirstAsync<T>(sql, toExpoBindParams(params));
    return row ?? null;
  }

  async execute(sql: string, params?: SqlParams): Promise<SqlRunResult> {
    if (this.target === 'words') {
      throw new MoraDbError('READONLY_TARGET', 'words.db is read-only');
    }
    return this.writeLock.run(() => this.executeUnlocked(sql, params));
  }

  async batch(stmts: readonly SqlStatement[]): Promise<SqlRunResult[]> {
    if (this.target === 'words') {
      throw new MoraDbError('READONLY_TARGET', 'words.db is read-only');
    }
    return this.writeLock.run(async () => {
      const results: SqlRunResult[] = [];
      for (const s of stmts) {
        results.push(await this.executeUnlocked(s.sql, s.params));
      }
      return results;
    });
  }

  async atomicBatch(stmts: readonly SqlStatement[]): Promise<SqlRunResult[]> {
    if (this.target === 'words') {
      throw new MoraDbError('READONLY_TARGET', 'words.db is read-only');
    }
    if (stmts.length === 0) return [];
    return this.writeLock.run(() =>
      withBusyRetry(async () => {
        await this.db.execAsync('BEGIN IMMEDIATE;');
        try {
          const results: SqlRunResult[] = [];
          for (const s of stmts) {
            results.push(await this.executeUnlocked(s.sql, s.params));
          }
          await this.db.execAsync('COMMIT;');
          return results;
        } catch (err) {
          await this.db.execAsync('ROLLBACK;').catch(() => undefined);
          throw err;
        }
      }),
    );
  }

  async writeTransaction<T>(fn: (tx: WriteTxExecutor) => Promise<T>): Promise<T> {
    if (this.target === 'words') {
      throw new MoraDbError('READONLY_TARGET', 'words.db is read-only');
    }
    return runBufferedWriteTransaction((stmts) => this.atomicBatch(stmts), fn);
  }

  async transaction<T>(fn: (tx: TxExecutor) => Promise<T>): Promise<T> {
    if (this.target === 'words') {
      throw new MoraDbError('READONLY_TARGET', 'words.db is read-only');
    }
    return this.writeLock.run(() =>
      withBusyRetry(async () => {
        await this.db.execAsync('BEGIN IMMEDIATE;');
        const tx: TxExecutor = {
          query: <R = Record<string, unknown>>(sql: string, params?: SqlParams) =>
            this.query<R>(sql, params),
          queryOne: <R = Record<string, unknown>>(sql: string, params?: SqlParams) =>
            this.queryOne<R>(sql, params),
          execute: (sql: string, params?: SqlParams) => this.executeUnlocked(sql, params),
          batch: async (stmts: readonly SqlStatement[]) => {
            const out: SqlRunResult[] = [];
            for (const s of stmts) {
              out.push(await this.executeUnlocked(s.sql, s.params));
            }
            return out;
          },
        };
        try {
          const result = await fn(tx);
          await this.db.execAsync('COMMIT;');
          return result;
        } catch (err) {
          await this.db.execAsync('ROLLBACK;').catch(() => undefined);
          throw err;
        }
      }),
    );
  }

  async getDataVersion(): Promise<number> {
    if (this.target === 'words') return 0;
    const row = await this.queryOne<{ data_version: number }>('PRAGMA data_version;');
    return Number(row?.data_version ?? 0);
  }

  async close(): Promise<void> {
    await this.db.closeAsync();
  }

  private async executeUnlocked(sql: string, params?: SqlParams): Promise<SqlRunResult> {
    const res = await this.db.runAsync(sql, toExpoBindParams(params));
    return {
      changes: res.changes,
      lastInsertRowId: res.lastInsertRowId,
    };
  }
}
