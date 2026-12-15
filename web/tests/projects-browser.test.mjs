import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'
import { emptyAppearance } from '../shared/appearance.mjs'

const NEO = 'C:\\work\\neoctl', CPA = 'D:\\work\\CLIProxyAPI', EAMIS = 'D:\\projects\\eamis', SCRATCH = 'C:\\neo\\workspace\\'
const shots = name => join(tmpdir(), `neo-projects-${name}.png`)

/**
 * A runtime with the project API. neoctl holds n1..n7, CLIProxyAPI c1, eamis nothing; u0 (open) and u1..u3 are in no
 * project. A session's project is its directory when that directory is a (not removed) project.
 */
function projectRuntime({ empty = false, accent = '' } = {}) {
  const now = Date.now(), at = minutes => new Date(now - minutes * 60_000).toISOString()
  const api = {
    projects: empty ? [] : [{ path: NEO, name: 'neoctl' }, { path: CPA, name: 'CLIProxyAPI' }, { path: EAMIS, name: 'eamis' }],
    sessions: [
      { sessionId: 'u0', title: '当前会话', updatedAt: at(0), dir: SCRATCH + '1' },
      ...(empty ? [] : Array.from({ length: 7 }, (_, i) => ({ sessionId: `n${i + 1}`, title: `neo 任务 ${i + 1}`, updatedAt: at(5 + i * 300), dir: NEO }))),
      ...(empty ? [] : [{ sessionId: 'c1', title: 'CPA 凭证', updatedAt: at(30), dir: CPA }]),
      { sessionId: 'u1', title: '散会话 1', updatedAt: at(10), dir: SCRATCH + '2' },
      { sessionId: 'u2', title: '散会话 2', updatedAt: at(5000), dir: SCRATCH + '3' },
      { sessionId: 'u3', title: '散会话 3', updatedAt: at(7000), dir: SCRATCH + '4' },
    ],
    calls: [], pins: [], running: new Set(), tabs: {}, paths: [SCRATCH + '1'], seq: 0, hold: null, held: [],
  }
  const projectOf = s => api.projects.some(p => p.path === s.dir && !p.hidden) ? s.dir : null
  const json = (route, body, status = 200) => route.fulfill({ status, json: body })
  const appearance = emptyAppearance()
  if (accent) { appearance.light = { accent }; appearance.dark = { accent } }
  api.handle = async route => {
    const request = route.request(), url = new URL(request.url()), body = request.method() === 'POST' ? request.postDataJSON() : null
    const path = url.pathname
    if (body && (path.startsWith('/api/projects') || ['/api/sessions/move', '/api/sessions/new', '/api/cwd/add'].includes(path))) api.calls.push({ path, body, tabId: url.searchParams.get('tabId') })
    if (path === '/api/appearance') return json(route, { config: appearance, revision: '1' }), true
    if (path === '/api/sessions/running') return json(route, { runningSessionIds: [...api.running], liveSessionIds: [] }), true
    if (path === '/api/projects') {
      if (body) {
        let project = api.projects.find(p => p.path === body.path)
        if (project) project.hidden = false
        else { project = { path: body.path, name: body.name || body.path.split('\\').at(-1) }; api.projects.unshift(project) }
        return json(route, { ok: true, project: { ...project, sessionCount: 0 } }), true
      }
      const visible = api.projects.filter(p => !p.hidden)
      return json(route, { projects: visible.map(p => ({ path: p.path, name: p.name, sessionCount: api.sessions.filter(s => s.listed !== false && projectOf(s) === p.path).length })), ungroupedCount: api.sessions.filter(s => !projectOf(s)).length }), true
    }
    if (path === '/api/projects/rename') { const project = api.projects.find(p => p.path === body.path); project.name = body.name; return json(route, { ok: true, project }), true }
    if (path === '/api/projects/remove') { api.projects.find(p => p.path === body.path).hidden = true; return json(route, { ok: true }), true }
    if (path === '/api/sessions/pin') { api.pins.push(body); api.sessions.find(s => s.sessionId === body.sessionId).pinned = body.pinned; return json(route, { ok: true, ...body }), true }
    if (path === '/api/sessions/move') {
      if (api.running.has(body.sessionId)) return json(route, { ok: false, errorCode: 'SESSION_RUNNING', error: '运行中的会话不能移动' }, 409), true
      api.sessions.find(s => s.sessionId === body.sessionId).dir = body.project || SCRATCH + `moved${++api.seq}`
      return json(route, { ok: true, sessionId: body.sessionId, project: body.project }), true
    }
    if (path === '/api/sessions/new') {
      const sessionId = `new${++api.seq}`
      api.sessions.unshift({ sessionId, title: '', updatedAt: new Date().toISOString(), dir: body.project, listed: false })
      api.tabs[url.searchParams.get('tabId')] = sessionId
      return json(route, { ok: true, sessionId }), true
    }
    if (path === '/api/sessions') {
      const project = url.searchParams.get('project') || '', q = url.searchParams.get('q') || ''
      if (project && api.hold) { api.held.push(project); await api.hold }
      const rows = api.sessions.filter(s => s.listed !== false && (!project || (project === '__none__' ? !projectOf(s) : projectOf(s) === project)) && (!q || s.title.includes(q)))
        .sort((a, b) => (b.pinned === true) - (a.pinned === true) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      const page = Number(url.searchParams.get('page') || 1), size = Number(url.searchParams.get('pageSize') || 10)
      return json(route, { sessions: rows.slice((page - 1) * size, page * size).map(({ dir, listed, pinned, ...s }) => ({ ...s, ...(pinned ? { pinned: true } : {}), workspace: dir, project: projectOf({ dir }) })), total: rows.length, totalPages: Math.max(1, Math.ceil(rows.length / size)), page }), true
    }
    if (path === '/api/cwd/scope') return json(route, { ok: true, paths: api.paths }), true
    if (path === '/api/cwd/add') { api.paths.push(body.path); return json(route, { ok: true, paths: api.paths, cwd: SCRATCH + '1' }), true }
    if (path === '/api/cwd') return json(route, { ok: true, cwd: 'D:\\work', parent: 'D:\\', entries: [{ name: 'app', path: 'D:\\work\\app' }], locations: [] }), true
    if (path === '/api/state') {
      const id = api.tabs[url.searchParams.get('tabId')] || url.searchParams.get('sessionId') || 'u0'
      const session = api.sessions.find(s => s.sessionId === id) || api.sessions[0]
      return json(route, observabilitySnapshot({ cwd: session.dir, session: { sessionId: session.sessionId, title: session.title, updatedAt: session.updatedAt } })), true
    }
    return false
  }
  return api
}
async function until(check, message) {
  for (let i = 0; i < 250; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 20)) }
  throw new Error(`timed out: ${message}`)
}
const folder = (page, name) => page.locator('.quick-project').filter({ has: page.locator('.quick-project-name', { hasText: new RegExp(`^${name}$`) }) })
const row = (page, title) => page.locator('.quick-session').filter({ has: page.locator('.quick-title', { hasText: new RegExp(`^${title}$`) }) })
const titles = locator => locator.locator('.quick-title').allTextContents()
const plus = page => page.locator('.quick-action.quick-new')
/** Hover the list's +, wait for its menu, choose an item. */
async function plusMenu(page, name) {
  await plus(page).hover()
  const menu = page.getByRole('menu', { name: '新建会话' })
  await menu.waitFor()
  await menu.getByRole('menuitem', { name, exact: true }).click()
}
const moves = api => api.calls.filter(c => c.path === '/api/sessions/move').map(c => c.body)
async function drag(page, from, to, { release = true, steps = 8 } = {}) {
  const a = await from.boundingBox(), b = await to.boundingBox()
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 + (b.y > a.y ? 8 : -8), { steps: 2 })
  await page.mouse.move(b.x + Math.min(40, b.width / 2), b.y + Math.min(14, b.height / 2), { steps })
  if (release) await page.mouse.up()
}
async function stubDesktop(page, answers) {
  await page.evaluate(values => {
    window.nativeCalls = []
    const queue = [...values]
    window.__TAURI__ = { core: { invoke: async (command, args) => { window.nativeCalls.push({ command, args }); return command.endsWith('pick_directory') ? queue.shift() ?? null : undefined } } }
  }, answers)
}

test('folders sit above the ungrouped list: counts, open state kept, the open session\'s folder, 更多, empty folders', async () => {
  const api = projectRuntime()
  const ui = await createObservabilityBrowser(observabilitySnapshot(), api.handle)
  try {
    const { page } = ui
    await row(page, '散会话 1').waitFor()
    await folder(page, 'neoctl').waitFor()
    assert.deepEqual(await page.locator('.quick-project-name').allTextContents(), ['neoctl', 'CLIProxyAPI', 'eamis'])
    assert.equal(await page.locator('.quick-project-count').count(), 0, 'folders show no session count')
    assert.equal(await page.locator('.quick-projects-label').innerText(), '项目')
    assert.deepEqual(await page.locator('.quick-group').allTextContents(), ['今天', '更早'], 'the date labels stay with the ungrouped list')
    assert.deepEqual(await titles(page.locator('.quick-scroll .quick-loose')), ['当前会话', '散会话 1', '散会话 2', '散会话 3'])
    assert.equal(await page.locator('.quick-project.is-open').count(), 0, 'folders start closed')
    assert.equal(await folder(page, 'neoctl').locator('.quick-project-head').getAttribute('data-tooltip'), NEO)
    // Adding a project is in the + menu: the 项目 label has no button and the list body no 添加项目 row.
    assert.equal(await page.locator('.quick-projects-label button').count(), 0)
    await plus(page).hover()
    const plusItems = page.getByRole('menu', { name: '新建会话' }).getByRole('menuitem')
    await plusItems.first().waitFor()
    assert.deepEqual(await plusItems.allTextContents(), ['新建会话', '添加项目'])
    assert.equal(await plus(page).getAttribute('aria-expanded'), 'true')
    // The path from the + down to the menu keeps it open; leaving elsewhere closes it.
    const box = await plus(page).boundingBox(), menuBox = await page.getByRole('menu', { name: '新建会话' }).boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 2)
    await page.mouse.move(menuBox.x + menuBox.width - 8, menuBox.y + 4, { steps: 4 })
    await page.waitForTimeout(350)
    assert.equal(await page.getByRole('menu', { name: '新建会话' }).count(), 1, 'kept open on the way to the menu')
    await page.mouse.move(2, 500)
    await until(async () => await page.getByRole('menu', { name: '新建会话' }).count() === 0, 'menu closes')

    // Opening a folder: its first five sessions, then 更多 2 个 loads the rest.
    await folder(page, 'neoctl').locator('.quick-project-head').click()
    await until(async () => (await titles(folder(page, 'neoctl'))).length === 5, 'five sessions')
    const more = folder(page, 'neoctl').locator('.quick-project-more')
    assert.equal(await more.innerText(), '更多 2 个')
    await more.click()
    await until(async () => (await titles(folder(page, 'neoctl'))).length === 7, 'all seven')
    assert.equal(await more.count(), 0)
    await folder(page, 'eamis').locator('.quick-project-head').click()
    const emptyNote = folder(page, 'eamis').locator('.quick-project-note', { hasText: '还没有会话' })
    await emptyNote.waitFor()
    // A background reload (the window regains focus, e.g. while it is moved) keeps the note: the list does not jump.
    let release
    api.hold = new Promise(resolve => { release = resolve })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await until(() => api.held.includes(EAMIS), 'the empty folder reloads')
    assert.equal(await emptyNote.isVisible(), true, 'the note stays while the folder reloads')
    api.hold = null; release()
    await page.waitForTimeout(100)
    assert.equal(await emptyNote.isVisible(), true)
    // Hovering a folder swaps its count for + (new session there).
    await folder(page, 'CLIProxyAPI').locator('.quick-project-head').hover()
    const add = folder(page, 'CLIProxyAPI').locator('.quick-project-add')
    await add.waitFor()
    assert.equal(await add.getAttribute('data-tooltip'), '在 CLIProxyAPI 中新建会话')

    // Open folders are kept per user.
    await page.reload()
    await folder(page, 'neoctl').locator('.quick-session').first().waitFor()
    assert.deepEqual(await page.locator('.quick-project.is-open .quick-project-name').allTextContents(), ['neoctl', 'eamis'])
    await folder(page, 'eamis').locator('.quick-project-head').click()
    await until(async () => await page.locator('.quick-project.is-open').count() === 1, 'eamis closed')

    // Opening a project session marks its folder with the accent.
    await row(page, 'neo 任务 2').click()
    await page.locator('.quick-session[aria-current="true"]', { hasText: 'neo 任务 2' }).waitFor()
    await until(async () => await folder(page, 'neoctl').evaluate(el => el.classList.contains('has-current')), 'current folder')
    const colors = await folder(page, 'neoctl').evaluate(el => ({ icon: getComputedStyle(el.querySelector('.quick-project-folder')).color, accent: getComputedStyle(document.documentElement).getPropertyValue('--chrome-accent').trim() }))
    const probe = await page.evaluate(accent => { const el = document.createElement('i'); el.style.color = accent; document.body.append(el); const color = getComputedStyle(el).color; el.remove(); return color }, colors.accent)
    assert.equal(colors.icon, probe, 'the folder icon takes the theme accent')
    await page.mouse.move(2, 500)
    await page.waitForTimeout(450)
    await page.screenshot({ path: shots('desktop-light') })
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
    await page.waitForTimeout(150)
    await page.screenshot({ path: shots('desktop-dark') })
    assert.deepEqual(ui.errors, [])
  } finally { await ui.close() }
})

test('a project\'s + creates the session there; without projects the list is empty and + adds one; a plain + leaves the project', async () => {
  const api = projectRuntime({ empty: true })
  const ui = await createObservabilityBrowser(observabilitySnapshot(), api.handle)
  try {
    const { page } = ui
    await row(page, '散会话 1').waitFor()
    // No project: no 项目 label and no row; the list body only holds sessions.
    await plus(page).waitFor()
    assert.equal(await page.locator('.quick-projects-label').count(), 0)
    assert.equal(await page.locator('.quick-scroll button:not(.quick-session)').count(), 0)
    assert.equal(await page.locator('.quick-project').count(), 0)
    await page.screenshot({ path: shots('empty') })
    // Desktop: the system folder dialog, then the name.
    await stubDesktop(page, ['D:\\work\\fresh'])
    await plusMenu(page, '添加项目')
    const dialog = page.getByRole('dialog', { name: '添加项目' })
    await dialog.waitFor()
    assert.deepEqual(await page.evaluate(() => window.nativeCalls.map(c => c.command)), ['plugin:local-resources|pick_directory'])
    assert.equal(await dialog.locator('#new-project-path').inputValue(), 'D:\\work\\fresh')
    assert.equal(await dialog.locator('#new-project-name').getAttribute('placeholder'), 'fresh')
    await dialog.getByRole('button', { name: '添加' }).click()
    await folder(page, 'fresh').waitFor()
    assert.deepEqual(api.calls.filter(c => c.path === '/api/projects').map(c => c.body), [{ path: 'D:\\work\\fresh' }])
    assert.equal(await page.locator('.quick-projects-label').count(), 1, 'the 项目 label comes with the first project')

    await folder(page, 'fresh').locator('.quick-project-head').hover()
    await folder(page, 'fresh').locator('.quick-project-add').click()
    await until(() => api.calls.some(c => c.path === '/api/sessions/new'), 'new session request')
    const created = api.calls.find(c => c.path === '/api/sessions/new')
    assert.deepEqual(created.body, { project: 'D:\\work\\fresh' })
    assert.ok(created.tabId, 'made on a new tab scope')
    await until(() => page.evaluate(() => document.querySelector('.toast')?.textContent === '已创建新会话'), 'new session opened')
    // Before anything is sent the new session is a row in its folder, marked current; a plain new session has none.
    const blank = folder(page, 'fresh').locator('.quick-session[aria-current="true"]')
    await blank.waitFor()
    assert.equal(await blank.locator('.quick-title').innerText(), '新会话')
    assert.equal(await blank.locator('.quick-title').getAttribute('data-state'), 'title', 'an ordinary row, no caret')
    assert.equal(await folder(page, 'fresh').evaluate(el => el.classList.contains('has-current')), true)
    assert.equal(await page.locator('.quick-loose .quick-session[aria-current="true"]').count(), 0)
    // The plain + now makes a session outside the project instead of keeping this one.
    await page.locator('.quick-action[aria-label="新建会话"]').click()
    await folder(page, 'fresh').locator('.quick-project-note', { hasText: '还没有会话' }).waitFor()
    assert.equal(await folder(page, 'fresh').locator('.quick-session').count(), 0)
    assert.deepEqual(ui.errors, [])
  } finally { await ui.close() }
})

test('sessions drag into folders and out of them; Escape cancels; a click still opens', async () => {
  const api = projectRuntime()
  const ui = await createObservabilityBrowser(observabilitySnapshot(), api.handle)
  try {
    const { page } = ui
    await row(page, '散会话 2').waitFor()
    await folder(page, 'eamis').waitFor()

    // A click without movement opens the session, nothing moves.
    await row(page, '散会话 2').click()
    await page.locator('.quick-session[aria-current="true"]', { hasText: '散会话 2' }).waitFor()

    // Escape cancels a drag on its way.
    await drag(page, row(page, '散会话 3'), folder(page, 'eamis').locator('.quick-project-head'), { release: false })
    await page.locator('.quick-drag-chip', { hasText: '散会话 3' }).waitFor()
    assert.equal(await folder(page, 'eamis').evaluate(el => el.classList.contains('is-drop-target')), true)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    assert.equal(await page.locator('.quick-drag-chip').count(), 0)
    assert.equal(await page.locator('.is-drop-target').count(), 0)
    await page.waitForTimeout(150)
    assert.deepEqual(moves(api), [])
    assert.equal(await page.locator('.quick-session[aria-current="true"]').innerText(), '散会话 2', 'the cancelled drag opened nothing')

    // Into a (collapsed) folder.
    await drag(page, row(page, '散会话 3'), folder(page, 'eamis').locator('.quick-project-head'))
    await until(() => moves(api).length === 1, 'move in')
    assert.deepEqual(moves(api)[0], { sessionId: 'u3', project: EAMIS })
    await page.locator('.toast', { hasText: '已移到 eamis' }).waitFor()
    await row(page, '散会话 3').locator('xpath=ancestor::div[contains(@class,"quick-project")]').waitFor()
    assert.equal(await folder(page, 'eamis').evaluate(el => el.classList.contains('is-open')), true)
    assert.equal(await page.locator('.quick-scroll .quick-loose').locator('.quick-title', { hasText: '散会话 3' }).count(), 0)

    // Out of its project: the dashed zone shows while dragging; dropping in the ungrouped area moves it out.
    await drag(page, row(page, '散会话 3'), row(page, '散会话 1'), { release: false })
    const zone = page.locator('.quick-drop-out')
    await zone.waitFor()
    assert.equal(await zone.innerText(), '移出项目')
    assert.equal(await page.locator('.quick-scroll .quick-loose').evaluate(el => el.classList.contains('is-drop-target')), true)
    assert.equal(await row(page, '散会话 3').evaluate(el => el.classList.contains('is-dragging')), true)
    await page.screenshot({ path: shots('dragging') })
    const highlight = await page.locator('.quick-scroll .quick-loose').evaluate(el => ({ shadow: getComputedStyle(el).outlineStyle + ' ' + getComputedStyle(el).outlineOffset, zone: getComputedStyle(document.querySelector('.quick-drop-out')).color }))
    await page.mouse.up()
    await until(() => moves(api).length === 2, 'move out')
    assert.deepEqual(moves(api)[1], { sessionId: 'u3', project: null })
    await page.locator('.toast', { hasText: '已移出项目' }).waitFor()
    await page.locator('.quick-scroll .quick-loose').locator('.quick-title', { hasText: '散会话 3' }).waitFor()
    assert.equal(highlight.shadow, 'solid -1px', 'a thin inset accent edge')

    // Its own folder is not a target; a running session is refused with the server's reason.
    await folder(page, 'neoctl').locator('.quick-project-head').click()
    await row(page, 'neo 任务 1').waitFor()
    await drag(page, row(page, 'neo 任务 2'), folder(page, 'neoctl').locator('.quick-project-head'))
    await page.waitForTimeout(150)
    assert.equal(moves(api).length, 2)
    api.running.add('n1')
    await drag(page, row(page, 'neo 任务 1'), folder(page, 'CLIProxyAPI').locator('.quick-project-head'))
    await page.locator('.toast', { hasText: '运行中的会话不能移动' }).waitFor()
    assert.ok(await row(page, 'neo 任务 1').locator('xpath=ancestor::div[contains(@class,"quick-project")]').count())
    assert.deepEqual(ui.errors, [])
  } finally { await ui.close() }
})

test('menus: 移到项目 with 添加项目…, 移出项目, and a folder\'s rename and removal', async () => {
  const api = projectRuntime()
  const ui = await createObservabilityBrowser(observabilitySnapshot(), api.handle)
  try {
    const { page } = ui
    await row(page, '散会话 1').waitFor()
    await folder(page, 'neoctl').locator('.quick-project-head').click()
    await row(page, 'neo 任务 1').waitFor()

    const menu = page.getByRole('menu', { name: '会话操作' }), submenu = page.getByRole('menu', { name: '移到项目' })
    await row(page, 'neo 任务 1').click({ button: 'right' })
    await menu.getByRole('menuitem', { name: '移到项目' }).hover()
    await submenu.waitFor()
    assert.deepEqual((await submenu.locator('.session-move-name').allTextContents()), ['neoctl', 'CLIProxyAPI', 'eamis', '添加项目…'])
    assert.equal(await submenu.getByRole('menuitemradio', { name: 'neoctl' }).getAttribute('aria-checked'), 'true')
    const check = await submenu.getByRole('menuitemradio', { name: 'neoctl' }).locator('.chrome-icon').evaluate(el => getComputedStyle(el).color)
    const accent = await page.evaluate(() => { const el = document.createElement('i'); el.style.color = 'var(--chrome-accent)'; document.body.append(el); const c = getComputedStyle(el).color; el.remove(); return c })
    assert.equal(check, accent, 'the check follows the theme accent')
    assert.equal(await menu.getByRole('menuitem', { name: '移出项目' }).count(), 1)
    await menu.getByRole('menuitem', { name: '移出项目' }).click()
    await until(() => moves(api).length === 1, 'moved out')
    assert.deepEqual(moves(api)[0], { sessionId: 'n1', project: null })
    await page.locator('.quick-scroll .quick-loose').locator('.quick-title', { hasText: 'neo 任务 1' }).waitFor()

    // An ungrouped session has no 移出项目; 添加项目… creates the project (web folder picker) and moves it there.
    await row(page, '散会话 1').click({ button: 'right' })
    assert.equal(await menu.getByRole('menuitem', { name: '移出项目' }).count(), 0)
    await menu.getByRole('menuitem', { name: '移到项目' }).click()
    await submenu.getByRole('menuitem', { name: '添加项目…' }).click()
    const picker = page.getByRole('dialog', { name: '选择项目文件夹' })
    await picker.locator('.cwd-tree-row').first().waitFor()
    await picker.getByRole('button', { name: 'app', exact: true }).click()
    await picker.getByRole('button', { name: '选择', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '添加项目' })
    await dialog.waitFor()
    assert.equal(await dialog.locator('#new-project-path').inputValue(), 'D:\\work\\app')
    await dialog.locator('#new-project-name').fill('应用')
    await dialog.getByRole('button', { name: '添加' }).click()
    await until(() => moves(api).length === 2, 'moved into the new project')
    assert.deepEqual(api.calls.filter(c => c.path === '/api/projects').at(-1).body, { path: 'D:\\work\\app', name: '应用' })
    assert.deepEqual(moves(api)[1], { sessionId: 'u1', project: 'D:\\work\\app' })
    await folder(page, '应用').locator('.quick-title', { hasText: '散会话 1' }).waitFor()

    // A folder's menu: rename in place.
    await folder(page, 'CLIProxyAPI').locator('.quick-project-head').click({ button: 'right' })
    const projectMenu = page.getByRole('menu', { name: '项目操作' })
    assert.deepEqual((await projectMenu.getByRole('menuitem').allTextContents()).map(t => t.trim()), ['在项目中新建会话', '重命名', '移除项目'])
    await projectMenu.getByRole('menuitem', { name: '重命名' }).click()
    const input = page.locator('.quick-project-rename')
    await input.waitFor()
    assert.equal(await input.inputValue(), 'CLIProxyAPI')
    await input.press('Escape')
    await input.waitFor({ state: 'detached' })
    assert.equal(api.calls.filter(c => c.path === '/api/projects/rename').length, 0, 'Escape keeps the name')
    await folder(page, 'CLIProxyAPI').locator('.quick-project-head').click({ button: 'right' })
    await projectMenu.getByRole('menuitem', { name: '重命名' }).click()
    await input.fill('CPA')
    await input.press('Enter')
    await folder(page, 'CPA').waitFor()
    assert.deepEqual(api.calls.filter(c => c.path === '/api/projects/rename').map(c => c.body), [{ path: CPA, name: 'CPA' }])

    // Removing: no confirmation, the folder goes and its sessions join the ungrouped list.
    await folder(page, 'CPA').locator('.quick-project-head').click({ button: 'right' })
    await projectMenu.getByRole('menuitem', { name: '移除项目' }).click()
    await page.locator('.toast', { hasText: '已移除项目 CPA' }).waitFor()
    await folder(page, 'CPA').waitFor({ state: 'detached' })
    assert.deepEqual(api.calls.filter(c => c.path === '/api/projects/remove').map(c => c.body), [{ path: CPA }])
    await page.locator('.quick-scroll .quick-loose').locator('.quick-title', { hasText: 'CPA 凭证' }).waitFor()
    assert.equal(await page.locator('.confirm-dialog').count(), 0)
    assert.deepEqual(ui.errors, [])
  } finally { await ui.close() }
})

test('filters show only folders with matches, opened', async () => {
  const api = projectRuntime()
  const ui = await createObservabilityBrowser(observabilitySnapshot(), api.handle)
  try {
    const { page } = ui
    await folder(page, 'neoctl').waitFor()
    await page.getByRole('button', { name: '搜索最近会话' }).click()
    await page.getByRole('searchbox', { name: '搜索最近会话标题' }).fill('CPA')
    await until(async () => JSON.stringify(await page.locator('.quick-project-name').allTextContents()) === '["CLIProxyAPI"]', 'only the matching folder')
    await folder(page, 'CLIProxyAPI').locator('.quick-title', { hasText: 'CPA 凭证' }).waitFor()
    await until(async () => await page.locator('.quick-scroll .quick-loose .quick-session').count() === 0, 'ungrouped list filtered')
    // The folders reload once typing pauses (250 ms): wait for that settled state, not a moment in between.
    await page.waitForTimeout(400)
    await until(async () => await page.locator('.quick-scroll .quick-empty').count() === 0, 'no empty-state noise')
    assert.deepEqual(ui.errors, [])
  } finally { await ui.close() }
})

test('desktop: 添加项目 and 工作区范围 添加路径 open the system folder dialog', async () => {
  const api = projectRuntime()
  const ui = await createObservabilityBrowser(observabilitySnapshot(), api.handle)
  try {
    const { page } = ui
    await folder(page, 'neoctl').waitFor()
    await stubDesktop(page, [null, 'D:\\work\\picked'])
    await plusMenu(page, '添加项目')
    await until(() => page.evaluate(() => window.nativeCalls.length === 1), 'native dialog')
    assert.deepEqual(await page.evaluate(() => window.nativeCalls[0]), { command: 'plugin:local-resources|pick_directory', args: { title: '选择项目文件夹', defaultPath: null } })
    await page.waitForTimeout(100)
    assert.equal(await page.getByRole('dialog', { name: '添加项目' }).count(), 0, 'cancelled: nothing opens')
    assert.equal(await page.getByRole('dialog', { name: '选择项目文件夹' }).count(), 0, 'never the web picker')

    await page.locator('form.composer textarea').focus()
    await page.getByRole('button', { name: '工作区范围', exact: true }).click()
    const modal = page.getByRole('dialog', { name: '工作区范围', exact: true })
    await modal.locator('.workspace-scope-path').first().waitFor()
    await modal.getByRole('button', { name: '添加路径', exact: true }).click()
    await until(async () => (await modal.locator('.workspace-scope-path > span').allTextContents()).includes('D:\\work\\picked'), 'picked path listed')
    assert.deepEqual((await page.evaluate(() => window.nativeCalls[1])).args, { title: '添加路径', defaultPath: SCRATCH + '1' })
    assert.deepEqual(api.calls.filter(c => c.path === '/api/cwd/add').map(c => c.body), [{ path: 'D:\\work\\picked' }])
    assert.equal(await page.getByRole('dialog', { name: '选择工作目录', exact: true }).count(), 0)
    assert.deepEqual(ui.errors, [])
  } finally { await ui.close() }
})

test('narrow drawer: same folders, menus inside the viewport, a custom accent throughout', async () => {
  const api = projectRuntime({ accent: '#d9480f' })
  const ui = await createObservabilityBrowser(observabilitySnapshot(), api.handle, { viewport: { width: 360, height: 720 } })
  try {
    const { page } = ui
    await page.getByRole('button', { name: '会话列表' }).click(); await page.waitForTimeout(450)
    await folder(page, 'neoctl').locator('.quick-project-head').click()
    await row(page, 'neo 任务 1').waitFor()
    const box = await row(page, 'neo 任务 1').boundingBox()
    await page.mouse.click(box.x + box.width - 6, box.y + box.height / 2, { button: 'right' })
    const menu = page.getByRole('menu', { name: '会话操作' })
    await menu.getByRole('menuitem', { name: '移到项目' }).click()
    const submenu = page.getByRole('menu', { name: '移到项目' })
    await submenu.waitFor()
    for (const bounds of [await menu.boundingBox(), await submenu.boundingBox()]) {
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 360 && bounds.y + bounds.height <= 720, JSON.stringify(bounds))
    }
    const colors = await submenu.evaluate(el => ({ check: getComputedStyle(el.querySelector('[aria-checked="true"] .chrome-icon')).color }))
    const custom = await page.evaluate(() => { const el = document.createElement('i'); el.style.color = 'var(--chrome-accent)'; document.body.append(el); const c = getComputedStyle(el).color; el.remove(); return c })
    assert.match(custom, /^rgb\(2\d\d, [67]\d, 1\d\)$/, 'the custom orange accent is in use')
    assert.equal(colors.check, custom, 'the check follows the custom accent, not a fixed purple')
    await page.screenshot({ path: shots('narrow-menu') })
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape')
    await row(page, 'neo 任务 1').click()
    await page.getByRole('button', { name: '会话列表' }).click(); await page.waitForTimeout(450)
    await until(async () => await folder(page, 'neoctl').evaluate(el => getComputedStyle(el.querySelector('.quick-project-folder')).color) === custom, 'accent folder')
    await page.screenshot({ path: shots('narrow-accent') })
    assert.deepEqual(ui.errors, [])
  } finally { await ui.close() }
})

test('an administrator viewing others reads the list without project actions', async () => {
  const api = projectRuntime()
  const ui = await createObservabilityBrowser(observabilitySnapshot(), async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/auth/status') { await route.fulfill({ json: { isolation: true, user: { username: 'Admin', role: 'admin' } } }); return true }
    if (url.pathname === '/api/admin/sessions') { await route.fulfill({ json: { sessions: [{ sessionId: 'a', ownerUsername: 'Alice', title: 'Alice session' }], page: 1, total: 1, totalPages: 1 } }); return true }
    return api.handle(route)
  })
  try {
    const { page } = ui
    await row(page, 'Alice session').waitFor()
    assert.equal(await page.locator('.quick-projects-label, .quick-project, .quick-action.quick-new').count(), 0)
    await row(page, 'Alice session').click({ button: 'right' })
    const menu = page.getByRole('menu', { name: '会话操作' })
    await menu.waitFor()
    assert.equal(await menu.getByRole('menuitem', { name: '移到项目' }).count(), 0)
    assert.equal(await menu.getByRole('menuitem', { name: '移出项目' }).count(), 0)
    await page.keyboard.press('Escape')
    // No drag either.
    const a = await row(page, 'Alice session').boundingBox()
    await page.mouse.move(a.x + 40, a.y + 10); await page.mouse.down(); await page.mouse.move(a.x + 40, a.y + 60, { steps: 6 })
    assert.equal(await page.locator('.quick-drag-chip').count(), 0)
    await page.mouse.up()
    assert.equal(api.calls.length, 0)
    assert.equal(ui.requests.some(r => r.url.includes('/api/projects')), false)
    assert.deepEqual(ui.errors, [])
  } finally { await ui.close() }
})

test('pinned sessions: 置顶 above 今天 in the ungrouped list, first with a pin inside their folder', async () => {
  const api = projectRuntime()
  api.sessions.find(s => s.sessionId === 'n4').pinned = true
  const ui = await createObservabilityBrowser(observabilitySnapshot(), api.handle)
  try {
    const { page } = ui
    const loose = page.locator('.quick-scroll .quick-loose')
    await row(page, '散会话 3').waitFor()
    assert.equal(await page.locator('.quick-group', { hasText: '置顶' }).count(), 0, 'no 置顶 label without pinned sessions')
    // Pin from the menu: the row moves under 置顶, above 今天.
    await row(page, '散会话 3').click({ button: 'right' })
    const menu = page.getByRole('menu', { name: '会话操作' })
    await menu.getByRole('menuitem', { name: '置顶' }).click()
    await until(async () => (await loose.locator('.quick-group').allTextContents())[0] === '置顶', '置顶 first')
    assert.deepEqual(await loose.locator('.quick-group').allTextContents(), ['置顶', '今天', '更早'])
    assert.equal((await titles(loose))[0], '散会话 3')
    assert.deepEqual(api.pins, [{ sessionId: 'u3', pinned: true }])
    // Inside a folder: first, with a faint pin, and never also under 置顶.
    await folder(page, 'neoctl').locator('.quick-project-head').click()
    await until(async () => (await titles(folder(page, 'neoctl')))[0] === 'neo 任务 4', 'pinned first in its folder')
    assert.equal(await folder(page, 'neoctl').locator('.quick-pin').count(), 1)
    assert.equal(await row(page, 'neo 任务 4').locator('.quick-pin').count(), 1)
    assert.equal(await loose.locator('.quick-title', { hasText: 'neo 任务 4' }).count(), 0)
    await page.mouse.move(2, 600)
    await page.waitForTimeout(450)
    await page.screenshot({ path: shots('pinned') })
    // Unpin: back among the dates, the label goes.
    await row(page, '散会话 3').click({ button: 'right' })
    await menu.getByRole('menuitem', { name: '取消置顶' }).click()
    await until(async () => !(await loose.locator('.quick-group').allTextContents()).includes('置顶'), '置顶 gone')
    assert.equal((await titles(loose)).at(-1), '散会话 3')
    assert.deepEqual(api.pins.at(-1), { sessionId: 'u3', pinned: false })
    assert.deepEqual(ui.errors, [])
  } finally { await ui.close() }
})
