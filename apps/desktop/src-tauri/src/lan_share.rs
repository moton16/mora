use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::localaudio::{is_valid_pack_id, parse_http_range, MpackRegistry};
use crate::paths::MoraPaths;

const STREAM_CHUNK_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanShareFileEntry {
    pub kind: String,
    pub id: String,
    pub name: String,
    pub size_bytes: u64,
    pub entry_count: Option<u32>,
    pub url_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanShareStatus {
    pub running: bool,
    pub host: String,
    pub port: u16,
    pub token: String,
    pub url: String,
    pub files: Vec<LanShareFileEntry>,
}

struct RunningServer {
    shutdown: Arc<AtomicBool>,
    host: String,
    port: u16,
    token: String,
    thread: Option<JoinHandle<()>>,
}

pub struct LanShareManager {
    inner: Mutex<Option<RunningServer>>,
}

impl Default for LanShareManager {
    fn default() -> Self {
        Self::new()
    }
}

impl LanShareManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }

    pub fn status(&self, paths: &MoraPaths, audio: &MpackRegistry) -> LanShareStatus {
        let files = collect_shareable_files(paths, audio);
        if let Ok(guard) = self.inner.lock() {
            if let Some(srv) = guard.as_ref() {
                if !srv.shutdown.load(Ordering::SeqCst) {
                    return LanShareStatus {
                        running: true,
                        host: srv.host.clone(),
                        port: srv.port,
                        token: srv.token.clone(),
                        url: format!("http://{}:{}", srv.host, srv.port),
                        files,
                    };
                }
            }
        }
        LanShareStatus {
            running: false,
            host: String::new(),
            port: 0,
            token: String::new(),
            url: String::new(),
            files,
        }
    }

    pub fn start(
        &self,
        paths: &MoraPaths,
        audio: &MpackRegistry,
    ) -> Result<LanShareStatus, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|e| format!("LAN share mutex poisoned: {e}"))?;

        if let Some(srv) = guard.as_ref() {
            if !srv.shutdown.load(Ordering::SeqCst) {
                return Ok(LanShareStatus {
                    running: true,
                    host: srv.host.clone(),
                    port: srv.port,
                    token: srv.token.clone(),
                    url: format!("http://{}:{}", srv.host, srv.port),
                    files: collect_shareable_files(paths, audio),
                });
            }
        }

        let listener = TcpListener::bind("0.0.0.0:0")
            .map_err(|e| format!("无法启动局域网传包服务: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("无法读取监听端口: {e}"))?
            .port();
        listener
            .set_nonblocking(true)
            .map_err(|e| format!("设置非阻塞监听失败: {e}"))?;

        let host = detect_lan_ipv4();
        let token = generate_pairing_token();
        let shutdown = Arc::new(AtomicBool::new(false));

        let srv_shutdown = Arc::clone(&shutdown);
        let srv_paths = paths.clone();
        let srv_token = token.clone();

        let handle = thread::spawn(move || {
            while !srv_shutdown.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _addr)) => {
                        let p = srv_paths.clone();
                        let t = srv_token.clone();
                        let reg_packs_dir = registry_packs_dir(&p);
                        thread::spawn(move || {
                            let req_reg = MpackRegistry::new(reg_packs_dir);
                            let _ = handle_client(stream, &p, &req_reg, &t);
                        });
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(50));
                    }
                    Err(_) => {
                        thread::sleep(Duration::from_millis(100));
                    }
                }
            }
        });

        let files = collect_shareable_files(paths, audio);
        let status = LanShareStatus {
            running: true,
            host: host.clone(),
            port,
            token: token.clone(),
            url: format!("http://{host}:{port}"),
            files,
        };

        *guard = Some(RunningServer {
            shutdown,
            host,
            port,
            token,
            thread: Some(handle),
        });

        Ok(status)
    }

    pub fn stop(&self) -> Result<(), String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|e| format!("LAN share mutex poisoned: {e}"))?;
        if let Some(mut srv) = guard.take() {
            srv.shutdown.store(true, Ordering::SeqCst);
            if let Some(t) = srv.thread.take() {
                let _ = t.join();
            }
        }
        Ok(())
    }
}

impl Drop for LanShareManager {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

fn registry_packs_dir(paths: &MoraPaths) -> PathBuf {
    paths.audio_packs_dir.clone()
}

pub fn collect_shareable_files(paths: &MoraPaths, audio: &MpackRegistry) -> Vec<LanShareFileEntry> {
    let mut files = Vec::new();
    if let Ok(meta) = fs::metadata(&paths.words_db_path) {
        if meta.is_file() && meta.len() > 0 {
            files.push(LanShareFileEntry {
                kind: "words_db".to_string(),
                id: "words.db".to_string(),
                name: "words.db".to_string(),
                size_bytes: meta.len(),
                entry_count: None,
                url_path: "/files/words.db".to_string(),
            });
        }
    }
    for pack in audio.list_installed_packs() {
        files.push(LanShareFileEntry {
            kind: "mpack".to_string(),
            id: pack.pack_id.clone(),
            name: format!("{}.mpack", pack.pack_id),
            size_bytes: pack.file_size_bytes,
            entry_count: Some(pack.entry_count),
            url_path: format!("/files/packs/{}.mpack", pack.pack_id),
        });
    }
    files
}

fn detect_lan_ipv4() -> String {
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("8.8.8.8:80").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                let ip = addr.ip();
                if ip.is_ipv4() && !ip.is_loopback() {
                    return ip.to_string();
                }
            }
        }
    }
    "127.0.0.1".to_string()
}

fn generate_pairing_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let mixed = nanos.wrapping_mul(6364136223846793005).wrapping_add(pid * 1442695040888963407);
    let code = (mixed % 900_000) as u32 + 100_000;
    format!("{code:06}")
}

fn handle_client(
    mut stream: TcpStream,
    paths: &MoraPaths,
    audio: &MpackRegistry,
    expected_token: &str,
) -> std::io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(120)));

    let mut reader = BufReader::new(stream.try_clone()?);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line)? == 0 {
        return Ok(());
    }

    let parts: Vec<&str> = request_line.trim().split_whitespace().collect();
    if parts.len() < 2 {
        return write_text_response(&mut stream, 400, "Bad Request", "Malformed HTTP request");
    }
    let method = parts[0];
    let target = parts[1];

    let mut range_header: Option<String> = None;
    let mut header_token: Option<String> = None;
    let mut line = String::new();
    loop {
        line.clear();
        let n = reader.read_line(&mut line)?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if key == "range" {
                range_header = Some(val.to_string());
            } else if key == "x-mora-token" {
                header_token = Some(val.to_string());
            }
        }
    }

    if method != "GET" && method != "HEAD" {
        return write_text_response(&mut stream, 405, "Method Not Allowed", "Only GET/HEAD allowed");
    }

    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (target, None),
    };

    let provided_token = query
        .and_then(|q| {
            q.split('&').find_map(|pair| {
                let (k, v) = pair.split_once('=')?;
                if k == "token" {
                    Some(v.to_string())
                } else {
                    None
                }
            })
        })
        .or(header_token);

    if provided_token.as_deref() != Some(expected_token) {
        return write_text_response(&mut stream, 403, "Forbidden", "配对码无效或缺失");
    }

    if path == "/manifest.json" {
        let manifest = serde_json::json!({
            "version": 1,
            "files": collect_shareable_files(paths, audio),
        });
        let body = serde_json::to_vec(&manifest).unwrap_or_default();
        let header = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            body.len()
        );
        stream.write_all(header.as_bytes())?;
        if method == "GET" {
            stream.write_all(&body)?;
        }
        return stream.flush();
    }

    if path == "/files/words.db" {
        return stream_file(
            &mut stream,
            &paths.words_db_path,
            "application/x-sqlite3",
            method == "HEAD",
            range_header.as_deref(),
        );
    }

    if let Some(rest) = path.strip_prefix("/files/packs/") {
        if rest.contains('/') || rest.contains('\\') || rest.contains("..") {
            return write_text_response(&mut stream, 400, "Bad Request", "Invalid pack filename");
        }
        let Some(pack_id) = rest.strip_suffix(".mpack") else {
            return write_text_response(&mut stream, 400, "Bad Request", "Expected .mpack file");
        };
        if !is_valid_pack_id(pack_id) {
            return write_text_response(&mut stream, 400, "Bad Request", "Invalid pack_id");
        }
        let pack_path = paths.audio_packs_dir.join(format!("{pack_id}.mpack"));
        return stream_file(
            &mut stream,
            &pack_path,
            "application/octet-stream",
            method == "HEAD",
            range_header.as_deref(),
        );
    }

    write_text_response(&mut stream, 404, "Not Found", "Resource not found")
}

fn stream_file(
    stream: &mut TcpStream,
    path: &Path,
    content_type: &str,
    head_only: bool,
    range_header: Option<&str>,
) -> std::io::Result<()> {
    let mut file = match File::open(path) {
        Ok(f) => f,
        Err(_) => return write_text_response(stream, 404, "Not Found", "File not available"),
    };
    let total_len = file.metadata()?.len();
    if total_len == 0 {
        return write_text_response(stream, 404, "Not Found", "Empty file");
    }

    let range = match parse_http_range(range_header, total_len) {
        Ok(r) => r,
        Err(()) => {
            let hdr = format!(
                "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{total_len}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
            stream.write_all(hdr.as_bytes())?;
            return stream.flush();
        }
    };

    let (status_line, start, end, content_range) = match range {
        Some((s, e)) => (
            "HTTP/1.1 206 Partial Content",
            s,
            e,
            Some(format!("Content-Range: bytes {s}-{e}/{total_len}\r\n")),
        ),
        None => ("HTTP/1.1 200 OK", 0, total_len - 1, None),
    };

    let send_len = end - start + 1;
    let mut hdr = format!(
        "{status_line}\r\nContent-Type: {content_type}\r\nAccept-Ranges: bytes\r\nContent-Length: {send_len}\r\nCache-Control: no-store\r\nConnection: close\r\n"
    );
    if let Some(cr) = content_range {
        hdr.push_str(&cr);
    }
    hdr.push_str("\r\n");
    stream.write_all(hdr.as_bytes())?;

    if head_only {
        return stream.flush();
    }

    file.seek(SeekFrom::Start(start))?;
    let mut remaining = send_len;
    let mut buf = vec![0u8; STREAM_CHUNK_BYTES];
    while remaining > 0 {
        let to_read = remaining.min(buf.len() as u64) as usize;
        let n = file.read(&mut buf[..to_read])?;
        if n == 0 {
            break;
        }
        stream.write_all(&buf[..n])?;
        remaining -= n as u64;
    }
    stream.flush()
}

fn write_text_response(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
    body: &str,
) -> std::io::Result<()> {
    let bytes = body.as_bytes();
    let header = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        bytes.len()
    );
    stream.write_all(header.as_bytes())?;
    stream.write_all(bytes)?;
    stream.flush()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::localaudio::{MPACK_FLAG_OGG_OPUS, MPACK_HEADER_SIZE, MPACK_MAGIC, MPACK_VERSION};

    fn make_synthetic_mpack(pack_id: &str, payload: &[u8]) -> Vec<u8> {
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
    fn lan_server_enforces_token_serves_manifest_and_streams_files() {
        let dir = PathBuf::from(r"F:\mora-cache\tmp")
            .join(format!("mora-rust-lan-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let paths = MoraPaths::from_root(dir.clone()).unwrap();

        fs::write(&paths.words_db_path, b"SQLite format 3\0test-words-payload").unwrap();
        let mpack_bytes = make_synthetic_mpack("demo-pack", b"OggS_DEMO_PAYLOAD_DATA_123456");
        fs::write(paths.audio_packs_dir.join("demo-pack.mpack"), &mpack_bytes).unwrap();

        let audio = MpackRegistry::new(paths.audio_packs_dir.clone());
        let manager = LanShareManager::new();
        let status = manager.start(&paths, &audio).unwrap();
        assert!(status.running);
        assert_eq!(status.token.len(), 6);
        assert_eq!(status.files.len(), 2);

        let base = format!("http://127.0.0.1:{}", status.port);

        // Reject missing token
        let unauth = ureq::get(&format!("{base}/manifest.json")).call();
        assert!(matches!(unauth, Err(ureq::Error::Status(403, _))));

        // Valid manifest
        let resp = ureq::get(&format!("{base}/manifest.json?token={}", status.token))
            .call()
            .unwrap();
        assert_eq!(resp.status(), 200);
        let raw_manifest = resp.into_string().unwrap();
        let manifest_json: serde_json::Value = serde_json::from_str(&raw_manifest).unwrap();
        assert_eq!(manifest_json["files"].as_array().unwrap().len(), 2);

        // Stream full mpack
        let mut downloaded = Vec::new();
        ureq::get(&format!(
            "{base}/files/packs/demo-pack.mpack?token={}",
            status.token
        ))
        .call()
        .unwrap()
        .into_reader()
        .read_to_end(&mut downloaded)
        .unwrap();
        assert_eq!(downloaded, mpack_bytes);

        // Stream Range slice of words.db
        let mut range_buf = Vec::new();
        let range_resp = ureq::get(&format!("{base}/files/words.db?token={}", status.token))
            .set("Range", "bytes=0-14")
            .call()
            .unwrap();
        assert_eq!(range_resp.status(), 206);
        range_resp.into_reader().read_to_end(&mut range_buf).unwrap();
        assert_eq!(&range_buf, b"SQLite format 3");

        manager.stop().unwrap();
        assert!(!manager.status(&paths, &audio).running);
        let _ = fs::remove_dir_all(&dir);
    }
}
