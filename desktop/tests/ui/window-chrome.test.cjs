const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
test('frameless shell keeps native transport hooks and owns frontend controls', () => {
  const read = file => fs.readFileSync(path.join(root, file), 'utf8');
  const windowConfig = JSON.parse(read('src-tauri/tauri.conf.json')).app.windows[0];
  assert.equal(windowConfig.decorations, false);
  // Narrow enough to keep a session beside other windows; the page switches to its phone layout.
  assert.equal(windowConfig.minWidth, 360);
  assert.equal(windowConfig.minHeight, 420);
  const chrome = read('src-tauri/src/desktop_chrome.rs');
  assert.match(chrome, /authorize\(&window\)\?/);
  assert.match(chrome, /async fn window_action\(/, 'window IPC must not synchronously block the WebView message loop');
  assert.match(chrome, /WindowAction::Close => window.close\(\)/);
  assert.match(chrome, /js_init_script/);
  assert.match(chrome, /async fn sync_surface\(/);
  assert.match(chrome, /set_background_color/);
  assert.match(chrome, /ScaleFactorChanged/);
  assert.match(chrome, /NotifyParentWindowPositionChanged/);
  assert.doesNotMatch(chrome, /MoveFocus|set_focus\(/, 'position updates must not reset composition');
  const lib = read('src-tauri/src/lib.rs');
  assert.doesNotMatch(lib, /uninstall::setup_menu|uninstall::on_menu_event/);
  assert.match(lib, /downloads::setup\(app\)/);
  assert.match(lib, /register_uri_scheme_protocol\("neo-start"/);
  assert.doesNotMatch(lib, /start_url:/, 'launcher cannot be learned from a loaded error page');
  const launcherNavigation = read('src-tauri/src/uninstall.rs').split('pub fn return_start_page')[1].split('#[cfg(test)]')[0];
  assert.match(launcherNavigation, /bootstrap_page::url_with_intent\(intent\)/);
  assert.doesNotMatch(launcherNavigation, /stop_existing_child|app.exit/);
  // The application menu only opens the launcher; update and uninstall are confirmed there.
  const appActions = chrome.split('async fn application_action')[1].split('#[derive')[0];
  assert.match(appActions, /CheckUpdates => crate::uninstall::open_launcher\(&app, Some\(Intent::Update\)\)/);
  assert.match(appActions, /Uninstall => crate::uninstall::open_launcher\(&app, Some\(Intent::Uninstall\)\)/);
  assert.doesNotMatch(appActions, /uninstall_desktop|check_updates/);
  // No native message boxes; the close fallback (unresponsive page) is the only exception.
  for (const file of ['lib.rs', 'uninstall.rs', 'updates.rs', 'runtime_control.rs', 'downloads.rs', 'desktop_chrome.rs', 'local_resources.rs']) {
    assert.doesNotMatch(read(`src-tauri/src/${file}`), /MessageDialog/, file);
  }
  const tray = read('src-tauri/src/tray.rs');
  const fallback = tray.split('pub fn on_window_event')[1];
  assert.ok(fallback.indexOf("window.eval(CLOSE_EVENT)") < fallback.indexOf('AsyncMessageDialog'), 'the page is asked before the fallback dialog');
  assert.doesNotMatch(tray.split('pub fn on_window_event')[0], /MessageDialog::new/, 'tray menu exit uses in-page notices');
  assert.match(chrome, /ClosePrompt[\s\S]*HideToTray[\s\S]*ExitApp/);
  assert.match(lib, /updates::check_updates,/);
  const bootstrap = lib.split('fn bootstrap_state')[1].split('#[tauri::command]')[0];
  assert.doesNotMatch(bootstrap, /ensure_owner\(/, 'read-only launcher status does not take runtime ownership');
  assert.match(lib, /on_window_event\(tray::on_window_event\)/);
  const ui = read('ui/window-chrome.js');
  for(const action of ['minimize','toggle_maximize','close','start_page','check_updates','uninstall']) assert.ok(ui.includes(action));
  assert.match(ui, /attachShadow/);
  assert.match(ui, /if \(window\.top !== window\) return;\s*\n\s*if \(document\.readyState/, 'embedded frames never get the window chrome');
  assert.match(ui, /aria-label="应用菜单"/);
  assert.match(ui, /event.key === 'Escape'/);
  for (const name of ["'neo:close-requested'", "'neo:desktop-notice'", "action: 'close_prompt'", 'data-close="hide_to_tray"', 'data-close="exit_app"', '<span>检查更新</span>']) assert.ok(ui.includes(name), name);
  assert.doesNotMatch(ui, /·/);
});
