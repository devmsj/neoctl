import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

// 40 sessions: every third is red, s1 is blue. The mock filters like the server (flag before paging).
function sessionApi() {
  const now = Date.now()
  const all = Array.from({ length: 40 }, (_, i) => ({ sessionId: `s${i}`, title: `会话 ${i}`, updatedAt: new Date(now - i * 60_000).toISOString(), ...(i % 3 === 0 ? { flag: 'red' } : i === 1 ? { flag: 'blue' } : {}) }))
  const api = { all, lists: [], flagWrites: [] }
  api.handle = async (route) => {
    const request = route.request(), url = new URL(request.url())
    if (url.pathname === '/api/sessions/running') { await route.fulfill({ json: { runningSessionIds: [], liveSessionIds: [] } }); return true }
    if (url.pathname === '/api/sessions/flag') {
      const { sessionId, flag } = request.postDataJSON()
      api.flagWrites.push({ sessionId, flag })
      const item = all.find(s => s.sessionId === sessionId)
      if (flag) item.flag = flag; else delete item.flag
      await route.fulfill({ json: { ok: true, sessionId, flag } })
      return true
    }
    if (url.pathname === '/api/sessions') {
      const flag = url.searchParams.get('flag') || ''
      api.lists.push({ page: Number(url.searchParams.get('page')), flag })
      const matches = all.filter(s => !flag || (flag === 'any' ? !!s.flag : s.flag === flag))
      const page = Number(url.searchParams.get('page') || 1), pageSize = Number(url.searchParams.get('pageSize') || 10)
      await route.fulfill({ json: { sessions: matches.slice((page - 1) * pageSize, page * pageSize), total: matches.length, totalPages: Math.max(1, Math.ceil(matches.length / pageSize)), page } })
      return true
    }
    if (url.pathname === '/api/state') {
      const id = url.searchParams.get('sessionId') || 's2'
      await route.fulfill({ json: observabilitySnapshot({ session: { sessionId: id, title: `会话 ${id.slice(1)}`, updatedAt: new Date(now).toISOString() } }) })
      return true
    }
    return false
  }
  return api
}
const rowTitles = page => page.locator('.quick-session .quick-title').allTextContents()
async function until(check, message) {
  for (let i = 0; i < 250; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 20)) }
  throw new Error(`timed out: ${message}`)
}
async function choose(page, name) {
  await page.mouse.move(0, 0)
  await page.getByRole('button', { name: '按旗帜筛选', exact: true }).click()
  await page.getByRole('menu', { name: '按旗帜筛选' }).getByRole('menuitemradio', { name, exact: true }).click()
}

test('the list filters by flag on the server, keeps the choice and leaves the session manager one click away', async () => {
  const api = sessionApi()
  const ui = await createObservabilityBrowser(observabilitySnapshot(), api.handle)
  try {
    const { page } = ui
    const button = page.getByRole('button', { name: '按旗帜筛选', exact: true })
    await page.locator('.quick-session').first().waitFor()
    assert.equal(await page.locator('.quick-actions').getByRole('button', { name: '会话管理', exact: true }).count(), 0, 'the head button is the filter now')

    await button.click()
    const menu = page.getByRole('menu', { name: '按旗帜筛选' })
    assert.deepEqual((await menu.getByRole('menuitemradio').allTextContents()).map(t => t.trim()), ['全部', '已标记', '紧急', '待跟进', '已完成', '参考', '想法', '稍后'])
    assert.equal(await menu.getByRole('menuitemradio', { name: '全部', exact: true }).getAttribute('aria-checked'), 'true')
    const red = await menu.locator('[data-filter="red"] .chrome-icon').evaluate(el => getComputedStyle(el).color)
    const blue = await menu.locator('[data-filter="blue"] .chrome-icon').evaluate(el => getComputedStyle(el).color)
    assert.notEqual(red, blue, 'each flag shows in its own color')
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })

    const since = api.lists.length
    await choose(page, '紧急')
    const onlyRed = async () => { const titles = await rowTitles(page); return titles.length > 0 && titles.every(t => Number(/会话 (\d+)/.exec(t)?.[1]) % 3 === 0) }
    await until(async () => api.lists.at(-1).flag === 'red' && await onlyRed(), 'red list')
    assert.equal(await button.getAttribute('data-filter'), 'red')
    assert.match(await button.getAttribute('class'), /is-active/)
    const tint = await button.locator('.chrome-icon').evaluate(el => getComputedStyle(el).color)
    assert.equal(tint, red, 'the button takes the chosen flag color')
    assert.equal(await page.locator('.quick-session[aria-current="true"]').count(), 0, 'the open session is not red: not in the list')

    // Pages come filtered from the server: scrolling loads the next red page.
    await page.locator('.quick-scroll').evaluate(el => { el.scrollTop = el.scrollHeight })
    await until(() => api.lists.some(l => l.flag === 'red' && l.page === 2), 'second red page')
    assert.ok(api.lists.slice(since).every(l => l.flag === 'red'), 'every page after choosing is filtered')
    await until(async () => (await page.locator('.quick-session').count()) === 14 && await onlyRed(), 'all red rows')

    // Unflagging a session under the filter takes it out of the list at once.
    const row = page.locator('.quick-session').filter({ has: page.locator('.quick-title', { hasText: /^会话 3$/ }) })
    await row.hover()
    await row.getByRole('button', { name: '标记' }).click()
    await page.getByRole('menuitem', { name: '清除标记' }).click()
    await row.waitFor({ state: 'detached' })
    assert.deepEqual(api.flagWrites, [{ sessionId: 's3', flag: null }])

    // Kept across reloads.
    await page.reload()
    await page.locator('.quick-session').first().waitFor()
    assert.equal(await button.getAttribute('data-filter'), 'red')
    assert.equal(api.lists.at(-1).flag, 'red')

    // A flag nobody uses: a quiet empty list with a way back.
    await choose(page, '想法')
    await page.locator('.quick-empty').getByText('没有匹配的会话').waitFor()
    await page.locator('.quick-empty').getByRole('button', { name: '显示全部' }).click()
    await until(async () => (await page.locator('.quick-session').count()) >= 10 && api.lists.at(-1).flag === '', 'all sessions again')
    assert.equal(await button.getAttribute('data-filter'), null)
    assert.doesNotMatch(await button.getAttribute('class'), /is-active/)

    await choose(page, '已标记')
    await until(async () => api.lists.at(-1).flag === 'any', 'any flag list')
    await page.locator('.quick-session', { hasText: '会话 1' }).first().waitFor()
    await choose(page, '全部')
    await until(async () => api.lists.at(-1).flag === '', 'cleared')
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(k => k.includes('sessionFlagFilter')).length), 0, 'clearing forgets the choice')

    // The session manager moved into this menu (it is also in the app menu).
    await button.click()
    await page.getByRole('menu', { name: '按旗帜筛选' }).getByRole('menuitem', { name: '会话管理', exact: true }).click()
    await page.locator('.sessions-page').waitFor()
    assert.deepEqual(ui.errors, [])
  } finally { await ui.close() }
})
