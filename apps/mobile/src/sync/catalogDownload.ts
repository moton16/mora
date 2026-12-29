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
import { isValidMpackPackId, MPACK_HEADER_SIZE, parseMpackHeader } from '@mora/core/mpack';
import { Directory, File, FileMode, Paths } from 'expo-file-system';

export interface CatalogDownloadProgress {
  id: string;
  kind: 'words_db' | 'mpack';
  label: string;
  bytesWritten: number;
  totalBytes: number;
  percent: number;
}

const SOURCE_CONFIG_FILE = 'catalog-source.json';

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
      throw new Error(`获取词书目录失败（状态码 ${res.status}），可切换下载线路重试`);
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
): Promise<{ wordCount: number; fileSizeBytes: number }> {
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

  onProgress?.({
    id: pack.id,
    kind: 'words_db',
    label: '离线词典',
    bytesWritten: 0,
    totalBytes: pack.sizeBytes,
    percent: 0,
  });

  const task = File.createDownloadTask(url, partFile, {
    onProgress: ({ bytesWritten, totalBytes }) => {
      const denom = totalBytes > 0 ? totalBytes : pack.sizeBytes;
      const percent = Math.min(99, Math.round((bytesWritten / Math.max(1, denom)) * 100));
      onProgress?.({
        id: pack.id,
        kind: 'words_db',
        label: '离线词典',
        bytesWritten,
        totalBytes: denom,
        percent,
      });
    },
  });

  const downloaded = await task.downloadAsync();
  if (!downloaded || !partFile.exists) {
    throw new Error('下载词典未完成，可切换镜像线路重试');
  }

  if (pack.sizeBytes > 0 && partFile.size !== pack.sizeBytes) {
    try {
      partFile.delete();
    } catch {
      // ignore
    }
    throw new Error('词典文件下载不完整，请切换下载线路重试');
  }

  const head = readHeadBytes(partFile, 16);
  if (!hasSqliteHeaderMagic(head)) {
    try {
      partFile.delete();
    } catch {
      // ignore
    }
    throw new Error('词典文件校验未通过，请切换下载线路重试');
  }

  await partFile.move(destFile, { overwrite: true });
  onProgress?.({
    id: pack.id,
    kind: 'words_db',
    label: '离线词典',
    bytesWritten: destFile.size,
    totalBytes: destFile.size,
    percent: 100,
  });

  return { wordCount: pack.wordCount, fileSizeBytes: destFile.size };
}

export async function downloadAudioPack(
  source: CatalogSourceConfig,
  pack: CatalogAudioPack,
  onProgress?: (progress: CatalogDownloadProgress) => void,
): Promise<{ packId: string; entryCount: number; fileSizeBytes: number }> {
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

  onProgress?.({
    id: pack.packId,
    kind: 'mpack',
    label: pack.name,
    bytesWritten: 0,
    totalBytes: pack.sizeBytes,
    percent: 0,
  });

  const task = File.createDownloadTask(url, partFile, {
    onProgress: ({ bytesWritten, totalBytes }) => {
      const denom = totalBytes > 0 ? totalBytes : pack.sizeBytes;
      const percent = Math.min(99, Math.round((bytesWritten / Math.max(1, denom)) * 100));
      onProgress?.({
        id: pack.packId,
        kind: 'mpack',
        label: pack.name,
        bytesWritten,
        totalBytes: denom,
        percent,
      });
    },
  });

  const downloaded = await task.downloadAsync();
  if (!downloaded || !partFile.exists) {
    throw new Error('下载离线语音包未完成，可切换镜像线路重试');
  }

  if (pack.sizeBytes > 0 && partFile.size !== pack.sizeBytes) {
    try {
      partFile.delete();
    } catch {
      // ignore
    }
    throw new Error('离线语音包下载不完整，请切换下载线路重试');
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
    throw new Error('离线语音包校验未通过，请切换下载线路重试');
  }

  await partFile.move(destFile, { overwrite: true });
  onProgress?.({
    id: pack.packId,
    kind: 'mpack',
    label: pack.name,
    bytesWritten: destFile.size,
    totalBytes: destFile.size,
    percent: 100,
  });

  return {
    packId: header.packId,
    entryCount: header.entryCount,
    fileSizeBytes: destFile.size,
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
