//! Generic local-file UX. No web plugin IDs, routes or persistence formats belong here.
use std::path::{Path, PathBuf};
use tauri::{Manager, WebviewWindow};

fn trusted_runtime_origin(current: &tauri::Url, runtime: &str) -> bool {
    tauri::Url::parse(runtime).is_ok_and(|url| {
        url.scheme() == "http"
            && url.host_str() == Some("127.0.0.1")
            && current.origin() == url.origin()
    })
}

pub(crate) fn existing_local_path(path: &Path) -> Result<PathBuf, String> {
    // Reject URLs, relative paths, UNC shares and device namespaces before touching the filesystem.
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        {
            return Err("只能定位本机磁盘上的文件".into());
        }
    }
    if !path.is_absolute() || path.as_os_str().to_string_lossy().contains('\0') {
        return Err("文件路径无效".into());
    }
    let metadata =
        std::fs::metadata(path).map_err(|_| "原文件已移动、删除或无法访问".to_string())?;
    if !metadata.is_file() && !metadata.is_dir() {
        return Err("资源不是普通文件".into());
    }
    Ok(path.to_path_buf())
}

pub(crate) fn existing_local_file(path: &Path) -> Result<PathBuf, String> {
    let file = existing_local_path(path)?;
    if !std::fs::metadata(&file).map_err(|_| "原文件无法访问")?.is_file() {
        return Err("资源不是普通文件".into());
    }
    Ok(file)
}

pub(crate) fn authorize(window: &WebviewWindow) -> Result<(), String> {
    let runtime = window
        .state::<crate::DesktopState>()
        .runtime_url
        .lock()
        .map_err(|_| "状态锁错误")?
        .clone();
    let current = window.url().map_err(|e| e.to_string())?;
    if window.label() != "main"
        || !runtime.is_some_and(|(_, url)| trusted_runtime_origin(&current, &url))
    {
        return Err("仅允许当前桌面运行时访问本地文件".into());
    }
    Ok(())
}

#[tauri::command]
async fn reveal_file(window: WebviewWindow, path: String) -> Result<(), String> {
    authorize(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let file = existing_local_file(Path::new(&path))?;
        reveal(&file)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_external(window: WebviewWindow, url: String) -> Result<(), String> {
    authorize(&window)?;
    let parsed = tauri::Url::parse(&url).map_err(|_| "链接无效")?;
    if !matches!(parsed.scheme(), "http" | "https" | "mailto") || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("不支持此链接类型".into());
    }
    tauri::async_runtime::spawn_blocking(move || shell_open(std::ffi::OsStr::new(&url)))
        .await.map_err(|e| e.to_string())?
}

/// Native folder chooser, owned by the main window: the absolute path, or None when cancelled.
#[tauri::command]
async fn pick_directory(window: WebviewWindow, title: Option<String>, default_path: Option<String>) -> Result<Option<String>, String> {
    authorize(&window)?;
    let mut dialog = rfd::AsyncFileDialog::new()
        .set_title(title.filter(|text| !text.trim().is_empty()).unwrap_or_else(|| "选择文件夹".into()))
        .set_parent(&window);
    if let Some(initial) = default_path.map(PathBuf::from).filter(|path| path.is_absolute() && path.is_dir()) {
        dialog = dialog.set_directory(initial);
    }
    Ok(dialog.pick_folder().await.map(|handle| handle.path().to_string_lossy().into_owned()))
}

#[cfg(windows)]
fn shell_open(target: &std::ffi::OsStr) -> Result<(), String> {
    use std::{os::windows::ffi::OsStrExt, ptr};
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    let target: Vec<u16> = target.encode_wide().chain(Some(0)).collect();
    let verb: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
    let result = unsafe { ShellExecuteW(ptr::null_mut(), verb.as_ptr(), target.as_ptr(), ptr::null(), ptr::null(), 1) };
    if result as isize <= 32 { return Err("无法打开，请确认已安装关联应用".into()); }
    Ok(())
}
#[cfg(not(windows))]
fn shell_open(_target: &std::ffi::OsStr) -> Result<(), String> { Err("当前平台暂不支持本地打开".into()) }

#[cfg(windows)]
fn reveal(path: &Path) -> Result<(), String> {
    use std::{os::windows::ffi::OsStrExt, ptr};
    use windows_sys::Win32::{
        System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED},
        UI::Shell::{SHOpenFolderAndSelectItems, SHParseDisplayName},
    };
    let name: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    // Shell PIDLs avoid command-line quoting/injection and select the file without executing it.
    unsafe {
        let initialized = CoInitializeEx(ptr::null(), COINIT_APARTMENTTHREADED as u32);
        if initialized < 0 {
            return Err("无法初始化文件管理器".into());
        }
        let mut item = ptr::null_mut();
        let parsed = SHParseDisplayName(
            name.as_ptr(),
            ptr::null_mut(),
            &mut item,
            0,
            ptr::null_mut(),
        );
        let opened = if parsed >= 0 {
            SHOpenFolderAndSelectItems(item, 0, ptr::null(), 0)
        } else {
            parsed
        };
        if !item.is_null() {
            CoTaskMemFree(item.cast());
        }
        CoUninitialize();
        if opened < 0 {
            return Err(format!("无法在文件管理器中显示文件（{opened:#x}）"));
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn reveal(_path: &Path) -> Result<(), String> {
    Err("当前平台暂不支持定位本地文件".into())
}

pub fn init() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("local-resources")
        .setup(|app, _| {
            app.manage(crate::local_file_drop::FileDrops::default());
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if webview.label() == "main"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                crate::local_file_drop::clear(webview.app_handle());
            }
        })
        .on_event(|app, event| {
            // A WebviewWindow (WindowContent) dispatches native drops as WindowEvent.
            // Do not also subscribe to WebviewEvent and risk duplicate delivery.
            if let tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::DragDrop(drop),
                ..
            } = event
            {
                crate::local_file_drop::forward(app, label, drop);
            }
        })
        .invoke_handler(tauri::generate_handler![
            crate::native_clipboard::clipboard_read,
            crate::native_clipboard::clipboard_write,
            reveal_file,
            open_external,
            pick_directory,
            crate::local_file_drop::watch_file_drops,
            crate::local_file_drop::unwatch_file_drops,
            crate::local_file_drop::take_file_drop
        ])
        .build()
}

#[cfg(test)]
#[path = "../../tests/rust/local_resources_tests.rs"]
mod tests;
