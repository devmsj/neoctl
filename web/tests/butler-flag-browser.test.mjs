// Production server + built app + Edge. Only private temporary sessions are created; no model requests.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { hashPassword } from '../isolation-auth.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || '../../desktop/.cache/ui-test/node_modules/playwright-core')
const webRoot = fileURLToPath(new URL('../', import.meta.url))

async function freePort() {
  const socket = createServer().listen(0, '127.0.0.1'); await once(socket, 'listening')
  const { port } = socket.address(); await new Promise(done => socket.close(done)); return port
}
async function serve(t, isolated) {
  const root = await mkdtemp(join(tmpdir(), 'neo-butler-flag-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const config = { enabled: isolated }
  if (isolated) {
    const passwordHash = await hashPassword('OfflineOnly')
    config.users = [{ username: 'Alice', passwordHash }]
  }
  await writeFile(join(root, 'isolation.json'), JSON.stringify(config))
  await writeFile(join(root, 'model.env'), 'MODEL_PROVIDER=openai\nOPENAI_API_KEY=offline\nOPENAI_MODEL=offline\nOPENAI_BASE_URL=http://127.0.0.1:1\n')
  const base = `http://127.0.0.1:${await freePort()}`
  const child = spawn(process.execPath, [join(webRoot, 'server.mjs'), '--core', 'local'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, APP_HOST: '127.0.0.1', APP_PORT: new URL(base).port,
      NEO_RUNTIME_TARGET: `http://127.0.0.1:${await freePort()}`, NEO_EMBED_RUNTIME: 'true', NEO_EXECUTION_BACKEND: 'local',
      NEO_WEB_DATA_DIR: root, NEO_WORKSPACE_ROOT: join(root, 'work'), NEO_WEB_PLUGINS: 'none', NEO_ISOLATION_CONFIG: join(root, 'isolation.json'),
      NEO_ENV_FILE: join(root, 'model.env'), HOME: root, USERPROFILE: root, AGENT_SESSION_DIR: join(root, 'sessions'), AGENT_SESSION_RESUME: '0',
    },
  })
  let log = ''; for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk })
  const stopped = once(child, 'exit')
  const ready = `neo web listening on ${base}, dist=`
  try {
    for (let i = 0; i < 200 && child.exitCode === null && !log.includes(ready); i++) await delay(50)
    assert.ok(log.includes(ready), `server failed to start: ${log}`)
  } catch (err) { child.kill(); await stopped; throw err }
  return { base, root, close: async () => { child.kill(); await stopped } }
}

/** A butler the user has talked to: what its first message leaves on disk (new butlers are written only then). */
async function writeButler(root, isolated, title) {
  const sessionId = randomUUID()
  const dir = isolated ? join(root, 'isolated-users', 'Alice', 'butlers', sessionId) : join(root, 'butlers', sessionId)
  await mkdir(dir, { recursive: true })
  const line = entry => JSON.stringify({ sessionId, agentId: 'main', ...entry }) + '\n'
  await writeFile(join(dir, 'transcript.jsonl'), line({ type: 'session-created', mode: 'butler' })
    + line({ type: 'message', message: { id: randomUUID(), role: 'user', blocks: [{ type: 'text', text: 'Watch the service.' }] } })
    + line({ type: 'title', title, createdAt: new Date().toISOString(), kind: 'initial' }))
  return sessionId
}

async function filterResult(page, flag, ids, click) {
  const reply = page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.pathname === '/api/sessions' && url.searchParams.get('mode') === 'butler' && url.searchParams.get('flag') === flag
  })
  const [response] = await Promise.all([reply, click()])
  assert.deepEqual((await response.json()).sessions.map(s => s.sessionId).sort(), [...ids].sort())
}
async function chooseFilter(page, name, flag, ids) {
  await page.getByRole('button', { name: '按旗帜筛选' }).click()
  await filterResult(page, flag, ids, () => page.getByRole('menu', { name: '按旗帜筛选' }).getByRole('menuitemradio', { name, exact: true }).click())
}
async function setFlag(page, menuName, value, sessionId, flag) {
  const menu = page.getByRole('menu', { name: menuName, exact: true })
  const reply = page.waitForResponse(r => new URL(r.url()).pathname === '/api/sessions/flag')
  await menu.getByRole(flag ? 'menuitemradio' : 'menuitem', { name: value }).click()
  const response = await reply
  assert.deepEqual(await response.json(), { ok: true, sessionId, flag })
}

for (const isolated of [false, true]) test(`butler flags via real server (${isolated ? 'per-user roots' : 'local roots'})`, async t => {
  const server = await serve(t, isolated)
  let browser
  try {
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' })
    const page = await browser.newPage({ baseURL: server.base, viewport: { width: 1600, height: 900 } })
    page.setDefaultTimeout(10000)
    const api = page.request, errors = []; page.on('pageerror', e => errors.push(e.message))
    const post = async (path, data) => { const r = await api.post(path, { data }); assert.ok(r.ok(), await r.text()); return r.json() }
    if (isolated) await post('/api/auth/login', { username: 'Alice', password: 'OfflineOnly' })
    const create = title => writeButler(server.root, isolated, title)
    const id = await create('运维值守'), other = await create('仓库维护')
    const third = await create('证书巡检')
    assert.ok((await post('/api/sessions/flag?tabId=seed', { sessionId: third, flag: 'red' })).ok)
    const tab = page.getByRole('tab', { name: '管家' })
    const butler = page.locator(`.butler-scroll .quick-session[data-key=":${id}"]`)
    const unflagged = page.locator(`.butler-scroll .quick-session[data-key=":${other}"]`)
    const mark = name => butler.getByRole('img', { name: `标记：${name}` })
    await page.goto('/'); await tab.click(); await unflagged.waitFor()
    await butler.hover(); await butler.getByRole('button', { name: '标记' }).click()
    await setFlag(page, '标记会话', '紧急', id, 'red'); await mark('紧急').waitFor()
    await butler.click(); await page.locator(`.butler-scroll [data-key=":${id}"][aria-current="true"] .quick-flag`).waitFor()
    await butler.click({ button: 'right' }); await setFlag(page, '会话操作', '参考', id, 'blue'); await mark('参考').waitFor()
    await page.reload(); await tab.click(); await mark('参考').waitFor()
    const red = page.locator(`.butler-scroll .quick-session[data-key=":${third}"]`)
    await chooseFilter(page, '参考', 'blue', [id]); await mark('参考').waitFor()
    await unflagged.waitFor({ state: 'detached' }); await red.waitFor({ state: 'detached' })
    await chooseFilter(page, '已标记', 'any', [id, third]); await red.waitFor(); await mark('参考').waitFor()
    assert.equal(await unflagged.count(), 0)
    await chooseFilter(page, '全部', null, [id, other, third]); await unflagged.waitFor()
    await chooseFilter(page, '参考', 'blue', [id]); await red.waitFor({ state: 'detached' })
    await butler.click({ button: 'right' }); await setFlag(page, '会话操作', '清除标记', id, null)
    await page.locator('.butler-scroll').getByText('没有匹配的管家').waitFor()
    await filterResult(page, null, [id, other, third], () => page.locator('.butler-scroll').getByRole('button', { name: '显示全部' }).click())
    await butler.waitFor(); await red.waitFor(); await unflagged.waitFor(); assert.equal(await butler.locator('.quick-flag').count(), 0)
    assert.deepEqual(errors, [])
  } finally { try { await browser?.close() } finally { await server.close() } }
})
