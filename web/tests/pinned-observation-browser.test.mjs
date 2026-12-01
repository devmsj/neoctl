import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'
// A manually expanded observation is the user's: it never auto-collapses, never scrolls its own
// content, and expanding it never scrolls the transcript (even when the transcript was following).
const longText = n => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n')
const history = Array.from({ length: 24 }, (_, i) => ({ id: `m${i}`, kind: i % 2 ? 'assistant' : 'user', text: `message ${i}\n` + 'filler text '.repeat(40), live: false }))
const readLine = content => ({ id: 'read', kind: 'tool', toolName: 'file_read', toolUseId: 'read-call', live: false, titleStatus: 'success', text: '', activity: { phase: 'completed', input: { path: 'big.txt' } }, observation: { content } })
let snapshot = observabilitySnapshot({ lines: [...history, readLine(longText(40)), { id: 'tail', kind: 'assistant', text: 'tail reply', live: false }] })
const fixture = await createObservabilityBrowser(() => snapshot)
const { page } = fixture
const sync = s => page.evaluate(s => window.pinSync(s), s)
try {
  await page.addInitScript(() => {
    window.EventSource = class { constructor() { window.pinEvents = this; this.listeners = {} } addEventListener(k, fn) { this.listeners[k] = fn } close() {} }
    window.pinSync = s => window.pinEvents.listeners.sync({ data: JSON.stringify(s) })
  })
  await page.reload()
  const row = page.locator('[data-tool=file_read] .tool-activity-row')
  await row.waitFor()
  await page.waitForTimeout(800)
  const transcriptTop = () => page.locator('.transcript').evaluate(el => el.scrollTop)
  const atBottom = await page.locator('.transcript').evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop <= 2)
  assert.equal(atBottom, true, 'transcript starts out following the bottom')
  const before = await transcriptTop()

  await row.click()
  const pinned = page.locator('.tool-observation.is-pinned')
  await pinned.waitFor()
  const view = pinned.locator('.tool-observation-viewport')
  await page.waitForTimeout(900)
  assert.ok(await view.evaluate(el => el.scrollHeight > el.clientHeight), 'content is long enough to scroll')
  assert.equal(await view.evaluate(el => el.scrollTop), 0, 'expanded content opens at its start and does not animate')
  assert.ok(Math.abs(await transcriptTop() - before) <= 2, 'expanding does not scroll the transcript')

  // Longer than the automatic preview's 5s idle hide, counted from when old code finished scrolling to the end.
  await page.waitForTimeout(7000)
  assert.equal(await pinned.isVisible(), true, 'expanded observation does not collapse after idling')

  snapshot = observabilitySnapshot({ lines: [...history, readLine(longText(60)), { id: 'tail', kind: 'assistant', text: 'tail reply', live: false }] })
  await sync(snapshot)
  await pinned.getByText('line 59').waitFor({ state: 'attached' })
  await page.waitForTimeout(500)
  assert.equal(await view.evaluate(el => el.scrollTop), 0, 'new content does not scroll the expanded observation')
  assert.ok(Math.abs(await transcriptTop() - before) <= 2, 'growth of an expanded observation does not scroll the transcript')
  assert.equal(await pinned.isVisible(), true)

  await view.hover(); await page.mouse.wheel(0, 120); await page.waitForTimeout(200)
  assert.ok(await view.evaluate(el => el.scrollTop) > 0, 'user can still scroll the expanded observation')

  assert.deepEqual(fixture.errors, [])
  console.log('PASS pinned observation: stays open, never auto-scrolls itself or the transcript')
} finally { await fixture.close() }
