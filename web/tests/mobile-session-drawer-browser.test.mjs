import test from 'node:test'
import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

const now = Date.now()
const sessions = ['Current', 'Alpha', 'Beta'].map((title, i) => ({ sessionId: i ? title.toLowerCase() : 'obs-session', title, updatedAt: new Date(now - i * 60000).toISOString() }))
const snapshot = id => observabilitySnapshot({ session: { sessionId: id, title: sessions.find(s => s.sessionId === id)?.title || 'Current' }, lines: [{ id: 1, kind: 'user', text: 'Content ' + id }] })

async function open(width) {
  let listRequests = 0
  const f = await createObservabilityBrowser(snapshot('obs-session'), async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/sessions') { listRequests++; await route.fulfill({ json: { sessions, total: 3, totalPages: 1, page: 1 } }); return true }
    if (url.pathname === '/api/state') { await route.fulfill({ json: snapshot(url.searchParams.get('sessionId') || 'obs-session') }); return true }
    return false
  }, { viewport: { width, height: 844 }, page: { hasTouch: true, isMobile: true } })
  await f.page.locator('.mobile-session-title').waitFor()
  const cdp = await f.page.context().newCDPSession(f.page)
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] })
  async function swipe(x0, y0, x1, y1, end = 'touchEnd') {
    await touch('touchStart', x0, y0)
    for (let i = 1; i <= 8; i++) { await touch('touchMove', x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8); await f.page.waitForTimeout(30) }
    await touch(end, x1, y1)
    await f.page.waitForTimeout(450)
  }
  /** Finger down, held still (or drifting by `drift` px), then lifted. */
  async function hold(x, y, ms, drift = 0) {
    await touch('touchStart', x, y)
    if (drift) for (let i = 1; i <= 4; i++) { await touch('touchMove', x, y + drift * i / 4); await f.page.waitForTimeout(20) }
    await f.page.waitForTimeout(ms)
    await touch('touchEnd', x, y + drift)
    await f.page.waitForTimeout(150)
  }
  return { ...f, swipe, hold, listRequests: () => listRequests }
}
const drawer = page => page.evaluate(() => {
  const box = el => el.getBoundingClientRect()
  const side = document.querySelector('.shell > .sidebar'), main = document.querySelector('.workspace')
  return { open: document.querySelector('.shell').classList.contains('drawer-open'), left: Math.round(box(side).left), right: Math.round(box(side).right), main: Math.round(box(main).left), sideInert: side.inert, mainInert: main.inert, overflow: document.documentElement.scrollWidth - innerWidth }
})

for (const width of [390, 320]) test(`phone session list is a drawer that pushes the chat aside (${width})`, async () => {
  const f = await open(width)
  try {
    const { page } = f
    let state = await drawer(page)
    assert.equal(state.open, false); assert.ok(state.right <= 0); assert.equal(state.main, 0)
    assert.equal(state.sideInert, true, 'a closed drawer is out of the tab order')
    const requests = f.listRequests()
    // The button slides the list in; the chat moves right and its edge closes the list again.
    await page.getByRole('button', { name: '会话列表' }).tap(); await page.waitForTimeout(450)
    state = await drawer(page)
    assert.equal(state.open, true); assert.equal(state.left, 0); assert.equal(state.main, state.right)
    assert.ok(width - state.right >= 40, 'the chat keeps an edge to tap')
    assert.equal(state.mainInert, true); assert.equal(state.overflow, 0)
    await page.locator('.drawer-scrim').tap({ position: { x: 12, y: 400 } }); await page.waitForTimeout(450)
    assert.equal((await drawer(page)).open, false)
    // Picking a session opens it and puts the list away.
    await page.getByRole('button', { name: '会话列表' }).tap(); await page.waitForTimeout(450)
    await page.locator('.quick-session').filter({ hasText: 'Alpha' }).tap()
    await page.waitForFunction(() => document.querySelector('.mobile-session-title')?.textContent === 'Alpha')
    await page.waitForTimeout(450)
    assert.equal((await drawer(page)).open, false)
    // Swipes: right from the left edge opens, left closes, a vertical move or a cancelled swipe changes nothing.
    await f.swipe(6, 400, width - 120, 410)
    assert.equal((await drawer(page)).open, true)
    await f.swipe(width - 60, 400, 40, 405)
    assert.equal((await drawer(page)).open, false)
    await f.swipe(6, 300, 14, 620)
    assert.equal((await drawer(page)).open, false)
    await f.swipe(6, 400, width - 100, 400, 'touchCancel')
    assert.equal((await drawer(page)).open, false)
    assert.equal(page.url().startsWith('http'), true, 'a sideways swipe never navigates back')
    assert.equal(f.listRequests(), requests, 'opening and closing reuses the loaded list')
    // A long press on a row opens its menu, like a right click, and does not open the session.
    await page.getByRole('button', { name: '会话列表' }).tap(); await page.waitForTimeout(450)
    const beta = await page.locator('.quick-session').filter({ hasText: 'Beta' }).boundingBox()
    await f.hold(beta.x + 40, beta.y + beta.height / 2, 650)
    const menu = page.getByRole('menu', { name: '会话操作' })
    await menu.waitFor()
    await page.waitForTimeout(200)
    assert.equal(await page.locator('.mobile-session-title').textContent(), 'Alpha', 'the press did not open the row')
    await page.keyboard.press('Escape'); await menu.waitFor({ state: 'detached' })
    // A press that moves is a scroll, and a short one is a tap: neither opens the menu.
    await f.hold(beta.x + 40, beta.y + beta.height / 2, 650, 40)
    assert.equal(await menu.count(), 0)
    await page.locator('.drawer-scrim').tap({ position: { x: 12, y: 400 } }); await page.waitForTimeout(450)
    // Escape closes it and returns focus to the button.
    await page.getByRole('button', { name: '会话列表' }).click(); await page.waitForTimeout(450)
    await page.keyboard.press('Escape'); await page.waitForTimeout(450)
    assert.equal((await drawer(page)).open, false)
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('mobile-drawer-button')), true)
    // A wide window has the ordinary sidebar and no drawer.
    await page.getByRole('button', { name: '会话列表' }).click(); await page.waitForTimeout(200)
    await page.setViewportSize({ width: 1280, height: 844 }); await page.waitForTimeout(500)
    state = await drawer(page)
    assert.equal(state.open, false); assert.equal(state.left, 0); assert.equal(state.main, state.right); assert.equal(state.sideInert, false)
    assert.equal(await page.locator('.drawer-scrim').count(), 0)
    assert.equal(await page.locator('.mobile-drawer-button').isVisible(), false)
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})
