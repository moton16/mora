import type { DbExecutor, SqlStatement } from '../db/executor.ts';
import { type DeviceId, type GlobalWordId, isGlobalWordId } from '../domain/wordId.ts';
import type { MoraFsrsCard } from '../fsrs/types.ts';
import type { SyncCursor } from './contracts.ts';
import type { ExtendedSyncStoreAdapter, OutboxFrozenSegment } from './engine.ts';
import type {
  EntityType,
  ReviewLoggedPayload,
  ScheduleAdjustPayload,
  SyncEventEnvelope,
  SyncEventType,
  SyncOrigin,
} from './events.ts';
import { parseHlc } from './hlc.ts';
import {
  buildRevertedMap,
  reduceAgentArticles,
  reduceAgentWordOverlays,
  reduceCustomThemes,
  reduceCustomWords,
  reduceUserNotes,
  reduceUserSettings,
  reduceWordbookItems,
  reduceWordbooks,
  resolveActiveFsrsWeights,
} from './reducer.ts';

interface RawSyncEventRow {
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
}

function rowToEnvelope(r: RawSyncEventRow): SyncEventEnvelope {
  return {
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
}

/**
 * Cross-platform `ExtendedSyncStoreAdapter` backed strictly by `@mora/core/db` `DbExecutor`.
 *
 * Works identically across:
 * - Windows Desktop (`TauriDbExecutor` / Rust `rusqlite`)
 * - Android Mobile (`ExpoDbExecutor` / `expo-sqlite`)
 * - Headless Agent Bridge (`NodeSqliteExecutor` / `node:sqlite`)
 *
 * Strictly NEVER calls `db.transaction()` so it obeys Tauri's `atomicBatch`-only contract.
 */
export class DbSyncStoreAdapter implements ExtendedSyncStoreAdapter {
  private readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async getUnpushedEvents(deviceId: DeviceId, limit: number): Promise<SyncEventEnvelope[]> {
    const rows = await this.db.query<RawSyncEventRow>(
      `SELECT event_id, v, device_id, seq, type, entity_type, entity_id,
              hlc, event_time, op_id, batch_id, origin, payload_json
       FROM sync_events
       WHERE device_id = ? AND pushed_segment_id IS NULL
       ORDER BY seq ASC
       LIMIT ?;`,
      [deviceId, limit],
    );
    return rows.map(rowToEnvelope);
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

    const ids = events.map((e) => e.event_id);
    const existingSet = new Set<string>();
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const ph = chunk.map(() => '?').join(',');
      const rows = await this.db.query<{ event_id: string }>(
        `SELECT event_id FROM sync_events WHERE event_id IN (${ph});`,
        chunk,
      );
      for (const r of rows) existingSet.add(r.event_id);
    }

    const freshEvents = events.filter((ev) => !existingSet.has(ev.event_id));
    if (freshEvents.length === 0) {
      return { inserted: 0, dirtyWordIds: [] };
    }

    const now = Date.now();
    const dirty = new Set<GlobalWordId>();
    const stmts: SqlStatement[] = [];

    for (const ev of freshEvents) {
      const parsed = parseHlc(ev.hlc);
      stmts.push({
        sql: `INSERT OR IGNORE INTO sync_events (
          event_id, v, device_id, seq, type, entity_type, entity_id,
          hlc, hlc_ts, hlc_counter, event_time, op_id, batch_id, origin,
          payload_json, pushed_segment_id, applied_at, received_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'remote',?,?);`,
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
          now,
          now,
        ],
      });

      if (ev.entity_type === 'card' && isGlobalWordId(ev.entity_id)) {
        dirty.add(ev.entity_id);
        if (ev.type === 'review.logged') {
          const p = ev.payload as ReviewLoggedPayload;
          if (p && typeof p.rating === 'number') {
            stmts.push({
              sql: `INSERT OR IGNORE INTO review_logs (
                event_id, device_id, word_id, rating, used_hint, mode, origin,
                elapsed_ms, fuzz_offset_days, hlc, reviewed_at
              ) VALUES (?,?,?,?,?,?,?,?,?,?,?);`,
              params: [
                ev.event_id,
                ev.device_id,
                ev.entity_id,
                p.rating,
                p.used_hint ?? 0,
                p.mode ?? 'review',
                ev.origin,
                p.elapsed_ms ?? null,
                p.fuzz_offset_days ?? 0,
                ev.hlc,
                ev.event_time,
              ],
            });
          }
        }
      } else if (ev.type === 'schedule.flattened' || ev.type === 'schedule.break_applied') {
        const p = ev.payload as ScheduleAdjustPayload;
        for (const a of p?.adjustments ?? []) {
          if (isGlobalWordId(a.word_id)) {
            dirty.add(a.word_id);
            stmts.push({
              sql: `INSERT OR IGNORE INTO sync_schedule_targets (event_id, word_id) VALUES (?, ?);`,
              params: [ev.event_id, a.word_id],
            });
          }
        }
      } else if (ev.type === 'op.reverted') {
        const p = ev.payload as { reverted_entity_ids?: string[] };
        for (const eid of p?.reverted_entity_ids ?? []) {
          if (isGlobalWordId(eid)) dirty.add(eid);
        }
      }
    }

    await this.db.atomicBatch(stmts);
    return { inserted: freshEvents.length, dirtyWordIds: Array.from(dirty) };
  }

  /**
   * Re-materializes non-card tables (`user_notes`, `agent_articles`, `agent_word_overlays`,
   * `custom_words`, `wordbooks`, `wordbook_items`, `custom_themes`, `user_settings`) after
   * remote events arrive from WebDAV.
   */
  async materializeRemoteEntities(incomingEvents: readonly SyncEventEnvelope[]): Promise<void> {
    if (incomingEvents.length === 0) return;

    const touchedTypes = new Set<EntityType>();
    let hasRevert = false;
    for (const ev of incomingEvents) {
      touchedTypes.add(ev.entity_type);
      if (ev.type === 'op.reverted') hasRevert = true;
    }

    const needsNonCard =
      hasRevert ||
      touchedTypes.has('note') ||
      touchedTypes.has('article') ||
      touchedTypes.has('overlay') ||
      touchedTypes.has('custom_word') ||
      touchedTypes.has('wordbook') ||
      touchedTypes.has('theme') ||
      touchedTypes.has('settings') ||
      touchedTypes.has('fsrs_params');

    if (!needsNonCard) return;

    const allRows = await this.db.query<RawSyncEventRow>(
      `SELECT event_id, v, device_id, seq, type, entity_type, entity_id,
              hlc, event_time, op_id, batch_id, origin, payload_json
       FROM sync_events
       WHERE entity_type != 'card'
       ORDER BY event_time ASC, hlc ASC, event_id ASC;`,
    );
    const nonCardEvents = allRows.map(rowToEnvelope);
    const revertedMap = buildRevertedMap(nonCardEvents);
    const nowMs = Date.now();
    const stmts: SqlStatement[] = [];

    if (hasRevert || touchedTypes.has('note')) {
      const notes = reduceUserNotes(nonCardEvents, revertedMap);
      for (const n of notes.values()) {
        stmts.push({
          sql: `INSERT OR REPLACE INTO user_notes (
            id, word_id, content_md, content_sha256, origin, base_hlc, conflict_of_id,
            batch_id, last_event_id, hlc, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?);`,
          params: [
            n.id,
            n.word_id,
            n.content_md,
            n.content_sha256,
            n.origin,
            n.base_hlc,
            n.conflict_of_id,
            n.batch_id,
            n.last_event_id,
            n.hlc,
            n.updated_at,
            n.deleted_at,
          ],
        });
      }
    }

    if (hasRevert || touchedTypes.has('article')) {
      const articles = reduceAgentArticles(nonCardEvents, revertedMap);
      for (const a of articles.values()) {
        stmts.push({
          sql: `INSERT OR REPLACE INTO agent_articles (
            id, title, article_type, content_md, target_word_ids_json, is_read,
            origin, batch_id, hlc, read_hlc, created_at, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?);`,
          params: [
            a.id,
            a.title,
            a.article_type,
            a.content_md,
            a.target_word_ids_json,
            a.is_read,
            a.origin,
            a.batch_id,
            a.hlc,
            a.read_hlc,
            a.created_at,
            a.updated_at,
            a.deleted_at,
          ],
        });
      }
    }

    if (hasRevert || touchedTypes.has('overlay')) {
      const overlays = reduceAgentWordOverlays(nonCardEvents, revertedMap);
      for (const o of overlays.values()) {
        stmts.push({
          sql: `INSERT OR REPLACE INTO agent_word_overlays (
            id, word_id, kind, payload_json, origin, batch_id, license_tag,
            rank_priority, hlc, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?);`,
          params: [
            o.id,
            o.word_id,
            o.kind,
            o.payload_json,
            o.origin,
            o.batch_id,
            o.license_tag,
            o.rank_priority,
            o.hlc,
            o.updated_at,
            o.deleted_at,
          ],
        });
      }
    }

    if (hasRevert || touchedTypes.has('custom_word')) {
      const customWords = reduceCustomWords(nonCardEvents, revertedMap);
      for (const cw of customWords.values()) {
        stmts.push({
          sql: `INSERT OR REPLACE INTO custom_words (
            word_id, word, norm_lemma, phonetic_us, phonetic_uk, syllable_display,
            pos_defs_json, source_ref, origin, license_tag, hlc, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?);`,
          params: [
            cw.word_id,
            cw.word,
            cw.norm_lemma,
            cw.phonetic_us,
            cw.phonetic_uk,
            cw.syllable_display,
            cw.pos_defs_json,
            cw.source_ref,
            cw.origin,
            cw.license_tag,
            cw.hlc,
            cw.updated_at,
            cw.deleted_at,
          ],
        });
      }
    }

    if (hasRevert || touchedTypes.has('wordbook')) {
      const books = reduceWordbooks(nonCardEvents, revertedMap);
      for (const wb of books.values()) {
        stmts.push({
          sql: `INSERT OR REPLACE INTO wordbooks (
            id, name, category, description, source_type, hlc, created_at, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,?,?,?,?);`,
          params: [
            wb.id,
            wb.name,
            wb.category,
            wb.description,
            wb.source_type,
            wb.hlc,
            wb.created_at,
            wb.updated_at,
            wb.deleted_at,
          ],
        });
      }
      const items = reduceWordbookItems(nonCardEvents, revertedMap);
      for (const item of items.values()) {
        stmts.push({
          sql: `INSERT OR REPLACE INTO wordbook_items (
            book_id, word_id, ord, added_at, hlc, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,?,?);`,
          params: [
            item.book_id,
            item.word_id,
            item.ord,
            item.added_at,
            item.hlc,
            item.updated_at,
            item.deleted_at,
          ],
        });
      }
    }

    if (hasRevert || touchedTypes.has('theme')) {
      const themes = reduceCustomThemes(nonCardEvents, revertedMap);
      for (const t of themes.values()) {
        stmts.push({
          sql: `INSERT OR REPLACE INTO custom_themes (
            id, name, tokens_json, hlc, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,?);`,
          params: [t.id, t.name, t.tokens_json, t.hlc, t.updated_at, t.deleted_at],
        });
      }
    }

    if (hasRevert || touchedTypes.has('settings') || touchedTypes.has('fsrs_params')) {
      const settings = reduceUserSettings(nonCardEvents, revertedMap);
      for (const s of settings.values()) {
        stmts.push({
          sql: `INSERT INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
                VALUES (?,?,?,?,NULL)
                ON CONFLICT(key) DO UPDATE SET
                  value_json = excluded.value_json,
                  hlc = excluded.hlc,
                  updated_at = excluded.updated_at,
                  deleted_at = NULL;`,
          params: [s.key, JSON.stringify(s.value), s.hlc, nowMs],
        });
      }
      if (touchedTypes.has('fsrs_params') || hasRevert) {
        const { weights } = resolveActiveFsrsWeights(nonCardEvents, revertedMap);
        stmts.push({
          sql: `INSERT INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
                VALUES ('fsrs_weights', ?, '', ?, NULL)
                ON CONFLICT(key) DO UPDATE SET
                  value_json = excluded.value_json,
                  updated_at = excluded.updated_at;`,
          params: [JSON.stringify(weights), nowMs],
        });
      }
    }

    if (stmts.length > 0) {
      await this.db.atomicBatch(stmts);
    }
  }

  async markEventsPushed(eventIds: string[], segmentId: string): Promise<void> {
    if (eventIds.length === 0) return;
    const stmts: SqlStatement[] = [];
    for (let i = 0; i < eventIds.length; i += 200) {
      const chunk = eventIds.slice(i, i + 200);
      const ph = chunk.map(() => '?').join(',');
      stmts.push({
        sql: `UPDATE sync_events SET pushed_segment_id = ? WHERE event_id IN (${ph});`,
        params: [segmentId, ...chunk],
      });
    }
    await this.db.atomicBatch(stmts);
  }

  async getCardEventsForWords(
    wordIds: GlobalWordId[],
  ): Promise<Map<GlobalWordId, SyncEventEnvelope[]>> {
    const result = new Map<GlobalWordId, SyncEventEnvelope[]>();
    for (const wid of wordIds) {
      result.set(wid, []);
    }
    if (wordIds.length === 0) return result;

    for (let i = 0; i < wordIds.length; i += 200) {
      const chunk = wordIds.slice(i, i + 200);
      const ph = chunk.map(() => '?').join(',');
      const directRows = await this.db.query<RawSyncEventRow>(
        `SELECT event_id, v, device_id, seq, type, entity_type, entity_id,
                hlc, event_time, op_id, batch_id, origin, payload_json
         FROM sync_events
         WHERE entity_type IN ('card', 'schedule')
           AND entity_id IN (${ph})
         ORDER BY event_time ASC, hlc ASC, event_id ASC;`,
        chunk,
      );
      for (const r of directRows) {
        if (isGlobalWordId(r.entity_id)) {
          result.get(r.entity_id)?.push(rowToEnvelope(r));
        }
      }

      const schedRows = await this.db.query<RawSyncEventRow & { target_word_id: string }>(
        `SELECT se.event_id, se.v, se.device_id, se.seq, se.type, se.entity_type, se.entity_id,
                se.hlc, se.event_time, se.op_id, se.batch_id, se.origin, se.payload_json,
                st.word_id AS target_word_id
         FROM sync_schedule_targets st
         INNER JOIN sync_events se ON se.event_id = st.event_id
         WHERE st.word_id IN (${ph})
         ORDER BY se.event_time ASC, se.hlc ASC, se.event_id ASC;`,
        chunk,
      );
      for (const r of schedRows) {
        if (isGlobalWordId(r.target_word_id)) {
          const list = result.get(r.target_word_id);
          if (list && !list.some((e) => e.event_id === r.event_id)) {
            list.push(rowToEnvelope(r));
          }
        }
      }
    }

    return result;
  }

  async getAllEvents(): Promise<SyncEventEnvelope[]> {
    const rows = await this.db.query<RawSyncEventRow>(
      `SELECT event_id, v, device_id, seq, type, entity_type, entity_id,
              hlc, event_time, op_id, batch_id, origin, payload_json
       FROM sync_events
       WHERE type IN ('op.reverted', 'fsrs_params.updated')
       ORDER BY event_time ASC, hlc ASC, event_id ASC;`,
    );
    return rows.map(rowToEnvelope);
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
    const rows = await this.db.query<RawSyncEventRow>(
      `SELECT event_id, v, device_id, seq, type, entity_type, entity_id,
              hlc, event_time, op_id, batch_id, origin, payload_json
       FROM sync_events
       WHERE pushed_segment_id = ?
       ORDER BY seq ASC;`,
      [segmentId],
    );
    return rows.map(rowToEnvelope);
  }

  async saveFrozenSegment(seg: OutboxFrozenSegment, eventIds: string[]): Promise<void> {
    const stmts: SqlStatement[] = [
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
    ];
    for (let i = 0; i < eventIds.length; i += 200) {
      const chunk = eventIds.slice(i, i + 200);
      const ph = chunk.map(() => '?').join(',');
      stmts.push({
        sql: `UPDATE sync_events SET pushed_segment_id = ? WHERE event_id IN (${ph});`,
        params: [seg.segment_id, ...chunk],
      });
    }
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
      const parsed = JSON.parse(row.req_timestamps_json);
      if (Array.isArray(parsed)) reqTs = parsed.map(Number).filter(Number.isFinite);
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
      req_timestamps_ms: reqTs,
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
    // Intentionally executes without calling `db.transaction()` so Tauri adapters
    // (which reject read-write transactions with TAURI_TX_READ_UNSUPPORTED) remain compatible.
    return fn();
  }
}
