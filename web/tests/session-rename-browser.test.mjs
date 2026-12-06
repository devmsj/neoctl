import test from 'node:test'
import assert from 'node:assert/strict'
import { openSessionManager } from './session-manager-entry.mjs'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

// A small server for /api/sessions and /api/sessions/rename that renames like the core: a custom title wins,
// clearing it shows the automatic title again.
function sessionsServer(initial, { fail = () => false } = {}) {
  const items = initial.map(item => ({ ...item, auto: item.title }))
  const renames = []
  const row = item => item.custom ? { sessionId: item.sessionId, title: item.custom, customTitle: item.custom, autoTitle: item.auto } : { sessionId: item.sessionId, title: item.auto }
  const handle = async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/sessions') { await route.fulfill({ json: { sessions: items.map(row), total: items.length, page: 1, totalPages: 1 } }); return true }
    if (url.pathname === '/api/sessions/rename') {
      const body = route.request().postDataJSON()
      renames.push(body)
      if (fail(body)) { await route.fulfill({ json: { ok: false, errorCode: 'TITLE_TOO_LONG', error: 'title is too long' } }); return true }
      const item = items.find(entry => entry.sessionId === body.sessionId)
      item.custom = body.title || undefined
      await route.fulfill({ json: { ok: true, sessionId: body.sessionId, customTitle: item.custom ?? null } }); return true
    }
    return false
  }
  return { items, renames, handle, snapshot: () => observabilitySnapshot({ session: { sessionId: items[0].sessionId, ...row(items[0]) } }) }
}

const titleOf = (page, text) => page.locator('.quick-session').filter({ hasText: text })
const editor = page => page.getByRole('textbox', { name: '会话名称', exact: true })

test('the session list renames in place from the context menu: Enter or leaving saves, Esc cancels, empty restores', async () => {
  const server = sessionsServer([{ sessionId: 'obs-session', title: 'Current auto' }, { sessionId: 'other', title: 'Other auto' }, { sessionId: 'keep', title: 'Keep' }])
  const f = await createObservabilityBrowser(server.snapshot, server.handle, { viewport: { width: 1180, height: 760 } })
  try {
    const p = f.page, menu = p.getByRole('menu', { name: '会话操作' }), rename = p.getByRole('menuitem', { name: '重命名', exact: true })
    await titleOf(p, 'Other auto').waitFor()
    // The field takes the title's place: over the row, prefilled, selected, limited.
    await titleOf(p, 'Other auto').click({ button: 'right' }); await rename.click(); await menu.waitFor({ state: 'detached' })
    const input = editor(p)
    await input.waitFor()
    assert.equal(await input.inputValue(), 'Other auto')
    assert.equal(await input.getAttribute('maxlength'), '80')
    assert.equal(await p.evaluate(() => document.activeElement?.getAttribute('aria-label')), '会话名称')
    const field = await input.boundingBox(), title = await titleOf(p, 'Other auto').locator('.quick-title').boundingBox()
    assert.ok(Math.abs(field.y + field.height / 2 - (title.y + title.height / 2)) <= 2 && field.x <= title.x && field.x + field.width >= title.x + 20, 'the field sits on the title')
    assert.equal(await titleOf(p, 'Other auto').locator('.quick-title').evaluate(node => getComputedStyle(node).visibility), 'hidden')
    // Esc cancels without a request.
    await input.fill('Not saved'); await p.keyboard.press('Escape'); await input.waitFor({ state: 'detached' })
    assert.deepEqual(server.renames, [])
    assert.equal(await titleOf(p, 'Other auto').locator('.quick-title').evaluate(node => getComputedStyle(node).visibility), 'visible')
    // Enter saves; the row shows the new name.
    await titleOf(p, 'Other auto').click({ button: 'right' }); await rename.click()
    await editor(p).fill('  Renamed   other '); await p.keyboard.press('Enter')
    await titleOf(p, 'Renamed other').waitFor()
    await editor(p).waitFor({ state: 'detached' })
    assert.deepEqual(server.renames, [{ sessionId: 'other', title: 'Renamed other' }])
    // Finishing an untouched automatic title changes nothing.
    await titleOf(p, 'Keep').click({ button: 'right' }); await rename.click()
    await editor(p).waitFor(); await p.keyboard.press('Enter'); await editor(p).waitFor({ state: 'detached' })
    assert.equal(server.renames.length, 1)
    // The open session: leaving the field saves; the window title and the list follow at once.
    await p.locator('.quick-session[aria-current="true"]').click({ button: 'right' }); await rename.click()
    await editor(p).fill('My current'); await p.mouse.click(700, 300)
    await p.waitForFunction(() => document.title === 'My current')
    await p.waitForFunction(() => document.querySelector('.quick-session[aria-current="true"]')?.textContent.includes('My current'))
    assert.deepEqual(server.renames.at(-1), { sessionId: 'obs-session', title: 'My current' })
    // Later list refreshes (newer than the rename) keep it: the open view itself carries the new title.
    await p.evaluate(() => window.dispatchEvent(new Event('focus'))); await p.waitForTimeout(400)
    assert.equal(await p.evaluate(() => document.title), 'My current')
    assert.match(await p.locator('.quick-session[aria-current="true"]').innerText(), /My current/)
    // Clearing a custom title restores the automatic one; the placeholder says which.
    await titleOf(p, 'Renamed other').click({ button: 'right' }); await rename.click()
    await editor(p).fill('')
    assert.equal(await editor(p).getAttribute('placeholder'), '留空恢复为“Other auto”')
    await p.keyboard.press('Enter')
    await titleOf(p, 'Other auto').waitFor()
    assert.deepEqual(server.renames.at(-1), { sessionId: 'other', title: null })
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('session manager cards rename in place from the card, its context menu and a double click', async () => {
  const server = sessionsServer([{ sessionId: 'obs-session', title: 'Current' }, { sessionId: 'card', title: 'Card auto' }])
  const f = await createObservabilityBrowser(server.snapshot, server.handle, { viewport: { width: 1180, height: 760 } })
  try {
    const p = f.page
    await titleOf(p, 'Card auto').waitFor()
    await openSessionManager(p)
    // Cards are found by id: while editing, the title is an input value, not text.
    const named = p.locator('.session-card').filter({ hasText: 'ID card' })
    await named.filter({ hasText: 'Card auto' }).waitFor()
    await named.getByRole('button', { name: '重命名会话', exact: true }).click()
    const input = named.getByRole('textbox', { name: '会话名称', exact: true })
    await input.waitFor()
    assert.equal(await input.evaluate(node => !!node.closest('.session-card-title') && !node.closest('.is-overlay')), true, 'the field replaces the card title in place')
    assert.equal(await named.locator('.session-card-title strong').count(), 0)
    await input.fill('Card name'); await p.keyboard.press('Enter')
    await named.filter({ hasText: 'Card name' }).locator('.session-card-title strong').waitFor()
    assert.deepEqual(server.renames, [{ sessionId: 'card', title: 'Card name' }])
    await titleOf(p, 'Card name').waitFor({ state: 'attached' })
    // Context menu on the card title, then Esc.
    await named.locator('.session-card-title').click({ button: 'right' })
    await p.getByRole('menuitem', { name: '重命名', exact: true }).click()
    await named.getByRole('textbox', { name: '会话名称', exact: true }).waitFor()
    await p.keyboard.press('Escape')
    await named.locator('.session-card-title strong').waitFor()
    assert.equal(server.renames.length, 1)
    // Double click, clear: back to the automatic title.
    await named.locator('.session-card-title strong').dblclick()
    await named.getByRole('textbox', { name: '会话名称', exact: true }).fill('')
    await p.keyboard.press('Enter')
    await named.filter({ hasText: 'Card auto' }).locator('.session-card-title strong').waitFor()
    assert.deepEqual(server.renames.at(-1), { sessionId: 'card', title: null })
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('a refused rename shows the error and keeps the previous title', async () => {
  const server = sessionsServer([{ sessionId: 'obs-session', title: 'Current' }, { sessionId: 'other', title: 'Other' }], { fail: () => true })
  const f = await createObservabilityBrowser(server.snapshot, server.handle, { viewport: { width: 1180, height: 760 } })
  try {
    const p = f.page
    await titleOf(p, 'Other').waitFor()
    await titleOf(p, 'Other').click({ button: 'right' }); await p.getByRole('menuitem', { name: '重命名', exact: true }).click()
    await editor(p).fill('Too long'); await p.keyboard.press('Enter')
    await p.getByText('title is too long', { exact: false }).first().waitFor()
    await editor(p).waitFor({ state: 'detached' })
    assert.equal((await titleOf(p, 'Other').locator('.quick-title').innerText()).trim(), 'Other')
    assert.equal(server.renames.length, 1)
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('read-only administrator viewing offers no rename', async () => {
  const f = await createObservabilityBrowser(observabilitySnapshot(), async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/auth/status') { await route.fulfill({ json: { isolation: true, user: { username: 'Admin', role: 'admin' } } }); return true }
    if (url.pathname === '/api/admin/sessions') { await route.fulfill({ json: { sessions: [{ sessionId: 'a', ownerUsername: 'Alice', title: 'Alice session' }], page: 1, total: 1, totalPages: 1 } }); return true }
    return false
  }, { viewport: { width: 1180, height: 760 } })
  try {
    const p = f.page
    await titleOf(p, 'Alice session').click({ button: 'right' })
    await p.getByRole('menu', { name: '会话操作' }).waitFor()
    assert.equal(await p.getByRole('menuitem', { name: '重命名', exact: true }).count(), 0)
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('split panels showing the renamed session follow at once', async () => {
  const server = sessionsServer([{ sessionId: 'obs-session', title: 'Current' }, { sessionId: 'alpha', title: 'Alpha' }, { sessionId: 'beta', title: 'Beta' }])
  const f = await createObservabilityBrowser(server.snapshot, async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/state') {
      const item = server.items.find(entry => entry.sessionId === (url.searchParams.get('sessionId') || 'obs-session'))
      await route.fulfill({ json: observabilitySnapshot({ session: { sessionId: item.sessionId, title: item.custom || item.auto, ...(item.custom ? { customTitle: item.custom, autoTitle: item.auto } : {}) }, lines: [{ id: 1, kind: 'user', text: 'Content ' + item.sessionId }] }) }); return true
    }
    return server.handle(route)
  }, { viewport: { width: 1800, height: 900 } })
  try {
    const p = f.page
    const row = titleOf(p, 'Alpha')
    await row.waitFor(); await row.hover(); await row.getByRole('button', { name: '分屏打开' }).click()
    await p.waitForFunction(() => document.querySelectorAll('.split-panel').length === 2)
    const head = p.locator('.split-panel[data-session-id="alpha"] .split-panel-head')
    await head.filter({ hasText: 'Alpha' }).waitFor()
    await row.click({ button: 'right' }); await p.getByRole('menuitem', { name: '重命名', exact: true }).click()
    await editor(p).fill('Alpha renamed'); await p.keyboard.press('Enter')
    await head.filter({ hasText: 'Alpha renamed' }).waitFor()
    await titleOf(p, 'Alpha renamed').waitFor()
    assert.deepEqual(server.renames, [{ sessionId: 'alpha', title: 'Alpha renamed' }])
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})