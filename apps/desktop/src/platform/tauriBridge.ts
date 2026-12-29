import type { SqlParam } from '@mora/core/db';

export interface TauriDbInfo {
  dataDir: string;
  userDbPath: string;
  wordsDbPath: string;
  wordsAvailable: boolean;
  audioPacksDir: string;
}

export interface TauriAudioPackInfo {
  packId: string;
  entryCount: number;
  fileSizeBytes: number;
}

export interface TauriSqlRunResult {
  changes: number;
  lastInsertRowId: number;
}

export interface TauriDbChangedEvent {
  dataVersion: number;
  timestampMs: number;
}

export interface TauriWebDavRequestInput {
  baseUrl: string;
  path: string;
  method: 'OPTIONS' | 'PROPFIND' | 'MKCOL' | 'HEAD' | 'GET' | 'PUT' | 'DELETE';
  username: string;
  passwordOverride?: string;
  useStoredPassword?: boolean;
  headers?: Record<string, string>;
  bodyText?: string;
  bodyBase64?: string;
  timeoutMs?: number;
}

export interface TauriWebDavResponse {
  status: number;
  headers: Record<string, string>;
  bodyBase64: string;
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in (window as unknown as Record<string, unknown>)
  );
}

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array();
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function encodeSqlParam(param: SqlParam): unknown {
  if (param === null) return null;
  if (typeof param === 'bigint') return Number(param);
  if (param instanceof Uint8Array) {
    return { __mora_blob_b64__: bytesToBase64(param) };
  }
  return param;
}

export function decodeRowBlobs<T>(row: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (
      v !== null &&
      typeof v === 'object' &&
      '__mora_blob_b64__' in v &&
      typeof (v as { __mora_blob_b64__: unknown }).__mora_blob_b64__ === 'string'
    ) {
      out[k] = base64ToBytes((v as { __mora_blob_b64__: string }).__mora_blob_b64__);
    } else {
      out[k] = v;
    }
  }
  return out as T;
}

export async function tauriDbInfo(): Promise<TauriDbInfo> {
  return invokeTauri<TauriDbInfo>('db_info');
}

export async function tauriDbQuery(
  target: 'user' | 'words',
  sql: string,
  params?: readonly SqlParam[],
): Promise<Record<string, unknown>[]> {
  return invokeTauri<Record<string, unknown>[]>('db_query', {
    target,
    sql,
    params: params ? params.map(encodeSqlParam) : [],
  });
}

export async function tauriDbExecute(
  target: 'user' | 'words',
  sql: string,
  params?: readonly SqlParam[],
): Promise<TauriSqlRunResult> {
  return invokeTauri<TauriSqlRunResult>('db_execute', {
    target,
    sql,
    params: params ? params.map(encodeSqlParam) : [],
  });
}

export async function tauriDbAtomicBatch(
  target: 'user' | 'words',
  stmts: ReadonlyArray<{ sql: string; params?: readonly SqlParam[] }>,
): Promise<TauriSqlRunResult[]> {
  return invokeTauri<TauriSqlRunResult[]>('db_atomic_batch', {
    target,
    stmts: stmts.map((s) => ({
      sql: s.sql,
      params: s.params ? s.params.map(encodeSqlParam) : [],
    })),
  });
}

export async function tauriDbDataVersion(target: 'user' | 'words'): Promise<number> {
  return invokeTauri<number>('db_data_version', { target });
}

export async function tauriListAudioPacks(): Promise<TauriAudioPackInfo[]> {
  return invokeTauri<TauriAudioPackInfo[]>('list_audio_packs');
}

export async function tauriSecretSet(key: string, value: string): Promise<void> {
  await invokeTauri<void>('secret_set', { key, value });
}

export async function tauriSecretHas(key: string): Promise<boolean> {
  return invokeTauri<boolean>('secret_has', { key });
}

export async function tauriSecretDelete(key: string): Promise<void> {
  await invokeTauri<void>('secret_delete', { key });
}

export async function tauriWebDavRequest(
  input: TauriWebDavRequestInput,
): Promise<TauriWebDavResponse> {
  return invokeTauri<TauriWebDavResponse>('webdav_request', { input });
}

export async function tauriGzipCompress(raw: Uint8Array): Promise<Uint8Array> {
  const b64 = await invokeTauri<string>('gzip_compress', {
    dataBase64: bytesToBase64(raw),
  });
  return base64ToBytes(b64);
}

export async function tauriGzipDecompress(gz: Uint8Array): Promise<Uint8Array> {
  const b64 = await invokeTauri<string>('gzip_decompress', {
    dataBase64: bytesToBase64(gz),
  });
  return base64ToBytes(b64);
}

export async function tauriSyncLockAcquire(deviceId: string, ttlMs: number): Promise<boolean> {
  return invokeTauri<boolean>('sync_lock_acquire', { deviceId, ttlMs });
}

export async function tauriSyncLockRelease(deviceId: string): Promise<void> {
  await invokeTauri<void>('sync_lock_release', { deviceId });
}

export interface TauriImportAssetOutput {
  kind: 'mpack' | 'words_db';
  id: string;
  entryCount: number;
  fileSizeBytes: number;
  targetPath: string;
}

export interface TauriObsidianExportInput {
  vaultPath: string;
  vaultSub?: string;
  scope?: 'learned' | 'all-active';
  force?: boolean;
}

export interface TauriObsidianExportOutput {
  targetDir: string;
  written: number;
  skippedUnchanged: number;
  skippedDeleted: number;
  skippedMissingMarkers: number;
  articlesWritten: number;
}

export interface TauriAnkiExportInput {
  outPath: string;
  format: 'apkg' | 'csv';
  deckName?: string;
  bookId?: string;
}

export interface TauriAnkiExportOutput {
  outPath: string;
  format: string;
  exportedCards: number;
  bytes: number;
}

export interface TauriAnkiImportInput {
  filePath: string;
  bookId?: string;
  preserveProgress?: boolean;
}

export interface TauriAnkiImportOutput {
  bookId: string;
  importedCount: number;
  matchedBuiltin: number;
  createdCustom: number;
  opId: string;
}

export interface TauriDownloadAssetInput {
  kind: 'words_db' | 'mpack';
  id: string;
  url: string;
  expectedSha256?: string;
  expectedSizeBytes?: number;
}

export interface TauriDownloadProgressEvent {
  id: string;
  kind: 'words_db' | 'mpack';
  bytesWritten: number;
  totalBytes: number;
  percent: number;
}

export async function tauriImportOfflineAsset(sourcePath: string): Promise<TauriImportAssetOutput> {
  return invokeTauri<TauriImportAssetOutput>('import_offline_asset', { sourcePath });
}

export async function tauriFetchCatalogJson(url: string): Promise<string> {
  return invokeTauri<string>('fetch_catalog_json', { url });
}

export async function tauriDownloadOfflineAsset(
  input: TauriDownloadAssetInput,
): Promise<TauriImportAssetOutput> {
  return invokeTauri<TauriImportAssetOutput>('download_offline_asset', { input });
}

export async function tauriDeleteAudioPack(packId: string): Promise<void> {
  await invokeTauri<void>('delete_audio_pack', { packId });
}

export async function listenDownloadProgress(
  onProgress: (payload: TauriDownloadProgressEvent) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  const unlisten = await listen<TauriDownloadProgressEvent>('mora://download-progress', (ev) => {
    onProgress(ev.payload);
  });
  return () => {
    unlisten();
  };
}

export async function tauriExportObsidian(
  input: TauriObsidianExportInput,
): Promise<TauriObsidianExportOutput> {
  return invokeTauri<TauriObsidianExportOutput>('export_obsidian_vault', { input });
}

export async function tauriExportAnki(input: TauriAnkiExportInput): Promise<TauriAnkiExportOutput> {
  return invokeTauri<TauriAnkiExportOutput>('export_anki', { input });
}

export async function tauriImportAnki(input: TauriAnkiImportInput): Promise<TauriAnkiImportOutput> {
  return invokeTauri<TauriAnkiImportOutput>('import_anki', { input });
}

export async function listenUserDbChanged(
  onChanged: (payload: TauriDbChangedEvent) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  const unlisten = await listen<TauriDbChangedEvent>('mora://db-changed', (ev) => {
    onChanged(ev.payload);
  });
  return () => {
    unlisten();
  };
}
