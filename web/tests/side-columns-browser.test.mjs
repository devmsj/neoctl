import test from 'node:test'
import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

const lines = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, kind: i % 2 ? 'assistant' : 'user', text: `Message ${i + 1} `.repeat(12) }))
const open = viewport => createObservabilityBrowser(observabilitySnapshot({ lines }), async route => {
  if (new URL(route.request().url()).pathname !== '/api/client-info') return false
  await route.fulfill({ json: { protocolVersion: 1, coreVersion: '9.9.9' } })
  return true
}, { viewport })
const versionShown = page => page.locator('body > .core-version').evaluateAll(els => els.filter(el => getComputedStyle(el).display !== 'none').length)

const widths = page => page.evaluate(() => {
  const rect = selector => document.querySelector(selector)?.getBoundingClientRect()
  const panel = rect('.chat-grid > .right-panel'), rail = rect('.chat-grid > .column-rail-information')
  return {
    navigation: Math.round(rect('.shell > .sidebar').width),
    information: Math.round(panel?.width || rail?.width || 0),
    chat: Math.round(rect('.chat-grid > .split-workspace').width),
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
  }
})
async function drag(page, locator, dx, { release = true } = {}) {
  const box = await locator.boundingBox()
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y, { steps: 4 })
  await page.mouse.move(x + dx, y, { steps: 4 })
  if (release) await page.mouse.up()
}
const settle = page => page.waitForTimeout(260)
const near = (actual, expected, message, slack = 2) => assert.ok(Math.abs(actual - expected) <= slack, `${message}: ${actual} vs ${expected}`)

test('the session list resizes, folds into a rail, opens again and remembers its width', async () => {
  const f = await open({ width: 1440, height: 900 })
  try {
    const { page } = f
    const handle = page.locator('.column-resize-navigation')
    await handle.waitFor()
    const start = await widths(page)
    near(start.navigation, 280, 'default list width at 1440')
    await drag(page, handle, 80)
    near((await widths(page)).navigation, start.navigation + 80, 'dragging the edge widens the list')
    await drag(page, handle, -50)
    const narrowed = (await widths(page)).navigation
    near(narrowed, start.navigation + 30, 'and narrows it')
    assert.equal(await handle.getAttribute('aria-valuenow'), String(narrowed))

    // Escape during a drag puts the width back.
    await drag(page, handle, 60, { release: false })
    near((await widths(page)).navigation, narrowed + 60, 'live while dragging')
    await page.keyboard.press('Escape')
    await page.mouse.up()
    near((await widths(page)).navigation, narrowed, 'Escape cancels the drag')

    // Far enough the list folds into a rail a few millimetres wide.
    await drag(page, handle, -(narrowed - 60))
    await settle(page)
    assert.equal((await widths(page)).navigation, 12, 'folded to the rail')
    const rail = page.locator('.sidebar > .column-rail')
    assert.equal(await rail.isVisible(), true)
    assert.equal(await page.locator('.shell > .sidebar > :not(.column-rail)').evaluateAll(els => els.length && els.filter(el => el.offsetParent).length), 0, 'list content steps aside')
    assert.equal(await page.evaluate(() => 'navigationCollapsed' in document.documentElement.dataset), true, 'desktop shell is told')
    assert.equal((await widths(page)).overflow, false)

    // The rail opens it again at the width it had.
    await rail.click()
    await settle(page)
    near((await widths(page)).navigation, narrowed, 'rail click opens to the previous width')
    assert.equal(await page.evaluate(() => 'navigationCollapsed' in document.documentElement.dataset), false)

    // Persisted across a reload, folded state included.
    await page.reload()
    await handle.waitFor()
    near((await widths(page)).navigation, narrowed, 'width survives a reload')
    await drag(page, handle, -(narrowed - 40))
    await page.reload()
    await rail.waitFor()
    assert.equal((await widths(page)).navigation, 12, 'fold survives a reload')
    // Dragging out of the rail opens it too, without the click that follows the drag folding anything.
    await drag(page, rail, 230)
    await settle(page)
    near((await widths(page)).navigation, 12 + 230, 'dragged out of the rail', 4)

    // Double-click restores the appearance setting (the default here).
    await handle.dblclick()
    await settle(page)
    near((await widths(page)).navigation, start.navigation, 'double-click resets')
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('neoctl-web.columns.v1')).navigation.width), null)
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('keyboard: arrows resize, Enter folds and opens with focus kept, Home resets', async () => {
  const f = await open({ width: 1440, height: 900 })
  try {
    const { page } = f
    const handle = page.locator('.column-resize-navigation')
    await handle.waitFor()
    const start = (await widths(page)).navigation
    await handle.focus()
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight')
    near((await widths(page)).navigation, start + 32, 'ArrowRight widens by steps')
    await page.keyboard.press('ArrowLeft')
    near((await widths(page)).navigation, start + 16, 'ArrowLeft narrows')
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowLeft')
    assert.equal((await widths(page)).navigation, 168, 'keys stop at the minimum, never fold')
    await page.keyboard.press('Enter')
    await settle(page)
    assert.equal((await widths(page)).navigation, 12, 'Enter folds')
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('column-rail')), true, 'focus moves to the rail')
    await page.keyboard.press('Enter')
    await settle(page)
    assert.equal((await widths(page)).navigation, 168, 'Enter on the rail opens')
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('column-resize-navigation')), true, 'focus back on the edge')
    await page.keyboard.press('Home')
    await settle(page)
    near((await widths(page)).navigation, start, 'Home resets')
    // The information column: its outward key is ArrowLeft.
    const info = page.locator('.column-resize-information')
    const before = (await widths(page)).information
    await info.focus(); await page.keyboard.press('ArrowLeft')
    near((await widths(page)).information, before + 16, 'ArrowLeft widens the information column')
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('the information column keeps the chat readable, folds to a rail and gives way to a narrowing window', async () => {
  const f = await open({ width: 1250, height: 860 })
  try {
    const { page } = f
    const handle = page.locator('.column-resize-information')
    await handle.waitFor()
    const start = await widths(page)
    await drag(page, handle, -60)
    near((await widths(page)).information, start.information + 60, 'dragging left widens the information column')
    // However far it is dragged, the chat keeps its minimum.
    await drag(page, page.locator('.column-resize-navigation'), 400)
    await drag(page, handle, -600)
    let sizes = await widths(page)
    assert.ok(sizes.chat >= 420 - 1, `chat keeps its minimum: ${JSON.stringify(sizes)}`)
    assert.ok(sizes.navigation > start.navigation && sizes.information > start.information, `both columns widened: ${JSON.stringify(sizes)}`)
    // A narrowing window: the dragged columns give way, nothing overflows.
    for (const width of [1065, 980, 900, 821]) {
      await page.setViewportSize({ width, height: 860 }); await page.waitForTimeout(80)
      sizes = await widths(page)
      assert.equal(sizes.overflow, false, `no overflow at ${width}`)
      if (width >= 168 + 176 + 420 + 48) assert.ok(sizes.chat >= 420 - 1, `chat readable at ${width}: ${JSON.stringify(sizes)}`)
      else assert.ok(sizes.chat >= 380, `chat priority at ${width}: ${JSON.stringify(sizes)}`)
    }
    await page.setViewportSize({ width: 1250, height: 860 }); await page.waitForTimeout(80)
    // Folding: the panel and the fixed version mark step aside for a rail.
    assert.equal(await versionShown(page), 1, 'version mark shows over the open column')
    await drag(page, handle, 400)
    await settle(page)
    sizes = await widths(page)
    assert.equal(sizes.information, 12, 'folded to the rail')
    assert.equal(await page.locator('.chat-grid > .right-panel').isVisible(), false)
    assert.equal(await versionShown(page), 0, 'version mark hidden over a folded column')
    const rail = page.locator('.chat-grid > .column-rail-information')
    const box = await rail.boundingBox()
    assert.ok(box.x + box.width <= 1250 - 9 && box.width <= 13, `rail sits at the right edge: ${JSON.stringify(box)}`)
    await rail.click()
    await settle(page)
    assert.ok((await widths(page)).information > 176, 'rail click opens the information column')
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('phones keep the drawer and the menu cards: no handles, no rails, saved folds ignored', async () => {
  const f = await open({ width: 1440, height: 900 })
  try {
    const { page } = f
    await page.evaluate(() => localStorage.setItem('neoctl-web.columns.v1', JSON.stringify({ navigation: { width: 380, collapsed: true }, information: { width: 380, collapsed: true } })))
    await page.reload()
    await page.locator('.sidebar > .column-rail').waitFor()
    for (const width of [820, 390]) {
      await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(120)
      assert.equal(await page.locator('.column-resize, .column-rail').count(), 0, `no column controls at ${width}`)
      const state = await page.evaluate(() => ({
        drawer: document.querySelector('.shell > .sidebar').getBoundingClientRect().right,
        folded: 'navigationCollapsed' in document.documentElement.dataset,
        style: document.querySelector('.shell').getAttribute('style') || '',
        overflow: document.documentElement.scrollWidth > innerWidth + 1,
      }))
      assert.ok(state.drawer <= 0, `the list waits off screen as a drawer at ${width}`)
      assert.equal(state.folded, false)
      assert.doesNotMatch(state.style, /--navigation-width|--information-width/)
      assert.equal(state.overflow, false)
    }
    await page.getByRole('button', { name: '会话列表', exact: true }).click()
    await page.waitForTimeout(400)
    assert.ok((await page.locator('.shell > .sidebar').boundingBox()).width > 300, 'the drawer opens at its full width')
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})
