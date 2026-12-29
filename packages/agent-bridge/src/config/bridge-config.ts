import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type DeviceId, isValidDeviceId } from '@mora/core/domain';
import { getBridgeConfigPath } from './paths.ts';

export type SyncMode = 'auto' | 'on-write' | 'manual' | 'none';

export interface BridgeConfig {
  v: 1;
  deviceId: DeviceId;
  dataDir: string;
  syncMode: SyncMode;
  obsidianVaultPath?: string;
  obsidianVaultSub: string;
  webdavUrl?: string;
  webdavUsername?: string;
  webdavPassword?: string;
}

export function generateAgentDeviceId(): DeviceId {
  return `agent-${crypto.randomBytes(4).toString('hex')}`;
}

export function readBridgeConfig(): Partial<BridgeConfig> {
  const cfgPath = getBridgeConfigPath();
  if (!fs.existsSync(cfgPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Partial<BridgeConfig>;
  } catch {
    return {};
  }
}

export function writeBridgeConfig(config: BridgeConfig): string {
  const cfgPath = getBridgeConfigPath();
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  const tmpPath = `${cfgPath}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, cfgPath);
  return cfgPath;
}

export function loadOrInitBridgeConfig(
  dataDir: string,
  overrides?: Partial<BridgeConfig>,
): BridgeConfig {
  const existing = readBridgeConfig();
  const deviceId =
    overrides?.deviceId && isValidDeviceId(overrides.deviceId)
      ? overrides.deviceId
      : existing.deviceId && isValidDeviceId(existing.deviceId)
        ? existing.deviceId
        : generateAgentDeviceId();

  const merged: BridgeConfig = {
    v: 1,
    deviceId,
    dataDir: overrides?.dataDir ?? existing.dataDir ?? dataDir,
    syncMode: overrides?.syncMode ?? existing.syncMode ?? 'on-write',
    obsidianVaultPath: overrides?.obsidianVaultPath ?? existing.obsidianVaultPath,
    obsidianVaultSub: overrides?.obsidianVaultSub ?? existing.obsidianVaultSub ?? 'Mora Archive',
    webdavUrl: overrides?.webdavUrl ?? existing.webdavUrl,
    webdavUsername: overrides?.webdavUsername ?? existing.webdavUsername,
    webdavPassword: overrides?.webdavPassword ?? existing.webdavPassword,
  };

  if (!existing.deviceId || overrides) {
    writeBridgeConfig(merged);
  }
  return merged;
}
