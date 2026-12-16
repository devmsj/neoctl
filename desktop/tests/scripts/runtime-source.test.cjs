const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const rust = readFileSync(path.join(__dirname, '../../src-tauri/src/lib.rs'), 'utf8');
const section = (start, end) => rust.slice(rust.indexOf(start), rust.indexOf(end, rust.indexOf(start)));
const root = path.resolve(__dirname, '../..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');

test('Windows uses native file drops to preserve original paths', () => {
  const config = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.equal(config.app.windows.find(w => w.label === 'main').dragDropEnabled, true);
  assert.match(read('src-tauri/src/downloads.rs'), /WebviewWindowBuilder::from_config\(app, config\)/);
});

test('native drops use WindowContent event dispatch and never read or copy file contents', () => {
  const adapter = read('src-tauri/src/local_resources.rs');
  const drop = read('src-tauri/src/local_file_drop.rs');
  assert.match(adapter, /tauri::RunEvent::WindowEvent/);
  assert.match(adapter, /tauri::WindowEvent::DragDrop/);
  assert.doesNotMatch(adapter, /tauri::RunEvent::WebviewEvent/);
  assert.match(adapter, /PageLoadEvent::Started/);
  assert.match(drop, /super::local_resources::authorize\(&window\)/);
  assert.doesNotMatch(drop, /std::fs::(?:read|write|copy|rename)|reqwest|\/api\/uploads|expose_downloads/);
});

test('local resource adapter has no dependency on web plugins, routes or mapping storage', () => {
  const adapter = read('src-tauri/src/local_resources.rs');
  assert.doesNotMatch(adapter, /expose_downloads|\/api\/downloads|DownloadRegistry|entry\.json|\.neoctl-downloads/);
  assert.match(adapter, /SHOpenFolderAndSelectItems/);
  assert.doesNotMatch(adapter, /Command::new|cmd\.exe|powershell/);
  const capability = JSON.parse(read('src-tauri/capabilities/local-resources.json'));
  assert.deepEqual(capability.permissions, ['local-resources:allow-clipboard-read', 'local-resources:allow-clipboard-write', 'local-resources:allow-reveal-file', 'local-resources:allow-watch-file-drops', 'local-resources:allow-unwatch-file-drops', 'local-resources:allow-take-file-drop', 'local-resources:allow-open-external', 'local-resources:allow-pick-directory']);
  assert.equal(capability.local, false);
  assert.deepEqual(capability.remote.urls, ['http://127.0.0.1:*']);
  assert.match(adapter, /trusted_runtime_origin\(&current, &url\)/);
  assert.match(rust, /\.plugin\(local_resources::init\(\)\)/);
});

// Source-only regression: no build, registry, private config or runtime data access.
test('desktop build no longer reads or emits an embedded remote-control configuration', () => {
  assert.equal(existsSync(path.join(root, 'src-tauri/control_config.rs')), false);
  assert.equal(existsSync(path.join(root, 'src-tauri/src/control_config.rs')), false);
  const build = read('src-tauri/build.rs');
  assert.match(build, /tauri_build::try_build/);
  assert.match(build, /InlinedPlugin::new\(\)\.commands\(&\[\s*"clipboard_read",\s*"clipboard_write",\s*"reveal_file",\s*"open_external",\s*"pick_directory",\s*"watch_file_drops",\s*"unwatch_file_drops",\s*"take_file_drop",?\s*\]\)/);
  assert.doesNotMatch(build, /std::(?:env|fs)|serde_json|control_config/);
  const manifest = read('src-tauri/Cargo.toml');
  const buildDependencies = manifest.split('[build-dependencies]')[1].split('[dependencies]')[0];
  assert.doesNotMatch(buildDependencies, /serde_json/);
  assert.match(manifest.split('[dependencies]')[1], /serde_json\s*=/);
});

test('desktop production sources and build scripts have no remote-control injection or sync hooks', () => {
  const retired = /NEO_CONTROL_BUILD_CONFIG|NEO_DESKTOP_CONTROL_(?:CONFIG|FILE)|control_config|control-(?:config|pairing|sync-state|device)\.json|control-sync|\/api\/control|device\/register|device\/heartbeat/i;
  const inspect = (relative) => {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const file = path.join(relative, entry.name);
      if (entry.isDirectory()) inspect(file);
      else if (/\.(?:rs|[cm]?js|json|html|css|ps1)$/.test(entry.name)) {
        assert.doesNotMatch(read(file), retired, file);
      }
    }
  };
  for (const directory of ['src-tauri/src', 'scripts', 'ui']) inspect(directory);
  for (const file of ['src-tauri/build.rs', 'src-tauri/Cargo.toml', 'src-tauri/tauri.conf.json', 'package.json', 'README.md']) {
    assert.doesNotMatch(read(file), retired, file);
  }
});

test('local backend lifecycle, tray and updates remain connected without remote configuration', () => {
  assert.match(rust, /mod runtime_control;/);
  for (const command of ['runtime_status', 'start_backend', 'stop_backend', 'enter_application']) {
    assert.ok(rust.includes(`runtime_control::${command}`), command);
    assert.match(read('src-tauri/src/runtime_control.rs'), new RegExp(`(?:async )?fn ${command}\\(`));
  }
  assert.match(read('src-tauri/src/tray.rs'), /runtime_control::running/);
  assert.match(rust, /mod tray;/);
  assert.match(rust, /mod updates;/);
  assert.match(rust, /\.env\("NEO_EMBED_RUNTIME", "true"\)/);
  assert.match(rust, /\.env\("NEO_WEB_DATA_DIR", &data_dir\)/);
});

test('first-install command defaults to registry latest, not the bundled snapshot', () => {
  const install = section('async fn install_runtime(', 'async fn update_runtime(');
  assert.match(install, /RuntimeSource::RegistryLatestInstall/);
  assert.doesNotMatch(install, /RuntimeSource::Bundled/);
});

test('startup-page update retains latest source and both registry sources resolve latest Web', () => {
  assert.match(section('async fn update_runtime(', 'async fn launch_runtime('), /RuntimeSource::RegistryLatest,/);
  assert.match(section('fn web_specifier(', 'fn is_update('), /Self::RegistryLatestInstall \| Self::RegistryLatest => "latest"/);
  assert.match(section('fn is_update(', 'fn label('), /matches!\(self, Self::RegistryLatest\)/);
  assert.match(rust, /let updating = source\.is_update\(\);/);
});

test('bundling synchronizes the final updater binary after Tauri compilation', () => {
  const config = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.equal(config.build.beforeBundleCommand, 'node scripts/sync-updater.mjs');
  assert.match(read('scripts/sync-updater.mjs'), /copyFileSync\(source, destination\)/);
  assert.match(read('scripts/sync-updater.mjs'), /hash\(source\) !== hash\(destination\)/);
});

test('independent updater owns npm installation and commit follows health check', () => {
  const updater = read('src-tauri/src/bin/neoctl-updater.rs');
  assert.match(rust, /Command::new\(updater_path\(app\)\?\)/);
  assert.doesNotMatch(rust, /fn run_npm_install/);
  assert.match(read('src-tauri/src/package-download.cjs'), /--install-strategy=nested/);
  assert.match(updater, /semver\.satisfies/);
  assert.match(updater, /runtime_store::commit/);
  assert.ok(rust.indexOf('launch_version(app, &window') < rust.indexOf('write_all(b"commit'));
  assert.doesNotMatch(rust, /fs::rename\(&runtime, &backup\)/);
});

test('smoke installation defaults to latest with an explicit bundled option and compatibility check', () => {
  const smoke = readFileSync(path.join(__dirname, '../smoke/smoke-runtime-install.mjs'), 'utf8');
  assert.match(smoke, /process\.argv\.includes\('--bundled'\)/);
  assert.match(smoke, /bundled \? 'file:packages\/neoctl-web\.tgz' : 'latest'/);
  assert.match(smoke, /if \(bundled\) await cp/);
  assert.match(smoke, /semver\.satisfies\(core\.version, requirement\)/);
});
