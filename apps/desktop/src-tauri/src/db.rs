use std::path::Path;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{Connection, Error as SqlError, ErrorCode, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{Map as JsonMap, Number as JsonNumber, Value as JsonValue};

use crate::paths::MoraPaths;

const BUSY_RETRY_DELAYS_MS: [u64; 3] = [50, 150, 450];

#[derive(Debug, Clone, Deserialize)]
pub struct SqlStatementInput {
    pub sql: String,
    #[serde(default)]
    pub params: Vec<JsonValue>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlRunResultOutput {
    pub changes: u64,
    pub last_insert_row_id: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbInfoOutput {
    pub data_dir: String,
    pub user_db_path: String,
    pub words_db_path: String,
    pub words_available: bool,
    pub audio_packs_dir: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DbCommandError {
    pub code: String,
    pub message: String,
}

impl DbCommandError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }
}

pub struct DbManager {
    paths: Mutex<MoraPaths>,
    user_conn: Mutex<Connection>,
    words_conn: Mutex<Option<Connection>>,
}

impl DbManager {
    pub fn open(paths: MoraPaths) -> Result<Self, DbCommandError> {
        let user_conn = open_user_connection(&paths.user_db_path)?;
        let words_conn = if paths.words_db_path.exists() {
            open_words_connection(&paths.words_db_path).ok()
        } else {
            None
        };

        Ok(Self {
            paths: Mutex::new(paths),
            user_conn: Mutex::new(user_conn),
            words_conn: Mutex::new(words_conn),
        })
    }

    pub fn current_paths(&self) -> MoraPaths {
        self.paths
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| MoraPaths::fallback_unsaved())
    }

    /// Switches live connections to a new `MoraPaths` atomically (opens new handles before replacing old ones).
    pub fn switch_paths(&self, new_paths: MoraPaths) -> Result<(), DbCommandError> {
        let new_user = open_user_connection(&new_paths.user_db_path)?;
        let new_words = if new_paths.words_db_path.exists() {
            open_words_connection(&new_paths.words_db_path).ok()
        } else {
            None
        };

        let mut p_guard = self
            .paths
            .lock()
            .map_err(|e| DbCommandError::new("DB_LOCKED", format!("Mutex poisoned: {e}")))?;
        let mut u_guard = self
            .user_conn
            .lock()
            .map_err(|e| DbCommandError::new("DB_LOCKED", format!("Mutex poisoned: {e}")))?;
        let mut w_guard = self
            .words_conn
            .lock()
            .map_err(|e| DbCommandError::new("DB_LOCKED", format!("Mutex poisoned: {e}")))?;

        *p_guard = new_paths;
        *u_guard = new_user;
        *w_guard = new_words;
        Ok(())
    }

    /// Executes an exclusive closure holding the live `user.db` connection mutex.
    pub fn with_user_conn<T, F>(&self, f: F) -> Result<T, DbCommandError>
    where
        F: FnOnce(&mut Connection, &MoraPaths) -> Result<T, DbCommandError>,
    {
        let paths = self.current_paths();
        let mut guard = self
            .user_conn
            .lock()
            .map_err(|e| DbCommandError::new("DB_LOCKED", format!("Mutex poisoned: {e}")))?;
        f(&mut guard, &paths)
    }

    /// Replaces the live `user.db` file from a verified source file while holding the mutex,
    /// backing up the current DB first and rolling back if replacement/reopen fails.
    pub fn replace_user_db_with_backup(
        &self,
        src_path: &Path,
        backup_path: &Path,
    ) -> Result<i64, DbCommandError> {
        let paths = self.current_paths();
        let mut guard = self
            .user_conn
            .lock()
            .map_err(|e| DbCommandError::new("DB_LOCKED", format!("Mutex poisoned: {e}")))?;

        // Checkpoint & create consistent safety backup of current user.db
        let _ = guard.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        if backup_path.exists() {
            let _ = std::fs::remove_file(backup_path);
        }
        guard
            .execute("VACUUM INTO ?1;", rusqlite::params![backup_path.to_string_lossy().to_string()])
            .map_err(|e| DbCommandError::new("SQL_ERROR", format!("自动备份当前库失败：{e}")))?;

        // Stage copy of verified source DB next to user.db
        let staged = paths.user_db_path.with_file_name(".user.db.restore.tmp");
        let _ = std::fs::remove_file(&staged);
        std::fs::copy(src_path, &staged)
            .map_err(|e| DbCommandError::new("SQL_ERROR", format!("复制待还原数据库失败：{e}")))?;

        // Release Windows handle on user.db using a temporary in-memory handle
        let dummy = Connection::open_in_memory().map_err(map_sql_error)?;
        let _old = std::mem::replace(&mut *guard, dummy);
        drop(_old);

        let wal_path = paths.user_db_path.with_file_name("user.db-wal");
        let shm_path = paths.user_db_path.with_file_name("user.db-shm");
        let _ = std::fs::remove_file(&wal_path);
        let _ = std::fs::remove_file(&shm_path);

        let swap_res = (|| -> Result<Connection, DbCommandError> {
            if paths.user_db_path.exists() {
                std::fs::remove_file(&paths.user_db_path).map_err(|e| {
                    DbCommandError::new("SQL_ERROR", format!("移除旧 user.db 失败：{e}"))
                })?;
            }
            std::fs::rename(&staged, &paths.user_db_path).map_err(|e| {
                DbCommandError::new("SQL_ERROR", format!("替换 user.db 失败：{e}"))
            })?;
            open_user_connection(&paths.user_db_path)
        })();

        match swap_res {
            Ok(new_conn) => {
                *guard = new_conn;
                let ver: i64 = guard
                    .query_row("PRAGMA data_version;", [], |row| row.get(0))
                    .unwrap_or(1);
                Ok(ver)
            }
            Err(err) => {
                let _ = std::fs::remove_file(&staged);
                let _ = std::fs::remove_file(&wal_path);
                let _ = std::fs::remove_file(&shm_path);
                if backup_path.exists() {
                    let _ = std::fs::copy(backup_path, &paths.user_db_path);
                }
                if let Ok(restored_old) = open_user_connection(&paths.user_db_path) {
                    *guard = restored_old;
                }
                Err(err)
            }
        }
    }

    pub fn info(&self) -> DbInfoOutput {
        let paths = self.current_paths();
        let words_available = self
            .words_conn
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false);
        DbInfoOutput {
            data_dir: paths.data_dir.to_string_lossy().to_string(),
            user_db_path: paths.user_db_path.to_string_lossy().to_string(),
            words_db_path: paths.words_db_path.to_string_lossy().to_string(),
            words_available,
            audio_packs_dir: paths.audio_packs_dir.to_string_lossy().to_string(),
        }
    }

    pub fn reload_words_db(&self) -> Result<(), DbCommandError> {
        let words_db_path = self.current_paths().words_db_path;
        let mut guard = self
            .words_conn
            .lock()
            .map_err(|e| DbCommandError::new("DB_LOCKED", format!("Mutex poisoned: {e}")))?;
        *guard = None;
        if words_db_path.exists() {
            *guard = Some(open_words_connection(&words_db_path)?);
        }
        Ok(())
    }

    pub fn replace_words_db_from(&self, staged_path: &Path) -> Result<(), DbCommandError> {
        let words_db_path = self.current_paths().words_db_path;
        let mut guard = self
            .words_conn
            .lock()
            .map_err(|e| DbCommandError::new("DB_LOCKED", format!("Mutex poisoned: {e}")))?;
        // Release Windows file handle on existing words.db before atomic replace
        *guard = None;
        if words_db_path.exists() {
            std::fs::remove_file(&words_db_path).map_err(|e| {
                DbCommandError::new("SQL_ERROR", format!("Failed to remove old words.db: {e}"))
            })?;
        }
        std::fs::rename(staged_path, &words_db_path).map_err(|e| {
            DbCommandError::new("SQL_ERROR", format!("Failed to replace words.db: {e}"))
        })?;
        *guard = Some(open_words_connection(&words_db_path)?);
        Ok(())
    }

    pub fn query(
        &self,
        target: &str,
        sql: &str,
        params: &[JsonValue],
    ) -> Result<Vec<JsonMap<String, JsonValue>>, DbCommandError> {
        let sql_params = convert_params(params)?;
        match target {
            "user" => {
                let conn = self
                    .user_conn
                    .lock()
                    .map_err(|e| DbCommandError::new("DB_LOCKED", format!("Mutex poisoned: {e}")))?;
                run_query(&conn, sql, &sql_params)
            }
            "words" => {
                let words_db_path = self.current_paths().words_db_path;
                let guard = self
                    .words_conn
                    .lock()
                    .map_err(|e| DbCommandError::new("DB_LOCKED", format!("Mutex poisoned: {e}")))?;
                let conn = guard.as_ref().ok_or_else(|| {
                    DbCommandError::new(
                        "SQL_ERROR",
                        format!("words.db not found at {}", words_db_path.display()),
                    )
                })?;
                run_query(conn, sql, &sql_params)
            }
            _ => Err(DbCommandError::new(
                "SQL_ERROR",
                format!("Unknown database target: {target}"),
            )),
        }
    }

    pub fn execute(
        &self,
        target: &str,
        sql: &str,
        params: &[JsonValue],
    ) -> Result<SqlRunResultOutput, DbCommandError> {
        if target != "user" {
            return Err(DbCommandError::new(
                "READONLY_TARGET",
                "Cannot execute write statements on read-only words.db",
            ));
        }
        let sql_params = convert_params(params)?;
        let conn = self
            .user_conn
            .lock()
            .map_err(|e| DbCommandError::new("DB_LOCKED", format!("Mutex poisoned: {e}")))?;

        let mut last_err: Option<SqlError> = None;
        for attempt in 0..=BUSY_RETRY_DELAYS_MS.len() {
            match run_execute(&conn, sql, &sql_params) {
                Ok(res) => return Ok(res),
                Err(err) if is_busy_or_locked(&err) && attempt < BUSY_RETRY_DELAYS_MS.len() => {
                    last_err = Some(err);
                    sleep_jittered(BUSY_RETRY_DELAYS_MS[attempt]);
                }
                Err(err) => return Err(map_sql_error(err)),
            }
        }
        Err(map_sql_error(
            last_err.unwrap_or(SqlError::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY),
                None,
            )),
        ))
    }

    /// Executes all statements inside a single `BEGIN IMMEDIATE ... COMMIT` transaction
    /// with jittered exponential backoff (`50/150/450ms ±25%`) on `SQLITE_BUSY` / `SQLITE_LOCKED`.
    pub fn atomic_batch(
        &self,
        target: &str,
        stmts: &[SqlStatementInput],
    ) -> Result<Vec<SqlRunResultOutput>, DbCommandError> {
        if target != "user" {
            return Err(DbCommandError::new(
                "READONLY_TARGET",
                "Cannot execute atomicBatch on read-only words.db",
            ));
        }
        if stmts.is_empty() {
            return Ok(Vec::new());
        }

        let mut prepared_params = Vec::with_capacity(stmts.len());
        for s in stmts {
            prepared_params.push(convert_params(&s.params)?);
        }

        let conn = self
            .user_conn
            .lock()
            .map_err(|e| DbCommandError::new("DB_LOCKED", format!("Mutex poisoned: {e}")))?;

        for attempt in 0..=BUSY_RETRY_DELAYS_MS.len() {
            match run_atomic_batch_once(&conn, stmts, &prepared_params) {
                Ok(results) => return Ok(results),
                Err(err) if is_busy_or_locked(&err) && attempt < BUSY_RETRY_DELAYS_MS.len() => {
                    sleep_jittered(BUSY_RETRY_DELAYS_MS[attempt]);
                }
                Err(err) => return Err(map_sql_error(err)),
            }
        }

        Err(DbCommandError::new(
            "DB_LOCKED",
            "Database remained busy after 3 jittered retries",
        ))
    }

    /// Reads connection-local `PRAGMA data_version` for cross-process change detection.
    /// Returns `0` for read-only `words.db`.
    pub fn get_data_version(&self, target: &str) -> Result<i64, DbCommandError> {
        if target == "words" {
            return Ok(0);
        }
        if target != "user" {
            return Err(DbCommandError::new(
                "SQL_ERROR",
                format!("Unknown database target: {target}"),
            ));
        }
        let conn = self
            .user_conn
            .lock()
            .map_err(|e| DbCommandError::new("DB_LOCKED", format!("Mutex poisoned: {e}")))?;
        let ver: i64 = conn
            .query_row("PRAGMA data_version;", [], |row| row.get(0))
            .map_err(map_sql_error)?;
        Ok(ver)
    }
}

fn open_user_connection(path: &Path) -> Result<Connection, DbCommandError> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(map_sql_error)?;

    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;
         PRAGMA foreign_keys = ON;
         PRAGMA temp_store = MEMORY;",
    )
    .map_err(map_sql_error)?;

    Ok(conn)
}

fn open_words_connection(path: &Path) -> Result<Connection, DbCommandError> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(map_sql_error)?;

    conn.execute_batch(
        "PRAGMA busy_timeout = 5000;
         PRAGMA temp_store = MEMORY;",
    )
    .map_err(map_sql_error)?;

    Ok(conn)
}

fn convert_params(params: &[JsonValue]) -> Result<Vec<SqlValue>, DbCommandError> {
    let mut out = Vec::with_capacity(params.len());
    for p in params {
        match p {
            JsonValue::Null => out.push(SqlValue::Null),
            JsonValue::Bool(b) => out.push(SqlValue::Integer(if *b { 1 } else { 0 })),
            JsonValue::Number(n) => {
                if let Some(i) = n.as_i64() {
                    out.push(SqlValue::Integer(i));
                } else if let Some(u) = n.as_u64() {
                    if u <= i64::MAX as u64 {
                        out.push(SqlValue::Integer(u as i64));
                    } else {
                        out.push(SqlValue::Real(u as f64));
                    }
                } else if let Some(f) = n.as_f64() {
                    out.push(SqlValue::Real(f));
                } else {
                    return Err(DbCommandError::new(
                        "INVALID_PARAM_TYPE",
                        format!("Unsupported JSON number parameter: {n}"),
                    ));
                }
            }
            JsonValue::String(s) => out.push(SqlValue::Text(s.clone())),
            JsonValue::Object(map) => {
                if let Some(JsonValue::String(b64)) = map.get("__mora_blob_b64__") {
                    let bytes = BASE64.decode(b64).map_err(|e| {
                        DbCommandError::new("INVALID_PARAM_TYPE", format!("Invalid blob base64: {e}"))
                    })?;
                    out.push(SqlValue::Blob(bytes));
                } else {
                    return Err(DbCommandError::new(
                        "INVALID_PARAM_TYPE",
                        "Unsupported JSON object SQL parameter",
                    ));
                }
            }
            JsonValue::Array(_) => {
                return Err(DbCommandError::new(
                    "INVALID_PARAM_TYPE",
                    "Raw JSON arrays are not valid SQLite parameters",
                ));
            }
        }
    }
    Ok(out)
}

fn run_query(
    conn: &Connection,
    sql: &str,
    params: &[SqlValue],
) -> Result<Vec<JsonMap<String, JsonValue>>, DbCommandError> {
    let mut stmt = conn.prepare(sql).map_err(map_sql_error)?;
    let col_names: Vec<String> = stmt
        .column_names()
        .iter()
        .map(|s| (*s).to_string())
        .collect();

    let mut rows_out = Vec::new();
    let mut rows = stmt
        .query(rusqlite::params_from_iter(params.iter()))
        .map_err(map_sql_error)?;

    while let Some(row) = rows.next().map_err(map_sql_error)? {
        let mut obj = JsonMap::with_capacity(col_names.len());
        for (idx, name) in col_names.iter().enumerate() {
            let val_ref = row.get_ref(idx).map_err(map_sql_error)?;
            obj.insert(name.clone(), value_ref_to_json(val_ref));
        }
        rows_out.push(obj);
    }
    Ok(rows_out)
}

fn run_execute(
    conn: &Connection,
    sql: &str,
    params: &[SqlValue],
) -> Result<SqlRunResultOutput, SqlError> {
    let trimmed = sql.trim_start();
    if params.is_empty() && trimmed.len() >= 6 && trimmed[..6].eq_ignore_ascii_case("PRAGMA") {
        conn.execute_batch(sql)?;
        return Ok(SqlRunResultOutput {
            changes: 0,
            last_insert_row_id: 0,
        });
    }

    let mut stmt = conn.prepare(sql)?;
    match stmt.execute(rusqlite::params_from_iter(params.iter())) {
        Ok(changes) => Ok(SqlRunResultOutput {
            changes: changes as u64,
            last_insert_row_id: conn.last_insert_rowid(),
        }),
        Err(SqlError::ExecuteReturnedResults) => {
            // Drain any returned row (e.g., PRAGMA statements executed via execute())
            let mut rows = stmt.query(rusqlite::params_from_iter(params.iter()))?;
            while rows.next()?.is_some() {}
            Ok(SqlRunResultOutput {
                changes: 0,
                last_insert_row_id: conn.last_insert_rowid(),
            })
        }
        Err(e) => Err(e),
    }
}

fn run_atomic_batch_once(
    conn: &Connection,
    stmts: &[SqlStatementInput],
    prepared_params: &[Vec<SqlValue>],
) -> Result<Vec<SqlRunResultOutput>, SqlError> {
    conn.execute_batch("BEGIN IMMEDIATE;")?;
    let mut results = Vec::with_capacity(stmts.len());

    for (stmt_in, params) in stmts.iter().zip(prepared_params.iter()) {
        match run_execute(conn, &stmt_in.sql, params) {
            Ok(res) => results.push(res),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                return Err(err);
            }
        }
    }

    if let Err(err) = conn.execute_batch("COMMIT;") {
        let _ = conn.execute_batch("ROLLBACK;");
        return Err(err);
    }

    Ok(results)
}

fn value_ref_to_json(v: ValueRef<'_>) -> JsonValue {
    match v {
        ValueRef::Null => JsonValue::Null,
        ValueRef::Integer(i) => JsonValue::Number(JsonNumber::from(i)),
        ValueRef::Real(f) => JsonNumber::from_f64(f)
            .map(JsonValue::Number)
            .unwrap_or(JsonValue::Null),
        ValueRef::Text(bytes) => {
            JsonValue::String(String::from_utf8_lossy(bytes).into_owned())
        }
        ValueRef::Blob(bytes) => {
            let mut m = JsonMap::new();
            m.insert(
                "__mora_blob_b64__".to_string(),
                JsonValue::String(BASE64.encode(bytes)),
            );
            JsonValue::Object(m)
        }
    }
}

fn is_busy_or_locked(err: &SqlError) -> bool {
    matches!(
        err.sqlite_error_code(),
        Some(ErrorCode::DatabaseBusy) | Some(ErrorCode::DatabaseLocked)
    )
}

fn map_sql_error(err: SqlError) -> DbCommandError {
    if is_busy_or_locked(&err) {
        DbCommandError::new("DB_LOCKED", err.to_string())
    } else {
        DbCommandError::new("SQL_ERROR", err.to_string())
    }
}

fn sleep_jittered(base_ms: u64) {
    // Deterministic-free fast jitter in [0.75, 1.25] using system clock nanos
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    let unit = (nanos % 1001) as f64 / 1000.0;
    let multiplier = 0.75 + unit * 0.5;
    let delay = ((base_ms as f64) * multiplier).round().max(1.0) as u64;
    thread::sleep(Duration::from_millis(delay));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn make_temp_paths(tag: &str) -> MoraPaths {
        let base = std::path::PathBuf::from(r"F:\mora-cache\tmp")
            .join(format!("mora-rust-db-test-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        MoraPaths::from_root(base).expect("create temp test dir")
    }

    #[test]
    fn atomic_batch_commits_and_rolls_back_and_detects_cross_process_data_version() {
        let paths = make_temp_paths("batch");
        let manager = DbManager::open(paths.clone()).expect("open DbManager");

        let res = manager
            .atomic_batch(
                "user",
                &[
                    SqlStatementInput {
                        sql: "CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT NOT NULL);".into(),
                        params: vec![],
                    },
                    SqlStatementInput {
                        sql: "INSERT INTO t (id, val) VALUES (?, ?);".into(),
                        params: vec![JsonValue::from(1), JsonValue::from("alpha")],
                    },
                    SqlStatementInput {
                        sql: "PRAGMA user_version = 1;".into(),
                        params: vec![],
                    },
                ],
            )
            .expect("atomic batch commit");
        assert_eq!(res.len(), 3);

        // Failed batch must roll back cleanly
        let err = manager.atomic_batch(
            "user",
            &[
                SqlStatementInput {
                    sql: "INSERT INTO t (id, val) VALUES (?, ?);".into(),
                    params: vec![JsonValue::from(2), JsonValue::from("beta")],
                },
                SqlStatementInput {
                    sql: "INSERT INTO t (id, val) VALUES (?, ?);".into(),
                    params: vec![JsonValue::from(1), JsonValue::from("dup-pk")],
                },
            ],
        );
        assert!(err.is_err());

        let rows = manager
            .query("user", "SELECT id, val FROM t ORDER BY id ASC;", &[])
            .expect("query rows");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].get("val").and_then(|v| v.as_str()), Some("alpha"));

        // External connection write must bump PRAGMA data_version on manager's handle
        let v1 = manager.get_data_version("user").expect("v1");
        {
            let ext = Connection::open(&paths.user_db_path).expect("ext conn");
            ext.execute("INSERT INTO t (id, val) VALUES (3, 'external');", [])
                .expect("ext write");
        }
        let v2 = manager.get_data_version("user").expect("v2");
        assert_ne!(v1, v2, "PRAGMA data_version must increment on external commit");

        let _ = fs::remove_dir_all(&paths.data_dir);
    }
}
