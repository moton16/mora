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

// ---------------------------------------------------------------------------
// Data directory, maintenance, native dialogs, MCP and local dictionaries (#23)
// ---------------------------------------------------------------------------

export type TauriDataDirSource = 'env' | 'config' | 'default_d' | 'auto_probe' | 'fallback';

export interface TauriDataDirInfo {
  dataDir: string;
  source: TauriDataDirSource;
  freeBytes: number | null;
  totalBytes: number | null;
  wordsDbExists: boolean;
  userDbExists: boolean;
  needsSetup: boolean;
  configPath: string;
}

export interface TauriFileFilter {
  name: string;
  extensions: string[];
}

export interface TauriCancelDownloadOutput {
  cancelled: number;
  ids: string[];
}

export interface TauriBackupOutput {
  destPath: string;
  fileSizeBytes: number;
  cardCount: number;
  reviewLogCount: number;
  createdAtMs: number;
}

export interface TauriRestoreOutput {
  backupPath: string;
  restoredFrom: string;
  cardCount: number;
  syncEventCount: number;
  dataVersion: number;
}

export interface TauriAppVersion {
  version: string;
  productName: string;
  platform: string;
  arch: string;
}

/** Raw GitHub release JSON proxied by Rust (`check_for_updates`). */
export interface TauriUpdateCheckRaw {
  current_version: string;
  tag_name: string;
  name: string | null;
  body: string;
  html_url: string;
  published_at: string | null;
  prerelease: boolean;
  assets: Array<{
    name: string;
    browser_download_url: string;
    size: number;
    content_type: string | null;
  }>;
}

export interface TauriStorageUsage {
  dataDir: string;
  wordsDbBytes: number;
  userDbBytes: number;
  userDbWalBytes: number;
  audioPacks: Array<{ packId: string; fileName: string; bytes: number }>;
  audioPacksTotalBytes: number;
  ttsCacheBytes: number;
  ttsCacheFiles: number;
  dictsTotalBytes: number;
  totalBytes: number;
  freeBytes: number | null;
  totalDiskBytes: number | null;
}

export interface TauriClearCacheOutput {
  deletedFiles: number;
  freedBytes: number;
}

export interface TauriSavedFileOutput {
  path: string;
  bytes: number;
}

export interface TauriMcpStatus {
  dataDir: string;
  wordsDbExists: boolean;
  userDbExists: boolean;
  auditLogCount: number;
  lastAuditAtMs: number | null;
  lastAuditTool: string | null;
  articleCount: number;
  hasToken: boolean;
  discoveredServer: {
    kind: 'exe' | 'node_script';
    path: string;
    nodeAvailable: boolean;
    nodePath: string | null;
  } | null;
  httpRunning: boolean;
  httpPort: number | null;
  httpUrl: string | null;
  httpPid: number | null;
  httpLastError: string | null;
}

export interface TauriMcpToken {
  token: string;
  created: boolean;
}

export type TauriLocalDictFormat = 'mora_json' | 'dsl' | 'stardict' | 'mdx';

export interface TauriLocalDictInfo {
  id: string;
  name: string;
  format: TauriLocalDictFormat;
  entryCount: number;
  fileSizeBytes: number;
  sourceFileName: string;
  importedAtMs: number;
  lookupSupported: boolean;
  licenseNote: string | null;
  dataFile: string;
}

export interface TauriLocalDictLookupHit {
  dictId: string;
  dictName: string;
  format: TauriLocalDictFormat;
  headword: string;
  definitions: Array<{ pos: string | null; text: string }>;
}

export async function tauriGetDataDirInfo(): Promise<TauriDataDirInfo> {
  return invokeTauri<TauriDataDirInfo>('get_data_dir_info');
}

export async function tauriSetDataDir(path: string): Promise<TauriDataDirInfo> {
  return invokeTauri<TauriDataDirInfo>('set_data_dir', { path });
}

export async function tauriOpenDataDir(): Promise<void> {
  await invokeTauri<void>('open_data_dir');
}

export async function tauriCancelDownload(id?: string): Promise<TauriCancelDownloadOutput> {
  return invokeTauri<TauriCancelDownloadOutput>('cancel_download', id ? { id } : {});
}

export async function tauriBackupUserDb(destPath: string): Promise<TauriBackupOutput> {
  return invokeTauri<TauriBackupOutput>('backup_user_db', { destPath });
}

export async function tauriRestoreUserDb(srcPath: string): Promise<TauriRestoreOutput> {
  return invokeTauri<TauriRestoreOutput>('restore_user_db', { srcPath });
}

export async function tauriGetAppVersion(): Promise<TauriAppVersion> {
  return invokeTauri<TauriAppVersion>('get_app_version');
}

export async function tauriCheckForUpdates(apiUrl?: string): Promise<TauriUpdateCheckRaw> {
  return invokeTauri<TauriUpdateCheckRaw>('check_for_updates', apiUrl ? { apiUrl } : {});
}

export async function tauriGetStorageUsage(): Promise<TauriStorageUsage> {
  return invokeTauri<TauriStorageUsage>('get_storage_usage');
}

export async function tauriClearTtsCache(): Promise<TauriClearCacheOutput> {
  return invokeTauri<TauriClearCacheOutput>('clear_tts_cache');
}

/** Native open-file dialog. Returns `null` when cancelled or outside Tauri. */
export async function tauriPickOpenFile(filters?: TauriFileFilter[]): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<string | null>('pick_open_file', filters ? { filters } : {});
}

/** Native save-file dialog. Returns `null` when cancelled or outside Tauri. */
export async function tauriPickSaveFile(
  defaultName?: string,
  filters?: TauriFileFilter[],
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const args: Record<string, unknown> = {};
  if (defaultName) args.defaultName = defaultName;
  if (filters) args.filters = filters;
  return invokeTauri<string | null>('pick_save_file', args);
}

/** Native folder picker. Returns `null` when cancelled or outside Tauri. */
export async function tauriPickFolder(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<string | null>('pick_folder');
}

export async function tauriSaveTextFile(
  path: string,
  content: string,
): Promise<TauriSavedFileOutput> {
  return invokeTauri<TauriSavedFileOutput>('save_text_file', { path, content });
}

export async function tauriReadTextFile(path: string): Promise<string> {
  return invokeTauri<string>('read_text_file', { path });
}

/** Opens an http(s) URL in the system browser; falls back to `window.open` in web preview. */
export async function tauriOpenExternalUrl(url: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(url, '_blank', 'noopener');
    return;
  }
  await invokeTauri<void>('open_external_url', { url });
}

export async function tauriGetMcpStatus(): Promise<TauriMcpStatus> {
  return invokeTauri<TauriMcpStatus>('get_mcp_status');
}

export async function tauriGetOrCreateMcpToken(): Promise<TauriMcpToken> {
  return invokeTauri<TauriMcpToken>('get_or_create_mcp_token');
}

export async function tauriResetMcpToken(): Promise<TauriMcpToken> {
  return invokeTauri<TauriMcpToken>('reset_mcp_token');
}

export async function tauriStartLocalMcpHttp(port?: number): Promise<TauriMcpStatus> {
  return invokeTauri<TauriMcpStatus>('start_local_mcp_http', port ? { port } : {});
}

export async function tauriStopLocalMcpHttp(): Promise<TauriMcpStatus> {
  return invokeTauri<TauriMcpStatus>('stop_local_mcp_http');
}

export async function tauriExportSkillFile(
  destPath: string,
  content: string,
): Promise<TauriSavedFileOutput> {
  return invokeTauri<TauriSavedFileOutput>('export_skill_file', { destPath, content });
}

export async function tauriListLocalDicts(): Promise<TauriLocalDictInfo[]> {
  return invokeTauri<TauriLocalDictInfo[]>('list_local_dicts');
}

export async function tauriImportLocalDict(
  srcPath: string,
  metaJson?: string,
): Promise<TauriLocalDictInfo> {
  return invokeTauri<TauriLocalDictInfo>(
    'import_local_dict',
    metaJson ? { srcPath, metaJson } : { srcPath },
  );
}

export async function tauriRemoveLocalDict(id: string): Promise<{ id: string; removed: boolean }> {
  return invokeTauri<{ id: string; removed: boolean }>('remove_local_dict', { id });
}

export async function tauriLookupLocalDict(word: string): Promise<TauriLocalDictLookupHit[]> {
  if (!isTauriRuntime()) return [];
  return invokeTauri<TauriLocalDictLookupHit[]>('lookup_local_dict', { word });
}

/** Normalizes any thrown Tauri/JS error into a short human-readable message. */
export function describeTauriError(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string') return msg;
  }
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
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
