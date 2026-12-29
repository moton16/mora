import fs from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  computeBusyRetryDelayMs,
  type DbExecutor,
  type DbTarget,
  initializeUserDb,
  MoraDbError,
  type SqlParam,
  type SqlParams,
  type SqlRunResult,
  type SqlStatement,
  type TxExecutor,
  USER_DB_INIT_PRAGMAS,
  WORDS_DB_INIT_PRAGMAS,
  type WriteTxExecutor,
} from '@mora/core/db';

function toNodeSqliteParams(params?: SqlParams): SQLInputValue[] {
  if (!params || params.length === 0) return [];
  return params.map((p: SqlParam) => {
    if (p === undefined) return null;
    if (p instanceof Uint8Array) return p;
    return p;
  });
}

function isSqliteBusyError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('SQLITE_BUSY') ||
    msg.includes('SQLITE_LOCKED') ||
    msg.includes('database is locked')
  );
}

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

/**
 * Node 24 native `node:sqlite` implementation of `@mora/core/db` `DbExecutor`.
 * Enforces WAL, busy_timeout=5000, foreign_keys=ON, `BEGIN IMMEDIATE` write locks,
 * and 3x jittered backoff retries for safe co-access alongside Windows Tauri Desktop.
 */
export class NodeSqliteExecutor implements DbExecutor {
  readonly kind = 'node-sqlite' as const;
  readonly target: DbTarget;
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(filePath: string, target: DbTarget, options: { readOnly?: boolean } = {}) {
    this.target = target;
    const readOnly = options.readOnly ?? target === 'words';
    this.db = new DatabaseSync(filePath, {
      readOnly,
      timeout: 5000,
      enableForeignKeyConstraints: true,
    });
    const pragmas = target === 'user' ? USER_DB_INIT_PRAGMAS : WORDS_DB_INIT_PRAGMAS;
    for (const p of pragmas) {
      if (readOnly && p.includes('journal_mode')) continue;
      this.db.exec(p);
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new MoraDbError('SQL_ERROR', `Database (${this.target}) is already closed`);
    }
  }

  async query<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T[]> {
    this.assertOpen();
    const stmt = this.db.prepare(sql);
    const args = toNodeSqliteParams(params);
    return stmt.all(...args) as T[];
  }

  async queryOne<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T | null> {
    this.assertOpen();
    const stmt = this.db.prepare(sql);
    const args = toNodeSqliteParams(params);
    const row = stmt.get(...args) as T | undefined;
    return row ?? null;
  }

  async execute(sql: string, params?: SqlParams): Promise<SqlRunResult> {
    this.assertOpen();
    if (this.target === 'words') {
      throw new MoraDbError('READONLY_TARGET', 'words.db is strictly read-only');
    }
    const stmt = this.db.prepare(sql);
    const args = toNodeSqliteParams(params);
    const info = stmt.run(...args);
    return {
      changes: Number(info.changes),
      lastInsertRowId: info.lastInsertRowid,
    };
  }

  async batch(stmts: readonly SqlStatement[]): Promise<SqlRunResult[]> {
    return this.atomicBatch(stmts);
  }

  private runWithImmediateRetry<T>(fn: () => T): T {
    this.assertOpen();
    for (let attempt = 0; attempt <= 3; attempt++) {
      try {
        this.db.exec('BEGIN IMMEDIATE;');
        try {
          const out = fn();
          this.db.exec('COMMIT;');
          return out;
        } catch (inner) {
          try {
            this.db.exec('ROLLBACK;');
          } catch {
            // ignore rollback error
          }
          throw inner;
        }
      } catch (err) {
        if (isSqliteBusyError(err) && attempt < 3) {
          sleepSync(computeBusyRetryDelayMs(attempt));
          continue;
        }
        if (isSqliteBusyError(err)) {
          throw new MoraDbError('DB_LOCKED', 'SQLite database remained locked after 3 retries', {
            cause: err,
          });
        }
        throw err;
      }
    }
    throw new MoraDbError('DB_LOCKED', 'SQLite retry loop exhausted');
  }

  async atomicBatch(stmts: readonly SqlStatement[]): Promise<SqlRunResult[]> {
    if (this.target === 'words') {
      throw new MoraDbError('READONLY_TARGET', 'words.db is strictly read-only');
    }
    if (stmts.length === 0) return [];
    return this.runWithImmediateRetry(() => {
      const results: SqlRunResult[] = [];
      for (const s of stmts) {
        const stmt = this.db.prepare(s.sql);
        const args = toNodeSqliteParams(s.params);
        const info = stmt.run(...args);
        results.push({
          changes: Number(info.changes),
          lastInsertRowId: info.lastInsertRowid,
        });
      }
      return results;
    });
  }

  async writeTransaction<T>(fn: (tx: WriteTxExecutor) => Promise<T>): Promise<T> {
    return this.transaction(fn);
  }

  async transaction<T>(fn: (tx: TxExecutor) => Promise<T>): Promise<T> {
    this.assertOpen();
    if (this.target === 'words') {
      throw new MoraDbError('READONLY_TARGET', 'words.db is strictly read-only');
    }
    for (let attempt = 0; attempt <= 3; attempt++) {
      try {
        this.db.exec('BEGIN IMMEDIATE;');
        break;
      } catch (err) {
        if (isSqliteBusyError(err) && attempt < 3) {
          sleepSync(computeBusyRetryDelayMs(attempt));
          continue;
        }
        if (isSqliteBusyError(err)) {
          throw new MoraDbError('DB_LOCKED', 'SQLite database remained locked after 3 retries', {
            cause: err,
          });
        }
        throw err;
      }
    }

    const tx: TxExecutor = {
      query: (sql, params) => this.query(sql, params),
      queryOne: (sql, params) => this.queryOne(sql, params),
      execute: (sql, params) => this.execute(sql, params),
      batch: async (stmts) => {
        const out: SqlRunResult[] = [];
        for (const s of stmts) {
          out.push(await this.execute(s.sql, s.params));
        }
        return out;
      },
    };

    try {
      const res = await fn(tx);
      this.db.exec('COMMIT;');
      return res;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  async getDataVersion(): Promise<number> {
    this.assertOpen();
    if (this.target === 'words') return 0;
    const row = this.db.prepare('PRAGMA data_version;').get() as
      | { data_version?: number }
      | undefined;
    return Number(row?.data_version ?? 0);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

export interface MoraDatabaseHandles {
  userDb: NodeSqliteExecutor;
  wordsDb: NodeSqliteExecutor | null;
  close(): Promise<void>;
}

export async function openMoraDatabases(paths: {
  userDbPath: string;
  wordsDbPath: string;
}): Promise<MoraDatabaseHandles> {
  const userDb = new NodeSqliteExecutor(paths.userDbPath, 'user', { readOnly: false });
  await initializeUserDb(userDb);

  const wordsDb = fs.existsSync(paths.wordsDbPath)
    ? new NodeSqliteExecutor(paths.wordsDbPath, 'words', { readOnly: true })
    : null;

  return {
    userDb,
    wordsDb,
    async close() {
      await userDb.close();
      if (wordsDb) await wordsDb.close();
    },
  };
}
