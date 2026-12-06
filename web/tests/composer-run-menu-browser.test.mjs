import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'
import { emptyAppearance } from '../shared/appearance.mjs'

const worker = { kind: 'agent', type: 'agent', taskId: 'worker', agentId: 'worker', status: 'running', description: '后台任务', progress: {}, createdAt: new Date().toISOString() }
const running = observabilitySnapshot({ busy: true, status: { phase: 'calling_model' }, runControl: { state: 'running', canPause: true, canResume: false }, backgroundTasks: [worker], backgroundTaskCount: 1 })
const paths = ['/api/run/pause', '/api/interrupt', '/api/run/stop-all']
async function fixture(options) {
  const config = emptyAppearance(), posts = []
  config.mode = 'light'
  const f = await createObservabilityBrowser(running, async route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/appearance') { await route.fulfill({ json: { config, revision: '1' } }); return true }
    if (route.request().method() === 'POST' && paths.includes(path)) {
      posts.push(path); await route.fulfill({ json: { ok: true } }); return true
    }
  }, options)
  const page = f.page
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      constructor() { super(); window.runEvents = this; queueMicrotask(() => this.dispatchEvent(new Event('open'))) }
      close() {}
    }
  })
  await page.reload()
  const button = page.locator('.composer-action'), menu = page.getByRole('menu', { name: '运行控制' })
  await button.locator('[data-action=pause]').waitFor()
  const sync = snapshot => page.evaluate(s => window.runEvents.dispatchEvent(new MessageEvent('sync', { data: JSON.stringify(s) })), snapshot)
  return { ...f, button, menu, rows: menu.getByRole('menuitem'), posts, sync, config }
}

test('running composer: hover intent, safe diagonal, dismissal, keyboard and scoped halt choices', async t => {
  const f = await fixture(); t.after(f.close)
  const { page, button, menu, rows, posts, sync } = f
  assert.equal(await button.getAttribute('aria-haspopup'), 'menu')
  await button.hover()
  assert.equal(await menu.count(), 0, 'passing over the button must not immediately open it')
  await page.mouse.move(1, 1); await page.waitForTimeout(160)
  assert.equal(await menu.count(), 0)
  await button.hover(); await menu.waitFor()
  assert.deepEqual(await rows.allTextContents().then(values => values.map(v => v.trim())), ['暂停可继续', '停止子代理继续', '全部停止含子代理'])

  const b = await button.boundingBox(), m = await menu.boundingBox()
  const start = { x: b.x + b.width / 2, y: b.y + 1 }, end = { x: m.x + 12, y: m.y + m.height }
  await page.mouse.move(start.x, start.y)
  await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2)
  await page.waitForTimeout(380)
  assert.ok(await menu.isVisible(), 'resting inside the triangle outlasts the grace period')
  await page.mouse.move(end.x, end.y - 4); await page.waitForTimeout(300)
  assert.ok(await menu.isVisible())
  await page.mouse.move(1, 1); assert.ok(await menu.isVisible(), 'leaving has a grace period')
  await menu.waitFor({ state: 'detached', timeout: 1000 })

  await button.hover(); await menu.waitFor(); await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' }); await page.waitForTimeout(200)
  assert.equal(await menu.count(), 0); assert.ok(await button.evaluate(b => b === document.activeElement))
  await page.mouse.move(1, 1); await button.hover(); await menu.waitFor(); await page.mouse.click(1, 1)
  assert.equal(await menu.count(), 0)

  for (let i = 0; i < paths.length; i++) {
    await button.focus(); await button.press(i % 2 ? 'ArrowUp' : 'ArrowDown'); await rows.first().waitFor()
    assert.ok(await rows.first().evaluate(b => b === document.activeElement))
    if (i === 1) await page.keyboard.press('ArrowDown')
    if (i === 2) await page.keyboard.press('ArrowUp')
    const request = page.waitForRequest(r => new URL(r.url()).pathname === paths[i] && r.method() === 'POST')
    await page.keyboard.press(i % 2 ? 'Space' : 'Enter'); await request
    await menu.waitFor({ state: 'detached' }); await button.locator('[data-action=pause]').waitFor()
  }
  assert.deepEqual(posts, paths)
  await button.press('ArrowUp')
  await sync({ ...running, backgroundTasks: [], agentTaskHistory: [{ ...worker, status: 'completed' }] })
  await rows.nth(2).waitFor({ state: 'detached' }); assert.equal(await rows.count(), 2)
  await sync(observabilitySnapshot()); await menu.waitFor({ state: 'detached' })
  assert.equal(await button.getAttribute('aria-haspopup'), null)

  const shots = process.env.STOP_MENU_SHOTS
  if (shots) {
    await mkdir(shots, { recursive: true })
    for (const mode of ['light', 'dark']) {
      f.config.mode = mode; await page.reload(); await button.locator('[data-action=pause]').waitFor()
      await page.waitForFunction(mode => document.documentElement.dataset.theme === mode, mode)
      await button.hover(); await menu.waitFor(); await page.waitForTimeout(180)
      const box = await menu.boundingBox(), trigger = await button.boundingBox()
      await page.screenshot({ path: join(shots, `run-menu-${mode}.png`), clip: { x: box.x - 150, y: box.y - 70, width: box.width + 200, height: trigger.y + trigger.height - box.y + 80 } })
    }
  }
  assert.deepEqual(f.errors, [])
})

test('touch: long press opens without pausing; a tap still pauses', async t => {
  const f = await fixture({ page: { hasTouch: true, isMobile: true } }); t.after(f.close)
  const { page, button, menu, posts } = f, cdp = await page.context().newCDPSession(page)
  const b = await button.boundingBox(), pos = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pos] })
  await menu.waitFor({ timeout: 1500 }); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  assert.ok(await menu.isVisible()); assert.deepEqual(posts, [])
  await page.touchscreen.tap(2, 2); await menu.waitFor({ state: 'detached' })
  const request = page.waitForRequest(r => new URL(r.url()).pathname === paths[0]); await button.tap(); await request
  assert.deepEqual(posts, [paths[0]])
})
