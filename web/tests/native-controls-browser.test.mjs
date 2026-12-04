import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'
import { openGlobalSettings } from './settings-navigation.mjs'
import { emptyAppearance } from '../shared/appearance.mjs'
import { handleModelSettingsRequest } from '../../engine/dist/web/model-settings-api.js'
import { ModelSettingsStore } from '../../engine/dist/model/settings-store.js'

// PICKER_SHOTS=<dir> keeps screenshots of number fields and sliders for visual review.
const shots = process.env.PICKER_SHOTS
if (shots) mkdirSync(shots, { recursive: true })
const shot = (page, name) => shots ? page.screenshot({ path: path.join(shots, `${name}.png`) }) : undefined

// Nothing the browser draws itself: no native pickers, selects, spinners, OS checkboxes or title tooltips.
async function assertNoNativeControls(p, where) {
  const found = await p.evaluate(() => ({
    pickers: document.querySelectorAll('input:is([type=date],[type=time],[type=datetime-local],[type=month],[type=week],[type=color])').length,
    selects: document.querySelectorAll('select, datalist, progress, meter').length,
    titles: [...document.querySelectorAll('[title]')].filter(el => el.tagName !== 'IFRAME').map(el => el.outerHTML.slice(0, 80)),
    numbers: [...document.querySelectorAll('input[type=number]')].map(el => getComputedStyle(el).appearance).filter(v => v !== 'textfield'),
    checkboxes: [...document.querySelectorAll('input[type=checkbox]')].map(el => getComputedStyle(el).appearance).filter(v => v !== 'none'),
    ranges: [...document.querySelectorAll('.appearance-editor input[type=range]')].map(el => getComputedStyle(el).appearance).filter(v => v !== 'none'),
    markers: [...document.querySelectorAll('summary')].filter(el => el.getClientRects().length && getComputedStyle(el).display === 'list-item' && getComputedStyle(el).listStyleType !== 'none').map(el => el.textContent.trim().slice(0, 30)),
  }))
  assert.deepEqual(found, { pickers: 0, selects: 0, titles: [], numbers: [], checkboxes: [], ranges: [], markers: [] }, where)
}

for (const theme of ['light', 'dark']) {
  test(`settings use app-drawn number fields, checkboxes, disclosures and sliders (${theme})`, async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'neo-native-ui-'))
    const previous = process.env.NEO_MODEL_CONFIG_DIR
    process.env.NEO_MODEL_CONFIG_DIR = home
    let ui
    try {
      new ModelSettingsStore().initialize({})
      const appearance = emptyAppearance(); appearance.mode = theme
      ui = await createObservabilityBrowser(observabilitySnapshot(), async route => {
        const url = new URL(route.request().url())
        if (url.pathname.startsWith('/api/model-settings')) { await route.continue(); return true }
        if (url.pathname === '/api/appearance') { await route.fulfill({ json: { config: appearance, revision: '0' } }); return true }
      }, { apiHandler: (req, res, url) => handleModelSettingsRequest(req, res, url), viewport: { width: 1280, height: 900 }, page: { colorScheme: theme } })
      const p = ui.page
      await p.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme)
      await openGlobalSettings(p)
      await p.locator('[data-settings-page="model"]').click()
      const search = p.getByRole('region', { name: '搜索配置', exact: true })
      await search.waitFor()
      // Number fields keep numeric validation without spinner arrows.
      const tokens = p.getByRole('spinbutton', { name: '最大输出 Token', exact: true })
      assert.equal(await tokens.evaluate(el => [el.type, el.inputMode, getComputedStyle(el).appearance].join()), 'number,numeric,textfield')
      await tokens.fill('2048'); assert.equal(await tokens.inputValue(), '2048')
      // Checkboxes are drawn by the app and fill with the accent when checked.
      const exa = search.getByRole('checkbox', { name: '启用 Exa 备用', exact: true })
      await exa.check()
      const accent = await p.evaluate(() => getComputedStyle(document.querySelector('.panel-page') || document.body).getPropertyValue('--chrome-accent').trim())
      assert.ok(accent)
      assert.notEqual(await exa.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
      await assertNoNativeControls(p, 'model settings')
      await shot(p, `number-fields-${theme}`)
      // The search parameter dialog: number fields and a disclosure with the app's chevron.
      await search.getByRole('button', { name: '搜索参数', exact: true }).click()
      const details = p.locator('.config-modal details').first()
      await details.locator('summary').click()
      assert.equal(await details.evaluate(el => el.open), true)
      assert.equal(await details.locator('summary').evaluate(el => getComputedStyle(el, '::before').transform !== 'none'), true)
      await p.getByRole('spinbutton', { name: '搜索最大输出 Token', exact: true }).focus()
      await assertNoNativeControls(p, 'search parameters')
      await p.waitForTimeout(250)
      await shot(p, `number-dialog-${theme}`)
      await p.getByRole('button', { name: '取消', exact: true }).click()
      // Appearance sliders draw their own track and thumb.
      await openGlobalSettings(p)
      await p.locator('[data-settings-page="appearance"]').click()
      await p.getByRole('button', { name: '设计外观', exact: true }).click()
      const editor = p.locator('.appearance-editor')
      await editor.getByRole('button', { name: '字体', exact: true }).click()
      const size = editor.locator('#appearance-textSize')
      assert.match(await size.getAttribute('style'), /--fill: calc/)
      await size.focus(); await p.keyboard.press('ArrowRight')
      await editor.getByRole('button', { name: '颜色', exact: true }).click()
      await editor.locator('.appearance-advanced > summary').click()
      await editor.getByRole('button', { name: '字体', exact: true }).click()
      await assertNoNativeControls(p, 'appearance editor')
      await p.waitForTimeout(250)
      await shot(p, `sliders-${theme}`)
      assert.deepEqual(ui.errors, [])
    } finally {
      await ui?.close()
      if (previous === undefined) delete process.env.NEO_MODEL_CONFIG_DIR; else process.env.NEO_MODEL_CONFIG_DIR = previous
      await rm(home, { recursive: true, force: true })
    }
  })
}
