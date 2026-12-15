import test from 'node:test'
import { openSessionManager } from './session-manager-entry.mjs'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

// SESSION_BATCH_SHOTS=<dir> keeps screenshots of the session manager for visual review.
const shots = process.env.SESSION_BATCH_SHOTS
if (shots) mkdirSync(shots, { recursive: true })
const shot = (page, name) => shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : undefined

const DAY = 86_400_000
function sessionServer() {
  const now = Date.now()
  // s0 is the open session, s1 runs; ages grow by two days per session (plus half a day, off the range edges).
  let items = Array.from({ length: 34 }, (_, i) => ({ sessionId: i ? `s${i}` : 'obs-session', title: i ? `Session ${i}` : 'Current', updatedAt: new Date(now - (i ? i * 2 * DAY + DAY / 2 : 0)).toISOString() }))
  const running = ['s1']
  const batches = []
  const matches = params => items.filter(item => (!params.before || Date.parse(item.updatedAt) < Date.parse(params.before)) && (!params.q || item.title.toLowerCase().includes(params.q.toLowerCase())))
  async function handle(route) {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/sessions') {
      const page = Number(url.searchParams.get('page') || 1), size = Number(url.searchParams.get('pageSize') || 10)
      const list = matches({ before: url.searchParams.get('before'), q: url.searchParams.get('q') })
      const totalPages = Math.max(1, Math.ceil(list.length / size)), current = Math.min(page, totalPages)
      await route.fulfill({ json: { sessions: list.slice((current - 1) * size, current * size), total: list.length, totalCount: items.length, page: current, pageSize: size, totalPages, runningSessionIds: running } })
      return true
    }
    if (url.pathname === '/api/sessions/running') { await route.fulfill({ json: { runningSessionIds: running, liveSessionIds: [] } }); return true }
    if (url.pathname === '/api/sessions/delete-batch') {
      const body = route.request().postDataJSON()
      batches.push(body)
      const targets = body.sessionIds || matches(body).map(item => item.sessionId)
      const plan = targets.map(id => ({ sessionId: id, status: running.includes(id) ? 'skipped-running' : (body.protectSessionIds || []).includes(id) ? 'skipped-open' : 'deleted' }))
      const count = status => plan.filter(item => item.status === status).length
      const summary = { ok: true, dryRun: !!body.dryRun, matched: plan.length, deletable: count('deleted'), skippedRunning: count('skipped-running'), skippedOpen: count('skipped-open'), failed: 0 }
      if (body.dryRun) { await route.fulfill({ json: { ...summary, deleted: 0 } }); return true }
      const deleted = plan.filter(item => item.status === 'deleted').map(item => item.sessionId)
      items = items.filter(item => !deleted.includes(item.sessionId))
      await route.fulfill({ json: { ...summary, deleted: deleted.length, results: plan } })
      return true
    }
    return false
  }
  return { handle, batches, get items() { return items } }
}

async function openManager(page) {
  await page.locator('.quick-session').first().waitFor()
  await openSessionManager(page)
  await page.locator('.session-card').nth(9).waitFor()
  await settle(page)
}
// The dialog rises in; clicks during that motion make the test scroll the list to reach a moving target.
const settle = page => page.locator('.page-modal').evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))))

test('session manager deletes a page selection and a time range, skipping running and open sessions; the header stays put', async () => {
  const server = sessionServer()
  const f = await createObservabilityBrowser(observabilitySnapshot({ runningSessionIds: ['s1'] }), server.handle, { viewport: { width: 1280, height: 760 } })
  try {
    const p = f.page, dialog = p.getByRole('alertdialog')
    await openManager(p)
    // Sticky header: scrolling the list keeps title, search and the batch bar at the top of the dialog.
    await p.getByRole('button', { name: '批量删除', exact: true }).click()
    const bar = p.getByRole('toolbar', { name: '批量删除' })
    await bar.waitFor()
    await shot(p, 'desktop-light-page')
    const headTop = async () => (await p.locator('.sessions-page-top h2').boundingBox()).y
    const before = await headTop()
    await p.locator('.sessions-page .page-body').evaluate(el => { el.scrollTop = el.scrollHeight })
    await p.waitForTimeout(100)
    assert.ok(Math.abs(await headTop() - before) < 1, 'the title does not scroll away')
    assert.ok(await bar.isVisible())
    assert.equal(await p.locator('.sessions-page-top.scrolled').count(), 1)
    await shot(p, 'desktop-light-scrolled')
    await p.locator('.sessions-page .page-body').evaluate(el => { el.scrollTop = 0 })

    // By page: the open and running rows cannot be picked; select-all takes the rest of the page.
    assert.equal(await p.getByRole('checkbox', { name: '选择 Current' }).isDisabled(), true)
    assert.equal(await p.getByRole('checkbox', { name: '选择 Session 1', exact: true }).isDisabled(), true)
    await p.getByRole('checkbox', { name: '全选本页' }).check()
    await bar.getByText('已选 8').waitFor()
    await p.getByRole('checkbox', { name: '选择 Session 2', exact: true }).uncheck()
    assert.equal(await p.getByRole('checkbox', { name: '全选本页' }).evaluate(el => el.indeterminate), true)
    await bar.getByText('已选 7').waitFor()
    await shot(p, 'desktop-light-selected')
    await bar.getByRole('button', { name: '删除所选会话' }).click()
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /删除 7 个会话/)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(server.batches.filter(b => !b.dryRun).length, 0, 'cancel deletes nothing')
    await bar.getByRole('button', { name: '删除所选会话' }).click()
    await dialog.getByRole('button', { name: '确认删除', exact: true }).click()
    await p.getByText('已删除 7 个会话').waitFor()
    const run = server.batches.filter(b => !b.dryRun).at(-1)
    assert.deepEqual(run.sessionIds, ['s3', 's4', 's5', 's6', 's7', 's8', 's9'])
    assert.ok(run.protectSessionIds.includes('obs-session'))
    assert.equal(server.items.length, 27)
    await bar.getByText('已选 0').waitFor()
    // The sidebar list refreshes like a single delete.
    await p.waitForFunction(() => ![...document.querySelectorAll('.quick-session')].some(row => row.textContent.includes('Session 5')))

    // By time: the list shows exactly what the range matches and the count comes before confirming.
    await bar.getByRole('button', { name: '按时间', exact: true }).click()
    await bar.getByRole('button', { name: '30 天前', exact: true }).waitFor()
    await bar.getByText('匹配 19').waitFor()
    assert.equal(await p.locator('.session-select').count(), 0)
    await bar.getByRole('button', { name: '90 天前', exact: true }).click()
    await bar.getByText('匹配 0').waitFor()
    assert.equal(await bar.getByRole('button', { name: '删除匹配的会话' }).isDisabled(), true)
    await bar.getByRole('button', { name: '30 天前', exact: true }).click()
    await bar.getByText('匹配 19').waitFor()
    await shot(p, 'desktop-light-time')
    await bar.getByRole('button', { name: '删除匹配的会话' }).click()
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /删除 19 个会话/)
    await dialog.getByRole('button', { name: '确认删除', exact: true }).click()
    await p.getByText('已删除 19 个会话').waitFor()
    assert.equal(server.items.length, 8)
    assert.ok(server.batches.at(-1).before && !server.batches.at(-1).sessionIds)
    await bar.getByText('匹配 0').waitFor()
    // A chosen date: sessions last updated before its start (today keeps the open session out of the match).
    // The date chip opens the app's calendar (never the browser's): Chinese month title, Monday first, no future days.
    const { iso: today, spoken: todaySpoken, title: monthTitle } = await p.evaluate(() => {
      const d = new Date(), pad = n => String(n).padStart(2, '0')
      return { iso: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, spoken: `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`, title: `${d.getFullYear()}年${d.getMonth() + 1}月` }
    })
    const trigger = bar.getByRole('button', { name: '早于日期' })
    assert.equal(await p.locator('input[type=date]').count(), 0, 'no native date input')
    assert.equal(await trigger.innerText(), '指定日期')
    await trigger.click()
    const picker = p.getByRole('dialog', { name: '早于日期' })
    await picker.waitFor()
    assert.equal(await picker.getByRole('grid').getAttribute('aria-labelledby') !== null, true)
    assert.equal((await picker.locator('strong').innerText()).trim(), monthTitle)
    assert.deepEqual(await picker.getByRole('columnheader').allInnerTexts(), ['一', '二', '三', '四', '五', '六', '日'])
    assert.doesNotMatch(await picker.innerText(), /Today|Clear|[A-Z][a-z]+ \d{4}/)
    const todayCell = picker.locator('button[aria-current="date"]')
    assert.match(await todayCell.getAttribute('aria-label'), new RegExp(`^${todaySpoken}`))
    assert.equal(await todayCell.evaluate(el => el === document.activeElement), true, 'focus starts on today')
    // Days after today are disabled; arrow keys cannot move past the maximum; next month is unavailable.
    const disabledAfterToday = await picker.locator('.neo-date-day').evaluateAll(els => { const i = els.findIndex(el => el.getAttribute('aria-current') === 'date'); return els.slice(i + 1).every(el => el.disabled) })
    assert.equal(disabledAfterToday, true)
    assert.equal(await picker.getByRole('button', { name: '下个月' }).isDisabled(), true)
    await p.keyboard.press('ArrowRight')
    assert.equal(await todayCell.evaluate(el => el === document.activeElement), true, 'cannot move past today')
    // Keyboard: back a week, back a month, forward a month; Enter picks.
    const title = async () => (await picker.locator('strong').innerText()).trim()
    await p.keyboard.press('ArrowUp')
    const weekAgoTitle = await title()
    await p.keyboard.press('PageUp')
    assert.notEqual(await title(), weekAgoTitle)
    assert.equal(await picker.locator('.neo-date-day[tabindex="0"]').evaluate(el => el === document.activeElement), true, 'focus follows the month')
    await p.keyboard.press('PageDown')
    assert.equal(await title(), weekAgoTitle)
    // Escape closes without choosing and returns focus to the chip; the dialog stays open.
    await p.keyboard.press('Escape')
    await picker.waitFor({ state: 'detached' })
    assert.equal(await trigger.evaluate(el => el === document.activeElement), true)
    assert.equal(await p.locator('.page-modal').count(), 1)
    // Click outside closes too.
    await trigger.click()
    await picker.waitFor()
    await p.locator('.sessions-page-top h2').click()
    await picker.waitFor({ state: 'detached' })
    // Pick yesterday with the keyboard, then today with the mouse.
    await trigger.click()
    await p.keyboard.press('ArrowLeft')
    await p.keyboard.press('Enter')
    await picker.waitFor({ state: 'detached' })
    assert.match(await trigger.getAttribute('class'), /\bactive\b/)
    assert.match(await trigger.innerText(), /^\d{4}\/\d{2}\/\d{2}$/)
    await trigger.click()
    const box = await picker.boundingBox(), viewport = p.viewportSize()
    assert.ok(box.y >= 0 && box.y + box.height <= viewport.height && box.x >= 0 && box.x + box.width <= viewport.width, 'the calendar stays inside the window')
    await picker.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
    await shot(p, 'desktop-light-date-picker')
    await picker.locator('button[aria-current="date"]').click()
    await picker.waitFor({ state: 'detached' })
    assert.equal(await trigger.innerText(), today.replaceAll('-', '/'))
    await bar.getByText('匹配 7').waitFor()
    await bar.getByRole('button', { name: '删除匹配的会话' }).click()
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /删除 6 个会话/)
    assert.match(await dialog.innerText(), /将跳过运行中 1 个/)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    // Leaving batch mode restores the full list.
    await p.getByRole('button', { name: '批量删除', exact: true }).click()
    await bar.waitFor({ state: 'detached' })
    await p.locator('.sessions-page .session-count').getByText('8 个会话').waitFor()
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})

test('session manager batch bar works in a dark phone sheet with the header fixed', async () => {
  const server = sessionServer()
  const f = await createObservabilityBrowser(observabilitySnapshot({ runningSessionIds: ['s1'] }), server.handle, { viewport: { width: 390, height: 780 }, page: { colorScheme: 'dark', isMobile: true, hasTouch: true } })
  try {
    const p = f.page
    await p.locator('html[data-theme="dark"]').waitFor({ state: 'attached' })
    await p.locator('.mobile-nav-menu > summary').click()
    await p.locator('.mobile-nav-menu nav').getByRole('button', { name: '会话管理', exact: true }).click()
    await p.locator('.session-card').nth(9).waitFor()
    await settle(p)
    await p.getByRole('button', { name: '批量删除', exact: true }).click()
    const bar = p.getByRole('toolbar', { name: '批量删除' })
    await bar.waitFor()
    const modal = await p.locator('.page-modal').boundingBox()
    assert.ok(modal.width >= 389, 'phones get a full sheet')
    const barBox = await bar.boundingBox()
    assert.ok(barBox.x >= 0 && barBox.x + barBox.width <= 390, 'the bar fits the phone width')
    await shot(p, 'phone-dark-page')
    const before = (await p.locator('.sessions-page-top h2').boundingBox()).y
    await p.locator('.sessions-page .page-body').evaluate(el => { el.scrollTop = 600 })
    await p.waitForTimeout(100)
    assert.ok(Math.abs((await p.locator('.sessions-page-top h2').boundingBox()).y - before) < 1)
    await shot(p, 'phone-dark-scrolled')
    await bar.getByRole('button', { name: '按时间', exact: true }).click()
    await bar.getByText('匹配 19').waitFor()
    const time = await bar.boundingBox()
    assert.ok(time.x + time.width <= 390)
    await shot(p, 'phone-dark-time')
    // The calendar fits a phone and is not clipped by the scrolling sheet.
    await bar.getByRole('button', { name: '早于日期' }).click()
    const picker = p.getByRole('dialog', { name: '早于日期' })
    await picker.waitFor()
    const pickerBox = await picker.boundingBox()
    assert.ok(pickerBox.x >= 0 && pickerBox.x + pickerBox.width <= 390 && pickerBox.y >= 0 && pickerBox.y + pickerBox.height <= 780)
    assert.equal(await picker.evaluate(el => el.parentElement === document.body), true)
    await picker.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
    await shot(p, 'phone-dark-date-picker')
    await p.keyboard.press('Escape')
    await picker.waitFor({ state: 'detached' })
    // The close button stays above the fixed header.
    await p.getByRole('button', { name: '关闭会话管理', exact: true }).click({ timeout: 3000 })
    await p.locator('.page-modal').waitFor({ state: 'detached' })
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})
