import test from 'node:test'
import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

const sessions = ['s1', 's2', 's3', 's4'].map((sessionId, index) => ({ sessionId, title: `Session ${sessionId}`, updatedAt: new Date(Date.now() - index * 60000).toISOString(), createdAt: new Date(0).toISOString() }))

async function openWorkbench(running = []) {
  const streams = []
  const f = await createObservabilityBrowser(observabilitySnapshot(), async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/sessions/running') { await route.fulfill({ json: { runningSessionIds: running } }); return true }
    if (url.pathname === '/api/sessions') { await route.fulfill({ json: { sessions, total: sessions.length, totalCount: sessions.length, page: 1, pageSize: 50, totalPages: 1, runningSessionIds: running } }); return true }
    if (url.pathname === '/api/state') {
      const sessionId = url.searchParams.get('sessionId') || 'fresh'
      await route.fulfill({ json: observabilitySnapshot({ session: { sessionId, title: `Session ${sessionId}` }, lines: [{ id: 1, kind: 'user', text: `Content ${sessionId}` }], runningSessionIds: running }) })
      return true
    }
    return false
  })
  await f.page.route('**/events**', route => { streams.push(Object.fromEntries(new URL(route.request().url()).searchParams)); return route.fulfill({ contentType: 'text/event-stream', body: '' }) })
  await f.page.goto(f.url + '?view=workbench')
  await f.page.waitForSelector('.workbench-panel')
  return { ...f, streams }
}
const panelIds = page => page.evaluate(() => [...document.querySelectorAll('.workbench-panel')].map(el => el.dataset.sessionId || ''))

test('workbench fills empty slots with running sessions, keeps one stream per panel and restores its layout', async () => {
  const f = await openWorkbench(['s3'])
  const { page } = f
  try {
    await page.waitForFunction(() => document.querySelector('.workbench-panel')?.innerText.includes('Content s3'))
    assert.deepEqual(await panelIds(page), ['s3'])
    await page.locator('.workbench-nav .quick-session', { hasText: 'Session s1' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.workbench-panel').length === 2 && document.querySelectorAll('.workbench-panel')[1].innerText.includes('Content s1'))
    assert.deepEqual(await panelIds(page), ['s3', 's1'])
    await page.waitForFunction(() => document.querySelectorAll('.workbench-panel .transcript').length === 2)
    const tabs = new Set(f.streams.map(stream => stream.tabId))
    assert.ok(tabs.size >= 2, `each panel has its own stream: ${JSON.stringify(f.streams)}`)
    // Opening an already shown session focuses it rather than adding a panel.
    await page.locator('.workbench-nav .quick-session', { hasText: 'Session s3' }).click()
    assert.equal(await page.locator('.workbench-panel').count(), 2)
    assert.equal(await page.locator('.workbench-panel.is-focused').getAttribute('data-session-id'), 's3')

    // Full: a pinned panel stays; the unpinned, unfocused one gives way in place.
    await page.locator('.workbench-panel[data-session-id="s1"]').hover()
    await page.locator('.workbench-panel[data-session-id="s1"] button[aria-label="固定"]').click()
    await page.locator('.workbench-nav .quick-session', { hasText: 'Session s2' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.workbench-panel')[0]?.dataset.sessionId === 's2')
    assert.deepEqual(await panelIds(page), ['s2', 's1'])
    assert.equal(await page.locator('.workbench-panel.is-focused').getAttribute('data-session-id'), 's2')
    // Pinned plus focused leaves nothing to replace: a notice, no change.
    await page.locator('.workbench-nav .quick-session', { hasText: 'Session s4' }).click()
    await page.waitForSelector('.toast')
    assert.deepEqual(await panelIds(page), ['s2', 's1'])

    // Maximize hides the other panel without closing it; restore brings it back.
    await page.locator('.workbench-panel[data-session-id="s2"] button[aria-label="放大"]').click()
    assert.equal(await page.locator('.workbench-panel:visible').count(), 1)
    await page.locator('.workbench-panel[data-session-id="s2"] button[aria-label="还原"]').click()
    assert.equal(await page.locator('.workbench-panel:visible').count(), 2)

    await page.reload()
    await page.waitForFunction(() => document.querySelectorAll('.workbench-panel').length === 2)
    assert.deepEqual(await panelIds(page), ['s2', 's1'])
    assert.equal(await page.locator('.workbench-panel.is-pinned').getAttribute('data-session-id'), 's1')

    await page.locator('.workbench-panel[data-session-id="s2"]').hover()
    await page.locator('.workbench-panel[data-session-id="s2"] button[aria-label="关闭面板"]').click()
    assert.deepEqual(await panelIds(page), ['s1'])
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('workbench panel capacity reflows the grid and the app menu links to it', async () => {
  const f = await openWorkbench([])
  const { page } = f
  try {
    await page.waitForSelector('.workbench-panel textarea')
    assert.equal(await page.locator('.workbench-panel').count(), 1)
    await page.locator('.workbench-capacity button', { hasText: '4' }).click()
    for (const id of ['s1', 's2', 's3']) {
      await page.locator('.workbench-nav .quick-session', { hasText: `Session ${id}` }).click()
      await page.waitForTimeout(100)
    }
    await page.waitForFunction(() => document.querySelectorAll('.workbench-panel').length === 4)
    assert.equal(await page.locator('.workbench-panels').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 2)
    // Fewer panels per screen: the least recently focused unpinned panels give way.
    await page.locator('.workbench-capacity button', { hasText: '2' }).click()
    assert.equal(await page.locator('.workbench-panel').count(), 2)
    assert.equal(await page.locator('.workbench-panels').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 2)

    await page.goto(f.url)
    await page.locator('.sidebar-actions-trigger').click()
    await page.locator('.sidebar-menu-action', { hasText: '工作台' }).click()
    await page.waitForURL(/view=workbench/)
    await page.waitForSelector('.workbench-panel')
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})
