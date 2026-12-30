use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::http::{header, Method, Request, Response, StatusCode};

pub const MPACK_MAGIC: &[u8; 4] = b"MPK1";
pub const MPACK_VERSION: u16 = 1;
pub const MPACK_HEADER_SIZE: usize = 64;
pub const MPACK_FLAG_OGG_OPUS: u16 = 0x01;
pub const MPACK_FLAG_FOOTER_INDEX: u16 = 0x02;
pub const MPACK_FOOTER_ENTRY_SIZE: u64 = 20;
pub const MPACK_MAX_SLICE_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct MpackHeader {
    pub version: u16,
    pub flags: u16,
    pub entry_count: u32,
    pub payload_offset: u64,
    pub payload_size: u64,
    pub pack_id: String,
    pub file_size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledAudioPackInfo {
    pub pack_id: String,
    pub entry_count: u32,
    pub file_size_bytes: u64,
}

#[derive(Debug, Clone)]
struct CachedPack {
    path: PathBuf,
    header: MpackHeader,
}

pub struct MpackRegistry {
    packs_dir: Mutex<PathBuf>,
    cache: Mutex<HashMap<String, CachedPack>>,
}

impl MpackRegistry {
    pub fn new(packs_dir: PathBuf) -> Self {
        Self {
            packs_dir: Mutex::new(packs_dir),
            cache: Mutex::new(HashMap::new()),
        }
    }

    pub fn set_packs_dir(&self, new_dir: PathBuf) {
        if let Ok(mut dir_guard) = self.packs_dir.lock() {
            *dir_guard = new_dir;
        }
        self.clear_cache();
    }

    fn current_packs_dir(&self) -> PathBuf {
        self.packs_dir
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn clear_cache(&self) {
        if let Ok(mut guard) = self.cache.lock() {
            guard.clear();
        }
    }

    pub fn list_installed_packs(&self) -> Vec<InstalledAudioPackInfo> {
        let mut out = Vec::new();
        let packs_dir = self.current_packs_dir();
        let entries = match fs::read_dir(&packs_dir) {
            Ok(rd) => rd,
            Err(_) => return out,
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("mpack") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if !is_valid_pack_id(stem) {
                continue;
            }
            if let Ok(hdr) = parse_and_verify_pack_file(&path, Some(stem)) {
                out.push(InstalledAudioPackInfo {
                    pack_id: hdr.pack_id,
                    entry_count: hdr.entry_count,
                    file_size_bytes: hdr.file_size,
                });
            }
        }
        out.sort_by(|a, b| a.pack_id.cmp(&b.pack_id));
        out
    }

    fn get_or_load_pack(&self, pack_id: &str) -> Result<CachedPack, String> {
        if !is_valid_pack_id(pack_id) {
            return Err(format!("Invalid pack_id: {pack_id}"));
        }
        if let Ok(guard) = self.cache.lock() {
            if let Some(cached) = guard.get(pack_id) {
                return Ok(cached.clone());
            }
        }

        let path = self.current_packs_dir().join(format!("{pack_id}.mpack"));
        if !path.is_file() {
            return Err(format!("Audio pack not found: {}", path.display()));
        }

        let header = parse_and_verify_pack_file(&path, Some(pack_id))?;
        let cached = CachedPack { path, header };
        if let Ok(mut guard) = self.cache.lock() {
            guard.insert(pack_id.to_string(), cached.clone());
        }
        Ok(cached)
    }

    pub fn read_slice(
        &self,
        pack_id: &str,
        offset: u64,
        length: u64,
        range_start: u64,
        range_end_inclusive: u64,
    ) -> Result<Vec<u8>, String> {
        let pack = self.get_or_load_pack(pack_id)?;
        validate_slice_bounds(&pack.header, offset, length)?;

        if range_start > range_end_inclusive || range_end_inclusive >= length {
            return Err("Requested byte range out of slice bounds".to_string());
        }

        let read_len = (range_end_inclusive - range_start + 1) as usize;
        let abs_offset = offset
            .checked_add(range_start)
            .ok_or_else(|| "Absolute offset overflow".to_string())?;

        let mut file =
            File::open(&pack.path).map_err(|e| format!("Failed to open mpack file: {e}"))?;
        file.seek(SeekFrom::Start(abs_offset))
            .map_err(|e| format!("Seek failed: {e}"))?;

        let mut buf = vec![0u8; read_len];
        file.read_exact(&mut buf)
            .map_err(|e| format!("Read failed: {e}"))?;
        Ok(buf)
    }
}

pub fn is_valid_pack_id(pack_id: &str) -> bool {
    let bytes = pack_id.as_bytes();
    if bytes.is_empty() || bytes.len() > 16 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'_' || *b == b'-')
}

pub fn parse_and_verify_pack_file(
    path: &Path,
    expected_pack_id: Option<&str>,
) -> Result<MpackHeader, String> {
    let mut file = File::open(path).map_err(|e| format!("Failed to open mpack: {e}"))?;
    let file_size = file
        .metadata()
        .map_err(|e| format!("Failed to stat mpack: {e}"))?
        .len();
    if file_size < MPACK_HEADER_SIZE as u64 {
        return Err("mpack header truncated (< 64B)".to_string());
    }

    let mut hdr = [0u8; MPACK_HEADER_SIZE];
    file.read_exact(&mut hdr)
        .map_err(|e| format!("Failed to read mpack header: {e}"))?;

    parse_mpack_header(&hdr, file_size, expected_pack_id)
}

pub fn parse_mpack_header(
    hdr: &[u8; MPACK_HEADER_SIZE],
    file_size: u64,
    expected_pack_id: Option<&str>,
) -> Result<MpackHeader, String> {
    if &hdr[0..4] != MPACK_MAGIC {
        return Err("Invalid mpack magic".to_string());
    }
    let version = u16::from_le_bytes([hdr[4], hdr[5]]);
    if version != MPACK_VERSION {
        return Err(format!("Unsupported mpack version: {version}"));
    }
    let flags = u16::from_le_bytes([hdr[6], hdr[7]]);
    if (flags & MPACK_FLAG_OGG_OPUS) == 0 {
        return Err(format!("Expected Ogg Opus flag bit0=1, got {flags}"));
    }
    let header_size = u32::from_le_bytes([hdr[8], hdr[9], hdr[10], hdr[11]]);
    if header_size as usize != MPACK_HEADER_SIZE {
        return Err(format!("Unexpected header_size: {header_size}"));
    }

    let entry_count = u32::from_le_bytes([hdr[12], hdr[13], hdr[14], hdr[15]]);
    let payload_offset = u64::from_le_bytes(hdr[16..24].try_into().unwrap());
    let payload_size = u64::from_le_bytes(hdr[24..32].try_into().unwrap());

    // 16-byte NUL-padded ASCII pack_id
    let raw_id = &hdr[32..48];
    let nul_pos = raw_id.iter().position(|b| *b == 0).unwrap_or(16);
    if raw_id[nul_pos..].iter().any(|b| *b != 0) {
        return Err("Non-NUL byte after NUL terminator in pack_id".to_string());
    }
    let pack_id = std::str::from_utf8(&raw_id[..nul_pos])
        .map_err(|_| "Non-UTF8 pack_id".to_string())?
        .to_string();
    if !is_valid_pack_id(&pack_id) {
        return Err(format!("Invalid embedded pack_id: {pack_id}"));
    }
    if let Some(expected) = expected_pack_id {
        if pack_id != expected {
            return Err(format!(
                "pack_id mismatch: embedded \"{pack_id}\" != expected \"{expected}\""
            ));
        }
    }

    let stored_crc = u32::from_le_bytes([hdr[48], hdr[49], hdr[50], hdr[51]]);
    let mut crc_buf = *hdr;
    crc_buf[48..52].fill(0);
    let computed_crc = crc32fast::hash(&crc_buf);
    if computed_crc != stored_crc {
        return Err(format!(
            "mpack header CRC32 mismatch: expected 0x{stored_crc:08x}, got 0x{computed_crc:08x}"
        ));
    }

    if payload_offset < MPACK_HEADER_SIZE as u64 {
        return Err("payload_offset < 64".to_string());
    }
    let payload_end = payload_offset
        .checked_add(payload_size)
        .ok_or_else(|| "payload_offset + payload_size overflow".to_string())?;
    if payload_end > file_size {
        return Err("payload_end exceeds file_size".to_string());
    }
    if (flags & MPACK_FLAG_FOOTER_INDEX) != 0 {
        let footer_bytes = (entry_count as u64)
            .checked_mul(MPACK_FOOTER_ENTRY_SIZE)
            .ok_or_else(|| "footer size overflow".to_string())?;
        if footer_bytes > file_size - payload_end {
            return Err("footer index truncated".to_string());
        }
    }

    Ok(MpackHeader {
        version,
        flags,
        entry_count,
        payload_offset,
        payload_size,
        pack_id,
        file_size,
    })
}

pub fn validate_slice_bounds(
    header: &MpackHeader,
    offset: u64,
    length: u64,
) -> Result<(), String> {
    let payload_end = header
        .payload_offset
        .checked_add(header.payload_size)
        .ok_or_else(|| "payload_end overflow".to_string())?;

    if length == 0
        || length > MPACK_MAX_SLICE_BYTES
        || offset < header.payload_offset
        || offset > payload_end
        || length > payload_end - offset
    {
        return Err(format!(
            "Slice [{offset}, +{length}) outside [{}, {payload_end})",
            header.payload_offset
        ));
    }
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
pub struct ParsedMpackPath {
    pub pack_id: String,
    pub offset: u64,
    pub length: u64,
}

pub fn parse_mpack_path(raw_path: &str) -> Result<ParsedMpackPath, String> {
    if raw_path.contains("..")
        || raw_path.contains('\\')
        || raw_path.contains('?')
        || raw_path.contains('#')
    {
        return Err("Forbidden characters in localaudio path".to_string());
    }
    let trimmed = raw_path.trim_start_matches('/');
    let parts: Vec<&str> = trimmed.split('/').collect();
    if parts.len() != 4 || parts[0] != "mpack" {
        return Err(format!("Malformed localaudio path: {raw_path}"));
    }
    let pack_id = parts[1];
    if !is_valid_pack_id(pack_id) {
        return Err(format!("Invalid pack_id: {pack_id}"));
    }
    let offset = parts[2]
        .parse::<u64>()
        .map_err(|_| "Invalid offset".to_string())?;
    let length = parts[3]
        .parse::<u64>()
        .map_err(|_| "Invalid length".to_string())?;
    if offset < MPACK_HEADER_SIZE as u64 || length == 0 || length > MPACK_MAX_SLICE_BYTES {
        return Err("Slice offset/length out of allowed limits".to_string());
    }
    Ok(ParsedMpackPath {
        pack_id: pack_id.to_string(),
        offset,
        length,
    })
}

/// Parses an HTTP `Range` header against a slice of `total_len` bytes.
/// Returns `Ok(Some((start, end_inclusive)))` for valid single byte ranges,
/// `Ok(None)` when absent, and `Err(())` for unsatisfiable/malformed ranges (HTTP 416).
pub fn parse_http_range(header_val: Option<&str>, total_len: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(raw) = header_val else {
        return Ok(None);
    };
    if total_len == 0 {
        return Err(());
    }
    let trimmed = raw.trim();
    let Some(spec) = trimmed.strip_prefix("bytes=") else {
        return Err(());
    };
    // Take first range specifier; reject empty
    let first = spec.split(',').next().unwrap_or("").trim();
    let Some((start_str, end_str)) = first.split_once('-') else {
        return Err(());
    };

    if start_str.is_empty() {
        // Suffix byte range: bytes=-N
        let suffix = end_str.parse::<u64>().map_err(|_| ())?;
        if suffix == 0 {
            return Err(());
        }
        let clamped = suffix.min(total_len);
        let start = total_len - clamped;
        return Ok(Some((start, total_len - 1)));
    }

    let start = start_str.parse::<u64>().map_err(|_| ())?;
    if start >= total_len {
        return Err(());
    }

    let end = if end_str.is_empty() {
        total_len - 1
    } else {
        let parsed_end = end_str.parse::<u64>().map_err(|_| ())?;
        if parsed_end < start {
            return Err(());
        }
        parsed_end.min(total_len - 1)
    };

    Ok(Some((start, end)))
}

fn plain_error_response(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(msg.as_bytes().to_vec())
        .unwrap()
}

/// Handles `http://localaudio.localhost/mpack/{pack_id}/{offset}/{length}` with full HTTP 206 Range support.
pub fn handle_localaudio_request(
    registry: &MpackRegistry,
    request: Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    if request.method() == Method::OPTIONS {
        return Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
            .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range, Content-Type")
            .body(Vec::new())
            .unwrap();
    }

    if request.method() != Method::GET && request.method() != Method::HEAD {
        return plain_error_response(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed");
    }

    let parsed = match parse_mpack_path(request.uri().path()) {
        Ok(p) => p,
        Err(e) => return plain_error_response(StatusCode::BAD_REQUEST, &e),
    };

    let range_header = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok());

    let range_res = match parse_http_range(range_header, parsed.length) {
        Ok(r) => r,
        Err(()) => {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{}", parsed.length))
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .body(Vec::new())
                .unwrap();
        }
    };

    let (status, start, end, content_range) = match range_res {
        Some((s, e)) => (
            StatusCode::PARTIAL_CONTENT,
            s,
            e,
            Some(format!("bytes {s}-{e}/{}", parsed.length)),
        ),
        None => (StatusCode::OK, 0, parsed.length - 1, None),
    };

    let content_len = end - start + 1;
    let body = if request.method() == Method::HEAD {
        // Still validate pack existence & slice bounds for HEAD
        match registry.get_or_load_pack(&parsed.pack_id) {
            Ok(pack) => {
                if let Err(e) = validate_slice_bounds(&pack.header, parsed.offset, parsed.length) {
                    return plain_error_response(StatusCode::BAD_REQUEST, &e);
                }
                Vec::new()
            }
            Err(e) => return plain_error_response(StatusCode::NOT_FOUND, &e),
        }
    } else {
        match registry.read_slice(&parsed.pack_id, parsed.offset, parsed.length, start, end) {
            Ok(bytes) => bytes,
            Err(e) => {
                let code = if e.contains("not found") {
                    StatusCode::NOT_FOUND
                } else {
                    StatusCode::BAD_REQUEST
                };
                return plain_error_response(code, &e);
            }
        }
    };

    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "audio/ogg")
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, content_len.to_string())
        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");

    if let Some(cr) = content_range {
        builder = builder.header(header::CONTENT_RANGE, cr);
    }

    builder.body(body).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn build_synthetic_mpack(pack_id: &str, payload: &[u8]) -> Vec<u8> {
        let mut hdr = [0u8; MPACK_HEADER_SIZE];
        hdr[0..4].copy_from_slice(MPACK_MAGIC);
        hdr[4..6].copy_from_slice(&MPACK_VERSION.to_le_bytes());
        hdr[6..8].copy_from_slice(&MPACK_FLAG_OGG_OPUS.to_le_bytes());
        hdr[8..12].copy_from_slice(&(MPACK_HEADER_SIZE as u32).to_le_bytes());
        hdr[12..16].copy_from_slice(&1u32.to_le_bytes());
        hdr[16..24].copy_from_slice(&(MPACK_HEADER_SIZE as u64).to_le_bytes());
        hdr[24..32].copy_from_slice(&(payload.len() as u64).to_le_bytes());
        hdr[32..32 + pack_id.len()].copy_from_slice(pack_id.as_bytes());
        let crc = crc32fast::hash(&hdr);
        hdr[48..52].copy_from_slice(&crc.to_le_bytes());

        let mut out = Vec::with_capacity(MPACK_HEADER_SIZE + payload.len());
        out.extend_from_slice(&hdr);
        out.extend_from_slice(payload);
        out
    }

    #[test]
    fn serves_200_206_range_and_416_on_mpack_slice() {
        let dir = PathBuf::from(r"F:\mora-cache\tmp")
            .join(format!("mora-rust-mpack-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let payload = b"OggS_0123456789_MORA_TEST_AUDIO_SLICE";
        let file_bytes = build_synthetic_mpack("test-pack", payload);
        let pack_path = dir.join("test-pack.mpack");
        let mut f = File::create(&pack_path).unwrap();
        f.write_all(&file_bytes).unwrap();

        let registry = MpackRegistry::new(dir.clone());
        let packs = registry.list_installed_packs();
        assert_eq!(packs.len(), 1);
        assert_eq!(packs[0].pack_id, "test-pack");

        // 200 OK full slice
        let req_full = Request::builder()
            .method(Method::GET)
            .uri(format!(
                "http://localaudio.localhost/mpack/test-pack/64/{}",
                payload.len()
            ))
            .body(Vec::new())
            .unwrap();
        let resp_full = handle_localaudio_request(&registry, req_full);
        assert_eq!(resp_full.status(), StatusCode::OK);
        assert_eq!(resp_full.body().as_slice(), payload);

        // 206 Partial Content Range
        let req_range = Request::builder()
            .method(Method::GET)
            .uri(format!(
                "http://localaudio.localhost/mpack/test-pack/64/{}",
                payload.len()
            ))
            .header(header::RANGE, "bytes=5-14")
            .body(Vec::new())
            .unwrap();
        let resp_range = handle_localaudio_request(&registry, req_range);
        assert_eq!(resp_range.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            resp_range.headers().get(header::CONTENT_RANGE).unwrap(),
            &format!("bytes 5-14/{}", payload.len())
        );
        assert_eq!(resp_range.body().as_slice(), &payload[5..=14]);

        // 416 Range Not Satisfiable
        let req_oob = Request::builder()
            .method(Method::GET)
            .uri(format!(
                "http://localaudio.localhost/mpack/test-pack/64/{}",
                payload.len()
            ))
            .header(header::RANGE, "bytes=999-1000")
            .body(Vec::new())
            .unwrap();
        let resp_oob = handle_localaudio_request(&registry, req_oob);
        assert_eq!(resp_oob.status(), StatusCode::RANGE_NOT_SATISFIABLE);

        // Reject path traversal
        let req_bad = Request::builder()
            .method(Method::GET)
            .uri("http://localaudio.localhost/mpack/../secret/64/10")
            .body(Vec::new())
            .unwrap();
        let resp_bad = handle_localaudio_request(&registry, req_bad);
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn verifies_real_ky_cet6_mpack_when_present() {
        let dir = PathBuf::from(r"D:\MoraData\audio\packs");
        let pack_file = dir.join("ky-cet6-v1.mpack");
        if !pack_file.is_file() {
            return;
        }
        let registry = MpackRegistry::new(dir);
        let packs = registry.list_installed_packs();
        let found = packs.iter().find(|p| p.pack_id == "ky-cet6-v1");
        assert!(found.is_some(), "ky-cet6-v1.mpack must pass MPK1 CRC32 verification");
        assert!(found.unwrap().entry_count >= 25_000);
    }
}
