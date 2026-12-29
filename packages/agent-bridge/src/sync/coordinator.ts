import {
  SyncEngine,
  type SyncRunOutcome,
  type SyncStatus,
  type WebDavTransport,
} from '@mora/core/sync';
import type { BridgeConfig, SyncMode } from '../config/bridge-config.ts';
import type { NodeSqliteExecutor } from '../db/nodeSqliteExecutor.ts';
import type { UserRepo } from '../db/userRepo.ts';
import { FileSyncLockProvider } from './lock.ts';
import { NodeGzipCodec, NodeLocalStoreAdapter, NodeWebDavTransport } from './nodeWebdav.ts';

export class SyncCoordinator {
  private readonly mode: SyncMode;
  private readonly engine: SyncEngine;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: {
    config: BridgeConfig;
    userDb: NodeSqliteExecutor;
    userRepo: UserRepo;
    syncLockPath: string;
    transport?: WebDavTransport;
  }) {
    this.mode = options.config.syncMode;
    const hasWebdavCreds = Boolean(
      options.config.webdavUrl && options.config.webdavUsername && options.config.webdavPassword,
    );
    const enabled = this.mode !== 'none' && (Boolean(options.transport) || hasWebdavCreds);
    const transport =
      options.transport ??
      new NodeWebDavTransport({
        baseUrl: options.config.webdavUrl || 'https://dav.jianguoyun.com/dav/MoraSync/v1',
        username: options.config.webdavUsername || '',
        password: options.config.webdavPassword || '',
      });

    this.engine = new SyncEngine({
      deviceId: options.config.deviceId,
      transport,
      gzip: new NodeGzipCodec(),
      store: new NodeLocalStoreAdapter(options.userDb, options.userRepo),
      lock: new FileSyncLockProvider(options.syncLockPath, options.config.deviceId),
      enabled,
    });
  }

  async getStatus(): Promise<SyncStatus> {
    return this.engine.getStatus();
  }

  async syncNow(
    direction: 'both' | 'pull' | 'push' = 'both',
    force = true,
  ): Promise<SyncRunOutcome> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    return this.engine.sync({ direction, force });
  }

  /**
   * Coalesces rapid MCP tool calls (`on-write`: 5s debounce, `auto`: 30s debounce)
   * into a single WebDAV segment upload so rate budgets stay well below Nutstore caps.
   */
  notifyWrite(): void {
    if (this.mode === 'manual' || this.mode === 'none') return;
    const delayMs = this.mode === 'on-write' ? 5_000 : 30_000;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.engine.sync({ direction: 'push', force: false }).catch(() => {
        // Keep events safely queued in sync_events outbox on background error
      });
    }, delayMs);
    this.debounceTimer.unref?.();
  }

  async flushOnCliExit(): Promise<void> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.mode === 'on-write' || this.mode === 'auto') {
      await this.engine.sync({ direction: 'push', force: false });
    }
  }

  dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }
}
