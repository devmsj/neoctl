import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

// A new session has an id but no transcript yet: the server neither lists it nor gives it an update time,
// so it is not in the list pages. Its unsent draft must still survive switching to another session and back.
const titles = { first: 'First', other: 'Other' }
function sessionApi() {
  const api = { listed: ['first', 'other'], next: 'first', created: 0, submits: [], gate: null }
  api.hold = () => { let release; api.gate = new Promise(r => { release = r }); return () => release() }
  api.handle = async (route) => {
    const request = route.request(), url = new URL(request.url())
    if (url.pathname === '/api/sessions/running') { await route.fulfill({ json: { runningSessionIds: [], liveSessionIds: [] } }); return true }
    if (url.pathname === '/api/sessions') {
      const sessions = api.listed.map((sessionId, index) => ({ sessionId, title: titles[sessionId], updatedAt: new Date(Date.now() - (index + 1) * 60_000).toISOString() }))
      await route.fulfill({ json: { sessions, total: sessions.length, totalPages: 1, page: 1 } })
      return true
    }
    if (url.pathname === '/api/state') {
      let id = url.searchParams.get('sessionId')
      if (!id) { id = api.next; if (id === 'new') id = `new-${++api.created}` }
      const listed = api.listed.includes(id)
      const session = listed ? { sessionId: id, title: titles[id], updatedAt: new Date().toISOString() } : { sessionId: id, createdAt: new Date().toISOString() }
      await route.fulfill({ json: observabilitySnapshot({ session }) })
      return true
    }
    if (url.pathname === '/api/submit') {
      api.submits.push({ sessionId: url.searchParams.get('sessionId'), body: request.postDataJSON() })
      await api.gate
      await route.fulfill({ json: { ok: true } })
      return true
    }
    if (url.pathname === '/api/uploads/chunks') { await route.fulfill({ json: { uploadId: 'u1', chunkBytes: 1 << 20 } }); return true }
    if (url.pathname === '/api/uploads/chunks/u1') { await route.fulfill({ json: { offset: Number(request.headers()['x-upload-offset']) + (request.postDataBuffer()?.length || 0) } }); return true }
    if (url.pathname === '/api/uploads/chunks/u1/complete') { await route.fulfill({ json: { file: { name: 'note.txt', absolutePath: 'C:/uploads/note.txt', size: 5 } } }); return true }
    return false
  }
  return api
}
async function until(check, message) {
  for (let i = 0; i < 250; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 20)) }
  throw new Error(`timed out: ${message}`)
}
async function openSession(page, title) {
  await page.mouse.move(0, 0)
  await page.locator('.quick-session').filter({ hasText: title }).click()
  await page.waitForFunction(t => document.querySelector('.quick-session[aria-current="true"]')?.textContent.includes(t), title)
}
const currentRow = page => page.evaluate(() => {
  const row = document.querySelector('.quick-session[aria-current="true"]')
  return row ? { key: row.dataset.key, text: row.textContent.trim() } : null
})
// Until something is sent the open new session is a plain 新会话 row: it is shown once the server made it.
async function createSession(page, api) {
  const before = api.created
  await page.mouse.move(0, 0)
  await page.locator('.quick-action[aria-label="新建会话"]').click()
  await until(async () => {
    const row = api.created > before && await currentRow(page)
    return !!row && row.key.endsWith(`:new-${api.created}`) && row.text === '新会话'
  }, 'new session shown')
  await page.waitForTimeout(150) // let the view apply the new state
}

test('a new session keeps its unsent draft when the user switches away and comes back', async () => {
  const api = sessionApi()
  const ui = await createObservabilityBrowser(observabilitySnapshot(), api.handle)
  try {
    const { page } = ui, input = page.getByRole('textbox', { name: '消息', exact: true })
    await page.locator('.quick-session').first().waitFor()
    await input.fill('First 草稿')
    api.next = 'new'
    await createSession(page, api)
    assert.equal(await input.inputValue(), '', 'a new session starts empty')
    await input.fill('新会话里的草稿')
    await page.locator('input[type="file"]').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
    await until(async () => (await page.locator('.composer .file-attachment').count()) === 1, 'attachment added')

    // Away through the list, back through the + button.
    await openSession(page, 'Other')
    assert.equal(await input.inputValue(), '', 'the draft does not follow into an unrelated session')
    assert.equal(await page.locator('.composer .file-attachment').count(), 0)
    await createSession(page, api)
    assert.equal(await input.inputValue(), '新会话里的草稿', 'the + button brings the new-session draft back')
    assert.equal(await page.locator('.composer .file-attachment').count(), 1, 'with its attachment')

    // Away again; the list keeps a row for the unsent new session, which also brings the draft back.
    await openSession(page, 'First')
    assert.equal(await input.inputValue(), 'First 草稿')
    const draftRow = page.locator('.quick-session[data-state="pending-draft"]')
    await draftRow.waitFor()
    assert.match(await draftRow.textContent(), /新会话里的草稿/)
    await page.mouse.move(0, 0)
    await draftRow.click()
    await until(async () => (await input.inputValue()) === '新会话里的草稿', 'draft restored from the list row')
    assert.equal(await draftRow.count(), 0, 'the row merges back into the current session')

    // Sending clears it for good.
    await input.press('Enter')
    await until(() => api.submits.length === 1, 'submit')
    assert.equal(api.submits[0].body.text, '新会话里的草稿')
    assert.equal(await input.inputValue(), '')
    await openSession(page, 'Other')
    await createSession(page, api)
    assert.equal(await input.inputValue(), '', 'a sent draft does not come back')
    assert.equal(await draftRow.count(), 0)
    assert.deepEqual(ui.errors, [])
  } finally { await ui.close() }
})
