import test from 'node:test'
import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

const lines = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, kind: i % 2 ? 'assistant' : 'user', text: `第 ${i + 1} 条消息：用于让记录区可以滚动，检查底部跟随。` }))
const snapshot = (busy = false) => observabilitySnapshot({
  lines, busy,
  modelSettings: { model: 'gpt-6-astra', reasoning: { effort: 'high' } },
  status: { phase: busy ? 'calling_model' : 'ready', usage: { inputTokens: 192000, outputTokens: 881 }, metrics: { model: 'gpt-6-astra', contextWindowTokens: 512000, contextUsageRatio: 0.375, estimatedInputTokens: 192000 } },
})
const actions = ['.workspace-scope-trigger', '.fast-mode-button', '.compact-button', '.upload-button']
const visible = (page, selector) => page.locator(`form.composer ${selector}`).isVisible()
const textareaHeight = page => page.locator('form.composer textarea').evaluate(el => el.getBoundingClientRect().height)
const atBottom = page => page.locator('.transcript').evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight <= 2)

test('idle composer folds to its status line; use brings the actions back without losing the transcript bottom', async () => {
  const ui = await createObservabilityBrowser(snapshot(), null, { viewport: { width: 1250, height: 760 } })
  const { page } = ui
  try {
    const form = page.locator('form.composer')
    await form.waitFor()
    await page.mouse.move(4, 4)
    await page.waitForFunction(() => document.querySelector('form.composer')?.classList.contains('is-idle'))
    await page.waitForTimeout(350)
    // Status stays: model, context ring, input and output, compact numbers without words.
    assert.equal(await page.locator('.composer-usage .model-chip').innerText(), 'gpt-6-astra')
    const ring = page.locator('form.composer .context-ring')
    assert.equal(await ring.isVisible(), true)
    assert.equal(await ring.getAttribute('data-context-share'), '37.5%')
    assert.equal(await ring.getAttribute('data-tooltip'), '上下文 37.5%\n192,000 / 512,000 Token')
    assert.match(await ring.locator('.context-ring-fill').getAttribute('stroke-dasharray'), /^37\.5\d* 100$/)
    assert.equal(await page.locator('form.composer .token-input').innerText(), '192k')
    assert.equal(await page.locator('form.composer .token-output').innerText(), '881')
    assert.equal(await page.locator('form.composer .token-input').getAttribute('data-tooltip'), '输入 192,000 Token')
    assert.equal(await page.locator('form.composer .token-output').getAttribute('data-tooltip'), '输出 881 Token')
    assert.equal(await page.locator('#composer-session-metrics').evaluate(el => /上下文|输入|输出|·/.test(el.innerText)), false, 'structure, not words or separators')
    // Actions step aside; the field keeps one line.
    for (const selector of [...actions, '.composer-action']) assert.equal(await visible(page, selector), false, `${selector} hidden while idle`)
    const idleHeight = await textareaHeight(page)
    assert.ok(idleHeight <= 36, `one line while idle (${idleHeight})`)
    assert.equal(await atBottom(page), true)

    // Pointing at the context ring shows its figures in the app tooltip; the composer does not unfold.
    await ring.hover()
    const tip = page.locator('neo-tooltip-layer .tip')
    await tip.waitFor({ state: 'visible' })
    assert.equal(await tip.innerText(), '上下文 37.5%\n192,000 / 512,000 Token')
    assert.equal(await textareaHeight(page), idleHeight, 'hover never moves the composer')
    for (const selector of actions) assert.equal(await visible(page, selector), true, `${selector} reachable on hover`)
    await ring.click()
    const dialog = page.getByRole('dialog', { name: '上下文窗口', exact: true })
    await dialog.waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })

    // Writing unfolds it; the followed transcript stays on its last line.
    await page.mouse.move(4, 4)
    await page.locator('form.composer textarea').focus()
    await page.waitForFunction(() => !document.querySelector('form.composer').classList.contains('is-idle'))
    await page.waitForTimeout(400)
    assert.ok(await textareaHeight(page) >= 60)
    for (const selector of [...actions, '.composer-action']) assert.equal(await visible(page, selector), true, `${selector} back in use`)
    assert.equal(await atBottom(page), true, 'transcript stays at the bottom after unfolding')
    await page.keyboard.type('草稿')
    await page.evaluate(() => document.activeElement.blur())
    await page.waitForTimeout(100)
    assert.equal(await form.evaluate(el => el.classList.contains('is-idle')), false, 'a draft keeps it open')
    await page.locator('form.composer textarea').fill('')
    await page.evaluate(() => document.activeElement.blur())
    await page.waitForFunction(() => document.querySelector('form.composer').classList.contains('is-idle'))
    await page.waitForTimeout(400)
    assert.equal(await atBottom(page), true, 'transcript stays at the bottom after folding')

    // Keyboard focus anywhere inside counts as use.
    await page.locator('.model-trigger').focus()
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => document.activeElement.classList.contains('context-ring')), true)
    await page.waitForFunction(() => !document.querySelector('form.composer').classList.contains('is-idle'))

    // A press on the folded surface starts writing.
    await page.evaluate(() => document.activeElement.blur())
    await page.waitForFunction(() => document.querySelector('form.composer').classList.contains('is-idle'))
    const box = await page.locator('form.composer .composer-footer').boundingBox()
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height / 2)
    await page.waitForFunction(() => document.activeElement === document.querySelector('form.composer textarea'))
    assert.deepEqual(ui.errors, [])
  } finally { await ui.close() }
})

test('a running session keeps its run control reachable while the composer is idle', async () => {
  const ui = await createObservabilityBrowser(snapshot(true), null, { viewport: { width: 1250, height: 760 } })
  const { page } = ui
  try {
    await page.locator('form.composer').waitFor()
    await page.mouse.move(4, 4)
    await page.waitForFunction(() => document.querySelector('form.composer')?.classList.contains('is-idle'))
    await page.waitForTimeout(350)
    const control = page.locator('form.composer .composer-action')
    assert.equal(await control.isVisible(), true)
    assert.match(await control.getAttribute('class'), /\bstop\b/)
    assert.ok((await control.boundingBox()).width >= 30)
    for (const selector of actions) assert.equal(await visible(page, selector), false)
    assert.equal(await page.locator('form.composer .context-ring').isVisible(), true)
  } finally { await ui.close() }
})

test('narrow split panel and phone keep status and actions inside the composer', async () => {
  for (const width of [390, 300]) {
    const ui = await createObservabilityBrowser(snapshot(), null, { viewport: { width, height: 760 } })
    const { page } = ui
    try {
      await page.locator('form.composer').waitFor()
      await page.locator('form.composer textarea').focus()
      await page.waitForTimeout(400)
      const layout = await page.locator('form.composer').evaluate(form => {
        const r = form.getBoundingClientRect()
        return [...form.querySelectorAll('.composer-usage > *, .composer-actions > button')].filter(el => el.getClientRects().length)
          .map(el => { const b = el.getBoundingClientRect(); return b.left >= r.left - 1 && b.right <= r.right + 1 && b.width > 0 })
      })
      assert.ok(layout.length >= 7 && layout.every(Boolean), `${width}px: everything inside`)
    } finally { await ui.close() }
  }
})
