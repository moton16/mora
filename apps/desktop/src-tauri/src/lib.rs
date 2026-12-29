pub mod db;
pub mod lan_share;
pub mod localaudio;
pub mod paths;
pub mod secrets;
pub mod sync_lock;
pub mod tools;
pub mod watcher;
pub mod webdav;

use std::sync::{Arc, Mutex};

use serde_json::{Map as JsonMap, Value as JsonValue};
use tauri::{Manager, State};

use crate::db::{DbCommandError, DbInfoOutput, DbManager, SqlRunResultOutput, SqlStatementInput};
use crate::lan_share::{LanShareManager, LanShareStatus};
use crate::localaudio::{handle_localaudio_request, InstalledAudioPackInfo, MpackRegistry};
use crate::paths::MoraPaths;
use crate::tools::{
    AnkiExportInput, AnkiExportOutput, AnkiImportInput, AnkiImportOutput, ImportAssetOutput,
    ObsidianExportInput, ObsidianExportOutput,
};
use crate::watcher::{start_user_db_watcher, DbWatcherHandle};
use crate::webdav::{WebDavRequestInput, WebDavResponseOutput};

struct AppState {
    paths: MoraPaths,
    db: Arc<DbManager>,
    audio: Arc<MpackRegistry>,
    lan_share: Arc<LanShareManager>,
    _watcher: Mutex<Option<DbWatcherHandle>>,
}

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
    sync_lock::acquire_sync_lock(&state.paths.sync_lock_path, &device_id, ttl_ms)
}

#[tauri::command]
fn sync_lock_release(state: State<'_, AppState>, device_id: String) -> Result<(), String> {
    sync_lock::release_sync_lock(&state.paths.sync_lock_path, &device_id)
}

#[tauri::command]
fn import_offline_asset(
    state: State<'_, AppState>,
    source_path: String,
) -> Result<ImportAssetOutput, String> {
    tools::import_offline_asset(&state.paths, &state.db, &state.audio, &source_path)
}

#[tauri::command]
fn export_obsidian_vault(
    state: State<'_, AppState>,
    input: ObsidianExportInput,
) -> Result<ObsidianExportOutput, String> {
    tools::export_obsidian_vault_native(&state.paths, input)
}

#[tauri::command]
fn export_anki(
    state: State<'_, AppState>,
    input: AnkiExportInput,
) -> Result<AnkiExportOutput, String> {
    tools::export_anki_native(&state.paths, input)
}

#[tauri::command]
fn import_anki(
    state: State<'_, AppState>,
    input: AnkiImportInput,
) -> Result<AnkiImportOutput, String> {
    tools::import_anki_native(&state.paths, input)
}

#[tauri::command]
fn lan_share_status(state: State<'_, AppState>) -> LanShareStatus {
    state.lan_share.status(&state.paths, &state.audio)
}

#[tauri::command]
fn lan_share_start(state: State<'_, AppState>) -> Result<LanShareStatus, String> {
    state.lan_share.start(&state.paths, &state.audio)
}

#[tauri::command]
fn lan_share_stop(state: State<'_, AppState>) -> Result<(), String> {
    state.lan_share.stop()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let paths = MoraPaths::resolve().expect("Failed to initialize Mora data directories");
    let db = Arc::new(DbManager::open(paths.clone()).expect("Failed to open SQLite databases"));
    let audio = Arc::new(MpackRegistry::new(paths.audio_packs_dir.clone()));
    let lan_share = Arc::new(LanShareManager::new());

    let audio_proto = Arc::clone(&audio);
    let paths_setup = paths.clone();
    let db_setup = Arc::clone(&db);

    tauri::Builder::default()
        .manage(AppState {
            paths,
            db,
            audio,
            lan_share,
            _watcher: Mutex::new(None),
        })
        .register_uri_scheme_protocol("localaudio", move |_ctx, request| {
            handle_localaudio_request(&audio_proto, request)
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            if let Ok(watcher_handle) = start_user_db_watcher(handle, &paths_setup, db_setup) {
                let state = app.state::<AppState>();
                if let Ok(mut slot) = state._watcher.lock() {
                    *slot = Some(watcher_handle);
                };
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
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
            export_obsidian_vault,
            export_anki,
            import_anki,
            lan_share_status,
            lan_share_start,
            lan_share_stop,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Mora desktop application");
}
