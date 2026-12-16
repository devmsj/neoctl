use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tauri::{
    menu::MenuBuilder,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};
use crate::desktop_chrome::{notify, Tone};
// Set while a close request is waiting for the page or the fallback dialog,
// so repeated close clicks never stack prompts.
static PROMPT_OPEN: AtomicBool = AtomicBool::new(false);
static CLOSE_ACK: AtomicBool = AtomicBool::new(false);
const CLOSE_EVENT: &str = "window.dispatchEvent(new Event('neo:close-requested'))";
const CLOSE_ACK_TIMEOUT: Duration = Duration::from_millis(1500);
const BUSY: &str = "正在安装、更新或清理，请完成后退出；可以最小化到托盘。";
const MINIMIZE: &str = "最小化到托盘";
const EXIT: &str = "直接退出";

/// The window chrome shows its own close panel (`window_action` `close_prompt`).
pub fn acknowledge_close_prompt() {
    CLOSE_ACK.store(true, Ordering::Release);
}

fn wait_for_close_ack(timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if CLOSE_ACK.load(Ordering::Acquire) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[derive(Debug, PartialEq)]
enum CloseAction {
    Minimize,
    Exit,
    Cancel,
}
fn close_action(result: rfd::MessageDialogResult) -> CloseAction {
    use rfd::MessageDialogResult::*;
    match result {
        Yes => CloseAction::Minimize,
        No => CloseAction::Exit,
        Custom(label) if label == MINIMIZE => CloseAction::Minimize,
        Custom(label) if label == EXIT => CloseAction::Exit,
        _ => CloseAction::Cancel,
    }
}
struct PromptGuard;
impl Drop for PromptGuard {
    fn drop(&mut self) {
        PROMPT_OPEN.store(false, Ordering::Release);
    }
}

fn restore(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}
/// Stop the managed backend and exit. A refusal is returned for the caller to show.
pub fn exit(app: &AppHandle) -> Result<(), String> {
    if let Some(state) = app.try_state::<crate::DesktopState>() {
        let Ok(_operation) = state.operation.try_lock() else {
            return Err(BUSY.into());
        };
        crate::stop_existing_child(&state.child)
            .map_err(|error| format!("后台尚未停止：{error}"))?;
        app.exit(0);
        return Ok(());
    }
    app.exit(0);
    Ok(())
}
fn exit_from_tray(app: &AppHandle) {
    if let Err(error) = exit(app) {
        restore(app);
        notify(app, &error, Tone::Error);
    }
}
pub fn setup(app: &mut tauri::App) -> tauri::Result<()> {
    let menu = MenuBuilder::new(app)
        .text("tray-open", "打开 Neo")
        .separator()
        .text("tray-exit", "退出应用")
        .build()?;
    let mut tray = TrayIconBuilder::with_id("neo-main-tray")
        .tooltip("Neo Desktop")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-open" => restore(app),
            "tray-exit" => exit_from_tray(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                restore(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    // One observer for both native surfaces; never changes files or the installed runtime.
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        let mut previous = None;
        loop {
            if handle.get_webview_window("main").is_none() {
                break;
            }
            let active = crate::runtime_control::running(&handle);
            if previous != Some(active) {
                if let Some(base) = handle.default_window_icon() {
                    let mut rgba = base.rgba().to_vec();
                    if active {
                        for pixel in rgba.chunks_exact_mut(4) {
                            // Replace the sky-blue fill only; keep outline, background and alpha.
                            if pixel[2] > 130
                                && pixel[1] > 90
                                && (pixel[2] as i16 - pixel[0] as i16) > 50
                            {
                                pixel[0] = 163;
                                pixel[1] = 230;
                                pixel[2] = 53;
                            }
                        }
                    }
                    let icon = tauri::image::Image::new_owned(rgba, base.width(), base.height());
                    let mut updated = true;
                    if let Some(tray) = handle.tray_by_id("neo-main-tray") {
                        updated &= tray.set_icon(Some(icon.clone())).is_ok();
                        updated &= tray
                            .set_tooltip(Some(if active {
                                "Neo Desktop  核心和后台运行中"
                            } else {
                                "Neo Desktop  核心和后台已关闭"
                            }))
                            .is_ok();
                    }
                    if let Some(window) = handle.get_webview_window("main") {
                        updated &= window.set_icon(icon).is_ok();
                    }
                    if updated {
                        previous = Some(active);
                    }
                }
            }
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
    });
    Ok(())
}
pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        if PROMPT_OPEN.swap(true, Ordering::AcqRel) {
            return;
        }
        let app = window.app_handle().clone();
        tauri::async_runtime::spawn(async move {
            let _guard = PromptGuard;
            // Ask the page first; the window chrome acknowledges and shows its
            // close panel. A page that is not loaded or hung never answers.
            CLOSE_ACK.store(false, Ordering::Release);
            let asked = app.get_webview_window("main").is_some_and(|window| {
                if window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(true) {
                    restore(&app);
                }
                window.eval(CLOSE_EVENT).is_ok()
            });
            if asked
                && tauri::async_runtime::spawn_blocking(|| wait_for_close_ack(CLOSE_ACK_TIMEOUT))
                    .await
                    .unwrap_or(false)
            {
                return;
            }
            // Fallback only: without it an unresponsive page could never be closed.
            let result = rfd::AsyncMessageDialog::new()
                .set_title("关闭 Neo")
                .set_description(
                    "最小化到托盘：保持后台任务运行。\n退出应用：停止后台服务与正在进行的任务。",
                )
                .set_buttons(rfd::MessageButtons::YesNoCancelCustom(
                    MINIMIZE.into(),
                    EXIT.into(),
                    "取消".into(),
                ))
                .show()
                .await;
            match close_action(result) {
                CloseAction::Minimize => {
                    if let Some(window) = app.get_webview_window("main") {
                        if let Err(error) = window.hide() {
                            rfd::AsyncMessageDialog::new()
                                .set_title("无法最小化到托盘")
                                .set_description(error.to_string())
                                .show()
                                .await;
                        }
                    }
                }
                CloseAction::Exit => {
                    if let Err(error) = exit(&app) {
                        rfd::AsyncMessageDialog::new()
                            .set_title("无法退出")
                            .set_description(error)
                            .show()
                            .await;
                    }
                }
                CloseAction::Cancel => {}
            }
        });
    } else if matches!(event, tauri::WindowEvent::Destroyed) {
        if let Some(state) = window.try_state::<crate::DesktopState>() {
            let _ = crate::stop_existing_child(&state.child);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rfd::MessageDialogResult::*;
    #[test]
    fn custom_buttons_dispatch() {
        assert_eq!(close_action(Custom(MINIMIZE.into())), CloseAction::Minimize);
        assert_eq!(close_action(Custom(EXIT.into())), CloseAction::Exit);
        assert_eq!(close_action(Custom("取消".into())), CloseAction::Cancel);
    }
    #[test]
    fn standard_windows_results_dispatch() {
        assert_eq!(close_action(Yes), CloseAction::Minimize);
        assert_eq!(close_action(No), CloseAction::Exit);
        assert_eq!(close_action(Cancel), CloseAction::Cancel);
        assert_eq!(close_action(Ok), CloseAction::Cancel);
    }
    #[test]
    fn close_request_waits_for_page_acknowledgement_then_falls_back() {
        CLOSE_ACK.store(false, Ordering::Release);
        let started = Instant::now();
        assert!(!wait_for_close_ack(Duration::from_millis(80)));
        assert!(started.elapsed() >= Duration::from_millis(80));
        let waiter = std::thread::spawn(|| wait_for_close_ack(Duration::from_secs(5)));
        std::thread::sleep(Duration::from_millis(30));
        acknowledge_close_prompt();
        assert!(waiter.join().unwrap());
        CLOSE_ACK.store(false, Ordering::Release);
        assert!(CLOSE_EVENT.contains("'neo:close-requested'"));
    }
}
