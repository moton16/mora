import { type DeviceId, isValidDeviceId } from '../domain/wordId.ts';

/**
 * Hybrid Logical Clock (HLC) fixed-width lexicographically sortable format:
 *   "<13-digit ms>:<4-char lowercase hex counter>:<device_id>"
 * Example: "1798464050000:000a:mob-a1b2c3d4"
 */
export const HLC_REGEX = /^(\d{13}):([0-9a-f]{4}):([a-z0-9][a-z0-9-]{2,31})$/;

export const MAX_HLC_COUNTER = 0xffff;
export const MIN_VALID_FSRS_EPOCH_MS = 1_700_000_000_000;
export const EXTREME_CLOCK_DRIFT_MS = 86_400_000;
export const MAX_FUTURE_FSRS_LEAD_MS = 3_600_000;

export interface HlcTimestamp {
  ts: number;
  counter: number;
  deviceId: DeviceId;
}

export function formatHlc(hlc: HlcTimestamp): string {
  if (!Number.isSafeInteger(hlc.ts) || hlc.ts < 0 || hlc.ts > 9_999_999_999_999) {
    throw new RangeError(`HLC timestamp out of 13-digit range: ${hlc.ts}`);
  }
  if (!Number.isSafeInteger(hlc.counter) || hlc.counter < 0 || hlc.counter > MAX_HLC_COUNTER) {
    throw new RangeError(`HLC counter out of 16-bit range: ${hlc.counter}`);
  }
  if (!isValidDeviceId(hlc.deviceId)) {
    throw new RangeError(`Invalid HLC deviceId: ${hlc.deviceId}`);
  }
  const tsPart = String(hlc.ts).padStart(13, '0');
  const counterPart = hlc.counter.toString(16).padStart(4, '0');
  return `${tsPart}:${counterPart}:${hlc.deviceId}`;
}

export function parseHlc(raw: string): HlcTimestamp {
  const m = HLC_REGEX.exec(raw);
  if (!m?.[1] || !m[2] || !m[3]) {
    throw new Error(`Invalid HLC format: "${raw}"`);
  }
  return {
    ts: Number(m[1]),
    counter: Number.parseInt(m[2], 16),
    deviceId: m[3],
  };
}

export function isValidHlc(raw: string): boolean {
  return HLC_REGEX.test(raw);
}

/**
 * Strict lexicographical comparison of fixed-width HLC strings.
 */
export function compareHlc(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function normalizeCounterOverflow(ts: number, counter: number, deviceId: DeviceId): HlcTimestamp {
  if (counter <= MAX_HLC_COUNTER) {
    return { ts, counter, deviceId };
  }
  return { ts: ts + 1, counter: 0, deviceId };
}

/**
 * Generates the next local HLC timestamp (monotonically strictly increasing).
 */
export function tickHlc(
  prev: HlcTimestamp | null,
  nowMs: number,
  deviceId: DeviceId,
): HlcTimestamp {
  const wall = Math.max(0, Math.floor(nowMs));
  if (!prev) {
    return { ts: wall, counter: 0, deviceId };
  }
  const pt = Math.max(prev.ts, wall);
  const counter = pt === prev.ts ? prev.counter + 1 : 0;
  return normalizeCounterOverflow(pt, counter, deviceId);
}

/**
 * Advances local HLC upon receiving a remote event HLC (tolerates multi-minute clock drift).
 */
export function receiveHlc(
  local: HlcTimestamp | null,
  remote: HlcTimestamp,
  nowMs: number,
  deviceId: DeviceId,
): HlcTimestamp {
  const wall = Math.max(0, Math.floor(nowMs));
  const localTs = local?.ts ?? 0;
  const pt = Math.max(localTs, remote.ts, wall);

  let counter: number;
  if (local && pt === local.ts && pt === remote.ts) {
    counter = Math.max(local.counter, remote.counter) + 1;
  } else if (local && pt === local.ts) {
    counter = local.counter + 1;
  } else if (pt === remote.ts) {
    counter = remote.counter + 1;
  } else {
    counter = 0;
  }

  return normalizeCounterOverflow(pt, counter, deviceId);
}

/**
 * Extreme clock-skew guard (spec B1 §3.1):
 * if `|eventTime - hlcTs| > 24h` (e.g. dead battery reset to 1970 or misconfigured 2099 clock),
 * clamp `eventTime` into `[1700000000000, hlcTs + 3600000]` for FSRS interval arithmetic.
 */
export function clampEventTimeForFsrs(eventTime: number, hlcTs: number): number {
  if (Math.abs(eventTime - hlcTs) <= EXTREME_CLOCK_DRIFT_MS) {
    return eventTime;
  }
  const maxAllowed = Math.max(MIN_VALID_FSRS_EPOCH_MS, hlcTs + MAX_FUTURE_FSRS_LEAD_MS);
  return Math.min(maxAllowed, Math.max(MIN_VALID_FSRS_EPOCH_MS, eventTime));
}

/**
 * Stateful convenience wrapper around pure HLC functions.
 */
export class HlcClock {
  readonly deviceId: DeviceId;
  private current: HlcTimestamp | null;

  constructor(deviceId: DeviceId, initialHlc?: string | HlcTimestamp | null) {
    if (!isValidDeviceId(deviceId)) {
      throw new RangeError(`Invalid deviceId: ${deviceId}`);
    }
    this.deviceId = deviceId;
    if (!initialHlc) {
      this.current = null;
    } else if (typeof initialHlc === 'string') {
      this.current = parseHlc(initialHlc);
    } else {
      this.current = { ...initialHlc };
    }
  }

  peek(): string | null {
    return this.current ? formatHlc(this.current) : null;
  }

  tick(nowMs = Date.now()): string {
    this.current = tickHlc(this.current, nowMs, this.deviceId);
    return formatHlc(this.current);
  }

  receive(remoteHlc: string | HlcTimestamp, nowMs = Date.now()): string {
    const parsed = typeof remoteHlc === 'string' ? parseHlc(remoteHlc) : remoteHlc;
    this.current = receiveHlc(this.current, parsed, nowMs, this.deviceId);
    return formatHlc(this.current);
  }
}

/**
 * Pure TypeScript RFC 9562 UUIDv7 generator (time-ordered, zero Node `crypto` imports).
 */
export function generateUuidV7(nowMs = Date.now(), randomBytes?: Uint8Array): string {
  const bytes = new Uint8Array(16);
  const ts = Math.max(0, Math.floor(nowMs));

  // 48-bit big-endian Unix ms timestamp
  bytes[0] = Math.floor(ts / 0x10000000000) & 0xff;
  bytes[1] = Math.floor(ts / 0x100000000) & 0xff;
  bytes[2] = (ts >>> 24) & 0xff;
  bytes[3] = (ts >>> 16) & 0xff;
  bytes[4] = (ts >>> 8) & 0xff;
  bytes[5] = ts & 0xff;

  if (randomBytes && randomBytes.length >= 10) {
    for (let i = 0; i < 10; i++) {
      bytes[6 + i] = randomBytes[i] ?? 0;
    }
  } else if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    const rand = new Uint8Array(10);
    globalThis.crypto.getRandomValues(rand);
    for (let i = 0; i < 10; i++) {
      bytes[6 + i] = rand[i] ?? 0;
    }
  } else {
    for (let i = 0; i < 10; i++) {
      bytes[6 + i] = Math.floor(Math.random() * 256) & 0xff;
    }
  }

  // Version 7 (0111) and RFC 4122/9562 variant (10xx)
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  let hex = '';
  for (let i = 0; i < 16; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
