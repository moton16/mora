use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

use crate::paths::{is_on_system_drive, MoraPaths};
use crate::secrets;

const MCP_TOKEN_KEY: &str = "mcp_http_token";
pub const DEFAULT_MCP_HTTP_PORT: u16 = 38417;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredMcpServer {
    pub kind: String, // "exe" | "node_script"
    pub path: String,
    pub node_available: bool,
    pub node_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpTokenOutput {
    pub token: String,
    pub created: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpStatusOutput {
    pub data_dir: String,
    pub words_db_exists: bool,
    pub user_db_exists: bool,
    pub audit_log_count: i64,
    pub last_audit_at_ms: Option<i64>,
    pub last_audit_tool: Option<String>,
    pub article_count: i64,
    pub has_token: bool,
    pub discovered_server: Option<DiscoveredMcpServer>,
    pub http_running: bool,
    pub http_port: Option<u16>,
    pub http_url: Option<String>,
    pub http_pid: Option<u32>,
    pub http_last_error: Option<String>,
}

struct ManagedHttpProc {
    child: Child,
    port: u16,
}

#[derive(Default)]
struct McpInner {
    proc: Option<ManagedHttpProc>,
    last_error: Option<String>,
}

pub struct McpHttpManager {
    inner: Mutex<McpInner>,
}

impl Default for McpHttpManager {
    fn default() -> Self {
        Self::new()
    }
}

impl McpHttpManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(McpInner::default()),
        }
    }

    fn refresh_running_state(inner: &mut McpInner) {
        if let Some(ref mut proc_info) = inner.proc {
            if let Ok(Some(status)) = proc_info.child.try_wait() {
                inner.last_error = if status.success() {
                    None
                } else {
                    Some(format!("本地 MCP HTTP 服务已退出（状态：{status}）"))
                };
                inner.proc = None;
            }
        }
    }

    pub fn start(&self, paths: &MoraPaths, port: Option<u16>) -> Result<McpStatusOutput, String> {
        let target_port = port.unwrap_or(DEFAULT_MCP_HTTP_PORT);
        if target_port < 1024 {
            return Err("本地 MCP 端口需在 1024–65535 之间".to_string());
        }

        let mut inner = self
            .inner
            .lock()
            .map_err(|e| format!("MCP 管理器锁异常：{e}"))?;
        Self::refresh_running_state(&mut inner);
        if let Some(ref p) = inner.proc {
            if p.port == target_port {
                drop(inner);
                return Ok(self.status(paths));
            }
            return Err(format!(
                "本地 MCP HTTP 已在端口 {} 运行，请先停止后再切换端口",
                p.port
            ));
        }

        let server = discover_mcp_server().ok_or_else(|| {
            "未找到 mora-mcp 可执行体或 packages/agent-bridge/dist/mcp/index.js，请先构建 agent-bridge".to_string()
        })?;
        let token_out = get_or_create_mcp_token()?;

        let mut cmd = if server.kind == "exe" {
            Command::new(&server.path)
        } else {
            let node = server
                .node_path
                .clone()
                .ok_or_else(|| "未检测到可用的 Node.js 运行时，无法托管脚本版 MCP 服务".to_string())?;
            let mut c = Command::new(node);
            c.arg(&server.path);
            c
        };

        cmd.arg("--http")
            .arg("--port")
            .arg(target_port.to_string())
            .arg("--data-dir")
            .arg(&paths.data_dir)
            .env("MORA_DATA_DIR", &paths.data_dir)
            .env("MORA_MCP_TOKEN", &token_out.token)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());

        if is_on_system_drive(&paths.data_dir) {
            cmd.arg("--allow-system-drive");
            cmd.env("MORA_ALLOW_SYSTEM_DRIVE", "1");
        }

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动本地 MCP HTTP 服务失败：{e}"))?;

        thread::sleep(Duration::from_millis(180));
        if let Ok(Some(exit)) = child.try_wait() {
            let msg = format!("本地 MCP HTTP 启动后立即退出（状态：{exit}）");
            inner.last_error = Some(msg.clone());
            return Err(msg);
        }

        inner.last_error = None;
        inner.proc = Some(ManagedHttpProc {
            child,
            port: target_port,
        });
        drop(inner);
        Ok(self.status(paths))
    }

    pub fn stop(&self, paths: &MoraPaths) -> Result<McpStatusOutput, String> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|e| format!("MCP 管理器锁异常：{e}"))?;
        if let Some(mut proc_info) = inner.proc.take() {
            let _ = proc_info.child.kill();
            let _ = proc_info.child.wait();
        }
        inner.last_error = None;
        drop(inner);
        Ok(self.status(paths))
    }

    pub fn status(&self, paths: &MoraPaths) -> McpStatusOutput {
        let (http_running, http_port, http_pid, http_last_error) = match self.inner.lock() {
            Ok(mut inner) => {
                Self::refresh_running_state(&mut inner);
                if let Some(ref p) = inner.proc {
                    (true, Some(p.port), Some(p.child.id()), None)
                } else {
                    (false, None, None, inner.last_error.clone())
                }
            }
            Err(_) => (false, None, None, Some("MCP 状态锁异常".to_string())),
        };

        let (audit_log_count, last_audit_at_ms, last_audit_tool, article_count) =
            read_agent_db_stats(&paths.user_db_path);
        let has_token = secrets::has_secret(MCP_TOKEN_KEY).unwrap_or(false);

        McpStatusOutput {
            data_dir: paths.data_dir.to_string_lossy().to_string(),
            words_db_exists: paths.words_db_path.is_file(),
            user_db_exists: paths.user_db_path.is_file(),
            audit_log_count,
            last_audit_at_ms,
            last_audit_tool,
            article_count,
            has_token,
            discovered_server: discover_mcp_server(),
            http_running,
            http_port,
            http_url: http_port.map(|p| format!("http://127.0.0.1:{p}/mcp")),
            http_pid,
            http_last_error,
        }
    }
}

impl Drop for McpHttpManager {
    fn drop(&mut self) {
        if let Ok(mut inner) = self.inner.lock() {
            if let Some(mut proc_info) = inner.proc.take() {
                let _ = proc_info.child.kill();
                let _ = proc_info.child.wait();
            }
        }
    }
}

fn generate_secure_token_hex() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    #[cfg(windows)]
    {
        #[link(name = "bcrypt")]
        extern "system" {
            fn BCryptGenRandom(
                hAlgorithm: *mut std::ffi::c_void,
                pbBuffer: *mut u8,
                cbBuffer: u32,
                dwFlags: u32,
            ) -> i32;
        }
        const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
        // SAFETY: valid stack buffer with matching byte length.
        let status = unsafe {
            BCryptGenRandom(
                std::ptr::null_mut(),
                bytes.as_mut_ptr(),
                bytes.len() as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status != 0 {
            return Err(format!("生成安全随机令牌失败（NTSTATUS 0x{status:08x}）"));
        }
    }
    #[cfg(not(windows))]
    {
        use std::io::Read;
        let mut f = std::fs::File::open("/dev/urandom")
            .map_err(|e| format!("读取系统随机源失败：{e}"))?;
        f.read_exact(&mut bytes)
            .map_err(|e| format!("生成随机令牌失败：{e}"))?;
    }

    let mut hex = String::with_capacity(64);
    for b in bytes {
        hex.push_str(&format!("{b:02x}"));
    }
    Ok(hex)
}

pub fn get_or_create_mcp_token() -> Result<McpTokenOutput, String> {
    if let Some(existing) = secrets::get_secret(MCP_TOKEN_KEY)? {
        if !existing.trim().is_empty() {
            return Ok(McpTokenOutput {
                token: existing,
                created: false,
            });
        }
    }
    let fresh = generate_secure_token_hex()?;
    secrets::set_secret(MCP_TOKEN_KEY, &fresh)?;
    Ok(McpTokenOutput {
        token: fresh,
        created: true,
    })
}

pub fn reset_mcp_token() -> Result<McpTokenOutput, String> {
    let fresh = generate_secure_token_hex()?;
    secrets::set_secret(MCP_TOKEN_KEY, &fresh)?;
    Ok(McpTokenOutput {
        token: fresh,
        created: true,
    })
}

fn find_node_executable() -> Option<String> {
    let mut cmd = Command::new(if cfg!(windows) { "where" } else { "which" });
    cmd.arg("node").stdin(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    stdout
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && Path::new(line).is_file())
        .map(|s| s.to_string())
}

fn discover_mcp_server() -> Option<DiscoveredMcpServer> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            roots.push(parent.to_path_buf());
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        roots.push(cwd);
    }

    // 1. Standalone sidecar binary or bundled single-file script adjacent to exe
    for root in &roots {
        for exe_name in ["mora-mcp.exe", "mora-mcp"] {
            let candidate = root.join(exe_name);
            if candidate.is_file() {
                return Some(DiscoveredMcpServer {
                    kind: "exe".to_string(),
                    path: candidate.to_string_lossy().to_string(),
                    node_available: false,
                    node_path: None,
                });
            }
        }
        for rel in [
            "resources/mora-mcp.mjs",
            "resources/mora-mcp.js",
            "mora-mcp.mjs",
            "mora-mcp.js",
        ] {
            let candidate = root.join(rel);
            if candidate.is_file() {
                let node_path = find_node_executable();
                return Some(DiscoveredMcpServer {
                    kind: "node_script".to_string(),
                    path: candidate.to_string_lossy().to_string(),
                    node_available: node_path.is_some(),
                    node_path,
                });
            }
        }
    }

    // 2. Monorepo dev/build output: packages/agent-bridge/dist/mcp/index.js
    for root in &roots {
        let mut cur = Some(root.as_path());
        for _ in 0..7 {
            let Some(dir) = cur else {
                break;
            };
            let candidate = dir
                .join("packages")
                .join("agent-bridge")
                .join("dist")
                .join("mcp")
                .join("index.js");
            if candidate.is_file() {
                let node_path = find_node_executable();
                return Some(DiscoveredMcpServer {
                    kind: "node_script".to_string(),
                    path: candidate.to_string_lossy().to_string(),
                    node_available: node_path.is_some(),
                    node_path,
                });
            }
            cur = dir.parent();
        }
    }
    None
}

fn read_agent_db_stats(user_db_path: &Path) -> (i64, Option<i64>, Option<String>, i64) {
    if !user_db_path.is_file() {
        return (0, None, None, 0);
    }
    let Ok(conn) = Connection::open_with_flags(user_db_path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return (0, None, None, 0);
    };

    let has_audit = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_audit_logs' LIMIT 1;",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    let (audit_count, last_at, last_tool) = if has_audit {
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM agent_audit_logs;", [], |r| r.get(0))
            .unwrap_or(0);
        let latest = conn
            .query_row(
                "SELECT created_at, tool_name FROM agent_audit_logs ORDER BY created_at DESC LIMIT 1;",
                [],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .ok();
        match latest {
            Some((ts, tool)) => (count, Some(ts), Some(tool)),
            None => (count, None, None),
        }
    } else {
        (0, None, None)
    };

    let has_articles = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_articles' LIMIT 1;",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    let article_count = if has_articles {
        conn.query_row(
            "SELECT COUNT(*) FROM agent_articles WHERE deleted_at IS NULL;",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0)
    } else {
        0
    };

    (audit_count, last_at, last_tool, article_count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_64_char_hex_random_tokens() {
        let t1 = generate_secure_token_hex().unwrap();
        let t2 = generate_secure_token_hex().unwrap();
        assert_eq!(t1.len(), 64);
        assert_eq!(t2.len(), 64);
        assert_ne!(t1, t2);
        assert!(t1.bytes().all(|b| b.is_ascii_hexdigit()));
    }
}
