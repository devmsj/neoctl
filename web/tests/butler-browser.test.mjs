// Built, unmodified App + real Edge + native SSE: the sidebar's butler page and the duty island of butler sessions.
// Run: npm --prefix web run build && node --test web/tests/butler-browser.test.mjs
// BUTLER_SCREENSHOTS=<dir> also writes light, dark and glass screenshots of the list, the island and a split.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { extname, join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { observabilitySnapshot } from './observability-browser-fixture.mjs'

const require = createRequire(import.meta.url)
let playwright
for (const location of [process.env.PLAYWRIGHT_CORE_PATH, '../../desktop/.cache/ui-test/node_modules/playwright-core', join(tmpdir(), 'neoctl-observability-tests/node_modules/playwright-core'), 'playwright-core'].filter(Boolean)) {
  try { playwright = require(location); break } catch {}
}
assert.ok(playwright, 'Set PLAYWRIGHT_CORE_PATH to installed playwright-core')
const browser = await playwright.chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true })
after(() => browser.close())
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const shots = process.env.BUTLER_SCREENSHOTS
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function until(fn, message, timeout = 8000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (await fn()) return; await sleep(20) }
  assert.fail(message)
}

const MINUTE = 60_000
const iso = offset => new Date(Date.now() + offset).toISOString()
const agentTask = (taskId, description) => ({ kind: 'agent', taskId, agentId: `${taskId}-agent`, agentType: 'general-purpose', description, status: 'completed', runGeneration: 1,
  createdAt: iso(-60 * MINUTE), startedAt: iso(-60 * MINUTE), completedAt: iso(-50 * MINUTE), progress: { totalToolUseCount: 3 }, pendingMessageCount: 0 })
const lines = (prefix, count) => Array.from({ length: count }, (_, i) => ({ id: i + 1, kind: i % 2 ? 'assistant' : 'user', text: `${prefix}_LINE_${i + 1}` }))
const alarm = (wakeId, offset, note = '') => ({ wakeId, note, dueAt: iso(offset), status: 'scheduled' })
const result = (text, offset) => ({ text, at: iso(offset) })

function duties() {
  const blog = result('证书已于 03:38 过期，续期需要你授权。', -20 * MINUTE)
  const cert = result('3 个域名的证书都还有 30 天以上。', -60 * MINUTE)
  return {
    B1: {
      duties: [
        { id: 'blog', title: '博客站可用性', cadence: '每 10 分钟', status: 'needs_user', updatedAt: blog.at, result: blog, history: [blog, result('正常', -30 * MINUTE)], alarms: [alarm('w-blog', 12 * MINUTE)] },
        { id: 'cert', title: '证书到期检查', cadence: '每天 09:00', status: 'active', updatedAt: cert.at, result: cert, history: [cert, result('3 个域名的证书都正常', -25 * 60 * MINUTE), result('证书正常', -49 * 60 * MINUTE)], alarms: [alarm('w-cert', 90 * MINUTE)] },
        { id: 'feed', title: '框架反馈整理', cadence: '每天 09:30', status: 'active', updatedAt: iso(-2 * 60 * MINUTE), result: result('新增 4 条反馈，1 条重复已合并。\n其中 2 条关于分屏布局。', -2 * 60 * MINUTE), history: [], alarms: [alarm('w-feed', 150 * MINUTE)], working: true },
        { id: 'nas', title: 'NAS 备份检查', cadence: '每天 04:00', status: 'paused', updatedAt: iso(-5 * 60 * MINUTE), result: result('按你的要求暂停到周一。', -5 * 60 * MINUTE), history: [], alarms: [] },
        { id: 'dns', title: '迁移 DNS 解析', cadence: '一次性', status: 'done', updatedAt: iso(-48 * 60 * MINUTE), result: result('已切到新服务商，旧记录已清理。', -48 * 60 * MINUTE), history: [], alarms: [] },
      ],
      upcoming: [alarm('w-note', 135 * MINUTE, '提醒你看周报草稿')],
      attention: [],
    },
    B2: {
      duties: [{ id: 'repo', title: '依赖更新巡检', cadence: '每天 08:00', status: 'active', updatedAt: iso(-MINUTE), result: null, history: [], alarms: [alarm('w-repo', 40 * MINUTE)] }],
      upcoming: [],
      attention: [],
    },
  }
}

async function fixture(t, { start = 'S', untitled = false, viewport = { width: 1440, height: 900 } } = {}) {
  const now = Date.now()
  const sessions = [
    { sessionId: 'S', title: '代码审查', updatedAt: new Date(now - 5 * MINUTE).toISOString() },
    { sessionId: 'N2', title: '读书笔记', updatedAt: new Date(now - 90 * MINUTE).toISOString() },
  ]
  const butlers = [
    { sessionId: 'B1', title: '运维值守', mode: 'butler', updatedAt: new Date(now - 2 * MINUTE).toISOString() },
    { sessionId: 'B2', title: '仓库维护', mode: 'butler', updatedAt: new Date(now - 30 * MINUTE).toISOString() },
  ]
  const overviews = duties(), states = new Map()
  if (untitled) {
    delete butlers[0].title
    states.set(start, { lines: [] })
  }
  function sync(id, patch) {
    states.set(id, { ...states.get(id), ...patch })
    for (const client of clients) if (client.id === id) client.res.write(`event: sync\ndata: ${JSON.stringify(snapshot(id))}\n\n`)
  }
  const clients = new Set(), butlerClients = new Set(), requests = [], errors = []
  const find = id => [...sessions, ...butlers].find(item => item.sessionId === id)
  const snapshot = id => {
    const session = find(id) || find('S')
    return observabilitySnapshot({
      supportsButlerEvents: session.mode === 'butler', session: { ...session }, lines: lines(session.sessionId, 24),
      agentTaskHistory: [agentTask(`${session.sessionId}-t1`, '检查证书')], runControl: { state: 'idle', canPause: false, canResume: false },
      ...states.get(session.sessionId),
    })
  }
  const json = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)) }
  const body = req => new Promise(done => { let raw = ''; req.on('data', chunk => { raw += chunk }); req.on('end', () => { try { done(JSON.parse(raw || '{}')) } catch { done({}) } }) })
  const changed = id => { for (const client of clients) if (client.id === id && client.shared) client.res.write('event: butler.changed\ndata: {}\n\n') }
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost')
      if (url.pathname.startsWith('/api/') || url.pathname === '/events') {
        const entry = { method: req.method, path: url.pathname, params: Object.fromEntries(url.searchParams) }
        requests.push(entry)
        if (req.method === 'POST') entry.body = await body(req)
        const id = url.searchParams.get('sessionId') || start
        if (url.pathname === '/events') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
          res.write(`event: sync\ndata: ${JSON.stringify(snapshot(id))}\n\n`)
          const client = { id, res, shared: url.searchParams.get('butlerEvents') === '1' }; clients.add(client); res.on('close', () => clients.delete(client)); return
        }
        if (url.pathname === '/api/butler/events') {
          if (!overviews[id] && !butlers.some(item => item.sessionId === id)) return json(res, { error: 'Butler session not found.' }, 404)
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
          res.write('event: butler.changed\ndata: {}\n\n')
          const client = { id, res }; butlerClients.add(client); res.on('close', () => butlerClients.delete(client)); return
        }
        if (url.pathname === '/api/butler/overview') {
          if (!butlers.some(item => item.sessionId === id)) return json(res, { error: 'Butler session not found.' }, 404)
          return json(res, overviews[id] || { duties: [], upcoming: [], attention: [] })
        }
        if (url.pathname === '/api/butler/cancel') throw new Error('the island must not cancel alarms directly')
        if (url.pathname === '/api/sessions/new' && entry.body.mode === 'butler') {
          const created = { sessionId: `B${butlers.length + 1}`, mode: 'butler', createdAt: new Date().toISOString() }
          butlers.unshift(created)
          return json(res, { ok: true, sessionId: created.sessionId, mode: 'butler' })
        }
        if (url.pathname === '/api/sessions/flag') find(entry.body.sessionId).flag = entry.body.flag
        if (url.pathname === '/api/sessions/rename') {
          const item = find(entry.body.sessionId)
          item.title = item.customTitle = entry.body.title
          return json(res, { ok: true, sessionId: item.sessionId, customTitle: item.customTitle })
        }
        if (req.method === 'POST') return json(res, { ok: true })
        if (url.pathname === '/api/state') return json(res, snapshot(id))
        if (url.pathname === '/api/auth/status') return json(res, { isolation: false, user: null })
        if (url.pathname === '/api/sessions') {
          const flag = url.searchParams.get('flag')
          const list = (url.searchParams.get('mode') === 'butler' ? butlers : sessions).filter(item => !flag || (flag === 'any' ? item.flag : item.flag === flag))
          const page = Number(url.searchParams.get('page') || 1), size = Number(url.searchParams.get('pageSize') || 10)
          return json(res, { sessions: list.slice((page - 1) * size, page * size), total: list.length, totalPages: Math.max(1, Math.ceil(list.length / size)), page })
        }
        return json(res, {})
      }
      const path = resolve(dist, url.pathname === '/' ? 'index.html' : '.' + url.pathname)
      if (!path.startsWith(resolve(dist) + sep)) { res.writeHead(403); res.end(); return }
      res.setHeader('Content-Type', { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[extname(path)] || 'application/octet-stream')
      res.end(await readFile(path))
    } catch (error) { errors.push(`fixture: ${error.stack}`); if (!res.headersSent) json(res, {}, 500); else res.end() }
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const context = await browser.newContext({ viewport })
  const page = await context.newPage(); page.setDefaultTimeout(8000)
  page.on('pageerror', e => errors.push(e.stack || e.message))
  t.after(async () => {
    await context.close()
    for (const c of [...clients, ...butlerClients]) c.res.destroy()
    server.closeAllConnections(); await new Promise(r => server.close(r))
    assert.deepEqual(errors, [])
  })
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  if (untitled) await until(() => [...clients].some(client => client.id === start), 'blank session connected')
  else await page.getByText(`${start}_LINE_24`, { exact: true }).waitFor()
  return { page, requests, overviews, butlers, clients, changed, sync }
}

const butlerRows = page => page.locator('.butler-scroll .quick-session')
const pill = page => page.locator('.butler-summary')
async function openButlerPage(page) {
  await page.getByRole('tab', { name: '管家' }).click()
  await butlerRows(page).first().waitFor()
}
// The app's own theme switch (light -> dark -> system), so the appearance variables follow as for a user.
async function setTheme(page, dark) {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (await page.evaluate(dark => (document.documentElement.dataset.theme === 'dark') === dark, dark)) return
    await page.getByRole('button', { name: '应用菜单' }).first().click()
    await page.locator('[data-theme-cycle]:visible').first().click()
    await page.keyboard.press('Escape')
    await sleep(80)
  }
  assert.fail(`theme ${dark ? 'dark' : 'light'} not reached`)
}
async function themes(page, name, shoot) {
  if (!shots) return
  await mkdir(shots, { recursive: true })
  for (const theme of ['light', 'dark', 'glass']) {
    await setTheme(page, theme !== 'light')
    await page.evaluate(theme => {
      const root = document.documentElement
      if (theme === 'glass') {
        root.dataset.desktop = 'true'; root.dataset.windowMaterial = 'on'
        root.style.setProperty('--appearance-window-transparency', '48')
        // A desktop window shows what is behind it: stand in a colorful backdrop under the transparent page.
        const backdrop = document.getElementById('glass-backdrop') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'glass-backdrop' }))
        backdrop.style.cssText = 'position:fixed;inset:0;z-index:-1;pointer-events:none'
        // Background images go through the page's surface-image role.
        backdrop.style.setProperty('--neo-surface-image', 'radial-gradient(900px 600px at 78% 12%,#3a2f86 0,transparent 60%),radial-gradient(900px 700px at 95% 100%,#5a1f70 0,transparent 60%),linear-gradient(135deg,#1a2342,#22204a 50%,#33184d)')
      } else {
        delete root.dataset.desktop; delete root.dataset.windowMaterial
        root.style.removeProperty('--appearance-window-transparency'); document.getElementById('glass-backdrop')?.remove()
      }
    }, theme)
    await sleep(320)
    await shoot(join(shots, `${name}-${theme}.png`))
  }
  await setTheme(page, false)
  await page.evaluate(() => { const root = document.documentElement; delete root.dataset.desktop; delete root.dataset.windowMaterial; root.style.removeProperty('--appearance-window-transparency'); document.getElementById('glass-backdrop')?.remove() })
}

test('the butler page lists butlers, creates one beside the open session and opens rows; the main agent is called 管家 there', async t => {
  const { page, requests } = await fixture(t)
  assert.equal(requests.some(r => r.path === '/api/sessions' && r.params.mode === 'butler'), false, 'the butler page loads when first shown')
  assert.equal(await page.locator('.butler-island').count(), 0, 'an ordinary session has no island')
  await page.locator('.agent-switch-button').first().click()
  await page.locator('.agent-switch-menu').waitFor()
  assert.equal((await page.locator('.agent-switch-menu .agent-switch-name').first().innerText()).trim(), '主代理')
  await page.keyboard.press('Escape')

  await openButlerPage(page)
  assert.ok(requests.some(r => r.path === '/api/sessions' && r.params.mode === 'butler' && r.params.page === '1'))
  assert.deepEqual(await butlerRows(page).locator('.quick-title').allInnerTexts(), ['运维值守', '仓库维护'])
  // Same rows as the session list: 42px, no border, the hover actions (flag, open beside).
  const row = butlerRows(page).first()
  assert.equal(await row.evaluate(el => el.getBoundingClientRect().height), 42)
  await row.hover()
  assert.equal(await row.locator('.quick-act[aria-label="分屏打开"]').count(), 1)
  assert.equal(await row.locator('.quick-act[aria-label="标记"]').count(), 1)

  await page.getByRole('button', { name: '新建管家', exact: true }).click()
  await until(() => requests.some(r => r.path === '/api/sessions/new' && r.body?.mode === 'butler'), 'butler created')
  await page.getByText('B3_LINE_24', { exact: true }).waitFor()
  await page.locator('.butler-scroll .quick-session[aria-current="true"][data-key=":B3"]').waitFor()
  assert.equal(await page.locator('.quick-scroll .quick-session[data-key=":B3"]').count(), 0, 'a butler never shows in the session list')
  assert.equal(await page.locator('.butler-island').count(), 0, 'a butler with nothing on duty has no island')

  await butlerRows(page).filter({ hasText: '运维值守' }).click()
  await page.getByText('B1_LINE_24', { exact: true }).waitFor()
  await pill(page).waitFor()
  assert.equal(await page.locator('.butler-scroll .quick-session[aria-current="true"]').getAttribute('data-key'), ':B1')
  // Right click shows the same session menu as an ordinary row.
  await butlerRows(page).filter({ hasText: '仓库维护' }).click({ button: 'right' })
  const menu = page.getByRole('menu', { name: '会话操作' })
  await menu.waitFor()
  assert.match(await menu.innerText(), /重命名/)
  await page.keyboard.press('Escape')

  assert.equal(await page.locator('.agent-switch-button').first().getAttribute('aria-label'), '正在观察管家')
  await page.locator('.agent-switch-button').first().click()
  await page.locator('.agent-switch-menu').waitFor()
  assert.equal((await page.locator('.agent-switch-menu .agent-switch-name').first().innerText()).trim(), '管家')
  if (shots) {
    await page.keyboard.press('Escape')
    await themes(page, 'butler-list', path => page.locator('.sidebar').screenshot({ path }))
  }
})

test('the current butler paints its first request on the running sync and reveals the generated title', async t => {
  const { page, sync, butlers } = await fixture(t, { start: 'B1', untitled: true })
  await openButlerPage(page)
  // The list endpoint only knows the untitled session. It cannot supply the request or title.
  const session = butlers[0]
  const row = page.locator('.butler-scroll .quick-session[aria-current="true"]')
  // Before any input, the row shows the session's time like any untitled row; never a blank.
  const placeholder = row.locator('.quick-title[data-state="time"] > span')
  await placeholder.waitFor({ state: 'attached' })
  assert.match(await placeholder.innerText(), /\d{4}\/\d\d\/\d\d \d\d:\d\d/)
  sync('B1', { lines: [{ id: 1, kind: 'user', text: '每天检查证书有效期' }], busy: true, runningSessionIds: ['B1'] })
  const naming = row.locator('.quick-title[data-state="naming"] > span')
  await naming.waitFor()
  assert.equal(await naming.innerText(), '每天检查证书有效期')
  assert.match(await naming.evaluate(el => getComputedStyle(el).backgroundImage), /linear-gradient/, 'transparent lettering must have a painted gradient')
  sync('B1', { session: { ...session, title: '证书巡检' } })
  const revealed = row.locator('[data-state="title"] .quick-title-reveal')
  await revealed.waitFor()
  assert.equal(await revealed.innerText(), '证书巡检')
})

test('the island: one line by priority, a sheet in place, action requests go to the butler, only overview changes the island', async t => {
  const { page, requests, overviews, changed, sync } = await fixture(t, { start: 'B1' })
  await pill(page).waitFor()
  const text = await pill(page).innerText()
  assert.match(text, /需要你\s*博客站可用性/)
  assert.ok(!text.includes('·'))
  assert.equal(await pill(page).locator('.butler-summary-sep').count(), 1)
  const pillStyle = await pill(page).evaluate(el => ({ radius: getComputedStyle(el).borderTopLeftRadius, edge: getComputedStyle(el.querySelector('.butler-summary-edge')).animationDuration, size: getComputedStyle(el).fontSize, root: getComputedStyle(document.documentElement).getPropertyValue('--appearance-radius').trim() }))
  assert.equal(pillStyle.edge, '4.5s'); assert.equal(pillStyle.size, '13px')
  assert.notEqual(pillStyle.radius, '16px')
  if (pillStyle.root) assert.equal(pillStyle.radius, pillStyle.root)
  // Centered at the top of the conversation, and it stays there while the conversation scrolls.
  const panel = await page.locator('.chat-panel').first().boundingBox(), box = await pill(page).boundingBox()
  assert.ok(Math.abs(box.x + box.width / 2 - (panel.x + panel.width / 2)) <= 2, 'centered')
  assert.ok(box.y - panel.y < 20, 'at the top')
  await page.locator('.transcript').first().evaluate(el => { el.scrollTop = 400 })
  await sleep(50)
  assert.equal((await pill(page).boundingBox()).y, box.y)
  if (shots) await themes(page, 'island-collapsed', path => page.screenshot({ path, clip: { x: panel.x, y: panel.y, width: panel.width, height: 220 } }))

  await pill(page).click()
  const sheet = page.locator('.butler-sheet')
  await until(async () => await sheet.evaluate(el => getComputedStyle(el).visibility === 'visible' && getComputedStyle(el).opacity === '1'), 'sheet opens')
  assert.equal(await pill(page).getAttribute('aria-expanded'), 'true')
  assert.deepEqual(await sheet.locator('.butler-task-name').allInnerTexts(), ['博客站可用性', '证书到期检查', '框架反馈整理', 'NAS 备份检查', '提醒你看周报草稿'])
  assert.equal(await sheet.locator('.butler-gap').count(), 4, 'needs you | on duty | paused | reminders | finished')
  assert.equal((await sheet.locator('.butler-done-toggle').innerText()).trim(), '展开已结束 1')
  assert.match(await sheet.locator('.butler-task.is-needs_user .butler-task-ask').innerText(), /证书已于 03:38 过期，续期需要你授权。\s*写回复/)
  assert.equal(await sheet.locator('.butler-task-ask').count(), 1, 'only the duty that needs you speaks')
  // The right side is a time or a runtime fact; the group says the status. A paused duty without an alarm has nothing to say there.
  assert.match(await sheet.locator('.butler-task.is-needs_user .butler-task-value').innerText(), /^(昨天 )?\d\d:\d\d$/)
  assert.equal(await sheet.locator('.butler-task.is-paused .butler-task-value').count(), 0)
  const feed = sheet.locator('.butler-task[data-key="duty:feed"]')
  assert.equal(await feed.locator('.butler-task-value').innerText(), '进行中')
  assert.equal(await feed.evaluate(el => el.classList.contains('is-working')), true)
  // The second line: when the butler last recorded something and its first line; the rest waits in the detail.
  assert.match(await feed.locator('.butler-task-sub').innerText(), /^(昨天 )?\d\d:\d\d\s+新增 4 条反馈，1 条重复已合并。$/)
  assert.equal(await sheet.locator('.butler-task.is-needs_user .butler-task-sub').count(), 0, 'the ask block already says it')
  assert.equal(await sheet.locator('.butler-task.is-reminder .butler-task-sub').count(), 0)
  assert.equal(await sheet.locator('.butler-task-dot').count(), 0, 'no status marks: the group says the status')
  assert.ok(!(await sheet.innerText()).includes('·'))
  // The sheet scrolls without showing a bar of its own.
  assert.equal(await sheet.evaluate(el => getComputedStyle(el).scrollbarWidth), 'none')
  // The theme switch is a click elsewhere, which closes the sheet: open it again for each picture.
  const reopen = async () => {
    if (await pill(page).getAttribute('aria-expanded') !== 'true') await pill(page).click()
    await until(async () => await sheet.evaluate(el => getComputedStyle(el).opacity === '1'), 'sheet open')
  }
  if (shots) await themes(page, 'island-expanded', async path => { await reopen(); await page.screenshot({ path }) })
  await reopen()

  // In place: the cadence, the earlier entries and the actions; the conclusion already stands on the row.
  const cert = sheet.locator('.butler-task[data-key="duty:cert"]')
  assert.match(await cert.locator('.butler-task-sub').innerText(), /3 个域名的证书都还有 30 天以上。$/)
  await cert.locator('.butler-task-row').click()
  await until(async () => (await cert.locator('.butler-task-more').evaluate(el => el.getBoundingClientRect().height)) > 40, 'detail opens')
  const certDetail = await cert.locator('.butler-task-detail').innerText()
  assert.match(certDetail, /每天 09:00[\s\S]*3 个域名的证书都正常[\s\S]*证书正常/)
  assert.ok(!certDetail.includes('30 天以上'), 'a single-line result is not repeated in the detail')
  assert.equal(await cert.locator('.butler-detail-history li').count(), 2)
  // A multi-line result keeps its remaining lines for the detail.
  await feed.locator('.butler-task-row').click()
  await until(async () => (await feed.locator('.butler-task-more').evaluate(el => el.getBoundingClientRect().height)) > 20, 'feed detail opens')
  assert.match(await feed.locator('.butler-detail-now').innerText(), /^其中 2 条关于分屏布局。$/)
  await cert.locator('.butler-task-row').click()
  const draft = '不要发送的草稿', composer = page.locator('.composer textarea').first()
  await composer.fill(draft); await reopen()
  const before = await cert.locator('.butler-task-value').innerText()
  await cert.getByRole('button', { name: '停止托管', exact: true }).click()
  const messages = () => requests.filter(r => ['/api/submit', '/api/submit-now'].includes(r.path))
  await until(() => messages().length === 1, 'one request sent to the butler')
  assert.equal(messages()[0].path, '/api/submit'); assert.equal(messages()[0].params.sessionId, 'B1')
  assert.deepEqual(messages()[0].body, { text: '停止托管「证书到期检查」（cert）。请先向我确认，等我回复后再操作。', attachments: [] })
  assert.equal(await composer.inputValue(), draft)
  await reopen(); assert.equal(await cert.locator('.butler-task-value').innerText(), before)
  // The reminder request while running uses the same interrupt-and-send action as the web composer.
  sync('B1', { busy: true, runControl: { state: 'running', canPause: true, canResume: false } })
  await page.locator('.composer .run-visible, .composer.run-visible').first().waitFor()
  const reminder = sheet.locator('[data-key="alarm:w-note"]')
  await reminder.locator('.butler-task-row').click()
  await reminder.getByRole('button', { name: '取消提醒' }).click()
  await until(() => messages().length === 2, 'one scoped reminder request')
  assert.equal(messages()[1].path, '/api/submit-now'); assert.equal(messages()[1].params.sessionId, 'B1')
  assert.deepEqual(messages()[1].body, { text: '取消提醒「提醒你看周报草稿」（w-note）。请先向我确认，等我回复后再操作。', attachments: [] })
  assert.equal(await composer.inputValue(), draft)
  await reopen(); await reminder.waitFor(); assert.equal(await cert.evaluate(el => el.classList.contains('is-active')), true)
  assert.ok(!requests.some(r => r.path === '/api/butler/cancel'))

  // The server's change notice refetches the overview.
  overviews.B1.upcoming = []
  overviews.B1.duties.find(duty => duty.id === 'cert').status = 'done'
  changed('B1')
  await until(async () => (await sheet.locator('.butler-done-toggle').innerText()).trim() === '展开已结束 2', 'refetched after butler.changed')
  await reminder.waitFor({ state: 'detached' })
  await sheet.locator('.butler-done-toggle').click()
  await sheet.locator('.butler-task.is-done').first().waitFor()
  assert.equal(await sheet.locator('.butler-task.is-done').count(), 2)

  // Reply fills the composer with the duty and focuses it; nothing is sent.
  await sheet.locator('.butler-task.is-needs_user').getByRole('button', { name: '写回复' }).click()
  assert.equal(await composer.inputValue(), draft + '\n关于「博客站可用性」：')
  assert.equal(await composer.evaluate(el => document.activeElement === el), true)
  assert.equal(await pill(page).getAttribute('aria-expanded'), 'false')
  assert.equal(messages().length, 2, 'writing a reply sends nothing')

  // Attention outranks everything; Escape closes the sheet.
  overviews.B1.attention = [{ kind: 'user_paused', reason: 'Automatic wakes wait for user input or Continue.' }]
  changed('B1')
  await until(async () => (await pill(page).innerText()).trim() === '已暂停', 'attention shows first')
  assert.equal(await pill(page).evaluate(el => el.classList.contains('is-warn')), true)
  await pill(page).click()
  await sheet.locator('.butler-attention').waitFor()
  assert.match(await sheet.locator('.butler-attention').innerText(), /已停止，发消息后唤醒才会继续\s*写消息/)
  await sheet.getByRole('button', { name: '写消息' }).click()
  assert.equal(await composer.evaluate(el => document.activeElement === el), true)
  assert.equal(messages().length, 2)
  sync('B1', { busy: false, runControl: { state: 'paused', canPause: false, canResume: true } })
  await reopen(); await sheet.getByRole('button', { name: '继续运行' }).click()
  await until(() => requests.some(r => r.path === '/api/run/continue' && r.params.sessionId === 'B1'), 'resumes this session explicitly')
  overviews.B1.attention = [{ kind: 'persistent_error', reason: 'HTTP 401' }]; changed('B1')
  await reopen(); await sheet.getByRole('button', { name: '打开模型设置' }).click()
  await page.locator('.model-settings-content').waitFor()
  assert.equal(messages().length, 2)
})

test('a butler opens beside the current panel from its context menu and by dragging', async t => {
  const { page } = await fixture(t)
  await openButlerPage(page)
  const row = butlerRows(page).filter({ hasText: '运维值守' })
  const panel = page.locator('.split-panel[data-session-id="B1"]')
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '分屏打开' }).click()
  await panel.getByText('B1_LINE_24', { exact: true }).waitFor()
  await panel.getByRole('button', { name: '放大' }).click()
  await panel.getByRole('button', { name: '还原' }).click()
  await panel.getByRole('button', { name: '关闭面板' }).click()
  await panel.waitFor({ state: 'detached' })
  const source = await row.boundingBox(), target = await page.locator('.split-panel').boundingBox()
  await page.mouse.move(source.x + 40, source.y + source.height / 2)
  await page.mouse.down()
  await page.mouse.move(target.x + target.width * .9, target.y + target.height / 2, { steps: 18 })
  await page.locator('.split-drop[data-zone="right"]').waitFor()
  await page.mouse.up()
  await panel.getByText('B1_LINE_24', { exact: true }).waitFor()
  assert.deepEqual(await page.locator('.split-panel').evaluateAll(nodes => nodes.map(node => node.dataset.sessionId)), ['S', 'B1'])
})

test('the butler flag filter opens its manager; cards, creation and time-range deletion target butlers', async t => {
  const { page, requests } = await fixture(t)
  await openButlerPage(page)
  const row = butlerRows(page).filter({ hasText: '仓库维护' })
  await row.hover(); await row.getByRole('button', { name: '标记', exact: true }).click()
  await page.getByRole('menuitemradio', { name: '紧急' }).click()
  const filter = page.getByRole('button', { name: '按旗帜筛选', exact: true })
  await filter.click(); await page.getByRole('menuitemradio', { name: '紧急' }).click()
  await until(async () => (await butlerRows(page).allInnerTexts()).length === 1 && await row.count() === 1, 'butler list filtered by flag')
  assert.ok(requests.some(r => r.params.mode === 'butler' && r.params.flag === 'red'))
  await filter.click(); await page.locator('.quick-filter-manage').click()
  const manager = page.getByRole('dialog', { name: '管家管理' }), cards = manager.locator('.session-card')
  await cards.nth(1).waitFor()
  assert.deepEqual(await cards.locator('strong').allInnerTexts(), ['运维值守', '仓库维护'])
  await cards.first().getByRole('button', { name: '重命名会话' }).click()
  const input = manager.getByRole('textbox', { name: '会话名称' })
  await input.fill('新值守名称'); await input.press('Enter')
  await cards.first().getByText('新值守名称', { exact: true }).waitFor()
  await manager.getByRole('button', { name: '批量删除', exact: true }).click()
  await manager.getByRole('button', { name: '按时间' }).click()
  await manager.getByRole('button', { name: '删除匹配的会话' }).click()
  await until(() => requests.some(r => r.path === '/api/sessions/delete-batch' && r.body.mode === 'butler' && r.body.before && r.body.dryRun), 'range deletion preview scoped to butlers')
  await manager.getByRole('button', { name: '新建管家' }).click()
  await page.getByText('B3_LINE_24', { exact: true }).waitFor()
})

test('four butler panels stay live and leave a connection for user actions', async t => {
  const { page, butlers } = await fixture(t, { start: 'B1', viewport: { width: 2200, height: 900 } })
  butlers.push(...['B3', 'B4'].map(sessionId => ({ ...butlers[1], sessionId, title: sessionId })))
  await openButlerPage(page)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  for (const id of ['B2', 'B3', 'B4']) {
    const row = page.locator(`.butler-scroll .quick-session[data-key=":${id}"]`)
    await row.hover(); await row.getByRole('button', { name: '分屏打开' }).click()
    await page.locator(`.split-panel[data-session-id="${id}"]`).getByText(`${id}_LINE_24`, { exact: true }).waitFor()
  }
  assert.equal(await page.evaluate(async () => (await fetch('/api/sessions?mode=butler', { signal: AbortSignal.timeout(3000) })).ok), true)
})

test('split: every butler panel has its own island; an ordinary panel has none; a calm island is faint and slow', async t => {
  const { page, clients, requests } = await fixture(t, { start: 'B1' })
  await pill(page).waitFor()
  await page.locator('.quick-scroll .quick-session').filter({ hasText: '代码审查' }).hover()
  await page.locator('.quick-scroll .quick-session').filter({ hasText: '代码审查' }).locator('.quick-act[aria-label="分屏打开"]').click()
  await page.locator('.split-panel').nth(1).getByText('S_LINE_24', { exact: true }).waitFor()
  const panels = page.locator('.split-panel')
  assert.equal(await panels.nth(0).locator('.butler-island').count(), 1)
  assert.equal(await panels.nth(1).locator('.butler-island').count(), 0, 'no island on an ordinary session panel')
  await openButlerPage(page)
  await butlerRows(page).filter({ hasText: '仓库维护' }).hover()
  await butlerRows(page).filter({ hasText: '仓库维护' }).locator('.quick-act[aria-label="分屏打开"]').click()
  await panels.nth(2).locator('.butler-summary').waitFor()
  assert.equal(await page.locator('.butler-island').count(), 2)
  const calm = panels.nth(2).locator('.butler-summary')
  assert.match(await calm.innerText(), /1 项值守\s*下次 (?:明天 )?\d\d:\d\d/)
  assert.equal(await calm.locator('.butler-summary-edge').evaluate(el => getComputedStyle(el).animationDuration), '9s')
  assert.ok(Number(await calm.locator('.butler-summary-edge').evaluate(el => getComputedStyle(el).opacity)) <= .3)
  // Each panel's island is centered in its own panel, below the panel head.
  for (const index of [0, 2]) {
    const [panelBox, headBox, pillBox] = await Promise.all([panels.nth(index).boundingBox(), panels.nth(index).locator('.split-panel-head').boundingBox(), panels.nth(index).locator('.butler-summary').boundingBox()])
    assert.ok(Math.abs(pillBox.x + pillBox.width / 2 - (panelBox.x + panelBox.width / 2)) <= 3)
    assert.ok(pillBox.y >= headBox.y + headBox.height)
  }
  await until(() => ['B1', 'B2'].every(id => [...clients].some(client => client.id === id && client.shared)), 'both butler panels share their session streams')
  assert.ok(!requests.some(r => r.path === '/api/butler/events'))
  if (shots) await themes(page, 'split', path => page.screenshot({ path }))
  // Closing a panel ends its stream.
  await panels.nth(2).getByRole('button', { name: '关闭面板' }).click()
  await until(() => [...clients].every(client => client.id !== 'B2'), 'closing the panel unsubscribes')
})
