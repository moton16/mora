use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::db::DbManager;
use crate::paths::MoraPaths;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbChangedPayload {
    pub data_version: i64,
    pub timestamp_ms: u64,
}

/// Holds the active filesystem watcher handle so it stays alive for the app lifetime.
pub struct DbWatcherHandle {
    _watcher: RecommendedWatcher,
    stop_flag: Arc<AtomicBool>,
}

impl Drop for DbWatcherHandle {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::Relaxed);
    }
}

/// Watches `user.db`'s parent directory via `notify` and debounces `PRAGMA data_version` checks.
/// Emits `mora://db-changed` ONLY when an external process (e.g., headless `agent-bridge`) commits
/// changes to `user.db`, avoiding self-write feedback loops.
pub fn start_user_db_watcher(
    app: AppHandle,
    paths: &MoraPaths,
    db: Arc<DbManager>,
) -> Result<DbWatcherHandle, String> {
    let dirty_at: Arc<Mutex<Option<Instant>>> = Arc::new(Mutex::new(None));
    let stop_flag = Arc::new(AtomicBool::new(false));

    let dirty_cb = Arc::clone(&dirty_at);
    let mut watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
        let Ok(event) = res else {
            return;
        };
        let touches_user_db = event.paths.iter().any(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|name| {
                    let lower = name.to_ascii_lowercase();
                    lower == "user.db" || lower == "user.db-wal" || lower == "user.db-shm"
                })
                .unwrap_or(false)
        });
        if touches_user_db {
            if let Ok(mut guard) = dirty_cb.lock() {
                *guard = Some(Instant::now());
            }
        }
    })
    .map_err(|e| format!("Failed to create notify watcher: {e}"))?;

    watcher
        .watch(paths.user_db_parent(), RecursiveMode::NonRecursive)
        .map_err(|e| format!("Failed to watch {}: {e}", paths.user_db_parent().display()))?;

    let initial_version = db.get_data_version("user").unwrap_or(0);
    let stop_worker = Arc::clone(&stop_flag);
    let dirty_worker = Arc::clone(&dirty_at);

    thread::spawn(move || {
        let mut last_version = initial_version;
        let debounce = Duration::from_millis(250);

        while !stop_worker.load(Ordering::Relaxed) {
            thread::sleep(Duration::from_millis(180));
            let should_check = {
                let mut guard = match dirty_worker.lock() {
                    Ok(g) => g,
                    Err(_) => continue,
                };
                match *guard {
                    Some(ts) if ts.elapsed() >= debounce => {
                        *guard = None;
                        true
                    }
                    _ => false,
                }
            };

            if !should_check {
                continue;
            }

            if let Ok(cur_version) = db.get_data_version("user") {
                if cur_version != last_version {
                    last_version = cur_version;
                    let ts_ms = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|d| d.as_millis() as u64)
                        .unwrap_or(0);
                    let _ = app.emit(
                        "mora://db-changed",
                        DbChangedPayload {
                            data_version: cur_version,
                            timestamp_ms: ts_ms,
                        },
                    );
                }
            }
        }
    });

    Ok(DbWatcherHandle {
        _watcher: watcher,
        stop_flag,
    })
}
