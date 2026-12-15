import test from 'node:test'
import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

// A hover hint sits over what the pointer is on: centred on the hovered element's visible box
// (its text and icons when it paints no box of its own), moved only to stay inside the viewport.
const tool = (id, name, purpose) => ({ id, kind: 'tool', toolName: name, toolUseId: `c${id}`, live: false, titleStatus: 'success', text: '', activity: { phase: 'completed', input: { description: purpose } }, observation: { content: 'ok' } })
const lines = [
  { id: 1, kind: 'user', text: '补一个测试' }, { id: 2, kind: 'thinking', text: '思考' },
  tool(3, 'file_edit', '新增延迟落盘测试'), tool(4, 'terminal_run', '类型检查并运行新测试'), tool(5, 'terminal_control', '等待结果'),
  { id: 6, kind: 'assistant', text: '已完成。\n\n' + '说明文字 '.repeat(30) },
]

// Measured independently of the tooltip module: text runs and whole icons inside the element.
const geometry = selector => {
  const el = document.querySelector(selector), tip = document.querySelector('neo-tooltip-layer').shadowRoot.querySelector('.tip')
  const box = el.getBoundingClientRect(), rects = []
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  for (let node; (node = walker.nextNode());) {
    if (node.parentNode.closest?.('svg')) continue
    if (node.nodeType === 3) { if (/\S/.test(node.data)) { const range = document.createRange(); range.selectNodeContents(node); rects.push(...range.getClientRects()) } }
    else if (node.localName === 'svg') rects.push(node.getBoundingClientRect())
  }
  const visible = rects.filter(r => r.width >= 2 && r.height >= 2)
  const left = Math.max(box.left, Math.min(...visible.map(r => r.left))), right = Math.min(box.right, Math.max(...visible.map(r => r.right)))
  const t = tip.getBoundingClientRect()
  return { box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom }, content: { left, right, center: (left + right) / 2 }, tip: { left: t.left, right: t.right, top: t.top, bottom: t.bottom, center: (t.left + t.right) / 2 }, text: tip.textContent, vw: innerWidth }
}

async function hoverHint(page, selector) {
  const tip = page.getByRole('tooltip')
  await page.mouse.move(1, 1); await tip.waitFor({ state: 'hidden' })
  const g = await page.evaluate(geometry, selector)
  // Hover the first icon, as a reader would, not the element's geometric middle.
  await page.mouse.move(g.content.left + 6, (g.box.top + g.box.bottom) / 2, { steps: 3 })
  await tip.waitFor({ state: 'visible' })
  return page.evaluate(geometry, selector)
}

function assertAnchored(g, label, { centre = 'content' } = {}) {
  const anchor = centre === 'content' ? g.content.center : (g.box.left + g.box.right) / 2
  const clampedLeft = g.tip.left <= 8.5, clampedRight = g.tip.right >= g.vw - 8.5
  assert.ok(g.tip.left >= 7.5 && g.tip.right <= g.vw - 7.5, `${label}: inside the viewport ${JSON.stringify(g)}`)
  if (clampedLeft) assert.ok(anchor < g.tip.center, `${label}: clamped only toward the anchor`)
  else if (clampedRight) assert.ok(anchor > g.tip.center, `${label}: clamped only toward the anchor`)
  else assert.ok(Math.abs(g.tip.center - anchor) <= 3, `${label}: tip centre ${g.tip.center.toFixed(1)} vs anchor ${anchor.toFixed(1)}`)
  // Next to the element, never over it: the hovered target stays uncovered.
  const gap = g.tip.bottom <= g.box.top + 1 ? g.box.top - g.tip.bottom : g.tip.top - g.box.bottom
  assert.ok(gap >= -1 && gap <= 12, `${label}: tip sits next to its element (gap ${gap.toFixed(1)})`)
}

test('hover hints are centred on the hovered element, not on its full-width layout box', async () => {
  const f = await createObservabilityBrowser(observabilitySnapshot({ lines }), null, { viewport: { width: 1280, height: 800 } })
  const page = f.page
  try {
    await page.locator('.composer').waitFor()
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
      // Detail mode: a tool activity row (deep icon inset).
      const row = await hoverHint(page, '.tool-activity-row[data-tooltip]')
      assert.equal(row.text, '新增延迟落盘测试')
      assertAnchored(row, `${theme} tool activity row`)

      // Brief mode: the activity summary row spans the transcript column; its content does not.
      await page.locator('.transcript-mode-button:visible').first().click()
      await page.locator('.process-fold-row').waitFor()
      const fold = await hoverHint(page, '.process-fold-row')
      assert.match(fold.text, /新增延迟落盘测试；类型检查并运行新测试；等待结果/)
      assert.ok(fold.box.right - fold.box.left > 3 * (fold.content.right - fold.content.left), 'the summary row is much wider than what it shows')
      assertAnchored(fold, `${theme} activity summary row`)
      assert.ok(fold.tip.left < fold.content.right, `${theme} activity summary row: the hint overlaps its content horizontally`)

      // A composer chip that is its own visible box.
      assertAnchored(await hoverHint(page, '.composer .model-chip'), `${theme} model chip`, { centre: 'box' })

      // Narrow: the hint is kept inside the viewport and moves only as far as needed.
      await page.setViewportSize({ width: 390, height: 760 }); await page.waitForTimeout(300)
      assertAnchored(await hoverHint(page, '.process-fold-row'), `${theme} narrow activity summary row`)
      assertAnchored(await hoverHint(page, '.mobile-session-title'), `${theme} narrow session title`)
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.locator('.transcript-mode-button:visible').first().click()
      await page.locator('.process-fold-row').waitFor({ state: 'detached' })
    }
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})
