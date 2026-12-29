import type { DbExecutor, SqlStatement } from '../db/executor.ts';
import { type DeviceId, type GlobalWordId, isGlobalWordId } from '../domain/wordId.ts';
import { createMoraFsrs6Engine } from '../fsrs/engine.ts';
import {
  CONFLICTING_USER_TYPES,
  compareCardEvents,
  compareEventsByHlc,
  type EntityType,
  type OpRevertedSkippedItem,
  SYNC_PROTOCOL_VERSION,
  type SyncEventEnvelope,
  type SyncEventType,
  type SyncOrigin,
} from './events.ts';
import { generateUuidV7, type HlcClock, parseHlc } from './hlc.ts';
import {
  buildRevertedMap,
  reduceAgentArticles,
  reduceAgentWordOverlays,
  reduceCardState,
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

export interface RevertAuditOperationParams {
  deviceId: DeviceId;
  clock: HlcClock;
  seq: number;
  opId: string;
  skipIfUserModified?: boolean;
  nowMs?: number;
}

export interface RevertAuditOperationResult {
  ok: boolean;
  alreadyReverted: boolean;
  revertedCount: number;
  skippedCount: number;
  skippedItems: OpRevertedSkippedItem[];
  status: 'active' | 'partial' | 'full';
  revertEventId: string | null;
}

/**
 * Cross-platform partial revert engine backed purely by `DbExecutor` + `atomicBatch()`.
 *
 * Works identically on Desktop (Tauri `rusqlite`), Mobile (`expo-sqlite`), and Node (`node:sqlite`):
 * - Idempotent when `revert_status === 'full'`
 * - Respects semantic conflict domains (`CONFLICTING_USER_TYPES`) so newer user actions protect modified items
 * - NEVER cancels `origin === 'user'` `review.logged` events
 * - Emits a single `op.reverted` sync event and re-materializes affected tables atomically
 */
export async function revertAuditOperation(
  userDb: DbExecutor,
  params: RevertAuditOperationParams,
): Promise<RevertAuditOperationResult> {
  const skipIfUserModified = params.skipIfUserModified ?? true;
  const audit = await userDb.queryOne<{
    op_id: string;
    revert_status: 'active' | 'partial' | 'full';
    revert_summary_json: string | null;
  }>(`SELECT op_id, revert_status, revert_summary_json FROM agent_audit_logs WHERE op_id = ?;`, [
    params.opId,
  ]);
  if (!audit) {
    return {
      ok: false,
      alreadyReverted: false,
      revertedCount: 0,
      skippedCount: 0,
      skippedItems: [],
      status: 'active',
      revertEventId: null,
    };
  }
  if (audit.revert_status === 'full') {
    return {
      ok: true,
      alreadyReverted: true,
      revertedCount: 0,
      skippedCount: 0,
      skippedItems: [],
      status: 'full',
      revertEventId: null,
    };
  }

  const allRows = await userDb.query<RawSyncEventRow>(
    `SELECT event_id, v, device_id, seq, type, entity_type, entity_id,
            hlc, event_time, op_id, batch_id, origin, payload_json
     FROM sync_events
     ORDER BY event_time ASC, hlc ASC, event_id ASC;`,
  );
  const allEvents = allRows.map(rowToEnvelope);
  const existingRevertedMap = buildRevertedMap(allEvents);
  const opEvents = allEvents.filter((e) => e.op_id === params.opId);

  const prevSummary = audit.revert_summary_json
    ? (JSON.parse(audit.revert_summary_json) as { reverted_entity_ids?: string[] })
    : null;
  const alreadyReverted = new Set<string>(prevSummary?.reverted_entity_ids ?? []);

  interface Target {
    entity_type: EntityType;
    entity_id: string;
    event: SyncEventEnvelope;
    word_id?: GlobalWordId;
  }

  const targets: Target[] = [];
  for (const ev of opEvents) {
    if (ev.type === 'review.logged' && ev.origin === 'user') continue;
    if (ev.type === 'schedule.flattened' || ev.type === 'schedule.break_applied') {
      const p = ev.payload as { adjustments?: Array<{ word_id: GlobalWordId }> };
      for (const adj of p.adjustments ?? []) {
        targets.push({
          entity_type: 'schedule',
          entity_id: adj.word_id,
          event: ev,
          word_id: adj.word_id,
        });
      }
    } else {
      targets.push({
        entity_type: ev.entity_type,
        entity_id: ev.entity_id,
        event: ev,
        word_id: isGlobalWordId(ev.entity_id) ? ev.entity_id : undefined,
      });
    }
  }

  const revertedTargets: Target[] = [];
  const revertedEntityIds: string[] = [];
  const revertedEventIds: string[] = [];
  const skippedItems: OpRevertedSkippedItem[] = [];

  for (const t of targets) {
    if (alreadyReverted.has(t.entity_id)) continue;

    const blockers = skipIfUserModified ? CONFLICTING_USER_TYPES[t.event.type] : undefined;
    const conflict = blockers
      ? allEvents.find((u) => {
          if (u.origin !== 'user' || !blockers.has(u.type)) return false;
          const rev = existingRevertedMap.get(u.event_id);
          if (rev && (rev.entityFilter === null || rev.entityFilter.has(t.entity_id))) {
            if (!(u.type === 'review.logged' && u.origin === 'user')) return false;
          }
          const sameTarget =
            u.entity_id === t.entity_id ||
            (t.word_id !== undefined &&
              (u.entity_id === t.word_id ||
                ((u.type === 'schedule.flattened' || u.type === 'schedule.break_applied') &&
                  Array.isArray(
                    (u.payload as { adjustments?: Array<{ word_id: string }> })?.adjustments,
                  ) &&
                  (u.payload as { adjustments: Array<{ word_id: string }> }).adjustments.some(
                    (a) => a.word_id === t.word_id,
                  ))));
          if (!sameTarget) return false;
          return t.entity_type === 'card' || t.entity_type === 'schedule'
            ? compareCardEvents(u, t.event) > 0
            : compareEventsByHlc(u, t.event) > 0;
        })
      : undefined;

    if (conflict) {
      skippedItems.push({
        entity_type: t.entity_type,
        entity_id: t.entity_id,
        reason:
          conflict.type === 'review.logged' ? 'user_reviewed_after_op' : 'user_modified_after_op',
        conflicting_event_id: conflict.event_id,
        conflicting_event_type: conflict.type,
      });
      continue;
    }

    revertedTargets.push(t);
    if (!revertedEntityIds.includes(t.entity_id)) revertedEntityIds.push(t.entity_id);
    if (!revertedEventIds.includes(t.event.event_id)) revertedEventIds.push(t.event.event_id);
  }

  if (revertedTargets.length === 0) {
    return {
      ok: true,
      alreadyReverted: false,
      revertedCount: 0,
      skippedCount: skippedItems.length,
      skippedItems,
      status: audit.revert_status,
      revertEventId: null,
    };
  }

  const nowMs = params.nowMs ?? Date.now();
  const hlc = params.clock.tick(nowMs);
  const parsed = parseHlc(hlc);
  const finalStatus: 'partial' | 'full' = skippedItems.length > 0 ? 'partial' : 'full';
  const revEvent: SyncEventEnvelope = {
    v: SYNC_PROTOCOL_VERSION,
    event_id: generateUuidV7(nowMs),
    device_id: params.deviceId,
    seq: params.seq,
    type: 'op.reverted',
    entity_type: 'audit',
    entity_id: params.opId,
    hlc,
    event_time: nowMs,
    origin: 'user',
    payload: {
      target_op_id: params.opId,
      revert_mode: finalStatus,
      reverted_event_ids: revertedEventIds,
      reverted_entity_ids: revertedEntityIds,
      skip_if_user_modified: skipIfUserModified,
      skipped_items: skippedItems,
      compensations: [],
    },
  };

  const nextEvents = [...allEvents, revEvent];
  const nextRevertedMap = buildRevertedMap(nextEvents);
  const stmts: SqlStatement[] = [
    {
      sql: `INSERT INTO sync_events (
        event_id, v, device_id, seq, type, entity_type, entity_id,
        hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?);`,
      params: [
        revEvent.event_id,
        revEvent.v,
        revEvent.device_id,
        revEvent.seq,
        revEvent.type,
        revEvent.entity_type,
        revEvent.entity_id,
        revEvent.hlc,
        parsed.ts,
        parsed.counter,
        revEvent.event_time,
        revEvent.origin,
        JSON.stringify(revEvent.payload),
        nowMs,
        nowMs,
      ],
    },
  ];

  const cardIds = new Set<GlobalWordId>();
  const articleIds = new Set<string>();
  const overlayIds = new Set<string>();
  const noteIds = new Set<string>();
  const customWordIds = new Set<string>();
  const wordbookIds = new Set<string>();
  const wordbookItemKeys = new Set<string>();
  let rebuildSettings = false;
  let rebuildFsrsAll = false;

  for (const t of revertedTargets) {
    if (t.entity_type === 'card' || t.entity_type === 'schedule') {
      if (t.word_id) cardIds.add(t.word_id);
    } else if (t.entity_type === 'article') articleIds.add(t.entity_id);
    else if (t.entity_type === 'overlay') overlayIds.add(t.entity_id);
    else if (t.entity_type === 'note') noteIds.add(t.entity_id);
    else if (t.entity_type === 'custom_word') customWordIds.add(t.entity_id);
    else if (t.entity_type === 'wordbook') {
      if (t.entity_id.includes('::')) wordbookItemKeys.add(t.entity_id);
      else wordbookIds.add(t.entity_id);
    } else if (t.entity_type === 'settings') {
      rebuildSettings = true;
    } else if (t.entity_type === 'fsrs_params') {
      rebuildSettings = true;
      rebuildFsrsAll = true;
    }
  }

  if (rebuildFsrsAll) {
    const existingCards = await userDb.query<{ word_id: string }>(
      `SELECT word_id FROM fsrs_cards;`,
    );
    for (const c of existingCards) {
      if (isGlobalWordId(c.word_id)) cardIds.add(c.word_id);
    }
  }

  if (cardIds.size > 0) {
    const { weights } = resolveActiveFsrsWeights(nextEvents, nextRevertedMap);
    const engine = createMoraFsrs6Engine({ weights, clipWeights: true });
    for (const wid of cardIds) {
      const relevant = nextEvents.filter(
        (ev) =>
          ev.entity_id === wid ||
          ((ev.type === 'schedule.flattened' || ev.type === 'schedule.break_applied') &&
            Array.isArray(
              (ev.payload as { adjustments?: Array<{ word_id: string }> })?.adjustments,
            ) &&
            (ev.payload as { adjustments: Array<{ word_id: string }> }).adjustments.some(
              (a) => a.word_id === wid,
            )),
      );
      const reduced = reduceCardState(wid, relevant, nextRevertedMap, engine);
      stmts.push({
        sql: `INSERT INTO fsrs_cards (
          word_id, state, due_at, stability, difficulty, reps, lapses, last_review_at,
          is_mastered, is_starred, is_leech, boost_until, due_override_event_id,
          last_hlc, last_event_id, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(word_id) DO UPDATE SET
          state=excluded.state, due_at=excluded.due_at, stability=excluded.stability,
          difficulty=excluded.difficulty, reps=excluded.reps, lapses=excluded.lapses,
          last_review_at=excluded.last_review_at, is_mastered=excluded.is_mastered,
          is_starred=excluded.is_starred, is_leech=excluded.is_leech,
          boost_until=excluded.boost_until, due_override_event_id=excluded.due_override_event_id,
          last_hlc=excluded.last_hlc, last_event_id=excluded.last_event_id, updated_at=excluded.updated_at;`,
        params: [
          reduced.word_id,
          reduced.state,
          reduced.due_at,
          reduced.stability,
          reduced.difficulty,
          reduced.reps,
          reduced.lapses,
          reduced.last_review_at,
          reduced.is_mastered,
          reduced.is_starred,
          reduced.is_leech,
          reduced.boost_until,
          reduced.due_override_event_id,
          reduced.last_hlc,
          reduced.last_event_id,
          reduced.updated_at,
        ],
      });
    }
  }

  if (articleIds.size > 0) {
    const articles = reduceAgentArticles(nextEvents, nextRevertedMap);
    for (const aid of articleIds) {
      const row = articles.get(aid);
      if (!row) {
        stmts.push({
          sql: `UPDATE agent_articles SET deleted_at = ?, updated_at = ? WHERE id = ?;`,
          params: [nowMs, nowMs, aid],
        });
      } else {
        stmts.push({
          sql: `INSERT OR REPLACE INTO agent_articles (
            id, title, article_type, content_md, target_word_ids_json, is_read,
            origin, batch_id, hlc, read_hlc, created_at, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?);`,
          params: [
            row.id,
            row.title,
            row.article_type,
            row.content_md,
            row.target_word_ids_json,
            row.is_read,
            row.origin,
            row.batch_id,
            row.hlc,
            row.read_hlc,
            row.created_at,
            row.updated_at,
            row.deleted_at,
          ],
        });
      }
    }
  }

  if (overlayIds.size > 0) {
    const overlays = reduceAgentWordOverlays(nextEvents, nextRevertedMap);
    for (const oid of overlayIds) {
      const row = overlays.get(oid);
      if (!row) {
        stmts.push({
          sql: `UPDATE agent_word_overlays SET deleted_at = ?, updated_at = ? WHERE id = ?;`,
          params: [nowMs, nowMs, oid],
        });
      } else {
        stmts.push({
          sql: `INSERT OR REPLACE INTO agent_word_overlays (
            id, word_id, kind, payload_json, origin, batch_id, license_tag,
            rank_priority, hlc, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?);`,
          params: [
            row.id,
            row.word_id,
            row.kind,
            row.payload_json,
            row.origin,
            row.batch_id,
            row.license_tag,
            row.rank_priority,
            row.hlc,
            row.updated_at,
            row.deleted_at,
          ],
        });
      }
    }
  }

  if (noteIds.size > 0) {
    const notes = reduceUserNotes(nextEvents, nextRevertedMap);
    for (const nid of noteIds) {
      const row = notes.get(nid);
      if (!row) {
        stmts.push({
          sql: `UPDATE user_notes SET deleted_at = ?, updated_at = ? WHERE id = ? AND origin != 'user';`,
          params: [nowMs, nowMs, nid],
        });
      } else {
        stmts.push({
          sql: `INSERT OR REPLACE INTO user_notes (
            id, word_id, content_md, content_sha256, origin, base_hlc, conflict_of_id,
            batch_id, last_event_id, hlc, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?);`,
          params: [
            row.id,
            row.word_id,
            row.content_md,
            row.content_sha256,
            row.origin,
            row.base_hlc,
            row.conflict_of_id,
            row.batch_id,
            row.last_event_id,
            row.hlc,
            row.updated_at,
            row.deleted_at,
          ],
        });
      }
    }
  }

  if (customWordIds.size > 0) {
    const cws = reduceCustomWords(nextEvents, nextRevertedMap);
    for (const cid of customWordIds) {
      const row = cws.get(cid);
      if (!row) {
        stmts.push({
          sql: `UPDATE custom_words SET deleted_at = ?, updated_at = ? WHERE word_id = ?;`,
          params: [nowMs, nowMs, cid],
        });
      } else {
        stmts.push({
          sql: `INSERT OR REPLACE INTO custom_words (
            word_id, word, norm_lemma, phonetic_us, phonetic_uk, syllable_display,
            pos_defs_json, source_ref, origin, license_tag, hlc, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?);`,
          params: [
            row.word_id,
            row.word,
            row.norm_lemma,
            row.phonetic_us,
            row.phonetic_uk,
            row.syllable_display,
            row.pos_defs_json,
            row.source_ref,
            row.origin,
            row.license_tag,
            row.hlc,
            row.updated_at,
            row.deleted_at,
          ],
        });
      }
    }
  }

  if (wordbookIds.size > 0) {
    const wbs = reduceWordbooks(nextEvents, nextRevertedMap);
    for (const bid of wordbookIds) {
      const row = wbs.get(bid);
      if (!row) {
        stmts.push({
          sql: `UPDATE wordbooks SET deleted_at = ?, updated_at = ? WHERE id = ?;`,
          params: [nowMs, nowMs, bid],
        });
      } else {
        stmts.push({
          sql: `INSERT OR REPLACE INTO wordbooks (
            id, name, category, description, source_type, hlc, created_at, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,?,?,?,?);`,
          params: [
            row.id,
            row.name,
            row.category,
            row.description,
            row.source_type,
            row.hlc,
            row.created_at,
            row.updated_at,
            row.deleted_at,
          ],
        });
      }
    }
  }

  if (wordbookItemKeys.size > 0) {
    const items = reduceWordbookItems(nextEvents, nextRevertedMap);
    for (const key of wordbookItemKeys) {
      const [bookId, wid] = key.split('::');
      if (!bookId || !wid) continue;
      const row = items.get(key);
      if (!row) {
        stmts.push({
          sql: `UPDATE wordbook_items SET deleted_at = ?, updated_at = ? WHERE book_id = ? AND word_id = ?;`,
          params: [nowMs, nowMs, bookId, wid],
        });
      } else {
        stmts.push({
          sql: `INSERT OR REPLACE INTO wordbook_items (
            book_id, word_id, ord, added_at, hlc, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,?,?);`,
          params: [
            row.book_id,
            row.word_id,
            row.ord,
            row.added_at,
            row.hlc,
            row.updated_at,
            row.deleted_at,
          ],
        });
      }
    }
  }

  if (rebuildSettings) {
    const reduced = reduceUserSettings(nextEvents, nextRevertedMap);
    for (const s of reduced.values()) {
      stmts.push({
        sql: `INSERT INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
              VALUES (?,?,?,?,NULL)
              ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, hlc = excluded.hlc, updated_at = excluded.updated_at;`,
        params: [s.key, JSON.stringify(s.value), s.hlc, nowMs],
      });
    }
    if (rebuildFsrsAll) {
      const { weights } = resolveActiveFsrsWeights(nextEvents, nextRevertedMap);
      stmts.push({
        sql: `INSERT INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
              VALUES ('fsrs_weights', ?, ?, ?, NULL)
              ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, hlc = excluded.hlc, updated_at = excluded.updated_at;`,
        params: [JSON.stringify(weights), revEvent.hlc, nowMs],
      });
    }
  }

  const mergedReverted = [...new Set([...alreadyReverted, ...revertedEntityIds])];
  stmts.push({
    sql: `UPDATE agent_audit_logs
          SET revert_status = ?, revert_summary_json = ?, reverted_at = COALESCE(reverted_at, ?)
          WHERE op_id = ?;`,
    params: [
      finalStatus,
      JSON.stringify({
        reverted_entity_ids: mergedReverted,
        skipped_items: skippedItems,
        revert_event_id: revEvent.event_id,
      }),
      nowMs,
      params.opId,
    ],
  });

  await userDb.atomicBatch(stmts);
  return {
    ok: true,
    alreadyReverted: false,
    revertedCount: revertedEntityIds.length,
    skippedCount: skippedItems.length,
    skippedItems,
    status: finalStatus,
    revertEventId: revEvent.event_id,
  };
}
