import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'
// The live preview keeps its height during a tool phase; when the output is shorter than the slot, the space
// above it is a quiet dot field (with a light passing through) rather than blank.
const code = n => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n')
const read = (id, live, n = 14) => ({ id, kind: 'tool', toolName: 'file_read', toolUseId: `c${id}`, live, titleStatus: live ? undefined : 'success', text: '', activity: { phase: live ? 'running' : 'completed', input: { description: `read ${id}`, path: `f${id}.ts` } }, observation: live ? undefined : { content: code(n) } })
const run = (id, live, stdout = `median ${id} ms`) => ({ id, kind: 'tool', toolName: 'terminal_run', toolUseId: `c${id}`, live, titleStatus: live ? undefined : 'success', text: '', activity: { phase: live ? 'running' : 'completed', input: { description: `run ${id}`, cmd: 'node bench.mjs' } }, observation: live ? undefined : { stdout } })
// Polling a running command often returns nothing: such steps leave the feed, so earlier output no longer fills it.
const poll = (id, live) => ({ id, kind: 'tool', toolName: 'terminal_control', toolUseId: `c${id}`, live, titleStatus: live ? undefined : 'success', text: '', activity: { phase: live ? 'running' : 'completed', input: { description: `wait ${id}`, session_id: 't1', chars: '' } }, observation: live ? undefined : { content: '' } })
const base = [{ id: 1, kind: 'user', text: 'why is it slow' }, { id: 2, kind: 'assistant', text: 'Looking.' }]
const tool = lines => observabilitySnapshot({ busy: true, status: { phase: 'tool' }, lines: [...base, ...lines] })
let snapshot = tool([read(3, false)])
const fixture = await createObservabilityBrowser(() => snapshot, undefined, { viewport: { width: 1000, height: 640 } })
const { page } = fixture
const sync = async s => { snapshot = s; await page.evaluate(s => window.liveSync(s), s) }
const fill = () => page.locator('.observation-feed-fill').evaluate(el => ({ shown: el.classList.contains('is-shown'), height: Math.round(el.getBoundingClientRect().height), opacity: getComputedStyle(el).opacity, sweep: getComputedStyle(el.querySelector('.is-sweep')).animationName }))
try {
  await page.addInitScript(() => {
    window.EventSource = class { constructor() { window.liveEvents = this; this.listeners = {} } addEventListener(k, fn) { this.listeners[k] = fn } close() {} }
    window.liveSync = s => window.liveEvents.listeners.sync({ data: JSON.stringify(s) })
  })
  await page.reload()
  await page.locator('.observation-feed').waitFor(); await page.waitForTimeout(500)
  // Output taller than the slot: no fill.
  assert.equal((await fill()).shown, false)
  assert.equal((await fill()).height, 0)
  // Later steps with short output and nothing earlier worth keeping: the slot keeps its height and the dots fill it.
  const steps = [read(3, false, 40)]
  for (const id of [4, 5]) {
    await sync(tool([...steps, poll(id, true)])); await page.waitForTimeout(300)
    steps.push(poll(id, false)); await sync(tool(steps)); await page.waitForTimeout(300)
  }
  await sync(tool([...steps, run(6, true)])); await page.waitForTimeout(400)
  await sync(tool([...steps, run(6, false)])); await page.waitForTimeout(900)
  assert.equal(await page.locator('.observation-feed-item').count(), 1, 'only the short output is left')
  const slot = await page.locator('.observation-feed').evaluate(el => Math.round(el.getBoundingClientRect().height))
  const state = await fill()
  console.log(JSON.stringify({ slot, ...state }))
  if (process.env.FILL_SHOT) await page.locator('.observation-feed').screenshot({ path: process.env.FILL_SHOT })
  assert.equal(slot, 190, 'the slot keeps its height')
  assert.ok(state.height >= 100, 'the space above the short output is filled')
  assert.equal(state.shown, true); assert.equal(state.opacity, '1'); assert.match(state.sweep, /observation-dot-sweep/)
  // The reply ends the phase: the preview (and its fill) collapses once.
  await sync(observabilitySnapshot({ busy: true, status: { phase: 'responding' }, lines: [...base, ...steps, run(6, false), { id: 9, kind: 'assistant', text: 'Done', live: true }] }))
  await page.locator('.observation-feed').waitFor({ state: 'detached' })
  assert.deepEqual(fixture.errors, [])
  console.log('PASS observation fill: shown only for space above shorter output, animated')
} finally { await fixture.close() }
