import { type DeviceId, parseBuiltinWordId } from '@mora/core/domain';
import {
  buildDailyReviewQueue,
  CARD_STATE,
  createMoraFsrs6Engine,
  DAY_MS,
  DEFAULT_SCHEDULER_SETTINGS,
  evaluateNewCardGate,
  type GateZone,
  type MoraFsrsCard,
  RETENTION_PRESETS,
  type RetentionPreset,
  type SchedulerSettings,
  simulateFsrsHorizon,
} from '@mora/core/fsrs';
import type { SyncStatus } from '@mora/core/sync';
import { BRIDGE_LIMITS, MoraBridgeError } from '../config/errors.ts';
import type { NodeSqliteExecutor } from '../db/nodeSqliteExecutor.ts';
import { extractBriefMeaningWithFallback, getWordsSchemaCaps } from '../db/wordsSchemaCompat.ts';
import type { SyncCoordinator } from '../sync/coordinator.ts';

function resolvePresetFromDr(dr: number): RetentionPreset {
  if (Math.abs(dr - RETENTION_PRESETS.easy) < 0.01) return 'easy';
  if (Math.abs(dr - RETENTION_PRESETS.sprint) < 0.01) return 'sprint';
  return 'balanced';
}

function formatDateIso(ms: number, timezone: string): string {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return fmt.format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

export async function loadSchedulerSettings(userDb: NodeSqliteExecutor): Promise<{
  scheduler: SchedulerSettings;
  preset: RetentionPreset;
  activeWeights?: number[];
}> {
  const rows = await userDb.query<{ key: string; value_json: string }>(
    `SELECT key, value_json FROM user_settings WHERE deleted_at IS NULL;`,
  );
  const map = new Map<string, unknown>();
  for (const r of rows) {
    try {
      map.set(r.key, JSON.parse(r.value_json));
    } catch {
      // ignore invalid setting json
    }
  }

  const dr =
    typeof map.get('desired_retention') === 'number'
      ? Number(map.get('desired_retention'))
      : DEFAULT_SCHEDULER_SETTINGS.desiredRetention;
  const presetRaw = map.get('desired_retention_preset');
  const preset: RetentionPreset =
    presetRaw === 'easy' || presetRaw === 'balanced' || presetRaw === 'sprint'
      ? presetRaw
      : resolvePresetFromDr(dr);

  const scheduler: SchedulerSettings = {
    ...DEFAULT_SCHEDULER_SETTINGS,
    dailyNewGoal:
      typeof map.get('daily_new_goal') === 'number'
        ? Number(map.get('daily_new_goal'))
        : DEFAULT_SCHEDULER_SETTINGS.dailyNewGoal,
    dailyReviewCap:
      typeof map.get('daily_review_cap') === 'number'
        ? Number(map.get('daily_review_cap'))
        : DEFAULT_SCHEDULER_SETTINGS.dailyReviewCap,
    desiredRetention: dr,
    weekendLightMode:
      typeof map.get('weekend_light_mode') === 'boolean'
        ? Boolean(map.get('weekend_light_mode'))
        : typeof map.get('weekend_easy') === 'boolean'
          ? Boolean(map.get('weekend_easy'))
          : DEFAULT_SCHEDULER_SETTINGS.weekendLightMode,
    weekendCapFactor:
      typeof map.get('weekend_cap_ratio') === 'number'
        ? Number(map.get('weekend_cap_ratio'))
        : DEFAULT_SCHEDULER_SETTINGS.weekendCapFactor,
  };

  let activeWeights: number[] | undefined;
  const rawWeights = map.get('fsrs_weights');
  if (Array.isArray(rawWeights) && rawWeights.length === 21) {
    activeWeights = rawWeights.map(Number);
  }

  return { scheduler, preset, activeWeights };
}

export async function loadAllFsrsCards(
  userDb: NodeSqliteExecutor,
  activeBookId?: string,
): Promise<MoraFsrsCard[]> {
  const sql = activeBookId
    ? `SELECT c.* FROM fsrs_cards c
       INNER JOIN wordbook_items wi ON wi.word_id = c.word_id
       WHERE wi.book_id = ? AND wi.deleted_at IS NULL;`
    : `SELECT * FROM fsrs_cards;`;
  const params = activeBookId ? [activeBookId] : [];
  return userDb.query<MoraFsrsCard>(sql, params);
}

export class DiagnoseService {
  private readonly userDb: NodeSqliteExecutor;
  private readonly wordsDb: NodeSqliteExecutor | null;
  private readonly deviceId: DeviceId;
  private readonly syncCoordinator: SyncCoordinator;

  constructor(deps: {
    userDb: NodeSqliteExecutor;
    wordsDb: NodeSqliteExecutor | null;
    deviceId: DeviceId;
    syncCoordinator: SyncCoordinator;
  }) {
    this.userDb = deps.userDb;
    this.wordsDb = deps.wordsDb;
    this.deviceId = deps.deviceId;
    this.syncCoordinator = deps.syncCoordinator;
  }

  async getOverview(params: { active_book_id?: string; timezone?: string } = {}) {
    const nowMs = Date.now();
    const tz = params.timezone ?? 'Asia/Shanghai';
    const { scheduler, preset, activeWeights } = await loadSchedulerSettings(this.userDb);
    const cards = await loadAllFsrsCards(this.userDb, params.active_book_id);
    const engine = createMoraFsrs6Engine({
      desiredRetention: scheduler.desiredRetention,
      weights: activeWeights,
    });
    const plan = buildDailyReviewQueue(cards, engine, {
      nowMs,
      settings: scheduler,
    });

    const totalsRow = await this.userDb.queryOne<{
      learned_words: number;
      mastered_words: number;
      leech_words: number;
    }>(
      `SELECT
        COUNT(*) FILTER (WHERE state != 0 OR reps > 0) AS learned_words,
        COUNT(*) FILTER (WHERE is_mastered = 1) AS mastered_words,
        COUNT(*) FILTER (WHERE is_leech = 1 AND is_mastered = 0) AS leech_words
       FROM fsrs_cards;`,
    );
    const customRow = await this.userDb.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM custom_words WHERE deleted_at IS NULL;`,
    );
    const logsRow = await this.userDb.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM review_logs;`,
    );
    const unreadRow = await this.userDb.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM agent_articles WHERE is_read = 0 AND deleted_at IS NULL;`,
    );
    const reviewDates = await this.userDb.query<{ d: string }>(
      `SELECT DISTINCT date(reviewed_at / 1000, 'unixepoch', '+8 hours') AS d
       FROM review_logs
       ORDER BY d DESC
       LIMIT 180;`,
    );

    let streakDays = 0;
    if (reviewDates.length > 0) {
      let expected = formatDateIso(nowMs, tz);
      for (const r of reviewDates) {
        if (r.d === expected) {
          streakDays += 1;
          expected = formatDateIso(nowMs - streakDays * DAY_MS, tz);
        } else if (streakDays === 0 && r.d === formatDateIso(nowMs - DAY_MS, tz)) {
          streakDays = 1;
          expected = formatDateIso(nowMs - 2 * DAY_MS, tz);
        } else {
          break;
        }
      }
    }

    const sync: SyncStatus = await this.syncCoordinator.getStatus();

    return {
      ok: true as const,
      generated_at: nowMs,
      settings: {
        daily_new_goal: scheduler.dailyNewGoal,
        daily_review_cap: scheduler.dailyReviewCap,
        desired_retention: scheduler.desiredRetention,
        preset,
        weekend_light_mode: scheduler.weekendLightMode,
      },
      gate: {
        zone: plan.gate.zone,
        load_ratio_rho: Math.round(plan.gate.loadRatioRho * 1000) / 1000,
        suggested_new_today: plan.gate.suggestedNewToday,
        backlog_count: plan.gate.backlogCount,
        estimated_clear_days: Math.round(plan.gate.estimatedClearDays * 10) / 10,
        recovery_mode: plan.recoveryMode,
      },
      queues: {
        fresh_due: plan.freshAvailableCount,
        backlog_relief_due: plan.reliefAvailableCount,
        planned_today_total: plan.queue.length,
        ratio_label: plan.ratioLabel,
      },
      totals: {
        learned_words: Number(totalsRow?.learned_words ?? 0),
        mastered_words: Number(totalsRow?.mastered_words ?? 0),
        custom_words: Number(customRow?.cnt ?? 0),
        leech_words: Number(totalsRow?.leech_words ?? 0),
        valid_review_logs: Number(logsRow?.cnt ?? 0),
        unread_articles: Number(unreadRow?.cnt ?? 0),
        streak_days: streakDays,
      },
      sync,
    };
  }

  async queryWords(params: {
    is_leech?: boolean;
    min_lapses?: number;
    max_stability?: number;
    max_retrievability?: number;
    min_overdue_days?: number;
    states?: number[];
    is_mastered?: boolean;
    is_starred?: boolean;
    source?: 'all' | 'builtin' | 'custom';
    book_id?: string;
    has_agent_overlay?: boolean;
    keyword?: string;
    sort_by?:
      | 'lapses_desc'
      | 'overdue_desc'
      | 'stability_asc'
      | 'retrievability_asc'
      | 'updated_desc';
    limit?: number;
    cursor?: string;
  }) {
    const nowMs = Date.now();
    const limit = Math.min(BRIDGE_LIMITS.MAX_PAGE_SIZE, Math.max(1, params.limit ?? 30));
    const offset = params.cursor ? Math.max(0, Number.parseInt(params.cursor, 10) || 0) : 0;

    const { scheduler, activeWeights } = await loadSchedulerSettings(this.userDb);
    const engine = createMoraFsrs6Engine({
      desiredRetention: scheduler.desiredRetention,
      weights: activeWeights,
    });

    const cards = await loadAllFsrsCards(this.userDb, params.book_id);
    const overlayWordIds = new Set(
      (
        await this.userDb.query<{ word_id: string }>(
          `SELECT DISTINCT word_id FROM agent_word_overlays WHERE deleted_at IS NULL AND origin = 'agent';`,
        )
      ).map((r) => r.word_id),
    );
    const noteRows = await this.userDb.query<{ word_id: string; origin: string }>(
      `SELECT DISTINCT word_id, origin FROM user_notes WHERE deleted_at IS NULL;`,
    );
    const noteWordIds = new Set(noteRows.map((r) => r.word_id));
    const agentNoteWordIds = new Set(
      noteRows.filter((r) => r.origin === 'agent').map((r) => r.word_id),
    );
    const customMap = new Map(
      (
        await this.userDb.query<{
          word_id: string;
          word: string;
          syllable_display: string | null;
          pos_defs_json: string;
        }>(
          `SELECT word_id, word, syllable_display, pos_defs_json FROM custom_words WHERE deleted_at IS NULL;`,
        )
      ).map((r) => [r.word_id, r]),
    );

    const builtinMeta = new Map<
      number,
      {
        word: string;
        syllable_display: string | null;
        pos_defs_json: string;
        domain_notes_json?: string | null;
        entry_type?: 'word' | 'phrase';
        freq_stars?: number | null;
      }
    >();
    if (this.wordsDb && cards.length > 0) {
      const caps = await getWordsSchemaCaps(this.wordsDb);
      const selectCols = [
        'id',
        'word',
        'syllable_display',
        'pos_defs_json',
        ...(caps.hasDomainNotes ? ['domain_notes_json'] : []),
        ...(caps.hasEntryType ? ['entry_type'] : []),
        ...(caps.hasFreqStars ? ['freq_stars'] : []),
      ].join(', ');
      const numericIds = cards
        .map((c) => parseBuiltinWordId(c.word_id))
        .filter((n): n is number => n !== null);
      for (let i = 0; i < numericIds.length; i += 500) {
        const chunk = numericIds.slice(i, i + 500);
        const ph = chunk.map(() => '?').join(',');
        const rows = await this.wordsDb.query<{
          id: number;
          word: string;
          syllable_display: string | null;
          pos_defs_json: string;
          domain_notes_json?: string | null;
          entry_type?: 'word' | 'phrase';
          freq_stars?: number | null;
        }>(`SELECT ${selectCols} FROM words WHERE id IN (${ph});`, chunk);
        for (const r of rows) builtinMeta.set(r.id, r);
      }
    }

    const keyword = params.keyword?.trim().toLowerCase();
    const matched = cards
      .map((card) => {
        const isCustom = card.word_id.startsWith('c:');
        const bId = parseBuiltinWordId(card.word_id);
        const cRow = isCustom ? customMap.get(card.word_id) : undefined;
        const bRow = bId !== null ? builtinMeta.get(bId) : undefined;
        const word = cRow?.word ?? bRow?.word ?? card.word_id;
        const syllable = cRow?.syllable_display ?? bRow?.syllable_display ?? null;
        const briefMeaning = extractBriefMeaningWithFallback(
          cRow?.pos_defs_json ?? bRow?.pos_defs_json,
          bRow?.domain_notes_json ?? null,
        );
        const retrievability =
          card.state === CARD_STATE.New
            ? 1
            : Math.round(engine.retrievability(card, nowMs) * 10000) / 10000;
        const overdueDays =
          card.due_at !== null && card.due_at < nowMs
            ? Math.round(((nowMs - card.due_at) / DAY_MS) * 100) / 100
            : 0;
        return {
          word_id: card.word_id,
          word,
          source: (isCustom ? 'custom' : 'builtin') as 'custom' | 'builtin',
          entry_type: (bRow?.entry_type === 'phrase' ? 'phrase' : 'word') as 'word' | 'phrase',
          freq_stars: bRow?.freq_stars ?? null,
          syllable_display: syllable,
          brief_meaning_zh: briefMeaning,
          state: card.state,
          due_at: card.due_at,
          stability: Math.round(card.stability * 100) / 100,
          difficulty: Math.round(card.difficulty * 100) / 100,
          retrievability,
          reps: card.reps,
          lapses: card.lapses,
          is_leech: card.is_leech === 1,
          is_mastered: card.is_mastered === 1,
          is_starred: card.is_starred === 1,
          overdue_days: overdueDays,
          updated_at: card.updated_at,
          has_agent_overlay: overlayWordIds.has(card.word_id),
          has_user_note: noteWordIds.has(card.word_id),
          has_agent_note: agentNoteWordIds.has(card.word_id),
        };
      })
      .filter((item) => {
        if (params.is_leech !== undefined && item.is_leech !== params.is_leech) return false;
        if (params.min_lapses !== undefined && item.lapses < params.min_lapses) return false;
        if (params.max_stability !== undefined && item.stability > params.max_stability)
          return false;
        if (
          params.max_retrievability !== undefined &&
          item.retrievability > params.max_retrievability
        )
          return false;
        if (params.min_overdue_days !== undefined && item.overdue_days < params.min_overdue_days)
          return false;
        if (params.states && params.states.length > 0 && !params.states.includes(item.state))
          return false;
        if (params.is_mastered !== undefined && item.is_mastered !== params.is_mastered)
          return false;
        if (params.is_starred !== undefined && item.is_starred !== params.is_starred) return false;
        if (params.source && params.source !== 'all' && item.source !== params.source) return false;
        if (
          params.has_agent_overlay !== undefined &&
          item.has_agent_overlay !== params.has_agent_overlay
        )
          return false;
        if (
          keyword &&
          !item.word.toLowerCase().includes(keyword) &&
          !item.brief_meaning_zh.toLowerCase().includes(keyword)
        ) {
          return false;
        }
        return true;
      });

    const sortBy = params.sort_by ?? 'lapses_desc';
    matched.sort((a, b) => {
      switch (sortBy) {
        case 'overdue_desc':
          return b.overdue_days - a.overdue_days || b.lapses - a.lapses;
        case 'stability_asc':
          return a.stability - b.stability || b.lapses - a.lapses;
        case 'retrievability_asc':
          return a.retrievability - b.retrievability || b.overdue_days - a.overdue_days;
        case 'updated_desc':
          return b.updated_at - a.updated_at;
        default:
          return b.lapses - a.lapses || a.stability - b.stability;
      }
    });

    const page = matched
      .slice(offset, offset + limit)
      .map(({ is_starred: _s, updated_at: _u, ...rest }) => rest);
    const nextCursor = offset + limit < matched.length ? String(offset + limit) : null;

    return {
      ok: true as const,
      total_matched: matched.length,
      next_cursor: nextCursor,
      items: page,
    };
  }

  async forecastLoad(
    params: { days?: number; include_new_cards?: boolean; timezone?: string } = {},
  ) {
    const days = Math.min(30, Math.max(1, params.days ?? 14));
    const includeNew = params.include_new_cards ?? true;
    const tz = params.timezone ?? 'Asia/Shanghai';
    const nowMs = Date.now();
    const { scheduler, activeWeights } = await loadSchedulerSettings(this.userDb);
    const cards = await loadAllFsrsCards(this.userDb);

    const sim = simulateFsrsHorizon({
      policy: 'mora',
      days,
      dailyNewGoal: includeNew ? scheduler.dailyNewGoal : 0,
      dailyReviewCap: scheduler.dailyReviewCap,
      desiredRetention: scheduler.desiredRetention,
      weekendLightMode: scheduler.weekendLightMode,
      leechDailyCap: scheduler.leechDailyCap,
      weights: activeWeights,
      initialCards: cards,
      startEpochMs: nowMs,
      seed: 20261228,
    });

    let peakDate = formatDateIso(nowMs, tz);
    let peakDue = -1;
    let backlogClearedDay: number | null = null;

    const forecastDays = sim.dailySnapshots.map((snap) => {
      const dayMs = nowMs + snap.day * DAY_MS;
      const dateStr = formatDateIso(dayMs, tz);
      const dayOfWeek = new Date(dayMs).getUTCDay();
      const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
      const effectiveCap =
        scheduler.weekendLightMode && isWeekend
          ? Math.max(1, Math.round(scheduler.dailyReviewCap * scheduler.weekendCapFactor))
          : scheduler.dailyReviewCap;

      if (snap.dueBeforeReview > peakDue) {
        peakDue = snap.dueBeforeReview;
        peakDate = dateStr;
      }
      if (backlogClearedDay === null && snap.backlogAfterReview === 0) {
        backlogClearedDay = snap.day + 1;
      }

      const gate = evaluateNewCardGate({
        dueTodayCount: snap.dueBeforeReview,
        avgProjectedDue7d: snap.dueBeforeReview,
        backlogCount: snap.backlogBeforeReview,
        settings: {
          ...scheduler,
          dailyNewGoal: includeNew ? scheduler.dailyNewGoal : 0,
          dailyReviewCap: effectiveCap,
        },
        isWeekend: false,
        consecutiveMissedDays: 0,
      });

      const estimatedMinutes =
        Math.round(((snap.reviewedCount * 8 + snap.newGraduatedCount * 22) / 60) * 10) / 10;

      return {
        date: dateStr,
        is_weekend: isWeekend,
        due_existing: snap.dueBeforeReview,
        projected_new: snap.newGraduatedCount,
        effective_cap: effectiveCap,
        estimated_minutes: estimatedMinutes,
        backlog_remaining: snap.backlogAfterReview,
        zone: (gate.zone ?? snap.zone) as GateZone,
      };
    });

    return {
      ok: true as const,
      peak_date: peakDate,
      peak_due: Math.max(0, peakDue),
      backlog_cleared_on_day: backlogClearedDay,
      days: forecastDays,
    };
  }

  async simulateFsrs(params: {
    horizon_days?: number;
    simulated_break_days?: number;
    scenarios: Array<{
      label: string;
      desired_retention?: number;
      daily_new_goal?: number;
      daily_review_cap?: number;
      weekend_light_mode?: boolean;
    }>;
  }) {
    if (!params.scenarios || params.scenarios.length < 1 || params.scenarios.length > 4) {
      throw new MoraBridgeError('INVALID_INPUT', 'scenarios must have 1..4 items');
    }

    const horizonDays = Math.min(180, Math.max(7, params.horizon_days ?? 30));
    const breakDays = Math.min(30, Math.max(0, params.simulated_break_days ?? 0));
    const nowMs = Date.now();
    const { scheduler, activeWeights } = await loadSchedulerSettings(this.userDb);
    const cards = await loadAllFsrsCards(this.userDb);

    const breakRanges = breakDays > 0 ? [{ startDay: 1, endDay: breakDays }] : [];

    const results = params.scenarios.map((sc) => {
      const sim = simulateFsrsHorizon({
        policy: 'mora',
        days: horizonDays,
        dailyNewGoal: sc.daily_new_goal ?? scheduler.dailyNewGoal,
        dailyReviewCap: sc.daily_review_cap ?? scheduler.dailyReviewCap,
        desiredRetention: sc.desired_retention ?? scheduler.desiredRetention,
        weekendLightMode: sc.weekend_light_mode ?? scheduler.weekendLightMode,
        leechDailyCap: scheduler.leechDailyCap,
        breakRanges,
        weights: activeWeights,
        initialCards: cards,
        startEpochMs: nowMs,
        seed: 20261228,
      });

      const avgMinutes =
        Math.round(
          ((sim.avgDailyReviews * 8 + (sim.totalNewGraduated / horizonDays) * 22) / 60) * 10,
        ) / 10;

      return {
        label: sc.label,
        avg_daily_reviews: Math.round(sim.avgDailyReviews * 10) / 10,
        peak_daily_reviews: sim.peakDailyReviews,
        avg_daily_minutes: avgMinutes,
        end_backlog: sim.endBacklog,
        estimated_forgetting_rate: Math.round(sim.forgettingRate * 10000) / 10000,
        total_new_graduated: sim.totalNewGraduated,
      };
    });

    return {
      ok: true as const,
      horizon_days: horizonDays,
      results,
    };
  }
}
