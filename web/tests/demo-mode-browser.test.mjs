import assert from 'node:assert/strict'
import test from 'node:test'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

async function mount(current, handler) {
  const fixture = await createObservabilityBrowser(() => current, async route => {
    if (new URL(route.request().url()).pathname === '/api/runtime-context') {
      await route.fulfill({ json: { protocolVersion: 2, revision: 1, sessionId: current.session.sessionId, prompt: { sections: [] }, tools: [], project: { documents: [] } } })
      return true
    }
    return handler?.(route) ?? false
  })
  await fixture.page.addInitScript(() => {
    window.__demoEvents = []
    window.EventSource = class extends EventTarget {
      constructor() { super(); window.__demoEvents.push(this); queueMicrotask(() => this.dispatchEvent(new Event('open'))) }
      close() { this.closed = true }
    }
  })
  await fixture.page.reload()
  await fixture.page.locator('.composer .runtime-chip').waitFor()
  await fixture.page.waitForTimeout(120)
  return fixture
}
async function sync(page, snapshot) {
  await page.evaluate(value => window.__demoEvents.filter(source => !source.closed).at(-1).dispatchEvent(new MessageEvent('sync', { data: JSON.stringify(value) })), snapshot)
  await page.waitForTimeout(60)
}

test('there is no demo gesture; ordinary submit and existing demo state still work', async () => {
  const current = observabilitySnapshot({ busy: false, session: { sessionId: 'demo-browser' } })
  const posts = []
  const f = await mount(current, async route => {
    if (route.request().method() !== 'POST') return false
    posts.push({ url: new URL(route.request().url()), body: route.request().postDataJSON() })
    await route.fulfill({ json: { ok: true } })
    return true
  })
  try {
    assert.equal(await f.page.locator('[data-demo-trigger]').count(), 0)
    current.demoMode = true; current.busy = true; current.status.phase = 'thinking'
    await sync(f.page, current)
    assert.equal(await f.page.locator('[role="dialog"], .demo-banner, .demo-badge').count(), 0)
    const input = f.page.locator('.composer textarea')
    await input.fill('这条对话只发送')
    await f.page.getByRole('button', { name: '发送 ↵', exact: true }).click()
    assert.equal(posts.at(-1).url.pathname, '/api/submit')
    assert.equal(posts.at(-1).body.text, '这条对话只发送')
    assert.ok(!posts.some(post => post.url.pathname === '/api/interrupt' || post.url.pathname === '/api/submit-now'))
    assert.equal(posts.filter(post => post.url.pathname === '/api/demo').length, 0)
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('nonempty, busy and draft sessions never start demo', async () => {
  for (const overrides of [{ lines: [{ id: 1, kind: 'user', text: 'existing' }] }, { busy: true }, { draft: true }]) {
    const current = observabilitySnapshot({ busy: false, ...overrides })
    const f = await mount(current)
    try {
      if (overrides.draft) await f.page.locator('.composer textarea').fill('draft')
      assert.equal(await f.page.locator('[data-demo-trigger]').count(), 0)
      assert.equal(f.requests.filter(req => req.method === 'POST' && req.url.includes('/api/demo')).length, 0)
      assert.deepEqual(f.errors, [])
    } finally { await f.close() }
  }
})
