use std::{
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
static CHECKING: AtomicBool = AtomicBool::new(false);
struct Guard;
impl Drop for Guard {
    fn drop(&mut self) {
        CHECKING.store(false, Ordering::Release);
    }
}
fn check(app: &AppHandle) -> Result<UpdateStatus, String> {
    let resource = app.path().resource_dir().map_err(|e| e.to_string())?;
    let root = crate::read_desktop_config(app)
        .ok()
        .map(|c| c.install_dir)
        .unwrap_or_default();
    let mut command = Command::new(resource.join("node/node.exe"));
    // A read-only helper, never invoke host npm or load user Node startup options.
    for (key, _) in std::env::vars_os() {
        let upper = key.to_string_lossy().to_ascii_uppercase();
        if ["NODE", "NPM_", "NVM_", "COREPACK_", "VOLTA_"]
            .iter()
            .any(|p| upper.starts_with(p))
        {
            command.env_remove(key);
        }
    }
    command
        .args(["-e", concat!(include_str!("registry-sources.cjs"), "\n", include_str!("check-updates.cjs")), &root])
        .current_dir(resource)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::hide_window(&mut command);
    let mut child = command
        .spawn()
        .map_err(|e| format!("无法启动版本检查：{e}"))?;
    let deadline = Instant::now() + Duration::from_secs(18);
    loop {
        if child.try_wait().map_err(|e| e.to_string())?.is_some() {
            break;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err("检查更新超时，请稍后重试。".into());
        }
        thread::sleep(Duration::from_millis(100));
    }
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        // The helper already prefixes its own message with "检查失败：".
        let stderr = String::from_utf8_lossy(&output.stderr);
        let error = stderr.lines().rev().map(str::trim).find(|line| !line.is_empty());
        return Err(error.unwrap_or("检查更新失败").to_string());
    }
    parse(&String::from_utf8_lossy(&output.stdout))
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub struct PackageStatus {
    pub current: Option<String>,
    pub latest: String,
    pub available: bool,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub struct UpdateStatus {
    pub web: PackageStatus,
    pub core: PackageStatus,
}

/// The helper prints one JSON line on stdout; anything else is a failed check.
fn parse(stdout: &str) -> Result<UpdateStatus, String> {
    let line = stdout.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("");
    serde_json::from_str(line.trim()).map_err(|_| "检查失败：版本信息无效".into())
}

/// Read-only: reports installed and latest Web/Core versions to the launcher.
#[tauri::command]
pub async fn check_updates(app: AppHandle) -> Result<UpdateStatus, String> {
    if CHECKING.swap(true, Ordering::AcqRel) {
        return Err("正在检查更新".into());
    }
    let _guard = Guard;
    tauri::async_runtime::spawn_blocking(move || check(&app))
        .await
        .map_err(|e| format!("检查更新异常结束：{e}"))
        .and_then(|r| r)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_helper_json_and_rejects_text() {
        let status = parse("{\"web\":{\"current\":\"0.2.9\",\"latest\":\"0.2.10\",\"available\":true},\"core\":{\"current\":null,\"latest\":\"3.4.2\",\"available\":true}}\n").unwrap();
        assert_eq!(status.web.current.as_deref(), Some("0.2.9"));
        assert_eq!(status.core, PackageStatus { current: None, latest: "3.4.2".into(), available: true });
        assert_eq!(
            serde_json::to_value(&status).unwrap()["core"],
            serde_json::json!({ "current": null, "latest": "3.4.2", "available": true })
        );
        for text in ["", "Web：0.1 → 0.2（有更新）", "{\"web\":{}}"] {
            assert!(parse(text).is_err(), "{text}");
        }
    }
}
