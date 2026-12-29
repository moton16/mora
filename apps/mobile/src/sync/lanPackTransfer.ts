import { MPACK_HEADER_SIZE, parseMpackHeader } from '@mora/core/mpack';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import {
  buildLanDownloadUrl,
  hasSqliteHeaderMagic,
  type LanManifestFile,
  type LanManifestResponse,
  normalizeLanBaseUrl,
  parseLanManifest,
  validatePairingToken,
} from './lanPackProtocol.ts';

export interface LanTransferProgress {
  currentFileName: string;
  fileIndex: number;
  totalFiles: number;
  bytesWritten: number;
  totalBytes: number;
  percent: number;
}

export interface LanTransferSummary {
  receivedWordsDb: boolean;
  receivedPacks: string[];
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

export async function fetchLanManifest(
  rawBaseUrl: string,
  rawToken: string,
): Promise<LanManifestResponse> {
  const baseUrl = normalizeLanBaseUrl(rawBaseUrl);
  const token = validatePairingToken(rawToken);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch(`${baseUrl}/manifest.json?token=${encodeURIComponent(token)}`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (res.status === 403) {
      throw new Error('配对码不正确，请核对电脑端显示的 6 位数字');
    }
    if (!res.ok) {
      throw new Error(`连接电脑失败（状态码 ${res.status}）`);
    }
    const json: unknown = await res.json();
    return parseLanManifest(json);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('连接超时，请确认手机与电脑在同一 Wi-Fi 下');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function receiveLanOfflineAssets(
  rawBaseUrl: string,
  rawToken: string,
  onProgress?: (progress: LanTransferProgress) => void,
): Promise<LanTransferSummary> {
  const manifest = await fetchLanManifest(rawBaseUrl, rawToken);
  if (manifest.files.length === 0) {
    throw new Error('电脑端当前没有可发送的词典或语音包');
  }

  const packsDir = ensurePacksDirectory();
  let receivedWordsDb = false;
  const receivedPacks: string[] = [];

  for (let i = 0; i < manifest.files.length; i++) {
    const entry = manifest.files[i] as LanManifestFile;
    const downloadUrl = buildLanDownloadUrl(rawBaseUrl, entry.urlPath, rawToken);
    const destFile =
      entry.kind === 'words_db'
        ? new File(Paths.document, 'words.db')
        : new File(packsDir, `${entry.id}.mpack`);
    const partFile =
      entry.kind === 'words_db'
        ? new File(Paths.document, 'words.db.part')
        : new File(packsDir, `${entry.id}.mpack.part`);

    if (partFile.exists) {
      try {
        partFile.delete();
      } catch {
        // ignore stale partial file
      }
    }

    const task = File.createDownloadTask(downloadUrl, partFile, {
      onProgress: ({ bytesWritten, totalBytes }) => {
        const denom = totalBytes > 0 ? totalBytes : entry.sizeBytes;
        const percent = Math.min(100, Math.round((bytesWritten / Math.max(1, denom)) * 100));
        onProgress?.({
          currentFileName: entry.name,
          fileIndex: i + 1,
          totalFiles: manifest.files.length,
          bytesWritten,
          totalBytes: denom,
          percent,
        });
      },
    });

    const downloaded = await task.downloadAsync();
    if (!downloaded || !partFile.exists) {
      throw new Error(`下载 ${entry.name} 未完成`);
    }

    // Stream-safe header verification before atomic replace
    if (entry.kind === 'words_db') {
      const head = readHeadBytes(partFile, 16);
      if (!hasSqliteHeaderMagic(head)) {
        partFile.delete();
        throw new Error('收到的 words.db 校验失败，请重新传输');
      }
      await partFile.move(destFile, { overwrite: true });
      receivedWordsDb = true;
    } else {
      const head = readHeadBytes(partFile, MPACK_HEADER_SIZE);
      let header: ReturnType<typeof parseMpackHeader>;
      try {
        header = parseMpackHeader(head, {
          expectedPackId: entry.id,
          totalFileBytes: partFile.size,
        });
      } catch (err) {
        partFile.delete();
        throw new Error(
          `语音包 ${entry.name} 校验失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
      await partFile.move(destFile, { overwrite: true });
      receivedPacks.push(header.packId);
    }
  }

  return { receivedWordsDb, receivedPacks };
}

export async function pickAndImportLocalOfflineFile(): Promise<{
  canceled: boolean;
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
        summary: `已导入语音包 ${header.packId}（${header.entryCount.toLocaleString()} 条）`,
      };
    } catch (err) {
      if (partFile.exists) {
        try {
          partFile.delete();
        } catch {
          // ignore
        }
      }
      throw err;
    }
  }

  if (lowerName.endsWith('.db') || lowerName.endsWith('.sqlite')) {
    const partFile = new File(Paths.document, 'words.db.part');
    await src.copy(partFile, { overwrite: true });
    const head = readHeadBytes(partFile, 16);
    if (!hasSqliteHeaderMagic(head)) {
      partFile.delete();
      throw new Error('所选文件不是有效的词典数据库');
    }
    const dest = new File(Paths.document, 'words.db');
    await partFile.move(dest, { overwrite: true });
    return {
      canceled: false,
      summary: '已导入离线词典 words.db',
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
