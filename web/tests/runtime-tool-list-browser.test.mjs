import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

const GROUPS = { file: ['filesystem', '文件'], terminal: ['terminal', '终端'], web: ['web', '网络'], image: ['image', '图片'] }
test('runtime tools: grouped toggles, group switch, single toggles, reset, detail and themes', async () => {
  const names = ['file_edit', 'file_read', 'file_search', 'terminal_run', 'terminal_control', 'web_search', 'image_inspect', 'plugin_with_an_unusually_long_name_to_check_narrow_layout']
  let tools = names.map((name, i) => {
    const plugin = i === 7, [key, label] = plugin ? ['plugin:p', '测试插件'] : GROUPS[name.split('_')[0]]
    return { name, presentation: { label: name }, group: { key, label }, mode: 'inherit', available: !plugin, globallyEnabled: true, effectiveEnabled: !plugin, source: plugin ? 'plugin' : 'builtin' }
  })
  const posts = []
  const fixture = await createObservabilityBrowser(observabilitySnapshot(), async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (path === '/api/session-tools' && request.method() === 'POST') {
      const { overrides } = request.postDataJSON(); posts.push(overrides)
      tools = tools.map(tool => { const mode = overrides[tool.name]; return { ...tool, mode, effectiveEnabled: tool.available && (mode === 'inherit' ? tool.globallyEnabled : mode === 'enabled') } })
      await route.fulfill({ json: { ok: true, state: { items: tools } } }); return true
    }
    const payload = path === '/api/runtime-context' ? { protocolVersion: 2, revision: 1, prompt: { sections: [] }, tools: tools.slice(0, 7).map(t => ({ name: t.name, description: 'Tool details', inputSchema: { type: 'object' } })) }
      : path === '/api/session-tools' ? { items: tools } : null
    if (payload) { await route.fulfill({ json: payload }); return true }
  })
  try {
    const { page } = fixture
    await page.locator('.composer .runtime-chip', { hasText: '7' }).click()
    const modal = page.getByRole('dialog', { name: '运行上下文', exact: true })
    const board = modal.locator('.tool-board')
    await board.waitFor()
    assert.deepEqual(await board.locator('.tool-group-head strong').allTextContents(), ['文件', '终端', '网络', '图片', '测试插件'])
    assert.equal(await modal.getByRole('tab', { name: '工具' }).getAttribute('aria-selected'), 'true')
    for (const theme of ['dark', 'light']) for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 950 })
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme)
      await page.mouse.move(0, 0); await page.waitForTimeout(200)
      assert.ok(await modal.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      assert.ok(await board.locator('.tool-toggle').evaluateAll(els => els.every(el => getComputedStyle(el).boxShadow === 'none' && el.getBoundingClientRect().right <= el.closest('.tool-group').getBoundingClientRect().right + 1)))
      assert.doesNotMatch(await modal.innerText(), /·/)
      await page.screenshot({ path: join(tmpdir(), `neo-runtime-tools-${theme}-${width}.png`) })
    }
    const fileSwitch = modal.getByRole('switch', { name: '文件：全部开关' })
    // Group switch: all three file tools off in one request.
    await fileSwitch.click()
    await page.waitForFunction(() => document.querySelector('[role=switch][aria-label="文件：全部开关"]')?.getAttribute('aria-checked') === 'false')
    assert.deepEqual(posts.at(-1), { file_edit: 'disabled', file_read: 'disabled', file_search: 'disabled', terminal_run: 'inherit', terminal_control: 'inherit', web_search: 'inherit', image_inspect: 'inherit', plugin_with_an_unusually_long_name_to_check_narrow_layout: 'inherit' })
    // One back on: it follows the global setting again, and the group is mixed.
    const read = board.locator('.tool-toggle', { hasText: 'file_read' })
    await read.click()
    await page.waitForFunction(() => document.querySelector('[role=switch][aria-label="文件：全部开关"]')?.getAttribute('aria-checked') === 'mixed')
    assert.equal(posts.at(-1).file_read, 'inherit')
    assert.equal(await read.getAttribute('aria-pressed'), 'true')
    assert.equal(await board.locator('.tool-board-count').innerText(), '5 / 7 已启用')
    // Reset returns everything to the global settings.
    await modal.getByRole('button', { name: '恢复全局设置' }).click()
    await page.waitForFunction(() => document.querySelector('[role=switch][aria-label="文件：全部开关"]')?.getAttribute('aria-checked') === 'true')
    assert.ok(Object.values(posts.at(-1)).every(mode => mode === 'inherit'))
    assert.equal(await modal.getByRole('button', { name: '恢复全局设置' }).count(), 0)
    // An inactive plugin's tools cannot be switched.
    assert.equal(await board.locator('.tool-group[data-state="unavailable"] .tool-toggle').isDisabled(), true)
    assert.equal(await modal.getByRole('switch', { name: '测试插件：全部开关' }).isDisabled(), true)
    // Hover names the tool; a session setting is mentioned only when there is one.
    assert.equal(await read.getAttribute('data-tooltip'), 'file_read')
    // Right click opens the tool's menu (styled like every other context menu); Escape closes only the menu.
    await read.click({ button: 'right' })
    const menu = page.getByRole('menu', { name: 'file_read' })
    await menu.waitFor()
    assert.equal(await menu.evaluate(el => el.classList.contains('session-context-menu')), true)
    assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts(), ['查看说明'])
    assert.equal(posts.length, 3, 'opening the menu does not switch the tool')
    await page.keyboard.press('Escape')
    assert.equal(await menu.count(), 0); assert.equal(await modal.count(), 1)
    assert.equal(await read.evaluate(el => el === document.activeElement), true)
    await read.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: '查看说明' }).click()
    await page.getByRole('dialog', { name: 'file_read', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    assert.deepEqual(fixture.errors, [])
  } finally { await fixture.close() }
})
