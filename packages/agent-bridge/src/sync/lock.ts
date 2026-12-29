import fs from 'node:fs';
import type { DeviceId } from '@mora/core/domain';
import type { SyncLockProvider } from '@mora/core/sync';

interface LockPayload {
  pid: number;
  device_id: string;
  created_at: number;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

/**
 * Cross-process WebDAV push mutex (`$MORA_DATA_DIR/.sync.lock`) using `O_CREAT | O_EXCL` (`'wx'`),
 * with 120s dead-lock / dead-PID takeover (spec B1 §5.3 & B2 §1.6).
 */
export class FileSyncLockProvider implements SyncLockProvider {
  private readonly lockPath: string;
  private readonly deviceId: DeviceId;

  constructor(lockPath: string, deviceId: DeviceId) {
    this.lockPath = lockPath;
    this.deviceId = deviceId;
  }

  async tryAcquire(ttlMs: number): Promise<{ release(): Promise<void> } | null> {
    const now = Date.now();
    const content: LockPayload = {
      pid: process.pid,
      device_id: this.deviceId,
      created_at: now,
    };

    const tryCreate = (): boolean => {
      try {
        const fd = fs.openSync(this.lockPath, 'wx');
        try {
          fs.writeFileSync(fd, JSON.stringify(content), 'utf8');
        } finally {
          fs.closeSync(fd);
        }
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
          return false;
        }
        throw err;
      }
    };

    if (!tryCreate()) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')) as Partial<LockPayload>;
        const ageMs = typeof raw.created_at === 'number' ? now - raw.created_at : ttlMs + 1;
        const alive = typeof raw.pid === 'number' ? isProcessAlive(raw.pid) : false;
        if (!alive || ageMs >= ttlMs) {
          fs.rmSync(this.lockPath, { force: true });
          if (!tryCreate()) return null;
        } else {
          return null;
        }
      } catch {
        return null;
      }
    }

    let released = false;
    return {
      release: async () => {
        if (released) return;
        released = true;
        try {
          const cur = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')) as Partial<LockPayload>;
          if (cur.pid === process.pid && cur.device_id === this.deviceId) {
            fs.rmSync(this.lockPath, { force: true });
          }
        } catch {
          // ignore already removed lock
        }
      },
    };
  }
}
