use std::fs;
use std::path::{Path, PathBuf};

/// Resolved runtime paths for Mora desktop (locked off the C: drive by default).
#[derive(Debug, Clone)]
pub struct MoraPaths {
    pub data_dir: PathBuf,
    pub user_db_path: PathBuf,
    pub words_db_path: PathBuf,
    pub audio_packs_dir: PathBuf,
    pub sync_lock_path: PathBuf,
}

impl MoraPaths {
    /// Resolves paths from `MORA_DATA_DIR` env var, defaulting strictly to `D:\MoraData`
    /// so large dictionaries and audio packs never land on the C: drive.
    pub fn resolve() -> Result<Self, String> {
        let root = std::env::var("MORA_DATA_DIR")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"D:\MoraData"));
        Self::from_root(root)
    }

    pub fn from_root(data_dir: PathBuf) -> Result<Self, String> {
        let audio_packs_dir = data_dir.join("audio").join("packs");
        let state_dir = data_dir.join("state");
        let logs_dir = data_dir.join("logs");
        let tts_cache_dir = data_dir.join("tts-cache");

        for dir in [&data_dir, &audio_packs_dir, &state_dir, &logs_dir, &tts_cache_dir] {
            fs::create_dir_all(dir)
                .map_err(|e| format!("Failed to create directory {}: {e}", dir.display()))?;
        }

        let user_db_path = data_dir.join("user.db");
        let words_db_path = data_dir.join("words.db");
        let sync_lock_path = data_dir.join(".sync.lock");

        Ok(Self {
            data_dir,
            user_db_path,
            words_db_path,
            audio_packs_dir,
            sync_lock_path,
        })
    }

    pub fn user_db_parent(&self) -> &Path {
        self.user_db_path
            .parent()
            .unwrap_or(self.data_dir.as_path())
    }
}
