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

export function getDesktopDataDirConfigPath(): string {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'com.mora.desktop', 'data-dir.json');
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdg, 'com.mora.desktop', 'data-dir.json');
}

export function readDesktopConfiguredDataDir(configPath = getDesktopDataDirConfigPath()): string {
  if (!fs.existsSync(configPath)) return '';
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as
      | string
      | { data_dir?: unknown; dataDir?: unknown; path?: unknown };
    if (typeof raw === 'string') return raw.trim();
    const val = raw.data_dir ?? raw.dataDir ?? raw.path;
    return typeof val === 'string' ? val.trim() : '';
  } catch {
    return '';
  }
}

export function isSystemDrivePath(targetPath: string): boolean {
  if (process.platform !== 'win32') return false;
  const resolved = path.resolve(targetPath);
  const sysDrive = (process.env.SystemDrive || 'C:').toUpperCase();
  return resolved.toUpperCase().startsWith(sysDrive);
}

export type DataDirSource =
  'explicit' | 'env' | 'desktop_config' | 'bridge_config' | 'default_d_drive';

export interface ResolveDataDirOptions {
  explicitDataDir?: string;
  allowSystemDrive?: boolean;
  desktopConfigPath?: string;
  bridgeConfigPath?: string;
  defaultWinDataDir?: string;
}

/**
 * Resolves `$MORA_DATA_DIR` cleanly aligned with Mora Desktop:
 * 1. Explicit CLI `--data-dir`
 * 2. `process.env.MORA_DATA_DIR`
 * 3. Desktop config `%APPDATA%\com.mora.desktop\data-dir.json`
 * 4. Bridge config `%APPDATA%\mora\bridge.json` -> `dataDir`
 * 5. Existing `D:\MoraData` on Windows
 * Never silently falls back to `C:\` or `~` to avoid filling system drives.
 */
export function resolveDataDirWithSource(options: ResolveDataDirOptions = {}): {
  dataDir: string;
  source: DataDirSource;
} {
  let candidate = '';
  let source: DataDirSource | null = null;

  const explicit = options.explicitDataDir?.trim();
  if (explicit) {
    candidate = explicit;
    source = 'explicit';
  }

  if (!candidate) {
    const envVal = process.env.MORA_DATA_DIR?.trim();
    if (envVal) {
      candidate = envVal;
      source = 'env';
    }
  }

  if (!candidate) {
    const desktopVal = readDesktopConfiguredDataDir(options.desktopConfigPath);
    if (desktopVal) {
      candidate = desktopVal;
      source = 'desktop_config';
    }
  }

  if (!candidate) {
    const cfgPath = options.bridgeConfigPath ?? getBridgeConfigPath();
    if (fs.existsSync(cfgPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { dataDir?: string };
        const trimmed = typeof raw.dataDir === 'string' ? raw.dataDir.trim() : '';
        if (trimmed && fs.existsSync(trimmed)) {
          candidate = trimmed;
          source = 'bridge_config';
        }
      } catch {
        // ignore invalid bridge.json and fall through
      }
    }
  }

  if (!candidate && process.platform === 'win32') {
    const defaultWinDir = options.defaultWinDataDir ?? 'D:\\MoraData';
    if (fs.existsSync(defaultWinDir)) {
      candidate = defaultWinDir;
      source = 'default_d_drive';
    }
  }

  if (!candidate || !source) {
    const desktopCfg = options.desktopConfigPath ?? getDesktopDataDirConfigPath();
    throw new MoraBridgeError(
      'CONFIG_MISSING',
      [
        '未找到 Mora 数据目录（未设置 MORA_DATA_DIR，未读取到桌面端配置，且未检测到 D:\\MoraData）。',
        `请任选一种方式配置（建议放在非系统盘，例如 D:\\MoraData）：`,
        `  1. 传参启动：--data-dir D:\\MoraData`,
        `  2. 设置环境变量：MORA_DATA_DIR=D:\\MoraData`,
        `  3. 初始化配置：mora config init --data-dir D:\\MoraData`,
        `  4. 打开一次 Mora 桌面端选择数据目录（会自动写入 ${desktopCfg}）`,
      ].join('\n'),
    );
  }

  const resolved = path.resolve(candidate);
  if (isSystemDrivePath(resolved) && !options.allowSystemDrive) {
    throw new MoraBridgeError(
      'INVALID_INPUT',
      `Refusing to use system-drive data directory "${resolved}" without --allow-system-drive. Use a non-system drive such as D:\\MoraData.`,
    );
  }

  return { dataDir: resolved, source };
}

export function resolveDataDir(options: ResolveDataDirOptions = {}): string {
  return resolveDataDirWithSource(options).dataDir;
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
