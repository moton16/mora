import { isValidMpackPackId } from '@mora/core/mpack';

export interface LanManifestFile {
  kind: 'words_db' | 'mpack';
  id: string;
  name: string;
  sizeBytes: number;
  entryCount: number | null;
  urlPath: string;
}

export interface LanManifestResponse {
  version: number;
  files: LanManifestFile[];
}

export function normalizeLanBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('请输入电脑端显示的局域网地址');
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('局域网地址格式无效，例如 http://192.168.1.10:51234');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http 或 https 局域网地址');
  }
  return `${parsed.protocol}//${parsed.host}`;
}

export function validatePairingToken(raw: string): string {
  const token = raw.trim();
  if (!/^\d{6}$/.test(token)) {
    throw new Error('请输入电脑端显示的 6 位数字配对码');
  }
  return token;
}

export function parseLanManifest(raw: unknown): LanManifestResponse {
  if (!raw || typeof raw !== 'object') {
    throw new Error('清单格式无效');
  }
  const obj = raw as { version?: unknown; files?: unknown };
  if (obj.version !== 1 || !Array.isArray(obj.files)) {
    throw new Error('不支持的局域网传包协议版本');
  }

  const files: LanManifestFile[] = [];
  for (const item of obj.files) {
    if (!item || typeof item !== 'object') continue;
    const f = item as Record<string, unknown>;
    const kind = f.kind === 'words_db' ? 'words_db' : f.kind === 'mpack' ? 'mpack' : null;
    const id = typeof f.id === 'string' ? f.id : '';
    const name = typeof f.name === 'string' ? f.name : '';
    const sizeBytes = typeof f.sizeBytes === 'number' && f.sizeBytes > 0 ? f.sizeBytes : 0;
    const entryCount = typeof f.entryCount === 'number' ? f.entryCount : null;
    const urlPath = typeof f.urlPath === 'string' ? f.urlPath : '';

    if (!kind || !id || !name || sizeBytes <= 0 || !urlPath.startsWith('/files/')) continue;
    if (kind === 'mpack' && !isValidMpackPackId(id)) continue;

    files.push({ kind, id, name, sizeBytes, entryCount, urlPath });
  }

  return { version: 1, files };
}

export function buildLanDownloadUrl(baseUrl: string, urlPath: string, token: string): string {
  const normalized = normalizeLanBaseUrl(baseUrl);
  const safeToken = validatePairingToken(token);
  const cleanPath = urlPath.startsWith('/') ? urlPath : `/${urlPath}`;
  return `${normalized}${cleanPath}?token=${encodeURIComponent(safeToken)}`;
}

const SQLITE_MAGIC = 'SQLite format 3\0';

export function hasSqliteHeaderMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < SQLITE_MAGIC.length) return false;
  for (let i = 0; i < SQLITE_MAGIC.length; i++) {
    if (bytes[i] !== SQLITE_MAGIC.charCodeAt(i)) return false;
  }
  return true;
}
