import test from 'node:test'
import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

const lines = id => Array.from({ length: 6 }, (_, i) => ({ id: i + 1, kind: i % 2 ? 'assistant' : 'user', text: `${id} line ${i + 1}` }))

test('opening a loaded session shows the hot loader, a slow one escalates to cold, then the rows enter', async () => {
  const gates = {}
  const gate = id => gates[id] || (gates[id] = (() => { let open; const promise = new Promise(resolve => { open = resolve }); return { promise, open } })())
  const f = await createObservabilityBrowser(observabilitySnapshot({ lines: lines('Current') }), async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/sessions') {
      await route.fulfill({ json: { sessions: ['warm', 'fast'].map((id, i) => ({ sessionId: id, title: `Session ${id}`, updatedAt: new Date(Date.now() - i * 1000).toISOString() })), total: 2, totalPages: 1, page: 1 } }); return true
    }
    if (url.pathname === '/api/sessions/running') { await route.fulfill({ json: { runningSessionIds: [], liveSessionIds: ['warm', 'fast'] } }); return true }
    const id = url.searchParams.get('sessionId')
    if (url.pathname === '/api/state' && (id === 'warm' || id === 'fast')) {
      if (id === 'warm') await gate(id).promise
      await route.fulfill({ json: observabilitySnapshot({ session: { sessionId: id, title: `Session ${id}` }, lines: lines(id) }) }); return true
    }
    return false
  }, { viewport: { width: 1180, height: 720 } })
  try {
    const { page } = f
    await page.locator('.virtual-message-row').first().waitFor()
    await page.waitForFunction(() => !document.querySelector('.session-opening'))
    while (!f.requests.some(request => request.url.includes('/api/sessions/running'))) await page.waitForTimeout(20)
    // A loaded session opening in time never shows the loader.
    await page.locator('.quick-session').filter({ hasText: 'Session fast' }).click()
    await page.waitForFunction(() => document.querySelector('.virtual-message-list')?.textContent.includes('fast line 1'))
    assert.equal(await page.locator('.session-opening.is-visible').count(), 0)
    // A slow one: hot first, cold after 1000ms, the kept transcript dimmed behind a soft backdrop.
    await page.locator('.quick-session').filter({ hasText: 'Session warm' }).click()
    await page.locator('.session-opening.is-visible.has-backdrop[data-kind="hot"]').waitFor()
    assert.equal(await page.locator('.session-opening [data-for="hot"]:not([aria-hidden])').textContent(), '快速打开中')
    assert.equal(await page.locator('.transcript.is-opening-dimmed').count(), 1)
    assert.equal(await page.locator('.message-loading').count(), 0)
    const dots = await page.locator('.session-opening-matrix circle').evaluateAll(items => items.map(item => getComputedStyle(item).animationName))
    assert.equal(dots.length, 9); assert.ok(dots.every(name => name.includes('opening-flick')))
    await page.locator('.session-opening.is-shifting[data-kind="cold"]').waitFor({ timeout: 2000 })
    assert.equal(await page.locator('.session-opening [data-for="cold"]:not([aria-hidden])').textContent(), '会话预热中')
    gate('warm').open()
    await page.locator('.transcript.is-entering').waitFor()
    await page.locator('.session-opening').waitFor({ state: 'detached' })
    assert.ok((await page.locator('.virtual-message-list').textContent()).includes('warm line 1'))
    await page.waitForFunction(() => !document.querySelector('.transcript.is-entering'))
    assert.deepEqual(f.errors, [])
  } finally { gate('warm').open(); await f.close() }
})

test('reduced motion: the loader is a still accent matrix', async () => {
  let open
  const held = new Promise(resolve => { open = resolve })
  const f = await createObservabilityBrowser(observabilitySnapshot(), async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/sessions') { await route.fulfill({ json: { sessions: [{ sessionId: 'cold', title: 'Session cold' }], total: 1, totalPages: 1, page: 1 } }); return true }
    if (url.pathname === '/api/state' && url.searchParams.get('sessionId') === 'cold') { await held; await route.fulfill({ json: observabilitySnapshot({ session: { sessionId: 'cold', title: 'Session cold' } }) }); return true }
    return false
  }, { page: { reducedMotion: 'reduce' } })
  try {
    const { page } = f
    await page.locator('.quick-session').filter({ hasText: 'Session cold' }).click()
    await page.locator('.session-opening.is-visible[data-kind="cold"]').waitFor()
    const still = await page.locator('.session-opening-matrix circle').evaluateAll(items => items.map(item => ({ animation: getComputedStyle(item).animationName, opacity: Number(getComputedStyle(item).opacity) })))
    assert.ok(still.every(dot => dot.animation === 'none'))
    // Center brightest, fading ring by ring.
    assert.ok(still[4].opacity > still[1].opacity && still[1].opacity > still[0].opacity)
    open()
    await page.locator('.session-opening').waitFor({ state: 'detached' })
    assert.deepEqual(f.errors, [])
  } finally { open(); await f.close() }
})
