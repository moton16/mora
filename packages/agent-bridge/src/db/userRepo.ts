import type { SqlStatement } from '@mora/core/db';
import { type DeviceId, type GlobalWordId, isGlobalWordId } from '@mora/core/domain';
import {
  type EntityType,
  generateUuidV7,
  HlcClock,
  parseHlc,
  type ScheduleAdjustPayload,
  SYNC_PROTOCOL_VERSION,
  type SyncEventEnvelope,
  type SyncEventType,
  type SyncOrigin,
} from '@mora/core/sync';
import type { NodeSqliteExecutor } from './nodeSqliteExecutor.ts';

export interface AuditLogInput {
  opId: string;
  toolName: string;
  deviceId: DeviceId;
  reason: string;
  summary: string;
  beforeSnapshot: unknown;
  afterSnapshot: unknown;
  affectedEventIds: string[];
  affectedEntityIds: string[];
  createdAt: number;
}

export class UserRepo {
  private readonly db: NodeSqliteExecutor;
  private readonly deviceId: DeviceId;

  constructor(db: NodeSqliteExecutor, deviceId: DeviceId) {
    this.db = db;
    this.deviceId = deviceId;
  }

  async createClockAndSeq(): Promise<{ clock: HlcClock; nextSeq: () => number }> {
    const row = await this.db.queryOne<{ max_seq: number | null; max_hlc: string | null }>(
      `SELECT MAX(seq) AS max_seq, MAX(hlc) AS max_hlc FROM sync_events WHERE device_id = ?;`,
      [this.deviceId],
    );
    const globalMax = await this.db.queryOne<{ max_hlc: string | null }>(
      `SELECT MAX(hlc) AS max_hlc FROM sync_events;`,
    );
    const seedHlc =
      globalMax?.max_hlc && (!row?.max_hlc || globalMax.max_hlc > row.max_hlc)
        ? globalMax.max_hlc
        : (row?.max_hlc ?? null);

    let seq = Number(row?.max_seq ?? 0);
    const clock = new HlcClock(this.deviceId, seedHlc);
    return {
      clock,
      nextSeq: () => {
        seq += 1;
        return seq;
      },
    };
  }

  buildEventEnvelope<T>(params: {
    clock: HlcClock;
    seq: number;
    type: SyncEventType;
    entityType: EntityType;
    entityId: string;
    eventTime: number;
    origin: SyncOrigin;
    opId?: string;
    batchId?: string;
    payload: T;
  }): SyncEventEnvelope<T> {
    const hlc = params.clock.tick(params.eventTime);
    return {
      v: SYNC_PROTOCOL_VERSION,
      event_id: generateUuidV7(params.eventTime),
      device_id: this.deviceId,
      seq: params.seq,
      type: params.type,
      entity_type: params.entityType,
      entity_id: params.entityId,
      hlc,
      event_time: params.eventTime,
      ...(params.opId ? { op_id: params.opId } : {}),
      ...(params.batchId ? { batch_id: params.batchId } : {}),
      origin: params.origin,
      payload: params.payload,
    };
  }

  buildInsertSyncEventStmts(ev: SyncEventEnvelope, receivedAt: number): SqlStatement[] {
    const parsed = parseHlc(ev.hlc);
    const stmts: SqlStatement[] = [
      {
        sql: `INSERT INTO sync_events (
          event_id, v, device_id, seq, type, entity_type, entity_id,
          hlc, hlc_ts, hlc_counter, event_time, op_id, batch_id, origin,
          payload_json, pushed_segment_id, applied_at, received_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?);`,
        params: [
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
          null,
          receivedAt,
          receivedAt,
        ],
      },
    ];

    if (ev.type === 'schedule.flattened' || ev.type === 'schedule.break_applied') {
      const payload = ev.payload as ScheduleAdjustPayload;
      for (const adj of payload.adjustments ?? []) {
        if (isGlobalWordId(adj.word_id)) {
          stmts.push({
            sql: `INSERT OR IGNORE INTO sync_schedule_targets (event_id, word_id) VALUES (?, ?);`,
            params: [ev.event_id, adj.word_id],
          });
        }
      }
    }

    return stmts;
  }

  buildInsertAuditStmt(audit: AuditLogInput): SqlStatement {
    return {
      sql: `INSERT INTO agent_audit_logs (
        op_id, tool_name, device_id, reason, summary,
        before_snapshot_json, after_snapshot_json,
        affected_event_ids_json, affected_entity_ids_json,
        revert_status, revert_summary_json, reverted_at, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,'active',NULL,NULL,?);`,
      params: [
        audit.opId,
        audit.toolName,
        audit.deviceId,
        audit.reason,
        audit.summary,
        JSON.stringify(audit.beforeSnapshot),
        JSON.stringify(audit.afterSnapshot),
        JSON.stringify(audit.affectedEventIds),
        JSON.stringify(audit.affectedEntityIds),
        audit.createdAt,
      ],
    };
  }

  async ensureDeviceRegistered(displayName = 'Mora Agent Bridge'): Promise<void> {
    const now = Date.now();
    await this.db.execute(
      `INSERT INTO device_registry (device_id, platform, display_name, app_version, last_sync_at, is_self, status)
       VALUES (?, 'agent_cli', ?, '0.1.0-alpha.4', ?, 1, 'active')
       ON CONFLICT(device_id) DO UPDATE SET app_version = excluded.app_version, is_self = 1, status = 'active';`,
      [this.deviceId, displayName, now],
    );
  }

  async getCardEventsForWords(
    wordIds: readonly GlobalWordId[],
  ): Promise<Map<GlobalWordId, SyncEventEnvelope[]>> {
    const result = new Map<GlobalWordId, SyncEventEnvelope[]>();
    for (const wid of wordIds) {
      result.set(wid, []);
    }
    if (wordIds.length === 0) return result;

    const placeholders = wordIds.map(() => '?').join(',');
    const directRows = await this.db.query<{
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
       WHERE entity_type IN ('card', 'schedule')
         AND (entity_id IN (${placeholders})
              OR event_id IN (SELECT event_id FROM sync_schedule_targets WHERE word_id IN (${placeholders})))
       ORDER BY event_time ASC, hlc ASC, event_id ASC;`,
      [...wordIds, ...wordIds],
    );

    for (const r of directRows) {
      const env: SyncEventEnvelope = {
        v: 1,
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
      };
      if (r.entity_type === 'card' && isGlobalWordId(r.entity_id)) {
        result.get(r.entity_id)?.push(env);
      } else if (r.type === 'schedule.flattened' || r.type === 'schedule.break_applied') {
        const p = env.payload as ScheduleAdjustPayload;
        for (const adj of p.adjustments ?? []) {
          if (result.has(adj.word_id)) {
            result.get(adj.word_id)?.push(env);
          }
        }
      }
    }

    return result;
  }

  async getAllControlEvents(): Promise<SyncEventEnvelope[]> {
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
       WHERE type IN ('op.reverted', 'fsrs_params.updated')
       ORDER BY hlc ASC, event_id ASC;`,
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
}
