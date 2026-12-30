import { sha256Bytes } from '../domain/hash.ts';
import type { DeviceId, GlobalWordId } from '../domain/wordId.ts';
import { createMoraFsrs6Engine } from '../fsrs/engine.ts';
import { DEFAULT_DESIRED_RETENTION, type MoraFsrsCard, RETENTION_PRESETS } from '../fsrs/types.ts';
import {
  type CircuitBreakerState,
  computeRateLimitCooldownUntil,
  evaluateSyncRateBudget,
  type GzipCodec,
  type LocalStoreAdapter,
  SYNC_LIMITS,
  type SyncCursor,
  type SyncDeferredReason,
  type SyncLockProvider,
  type SyncStatus,
  type WebDavTransport,
} from './contracts.ts';
import { compareCardEvents, type SyncEventEnvelope, SyncEventEnvelopeSchema } from './events.ts';
import {
  buildRevertedMap,
  reduceCardState,
  reduceUserSettings,
  resolveActiveFsrsWeights,
} from './reducer.ts';

export interface ManifestSegmentRef {
  s: number;
  p: string;
  max: number;
}

export interface ManifestDeviceState {
  latest_seg_seq: number;
  latest_event_seq: number;
  latest_month: string;
  latest_hlc: string;
  head_path: string;
  recent_segments: ManifestSegmentRef[];
}

export interface ManifestSnapshotRef {
  epoch: number;
  snapshot_id: string;
  path: string;
  sha256: string;
  min_retained_month: string;
  created_at: number;
}

export interface ManifestDocument {
  v: 1;
  updated_at: number;
  updated_by: DeviceId;
  latest_snapshot: ManifestSnapshotRef | null;
  devices: Record<string, ManifestDeviceState>;
}

export interface HeadSegmentDescriptor {
  seg_seq: number;
  path: string;
  min_event_seq: number;
  max_event_seq: number;
  count: number;
  bytes_gz: number;
  sha256: string;
}

export interface HeadSnapshotRef {
  epoch: number;
  snapshot_id: string;
  path: string;
  sha256: string;
  max_seg_seq: number;
  max_event_seq: number;
  event_count: number;
  created_at: number;
}

export interface HeadDocument {
  v: 1;
  device_id: DeviceId;
  latest_seg_seq: number;
  latest_event_seq: number;
  updated_at: number;
  snapshot?: HeadSnapshotRef | null;
  recent_segments: HeadSegmentDescriptor[];
}

export interface OutboxFrozenSegment {
  segment_id: string;
  device_id: DeviceId;
  seg_seq: number;
  remote_path: string;
  min_event_seq: number;
  max_event_seq: number;
  event_count: number;
  bytes_gz: number;
  sha256: string;
  status: 'prepared' | 'uploading' | 'uploaded' | 'head_updated';
  created_at: number;
  updated_at: number;
}

export interface ExtendedSyncStoreAdapter extends LocalStoreAdapter {
  getAllEvents?(sinceEventTime?: number): Promise<SyncEventEnvelope[]>;
  getPendingOutboxCount?(deviceId: DeviceId): Promise<number>;
  getFrozenSegments?(deviceId: DeviceId): Promise<OutboxFrozenSegment[]>;
  getFrozenSegmentEvents?(segmentId: string): Promise<SyncEventEnvelope[]>;
  saveFrozenSegment?(seg: OutboxFrozenSegment, eventIds: string[]): Promise<void>;
  updateFrozenSegmentStatus?(
    segmentId: string,
    status: OutboxFrozenSegment['status'],
    updatedAt: number,
  ): Promise<void>;
  getKnownDirs?(): Promise<Set<string>>;
  saveKnownDir?(dirPath: string): Promise<void>;
  materializeRemoteEntities?(events: readonly SyncEventEnvelope[]): Promise<void>;
}

export interface SyncRunOutcome {
  ok: boolean;
  deferred: boolean;
  deferred_reason: SyncDeferredReason;
  pulled_events: number;
  pushed_events: number;
  http_requests_used: number;
  status: SyncStatus;
}

export const GLOBAL_CURSOR_ID = '_global' as const;
const MAX_HEAD_RECENT_SEGMENTS = 60;
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function formatYearMonth(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function parseRetryAfterHeader(headers: Record<string, string>): number | null {
  const raw = headers['retry-after'];
  if (!raw) return null;
  const secs = Number(raw.trim());
  return Number.isFinite(secs) && secs > 0 ? secs : null;
}

function createEmptyCursor(deviceId: string): SyncCursor {
  return {
    device_id: deviceId,
    last_pulled_seg_seq: 0,
    last_pulled_event_seq: 0,
    last_pushed_seg_seq: 0,
    last_pushed_event_seq: 0,
    last_hlc: '',
    last_etag: null,
    last_pull_at: null,
    last_push_at: null,
    last_success_at: null,
    circuit_breaker_state: 'closed',
    cooldown_until: null,
    req_timestamps_ms: [],
    last_snapshot_epoch: 0,
    last_error_json: null,
  };
}

export function serializeEventsJsonl(events: readonly SyncEventEnvelope[]): Uint8Array {
  const lines = events.map((ev) => JSON.stringify(ev)).join('\n');
  return TEXT_ENCODER.encode(lines.length > 0 ? `${lines}\n` : '');
}

export function parseEventsJsonl(rawBytes: Uint8Array): SyncEventEnvelope[] {
  const text = TEXT_DECODER.decode(rawBytes).trim();
  if (!text) return [];
  const out: SyncEventEnvelope[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed = SyncEventEnvelopeSchema.parse(JSON.parse(trimmed));
    out.push(parsed as SyncEventEnvelope);
  }
  return out;
}

export interface SyncEngineOptions {
  deviceId: DeviceId;
  transport: WebDavTransport;
  gzip: GzipCodec;
  store: ExtendedSyncStoreAdapter;
  lock?: SyncLockProvider;
  now?: () => number;
  enabled?: boolean;
  /** Optional desired retention override used during cross-device card replay (defaults to synced settings or 0.87). */
  desiredRetention?: number;
}

/**
 * Pure TypeScript Nutstore WebDAV Sync Engine (spec B1):
 * - Zero bare `.db` sync: appends immutable `.jsonl.gz` segments under `/events/dev_<id>/<YYYY-MM>/`
 * - Compacts segments overflowed past the 60-segment `head.json` window into deterministic snapshots
 * - Uses `manifest.json` inline recent segments to avoid daily `head.json` and `PROPFIND` overhead
 * - Enforces 30-min sliding-window soft fuse (120 req/30m) & 35m cooldown on 429 / 503 BlockedTemporarily
 * - Supports frozen segment recovery via `HEAD` and `If-Match` 412 conflict-merge retry
 */
export class SyncEngine {
  private readonly deviceId: DeviceId;
  private readonly transport: WebDavTransport;
  private readonly gzip: GzipCodec;
  private readonly store: ExtendedSyncStoreAdapter;
  private readonly lock?: SyncLockProvider;
  private readonly now: () => number;
  private readonly enabled: boolean;
  private readonly desiredRetention?: number;
  private readonly knownDirs = new Set<string>();

  constructor(options: SyncEngineOptions) {
    this.deviceId = options.deviceId;
    this.transport = options.transport;
    this.gzip = options.gzip;
    this.store = options.store;
    this.lock = options.lock;
    this.now = options.now ?? (() => Date.now());
    this.enabled = options.enabled ?? true;
    this.desiredRetention = options.desiredRetention;
  }

  async getStatus(): Promise<SyncStatus> {
    const nowMs = this.now();
    const globalCursor =
      (await this.store.getCursor(GLOBAL_CURSOR_ID)) ?? createEmptyCursor(GLOBAL_CURSOR_ID);
    const selfCursor =
      (await this.store.getCursor(this.deviceId)) ?? createEmptyCursor(this.deviceId);
    const budget = evaluateSyncRateBudget({
      reqTimestampsMs: globalCursor.req_timestamps_ms,
      circuitState: globalCursor.circuit_breaker_state,
      cooldownUntil: globalCursor.cooldown_until,
      nowMs,
    });
    const pending = this.store.getPendingOutboxCount
      ? await this.store.getPendingOutboxCount(this.deviceId)
      : (await this.store.getUnpushedEvents(this.deviceId, 500)).length;

    let lastError: SyncStatus['last_error'];
    if (globalCursor.last_error_json) {
      try {
        lastError = JSON.parse(globalCursor.last_error_json) as SyncStatus['last_error'];
      } catch {
        // ignore malformed error json
      }
    }

    return {
      enabled: this.enabled,
      device_id: this.deviceId,
      last_pull_at: selfCursor.last_pull_at,
      last_push_at: selfCursor.last_push_at,
      last_success_at: selfCursor.last_success_at,
      pending_outbox_count: pending,
      circuit_breaker_state: budget.circuitState,
      cooldown_until: budget.circuitState === 'open' ? globalCursor.cooldown_until : null,
      req_count_window_30m: budget.countInWindow30m,
      req_budget_limit_30m: SYNC_LIMITS.NUTSTORE_FREE_CAP_30M,
      last_error: lastError,
    };
  }

  async sync(
    options: { direction?: 'both' | 'pull' | 'push'; force?: boolean } = {},
  ): Promise<SyncRunOutcome> {
    const direction = options.direction ?? 'both';
    if (!this.enabled) {
      return {
        ok: true,
        deferred: true,
        deferred_reason: 'sync_disabled',
        pulled_events: 0,
        pushed_events: 0,
        http_requests_used: 0,
        status: await this.getStatus(),
      };
    }

    const nowMs = this.now();
    const globalCursor =
      (await this.store.getCursor(GLOBAL_CURSOR_ID)) ?? createEmptyCursor(GLOBAL_CURSOR_ID);
    const budget = evaluateSyncRateBudget({
      reqTimestampsMs: globalCursor.req_timestamps_ms,
      circuitState: globalCursor.circuit_breaker_state,
      cooldownUntil: globalCursor.cooldown_until,
      nowMs,
    });

    if (budget.circuitState === 'open' || (!options.force && !budget.canSendAutoSync)) {
      return {
        ok: true,
        deferred: true,
        deferred_reason: 'circuit_open',
        pulled_events: 0,
        pushed_events: 0,
        http_requests_used: 0,
        status: await this.getStatus(),
      };
    }

    const lease = this.lock ? await this.lock.tryAcquire(SYNC_LIMITS.SYNC_LOCK_TTL_MS) : null;
    if (this.lock && !lease) {
      return {
        ok: true,
        deferred: true,
        deferred_reason: 'sync_lock_held',
        pulled_events: 0,
        pushed_events: 0,
        http_requests_used: 0,
        status: await this.getStatus(),
      };
    }

    let httpCount = 0;
    let pulled = 0;
    let pushed = 0;
    const reqTimestamps = [...budget.prunedTimestamps];
    let circuitState: CircuitBreakerState = budget.circuitState;
    const isCircuitOpen = (): boolean => circuitState === 'open';
    let cooldownUntil = globalCursor.cooldown_until;
    let lastErrorJson = globalCursor.last_error_json;

    const meteredRequest = async (req: Parameters<WebDavTransport['request']>[0]) => {
      const ts = this.now();
      reqTimestamps.push(ts);
      httpCount += 1;
      const res = await this.transport.request({
        ...req,
        headers: {
          'Accept-Encoding': 'identity',
          ...req.headers,
        },
      });
      if (res.status === 429 || res.status === 503) {
        const retryAfter = parseRetryAfterHeader(res.headers);
        circuitState = 'open';
        cooldownUntil = computeRateLimitCooldownUntil(ts, retryAfter);
        lastErrorJson = JSON.stringify({
          code: 'RATE_LIMITED',
          status: res.status,
          message: `WebDAV rate limit HTTP ${res.status}`,
          at: ts,
        });
      } else if (
        circuitState === 'half_open' &&
        ((res.status >= 200 && res.status < 400) || res.status === 404)
      ) {
        circuitState = 'closed';
        cooldownUntil = null;
        lastErrorJson = null;
      }
      return res;
    };

    try {
      let cachedManifest: { doc: ManifestDocument; etag: string | null } | null = null;

      if (direction === 'both' || direction === 'pull') {
        const pullRes = await this.pullInternal(meteredRequest, Boolean(options.force));
        pulled = pullRes.pulled;
        cachedManifest = pullRes.manifest;
      }

      if (!isCircuitOpen() && (direction === 'both' || direction === 'push')) {
        pushed = await this.pushInternal(meteredRequest, cachedManifest);
      }

      await this.store.saveCursor({
        ...globalCursor,
        circuit_breaker_state: circuitState,
        cooldown_until: cooldownUntil,
        req_timestamps_ms: reqTimestamps,
        last_error_json: lastErrorJson,
      });

      return {
        ok: true,
        deferred: isCircuitOpen(),
        deferred_reason: isCircuitOpen() ? 'circuit_open' : null,
        pulled_events: pulled,
        pushed_events: pushed,
        http_requests_used: httpCount,
        status: await this.getStatus(),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.store.saveCursor({
        ...globalCursor,
        circuit_breaker_state: circuitState,
        cooldown_until: cooldownUntil,
        req_timestamps_ms: reqTimestamps,
        last_error_json: JSON.stringify({
          code: 'SYNC_ERROR',
          message: msg,
          at: this.now(),
        }),
      });
      return {
        ok: false,
        deferred: isCircuitOpen(),
        deferred_reason: isCircuitOpen() ? 'circuit_open' : null,
        pulled_events: pulled,
        pushed_events: pushed,
        http_requests_used: httpCount,
        status: await this.getStatus(),
      };
    } finally {
      if (lease) {
        await lease.release();
      }
    }
  }

  private async pullInternal(
    meteredRequest: (
      req: Parameters<WebDavTransport['request']>[0],
    ) => ReturnType<WebDavTransport['request']>,
    force: boolean,
  ): Promise<{ pulled: number; manifest: { doc: ManifestDocument; etag: string | null } | null }> {
    const nowMs = this.now();
    const selfCursor =
      (await this.store.getCursor(this.deviceId)) ?? createEmptyCursor(this.deviceId);

    if (
      !force &&
      selfCursor.last_pull_at !== null &&
      nowMs - selfCursor.last_pull_at < SYNC_LIMITS.MIN_PULL_INTERVAL_MS
    ) {
      return { pulled: 0, manifest: null };
    }

    const headers: Record<string, string> = {};
    if (selfCursor.last_etag && !force) {
      headers['If-None-Match'] = selfCursor.last_etag;
    }

    const manRes = await meteredRequest({
      method: 'GET',
      path: 'manifest.json',
      headers,
    });

    if (manRes.status === 304) {
      await this.store.saveCursor({
        ...selfCursor,
        last_pull_at: nowMs,
        last_success_at: nowMs,
      });
      return { pulled: 0, manifest: null };
    }

    if (manRes.status === 404) {
      await this.store.saveCursor({
        ...selfCursor,
        last_pull_at: nowMs,
      });
      return { pulled: 0, manifest: null };
    }

    if (manRes.status < 200 || manRes.status >= 300) {
      throw new Error(`GET manifest.json failed with HTTP ${manRes.status}`);
    }

    const manText = TEXT_DECODER.decode(manRes.bodyBytes);
    const manifest = JSON.parse(manText) as ManifestDocument;
    const manEtag = manRes.headers.etag ?? null;

    let totalPulled = 0;
    const dirtyWordIds = new Set<GlobalWordId>();
    const allPulledEvents: SyncEventEnvelope[] = [];

    for (const [remoteDevId, devState] of Object.entries(manifest.devices ?? {})) {
      if (remoteDevId === this.deviceId) continue;
      const devCursor = (await this.store.getCursor(remoteDevId)) ?? createEmptyCursor(remoteDevId);
      if (devState.latest_seg_seq <= devCursor.last_pulled_seg_seq) continue;

      let maxSeg = devCursor.last_pulled_seg_seq;
      let maxEventSeq = devCursor.last_pulled_event_seq;
      let segmentsToFetch: Array<{ seg_seq: number; path: string }> = [];
      const inline = (devState.recent_segments ?? [])
        .filter((s) => s.s > devCursor.last_pulled_seg_seq)
        .sort((a, b) => a.s - b.s);

      const minInlineSeq = inline[0]?.s ?? Number.POSITIVE_INFINITY;
      if (inline.length > 0 && minInlineSeq <= devCursor.last_pulled_seg_seq + 1) {
        segmentsToFetch = inline.map((s) => ({ seg_seq: s.s, path: s.p }));
      } else {
        // Fallback to per-device head.json when > 5 segments behind
        const headRes = await meteredRequest({
          method: 'GET',
          path: devState.head_path || `events/dev_${remoteDevId}/head.json`,
        });
        if (headRes.status >= 200 && headRes.status < 300) {
          const head = JSON.parse(TEXT_DECODER.decode(headRes.bodyBytes)) as HeadDocument;
          if (head.snapshot && maxSeg < head.snapshot.max_seg_seq) {
            const snapRes = await meteredRequest({ method: 'GET', path: head.snapshot.path });
            if (snapRes.status < 200 || snapRes.status >= 300) {
              throw new Error(
                `GET snapshot ${head.snapshot.path} failed with HTTP ${snapRes.status}`,
              );
            }
            const actualSha = bytesToHex(sha256Bytes(snapRes.bodyBytes));
            if (head.snapshot.sha256 && actualSha !== head.snapshot.sha256) {
              throw new Error(`Snapshot checksum mismatch for ${head.snapshot.path}`);
            }
            const snapRaw = await this.gzip.decompress(snapRes.bodyBytes);
            const snapEvents = parseEventsJsonl(snapRaw);
            if (snapEvents.length > 0) {
              const { inserted, dirtyWordIds: dirty } =
                await this.store.insertIncomingEvents(snapEvents);
              totalPulled += inserted;
              if (inserted > 0) {
                allPulledEvents.push(...snapEvents);
              }
              for (const w of dirty) dirtyWordIds.add(w);
              for (const ev of snapEvents) {
                if (ev.seq > maxEventSeq) maxEventSeq = ev.seq;
              }
            }
            maxSeg = Math.max(maxSeg, head.snapshot.max_seg_seq);
          }
          segmentsToFetch = (head.recent_segments ?? [])
            .filter((s) => s.seg_seq > maxSeg)
            .sort((a, b) => a.seg_seq - b.seg_seq)
            .map((s) => ({ seg_seq: s.seg_seq, path: s.path }));
        }
      }
      for (const seg of segmentsToFetch) {
        const segRes = await meteredRequest({ method: 'GET', path: seg.path });
        if (segRes.status < 200 || segRes.status >= 300) {
          throw new Error(`GET segment ${seg.path} failed with HTTP ${segRes.status}`);
        }
        const raw = await this.gzip.decompress(segRes.bodyBytes);
        const events = parseEventsJsonl(raw);
        if (events.length > 0) {
          const { inserted, dirtyWordIds: dirty } = await this.store.insertIncomingEvents(events);
          totalPulled += inserted;
          if (inserted > 0) {
            allPulledEvents.push(...events);
          }
          for (const w of dirty) dirtyWordIds.add(w);
          for (const ev of events) {
            if (ev.seq > maxEventSeq) maxEventSeq = ev.seq;
          }
        }
        if (seg.seg_seq > maxSeg) maxSeg = seg.seg_seq;
      }

      await this.store.saveCursor({
        ...devCursor,
        last_pulled_seg_seq: maxSeg,
        last_pulled_event_seq: maxEventSeq,
        last_hlc: devState.latest_hlc,
        last_pull_at: nowMs,
        last_success_at: nowMs,
      });
    }

    if (dirtyWordIds.size > 0) {
      await this.recomputeDirtyCards(Array.from(dirtyWordIds));
    }

    if (allPulledEvents.length > 0 && this.store.materializeRemoteEntities) {
      await this.store.materializeRemoteEntities(allPulledEvents);
    }

    await this.store.saveCursor({
      ...selfCursor,
      last_etag: manEtag,
      last_pull_at: nowMs,
      last_success_at: nowMs,
    });

    return { pulled: totalPulled, manifest: { doc: manifest, etag: manEtag } };
  }

  private resolveDesiredRetention(
    allEvents: readonly SyncEventEnvelope[],
    revertedMap: ReturnType<typeof buildRevertedMap>,
  ): number {
    if (
      typeof this.desiredRetention === 'number' &&
      Number.isFinite(this.desiredRetention) &&
      this.desiredRetention > 0 &&
      this.desiredRetention < 1
    ) {
      return this.desiredRetention;
    }

    const settings = reduceUserSettings(allEvents, revertedMap);
    const rawDr =
      settings.get('desired_retention')?.value ?? settings.get('desiredRetention')?.value;
    if (typeof rawDr === 'number' && Number.isFinite(rawDr) && rawDr > 0 && rawDr < 1) {
      return rawDr;
    }

    const rawPace = settings.get('memoryPace')?.value ?? settings.get('memory_pace')?.value;
    if (rawPace === 'easy' || rawPace === 'balanced' || rawPace === 'sprint') {
      return RETENTION_PRESETS[rawPace];
    }

    return DEFAULT_DESIRED_RETENTION;
  }

  private async recomputeDirtyCards(wordIds: readonly GlobalWordId[]): Promise<void> {
    const eventsByWord = await this.store.getCardEventsForWords(Array.from(wordIds));
    const allEvents = this.store.getAllEvents
      ? await this.store.getAllEvents()
      : Array.from(eventsByWord.values()).flat();
    const revertedMap = buildRevertedMap(allEvents);
    const { weights } = resolveActiveFsrsWeights(allEvents, revertedMap);
    const desiredRetention = this.resolveDesiredRetention(allEvents, revertedMap);
    const engine = createMoraFsrs6Engine({ weights, clipWeights: true, desiredRetention });

    const reducedCards: MoraFsrsCard[] = [];
    for (const wid of wordIds) {
      const evs = eventsByWord.get(wid) ?? [];
      reducedCards.push(reduceCardState(wid, evs, revertedMap, engine));
    }
    if (reducedCards.length > 0) {
      await this.store.applyReducedCards(reducedCards);
    }
  }

  private async ensureRemoteDir(
    dirPath: string,
    meteredRequest: (
      req: Parameters<WebDavTransport['request']>[0],
    ) => ReturnType<WebDavTransport['request']>,
  ): Promise<void> {
    const normalized = dirPath.replace(/^\/+|\/+$/g, '');
    if (!normalized) return;
    const parts = normalized.split('/');
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      if (this.knownDirs.has(acc)) continue;
      const res = await meteredRequest({ method: 'MKCOL', path: `${acc}/` });
      if (res.status === 201 || res.status === 200 || res.status === 405 || res.status === 409) {
        this.knownDirs.add(acc);
      } else if (res.status >= 400) {
        throw new Error(`MKCOL ${acc}/ failed with HTTP ${res.status}`);
      }
    }
  }

  private async pushInternal(
    meteredRequest: (
      req: Parameters<WebDavTransport['request']>[0],
    ) => ReturnType<WebDavTransport['request']>,
    cachedManifest: { doc: ManifestDocument; etag: string | null } | null,
  ): Promise<number> {
    const nowMs = this.now();
    const selfCursor =
      (await this.store.getCursor(this.deviceId)) ?? createEmptyCursor(this.deviceId);
    const unpushed = await this.store.getUnpushedEvents(this.deviceId, 500);
    const frozenSegments = this.store.getFrozenSegments
      ? await this.store.getFrozenSegments(this.deviceId)
      : [];

    if (unpushed.length === 0 && frozenSegments.length === 0) {
      return 0;
    }

    let pushedTotal = 0;
    let nextSegSeq = selfCursor.last_pushed_seg_seq;
    let lastEventSeq = selfCursor.last_pushed_event_seq;
    let lastHlc = selfCursor.last_hlc;

    const segmentsToPublish: Array<{
      segment_id: string;
      seg_seq: number;
      remote_path: string;
      events: SyncEventEnvelope[];
      gzBytes: Uint8Array;
      sha256: string;
      minSeq: number;
      maxSeq: number;
    }> = [];

    // 1. Recover any previously frozen segments first (crash safety)
    for (const f of frozenSegments) {
      if (f.status === 'head_updated') continue;
      const evs = this.store.getFrozenSegmentEvents
        ? await this.store.getFrozenSegmentEvents(f.segment_id)
        : [];
      if (evs.length === 0) continue;
      const gzBytes = await this.gzip.compress(serializeEventsJsonl(evs));
      segmentsToPublish.push({
        segment_id: f.segment_id,
        seg_seq: f.seg_seq,
        remote_path: f.remote_path,
        events: evs,
        gzBytes,
        sha256: f.sha256,
        minSeq: f.min_event_seq,
        maxSeq: f.max_event_seq,
      });
      if (f.seg_seq > nextSegSeq) nextSegSeq = f.seg_seq;
    }

    // 2. Freeze newly unpushed events into 1 deterministic segment
    if (unpushed.length > 0) {
      const sorted = [...unpushed].sort((a, b) => a.seq - b.seq);
      nextSegSeq += 1;
      const minSeq = sorted[0]?.seq ?? 1;
      const maxSeq = sorted[sorted.length - 1]?.seq ?? minSeq;
      const month = formatYearMonth(sorted[0]?.event_time ?? nowMs);
      const segName = `${String(nextSegSeq).padStart(6, '0')}_${nowMs}.jsonl.gz`;
      const remotePath = `events/dev_${this.deviceId}/${month}/${segName}`;
      const segmentId = `dev_${this.deviceId}/${month}/${segName.replace(/\.jsonl\.gz$/, '')}`;
      const gzBytes = await this.gzip.compress(serializeEventsJsonl(sorted));
      const hash = Array.from(sha256Bytes(gzBytes), (b) => b.toString(16).padStart(2, '0')).join(
        '',
      );

      if (this.store.saveFrozenSegment) {
        await this.store.saveFrozenSegment(
          {
            segment_id: segmentId,
            device_id: this.deviceId,
            seg_seq: nextSegSeq,
            remote_path: remotePath,
            min_event_seq: minSeq,
            max_event_seq: maxSeq,
            event_count: sorted.length,
            bytes_gz: gzBytes.byteLength,
            sha256: hash,
            status: 'prepared',
            created_at: nowMs,
            updated_at: nowMs,
          },
          sorted.map((e) => e.event_id),
        );
      }
      await this.store.markEventsPushed(
        sorted.map((e) => e.event_id),
        segmentId,
      );

      segmentsToPublish.push({
        segment_id: segmentId,
        seg_seq: nextSegSeq,
        remote_path: remotePath,
        events: sorted,
        gzBytes,
        sha256: hash,
        minSeq,
        maxSeq,
      });
    }

    // 3. Upload each segment idempotently
    for (const seg of segmentsToPublish) {
      const dir = seg.remote_path.split('/').slice(0, -1).join('/');
      await this.ensureRemoteDir(dir, meteredRequest);

      // Crash-recovery HEAD check
      const headCheck = await meteredRequest({ method: 'HEAD', path: seg.remote_path });
      const existingLen = Number(headCheck.headers['content-length'] ?? -1);
      if (headCheck.status !== 200 || existingLen !== seg.gzBytes.byteLength) {
        const putRes = await meteredRequest({
          method: 'PUT',
          path: seg.remote_path,
          headers: { 'Content-Type': 'application/gzip' },
          body: seg.gzBytes,
        });
        if (putRes.status < 200 || putRes.status >= 300) {
          throw new Error(`PUT ${seg.remote_path} failed with HTTP ${putRes.status}`);
        }
      }

      pushedTotal += seg.events.length;
      if (seg.maxSeq > lastEventSeq) lastEventSeq = seg.maxSeq;
      const tailHlc = seg.events[seg.events.length - 1]?.hlc;
      if (tailHlc && (lastHlc === '' || tailHlc > lastHlc)) lastHlc = tailHlc;
    }

    // 4. Update per-device head.json
    const headPath = `events/dev_${this.deviceId}/head.json`;
    let prevHead: HeadDocument | null = null;
    const prevHeadRes = await meteredRequest({ method: 'GET', path: headPath });
    if (prevHeadRes.status >= 200 && prevHeadRes.status < 300) {
      prevHead = JSON.parse(TEXT_DECODER.decode(prevHeadRes.bodyBytes)) as HeadDocument;
    }
    const mergedRecent = [...(prevHead?.recent_segments ?? [])];
    for (const seg of segmentsToPublish) {
      if (!mergedRecent.some((r) => r.seg_seq === seg.seg_seq)) {
        mergedRecent.push({
          seg_seq: seg.seg_seq,
          path: seg.remote_path,
          min_event_seq: seg.minSeq,
          max_event_seq: seg.maxSeq,
          count: seg.events.length,
          bytes_gz: seg.gzBytes.byteLength,
          sha256: seg.sha256,
        });
      }
    }
    mergedRecent.sort((a, b) => a.seg_seq - b.seg_seq);

    let nextHeadSnapshot: HeadSnapshotRef | null = prevHead?.snapshot ?? null;
    let compactedManifestSnapshot: { ref: HeadSnapshotRef; minRetainedMonth: string } | null = null;
    let trimmedHeadRecent = mergedRecent;

    if (mergedRecent.length > MAX_HEAD_RECENT_SEGMENTS) {
      const overflow = mergedRecent.slice(0, mergedRecent.length - MAX_HEAD_RECENT_SEGMENTS);
      trimmedHeadRecent = mergedRecent.slice(-MAX_HEAD_RECENT_SEGMENTS);
      const prevSnapMaxSeg = nextHeadSnapshot?.max_seg_seq ?? 0;
      const segsToFold = overflow.filter((s) => s.seg_seq > prevSnapMaxSeg);
      const overflowMaxSeg = overflow[overflow.length - 1];

      if (segsToFold.length > 0 && overflowMaxSeg) {
        const foldedById = new Map<string, SyncEventEnvelope>();
        const addEvents = (evs: readonly SyncEventEnvelope[]) => {
          for (const ev of evs) {
            if (!foldedById.has(ev.event_id)) foldedById.set(ev.event_id, ev);
          }
        };

        if (nextHeadSnapshot) {
          const prevSnapRes = await meteredRequest({ method: 'GET', path: nextHeadSnapshot.path });
          if (prevSnapRes.status < 200 || prevSnapRes.status >= 300) {
            throw new Error(
              `GET snapshot ${nextHeadSnapshot.path} failed with HTTP ${prevSnapRes.status}`,
            );
          }
          const actualSha = bytesToHex(sha256Bytes(prevSnapRes.bodyBytes));
          if (nextHeadSnapshot.sha256 && actualSha !== nextHeadSnapshot.sha256) {
            throw new Error(`Snapshot checksum mismatch for ${nextHeadSnapshot.path}`);
          }
          addEvents(parseEventsJsonl(await this.gzip.decompress(prevSnapRes.bodyBytes)));
        }

        const localBatchBySeq = new Map<number, SyncEventEnvelope[]>();
        for (const pub of segmentsToPublish) {
          localBatchBySeq.set(pub.seg_seq, pub.events);
        }

        for (const seg of segsToFold) {
          const inMemory = localBatchBySeq.get(seg.seg_seq);
          if (inMemory) {
            addEvents(inMemory);
            continue;
          }
          const segRes = await meteredRequest({ method: 'GET', path: seg.path });
          if (segRes.status < 200 || segRes.status >= 300) {
            throw new Error(
              `GET segment ${seg.path} for compaction failed with HTTP ${segRes.status}`,
            );
          }
          addEvents(parseEventsJsonl(await this.gzip.decompress(segRes.bodyBytes)));
        }

        const compactedEvents = Array.from(foldedById.values()).sort(compareCardEvents);
        const snapGz = await this.gzip.compress(serializeEventsJsonl(compactedEvents));
        const snapSha = bytesToHex(sha256Bytes(snapGz));
        const nextSnapEpoch = (nextHeadSnapshot?.epoch ?? 0) + 1;
        const snapDir = `snapshots/dev_${this.deviceId}`;
        const snapId = `dev_${this.deviceId}/epoch_${String(nextSnapEpoch).padStart(6, '0')}`;
        const snapPath = `${snapDir}/epoch_${String(nextSnapEpoch).padStart(6, '0')}.jsonl.gz`;

        await this.ensureRemoteDir(snapDir, meteredRequest);
        const putSnapRes = await meteredRequest({
          method: 'PUT',
          path: snapPath,
          headers: { 'Content-Type': 'application/gzip' },
          body: snapGz,
        });
        if (putSnapRes.status < 200 || putSnapRes.status >= 300) {
          throw new Error(`PUT snapshot ${snapPath} failed with HTTP ${putSnapRes.status}`);
        }

        nextHeadSnapshot = {
          epoch: nextSnapEpoch,
          snapshot_id: snapId,
          path: snapPath,
          sha256: snapSha,
          max_seg_seq: overflowMaxSeg.seg_seq,
          max_event_seq: Math.max(
            prevHead?.snapshot?.max_event_seq ?? 0,
            overflowMaxSeg.max_event_seq,
          ),
          event_count: compactedEvents.length,
          created_at: nowMs,
        };

        const oldestTime = compactedEvents[0]?.event_time ?? nowMs;
        compactedManifestSnapshot = {
          ref: nextHeadSnapshot,
          minRetainedMonth: formatYearMonth(oldestTime),
        };
      }
    }

    const nextHead: HeadDocument = {
      v: 1,
      device_id: this.deviceId,
      latest_seg_seq: nextSegSeq,
      latest_event_seq: lastEventSeq,
      updated_at: nowMs,
      ...(nextHeadSnapshot ? { snapshot: nextHeadSnapshot } : {}),
      recent_segments: trimmedHeadRecent,
    };
    const putHeadRes = await meteredRequest({
      method: 'PUT',
      path: headPath,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(nextHead),
    });
    if (putHeadRes.status < 200 || putHeadRes.status >= 300) {
      throw new Error(`PUT ${headPath} failed with HTTP ${putHeadRes.status}`);
    }

    // 5. Update manifest.json with CAS (`If-Match` / `If-None-Match: *`) + 412 merge retry
    let manifestUpdated = false;
    for (let attempt = 0; attempt < 6; attempt++) {
      let curManifest: ManifestDocument | null =
        attempt === 0 && cachedManifest ? cachedManifest.doc : null;
      let curEtag: string | null = attempt === 0 && cachedManifest ? cachedManifest.etag : null;

      if (!curManifest) {
        const gRes = await meteredRequest({ method: 'GET', path: 'manifest.json' });
        if (gRes.status >= 200 && gRes.status < 300) {
          curManifest = JSON.parse(TEXT_DECODER.decode(gRes.bodyBytes)) as ManifestDocument;
          curEtag = gRes.headers.etag ?? null;
        } else if (gRes.status === 404) {
          curManifest = {
            v: 1,
            updated_at: nowMs,
            updated_by: this.deviceId,
            latest_snapshot: null,
            devices: {},
          };
          curEtag = null;
        } else {
          throw new Error(`GET manifest.json failed with HTTP ${gRes.status}`);
        }
      }

      const nextManifestSnapshot: ManifestSnapshotRef | null = compactedManifestSnapshot
        ? {
            epoch: Math.max(
              (curManifest?.latest_snapshot?.epoch ?? 0) + 1,
              compactedManifestSnapshot.ref.epoch,
            ),
            snapshot_id: compactedManifestSnapshot.ref.snapshot_id,
            path: compactedManifestSnapshot.ref.path,
            sha256: compactedManifestSnapshot.ref.sha256,
            min_retained_month: compactedManifestSnapshot.minRetainedMonth,
            created_at: nowMs,
          }
        : (curManifest?.latest_snapshot ?? null);

      const nextManifest: ManifestDocument = {
        v: 1,
        updated_at: nowMs,
        updated_by: this.deviceId,
        latest_snapshot: nextManifestSnapshot,
        devices: {
          ...(curManifest?.devices ?? {}),
          [this.deviceId]: {
            latest_seg_seq: nextSegSeq,
            latest_event_seq: lastEventSeq,
            latest_month: formatYearMonth(nowMs),
            latest_hlc: lastHlc,
            head_path: headPath,
            recent_segments: trimmedHeadRecent
              .slice(-SYNC_LIMITS.MANIFEST_INLINE_SEGMENTS)
              .map((s) => ({ s: s.seg_seq, p: s.path, max: s.max_event_seq })),
          },
        },
      };

      const putHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
      if (curEtag) {
        putHeaders['If-Match'] = curEtag;
      } else {
        putHeaders['If-None-Match'] = '*';
      }

      const putManRes = await meteredRequest({
        method: 'PUT',
        path: 'manifest.json',
        headers: putHeaders,
        body: JSON.stringify(nextManifest),
      });

      if (putManRes.status === 412) {
        continue;
      }
      if (putManRes.status >= 200 && putManRes.status < 300) {
        if (this.store.updateFrozenSegmentStatus) {
          for (const seg of segmentsToPublish) {
            await this.store.updateFrozenSegmentStatus(seg.segment_id, 'head_updated', nowMs);
          }
        }
        await this.store.saveCursor({
          ...selfCursor,
          last_pushed_seg_seq: nextSegSeq,
          last_pushed_event_seq: lastEventSeq,
          last_hlc: lastHlc,
          last_etag: putManRes.headers.etag ?? curEtag,
          last_push_at: nowMs,
          last_success_at: nowMs,
        });
        manifestUpdated = true;
        break;
      }
      throw new Error(`PUT manifest.json failed with HTTP ${putManRes.status}`);
    }

    if (!manifestUpdated) {
      throw new Error('PUT manifest.json exhausted CAS retries (HTTP 412)');
    }

    return pushedTotal;
  }
}
