import type { SqlStatement } from '@mora/core/db';
import {
  type DeviceId,
  type GlobalWordId,
  isGlobalWordId,
  parseBuiltinWordId,
  sha256Hex,
} from '@mora/core/domain';
import { generateUuidV7, type OverlayKind } from '@mora/core/sync';
import { BRIDGE_LIMITS, MoraBridgeError } from '../config/errors.ts';
import type { NodeSqliteExecutor } from '../db/nodeSqliteExecutor.ts';
import type { UserRepo } from '../db/userRepo.ts';
import type { SyncCoordinator } from '../sync/coordinator.ts';

export interface EnrichEntryInput {
  word_id: GlobalWordId;
  kind: OverlayKind;
  rank_priority?: number;
  payload: Record<string, unknown>;
}

export interface AppendAgentNoteInput {
  word_id: GlobalWordId;
  content_md: string;
  heading?: string;
}

export class EnrichService {
  private readonly userDb: NodeSqliteExecutor;
  private readonly wordsDb: NodeSqliteExecutor | null;
  private readonly userRepo: UserRepo;
  private readonly deviceId: DeviceId;
  private readonly syncCoordinator: SyncCoordinator;

  constructor(deps: {
    userDb: NodeSqliteExecutor;
    wordsDb: NodeSqliteExecutor | null;
    userRepo: UserRepo;
    deviceId: DeviceId;
    syncCoordinator: SyncCoordinator;
  }) {
    this.userDb = deps.userDb;
    this.wordsDb = deps.wordsDb;
    this.userRepo = deps.userRepo;
    this.deviceId = deps.deviceId;
    this.syncCoordinator = deps.syncCoordinator;
  }

  private async wordExists(wordId: GlobalWordId): Promise<boolean> {
    if (wordId.startsWith('c:')) {
      const row = await this.userDb.queryOne<{ word_id: string }>(
        `SELECT word_id FROM custom_words WHERE word_id = ? AND deleted_at IS NULL;`,
        [wordId],
      );
      return Boolean(row);
    }
    const bId = parseBuiltinWordId(wordId);
    if (bId === null) return false;
    if (!this.wordsDb) {
      const card = await this.userDb.queryOne<{ word_id: string }>(
        `SELECT word_id FROM fsrs_cards WHERE word_id = ?;`,
        [wordId],
      );
      return Boolean(card);
    }
    const w = await this.wordsDb.queryOne<{ id: number }>(`SELECT id FROM words WHERE id = ?;`, [
      bId,
    ]);
    return Boolean(w);
  }

  async batchEnrichWords(params: {
    batch_id?: string;
    replace_existing_agent_kind?: boolean;
    dry_run?: boolean;
    reason: string;
    entries: EnrichEntryInput[];
  }) {
    if (!params.reason || params.reason.trim().length < BRIDGE_LIMITS.MIN_REASON_LEN) {
      throw new MoraBridgeError(
        'INVALID_INPUT',
        `reason must be at least ${BRIDGE_LIMITS.MIN_REASON_LEN} characters`,
      );
    }
    if (!Array.isArray(params.entries) || params.entries.length === 0) {
      throw new MoraBridgeError('INVALID_INPUT', 'entries must contain 1..50 items');
    }
    if (params.entries.length > BRIDGE_LIMITS.MAX_BATCH_ENRICH) {
      throw new MoraBridgeError(
        'BATCH_LIMIT_EXCEEDED',
        `Batch enrich exceeds limit of ${BRIDGE_LIMITS.MAX_BATCH_ENRICH} entries (got ${params.entries.length})`,
      );
    }

    const dryRun = Boolean(params.dry_run);
    const replaceExisting = Boolean(params.replace_existing_agent_kind);
    const nowMs = Date.now();
    const opId = dryRun ? null : generateUuidV7(nowMs);
    const batchId = params.batch_id?.trim() || opId || generateUuidV7(nowMs);

    const { clock, nextSeq } = await this.userRepo.createClockAndSeq();
    const stmts: SqlStatement[] = [];
    const affectedEventIds: string[] = [];
    const affectedEntityIds: string[] = [];
    const beforeItems: Array<Record<string, unknown>> = [];
    const afterItems: Array<Record<string, unknown>> = [];
    const skippedMissing: string[] = [];
    let writtenCount = 0;
    let replacedCount = 0;

    for (const entry of params.entries) {
      if (!isGlobalWordId(entry.word_id)) {
        skippedMissing.push(entry.word_id);
        continue;
      }
      if (!(await this.wordExists(entry.word_id))) {
        skippedMissing.push(entry.word_id);
        continue;
      }

      if (replaceExisting) {
        const existingAgentRows = await this.userDb.query<{
          id: string;
          word_id: string;
          kind: string;
          payload_json: string;
          origin: string;
          batch_id: string | null;
          license_tag: string;
          rank_priority: number;
          hlc: string;
          updated_at: number;
          deleted_at: number | null;
        }>(
          `SELECT * FROM agent_word_overlays
           WHERE word_id = ? AND kind = ? AND origin = 'agent' AND deleted_at IS NULL;`,
          [entry.word_id, entry.kind],
        );

        for (const oldRow of existingAgentRows) {
          replacedCount += 1;
          if (!dryRun && opId) {
            const delEv = this.userRepo.buildEventEnvelope({
              clock,
              seq: nextSeq(),
              type: 'overlay.deleted',
              entityType: 'overlay',
              entityId: oldRow.id,
              eventTime: nowMs,
              origin: 'agent',
              opId,
              batchId,
              payload: { id: oldRow.id, word_id: entry.word_id, deleted_at: nowMs },
            });
            affectedEventIds.push(delEv.event_id);
            affectedEntityIds.push(oldRow.id);
            beforeItems.push({
              entity_type: 'overlay',
              entity_id: oldRow.id,
              word_id: entry.word_id,
              event_id: delEv.event_id,
              action: 'soft_deleted_replaced',
              prev_row: oldRow,
            });
            stmts.push(...this.userRepo.buildInsertSyncEventStmts(delEv, nowMs));
            stmts.push({
              sql: `UPDATE agent_word_overlays SET deleted_at = ?, updated_at = ?, hlc = ? WHERE id = ?;`,
              params: [nowMs, nowMs, delEv.hlc, oldRow.id],
            });
          }
        }
      }

      writtenCount += 1;
      if (!dryRun && opId) {
        const ovId = generateUuidV7(nowMs);
        const rankPriority = entry.rank_priority ?? 50;
        const payloadJson = JSON.stringify(entry.payload);
        const upEv = this.userRepo.buildEventEnvelope({
          clock,
          seq: nextSeq(),
          type: 'overlay.upserted',
          entityType: 'overlay',
          entityId: ovId,
          eventTime: nowMs,
          origin: 'agent',
          opId,
          batchId,
          payload: {
            id: ovId,
            word_id: entry.word_id,
            kind: entry.kind,
            payload_json: payloadJson,
            origin: 'agent',
            batch_id: batchId,
            license_tag: 'agent-generated',
            rank_priority: rankPriority,
            updated_at: nowMs,
            deleted_at: null,
          },
        });
        affectedEventIds.push(upEv.event_id);
        affectedEntityIds.push(ovId);
        beforeItems.push({
          entity_type: 'overlay',
          entity_id: ovId,
          word_id: entry.word_id,
          event_id: upEv.event_id,
          action: 'created',
          prev_row: null,
        });
        afterItems.push({
          entity_type: 'overlay',
          entity_id: ovId,
          word_id: entry.word_id,
          kind: entry.kind,
        });
        stmts.push(...this.userRepo.buildInsertSyncEventStmts(upEv, nowMs));
        stmts.push({
          sql: `INSERT INTO agent_word_overlays (
            id, word_id, kind, payload_json, origin, batch_id, license_tag, rank_priority, hlc, updated_at, deleted_at
          ) VALUES (?,?,?,?, 'agent', ?, 'agent-generated', ?, ?, ?, NULL);`,
          params: [
            ovId,
            entry.word_id,
            entry.kind,
            payloadJson,
            batchId,
            rankPriority,
            upEv.hlc,
            nowMs,
          ],
        });
      }
    }

    if (!dryRun && stmts.length > 0 && opId) {
      await this.userRepo.ensureDeviceRegistered();
      stmts.push(
        this.userRepo.buildInsertAuditStmt({
          opId,
          toolName: 'mora_batch_enrich_words',
          deviceId: this.deviceId,
          reason: params.reason.trim(),
          summary: `Enriched ${writtenCount} overlay entries (replaced ${replacedCount})`,
          beforeSnapshot: {
            kind: 'overlay_write',
            origin_hlc: clock.peek() ?? '',
            items: beforeItems,
          },
          afterSnapshot: { kind: 'overlay_write', items: afterItems },
          affectedEventIds,
          affectedEntityIds: [...new Set(affectedEntityIds)],
          createdAt: nowMs,
        }),
      );
      await this.userDb.atomicBatch(stmts);
      this.syncCoordinator.notifyWrite();
    }

    return {
      ok: true as const,
      dry_run: dryRun,
      op_id: opId,
      batch_id: batchId,
      written_count: writtenCount,
      replaced_count: replacedCount,
      skipped_missing_word_ids: skippedMissing,
    };
  }

  async appendAgentNote(params: {
    conflict_policy?: 'append_block' | 'replace_agent_only';
    dry_run?: boolean;
    reason: string;
    items: AppendAgentNoteInput[];
  }) {
    if (!params.reason || params.reason.trim().length < BRIDGE_LIMITS.MIN_REASON_LEN) {
      throw new MoraBridgeError(
        'INVALID_INPUT',
        `reason must be at least ${BRIDGE_LIMITS.MIN_REASON_LEN} characters`,
      );
    }
    if (!Array.isArray(params.items) || params.items.length === 0 || params.items.length > 50) {
      throw new MoraBridgeError('BATCH_LIMIT_EXCEEDED', 'items must contain 1..50 entries');
    }

    const policy = params.conflict_policy ?? 'append_block';
    const dryRun = Boolean(params.dry_run);
    const nowMs = Date.now();
    const opId = dryRun ? null : generateUuidV7(nowMs);
    const { clock, nextSeq } = await this.userRepo.createClockAndSeq();
    const stmts: SqlStatement[] = [];
    const affectedEventIds: string[] = [];
    const affectedNoteIds: string[] = [];
    const beforeItems: Array<Record<string, unknown>> = [];
    const afterItems: Array<Record<string, unknown>> = [];
    let userNotesUntouched = 0;

    for (const item of params.items) {
      if (!isGlobalWordId(item.word_id)) {
        throw new MoraBridgeError('INVALID_INPUT', `Invalid word_id: ${item.word_id}`);
      }

      // Count untouched user notes (PHYSICAL ISOLATION: NEVER touch origin='user'!)
      const userCountRow = await this.userDb.queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM user_notes WHERE word_id = ? AND origin = 'user' AND deleted_at IS NULL;`,
        [item.word_id],
      );
      userNotesUntouched += Number(userCountRow?.cnt ?? 0);

      const existingAgent = await this.userDb.queryOne<{
        id: string;
        content_md: string;
        content_sha256: string;
        hlc: string;
        updated_at: number;
      }>(
        `SELECT id, content_md, content_sha256, hlc, updated_at
         FROM user_notes
         WHERE word_id = ? AND origin = 'agent' AND deleted_at IS NULL
         ORDER BY updated_at DESC
         LIMIT 1;`,
        [item.word_id],
      );

      const blockText = item.heading?.trim()
        ? `### ${item.heading.trim()}\n${item.content_md.trim()}`
        : item.content_md.trim();

      const noteId = existingAgent?.id ?? generateUuidV7(nowMs);
      const nextMd =
        existingAgent && policy === 'append_block'
          ? `${existingAgent.content_md.trim()}\n\n${blockText}`
          : blockText;
      const contentHash = sha256Hex(nextMd);

      affectedNoteIds.push(noteId);

      if (!dryRun && opId) {
        const ev = this.userRepo.buildEventEnvelope({
          clock,
          seq: nextSeq(),
          type: 'note.upserted',
          entityType: 'note',
          entityId: noteId,
          eventTime: nowMs,
          origin: 'agent',
          opId,
          batchId: opId,
          payload: {
            id: noteId,
            word_id: item.word_id,
            content_md: nextMd,
            content_sha256: contentHash,
            origin: 'agent',
            base_hlc: existingAgent?.hlc ?? null,
            batch_id: opId,
            updated_at: nowMs,
            deleted_at: null,
          },
        });
        affectedEventIds.push(ev.event_id);
        beforeItems.push({
          entity_type: 'note',
          entity_id: noteId,
          word_id: item.word_id,
          event_id: ev.event_id,
          prev_row: existingAgent ?? null,
        });
        afterItems.push({
          entity_type: 'note',
          entity_id: noteId,
          word_id: item.word_id,
          content_sha256: contentHash,
        });

        stmts.push(...this.userRepo.buildInsertSyncEventStmts(ev, nowMs));
        stmts.push({
          sql: `INSERT INTO user_notes (
            id, word_id, content_md, content_sha256, origin, base_hlc, conflict_of_id,
            batch_id, last_event_id, hlc, updated_at, deleted_at
          ) VALUES (?,?,?,?, 'agent', ?, NULL, ?, ?, ?, ?, NULL)
          ON CONFLICT(id) DO UPDATE SET
            content_md = excluded.content_md,
            content_sha256 = excluded.content_sha256,
            base_hlc = excluded.base_hlc,
            batch_id = excluded.batch_id,
            last_event_id = excluded.last_event_id,
            hlc = excluded.hlc,
            updated_at = excluded.updated_at,
            deleted_at = NULL
          WHERE user_notes.origin = 'agent';`,
          params: [
            noteId,
            item.word_id,
            nextMd,
            contentHash,
            existingAgent?.hlc ?? null,
            opId,
            ev.event_id,
            ev.hlc,
            nowMs,
          ],
        });
      }
    }

    if (!dryRun && stmts.length > 0 && opId) {
      await this.userRepo.ensureDeviceRegistered();
      stmts.push(
        this.userRepo.buildInsertAuditStmt({
          opId,
          toolName: 'mora_append_agent_note',
          deviceId: this.deviceId,
          reason: params.reason.trim(),
          summary: `Upserted ${affectedNoteIds.length} agent notes (${userNotesUntouched} user notes untouched)`,
          beforeSnapshot: { kind: 'agent_note', items: beforeItems },
          afterSnapshot: { kind: 'agent_note', items: afterItems },
          affectedEventIds,
          affectedEntityIds: [...new Set(affectedNoteIds)],
          createdAt: nowMs,
        }),
      );
      await this.userDb.atomicBatch(stmts);
      this.syncCoordinator.notifyWrite();
    }

    return {
      ok: true as const,
      dry_run: dryRun,
      op_id: opId,
      affected_note_ids: affectedNoteIds,
      user_notes_untouched: userNotesUntouched,
    };
  }
}
