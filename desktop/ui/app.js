'use strict';

// Presentation only: command names and payloads are the existing Tauri contract.
const api = window.__TAURI__;
const $ = (selector) => document.querySelector(selector);
const views = [...document.querySelectorAll('.view')];
const pathInput = $('#installPath');
const installButton = $('#installButton');
const browseButton = $('#browseButton');
const enterButton = $('#enterButton');
const updateButton = $('#updateRuntime');
const checkButton = $('#checkUpdates');
const retryButton = $('#retryButton');
const installLog = $('#installLog');
const cleanups = [];
// The workbench menu opens the launcher with an intent: ?intent=update or ?intent=uninstall.
const intent = (/[?&]intent=(update|uninstall)\b/.exec(window.location?.search || '') || [])[1] || '';
let disposed = false;
let busy = false;
let initialized = false;
let installedDir = '';
let defaultDir = '';
let backendRunning = false;
let runtimeComplete = false;
let externalRuntime = false;
let retryAction = 'initialize';
let retryInstallDir = '';
let registryMode = 'auto';
try { const saved = window.localStorage?.getItem('neo.registryMode'); if (['auto', 'taobao', 'official'].includes(saved)) registryMode = saved; } catch {}
const registryLabels = { auto: '自动', taobao: '镜像源', official: '官方源' };
let phase = 'booting';
let cleanupPending = false;
let directoryNeedsCleanup = false;
let estimate = 0;
let entryTimer = null, finishEntryWait = null;
let lastProgressMessage = '';
let versions = { web: '', core: '' };
let updateInfo = null, checking = false, checkedOnce = false;
const ENTRY_DURATION = 700;
const CONFIRM_WINDOW = 4000;

function on(target, event, handler) {
  target.addEventListener(event, handler);
  cleanups.push(() => target.removeEventListener(event, handler));
}

// One glass card hosts every step: the card eases to the new content height while the content fades in.
function morph(change) {
  const card = $('.installer-card');
  const from = card?.getBoundingClientRect?.().height;
  change();
  if (!from || typeof card.animate !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const to = card.getBoundingClientRect().height;
  if (Math.abs(to - from) < 1) return;
  card.classList.toggle('morphing', true);
  const animation = card.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 380, easing: 'cubic-bezier(.22,.72,.2,1)' });
  animation.onfinish = animation.oncancel = () => card.classList.toggle('morphing', false);
}

function showView(id, state, focus = true) {
  if (disposed) return;
  morph(() => applyView(id, state));
  if (focus) $(`#${id.replace('View', 'Title')}`)?.focus({ preventScroll: true });
}
function applyView(id, state) {
  phase = state;
  // The download source matters before a first install and when retrying a failed one.
  $('#sourceControls').hidden = !(state === 'error' || (state === 'ready' && !installedDir));
  closeSourceMenu();
  document.body.dataset.state = state;
  document.body.dataset.light = state === 'ready' ? (installedDir ? 'ready' : 'welcome') : state === 'error' ? 'error' : state === 'uninstall' ? 'welcome' : 'busy';
  // A step that keeps the same title (loading, then starting) keeps it still; only what changed fades in.
  const title = (view) => view?.querySelector?.('h1, h2')?.textContent;
  const before = title(views.find((view) => !view.hidden && view.id !== id));
  const next = views.find((view) => view.id === id);
  next?.classList?.toggle('keep-head', Boolean(before) && before === title(next));
  views.forEach((view) => { view.hidden = view.id !== id; });
}

function setBusy(value) {
  busy = value;
  $('#sourceButton').disabled = value;
  if (value) closeSourceMenu();
  installButton.disabled = value || !initialized || backendRunning || directoryNeedsCleanup;
  $('#clearInstallDirectory').disabled = value || Boolean(installedDir);
  browseButton.disabled = value || !initialized || Boolean(installedDir);
  pathInput.disabled = value || !initialized;
  enterButton.disabled = value || !installedDir || !runtimeComplete || (externalRuntime && !backendRunning);
  $('#startBackend').disabled = value || !installedDir || backendRunning;
  $('#stopBackend').disabled = value || !backendRunning;
  updateButton.disabled = value || !installedDir || externalRuntime || !updateInfo?.available;
  checkButton.disabled = value || checking || !installedDir || externalRuntime;
  $('#cleanupRuntime').disabled = value || !installedDir || externalRuntime;
  retryButton.disabled = value;
  enterButton.setAttribute('aria-busy', String(value));
}

// In-page two-step confirmation replaces native dialogs: the first click states the consequence.
function armed(button, label, text) {
  const now = Date.now();
  if (Number(button.dataset.armedUntil || 0) > now) { delete button.dataset.armedUntil; button.classList.toggle('armed', false); label.textContent = label.dataset.idle || label.textContent; return true; }
  label.dataset.idle = label.dataset.idle || label.textContent;
  button.dataset.armedUntil = String(now + CONFIRM_WINDOW);
  button.classList.toggle('armed', true);
  label.textContent = text;
  setTimeout(() => { if (!disposed && Number(button.dataset.armedUntil || 0) <= Date.now()) { button.classList.toggle('armed', false); label.textContent = label.dataset.idle; } }, CONFIRM_WINDOW + 50);
  return false;
}

function closeSourceMenu() {
  $('#sourceMenu').hidden = true;
  $('#sourceButton').setAttribute('aria-expanded', 'false');
}
function renderSourceSelection() {
  $('#sourceLabel').textContent = registryLabels[registryMode];
  for (const [id, mode] of [['sourceAuto','auto'], ['sourceTaobao','taobao'], ['sourceOfficial','official']]) {
    $(`#${id}`).setAttribute('aria-checked', String(registryMode === mode));
  }
}
// The run log is a live tail: a few fading lines that open up on hover or focus, fully open after a failure.
function expandLog(value) { $('#logDetails').dataset.expanded = String(Boolean(value)); }
// Opens only when the pointer actually moves over it, not when it appears under a resting cursor.
on($('#logDetails'), 'pointermove', () => { $('#logDetails').dataset.hover = 'true'; });
// Leaving the tail returns it to the newest line.
on($('#logDetails'), 'pointerleave', () => { $('#logDetails').dataset.hover = 'false'; if (document.activeElement !== installLog) installLog.scrollTop = installLog.scrollHeight; });
on(installLog, 'blur', () => { installLog.scrollTop = installLog.scrollHeight; });
on($('#sourceButton'), 'click', () => {
  if (busy || disposed) return;
  const open = $('#sourceMenu').hidden;
  $('#sourceMenu').hidden = !open;
  $('#sourceButton').setAttribute('aria-expanded', String(open));
  if (open) $('#sourceAuto').focus();
});
for (const [id, mode] of [['sourceAuto','auto'], ['sourceTaobao','taobao'], ['sourceOfficial','official']]) {
  on($(`#${id}`), 'click', () => {
    if (busy || disposed) return;
    registryMode = mode;
    try { window.localStorage?.setItem('neo.registryMode', mode); } catch {}
    renderSourceSelection(); closeSourceMenu(); $('#sourceButton').focus();
  });
}
on(document, 'pointerdown', event => { if (!$('#sourceControls').contains?.(event.target)) closeSourceMenu(); });
on(document, 'keydown', event => { if (event.key === 'Escape' && !$('#sourceMenu').hidden) { closeSourceMenu(); $('#sourceButton').focus(); } });
on($('#backButton'), 'click', () => {
  if (busy || disposed) return;
  showView('readyView', 'ready');
  if (retryAction === 'install') { $('#pathOptions').open = true; pathInput.focus(); }
});

function appendLog(line) {
  if (disposed || !String(line ?? '').trim()) return;
  $('#logDetails').hidden = false;
  const follow = installLog.scrollHeight - installLog.scrollTop - installLog.clientHeight < 32;
  installLog.textContent = `${installLog.textContent}${String(line)}\n`;
  if (installLog.textContent.length > 24000) installLog.textContent = installLog.textContent.slice(-18000);
  if (follow) installLog.scrollTop = installLog.scrollHeight;
}

function applyProgress(payload = {}) {
  if (disposed || !['installing', 'updating'].includes(phase)) return;
  if (payload.install_dir) { pathInput.value = payload.install_dir; retryInstallDir = payload.install_dir; updatePathDisplay(); }
  const value = Number(payload.percent);
  if (Number.isFinite(value)) estimate = Math.max(estimate, Math.max(0, Math.min(100, value)));
  $('#progressTitle').textContent = phase === 'updating' ? '正在更新' : '正在安装';
  $('#progressMessage').textContent = payload.message || '';
  if (payload.stage) $('#progressStage').textContent = payload.stage;
  $('#progressTrack').dataset.active = String(estimate < 100);
  $('#progressTrack').setAttribute('aria-label', phase === 'updating' ? '更新阶段进度' : '安装阶段进度');
  $('#progressPercent').textContent = `${Math.round(estimate)}%`;
  $('#progressBar').style.transform = `scaleX(${estimate / 100})`;
  $('#progressTrack').setAttribute('aria-valuenow', String(estimate));
  $('#progressTrack').setAttribute('aria-valuetext', `${payload.stage || '准备中'}，${Math.round(estimate)}%`);
  if (payload.message && payload.message !== lastProgressMessage) appendLog(payload.message);
  if (payload.message) lastProgressMessage = payload.message;
  if (payload.log && payload.log !== payload.message) appendLog(payload.log);
}

function fail(error, action) {
  if (disposed) return;
  retryAction = action;
  $('#progressTitle').textContent = action === 'launch' ? '启动未完成' : action === 'install' ? '安装未完成' : action === 'update' ? '更新未完成' : '暂时无法准备';
  $('#progressMessage').textContent = action === 'install' ? '可以重试，或返回更换目录。详情见运行记录。' : '可以重试，详情见运行记录。';
  $('#progressStage').textContent = '需要重试';
  $('#progressTrack').setAttribute('aria-valuetext', `操作失败，${Math.round(estimate)}%`);
  appendLog(error);
  expandLog(true);
  const retryLabel = action === 'refresh-install' ? '重新读取位置并启动' : action === 'launch' ? '重新启动' : action === 'update' ? '重试更新' : action === 'install' ? '重试安装' : '重新连接';
  $('#retryLabel').textContent = retryLabel;
  $('#backButton').hidden = !['install', 'update'].includes(action);
  retryButton.hidden = false;
  showView('progressView', 'error');
  // Reveal the actual failure even when the log panel just became visible.
  window.requestAnimationFrame?.(() => { if (!disposed) installLog.scrollTop = installLog.scrollHeight; });
}

async function subscribe(event, handler) {
  const unlisten = await api.event.listen(event, handler);
  // A subscription may resolve after the WebView has already navigated away.
  if (disposed) unlisten();
  else cleanups.push(unlisten);
}

function updatePathDisplay() {
  const path = pathInput.value.trim() || defaultDir;
  $('#pathDisplay').textContent = path;
  $('#pathName').textContent = path;
  $('#pathName').setAttribute('data-tooltip', path);
  $('#pathOptions').setAttribute('aria-label', installedDir ? '查看数据位置' : '更改安装位置');
}
on(pathInput, 'input', () => { directoryNeedsCleanup = false; $('#clearInstallDirectory').hidden = true; updatePathDisplay(); setBusy(busy); });

function setVersions(state) {
  versions = { web: state.web_version || '', core: state.core_version || '' };
  $('#versionStatus').textContent = installedDir ? `Web ${versions.web || '未知'} / Core ${versions.core || '未知'}` : '';
  renderVersions();
}

function renderVersions() {
  const managed = Boolean(installedDir) && !externalRuntime;
  $('#versionPanel').hidden = !managed;
  const row = (key) => {
    const item = updateInfo?.[key];
    const current = versions[key] || item?.current || '未知';
    return item?.available && item.latest && item.latest !== current ? `${current}  →  ${item.latest}` : current;
  };
  $('#webVersion').textContent = row('web');
  $('#coreVersion').textContent = row('core');
  $('#versionPanel').dataset.update = String(Boolean(updateInfo?.available));
  const status = checking ? '正在检查更新…' : updateInfo?.error ? '检查失败，详情见运行记录' : updateInfo ? (updateInfo.available ? '有可用更新' : '已是最新版本') : '';
  $('#updateStatus').textContent = status;
  updateButton.hidden = !managed || !updateInfo?.available;
  checkButton.hidden = !managed || Boolean(updateInfo?.available);
  checkButton.textContent = updateInfo ? '重新检查' : '检查更新';
  $('#updateNote').hidden = !managed || !updateInfo?.available || !backendRunning;
  setBusy(busy);
}

async function checkUpdates() {
  if (disposed || checking || !installedDir || externalRuntime) return;
  checking = true; checkedOnce = true;
  renderVersions();
  try {
    const result = await api.core.invoke('check_updates');
    if (disposed) return;
    updateInfo = result && typeof result === 'object' && result.web && result.core
      ? { web: result.web, core: result.core, available: Boolean(result.web.available || result.core.available) }
      : null;
  } catch (error) {
    if (disposed) return;
    updateInfo = { error: true, available: false };
    appendLog(error);
  } finally {
    checking = false;
    if (!disposed) {
      renderVersions();
      if (intent === 'update' && updateInfo?.available && phase === 'ready') updateButton.focus?.();
    }
  }
}
on(checkButton, 'click', () => { if (!busy) return checkUpdates(); });

function applyBootstrap(state) {
  // Any configured path is existing data, even if runtime validation failed.
  if (state.installed && !state.install_dir) throw new Error('已有安装缺少数据位置，请检查配置后重试。');
  externalRuntime = state.external_runtime === true;
  runtimeComplete = state.installed === true;
  installedDir = state.install_dir || '';
  document.body.dataset.installed = String(Boolean(installedDir));
  $('#startBackend').hidden = true;
  $('#stopBackend').hidden = externalRuntime;
  defaultDir = state.default_install_dir || '';
  pathInput.value = installedDir || defaultDir;
  updatePathDisplay();
  $('#pathOptions').open = false;
  $('#pathSummary').textContent = installedDir ? '查看目录（只读）' : '更改';
  initialized = true;
  enterButton.hidden = !installedDir;
  installButton.hidden = Boolean(installedDir);
  browseButton.disabled = Boolean(installedDir);
  pathInput.readOnly = Boolean(installedDir);
  $('#readyTitle').textContent = installedDir ? (externalRuntime ? '本地开发服务' : state.installed ? 'Neo Desktop' : '运行环境需要更新') : '安装 Neo Desktop';
  $('#readyMessage').textContent = installedDir ? (state.installed ? '' : '数据和位置都会保留，更新运行环境即可继续。') : '首次安装需要联网，约需一两分钟。';
  setVersions(state);
  $('#backendControls').hidden = !installedDir;
  setCleanup(state.cleanup_pending ? ['检测到上次更新的清理或恢复任务，将重试删除非当前版本。'] : []);
}

async function finishInstall() {
  if (busy || disposed) return;
  setBusy(true);
  let ready = false;
  try {
    const state = await api.core.invoke('bootstrap_state');
    if (disposed) return;
    if (!state.installed || !state.install_dir) throw new Error('安装已完成，但未能确认最终数据位置。请重新读取后启动。');
    applyBootstrap(state);
    ready = true;
  } catch (error) {
    fail(error, 'refresh-install');
  } finally {
    if (!disposed) setBusy(false);
  }
  if (ready && !disposed) await launch(installedDir);
}

let subscribed = false;
async function initialize() {
  let autoLaunch = true;
  if (busy || disposed) return;
  setBusy(true);
  retryButton.hidden = true;
  try {
    if (!api?.core?.invoke || !api?.event?.listen) throw new Error('请在 Neo Desktop 中打开此页面。');
    if (!subscribed) {
      // Roll back partial registration so initialization retries never duplicate events.
      const start = cleanups.length;
      try {
        await subscribe('install-progress', ({ payload }) => applyProgress(payload));
        if (disposed) return;
        await subscribe('runtime-log', ({ payload }) => appendLog(payload?.line));
        subscribed = true;
      } catch (error) {
        cleanups.splice(start).forEach((cleanup) => cleanup());
        throw error;
      }
    }
    if (disposed) return;
    const state = await api.core.invoke('bootstrap_state');
    if (disposed) return;
    autoLaunch = state.installed && state.auto_launch !== false && !intent;
    applyBootstrap(state);
    await refreshBackend();
    setBusy(false);
    if (intent === 'uninstall') showView('uninstallView', 'uninstall');
    else showView('readyView', 'ready', false);
    if (!installedDir) await checkInstallDirectory();
    if (cleanupPending && !externalRuntime) await retryCleanup();
    if (!autoLaunch && intent !== 'uninstall' && !checkedOnce) void checkUpdates();
  } catch (error) {
    autoLaunch = false;
    initialized = false;
    fail(error, 'initialize');
  } finally {
    if (!disposed) setBusy(false);
  }
  if (!disposed && initialized && installedDir && autoLaunch) await launch(installedDir);
}

async function launch(installDir) {
  if (busy || disposed) return;
  setBusy(true);
  retryButton.hidden = true;
  showView('launchView', 'launching');
  $('#launchMessage').textContent = '正在启动本地服务…';
  try {
    await api.core.invoke('launch_runtime', { installDir, deferNavigation: true });
    if (!disposed) await enterWithLight();
  } catch (error) {
    fail(error, 'launch');
  } finally {
    if (!disposed) setBusy(false);
  }
}

async function install(retry = false) {
  if (busy || !initialized || disposed || installedDir) return;
  const installDir = pathInput.value.trim() || defaultDir;
  if (!installDir) {
    $('#readyMessage').textContent = '请选择安装位置。';
    $('#pathOptions').open = true;
    pathInput.focus();
    return;
  }
  setBusy(true);
  installLog.textContent = '';
  $('#logDetails').hidden = true;
  expandLog(false);
  estimate = 0; lastProgressMessage = '';
  retryButton.hidden = true;
  showView('progressView', 'installing');
  applyProgress({ percent: 0, title: '准备运行环境', stage: '准备中', message: '正在准备安装…', log: '正在准备内置 Node.js，将联网获取最新 Web 与其兼容的 Core…' });
  let completed = false;
  try {
    if (!retry || installDir !== retryInstallDir) {
      const inspection = await api.core.invoke('inspect_install_directory', { installDir });
      if (disposed) return;
      if (inspection?.nonempty) { showDirectoryContents(inspection); showView('readyView', 'ready'); return; }
    }
    retryInstallDir = installDir;
    await api.core.invoke('install_runtime', { installDir, registryMode, retry });
    if (disposed) return;
    completed = true;
  } catch (error) {
    fail(error, 'install');
  } finally {
    if (!disposed) setBusy(false);
  }
  if (completed && !disposed) await finishInstall();
}
on($('#installForm'), 'submit', event => { event.preventDefault(); return install(); });

async function update(retry = false) {
  if (busy || disposed || !installedDir || externalRuntime) return;
  setBusy(true);
  installLog.textContent = '';
  $('#logDetails').hidden = true;
  expandLog(false);
  estimate = 0; lastProgressMessage = '';
  retryButton.hidden = true;
  showView('progressView', 'updating');
  applyProgress({ percent: 0, title: '准备更新 Web 和 Core', stage: '准备中', message: '正在连接软件源…' });
  try {
    const result = await api.core.invoke('update_runtime', { registryMode, retry });
    if (disposed) return;
    runtimeComplete = true;
    $('#readyTitle').textContent = 'Neo Desktop';
    updateInfo = { web: { available: false }, core: { available: false }, available: false };
    setVersions(result || {});
    setCleanup(result?.cleanup_pending || []);
    $('#readyMessage').textContent = cleanupPending ? '新版本已启用，旧版本清理未完成。' : '更新完成，旧版本已删除。';
    await refreshBackend();
    if (disposed) return;
    showView('readyView', 'ready');
  } catch (error) {
    try { const state = await api.core.invoke('bootstrap_state'); if (!disposed) applyBootstrap(state); } catch { /* retain original update error */ }
    await refreshBackend();
    fail(error, 'update');
  } finally {
    if (!disposed) setBusy(false);
  }
}
on(updateButton, 'click', () => update());

on(browseButton, 'click', async () => {
  if (busy || !initialized || disposed || installedDir) return;
  setBusy(true);
  try {
    const selected = await api.core.invoke('choose_install_directory', { initial: pathInput.value });
    if (!disposed && selected) { pathInput.value = selected; updatePathDisplay(); await checkInstallDirectory(); }
  } catch (error) {
    if (!disposed) { appendLog(error); $('#readyMessage').textContent = '无法选择目录，请重试或手动输入。'; }
  } finally {
    if (!disposed) { setBusy(false); browseButton.focus(); }
  }
});
async function enterWithLight() {
  if (disposed) return;
  phase = 'entering';
  document.body.dataset.state = 'entering';
  document.body.dataset.light = 'entering';
  $('.shell').inert = true;
  await new Promise(resolve => {
    finishEntryWait = resolve;
    entryTimer = setTimeout(resolve, ENTRY_DURATION);
  });
  entryTimer = null; finishEntryWait = null;
  if (disposed) return;
  try { await api.core.invoke('enter_application'); }
  finally { if (!disposed) $('.shell').inert = false; }
}
on(enterButton, 'click', async () => {
  if (busy || disposed || !installedDir || !runtimeComplete || (externalRuntime && !backendRunning)) return;
  if (!backendRunning) return launch(installedDir);
  setBusy(true);
  try { await enterWithLight(); }
  catch (error) { if (!disposed) { fail(error, 'launch'); await refreshBackend(); } }
  finally { if (!disposed) setBusy(false); }
});
on(retryButton, 'click', () => {
  if (busy || disposed) return;
  if (retryAction === 'refresh-install') return finishInstall();
  if (retryAction === 'initialize') return initialize();
  if (retryAction === 'launch') return launch(installedDir);
  if (retryAction === 'install') return install(true);
  if (retryAction === 'update') return update(true);
  return initialize();
});

on($('#confirmUninstall'), 'click', async () => {
  if (busy || disposed) return;
  setBusy(true);
  $('#uninstallMessage').textContent = '';
  try { await api.core.invoke('uninstall_desktop'); }
  catch (error) { if (!disposed) { $('#uninstallMessage').textContent = String(error); appendLog(error); } }
  finally { if (!disposed) setBusy(false); }
});
on($('#cancelUninstall'), 'click', () => {
  if (busy || disposed) return;
  try { window.history?.replaceState(null, '', window.location.pathname); } catch {}
  showView('readyView', 'ready');
  if (!checkedOnce) void checkUpdates();
});

on(document, 'visibilitychange', () => {
  document.body.classList.toggle('page-hidden', document.hidden);
});
function dispose() {
  if (disposed) return;
  disposed = true;
  if (entryTimer !== null) clearTimeout(entryTimer);
  finishEntryWait?.(); finishEntryWait = null;
  cleanups.splice(0).forEach((cleanup) => {
    try { cleanup(); } catch { /* WebView may already be disconnected. */ }
  });
}
on(window, 'pagehide', dispose);
on(window, 'beforeunload', dispose);
renderSourceSelection();
initialize();

async function refreshBackend() {
  try { backendRunning = (await api.core.invoke('runtime_status')) === true; } catch { backendRunning = false; }
  if (disposed) return;
  const status = backendRunning ? '后台运行中' : externalRuntime ? '开发服务未连接' : '后台未启动';
  $('#enterLabel').textContent = backendRunning ? '进入工作台' : '启动工作台';
  $('#stopBackend').hidden = externalRuntime || !backendRunning;
  $('#backendStatus').textContent = status;
  $('#logDetails').hidden = !installLog.textContent.trim();
  $('#runtimeIndicator').dataset.running = String(backendRunning);
  $('#runtimeIndicator').setAttribute('aria-label', status);
  $('#updateNote').hidden = !installedDir || externalRuntime || !updateInfo?.available || !backendRunning;
  setBusy(busy);
}
on($('#startBackend'), 'click', async () => {
  if (busy || disposed || externalRuntime) return;
  setBusy(true);
  try { await api.core.invoke('start_backend'); } catch (error) { if (!disposed) { $('#readyMessage').textContent = '未能启动，详情见运行记录。'; appendLog(error); expandLog(true); } }
  finally { if (!disposed) { await refreshBackend(); setBusy(false); } }
});
on($('#stopBackend'), 'click', async () => {
  if (busy || disposed || externalRuntime) return;
  const button = $('#stopBackend');
  if (!armed(button, button, '确认关闭？进行中的任务会中断')) return;
  setBusy(true);
  try { await api.core.invoke('stop_backend'); } catch (error) { if (!disposed) { $('#readyMessage').textContent = '未能关闭，详情见运行记录。'; appendLog(error); expandLog(true); } }
  finally { if (!disposed) { await refreshBackend(); setBusy(false); } }
});
const statusTimer = setInterval(() => { if (!busy && !disposed && initialized && phase === 'ready') refreshBackend(); }, 2000);
cleanups.push(() => clearInterval(statusTimer));


function setCleanup(warnings) {
  cleanupPending = warnings.length > 0;
  $('#cleanupRuntime').hidden = !cleanupPending || externalRuntime;
  $('#cleanupStatus').hidden = !cleanupPending;
  $('#cleanupStatus').textContent = warnings.join('\n');
}
async function retryCleanup() {
  if (busy || disposed || !installedDir || externalRuntime) return;
  setBusy(true);
  try {
    const warnings = await api.core.invoke('cleanup_runtime');
    if (disposed) return;
    setCleanup(warnings || []);
    if (!cleanupPending) $('#readyMessage').textContent = '旧版本已删除，仅保留当前版本。';
  } catch (error) {
    if (!disposed) setCleanup([String(error)]);
  } finally { if (!disposed) setBusy(false); }
}
on($('#cleanupRuntime'), 'click', retryCleanup);


function showDirectoryContents(info) {
  directoryNeedsCleanup = Boolean(info?.nonempty);
  $('#clearInstallDirectory').hidden = !directoryNeedsCleanup;
  if (directoryNeedsCleanup) $('#readyMessage').textContent = `此目录已有内容：${(info.entries || []).slice(0, 8).join('、')}。不会自动覆盖，请先备份后清空，或更换目录。`;
  setBusy(busy);
}
async function checkInstallDirectory() {
  if (disposed || installedDir) return;
  const installDir = pathInput.value.trim() || defaultDir;
  const info = await api.core.invoke('inspect_install_directory', { installDir });
  if (!disposed) showDirectoryContents(info);
}
on($('#clearInstallDirectory'), 'click', async () => {
  if (busy || disposed || installedDir) return;
  if (!armed($('#clearInstallDirectory'), $('#clearLabel'), '再次点击，永久删除目录内容')) return;
  setBusy(true);
  try {
    const installDir = pathInput.value.trim() || defaultDir;
    const cleared = await api.core.invoke('clear_install_directory', { installDir });
    if (disposed || !cleared) return;
    const info = await api.core.invoke('inspect_install_directory', { installDir });
    if (disposed) return;
    showDirectoryContents(info);
    if (info?.nonempty) throw new Error('目录仍有内容，清理未完成，不允许安装。');
    $('#readyMessage').textContent = '已验证目录为空且可写，可以安装。';
  } catch (error) {
    if (!disposed) { directoryNeedsCleanup = true; $('#clearInstallDirectory').hidden = false; $('#readyMessage').textContent = String(error); }
  } finally { if (!disposed) setBusy(false); }
});
