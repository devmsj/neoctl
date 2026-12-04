import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'
import { emptyAppearance } from '../shared/appearance.mjs'
import { openGlobalSettings } from './settings-navigation.mjs'
import { colorValue } from './color-picker.mjs'

// PICKER_SHOTS=<dir> keeps screenshots of the open colour picker for visual review.
const shots = process.env.PICKER_SHOTS
if (shots) mkdirSync(shots, { recursive: true })
const settle = el => el.evaluate(node => Promise.all(node.getAnimations().map(a => a.finished.catch(() => {}))))

for (const theme of ['light', 'dark']) {
  test(`appearance colours use the app's colour picker, not the OS dialog (${theme})`, async () => {
    const config = emptyAppearance(); config.mode = theme
    const ui = await createObservabilityBrowser(observabilitySnapshot(), async route => {
      if (new URL(route.request().url()).pathname !== '/api/appearance') return false
      await route.fulfill({ json: { config, revision: '1' } }); return true
    }, { viewport: { width: 1280, height: 860 }, page: { colorScheme: theme } })
    try {
      const p = ui.page
      await p.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme)
      await openGlobalSettings(p)
      await p.locator('[data-settings-page="appearance"]').click()
      await p.getByRole('button', { name: '设计外观', exact: true }).click()
      const editor = p.locator('.appearance-editor')
      await editor.getByRole('button', { name: '颜色', exact: true }).click()
      assert.equal(await p.locator('input[type=color]').count(), 0)
      const trigger = p.locator('#appearance-accent')
      const start = await colorValue(p, '#appearance-accent')
      assert.match(start, /^#[0-9a-f]{6}$/)
      // The label still opens it; the popover lives in <body> and starts on the saturation/brightness square.
      await editor.locator('label[for="appearance-accent"]').click()
      const picker = p.getByRole('dialog', { name: '重点色' })
      await picker.waitFor()
      assert.equal(await picker.evaluate(el => el.parentElement === document.body), true)
      const area = picker.getByRole('slider', { name: '饱和度与亮度' })
      assert.equal(await area.evaluate(el => el === document.activeElement), true)
      const box = await picker.boundingBox(), view = p.viewportSize()
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height)
      // Keyboard: brightness down, then hue; each step previews live.
      await p.keyboard.press('Shift+ArrowDown')
      const darker = await colorValue(p, '#appearance-accent')
      assert.notEqual(darker, start)
      await p.waitForFunction(value => document.documentElement.style.getPropertyValue('--appearance-accent') === value, darker)
      const hue = picker.getByRole('slider', { name: '色相' })
      const hueBefore = Number(await hue.getAttribute('aria-valuenow'))
      await hue.focus(); await p.keyboard.press('Shift+ArrowRight')
      assert.equal(Number(await hue.getAttribute('aria-valuenow')), Math.min(359, hueBefore + 10))
      // Drag across the square: top right is the pure hue at full saturation and brightness.
      const a = await area.boundingBox()
      await p.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await p.mouse.down()
      await p.mouse.move(a.x + a.width + 20, a.y - 20, { steps: 4 }); await p.mouse.up()
      assert.equal(await area.getAttribute('aria-valuetext'), '饱和度 100%，亮度 100%')
      // Hex field applies a typed value; invalid text reverts on Enter.
      const hex = picker.getByRole('textbox', { name: '十六进制颜色' })
      await hex.fill('#3d7f8c')
      assert.equal(await colorValue(p, '#appearance-accent'), '#3d7f8c')
      await hex.fill('zz'); await hex.press('Enter')
      assert.equal(await hex.inputValue(), '#3d7f8c')
      await hex.fill('#3d7f8c')
      await settle(picker)
      if (shots) await p.screenshot({ path: join(shots, `color-picker-${theme}.png`) })
      // Presets apply at once.
      const presets = picker.getByRole('group', { name: '预设颜色' }).getByRole('button')
      assert.ok(await presets.count() >= 6)
      const presetColor = await presets.nth(2).getAttribute('aria-label')
      await presets.nth(2).click()
      assert.equal(await colorValue(p, '#appearance-accent'), presetColor)
      assert.equal(await presets.nth(2).getAttribute('aria-pressed'), 'true')
      // Escape closes it and returns focus; the settings dialog stays open.
      await p.keyboard.press('Escape')
      await picker.waitFor({ state: 'detached' })
      assert.equal(await trigger.evaluate(el => el === document.activeElement), true)
      assert.equal(await p.locator('.page-modal').count(), 1)
      // Region colours: a custom disclosure, seven pickers; clicking outside closes an open picker.
      await editor.locator('.appearance-advanced > summary').click()
      assert.equal(await editor.locator('.appearance-advanced .neo-color-trigger').count(), 7)
      await p.locator('#appearance-color-text').click()
      await p.getByRole('dialog', { name: '正文' }).waitFor()
      await editor.locator('.appearance-tabs').click({ position: { x: 2, y: 2 } })
      await p.getByRole('dialog', { name: '正文' }).waitFor({ state: 'detached' })
      assert.deepEqual(ui.errors, [])
    } finally { await ui.close() }
  })
}
