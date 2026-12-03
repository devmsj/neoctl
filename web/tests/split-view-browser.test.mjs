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
    await page.setViewportSize({ width: 1100, height: 860 })
    await page.locator('.split-workspace.is-stacked').waitFor()
    const tabs = page.getByRole('tab')
    assert.equal(await tabs.count(), 2)
    assert.equal(await page.locator('.split-panel:visible').count(), 1)
    assert.equal(await page.locator('.split-panel-head:visible, .split-gutter:visible').count(), 0)
    assert.equal(await tabs.nth(1).getAttribute('aria-selected'), 'true')
    await tabs.nth(0).click()
    assert.equal(await tabs.nth(0).getAttribute('aria-selected'), 'true')
    assert.equal(await page.locator('.split-panel:visible').getAttribute('data-panel-key'), 'main')
    await page.waitForFunction(() => document.querySelector('.quick-session[aria-current="true"]')?.textContent.includes('Current'))
    // Width coming back shows both panels again.
    await page.setViewportSize({ width: 1600, height: 900 })
    await page.waitForFunction(() => !document.querySelector('.split-workspace.is-stacked'))
    assert.equal(await page.locator('.split-panel:visible').count(), 2)
    // A phone does not split: the focused panel stays, the other closes, and a wide window keeps the one.
    await page.locator('.split-panel').nth(1).click({ position: { x: 40, y: 200 } })
    await page.waitForFunction(() => document.querySelector('.split-panel.is-focused')?.dataset.sessionId === 'alpha')
    await page.locator('.split-panel[data-session-id="alpha"] .composer textarea').fill('unsent on a phone')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 1)
    await page.waitForFunction(() => document.querySelector('.mobile-session-title')?.textContent === 'Alpha')
    await page.waitForFunction(() => document.querySelector('.composer textarea')?.value === 'unsent on a phone')
    assert.equal(await page.getByRole('tab').count(), 0)
    assert.equal(await page.locator('.quick-act[aria-label="分屏打开"]').count(), 0)
    await page.setViewportSize({ width: 1600, height: 900 })
    await page.waitForTimeout(300)
    assert.equal(await page.locator('.split-panel').count(), 1)
    assert.deepEqual(await panelSessions(page), ['alpha'])
    const beta = page.locator('.quick-session').filter({ hasText: 'Beta' })
    await beta.hover(); await beta.getByRole('button', { name: '分屏打开' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 2)
    // Closing a tab closes that panel; one panel left is the plain chat.
    await page.setViewportSize({ width: 1100, height: 860 })
    await page.getByRole('tab').nth(1).hover()
    await page.getByRole('tab').nth(1).getByRole('button', { name: '关闭面板' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 1)
    assert.equal(await page.getByRole('tab').count(), 0)
    // A right click on a tab closes that panel too; there is no separate exit button.
    await page.setViewportSize({ width: 1600, height: 900 })
    for (const title of ['Beta', 'Gamma']) {
      const row = page.locator('.quick-session').filter({ hasText: title })
      await row.hover(); await row.getByRole('button', { name: '分屏打开' }).click()
    }
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 3)
    await page.setViewportSize({ width: 900, height: 860 })
    await page.locator('.split-workspace.is-stacked').waitFor()
    assert.equal(await page.getByRole('button', { name: '退出分屏' }).count(), 0)
    await page.getByRole('tab').filter({ hasText: 'Beta' }).click()
    await page.getByRole('tab').filter({ hasText: 'Gamma' }).click({ button: 'right' })
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 2)
    assert.equal(await page.locator('.session-context-menu').count(), 0, 'no menu, the tab just closes')
    assert.equal(await page.getByRole('tab', { selected: true }).innerText().then(text => text.includes('Beta')), true, 'the shown panel stays')
    await page.getByRole('tab').filter({ hasNotText: 'Beta' }).click({ button: 'right' })
    await page.waitForFunction(() => document.querySelectorAll('.split-panel').length === 1 && document.querySelector('.split-panel')?.dataset.sessionId === 'beta')
    assert.equal(await page.getByRole('tab').count(), 0)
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

test('a new session shows a caret, then its draft, instead of a placeholder title', async () => {
  const f = await open()
  try {
    const { page } = f
    await page.evaluate(() => {})
    await page.route('**/api/state**', route => route.fulfill({ json: observabilitySnapshot({ session: { sessionId: 'fresh', createdAt: new Date().toISOString() }, lines: [] }) }))
    await page.getByRole('button', { name: '新建会话', exact: true }).first().click()
    const current = page.locator('.quick-session[aria-current="true"] .quick-title')
    await page.waitForFunction(() => document.querySelector('.quick-session[aria-current="true"] .quick-title')?.dataset.state === 'blank')
    assert.equal((await current.innerText()).trim(), '')
    await page.locator('.composer textarea').fill('Find why cold sessions open slowly')
    await page.waitForFunction(() => document.querySelector('.quick-session[aria-current="true"] .quick-title')?.dataset.state === 'draft')
    assert.equal(await current.innerText(), 'Find why cold sessions open slowly')
    assert.equal(await page.getByText('未命名会话').count(), 0)
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})
