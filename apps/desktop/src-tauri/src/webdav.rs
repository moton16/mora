use std::collections::HashMap;
use std::io::{Read, Write};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};

use crate::secrets;

const ALLOWED_METHODS: [&str; 7] = ["OPTIONS", "PROPFIND", "MKCOL", "HEAD", "GET", "PUT", "DELETE"];
const MAX_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavRequestInput {
    pub base_url: String,
    pub path: String,
    pub method: String,
    pub username: String,
    #[serde(default)]
    pub password_override: Option<String>,
    #[serde(default)]
    pub use_stored_password: bool,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body_text: Option<String>,
    #[serde(default)]
    pub body_base64: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavResponseOutput {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body_base64: String,
}

pub fn execute_webdav_request(input: WebDavRequestInput) -> Result<WebDavResponseOutput, String> {
    let method = input.method.to_ascii_uppercase();
    if !ALLOWED_METHODS.contains(&method.as_str()) {
        return Err(format!("Unsupported WebDAV HTTP method: {method}"));
    }

    let base = input.base_url.trim().trim_end_matches('/');
    if !(base.starts_with("https://") || base.starts_with("http://")) {
        return Err("WebDAV server URL must start with https:// or http://".to_string());
    }

    let clean_path = input.path.trim_start_matches('/');
    let full_url = if clean_path.is_empty() {
        format!("{base}/")
    } else {
        format!("{base}/{clean_path}")
    };

    let password = if let Some(pw) = input.password_override.filter(|s| !s.is_empty()) {
        pw
    } else if input.use_stored_password {
        secrets::get_secret("webdav_password")?.unwrap_or_default()
    } else {
        String::new()
    };

    let auth_raw = format!("{}:{}", input.username.trim(), password);
    let auth_header = format!("Basic {}", BASE64.encode(auth_raw.as_bytes()));

    let timeout = Duration::from_millis(input.timeout_ms.unwrap_or(15_000).clamp(1_000, 60_000));
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(timeout)
        .timeout_read(timeout)
        .timeout_write(timeout)
        .redirects(3)
        .build();

    let mut req = agent
        .request(&method, &full_url)
        .set("Authorization", &auth_header)
        .set("Accept-Encoding", "identity");

    for (k, v) in &input.headers {
        if k.eq_ignore_ascii_case("authorization") {
            continue;
        }
        req = req.set(k, v);
    }

    let response_result = if let Some(b64) = input.body_base64 {
        let bytes = BASE64
            .decode(b64)
            .map_err(|e| format!("Invalid bodyBase64 payload: {e}"))?;
        req.send_bytes(&bytes)
    } else if let Some(text) = input.body_text {
        req.send_string(&text)
    } else {
        req.call()
    };

    let resp = match response_result {
        Ok(r) => r,
        Err(ureq::Error::Status(_, r)) => r,
        Err(ureq::Error::Transport(t)) => {
            return Err(format!("Network error: {t}"));
        }
    };

    let status = resp.status();
    let mut out_headers = HashMap::new();
    for name in resp.headers_names() {
        if let Some(val) = resp.header(&name) {
            out_headers.insert(name.to_ascii_lowercase(), val.to_string());
        }
    }

    let mut body_bytes = Vec::new();
    if method != "HEAD" && status != 204 && status != 304 {
        resp.into_reader()
            .take(MAX_RESPONSE_BYTES)
            .read_to_end(&mut body_bytes)
            .map_err(|e| format!("Failed reading WebDAV response body: {e}"))?;
    }

    Ok(WebDavResponseOutput {
        status,
        headers: out_headers,
        body_base64: BASE64.encode(&body_bytes),
    })
}

pub fn gzip_compress_b64(raw_b64: &str) -> Result<String, String> {
    let raw = BASE64
        .decode(raw_b64)
        .map_err(|e| format!("Invalid raw base64: {e}"))?;
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(&raw)
        .map_err(|e| format!("Gzip compress error: {e}"))?;
    let gz = encoder
        .finish()
        .map_err(|e| format!("Gzip finish error: {e}"))?;
    Ok(BASE64.encode(&gz))
}

pub fn gzip_decompress_b64(gz_b64: &str) -> Result<String, String> {
    let gz = BASE64
        .decode(gz_b64)
        .map_err(|e| format!("Invalid gzip base64: {e}"))?;
    let mut decoder = GzDecoder::new(&gz[..]);
    let mut out = Vec::new();
    decoder
        .read_to_end(&mut out)
        .map_err(|e| format!("Gzip decompress error: {e}"))?;
    Ok(BASE64.encode(&out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gzip_roundtrip_matches_rfc1952() {
        let original = b"{\"v\":1,\"event_id\":\"test\"}\n";
        let gz_b64 = gzip_compress_b64(&BASE64.encode(original)).unwrap();
        let gz_bytes = BASE64.decode(&gz_b64).unwrap();
        assert_eq!(&gz_bytes[0..2], &[0x1f, 0x8b], "must produce RFC 1952 gzip header");
        let raw_b64 = gzip_decompress_b64(&gz_b64).unwrap();
        assert_eq!(BASE64.decode(&raw_b64).unwrap(), original);
    }
}
