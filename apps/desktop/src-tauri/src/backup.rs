use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

use crate::db::DbManager;
use crate::paths::{query_disk_space, MoraPaths};

pub const DEFAULT_UPDATE_API_URL: &str =
    "https://api.github.com/repos/moton16/mora/releases/latest";

const MAX_UPDATE_RESPONSE_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupUserDbOutput {
    pub dest_path: String,
    pub file_size_bytes: u64,
    pub card_count: i64,
    pub review_log_count: i64,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreUserDbOutput {
    pub backup_path: String,
    pub restored_from: String,
    pub card_count: i64,
    pub sync_event_count: i64,
    pub data_version: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioPackUsageItem {
    pub pack_id: String,
    pub file_name: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageUsageOutput {
    pub data_dir: String,
    pub words_db_bytes: u64,
    pub user_db_bytes: u64,
    pub user_db_wal_bytes: u64,
    pub audio_packs: Vec<AudioPackUsageItem>,
    pub audio_packs_total_bytes: u64,
    pub tts_cache_bytes: u64,
    pub tts_cache_files: u64,
    pub dicts_total_bytes: u64,
    pub total_bytes: u64,
    pub free_bytes: Option<u64>,
    pub total_disk_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearTtsCacheOutput {
    pub deleted_files: u64,
    pub freed_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppVersionOutput {
    pub version: String,
    pub product_name: String,
    pub platform: String,
    pub arch: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateReleaseAsset {
    pub name: String,
    pub browser_download_url: String,
    pub size: u64,
    pub content_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateCheckOutput {
    pub current_version: String,
    pub tag_name: String,
    pub name: Option<String>,
    pub body: String,
    pub html_url: String,
    pub published_at: Option<String>,
    pub prerelease: bool,
    pub assets: Vec<UpdateReleaseAsset>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn normalized_cmp_path(p: &Path) -> String {
    let resolved = fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = resolved.to_string_lossy().replace('/', "\\");
    if cfg!(windows) {
        s.trim_start_matches(r"\\?\").to_ascii_lowercase()
    } else {
        s
    }
}

fn paths_refer_to_same_file(a: &Path, b: &Path) -> bool {
    normalized_cmp_path(a) == normalized_cmp_path(b)
}

fn count_table_rows(conn: &Connection, table: &str) -> i64 {
    let exists: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1 LIMIT 1;",
            [table],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !exists {
        return 0;
    }
    conn.query_row(&format!("SELECT COUNT(*) FROM \"{table}\";"), [], |r| r.get(0))
        .unwrap_or(0)
}

/// Flushes WAL passively and creates a consistent standalone backup using `VACUUM INTO`.
/// Refuses to overwrite the currently open `user.db` (or its `-wal`/`-shm` sidecars).
pub fn backup_user_db(db: &DbManager, dest_path: &str) -> Result<BackupUserDbOutput, String> {
    let raw = dest_path.trim().trim_matches('"');
    if raw.is_empty() {
        return Err("请选择备份保存路径".to_string());
    }
    let dest = PathBuf::from(raw);
    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("无法创建备份目录 {}: {e}", parent.display()))?;
        }
    }

    let created_at_ms = now_ms();
    let (file_size_bytes, card_count, review_log_count) = db
        .with_user_conn(|conn, paths| {
            let wal = paths.user_db_path.with_file_name("user.db-wal");
            let shm = paths.user_db_path.with_file_name("user.db-shm");
            if paths_refer_to_same_file(&dest, &paths.user_db_path)
                || paths_refer_to_same_file(&dest, &wal)
                || paths_refer_to_same_file(&dest, &shm)
            {
                return Err(crate::db::DbCommandError::new(
                    "INVALID_PATH",
                    "备份路径不能覆盖当前正在使用的 user.db 文件",
                ));
            }

            let _ = conn.execute_batch("PRAGMA wal_checkpoint(PASSIVE);");
            let card_count = count_table_rows(conn, "fsrs_cards");
            let review_log_count = count_table_rows(conn, "review_logs");

            let file_name = dest
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("user-backup.db");
            let tmp_dest = dest.with_file_name(format!(".{file_name}.mora-bak.tmp"));
            let _ = fs::remove_file(&tmp_dest);

            let vacuum_res = conn.execute(
                "VACUUM INTO ?1;",
                params![tmp_dest.to_string_lossy().to_string()],
            );
            if let Err(err) = vacuum_res {
                let _ = fs::remove_file(&tmp_dest);
                return Err(crate::db::DbCommandError::new(
                    "SQL_ERROR",
                    format!("生成一致性备份失败：{err}"),
                ));
            }

            if dest.exists() {
                let _ = fs::remove_file(&dest);
            }
            if let Err(err) = fs::rename(&tmp_dest, &dest) {
                let _ = fs::remove_file(&tmp_dest);
                return Err(crate::db::DbCommandError::new(
                    "IO_ERROR",
                    format!("保存备份文件失败：{err}"),
                ));
            }

            let size = fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
            Ok((size, card_count, review_log_count))
        })
        .map_err(|e| e.message)?;

    Ok(BackupUserDbOutput {
        dest_path: dest.to_string_lossy().to_string(),
        file_size_bytes,
        card_count,
        review_log_count,
        created_at_ms,
    })
}

fn verify_user_db_backup(src: &Path) -> Result<(i64, i64), String> {
    let conn = Connection::open_with_flags(src, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("无法打开待还原数据库：{e}"))?;

    let integrity: String = conn
        .query_row("PRAGMA integrity_check;", [], |r| r.get(0))
        .map_err(|e| format!("完整性检查失败：{e}"))?;
    if !integrity.eq_ignore_ascii_case("ok") {
        return Err(format!("备份文件完整性校验未通过：{integrity}"));
    }

    for required in ["fsrs_cards", "sync_events"] {
        let found: bool = conn
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1 LIMIT 1;",
                [required],
                |_| Ok(true),
            )
            .unwrap_or(false);
        if !found {
            return Err(format!("备份文件缺少关键表 {required}，已拒绝还原"));
        }
    }

    let card_count = count_table_rows(&conn, "fsrs_cards");
    let sync_event_count = count_table_rows(&conn, "sync_events");
    Ok((card_count, sync_event_count))
}

/// Validates a backup file (`PRAGMA integrity_check` + `fsrs_cards` + `sync_events`),
/// saves current `user.db` to `user.db.bak-<ts>`, replaces it atomically, and reopens the handle.
pub fn restore_user_db(db: &DbManager, src_path: &str) -> Result<RestoreUserDbOutput, String> {
    let raw = src_path.trim().trim_matches('"');
    if raw.is_empty() {
        return Err("请选择要还原的备份文件".to_string());
    }
    let src = PathBuf::from(raw);
    if !src.is_file() {
        return Err(format!("找不到备份文件：{}", src.display()));
    }

    let cur_paths = db.current_paths();
    if paths_refer_to_same_file(&src, &cur_paths.user_db_path) {
        return Err("不能将当前正在打开的 user.db 还原覆盖自身".to_string());
    }

    let (card_count, sync_event_count) = verify_user_db_backup(&src)?;

    let ts = now_ms();
    let backup_path = cur_paths
        .user_db_path
        .with_file_name(format!("user.db.bak-{ts}"));

    let data_version = db
        .replace_user_db_with_backup(&src, &backup_path)
        .map_err(|e| e.message)?;

    Ok(RestoreUserDbOutput {
        backup_path: backup_path.to_string_lossy().to_string(),
        restored_from: src.to_string_lossy().to_string(),
        card_count,
        sync_event_count,
        data_version,
    })
}

fn dir_size_recursive(dir: &Path) -> (u64, u64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    let mut bytes = 0u64;
    let mut files = 0u64;
    for entry in entries.flatten() {
        let p = entry.path();
        if let Ok(meta) = entry.metadata() {
            if meta.is_dir() {
                let (b, f) = dir_size_recursive(&p);
                bytes = bytes.saturating_add(b);
                files = files.saturating_add(f);
            } else if meta.is_file() {
                bytes = bytes.saturating_add(meta.len());
                files = files.saturating_add(1);
            }
        }
    }
    (bytes, files)
}

fn file_bytes(path: &Path) -> u64 {
    fs::metadata(path)
        .ok()
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .unwrap_or(0)
}

pub fn get_storage_usage(paths: &MoraPaths) -> StorageUsageOutput {
    let words_db_bytes = file_bytes(&paths.words_db_path);
    let user_main = file_bytes(&paths.user_db_path);
    let user_wal = file_bytes(&paths.user_db_path.with_file_name("user.db-wal"));
    let user_shm = file_bytes(&paths.user_db_path.with_file_name("user.db-shm"));
    let user_db_bytes = user_main.saturating_add(user_wal).saturating_add(user_shm);

    let mut audio_packs = Vec::new();
    let mut audio_packs_total_bytes = 0u64;
    if let Ok(entries) = fs::read_dir(&paths.audio_packs_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) != Some("mpack") {
                continue;
            }
            let bytes = file_bytes(&p);
            let file_name = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_string();
            let pack_id = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_string();
            audio_packs_total_bytes = audio_packs_total_bytes.saturating_add(bytes);
            audio_packs.push(AudioPackUsageItem {
                pack_id,
                file_name,
                bytes,
            });
        }
    }
    audio_packs.sort_by(|a, b| a.pack_id.cmp(&b.pack_id));

    let (tts_cache_bytes, tts_cache_files) = dir_size_recursive(&paths.tts_cache_dir);
    let (dicts_total_bytes, _) = dir_size_recursive(&paths.dicts_dir);
    let total_bytes = words_db_bytes
        .saturating_add(user_db_bytes)
        .saturating_add(audio_packs_total_bytes)
        .saturating_add(tts_cache_bytes)
        .saturating_add(dicts_total_bytes);
    let (free_bytes, total_disk_bytes) = query_disk_space(&paths.data_dir);

    StorageUsageOutput {
        data_dir: paths.data_dir.to_string_lossy().to_string(),
        words_db_bytes,
        user_db_bytes,
        user_db_wal_bytes: user_wal,
        audio_packs,
        audio_packs_total_bytes,
        tts_cache_bytes,
        tts_cache_files,
        dicts_total_bytes,
        total_bytes,
        free_bytes,
        total_disk_bytes,
    }
}

pub fn clear_tts_cache(paths: &MoraPaths) -> Result<ClearTtsCacheOutput, String> {
    let dir = &paths.tts_cache_dir;
    if !dir.exists() {
        let _ = fs::create_dir_all(dir);
        return Ok(ClearTtsCacheOutput {
            deleted_files: 0,
            freed_bytes: 0,
        });
    }

    let (freed_bytes, deleted_files) = dir_size_recursive(dir);
    let entries = fs::read_dir(dir).map_err(|e| format!("读取语音缓存目录失败：{e}"))?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            fs::remove_dir_all(&p).map_err(|e| format!("清理缓存子目录失败：{e}"))?;
        } else {
            fs::remove_file(&p).map_err(|e| format!("清理缓存文件失败：{e}"))?;
        }
    }
    Ok(ClearTtsCacheOutput {
        deleted_files,
        freed_bytes,
    })
}

pub fn get_app_version() -> AppVersionOutput {
    AppVersionOutput {
        version: env!("CARGO_PKG_VERSION").to_string(),
        product_name: "Mora".to_string(),
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
    }
}

pub fn validate_https_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("更新接口地址不能为空".to_string());
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("更新接口地址包含非法字符".to_string());
    }
    if trimmed.len() < 8 || !trimmed[..8].eq_ignore_ascii_case("https://") {
        return Err("更新接口仅允许 https:// 地址".to_string());
    }
    Ok(trimmed.to_string())
}

/// Checks GitHub Releases (latest JSON) via `ureq` with strict `https://` enforcement.
pub fn check_for_updates(api_url: Option<&str>) -> Result<UpdateCheckOutput, String> {
    let target = validate_https_url(
        api_url
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_UPDATE_API_URL),
    )?;

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(15))
        .redirects(3)
        .build();

    let resp = agent
        .get(&target)
        .set("Accept", "application/vnd.github+json")
        .set(
            "User-Agent",
            &format!("Mora-Desktop/{}", env!("CARGO_PKG_VERSION")),
        )
        .call()
        .map_err(|e| format!("检查更新失败（网络不可达或尚无发布版本）：{e}"))?;

    let mut body_text = String::new();
    resp.into_reader()
        .take(MAX_UPDATE_RESPONSE_BYTES)
        .read_to_string(&mut body_text)
        .map_err(|e| format!("读取更新信息失败：{e}"))?;

    let json: JsonValue = serde_json::from_str(&body_text)
        .map_err(|e| format!("解析更新信息 JSON 失败：{e}"))?;

    let tag_name = json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if tag_name.is_empty() {
        return Err("远端发布信息缺少版本号 tag_name".to_string());
    }

    let html_url = json
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let assets = json
        .get("assets")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let name = item.get("name")?.as_str()?.to_string();
                    let browser_download_url = item
                        .get("browser_download_url")?
                        .as_str()?
                        .to_string();
                    let size = item.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                    let content_type = item
                        .get("content_type")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    Some(UpdateReleaseAsset {
                        name,
                        browser_download_url,
                        size,
                        content_type,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(UpdateCheckOutput {
        current_version: env!("CARGO_PKG_VERSION").to_string(),
        tag_name,
        name: json
            .get("name")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        body: json
            .get("body")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        html_url,
        published_at: json
            .get("published_at")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        prerelease: json
            .get("prerelease")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        assets,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::SqlStatementInput;

    fn seed_user_db(db: &DbManager, card_id: &str, event_id: &str) {
        db.atomic_batch(
            "user",
            &[
                SqlStatementInput {
                    sql: "CREATE TABLE IF NOT EXISTS fsrs_cards (word_id TEXT PRIMARY KEY, reps INTEGER NOT NULL DEFAULT 0);".into(),
                    params: vec![],
                },
                SqlStatementInput {
                    sql: "CREATE TABLE IF NOT EXISTS sync_events (event_id TEXT PRIMARY KEY, hlc TEXT NOT NULL);".into(),
                    params: vec![],
                },
                SqlStatementInput {
                    sql: "CREATE TABLE IF NOT EXISTS review_logs (event_id TEXT PRIMARY KEY, word_id TEXT NOT NULL);".into(),
                    params: vec![],
                },
                SqlStatementInput {
                    sql: "INSERT INTO fsrs_cards (word_id, reps) VALUES (?, 3);".into(),
                    params: vec![JsonValue::from(card_id)],
                },
                SqlStatementInput {
                    sql: "INSERT INTO sync_events (event_id, hlc) VALUES (?, '1798464050000:0001:win-desktop');".into(),
                    params: vec![JsonValue::from(event_id)],
                },
                SqlStatementInput {
                    sql: "INSERT INTO review_logs (event_id, word_id) VALUES (?, ?);".into(),
                    params: vec![JsonValue::from(event_id), JsonValue::from(card_id)],
                },
            ],
        )
        .unwrap();
    }

    #[test]
    fn backup_and_restore_roundtrip_and_guards_work() {
        let base = PathBuf::from(r"F:\mora-cache\tmp")
            .join(format!("mora-rust-backup-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let paths = MoraPaths::from_root(base.join("data")).unwrap();
        let db = DbManager::open(paths.clone()).unwrap();
        seed_user_db(&db, "b:42", "ev-1");

        // Refuses overwriting live user.db
        assert!(backup_user_db(&db, &paths.user_db_path.to_string_lossy()).is_err());

        // Backup succeeds
        let bak_dest = base.join("backups").join("snapshot.db");
        let bak_out = backup_user_db(&db, &bak_dest.to_string_lossy()).unwrap();
        assert_eq!(bak_out.card_count, 1);
        assert_eq!(bak_out.review_log_count, 1);
        assert!(bak_out.file_size_bytes > 0);
        assert!(bak_dest.is_file());

        // Mutate live DB, then restore from backup
        db.execute(
            "user",
            "INSERT INTO fsrs_cards (word_id, reps) VALUES ('b:99', 1);",
            &[],
        )
        .unwrap();
        let before = db
            .query("user", "SELECT COUNT(*) AS c FROM fsrs_cards;", &[])
            .unwrap();
        assert_eq!(before[0].get("c").and_then(|v| v.as_i64()), Some(2));

        // Reject invalid sqlite file
        let bad_file = base.join("corrupt.db");
        fs::write(&bad_file, b"not a sqlite database").unwrap();
        assert!(restore_user_db(&db, &bad_file.to_string_lossy()).is_err());

        // Reject sqlite missing required tables
        let empty_sqlite = base.join("missing-tables.db");
        {
            let c = Connection::open(&empty_sqlite).unwrap();
            c.execute_batch("CREATE TABLE other (id INT);").unwrap();
        }
        assert!(restore_user_db(&db, &empty_sqlite.to_string_lossy()).is_err());

        // Valid restore replaces DB and keeps .bak-<ts> containing b:99
        let restored = restore_user_db(&db, &bak_dest.to_string_lossy()).unwrap();
        assert_eq!(restored.card_count, 1);
        assert_eq!(restored.sync_event_count, 1);
        assert!(Path::new(&restored.backup_path).is_file());

        let after = db
            .query("user", "SELECT word_id FROM fsrs_cards;", &[])
            .unwrap();
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].get("word_id").and_then(|v| v.as_str()), Some("b:42"));

        let safety_conn = Connection::open(&restored.backup_path).unwrap();
        assert_eq!(count_table_rows(&safety_conn, "fsrs_cards"), 2);

        // Storage usage & TTS cache clear
        fs::write(paths.tts_cache_dir.join("sample.ogg"), vec![1u8; 128]).unwrap();
        let usage = get_storage_usage(&paths);
        assert_eq!(usage.tts_cache_files, 1);
        assert_eq!(usage.tts_cache_bytes, 128);
        assert!(usage.user_db_bytes > 0);
        let cleared = clear_tts_cache(&paths).unwrap();
        assert_eq!(cleared.deleted_files, 1);
        assert_eq!(cleared.freed_bytes, 128);
        assert_eq!(get_storage_usage(&paths).tts_cache_files, 0);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn update_url_strictly_requires_https() {
        assert!(validate_https_url(DEFAULT_UPDATE_API_URL).is_ok());
        assert!(validate_https_url("http://api.github.com/repos/moton16/mora/releases/latest").is_err());
        assert!(validate_https_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_https_url("https://example.com\r\nEvil: 1").is_err());
    }
}
