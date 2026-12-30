import type { DbExecutor } from '@mora/core/db';
import type { DeviceId } from '@mora/core/domain';
import {
  DbSyncStoreAdapter,
  evaluateSyncRateBudget,
  type GzipCodec,
  SYNC_LIMITS,
  SyncEngine,
  type SyncRunOutcome,
  type SyncStatus,
  type WebDavTransport,
} from '@mora/core/sync';
import * as SecureStore from 'expo-secure-store';
import { gunzipSync, gzipSync } from 'fflate';

export const DEFAULT_MOBILE_WEBDAV_URL = 'https://dav.jianguoyun.com/dav/MoraSync/v1';
const SECURE_KEY_PASSWORD = 'mora_webdav_password';
const SECURE_KEY_CONFIG = 'mora_webdav_config';

export type MobileSyncMode = 'auto' | 'manual';

export interface MobileSyncConfig {
  enabled: boolean;
  baseUrl: string;
  username: string;
  syncMode: MobileSyncMode;
  hasStoredPassword: boolean;
}

export interface MobileTestConnectionResult {
  ok: boolean;
  status?: number;
  message: string;
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Pure TypeScript UTF-8 -> Base64 encoder (Hermes-safe, zero Node Buffer dependency). */
function encodeUtf8Base64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;

    out += B64_ALPHABET[b0 >> 2] ?? '';
    out += B64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)] ?? '';
    out += has1 ? (B64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)] ?? '') : '=';
    out += has2 ? (B64_ALPHABET[b2 & 0x3f] ?? '') : '=';
  }
  return out;
}

class MobileWebDavTransport implements WebDavTransport {
  private readonly baseUrl: string;
  private readonly authHeader: string;

  constructor(baseUrl: string, username: string, password: string) {
    this.baseUrl = baseUrl.trim().replace(/\/+$/, '');
    this.authHeader = `Basic ${encodeUtf8Base64(`${username.trim()}:${password}`)}`;
  }

  async request(req: {
    method: 'OPTIONS' | 'PROPFIND' | 'MKCOL' | 'HEAD' | 'GET' | 'PUT' | 'DELETE';
    path: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
    timeoutMs?: number;
  }): Promise<{ status: number; headers: Record<string, string>; bodyBytes: Uint8Array }> {
    const cleanPath = req.path.replace(/^\/+/, '');
    const url = cleanPath ? `${this.baseUrl}/${cleanPath}` : `${this.baseUrl}/`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? 15_000);

    try {
      const headers: Record<string, string> = {
        Authorization: this.authHeader,
        'Accept-Encoding': 'identity',
        ...req.headers,
      };
      let fetchBody: BodyInit | undefined;
      if (typeof req.body === 'string') {
        fetchBody = req.body;
      } else if (req.body instanceof Uint8Array) {
        fetchBody = new Uint8Array(req.body);
      }

      const res = await fetch(url, {
        method: req.method,
        headers,
        body: fetchBody,
        signal: controller.signal,
      });

      const outHeaders: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        outHeaders[key.toLowerCase()] = value;
      });
      const buf =
        req.method === 'HEAD' || res.status === 204 || res.status === 304
          ? new Uint8Array()
          : new Uint8Array(await res.arrayBuffer());
      return { status: res.status, headers: outHeaders, bodyBytes: buf };
    } finally {
      clearTimeout(timer);
    }
  }
}

class MobileGzipCodec implements GzipCodec {
  async compress(raw: Uint8Array): Promise<Uint8Array> {
    return gzipSync(raw, { level: 6 });
  }
  async decompress(gz: Uint8Array): Promise<Uint8Array> {
    return gunzipSync(gz);
  }
}

/**
 * Android Mobile WebDAV Sync Service:
 * - Stores WebDAV credentials in Android Keystore via `expo-secure-store`
 * - Uses pure-JS `fflate` gzip + RN `fetch` + shared `@mora/core/sync` `SyncEngine` & `DbSyncStoreAdapter`
 * - Coalesces local writes and triggers pull/push on AppState foreground/background transitions
 */
export class MobileSyncService {
  private readonly userDb: DbExecutor;
  private readonly deviceId: DeviceId;
  private readonly storeAdapter: DbSyncStoreAdapter;
  private readonly onRemoteDataPulled: () => Promise<void>;
  private readonly getDesiredRetention: () => number;
  private config: MobileSyncConfig = {
    enabled: false,
    baseUrl: DEFAULT_MOBILE_WEBDAV_URL,
    username: '',
    syncMode: 'auto',
    hasStoredPassword: false,
  };
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private runningPromise: Promise<SyncRunOutcome> | null = null;

  constructor(options: {
    userDb: DbExecutor;
    deviceId: DeviceId;
    onRemoteDataPulled: () => Promise<void>;
    getDesiredRetention?: () => number;
  }) {
    this.userDb = options.userDb;
    this.deviceId = options.deviceId;
    this.storeAdapter = new DbSyncStoreAdapter(options.userDb);
    this.onRemoteDataPulled = options.onRemoteDataPulled;
    this.getDesiredRetention = options.getDesiredRetention ?? (() => 0.87);
  }

  async loadConfig(): Promise<MobileSyncConfig> {
    let parsed: Partial<MobileSyncConfig> = {};
    try {
      const raw = await SecureStore.getItemAsync(SECURE_KEY_CONFIG);
      if (raw) {
        parsed = JSON.parse(raw) as Partial<MobileSyncConfig>;
      }
    } catch {
      parsed = {};
    }

    let hasStoredPassword = false;
    try {
      const pw = await SecureStore.getItemAsync(SECURE_KEY_PASSWORD);
      hasStoredPassword = Boolean(pw && pw.length > 0);
    } catch {
      hasStoredPassword = false;
    }

    this.config = {
      enabled: Boolean(parsed.enabled ?? false),
      baseUrl: parsed.baseUrl?.trim() || DEFAULT_MOBILE_WEBDAV_URL,
      username: parsed.username?.trim() || '',
      syncMode: parsed.syncMode === 'manual' ? 'manual' : 'auto',
      hasStoredPassword,
    };

    return { ...this.config };
  }

  async saveConfig(input: {
    enabled: boolean;
    baseUrl: string;
    username: string;
    syncMode: MobileSyncMode;
    password?: string;
  }): Promise<MobileSyncConfig> {
    const cleanUrl = input.baseUrl.trim() || DEFAULT_MOBILE_WEBDAV_URL;
    const cleanUser = input.username.trim();

    if (input.password && input.password.trim().length > 0) {
      await SecureStore.setItemAsync(SECURE_KEY_PASSWORD, input.password.trim());
    }

    await SecureStore.setItemAsync(
      SECURE_KEY_CONFIG,
      JSON.stringify({
        enabled: input.enabled,
        baseUrl: cleanUrl,
        username: cleanUser,
        syncMode: input.syncMode,
      }),
    );

    return this.loadConfig();
  }

  async clearStoredPassword(): Promise<MobileSyncConfig> {
    await SecureStore.deleteItemAsync(SECURE_KEY_PASSWORD).catch(() => undefined);
    return this.loadConfig();
  }

  async testConnection(params: {
    baseUrl: string;
    username: string;
    passwordOverride?: string;
  }): Promise<MobileTestConnectionResult> {
    const baseUrl = params.baseUrl.trim().replace(/\/+$/, '');
    const username = params.username.trim();
    if (!baseUrl || !username) {
      return { ok: false, message: '请先填写服务器地址与账号' };
    }
    const password =
      params.passwordOverride?.trim() ||
      (await SecureStore.getItemAsync(SECURE_KEY_PASSWORD).catch(() => null)) ||
      '';
    if (!password) {
      return { ok: false, message: '请填写应用密码后再测试连接' };
    }

    try {
      const transport = new MobileWebDavTransport(baseUrl, username, password);
      const res = await transport.request({ method: 'OPTIONS', path: '', timeoutMs: 12_000 });
      if (res.status === 401 || res.status === 403) {
        return { ok: false, status: res.status, message: '账号或应用密码无效，请核对后重试' };
      }
      if (res.status === 429 || res.status === 503) {
        return { ok: false, status: res.status, message: '服务器请求较频繁，请稍后再试' };
      }
      if ((res.status >= 200 && res.status < 300) || res.status === 404) {
        return {
          ok: true,
          status: res.status,
          message:
            res.status === 404 ? '账号验证通过，首次同步将自动建目录' : '连接正常，可以开始同步',
        };
      }
      return {
        ok: false,
        status: res.status,
        message: `连接返回异常状态（${res.status}），请检查同步路径`,
      };
    } catch (err) {
      return {
        ok: false,
        message: `无法连接服务器：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private async createEngine(): Promise<SyncEngine> {
    const password = (await SecureStore.getItemAsync(SECURE_KEY_PASSWORD).catch(() => null)) ?? '';
    const ready =
      this.config.enabled &&
      Boolean(this.config.baseUrl.trim()) &&
      Boolean(this.config.username.trim()) &&
      Boolean(password);

    return new SyncEngine({
      deviceId: this.deviceId,
      transport: new MobileWebDavTransport(this.config.baseUrl, this.config.username, password),
      gzip: new MobileGzipCodec(),
      store: this.storeAdapter,
      enabled: ready,
      desiredRetention: this.getDesiredRetention(),
    });
  }

  async getStatus(): Promise<SyncStatus> {
    const engine = await this.createEngine();
    return engine.getStatus();
  }

  async syncNow(
    direction: 'both' | 'pull' | 'push' = 'both',
    force = true,
  ): Promise<SyncRunOutcome> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.runningPromise) return this.runningPromise;

    const run = async (): Promise<SyncRunOutcome> => {
      const engine = await this.createEngine();
      const outcome = await engine.sync({ direction, force });
      if (outcome.pulled_events > 0) {
        await this.onRemoteDataPulled().catch(() => undefined);
      }
      return outcome;
    };

    this.runningPromise = run().finally(() => {
      this.runningPromise = null;
    });
    return this.runningPromise;
  }

  async notifyLocalWrite(): Promise<void> {
    if (!this.config.enabled || this.config.syncMode !== 'auto' || !this.config.hasStoredPassword) {
      return;
    }
    if (this.debounceTimer) clearTimeout(this.debounceTimer);

    let delayMs = 30_000;
    try {
      const cursor = await this.storeAdapter.getCursor('_global');
      if (cursor) {
        const budget = evaluateSyncRateBudget({
          reqTimestampsMs: cursor.req_timestamps_ms,
          circuitState: cursor.circuit_breaker_state,
          cooldownUntil: cursor.cooldown_until,
          nowMs: Date.now(),
        });
        if (budget.shouldThrottleDebounce) delayMs = 120_000;
      }
    } catch {
      // default 30s
    }

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.syncNow('push', false).catch(() => undefined);
    }, delayMs);
  }

  handleAppStateChange(nextState: string): void {
    if (!this.config.enabled || this.config.syncMode !== 'auto' || !this.config.hasStoredPassword) {
      return;
    }
    if (nextState === 'active') {
      void this.syncNow('pull', false).catch(() => undefined);
    } else if (nextState === 'background') {
      void this.syncNow('push', false).catch(() => undefined);
    }
  }

  dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }
}

export function formatMobileSyncStatus(status: SyncStatus | null): {
  headline: string;
  detail: string;
} {
  if (!status?.enabled) {
    return {
      headline: '未开启云同步',
      detail: '配置坚果云账号后可与电脑保持学习进度一致',
    };
  }
  if (status.circuit_breaker_state === 'open' && status.cooldown_until) {
    const until = new Date(status.cooldown_until);
    const hh = String(until.getHours()).padStart(2, '0');
    const mm = String(until.getMinutes()).padStart(2, '0');
    return {
      headline: '连接繁忙，暂停自动同步',
      detail: `将于 ${hh}:${mm} 后自动恢复，本地记录安全保留`,
    };
  }
  if (status.last_error) {
    return {
      headline: '上次同步未完成',
      detail:
        status.pending_outbox_count > 0
          ? `还有 ${status.pending_outbox_count} 条待上传`
          : '请检查网络与账号密码',
    };
  }
  const timeText = status.last_success_at ? formatRelative(status.last_success_at) : '尚未同步';
  const pendingText =
    status.pending_outbox_count > 0
      ? ` · ${status.pending_outbox_count} 条待上传`
      : ' · 本地已同步';
  const throttled = status.req_count_window_30m >= SYNC_LIMITS.WARN_THRESHOLD_30M;
  return {
    headline: '同步正常',
    detail: `上次同步：${timeText}${pendingText}${throttled ? '（已自动降频）' : ''}`,
  };
}

function formatRelative(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return '刚刚';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
}
