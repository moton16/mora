use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const APP_CONFIG_DIR_NAME: &str = "com.mora.desktop";
pub const DATA_DIR_CONFIG_FILE: &str = "data-dir.json";
const FALLBACK_DIR_NAME: &str = "setup-pending";

/// Source describing how the active Mora data directory was chosen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DataDirSource {
    Env,
    Config,
    DefaultD,
    AutoProbe,
    Fallback,
}

impl DataDirSource {
    pub fn as_str(self) -> &'static str {
        match self {
            DataDirSource::Env => "env",
            DataDirSource::Config => "config",
            DataDirSource::DefaultD => "default_d",
            DataDirSource::AutoProbe => "auto_probe",
            DataDirSource::Fallback => "fallback",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DataDirConfigFile {
    #[serde(alias = "data_dir")]
    data_dir: String,
}

/// Resolved runtime paths for Mora desktop (never panics if `D:\` is absent).
#[derive(Debug, Clone)]
pub struct MoraPaths {
    pub data_dir: PathBuf,
    pub user_db_path: PathBuf,
    pub words_db_path: PathBuf,
    pub audio_packs_dir: PathBuf,
    pub tts_cache_dir: PathBuf,
    pub dicts_dir: PathBuf,
    pub state_dir: PathBuf,
    pub logs_dir: PathBuf,
    pub sync_lock_path: PathBuf,
    pub source: DataDirSource,
    pub needs_data_dir_setup: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDirInfoOutput {
    pub data_dir: String,
    pub source: String,
    pub free_bytes: Option<u64>,
    pub total_bytes: Option<u64>,
    pub words_db_exists: bool,
    pub user_db_exists: bool,
    pub needs_setup: bool,
    pub config_path: String,
}

/// Returns `%APPDATA%\com.mora.desktop\data-dir.json` (tiny metadata file only).
pub fn data_dir_config_path() -> PathBuf {
    if let Ok(appdata) = std::env::var("APPDATA") {
        let trimmed = appdata.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed)
                .join(APP_CONFIG_DIR_NAME)
                .join(DATA_DIR_CONFIG_FILE);
        }
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let trimmed = local.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed)
                .join(APP_CONFIG_DIR_NAME)
                .join(DATA_DIR_CONFIG_FILE);
        }
    }
    std::env::temp_dir()
        .join(APP_CONFIG_DIR_NAME)
        .join(DATA_DIR_CONFIG_FILE)
}

fn read_configured_data_dir(config_path: &Path) -> Option<PathBuf> {
    let raw = fs::read_to_string(config_path).ok()?;
    let parsed: DataDirConfigFile = serde_json::from_str(&raw).ok()?;
    let trimmed = parsed.data_dir.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(PathBuf::from(trimmed))
}

pub fn write_configured_data_dir(config_path: &Path, data_dir: &Path) -> Result<(), String> {
    if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("无法创建配置目录 {}: {e}", parent.display()))?;
    }
    let payload = DataDirConfigFile {
        data_dir: data_dir.to_string_lossy().to_string(),
    };
    let json = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("序列化数据目录配置失败：{e}"))?;
    let tmp = config_path.with_extension("json.tmp");
    fs::write(&tmp, json.as_bytes())
        .map_err(|e| format!("写入数据目录临时配置失败 {}: {e}", tmp.display()))?;
    if config_path.exists() {
        let _ = fs::remove_file(config_path);
    }
    fs::rename(&tmp, config_path)
        .map_err(|e| format!("保存数据目录配置失败 {}: {e}", config_path.display()))
}

fn fallback_handle_dir() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let trimmed = local.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed)
                .join(APP_CONFIG_DIR_NAME)
                .join(FALLBACK_DIR_NAME);
        }
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        let trimmed = appdata.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed)
                .join(APP_CONFIG_DIR_NAME)
                .join(FALLBACK_DIR_NAME);
        }
    }
    std::env::temp_dir()
        .join(APP_CONFIG_DIR_NAME)
        .join(FALLBACK_DIR_NAME)
}

fn system_drive_letter() -> Option<u8> {
    std::env::var("SystemDrive")
        .ok()
        .and_then(|s| s.trim().bytes().next())
        .map(|b| b.to_ascii_uppercase())
        .or(Some(b'C'))
}

pub fn is_on_system_drive(path: &Path) -> bool {
    let sys = match system_drive_letter() {
        Some(c) => c,
        None => return false,
    };
    let s = path.to_string_lossy();
    let bytes = s.as_bytes();
    bytes.len() >= 2 && bytes[1] == b':' && bytes[0].to_ascii_uppercase() == sys
}

/// Checks if a drive root (e.g. `D:\`) exists and is a fixed drive on Windows.
#[cfg(windows)]
fn is_fixed_drive(root: &str) -> bool {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetDriveTypeW(lpRootPathName: *const u16) -> u32;
    }

    const DRIVE_FIXED: u32 = 3;
    let wide: Vec<u16> = OsStr::new(root).encode_wide().chain(Some(0)).collect();
    // SAFETY: `wide` is a valid NUL-terminated UTF-16 string living for the call duration.
    let drive_type = unsafe { GetDriveTypeW(wide.as_ptr()) };
    drive_type == DRIVE_FIXED
}

#[cfg(not(windows))]
fn is_fixed_drive(root: &str) -> bool {
    Path::new(root).is_dir()
}

/// Returns candidate non-system fixed drives (`E:\MoraData`, `F:\MoraData`, ..., `Z:\MoraData`).
pub fn discover_non_system_fixed_drives() -> Vec<PathBuf> {
    let sys = system_drive_letter().unwrap_or(b'C');
    let mut out = Vec::new();
    for letter in b'D'..=b'Z' {
        if letter == sys {
            continue;
        }
        let root = format!("{}:\\", letter as char);
        if Path::new(&root).is_dir() && is_fixed_drive(&root) {
            out.push(PathBuf::from(format!("{root}MoraData")));
        }
    }
    out
}

/// Queries available free bytes and total bytes for the filesystem containing `path`.
#[cfg(windows)]
pub fn query_disk_space(path: &Path) -> (Option<u64>, Option<u64>) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(
            lpDirectoryName: *const u16,
            lpFreeBytesAvailableToCaller: *mut u64,
            lpTotalNumberOfBytes: *mut u64,
            lpTotalNumberOfFreeBytes: *mut u64,
        ) -> i32;
    }

    let target = if path.exists() {
        path
    } else {
        match path.parent() {
            Some(p) if p.exists() => p,
            _ => return (None, None),
        }
    };
    let wide: Vec<u16> = OsStr::new(target.as_os_str())
        .encode_wide()
        .chain(Some(0))
        .collect();
    let mut free_avail: u64 = 0;
    let mut total: u64 = 0;
    let mut total_free: u64 = 0;
    // SAFETY: valid NUL-terminated path and valid out-pointers on stack.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free_avail,
            &mut total,
            &mut total_free,
        )
    };
    if ok != 0 {
        (Some(free_avail), Some(total))
    } else {
        (None, None)
    }
}

#[cfg(not(windows))]
pub fn query_disk_space(_path: &Path) -> (Option<u64>, Option<u64>) {
    (None, None)
}

/// Pure resolution helper (easy to unit test without mutating process env or real drives).
pub fn resolve_from_inputs<F>(
    env_dir: Option<&str>,
    config_dir: Option<PathBuf>,
    default_d_candidate: Option<PathBuf>,
    probe_candidates: &[PathBuf],
    fallback_dir: PathBuf,
    mut try_init: F,
) -> MoraPaths
where
    F: FnMut(PathBuf, DataDirSource, bool) -> Result<MoraPaths, String>,
{
    if let Some(raw) = env_dir.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(paths) = try_init(PathBuf::from(raw), DataDirSource::Env, false) {
            return paths;
        }
    }

    if let Some(cfg) = config_dir {
        if !cfg.as_os_str().is_empty() {
            if let Ok(paths) = try_init(cfg, DataDirSource::Config, false) {
                return paths;
            }
        }
    }

    if let Some(d_dir) = default_d_candidate {
        if let Ok(paths) = try_init(d_dir, DataDirSource::DefaultD, false) {
            return paths;
        }
    }

    for candidate in probe_candidates {
        if let Ok(paths) = try_init(candidate.clone(), DataDirSource::AutoProbe, false) {
            return paths;
        }
    }

    if let Ok(paths) = try_init(fallback_dir.clone(), DataDirSource::Fallback, true) {
        return paths;
    }

    // Last-resort in-memory path struct (never panics even on completely locked filesystem)
    MoraPaths::build_struct(fallback_dir, DataDirSource::Fallback, true)
}

impl MoraPaths {
    /// Resolves paths gracefully without panicking:
    /// `MORA_DATA_DIR` -> `%APPDATA%\com.mora.desktop\data-dir.json` -> `D:\MoraData` (if fixed & exists)
    /// -> first writable non-system fixed drive (`E:\MoraData`..`Z:\MoraData`) -> safe fallback with `needs_data_dir_setup = true`.
    pub fn resolve() -> Self {
        let env_dir = std::env::var("MORA_DATA_DIR").ok();
        let config_path = data_dir_config_path();
        let config_dir = read_configured_data_dir(&config_path);
        let probes = discover_non_system_fixed_drives();

        let d_path = PathBuf::from(r"D:\MoraData");
        let default_d = if probes.iter().any(|p| p == &d_path) {
            Some(d_path)
        } else if Path::new(r"D:\").is_dir() && is_fixed_drive(r"D:\") {
            Some(d_path)
        } else {
            None
        };

        let other_probes: Vec<PathBuf> = probes
            .into_iter()
            .filter(|p| p != Path::new(r"D:\MoraData"))
            .collect();

        resolve_from_inputs(
            env_dir.as_deref(),
            config_dir,
            default_d,
            &other_probes,
            fallback_handle_dir(),
            Self::from_root_with_meta,
        )
    }

    pub fn from_root(data_dir: PathBuf) -> Result<Self, String> {
        Self::from_root_with_meta(data_dir, DataDirSource::Config, false)
    }

    pub fn from_root_with_meta(
        data_dir: PathBuf,
        source: DataDirSource,
        needs_data_dir_setup: bool,
    ) -> Result<Self, String> {
        let paths = Self::build_struct(data_dir, source, needs_data_dir_setup);
        for dir in [
            &paths.data_dir,
            &paths.audio_packs_dir,
            &paths.state_dir,
            &paths.logs_dir,
            &paths.tts_cache_dir,
            &paths.dicts_dir,
        ] {
            fs::create_dir_all(dir)
                .map_err(|e| format!("Failed to create directory {}: {e}", dir.display()))?;
        }
        // Quick write probe so read-only volumes fall through cleanly instead of failing later.
        let probe_file = paths.state_dir.join(".write-probe");
        fs::write(&probe_file, b"ok")
            .map_err(|e| format!("Directory is not writable {}: {e}", paths.data_dir.display()))?;
        let _ = fs::remove_file(&probe_file);
        Ok(paths)
    }

    fn build_struct(
        data_dir: PathBuf,
        source: DataDirSource,
        needs_data_dir_setup: bool,
    ) -> Self {
        let audio_packs_dir = data_dir.join("audio").join("packs");
        let state_dir = data_dir.join("state");
        let logs_dir = data_dir.join("logs");
        let tts_cache_dir = data_dir.join("tts-cache");
        let dicts_dir = data_dir.join("dicts");
        let user_db_path = data_dir.join("user.db");
        let words_db_path = data_dir.join("words.db");
        let sync_lock_path = data_dir.join(".sync.lock");

        Self {
            data_dir,
            user_db_path,
            words_db_path,
            audio_packs_dir,
            tts_cache_dir,
            dicts_dir,
            state_dir,
            logs_dir,
            sync_lock_path,
            source,
            needs_data_dir_setup,
        }
    }

    pub fn fallback_unsaved() -> Self {
        let dir = fallback_handle_dir();
        Self::from_root_with_meta(dir.clone(), DataDirSource::Fallback, true)
            .unwrap_or_else(|_| Self::build_struct(dir, DataDirSource::Fallback, true))
    }

    pub fn user_db_parent(&self) -> &Path {
        self.user_db_path
            .parent()
            .unwrap_or(self.data_dir.as_path())
    }

    pub fn to_info_output(&self) -> DataDirInfoOutput {
        let (free_bytes, total_bytes) = query_disk_space(&self.data_dir);
        DataDirInfoOutput {
            data_dir: self.data_dir.to_string_lossy().to_string(),
            source: self.source.as_str().to_string(),
            free_bytes,
            total_bytes,
            words_db_exists: self.words_db_path.is_file(),
            user_db_exists: self.user_db_path.is_file(),
            needs_setup: self.needs_data_dir_setup,
            config_path: data_dir_config_path().to_string_lossy().to_string(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_data_dir_with_graceful_fallback_order() {
        let base = PathBuf::from(r"F:\mora-cache\tmp")
            .join(format!("mora-rust-paths-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let env_p = base.join("env");
        let cfg_p = base.join("cfg");
        let d_p = base.join("default-d");
        let e_p = base.join("probe-e");
        let fb_p = base.join("fallback");

        // 1. Env wins when writable
        let r1 = resolve_from_inputs(
            Some(env_p.to_str().unwrap()),
            Some(cfg_p.clone()),
            Some(d_p.clone()),
            std::slice::from_ref(&e_p),
            fb_p.clone(),
            MoraPaths::from_root_with_meta,
        );
        assert_eq!(r1.source, DataDirSource::Env);
        assert!(!r1.needs_data_dir_setup);
        assert_eq!(r1.data_dir, env_p);

        // 2. Config wins when env missing
        let r2 = resolve_from_inputs(
            None,
            Some(cfg_p.clone()),
            Some(d_p.clone()),
            std::slice::from_ref(&e_p),
            fb_p.clone(),
            MoraPaths::from_root_with_meta,
        );
        assert_eq!(r2.source, DataDirSource::Config);
        assert_eq!(r2.data_dir, cfg_p);

        // 3. Probe wins when D: is absent
        let r3 = resolve_from_inputs(
            None,
            None,
            None,
            std::slice::from_ref(&e_p),
            fb_p.clone(),
            MoraPaths::from_root_with_meta,
        );
        assert_eq!(r3.source, DataDirSource::AutoProbe);
        assert!(!r3.needs_data_dir_setup);
        assert_eq!(r3.data_dir, e_p);

        // 4. Unwritable env/cfg/D/probe falls back gracefully with needs_data_dir_setup=true (never panics!)
        let r4 = resolve_from_inputs(
            Some("Z:\\nonexistent-invalid"),
            Some(PathBuf::from("Y:\\nonexistent-invalid")),
            Some(PathBuf::from("X:\\nonexistent-invalid")),
            &[PathBuf::from("W:\\nonexistent-invalid")],
            fb_p.clone(),
            |dir, src, needs| {
                if !needs {
                    Err(format!("mock unwritable: {}", dir.display()))
                } else {
                    MoraPaths::from_root_with_meta(dir, src, needs)
                }
            },
        );
        assert_eq!(r4.source, DataDirSource::Fallback);
        assert!(r4.needs_data_dir_setup);
        assert_eq!(r4.data_dir, fb_p);

        // 5. Config file round-trip
        let cfg_file = base.join("data-dir.json");
        write_configured_data_dir(&cfg_file, &cfg_p).unwrap();
        assert_eq!(read_configured_data_dir(&cfg_file), Some(cfg_p));

        let _ = fs::remove_dir_all(&base);
    }
}
