import type { DbExecutor } from '@mora/core/db';
import type { DeviceId } from '@mora/core/domain';
import {
  DbSyncStoreAdapter,
  evaluateSyncRateBudget,
  type GzipCodec,
  SYNC_LIMITS,
  SyncEngine,
  type SyncLockProvider,
  type SyncRunOutcome,
  type SyncStatus,
  type WebDavTransport,
} from '@mora/core/sync';
import { persistLocalSettings } from '../platform/desktopRepo.ts';
import {
  base64ToBytes,
  bytesToBase64,
  isTauriRuntime,
  tauriGzipCompress,
  tauriGzipDecompress,
  tauriSecretDelete,
  tauriSecretHas,
  tauriSecretSet,
  tauriSyncLockAcquire,
  tauriSyncLockRelease,
  tauriWebDavRequest,
} from '../platform/tauriBridge.ts';

export const DEFAULT_WEBDAV_URL = 'https://dav.jianguoyun.com/dav/MoraSync/v1';
export const WEBDAV_PASSWORD_SECRET_KEY = 'webdav_password';

export type DesktopSyncMode = 'auto' | 'manual';

export interface DesktopSyncConfig {
  enabled: boolean;
  baseUrl: string;
  username: string;
  syncMode: DesktopSyncMode;
  hasStoredPassword: boolean;
}

export interface TestConnectionResult {
  ok: boolean;
  status?: number;
  message: string;
}

class TauriWebDavTransport implements WebDavTransport {
  private readonly baseUrl: string;
  private readonly username: string;

  constructor(baseUrl: string, username: string) {
    this.baseUrl = baseUrl.trim().replace(/\/+$/, '');
    this.username = username.trim();
  }

  async request(req: {
    method: 'OPTIONS' | 'PROPFIND' | 'MKCOL' | 'HEAD' | 'GET' | 'PUT' | 'DELETE';
    path: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
    timeoutMs?: number;
  }): Promise<{ status: number; headers: Record<string, string>; bodyBytes: Uint8Array }> {
    const res = await tauriWebDavRequest({
      baseUrl: this.baseUrl,
      path: req.path,
      method: req.method,
      username: this.username,
      useStoredPassword: true,
      headers: req.headers,
      bodyText: typeof req.body === 'string' ? req.body : undefined,
      bodyBase64: req.body instanceof Uint8Array ? bytesToBase64(req.body) : undefined,
      timeoutMs: req.timeoutMs,
    });
    return {
      status: res.status,
      headers: res.headers,
      bodyBytes: base64ToBytes(res.bodyBase64),
    };
  }
}

class TauriGzipCodec implements GzipCodec {
  async compress(raw: Uint8Array): Promise<Uint8Array> {
    return tauriGzipCompress(raw);
  }
  async decompress(gz: Uint8Array): Promise<Uint8Array> {
    return tauriGzipDecompress(gz);
  }
}

class TauriSyncLockProvider implements SyncLockProvider {
  private readonly deviceId: DeviceId;
  constructor(deviceId: DeviceId) {
    this.deviceId = deviceId;
  }

  async tryAcquire(ttlMs: number): Promise<{ release(): Promise<void> } | null> {
    const acquired = await tauriSyncLockAcquire(this.deviceId, ttlMs);
    if (!acquired) return null;
    let released = false;
    return {
      release: async () => {
        if (released) return;
        released = true;
        await tauriSyncLockRelease(this.deviceId).catch(() => undefined);
      },
    };
  }
}

/**
 * Desktop WebDAV Sync Controller:
 * - Stores WebDAV password strictly in Windows Credential Manager (never in SQLite / localStorage)
 * - Routes HTTP through Rust `ureq` IPC to bypass WebView CORS
 * - Shares `.sync.lock` mutex with headless `agent-bridge`
 * - Coalesces local study writes (30s debounce, stretched to 120s under high request budget)
 */
export class DesktopSyncService {
  private readonly userDb: DbExecutor;
  private readonly deviceId: DeviceId;
  private readonly storeAdapter: DbSyncStoreAdapter;
  private readonly onRemoteDataPulled: () => Promise<void>;
  private config: DesktopSyncConfig = {
    enabled: false,
    baseUrl: DEFAULT_WEBDAV_URL,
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
  }) {
    this.userDb = options.userDb;
    this.deviceId = options.deviceId;
    this.storeAdapter = new DbSyncStoreAdapter(options.userDb);
    this.onRemoteDataPulled = options.onRemoteDataPulled;
  }

  async loadConfig(): Promise<DesktopSyncConfig> {
    const rows = await this.userDb.query<{ key: string; value_json: string }>(
      `SELECT key, value_json FROM user_settings
       WHERE key IN ('webdav_enabled', 'webdav_url', 'webdav_username', 'webdav_sync_mode')
         AND deleted_at IS NULL;`,
    );
    const map = new Map<string, unknown>();
    for (const r of rows) {
      try {
        map.set(r.key, JSON.parse(r.value_json));
      } catch {
        // ignore invalid json
      }
    }

    const hasStoredPassword = isTauriRuntime()
      ? await tauriSecretHas(WEBDAV_PASSWORD_SECRET_KEY).catch(() => false)
      : false;

    const rawMode = map.get('webdav_sync_mode');
    this.config = {
      enabled: Boolean(map.get('webdav_enabled') ?? false),
      baseUrl:
        typeof map.get('webdav_url') === 'string' && String(map.get('webdav_url')).trim()
          ? String(map.get('webdav_url')).trim()
          : DEFAULT_WEBDAV_URL,
      username:
        typeof map.get('webdav_username') === 'string' ? String(map.get('webdav_username')) : '',
      syncMode: rawMode === 'manual' ? 'manual' : 'auto',
      hasStoredPassword,
    };

    return { ...this.config };
  }

  getConfigSnapshot(): DesktopSyncConfig {
    return { ...this.config };
  }

  async saveConfig(input: {
    enabled: boolean;
    baseUrl: string;
    username: string;
    syncMode: DesktopSyncMode;
    password?: string;
  }): Promise<DesktopSyncConfig> {
    const cleanUrl = input.baseUrl.trim() || DEFAULT_WEBDAV_URL;
    const cleanUser = input.username.trim();

    if (input.password && input.password.trim().length > 0 && isTauriRuntime()) {
      await tauriSecretSet(WEBDAV_PASSWORD_SECRET_KEY, input.password.trim());
    }

    await persistLocalSettings(this.userDb, {
      webdav_enabled: input.enabled,
      webdav_url: cleanUrl,
      webdav_username: cleanUser,
      webdav_sync_mode: input.syncMode,
    });

    return this.loadConfig();
  }

  async clearStoredPassword(): Promise<DesktopSyncConfig> {
    if (isTauriRuntime()) {
      await tauriSecretDelete(WEBDAV_PASSWORD_SECRET_KEY);
    }
    return this.loadConfig();
  }

  async testConnection(params: {
    baseUrl: string;
    username: string;
    passwordOverride?: string;
  }): Promise<TestConnectionResult> {
    if (!isTauriRuntime()) {
      return { ok: false, message: '请在桌面端应用中测试同步连接' };
    }
    const baseUrl = params.baseUrl.trim().replace(/\/+$/, '');
    const username = params.username.trim();
    if (!baseUrl || !username) {
      return { ok: false, message: '请先填写服务器地址与账号' };
    }

    try {
      const res = await tauriWebDavRequest({
        baseUrl,
        path: '',
        method: 'OPTIONS',
        username,
        passwordOverride: params.passwordOverride?.trim() || undefined,
        useStoredPassword: !params.passwordOverride?.trim(),
        timeoutMs: 12_000,
      });

      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          status: res.status,
          message: '账号或应用密码校验未通过，请核对后重试',
        };
      }
      if (res.status === 429 || res.status === 503) {
        return {
          ok: false,
          status: res.status,
          message: '服务器请求较频繁，请稍后再试',
        };
      }
      if ((res.status >= 200 && res.status < 300) || res.status === 404) {
        return {
          ok: true,
          status: res.status,
          message:
            res.status === 404
              ? '账号验证通过，首次同步时将自动创建同步目录'
              : '连接正常，可以开始同步',
        };
      }
      return {
        ok: false,
        status: res.status,
        message: `连接返回异常状态（${res.status}），请检查同步路径`,
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return { ok: false, message: `无法连接服务器：${detail}` };
    }
  }

  private createEngine(): SyncEngine {
    const ready =
      isTauriRuntime() &&
      this.config.enabled &&
      Boolean(this.config.baseUrl.trim()) &&
      Boolean(this.config.username.trim()) &&
      this.config.hasStoredPassword;

    return new SyncEngine({
      deviceId: this.deviceId,
      transport: new TauriWebDavTransport(this.config.baseUrl, this.config.username),
      gzip: new TauriGzipCodec(),
      store: this.storeAdapter,
      lock: new TauriSyncLockProvider(this.deviceId),
      enabled: ready,
    });
  }

  async getStatus(): Promise<SyncStatus> {
    return this.createEngine().getStatus();
  }

  async syncNow(
    direction: 'both' | 'pull' | 'push' = 'both',
    force = true,
  ): Promise<SyncRunOutcome> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.runningPromise) {
      return this.runningPromise;
    }

    const run = async (): Promise<SyncRunOutcome> => {
      const engine = this.createEngine();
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
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }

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
        if (budget.shouldThrottleDebounce) {
          delayMs = 120_000;
        }
      }
    } catch {
      // keep default 30s debounce
    }

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.syncNow('push', false).catch(() => undefined);
    }, delayMs);
  }

  triggerForegroundPull(): void {
    if (!this.config.enabled || this.config.syncMode !== 'auto' || !this.config.hasStoredPassword) {
      return;
    }
    void this.syncNow('pull', false).catch(() => undefined);
  }

  dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }
}

export function formatSyncStatusSummary(status: SyncStatus | null): {
  headline: string;
  detail: string;
  tone: 'ok' | 'warn' | 'idle';
} {
  if (!status?.enabled) {
    return {
      headline: '未开启云同步',
      detail: '开启后可与手机和平板保持学习进度一致',
      tone: 'idle',
    };
  }

  if (status.circuit_breaker_state === 'open' && status.cooldown_until) {
    const until = new Date(status.cooldown_until);
    const hh = String(until.getHours()).padStart(2, '0');
    const mm = String(until.getMinutes()).padStart(2, '0');
    return {
      headline: '连接繁忙，已暂停自动同步',
      detail: `将在 ${hh}:${mm} 后自动恢复，期间本地学习记录安全保存`,
      tone: 'warn',
    };
  }

  if (status.last_error) {
    return {
      headline: '上次同步未完成',
      detail:
        status.pending_outbox_count > 0
          ? `还有 ${status.pending_outbox_count} 条记录待上传，稍后自动重试`
          : '请检查网络或同步账号设置',
      tone: 'warn',
    };
  }

  const timeLabel = status.last_success_at
    ? formatRelativeSyncTime(status.last_success_at)
    : '尚未同步';
  const pendingLabel =
    status.pending_outbox_count > 0
      ? ` · ${status.pending_outbox_count} 条待上传`
      : ' · 本地已同步';

  const nearQuota = status.req_count_window_30m >= SYNC_LIMITS.WARN_THRESHOLD_30M;
  return {
    headline: '同步正常',
    detail: `上次同步：${timeLabel}${pendingLabel}${nearQuota ? '（已自动降低频率）' : ''}`,
    tone: 'ok',
  };
}

function formatRelativeSyncTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
}
