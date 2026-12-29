import type { SqlStatement } from '@mora/core/db';
import { type DeviceId, type GlobalWordId, isGlobalWordId } from '@mora/core/domain';
import {
  CARD_STATE,
  createMoraFsrs6Engine,
  DAY_MS,
  type FitReviewSample,
  FSRS_MODEL_VERSION,
  fitFsrs6Weights,
  MIN_FSRS_FIT_LOGS,
  MORA_FSRS6_DEFAULT_WEIGHTS,
  RETENTION_PRESETS,
  type RetentionPreset,
  type ReviewRating,
} from '@mora/core/fsrs';
import { generateUuidV7, type ScheduleAdjustment } from '@mora/core/sync';
import { BRIDGE_LIMITS, MoraBridgeError } from '../config/errors.ts';
import type { NodeSqliteExecutor } from '../db/nodeSqliteExecutor.ts';
import type { UserRepo } from '../db/userRepo.ts';
import type { SyncCoordinator } from '../sync/coordinator.ts';
import { loadAllFsrsCards, loadSchedulerSettings } from './diagnose.service.ts';

function parseDateMidnightUtc(dateStr: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new MoraBridgeError(
      'INVALID_INPUT',
      `Invalid date format (expected YYYY-MM-DD): ${dateStr}`,
    );
  }
  const ms = Date.parse(`${dateStr}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) {
    throw new MoraBridgeError('INVALID_INPUT', `Unparseable date: ${dateStr}`);
  }
  return ms;
}

function toUtcDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function buildDailyHistogram(
  dueTimestamps: readonly number[],
  startMs: number,
  endMs: number,
): Record<string, number> {
  const hist: Record<string, number> = {};
  for (let t = startMs; t <= endMs; t += DAY_MS) {
    hist[toUtcDateKey(t)] = 0;
  }
  for (const due of dueTimestamps) {
    const key = toUtcDateKey(due);
    hist[key] = (hist[key] ?? 0) + 1;
  }
  return hist;
}

export class ScheduleService {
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

  async batchSetMastery(params: {
    word_ids: GlobalWordId[];
    mastered: boolean;
    dry_run?: boolean;
    reason: string;
  }) {
    if (!params.reason || params.reason.trim().length < BRIDGE_LIMITS.MIN_REASON_LEN) {
      throw new MoraBridgeError(
        'INVALID_INPUT',
        `reason must be at least ${BRIDGE_LIMITS.MIN_REASON_LEN} characters`,
      );
    }
    if (!Array.isArray(params.word_ids) || params.word_ids.length === 0) {
      throw new MoraBridgeError('INVALID_INPUT', 'word_ids must contain 1..200 items');
    }
    if (params.word_ids.length > BRIDGE_LIMITS.MAX_BATCH_MASTER) {
      throw new MoraBridgeError(
        'BATCH_LIMIT_EXCEEDED',
        `Batch mastery exceeds limit of ${BRIDGE_LIMITS.MAX_BATCH_MASTER} words`,
      );
    }

    const dryRun = Boolean(params.dry_run);
    const nowMs = Date.now();
    const opId = dryRun ? null : generateUuidV7(nowMs);
    const targetMastered = params.mastered ? 1 : 0;

    const { clock, nextSeq } = await this.userRepo.createClockAndSeq();
    const stmts: SqlStatement[] = [];
    const affectedEventIds: string[] = [];
    const affectedEntityIds: string[] = [];
    const beforeItems: Array<Record<string, unknown>> = [];
    const afterItems: Array<Record<string, unknown>> = [];
    const missingWordIds: string[] = [];
    let changedCount = 0;
    let unchangedCount = 0;

    for (const wid of params.word_ids) {
      if (!isGlobalWordId(wid)) {
        missingWordIds.push(wid);
        continue;
      }
      const row = await this.userDb.queryOne<{ word_id: string; is_mastered: number }>(
        `SELECT word_id, is_mastered FROM fsrs_cards WHERE word_id = ?;`,
        [wid],
      );
      if (!row) {
        missingWordIds.push(wid);
        continue;
      }
      if (row.is_mastered === targetMastered) {
        unchangedCount += 1;
        continue;
      }

      changedCount += 1;
      if (!dryRun && opId) {
        const ev = this.userRepo.buildEventEnvelope({
          clock,
          seq: nextSeq(),
          type: params.mastered ? 'card.mastered' : 'card.unmastered',
          entityType: 'card',
          entityId: wid,
          eventTime: nowMs,
          origin: 'agent',
          opId,
          payload: { source: 'agent_batch' as const },
        });
        affectedEventIds.push(ev.event_id);
        affectedEntityIds.push(wid);
        beforeItems.push({
          entity_type: 'card',
          entity_id: wid,
          event_id: ev.event_id,
          event_type: ev.type,
          order_key: { event_time: ev.event_time, hlc: ev.hlc, event_id: ev.event_id },
          is_mastered: row.is_mastered,
        });
        afterItems.push({ entity_type: 'card', entity_id: wid, is_mastered: targetMastered });
        stmts.push(...this.userRepo.buildInsertSyncEventStmts(ev, nowMs));
        stmts.push({
          sql: `UPDATE fsrs_cards SET is_mastered = ?, last_hlc = ?, last_event_id = ?, updated_at = ? WHERE word_id = ?;`,
          params: [targetMastered, ev.hlc, ev.event_id, nowMs, wid],
        });
      }
    }

    if (!dryRun && stmts.length > 0 && opId) {
      await this.userRepo.ensureDeviceRegistered();
      stmts.push(
        this.userRepo.buildInsertAuditStmt({
          opId,
          toolName: 'mora_batch_set_mastery',
          deviceId: this.deviceId,
          reason: params.reason.trim(),
          summary: `${params.mastered ? 'Mastered' : 'Unmastered'} ${changedCount} words`,
          beforeSnapshot: { kind: 'batch_mastery', items: beforeItems },
          afterSnapshot: { kind: 'batch_mastery', items: afterItems },
          affectedEventIds,
          affectedEntityIds,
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
      changed_count: changedCount,
      unchanged_count: unchangedCount,
      missing_word_ids: missingWordIds,
    };
  }

  async updateQuotaSettings(params: {
    daily_new_goal?: number;
    daily_review_cap?: number;
    desired_retention_preset?: RetentionPreset;
    weekend_light_mode?: boolean;
    weekend_cap_ratio?: number;
    dry_run?: boolean;
    reason: string;
  }) {
    if (!params.reason || params.reason.trim().length < BRIDGE_LIMITS.MIN_REASON_LEN) {
      throw new MoraBridgeError(
        'INVALID_INPUT',
        `reason must be at least ${BRIDGE_LIMITS.MIN_REASON_LEN} characters`,
      );
    }
    const { scheduler, preset } = await loadSchedulerSettings(this.userDb);
    const before = {
      daily_new_goal: scheduler.dailyNewGoal,
      daily_review_cap: scheduler.dailyReviewCap,
      desired_retention: scheduler.desiredRetention,
      preset,
      weekend_light_mode: scheduler.weekendLightMode,
      weekend_cap_ratio: scheduler.weekendCapFactor,
    };

    const nextPreset = params.desired_retention_preset ?? preset;
    const after = {
      daily_new_goal: params.daily_new_goal ?? before.daily_new_goal,
      daily_review_cap: params.daily_review_cap ?? before.daily_review_cap,
      desired_retention: RETENTION_PRESETS[nextPreset],
      preset: nextPreset,
      weekend_light_mode: params.weekend_light_mode ?? before.weekend_light_mode,
      weekend_cap_ratio: params.weekend_cap_ratio ?? before.weekend_cap_ratio,
    };

    const dryRun = Boolean(params.dry_run);
    const nowMs = Date.now();
    const opId = dryRun ? null : generateUuidV7(nowMs);

    if (!dryRun && opId) {
      await this.userRepo.ensureDeviceRegistered();
      const { clock, nextSeq } = await this.userRepo.createClockAndSeq();
      const hlc = clock.tick(nowMs);
      const patchEntries: Record<string, { value: unknown; hlc: string }> = {
        daily_new_goal: { value: after.daily_new_goal, hlc },
        daily_review_cap: { value: after.daily_review_cap, hlc },
        desired_retention: { value: after.desired_retention, hlc },
        desired_retention_preset: { value: after.preset, hlc },
        weekend_light_mode: { value: after.weekend_light_mode, hlc },
        weekend_cap_ratio: { value: after.weekend_cap_ratio, hlc },
      };

      const ev = this.userRepo.buildEventEnvelope({
        clock,
        seq: nextSeq(),
        type: 'settings.patched',
        entityType: 'settings',
        entityId: 'global',
        eventTime: nowMs,
        origin: 'agent',
        opId,
        payload: { patch: patchEntries },
      });

      const stmts: SqlStatement[] = [
        ...this.userRepo.buildInsertSyncEventStmts(ev, nowMs),
        ...Object.entries(patchEntries).map(([k, v]) => ({
          sql: `INSERT INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
                VALUES (?,?,?,?,NULL)
                ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, hlc = excluded.hlc, updated_at = excluded.updated_at, deleted_at = NULL;`,
          params: [k, JSON.stringify(v.value), ev.hlc, nowMs],
        })),
        this.userRepo.buildInsertAuditStmt({
          opId,
          toolName: 'mora_update_quota_settings',
          deviceId: this.deviceId,
          reason: params.reason.trim(),
          summary: `Updated quota settings: new=${after.daily_new_goal}, cap=${after.daily_review_cap}, preset=${after.preset}`,
          beforeSnapshot: { kind: 'settings', before, event_id: ev.event_id, event_type: ev.type },
          afterSnapshot: { kind: 'settings', after },
          affectedEventIds: [ev.event_id],
          affectedEntityIds: ['global'],
          createdAt: nowMs,
        }),
      ];
      await this.userDb.atomicBatch(stmts);
      this.syncCoordinator.notifyWrite();
    }

    return {
      ok: true as const,
      dry_run: dryRun,
      op_id: opId,
      before,
      after,
    };
  }

  async scheduleBreak(params: {
    start_date: string;
    end_date: string;
    spread_days_before?: number;
    spread_days_after?: number;
    max_affected_words?: number;
    dry_run?: boolean;
    reason: string;
  }) {
    if (!params.reason || params.reason.trim().length < BRIDGE_LIMITS.MIN_REASON_LEN) {
      throw new MoraBridgeError(
        'INVALID_INPUT',
        `reason must be at least ${BRIDGE_LIMITS.MIN_REASON_LEN} characters`,
      );
    }
    const startMs = parseDateMidnightUtc(params.start_date);
    const endMs = parseDateMidnightUtc(params.end_date) + DAY_MS - 1;
    if (endMs < startMs) {
      throw new MoraBridgeError('INVALID_INPUT', 'end_date must be >= start_date');
    }

    const beforeDays = Math.min(14, Math.max(0, params.spread_days_before ?? 5));
    const afterDays = Math.min(14, Math.max(0, params.spread_days_after ?? 5));
    if (beforeDays === 0 && afterDays === 0) {
      throw new MoraBridgeError(
        'INVALID_INPUT',
        'At least one of spread_days_before or spread_days_after must be > 0',
      );
    }
    const maxAffected = Math.min(
      BRIDGE_LIMITS.MAX_BATCH_SCHEDULE,
      Math.max(1, params.max_affected_words ?? 500),
    );
    const dryRun = Boolean(params.dry_run);
    const nowMs = Date.now();

    const cards = await loadAllFsrsCards(this.userDb);
    const inBreak = cards
      .filter(
        (c) =>
          c.is_mastered === 0 &&
          c.state !== CARD_STATE.New &&
          c.due_at !== null &&
          c.due_at >= startMs &&
          c.due_at <= endMs,
      )
      .sort((a, b) => (a.due_at ?? 0) - (b.due_at ?? 0));

    const truncated = inBreak.length > maxAffected;
    const selected = inBreak.slice(0, maxAffected);

    // Build candidate target days strictly outside [startMs, endMs] and >= today
    const candidateDays: number[] = [];
    for (let d = beforeDays; d >= 1; d--) {
      const t = startMs - d * DAY_MS;
      if (t + DAY_MS > nowMs) candidateDays.push(t + 12 * 3600 * 1000);
    }
    for (let d = 1; d <= afterDays; d++) {
      const t = parseDateMidnightUtc(params.end_date) + d * DAY_MS + 12 * 3600 * 1000;
      candidateDays.push(t);
    }
    if (candidateDays.length === 0) {
      candidateDays.push(parseDateMidnightUtc(params.end_date) + DAY_MS + 12 * 3600 * 1000);
    }

    const histStart = Math.min(startMs - beforeDays * DAY_MS, startMs);
    const histEnd = parseDateMidnightUtc(params.end_date) + afterDays * DAY_MS;
    const beforeDueList = selected.map((c) => c.due_at ?? startMs);
    const fallbackDue = parseDateMidnightUtc(params.end_date) + DAY_MS + 12 * 3600 * 1000;
    const adjustments: ScheduleAdjustment[] = selected.map((c, idx) => ({
      word_id: c.word_id,
      prev_due_at: c.due_at ?? startMs,
      new_due_at: candidateDays[idx % candidateDays.length] ?? fallbackDue,
    }));

    const opId = dryRun ? null : generateUuidV7(nowMs);
    if (!dryRun && opId && adjustments.length > 0) {
      await this.userRepo.ensureDeviceRegistered();
      const { clock, nextSeq } = await this.userRepo.createClockAndSeq();
      const ev = this.userRepo.buildEventEnvelope({
        clock,
        seq: nextSeq(),
        type: 'schedule.break_applied',
        entityType: 'schedule',
        entityId: opId,
        eventTime: nowMs,
        origin: 'agent',
        opId,
        payload: {
          strategy: 'spread_before_after',
          params: {
            start_date: params.start_date,
            end_date: params.end_date,
            spread_days_before: beforeDays,
            spread_days_after: afterDays,
          },
          adjustments,
        },
      });

      const stmts: SqlStatement[] = [
        ...this.userRepo.buildInsertSyncEventStmts(ev, nowMs),
        ...adjustments.map((adj) => ({
          sql: `UPDATE fsrs_cards SET due_at = ?, due_override_event_id = ?, last_hlc = ?, last_event_id = ?, updated_at = ? WHERE word_id = ?;`,
          params: [adj.new_due_at, ev.event_id, ev.hlc, ev.event_id, nowMs, adj.word_id],
        })),
        this.userRepo.buildInsertAuditStmt({
          opId,
          toolName: 'mora_schedule_break',
          deviceId: this.deviceId,
          reason: params.reason.trim(),
          summary: `Spread ${adjustments.length} cards out of break [${params.start_date}, ${params.end_date}]`,
          beforeSnapshot: {
            kind: 'schedule_adjust',
            origin_hlc: ev.hlc,
            event_id: ev.event_id,
            event_type: ev.type,
            order_key: { event_time: ev.event_time, hlc: ev.hlc, event_id: ev.event_id },
            adjustments,
          },
          afterSnapshot: { kind: 'schedule_adjust', affected_count: adjustments.length },
          affectedEventIds: [ev.event_id],
          affectedEntityIds: adjustments.map((a) => a.word_id),
          createdAt: nowMs,
        }),
      ];
      await this.userDb.atomicBatch(stmts);
      this.syncCoordinator.notifyWrite();
    }

    return {
      ok: true as const,
      dry_run: dryRun,
      op_id: opId,
      affected_count: adjustments.length,
      truncated_by_limit: truncated,
      before_daily_histogram: buildDailyHistogram(beforeDueList, histStart, histEnd),
      after_daily_histogram: buildDailyHistogram(
        adjustments.map((a) => a.new_due_at),
        histStart,
        histEnd,
      ),
      revert_hint: opId
        ? `Call mora_revert_operation(op_id="${opId}") or \`mora revert ${opId}\` to restore original due dates.`
        : 'dry_run only',
    };
  }

  async flattenBacklog(params: {
    target_daily_cap: number;
    max_days?: number;
    strategy?: 'utility_aging_buckets' | 'even_spread';
    min_overdue_days?: number;
    max_affected_words?: number;
    dry_run?: boolean;
    reason: string;
  }) {
    if (!params.reason || params.reason.trim().length < BRIDGE_LIMITS.MIN_REASON_LEN) {
      throw new MoraBridgeError(
        'INVALID_INPUT',
        `reason must be at least ${BRIDGE_LIMITS.MIN_REASON_LEN} characters`,
      );
    }
    const cap = Math.min(300, Math.max(20, params.target_daily_cap));
    const maxDays = Math.min(60, Math.max(3, params.max_days ?? 21));
    const strategy = params.strategy ?? 'utility_aging_buckets';
    const minOverdueDays = Math.max(2, params.min_overdue_days ?? 2);
    const maxAffected = Math.min(
      BRIDGE_LIMITS.MAX_BATCH_SCHEDULE,
      Math.max(1, params.max_affected_words ?? 500),
    );
    const dryRun = Boolean(params.dry_run);
    const nowMs = Date.now();

    const { scheduler, activeWeights } = await loadSchedulerSettings(this.userDb);
    const engine = createMoraFsrs6Engine({
      desiredRetention: scheduler.desiredRetention,
      weights: activeWeights,
    });
    const cards = await loadAllFsrsCards(this.userDb);

    const overdueCutoff = nowMs - minOverdueDays * DAY_MS;
    const overdue = cards
      .filter(
        (c) =>
          c.is_mastered === 0 &&
          c.state !== CARD_STATE.New &&
          c.due_at !== null &&
          c.due_at <= overdueCutoff,
      )
      .map((c) => {
        const r = engine.retrievability(c, nowMs);
        const deltaS = engine.deltaStabilityOnGood(c, nowMs);
        const overdueDays = (nowMs - (c.due_at ?? nowMs)) / DAY_MS;
        return { card: c, score: r * deltaS * (1 + Math.log1p(overdueDays)) };
      });

    if (strategy === 'utility_aging_buckets') {
      overdue.sort((a, b) => b.score - a.score);
    } else {
      overdue.sort((a, b) => (a.card.due_at ?? 0) - (b.card.due_at ?? 0));
    }

    const truncated = overdue.length > maxAffected;
    const selected = overdue.slice(0, maxAffected);

    const adjustments: ScheduleAdjustment[] = selected.map((item, idx) => {
      const dayBucket = Math.min(maxDays - 1, Math.floor(idx / cap));
      const newDue = nowMs + dayBucket * DAY_MS + 12 * 3600 * 1000;
      return {
        word_id: item.card.word_id,
        prev_due_at: item.card.due_at ?? nowMs,
        new_due_at: newDue,
      };
    });

    const histStart = nowMs;
    const histEnd = nowMs + (maxDays - 1) * DAY_MS;
    const opId = dryRun ? null : generateUuidV7(nowMs);

    if (!dryRun && opId && adjustments.length > 0) {
      await this.userRepo.ensureDeviceRegistered();
      const { clock, nextSeq } = await this.userRepo.createClockAndSeq();
      const ev = this.userRepo.buildEventEnvelope({
        clock,
        seq: nextSeq(),
        type: 'schedule.flattened',
        entityType: 'schedule',
        entityId: opId,
        eventTime: nowMs,
        origin: 'agent',
        opId,
        payload: {
          strategy,
          params: { target_daily_cap: cap, max_days: maxDays, min_overdue_days: minOverdueDays },
          adjustments,
        },
      });

      const stmts: SqlStatement[] = [
        ...this.userRepo.buildInsertSyncEventStmts(ev, nowMs),
        ...adjustments.map((adj) => ({
          sql: `UPDATE fsrs_cards SET due_at = ?, due_override_event_id = ?, last_hlc = ?, last_event_id = ?, updated_at = ? WHERE word_id = ?;`,
          params: [adj.new_due_at, ev.event_id, ev.hlc, ev.event_id, nowMs, adj.word_id],
        })),
        this.userRepo.buildInsertAuditStmt({
          opId,
          toolName: 'mora_flatten_backlog',
          deviceId: this.deviceId,
          reason: params.reason.trim(),
          summary: `Flattened ${adjustments.length} overdue cards over ${maxDays} days (cap=${cap}/day)`,
          beforeSnapshot: {
            kind: 'schedule_adjust',
            origin_hlc: ev.hlc,
            event_id: ev.event_id,
            event_type: ev.type,
            order_key: { event_time: ev.event_time, hlc: ev.hlc, event_id: ev.event_id },
            adjustments,
          },
          afterSnapshot: { kind: 'schedule_adjust', affected_count: adjustments.length },
          affectedEventIds: [ev.event_id],
          affectedEntityIds: adjustments.map((a) => a.word_id),
          createdAt: nowMs,
        }),
      ];
      await this.userDb.atomicBatch(stmts);
      this.syncCoordinator.notifyWrite();
    }

    return {
      ok: true as const,
      dry_run: dryRun,
      op_id: opId,
      affected_count: adjustments.length,
      truncated_by_limit: truncated,
      before_daily_histogram: buildDailyHistogram(
        selected.map((s) => s.card.due_at ?? nowMs),
        histStart,
        histEnd,
      ),
      after_daily_histogram: buildDailyHistogram(
        adjustments.map((a) => a.new_due_at),
        histStart,
        histEnd,
      ),
      revert_hint: opId
        ? `Call mora_revert_operation(op_id="${opId}") or \`mora revert ${opId}\` to restore original due dates.`
        : 'dry_run only',
    };
  }

  async fitFsrsWeights(params: {
    exclude_hint_reviews?: boolean;
    min_improvement_delta?: number;
    dry_run?: boolean;
    reason: string;
  }) {
    if (!params.reason || params.reason.trim().length < BRIDGE_LIMITS.MIN_REASON_LEN) {
      throw new MoraBridgeError(
        'INVALID_INPUT',
        `reason must be at least ${BRIDGE_LIMITS.MIN_REASON_LEN} characters`,
      );
    }

    const excludeHint = params.exclude_hint_reviews ?? true;
    const rows = await this.userDb.query<{
      word_id: string;
      rating: ReviewRating;
      used_hint: number;
      reviewed_at: number;
    }>(
      `SELECT word_id, rating, used_hint, reviewed_at
       FROM review_logs
       ${excludeHint ? 'WHERE used_hint = 0' : ''}
       ORDER BY reviewed_at ASC;`,
    );

    if (rows.length < MIN_FSRS_FIT_LOGS) {
      throw new MoraBridgeError(
        'INSUFFICIENT_LOGS',
        `At least ${MIN_FSRS_FIT_LOGS} valid review logs are required for FSRS-6 fitting (current: ${rows.length}).`,
        {
          details: {
            valid_log_count: rows.length,
            required: MIN_FSRS_FIT_LOGS,
            deficit: MIN_FSRS_FIT_LOGS - rows.length,
          },
        },
      );
    }

    const samples: FitReviewSample[] = rows.map((r) => ({
      wordId: r.word_id,
      rating: r.rating,
      reviewedAt: r.reviewed_at,
      usedHint: r.used_hint === 1,
    }));

    const { scheduler, activeWeights } = await loadSchedulerSettings(this.userDb);
    const fitRes = fitFsrs6Weights(samples, {
      baselineWeights: activeWeights ?? MORA_FSRS6_DEFAULT_WEIGHTS,
      excludeHintReviews: excludeHint,
      minImprovementDelta: params.min_improvement_delta ?? 0.002,
      desiredRetention: scheduler.desiredRetention,
    });

    const dryRun = Boolean(params.dry_run);
    const nowMs = Date.now();
    const opId = !dryRun && fitRes.applied ? generateUuidV7(nowMs) : null;

    if (!dryRun && fitRes.applied && opId) {
      await this.userRepo.ensureDeviceRegistered();
      const { clock, nextSeq } = await this.userRepo.createClockAndSeq();
      const ev = this.userRepo.buildEventEnvelope({
        clock,
        seq: nextSeq(),
        type: 'fsrs_params.updated',
        entityType: 'fsrs_params',
        entityId: 'global',
        eventTime: nowMs,
        origin: 'agent',
        opId,
        payload: {
          weights: fitRes.candidate_weights,
          version: FSRS_MODEL_VERSION,
          sample_size: fitRes.valid_log_count,
          metrics: {
            logloss: fitRes.metrics.candidate_log_loss,
            rmse: fitRes.metrics.candidate_rmse_bins,
          },
        },
      });

      const stmts: SqlStatement[] = [
        ...this.userRepo.buildInsertSyncEventStmts(ev, nowMs),
        {
          sql: `INSERT INTO user_settings (key, value_json, hlc, updated_at, deleted_at)
                VALUES ('fsrs_weights', ?, ?, ?, NULL)
                ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, hlc = excluded.hlc, updated_at = excluded.updated_at, deleted_at = NULL;`,
          params: [JSON.stringify(fitRes.candidate_weights), ev.hlc, nowMs],
        },
        this.userRepo.buildInsertAuditStmt({
          opId,
          toolName: 'mora_fit_fsrs_weights',
          deviceId: this.deviceId,
          reason: params.reason.trim(),
          summary: `Fitted FSRS-6 weights on ${fitRes.valid_log_count} logs (logloss ${fitRes.metrics.baseline_log_loss} -> ${fitRes.metrics.candidate_log_loss})`,
          beforeSnapshot: {
            kind: 'fsrs_params',
            event_id: ev.event_id,
            event_type: ev.type,
            weights: activeWeights ?? [...MORA_FSRS6_DEFAULT_WEIGHTS],
            version: FSRS_MODEL_VERSION,
          },
          afterSnapshot: {
            kind: 'fsrs_params',
            weights: fitRes.candidate_weights,
            version: FSRS_MODEL_VERSION,
          },
          affectedEventIds: [ev.event_id],
          affectedEntityIds: ['global'],
          createdAt: nowMs,
        }),
      ];
      await this.userDb.atomicBatch(stmts);
      this.syncCoordinator.notifyWrite();
    }

    return {
      ok: true as const,
      dry_run: dryRun,
      applied: fitRes.applied,
      rejected_reason: fitRes.rejected_reason,
      valid_log_count: fitRes.valid_log_count,
      train_size: fitRes.train_size,
      val_size: fitRes.val_size,
      metrics: fitRes.metrics,
      candidate_weights: fitRes.candidate_weights,
      fsrs_version: fitRes.fsrs_version,
      op_id: opId,
    };
  }
}
