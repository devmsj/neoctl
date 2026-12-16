//! Desktop-only uninstall entry point. Never removes runtime/user data itself.
use std::{
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, Manager};

static UNINSTALL_ACTIVE: AtomicBool = AtomicBool::new(false);

struct UninstallGuard;
impl Drop for UninstallGuard {
    fn drop(&mut self) {
        UNINSTALL_ACTIVE.store(false, Ordering::Release);
    }
}

/// Only accept the installed executable's sibling; never search PATH or accept
/// a caller-supplied executable/argument. Kept separate for filesystem tests.
fn uninstaller_next_to(executable: &Path) -> Result<PathBuf, String> {
    if !executable.is_absolute() {
        return Err("无法定位卸载器：当前程序路径不是绝对路径。".into());
    }
    let directory = executable.parent().ok_or("无法定位当前程序所在目录。")?;
    let uninstaller = directory.join("uninstall.exe");
    if !uninstaller.is_file() {
        return Err(format!(
            "未找到 Neo Desktop 卸载器：{}。开发版或未通过安装包安装的版本不支持应用内卸载；程序和数据均未更改。",
            uninstaller.display()
        ));
    }
    Ok(uninstaller)
}

/// The launcher confirms in-page before invoking; this only runs the uninstall.
fn run_uninstaller(app: &AppHandle) -> Result<(), String> {
    if UNINSTALL_ACTIVE
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Ok(());
    }
    let _guard = UninstallGuard;
    let state = app.state::<crate::DesktopState>();
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "正在安装、更新或清理，请完成后再卸载")?;
    let executable =
        std::env::current_exe().map_err(|error| format!("无法定位当前程序：{error}"))?;
    let uninstaller = uninstaller_next_to(&executable)?;
    // Launch the official interactive NSIS uninstaller, without /S or any
    // deletion flags. Do not kill the runtime or exit before spawn succeeds.
    let _uninstaller = Command::new(&uninstaller)
        .current_dir(uninstaller.parent().ok_or("无法定位卸载器目录。")?)
        .spawn()
        .map_err(|error| {
            format!("无法启动 Neo Desktop 卸载器：{error}。程序仍在运行，数据未更改。")
        })?;

    if let Some(state) = app.try_state::<crate::DesktopState>() {
        let _ = crate::stop_existing_child(&state.child);
    }
    app.exit(0);
    Ok(())
}

/// Called by the launcher after its own in-page confirmation. Errors go back
/// to the page; the application menu only opens the launcher (see open_launcher).
#[tauri::command]
pub async fn uninstall_desktop(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || run_uninstaller(&app))
        .await
        .map_err(|error| format!("卸载任务异常结束：{error}"))
        .and_then(|result| result)
}

pub fn return_start_page(app: &AppHandle) -> Result<(), String> {
    open_launcher(app, None)
}

/// Navigate the main window to the launcher; the launcher acts on the intent
/// itself (with its own confirmation), nothing is started from here.
pub fn open_launcher(app: &AppHandle, intent: Option<crate::bootstrap_page::Intent>) -> Result<(), String> {
    let state = app.state::<crate::DesktopState>();
    let url = crate::bootstrap_page::url_with_intent(intent);
    state.manual_start.store(true, Ordering::Release);
    app.get_webview_window("main").ok_or("Main window unavailable")?
        .navigate(url).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, sync::atomic::AtomicU64};

    static NEXT_TEST: AtomicU64 = AtomicU64::new(0);
    struct TestDirectory(PathBuf);
    impl TestDirectory {
        fn new() -> Self {
            let directory = std::env::temp_dir().join(format!(
                "neo-uninstall-test-{}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                NEXT_TEST.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&directory).unwrap();
            Self(directory)
        }
    }
    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn locates_only_sibling_even_with_spaces_and_unicode() {
        let root = TestDirectory::new();
        let install = root.0.join("Neo Desktop 中文");
        fs::create_dir(&install).unwrap();
        let expected = install.join("uninstall.exe");
        fs::write(&expected, b"test fixture, never executed").unwrap();
        assert_eq!(
            uninstaller_next_to(&install.join("Neo Desktop.exe")).unwrap(),
            expected
        );
    }

    #[test]
    fn missing_sibling_reports_development_build_without_searching_parent() {
        let root = TestDirectory::new();
        fs::write(root.0.join("uninstall.exe"), b"not a sibling").unwrap();
        let nested = root.0.join("debug");
        fs::create_dir(&nested).unwrap();
        let error = uninstaller_next_to(&nested.join("neo.exe")).unwrap_err();
        assert!(error.contains("开发版"));
        assert!(error.contains("未找到"));
    }

    #[test]
    fn directory_is_not_an_uninstaller() {
        let root = TestDirectory::new();
        fs::create_dir(root.0.join("uninstall.exe")).unwrap();
        assert!(uninstaller_next_to(&root.0.join("neo.exe")).is_err());
    }

    #[test]
    fn relative_executable_path_is_rejected() {
        assert!(uninstaller_next_to(Path::new("neo.exe"))
            .unwrap_err()
            .contains("绝对路径"));
    }
}
