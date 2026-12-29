import zlib from 'node:zlib';
import { type DeviceId, type GlobalWordId, isGlobalWordId } from '@mora/core/domain';
import type { MoraFsrsCard } from '@mora/core/fsrs';
import {
  type EntityType,
  type ExtendedSyncStoreAdapter,
  type GzipCodec,
  type OutboxFrozenSegment,
  parseHlc,
  type SyncCursor,
  type SyncEventEnvelope,
  type SyncEventType,
  type SyncOrigin,
  type WebDavTransport,
} from '@mora/core/sync';
import type { NodeSqliteExecutor } from '../db/nodeSqliteExecutor.ts';
import type { UserRepo } from '../db/userRepo.ts';

export class NodeWebDavTransport implements WebDavTransport {
  private readonly baseUrl: string;
  private readonly authHeader: string;

  constructor(options: { baseUrl: string; username: string; password: string }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    const token = Buffer.from(`${options.username}:${options.password}`, 'utf8').toString('base64');
    this.authHeader = `Basic ${token}`;
  }

  async request(req: {
    method: 'OPTIONS' | 'PROPFIND' | 'MKCOL' | 'HEAD' | 'GET' | 'PUT' | 'DELETE';
    path: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
    timeoutMs?: number;
  }): Promise<{ status: number; headers: Record<string, string>; bodyBytes: Uint8Array }> {
    const cleanPath = req.path.replace(/^\/+/, '');
    const url = `${this.baseUrl}/${cleanPath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? 15_000);

    try {
      const headers: Record<string, string> = {
        Authorization: this.authHeader,
        'Accept-Encoding': 'identity',
        ...req.headers,
      };
      let fetchBody: BodyInit | undefined;
      if (typeof req.body === 'string') {
        fetchBody = req.body;
      } else if (req.body instanceof Uint8Array) {
        fetchBody = new Uint8Array(req.body);
      }

      const res = await fetch(url, {
        method: req.method,
        headers,
        body: fetchBody,
        signal: controller.signal,
      });

      const outHeaders: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        outHeaders[k.toLowerCase()] = v;
      });
      const buf = new Uint8Array(await res.arrayBuffer());
      return { status: res.status, headers: outHeaders, bodyBytes: buf };
    } finally {
      clearTimeout(timer);
    }
  }
}

export class NodeGzipCodec implements GzipCodec {
  async compress(raw: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(zlib.gzipSync(raw, { level: 6 }));
  }

  async decompress(gz: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(zlib.gunzipSync(gz));
  }
}

export class NodeLocalStoreAdapter implements ExtendedSyncStoreAdapter {
  private readonly db: NodeSqliteExecutor;
  private readonly userRepo: UserRepo;

  constructor(db: NodeSqliteExecutor, userRepo: UserRepo) {
    this.db = db;
    this.userRepo = userRepo;
  }

  async getUnpushedEvents(deviceId: DeviceId, limit: number): Promise<SyncEventEnvelope[]> {
    const rows = await this.db.query<{
      event_id: string;
      v: number;
      device_id: string;
      seq: number;
      type: SyncEventType;
      entity_type: EntityType;
      entity_id: string;
      hlc: string;
      event_time: number;
      op_id: string | null;
      batch_id: string | null;
      origin: SyncOrigin;
      payload_json: string;
    }>(
      `SELECT event_id, v, device_id, seq, type, entity_type, entity_id,
              hlc, event_time, op_id, batch_id, origin, payload_json
       FROM sync_events
       WHERE device_id = ? AND pushed_segment_id IS NULL
       ORDER BY seq ASC
       LIMIT ?;`,
      [deviceId, limit],
    );
    return rows.map((r) => ({
      v: 1 as const,
      event_id: r.event_id,
      device_id: r.device_id,
      seq: r.seq,
      type: r.type,
      entity_type: r.entity_type,
      entity_id: r.entity_id,
      hlc: r.hlc,
      event_time: r.event_time,
      ...(r.op_id ? { op_id: r.op_id } : {}),
      ...(r.batch_id ? { batch_id: r.batch_id } : {}),
      origin: r.origin,
      payload: JSON.parse(r.payload_json),
    }));
  }

  async getPendingOutboxCount(deviceId: DeviceId): Promise<number> {
    const row = await this.db.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM sync_events WHERE device_id = ? AND pushed_segment_id IS NULL;`,
      [deviceId],
    );
    return Number(row?.cnt ?? 0);
  }

  async insertIncomingEvents(
    events: SyncEventEnvelope[],
  ): Promise<{ inserted: number; dirtyWordIds: GlobalWordId[] }> {
    if (events.length === 0) return { inserted: 0, dirtyWordIds: [] };
    const now = Date.now();
    const dirty = new Set<GlobalWordId>();
    let inserted = 0;

    await this.db.transaction(async (tx) => {
      for (const ev of events) {
        const parsed = parseHlc(ev.hlc);
        const res = await tx.execute(
          `INSERT OR IGNORE INTO sync_events (
            event_id, v, device_id, seq, type, entity_type, entity_id,
            hlc, hlc_ts, hlc_counter, event_time, op_id, batch_id, origin,
            payload_json, pushed_segment_id, applied_at, received_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'remote',?,?);`,
          [
            ev.event_id,
            ev.v,
            ev.device_id,
            ev.seq,
            ev.type,
            ev.entity_type,
            ev.entity_id,
            ev.hlc,
            parsed.ts,
            parsed.counter,
            ev.event_time,
            ev.op_id ?? null,
            ev.batch_id ?? null,
            ev.origin,
            JSON.stringify(ev.payload),
            now,
            now,
          ],
        );
        if (res.changes > 0) {
          inserted += 1;
          if (ev.entity_type === 'card' && isGlobalWordId(ev.entity_id)) {
            dirty.add(ev.entity_id);
          } else if (ev.type === 'schedule.flattened' || ev.type === 'schedule.break_applied') {
            const p = ev.payload as { adjustments?: Array<{ word_id: GlobalWordId }> };
            for (const a of p?.adjustments ?? []) {
              if (isGlobalWordId(a.word_id)) {
                dirty.add(a.word_id);
                await tx.execute(
                  `INSERT OR IGNORE INTO sync_schedule_targets (event_id, word_id) VALUES (?, ?);`,
                  [ev.event_id, a.word_id],
                );
              }
            }
          }
        }
      }
    });

    return { inserted, dirtyWordIds: Array.from(dirty) };
  }

  async markEventsPushed(eventIds: string[], segmentId: string): Promise<void> {
    if (eventIds.length === 0) return;
    const placeholders = eventIds.map(() => '?').join(',');
    await this.db.execute(
      `UPDATE sync_events SET pushed_segment_id = ? WHERE event_id IN (${placeholders});`,
      [segmentId, ...eventIds],
    );
  }

  async getCardEventsForWords(
    wordIds: GlobalWordId[],
  ): Promise<Map<GlobalWordId, SyncEventEnvelope[]>> {
    return this.userRepo.getCardEventsForWords(wordIds);
  }

  async getAllEvents(): Promise<SyncEventEnvelope[]> {
    return this.userRepo.getAllControlEvents();
  }

  async applyReducedCards(cards: MoraFsrsCard[]): Promise<void> {
    if (cards.length === 0) return;
    await this.db.atomicBatch(
      cards.map((c) => ({
        sql: `INSERT INTO fsrs_cards (
          word_id, state, due_at, stability, difficulty, reps, lapses, last_review_at,
          is_mastered, is_starred, is_leech, boost_until, due_override_event_id,
          last_hlc, last_event_id, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(word_id) DO UPDATE SET
          state = excluded.state,
          due_at = excluded.due_at,
          stability = excluded.stability,
          difficulty = excluded.difficulty,
          reps = excluded.reps,
          lapses = excluded.lapses,
          last_review_at = excluded.last_review_at,
          is_mastered = excluded.is_mastered,
          is_starred = excluded.is_starred,
          is_leech = excluded.is_leech,
          boost_until = excluded.boost_until,
          due_override_event_id = excluded.due_override_event_id,
          last_hlc = excluded.last_hlc,
          last_event_id = excluded.last_event_id,
          updated_at = excluded.updated_at;`,
        params: [
          c.word_id,
          c.state,
          c.due_at,
          c.stability,
          c.difficulty,
          c.reps,
          c.lapses,
          c.last_review_at,
          c.is_mastered,
          c.is_starred,
          c.is_leech,
          c.boost_until,
          c.due_override_event_id,
          c.last_hlc,
          c.last_event_id,
          c.updated_at,
        ],
      })),
    );
  }

  async getFrozenSegments(deviceId: DeviceId): Promise<OutboxFrozenSegment[]> {
    return this.db.query<OutboxFrozenSegment>(
      `SELECT segment_id, device_id, seg_seq, remote_path, min_event_seq, max_event_seq,
              event_count, bytes_gz, sha256, status, created_at, updated_at
       FROM sync_outbox_segments
       WHERE device_id = ? AND status != 'head_updated'
       ORDER BY seg_seq ASC;`,
      [deviceId],
    );
  }

  async getFrozenSegmentEvents(segmentId: string): Promise<SyncEventEnvelope[]> {
    const rows = await this.db.query<{
      event_id: string;
      v: number;
      device_id: string;
      seq: number;
      type: SyncEventType;
      entity_type: EntityType;
      entity_id: string;
      hlc: string;
      event_time: number;
      op_id: string | null;
      batch_id: string | null;
      origin: SyncOrigin;
      payload_json: string;
    }>(
      `SELECT event_id, v, device_id, seq, type, entity_type, entity_id,
              hlc, event_time, op_id, batch_id, origin, payload_json
       FROM sync_events
       WHERE pushed_segment_id = ?
       ORDER BY seq ASC;`,
      [segmentId],
    );
    return rows.map((r) => ({
      v: 1 as const,
      event_id: r.event_id,
      device_id: r.device_id,
      seq: r.seq,
      type: r.type,
      entity_type: r.entity_type,
      entity_id: r.entity_id,
      hlc: r.hlc,
      event_time: r.event_time,
      ...(r.op_id ? { op_id: r.op_id } : {}),
      ...(r.batch_id ? { batch_id: r.batch_id } : {}),
      origin: r.origin,
      payload: JSON.parse(r.payload_json),
    }));
  }

  async saveFrozenSegment(seg: OutboxFrozenSegment, eventIds: string[]): Promise<void> {
    const stmts = [
      {
        sql: `INSERT OR REPLACE INTO sync_outbox_segments (
          segment_id, device_id, seg_seq, remote_path, min_event_seq, max_event_seq,
          event_count, bytes_gz, sha256, status, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?);`,
        params: [
          seg.segment_id,
          seg.device_id,
          seg.seg_seq,
          seg.remote_path,
          seg.min_event_seq,
          seg.max_event_seq,
          seg.event_count,
          seg.bytes_gz,
          seg.sha256,
          seg.status,
          seg.created_at,
          seg.updated_at,
        ],
      },
      ...(eventIds.length > 0
        ? [
            {
              sql: `UPDATE sync_events SET pushed_segment_id = ? WHERE event_id IN (${eventIds.map(() => '?').join(',')});`,
              params: [seg.segment_id, ...eventIds],
            },
          ]
        : []),
    ];
    await this.db.atomicBatch(stmts);
  }

  async updateFrozenSegmentStatus(
    segmentId: string,
    status: OutboxFrozenSegment['status'],
    updatedAt: number,
  ): Promise<void> {
    await this.db.execute(
      `UPDATE sync_outbox_segments SET status = ?, updated_at = ? WHERE segment_id = ?;`,
      [status, updatedAt, segmentId],
    );
  }

  async getCursor(deviceId: DeviceId): Promise<SyncCursor | null> {
    const row = await this.db.queryOne<{
      device_id: string;
      last_pulled_seg_seq: number;
      last_pulled_event_seq: number;
      last_pushed_seg_seq: number;
      last_pushed_event_seq: number;
      last_hlc: string;
      last_etag: string | null;
      last_pull_at: number | null;
      last_push_at: number | null;
      last_success_at: number | null;
      circuit_breaker_state: SyncCursor['circuit_breaker_state'];
      cooldown_until: number | null;
      req_timestamps_json: string;
      last_snapshot_epoch: number;
      last_error_json: string | null;
    }>(`SELECT * FROM sync_cursors WHERE device_id = ?;`, [deviceId]);
    if (!row) return null;
    let reqTs: number[] = [];
    try {
      reqTs = JSON.parse(row.req_timestamps_json) as number[];
    } catch {
      reqTs = [];
    }
    return {
      device_id: row.device_id,
      last_pulled_seg_seq: row.last_pulled_seg_seq,
      last_pulled_event_seq: row.last_pulled_event_seq,
      last_pushed_seg_seq: row.last_pushed_seg_seq,
      last_pushed_event_seq: row.last_pushed_event_seq,
      last_hlc: row.last_hlc,
      last_etag: row.last_etag,
      last_pull_at: row.last_pull_at,
      last_push_at: row.last_push_at,
      last_success_at: row.last_success_at,
      circuit_breaker_state: row.circuit_breaker_state,
      cooldown_until: row.cooldown_until,
      req_timestamps_ms: Array.isArray(reqTs) ? reqTs : [],
      last_snapshot_epoch: row.last_snapshot_epoch,
      last_error_json: row.last_error_json,
    };
  }

  async saveCursor(cursor: SyncCursor): Promise<void> {
    await this.db.execute(
      `INSERT INTO sync_cursors (
        device_id, last_pulled_seg_seq, last_pulled_event_seq,
        last_pushed_seg_seq, last_pushed_event_seq, last_hlc, last_etag,
        last_pull_at, last_push_at, last_success_at,
        circuit_breaker_state, cooldown_until, req_timestamps_json,
        last_snapshot_epoch, last_error_json
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(device_id) DO UPDATE SET
        last_pulled_seg_seq = excluded.last_pulled_seg_seq,
        last_pulled_event_seq = excluded.last_pulled_event_seq,
        last_pushed_seg_seq = excluded.last_pushed_seg_seq,
        last_pushed_event_seq = excluded.last_pushed_event_seq,
        last_hlc = excluded.last_hlc,
        last_etag = excluded.last_etag,
        last_pull_at = excluded.last_pull_at,
        last_push_at = excluded.last_push_at,
        last_success_at = excluded.last_success_at,
        circuit_breaker_state = excluded.circuit_breaker_state,
        cooldown_until = excluded.cooldown_until,
        req_timestamps_json = excluded.req_timestamps_json,
        last_snapshot_epoch = excluded.last_snapshot_epoch,
        last_error_json = excluded.last_error_json;`,
      [
        cursor.device_id,
        cursor.last_pulled_seg_seq,
        cursor.last_pulled_event_seq,
        cursor.last_pushed_seg_seq,
        cursor.last_pushed_event_seq,
        cursor.last_hlc,
        cursor.last_etag,
        cursor.last_pull_at,
        cursor.last_push_at,
        cursor.last_success_at,
        cursor.circuit_breaker_state,
        cursor.cooldown_until,
        JSON.stringify(cursor.req_timestamps_ms),
        cursor.last_snapshot_epoch,
        cursor.last_error_json,
      ],
    );
  }

  async runInTransaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.db.transaction(() => fn());
  }
}
