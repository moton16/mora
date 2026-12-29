import type { DeviceId, GlobalWordId } from '../domain/wordId.ts';
import type { MoraFsrsCard } from '../fsrs/types.ts';
import type { SyncEventEnvelope } from './events.ts';

/**
 * Nutstore WebDAV rate-limit & circuit-breaker guardrails (spec B1 §1 & §4).
 */
export const SYNC_LIMITS = Object.freeze({
  /** Nutstore free-tier hard window cap (requests / 30 min). */
  NUTSTORE_FREE_CAP_30M: 600,
  /** Mora conservative soft-fuse limit (20% of free tier = 120 req / 30 min). */
  SOFT_CAP_30M: 120,
  /** Warning threshold that stretches auto debounce to 2 min. */
  WARN_THRESHOLD_30M: 60,
  /** Resume threshold after soft-fuse trips. */
  SOFT_FUSE_RESUME_30M: 80,
  /** Target total daily request budget across all devices. */
  DAILY_REQUEST_TARGET: 120,
  /** Sliding window length (30 min). */
  WINDOW_MS: 30 * 60_000,
  /** Mandatory circuit-breaker cooldown on HTTP 429 / 503 BlockedTemporarily (35 min). */
  CIRCUIT_COOLDOWN_MS: 35 * 60_000,
  /** Pull cooldown on foreground resume (5 min). */
  MIN_PULL_INTERVAL_MS: 5 * 60_000,
  /** Max inline recent segment descriptors per device in manifest.json. */
  MANIFEST_INLINE_SEGMENTS: 5,
  /** Cross-process `.sync.lock` stale takeover timeout (120s). */
  SYNC_LOCK_TTL_MS: 120_000,
} as const);

export type CircuitBreakerState = 'closed' | 'open' | 'half_open';

export type SyncDeferredReason = 'circuit_open' | 'sync_lock_held' | 'sync_disabled' | null;

export interface SyncStatus {
  enabled: boolean;
  device_id: DeviceId;
  last_pull_at: number | null;
  last_push_at: number | null;
  last_success_at: number | null;
  pending_outbox_count: number;
  circuit_breaker_state: CircuitBreakerState;
  cooldown_until: number | null;
  req_count_window_30m: number;
  req_budget_limit_30m: number;
  last_error?: { code: string; status?: number; message: string; at: number };
}

export interface SyncCursor {
  device_id: DeviceId;
  last_pulled_seg_seq: number;
  last_pulled_event_seq: number;
  last_pushed_seg_seq: number;
  last_pushed_event_seq: number;
  last_hlc: string;
  last_etag: string | null;
  last_pull_at: number | null;
  last_push_at: number | null;
  last_success_at: number | null;
  circuit_breaker_state: CircuitBreakerState;
  cooldown_until: number | null;
  req_timestamps_ms: number[];
  last_snapshot_epoch: number;
  last_error_json: string | null;
}

export interface WebDavTransport {
  request(req: {
    method: 'OPTIONS' | 'PROPFIND' | 'MKCOL' | 'HEAD' | 'GET' | 'PUT' | 'DELETE';
    path: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
    timeoutMs?: number;
  }): Promise<{
    status: number;
    headers: Record<string, string>;
    bodyBytes: Uint8Array;
  }>;
}

export interface GzipCodec {
  compress(raw: Uint8Array): Promise<Uint8Array>;
  decompress(gz: Uint8Array): Promise<Uint8Array>;
}

export interface LocalStoreAdapter {
  getUnpushedEvents(deviceId: DeviceId, limit: number): Promise<SyncEventEnvelope[]>;
  insertIncomingEvents(
    events: SyncEventEnvelope[],
  ): Promise<{ inserted: number; dirtyWordIds: GlobalWordId[] }>;
  markEventsPushed(eventIds: string[], segmentId: string): Promise<void>;
  getCardEventsForWords(wordIds: GlobalWordId[]): Promise<Map<GlobalWordId, SyncEventEnvelope[]>>;
  applyReducedCards(cards: MoraFsrsCard[]): Promise<void>;
  getCursor(deviceId: DeviceId): Promise<SyncCursor | null>;
  saveCursor(cursor: SyncCursor): Promise<void>;
  runInTransaction<T>(fn: () => Promise<T>): Promise<T>;
}

export interface SyncLockProvider {
  tryAcquire(ttlMs: number): Promise<{ release(): Promise<void> } | null>;
}

export interface RateBudgetAssessment {
  prunedTimestamps: number[];
  countInWindow30m: number;
  shouldThrottleDebounce: boolean;
  softFuseTripped: boolean;
  circuitState: CircuitBreakerState;
  canSendAutoSync: boolean;
}

/**
 * Pure 30-minute sliding-window rate-budget and circuit-breaker evaluator (spec B1 §4.3).
 */
export function evaluateSyncRateBudget(params: {
  reqTimestampsMs: readonly number[];
  circuitState: CircuitBreakerState;
  cooldownUntil: number | null;
  nowMs: number;
}): RateBudgetAssessment {
  const cutoff = params.nowMs - SYNC_LIMITS.WINDOW_MS;
  const prunedTimestamps = params.reqTimestampsMs.filter((t) => t > cutoff && t <= params.nowMs);
  const countInWindow30m = prunedTimestamps.length;

  let nextCircuitState: CircuitBreakerState = params.circuitState;
  if (
    params.circuitState === 'open' &&
    params.cooldownUntil !== null &&
    params.nowMs >= params.cooldownUntil
  ) {
    nextCircuitState = 'half_open';
  }

  const softFuseTripped = countInWindow30m >= SYNC_LIMITS.SOFT_CAP_30M;
  const shouldThrottleDebounce = countInWindow30m >= SYNC_LIMITS.WARN_THRESHOLD_30M;
  const canSendAutoSync = nextCircuitState !== 'open' && !softFuseTripped;

  return {
    prunedTimestamps,
    countInWindow30m,
    shouldThrottleDebounce,
    softFuseTripped,
    circuitState: nextCircuitState,
    canSendAutoSync,
  };
}

/**
 * Computes mandatory cooldown deadline on HTTP 429 / 503 BlockedTemporarily (min 35m unless
 * valid Retry-After specifies >= 60s; per B1 §4.3 takes `max(Retry-After, 35m)` on BlockedTemporarily
 * or `max(Retry-After, 60s)` when an explicit Retry-After header is present).
 */
export function computeRateLimitCooldownUntil(
  nowMs: number,
  retryAfterSeconds?: number | null,
): number {
  if (
    typeof retryAfterSeconds === 'number' &&
    Number.isFinite(retryAfterSeconds) &&
    retryAfterSeconds > 0
  ) {
    return nowMs + Math.max(retryAfterSeconds * 1000, 60_000);
  }
  return nowMs + SYNC_LIMITS.CIRCUIT_COOLDOWN_MS;
}
