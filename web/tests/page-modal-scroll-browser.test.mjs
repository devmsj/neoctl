import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'
import { openGlobalSettings } from './settings-navigation.mjs'
import { openSessionManager } from './session-manager-entry.mjs'
import { emptyAppearance } from '../shared/appearance.mjs'

const SIZES = [[1280, 800], [390, 844]]

function api(route) {
  const url = new URL(route.request().url())
  if (url.pathname === '/api/appearance') return route.fulfill({ json: { config: emptyAppearance(), revision: '1' } }).then(() => true)
  if (url.pathname === '/api/sessions') {
    const page = Number(url.searchParams.get('page')) || 1, size = Number(url.searchParams.get('pageSize')) || 10, total = 23
    const sessions = Array.from({ length: Math.max(0, Math.min(size, total - (page - 1) * size)) }, (_, i) => ({ sessionId: `s${(page - 1) * size + i}`, title: `Session ${(page - 1) * size + i}` }))
    return route.fulfill({ json: { sessions, page, pageSize: size, total, totalCount: total } }).then(() => true)
  }
  return false
}

// Scrolls every scrollable element in the page dialog to its end and reports where things are.
async function scrollToEnd(page, head, foot) {
  const rects = () => page.evaluate(([head, foot]) => {
    const r = el => { if (!el) return null; const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right } }
    const modal = document.querySelector('.page-modal')
    return { modal: r(modal), head: r(modal.querySelector(head)), foot: foot ? r(modal.querySelector(foot)) : null, body: r(modal.querySelector('.page-body')) }
  }, [head, foot])
  // Measure after the dialog's entrance animation has settled.
  await page.waitForFunction(() => document.querySelector('.page-modal').getAnimations().every(a => a.playState === 'finished'))
  const before = await rects()
  const scrolled = await page.evaluate(() => {
    const modal = document.querySelector('.page-modal')
    const scrollers = [modal, ...modal.querySelectorAll('*')].filter(el => /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1)
    for (const el of scrollers) el.scrollTop = el.scrollHeight
    return scrollers.map(el => ({ body: el.classList.contains('page-body'), scrollTop: el.scrollTop }))
  })
  await page.waitForTimeout(80)
  return { before, after: await rects(), scrolled }
}

function assertFixed({ before, after, scrolled }, label, withFoot) {
  assert.equal(scrolled.length, 1, `${label}: exactly one scrolling element`)
  assert.ok(scrolled[0].body && scrolled[0].scrollTop > 0, `${label}: the content body is what scrolls`)
  const inside = (rect, what) => {
    assert.ok(rect, `${label}: ${what} present`)
    assert.ok(rect.top >= after.modal.top - 0.5 && rect.bottom <= after.modal.bottom + 0.5, `${label}: ${what} inside the dialog`)
  }
  inside(after.head, 'head'); assert.deepEqual(after.head, before.head, `${label}: head does not move`)
  assert.ok(after.body.top >= after.head.bottom - 0.5, `${label}: body (and its scrollbar) starts under the head`)
  if (withFoot) {
    inside(after.foot, 'paginator'); assert.deepEqual(after.foot, before.foot, `${label}: paginator does not move`)
    assert.ok(after.body.bottom <= after.foot.top + 0.5, `${label}: body ends above the paginator`)
  }
}

test('page dialogs keep head and paginator fixed while only the body scrolls', async () => {
  const f = await createObservabilityBrowser(observabilitySnapshot(), api, { viewport: { width: 1280, height: 800 } })
  try {
    const { page } = f
    await page.locator('.quick-session, .quick-actions').first().waitFor()

    // Session manager: title, search and count on top, pages at the bottom.
    await openSessionManager(page)
    await page.locator('.session-card').nth(9).waitFor()
    for (const theme of ['light', 'dark']) for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height }); await page.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
      await page.locator('.sessions-page .page-body').evaluate(el => { el.scrollTop = 0 })
      const result = await scrollToEnd(page, '.sessions-page-top', '.session-pagination')
      assertFixed(result, `sessions ${theme} ${width}`, true)
      assert.equal(await page.locator('.sessions-page-top.scrolled').count(), 1, 'the head shows its divider once the list scrolls')
      await page.screenshot({ path: join(tmpdir(), `neo-page-scroll-sessions-${theme}-${width}.png`) })
    }
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.keyboard.press('Escape')
    await page.locator('.page-modal').waitFor({ state: 'detached' })

    // Appearance: the back arrow and title stay while the gallery and the design controls scroll.
    await openGlobalSettings(page)
    await page.locator('[data-settings-page="appearance"]').click()
    await page.locator('.appearance-preset-grid').waitFor()
    await page.getByRole('button', { name: '设计外观', exact: true }).click()
    await page.locator('.appearance-tabs').waitFor()
    for (const theme of ['light', 'dark']) for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height }); await page.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
      await page.locator('.appearance-scroll').evaluate(el => { el.scrollTop = 0 })
      const result = await scrollToEnd(page, '.appearance-head', null)
      assertFixed(result, `appearance ${theme} ${width}`, false)
      const close = await page.locator('.page-modal-close').boundingBox(), head = result.after.head
      assert.ok(close.y >= head.top && close.y + close.height <= head.bottom, 'the close button sits on the head row')
      await page.screenshot({ path: join(tmpdir(), `neo-page-scroll-appearance-${theme}-${width}.png`) })
    }
    await page.setViewportSize({ width: 1280, height: 800 })
    // Keyboard: back returns to the gallery, then to the index; Escape closes the dialog.
    await page.getByRole('button', { name: '返回外观', exact: true }).press('Enter')
    await page.locator('.appearance-preset-grid').waitFor()
    await page.getByRole('button', { name: '返回全局配置', exact: true }).press('Enter')
    await page.locator('[data-settings-page="appearance"]').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('.page-modal').waitFor({ state: 'detached' })
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})
