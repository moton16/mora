use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LockPayload {
    pid: u32,
    device_id: String,
    created_at: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn try_create_lock(path: &Path, payload: &LockPayload) -> Result<bool, String> {
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(mut f) => {
            let json = serde_json::to_string(payload)
                .map_err(|e| format!("Lock serialize error: {e}"))?;
            f.write_all(json.as_bytes())
                .map_err(|e| format!("Lock write error: {e}"))?;
            Ok(true)
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(format!("Lock create error: {e}")),
    }
}

/// Cross-process `.sync.lock` compatible with `packages/agent-bridge/src/sync/lock.ts`.
pub fn acquire_sync_lock(lock_path: &Path, device_id: &str, ttl_ms: u64) -> Result<bool, String> {
    let now = now_ms();
    let payload = LockPayload {
        pid: std::process::id(),
        device_id: device_id.to_string(),
        created_at: now,
    };

    if try_create_lock(lock_path, &payload)? {
        return Ok(true);
    }

    // Check stale lock TTL takeover
    let raw = match fs::read_to_string(lock_path) {
        Ok(s) => s,
        Err(_) => return Ok(false),
    };
    let parsed: Option<LockPayload> = serde_json::from_str(&raw).ok();
    let is_stale = match parsed {
        Some(existing) => now.saturating_sub(existing.created_at) >= ttl_ms,
        None => true,
    };

    if is_stale {
        let _ = fs::remove_file(lock_path);
        return try_create_lock(lock_path, &payload);
    }

    Ok(false)
}

pub fn release_sync_lock(lock_path: &Path, device_id: &str) -> Result<(), String> {
    let raw = match fs::read_to_string(lock_path) {
        Ok(s) => s,
        Err(_) => return Ok(()),
    };
    if let Ok(existing) = serde_json::from_str::<LockPayload>(&raw) {
        if existing.pid == std::process::id() && existing.device_id == device_id {
            let _ = fs::remove_file(lock_path);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn sync_lock_blocks_concurrent_and_takes_over_stale() {
        let dir = PathBuf::from(r"F:\mora-cache\tmp")
            .join(format!("mora-rust-lock-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let lock = dir.join(".sync.lock");

        assert!(acquire_sync_lock(&lock, "win-1111aaaa", 120_000).unwrap());
        assert!(!acquire_sync_lock(&lock, "win-2222bbbb", 120_000).unwrap());

        // Stale TTL=0 allows takeover
        assert!(acquire_sync_lock(&lock, "win-2222bbbb", 0).unwrap());
        release_sync_lock(&lock, "win-2222bbbb").unwrap();
        assert!(!lock.exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
