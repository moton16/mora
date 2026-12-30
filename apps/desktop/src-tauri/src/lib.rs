pub mod backup;
pub mod db;
pub mod dicts;
pub mod localaudio;
pub mod mcp;
pub mod paths;
pub mod platform;
pub mod secrets;
pub mod sync_lock;
pub mod tools;
pub mod watcher;
pub mod webdav;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{Map as JsonMap, Value as JsonValue};
use tauri::{AppHandle, Emitter, Manager, State, Window};

use crate::backup::{
    AppVersionOutput, BackupUserDbOutput, ClearTtsCacheOutput, RestoreUserDbOutput,
    StorageUsageOutput, UpdateCheckOutput,
};
use crate::db::{DbCommandError, DbInfoOutput, DbManager, SqlRunResultOutput, SqlStatementInput};
use crate::dicts::{LocalDictInfo, LocalDictLookupHit, RemoveLocalDictOutput};
use crate::localaudio::{handle_localaudio_request, InstalledAudioPackInfo, MpackRegistry};
use crate::mcp::{McpHttpManager, McpStatusOutput, McpTokenOutput};
use crate::paths::{
    data_dir_config_path, write_configured_data_dir, DataDirInfoOutput, DataDirSource, MoraPaths,
};
use crate::platform::{FileDialogFilter, SaveTextFileOutput};
use crate::tools::{
    AnkiExportInput, AnkiExportOutput, AnkiImportInput, AnkiImportOutput, DownloadAssetInput,
    ImportAssetOutput, ObsidianExportInput, ObsidianExportOutput,
};
use crate::watcher::{start_user_db_watcher, DbChangedPayload, DbWatcherHandle};
use crate::webdav::{WebDavRequestInput, WebDavResponseOutput};

#[derive(Default)]
struct DownloadCancelRegistry {
    active: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl DownloadCancelRegistry {
    fn register(&self, id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut guard) = self.active.lock() {
            guard.insert(id.to_string(), Arc::clone(&flag));
        }
        flag
    }

    fn unregister(&self, id: &str) {
        if let Ok(mut guard) = self.active.lock() {
            guard.remove(id);
        }
    }

    fn cancel(&self, id: Option<&str>) -> Vec<String> {
        let mut cancelled = Vec::new();
        if let Ok(guard) = self.active.lock() {
            match id.map(str::trim).filter(|s| !s.is_empty()) {
                Some(target) => {
                    if let Some(flag) = guard.get(target) {
                        flag.store(true, Ordering::Relaxed);
                        cancelled.push(target.to_string());
                    }
                }
                None => {
                    for (k, flag) in guard.iter() {
                        flag.store(true, Ordering::Relaxed);
                        cancelled.push(k.clone());
                    }
                }
            }
        }
        cancelled
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CancelDownloadOutput {
    cancelled: usize,
    ids: Vec<String>,
}

struct AppState {
    paths: RwLock<MoraPaths>,
    db: Arc<DbManager>,
    audio: Arc<MpackRegistry>,
    watcher: Mutex<Option<DbWatcherHandle>>,
    mcp_http: Arc<McpHttpManager>,
    downloads: Arc<DownloadCancelRegistry>,
}

impl AppState {
    fn current_paths(&self) -> MoraPaths {
        self.paths
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| self.db.current_paths())
    }
}

fn main_window_hwnd(window: &Window) -> isize {
    #[cfg(windows)]
    {
        window.hwnd().map(|h| h.0 as isize).unwrap_or(0)
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        0
    }
}

// ==================== Data Directory Commands ====================

#[tauri::command]
fn get_data_dir_info(state: State<'_, AppState>) -> DataDirInfoOutput {
    state.current_paths().to_info_output()
}

#[tauri::command]
fn set_data_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<DataDirInfoOutput, String> {
    let trimmed = path.trim().trim_matches('"');
    if trimmed.is_empty() {
        return Err("数据目录路径不能为空".to_string());
    }
    let target = PathBuf::from(trimmed);
    if !target.is_absolute() {
        return Err("请填写完整的绝对路径（例如 E:\\MoraData）".to_string());
    }

    let new_paths = MoraPaths::from_root_with_meta(target, DataDirSource::Config, false)?;
    let cfg_path = data_dir_config_path();
    write_configured_data_dir(&cfg_path, &new_paths.data_dir)?;

    state
        .db
        .switch_paths(new_paths.clone())
        .map_err(|e| format!("切换数据库失败：{}", e.message))?;
    state.audio.set_packs_dir(new_paths.audio_packs_dir.clone());
    if let Ok(mut guard) = state.paths.write() {
        *guard = new_paths.clone();
    }

    // Restart watcher on the new data directory
    if let Ok(mut slot) = state.watcher.lock() {
        *slot = start_user_db_watcher(app.clone(), &new_paths, Arc::clone(&state.db)).ok();
    }

    let ver = state.db.get_data_version("user").unwrap_or(0);
    let ts_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let _ = app.emit(
        "mora://db-changed",
        DbChangedPayload {
            data_version: ver,
            timestamp_ms: ts_ms,
        },
    );

    Ok(new_paths.to_info_output())
}

#[tauri::command]
fn open_data_dir(state: State<'_, AppState>) -> Result<(), String> {
    let paths = state.current_paths();
    platform::open_folder_in_explorer(&paths.data_dir)
}

// ==================== Existing Core DB / Audio / Sync Commands ====================

#[tauri::command]
fn db_info(state: State<'_, AppState>) -> DbInfoOutput {
    state.db.info()
}

#[tauri::command]
fn db_query(
    state: State<'_, AppState>,
    target: String,
    sql: String,
    params: Option<Vec<JsonValue>>,
) -> Result<Vec<JsonMap<String, JsonValue>>, DbCommandError> {
    state.db.query(&target, &sql, params.as_deref().unwrap_or(&[]))
}

#[tauri::command]
fn db_execute(
    state: State<'_, AppState>,
    target: String,
    sql: String,
    params: Option<Vec<JsonValue>>,
) -> Result<SqlRunResultOutput, DbCommandError> {
    state
        .db
        .execute(&target, &sql, params.as_deref().unwrap_or(&[]))
}

#[tauri::command]
fn db_atomic_batch(
    state: State<'_, AppState>,
    target: String,
    stmts: Vec<SqlStatementInput>,
) -> Result<Vec<SqlRunResultOutput>, DbCommandError> {
    state.db.atomic_batch(&target, &stmts)
}

#[tauri::command]
fn db_data_version(state: State<'_, AppState>, target: String) -> Result<i64, DbCommandError> {
    state.db.get_data_version(&target)
}

#[tauri::command]
fn list_audio_packs(state: State<'_, AppState>) -> Vec<InstalledAudioPackInfo> {
    state.audio.list_installed_packs()
}

#[tauri::command]
fn secret_set(key: String, value: String) -> Result<(), String> {
    secrets::set_secret(&key, &value)
}

#[tauri::command]
fn secret_has(key: String) -> Result<bool, String> {
    secrets::has_secret(&key)
}

#[tauri::command]
fn secret_delete(key: String) -> Result<(), String> {
    secrets::delete_secret(&key)
}

#[tauri::command]
fn webdav_request(input: WebDavRequestInput) -> Result<WebDavResponseOutput, String> {
    webdav::execute_webdav_request(input)
}

#[tauri::command]
fn gzip_compress(data_base64: String) -> Result<String, String> {
    webdav::gzip_compress_b64(&data_base64)
}

#[tauri::command]
fn gzip_decompress(data_base64: String) -> Result<String, String> {
    webdav::gzip_decompress_b64(&data_base64)
}

#[tauri::command]
fn sync_lock_acquire(
    state: State<'_, AppState>,
    device_id: String,
    ttl_ms: u64,
) -> Result<bool, String> {
    let lock_path = state.current_paths().sync_lock_path;
    sync_lock::acquire_sync_lock(&lock_path, &device_id, ttl_ms)
}

#[tauri::command]
fn sync_lock_release(state: State<'_, AppState>, device_id: String) -> Result<(), String> {
    let lock_path = state.current_paths().sync_lock_path;
    sync_lock::release_sync_lock(&lock_path, &device_id)
}

#[tauri::command]
fn import_offline_asset(
    state: State<'_, AppState>,
    source_path: String,
) -> Result<ImportAssetOutput, String> {
    let paths = state.current_paths();
    tools::import_offline_asset(&paths, &state.db, &state.audio, &source_path)
}

#[tauri::command]
fn export_obsidian_vault(
    state: State<'_, AppState>,
    input: ObsidianExportInput,
) -> Result<ObsidianExportOutput, String> {
    let paths = state.current_paths();
    tools::export_obsidian_vault_native(&paths, input)
}

#[tauri::command]
fn export_anki(
    state: State<'_, AppState>,
    input: AnkiExportInput,
) -> Result<AnkiExportOutput, String> {
    let paths = state.current_paths();
    tools::export_anki_native(&paths, input)
}

#[tauri::command]
fn import_anki(
    state: State<'_, AppState>,
    input: AnkiImportInput,
) -> Result<AnkiImportOutput, String> {
    let paths = state.current_paths();
    tools::import_anki_native(&paths, input)
}

#[tauri::command]
async fn fetch_catalog_json(url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || tools::fetch_catalog_json(&url))
        .await
        .map_err(|e| format!("拉取词书清单任务中断：{e}"))?
}

#[tauri::command]
async fn download_offline_asset(
    app: AppHandle,
    state: State<'_, AppState>,
    input: DownloadAssetInput,
) -> Result<ImportAssetOutput, String> {
    let paths = state.current_paths();
    let db = Arc::clone(&state.db);
    let audio = Arc::clone(&state.audio);
    let downloads = Arc::clone(&state.downloads);
    let cancel_flag = downloads.register(&input.id);
    let task_id = input.id.clone();

    let res = tauri::async_runtime::spawn_blocking(move || {
        tools::download_offline_asset_cancellable(
            &paths,
            &db,
            &audio,
            &input,
            Some(&cancel_flag),
            |progress| {
                let _ = app.emit("mora://download-progress", progress);
            },
        )
    })
    .await
    .map_err(|e| format!("下载任务中断：{e}"))?;

    downloads.unregister(&task_id);
    res
}

#[tauri::command]
fn cancel_download(state: State<'_, AppState>, id: Option<String>) -> CancelDownloadOutput {
    let ids = state.downloads.cancel(id.as_deref());
    CancelDownloadOutput {
        cancelled: ids.len(),
        ids,
    }
}

#[tauri::command]
fn delete_audio_pack(state: State<'_, AppState>, pack_id: String) -> Result<(), String> {
    let paths = state.current_paths();
    tools::delete_audio_pack(&paths, &state.audio, &pack_id)
}

// ==================== Backup / Storage / Version Commands ====================

#[tauri::command]
async fn backup_user_db(
    state: State<'_, AppState>,
    dest_path: String,
) -> Result<BackupUserDbOutput, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || backup::backup_user_db(&db, &dest_path))
        .await
        .map_err(|e| format!("备份任务中断：{e}"))?
}

#[tauri::command]
async fn restore_user_db(
    app: AppHandle,
    state: State<'_, AppState>,
    src_path: String,
) -> Result<RestoreUserDbOutput, String> {
    let db = Arc::clone(&state.db);
    let out =
        tauri::async_runtime::spawn_blocking(move || backup::restore_user_db(&db, &src_path))
            .await
            .map_err(|e| format!("还原任务中断：{e}"))??;

    let ts_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let _ = app.emit(
        "mora://db-changed",
        DbChangedPayload {
            data_version: out.data_version,
            timestamp_ms: ts_ms,
        },
    );
    Ok(out)
}

#[tauri::command]
fn get_app_version() -> AppVersionOutput {
    backup::get_app_version()
}

#[tauri::command]
async fn check_for_updates(api_url: Option<String>) -> Result<UpdateCheckOutput, String> {
    tauri::async_runtime::spawn_blocking(move || backup::check_for_updates(api_url.as_deref()))
        .await
        .map_err(|e| format!("检查更新任务中断：{e}"))?
}

#[tauri::command]
fn get_storage_usage(state: State<'_, AppState>) -> StorageUsageOutput {
    backup::get_storage_usage(&state.current_paths())
}

#[tauri::command]
fn clear_tts_cache(state: State<'_, AppState>) -> Result<ClearTtsCacheOutput, String> {
    backup::clear_tts_cache(&state.current_paths())
}

// ==================== Native Dialogs, Safe Text I/O & External URL ====================

#[tauri::command]
async fn pick_open_file(
    window: Window,
    filters: Option<Vec<FileDialogFilter>>,
) -> Result<Option<String>, String> {
    let hwnd = main_window_hwnd(&window);
    tauri::async_runtime::spawn_blocking(move || platform::pick_open_file(hwnd, filters.as_deref()))
        .await
        .map_err(|e| format!("打开文件选择器中断：{e}"))?
}

#[tauri::command]
async fn pick_save_file(
    window: Window,
    default_name: Option<String>,
    filters: Option<Vec<FileDialogFilter>>,
) -> Result<Option<String>, String> {
    let hwnd = main_window_hwnd(&window);
    tauri::async_runtime::spawn_blocking(move || {
        platform::pick_save_file(hwnd, default_name.as_deref(), filters.as_deref())
    })
    .await
    .map_err(|e| format!("打开保存选择器中断：{e}"))?
}

#[tauri::command]
async fn pick_folder(window: Window) -> Result<Option<String>, String> {
    let hwnd = main_window_hwnd(&window);
    tauri::async_runtime::spawn_blocking(move || platform::pick_folder(hwnd))
        .await
        .map_err(|e| format!("打开目录选择器中断：{e}"))?
}

#[tauri::command]
fn save_text_file(path: String, content: String) -> Result<SaveTextFileOutput, String> {
    platform::save_text_file(&path, &content)
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    platform::read_text_file(&path)
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    platform::open_external_url(&url)
}

// ==================== MCP / Agent Ecosystem Bridge Commands ====================

#[tauri::command]
fn get_mcp_status(state: State<'_, AppState>) -> McpStatusOutput {
    state.mcp_http.status(&state.current_paths())
}

#[tauri::command]
fn get_or_create_mcp_token() -> Result<McpTokenOutput, String> {
    mcp::get_or_create_mcp_token()
}

#[tauri::command]
fn reset_mcp_token() -> Result<McpTokenOutput, String> {
    mcp::reset_mcp_token()
}

#[tauri::command]
fn start_local_mcp_http(
    state: State<'_, AppState>,
    port: Option<u16>,
) -> Result<McpStatusOutput, String> {
    state.mcp_http.start(&state.current_paths(), port)
}

#[tauri::command]
fn stop_local_mcp_http(state: State<'_, AppState>) -> Result<McpStatusOutput, String> {
    state.mcp_http.stop(&state.current_paths())
}

#[tauri::command]
fn export_skill_file(dest_path: String, content: String) -> Result<SaveTextFileOutput, String> {
    platform::save_text_file(&dest_path, &content)
}

// ==================== BYOD Local Dictionary Commands ====================

#[tauri::command]
fn list_local_dicts(state: State<'_, AppState>) -> Vec<LocalDictInfo> {
    dicts::list_local_dicts(&state.current_paths())
}

#[tauri::command]
fn import_local_dict(
    state: State<'_, AppState>,
    src_path: String,
    meta_json: Option<String>,
) -> Result<LocalDictInfo, String> {
    dicts::import_local_dict(&state.current_paths(), &src_path, meta_json.as_deref())
}

#[tauri::command]
fn remove_local_dict(
    state: State<'_, AppState>,
    id: String,
) -> Result<RemoveLocalDictOutput, String> {
    dicts::remove_local_dict(&state.current_paths(), &id)
}

#[tauri::command]
fn lookup_local_dict(state: State<'_, AppState>, word: String) -> Vec<LocalDictLookupHit> {
    dicts::lookup_local_dict(&state.current_paths(), &word)
}

// ==================== App Bootstrap (Panic-free) ====================

fn open_initial_db_gracefully(paths: MoraPaths) -> (MoraPaths, DbManager) {
    match DbManager::open(paths.clone()) {
        Ok(db) => (paths, db),
        Err(_) => {
            let fallback = MoraPaths::fallback_unsaved();
            match DbManager::open(fallback.clone()) {
                Ok(db) => (fallback, db),
                Err(_) => {
                    // Absolute last resort: temporary handle in OS temp dir so UI still opens
                    let last = MoraPaths::from_root_with_meta(
                        std::env::temp_dir().join("mora-emergency"),
                        DataDirSource::Fallback,
                        true,
                    )
                    .unwrap_or(fallback);
                    let db = DbManager::open(last.clone())
                        .expect("Unable to open even emergency local SQLite handle");
                    (last, db)
                }
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_paths = MoraPaths::resolve();
    let (paths, db_mgr) = open_initial_db_gracefully(initial_paths);
    let db = Arc::new(db_mgr);
    let audio = Arc::new(MpackRegistry::new(paths.audio_packs_dir.clone()));

    let audio_proto = Arc::clone(&audio);
    let paths_setup = paths.clone();
    let db_setup = Arc::clone(&db);

    tauri::Builder::default()
        .manage(AppState {
            paths: RwLock::new(paths),
            db,
            audio,
            watcher: Mutex::new(None),
            mcp_http: Arc::new(McpHttpManager::new()),
            downloads: Arc::new(DownloadCancelRegistry::default()),
        })
        .register_uri_scheme_protocol("localaudio", move |_ctx, request| {
            handle_localaudio_request(&audio_proto, request)
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            if let Ok(watcher_handle) = start_user_db_watcher(handle, &paths_setup, db_setup) {
                let state = app.state::<AppState>();
                if let Ok(mut slot) = state.watcher.lock() {
                    *slot = Some(watcher_handle);
                };
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Data dir management
            get_data_dir_info,
            set_data_dir,
            open_data_dir,
            // Existing core DB / audio / sync / tools
            db_info,
            db_query,
            db_execute,
            db_atomic_batch,
            db_data_version,
            list_audio_packs,
            secret_set,
            secret_has,
            secret_delete,
            webdav_request,
            gzip_compress,
            gzip_decompress,
            sync_lock_acquire,
            sync_lock_release,
            import_offline_asset,
            fetch_catalog_json,
            download_offline_asset,
            cancel_download,
            delete_audio_pack,
            export_obsidian_vault,
            export_anki,
            import_anki,
            // Backup / storage / version / update check
            backup_user_db,
            restore_user_db,
            get_app_version,
            check_for_updates,
            get_storage_usage,
            clear_tts_cache,
            // Native dialogs / safe text I/O / external URL
            pick_open_file,
            pick_save_file,
            pick_folder,
            save_text_file,
            read_text_file,
            open_external_url,
            // MCP / Agent ecosystem bridge
            get_mcp_status,
            get_or_create_mcp_token,
            reset_mcp_token,
            start_local_mcp_http,
            stop_local_mcp_http,
            export_skill_file,
            // BYOD local dicts
            list_local_dicts,
            import_local_dict,
            remove_local_dict,
            lookup_local_dict,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Mora desktop application");
}
