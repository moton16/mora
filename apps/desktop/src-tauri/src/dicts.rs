use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

use crate::paths::MoraPaths;

const MAX_DICT_JSON_BYTES: u64 = 50 * 1024 * 1024;
const MAX_LOOKUP_HITS_PER_DICT: usize = 8;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDictInfo {
    pub id: String,
    pub name: String,
    pub format: String, // "mora_json" | "dsl" | "stardict" | "mdx"
    pub entry_count: u64,
    pub file_size_bytes: u64,
    pub source_file_name: String,
    pub imported_at_ms: i64,
    pub lookup_supported: bool,
    pub license_note: String,
    pub data_file: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDictDefinition {
    pub pos: Option<String>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDictLookupHit {
    pub dict_id: String,
    pub dict_name: String,
    pub format: String,
    pub headword: String,
    pub definitions: Vec<LocalDictDefinition>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveLocalDictOutput {
    pub id: String,
    pub removed: bool,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn is_valid_dict_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.is_empty() || bytes.len() > 48 {
        return false;
    }
    (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-' || *b == b'_')
}

fn sanitize_dict_id(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
        if out.len() >= 32 {
            break;
        }
    }
    let trimmed = out.trim_matches(['-', '_']).to_string();
    let suffix = (now_ms() % 1_000_000).abs();
    if trimmed.is_empty() {
        format!("dict-{suffix}")
    } else {
        let base = if trimmed.as_bytes()[0].is_ascii_alphanumeric() {
            trimmed
        } else {
            format!("d-{trimmed}")
        };
        format!("{base}-{suffix}")
    }
}

fn read_text_with_bom(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| format!("读取词典文件失败：{e}"))?;
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return Ok(String::from_utf16_lossy(&u16s));
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return Ok(String::from_utf16_lossy(&u16s));
    }
    String::from_utf8(bytes)
        .map(|s| s.trim_start_matches('\u{feff}').to_string())
        .map_err(|_| "词典文本不是有效的 UTF-8 或 UTF-16 编码".to_string())
}

fn inspect_mdx_header(path: &Path) -> Result<(Option<String>, bool), String> {
    let mut f = File::open(path).map_err(|e| format!("打开 MDX 文件失败：{e}"))?;
    let mut len_buf = [0u8; 4];
    f.read_exact(&mut len_buf)
        .map_err(|_| "MDX 文件头不完整".to_string())?;
    let hdr_bytes_len = u32::from_be_bytes(len_buf) as usize;
    if hdr_bytes_len == 0 || hdr_bytes_len > 2 * 1024 * 1024 || hdr_bytes_len % 2 != 0 {
        return Err("无效的 MDX 文件头格式".to_string());
    }
    let mut hdr_raw = vec![0u8; hdr_bytes_len];
    f.read_exact(&mut hdr_raw)
        .map_err(|_| "读取 MDX 文件头失败".to_string())?;
    let u16s: Vec<u16> = hdr_raw
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    let xml = String::from_utf16_lossy(&u16s);

    let encrypted = extract_xml_attr(&xml, "Encrypted")
        .map(|v| {
            let trimmed = v.trim();
            !trimmed.is_empty() && trimmed != "0" && !trimmed.eq_ignore_ascii_case("no")
        })
        .unwrap_or(false);
    let title = extract_xml_attr(&xml, "Title").filter(|s| !s.trim().is_empty());
    Ok((title, encrypted))
}

fn extract_xml_attr(xml: &str, attr: &str) -> Option<String> {
    let needle = format!("{attr}=\"");
    let start = xml.find(&needle)? + needle.len();
    let end = xml[start..].find('"')?;
    Some(xml[start..start + end].to_string())
}

fn parse_stardict_ifo(text: &str) -> (Option<String>, u64, u32) {
    let mut bookname = None;
    let mut wordcount = 0u64;
    let mut idx_offset_bits = 32u32;
    for line in text.lines() {
        if let Some(v) = line.strip_prefix("bookname=") {
            let t = v.trim();
            if !t.is_empty() {
                bookname = Some(t.to_string());
            }
        } else if let Some(v) = line.strip_prefix("wordcount=") {
            wordcount = v.trim().parse::<u64>().unwrap_or(0);
        } else if let Some(v) = line.strip_prefix("idxoffsetbits=") {
            idx_offset_bits = v.trim().parse::<u32>().unwrap_or(32);
        }
    }
    (bookname, wordcount, idx_offset_bits)
}

fn strip_dsl_tags(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_tag = false;
    let mut escaped = false;
    for ch in raw.chars() {
        if escaped {
            out.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if ch == '[' {
            in_tag = true;
            continue;
        }
        if ch == ']' {
            in_tag = false;
            continue;
        }
        if !in_tag {
            out.push(ch);
        }
    }
    out.trim().to_string()
}

fn count_dsl_headwords(path: &Path) -> Result<u64, String> {
    let text = read_text_with_bom(path)?;
    let mut count = 0u64;
    let mut prev_was_headword = false;
    for line in text.lines() {
        if line.is_empty() || line.starts_with('#') {
            prev_was_headword = false;
            continue;
        }
        let is_def = line.starts_with(' ') || line.starts_with('\t');
        if !is_def {
            if !prev_was_headword {
                count += 1;
            }
            prev_was_headword = true;
        } else {
            prev_was_headword = false;
        }
    }
    Ok(count)
}

fn is_valid_mora_dict_pack_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.len() < 2 || bytes.len() > 64 {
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

fn check_opt_str_len(
    obj: &serde_json::Map<String, JsonValue>,
    key: &str,
    min_chars: usize,
    max_chars: usize,
    ctx: &str,
) -> Result<Option<String>, String> {
    let Some(val) = obj.get(key) else {
        return Ok(None);
    };
    if val.is_null() {
        return Err(format!("INVALID_FORMAT: {ctx}.{key} 必须是字符串"));
    }
    let s = val
        .as_str()
        .ok_or_else(|| format!("INVALID_FORMAT: {ctx}.{key} 必须是字符串"))?;
    let len = s.chars().count();
    if len < min_chars || len > max_chars {
        return Err(format!(
            "INVALID_FORMAT: {ctx}.{key} 长度须在 {min_chars}–{max_chars} 之间"
        ));
    }
    Ok(Some(s.to_string()))
}

fn validate_and_count_mora_json(text: &str) -> Result<(String, Option<String>, u64), String> {
    let val: JsonValue =
        serde_json::from_str(text).map_err(|e| format!("INVALID_FORMAT: 词典 JSON 解析失败：{e}"))?;
    let obj = val
        .as_object()
        .ok_or_else(|| "INVALID_FORMAT: 词典 JSON 根节点必须是对象".to_string())?;

    if obj.get("schemaVersion").and_then(|v| v.as_u64()) != Some(1) {
        return Err("INVALID_FORMAT: schemaVersion 必须为整数 1（Mora Dictionary v1）".to_string());
    }

    let pack_id = obj
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "INVALID_FORMAT: 缺少必填字符串字段 id".to_string())?;
    if !is_valid_mora_dict_pack_id(pack_id) {
        return Err(
            "INVALID_FORMAT: id 须匹配 ^[a-z0-9][a-z0-9_-]{1,63}$（2–64 位小写字母、数字、- 或 _）"
                .to_string(),
        );
    }

    let name = obj
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "INVALID_FORMAT: 缺少必填字符串字段 name".to_string())?;
    let name_len = name.chars().count();
    if name_len == 0 || name_len > 100 {
        return Err("INVALID_FORMAT: name 长度须在 1–100 之间".to_string());
    }

    let _ = check_opt_str_len(obj, "language", 2, 20, "root")?;
    let _ = check_opt_str_len(obj, "description", 0, 400, "root")?;
    let _ = check_opt_str_len(obj, "source", 0, 160, "root")?;
    let license = check_opt_str_len(obj, "license", 0, 80, "root")?;

    let entries = obj
        .get("entries")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "INVALID_FORMAT: entries 必须是非空数组".to_string())?;
    if entries.is_empty() {
        return Err("INVALID_FORMAT: entries 至少需要 1 条词条".to_string());
    }

    for (i, item) in entries.iter().enumerate() {
        let entry_ctx = format!("entries[{i}]");
        let entry = item
            .as_object()
            .ok_or_else(|| format!("INVALID_FORMAT: {entry_ctx} 必须是对象"))?;
        let word = entry
            .get("word")
            .and_then(|v| v.as_str())
            .ok_or_else(|| format!("INVALID_FORMAT: {entry_ctx}.word 必须是字符串"))?;
        let wlen = word.chars().count();
        if wlen == 0 || wlen > 160 {
            return Err(format!("INVALID_FORMAT: {entry_ctx}.word 长度须在 1–160 之间"));
        }
        let _ = check_opt_str_len(entry, "phoneticUs", 0, 120, &entry_ctx)?;
        let _ = check_opt_str_len(entry, "phoneticUk", 0, 120, &entry_ctx)?;
        if let Some(et) = entry.get("entryType") {
            match et.as_str() {
                Some("word") | Some("phrase") => {}
                _ => {
                    return Err(format!(
                        "INVALID_FORMAT: {entry_ctx}.entryType 仅允许 'word' 或 'phrase'"
                    ))
                }
            }
        }
        let defs = entry
            .get("defs")
            .and_then(|v| v.as_array())
            .ok_or_else(|| format!("INVALID_FORMAT: {entry_ctx}.defs 必须是非空数组"))?;
        if defs.is_empty() {
            return Err(format!("INVALID_FORMAT: {entry_ctx}.defs 至少需要 1 条释义"));
        }
        for (j, d_item) in defs.iter().enumerate() {
            let def_ctx = format!("{entry_ctx}.defs[{j}]");
            let d = d_item
                .as_object()
                .ok_or_else(|| format!("INVALID_FORMAT: {def_ctx} 必须是对象"))?;
            let _ = check_opt_str_len(d, "pos", 0, 40, &def_ctx)?;
            let def_text = d
                .get("def")
                .and_then(|v| v.as_str())
                .ok_or_else(|| format!("INVALID_FORMAT: {def_ctx}.def 必须是字符串"))?;
            let dlen = def_text.chars().count();
            if dlen == 0 || dlen > 4000 {
                return Err(format!("INVALID_FORMAT: {def_ctx}.def 长度须在 1–4000 之间"));
            }
            let _ = check_opt_str_len(d, "register", 0, 60, &def_ctx)?;
        }
        if let Some(examples_val) = entry.get("examples") {
            let examples = examples_val
                .as_array()
                .ok_or_else(|| format!("INVALID_FORMAT: {entry_ctx}.examples 必须是数组"))?;
            for (j, ex_item) in examples.iter().enumerate() {
                let ex_ctx = format!("{entry_ctx}.examples[{j}]");
                let ex = ex_item
                    .as_object()
                    .ok_or_else(|| format!("INVALID_FORMAT: {ex_ctx} 必须是对象"))?;
                let en = ex
                    .get("en")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| format!("INVALID_FORMAT: {ex_ctx}.en 必须是字符串"))?;
                let elen = en.chars().count();
                if elen == 0 || elen > 1000 {
                    return Err(format!("INVALID_FORMAT: {ex_ctx}.en 长度须在 1–1000 之间"));
                }
                let _ = check_opt_str_len(ex, "zh", 0, 1000, &ex_ctx)?;
            }
        }
        if let Some(tags_val) = entry.get("tags") {
            let tags = tags_val
                .as_array()
                .ok_or_else(|| format!("INVALID_FORMAT: {entry_ctx}.tags 必须是数组"))?;
            for (j, t) in tags.iter().enumerate() {
                let s = t
                    .as_str()
                    .ok_or_else(|| format!("INVALID_FORMAT: {entry_ctx}.tags[{j}] 必须是字符串"))?;
                if s.chars().count() > 40 {
                    return Err(format!("INVALID_FORMAT: {entry_ctx}.tags[{j}] 长度不能超过 40"));
                }
            }
        }
    }

    Ok((name.to_string(), license, entries.len() as u64))
}

fn write_manifest(dict_dir: &Path, info: &LocalDictInfo) -> Result<(), String> {
    let json = serde_json::to_string_pretty(info)
        .map_err(|e| format!("序列化本地词典清单失败：{e}"))?;
    fs::write(dict_dir.join("manifest.json"), json.as_bytes())
        .map_err(|e| format!("保存本地词典清单失败：{e}"))
}

pub fn list_local_dicts(paths: &MoraPaths) -> Vec<LocalDictInfo> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(&paths.dicts_dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let manifest = dir.join("manifest.json");
        if !manifest.is_file() {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&manifest) {
            if let Ok(info) = serde_json::from_str::<LocalDictInfo>(&raw) {
                if is_valid_dict_id(&info.id) {
                    out.push(info);
                }
            }
        }
    }
    out.sort_by(|a, b| a.imported_at_ms.cmp(&b.imported_at_ms));
    out
}

/// Imports a user-supplied (BYOD) dictionary into `<data_dir>/dicts/<id>/`.
/// Never modifies `words.db`, never ships copyrighted dictionaries, and rejects encrypted MDict files.
pub fn import_local_dict(
    paths: &MoraPaths,
    src_path: &str,
    meta_json: Option<&str>,
) -> Result<LocalDictInfo, String> {
    let src = PathBuf::from(src_path.trim().trim_matches('"'));
    if !src.is_file() {
        return Err(format!("找不到本地词典文件：{}", src.display()));
    }
    fs::create_dir_all(&paths.dicts_dir)
        .map_err(|e| format!("无法创建本地词典目录：{e}"))?;

    let meta_override: Option<JsonValue> = meta_json
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| serde_json::from_str(s).map_err(|e| format!("meta_json 格式错误：{e}")))
        .transpose()?;

    let file_name = src
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("dict")
        .to_string();
    let lower_name = file_name.to_ascii_lowercase();
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("local-dict");

    let custom_name = meta_override
        .as_ref()
        .and_then(|v| v.get("name"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let custom_license = meta_override
        .as_ref()
        .and_then(|v| v.get("license"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let dict_id = sanitize_dict_id(stem);
    let dict_dir = paths.dicts_dir.join(&dict_id);

    let result = (|| -> Result<LocalDictInfo, String> {
        if lower_name.ends_with(".mora-dict.json") || ext == "json" {
            let size = fs::metadata(&src).map(|m| m.len()).unwrap_or(0);
            if size > MAX_DICT_JSON_BYTES {
                return Err("JSON 词典文件过大（超过 50 MB）".to_string());
            }
            let text = read_text_with_bom(&src)?;
            let (json_name, json_lic, count) = validate_and_count_mora_json(&text)?;
            fs::create_dir_all(&dict_dir)
                .map_err(|e| format!("创建词典目录失败：{e}"))?;
            fs::write(dict_dir.join("dict.json"), text.as_bytes())
                .map_err(|e| format!("保存词典数据失败：{e}"))?;
            let info = LocalDictInfo {
                id: dict_id.clone(),
                name: custom_name.unwrap_or(json_name),
                format: "mora_json".to_string(),
                entry_count: count,
                file_size_bytes: size,
                source_file_name: file_name,
                imported_at_ms: now_ms(),
                lookup_supported: true,
                license_note: custom_license
                    .or(json_lic)
                    .unwrap_or_else(|| "用户自导入词典".to_string()),
                data_file: "dict.json".to_string(),
            };
            write_manifest(&dict_dir, &info)?;
            return Ok(info);
        }

        if ext == "dsl" {
            let size = fs::metadata(&src).map(|m| m.len()).unwrap_or(0);
            let count = count_dsl_headwords(&src)?;
            fs::create_dir_all(&dict_dir)
                .map_err(|e| format!("创建词典目录失败：{e}"))?;
            fs::copy(&src, dict_dir.join("source.dsl"))
                .map_err(|e| format!("复制 DSL 词典失败：{e}"))?;
            let info = LocalDictInfo {
                id: dict_id.clone(),
                name: custom_name.unwrap_or_else(|| stem.to_string()),
                format: "dsl".to_string(),
                entry_count: count,
                file_size_bytes: size,
                source_file_name: file_name,
                imported_at_ms: now_ms(),
                lookup_supported: true,
                license_note: custom_license.unwrap_or_else(|| "用户自导入 DSL 词典".to_string()),
                data_file: "source.dsl".to_string(),
            };
            write_manifest(&dict_dir, &info)?;
            return Ok(info);
        }

        if ext == "ifo" {
            let ifo_text = read_text_with_bom(&src)?;
            let (bookname, wordcount, idx_offset_bits) = parse_stardict_ifo(&ifo_text);
            let supports_lookup_idx = idx_offset_bits == 32;
            let parent = src.parent().ok_or_else(|| "无效的 StarDict 路径".to_string())?;
            let idx_src = parent.join(format!("{stem}.idx"));
            let dict_src = parent.join(format!("{stem}.dict"));
            let dict_dz_src = parent.join(format!("{stem}.dict.dz"));
            if !idx_src.is_file() {
                return Err(format!("StarDict 缺少配套索引文件：{}", idx_src.display()));
            }
            let has_plain_dict = dict_src.is_file();
            let has_dz = dict_dz_src.is_file();
            if !has_plain_dict && !has_dz {
                return Err(format!("StarDict 缺少配套词库文件：{}", dict_src.display()));
            }

            fs::create_dir_all(&dict_dir)
                .map_err(|e| format!("创建词典目录失败：{e}"))?;
            let mut total_size = fs::copy(&src, dict_dir.join("dict.ifo"))
                .map_err(|e| format!("复制 .ifo 失败：{e}"))?;
            total_size += fs::copy(&idx_src, dict_dir.join("dict.idx"))
                .map_err(|e| format!("复制 .idx 失败：{e}"))?;
            if has_plain_dict {
                total_size += fs::copy(&dict_src, dict_dir.join("dict.dict"))
                    .map_err(|e| format!("复制 .dict 失败：{e}"))?;
            } else {
                total_size += fs::copy(&dict_dz_src, dict_dir.join("dict.dict.dz"))
                    .map_err(|e| format!("复制 .dict.dz 失败：{e}"))?;
            }

            let info = LocalDictInfo {
                id: dict_id.clone(),
                name: custom_name
                    .or(bookname)
                    .unwrap_or_else(|| stem.to_string()),
                format: "stardict".to_string(),
                entry_count: wordcount,
                file_size_bytes: total_size,
                source_file_name: file_name,
                imported_at_ms: now_ms(),
                lookup_supported: has_plain_dict && supports_lookup_idx,
                license_note: custom_license.unwrap_or_else(|| {
                    if !supports_lookup_idx {
                        "用户自导入 StarDict 词典（64 位索引暂不支持即时查询）".to_string()
                    } else if has_plain_dict {
                        "用户自导入 StarDict 词典".to_string()
                    } else {
                        "用户自导入 StarDict 词典（dict.dz 暂需解压后检索）".to_string()
                    }
                }),
                data_file: "dict.ifo".to_string(),
            };
            write_manifest(&dict_dir, &info)?;
            return Ok(info);
        }

        if ext == "mdx" {
            let (title, encrypted) = inspect_mdx_header(&src)?;
            if encrypted {
                return Err(
                    "ENCRYPTED_UNSUPPORTED: 检测到该 MDict 词典已加密或受 DRM 保护，Mora 不支持破解加密词典，请改用未加密或开源词典。".to_string(),
                );
            }
            fs::create_dir_all(&dict_dir)
                .map_err(|e| format!("创建词典目录失败：{e}"))?;
            let size = fs::copy(&src, dict_dir.join("source.mdx"))
                .map_err(|e| format!("复制 MDX 词典失败：{e}"))?;
            let info = LocalDictInfo {
                id: dict_id.clone(),
                name: custom_name.or(title).unwrap_or_else(|| stem.to_string()),
                format: "mdx".to_string(),
                entry_count: 0,
                file_size_bytes: size,
                source_file_name: file_name,
                imported_at_ms: now_ms(),
                lookup_supported: false,
                license_note: custom_license
                    .unwrap_or_else(|| "用户自导入未加密 MDict（已校验无加密；暂未建立离线全文索引）".to_string()),
                data_file: "source.mdx".to_string(),
            };
            write_manifest(&dict_dir, &info)?;
            return Ok(info);
        }

        Err("仅支持导入 .mora-dict.json、.dsl、StarDict (.ifo) 或未加密 .mdx 词典".to_string())
    })();

    if result.is_err() && dict_dir.exists() {
        let _ = fs::remove_dir_all(&dict_dir);
    }
    result
}

pub fn remove_local_dict(paths: &MoraPaths, id: &str) -> Result<RemoveLocalDictOutput, String> {
    let clean = id.trim();
    if !is_valid_dict_id(clean) {
        return Err(format!("无效的本地词典标识：{clean}"));
    }
    let dir = paths.dicts_dir.join(clean);
    if !dir.is_dir() {
        return Ok(RemoveLocalDictOutput {
            id: clean.to_string(),
            removed: false,
        });
    }
    fs::remove_dir_all(&dir).map_err(|e| format!("移除本地词典失败：{e}"))?;
    Ok(RemoveLocalDictOutput {
        id: clean.to_string(),
        removed: true,
    })
}

fn lookup_mora_json(
    info: &LocalDictInfo,
    file: &Path,
    query: &str,
) -> Vec<LocalDictLookupHit> {
    let Ok(raw) = fs::read_to_string(file) else {
        return Vec::new();
    };
    let Ok(val) = serde_json::from_str::<JsonValue>(&raw) else {
        return Vec::new();
    };
    let mut hits = Vec::new();

    match val.get("entries") {
        Some(JsonValue::Array(arr)) => {
            for item in arr {
                let Some(word) = item.get("word").and_then(|v| v.as_str()) else {
                    continue;
                };
                if !word.trim().eq_ignore_ascii_case(query) {
                    continue;
                }
                let defs = parse_json_entry_defs(item);
                if !defs.is_empty() {
                    hits.push(LocalDictLookupHit {
                        dict_id: info.id.clone(),
                        dict_name: info.name.clone(),
                        format: info.format.clone(),
                        headword: word.to_string(),
                        definitions: defs,
                    });
                }
                if hits.len() >= MAX_LOOKUP_HITS_PER_DICT {
                    break;
                }
            }
        }
        Some(JsonValue::Object(map)) => {
            for (k, v) in map {
                if !k.trim().eq_ignore_ascii_case(query) {
                    continue;
                }
                let defs = parse_json_entry_defs(v);
                if !defs.is_empty() {
                    hits.push(LocalDictLookupHit {
                        dict_id: info.id.clone(),
                        dict_name: info.name.clone(),
                        format: info.format.clone(),
                        headword: k.clone(),
                        definitions: defs,
                    });
                }
                if hits.len() >= MAX_LOOKUP_HITS_PER_DICT {
                    break;
                }
            }
        }
        _ => {}
    }

    hits
}

fn parse_json_entry_defs(entry: &JsonValue) -> Vec<LocalDictDefinition> {
    let mut defs = Vec::new();
    if let Some(s) = entry.as_str() {
        if !s.trim().is_empty() {
            defs.push(LocalDictDefinition {
                pos: None,
                text: s.trim().to_string(),
            });
        }
        return defs;
    }
    if let Some(arr) = entry.get("definitions").or_else(|| entry.get("defs")).and_then(|v| v.as_array()) {
        for d in arr {
            if let Some(s) = d.as_str() {
                defs.push(LocalDictDefinition {
                    pos: None,
                    text: s.to_string(),
                });
            } else {
                let pos = d
                    .get("pos")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                let text = d
                    .get("text")
                    .or_else(|| d.get("zh"))
                    .or_else(|| d.get("en"))
                    .or_else(|| d.get("def"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                if !text.is_empty() {
                    defs.push(LocalDictDefinition {
                        pos,
                        text: text.to_string(),
                    });
                }
            }
        }
    } else {
        let pos = entry
            .get("pos")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        for key in ["zh", "en", "def", "meaning"] {
            if let Some(text) = entry.get(key).and_then(|v| v.as_str()).map(str::trim) {
                if !text.is_empty() {
                    defs.push(LocalDictDefinition {
                        pos: pos.clone(),
                        text: text.to_string(),
                    });
                }
            }
        }
    }
    defs
}

fn lookup_dsl(info: &LocalDictInfo, file: &Path, query: &str) -> Vec<LocalDictLookupHit> {
    let Ok(text) = read_text_with_bom(file) else {
        return Vec::new();
    };
    let mut hits = Vec::new();
    let lines: Vec<&str> = text.lines().collect();
    let mut i = 0;

    while i < lines.len() && hits.len() < MAX_LOOKUP_HITS_PER_DICT {
        let line = lines[i];
        if line.is_empty() || line.starts_with('#') || line.starts_with(' ') || line.starts_with('\t') {
            i += 1;
            continue;
        }
        let mut headwords = vec![line.trim()];
        i += 1;
        while i < lines.len() && !lines[i].is_empty() && !lines[i].starts_with(' ') && !lines[i].starts_with('\t') {
            headwords.push(lines[i].trim());
            i += 1;
        }
        let matched = headwords
            .iter()
            .copied()
            .find(|hw| hw.eq_ignore_ascii_case(query));

        let mut defs = Vec::new();
        while i < lines.len() && (lines[i].starts_with(' ') || lines[i].starts_with('\t')) {
            if matched.is_some() {
                let cleaned = strip_dsl_tags(lines[i]);
                if !cleaned.is_empty() {
                    defs.push(LocalDictDefinition {
                        pos: None,
                        text: cleaned,
                    });
                }
            }
            i += 1;
        }

        if let Some(hw) = matched {
            if !defs.is_empty() {
                hits.push(LocalDictLookupHit {
                    dict_id: info.id.clone(),
                    dict_name: info.name.clone(),
                    format: info.format.clone(),
                    headword: hw.to_string(),
                    definitions: defs,
                });
            }
        }
    }
    hits
}

fn lookup_stardict(info: &LocalDictInfo, dict_dir: &Path, query: &str) -> Vec<LocalDictLookupHit> {
    let idx_path = dict_dir.join("dict.idx");
    let dict_path = dict_dir.join("dict.dict");
    if !idx_path.is_file() || !dict_path.is_file() {
        return Vec::new();
    }
    let Ok(idx_file) = File::open(&idx_path) else {
        return Vec::new();
    };
    let Ok(mut dict_file) = File::open(&dict_path) else {
        return Vec::new();
    };
    let mut reader = BufReader::new(idx_file);
    let mut hits = Vec::new();
    let mut word_buf = Vec::new();

    while hits.len() < MAX_LOOKUP_HITS_PER_DICT {
        word_buf.clear();
        let n = match reader.read_until(0, &mut word_buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        if n == 0 || word_buf.last() != Some(&0) {
            break;
        }
        word_buf.pop();
        let mut meta = [0u8; 8];
        if reader.read_exact(&mut meta).is_err() {
            break;
        }
        let offset = u32::from_be_bytes([meta[0], meta[1], meta[2], meta[3]]) as u64;
        let size = u32::from_be_bytes([meta[4], meta[5], meta[6], meta[7]]) as usize;
        let Ok(hw) = std::str::from_utf8(&word_buf) else {
            continue;
        };
        if !hw.trim().eq_ignore_ascii_case(query) || size == 0 || size > 256 * 1024 {
            continue;
        }
        if dict_file.seek(SeekFrom::Start(offset)).is_err() {
            continue;
        }
        let mut data = vec![0u8; size];
        if dict_file.read_exact(&mut data).is_err() {
            continue;
        }
        let text = String::from_utf8_lossy(&data).trim().to_string();
        if !text.is_empty() {
            hits.push(LocalDictLookupHit {
                dict_id: info.id.clone(),
                dict_name: info.name.clone(),
                format: info.format.clone(),
                headword: hw.to_string(),
                definitions: vec![LocalDictDefinition { pos: None, text }],
            });
        }
    }

    hits
}

pub fn lookup_local_dict(paths: &MoraPaths, word: &str) -> Vec<LocalDictLookupHit> {
    let query = word.trim();
    if query.is_empty() {
        return Vec::new();
    }
    let mut all_hits = Vec::new();
    for info in list_local_dicts(paths) {
        if !info.lookup_supported {
            continue;
        }
        let dict_dir = paths.dicts_dir.join(&info.id);
        let hits = match info.format.as_str() {
            "mora_json" => lookup_mora_json(&info, &dict_dir.join(&info.data_file), query),
            "dsl" => lookup_dsl(&info, &dict_dir.join(&info.data_file), query),
            "stardict" => lookup_stardict(&info, &dict_dir, query),
            _ => Vec::new(),
        };
        all_hits.extend(hits);
    }
    all_hits
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_fake_mdx(header_xml: &str) -> Vec<u8> {
        let mut utf16 = Vec::new();
        for unit in header_xml.encode_utf16() {
            utf16.extend_from_slice(&unit.to_le_bytes());
        }
        let mut out = Vec::with_capacity(4 + utf16.len() + 4);
        out.extend_from_slice(&(utf16.len() as u32).to_be_bytes());
        out.extend_from_slice(&utf16);
        out.extend_from_slice(&0u32.to_le_bytes());
        out
    }

    #[test]
    fn imports_looks_up_and_removes_local_dicts_and_rejects_encrypted_mdx() {
        let base = PathBuf::from(r"F:\mora-cache\tmp")
            .join(format!("mora-rust-dicts-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let paths = MoraPaths::from_root(base.join("data")).unwrap();
        let src_dir = base.join("src");
        fs::create_dir_all(&src_dir).unwrap();

        // 1. .mora-dict.json (aligned with MoraDictPackV1Schema)
        let json_src = src_dir.join("sample.mora-dict.json");
        fs::write(
            &json_src,
            r#"{"schemaVersion":1,"id":"sample-custom","name":"Sample Custom","license":"CC0","entries":[{"word":"serendipity","defs":[{"pos":"n.","def":"意外发现珍奇事物的运气"}]}]}"#,
        )
        .unwrap();
        let info_json = import_local_dict(&paths, &json_src.to_string_lossy(), None).unwrap();
        assert_eq!(info_json.format, "mora_json");
        assert_eq!(info_json.entry_count, 1);

        // 1b. Reject non-compliant .mora-dict.json payloads (missing schemaVersion / id / name / defs)
        let bad_cases = [
            ("missing-ver.mora-dict.json", r#"{"id":"bad-1","name":"Bad","entries":[{"word":"a","defs":[{"def":"b"}]}]}"#),
            ("float-ver.mora-dict.json", r#"{"schemaVersion":1.0,"id":"bad-2","name":"Bad","entries":[{"word":"a","defs":[{"def":"b"}]}]}"#),
            ("missing-id.mora-dict.json", r#"{"schemaVersion":1,"name":"Bad","entries":[{"word":"a","defs":[{"def":"b"}]}]}"#),
            ("invalid-id.mora-dict.json", r#"{"schemaVersion":1,"id":"Bad ID","name":"Bad","entries":[{"word":"a","defs":[{"def":"b"}]}]}"#),
            ("short-id.mora-dict.json", r#"{"schemaVersion":1,"id":"x","name":"Bad","entries":[{"word":"a","defs":[{"def":"b"}]}]}"#),
            ("missing-name.mora-dict.json", r#"{"schemaVersion":1,"id":"bad-3","entries":[{"word":"a","defs":[{"def":"b"}]}]}"#),
            ("legacy-object.mora-dict.json", r#"{"schemaVersion":1,"id":"bad-4","name":"Bad","entries":{"a":"b"}}"#),
            ("empty-entries.mora-dict.json", r#"{"schemaVersion":1,"id":"bad-5","name":"Bad","entries":[]}"#),
            ("missing-defs.mora-dict.json", r#"{"schemaVersion":1,"id":"bad-6","name":"Bad","entries":[{"word":"a","zh":"b"}]}"#),
        ];
        for (fname, content) in bad_cases {
            let p = src_dir.join(fname);
            fs::write(&p, content).unwrap();
            let err = import_local_dict(&paths, &p.to_string_lossy(), None).unwrap_err();
            assert!(err.starts_with("INVALID_FORMAT:"), "expected INVALID_FORMAT for {fname}, got: {err}");
        }

        // 2. .dsl
        let dsl_src = src_dir.join("mini.dsl");
        fs::write(
            &dsl_src,
            "#NAME \"Mini DSL\"\nubiquitous\n\t[m1]present everywhere[/m1]\n",
        )
        .unwrap();
        let info_dsl = import_local_dict(&paths, &dsl_src.to_string_lossy(), None).unwrap();
        assert_eq!(info_dsl.format, "dsl");
        assert_eq!(info_dsl.entry_count, 1);

        // 3. StarDict (.ifo + .idx + .dict)
        let sd_dir = src_dir.join("sd");
        fs::create_dir_all(&sd_dir).unwrap();
        let def_bytes = b"calm and peaceful";
        let mut idx_bytes = Vec::new();
        idx_bytes.extend_from_slice(b"serene\0");
        idx_bytes.extend_from_slice(&0u32.to_be_bytes());
        idx_bytes.extend_from_slice(&(def_bytes.len() as u32).to_be_bytes());
        fs::write(sd_dir.join("tiny.ifo"), "StarDict's dict ifo file\nbookname=Tiny SD\nwordcount=1\n").unwrap();
        fs::write(sd_dir.join("tiny.idx"), &idx_bytes).unwrap();
        fs::write(sd_dir.join("tiny.dict"), def_bytes).unwrap();
        let info_sd = import_local_dict(&paths, &sd_dir.join("tiny.ifo").to_string_lossy(), None).unwrap();
        assert_eq!(info_sd.format, "stardict");
        assert!(info_sd.lookup_supported);

        // Lookups
        let h1 = lookup_local_dict(&paths, "Serendipity");
        assert_eq!(h1.len(), 1);
        assert!(h1[0].definitions[0].text.contains("意外发现"));

        let h2 = lookup_local_dict(&paths, "ubiquitous");
        assert_eq!(h2.len(), 1);
        assert_eq!(h2[0].definitions[0].text, "present everywhere");

        let h3 = lookup_local_dict(&paths, "serene");
        assert_eq!(h3.len(), 1);
        assert_eq!(h3[0].definitions[0].text, "calm and peaceful");

        // 4. Reject encrypted MDX
        let enc_mdx = src_dir.join("locked.mdx");
        fs::write(&enc_mdx, make_fake_mdx(r#"<Dictionary Title="Locked" Encrypted="2" />"#)).unwrap();
        let err = import_local_dict(&paths, &enc_mdx.to_string_lossy(), None).unwrap_err();
        assert!(err.contains("ENCRYPTED_UNSUPPORTED"));

        // 5. Allow unencrypted MDX registration (without claiming index/DRM bypass)
        let plain_mdx = src_dir.join("open.mdx");
        fs::write(&plain_mdx, make_fake_mdx(r#"<Dictionary Title="Open Sample" Encrypted="0" />"#)).unwrap();
        let info_mdx = import_local_dict(&paths, &plain_mdx.to_string_lossy(), None).unwrap();
        assert_eq!(info_mdx.format, "mdx");
        assert!(!info_mdx.lookup_supported);

        // Remove & verify
        assert_eq!(list_local_dicts(&paths).len(), 4);
        assert!(remove_local_dict(&paths, &info_json.id).unwrap().removed);
        assert!(remove_local_dict(&paths, "../bad").is_err());
        assert_eq!(list_local_dicts(&paths).len(), 3);

        let _ = fs::remove_dir_all(&base);
    }
}
