// The session SDK as an external page uses it: dist-sdk built as a library, consumed by sdk-example
// (built into dist-sdk-example). Two sessions side by side under a base path, the host's own styles intact.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

const web = fileURLToPath(new URL('..', import.meta.url))
const vite = join(web, 'node_modules', 'vite', 'bin', 'vite.js')
const shots = process.env.SDK_SCREENSHOTS

test('two SDK sessions render inside a host page, under a base path, without restyling the host', { timeout: 180000 }, async () => {
  execFileSync(process.execPath, [vite, 'build', '--config', 'vite.sdk.config.mjs'], { cwd: web, stdio: 'ignore' })
  execFileSync(process.execPath, [vite, 'build', '--config', 'vite.sdk-example.config.mjs'], { cwd: web, stdio: 'ignore' })
  const states = []
  const snapshot = id => observabilitySnapshot({
    session: { sessionId: id, title: `Title ${id}` },
    lines: [
      { id: 1, kind: 'user', text: `question for ${id}` },
      { id: 3, kind: 'tool', toolName: 'image_create', toolUseId: `image-${id}`, titleStatus: 'success', text: 'Generated one image', images: [{ imageId: `image-${id}`, src: `/api/images/${id}`, label: `Figure ${id}`, mimeType: 'image/png', available: true }] },
      { id: 2, kind: 'assistant', text: `**Answer** for \`${id}\`\n\n- one\n- two` },
    ],
  })
  const f = await createObservabilityBrowser(snapshot('none'), async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/neo/api/state') {
      states.push(url.searchParams.get('sessionId'))
      await route.fulfill({ json: snapshot(url.searchParams.get('sessionId')) })
      return true
    }
    return false
  }, { dist: join(web, 'dist-sdk-example') })
  try {
    const { page } = f
    await page.addInitScript(() => { window.EventSource = class extends EventTarget { constructor(url) { super(); (window.__streams ||= []).push(String(url)) } close() {} } })
    // The fixture opened the page once without a base path; only what follows counts.
    const firstRequest = f.requests.length
    await page.goto(`${f.url}?base=/neo&sessions=alpha,beta`)
    const panes = page.locator('.pane')
    await panes.nth(0).getByText('question for alpha').waitFor()
    await panes.nth(1).getByText('question for beta').waitFor()
    assert.equal(await page.locator('.neo-sdk').count(), 2)
    assert.equal(await panes.nth(0).getByText('question for beta').count(), 0, 'each instance keeps its own session')
    // Markdown rendered by the session view itself.
    assert.equal(await panes.nth(1).locator('strong', { hasText: 'Answer' }).count(), 1)
    assert.ok(states.includes('alpha') && states.includes('beta'), JSON.stringify(states))
    const outside = f.requests.slice(firstRequest).map(r => new URL(r.url)).filter(u => u.pathname.startsWith('/api/') && !/^session-[ab]$/.test(u.searchParams.get('sessionId') || '')).map(u => u.pathname + u.search)
    assert.deepEqual(outside, [], 'every runtime request goes under the base path')
    const streams = await page.evaluate(() => (window.__streams || []).map(url => new URL(url, location.href).pathname))
    assert.ok(streams.length >= 2 && streams.every(path => path.startsWith('/neo/')), JSON.stringify(streams))
    // The host page keeps its look.
    const host = await page.evaluate(() => {
      const button = getComputedStyle(document.querySelector('.host-theme')), body = getComputedStyle(document.body)
      return { radius: button.borderTopLeftRadius, background: button.backgroundColor, font: body.fontFamily, bodyBg: body.backgroundColor }
    })
    assert.deepEqual(host, { radius: '0px', background: 'rgb(255, 214, 107)', font: 'Georgia, serif', bodyBg: 'rgb(244, 239, 230)' })
    // The session view does get its own look.
    const composer = panes.nth(0).locator('form.composer textarea')
    await composer.waitFor()
    assert.notEqual(await composer.evaluate(el => getComputedStyle(el).fontFamily), 'Georgia, serif')
    // Typing in one instance stays there.
    await composer.fill('only alpha')
    assert.equal(await panes.nth(1).locator('form.composer textarea').inputValue(), '')
    // Open a tool result in the second instance, not in the first or on the host's body.
    const image = panes.nth(1).locator('.activity-image-card .image-preview-trigger img')
    await image.click()
    const preview = panes.nth(1).getByRole('dialog', { name: 'Figure beta' })
    await preview.waitFor()
    assert.equal(await panes.nth(0).locator('.image-preview-modal').count(), 0)
    assert.match(await preview.locator('img').getAttribute('src'), /^\/neo\/api\/images\/beta(?:\?|$)/)
    // The host routes the key event locally, including events in the teleported preview.
    await preview.getByRole('button', { name: '关闭图片预览' }).press('Escape')
    await preview.waitFor({ state: 'detached' })
    assert.equal(await composer.inputValue(), 'only alpha')
    // Theme follows the host.
    const light = await panes.nth(0).locator('.neo-sdk').evaluate(el => getComputedStyle(el).getPropertyValue('--chrome-text').trim())
    await page.locator('.host-theme').click()
    await page.locator('.neo-sdk[data-theme="dark"]').first().waitFor()
    const dark = await panes.nth(0).locator('.neo-sdk').evaluate(el => getComputedStyle(el).getPropertyValue('--chrome-text').trim())
    assert.notEqual(light, dark, 'theme variables change inside the SDK')
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(244, 239, 230)', 'host untouched by the dark theme')
    if (shots) await page.screenshot({ path: join(shots, 'sdk-example-dark.png') })
    assert.deepEqual(f.errors, [])
  } finally {
    await f.close()
  }
})
