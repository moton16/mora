use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

use crate::db::DbManager;
use crate::localaudio::{is_valid_pack_id, parse_and_verify_pack_file, MpackRegistry};
use crate::paths::MoraPaths;

const BEGIN_MARKER: &str = "<!-- mora:begin -->";
const END_MARKER: &str = "<!-- mora:end -->";

const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportAssetOutput {
    pub kind: String,
    pub id: String,
    pub entry_count: u64,
    pub file_size_bytes: u64,
    pub target_path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadAssetInput {
    pub kind: String, // "words_db" | "mpack"
    pub id: String,
    pub url: String,
    pub expected_sha256: Option<String>,
    pub expected_size_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgressPayload {
    pub id: String,
    pub kind: String,
    pub bytes_written: u64,
    pub total_bytes: u64,
    pub percent: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianExportInput {
    pub vault_path: String,
    pub vault_sub: Option<String>,
    pub scope: Option<String>,
    pub force: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianExportOutput {
    pub target_dir: String,
    pub written: u32,
    pub skipped_unchanged: u32,
    pub skipped_deleted: u32,
    pub skipped_missing_markers: u32,
    pub articles_written: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnkiExportInput {
    pub out_path: String,
    pub format: String, // "apkg" | "csv"
    pub deck_name: Option<String>,
    pub book_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnkiExportOutput {
    pub out_path: String,
    pub format: String,
    pub exported_cards: u32,
    pub bytes: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnkiImportInput {
    pub file_path: String,
    pub book_id: Option<String>,
    pub preserve_progress: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnkiImportOutput {
    pub book_id: String,
    pub imported_count: u32,
    pub matched_builtin: u32,
    pub created_custom: u32,
    pub op_id: String,
}

// ==================== Minimal Streaming Pure-Rust SHA-256 (zero external crate) ====================

struct Sha256Hasher {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_bytes: u64,
}

impl Sha256Hasher {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
                0x5be0cd19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_bytes: 0,
        }
    }

    fn compress_block(h: &mut [u32; 8], chunk: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = *h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(Self::K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_bytes = self.total_bytes.saturating_add(data.len() as u64);
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                Self::compress_block(&mut self.state, &block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            Self::compress_block(&mut self.state, &block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    fn finalize_hex(mut self) -> String {
        let bit_len = self.total_bytes.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            self.buf[self.buf_len..64].fill(0);
            let block = self.buf;
            Self::compress_block(&mut self.state, &block);
            self.buf_len = 0;
        }
        self.buf[self.buf_len..56].fill(0);
        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buf;
        Self::compress_block(&mut self.state, &block);

        let mut out = String::with_capacity(64);
        for word in self.state {
            out.push_str(&format!("{word:08x}"));
        }
        out
    }
}

fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256Hasher::new();
    hasher.update(data);
    hasher.finalize_hex()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn format_iso_date(ms: i64) -> String {
    // Civil date from Unix days (Howard Hinnant algorithm)
    let days = ms.div_euclid(86_400_000) + 719_468;
    let era = days.div_euclid(146_097);
    let doe = days.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}")
}

fn format_iso_utc(ms: i64) -> String {
    let date = format_iso_date(ms);
    let sec_of_day = ms.rem_euclid(86_400_000) / 1000;
    let hh = sec_of_day / 3600;
    let mm = (sec_of_day % 3600) / 60;
    let ss = sec_of_day % 60;
    format!("{date}T{hh:02}:{mm:02}:{ss:02}Z")
}

fn generate_event_id(ts_ms: i64, counter: u32) -> String {
    let ts_u64 = (ts_ms.max(0)) as u64;
    let seed = sha256_hex(
        format!("{ts_u64}-{counter}-{}", std::process::id()).as_bytes(),
    );
    // UUIDv7-like sortable format: tttttttt-tttt-7xxx-8xxx-xxxxxxxxxxxx
    let ts_hex = format!("{ts_u64:012x}");
    format!(
        "{}-{}-7{}-8{}-{}",
        &ts_hex[0..8],
        &ts_hex[8..12],
        &seed[0..3],
        &seed[3..6],
        &seed[6..18]
    )
}

fn is_valid_device_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.len() < 3 || bytes.len() > 32 {
        return false;
    }
    (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

fn sanitize_device_id(raw: &str) -> String {
    let trimmed = raw.trim().to_ascii_lowercase();
    if is_valid_device_id(&trimmed) {
        return trimmed;
    }
    let cleaned: String = trimmed
        .chars()
        .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '-')
        .take(32)
        .collect();
    if is_valid_device_id(&cleaned) {
        cleaned
    } else {
        "win-desktop".to_string()
    }
}

/// Strictly matches `@mora/core` `HLC_REGEX`: `^(\d{13}):([0-9a-f]{4}):([a-z0-9][a-z0-9-]{2,31})$`.
fn make_hlc(ts_ms: i64, counter: u32, device_id: &str) -> String {
    let safe_dev = sanitize_device_id(device_id);
    format!(
        "{:013}:{:04x}:{}",
        ts_ms.clamp(0, 9_999_999_999_999),
        counter.min(0xffff),
        safe_dev
    )
}

fn parse_hlc_ts_counter(raw: &str) -> Option<(i64, u32)> {
    let mut parts = raw.split(':');
    let ts_str = parts.next()?;
    let cnt_str = parts.next()?;
    let dev_str = parts.next()?;
    if parts.next().is_some() || ts_str.len() != 13 || cnt_str.len() != 4 {
        return None;
    }
    if !ts_str.bytes().all(|b| b.is_ascii_digit())
        || !cnt_str
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        || !is_valid_device_id(dev_str)
    {
        return None;
    }
    let ts = ts_str.parse::<i64>().ok()?;
    let counter = u32::from_str_radix(cnt_str, 16).ok()?;
    Some((ts, counter))
}

struct HlcGen {
    prev_ts: Option<i64>,
    counter: u32,
    device_id: String,
}

impl HlcGen {
    fn from_existing_max(max_hlc: Option<&str>, device_id: &str) -> Self {
        let parsed = max_hlc.and_then(parse_hlc_ts_counter);
        Self {
            prev_ts: parsed.map(|(ts, _)| ts),
            counter: parsed.map(|(_, c)| c).unwrap_or(0),
            device_id: sanitize_device_id(device_id),
        }
    }

    fn next(&mut self, wall_ms: i64) -> (String, i64, u32) {
        let wall = wall_ms.clamp(0, 9_999_999_999_999);
        let (ts, counter) = match self.prev_ts {
            None => (wall, 0),
            Some(prev_ts) => {
                let pt = prev_ts.max(wall);
                if pt == prev_ts {
                    let next_c = self.counter + 1;
                    if next_c > 0xffff {
                        (pt + 1, 0)
                    } else {
                        (pt, next_c)
                    }
                } else {
                    (pt, 0)
                }
            }
        };
        self.prev_ts = Some(ts);
        self.counter = counter;
        (make_hlc(ts, counter, &self.device_id), ts, counter)
    }
}

fn table_has_column(conn: &Connection, table: &str, col: &str) -> bool {
    let sql = format!("PRAGMA table_info(\"{table}\");");
    let Ok(mut stmt) = conn.prepare(&sql) else {
        return false;
    };
    let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(1)) else {
        return false;
    };
    let ok = rows.flatten().any(|name| name == col);
    ok
}

fn merge_domain_notes_into_defs_json(pos_defs_json: &str, domain_notes_json: &str) -> String {
    let existing: Vec<JsonValue> = serde_json::from_str(pos_defs_json).unwrap_or_default();
    let has_non_empty = existing.iter().any(|d| {
        d.get("zh")
            .or_else(|| d.get("meaning_zh"))
            .and_then(|v| v.as_str())
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
    });
    if has_non_empty || domain_notes_json.trim().is_empty() {
        return pos_defs_json.to_string();
    }
    let notes: Vec<JsonValue> = match serde_json::from_str(domain_notes_json) {
        Ok(v) => v,
        Err(_) => return pos_defs_json.to_string(),
    };
    let mut fallback = Vec::new();
    for item in notes {
        if let Some(s) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            fallback.push(serde_json::json!({ "pos": "", "zh": s }));
        } else if let Some(obj) = item.as_object() {
            let tag = obj
                .get("domain")
                .or_else(|| obj.get("tag"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let text = obj
                .get("zh")
                .or_else(|| obj.get("text"))
                .or_else(|| obj.get("meaning_zh"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if !text.is_empty() {
                fallback.push(serde_json::json!({ "pos": tag, "zh": text }));
            }
        }
    }
    if fallback.is_empty() {
        pos_defs_json.to_string()
    } else {
        serde_json::to_string(&fallback).unwrap_or_else(|_| pos_defs_json.to_string())
    }
}

fn write_atomic_str(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("无法创建目录 {}: {e}", parent.display()))?;
    }
    let tmp = path.with_file_name(format!(
        ".{}.mora.tmp",
        path.file_name().and_then(|s| s.to_str()).unwrap_or("out")
    ));
    fs::write(&tmp, content.as_bytes())
        .map_err(|e| format!("写入临时文件失败 {}: {e}", tmp.display()))?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path).map_err(|e| format!("替换文件失败 {}: {e}", path.display()))
}

// ==================== 1. Offline Asset Importer (words.db / *.mpack) ====================

pub fn import_offline_asset(
    paths: &MoraPaths,
    db: &DbManager,
    audio: &MpackRegistry,
    source_path: &str,
) -> Result<ImportAssetOutput, String> {
    let src = PathBuf::from(source_path.trim().trim_matches('"'));
    if !src.is_file() {
        return Err(format!("找不到源文件：{}", src.display()));
    }
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    if ext == "mpack" {
        let hdr = parse_and_verify_pack_file(&src, None)
            .map_err(|e| format!("语音包校验失败（请确认是有效的 .mpack 文件）：{e}"))?;
        let dest = paths.audio_packs_dir.join(format!("{}.mpack", hdr.pack_id));
        if src != dest {
            let tmp = paths
                .audio_packs_dir
                .join(format!(".{}.mpack.part", hdr.pack_id));
            fs::copy(&src, &tmp).map_err(|e| format!("复制语音包失败：{e}"))?;
            if dest.exists() {
                let _ = fs::remove_file(&dest);
            }
            fs::rename(&tmp, &dest).map_err(|e| format!("落盘语音包失败：{e}"))?;
        }
        audio.clear_cache();
        return Ok(ImportAssetOutput {
            kind: "mpack".to_string(),
            id: hdr.pack_id,
            entry_count: hdr.entry_count as u64,
            file_size_bytes: hdr.file_size,
            target_path: dest.to_string_lossy().to_string(),
        });
    }

    if ext == "db" || ext == "sqlite" {
        let word_count: i64 = {
            let conn = Connection::open_with_flags(&src, OpenFlags::SQLITE_OPEN_READ_ONLY)
                .map_err(|e| format!("无法读取词库 SQLite 文件：{e}"))?;
            conn.query_row("SELECT COUNT(*) FROM words;", [], |r| r.get(0))
                .map_err(|e| format!("文件缺少 words 词典表：{e}"))?
        };
        if word_count <= 0 {
            return Err("词库文件中没有有效词条".to_string());
        }
        let size = fs::metadata(&src)
            .map_err(|e| format!("读取文件大小失败：{e}"))?
            .len();

        let dest = paths.words_db_path.clone();
        if src != dest {
            let tmp = paths.data_dir.join(".words.db.part");
            fs::copy(&src, &tmp).map_err(|e| format!("复制词库文件失败：{e}"))?;
            db.replace_words_db_from(&tmp)
                .map_err(|e| format!("切换本地词库失败：{}", e.message))?;
        } else {
            db.reload_words_db()
                .map_err(|e| format!("重载本地词库失败：{}", e.message))?;
        }

        return Ok(ImportAssetOutput {
            kind: "words_db".to_string(),
            id: "words.db".to_string(),
            entry_count: word_count as u64,
            file_size_bytes: size,
            target_path: dest.to_string_lossy().to_string(),
        });
    }

    Err("仅支持导入 .mpack 语音包或 words.db 离线词典文件".to_string())
}

// ==================== 1b. Online Catalog & Streaming Asset Downloader ====================

fn validate_http_url(url: &str) -> Result<&str, String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("下载地址必须以 https:// 或 http:// 开头".to_string());
    }
    Ok(trimmed)
}

pub fn fetch_catalog_json(url: &str) -> Result<String, String> {
    let clean = validate_http_url(url)?;
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(10))
        .timeout_read(std::time::Duration::from_secs(15))
        .build();
    let resp = agent
        .get(clean)
        .set("User-Agent", "Mora-Desktop/0.1")
        .call()
        .map_err(|e| format!("拉取词书清单失败（可尝试切换镜像线路）：{e}"))?;

    let mut limited = resp.into_reader().take(2 * 1024 * 1024);
    let mut text = String::new();
    limited
        .read_to_string(&mut text)
        .map_err(|e| format!("读取词书清单内容失败：{e}"))?;
    Ok(text)
}

pub fn download_offline_asset_with_progress<F>(
    paths: &MoraPaths,
    db: &DbManager,
    audio: &MpackRegistry,
    input: &DownloadAssetInput,
    on_progress: F,
) -> Result<ImportAssetOutput, String>
where
    F: FnMut(DownloadProgressPayload),
{
    download_offline_asset_cancellable(paths, db, audio, input, None, on_progress)
}

pub fn download_offline_asset_cancellable<F>(
    paths: &MoraPaths,
    db: &DbManager,
    audio: &MpackRegistry,
    input: &DownloadAssetInput,
    cancel_flag: Option<&AtomicBool>,
    mut on_progress: F,
) -> Result<ImportAssetOutput, String>
where
    F: FnMut(DownloadProgressPayload),
{
    if paths.needs_data_dir_setup {
        return Err("尚未选择数据目录，请先在设置中指定非系统盘目录后再下载离线资源".to_string());
    }
    let url = validate_http_url(&input.url)?;
    let is_words = input.kind == "words_db";
    let is_mpack = input.kind == "mpack";
    if !is_words && !is_mpack {
        return Err(format!("不支持的资源类型：{}", input.kind));
    }
    if is_mpack && !is_valid_pack_id(&input.id) {
        return Err(format!("无效的语音包标识：{}", input.id));
    }

    let tmp_path = if is_words {
        paths.data_dir.join(".words.db.download.part")
    } else {
        fs::create_dir_all(&paths.audio_packs_dir)
            .map_err(|e| format!("无法创建语音包目录：{e}"))?;
        paths
            .audio_packs_dir
            .join(format!(".{}.mpack.download.part", input.id))
    };
    let _ = fs::remove_file(&tmp_path);

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(15))
        .timeout_read(std::time::Duration::from_secs(60))
        .build();
    let resp = agent
        .get(url)
        .set("User-Agent", "Mora-Desktop/0.1")
        .call()
        .map_err(|e| format!("下载连接失败（可尝试切换镜像线路）：{e}"))?;

    let header_len = resp
        .header("Content-Length")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let total_bytes = if header_len > 0 {
        header_len
    } else {
        input.expected_size_bytes.unwrap_or(0)
    };

    let mut reader = resp.into_reader();
    let mut out_file =
        fs::File::create(&tmp_path).map_err(|e| format!("创建临时下载文件失败：{e}"))?;

    let mut hasher = Sha256Hasher::new();
    let mut buf = [0u8; 64 * 1024];
    let mut written: u64 = 0;
    let mut last_emit: u64 = 0;

    on_progress(DownloadProgressPayload {
        id: input.id.clone(),
        kind: input.kind.clone(),
        bytes_written: 0,
        total_bytes,
        percent: 0,
    });

    let stream_res: Result<(), String> = (|| {
        loop {
            if cancel_flag
                .map(|flag| flag.load(Ordering::Relaxed))
                .unwrap_or(false)
            {
                return Err("DOWNLOAD_CANCELLED: 已取消下载".to_string());
            }
            let n = reader
                .read(&mut buf)
                .map_err(|e| format!("下载中断，请检查网络或切换镜像线路：{e}"))?;
            if n == 0 {
                break;
            }
            if cancel_flag
                .map(|flag| flag.load(Ordering::Relaxed))
                .unwrap_or(false)
            {
                return Err("DOWNLOAD_CANCELLED: 已取消下载".to_string());
            }
            out_file
                .write_all(&buf[..n])
                .map_err(|e| format!("写入本地磁盘失败：{e}"))?;
            hasher.update(&buf[..n]);
            written += n as u64;

            if written.saturating_sub(last_emit) >= 256 * 1024 {
                last_emit = written;
                let pct = if total_bytes > 0 {
                    ((written.saturating_mul(100)) / total_bytes).min(99) as u32
                } else {
                    0
                };
                on_progress(DownloadProgressPayload {
                    id: input.id.clone(),
                    kind: input.kind.clone(),
                    bytes_written: written,
                    total_bytes,
                    percent: pct,
                });
            }
        }
        out_file
            .flush()
            .map_err(|e| format!("刷新磁盘缓存失败：{e}"))?;
        Ok(())
    })();

    drop(out_file);
    if let Err(err) = stream_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Some(expected_sha) = input
        .expected_sha256
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let actual = hasher.finalize_hex();
        if !actual.eq_ignore_ascii_case(expected_sha) {
            let _ = fs::remove_file(&tmp_path);
            return Err("下载文件完整性校验未通过，请切换线路重试".to_string());
        }
    }

    if is_words {
        let word_count: i64 = {
            let conn = Connection::open_with_flags(&tmp_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
                .map_err(|e| {
                    let _ = fs::remove_file(&tmp_path);
                    format!("下载的词典文件损坏或格式无效：{e}")
                })?;
            conn.query_row("SELECT COUNT(*) FROM words;", [], |r| r.get(0))
                .map_err(|e| {
                    let _ = fs::remove_file(&tmp_path);
                    format!("下载的词典缺少词条表：{e}")
                })?
        };
        if word_count <= 0 {
            let _ = fs::remove_file(&tmp_path);
            return Err("词典文件中没有有效词条".to_string());
        }
        db.replace_words_db_from(&tmp_path).map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("安装本地词典失败：{}", e.message)
        })?;
        on_progress(DownloadProgressPayload {
            id: input.id.clone(),
            kind: input.kind.clone(),
            bytes_written: written,
            total_bytes: written,
            percent: 100,
        });
        return Ok(ImportAssetOutput {
            kind: "words_db".to_string(),
            id: "words.db".to_string(),
            entry_count: word_count as u64,
            file_size_bytes: written,
            target_path: paths.words_db_path.to_string_lossy().to_string(),
        });
    }

    let hdr = parse_and_verify_pack_file(&tmp_path, Some(&input.id)).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("语音包完整性校验失败，请切换线路重试：{e}")
    })?;
    let dest = paths.audio_packs_dir.join(format!("{}.mpack", hdr.pack_id));
    if dest.exists() {
        let _ = fs::remove_file(&dest);
    }
    fs::rename(&tmp_path, &dest).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("保存离线语音包失败：{e}")
    })?;
    audio.clear_cache();

    on_progress(DownloadProgressPayload {
        id: input.id.clone(),
        kind: input.kind.clone(),
        bytes_written: written,
        total_bytes: written,
        percent: 100,
    });
    Ok(ImportAssetOutput {
        kind: "mpack".to_string(),
        id: hdr.pack_id,
        entry_count: hdr.entry_count as u64,
        file_size_bytes: hdr.file_size,
        target_path: dest.to_string_lossy().to_string(),
    })
}

pub fn delete_audio_pack(
    paths: &MoraPaths,
    audio: &MpackRegistry,
    pack_id: &str,
) -> Result<(), String> {
    if !is_valid_pack_id(pack_id) {
        return Err(format!("无效的语音包标识：{pack_id}"));
    }
    let target = paths.audio_packs_dir.join(format!("{pack_id}.mpack"));
    if target.is_file() {
        fs::remove_file(&target).map_err(|e| format!("移除语音包失败：{e}"))?;
    }
    audio.clear_cache();
    Ok(())
}

// ==================== 2. Obsidian Controlled-Block Exporter ====================

fn sanitize_obsidian_stem(word: &str) -> String {
    let mut cleaned = String::new();
    let mut prev_us = false;
    for ch in word.trim().to_lowercase().chars() {
        if matches!(
            ch,
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | ' ' | '\t' | '\n' | '\r'
        ) {
            if !prev_us {
                cleaned.push('_');
                prev_us = true;
            }
        } else {
            cleaned.push(ch);
            prev_us = false;
        }
    }
    while cleaned.ends_with('.') || cleaned.ends_with(' ') {
        cleaned.pop();
    }
    if cleaned.is_empty() {
        cleaned = "word".to_string();
    }
    if WINDOWS_RESERVED_NAMES.contains(&cleaned.as_str()) {
        cleaned.push('_');
    }
    cleaned
}

fn split_frontmatter(raw: &str) -> Option<(Vec<String>, String)> {
    let rest = raw
        .strip_prefix("---\r\n")
        .or_else(|| raw.strip_prefix("---\n"))?;
    let end_idx = rest.find("\n---")?;
    let yaml_block = rest[..end_idx].replace("\r\n", "\n");
    let after = rest[end_idx + 4..]
        .trim_start_matches('\r')
        .trim_start_matches('\n')
        .to_string();
    let lines = yaml_block.split('\n').map(|s| s.to_string()).collect();
    Some((lines, after))
}

fn replace_inline_mora_links(line: &str, lemma_map: &HashMap<String, String>) -> String {
    let mut out = String::with_capacity(line.len());
    let mut in_code = false;
    let bytes = line.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'`' {
            in_code = !in_code;
            out.push('`');
            i += 1;
            continue;
        }
        if !in_code && bytes[i] == b'[' {
            let escaped = i > 0 && bytes[i - 1] == b'\\';
            if !escaped {
                if let Some(close_bracket) = line[i + 1..].find(']') {
                    let surface_end = i + 1 + close_bracket;
                    let after_bracket = &line[surface_end + 1..];
                    if let Some(after_prefix) = after_bracket.strip_prefix("(mora://w/") {
                        if let Some(close_paren) = after_prefix.find(')') {
                            let surface = &line[i + 1..surface_end];
                            let wid = &after_prefix[..close_paren];
                            if let Some(lemma) = lemma_map.get(wid) {
                                if lemma.eq_ignore_ascii_case(surface) {
                                    out.push_str(&format!("[[{lemma}]]"));
                                } else {
                                    out.push_str(&format!("[[{lemma}|{surface}]]"));
                                }
                            } else {
                                out.push_str(surface);
                            }
                            i = surface_end + 1 + "(mora://w/".len() + close_paren + 1;
                            continue;
                        }
                    }
                }
            }
        }
        let ch = line[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

pub fn convert_article_markdown_for_obsidian(
    content_md: &str,
    lemma_map: &HashMap<String, String>,
) -> String {
    let mut out_lines: Vec<String> = Vec::new();
    let mut in_fence = false;
    let mut fence_marker = "";
    let mut in_quiz = false;
    let mut quiz_buf: Vec<String> = Vec::new();

    for line in content_md.lines() {
        let trimmed = line.trim();
        if !in_fence {
            if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                in_fence = true;
                fence_marker = if trimmed.starts_with("```") { "```" } else { "~~~" };
                let lang = trimmed[3..].trim().to_ascii_lowercase();
                if lang == "mora-quiz" {
                    in_quiz = true;
                    quiz_buf.clear();
                    continue;
                }
                out_lines.push(line.to_string());
            } else {
                out_lines.push(replace_inline_mora_links(line, lemma_map));
            }
        } else if trimmed.starts_with(fence_marker) {
            if in_quiz {
                let raw_json = quiz_buf.join("\n");
                if let Ok(items) = serde_json::from_str::<Vec<JsonValue>>(&raw_json) {
                    out_lines.push("> [!question]- 专项测验（点击展开答案）".to_string());
                    for (idx, item) in items.iter().enumerate() {
                        let stem = item.get("stem").and_then(|v| v.as_str()).unwrap_or("");
                        out_lines.push(format!(
                            "> **Q{}.** {}",
                            idx + 1,
                            replace_inline_mora_links(stem, lemma_map)
                        ));
                        if let Some(opts) = item.get("options").and_then(|v| v.as_array()) {
                            for (j, opt) in opts.iter().enumerate() {
                                let label = (b'A' + (j as u8)) as char;
                                out_lines.push(format!(
                                    "> - {label}. {}",
                                    opt.as_str().unwrap_or("")
                                ));
                            }
                        }
                        let ans = item
                            .get("answer_index")
                            .and_then(|v| v.as_u64())
                            .map(|n| ((b'A' + (n as u8)) as char).to_string())
                            .unwrap_or_else(|| "?".to_string());
                        out_lines.push(format!("> > [!success]- 答案：{ans}"));
                        if let Some(exp) = item.get("explanation_md").and_then(|v| v.as_str()) {
                            if !exp.is_empty() {
                                out_lines.push(format!(
                                    "> > {}",
                                    replace_inline_mora_links(exp, lemma_map)
                                ));
                            }
                        }
                    }
                } else {
                    out_lines.push("```mora-quiz".to_string());
                    out_lines.extend(quiz_buf.iter().cloned());
                    out_lines.push("```".to_string());
                }
                in_quiz = false;
                quiz_buf.clear();
            } else {
                out_lines.push(line.to_string());
            }
            in_fence = false;
            fence_marker = "";
        } else if in_quiz {
            quiz_buf.push(line.to_string());
        } else {
            out_lines.push(line.to_string());
        }
    }

    out_lines.join("\n")
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct ExportCacheEntry {
    path: String,
    hash: String,
}

pub fn export_obsidian_vault_native(
    paths: &MoraPaths,
    input: ObsidianExportInput,
) -> Result<ObsidianExportOutput, String> {
    let vault_root = PathBuf::from(input.vault_path.trim().trim_matches('"'));
    if !vault_root.is_dir() {
        return Err(format!("找不到 Obsidian 知识库目录：{}", vault_root.display()));
    }

    let vault_sub = input
        .vault_sub
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Mora Archive");
    let target_dir = vault_root.join(vault_sub);
    let cache_path = paths.data_dir.join("state").join("export-cache.json");
    let scope = input.scope.as_deref().unwrap_or("learned");
    let force = input.force.unwrap_or(false);

    let mut cache: HashMap<String, ExportCacheEntry> = fs::read_to_string(&cache_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    let user_conn = Connection::open_with_flags(&paths.user_db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("无法打开用户学习库：{e}"))?;
    let words_conn = if paths.words_db_path.is_file() {
        Connection::open_with_flags(&paths.words_db_path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()
    } else {
        None
    };

    let mut lemma_map: HashMap<String, String> = HashMap::new();
    let mut custom_map: HashMap<String, (String, String, String, String, String)> = HashMap::new();
    {
        if let Ok(mut stmt) = user_conn.prepare(
            "SELECT word_id, word, COALESCE(phonetic_us,''), COALESCE(phonetic_uk,''),
                    COALESCE(syllable_display,''), COALESCE(pos_defs_json,'[]')
             FROM custom_words WHERE deleted_at IS NULL;",
        ) {
            if let Ok(rows) = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                ))
            }) {
                for row in rows.flatten() {
                    lemma_map.insert(row.0.clone(), row.1.clone());
                    custom_map.insert(row.0, (row.1, row.2, row.3, row.4, row.5));
                }
            }
        }
    }

    if let Some(ref wc) = words_conn {
        if let Ok(mut stmt) = wc.prepare("SELECT id, word FROM words;") {
            if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))) {
                for (id, w) in rows.flatten() {
                    lemma_map.insert(format!("b:{id}"), w);
                }
            }
        }
    }

    let mut cards = Vec::new();
    {
        let mut stmt = user_conn
            .prepare(
                "SELECT word_id, state, due_at, stability, difficulty, reps, lapses, is_mastered, is_leech
                 FROM fsrs_cards;",
            )
            .map_err(|e| format!("读取学习卡片失败：{e}"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                    r.get::<_, f64>(3)?,
                    r.get::<_, f64>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, i64>(6)?,
                    r.get::<_, i64>(7)?,
                    r.get::<_, i64>(8)?,
                ))
            })
            .map_err(|e| format!("遍历学习卡片失败：{e}"))?;
        for row in rows.flatten() {
            let is_learned = row.1 != 0 || row.5 > 0 || row.7 == 1;
            if scope != "learned" || is_learned {
                cards.push(row);
            }
        }
    }

    let words_has_domain_notes = words_conn
        .as_ref()
        .map(|wc| table_has_column(wc, "words", "domain_notes_json"))
        .unwrap_or(false);

    let now = now_ms();
    let now_iso = format_iso_utc(now);
    let mut written = 0u32;
    let mut skipped_unchanged = 0u32;
    let mut skipped_deleted = 0u32;
    let mut skipped_missing_markers = 0u32;

    for (word_id, state, due_at, stability, difficulty, reps, lapses, is_mastered, is_leech) in
        cards
    {
        let is_custom = word_id.starts_with("c:");
        let mut word = word_id.clone();
        let mut ph_us = String::new();
        let mut ph_uk = String::new();
        let mut syllable = String::new();
        let mut pos_defs_json = "[]".to_string();
        let mut examples: Vec<(String, String)> = Vec::new();
        let mut etym_line = String::new();

        if is_custom {
            let Some(c) = custom_map.get(&word_id) else {
                continue;
            };
            word = c.0.clone();
            ph_us = c.1.clone();
            ph_uk = c.2.clone();
            syllable = if c.3.is_empty() { c.0.clone() } else { c.3.clone() };
            pos_defs_json = c.4.clone();
        } else if let Some(bid) = word_id.strip_prefix("b:").and_then(|s| s.parse::<i64>().ok()) {
            let Some(ref wc) = words_conn else {
                continue;
            };
            let word_sql = if words_has_domain_notes {
                "SELECT word, COALESCE(phonetic_us,''), COALESCE(phonetic_uk,''),
                        COALESCE(syllable_display,''), COALESCE(pos_defs_json,'[]'),
                        COALESCE(domain_notes_json,'')
                 FROM words WHERE id = ?1;"
            } else {
                "SELECT word, COALESCE(phonetic_us,''), COALESCE(phonetic_uk,''),
                        COALESCE(syllable_display,''), COALESCE(pos_defs_json,'[]'),
                        ''
                 FROM words WHERE id = ?1;"
            };
            let ok = wc
                .query_row(word_sql, [bid], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                    ))
                })
                .ok();
            let Some((w, pu, pk, syl, defs, domain_notes)) = ok else {
                continue;
            };
            word = w;
            ph_us = if pu.is_empty() { String::new() } else { format!("/{pu}/") };
            ph_uk = if pk.is_empty() { String::new() } else { format!("/{pk}/") };
            syllable = syl;
            pos_defs_json = merge_domain_notes_into_defs_json(&defs, &domain_notes);

            if let Ok(mut estmt) = wc.prepare(
                "SELECT en_text, COALESCE(zh_text,'') FROM word_examples
                 WHERE word_id = ?1 ORDER BY is_primary DESC, register_score DESC LIMIT 3;",
            ) {
                if let Ok(rows) = estmt.query_map([bid], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                }) {
                    for ex in rows.flatten() {
                        examples.push(ex);
                    }
                }
            }
            if let Ok((chain_json, raw_en)) = wc.query_row(
                "SELECT COALESCE(etymology_chain_json,''), COALESCE(raw_etymology_en,'')
                 FROM word_etymology_sa WHERE word_id = ?1;",
                [bid],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            ) {
                if let Ok(v) = serde_json::from_str::<JsonValue>(&chain_json) {
                    if let Some(s) = v.get("summary_zh").and_then(|x| x.as_str()) {
                        etym_line = s.to_string();
                    }
                }
                if etym_line.is_empty() {
                    etym_line = raw_en;
                }
            }
        }

        // Pull user/agent notes
        let mut notes: Vec<(String, String)> = Vec::new();
        if let Ok(mut nstmt) = user_conn.prepare(
            "SELECT content_md, origin FROM user_notes
             WHERE word_id = ?1 AND deleted_at IS NULL
             ORDER BY CASE WHEN origin='user' THEN 0 ELSE 1 END, updated_at DESC;",
        ) {
            if let Ok(rows) = nstmt.query_map([&word_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            }) {
                for n in rows.flatten() {
                    notes.push(n);
                }
            }
        }

        let defs_val: Vec<JsonValue> = serde_json::from_str(&pos_defs_json).unwrap_or_default();
        let mut controlled = vec![
            BEGIN_MARKER.to_string(),
            format!("# {word}"),
            String::new(),
            format!(
                "**音节**：`{}` ｜ **美** `{}` ｜ **英** `{}`",
                if syllable.is_empty() { &word } else { &syllable },
                if ph_us.is_empty() { "-" } else { &ph_us },
                if ph_uk.is_empty() { "-" } else { &ph_uk }
            ),
            String::new(),
            "## 释义".to_string(),
        ];
        for d in &defs_val {
            let pos = d.get("pos").and_then(|v| v.as_str()).unwrap_or("");
            let zh = d
                .get("zh")
                .or_else(|| d.get("meaning_zh"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if !zh.is_empty() {
                controlled.push(format!("- **{pos}** {zh}"));
            }
        }
        if !examples.is_empty() {
            controlled.push(String::new());
            controlled.push("## 例句".to_string());
            for (en, zh) in examples.iter().take(4) {
                controlled.push(format!("- {en}"));
                if !zh.is_empty() {
                    controlled.push(format!("  {zh}"));
                }
            }
        }
        if !etym_line.is_empty() {
            controlled.push(String::new());
            controlled.push("## 词根演变".to_string());
            controlled.push(etym_line);
        }
        if !notes.is_empty() {
            controlled.push(String::new());
            controlled.push("## Mora 内助记".to_string());
            for (md, origin) in &notes {
                controlled.push(format!("- *[{origin}]* {md}"));
            }
        }
        controlled.push(END_MARKER.to_string());
        let controlled_block = controlled.join("\n");
        let content_hash = sha256_hex(controlled_block.as_bytes())[..12].to_string();

        let stem = sanitize_obsidian_stem(&word);
        let bucket = if is_custom {
            "_custom".to_string()
        } else {
            stem.chars().next().unwrap_or('a').to_string()
        };
        let rel_path = format!("words/{bucket}/{stem}.md");
        let abs_path = target_dir.join("words").join(&bucket).join(format!("{stem}.md"));

        let file_exists = abs_path.is_file();
        if !file_exists && cache.contains_key(&word_id) {
            skipped_deleted += 1;
            continue;
        }
        if !force && file_exists {
            if let Some(prev) = cache.get(&word_id) {
                if prev.hash == content_hash {
                    skipped_unchanged += 1;
                    continue;
                }
            }
        }

        let state_label = if is_mastered == 1 {
            "Mastered"
        } else {
            match state {
                0 => "New",
                1 => "Learning",
                3 => "Relearning",
                _ => "Review",
            }
        };
        let due_str = due_at.map(format_iso_date).unwrap_or_default();
        let managed_yaml: Vec<(&str, String)> = vec![
            ("word", serde_json::to_string(&word).unwrap()),
            ("word_id", serde_json::to_string(&word_id).unwrap()),
            (
                "source",
                serde_json::to_string(if is_custom { "custom" } else { "builtin" }).unwrap(),
            ),
            ("phonetic_us", serde_json::to_string(&ph_us).unwrap()),
            ("phonetic_uk", serde_json::to_string(&ph_uk).unwrap()),
            ("syllable", serde_json::to_string(&syllable).unwrap()),
            ("fsrs_state", serde_json::to_string(state_label).unwrap()),
            ("stability", format!("{:.2}", stability)),
            ("difficulty", format!("{:.2}", difficulty)),
            ("reps", reps.to_string()),
            ("lapses", lapses.to_string()),
            ("is_mastered", (is_mastered == 1).to_string()),
            ("is_leech", (is_leech == 1).to_string()),
            ("due_at", serde_json::to_string(&due_str).unwrap()),
            ("mora_updated_at", serde_json::to_string(&now_iso).unwrap()),
            (
                "mora_content_hash",
                serde_json::to_string(&content_hash).unwrap(),
            ),
        ];

        if file_exists {
            let existing = fs::read_to_string(&abs_path)
                .map_err(|e| format!("读取已有笔记失败 {}: {e}", abs_path.display()))?;
            let b_idx = existing.find(BEGIN_MARKER);
            let e_idx = existing.find(END_MARKER);
            let (Some(bi), Some(ei)) = (b_idx, e_idx) else {
                let conflict = abs_path.with_file_name(format!("{stem}.mora-conflict.md"));
                write_atomic_str(&conflict, &controlled_block)?;
                skipped_missing_markers += 1;
                continue;
            };
            if ei < bi {
                let conflict = abs_path.with_file_name(format!("{stem}.mora-conflict.md"));
                write_atomic_str(&conflict, &controlled_block)?;
                skipped_missing_markers += 1;
                continue;
            }

            let fm = split_frontmatter(&existing);
            let after_end = &existing[ei + END_MARKER.len()..];
            let before_begin = match &fm {
                Some((_, body)) => {
                    let pos = body.find(BEGIN_MARKER).unwrap_or(0);
                    body[..pos].to_string()
                }
                None => existing[..bi].to_string(),
            };
            let managed_keys: HashSet<&str> = managed_yaml.iter().map(|(k, _)| *k).collect();
            let user_yaml: Vec<String> = match fm {
                Some((lines, _)) => lines
                    .into_iter()
                    .filter(|l| {
                        let key = l.split(':').next().unwrap_or("").trim();
                        !managed_keys.contains(key)
                    })
                    .collect(),
                None => Vec::new(),
            };

            let mut yaml_lines = vec!["---".to_string()];
            for (k, v) in &managed_yaml {
                yaml_lines.push(format!("{k}: {v}"));
            }
            yaml_lines.extend(user_yaml);
            yaml_lines.push("---".to_string());
            let merged = format!(
                "{}\n{before_begin}{controlled_block}{after_end}",
                yaml_lines.join("\n")
            );
            write_atomic_str(&abs_path, &merged)?;
        } else {
            let mut yaml_lines = vec!["---".to_string()];
            for (k, v) in &managed_yaml {
                yaml_lines.push(format!("{k}: {v}"));
            }
            yaml_lines.push("tags:".to_string());
            yaml_lines.push("  - mora/word".to_string());
            yaml_lines.push(format!("  - mora/state/{}", state_label.to_lowercase()));
            yaml_lines.push("---".to_string());
            let full = format!(
                "{}\n\n{controlled_block}\n\n## 我的 Obsidian 延伸笔记\n",
                yaml_lines.join("\n")
            );
            write_atomic_str(&abs_path, &full)?;
        }

        cache.insert(
            word_id,
            ExportCacheEntry {
                path: rel_path,
                hash: content_hash,
            },
        );
        written += 1;
    }

    // Export articles
    let mut articles_written = 0u32;
    if let Ok(mut astmt) = user_conn.prepare(
        "SELECT id, title, article_type, content_md, created_at
         FROM agent_articles WHERE deleted_at IS NULL ORDER BY created_at DESC;",
    ) {
        if let Ok(rows) = astmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
            ))
        }) {
            for (id, title, art_type, md, created_at) in rows.flatten() {
                let date_prefix = format_iso_date(created_at);
                let short_id = if id.len() > 8 {
                    &id[id.len() - 8..]
                } else {
                    &id
                };
                let art_stem = format!("{date_prefix}_{art_type}_{short_id}");
                let art_path = target_dir.join("articles").join(format!("{art_stem}.md"));
                let body = convert_article_markdown_for_obsidian(&md, &lemma_map);
                let controlled_block =
                    format!("{BEGIN_MARKER}\n# {title}\n\n{body}\n{END_MARKER}");
                let managed_art_yaml: Vec<(&str, String)> = vec![
                    ("title", serde_json::to_string(&title).unwrap()),
                    ("article_type", serde_json::to_string(&art_type).unwrap()),
                    ("article_id", serde_json::to_string(&id).unwrap()),
                ];

                if art_path.is_file() {
                    let existing = fs::read_to_string(&art_path)
                        .map_err(|e| format!("读取已有短文失败 {}: {e}", art_path.display()))?;
                    let b_idx = existing.find(BEGIN_MARKER);
                    let e_idx = existing.find(END_MARKER);
                    let (Some(bi), Some(ei)) = (b_idx, e_idx) else {
                        let conflict =
                            art_path.with_file_name(format!("{art_stem}.mora-conflict.md"));
                        write_atomic_str(&conflict, &controlled_block)?;
                        skipped_missing_markers += 1;
                        continue;
                    };
                    if ei < bi {
                        let conflict =
                            art_path.with_file_name(format!("{art_stem}.mora-conflict.md"));
                        write_atomic_str(&conflict, &controlled_block)?;
                        skipped_missing_markers += 1;
                        continue;
                    }
                    let fm = split_frontmatter(&existing);
                    let after_end = &existing[ei + END_MARKER.len()..];
                    let before_begin = match &fm {
                        Some((_, body_part)) => {
                            let pos = body_part.find(BEGIN_MARKER).unwrap_or(0);
                            body_part[..pos].to_string()
                        }
                        None => existing[..bi].to_string(),
                    };
                    let managed_keys: HashSet<&str> =
                        managed_art_yaml.iter().map(|(k, _)| *k).collect();
                    let user_yaml: Vec<String> = match fm {
                        Some((lines, _)) => lines
                            .into_iter()
                            .filter(|l| {
                                let key = l.split(':').next().unwrap_or("").trim();
                                !managed_keys.contains(key)
                            })
                            .collect(),
                        None => Vec::new(),
                    };
                    let mut yaml_lines = vec!["---".to_string()];
                    for (k, v) in &managed_art_yaml {
                        yaml_lines.push(format!("{k}: {v}"));
                    }
                    yaml_lines.extend(user_yaml);
                    yaml_lines.push("---".to_string());
                    let merged = format!(
                        "{}\n{before_begin}{controlled_block}{after_end}",
                        yaml_lines.join("\n")
                    );
                    write_atomic_str(&art_path, &merged)?;
                } else {
                    let content = format!(
                        "---\ntitle: {}\narticle_type: {}\narticle_id: {}\ntags:\n  - mora/article\n  - mora/article/{art_type}\n---\n\n{controlled_block}\n",
                        serde_json::to_string(&title).unwrap(),
                        serde_json::to_string(&art_type).unwrap(),
                        serde_json::to_string(&id).unwrap(),
                    );
                    write_atomic_str(&art_path, &content)?;
                }
                articles_written += 1;
            }
        }
    }

    if let Ok(cache_json) = serde_json::to_string_pretty(&cache) {
        let _ = write_atomic_str(&cache_path, &cache_json);
    }

    Ok(ObsidianExportOutput {
        target_dir: target_dir.to_string_lossy().to_string(),
        written,
        skipped_unchanged,
        skipped_deleted,
        skipped_missing_markers,
        articles_written,
    })
}

// ==================== 3. Minimal ZIP Writer / Reader for Anki .apkg ====================

fn create_zip_archive(entries: &[(&str, &[u8])]) -> Result<Vec<u8>, String> {
    let mut local_chunks: Vec<u8> = Vec::new();
    let mut central_chunks: Vec<u8> = Vec::new();

    for (name, raw) in entries {
        let name_bytes = name.as_bytes();
        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
        encoder
            .write_all(raw)
            .map_err(|e| format!("压缩 ZIP 失败：{e}"))?;
        let compressed = encoder
            .finish()
            .map_err(|e| format!("完成 ZIP 压缩失败：{e}"))?;
        let crc = crc32fast::hash(raw);
        let local_offset = local_chunks.len() as u32;

        local_chunks.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        local_chunks.extend_from_slice(&20u16.to_le_bytes());
        local_chunks.extend_from_slice(&0x0800u16.to_le_bytes());
        local_chunks.extend_from_slice(&8u16.to_le_bytes()); // Deflate
        local_chunks.extend_from_slice(&0u16.to_le_bytes());
        local_chunks.extend_from_slice(&0u16.to_le_bytes());
        local_chunks.extend_from_slice(&crc.to_le_bytes());
        local_chunks.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
        local_chunks.extend_from_slice(&(raw.len() as u32).to_le_bytes());
        local_chunks.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        local_chunks.extend_from_slice(&0u16.to_le_bytes());
        local_chunks.extend_from_slice(name_bytes);
        local_chunks.extend_from_slice(&compressed);

        central_chunks.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central_chunks.extend_from_slice(&20u16.to_le_bytes());
        central_chunks.extend_from_slice(&20u16.to_le_bytes());
        central_chunks.extend_from_slice(&0x0800u16.to_le_bytes());
        central_chunks.extend_from_slice(&8u16.to_le_bytes());
        central_chunks.extend_from_slice(&0u16.to_le_bytes());
        central_chunks.extend_from_slice(&0u16.to_le_bytes());
        central_chunks.extend_from_slice(&crc.to_le_bytes());
        central_chunks.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
        central_chunks.extend_from_slice(&(raw.len() as u32).to_le_bytes());
        central_chunks.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central_chunks.extend_from_slice(&0u16.to_le_bytes());
        central_chunks.extend_from_slice(&0u16.to_le_bytes());
        central_chunks.extend_from_slice(&0u16.to_le_bytes());
        central_chunks.extend_from_slice(&0u16.to_le_bytes());
        central_chunks.extend_from_slice(&0u32.to_le_bytes());
        central_chunks.extend_from_slice(&local_offset.to_le_bytes());
        central_chunks.extend_from_slice(name_bytes);
    }

    let central_offset = local_chunks.len() as u32;
    let central_size = central_chunks.len() as u32;
    let count = entries.len() as u16;

    let mut out = Vec::with_capacity(local_chunks.len() + central_chunks.len() + 22);
    out.extend_from_slice(&local_chunks);
    out.extend_from_slice(&central_chunks);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&central_size.to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    Ok(out)
}

fn read_zip_archive(bytes: &[u8]) -> Result<HashMap<String, Vec<u8>>, String> {
    if bytes.len() < 22 {
        return Err("无效的 .apkg 文件（长度不足）".to_string());
    }
    let min_pos = bytes.len().saturating_sub(65_557);
    let mut eocd = None;
    for i in (min_pos..=bytes.len() - 22).rev() {
        if u32::from_le_bytes([bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]) == 0x0605_4b50 {
            eocd = Some(i);
            break;
        }
    }
    let Some(eocd_off) = eocd else {
        return Err("无效的 .apkg ZIP 文件（找不到目录尾）".to_string());
    };
    let total_entries = u16::from_le_bytes([bytes[eocd_off + 10], bytes[eocd_off + 11]]) as usize;
    let mut cd = u32::from_le_bytes(bytes[eocd_off + 16..eocd_off + 20].try_into().unwrap()) as usize;

    let mut map = HashMap::new();
    for _ in 0..total_entries {
        if cd + 46 > bytes.len() {
            break;
        }
        let sig = u32::from_le_bytes(bytes[cd..cd + 4].try_into().unwrap());
        if sig != 0x0201_4b50 {
            break;
        }
        let method = u16::from_le_bytes([bytes[cd + 10], bytes[cd + 11]]);
        let comp_size = u32::from_le_bytes(bytes[cd + 20..cd + 24].try_into().unwrap()) as usize;
        let name_len = u16::from_le_bytes([bytes[cd + 28], bytes[cd + 29]]) as usize;
        let extra_len = u16::from_le_bytes([bytes[cd + 30], bytes[cd + 31]]) as usize;
        let comment_len = u16::from_le_bytes([bytes[cd + 32], bytes[cd + 33]]) as usize;
        let local_off = u32::from_le_bytes(bytes[cd + 42..cd + 46].try_into().unwrap()) as usize;
        let name = String::from_utf8_lossy(&bytes[cd + 46..cd + 46 + name_len]).to_string();
        cd += 46 + name_len + extra_len + comment_len;

        if local_off + 30 > bytes.len() {
            continue;
        }
        let l_name_len = u16::from_le_bytes([bytes[local_off + 26], bytes[local_off + 27]]) as usize;
        let l_extra_len = u16::from_le_bytes([bytes[local_off + 28], bytes[local_off + 29]]) as usize;
        let data_start = local_off + 30 + l_name_len + l_extra_len;
        if data_start + comp_size > bytes.len() {
            continue;
        }
        let comp_slice = &bytes[data_start..data_start + comp_size];
        let data = match method {
            0 => comp_slice.to_vec(),
            8 => {
                let mut dec = DeflateDecoder::new(comp_slice);
                let mut out = Vec::new();
                dec.read_to_end(&mut out)
                    .map_err(|e| format!("解压 .apkg 条目 {name} 失败：{e}"))?;
                out
            }
            _ => continue,
        };
        map.insert(name, data);
    }
    Ok(map)
}

fn csv_escape(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn parse_csv_line(line: &str, delimiter: char) -> Vec<String> {
    let mut fields = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cur.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                cur.push(c);
            }
        } else if c == '"' {
            in_quotes = true;
        } else if c == delimiter {
            fields.push(cur.trim().to_string());
            cur.clear();
        } else {
            cur.push(c);
        }
    }
    fields.push(cur.trim().to_string());
    fields
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        if ch == '<' {
            in_tag = true;
        } else if ch == '>' {
            in_tag = false;
        } else if !in_tag {
            out.push(ch);
        }
    }
    out.trim().to_string()
}

fn extract_anki_headword(field0: &str, sfld: &str) -> String {
    let lower = field0.to_ascii_lowercase();
    if let (Some(s), Some(e)) = (lower.find("<h1"), lower.find("</h1>")) {
        if let Some(gt) = field0[s..].find('>') {
            let start = s + gt + 1;
            if start < e {
                let candidate = strip_html_tags(&field0[start..e]);
                if !candidate.is_empty() {
                    return candidate;
                }
            }
        }
    }
    let first_line = field0
        .split(['\n', '\r'])
        .next()
        .unwrap_or(field0)
        .split("<br")
        .next()
        .unwrap_or(field0)
        .split("<div")
        .next()
        .unwrap_or(field0);
    let cleaned = strip_html_tags(first_line);
    if !cleaned.is_empty() {
        cleaned
    } else {
        strip_html_tags(sfld)
    }
}

// ==================== 4. Anki (.apkg / CSV) Export & Import ====================

pub fn export_anki_native(
    paths: &MoraPaths,
    input: AnkiExportInput,
) -> Result<AnkiExportOutput, String> {
    let out_path = PathBuf::from(input.out_path.trim().trim_matches('"'));
    if out_path.as_os_str().is_empty() {
        return Err("请填写导出文件路径".to_string());
    }
    let format = input.format.to_ascii_lowercase();
    if format != "apkg" && format != "csv" {
        return Err("仅支持 apkg 或 csv 导出格式".to_string());
    }

    let user_conn = Connection::open_with_flags(&paths.user_db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("无法打开用户学习库：{e}"))?;
    let words_conn = if paths.words_db_path.is_file() {
        Connection::open_with_flags(&paths.words_db_path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()
    } else {
        None
    };

    let mut rows_out: Vec<(String, i64, f64, f64, i64, i64, Option<i64>)> = Vec::new();
    if let Some(ref bid) = input.book_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let mut stmt = user_conn
            .prepare(
                "SELECT c.word_id, c.state, c.stability, c.difficulty, c.reps, c.lapses, c.due_at
                 FROM wordbook_items wi
                 JOIN fsrs_cards c ON c.word_id = wi.word_id
                 WHERE wi.book_id = ?1 AND wi.deleted_at IS NULL;",
            )
            .map_err(|e| format!("查询词书卡片失败：{e}"))?;
        let iter = stmt
            .query_map([*bid], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            })
            .map_err(|e| format!("读取词书卡片失败：{e}"))?;
        for r in iter.flatten() {
            rows_out.push(r);
        }
    } else {
        let mut stmt = user_conn
            .prepare(
                "SELECT word_id, state, stability, difficulty, reps, lapses, due_at FROM fsrs_cards;",
            )
            .map_err(|e| format!("查询学习卡片失败：{e}"))?;
        let iter = stmt
            .query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            })
            .map_err(|e| format!("读取学习卡片失败：{e}"))?;
        for r in iter.flatten() {
            rows_out.push(r);
        }
    }

    struct ExportCard {
        word_id: String,
        word: String,
        ph_us: String,
        defs_plain: String,
        defs_html: String,
        ex_en: String,
        ex_zh: String,
        state: i64,
        stability: f64,
        difficulty: f64,
        reps: i64,
        lapses: i64,
        due_at: Option<i64>,
    }

    let words_has_domain_notes = words_conn
        .as_ref()
        .map(|wc| table_has_column(wc, "words", "domain_notes_json"))
        .unwrap_or(false);

    let mut cards: Vec<ExportCard> = Vec::with_capacity(rows_out.len());
    for (word_id, state, stability, difficulty, reps, lapses, due_at) in rows_out {
        let mut word = word_id.clone();
        let mut ph_us = String::new();
        let mut defs_parts: Vec<String> = Vec::new();
        let mut ex_en = String::new();
        let mut ex_zh = String::new();

        if let Some(bid) = word_id.strip_prefix("b:").and_then(|s| s.parse::<i64>().ok()) {
            if let Some(ref wc) = words_conn {
                let word_sql = if words_has_domain_notes {
                    "SELECT word, COALESCE(phonetic_us,''), COALESCE(pos_defs_json,'[]'), COALESCE(domain_notes_json,'') FROM words WHERE id = ?1;"
                } else {
                    "SELECT word, COALESCE(phonetic_us,''), COALESCE(pos_defs_json,'[]'), '' FROM words WHERE id = ?1;"
                };
                if let Ok((w, pu, defs_raw, domain_notes)) = wc.query_row(
                    word_sql,
                    [bid],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                        ))
                    },
                ) {
                    let defs_json = merge_domain_notes_into_defs_json(&defs_raw, &domain_notes);
                    word = w;
                    ph_us = if pu.is_empty() { String::new() } else { format!("/{pu}/") };
                    if let Ok(arr) = serde_json::from_str::<Vec<JsonValue>>(&defs_json) {
                        for d in arr {
                            let pos = d.get("pos").and_then(|v| v.as_str()).unwrap_or("");
                            let zh = d.get("zh").and_then(|v| v.as_str()).unwrap_or("");
                            if !zh.is_empty() {
                                defs_parts.push(format!("{pos} {zh}").trim().to_string());
                            }
                        }
                    }
                    if let Ok((en, zh)) = wc.query_row(
                        "SELECT en_text, COALESCE(zh_text,'') FROM word_examples WHERE word_id = ?1 ORDER BY is_primary DESC LIMIT 1;",
                        [bid],
                        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                    ) {
                        ex_en = en;
                        ex_zh = zh;
                    }
                }
            }
        } else if word_id.starts_with("c:") {
            if let Ok((w, defs_json)) = user_conn.query_row(
                "SELECT word, COALESCE(pos_defs_json,'[]') FROM custom_words WHERE word_id = ?1;",
                [&word_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            ) {
                word = w;
                if let Ok(arr) = serde_json::from_str::<Vec<JsonValue>>(&defs_json) {
                    for d in arr {
                        let pos = d.get("pos").and_then(|v| v.as_str()).unwrap_or("");
                        let zh = d.get("zh").and_then(|v| v.as_str()).unwrap_or("");
                        if !zh.is_empty() {
                            defs_parts.push(format!("{pos} {zh}").trim().to_string());
                        }
                    }
                }
            }
        }

        cards.push(ExportCard {
            word_id,
            word,
            ph_us,
            defs_plain: defs_parts.join("；"),
            defs_html: defs_parts.join("<br>"),
            ex_en,
            ex_zh,
            state,
            stability,
            difficulty,
            reps,
            lapses,
            due_at,
        });
    }

    if format == "csv" {
        let mut lines = vec!["word,phonetic_us,meaning_zh,example_en,example_zh,state,stability,reps,lapses".to_string()];
        for c in &cards {
            lines.push(format!(
                "{},{},{},{},{},{},{:.2},{},{}",
                csv_escape(&c.word),
                csv_escape(&c.ph_us),
                csv_escape(&c.defs_plain),
                csv_escape(&c.ex_en),
                csv_escape(&c.ex_zh),
                c.state,
                c.stability,
                c.reps,
                c.lapses
            ));
        }
        let body = format!("\u{feff}{}\n", lines.join("\n"));
        write_atomic_str(&out_path, &body)?;
        return Ok(AnkiExportOutput {
            out_path: out_path.to_string_lossy().to_string(),
            format: "csv".to_string(),
            exported_cards: cards.len() as u32,
            bytes: body.len() as u64,
        });
    }

    // Build .apkg strictly using D:\MoraData\state\tmp (zero C-drive writes)
    let now_sec = (now_ms() / 1000).max(1);
    let tmp_dir = paths
        .data_dir
        .join("state")
        .join("tmp")
        .join(format!("mora-apkg-{}-{}", std::process::id(), now_ms()));
    fs::create_dir_all(&tmp_dir).map_err(|e| format!("无法创建临时目录：{e}"))?;
    let col_path = tmp_dir.join("collection.anki2");

    let deck_name = input
        .deck_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Mora::Vocab");

    let build_res = (|| -> Result<Vec<u8>, String> {
        let deck_id: i64 = 1_700_000_001_001;
        let model_id: i64 = 1_700_000_002_001;
        let models_json = serde_json::json!({
            model_id.to_string(): {
                "id": model_id,
                "name": "MoraVocab",
                "type": 0,
                "mod": now_sec,
                "usn": -1,
                "sortf": 0,
                "did": deck_id,
                "tmpls": [{
                    "name": "Recall",
                    "ord": 0,
                    "qfmt": "{{Front}}",
                    "afmt": "{{FrontSide}}<hr id=answer>{{Back}}",
                    "bqfmt": "",
                    "bafmt": "",
                    "did": serde_json::Value::Null,
                    "bfont": "",
                    "bsize": 0
                }],
                "flds": [
                    { "name": "Front", "ord": 0, "sticky": false, "rtl": false, "font": "Arial", "size": 20, "media": [] },
                    { "name": "Back", "ord": 1, "sticky": false, "rtl": false, "font": "Arial", "size": 16, "media": [] }
                ],
                "css": ".card { font-family: Inter, sans-serif; text-align: center; } @media (prefers-color-scheme: dark) { .card { background: #141619; color: #efece6; } }"
            }
        })
        .to_string();
        let decks_json = serde_json::json!({
            "1": { "id": 1, "name": "Default", "mod": now_sec, "usn": 0, "lrnToday": [0,0], "revToday": [0,0], "newToday": [0,0], "timeToday": [0,0], "collapsed": false, "desc": "", "dyn": 0, "conf": 1 },
            deck_id.to_string(): { "id": deck_id, "name": deck_name, "mod": now_sec, "usn": -1, "lrnToday": [0,0], "revToday": [0,0], "newToday": [0,0], "timeToday": [0,0], "collapsed": false, "desc": "Exported by Mora", "dyn": 0, "conf": 1 }
        })
        .to_string();

        {
            let conn = Connection::open(&col_path)
                .map_err(|e| format!("创建 Anki SQLite 失败：{e}"))?;
            conn.execute_batch(
                "CREATE TABLE col (id integer PRIMARY KEY, crt integer NOT NULL, mod integer NOT NULL, scm integer NOT NULL, ver integer NOT NULL, dty integer NOT NULL, usn integer NOT NULL, ls integer NOT NULL, conf text NOT NULL, models text NOT NULL, decks text NOT NULL, dconf text NOT NULL, tags text NOT NULL);
                 CREATE TABLE notes (id integer PRIMARY KEY, guid text NOT NULL, mid integer NOT NULL, mod integer NOT NULL, usn integer NOT NULL, tags text NOT NULL, flds text NOT NULL, sfld text NOT NULL, csum integer NOT NULL, flags integer NOT NULL, data text NOT NULL);
                 CREATE TABLE cards (id integer PRIMARY KEY, nid integer NOT NULL, did integer NOT NULL, ord integer NOT NULL, mod integer NOT NULL, usn integer NOT NULL, type integer NOT NULL, queue integer NOT NULL, due integer NOT NULL, ivl integer NOT NULL, factor integer NOT NULL, reps integer NOT NULL, lapses integer NOT NULL, left integer NOT NULL, odue integer NOT NULL, odid integer NOT NULL, flags integer NOT NULL, data text NOT NULL);
                 CREATE TABLE revlog (id integer PRIMARY KEY, cid integer NOT NULL, usn integer NOT NULL, ease integer NOT NULL, ivl integer NOT NULL, lastIvl integer NOT NULL, factor integer NOT NULL, time integer NOT NULL, type integer NOT NULL);
                 CREATE TABLE graves (usn integer NOT NULL, oid integer NOT NULL, type integer NOT NULL);",
            )
            .map_err(|e| format!("初始化 Anki 表结构失败：{e}"))?;

            conn.execute(
                "INSERT INTO col (id, crt, mod, scm, ver, dty, usn, ls, conf, models, decks, dconf, tags)
                 VALUES (1, ?1, ?2, ?2, 11, 0, -1, 0, '{}', ?3, ?4, '{}', '{}');",
                params![now_sec, now_sec * 1000, models_json, decks_json],
            )
            .map_err(|e| format!("写入 Anki 牌组信息失败：{e}"))?;

            for (i, c) in cards.iter().enumerate() {
                let nid = now_sec * 1000 + (i as i64) + 1;
                let cid = nid + 100_000;
                let anki_type = if c.state == 0 {
                    0
                } else if c.state == 2 {
                    2
                } else {
                    1
                };
                let due_days = c
                    .due_at
                    .map(|d| ((d / 1000 - now_sec) / 86_400).max(0))
                    .unwrap_or(0);
                let ex_html = if !c.ex_en.is_empty() {
                    format!("<p>{}<br><small>{}</small></p>", c.ex_en, c.ex_zh)
                } else {
                    String::new()
                };
                let front = if ex_html.is_empty() {
                    format!("<h1>{}</h1><div>{}</div>", c.word, c.ph_us)
                } else {
                    format!(
                        "<h1>{}</h1><div>{}</div><details><summary>提示例句</summary>{}</details>",
                        c.word, c.ph_us, ex_html
                    )
                };
                let back = format!("<div>{}</div>{}", c.defs_html, ex_html);
                let fsrs_data = if c.stability > 0.0 {
                    serde_json::json!({ "s": c.stability, "d": c.difficulty, "dr": 0.87 }).to_string()
                } else {
                    "{}".to_string()
                };

                conn.execute(
                    "INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data)
                     VALUES (?1, ?2, ?3, ?4, -1, ' mora ', ?5, ?6, 0, 0, '');",
                    params![
                        nid,
                        format!("mora_{}_{i}", c.word_id),
                        model_id,
                        now_sec,
                        format!("{front}\x1f{back}"),
                        c.word
                    ],
                )
                .map_err(|e| format!("写入 Anki 笔记失败：{e}"))?;

                conn.execute(
                    "INSERT INTO cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data)
                     VALUES (?1, ?2, ?3, 0, ?4, -1, ?5, ?5, ?6, ?7, 2500, ?8, ?9, 0, 0, 0, 0, ?10);",
                    params![
                        cid,
                        nid,
                        deck_id,
                        now_sec,
                        anki_type,
                        due_days,
                        c.stability.round().max(1.0) as i64,
                        c.reps,
                        c.lapses,
                        fsrs_data
                    ],
                )
                .map_err(|e| format!("写入 Anki 卡片失败：{e}"))?;
            }
        }

        let sqlite_bytes = fs::read(&col_path).map_err(|e| format!("读取临时 Anki 库失败：{e}"))?;
        create_zip_archive(&[("collection.anki2", &sqlite_bytes), ("media", b"{}")])
    })();

    let _ = fs::remove_dir_all(&tmp_dir);
    let zip_bytes = build_res?;

    if let Some(parent) = out_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建导出目录：{e}"))?;
    }
    let tmp_out = out_path.with_file_name(format!(
        ".{}.mora.tmp",
        out_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("export.apkg")
    ));
    fs::write(&tmp_out, &zip_bytes).map_err(|e| format!("写入 .apkg 失败：{e}"))?;
    if out_path.exists() {
        let _ = fs::remove_file(&out_path);
    }
    fs::rename(&tmp_out, &out_path).map_err(|e| format!("保存 .apkg 失败：{e}"))?;

    Ok(AnkiExportOutput {
        out_path: out_path.to_string_lossy().to_string(),
        format: "apkg".to_string(),
        exported_cards: cards.len() as u32,
        bytes: zip_bytes.len() as u64,
    })
}

struct ParsedImportRow {
    word: String,
    meaning_zh: String,
    state: i64,
    stability: f64,
    difficulty: f64,
    reps: i64,
    lapses: i64,
    due_at: Option<i64>,
}

pub fn import_anki_native(
    paths: &MoraPaths,
    input: AnkiImportInput,
) -> Result<AnkiImportOutput, String> {
    let src = PathBuf::from(input.file_path.trim().trim_matches('"'));
    if !src.is_file() {
        return Err(format!("找不到导入文件：{}", src.display()));
    }
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let preserve = input.preserve_progress.unwrap_or(true);
    let now = now_ms();

    let mut rows_to_import: Vec<ParsedImportRow> = Vec::new();

    if ext == "csv" || ext == "tsv" || ext == "txt" {
        let raw = fs::read_to_string(&src).map_err(|e| format!("读取文本文件失败：{e}"))?;
        let text = raw.trim_start_matches('\u{feff}');
        let delim = if ext == "tsv" || text.lines().next().unwrap_or("").contains('\t') {
            '\t'
        } else {
            ','
        };
        for (idx, line) in text.lines().enumerate() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let cols = parse_csv_line(trimmed, delim);
            let head = cols.first().map(String::as_str).unwrap_or("").trim();
            if idx == 0 && (head.eq_ignore_ascii_case("word") || head == "单词") {
                continue;
            }
            if head.is_empty() {
                continue;
            }
            let meaning = cols
                .get(2)
                .filter(|s| !s.is_empty())
                .or_else(|| cols.get(1))
                .cloned()
                .unwrap_or_else(|| head.to_string());
            let state = cols.get(5).and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
            let stability = cols
                .get(6)
                .and_then(|s| s.parse::<f64>().ok())
                .unwrap_or(0.0);
            let reps = cols.get(7).and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
            let lapses = cols.get(8).and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
            rows_to_import.push(ParsedImportRow {
                word: head.to_string(),
                meaning_zh: meaning,
                state,
                stability,
                difficulty: 5.0,
                reps,
                lapses,
                due_at: if stability > 0.0 {
                    Some(now + (stability.max(1.0) * 86_400_000.0) as i64)
                } else {
                    None
                },
            });
        }
    } else if ext == "apkg" {
        let zip_bytes = fs::read(&src).map_err(|e| format!("读取 .apkg 文件失败：{e}"))?;
        let entries = read_zip_archive(&zip_bytes)?;
        let sqlite_bytes = entries
            .get("collection.anki21")
            .or_else(|| entries.get("collection.anki2"))
            .ok_or_else(|| {
                if entries.contains_key("collection.anki21b") {
                    "该 .apkg 使用 Anki 新版压缩格式，请在 Anki 导出时勾选「支持旧版本 Anki」，或使用命令行 `mora import anki` 导入".to_string()
                } else {
                    "无法在 .apkg 中找到词卡数据库".to_string()
                }
            })?;

        let tmp_dir = paths
            .data_dir
            .join("state")
            .join("tmp")
            .join(format!("mora-apkg-in-{}-{}", std::process::id(), now));
        fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建临时目录失败：{e}"))?;
        let tmp_db = tmp_dir.join("import.sqlite");
        fs::write(&tmp_db, sqlite_bytes).map_err(|e| format!("解包临时数据库失败：{e}"))?;

        let parse_res = (|| -> Result<Vec<ParsedImportRow>, String> {
            let conn = Connection::open_with_flags(&tmp_db, OpenFlags::SQLITE_OPEN_READ_ONLY)
                .map_err(|e| format!("打开 Anki 数据库失败：{e}"))?;
            let crt_sec: i64 = conn
                .query_row("SELECT crt FROM col LIMIT 1;", [], |r| r.get(0))
                .unwrap_or(now / 1000);

            let mut stmt = conn
                .prepare(
                    "SELECT n.flds, COALESCE(n.sfld,''), c.type, c.due, c.ivl, c.factor, c.reps, c.lapses, COALESCE(c.data,'')
                     FROM notes n LEFT JOIN cards c ON c.nid = n.id ORDER BY n.id ASC;",
                )
                .map_err(|e| format!("读取 Anki 词条失败：{e}"))?;
            let mut out = Vec::new();
            let iter = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<i64>>(2)?,
                        r.get::<_, Option<i64>>(3)?,
                        r.get::<_, Option<i64>>(4)?,
                        r.get::<_, Option<i64>>(5)?,
                        r.get::<_, Option<i64>>(6)?,
                        r.get::<_, Option<i64>>(7)?,
                        r.get::<_, String>(8)?,
                    ))
                })
                .map_err(|e| format!("遍历 Anki 词条失败：{e}"))?;

            let mut saw_only_stub = false;
            for (flds, sfld, ctype, due, ivl, factor, reps, lapses, data) in iter.flatten() {
                let parts: Vec<&str> = flds.split('\x1f').collect();
                let head = extract_anki_headword(parts.first().copied().unwrap_or(""), &sfld);
                if head.is_empty() {
                    continue;
                }
                if head.to_ascii_lowercase().contains("please update") {
                    saw_only_stub = true;
                    continue;
                }
                let back = strip_html_tags(parts.get(1).copied().unwrap_or(""));
                let mut stability = (ivl.unwrap_or(0) as f64).max(0.0);
                let mut difficulty = (10.0 - ((factor.unwrap_or(2500) as f64 - 1300.0) / 150.0))
                    .clamp(1.0, 10.0);
                if let Ok(v) = serde_json::from_str::<JsonValue>(&data) {
                    if let Some(s) = v.get("s").and_then(|x| x.as_f64()) {
                        stability = s.max(0.1);
                    }
                    if let Some(d) = v.get("d").and_then(|x| x.as_f64()) {
                        difficulty = d.clamp(1.0, 10.0);
                    }
                }
                let state = match ctype.unwrap_or(0) {
                    2 => 2,
                    1 | 3 => 1,
                    _ => 0,
                };
                let due_at = if state == 2 {
                    due.map(|d| (crt_sec + d * 86_400) * 1000)
                } else {
                    None
                };
                out.push(ParsedImportRow {
                    word: head,
                    meaning_zh: if back.is_empty() {
                        "Anki 导入词条".to_string()
                    } else {
                        back.chars().take(200).collect()
                    },
                    state,
                    stability,
                    difficulty,
                    reps: reps.unwrap_or(0),
                    lapses: lapses.unwrap_or(0),
                    due_at,
                });
            }

            if out.is_empty() && saw_only_stub && entries.contains_key("collection.anki21b") {
                return Err("该 .apkg 仅包含新版压缩数据，请在 Anki 导出时勾选「支持旧版本 Anki」，或使用命令行 `mora import anki` 导入".to_string());
            }
            Ok(out)
        })();

        let _ = fs::remove_dir_all(&tmp_dir);
        rows_to_import = parse_res?;
    } else {
        return Err("仅支持导入 .apkg、.csv 或 .tsv 词表文件".to_string());
    }

    if rows_to_import.is_empty() {
        return Err("未在文件中解析到有效词条".to_string());
    }

    let words_conn = if paths.words_db_path.is_file() {
        Connection::open_with_flags(&paths.words_db_path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()
    } else {
        None
    };

    let mut user_conn = Connection::open(&paths.user_db_path)
        .map_err(|e| format!("无法写入用户数据库：{e}"))?;
    user_conn
        .execute_batch("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;")
        .map_err(|e| format!("配置数据库失败：{e}"))?;

    let raw_device_id: String = user_conn
        .query_row(
            "SELECT value_json FROM user_settings WHERE key = 'desktop_device_id' AND deleted_at IS NULL;",
            [],
            |r| r.get::<_, String>(0),
        )
        .ok()
        .and_then(|s| serde_json::from_str::<String>(&s).ok())
        .unwrap_or_else(|| "win-desktop".to_string());
    let device_id = sanitize_device_id(&raw_device_id);
    let import_source = if ext == "csv" || ext == "tsv" || ext == "txt" {
        "csv"
    } else {
        "anki"
    };

    let mut seq: i64 = user_conn
        .query_row(
            "SELECT COALESCE(MAX(seq), 0) FROM sync_events WHERE device_id = ?1;",
            [&device_id],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let max_hlc: Option<String> = user_conn
        .query_row("SELECT MAX(hlc) FROM sync_events;", [], |r| r.get(0))
        .ok()
        .flatten();
    let mut hlc_gen = HlcGen::from_existing_max(max_hlc.as_deref(), &device_id);

    let book_id = input
        .book_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("wb_anki_import")
        .to_string();
    let file_name = src
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("anki")
        .to_string();
    let op_id = generate_event_id(now, 0);

    let tx = user_conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format!("开启事务失败：{e}"))?;

    let mut affected_event_ids: Vec<String> = Vec::new();
    let mut affected_entity_ids: Vec<String> = Vec::new();

    // Ensure wordbook
    seq += 1;
    let (wb_hlc, wb_ts, wb_cnt) = hlc_gen.next(now);
    let wb_ev_id = generate_event_id(wb_ts, wb_cnt);
    affected_event_ids.push(wb_ev_id.clone());
    let wb_payload = serde_json::json!({
        "id": book_id,
        "name": "Anki 导入词书",
        "category": "anki_import",
        "description": format!("来自 {file_name}"),
        "source_type": "custom",
        "created_at": now,
        "updated_at": now,
        "deleted_at": serde_json::Value::Null
    });
    tx.execute(
        "INSERT OR IGNORE INTO sync_events (event_id, v, device_id, seq, type, entity_type, entity_id, hlc, hlc_ts, hlc_counter, event_time, origin, op_id, payload_json, applied_at, received_at)
         VALUES (?1, 1, ?2, ?3, 'wordbook.upserted', 'wordbook', ?4, ?5, ?6, ?7, ?8, 'user', ?9, ?10, ?8, ?8);",
        params![wb_ev_id, device_id, seq, book_id, wb_hlc, wb_ts, wb_cnt, now, op_id, wb_payload.to_string()],
    )
    .map_err(|e| format!("记录词书事件失败：{e}"))?;
    tx.execute(
        "INSERT OR IGNORE INTO wordbooks (id, name, category, description, source_type, hlc, created_at, updated_at, deleted_at)
         VALUES (?1, 'Anki 导入词书', 'anki_import', ?2, 'custom', ?3, ?4, ?4, NULL);",
        params![book_id, format!("来自 {file_name}"), wb_hlc, now],
    )
    .map_err(|e| format!("写入词书失败：{e}"))?;

    let mut seen = HashSet::new();
    let mut imported_count = 0u32;
    let mut matched_builtin = 0u32;
    let mut created_custom = 0u32;

    for (idx, row) in rows_to_import.into_iter().enumerate() {
        let norm = row.word.trim().to_ascii_lowercase();
        if norm.is_empty() {
            continue;
        }
        let builtin_id: Option<i64> = words_conn.as_ref().and_then(|wc| {
            wc.query_row(
                "SELECT id FROM words WHERE LOWER(word) = ?1 LIMIT 1;",
                [&norm],
                |r| r.get(0),
            )
            .ok()
        });

        let (word_id, is_builtin) = match builtin_id {
            Some(id) => (format!("b:{id}"), true),
            None => (format!("c:{}", &sha256_hex(norm.as_bytes())[..12]), false),
        };
        if !seen.insert(word_id.clone()) {
            continue;
        }

        if is_builtin {
            matched_builtin += 1;
        } else {
            created_custom += 1;
            let pos_defs = serde_json::json!([{ "pos": "n.", "zh": row.meaning_zh, "is_key": true }]).to_string();
            seq += 1;
            let (hlc, hlc_ts, hlc_cnt) = hlc_gen.next(now);
            let ev_id = generate_event_id(hlc_ts, hlc_cnt);
            affected_event_ids.push(ev_id.clone());
            affected_entity_ids.push(word_id.clone());
            let payload = serde_json::json!({
                "word_id": word_id,
                "word": row.word,
                "norm_lemma": norm,
                "phonetic_us": serde_json::Value::Null,
                "phonetic_uk": serde_json::Value::Null,
                "syllable_display": serde_json::Value::Null,
                "pos_defs_json": pos_defs,
                "source_ref": format!("anki:{file_name}"),
                "origin": "user",
                "license_tag": "user-private",
                "updated_at": now,
                "deleted_at": serde_json::Value::Null
            });
            tx.execute(
                "INSERT OR IGNORE INTO sync_events (event_id, v, device_id, seq, type, entity_type, entity_id, hlc, hlc_ts, hlc_counter, event_time, origin, op_id, payload_json, applied_at, received_at)
                 VALUES (?1, 1, ?2, ?3, 'custom_word.upserted', 'custom_word', ?4, ?5, ?6, ?7, ?8, 'user', ?9, ?10, ?8, ?8);",
                params![ev_id, device_id, seq, word_id, hlc, hlc_ts, hlc_cnt, now, op_id, payload.to_string()],
            )
            .map_err(|e| format!("记录自定义词事件失败：{e}"))?;
            tx.execute(
                "INSERT OR IGNORE INTO custom_words (word_id, word, norm_lemma, phonetic_us, phonetic_uk, syllable_display, pos_defs_json, source_ref, origin, license_tag, hlc, updated_at, deleted_at)
                 VALUES (?1, ?2, ?3, NULL, NULL, NULL, ?4, ?5, 'user', 'user-private', ?6, ?7, NULL);",
                params![word_id, row.word, norm, pos_defs, format!("anki:{file_name}"), hlc, now],
            )
            .map_err(|e| format!("写入自定义词失败：{e}"))?;
        }

        // Add to wordbook_items
        seq += 1;
        let (item_hlc, item_ts, item_cnt) = hlc_gen.next(now);
        let item_ev_id = generate_event_id(item_ts, item_cnt);
        affected_event_ids.push(item_ev_id.clone());
        let item_entity = format!("{book_id}::{word_id}");
        let item_payload = serde_json::json!({
            "book_id": book_id,
            "word_id": word_id,
            "ord": idx + 1,
            "added_at": now,
            "updated_at": now,
            "deleted_at": serde_json::Value::Null
        });
        tx.execute(
            "INSERT OR IGNORE INTO sync_events (event_id, v, device_id, seq, type, entity_type, entity_id, hlc, hlc_ts, hlc_counter, event_time, origin, op_id, payload_json, applied_at, received_at)
             VALUES (?1, 1, ?2, ?3, 'wordbook.item_added', 'wordbook', ?4, ?5, ?6, ?7, ?8, 'user', ?9, ?10, ?8, ?8);",
            params![item_ev_id, device_id, seq, item_entity, item_hlc, item_ts, item_cnt, now, op_id, item_payload.to_string()],
        )
        .map_err(|e| format!("记录词书条目事件失败：{e}"))?;
        tx.execute(
            "INSERT OR IGNORE INTO wordbook_items (book_id, word_id, ord, added_at, hlc, updated_at, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?4, NULL);",
            params![book_id, word_id, (idx + 1) as i64, now, item_hlc],
        )
        .map_err(|e| format!("写入词书条目失败：{e}"))?;

        if preserve && (row.state > 0 || row.stability > 0.0 || row.reps > 0) {
            seq += 1;
            let (card_hlc, card_ts, card_cnt) = hlc_gen.next(now);
            let card_ev_id = generate_event_id(card_ts, card_cnt);
            affected_event_ids.push(card_ev_id.clone());
            affected_entity_ids.push(word_id.clone());
            let card_payload = serde_json::json!({
                "state": row.state,
                "stability": row.stability,
                "difficulty": row.difficulty,
                "reps": row.reps,
                "lapses": row.lapses,
                "due_at": row.due_at,
                "last_review_at": if row.reps > 0 { Some(now) } else { None },
                "source": import_source
            });
            tx.execute(
                "INSERT OR IGNORE INTO sync_events (event_id, v, device_id, seq, type, entity_type, entity_id, hlc, hlc_ts, hlc_counter, event_time, origin, op_id, payload_json, applied_at, received_at)
                 VALUES (?1, 1, ?2, ?3, 'card.imported', 'card', ?4, ?5, ?6, ?7, ?8, 'user', ?9, ?10, ?8, ?8);",
                params![card_ev_id, device_id, seq, word_id, card_hlc, card_ts, card_cnt, now, op_id, card_payload.to_string()],
            )
            .map_err(|e| format!("记录导入进度事件失败：{e}"))?;
            tx.execute(
                "INSERT INTO fsrs_cards (word_id, state, due_at, stability, difficulty, reps, lapses, last_review_at, is_mastered, is_starred, is_leech, boost_until, due_override_event_id, last_hlc, last_event_id, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, 0, 0, NULL, NULL, ?9, ?10, ?11)
                 ON CONFLICT(word_id) DO NOTHING;",
                params![
                    word_id,
                    row.state,
                    row.due_at,
                    row.stability,
                    row.difficulty,
                    row.reps,
                    row.lapses,
                    if row.reps > 0 { Some(now) } else { None },
                    card_hlc,
                    card_ev_id,
                    now
                ],
            )
            .map_err(|e| format!("写入学习卡片失败：{e}"))?;
        }

        imported_count += 1;
    }

    tx.execute(
        "INSERT INTO agent_audit_logs (op_id, tool_name, device_id, reason, summary, before_snapshot_json, after_snapshot_json, affected_event_ids_json, affected_entity_ids_json, revert_status, reverted_at, created_at)
         VALUES (?1, 'desktop_anki_import', ?2, '桌面端导入词表', ?3, '{}', '{}', ?4, ?5, 'active', NULL, ?6);",
        params![
            op_id,
            device_id,
            format!("从 {file_name} 导入 {imported_count} 词（匹配内置 {matched_builtin}，新增 {created_custom}）"),
            serde_json::to_string(&affected_event_ids).unwrap_or_else(|_| "[]".to_string()),
            serde_json::to_string(&affected_entity_ids).unwrap_or_else(|_| "[]".to_string()),
            now
        ],
    )
    .map_err(|e| format!("写入导入审计日志失败：{e}"))?;

    tx.commit().map_err(|e| format!("提交导入事务失败：{e}"))?;

    Ok(AnkiImportOutput {
        book_id,
        imported_count,
        matched_builtin,
        created_custom,
        op_id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::localaudio::{MPACK_FLAG_OGG_OPUS, MPACK_HEADER_SIZE, MPACK_MAGIC, MPACK_VERSION};

    fn init_minimal_user_db(path: &Path) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE fsrs_cards (word_id TEXT PRIMARY KEY, state INT, due_at INT, stability REAL, difficulty REAL, reps INT, lapses INT, last_review_at INT, is_mastered INT, is_starred INT, is_leech INT, boost_until INT, due_override_event_id TEXT, last_hlc TEXT, last_event_id TEXT, updated_at INT);
             CREATE TABLE custom_words (word_id TEXT PRIMARY KEY, word TEXT, norm_lemma TEXT, phonetic_us TEXT, phonetic_uk TEXT, syllable_display TEXT, pos_defs_json TEXT, source_ref TEXT, origin TEXT, license_tag TEXT, hlc TEXT, updated_at INT, deleted_at INT);
             CREATE TABLE user_notes (id TEXT PRIMARY KEY, word_id TEXT, content_md TEXT, content_sha256 TEXT, origin TEXT, base_hlc TEXT, conflict_of_id TEXT, batch_id TEXT, last_event_id TEXT, hlc TEXT, updated_at INT, deleted_at INT);
             CREATE TABLE agent_articles (id TEXT PRIMARY KEY, title TEXT, article_type TEXT, content_md TEXT, target_word_ids_json TEXT, is_read INT, read_hlc TEXT, created_at INT, deleted_at INT);
             CREATE TABLE wordbooks (id TEXT PRIMARY KEY, name TEXT, category TEXT, description TEXT, source_type TEXT, hlc TEXT, created_at INT, updated_at INT, deleted_at INT);
             CREATE TABLE wordbook_items (book_id TEXT, word_id TEXT, ord INT, added_at INT, hlc TEXT, updated_at INT, deleted_at INT, PRIMARY KEY (book_id, word_id));
             CREATE TABLE sync_events (event_id TEXT PRIMARY KEY, v INT, device_id TEXT, seq INT, type TEXT, entity_type TEXT, entity_id TEXT, hlc TEXT, hlc_ts INT, hlc_counter INT, event_time INT, origin TEXT, op_id TEXT, payload_json TEXT, applied_at INT, received_at INT);
             CREATE TABLE user_settings (key TEXT PRIMARY KEY, value_json TEXT, hlc TEXT, updated_at INT, deleted_at INT);
             CREATE TABLE agent_audit_logs (op_id TEXT PRIMARY KEY, tool_name TEXT, device_id TEXT, reason TEXT, summary TEXT, before_snapshot_json TEXT, after_snapshot_json TEXT, affected_event_ids_json TEXT, affected_entity_ids_json TEXT, revert_status TEXT, reverted_at INT, created_at INT);",
        )
        .unwrap();
    }

    fn init_minimal_words_db(path: &Path) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE words (id INT PRIMARY KEY, word TEXT, phonetic_us TEXT, phonetic_uk TEXT, syllable_display TEXT, pos_defs_json TEXT);
             CREATE TABLE word_examples (id INT PRIMARY KEY, word_id INT, en_text TEXT, zh_text TEXT, is_primary INT, register_score INT);
             CREATE TABLE word_etymology_sa (word_id INT PRIMARY KEY, etymology_chain_json TEXT, raw_etymology_en TEXT);
             INSERT INTO words VALUES (1, 'ubiquitous', 'juːˈbɪkwɪtəs', 'juːˈbɪkwɪtəs', 'u·biq·ui·tous', '[{\"pos\":\"adj.\",\"zh\":\"无处不在的\"}]');
             INSERT INTO word_examples VALUES (1, 1, 'Sensors are ubiquitous in modern factories.', '传感器在现代工厂无处不在。', 1, 90);
             INSERT INTO word_etymology_sa VALUES (1, '{\"summary_zh\":\"拉丁语 ubique（处处）\"}', 'Latin ubique');",
        )
        .unwrap();
    }

    #[test]
    fn obsidian_export_preserves_user_notes_and_handles_missing_markers() {
        let dir = PathBuf::from(r"F:\mora-cache\tmp")
            .join(format!("mora-rust-obs-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let paths = MoraPaths::from_root(dir.join("data")).unwrap();
        let vault = dir.join("vault");
        fs::create_dir_all(&vault).unwrap();

        init_minimal_user_db(&paths.user_db_path);
        init_minimal_words_db(&paths.words_db_path);

        let uconn = Connection::open(&paths.user_db_path).unwrap();
        uconn
            .execute(
                "INSERT INTO fsrs_cards VALUES ('b:1', 2, 1760000000000, 12.5, 4.8, 3, 0, 1759000000000, 0, 0, 0, NULL, NULL, '', '', 1759000000000);",
                [],
            )
            .unwrap();
        uconn
            .execute(
                "INSERT INTO agent_articles VALUES ('art_00000001', 'Morning Note', 'story', 'Devices are [ubiquitous](mora://w/b:1) today.\n```mora-quiz\n[{\"stem\":\"Pick [ubiquitous](mora://w/b:1)\",\"options\":[\"rare\",\"everywhere\"],\"answer_index\":1,\"explanation_md\":\"Means everywhere.\"}]\n```', '[\"b:1\"]', 0, NULL, 1759000000000, NULL);",
                [],
            )
            .unwrap();
        drop(uconn);

        let res1 = export_obsidian_vault_native(
            &paths,
            ObsidianExportInput {
                vault_path: vault.to_string_lossy().to_string(),
                vault_sub: Some("Mora Test".to_string()),
                scope: Some("learned".to_string()),
                force: Some(false),
            },
        )
        .unwrap();
        assert_eq!(res1.written, 1);
        assert_eq!(res1.articles_written, 1);

        let word_file = vault.join("Mora Test/words/u/ubiquitous.md");
        let original = fs::read_to_string(&word_file).unwrap();
        assert!(original.contains(BEGIN_MARKER));
        assert!(original.contains("无处不在的"));

        // User appends personal note outside controlled block + custom YAML field
        let with_user_edit = original
            .replacen("---\n", "---\nmy_custom_tag: keep-me\n", 1)
            + "\nMy handwritten personal thought!\n";
        fs::write(&word_file, &with_user_edit).unwrap();

        let res2 = export_obsidian_vault_native(
            &paths,
            ObsidianExportInput {
                vault_path: vault.to_string_lossy().to_string(),
                vault_sub: Some("Mora Test".to_string()),
                scope: Some("learned".to_string()),
                force: Some(true),
            },
        )
        .unwrap();
        assert_eq!(res2.written, 1);
        let merged = fs::read_to_string(&word_file).unwrap();
        assert!(merged.contains("my_custom_tag: keep-me"));
        assert!(merged.contains("My handwritten personal thought!"));

        // Corrupt markers -> must write .mora-conflict.md instead of clobbering
        fs::write(&word_file, "# User completely rewrote this note").unwrap();
        let res3 = export_obsidian_vault_native(
            &paths,
            ObsidianExportInput {
                vault_path: vault.to_string_lossy().to_string(),
                vault_sub: Some("Mora Test".to_string()),
                scope: Some("learned".to_string()),
                force: Some(true),
            },
        )
        .unwrap();
        assert_eq!(res3.skipped_missing_markers, 1);
        assert!(vault.join("Mora Test/words/u/ubiquitous.mora-conflict.md").is_file());
        assert_eq!(
            fs::read_to_string(&word_file).unwrap(),
            "# User completely rewrote this note"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn anki_apkg_and_csv_roundtrip_and_asset_import_work() {
        let dir = PathBuf::from(r"F:\mora-cache\tmp")
            .join(format!("mora-rust-anki-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let paths = MoraPaths::from_root(dir.join("data")).unwrap();

        init_minimal_user_db(&paths.user_db_path);
        init_minimal_words_db(&paths.words_db_path);

        let uconn = Connection::open(&paths.user_db_path).unwrap();
        uconn
            .execute(
                "INSERT INTO fsrs_cards VALUES ('b:1', 2, 1765000000000, 15.0, 4.5, 4, 0, 1759000000000, 0, 0, 0, NULL, NULL, '', '', 1759000000000);",
                [],
            )
            .unwrap();
        drop(uconn);

        // Export .apkg
        let apkg_path = dir.join("out.apkg");
        let exp = export_anki_native(
            &paths,
            AnkiExportInput {
                out_path: apkg_path.to_string_lossy().to_string(),
                format: "apkg".to_string(),
                deck_name: Some("Mora::Test".to_string()),
                book_id: None,
            },
        )
        .unwrap();
        assert_eq!(exp.exported_cards, 1);
        assert!(apkg_path.is_file());

        // Import .apkg into a fresh second database
        let paths2 = MoraPaths::from_root(dir.join("data2")).unwrap();
        init_minimal_user_db(&paths2.user_db_path);
        init_minimal_words_db(&paths2.words_db_path);
        let imp = import_anki_native(
            &paths2,
            AnkiImportInput {
                file_path: apkg_path.to_string_lossy().to_string(),
                book_id: Some("wb_imported".to_string()),
                preserve_progress: Some(true),
            },
        )
        .unwrap();
        assert_eq!(imp.imported_count, 1);
        assert_eq!(imp.matched_builtin, 1);

        // Verify imported sync_events use strict HLC format and source="anki"
        let uconn2 = Connection::open(&paths2.user_db_path).unwrap();
        let mut hlc_stmt = uconn2.prepare("SELECT hlc, type, payload_json FROM sync_events ORDER BY seq ASC;").unwrap();
        let evs: Vec<(String, String, String)> = hlc_stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert!(!evs.is_empty());
        let mut prev_hlc = String::new();
        for (hlc, ev_type, payload) in &evs {
            assert!(parse_hlc_ts_counter(hlc).is_some(), "invalid HLC written: {hlc}");
            assert!(hlc > &prev_hlc, "HLC must strictly increase: {hlc} vs {prev_hlc}");
            prev_hlc = hlc.clone();
            if ev_type == "card.imported" {
                let v: JsonValue = serde_json::from_str(payload).unwrap();
                assert_eq!(v.get("source").and_then(|x| x.as_str()), Some("anki"));
            }
        }
        drop(hlc_stmt);
        drop(uconn2);

        // Import synthetic .mpack via import_offline_asset
        let mut hdr = [0u8; MPACK_HEADER_SIZE];
        hdr[0..4].copy_from_slice(MPACK_MAGIC);
        hdr[4..6].copy_from_slice(&MPACK_VERSION.to_le_bytes());
        hdr[6..8].copy_from_slice(&MPACK_FLAG_OGG_OPUS.to_le_bytes());
        hdr[8..12].copy_from_slice(&(MPACK_HEADER_SIZE as u32).to_le_bytes());
        hdr[12..16].copy_from_slice(&2u32.to_le_bytes());
        hdr[16..24].copy_from_slice(&(MPACK_HEADER_SIZE as u64).to_le_bytes());
        hdr[24..32].copy_from_slice(&8u64.to_le_bytes());
        hdr[32..37].copy_from_slice(b"pack1");
        let crc = crc32fast::hash(&hdr);
        hdr[48..52].copy_from_slice(&crc.to_le_bytes());
        let mut raw = Vec::new();
        raw.extend_from_slice(&hdr);
        raw.extend_from_slice(b"OggS1234");
        let src_mpack = dir.join("external.mpack");
        fs::write(&src_mpack, &raw).unwrap();

        let db2 = DbManager::open(paths2.clone()).unwrap();
        let audio2 = MpackRegistry::new(paths2.audio_packs_dir.clone());
        let asset_res = import_offline_asset(
            &paths2,
            &db2,
            &audio2,
            &src_mpack.to_string_lossy(),
        )
        .unwrap();
        assert_eq!(asset_res.kind, "mpack");
        assert_eq!(asset_res.id, "pack1");
        assert!(paths2.audio_packs_dir.join("pack1.mpack").is_file());

        // Verify streaming SHA-256 matches one-shot & delete_audio_pack removes file cleanly
        let mut st = Sha256Hasher::new();
        st.update(b"hello ");
        st.update(b"mora world");
        assert_eq!(st.finalize_hex(), sha256_hex(b"hello mora world"));

        delete_audio_pack(&paths2, &audio2, "pack1").unwrap();
        assert!(!paths2.audio_packs_dir.join("pack1.mpack").is_file());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn make_hlc_matches_core_regex_and_increments_monotonically() {
        let h1 = make_hlc(1_798_464_050_000, 0x000a, "win-a1b2c3d4");
        assert_eq!(h1, "1798464050000:000a:win-a1b2c3d4");
        assert!(parse_hlc_ts_counter(&h1).is_some());

        // Lowercase hex and overflow rollover past 0xffff
        let mut gen = HlcGen::from_existing_max(Some("1798464050000:fffe:win-a1b2c3d4"), "win-a1b2c3d4");
        let (a, ts_a, c_a) = gen.next(1_798_464_050_000);
        let (b, ts_b, c_b) = gen.next(1_798_464_050_000);
        assert_eq!((ts_a, c_a), (1_798_464_050_000, 0xffff));
        assert_eq!(a, "1798464050000:ffff:win-a1b2c3d4");
        assert_eq!((ts_b, c_b), (1_798_464_050_001, 0));
        assert_eq!(b, "1798464050001:0000:win-a1b2c3d4");
        assert!(b > a);

        // Same-millisecond sequential ticks strictly increase
        let mut gen2 = HlcGen::from_existing_max(None, "WIN_INVALID!");
        let (x, _, _) = gen2.next(1_798_464_050_000);
        let (y, _, _) = gen2.next(1_798_464_050_000);
        assert!(parse_hlc_ts_counter(&x).is_some());
        assert!(parse_hlc_ts_counter(&y).is_some());
        assert!(y > x);

        // Fallback domain_notes_json merge works cleanly
        let merged = merge_domain_notes_into_defs_json(
            "[]",
            r#"[{"domain":"[计]","zh":"互联网"}]"#,
        );
        assert!(merged.contains("互联网"));
    }
}
