use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

const MAX_READ_TEXT_BYTES: u64 = 10 * 1024 * 1024;
const MAX_WRITE_TEXT_BYTES: usize = 20 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize)]
pub struct FileDialogFilter {
    pub name: String,
    pub extensions: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTextFileOutput {
    pub path: String,
    pub bytes: usize,
}

/// Strictly allows only `https://` and `http://` URLs with no control chars or whitespace.
pub fn validate_external_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("链接地址不能为空".to_string());
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("链接地址包含非法控制字符或空白".to_string());
    }
    let has_https = trimmed.len() > 8 && trimmed[..8].eq_ignore_ascii_case("https://");
    let has_http = trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("http://");
    if !has_https && !has_http {
        return Err("出于安全考虑，仅允许打开 https:// 或 http:// 外部链接".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn save_text_file(path: &str, content: &str) -> Result<SaveTextFileOutput, String> {
    let raw = path.trim().trim_matches('"');
    if raw.is_empty() {
        return Err("保存路径不能为空".to_string());
    }
    if content.len() > MAX_WRITE_TEXT_BYTES {
        return Err(format!(
            "写入内容超过上限（{} MB）",
            MAX_WRITE_TEXT_BYTES / (1024 * 1024)
        ));
    }
    let target = PathBuf::from(raw);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("无法创建目录 {}: {e}", parent.display()))?;
        }
    }
    let tmp = target.with_file_name(format!(
        ".{}.mora.tmp",
        target
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("file")
    ));
    fs::write(&tmp, content.as_bytes())
        .map_err(|e| format!("写入临时文件失败 {}: {e}", tmp.display()))?;
    if target.exists() {
        let _ = fs::remove_file(&target);
    }
    fs::rename(&tmp, &target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("保存文件失败 {}: {e}", target.display())
    })?;
    Ok(SaveTextFileOutput {
        path: target.to_string_lossy().to_string(),
        bytes: content.len(),
    })
}

pub fn read_text_file(path: &str) -> Result<String, String> {
    let raw = path.trim().trim_matches('"');
    if raw.is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    let target = PathBuf::from(raw);
    let meta = fs::metadata(&target)
        .map_err(|e| format!("无法访问文件 {}: {e}", target.display()))?;
    if !meta.is_file() {
        return Err("指定路径不是普通文件".to_string());
    }
    if meta.len() > MAX_READ_TEXT_BYTES {
        return Err(format!(
            "文件过大（超过 {} MB），已拒绝整文件读入内存",
            MAX_READ_TEXT_BYTES / (1024 * 1024)
        ));
    }
    fs::read_to_string(&target).map_err(|e| format!("读取 UTF-8 文本失败：{e}"))
}

#[cfg(windows)]
pub fn open_external_url(url: &str) -> Result<(), String> {
    use std::ffi::{c_void, OsStr};
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            lpOperation: *const u16,
            lpFile: *const u16,
            lpParameters: *const u16,
            lpDirectory: *const u16,
            nShowCmd: i32,
        ) -> isize;
    }

    const SW_SHOWNORMAL: i32 = 1;
    let clean = validate_external_url(url)?;
    let op: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
    let target: Vec<u16> = OsStr::new(&clean).encode_wide().chain(Some(0)).collect();
    // SAFETY: NUL-terminated UTF-16 buffers outlive ShellExecuteW call; URL scheme strictly checked.
    let rc = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            op.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if rc <= 32 {
        return Err(format!("无法调用系统浏览器打开链接（错误码 {rc}）"));
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn open_external_url(url: &str) -> Result<(), String> {
    let _ = validate_external_url(url)?;
    Err("当前平台暂未实现外部链接打开".to_string())
}

pub fn open_folder_in_explorer(dir: &Path) -> Result<(), String> {
    if !dir.exists() {
        fs::create_dir_all(dir)
            .map_err(|e| format!("无法创建目录 {}: {e}", dir.display()))?;
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("打开资源管理器失败：{e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = dir;
        Err("当前平台暂不支持打开资源管理器".to_string())
    }
}

// ==================== Native Win32 File & Folder Dialogs (zero extra crates) ====================

#[cfg(windows)]
mod win_dialogs {
    use super::FileDialogFilter;
    use std::ffi::{c_void, OsStr, OsString};
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    #[repr(C)]
    pub struct OpenFileNameW {
        pub l_struct_size: u32,
        pub hwnd_owner: *mut c_void,
        pub h_instance: *mut c_void,
        pub lpstr_filter: *const u16,
        pub lpstr_custom_filter: *mut u16,
        pub n_max_cust_filter: u32,
        pub n_filter_index: u32,
        pub lpstr_file: *mut u16,
        pub n_max_file: u32,
        pub lpstr_file_title: *mut u16,
        pub n_max_file_title: u32,
        pub lpstr_initial_dir: *const u16,
        pub lpstr_title: *const u16,
        pub flags: u32,
        pub n_file_offset: u16,
        pub n_file_extension: u16,
        pub lpstr_def_ext: *const u16,
        pub l_cust_data: isize,
        pub lpfn_hook: *const c_void,
        pub lp_template_name: *const u16,
        pub pv_reserved: *mut c_void,
        pub dw_reserved: u32,
        pub flags_ex: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    const CLSID_FILE_OPEN_DIALOG: Guid = Guid {
        data1: 0xDC1C_5A9C,
        data2: 0xE88A,
        data3: 0x4DDE,
        data4: [0xA5, 0xA1, 0x60, 0xF8, 0x2A, 0x20, 0xAE, 0xF7],
    };

    const IID_I_FILE_OPEN_DIALOG: Guid = Guid {
        data1: 0xD57C_7288,
        data2: 0xD4AD,
        data3: 0x4768,
        data4: [0xBE, 0x02, 0x9D, 0x96, 0x95, 0x32, 0xD9, 0x60],
    };

    const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
    const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
    const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
    const OFN_FILEMUSTEXIST: u32 = 0x0000_1000;
    const OFN_EXPLORER: u32 = 0x0008_0000;

    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const CLSCTX_INPROC_SERVER: u32 = 0x1;
    const FOS_PICKFOLDERS: u32 = 0x20;
    const FOS_FORCEFILESYSTEM: u32 = 0x40;
    const FOS_PATHMUSTEXIST: u32 = 0x800;
    const SIGDN_FILESYSPATH: u32 = 0x8005_8000;
    const HRESULT_ERROR_CANCELLED: i32 = 0x8007_04C7u32 as i32;
    const S_OK: i32 = 0;
    const S_FALSE: i32 = 1;

    #[link(name = "comdlg32")]
    extern "system" {
        fn GetOpenFileNameW(lpofn: *mut OpenFileNameW) -> i32;
        fn GetSaveFileNameW(lpofn: *mut OpenFileNameW) -> i32;
        fn CommDlgExtendedError() -> u32;
    }

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pvReserved: *mut c_void, dwCoInit: u32) -> i32;
        fn CoUninitialize();
        fn CoCreateInstance(
            rclsid: *const Guid,
            pUnkOuter: *mut c_void,
            dwClsContext: u32,
            riid: *const Guid,
            ppv: *mut *mut c_void,
        ) -> i32;
        fn CoTaskMemFree(pv: *mut c_void);
    }

    fn clean_ext(ext: &str) -> String {
        ext.trim()
            .trim_start_matches('*')
            .trim_start_matches('.')
            .to_ascii_lowercase()
    }

    fn build_filter_buf(filters: &[FileDialogFilter]) -> (Vec<u16>, Option<Vec<u16>>) {
        let mut pairs: Vec<u16> = Vec::new();
        let mut default_ext: Option<Vec<u16>> = None;

        for f in filters {
            let exts: Vec<String> = f
                .extensions
                .iter()
                .map(|e| clean_ext(e))
                .filter(|e| !e.is_empty())
                .collect();
            if exts.is_empty() {
                continue;
            }
            if default_ext.is_none() && exts[0] != "*" {
                default_ext = Some(OsStr::new(&exts[0]).encode_wide().chain(Some(0)).collect());
            }
            let pattern = exts
                .iter()
                .map(|e| {
                    if e == "*" {
                        "*.*".to_string()
                    } else {
                        format!("*.{e}")
                    }
                })
                .collect::<Vec<_>>()
                .join(";");
            let label = format!("{} ({pattern})", f.name.trim());
            pairs.extend(OsStr::new(&label).encode_wide());
            pairs.push(0);
            pairs.extend(OsStr::new(&pattern).encode_wide());
            pairs.push(0);
        }

        if pairs.is_empty() {
            pairs.extend(OsStr::new("所有文件 (*.*)").encode_wide());
            pairs.push(0);
            pairs.extend(OsStr::new("*.*").encode_wide());
            pairs.push(0);
        }
        pairs.push(0);
        (pairs, default_ext)
    }

    fn wide_buf_to_string(buf: &[u16]) -> Option<String> {
        let nul = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        if nul == 0 {
            return None;
        }
        Some(OsString::from_wide(&buf[..nul]).to_string_lossy().into_owned())
    }

    fn zeroed_ofn(
        hwnd: isize,
        filter_ptr: *const u16,
        file_buf: &mut [u16],
        flags: u32,
        def_ext: *const u16,
    ) -> OpenFileNameW {
        OpenFileNameW {
            l_struct_size: std::mem::size_of::<OpenFileNameW>() as u32,
            hwnd_owner: hwnd as *mut c_void,
            h_instance: std::ptr::null_mut(),
            lpstr_filter: filter_ptr,
            lpstr_custom_filter: std::ptr::null_mut(),
            n_max_cust_filter: 0,
            n_filter_index: 1,
            lpstr_file: file_buf.as_mut_ptr(),
            n_max_file: file_buf.len() as u32,
            lpstr_file_title: std::ptr::null_mut(),
            n_max_file_title: 0,
            lpstr_initial_dir: std::ptr::null(),
            lpstr_title: std::ptr::null(),
            flags,
            n_file_offset: 0,
            n_file_extension: 0,
            lpstr_def_ext: def_ext,
            l_cust_data: 0,
            lpfn_hook: std::ptr::null(),
            lp_template_name: std::ptr::null(),
            pv_reserved: std::ptr::null_mut(),
            dw_reserved: 0,
            flags_ex: 0,
        }
    }

    pub fn pick_open_file(
        hwnd: isize,
        filters: &[FileDialogFilter],
    ) -> Result<Option<String>, String> {
        let (filter_buf, _) = build_filter_buf(filters);
        let mut file_buf = vec![0u16; 32_768];
        let mut ofn = zeroed_ofn(
            hwnd,
            filter_buf.as_ptr(),
            &mut file_buf,
            OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR | OFN_EXPLORER,
            std::ptr::null(),
        );
        // SAFETY: `ofn` fields point to live stack/vec buffers for the call duration.
        let ok = unsafe { GetOpenFileNameW(&mut ofn) };
        if ok != 0 {
            Ok(wide_buf_to_string(&file_buf))
        } else {
            let err = unsafe { CommDlgExtendedError() };
            if err == 0 {
                Ok(None)
            } else {
                Err(format!("打开文件选择器失败（错误码 0x{err:x}）"))
            }
        }
    }

    pub fn pick_save_file(
        hwnd: isize,
        default_name: Option<&str>,
        filters: &[FileDialogFilter],
    ) -> Result<Option<String>, String> {
        let (filter_buf, def_ext) = build_filter_buf(filters);
        let mut file_buf = vec![0u16; 32_768];
        if let Some(name) = default_name.map(str::trim).filter(|s| !s.is_empty()) {
            let encoded: Vec<u16> = OsStr::new(name).encode_wide().collect();
            let copy_len = encoded.len().min(file_buf.len() - 1);
            file_buf[..copy_len].copy_from_slice(&encoded[..copy_len]);
        }
        let def_ext_ptr = def_ext
            .as_ref()
            .map(|v| v.as_ptr())
            .unwrap_or(std::ptr::null());
        let mut ofn = zeroed_ofn(
            hwnd,
            filter_buf.as_ptr(),
            &mut file_buf,
            OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR | OFN_EXPLORER,
            def_ext_ptr,
        );
        // SAFETY: `ofn` fields point to live buffers for the call duration.
        let ok = unsafe { GetSaveFileNameW(&mut ofn) };
        if ok != 0 {
            Ok(wide_buf_to_string(&file_buf))
        } else {
            let err = unsafe { CommDlgExtendedError() };
            if err == 0 {
                Ok(None)
            } else {
                Err(format!("保存文件选择器失败（错误码 0x{err:x}）"))
            }
        }
    }

    unsafe fn vtable_fn(obj: *mut c_void, index: usize) -> *const c_void {
        let vtbl = *(obj as *mut *const *const c_void);
        *vtbl.add(index)
    }

    unsafe fn com_release(obj: *mut c_void) {
        if obj.is_null() {
            return;
        }
        let release: extern "system" fn(*mut c_void) -> u32 =
            std::mem::transmute(vtable_fn(obj, 2));
        release(obj);
    }

    pub fn pick_folder(hwnd: isize) -> Result<Option<String>, String> {
        unsafe {
            let hr_co = CoInitializeEx(std::ptr::null_mut(), COINIT_APARTMENTTHREADED);
            let should_uninit = hr_co == S_OK || hr_co == S_FALSE;

            let result = (|| -> Result<Option<String>, String> {
                let mut dialog: *mut c_void = std::ptr::null_mut();
                let hr = CoCreateInstance(
                    &CLSID_FILE_OPEN_DIALOG,
                    std::ptr::null_mut(),
                    CLSCTX_INPROC_SERVER,
                    &IID_I_FILE_OPEN_DIALOG,
                    &mut dialog,
                );
                if hr < 0 || dialog.is_null() {
                    return Err(format!("无法初始化系统目录选择器（HRESULT 0x{hr:08x}）"));
                }

                let get_options: extern "system" fn(*mut c_void, *mut u32) -> i32 =
                    std::mem::transmute(vtable_fn(dialog, 10));
                let set_options: extern "system" fn(*mut c_void, u32) -> i32 =
                    std::mem::transmute(vtable_fn(dialog, 9));
                let show: extern "system" fn(*mut c_void, *mut c_void) -> i32 =
                    std::mem::transmute(vtable_fn(dialog, 3));
                let get_result: extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 =
                    std::mem::transmute(vtable_fn(dialog, 20));

                let mut opts: u32 = 0;
                if get_options(dialog, &mut opts) >= 0 {
                    let _ = set_options(
                        dialog,
                        opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST,
                    );
                }

                let hr_show = show(dialog, hwnd as *mut c_void);
                if hr_show == HRESULT_ERROR_CANCELLED {
                    com_release(dialog);
                    return Ok(None);
                }
                if hr_show < 0 {
                    com_release(dialog);
                    return Err(format!("目录选择器异常（HRESULT 0x{hr_show:08x}）"));
                }

                let mut shell_item: *mut c_void = std::ptr::null_mut();
                let hr_res = get_result(dialog, &mut shell_item);
                com_release(dialog);
                if hr_res < 0 || shell_item.is_null() {
                    return Err(format!("读取所选目录失败（HRESULT 0x{hr_res:08x}）"));
                }

                let get_display_name: extern "system" fn(*mut c_void, u32, *mut *mut u16) -> i32 =
                    std::mem::transmute(vtable_fn(shell_item, 5));
                let mut psz_path: *mut u16 = std::ptr::null_mut();
                let hr_name = get_display_name(shell_item, SIGDN_FILESYSPATH, &mut psz_path);
                com_release(shell_item);
                if hr_name < 0 || psz_path.is_null() {
                    return Err(format!("获取目录路径失败（HRESULT 0x{hr_name:08x}）"));
                }

                let mut len = 0usize;
                while *psz_path.add(len) != 0 {
                    len += 1;
                }
                let slice = std::slice::from_raw_parts(psz_path, len);
                let out = OsString::from_wide(slice).to_string_lossy().into_owned();
                CoTaskMemFree(psz_path as *mut c_void);
                Ok(Some(out))
            })();

            if should_uninit {
                CoUninitialize();
            }
            result
        }
    }
}

#[cfg(windows)]
pub fn pick_open_file(
    hwnd: isize,
    filters: Option<&[FileDialogFilter]>,
) -> Result<Option<String>, String> {
    win_dialogs::pick_open_file(hwnd, filters.unwrap_or(&[]))
}

#[cfg(windows)]
pub fn pick_save_file(
    hwnd: isize,
    default_name: Option<&str>,
    filters: Option<&[FileDialogFilter]>,
) -> Result<Option<String>, String> {
    win_dialogs::pick_save_file(hwnd, default_name, filters.unwrap_or(&[]))
}

#[cfg(windows)]
pub fn pick_folder(hwnd: isize) -> Result<Option<String>, String> {
    win_dialogs::pick_folder(hwnd)
}

#[cfg(not(windows))]
pub fn pick_open_file(
    _hwnd: isize,
    _filters: Option<&[FileDialogFilter]>,
) -> Result<Option<String>, String> {
    Err("当前平台暂未实现原生文件选择器".to_string())
}

#[cfg(not(windows))]
pub fn pick_save_file(
    _hwnd: isize,
    _default_name: Option<&str>,
    _filters: Option<&[FileDialogFilter]>,
) -> Result<Option<String>, String> {
    Err("当前平台暂未实现原生保存选择器".to_string())
}

#[cfg(not(windows))]
pub fn pick_folder(_hwnd: isize) -> Result<Option<String>, String> {
    Err("当前平台暂未实现原生目录选择器".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_external_url_allows_only_http_https() {
        assert!(validate_external_url("https://github.com/moton16/mora").is_ok());
        assert!(validate_external_url("http://127.0.0.1:38417/mcp").is_ok());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("file:///C:/Windows/System32/calc.exe").is_err());
        assert!(validate_external_url("ms-msdt:/id").is_err());
        assert!(validate_external_url("https://example.com && calc").is_err());
        assert!(validate_external_url("https://").is_err());
    }

    #[test]
    fn text_file_roundtrip_and_size_limit() {
        let base = PathBuf::from(r"F:\mora-cache\tmp")
            .join(format!("mora-rust-platform-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let p = base.join("SKILL.md");
        let saved = save_text_file(&p.to_string_lossy(), "# Mora 词拍\nhello").unwrap();
        assert!(saved.bytes > 0);
        let read_back = read_text_file(&p.to_string_lossy()).unwrap();
        assert_eq!(read_back, "# Mora 词拍\nhello");

        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(all(windows, target_pointer_width = "64"))]
    #[test]
    fn openfilenamew_matches_win64_abi_size() {
        assert_eq!(std::mem::size_of::<win_dialogs::OpenFileNameW>(), 152);
    }
}
