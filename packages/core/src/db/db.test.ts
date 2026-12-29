import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  fnv1a32,
  isBuiltinWordId,
  isCustomWordId,
  isGlobalWordId,
  isValidDeviceId,
  makeBuiltinWordId,
  makeCustomWordId,
  normalizeLemma,
  parseBuiltinWordId,
  sha256Hex,
} from '../domain/index.ts';
import {
  computeBusyRetryDelayMs,
  type DbExecutor,
  initializeUserDb,
  MoraDbError,
  runBufferedWriteTransaction,
  type SqlParams,
  type SqlRunResult,
  type SqlStatement,
  TAURI_TX_READ_UNSUPPORTED,
  type TxExecutor,
  USER_DB_INIT_PRAGMAS,
  USER_DB_SCHEMA_VERSION,
  USER_DB_TABLE_NAMES,
  WORDS_DB_INIT_PRAGMAS,
  type WriteTxExecutor,
} from './index.ts';

function toSqliteValues(params?: SqlParams): SQLInputValue[] {
  return (params ?? []).map((p) => p as SQLInputValue);
}

/**
 * Test-only in-memory Node 24 `node:sqlite` DbExecutor adapter used to verify
 * real SQLite DDL execution, CHECK constraints, and transaction semantics.
 */
function createInMemorySqliteExecutor(
  kind: 'node-sqlite' | 'tauri-rusqlite' = 'node-sqlite',
  target: 'user' | 'words' = 'user',
): DbExecutor {
  const raw = new DatabaseSync(':memory:');
  if (target === 'user') {
    for (const pragma of USER_DB_INIT_PRAGMAS) {
      raw.exec(pragma);
    }
  } else {
    for (const pragma of WORDS_DB_INIT_PRAGMAS) {
      raw.exec(pragma);
    }
  }

  const runExec = (sql: string, params?: SqlParams): SqlRunResult => {
    const stmt = raw.prepare(sql);
    const res = stmt.run(...toSqliteValues(params));
    return {
      changes: Number(res.changes),
      lastInsertRowId: Number(res.lastInsertRowid),
    };
  };

  const runQuery = <T = Record<string, unknown>>(sql: string, params?: SqlParams): T[] => {
    const stmt = raw.prepare(sql);
    return stmt.all(...toSqliteValues(params)) as T[];
  };

  const executor: DbExecutor = {
    kind,
    target,
    async query<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T[]> {
      return runQuery<T>(sql, params);
    },
    async queryOne<T = Record<string, unknown>>(
      sql: string,
      params?: SqlParams,
    ): Promise<T | null> {
      const rows = runQuery<T>(sql, params);
      return rows[0] ?? null;
    },
    async execute(sql: string, params?: SqlParams): Promise<SqlRunResult> {
      return runExec(sql, params);
    },
    async batch(stmts: readonly SqlStatement[]): Promise<SqlRunResult[]> {
      return stmts.map((s) => runExec(s.sql, s.params));
    },
    async atomicBatch(stmts: readonly SqlStatement[]): Promise<SqlRunResult[]> {
      raw.exec('BEGIN IMMEDIATE;');
      try {
        const results = stmts.map((s) => runExec(s.sql, s.params));
        raw.exec('COMMIT;');
        return results;
      } catch (err) {
        raw.exec('ROLLBACK;');
        throw err;
      }
    },
    async writeTransaction<T>(fn: (tx: WriteTxExecutor) => Promise<T>): Promise<T> {
      return runBufferedWriteTransaction((stmts) => executor.atomicBatch(stmts), fn);
    },
    async transaction<T>(fn: (tx: TxExecutor) => Promise<T>): Promise<T> {
      if (kind === 'tauri-rusqlite') {
        throw new MoraDbError(
          TAURI_TX_READ_UNSUPPORTED,
          'Desktop Tauri adapter forbids JS-held read-write transactions; use atomicBatch or Rust command',
        );
      }
      raw.exec('BEGIN IMMEDIATE;');
      try {
        const result = await fn(executor);
        raw.exec('COMMIT;');
        return result;
      } catch (err) {
        raw.exec('ROLLBACK;');
        throw err;
      }
    },
    async getDataVersion(): Promise<number> {
      if (target === 'words') return 0;
      const row = runQuery<{ data_version: number }>('PRAGMA data_version;')[0];
      return Number(row?.data_version ?? 0);
    },
    async close(): Promise<void> {
      raw.close();
    },
  };

  return executor;
}

describe('domain hash & global word_id contracts', () => {
  it('matches Node crypto SHA-256 on NIST vectors and Unicode text', () => {
    const vectors = ['', 'abc', 'heteroscedasticity', '安华/词拍 Mora 2026', 'a'.repeat(1000)];
    for (const input of vectors) {
      const expected = createHash('sha256').update(input, 'utf8').digest('hex');
      expect(sha256Hex(input)).toBe(expected);
    }
    expect(fnv1a32('word:6109:us')).toBeTypeOf('number');
    expect(fnv1a32('word:6109:us')).toBe(fnv1a32('word:6109:us'));
  });

  it('normalizes lemmas and converges custom word_id deterministically across devices', () => {
    expect(normalizeLemma('  Hetero\t  Scedasticity  ')).toBe('hetero scedasticity');

    const bId = makeBuiltinWordId(6109);
    expect(bId).toBe('b:6109');
    expect(isBuiltinWordId(bId)).toBe(true);
    expect(isGlobalWordId(bId)).toBe(true);
    expect(parseBuiltinWordId(bId)).toBe(6109);

    const c1 = makeCustomWordId('  Heteroscedasticity ');
    const c2 = makeCustomWordId('heteroscedasticity');
    expect(c1).toBe(c2);
    expect(isCustomWordId(c1)).toBe(true);
    expect(isGlobalWordId(c1)).toBe(true);
    expect(c1).toMatch(/^c:[0-9a-f]{12}$/);

    expect(isValidDeviceId('mob-a1b2c3d4')).toBe(true);
    expect(isValidDeviceId('agent-11223344')).toBe(true);
    expect(isValidDeviceId('BAD_ID')).toBe(false);
    expect(isValidDeviceId('../escape')).toBe(false);
  });
});

describe('DbExecutor contracts & user.db v1 DDL', () => {
  it('executes full user.db DDL cleanly in real SQLite and verifies all 16 tables + locked columns', async () => {
    const db = createInMemorySqliteExecutor('node-sqlite', 'user');
    try {
      const first = await initializeUserDb(db);
      expect(first).toEqual({
        previousVersion: 0,
        currentVersion: USER_DB_SCHEMA_VERSION,
        migrated: true,
      });

      // Idempotent second call
      const second = await initializeUserDb(db);
      expect(second.migrated).toBe(false);

      const tables = await db.query<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;",
      );
      const actualNames = tables.map((t) => t.name).sort();
      const expectedNames = [...USER_DB_TABLE_NAMES].sort();
      expect(actualNames).toEqual(expectedNames);
      expect(actualNames).toHaveLength(16);

      // Contract C3: agent_audit_logs strictly locked at 13 columns
      const auditCols = await db.query<{ name: string }>('PRAGMA table_info(agent_audit_logs);');
      expect(auditCols.map((c) => c.name)).toEqual([
        'op_id',
        'tool_name',
        'device_id',
        'reason',
        'summary',
        'before_snapshot_json',
        'after_snapshot_json',
        'affected_event_ids_json',
        'affected_entity_ids_json',
        'revert_status',
        'revert_summary_json',
        'reverted_at',
        'created_at',
      ]);

      // Contract C1: sync_events uses v / hlc / hlc_ts / hlc_counter
      const syncCols = await db.query<{ name: string }>('PRAGMA table_info(sync_events);');
      const syncColNames = syncCols.map((c) => c.name);
      expect(syncColNames).toContain('v');
      expect(syncColNames).toContain('hlc');
      expect(syncColNames).toContain('hlc_ts');
      expect(syncColNames).toContain('hlc_counter');
      expect(syncColNames).not.toContain('schema_ver');

      // Contract B1: user_notes conflict fields & agent_articles independent read_hlc
      const noteCols = (await db.query<{ name: string }>('PRAGMA table_info(user_notes);')).map(
        (c) => c.name,
      );
      expect(noteCols).toEqual(
        expect.arrayContaining(['base_hlc', 'content_sha256', 'conflict_of_id', 'last_event_id']),
      );
      const articleCols = (
        await db.query<{ name: string }>('PRAGMA table_info(agent_articles);')
      ).map((c) => c.name);
      expect(articleCols).toContain('read_hlc');

      // Verify CHECK constraints and TEXT word_id support ("b:*" and "c:*")
      await db.writeTransaction(async (tx) => {
        await tx.execute(
          'INSERT INTO fsrs_cards (word_id, state, stability, difficulty) VALUES (?, ?, ?, ?);',
          ['b:1042', 2, 12.5, 4.8],
        );
        await tx.execute(
          'INSERT INTO fsrs_cards (word_id, state, stability, difficulty) VALUES (?, ?, ?, ?);',
          [makeCustomWordId('heteroscedasticity'), 0, 0, 0],
        );
      });
      const countRow = await db.queryOne<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM fsrs_cards;',
      );
      expect(countRow?.cnt).toBe(2);

      // Invalid state should fail CHECK constraint
      await expect(
        db.execute('INSERT INTO fsrs_cards (word_id, state) VALUES (?, ?);', ['b:999', 9]),
      ).rejects.toThrow();

      // Buffered writeTransaction must NOT commit anything if callback throws
      await expect(
        db.writeTransaction(async (tx) => {
          await tx.execute('INSERT INTO fsrs_cards (word_id, state) VALUES (?, ?);', ['b:555', 0]);
          throw new Error('abort mid-transaction');
        }),
      ).rejects.toThrow('abort mid-transaction');
      expect(
        await db.queryOne('SELECT word_id FROM fsrs_cards WHERE word_id = ?;', ['b:555']),
      ).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('enforces Tauri read-tx error, readonly words target guard, and busy retry jitter bounds', async () => {
    const tauriDb = createInMemorySqliteExecutor('tauri-rusqlite', 'user');
    const wordsDb = createInMemorySqliteExecutor('node-sqlite', 'words');
    try {
      await expect(tauriDb.transaction(async (tx) => tx.query('SELECT 1;'))).rejects.toMatchObject({
        code: TAURI_TX_READ_UNSUPPORTED,
      });

      await expect(initializeUserDb(wordsDb)).rejects.toMatchObject({ code: 'READONLY_TARGET' });
      expect(await wordsDb.getDataVersion()).toBe(0);

      // Jitter bounds: [0.75, 1.25] * [50, 150, 450]
      expect(computeBusyRetryDelayMs(0, 0)).toBe(38);
      expect(computeBusyRetryDelayMs(0, 1)).toBe(63);
      expect(computeBusyRetryDelayMs(1, 0.5)).toBe(150);
      expect(computeBusyRetryDelayMs(2, 0)).toBe(338);
      expect(computeBusyRetryDelayMs(2, 1)).toBe(563);
      expect(computeBusyRetryDelayMs(3, 0.5)).toBe(0);
    } finally {
      await tauriDb.close();
      await wordsDb.close();
    }
  });
});

describe('@mora/core zero-platform-dependency boundary guard', () => {
  it('contains zero Node builtins, React/RN/Expo/Tauri imports, DOM globals, or bare DefaultScheduler calls', () => {
    const coreSrcDir = join(dirname(fileURLToPath(import.meta.url)), '..');
    const forbiddenPatterns: Array<{ label: string; regex: RegExp }> = [
      { label: 'node:* import', regex: /from\s+['"]node:/ },
      { label: 'react import', regex: /from\s+['"]react(-native)?['"]/ },
      { label: 'expo import', regex: /from\s+['"]expo/ },
      { label: 'tauri import', regex: /from\s+['"]@tauri-apps\// },
      { label: 'bare DefaultScheduler()', regex: /\bDefaultScheduler\s*\(/ },
      { label: 'DOM document/window', regex: /\b(window|document)\./ },
    ];

    const collectSourceFiles = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          out.push(...collectSourceFiles(full));
        } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
          out.push(full);
        }
      }
      return out;
    };

    const files = collectSourceFiles(coreSrcDir);
    expect(files.length).toBeGreaterThanOrEqual(15);

    for (const filePath of files) {
      const rawSrc = readFileSync(filePath, 'utf8');
      // Strip block & line comments so JSDoc explanations do not trip code import/call checks
      const codeOnly = rawSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const rule of forbiddenPatterns) {
        expect(codeOnly, `${filePath} violated boundary rule: ${rule.label}`).not.toMatch(
          rule.regex,
        );
      }
    }
  });
});
