import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  type DbExecutor,
  initializeUserDb,
  MoraDbError,
  type SqlParams,
  type SqlRunResult,
  type SqlStatement,
  TAURI_TX_READ_UNSUPPORTED,
  USER_DB_INIT_PRAGMAS,
} from '../db/index.ts';
import { revertAuditOperation } from './auditRevert.ts';
import type { WebDavTransport } from './contracts.ts';
import { DbSyncStoreAdapter } from './dbStoreAdapter.ts';
import { SyncEngine } from './engine.ts';
import { SYNC_PROTOCOL_VERSION, type SyncEventEnvelope } from './events.ts';
import { generateUuidV7, HlcClock, parseHlc } from './hlc.ts';

/**
 * Simulates a strict Tauri Rust `rusqlite` executor backed by an in-memory SQLite DB:
 * rejects `transaction()` with `TAURI_TX_READ_UNSUPPORTED` to verify `DbSyncStoreAdapter`
 * never depends on read-write transactions.
 */
function createTauriLikeMemoryExecutor(): DbExecutor {
  const db = new DatabaseSync(':memory:');
  for (const pragma of USER_DB_INIT_PRAGMAS) {
    db.exec(pragma);
  }
  const runStmt = (sql: string, params: SqlParams = []): SqlRunResult => {
    const stmt = db.prepare(sql);
    const res = stmt.run(...(params as (string | number | bigint | Uint8Array | null)[]));
    return {
      changes: Number(res.changes ?? 0),
      lastInsertRowId: Number(res.lastInsertRowid ?? 0),
    };
  };

  return {
    kind: 'tauri-rusqlite',
    target: 'user',
    async query<T = Record<string, unknown>>(sql: string, params: SqlParams = []): Promise<T[]> {
      return db
        .prepare(sql)
        .all(...(params as (string | number | bigint | Uint8Array | null)[])) as T[];
    },
    async queryOne<T = Record<string, unknown>>(
      sql: string,
      params: SqlParams = [],
    ): Promise<T | null> {
      const row = db
        .prepare(sql)
        .get(...(params as (string | number | bigint | Uint8Array | null)[])) as T | undefined;
      return row ?? null;
    },
    async execute(sql: string, params: SqlParams = []): Promise<SqlRunResult> {
      return runStmt(sql, params);
    },
    async batch(stmts: readonly SqlStatement[]): Promise<SqlRunResult[]> {
      return stmts.map((s) => runStmt(s.sql, s.params));
    },
    async atomicBatch(stmts: readonly SqlStatement[]): Promise<SqlRunResult[]> {
      db.exec('BEGIN IMMEDIATE;');
      try {
        const out = stmts.map((s) => runStmt(s.sql, s.params));
        db.exec('COMMIT;');
        return out;
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }
    },
    async writeTransaction() {
      throw new Error('not used in test');
    },
    async transaction() {
      throw new MoraDbError(TAURI_TX_READ_UNSUPPORTED, 'Tauri forbids read-write transaction');
    },
    async getDataVersion(): Promise<number> {
      const row = db.prepare('PRAGMA data_version;').get() as { data_version: number } | undefined;
      return Number(row?.data_version ?? 0);
    },
    async close(): Promise<void> {
      db.close();
    },
  };
}

function createInMemoryWebDav(): WebDavTransport {
  const files = new Map<string, { bytes: Uint8Array; etag: string }>();
  let ver = 0;
  return {
    async request(req): Promise<{
      status: number;
      headers: Record<string, string>;
      bodyBytes: Uint8Array;
    }> {
      const key = req.path.replace(/^\/+|\/+$/g, '');
      if (req.method === 'MKCOL') {
        return { status: 201, headers: {}, bodyBytes: new Uint8Array() };
      }
      if (req.method === 'HEAD') {
        const f = files.get(key);
        if (!f) return { status: 404, headers: {}, bodyBytes: new Uint8Array() };
        return {
          status: 200,
          headers: { 'content-length': String(f.bytes.byteLength), etag: f.etag },
          bodyBytes: new Uint8Array(),
        };
      }
      if (req.method === 'GET') {
        const f = files.get(key);
        if (!f) return { status: 404, headers: {}, bodyBytes: new Uint8Array() };
        if (req.headers?.['If-None-Match'] && req.headers['If-None-Match'] === f.etag) {
          return { status: 304, headers: { etag: f.etag }, bodyBytes: new Uint8Array() };
        }
        return { status: 200, headers: { etag: f.etag }, bodyBytes: f.bytes };
      }
      if (req.method === 'PUT') {
        const existing = files.get(key);
        if (req.headers?.['If-Match'] && existing && req.headers['If-Match'] !== existing.etag) {
          return { status: 412, headers: {}, bodyBytes: new Uint8Array() };
        }
        ver += 1;
        const etag = `"v${ver}"`;
        const bytes =
          typeof req.body === 'string'
            ? new TextEncoder().encode(req.body)
            : (req.body ?? new Uint8Array());
        files.set(key, { bytes: new Uint8Array(bytes), etag });
        return { status: 201, headers: { etag }, bodyBytes: new Uint8Array() };
      }
      return { status: 200, headers: {}, bodyBytes: new Uint8Array() };
    },
  };
}

describe('DbSyncStoreAdapter', () => {
  it('syncs review logs, cards, notes, and articles between two Tauri-like DBs without db.transaction()', async () => {
    const dbA = createTauriLikeMemoryExecutor();
    const dbB = createTauriLikeMemoryExecutor();
    await initializeUserDb(dbA);
    await initializeUserDb(dbB);

    const webdav = createInMemoryWebDav();
    const identityGzip = {
      compress: async (b: Uint8Array) => b,
      decompress: async (b: Uint8Array) => b,
    };

    const devA = 'win-aaaa1111';
    const devB = 'mob-bbbb2222';
    const now = 1_798_444_800_000;
    const clockA = new HlcClock(devA);

    const reviewEv: SyncEventEnvelope = {
      v: SYNC_PROTOCOL_VERSION,
      event_id: generateUuidV7(now),
      device_id: devA,
      seq: 1,
      type: 'review.logged',
      entity_type: 'card',
      entity_id: 'b:1042',
      hlc: clockA.tick(now),
      event_time: now,
      origin: 'user',
      payload: { rating: 3, used_hint: 0, mode: 'review', fuzz_offset_days: 0 },
    };
    const articleEv: SyncEventEnvelope = {
      v: SYNC_PROTOCOL_VERSION,
      event_id: generateUuidV7(now + 10),
      device_id: devA,
      seq: 2,
      type: 'article.upserted',
      entity_type: 'article',
      entity_id: 'art-sync-1',
      hlc: clockA.tick(now + 10),
      event_time: now + 10,
      origin: 'agent',
      payload: {
        id: 'art-sync-1',
        title: 'Synced Story',
        article_type: 'story',
        content_md: 'A synced deposit example.',
        target_word_ids_json: JSON.stringify(['b:1042']),
        is_read: 0,
        origin: 'agent',
        created_at: now + 10,
        updated_at: now + 10,
      },
    };

    for (const ev of [reviewEv, articleEv]) {
      const h = parseHlc(ev.hlc);
      await dbA.execute(
        `INSERT INTO sync_events (
          event_id, v, device_id, seq, type, entity_type, entity_id,
          hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?);`,
        [
          ev.event_id,
          ev.v,
          ev.device_id,
          ev.seq,
          ev.type,
          ev.entity_type,
          ev.entity_id,
          ev.hlc,
          h.ts,
          h.counter,
          ev.event_time,
          ev.origin,
          JSON.stringify(ev.payload),
          now,
          now,
        ],
      );
    }

    const engineA = new SyncEngine({
      deviceId: devA,
      transport: webdav,
      gzip: identityGzip,
      store: new DbSyncStoreAdapter(dbA),
      now: () => now + 1000,
    });
    const engineB = new SyncEngine({
      deviceId: devB,
      transport: webdav,
      gzip: identityGzip,
      store: new DbSyncStoreAdapter(dbB),
      now: () => now + 2000,
    });

    const pushRes = await engineA.sync({ direction: 'push', force: true });
    expect(pushRes.ok).toBe(true);
    expect(pushRes.pushed_events).toBe(2);

    const pullRes = await engineB.sync({ direction: 'pull', force: true });
    expect(pullRes.ok).toBe(true);
    expect(pullRes.pulled_events).toBe(2);

    const cardOnB = await dbB.queryOne<{ word_id: string; reps: number }>(
      `SELECT word_id, reps FROM fsrs_cards WHERE word_id = 'b:1042';`,
    );
    expect(cardOnB?.reps).toBe(1);

    const logOnB = await dbB.queryOne<{ word_id: string; rating: number }>(
      `SELECT word_id, rating FROM review_logs WHERE word_id = 'b:1042';`,
    );
    expect(logOnB?.rating).toBe(3);

    const articleOnB = await dbB.queryOne<{ id: string; title: string }>(
      `SELECT id, title FROM agent_articles WHERE id = 'art-sync-1';`,
    );
    expect(articleOnB?.title).toBe('Synced Story');

    // Second push on A must have 0 pending outbox & 0 frozen retries
    const secondPush = await engineA.sync({ direction: 'push', force: true });
    expect(secondPush.pushed_events).toBe(0);

    await dbA.close();
    await dbB.close();
  });

  it('performs cross-platform partial revert via atomicBatch while skipping user-reviewed cards', async () => {
    const db = createTauriLikeMemoryExecutor();
    await initializeUserDb(db);

    const agentDev = 'agent-11223344';
    const mobDev = 'mob-55667788';
    const baseMs = 1_798_500_000_000;
    const agentClock = new HlcClock(agentDev);
    const mobClock = new HlcClock(mobDev);
    const opId = 'op_test_partial_01';

    const ev1: SyncEventEnvelope = {
      v: SYNC_PROTOCOL_VERSION,
      event_id: generateUuidV7(baseMs),
      device_id: agentDev,
      seq: 1,
      type: 'card.mastered',
      entity_type: 'card',
      entity_id: 'b:1001',
      hlc: agentClock.tick(baseMs),
      event_time: baseMs,
      op_id: opId,
      origin: 'agent',
      payload: { source: 'agent_batch' },
    };
    const ev2: SyncEventEnvelope = {
      v: SYNC_PROTOCOL_VERSION,
      event_id: generateUuidV7(baseMs + 5),
      device_id: agentDev,
      seq: 2,
      type: 'card.mastered',
      entity_type: 'card',
      entity_id: 'b:1002',
      hlc: agentClock.tick(baseMs + 5),
      event_time: baseMs + 5,
      op_id: opId,
      origin: 'agent',
      payload: { source: 'agent_batch' },
    };
    // User later reviewed b:1002 -> must protect b:1002 during revert
    const userReview: SyncEventEnvelope = {
      v: SYNC_PROTOCOL_VERSION,
      event_id: generateUuidV7(baseMs + 2000),
      device_id: mobDev,
      seq: 1,
      type: 'review.logged',
      entity_type: 'card',
      entity_id: 'b:1002',
      hlc: mobClock.tick(baseMs + 2000),
      event_time: baseMs + 2000,
      origin: 'user',
      payload: { rating: 3, used_hint: 0, mode: 'review', fuzz_offset_days: 0 },
    };

    for (const ev of [ev1, ev2, userReview]) {
      const h = parseHlc(ev.hlc);
      await db.execute(
        `INSERT INTO sync_events (
          event_id, v, device_id, seq, type, entity_type, entity_id,
          hlc, hlc_ts, hlc_counter, event_time, op_id, origin, payload_json, applied_at, received_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?);`,
        [
          ev.event_id,
          ev.v,
          ev.device_id,
          ev.seq,
          ev.type,
          ev.entity_type,
          ev.entity_id,
          ev.hlc,
          h.ts,
          h.counter,
          ev.event_time,
          ev.op_id ?? null,
          ev.origin,
          JSON.stringify(ev.payload),
          baseMs,
          baseMs,
        ],
      );
    }

    await db.execute(
      `INSERT INTO fsrs_cards (word_id, state, is_mastered, updated_at) VALUES ('b:1001', 0, 1, ?), ('b:1002', 2, 1, ?);`,
      [baseMs, baseMs + 2000],
    );
    await db.execute(
      `INSERT INTO agent_audit_logs (
        op_id, tool_name, device_id, reason, summary, before_snapshot_json, after_snapshot_json,
        affected_event_ids_json, affected_entity_ids_json, revert_status, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,'active',?);`,
      [
        opId,
        'mora_batch_master',
        agentDev,
        'skip easy words',
        '批量标熟 2 个基础词',
        '{}',
        '{}',
        JSON.stringify([ev1.event_id, ev2.event_id]),
        JSON.stringify(['b:1001', 'b:1002']),
        baseMs,
      ],
    );

    const res = await revertAuditOperation(db, {
      deviceId: mobDev,
      clock: mobClock,
      seq: 2,
      opId,
      nowMs: baseMs + 5000,
    });

    expect(res.ok).toBe(true);
    expect(res.status).toBe('partial');
    expect(res.revertedCount).toBe(1);
    expect(res.skippedCount).toBe(1);

    const card1 = await db.queryOne<{ is_mastered: number }>(
      `SELECT is_mastered FROM fsrs_cards WHERE word_id = 'b:1001';`,
    );
    const card2 = await db.queryOne<{ is_mastered: number }>(
      `SELECT is_mastered FROM fsrs_cards WHERE word_id = 'b:1002';`,
    );
    expect(card1?.is_mastered).toBe(0);
    expect(card2?.is_mastered).toBe(1);

    await db.close();
  });
});
