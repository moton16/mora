import type { SqlStatement } from '@mora/core/db';
import { type DeviceId, type GlobalWordId, isGlobalWordId } from '@mora/core/domain';
import { createMoraFsrs6Engine } from '@mora/core/fsrs';
import {
  buildRevertedMap,
  CONFLICTING_USER_TYPES,
  compareCardEvents,
  compareEventsByHlc,
  type EntityType,
  type OpRevertedCompensation,
  type OpRevertedSkippedItem,
  reduceAgentArticles,
  reduceAgentWordOverlays,
  reduceCardState,
  reduceCustomWords,
  reduceUserNotes,
  reduceUserSettings,
  reduceWordbookItems,
  reduceWordbooks,
  resolveActiveFsrsWeights,
  type SyncEventEnvelope,
  type SyncEventType,
  type SyncOrigin,
} from '@mora/core/sync';
import { MoraBridgeError } from '../config/errors.ts';
import type { NodeSqliteExecutor } from '../db/nodeSqliteExecutor.ts';
import type { UserRepo } from '../db/userRepo.ts';
import type { SyncCoordinator } from '../sync/coordinator.ts';

interface AuditRow {
  op_id: string;
  tool_name: string;
  device_id: string;
  reason: string;
  summary: string;
  before_snapshot_json: string;
  after_snapshot_json: string;
  affected_event_ids_json: string;
  affected_entity_ids_json: string;
  revert_status: 'active' | 'partial' | 'full';
  revert_summary_json: string | null;
  reverted_at: number | null;
  created_at: number;
}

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

function toEnvelope(r: RawSyncEventRow): SyncEventEnvelope {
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

export class AuditService {
  private readonly userDb: NodeSqliteExecutor;
  private readonly userRepo: UserRepo;
  private readonly deviceId: DeviceId;
  private readonly syncCoordinator: SyncCoordinator;

  constructor(deps: {
    userDb: NodeSqliteExecutor;
    userRepo: UserRepo;
    deviceId: DeviceId;
    syncCoordinator: SyncCoordinator;
  }) {
    this.userDb = deps.userDb;
    this.userRepo = deps.userRepo;
    this.deviceId = deps.deviceId;
    this.syncCoordinator = deps.syncCoordinator;
  }

  async listAuditLogs(
    params: {
      revert_status?: 'all' | 'active' | 'partial' | 'full';
      tool_name?: string;
      limit?: number;
      cursor?: string;
    } = {},
  ) {
    const limit = Math.min(100, Math.max(1, params.limit ?? 20));
    const offset = params.cursor ? Math.max(0, Number.parseInt(params.cursor, 10) || 0) : 0;
    const conds: string[] = [];
    const sqlParams: (string | number)[] = [];

    if (params.revert_status && params.revert_status !== 'all') {
      conds.push('revert_status = ?');
      sqlParams.push(params.revert_status);
    }
    if (params.tool_name) {
      conds.push('tool_name = ?');
      sqlParams.push(params.tool_name);
    }

    const whereClause = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = await this.userDb.query<AuditRow>(
      `SELECT * FROM agent_audit_logs ${whereClause} ORDER BY created_at DESC, op_id DESC LIMIT ? OFFSET ?;`,
      [...sqlParams, limit + 1, offset],
    );

    const hasMore = rows.length > limit;
    const slice = rows.slice(0, limit);
    return {
      ok: true as const,
      next_cursor: hasMore ? String(offset + limit) : null,
      items: slice.map((r) => {
        let affectedCount = 0;
        try {
          const arr = JSON.parse(r.affected_entity_ids_json) as string[];
          affectedCount = arr.length;
        } catch {
          affectedCount = 0;
        }
        return {
          op_id: r.op_id,
          tool_name: r.tool_name,
          device_id: r.device_id,
          reason: r.reason,
          summary: r.summary,
          affected_count: affectedCount,
          revert_status: r.revert_status,
          revert_summary: r.revert_summary_json
            ? (JSON.parse(r.revert_summary_json) as Record<string, unknown>)
            : null,
          reverted_at: r.reverted_at,
          created_at: r.created_at,
        };
      }),
    };
  }

  /**
   * Cross-device partial revert engine (spec B2 §4.4 & B1 §3.2):
   * - Idempotent when `revert_status === 'full'`
   * - Checks semantic-domain `origin='user'` conflicts after the target op
   * - NEVER deletes or rolls back `review.logged` with `origin='user'`
   * - Dispatches entity rebuild strictly by `entity_type` (`card`/`schedule` -> FSRS reducer;
   *   `overlay`/`note`/`article`/`wordbook`/`custom_word`/`settings`/`fsrs_params` -> dedicated reducers)
   */
  async revertOperation(params: {
    op_id: string;
    skip_if_user_modified?: boolean;
    dry_run?: boolean;
    reason?: string;
  }) {
    const skipIfUserModified = params.skip_if_user_modified ?? true;
    const dryRun = Boolean(params.dry_run);
    const audit = await this.userDb.queryOne<AuditRow>(
      `SELECT * FROM agent_audit_logs WHERE op_id = ?;`,
      [params.op_id],
    );
    if (!audit) {
      throw new MoraBridgeError('NOT_FOUND', `Audit op not found: ${params.op_id}`);
    }

    if (audit.revert_status === 'full') {
      return {
        ok: true as const,
        dry_run: dryRun,
        target_op_id: params.op_id,
        already_reverted: true,
        revert_mode: 'noop' as const,
        reverted_count: 0,
        skipped_count: 0,
        skipped_items: [] as OpRevertedSkippedItem[],
        revert_event_id: null,
      };
    }

    const allEventRows = await this.userDb.query<RawSyncEventRow>(
      `SELECT event_id, v, device_id, seq, type, entity_type, entity_id,
              hlc, event_time, op_id, batch_id, origin, payload_json
       FROM sync_events ORDER BY event_time ASC, hlc ASC, event_id ASC;`,
    );
    const allEvents = allEventRows.map(toEnvelope);
    const existingRevertedMap = buildRevertedMap(allEvents);

    const opEvents = allEvents.filter((e) => e.op_id === params.op_id);
    const prevSummary = audit.revert_summary_json
      ? (JSON.parse(audit.revert_summary_json) as { reverted_entity_ids?: string[] })
      : null;
    const alreadyRevertedEntities = new Set<string>(prevSummary?.reverted_entity_ids ?? []);

    interface RevertTarget {
      entity_type: EntityType;
      entity_id: string;
      event: SyncEventEnvelope;
      word_id?: GlobalWordId;
    }

    const targets: RevertTarget[] = [];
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

    const revertedTargets: RevertTarget[] = [];
    const revertedEntityIds: string[] = [];
    const revertedEventIds: string[] = [];
    const skippedItems: OpRevertedSkippedItem[] = [];
    const compensations: OpRevertedCompensation[] = [];

    for (const t of targets) {
      if (alreadyRevertedEntities.has(t.entity_id)) continue;

      let conflict: SyncEventEnvelope | undefined;
      if (skipIfUserModified) {
        const blockers = CONFLICTING_USER_TYPES[t.event.type];
        if (blockers) {
          conflict = allEvents.find((u) => {
            if (u.origin !== 'user') return false;
            if (!blockers.has(u.type)) return false;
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
            if (t.entity_type === 'card' || t.entity_type === 'schedule') {
              return compareCardEvents(u, t.event) > 0;
            }
            return compareEventsByHlc(u, t.event) > 0;
          });
        }
      }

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

    const revertMode: 'full' | 'partial' | 'noop' =
      revertedTargets.length === 0 ? 'noop' : skippedItems.length > 0 ? 'partial' : 'full';

    if (dryRun) {
      return {
        ok: true as const,
        dry_run: true,
        target_op_id: params.op_id,
        already_reverted: false,
        revert_mode: revertMode,
        reverted_count: revertedEntityIds.length,
        skipped_count: skippedItems.length,
        skipped_items: skippedItems,
        revert_event_id: null,
      };
    }

    if (revertedTargets.length === 0) {
      return {
        ok: true as const,
        dry_run: false,
        target_op_id: params.op_id,
        already_reverted: false,
        revert_mode: 'noop' as const,
        reverted_count: 0,
        skipped_count: skippedItems.length,
        skipped_items: skippedItems,
        revert_event_id: null,
      };
    }

    const nowMs = Date.now();
    await this.userRepo.ensureDeviceRegistered();
    const { clock, nextSeq } = await this.userRepo.createClockAndSeq();
    const revEv = this.userRepo.buildEventEnvelope({
      clock,
      seq: nextSeq(),
      type: 'op.reverted',
      entityType: 'audit',
      entityId: params.op_id,
      eventTime: nowMs,
      origin: 'user',
      payload: {
        target_op_id: params.op_id,
        revert_mode: revertMode === 'partial' ? 'partial' : 'full',
        reverted_event_ids: revertedEventIds,
        reverted_entity_ids: revertedEntityIds,
        skip_if_user_modified: skipIfUserModified,
        skipped_items: skippedItems,
        compensations,
      },
    });

    const nextAllEvents = [...allEvents, revEv];
    const nextRevertedMap = buildRevertedMap(nextAllEvents);
    const stmts: SqlStatement[] = [...this.userRepo.buildInsertSyncEventStmts(revEv, nowMs)];

    const affectedCardIds = new Set<GlobalWordId>();
    const affectedOverlayIds = new Set<string>();
    const affectedNoteIds = new Set<string>();
    const affectedArticleIds = new Set<string>();
    const affectedCustomWordIds = new Set<string>();
    const affectedWordbookIds = new Set<string>();
    const affectedWordbookItemKeys = new Set<string>();
    let rebuildSettings = false;
    let rebuildFsrsAll = false;

    for (const t of revertedTargets) {
      if (t.entity_type === 'card' || t.entity_type === 'schedule') {
        if (t.word_id) affectedCardIds.add(t.word_id);
      } else if (t.entity_type === 'overlay') {
        affectedOverlayIds.add(t.entity_id);
      } else if (t.entity_type === 'note') {
        affectedNoteIds.add(t.entity_id);
      } else if (t.entity_type === 'article') {
        affectedArticleIds.add(t.entity_id);
      } else if (t.entity_type === 'custom_word') {
        affectedCustomWordIds.add(t.entity_id);
      } else if (t.entity_type === 'wordbook') {
        if (t.entity_id.includes('::')) {
          affectedWordbookItemKeys.add(t.entity_id);
        } else {
          affectedWordbookIds.add(t.entity_id);
        }
      } else if (t.entity_type === 'settings') {
        rebuildSettings = true;
      } else if (t.entity_type === 'fsrs_params') {
        rebuildSettings = true;
        rebuildFsrsAll = true;
      }
    }

    if (rebuildSettings) {
      const reducedSettings = reduceUserSettings(nextAllEvents, nextRevertedMap);
      stmts.push({ sql: `DELETE FROM user_settings;` });
      for (const s of reducedSettings.values()) {
        stmts.push({
          sql: `INSERT INTO user_settings (key, value_json, hlc, updated_at, deleted_at) VALUES (?,?,?,?,NULL);`,
          params: [s.key, JSON.stringify(s.value), s.hlc, nowMs],
        });
      }
      const { weights } = resolveActiveFsrsWeights(nextAllEvents, nextRevertedMap);
      if (rebuildFsrsAll) {
        stmts.push({
          sql: `INSERT INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
                VALUES ('fsrs_weights', ?, ?, ?, NULL)
                ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, hlc = excluded.hlc, updated_at = excluded.updated_at;`,
          params: [JSON.stringify(weights), revEv.hlc, nowMs],
        });
      }
    }

    if (rebuildFsrsAll) {
      const allCards = await this.userDb.query<{ word_id: string }>(
        `SELECT word_id FROM fsrs_cards;`,
      );
      for (const r of allCards) {
        if (isGlobalWordId(r.word_id)) affectedCardIds.add(r.word_id);
      }
    }

    if (affectedCardIds.size > 0) {
      const { weights } = resolveActiveFsrsWeights(nextAllEvents, nextRevertedMap);
      const engine = createMoraFsrs6Engine({ weights, clipWeights: true });
      const cardEventsByWord = await this.userRepo.getCardEventsForWords(
        Array.from(affectedCardIds),
      );
      for (const wid of affectedCardIds) {
        const reduced = reduceCardState(
          wid,
          cardEventsByWord.get(wid) ?? [],
          nextRevertedMap,
          engine,
        );
        stmts.push({
          sql: `INSERT INTO fsrs_cards (
            word_id, state, due_at, stability, difficulty, reps, lapses, last_review_at,
            is_mastered, is_starred, is_leech, boost_until, due_override_event_id,
            last_hlc, last_event_id, updated_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(word_id) DO UPDATE SET
            state = excluded.state, due_at = excluded.due_at, stability = excluded.stability,
            difficulty = excluded.difficulty, reps = excluded.reps, lapses = excluded.lapses,
            last_review_at = excluded.last_review_at, is_mastered = excluded.is_mastered,
            is_starred = excluded.is_starred, is_leech = excluded.is_leech,
            boost_until = excluded.boost_until, due_override_event_id = excluded.due_override_event_id,
            last_hlc = excluded.last_hlc, last_event_id = excluded.last_event_id, updated_at = excluded.updated_at;`,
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

    if (affectedOverlayIds.size > 0) {
      const overlays = reduceAgentWordOverlays(nextAllEvents, nextRevertedMap);
      for (const oid of affectedOverlayIds) {
        const row = overlays.get(oid);
        if (!row) {
          stmts.push({
            sql: `UPDATE agent_word_overlays SET deleted_at = ?, updated_at = ? WHERE id = ?;`,
            params: [nowMs, nowMs, oid],
          });
        } else {
          stmts.push({
            sql: `INSERT OR REPLACE INTO agent_word_overlays (id, word_id, kind, payload_json, origin, batch_id, license_tag, rank_priority, hlc, updated_at, deleted_at)
                  VALUES (?,?,?,?,?,?,?,?,?,?,?);`,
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

    if (affectedNoteIds.size > 0) {
      const notes = reduceUserNotes(nextAllEvents, nextRevertedMap);
      for (const nid of affectedNoteIds) {
        const row = notes.get(nid);
        if (!row) {
          stmts.push({
            sql: `UPDATE user_notes SET deleted_at = ?, updated_at = ? WHERE id = ? AND origin != 'user';`,
            params: [nowMs, nowMs, nid],
          });
        } else {
          stmts.push({
            sql: `INSERT OR REPLACE INTO user_notes (id, word_id, content_md, content_sha256, origin, base_hlc, conflict_of_id, batch_id, last_event_id, hlc, updated_at, deleted_at)
                  VALUES (?,?,?,?,?,?,?,?,?,?,?,?);`,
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

    if (affectedArticleIds.size > 0) {
      const articles = reduceAgentArticles(nextAllEvents, nextRevertedMap);
      for (const aid of affectedArticleIds) {
        const row = articles.get(aid);
        if (!row) {
          stmts.push({
            sql: `UPDATE agent_articles SET deleted_at = ?, updated_at = ? WHERE id = ?;`,
            params: [nowMs, nowMs, aid],
          });
        } else {
          stmts.push({
            sql: `INSERT OR REPLACE INTO agent_articles (id, title, article_type, content_md, target_word_ids_json, is_read, origin, batch_id, hlc, read_hlc, created_at, updated_at, deleted_at)
                  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?);`,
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

    if (affectedCustomWordIds.size > 0) {
      const cws = reduceCustomWords(nextAllEvents, nextRevertedMap);
      for (const cid of affectedCustomWordIds) {
        const row = cws.get(cid);
        if (!row) {
          stmts.push({
            sql: `UPDATE custom_words SET deleted_at = ?, updated_at = ? WHERE word_id = ?;`,
            params: [nowMs, nowMs, cid],
          });
        } else {
          stmts.push({
            sql: `INSERT OR REPLACE INTO custom_words (word_id, word, norm_lemma, phonetic_us, phonetic_uk, syllable_display, pos_defs_json, source_ref, origin, license_tag, hlc, updated_at, deleted_at)
                  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?);`,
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

    if (affectedWordbookIds.size > 0) {
      const wbs = reduceWordbooks(nextAllEvents, nextRevertedMap);
      for (const bid of affectedWordbookIds) {
        const row = wbs.get(bid);
        if (!row) {
          stmts.push({
            sql: `UPDATE wordbooks SET deleted_at = ?, updated_at = ? WHERE id = ?;`,
            params: [nowMs, nowMs, bid],
          });
        } else {
          stmts.push({
            sql: `INSERT OR REPLACE INTO wordbooks (id, name, category, description, source_type, hlc, created_at, updated_at, deleted_at)
                  VALUES (?,?,?,?,?,?,?,?,?);`,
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

    if (affectedWordbookItemKeys.size > 0) {
      const items = reduceWordbookItems(nextAllEvents, nextRevertedMap);
      for (const key of affectedWordbookItemKeys) {
        const [bookId, wordId] = key.split('::');
        if (!bookId || !wordId) continue;
        const row = items.get(key);
        if (!row) {
          stmts.push({
            sql: `UPDATE wordbook_items SET deleted_at = ?, updated_at = ? WHERE book_id = ? AND word_id = ?;`,
            params: [nowMs, nowMs, bookId, wordId],
          });
        } else {
          stmts.push({
            sql: `INSERT OR REPLACE INTO wordbook_items (book_id, word_id, ord, added_at, hlc, updated_at, deleted_at)
                  VALUES (?,?,?,?,?,?,?);`,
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

    const mergedReverted = [...new Set([...alreadyRevertedEntities, ...revertedEntityIds])];
    const finalStatus: 'partial' | 'full' = skippedItems.length > 0 ? 'partial' : 'full';
    stmts.push({
      sql: `UPDATE agent_audit_logs SET revert_status = ?, revert_summary_json = ?, reverted_at = COALESCE(reverted_at, ?) WHERE op_id = ?;`,
      params: [
        finalStatus,
        JSON.stringify({
          reverted_entity_ids: mergedReverted,
          skipped_items: skippedItems,
          revert_event_id: revEv.event_id,
        }),
        nowMs,
        params.op_id,
      ],
    });

    await this.userDb.atomicBatch(stmts);
    this.syncCoordinator.notifyWrite();

    return {
      ok: true as const,
      dry_run: false,
      target_op_id: params.op_id,
      already_reverted: false,
      revert_mode: finalStatus,
      reverted_count: revertedEntityIds.length,
      skipped_count: skippedItems.length,
      skipped_items: skippedItems,
      revert_event_id: revEv.event_id,
    };
  }
}
