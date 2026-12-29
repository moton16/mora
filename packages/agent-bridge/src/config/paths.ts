import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MoraBridgeError } from './errors.ts';

export function getBridgeConfigDir(): string {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'mora');
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdg, 'mora');
}

export function getBridgeConfigPath(): string {
  return path.join(getBridgeConfigDir(), 'bridge.json');
}

export function isSystemDrivePath(targetPath: string): boolean {
  if (process.platform !== 'win32') return false;
  const resolved = path.resolve(targetPath);
  const sysDrive = (process.env.SystemDrive || 'C:').toUpperCase();
  return resolved.toUpperCase().startsWith(sysDrive);
}

export interface ResolveDataDirOptions {
  explicitDataDir?: string;
  allowSystemDrive?: boolean;
}

/**
 * Resolves `$MORA_DATA_DIR` strictly following B2 §1.4:
 * 1. Explicit CLI `--data-dir` or `process.env.MORA_DATA_DIR`
 * 2. Lightweight `%APPDATA%/mora/bridge.json` -> `dataDir`
 * Never silently falls back to `C:\` or `~` to avoid filling system drives.
 */
export function resolveDataDir(options: ResolveDataDirOptions = {}): string {
  let candidate = options.explicitDataDir?.trim() || process.env.MORA_DATA_DIR?.trim() || '';

  if (!candidate) {
    const cfgPath = getBridgeConfigPath();
    if (fs.existsSync(cfgPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { dataDir?: string };
        if (raw.dataDir && typeof raw.dataDir === 'string') {
          candidate = raw.dataDir.trim();
        }
      } catch {
        // fall through to CONFIG_MISSING
      }
    }
  }

  if (!candidate) {
    throw new MoraBridgeError(
      'CONFIG_MISSING',
      'MORA_DATA_DIR is not configured. Pass --data-dir <path>, set MORA_DATA_DIR, or run `mora config init --data-dir D:\\MoraData`.',
    );
  }

  const resolved = path.resolve(candidate);
  if (isSystemDrivePath(resolved) && !options.allowSystemDrive) {
    throw new MoraBridgeError(
      'INVALID_INPUT',
      `Refusing to use system-drive data directory "${resolved}" without --allow-system-drive. Use a non-system drive such as D:\\MoraData.`,
    );
  }

  return resolved;
}

export function ensureDataLayout(dataDir: string): {
  dataDir: string;
  userDbPath: string;
  wordsDbPath: string;
  logsDir: string;
  stateDir: string;
  audioDir: string;
  syncLockPath: string;
} {
  const logsDir = path.join(dataDir, 'logs');
  const stateDir = path.join(dataDir, 'state');
  const audioDir = path.join(dataDir, 'audio');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(audioDir, { recursive: true });

  return {
    dataDir,
    userDbPath: path.join(dataDir, 'user.db'),
    wordsDbPath: path.join(dataDir, 'words.db'),
    logsDir,
    stateDir,
    audioDir,
    syncLockPath: path.join(dataDir, '.sync.lock'),
  };
}
