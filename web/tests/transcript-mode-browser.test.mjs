import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'
// Brief mode: conversation stays, the work between it folds into one row. Switching keeps the reading
// position, expanding a fold never moves it, a live fold keeps its height, the choice persists.
const tool = (id, name, purpose, extra = {}) => ({ id, kind: 'tool', toolName: name, toolUseId: `c${id}`, live: false, titleStatus: 'success', text: '', activity: { phase: 'completed', input: { description: purpose } }, observation: { content: 'ok' }, ...extra })
const history = []
for (let round = 0; round < 14; round++) {
  const base = round * 10
  history.push({ id: base + 1, kind: 'user', text: `question ${round}` })
  history.push({ id: base + 2, kind: 'thinking', text: 'thinking' })
  history.push(tool(base + 3, 'file_search', `search ${round}`), tool(base + 4, 'file_read', `read ${round}`), tool(base + 5, 'terminal_run', `run ${round}`, round === 3 ? { titleStatus: 'error', activity: { phase: 'failed', input: { description: `run ${round}` } } } : {}))
  history.push({ id: base + 6, kind: 'assistant', text: `answer ${round}\n\n` + 'detail text '.repeat(30) })
}
history.push(tool(900, 'image_create', 'poster', { activity: { phase: 'completed', input: { prompt: 'poster', semanticName: 'poster' } } }))
let snapshot = observabilitySnapshot({ lines: history })
const fixture = await createObservabilityBrowser(() => snapshot)
const { page } = fixture
const sync = s => page.evaluate(s => window.modeSync(s), s)
const transcript = page.locator('.transcript')
const rowTop = id => page.evaluate(id => { const sc = document.querySelector('.transcript'), row = sc.querySelector(`.virtual-message-row[data-line-id="${id}"]`); return row ? row.getBoundingClientRect().top - sc.getBoundingClientRect().top : null }, String(id))
try {
  await page.addInitScript(() => {
    window.EventSource = class { constructor() { window.modeEvents = this; this.listeners = {} } addEventListener(k, fn) { this.listeners[k] = fn } close() {} }
    window.modeSync = s => window.modeEvents.listeners.sync({ data: JSON.stringify(s) })
  })
  await page.reload()
  const toggle = page.locator('.transcript-mode-button:visible')
  await toggle.waitFor()
  await page.waitForTimeout(600)
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false', 'detail is the default')
  assert.equal(await page.locator('.process-fold-entry').count(), 0)

  // At the bottom: switching keeps the bottom.
  await toggle.click(); await page.waitForTimeout(600)
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
  assert.ok(await page.locator('.process-fold-entry').count() > 0, 'brief mode folds the work')
  assert.ok(await transcript.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop <= 2), 'stays at the bottom')
  assert.equal(await page.locator('[data-tool=image_create]').count(), 1, 'deliverables stay visible')
  assert.equal(await page.locator('.virtual-message-row:has(> .tool-history-entry [data-tool=file_read])').count(), 0, 'process rows are folded')

  // In the middle: the message being read keeps its place, both ways.
  const box = await transcript.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, -900); await page.waitForTimeout(700)
  const anchor = await page.evaluate(() => {
    const sc = document.querySelector('.transcript'), top = sc.getBoundingClientRect().top
    return [...sc.querySelectorAll('.virtual-message-row')].filter(r => r.querySelector(':scope > article.message.user, :scope > article.message.assistant')).map(r => ({ id: r.dataset.lineId, top: r.getBoundingClientRect().top - top })).filter(r => r.top >= -2).sort((a, b) => a.top - b.top)[0]
  })
  assert.ok(anchor, 'a message is on screen')
  await toggle.click(); await page.waitForTimeout(700)
  assert.ok(Math.abs(await rowTop(anchor.id) - anchor.top) <= 2, 'brief -> detail keeps the anchor message in place')
  await toggle.click(); await page.waitForTimeout(700)
  assert.ok(Math.abs(await rowTop(anchor.id) - anchor.top) <= 2, 'detail -> brief keeps the anchor message in place')

  // Expanding a fold opens it in place and never moves it; collapsing removes its members.
  const fold = await page.evaluate(() => {
    const sc = document.querySelector('.transcript'), b = sc.getBoundingClientRect()
    const row = [...sc.querySelectorAll('.virtual-message-row')].find(r => r.querySelector(':scope > .process-fold-entry') && r.getBoundingClientRect().top > b.top + 40 && r.getBoundingClientRect().bottom < b.bottom - 120)
    return row && { id: row.dataset.lineId, top: row.getBoundingClientRect().top - b.top }
  })
  assert.ok(fold, 'a fold is on screen')
  await page.evaluate(id => document.querySelector(`.virtual-message-row[data-line-id="${id}"] .process-fold-row`).click(), fold.id)
  await page.waitForTimeout(600)
  assert.ok(Math.abs(await rowTop(fold.id) - fold.top) <= 1, 'expanding does not move the fold')
  assert.equal(await page.locator(`.virtual-message-row[data-line-id="${fold.id}"] .process-fold-row`).getAttribute('aria-expanded'), 'true')
  assert.equal(await page.locator('.virtual-message-row:has(> .tool-history-entry [data-tool=file_read])').count(), 1, 'its members are shown')
  await page.evaluate(id => document.querySelector(`.virtual-message-row[data-line-id="${id}"] .process-fold-row`).click(), fold.id)
  await page.waitForTimeout(600)
  assert.ok(Math.abs(await rowTop(fold.id) - fold.top) <= 1, 'collapsing does not move the fold')
  assert.equal(await page.locator('.virtual-message-row:has(> .tool-history-entry [data-tool=file_read])').count(), 0)

  // The choice persists across reloads.
  await page.reload(); await toggle.waitFor(); await page.waitForTimeout(400)
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true', 'brief mode persists')

  // A live fold: current step label, step count follows, height never changes when the reply starts.
  const live = id => tool(id, 'file_edit', `editing ${id}`, { live: true, titleStatus: undefined, activity: { phase: 'running', input: { description: `editing ${id}` } } })
  const tail = [{ id: 1001, kind: 'user', text: 'one more' }]
  const failedRead = tool(1002, 'file_read', 'reading', { titleStatus: 'error', activity: { phase: 'failed', input: { description: 'reading' } } })
  snapshot = observabilitySnapshot({ busy: true, status: { phase: 'tool' }, lines: [...history, ...tail, failedRead, live(1003)] })
  await sync(snapshot)
  const running = page.locator('.process-fold-entry.is-running')
  await running.waitFor()
  await page.locator('.process-fold-entry.is-running .process-fold-purpose', { hasText: 'editing 1003' }).waitFor()
  const height = await running.evaluate(el => el.getBoundingClientRect().height)
  assert.match((await running.innerText()).replace(/\s+/g, ' '), /^2 editing 1003/)
  snapshot = observabilitySnapshot({ busy: true, status: { phase: 'tool' }, lines: [...history, ...tail, failedRead, tool(1003, 'file_edit', 'editing 1003'), live(1004)] })
  await sync(snapshot)
  await page.locator('.process-fold-entry.is-running .process-fold-purpose', { hasText: 'editing 1004' }).waitFor({ timeout: 3000 })
  await page.waitForTimeout(500) // the step count flips; both faces are in the DOM until it settles
  assert.match((await running.innerText()).replace(/\s+/g, ' '), /^3 editing 1004/)
  snapshot = observabilitySnapshot({ busy: true, status: { phase: 'responding' }, lines: [...history, ...tail, failedRead, tool(1003, 'file_edit', 'editing 1003'), tool(1004, 'file_edit', 'editing 1004'), { id: 1005, kind: 'assistant', text: 'done', live: true }] })
  await sync(snapshot); await page.waitForTimeout(500)
  assert.equal(await page.locator('.process-fold-entry.is-running').count(), 0, 'a reply ends the fold')
  const settled = page.locator('.virtual-message-row[data-line-id="fold:1002"] .process-fold-entry')
  assert.equal(await settled.evaluate(el => el.getBoundingClientRect().height), height, 'height is unchanged when the fold settles')
  assert.equal(await settled.locator('.process-fold-purpose').count(), 0, 'the step label leaves once the reply starts')
  assert.equal(await page.locator('.tool-observation.is-main').count(), 0, 'brief mode shows no automatic preview for folded work')

  assert.deepEqual(fixture.errors, [])
  console.log('PASS transcript mode: brief folds work, keeps position, expands in place, live fold is stable, choice persists')
} finally { await fixture.close() }
