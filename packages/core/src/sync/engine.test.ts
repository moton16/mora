import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { makeBuiltinWordId } from '../domain/wordId.ts';
import { createMoraFsrs6Engine } from '../fsrs/engine.ts';
import {
  type GzipCodec,
  type HeadDocument,
  type LocalStoreAdapter,
  type ManifestDocument,
  SYNC_LIMITS,
  SYNC_PROTOCOL_VERSION,
  type SyncCursor,
  SyncEngine,
  type SyncEventEnvelope,
  type SyncLockProvider,
  type WebDavTransport,
} from './index.ts';

class MemoryWebDavTransport implements WebDavTransport {
  readonly files = new Map<string, { body: Uint8Array; etag: string }>();
  readonly dirs = new Set<string>();
  readonly log: string[] = [];
  private etagSeq = 1;
  nextStatusOverride: number | null = null;
  retryAfterHeader: string | null = null;

  async request(req: {
    method: 'OPTIONS' | 'PROPFIND' | 'MKCOL' | 'HEAD' | 'GET' | 'PUT' | 'DELETE';
    path: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
  }) {
    const clean = req.path.replace(/^\/+|\/+$/g, '');
    this.log.push(`${req.method} ${clean}`);

    if (this.nextStatusOverride !== null) {
      const status = this.nextStatusOverride;
      this.nextStatusOverride = null;
      const headers: Record<string, string> = {};
      if (this.retryAfterHeader) {
        headers['retry-after'] = this.retryAfterHeader;
        this.retryAfterHeader = null;
      }
      return { status, headers, bodyBytes: new Uint8Array() };
    }

    if (req.method === 'MKCOL') {
      if (this.dirs.has(clean)) return { status: 405, headers: {}, bodyBytes: new Uint8Array() };
      this.dirs.add(clean);
      return { status: 201, headers: {}, bodyBytes: new Uint8Array() };
    }

    if (req.method === 'HEAD') {
      const found = this.files.get(clean);
      if (!found) return { status: 404, headers: {}, bodyBytes: new Uint8Array() };
      return {
        status: 200,
        headers: { 'content-length': String(found.body.byteLength), etag: found.etag },
        bodyBytes: new Uint8Array(),
      };
    }

    if (req.method === 'GET') {
      const found = this.files.get(clean);
      if (!found) return { status: 404, headers: {}, bodyBytes: new Uint8Array() };
      if (req.headers?.['If-None-Match'] === found.etag) {
        return { status: 304, headers: { etag: found.etag }, bodyBytes: new Uint8Array() };
      }
      return { status: 200, headers: { etag: found.etag }, bodyBytes: found.body };
    }

    if (req.method === 'PUT') {
      const cur = this.files.get(clean);
      if (req.headers?.['If-None-Match'] === '*' && cur) {
        return { status: 412, headers: {}, bodyBytes: new Uint8Array() };
      }
      if (req.headers?.['If-Match'] && cur && req.headers['If-Match'] !== cur.etag) {
        return { status: 412, headers: {}, bodyBytes: new Uint8Array() };
      }
      const bytes =
        typeof req.body === 'string'
          ? new TextEncoder().encode(req.body)
          : new Uint8Array(req.body ?? []);
      const etag = `"etag-${this.etagSeq++}"`;
      this.files.set(clean, { body: bytes, etag });
      return { status: 201, headers: { etag }, bodyBytes: new Uint8Array() };
    }

    return { status: 405, headers: {}, bodyBytes: new Uint8Array() };
  }
}

const nodeGzip: GzipCodec = {
  compress: async (raw) => new Uint8Array(zlib.gzipSync(raw)),
  decompress: async (gz) => new Uint8Array(zlib.gunzipSync(gz)),
};

function createMemoryStore(events: SyncEventEnvelope[]): LocalStoreAdapter {
  const cursors = new Map<string, SyncCursor>();
  const pushed = new Set<string>();
  return {
    getUnpushedEvents: async (deviceId, limit) =>
      events.filter((e) => e.device_id === deviceId && !pushed.has(e.event_id)).slice(0, limit),
    insertIncomingEvents: async (incoming) => {
      let inserted = 0;
      const dirty = new Set<`b:${number}` | `c:${string}`>();
      for (const ev of incoming) {
        if (!events.some((e) => e.event_id === ev.event_id)) {
          events.push(ev);
          inserted += 1;
          if (ev.entity_type === 'card') dirty.add(ev.entity_id as `b:${number}`);
        }
      }
      return { inserted, dirtyWordIds: Array.from(dirty) };
    },
    markEventsPushed: async (ids) => {
      for (const id of ids) pushed.add(id);
    },
    getCardEventsForWords: async (wids) => {
      const m = new Map();
      for (const w of wids) {
        m.set(
          w,
          events.filter((e) => e.entity_id === w),
        );
      }
      return m;
    },
    applyReducedCards: async () => {},
    getCursor: async (id) => cursors.get(id) ?? null,
    saveCursor: async (c) => {
      cursors.set(c.device_id, c);
    },
    runInTransaction: async (fn) => fn(),
  };
}

describe('SyncEngine (WebDAV protocol B1)', () => {
  it('pushes one coalesced segment from device A and pulls cleanly on device B with inline manifest', async () => {
    const transport = new MemoryWebDavTransport();
    const nowMs = 1_798_464_000_000;

    const devAEvents: SyncEventEnvelope[] = [
      {
        v: SYNC_PROTOCOL_VERSION,
        event_id: '01940000-0000-7000-8000-000000000001',
        device_id: 'agent-11112222',
        seq: 1,
        type: 'review.logged',
        entity_type: 'card',
        entity_id: makeBuiltinWordId(10),
        hlc: `${nowMs}:0000:agent-11112222`,
        event_time: nowMs,
        origin: 'user',
        payload: { rating: 3, used_hint: 0, mode: 'review', fuzz_offset_days: 0 },
      },
      {
        v: SYNC_PROTOCOL_VERSION,
        event_id: '01940000-0000-7000-8000-000000000002',
        device_id: 'agent-11112222',
        seq: 2,
        type: 'review.logged',
        entity_type: 'card',
        entity_id: makeBuiltinWordId(11),
        hlc: `${nowMs}:0001:agent-11112222`,
        event_time: nowMs,
        origin: 'user',
        payload: { rating: 4, used_hint: 0, mode: 'review', fuzz_offset_days: 0 },
      },
    ];

    const engineA = new SyncEngine({
      deviceId: 'agent-11112222',
      transport,
      gzip: nodeGzip,
      store: createMemoryStore(devAEvents),
      now: () => nowMs,
    });

    const pushRes = await engineA.sync({ direction: 'push', force: true });
    expect(pushRes.ok).toBe(true);
    expect(pushRes.pushed_events).toBe(2);
    expect(transport.files.has('manifest.json')).toBe(true);
    expect(transport.files.has('events/dev_agent-11112222/head.json')).toBe(true);

    // Device B pulls without needing GET head.json or PROPFIND
    const devBEvents: SyncEventEnvelope[] = [];
    const engineB = new SyncEngine({
      deviceId: 'mob-aaaabbbb',
      transport,
      gzip: nodeGzip,
      store: createMemoryStore(devBEvents),
      now: () => nowMs + 1000,
    });

    transport.log.length = 0;
    const pullRes = await engineB.sync({ direction: 'pull', force: true });
    expect(pullRes.pulled_events).toBe(2);
    expect(devBEvents).toHaveLength(2);
    expect(transport.log.some((entry) => entry.includes('head.json'))).toBe(false);
    expect(transport.log.some((entry) => entry.startsWith('PROPFIND'))).toBe(false);
  });

  it('opens circuit breaker for 35m on HTTP 503 BlockedTemporarily and recovers via half_open', async () => {
    const transport = new MemoryWebDavTransport();
    let nowMs = 1_798_464_000_000;
    const store = createMemoryStore([]);
    const engine = new SyncEngine({
      deviceId: 'agent-11112222',
      transport,
      gzip: nodeGzip,
      store,
      now: () => nowMs,
    });

    transport.nextStatusOverride = 503;
    const first = await engine.sync({ direction: 'pull', force: true });
    expect(first.deferred).toBe(true);
    expect(first.deferred_reason).toBe('circuit_open');
    expect(first.status.circuit_breaker_state).toBe('open');

    // During cooldown window, auto sync skips network completely
    transport.log.length = 0;
    const duringCooldown = await engine.sync({ direction: 'pull', force: false });
    expect(duringCooldown.deferred).toBe(true);
    expect(duringCooldown.http_requests_used).toBe(0);
    expect(transport.log).toHaveLength(0);

    // After 35 minutes, half_open single probe closes circuit breaker
    nowMs += SYNC_LIMITS.CIRCUIT_COOLDOWN_MS + 1000;
    const afterCooldown = await engine.sync({ direction: 'pull', force: false });
    expect(afterCooldown.deferred).toBe(false);
    expect(afterCooldown.status.circuit_breaker_state).toBe('closed');
  });

  it('defers gracefully when .sync.lock is held by another process', async () => {
    const lock: SyncLockProvider = {
      tryAcquire: async () => null,
    };
    const engine = new SyncEngine({
      deviceId: 'agent-11112222',
      transport: new MemoryWebDavTransport(),
      gzip: nodeGzip,
      store: createMemoryStore([]),
      lock,
    });

    const res = await engine.sync({ direction: 'both', force: true });
    expect(res.deferred).toBe(true);
    expect(res.deferred_reason).toBe('sync_lock_held');
  });

  it('converges all 3 devices on simultaneous first-time manifest creation via If-None-Match CAS', async () => {
    const transport = new MemoryWebDavTransport();
    const nowMs = 1_798_464_000_000;
    const deviceIds = ['dev-desktop', 'dev-phone', 'dev-tablet'] as const;
    const perDeviceEvents = deviceIds.map((deviceId, idx): SyncEventEnvelope[] => [
      {
        v: SYNC_PROTOCOL_VERSION,
        event_id: `01940000-0000-7000-8000-00000000010${idx}`,
        device_id: deviceId,
        seq: 1,
        type: 'review.logged',
        entity_type: 'card',
        entity_id: makeBuiltinWordId(100 + idx),
        hlc: `${nowMs}:000${idx}:${deviceId}`,
        event_time: nowMs + idx,
        origin: 'user',
        payload: { rating: 3, used_hint: 0, mode: 'review', fuzz_offset_days: 0 },
      },
    ]);

    const engines = deviceIds.map(
      (deviceId, idx) =>
        new SyncEngine({
          deviceId,
          transport,
          gzip: nodeGzip,
          store: createMemoryStore(perDeviceEvents[idx] ?? []),
          now: () => nowMs + idx,
        }),
    );

    // Concurrent first push + pull across all 3 devices while manifest.json does not exist yet
    await Promise.all(engines.map((e) => e.sync({ direction: 'both', force: true })));
    await Promise.all(engines.map((e) => e.sync({ direction: 'both', force: true })));

    for (const evs of perDeviceEvents) {
      expect(evs).toHaveLength(3);
    }
  });

  it('compacts segments past 60 into a deterministic snapshot so new devices never lose early history', async () => {
    const transport = new MemoryWebDavTransport();
    const baseMs = 1_798_464_000_000;
    const devAEvents: SyncEventEnvelope[] = [];
    const storeA = createMemoryStore(devAEvents);
    let nowMs = baseMs;

    const engineA = new SyncEngine({
      deviceId: 'win-compactor',
      transport,
      gzip: nodeGzip,
      store: storeA,
      now: () => nowMs,
    });

    // Push 65 separate segments (each exceeding the 60-segment head.json rolling window)
    for (let i = 1; i <= 65; i++) {
      nowMs = baseMs + i * 10_000;
      devAEvents.push({
        v: SYNC_PROTOCOL_VERSION,
        event_id: `01940000-0000-7000-8000-${String(i).padStart(12, '0')}`,
        device_id: 'win-compactor',
        seq: i,
        type: 'review.logged',
        entity_type: 'card',
        entity_id: makeBuiltinWordId(i),
        hlc: `${nowMs}:0000:win-compactor`,
        event_time: nowMs,
        origin: 'user',
        payload: { rating: 3, used_hint: 0, mode: 'review', fuzz_offset_days: 0 },
      });
      const res = await engineA.sync({ direction: 'push', force: true });
      expect(res.ok).toBe(true);
    }

    const headRaw = transport.files.get('events/dev_win-compactor/head.json')?.body;
    const manRaw = transport.files.get('manifest.json')?.body;
    expect(headRaw).toBeDefined();
    expect(manRaw).toBeDefined();
    const head = JSON.parse(new TextDecoder().decode(headRaw)) as HeadDocument;
    const manifest = JSON.parse(new TextDecoder().decode(manRaw)) as ManifestDocument;
    expect(head.recent_segments).toHaveLength(60);
    expect(head.snapshot).not.toBeNull();
    expect(head.snapshot?.max_seg_seq).toBe(5);
    expect(head.snapshot?.event_count).toBe(5);
    expect(manifest.latest_snapshot).not.toBeNull();

    // Brand-new device pulls from scratch and must receive all 65 historical events
    const devBEvents: SyncEventEnvelope[] = [];
    const engineB = new SyncEngine({
      deviceId: 'mob-newdevice',
      transport,
      gzip: nodeGzip,
      store: createMemoryStore(devBEvents),
      now: () => nowMs + 10_000,
    });
    const pullRes = await engineB.sync({ direction: 'pull', force: true });
    expect(pullRes.ok).toBe(true);
    expect(pullRes.pulled_events).toBe(65);
    expect(devBEvents).toHaveLength(65);
    const seqSet = new Set(devBEvents.map((e) => e.seq));
    for (let i = 1; i <= 65; i++) {
      expect(seqSet.has(i)).toBe(true);
    }
  });

  it('recomputes pulled cards using explicit desiredRetention or synced memoryPace instead of hardcoded 0.87', async () => {
    const transport = new MemoryWebDavTransport();
    const nowMs = 1_798_464_000_000;
    const wordId = makeBuiltinWordId(77);

    const devAEvents: SyncEventEnvelope[] = [
      {
        v: SYNC_PROTOCOL_VERSION,
        event_id: '01940000-0000-7000-8000-000000000701',
        device_id: 'win-retention',
        seq: 1,
        type: 'review.logged',
        entity_type: 'card',
        entity_id: wordId,
        hlc: `${nowMs}:0000:win-retention`,
        event_time: nowMs,
        origin: 'user',
        payload: { rating: 3, used_hint: 0, mode: 'learn', fuzz_offset_days: 0 },
      },
    ];

    const engineA = new SyncEngine({
      deviceId: 'win-retention',
      transport,
      gzip: nodeGzip,
      store: createMemoryStore(devAEvents),
      now: () => nowMs,
    });
    await engineA.sync({ direction: 'push', force: true });

    let capturedDueAt: number | null = null;
    const devBEvents: SyncEventEnvelope[] = [];
    const baseStoreB = createMemoryStore(devBEvents);
    const engineB = new SyncEngine({
      deviceId: 'mob-retention',
      transport,
      gzip: nodeGzip,
      desiredRetention: 0.9,
      store: {
        ...baseStoreB,
        applyReducedCards: async (cards) => {
          capturedDueAt = cards[0]?.due_at ?? null;
        },
      },
      now: () => nowMs + 1000,
    });
    await engineB.sync({ direction: 'pull', force: true });

    const engineSprint = createMoraFsrs6Engine({ desiredRetention: 0.9 });
    const expectedSprint = engineSprint.review(engineSprint.newCard(wordId), 3, nowMs).card.due_at;
    expect(capturedDueAt).toBe(expectedSprint);

    // Also test picking up memoryPace='easy' (0.85) from synced settings events
    const devCEvents: SyncEventEnvelope[] = [
      {
        v: SYNC_PROTOCOL_VERSION,
        event_id: '01940000-0000-7000-8000-000000000702',
        device_id: 'win-retention',
        seq: 2,
        type: 'settings.patched',
        entity_type: 'settings',
        entity_id: 'global',
        hlc: `${nowMs}:0001:win-retention`,
        event_time: nowMs,
        origin: 'user',
        payload: { patch: { memoryPace: { value: 'easy', hlc: `${nowMs}:0001:win-retention` } } },
      },
    ];
    devAEvents.push(...devCEvents);
    await engineA.sync({ direction: 'push', force: true });

    let capturedEasyDueAt: number | null = null;
    const devDEvents: SyncEventEnvelope[] = [];
    const baseStoreD = createMemoryStore(devDEvents);
    const engineD = new SyncEngine({
      deviceId: 'tab-retention',
      transport,
      gzip: nodeGzip,
      store: {
        ...baseStoreD,
        getAllEvents: async () => devDEvents,
        applyReducedCards: async (cards) => {
          capturedEasyDueAt = cards[0]?.due_at ?? null;
        },
      },
      now: () => nowMs + 2000,
    });
    await engineD.sync({ direction: 'pull', force: true });

    const engineEasy = createMoraFsrs6Engine({ desiredRetention: 0.85 });
    const expectedEasy = engineEasy.review(engineEasy.newCard(wordId), 3, nowMs).card.due_at;
    expect(capturedEasyDueAt).toBe(expectedEasy);
  });
});
