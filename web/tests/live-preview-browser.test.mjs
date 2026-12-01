import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'
// The live preview never moves the transcript up and down during a tool phase: it sits after the rows,
// only grows, and is a short feed (earlier output fills the space instead of blank). Running labels
// carry a live highlight, and a brief-mode ticker never leaves a stale label behind.
const code = n => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n')
const read = (id, live, n = 14) => ({ id, kind: 'tool', toolName: 'file_read', toolUseId: `c${id}`, live, titleStatus: live ? undefined : 'success', text: '', activity: { phase: live ? 'running' : 'completed', input: { description: `read ${id}`, path: `f${id}.ts` } }, observation: live ? undefined : { content: code(n) } })
const run = (id, live) => ({ id, kind: 'tool', toolName: 'terminal_run', toolUseId: `c${id}`, live, titleStatus: live ? undefined : 'success', text: '', activity: { phase: live ? 'running' : 'completed', input: { description: `run ${id}`, cmd: 'node bench.mjs' } }, observation: live ? undefined : { stdout: `median ${id} ms` } })
const base = [{ id: 1, kind: 'user', text: 'why is it slow' }, { id: 2, kind: 'assistant', text: 'Looking.' }]
const tool = lines => observabilitySnapshot({ busy: true, status: { phase: 'tool' }, lines: [...base, ...lines] })
let snapshot = tool([read(3, false)])
const fixture = await createObservabilityBrowser(() => snapshot, undefined, { viewport: { width: 1000, height: 640 } })
const { page } = fixture
const sync = async s => { snapshot = s; await page.evaluate(s => window.liveSync(s), s) }
try {
  await page.addInitScript(() => {
    window.EventSource = class { constructor() { window.liveEvents = this; this.listeners = {} } addEventListener(k, fn) { this.listeners[k] = fn } close() {} }
    window.liveSync = s => window.liveEvents.listeners.sync({ data: JSON.stringify(s) })
  })
  await page.reload()
  const feed = page.locator('.observation-feed')
  await feed.waitFor(); await page.waitForTimeout(500)
  assert.equal(await page.locator('.virtual-message-row .tool-observation.is-main').count(), 0, 'the live preview is not inside a row')

  // Sample the transcript height every frame through a tool phase: long output, short output, more steps.
  await page.evaluate(() => { const sc = document.querySelector('.transcript'); window.__h = []; const tick = () => { window.__h.push(sc.scrollHeight); window.__raf = requestAnimationFrame(tick) }; tick() })
  await sync(tool([read(3, false), run(4, true)])); await page.waitForTimeout(500)
  await sync(tool([read(3, false), run(4, false)])); await page.waitForTimeout(500)
  // The short command's output does not leave blank space: the read above it is still in the feed.
  assert.equal(await page.locator('.observation-feed-item').count(), 2)
  assert.match(await page.locator('.observation-feed-item.is-stale').innerText(), /line 14/, 'earlier output fills the space')
  assert.match(await page.locator('.observation-feed-item:not(.is-stale)').innerText(), /median 4 ms/)
  await sync(tool([read(3, false), run(4, false), read(5, true)])); await page.waitForTimeout(400)
  await sync(tool([read(3, false), run(4, false), read(5, false, 2)])); await page.waitForTimeout(400)
  await sync(tool([read(3, false), run(4, false), read(5, false, 2), run(6, false)])); await page.waitForTimeout(500)
  assert.equal(await page.locator('.observation-feed-item').count(), 3, 'the feed keeps at most three outputs')
  const samples = await page.evaluate(() => { cancelAnimationFrame(window.__raf); return window.__h })
  const shrinks = samples.slice(1).filter((h, i) => h < samples[i] - 1).length
  assert.equal(shrinks, 0, 'the transcript never shrinks while the tool phase runs')

  // Running steps carry the live highlight; completed ones do not.
  await sync(tool([read(3, false), run(4, false), read(5, false, 2), run(6, false), read(7, true)])); await page.waitForTimeout(400)
  const anim = id => page.locator(`.virtual-message-row[data-line-id="${id}"] .activity-purpose`).evaluate(el => getComputedStyle(el).animationName)
  assert.match(await anim(7), /fold-shimmer/)
  assert.doesNotMatch(await anim(6), /fold-shimmer/)

  // The reply ends the phase: the preview collapses once and the feed starts over next time.
  await sync(observabilitySnapshot({ busy: true, status: { phase: 'responding' }, lines: [...base, read(3, false), run(4, false), read(5, false, 2), run(6, false), read(7, false), { id: 8, kind: 'assistant', text: 'Done', live: true }] }))
  await feed.waitFor({ state: 'detached' })

  // Brief mode: the step label rolls, and no stale label stays behind (live highlight is an infinite
  // animation; transitions must not wait for it).
  await page.evaluate(() => localStorage.setItem('neoctl-web.transcript-mode.v1', 'brief'))
  snapshot = tool([{ id: 20, kind: 'user', text: 'again' }, run(21, true)])
  await page.reload(); await page.locator('.process-fold-entry.is-running').waitFor(); await page.waitForTimeout(400)
  await sync(tool([{ id: 20, kind: 'user', text: 'again' }, run(21, false), read(22, true)])); await page.waitForTimeout(1500)
  assert.equal(await page.locator('.is-running .process-fold-ticker .process-fold-purpose').count(), 1, 'one label after a switch')
  assert.equal(await page.locator('.is-running .process-fold-ticker').innerText(), 'read 22')
  await sync(observabilitySnapshot({ busy: true, status: { phase: 'responding' }, lines: [...base, { id: 20, kind: 'user', text: 'again' }, run(21, false), read(22, false), { id: 23, kind: 'assistant', text: 'ok', live: true }] }))
  await page.waitForTimeout(700)
  assert.equal(await page.locator('.process-fold-ticker .process-fold-purpose').count(), 0, 'the label leaves when the reply starts')

  assert.deepEqual(fixture.errors, [])
  console.log('PASS live preview: after the rows, never shrinks mid-phase, earlier output fills the slot, live highlight, clean ticker')
} finally { await fixture.close() }
