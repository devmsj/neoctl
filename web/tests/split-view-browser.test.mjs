import test from 'node:test'
import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

const now = Date.now()
const sessions = ['Alpha', 'Beta', 'Gamma', 'Delta'].map((title, i) => ({ sessionId: title.toLowerCase(), title, updatedAt: new Date(now - (i + 1) * 60000).toISOString() }))
const snapshot = id => observabilitySnapshot({ session: { sessionId: id, title: id === 'obs-session' ? 'Current' : id[0].toUpperCase() + id.slice(1) }, lines: [{ id: 1, kind: 'user', text: 'Content ' + id }] })

async function open(viewport = { width: 1600, height: 900 }) {
  const flagWrites = []
  const f = await createObservabilityBrowser(snapshot('obs-session'), async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/sessions') { await route.fulfill({ json: { sessions: [{ sessionId: 'obs-session', title: 'Current', updatedAt: new Date(now).toISOString() }, ...sessions], total: 5, totalPages: 1, page: 1 } }); return true }
    if (url.pathname === '/api/sessions/flag') { flagWrites.push(route.request().postDataJSON()); await route.fulfill({ json: { ok: true } }); return true }
    if (url.pathname === '/api/state') { await route.fulfill({ json: snapshot(url.searchParams.get('sessionId') || 'obs-session') }); return true }
    if (url.pathname === '/api/uploads/chunks') { await route.fulfill({ json: { uploadId: 'u1', chunkBytes: 1 << 20 } }); return true }
    if (url.pathname === '/api/uploads/chunks/u1') { await route.fulfill({ json: { offset: Number(route.request().headers()['x-upload-offset']) + (route.request().postDataBuffer()?.length || 0) } }); return true }
    if (url.pathname === '/api/uploads/chunks/u1/complete') { await route.fulfill({ json: { file: { name: 'dropped.txt', absolutePath: 'C:/uploads/dropped.txt', size: 5 } } }); return true }
    return false
  }, { viewport })
  await f.page.locator('.quick-session').nth(4).waitFor()
  return { ...f, flagWrites }
}
const panelSessions = page => page.locator('.split-panel').evaluateAll(els => els.map(el => el.dataset.sessionId || ''))
async function dragTo(page, from, panelIndex, ratio) {
  const source = await from.boundingBox()
  const target = await page.locator('.split-panel').nth(panelIndex).boundingBox()
  await page.mouse.move(source.x + 40, source.y + source.height / 2)
  await page.mouse.down()
  await page.mouse.move(source.x + 120, source.y + 30, { steps: 4 })
  await page.mouse.move(target.x + target.width * ratio, target.y + target.height / 2, { steps: 8 })
}

test('one panel is the plain chat; dragging a session to a side splits, the center replaces, a full screen blocks sides', async () => {
  const f = await open({ width: 2200, height: 900 })
  try {
    const { page } = f
    assert.equal(await page.locator('.split-workspace.is-split').count(), 0)
    assert.equal(await page.locator('.split-panel-head, .split-gutter').count(), 0, 'no split chrome with one panel')
    await dragTo(page, page.locator('.quick-session').filter({ hasText: 'Alpha' }), 0, 0.9)
    assert.equal(await page.locator('.split-drop').getAttribute('data-zone'), 'right')
    await page.mouse.up()
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 2)
    assert.deepEqual(await panelSessions(page), ['obs-session', 'alpha'])
    await page.waitForFunction(() => [...document.querySelectorAll('.quick-panel-number')].map(el => el.textContent).join() === '1,2')
    // Dragging onto the center of a panel opens the session there instead.
    await dragTo(page, page.locator('.quick-session').filter({ hasText: 'Beta' }), 1, 0.5)
    assert.equal(await page.locator('.split-drop').getAttribute('data-zone'), 'center')
    await page.mouse.up()
    await page.waitForFunction(() => document.querySelectorAll('.split-panel')[1]?.dataset.sessionId === 'beta')
    assert.equal(await page.locator('.split-panel').count(), 2)
    // The hover action opens beside; four panels at most.
    for (const title of ['Gamma', 'Delta']) {
      const row = page.locator('.quick-session').filter({ hasText: title })
      await row.hover(); await row.getByRole('button', { name: '分屏打开' }).click()
    }
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 4)
    await dragTo(page, page.locator('.quick-session').filter({ hasText: 'Alpha' }), 0, 0.1)
    assert.equal(await page.locator('.split-drop').getAttribute('data-zone'), 'blocked')
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('.split-drop').count(), 0, 'Escape cancels the drag')
    await page.mouse.up()
    assert.equal(await page.locator('.split-panel').count(), 4)
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('without room for readable panels they stack as tabs; width coming back puts them side by side again', async () => {
  const f = await open()
  try {
    const { page } = f
    const beside = page.locator('.quick-session').filter({ hasText: 'Alpha' })
    await beside.hover(); await beside.getByRole('button', { name: '分屏打开' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 2)
    assert.equal(await page.locator('.split-workspace.is-stacked').count(), 0)
    // A window about 1100 wide still shows two panels side by side.
    await page.setViewportSize({ width: 1100, height: 860 })
    await page.waitForTimeout(200)
    assert.equal(await page.locator('.split-workspace.is-stacked').count(), 0)
    assert.equal(await page.locator('.split-panel:visible').count(), 2)
    // A third panel there would be too narrow to read: they stack as tabs.
    const third = page.locator('.quick-session').filter({ hasText: 'Beta' })
    await third.hover(); await third.getByRole('button', { name: '分屏打开' }).click()
    await page.locator('.split-workspace.is-stacked').waitFor()
    const tabs = page.locator('.split-workspace').getByRole('tab')
    assert.equal(await tabs.count(), 3)
    assert.equal(await page.locator('.split-panel:visible').count(), 1)
    assert.equal(await page.locator('.split-panel-head:visible, .split-gutter:visible').count(), 0)
    assert.equal(await tabs.nth(2).getAttribute('aria-selected'), 'true')
    await tabs.nth(0).click()
    assert.equal(await tabs.nth(0).getAttribute('aria-selected'), 'true')
    assert.equal(await page.locator('.split-panel:visible').getAttribute('data-panel-key'), 'main')
    await page.waitForFunction(() => document.querySelector('.quick-session[aria-current="true"]')?.textContent.includes('Current'))
    // Width coming back shows the panels side by side again.
    await page.setViewportSize({ width: 1600, height: 900 })
    await page.waitForFunction(() => !document.querySelector('.split-workspace.is-stacked'))
    assert.equal(await page.locator('.split-panel:visible').count(), 3)
    // A phone does not split: the focused panel stays, the other closes, and a wide window keeps the one.
    await page.locator('.split-panel').nth(1).click({ position: { x: 40, y: 200 } })
    await page.waitForFunction(() => document.querySelector('.split-panel.is-focused')?.dataset.sessionId === 'alpha')
    await page.locator('.split-panel[data-session-id="alpha"] .composer textarea').fill('unsent on a phone')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 1)
    await page.waitForFunction(() => document.querySelector('.mobile-session-title')?.textContent === 'Alpha')
    await page.waitForFunction(() => document.querySelector('.composer textarea')?.value === 'unsent on a phone')
    assert.equal(await page.locator('.split-workspace').getByRole('tab').count(), 0)
    assert.equal(await page.locator('.quick-act[aria-label="分屏打开"]').count(), 0)
    await page.setViewportSize({ width: 1600, height: 900 })
    await page.waitForTimeout(300)
    assert.equal(await page.locator('.split-panel').count(), 1)
    assert.deepEqual(await panelSessions(page), ['alpha'])
    const beta = page.locator('.quick-session').filter({ hasText: 'Beta' })
    await beta.hover(); await beta.getByRole('button', { name: '分屏打开' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 2)
    // Closing a tab closes that panel; one panel left is the plain chat.
    await page.setViewportSize({ width: 840, height: 860 })
    await page.locator('.split-workspace.is-stacked').waitFor()
    await page.locator('.split-workspace').getByRole('tab').nth(1).hover()
    await page.locator('.split-workspace').getByRole('tab').nth(1).getByRole('button', { name: '关闭面板' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 1)
    assert.equal(await page.locator('.split-workspace').getByRole('tab').count(), 0)
    // A right click on a tab closes that panel too; there is no separate exit button.
    await page.setViewportSize({ width: 1600, height: 900 })
    for (const title of ['Beta', 'Gamma']) {
      const row = page.locator('.quick-session').filter({ hasText: title })
      await row.hover(); await row.getByRole('button', { name: '分屏打开' }).click()
    }
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 3)
    // Narrow enough that even two panels stack, so the tabs stay through both closes below.
    await page.setViewportSize({ width: 840, height: 860 })
    await page.locator('.split-workspace.is-stacked').waitFor()
    assert.equal(await page.getByRole('button', { name: '退出分屏' }).count(), 0)
    await page.locator('.split-workspace').getByRole('tab').filter({ hasText: 'Beta' }).click()
    await page.locator('.split-workspace').getByRole('tab').filter({ hasText: 'Gamma' }).click({ button: 'right' })
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 2)
    assert.equal(await page.getByRole('menu').count(), 0, 'no menu, the tab just closes')
    assert.equal(await page.locator('.split-workspace').getByRole('tab', { selected: true }).innerText().then(text => text.includes('Beta')), true, 'the shown panel stays')
    await page.locator('.split-workspace').getByRole('tab').filter({ hasNotText: 'Beta' }).click({ button: 'right' })
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 1 && document.querySelector('.split-panel')?.dataset.sessionId === 'beta')
    assert.equal(await page.locator('.split-workspace').getByRole('tab').count(), 0)
    assert.equal(await page.locator('.split-workspace.is-split').count(), 0)
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('panels resize, maximize, swap by head and close; closing the primary takes over its neighbour', async () => {
  const f = await open({ width: 2000, height: 900 })
  try {
    const { page } = f
    for (const title of ['Alpha', 'Beta']) {
      const row = page.locator('.quick-session').filter({ hasText: title })
      await row.hover(); await row.getByRole('button', { name: '分屏打开' }).click()
    }
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 3)
    const widths = () => page.locator('.split-panel').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().width)))
    const before = await widths()
    const gutter = await page.locator('.split-gutter').first().boundingBox()
    await page.mouse.move(gutter.x + gutter.width / 2, gutter.y + 200); await page.mouse.down()
    await page.mouse.move(gutter.x + gutter.width / 2 - 80, gutter.y + 200, { steps: 5 }); await page.mouse.up()
    const after = await widths()
    assert.ok(after[0] < before[0] - 60 && after[1] > before[1] + 60, `resized ${before} -> ${after}`)
    assert.equal(after[2], before[2])
    const second = page.locator('.split-panel').nth(1)
    await second.hover(); await second.getByRole('button', { name: '放大' }).click()
    assert.equal(await page.locator('.split-panel:visible').count(), 1)
    assert.equal(await page.locator('.split-strip-item').count(), 2)
    await page.getByRole('button', { name: '还原' }).first().click()
    assert.equal(await page.locator('.split-panel:visible').count(), 3)
    // Drag the third panel's head onto the first panel's center: they swap.
    const head = await page.locator('.split-panel').nth(2).locator('.split-panel-head').boundingBox()
    const first = await page.locator('.split-panel').nth(0).boundingBox()
    await page.mouse.move(head.x + 40, head.y + head.height / 2); await page.mouse.down()
    await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2, { steps: 10 })
    assert.equal(await page.locator('.split-drop').getAttribute('data-zone'), 'center')
    await page.mouse.up()
    assert.deepEqual(await panelSessions(page), ['beta', 'alpha', 'obs-session'])
    // Unsent drafts in each panel.
    const composerOf = id => page.locator(`.split-panel[data-session-id="${id}"] .composer textarea`)
    await composerOf('obs-session').fill('draft in Current'); await composerOf('alpha').fill('draft in Alpha'); await composerOf('beta').fill('draft in Beta')
    // Closing the primary panel keeps the page's main view: it takes over its neighbour's session, and its draft.
    const primary = page.locator('.split-panel[data-panel-key="main"]')
    await primary.hover(); await primary.getByRole('button', { name: '关闭面板' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 2)
    // The layout follows the primary view's session, which only switches once resumeSession lands; under CPU load
    // the old session can show for a moment, so let the takeover settle before asserting the end state.
    await page.waitForFunction(() => [...document.querySelectorAll('.split-panel')].every(el => el.dataset.sessionId !== 'obs-session'), null, { timeout: 5000 }).catch(() => {})
    assert.deepEqual(await panelSessions(page), ['beta', 'alpha'])
    assert.equal(await page.locator('.split-panel[data-panel-key="main"]').getAttribute('data-session-id'), 'alpha')
    assert.ok(f.requests.some(r => r.url.includes('/api/state') && r.url.includes('sessionId=alpha')))
    await page.waitForFunction(() => document.querySelector('.split-panel[data-panel-key="main"] .composer textarea')?.value === 'draft in Alpha')
    const other = page.locator('.split-panel').first()
    await other.hover(); await other.getByRole('button', { name: '关闭面板' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 1)
    assert.equal(await page.locator('.split-workspace.is-split').count(), 0)
    assert.equal(await page.locator('.composer textarea').inputValue(), 'draft in Alpha')
    // Drafts of the closed panels come back when their sessions open again.
    await page.waitForTimeout(450) // a row click right after the head drag above is ignored on purpose
    await page.locator('.quick-session').filter({ hasText: 'Beta' }).click()
    await page.waitForFunction(() => document.querySelector('.composer textarea')?.value === 'draft in Beta')
    await page.locator('.quick-session').filter({ hasText: 'Current' }).click()
    await page.waitForFunction(() => document.querySelector('.composer textarea')?.value === 'draft in Current')
    await page.locator('.quick-session').filter({ hasText: 'Alpha' }).click()
    await page.waitForFunction(() => document.querySelector('.composer textarea')?.value === 'draft in Alpha')
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('flags are set from the row button and the context menu, shown before titles and written to the server', async () => {
  const f = await open()
  try {
    const { page } = f
    const beta = page.locator('.quick-session').filter({ hasText: 'Beta' })
    await beta.hover(); await beta.getByRole('button', { name: '标记' }).click()
    const flags = page.getByRole('menu', { name: '标记会话' })
    await flags.waitFor()
    assert.equal(await flags.getByRole('menuitem', { name: '删除' }).count(), 0, 'the flag button shows colors only')
    await flags.getByRole('menuitemradio', { name: '紧急' }).click()
    await beta.locator('.quick-flag').waitFor()
    await page.locator('.quick-session').filter({ hasText: 'Gamma' }).click({ button: 'right' })
    const menu = page.getByRole('menu', { name: '会话操作' })
    await menu.waitFor()
    assert.equal(await menu.getByRole('menuitem', { name: '删除', exact: true }).count(), 1)
    await menu.getByRole('menuitemradio', { name: '参考' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.quick-flag').length === 2)
    // Choosing the current color again clears it.
    await beta.click({ button: 'right' }); await menu.waitFor()
    assert.equal(await menu.getByRole('menuitemradio', { name: '紧急' }).getAttribute('aria-checked'), 'true')
    await menu.getByRole('menuitemradio', { name: '紧急' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.quick-flag').length === 1)
    assert.deepEqual(f.flagWrites, [{ sessionId: 'beta', flag: 'red' }, { sessionId: 'gamma', flag: 'blue' }, { sessionId: 'beta', flag: null }])
    // A flagged session opened beside shows its flag in the panel head.
    const gamma = page.locator('.quick-session').filter({ hasText: 'Gamma' })
    await gamma.click({ button: 'right' }); await menu.getByRole('menuitem', { name: '分屏打开' }).click()
    await page.locator('.split-panel-head .split-flag').waitFor()
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('flags can be set again after clearing, across sessions; fast toggles land in order on a slow server', async () => {
  const f = await open()
  try {
    const { page } = f
    const menu = page.getByRole('menu', { name: '会话操作' })
    const pick = async (title, name) => {
      await page.locator('.quick-session').filter({ hasText: title }).click({ button: 'right' }); await menu.waitFor()
      await menu.getByRole('menuitemradio', { name }).click(); await menu.waitFor({ state: 'detached' })
    }
    const flagOf = title => page.locator('.quick-session').filter({ hasText: title }).locator('.quick-flag').getAttribute('aria-label').catch(() => null)
    // Back and forth between titles, clearing in between: the cleared session must take a flag again.
    await pick('Alpha', '紧急'); await pick('Beta', '紧急'); await pick('Alpha', '紧急'); await pick('Beta', '紧急')
    assert.equal(await page.locator('.quick-flag').count(), 0)
    await pick('Alpha', '紧急')
    assert.equal(await flagOf('Alpha'), '标记：紧急')
    await pick('Beta', '参考'); await pick('Beta', '参考'); await pick('Beta', '参考')
    assert.equal(await flagOf('Beta'), '标记：参考')
    // A list refresh after clearing never brings back an old color.
    await pick('Alpha', '紧急')
    await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await page.waitForTimeout(300)
    assert.equal(await flagOf('Alpha'), null)
    await pick('Alpha', '想法')
    assert.equal(await flagOf('Alpha'), '标记：想法')
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
  // Slow server: writes for one session go one at a time and the last choice wins.
  const writes = []
  const slow = await createObservabilityBrowser(snapshot('obs-session'), async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/sessions') { await route.fulfill({ json: { sessions, total: 4, totalPages: 1, page: 1 } }); return true }
    if (url.pathname === '/api/sessions/flag') {
      const body = route.request().postDataJSON(); writes.push({ ...body, at: 'start' })
      await new Promise(resolve => setTimeout(resolve, 250)); writes.push({ ...body, at: 'end' })
      await route.fulfill({ json: { ok: true } }); return true
    }
    return false
  }, { viewport: { width: 1600, height: 900 } })
  try {
    const { page } = slow
    const menu = page.getByRole('menu', { name: '会话操作' })
    const gamma = page.locator('.quick-session').filter({ hasText: 'Gamma' })
    await gamma.waitFor()
    for (const name of ['紧急', '待跟进', '已完成']) { await gamma.click({ button: 'right' }); await menu.getByRole('menuitemradio', { name }).click() }
    await page.waitForFunction(() => document.querySelector('.quick-flag')?.getAttribute('aria-label') === '标记：已完成')
    await page.waitForTimeout(900)
    const order = writes.map(write => `${write.at}:${write.flag}`)
    assert.equal(order.at(-1), 'end:green', order.join())
    for (let i = 0; i < order.length; i += 2) assert.ok(order[i].startsWith('start') && order[i + 1].startsWith('end'), `writes overlap: ${order}`)
    assert.ok(writes.length <= 6)
    assert.deepEqual(slow.errors, [])
  } finally { await slow.close() }
})

test('a new session is a plain 新会话 row until something is sent, even while a draft is typed', async () => {
  const f = await open()
  try {
    const { page } = f
    await page.route('**/api/state**', route => route.fulfill({ json: observabilitySnapshot({ session: { sessionId: 'fresh', createdAt: new Date().toISOString() }, lines: [] }) }))
    await page.getByRole('button', { name: '新建会话', exact: true }).first().click()
    // The new session is open (empty transcript): one more row, current, named 新会话 in the ordinary title style.
    await page.waitForFunction(() => document.querySelector('.quick-session[aria-current="true"]')?.textContent.trim() === '新会话' && !document.querySelector('.transcript [data-line-id]'))
    assert.equal(await page.locator('.quick-session').count(), 6)
    const current = page.locator('.quick-session[aria-current="true"] .quick-title')
    assert.equal(await current.getAttribute('data-state'), 'title')
    await page.locator('.composer textarea').fill('Find why cold sessions open slowly')
    await page.waitForTimeout(300)
    // Typing does not turn the row into an input-like draft.
    assert.equal((await page.locator('.quick-session[aria-current="true"]').textContent()).trim(), '新会话')
    assert.equal(await page.locator('.quick-title[data-state="blank"], .quick-title[data-state="draft"]').count(), 0)
    assert.equal(await page.locator('.quick-session').filter({ hasText: 'Find why cold sessions open slowly' }).count(), 0)
    assert.equal(await page.getByText('未命名会话').count(), 0)
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('files dropped on a panel go to that panel\'s session, wherever on the panel they land; a panel can be dragged very narrow', async () => {
  const f = await open({ width: 1065, height: 744 })
  try {
    const { page } = f
    const row = page.locator('.quick-session').filter({ hasText: 'Alpha' })
    await row.hover(); await row.getByRole('button', { name: '分屏打开' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 2)
    assert.equal(await page.locator('.split-workspace.is-stacked').count(), 0, 'two panels fit side by side at this width')
    const dropped = () => page.locator('.split-panel').evaluateAll(els => els.map(el => el.querySelectorAll('.composer .file-attachment').length))
    const transfer = () => page.evaluateHandle(() => { const dt = new DataTransfer(); dt.items.add(new File(['hello'], 'dropped.txt', { type: 'text/plain' })); return dt })
    // Over the second panel's transcript, not its composer: that panel shows the mark and takes the file.
    const target = '.split-panel[data-session-id="alpha"] .transcript'
    const dt = await transfer()
    await page.dispatchEvent(target, 'dragenter', { dataTransfer: dt })
    await page.dispatchEvent(target, 'dragover', { dataTransfer: dt })
    assert.deepEqual(await page.locator('.split-panel').evaluateAll(els => els.map(el => Boolean(el.querySelector('.file-drop')))), [false, true])
    await page.dispatchEvent(target, 'drop', { dataTransfer: dt })
    await page.waitForFunction(() => document.querySelectorAll('.split-panel')[1].querySelectorAll('.composer .file-attachment').length === 1)
    assert.deepEqual(await dropped(), [0, 1])
    assert.equal(await page.locator('.file-drop').count(), 0)
    await page.dispatchEvent('.split-panel[data-panel-key="main"] .transcript', 'drop', { dataTransfer: await transfer() })
    await page.waitForFunction(() => document.querySelectorAll('.split-panel')[0].querySelectorAll('.composer .file-attachment').length === 1)
    assert.deepEqual(await dropped(), [1, 1])

    // The gutter lets a panel go very narrow; it stays a panel (not a tab) and compacts its controls.
    const gutter = await page.locator('.split-gutter').boundingBox()
    const x = gutter.x + gutter.width / 2, y = gutter.y + 200
    await page.mouse.move(x, y); await page.mouse.down()
    for (let i = 1; i <= 20; i++) await page.mouse.move(x - i * 30, y)
    await page.mouse.up()
    const narrow = page.locator('.split-panel').first()
    const width = (await narrow.boundingBox()).width
    assert.ok(width < 170, `narrow panel is ${width}px`)
    assert.equal(await page.locator('.split-workspace.is-stacked').count(), 0)
    assert.ok(await narrow.evaluate(el => el.classList.contains('is-tiny')))
    assert.equal(await narrow.locator('.composer textarea').isVisible(), true)
    assert.equal(await narrow.locator('.composer-action').isVisible(), true)
    assert.equal(await narrow.evaluate(el => [...el.querySelectorAll('.composer *')].filter(child => child.getClientRects().length && child.getBoundingClientRect().right > el.getBoundingClientRect().right + 1).length), 0)
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})
