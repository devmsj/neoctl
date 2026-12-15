// An isolation administrator's entry opens and creates no session: the main area stays empty (and nothing reaches the
// runtime for this tab) until a session is opened from the list. Regular users still get their session.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { hashPassword } from '../isolation-auth.mjs';
import { createIsolationMode } from '../isolation.mjs';
import { openSessionManagerFromAppMenu } from './session-manager-entry.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.NEO_PLAYWRIGHT_MODULE || '../../desktop/.cache/ui-test/node_modules/playwright-core');
process.env.NEO_CORE_SOURCE = 'local';
process.env.NEO_WEB_PLUGINS = 'none';
process.env.NEO_EXECUTION_BACKEND = 'local';
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-admin-entry-'));
const passwordHash = await hashPassword('BrowserTestOnly');
await fs.writeFile(path.join(root, 'isolation.json'), JSON.stringify({ enabled: true, users: [{ username: 'Alice', passwordHash }, { username: 'Admin', passwordHash, role: 'admin' }] }));
process.env.NEO_ENV_FILE = path.join(root, 'model.env');
await fs.writeFile(process.env.NEO_ENV_FILE, 'MODEL_PROVIDER=openai\nOPENAI_API_KEY=BrowserTestOnly\nOPENAI_MODEL=browser-model\n');
process.env.NEO_SYSTEM_PROMPT_PATH = path.join(root, 'system.md');
const sessionsOf = username => path.join(root, 'isolated-users', username, 'sessions');
async function seed(username, sessionId, title) {
  const dir = path.join(sessionsOf(username), sessionId);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'transcript.jsonl'), JSON.stringify({ type: 'title', sessionId, agentId: 'main', title, createdAt: new Date().toISOString() }) + '\n');
}
await seed('Alice', 'alice-entry-session', 'Alice 的会话');
await seed('Admin', 'admin-entry-session', '超管自己的会话');
// Session directories (the list's own summary cache is no session).
const listSessions = async username => (await fs.readdir(sessionsOf(username), { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
const mode = await createIsolationMode({ dataRoot: root, workspaceRoot: path.join(root, 'work'), pluginDir: path.join(root, 'plugins'),
  memoryState: () => ({ current: { rss: 104857600, heapUsed: 10485760, external: 1024, at: new Date().toISOString() }, history: [] }),
});
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (await mode.route(req, res, url)) return;
    const filename = path.join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    res.setHeader('Content-Type', { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(filename)] || 'application/octet-stream');
    res.end(await fs.readFile(filename));
  } catch { res.writeHead(404); res.end(); }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const shots = process.env.NEO_ADMIN_SCREENSHOT_DIR;
// Requests that bind (and so create or load) a runtime session for the tab.
const SESSION_BOUND = /^\/(?:events|api\/(?:state|runtime-context|session-tools|session-plugins|history))$/;
let browser;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let bound = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (SESSION_BOUND.test(url.pathname)) bound.push(url.pathname + url.search);
  });
  const running = owner => page.evaluate(async owner => (await fetch(`/api/sessions/running${owner ? `?ownerUsername=${owner}` : ''}`)).json(), owner);
  async function login(username) {
    if (await page.getByRole('button', { name: '退出登录', exact: true }).count()) await page.getByRole('button', { name: '退出登录', exact: true }).click();
    await page.getByRole('form', { name: '用户登录' }).waitFor();
    await page.getByLabel('用户名', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill('BrowserTestOnly');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('button', { name: '退出登录', exact: true }).waitFor();
  }
  const row = title => page.locator('.sidebar .quick-session').filter({ hasText: title });
  async function assertEmpty(label, { liveSessions = [] } = {}) {
    await row('Alice 的会话').waitFor();
    await row('超管自己的会话').waitFor();
    await page.waitForTimeout(600);
    assert.deepEqual(bound, [], `${label}: no session-bound request`);
    assert.equal(await page.locator('.split-workspace .chat-panel.is-unopened').count(), 1, label);
    assert.equal(await page.locator('.split-workspace .rows-transcript, form.composer, .split-workspace .loading-ring, .session-opening').count(), 0, label);
    assert.equal((await page.locator('.split-workspace').innerText()).trim(), '', `${label}: no text in the main area`);
    assert.equal(await page.locator('.sidebar .quick-session[aria-current="true"]').count(), 0, label);
    assert.equal(await page.getByRole('button', { name: '新建会话', exact: true }).count(), 0, label);
    assert.equal(await page.locator('.mobile-session-title').count(), 0, label);
    assert.equal(await page.locator('[data-card="tasks"], [data-card="speed"]').count(), 0, `${label}: no session-bound cards`);
    await page.locator('.memory-card').waitFor({ state: 'attached' });
    assert.deepEqual((await running()).liveSessionIds, liveSessions, `${label}: the admin router holds no new session`);
    assert.deepEqual(await listSessions('Admin'), ['admin-entry-session'], `${label}: nothing written for the admin`);
  }

  await page.goto(base);
  await login('Admin');
  await assertEmpty('admin login');
  if (shots) {
    await fs.mkdir(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, 'admin-empty-desktop.png') });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.split-workspace .chat-panel.is-unopened').count(), 1);
  assert.equal((await page.locator('.split-workspace').innerText()).trim(), '');
  if (shots) await page.screenshot({ path: path.join(shots, 'admin-empty-phone.png') });
  await page.locator('.mobile-nav-menu summary').click();
  assert.equal(await page.locator('.mobile-nav-menu nav').getByRole('button', { name: '新建会话', exact: true }).count(), 0);
  assert.equal(await page.locator('.mobile-nav-menu nav').getByRole('button', { name: '后台任务', exact: true }).count(), 0);
  await page.locator('.mobile-nav-menu summary').click();
  await page.setViewportSize({ width: 1440, height: 1000 });

  // A fresh load of the tab stays empty as well.
  await page.reload();
  await page.getByRole('button', { name: '退出登录', exact: true }).waitFor();
  await assertEmpty('admin reload');

  // Opening another user's session from the list works as before.
  await row('Alice 的会话').click();
  await page.locator('.split-workspace .rows-transcript').waitFor();
  await page.waitForFunction(() => document.title === 'Alice 的会话');
  assert.equal(await page.locator('.split-workspace .chat-panel.is-unopened').count(), 0);
  assert.equal(await page.locator('form.composer').count(), 0, 'admin view stays read-only');
  assert.equal(await page.locator('.sidebar .quick-session[aria-current="true"]').filter({ hasText: 'Alice 的会话' }).count(), 1);
  assert.ok(bound.some(url => url.startsWith('/api/state?') && url.includes('sessionId=alice-entry-session') && url.includes('ownerUsername=Alice')), JSON.stringify(bound));
  for (let i = 0; i < 50 && !bound.some(url => url.startsWith('/events?')); i++) await page.waitForTimeout(100);
  assert.ok(bound.some(url => url.startsWith('/events?') && url.includes('ownerUsername=Alice')), JSON.stringify(bound));
  assert.ok((await running('Alice')).liveSessionIds.includes('alice-entry-session'));
  assert.deepEqual((await running()).liveSessionIds, [], 'opening Alice\'s session creates nothing for the admin');

  // A reload of the tab restores the session it opened.
  bound = [];
  await page.reload();
  await page.locator('.split-workspace .rows-transcript').waitFor();
  await page.waitForFunction(() => document.title === 'Alice 的会话');
  assert.ok(bound.some(url => url.startsWith('/api/state?') && url.includes('sessionId=alice-entry-session')), JSON.stringify(bound));

  // The admin's own session opens too.
  await row('超管自己的会话').click();
  await page.waitForFunction(() => document.title === '超管自己的会话');
  assert.equal(await page.locator('form.composer').count(), 0);
  assert.deepEqual(await listSessions('Admin'), ['admin-entry-session']);

  // A new login starts empty again.
  bound = [];
  await login('Admin');
  // (The session the admin opened above is still loaded on the server; the login adds none.)
  await assertEmpty('admin login again', { liveSessions: ['admin-entry-session'] });
  // The session manager opens one as well.
  await openSessionManagerFromAppMenu(page);
  const managed = page.getByRole('article').filter({ hasText: 'Alice 的会话' });
  await managed.getByRole('button', { name: '打开' }).click();
  await managed.waitFor({ state: 'hidden' });
  await page.locator('.split-workspace .rows-transcript').waitFor();
  await page.waitForFunction(() => document.title === 'Alice 的会话');
  assert.equal(await page.locator('.split-workspace .chat-panel.is-unopened').count(), 0);

  // A regular user still gets a session at once.
  bound = [];
  await login('Alice');
  await page.locator('form.composer').waitFor();
  await page.locator('.split-workspace .rows-transcript').waitFor();
  assert.ok(bound.some(url => url.startsWith('/api/state?')), JSON.stringify(bound));
  assert.equal(await page.locator('.split-workspace .chat-panel.is-unopened').count(), 0);
  assert.ok(await page.getByRole('button', { name: '新建会话', exact: true }).count() > 0);
  assert.ok((await running()).liveSessionIds.length > 0, 'the regular user has a live session');

  assert.deepEqual(errors, []);
  console.log('PASS: admin entry opens and creates no session; opening one from the list works; regular users unchanged');
} finally {
  await browser?.close(); mode.close(); server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await fs.rm(root, { recursive: true, force: true });
}
