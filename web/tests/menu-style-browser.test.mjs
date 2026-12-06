// Every popup menu uses the session context menu surface and rows. Computed styles are compared with the
// session context menu (the reference) in light, dark and desktop glass; MENU_SCREENSHOTS=<dir> saves one shot per menu and mode.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'
import { emptyAppearance } from '../shared/appearance.mjs'

const FRAME = ['borderTopWidth', 'borderTopColor', 'borderRadius', 'boxShadow', 'backgroundColor', 'paddingTop', 'paddingLeft', 'fontSize', 'lineHeight', 'fontFamily']
const ROW = ['display', 'alignItems', 'gap', 'minHeight', 'height', 'paddingTop', 'paddingLeft', 'borderTopWidth', 'borderRadius', 'backgroundColor', 'fontSize', 'fontWeight', 'lineHeight', 'boxShadow', 'transform']
const DIVIDER = ['borderTopColor', 'borderTopWidth', 'marginTop', 'marginLeft', 'opacity']
const agent = (taskId, status, description) => ({ kind: 'agent', taskId, agentId: `${taskId}-agent`, agentType: 'general-purpose', description, status, runGeneration: 1, createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), progress: {}, pendingMessageCount: 0 })

test('popup menus share the session context menu frame, rows, icons, divider, hover, focus and disabled styles in light, dark and glass', { timeout: 180000 }, async () => {
  const config = emptyAppearance(), shots = process.env.MENU_SCREENSHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const snapshot = observabilitySnapshot({ lines: [{ id: 1, kind: 'user', text: 'Question' }, { id: 2, kind: 'assistant', text: 'Selectable answer text' }],
    backgroundTasks: [agent('task-a', 'running', 'Check styles')], agentTaskHistory: [agent('task-b', 'completed', 'Verify tests')], backgroundTaskCount: 1 })
  const f = await createObservabilityBrowser(snapshot, async route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/appearance') { await route.fulfill({ json: { config, revision: '1' } }); return true }
    if (path === '/api/sessions') { await route.fulfill({ json: { sessions: [snapshot.session, { sessionId: 'second', title: 'Second' }], total: 2, page: 1, totalPages: 1 } }); return true }
  })
  const p = f.page
  const style = (selector, props) => p.locator(selector).first().evaluate((e, props) => {
    const c = getComputedStyle(e), out = Object.fromEntries(props.map(k => [k, c[k]]))
    const icon = props.includes('gap') && e.querySelector('svg')
    if (icon) { const r = icon.getBoundingClientRect(), label = e.querySelector('span'); out.icon = `${r.width}x${r.height}`; out.iconGap = Math.round(label.getBoundingClientRect().left - r.right) }
    return out
  }, props)
  async function row(selector, { icon = true } = {}) {
    const out = await style(selector, ROW)
    if (!icon) { delete out.icon; delete out.iconGap }
    const box = await p.locator(selector).first().boundingBox()
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    out.hover = (await style(selector, ['backgroundColor'])).backgroundColor
    await p.mouse.move(1, 1); await p.keyboard.press('Shift')
    await p.locator(selector).first().evaluate(e => e.focus())
    const focus = await style(selector, ['backgroundColor', 'outlineStyle', 'outlineWidth', 'outlineOffset', 'boxShadow'])
    out.focus = Object.values(focus).join(' ')
    return out
  }
  const selectText = () => p.evaluate(() => { const e = [...document.querySelectorAll('.message-text')].at(-1), r = document.createRange(); r.selectNodeContents(e); getSelection().removeAllRanges(); getSelection().addRange(r) })
  const close = async () => { await p.keyboard.press('Escape'); await p.evaluate(() => getSelection().removeAllRanges()); await p.mouse.click(720, 8); await p.waitForFunction(() => !document.querySelector('[role=menu]')) }
  const menus = [
    { name: 'flag', frame: '.session-context-menu.is-flags', open: async () => { const item = p.locator('.quick-session').nth(1); await item.hover(); await item.getByRole('button', { name: '标记', exact: true }).click() } },
    { name: 'flag-filter', frame: '.quick-filter-menu', row: '.quick-filter-option[aria-checked="false"]', divider: '.quick-filter-menu .session-menu-divider', open: () => p.locator('.quick-filter-toggle').click() },
    { name: 'agent-switch', frame: '.agent-switch-menu', row: '.agent-switch-menu .session-menu-item:not(.current)', icon: false, open: () => p.locator('.agent-switch-button').first().click() },
    { name: 'text', frame: '.text-context-menu', row: '.text-context-menu .session-menu-item', open: async () => { await selectText(); await p.locator('.message-text').last().dispatchEvent('contextmenu', { clientX: 640, clientY: 320, bubbles: true }) } },
    // The focus ring colour is the legacy --line token, which the sidebar maps to --chrome-line, so focus compares fill, width, offset and shadow.
    { name: 'app', frame: '.sidebar-actions-menu', row: '.sidebar-actions-menu .session-menu-item:not(.theme-mode-action)', divider: '.sidebar-actions-menu hr', open: () => p.getByRole('button', { name: '应用菜单', exact: true }).click() },
    { name: 'narrow-nav', frame: '.topbar .mobile-nav-menu nav', row: '.mobile-nav-menu nav .session-menu-item:not(.active)', divider: '.mobile-nav-menu nav hr', icon: false,
      open: async () => { await p.setViewportSize({ width: 700, height: 750 }); await p.locator('.mobile-nav-menu > summary').click() },
      after: async () => { await p.locator('.mobile-nav-menu').evaluate(e => e.removeAttribute('open')); await p.setViewportSize({ width: 1440, height: 1000 }) } },
  ]
  try {
    for (const mode of ['light', 'dark', 'glass']) {
      config.mode = mode === 'light' ? 'light' : 'dark'
      await p.reload(); await p.locator('.quick-session').nth(1).waitFor()
      await p.waitForFunction(theme => document.documentElement.dataset.theme === theme, config.mode)
      if (mode === 'glass') await p.evaluate(() => { const r = document.documentElement; r.dataset.desktop = 'true'; r.dataset.windowMaterial = 'on'; r.style.setProperty('--appearance-window-transparency', '48') })
      // Reference: the session context menu on the current session (its split entry is disabled there).
      await p.locator('.quick-session[aria-current="true"]').click({ button: 'right' })
      const reference = p.getByRole('menu', { name: '会话操作' }); await reference.waitFor()
      const ref = '.session-context-menu[aria-label="会话操作"]'
      const base = { frame: await style(ref, FRAME), row: await row(ref + ' .session-menu-item:not([aria-disabled="true"])'), divider: await style(ref + ' .session-menu-divider', DIVIDER),
        disabled: await style(ref + ' .session-menu-item[aria-disabled="true"]', ['opacity', 'color', 'cursor']) }
      if (mode === 'glass') assert.match(base.frame.backgroundColor, /\/ 0\.952\)$/, 'reference uses --glass-popup')
      if (shots) { await p.mouse.move(1, 1); await p.evaluate(() => document.activeElement?.blur()) }
      if (shots) await reference.screenshot({ path: join(shots, `${mode}-session.png`) })
      await close()
      for (const menu of menus) {
        await menu.open(); const frame = p.locator(menu.frame).first(); await frame.waitFor()
        const label = `${mode} ${menu.name}`
        assert.deepEqual(await style(menu.frame, FRAME), base.frame, `${label} frame`)
        if (menu.row) {
          const actual = await row(menu.row, menu), expected = { ...base.row }
          if (menu.icon === false) { delete expected.icon; delete expected.iconGap }
          assert.deepEqual(actual, expected, `${label} row`)
        }
        if (menu.divider) assert.deepEqual(await style(menu.divider, DIVIDER), base.divider, `${label} divider`)
        if (shots) { await p.mouse.move(1, 1); await p.evaluate(() => document.activeElement?.blur()); await frame.screenshot({ path: join(shots, `${mode}-${menu.name}.png`) }) }
        await menu.after?.(); await close()
      }
      // Native :disabled text menu rows match the reference's aria-disabled rows.
      const input = p.locator('.composer textarea'); await input.fill(''); await input.dispatchEvent('contextmenu', { clientX: 500, clientY: 600, bubbles: true })
      assert.deepEqual(await style('.text-context-menu .session-menu-item:disabled', ['opacity', 'color', 'cursor']), base.disabled, `${mode} text disabled`)
      await close()
      // Desktop title-bar app menu: a Shadow DOM copy fed by the page's tokens (the desktop init script on this page).
      // The native side reports whether glass is on; keep the material this mode set.
      await p.evaluate(glass => { window.__TAURI_INTERNALS__ = { invoke: async command => command.endsWith('|sync_surface') ? glass : null } }, mode === 'glass')
      await p.addScriptTag({ path: fileURLToPath(new URL('../../desktop/ui/window-chrome.js', import.meta.url)) })
      await p.getByRole('button', { name: '应用菜单', exact: true }).click()
      const desktopMenu = p.locator('neo-window-chrome .menu'); await desktopMenu.waitFor()
      assert.deepEqual(await style('neo-window-chrome .menu', FRAME), base.frame, `${mode} desktop menu frame`)
      assert.deepEqual(await row('neo-window-chrome .menu [data-app="check_updates"]'), base.row, `${mode} desktop menu row`)
      assert.deepEqual(await style('neo-window-chrome .menu hr:not([hidden])', DIVIDER), base.divider, `${mode} desktop menu divider`)
      if (shots) { await p.mouse.move(1, 1); await p.evaluate(() => document.querySelector('neo-window-chrome').shadowRoot.activeElement?.blur()); await desktopMenu.screenshot({ path: join(shots, `${mode}-desktop-app.png`) }) }
      await p.keyboard.press('Escape')
    }
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})
