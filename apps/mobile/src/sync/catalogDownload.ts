import {
  type CatalogAudioPack,
  type CatalogDictionaryPack,
  type CatalogSourceConfig,
  DEFAULT_CATALOG_SOURCE,
  hasSqliteHeaderMagic,
  parseResourceCatalog,
  type ResourceCatalogV1,
  resolveCatalogAssetUrl,
} from '@mora/core/catalog';
import { type MoraDictPackV1, parseMoraDictJson } from '@mora/core/dict';
import { isValidMpackPackId, MPACK_HEADER_SIZE, parseMpackHeader } from '@mora/core/mpack';
import { Directory, type DownloadTask, File, FileMode, Paths } from 'expo-file-system';
import { Share } from 'react-native';
import { computeFileSha256Hex } from './streamingSha256.ts';

export interface CatalogDownloadProgress {
  id: string;
  kind: 'words_db' | 'mpack';
  label: string;
  bytesWritten: number;
  totalBytes: number;
  percent: number;
  phase?: 'downloading' | 'verifying';
}

export interface OfflineStorageStats {
  wordsDbBytes: number;
  audioPacksBytes: number;
  ttsCacheBytes: number;
  byodDictsBytes: number;
  totalBytes: number;
}

const SOURCE_CONFIG_FILE = 'catalog-source.json';
let activeDownloadTask: DownloadTask | null = null;
let activeDownloadCanceled = false;

export function cancelActiveCatalogDownload(): boolean {
  if (!activeDownloadTask) return false;
  activeDownloadCanceled = true;
  try {
    activeDownloadTask.cancel();
  } catch {
    // ignore native cancel race
  }
  activeDownloadTask = null;
  return true;
}

function readHeadBytes(file: File, length: number): Uint8Array {
  const handle = file.open(FileMode.ReadOnly);
  try {
    return handle.readBytes(length);
  } finally {
    handle.close();
  }
}

function ensurePacksDirectory(): Directory {
  const packsDir = new Directory(Paths.document, 'audio', 'packs');
  if (!packsDir.exists) {
    packsDir.create({ intermediates: true, idempotent: true });
  }
  return packsDir;
}

function ensureDictsDirectory(): Directory {
  const dictsDir = new Directory(Paths.document, 'dicts');
  if (!dictsDir.exists) {
    dictsDir.create({ intermediates: true, idempotent: true });
  }
  return dictsDir;
}

function sumDirectoryBytes(dir: Directory): number {
  if (!dir.exists) return 0;
  let total = 0;
  try {
    for (const entry of dir.list()) {
      if (entry instanceof Directory) {
        total += sumDirectoryBytes(entry);
      } else {
        total += entry.size ?? 0;
      }
    }
  } catch {
    return 0;
  }
  return total;
}

export function getOfflineStorageStats(): OfflineStorageStats {
  const wordsFile = new File(Paths.document, 'words.db');
  const wordsDbBytes = wordsFile.exists ? (wordsFile.size ?? 0) : 0;
  const audioPacksBytes = sumDirectoryBytes(new Directory(Paths.document, 'audio', 'packs'));
  const ttsCacheBytes = sumDirectoryBytes(new Directory(Paths.document, 'tts-cache'));
  const byodDictsBytes = sumDirectoryBytes(new Directory(Paths.document, 'dicts'));
  return {
    wordsDbBytes,
    audioPacksBytes,
    ttsCacheBytes,
    byodDictsBytes,
    totalBytes: wordsDbBytes + audioPacksBytes + ttsCacheBytes + byodDictsBytes,
  };
}

export function clearTtsCache(): number {
  const cacheDir = new Directory(Paths.document, 'tts-cache');
  const freed = sumDirectoryBytes(cacheDir);
  if (cacheDir.exists) {
    try {
      cacheDir.delete();
    } catch {
      // ignore busy cache entry
    }
  }
  return freed;
}

export async function loadMobileCatalogSource(): Promise<CatalogSourceConfig> {
  try {
    const file = new File(Paths.document, SOURCE_CONFIG_FILE);
    if (!file.exists) return DEFAULT_CATALOG_SOURCE;
    const raw = await file.text();
    const parsed = JSON.parse(raw) as Partial<CatalogSourceConfig>;
    if (
      parsed.sourceId === 'github_direct' ||
      parsed.sourceId === 'mirror_ghfast' ||
      parsed.sourceId === 'mirror_ghproxy' ||
      parsed.sourceId === 'custom'
    ) {
      return {
        sourceId: parsed.sourceId,
        customBaseUrl: typeof parsed.customBaseUrl === 'string' ? parsed.customBaseUrl : '',
      };
    }
  } catch {
    // ignore corrupt config
  }
  return DEFAULT_CATALOG_SOURCE;
}

export async function saveMobileCatalogSource(config: CatalogSourceConfig): Promise<void> {
  const file = new File(Paths.document, SOURCE_CONFIG_FILE);
  file.write(JSON.stringify(config));
}

export async function fetchRemoteCatalog(source: CatalogSourceConfig): Promise<ResourceCatalogV1> {
  const url = resolveCatalogAssetUrl(source, 'catalog.json');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(url, { method: 'GET', signal: controller.signal });
    if (!res.ok) {
      throw new Error(`获取词书目录失败（状态码 ${res.status}），可切换镜像线路重试`);
    }
    const json: unknown = await res.json();
    return parseResourceCatalog(json);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('获取词书目录超时，可切换镜像线路重试');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function downloadDictionaryPack(
  source: CatalogSourceConfig,
  pack: CatalogDictionaryPack,
  onProgress?: (progress: CatalogDownloadProgress) => void,
): Promise<{ wordCount: number; fileSizeBytes: number; sha256Verified: boolean }> {
  const url = resolveCatalogAssetUrl(source, pack.fileName);
  const destFile = new File(Paths.document, 'words.db');
  const partFile = new File(Paths.document, 'words.db.download.part');

  if (partFile.exists) {
    try {
      partFile.delete();
    } catch {
      // ignore stale temp
    }
  }

  activeDownloadCanceled = false;
  onProgress?.({
    id: pack.id,
    kind: 'words_db',
    label: '离线词典',
    bytesWritten: 0,
    totalBytes: pack.sizeBytes,
    percent: 0,
    phase: 'downloading',
  });

  const task = File.createDownloadTask(url, partFile, {
    onProgress: ({ bytesWritten, totalBytes }) => {
      const denom = totalBytes > 0 ? totalBytes : pack.sizeBytes;
      const percent = Math.min(95, Math.round((bytesWritten / Math.max(1, denom)) * 95));
      onProgress?.({
        id: pack.id,
        kind: 'words_db',
        label: '离线词典',
        bytesWritten,
        totalBytes: denom,
        percent,
        phase: 'downloading',
      });
    },
  });
  activeDownloadTask = task;

  try {
    const downloaded = await task.downloadAsync();
    if (activeDownloadCanceled) {
      throw new Error('已取消下载');
    }
    if (!downloaded || !partFile.exists) {
      throw new Error('下载词典未完成，可切换镜像线路重试');
    }
  } catch (err) {
    if (partFile.exists) {
      try {
        partFile.delete();
      } catch {
        // ignore
      }
    }
    if (activeDownloadCanceled) {
      throw new Error('已取消下载');
    }
    throw err;
  } finally {
    if (activeDownloadTask === task) activeDownloadTask = null;
  }

  if (pack.sizeBytes > 0 && partFile.size !== pack.sizeBytes) {
    try {
      partFile.delete();
    } catch {
      // ignore
    }
    throw new Error('词典文件下载不完整，请切换镜像线路重试');
  }

  const head = readHeadBytes(partFile, 16);
  if (!hasSqliteHeaderMagic(head)) {
    try {
      partFile.delete();
    } catch {
      // ignore
    }
    throw new Error('词典文件校验未通过，请切换镜像线路重试');
  }

  let sha256Verified = false;
  if (pack.sha256 && /^[a-f0-9]{64}$/i.test(pack.sha256)) {
    onProgress?.({
      id: pack.id,
      kind: 'words_db',
      label: '校验离线词典完整性',
      bytesWritten: partFile.size,
      totalBytes: partFile.size,
      percent: 96,
      phase: 'verifying',
    });
    const actualSha = await computeFileSha256Hex(partFile);
    if (actualSha !== pack.sha256.toLowerCase()) {
      try {
        partFile.delete();
      } catch {
        // ignore
      }
      throw new Error('词典文件 SHA-256 校验未通过，请切换镜像线路重新下载');
    }
    sha256Verified = true;
  }

  await partFile.move(destFile, { overwrite: true });
  onProgress?.({
    id: pack.id,
    kind: 'words_db',
    label: '离线词典',
    bytesWritten: destFile.size,
    totalBytes: destFile.size,
    percent: 100,
    phase: 'downloading',
  });

  return { wordCount: pack.wordCount, fileSizeBytes: destFile.size, sha256Verified };
}

export async function downloadAudioPack(
  source: CatalogSourceConfig,
  pack: CatalogAudioPack,
  onProgress?: (progress: CatalogDownloadProgress) => void,
): Promise<{
  packId: string;
  entryCount: number;
  fileSizeBytes: number;
  sha256Verified: boolean;
}> {
  const url = resolveCatalogAssetUrl(source, pack.fileName);
  const packsDir = ensurePacksDirectory();
  const destFile = new File(packsDir, `${pack.packId}.mpack`);
  const partFile = new File(packsDir, `${pack.packId}.mpack.download.part`);

  if (partFile.exists) {
    try {
      partFile.delete();
    } catch {
      // ignore stale temp
    }
  }

  activeDownloadCanceled = false;
  onProgress?.({
    id: pack.packId,
    kind: 'mpack',
    label: pack.name,
    bytesWritten: 0,
    totalBytes: pack.sizeBytes,
    percent: 0,
    phase: 'downloading',
  });

  const task = File.createDownloadTask(url, partFile, {
    onProgress: ({ bytesWritten, totalBytes }) => {
      const denom = totalBytes > 0 ? totalBytes : pack.sizeBytes;
      const percent = Math.min(94, Math.round((bytesWritten / Math.max(1, denom)) * 94));
      onProgress?.({
        id: pack.packId,
        kind: 'mpack',
        label: pack.name,
        bytesWritten,
        totalBytes: denom,
        percent,
        phase: 'downloading',
      });
    },
  });
  activeDownloadTask = task;

  try {
    const downloaded = await task.downloadAsync();
    if (activeDownloadCanceled) {
      throw new Error('已取消下载');
    }
    if (!downloaded || !partFile.exists) {
      throw new Error('下载离线语音包未完成，可切换镜像线路重试');
    }
  } catch (err) {
    if (partFile.exists) {
      try {
        partFile.delete();
      } catch {
        // ignore
      }
    }
    if (activeDownloadCanceled) {
      throw new Error('已取消下载');
    }
    throw err;
  } finally {
    if (activeDownloadTask === task) activeDownloadTask = null;
  }

  if (pack.sizeBytes > 0 && partFile.size !== pack.sizeBytes) {
    try {
      partFile.delete();
    } catch {
      // ignore
    }
    throw new Error('离线语音包下载不完整，请切换镜像线路重试');
  }

  let header: ReturnType<typeof parseMpackHeader>;
  try {
    const head = readHeadBytes(partFile, MPACK_HEADER_SIZE);
    header = parseMpackHeader(head, {
      expectedPackId: pack.packId,
      totalFileBytes: partFile.size,
    });
  } catch {
    try {
      partFile.delete();
    } catch {
      // ignore
    }
    throw new Error('离线语音包校验未通过，请切换镜像线路重试');
  }

  let sha256Verified = false;
  if (pack.sha256 && /^[a-f0-9]{64}$/i.test(pack.sha256)) {
    onProgress?.({
      id: pack.packId,
      kind: 'mpack',
      label: '校验语音包完整性',
      bytesWritten: partFile.size,
      totalBytes: partFile.size,
      percent: 95,
      phase: 'verifying',
    });
    const actualSha = await computeFileSha256Hex(partFile, (done, total) => {
      const p = 95 + Math.min(4, Math.floor((done / Math.max(1, total)) * 4));
      onProgress?.({
        id: pack.packId,
        kind: 'mpack',
        label: '校验语音包完整性',
        bytesWritten: done,
        totalBytes: total,
        percent: p,
        phase: 'verifying',
      });
    });
    if (actualSha !== pack.sha256.toLowerCase()) {
      try {
        partFile.delete();
      } catch {
        // ignore
      }
      throw new Error('离线语音包 SHA-256 校验未通过，请切换镜像线路重试');
    }
    sha256Verified = true;
  }

  await partFile.move(destFile, { overwrite: true });
  onProgress?.({
    id: pack.packId,
    kind: 'mpack',
    label: pack.name,
    bytesWritten: destFile.size,
    totalBytes: destFile.size,
    percent: 100,
    phase: 'downloading',
  });

  return {
    packId: header.packId,
    entryCount: header.entryCount,
    fileSizeBytes: destFile.size,
    sha256Verified,
  };
}

export async function deleteInstalledAudioPack(packId: string): Promise<void> {
  if (!isValidMpackPackId(packId)) {
    throw new Error('无效的语音包标识');
  }
  const packsDir = ensurePacksDirectory();
  const target = new File(packsDir, `${packId}.mpack`);
  if (target.exists) {
    target.delete();
  }
}

export async function pickAndImportLocalOfflineFile(): Promise<{
  canceled: boolean;
  kind?: 'words_db' | 'mpack';
  summary?: string;
}> {
  const picked = await File.pickFileAsync({
    multipleFiles: false,
    mimeTypes: '*/*',
  });
  if (picked.canceled || !picked.result) {
    return { canceled: true };
  }

  const src = picked.result;
  const lowerName = src.name.toLowerCase();

  if (lowerName.endsWith('.mpack')) {
    const packsDir = ensurePacksDirectory();
    const partFile = new File(packsDir, `import-${Date.now()}.mpack.part`);
    await src.copy(partFile, { overwrite: true });
    try {
      const head = readHeadBytes(partFile, MPACK_HEADER_SIZE);
      const header = parseMpackHeader(head, { totalFileBytes: partFile.size });
      const dest = new File(packsDir, `${header.packId}.mpack`);
      await partFile.move(dest, { overwrite: true });
      return {
        canceled: false,
        kind: 'mpack',
        summary: `已导入离线语音包（${header.entryCount.toLocaleString()} 条）`,
      };
    } catch (err) {
      if (partFile.exists) {
        try {
          partFile.delete();
        } catch {
          // ignore
        }
      }
      throw new Error(`语音包校验未通过：${err instanceof Error ? err.message : '请确认文件完整'}`);
    }
  }

  if (lowerName.endsWith('.db') || lowerName.endsWith('.sqlite')) {
    const partFile = new File(Paths.document, 'words.db.part');
    await src.copy(partFile, { overwrite: true });
    const head = readHeadBytes(partFile, 16);
    if (!hasSqliteHeaderMagic(head)) {
      partFile.delete();
      throw new Error('所选文件不是有效的离线词典');
    }
    const dest = new File(Paths.document, 'words.db');
    await partFile.move(dest, { overwrite: true });
    return {
      canceled: false,
      kind: 'words_db',
      summary: '已导入离线词典',
    };
  }

  throw new Error('请选择 .mpack 语音包或 words.db 词典文件');
}

export async function pickLocalWallpaperImage(): Promise<string | null> {
  const picked = await File.pickFileAsync({
    multipleFiles: false,
    mimeTypes: ['image/*'],
  });
  if (picked.canceled || !picked.result) return null;

  const wpDir = new Directory(Paths.document, 'wallpapers');
  if (!wpDir.exists) {
    wpDir.create({ intermediates: true, idempotent: true });
  }
  const ext = picked.result.extension || '.jpg';
  const dest = new File(wpDir, `custom-${Date.now()}${ext}`);
  await picked.result.copy(dest, { overwrite: true });
  return dest.uri;
}

export async function pickTextFileForImport(): Promise<{
  canceled: boolean;
  fileName?: string;
  content?: string;
}> {
  const picked = await File.pickFileAsync({
    multipleFiles: false,
    mimeTypes: ['text/*', 'application/json', '*/*'],
  });
  if (picked.canceled || !picked.result) {
    return { canceled: true };
  }
  const content = await picked.result.text();
  return {
    canceled: false,
    fileName: picked.result.name,
    content,
  };
}

/**
 * Exports a clean snapshot copy of `user.db` to a user-selected directory (or app exports dir + Share).
 */
export async function exportUserDbBackupFile(): Promise<{
  savedTo: string;
  sizeBytes: number;
  shared: boolean;
}> {
  const userDbFile = new File(Paths.document, 'SQLite', 'user.db');
  const altDbFile = new File(Paths.document, 'user.db');
  const sourceFile = userDbFile.exists ? userDbFile : altDbFile;
  if (!sourceFile.exists) {
    throw new Error('尚未找到本地学习数据库（user.db）');
  }

  const stamp = new Date().toISOString().slice(0, 10);
  const fileName = `mora-backup-${stamp}.db`;

  try {
    const dir = await Directory.pickDirectoryAsync();
    const dest = new File(dir, fileName);
    await sourceFile.copy(dest, { overwrite: true });
    return {
      savedTo: dest.uri,
      sizeBytes: sourceFile.size ?? 0,
      shared: false,
    };
  } catch {
    // Fallback to document/exports + Share sheet if user declines folder picker
    const exportDir = new Directory(Paths.document, 'exports');
    if (!exportDir.exists) {
      exportDir.create({ intermediates: true, idempotent: true });
    }
    const dest = new File(exportDir, fileName);
    await sourceFile.copy(dest, { overwrite: true });
    await Share.share({
      title: '导出 Mora 学习数据备份',
      message: `Mora 备份文件已保存至应用目录：${fileName}`,
      url: dest.contentUri || dest.uri,
    }).catch(() => undefined);
    return {
      savedTo: dest.uri,
      sizeBytes: sourceFile.size ?? 0,
      shared: true,
    };
  }
}

export async function pickAndRestoreUserDbBackup(): Promise<{
  canceled: boolean;
  restoredBytes?: number;
}> {
  const picked = await File.pickFileAsync({
    multipleFiles: false,
    mimeTypes: '*/*',
  });
  if (picked.canceled || !picked.result) {
    return { canceled: true };
  }

  const src = picked.result;
  const partFile = new File(Paths.cache, `restore-${Date.now()}.db`);
  await src.copy(partFile, { overwrite: true });
  try {
    const head = readHeadBytes(partFile, 16);
    if (!hasSqliteHeaderMagic(head)) {
      throw new Error('所选文件不是有效的 SQLite 学习备份（.db）');
    }

    const sqliteDir = new Directory(Paths.document, 'SQLite');
    if (!sqliteDir.exists) {
      sqliteDir.create({ intermediates: true, idempotent: true });
    }
    const target = new File(sqliteDir, 'user.db');
    await partFile.copy(target, { overwrite: true });
    // Clear stale WAL/SHM siblings so SQLite opens the restored snapshot cleanly
    for (const ext of ['-wal', '-shm']) {
      const sibling = new File(sqliteDir, `user.db${ext}`);
      if (sibling.exists) {
        try {
          sibling.delete();
        } catch {
          // ignore
        }
      }
    }
    return { canceled: false, restoredBytes: target.size ?? 0 };
  } finally {
    if (partFile.exists) {
      try {
        partFile.delete();
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Saves print-ready A4 HTML word list and opens Android share sheet / folder picker
 * so users can print to PDF in any browser without needing a native `expo-print` rebuild.
 */
export async function exportWordListHtmlFile(
  fileNameBase: string,
  htmlContent: string,
): Promise<{ savedTo: string; shared: boolean }> {
  const safeName =
    fileNameBase.replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g, '_').slice(0, 48) || 'mora-wordlist';
  const stamp = new Date().toISOString().slice(0, 10);
  const fileName = `${safeName}-${stamp}.html`;

  const exportDir = new Directory(Paths.document, 'exports');
  if (!exportDir.exists) {
    exportDir.create({ intermediates: true, idempotent: true });
  }
  const localFile = new File(exportDir, fileName);
  localFile.write(htmlContent);

  try {
    const dir = await Directory.pickDirectoryAsync();
    const dest = new File(dir, fileName);
    await localFile.copy(dest, { overwrite: true });
    return { savedTo: dest.uri, shared: false };
  } catch {
    await Share.share({
      title: `导出词单 ${fileName}`,
      message: `用手机浏览器打开此 HTML 文件即可选择「打印 → 存为 PDF」\n${localFile.contentUri || localFile.uri}`,
      url: localFile.contentUri || localFile.uri,
    }).catch(() => undefined);
    return { savedTo: localFile.uri, shared: true };
  }
}

export async function saveByodDictPack(rawJson: string): Promise<MoraDictPackV1> {
  const pack = parseMoraDictJson(rawJson);
  const dir = ensureDictsDirectory();
  const dest = new File(dir, `${pack.id}.mora-dict.json`);
  dest.write(JSON.stringify(pack));
  return pack;
}

export async function loadAllByodDictPacks(): Promise<MoraDictPackV1[]> {
  const dir = ensureDictsDirectory();
  const packs: MoraDictPackV1[] = [];
  if (!dir.exists) return packs;
  try {
    for (const entry of dir.list()) {
      if (entry instanceof Directory) continue;
      if (!entry.name.toLowerCase().endsWith('.mora-dict.json')) continue;
      try {
        const text = await entry.text();
        packs.push(parseMoraDictJson(text));
      } catch {
        // skip corrupted local pack
      }
    }
  } catch {
    return packs;
  }
  return packs;
}

export function deleteByodDictPack(id: string): void {
  const safeId = id.replace(/[^a-z0-9_-]/gi, '');
  if (!safeId) return;
  const dir = ensureDictsDirectory();
  const target = new File(dir, `${safeId}.mora-dict.json`);
  if (target.exists) {
    target.delete();
  }
}
