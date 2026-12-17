import assert from 'node:assert/strict'
import test from 'node:test'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

const code = `<svg viewBox="0 0 300 82"><rect width="300" height="82" rx="8" fill="var(--accent-soft)"/></svg>
<button onclick="this.textContent='changed'">Test</button>`
const opening = 'Start\n\n```neo right\n' + code
const reply = opening + '\n```\n\n' + 'Useful data from a responsive visualization. '.repeat(21) + '\n\n## Next section'
const state = (text, live = false) => observabilitySnapshot({ busy: live, status: { phase: live ? 'responding' : 'ready' },
  lines: [{ id: 1, kind: 'user', text: '```neo\n<button>user</button>\n```' }, { id: 2, kind: 'assistant', live, text }] })

test('one reply streams into a visual with wrapping text, responsive height and isolated interaction', async () => {
  const start = 'Start\n\n```neo right\n<style>svg{width:100%}'
  let current = state(start, true)
  const fixture = await createObservabilityBrowser(() => current)
  const { page } = fixture
  page.setDefaultTimeout(8000)
  try {
    await page.addInitScript(() => {
      window.EventSource = class extends EventTarget { constructor() { super(); window.feed = this } close() {} }
    })
    await page.reload()
    const sync = async snapshot => {
      current = snapshot
      await page.evaluate(s => window.feed.dispatchEvent(new MessageEvent('sync', { data: JSON.stringify(s) })), snapshot)
    }
    const visual = page.locator('.inline-visual')
    const drawing = visual.locator('.visual-drawing')
    await drawing.locator('svg').waitFor()
    const sweep = () => drawing.evaluate(el => getComputedStyle(el, '::after').animationName)
    assert.equal(await sweep(), 'visual-sweep')
    assert.equal(await drawing.locator('path').evaluate(el => getComputedStyle(el).animationName), 'visual-sketch')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    assert.equal(await sweep(), 'none')
    assert.equal(await drawing.locator('path').evaluate(el => getComputedStyle(el).animationName), 'none')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await sync(state(opening, true))
    await visual.locator('.streaming iframe.ready').waitFor()
    assert.equal(await drawing.locator('svg').count(), 0)
    assert.equal(await sweep(), 'visual-sweep')
    const previous = await drawing.evaluate(el => getComputedStyle(el, '::after').transform)
    await page.waitForFunction(old => getComputedStyle(document.querySelector('.visual-drawing'), '::after').transform !== old, previous)
    const inner = page.frameLocator('.inline-visual iframe').frameLocator('iframe')
    assert.equal(await inner.locator('button').innerText(), 'Test')
    await inner.locator('button').evaluate(el => el.click())
    assert.equal(await inner.locator('button').innerText(), 'Test', 'preview handlers are inert')
    assert.equal(await page.locator('.user iframe').count(), 0)
    assert.doesNotMatch(await page.locator('.assistant').innerText(), /onclick|```neo/)
    await inner.locator('svg').evaluate(el => { window.initialDiagram = el })
    const extra = '<div id="tall" style="height:1060px">panel</div><script>document.querySelector("button").textContent="early"</script>'
    await sync(state(opening + extra, true))
    await inner.locator('#tall').waitFor({ state: 'attached' })
    assert.equal(await inner.locator('svg').evaluate(el => el === window.initialDiagram), true)
    assert.equal(await inner.locator('button').innerText(), 'Test', 'no script runs in a preview')
    await page.waitForFunction(() => document.querySelector('.inline-visual iframe').offsetHeight > 1060)
    assert.equal(await inner.locator('html').evaluate(el => el.scrollHeight > innerHeight), false)
    assert.equal(await sweep(), 'visual-sweep')
    await sync(state(reply, true))
    await drawing.waitFor({ state: 'detached' })
    await visual.locator('iframe.ready').waitFor()
    await inner.locator('body:not([inert]) button').click()
    await sync(state(reply))
    await page.locator('.visual-reply h2').waitFor()
    assert.equal(await inner.locator('button').innerText(), 'changed')
    assert.equal(await visual.evaluate(el => getComputedStyle(el).float), 'right')
    const widths = await page.locator('.visual-prose p').last().evaluate(p => {
      const range = document.createRange(); range.selectNodeContents(p)
      return [...range.getClientRects()].map(r => r.width)
    })
    assert.ok(Math.max(...widths) > widths[0] + 100, 'text returns to full width below the visual')
    assert.equal(await visual.locator('button').count(), 0)
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; document.documentElement.style.setProperty('--chrome-accent', '#5082ee') })
    await inner.locator('html[data-theme=dark]').waitFor({ state: 'attached' })
    assert.equal(await inner.locator('html').evaluate(el => getComputedStyle(el).getPropertyValue('--accent').trim()), '#5082ee')
    assert.equal(await inner.locator('button').innerText(), 'changed')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.inline-visual')).float === 'none')
    assert.ok(await visual.evaluate(el => el.offsetWidth <= innerWidth && el.offsetWidth === el.parentNode.clientWidth))
    await sync(state(start, true))
    await drawing.waitFor()
    await sync(state(start))
    await drawing.waitFor({ state: 'detached' })
    await visual.locator('.visual-notice').waitFor()
    await sync(state('Just text'))
    await visual.waitFor({ state: 'detached' })
    await page.waitForFunction(() => window.frames.length === 0)
    assert.deepEqual(fixture.errors, [])
  } finally { await fixture.close() }
})

test('historical diagrams render in opaque frames; host DOM, HTTP requests and frame navigation are blocked', async () => {
  const fixture = await createObservabilityBrowser(state('plain'))
  const { page, url } = fixture
  page.setDefaultTimeout(8000)
  try {
    const attempts = []
    await page.route('**/visual-denied*', route => { attempts.push(route.request().url()); return route.abort() })
    const target = url + 'visual-denied'
    const html = `<output id="probe">initial</output><script>
      try { top.document.title = 'host'; } catch { document.querySelector('output').value = 'isolated' }
      fetch('${target}').catch(()=>{});
      </script><img src="${target}"><button onclick="location.href='${target}'">navigate</button>`
    await page.route('**/api/state*', route => route.fulfill({ json: state('```neo left\n' + html + '\n```\n\nDone.') }))
    await page.reload()
    const inner = page.frameLocator('.inline-visual iframe').frameLocator('iframe')
    assert.equal(await inner.locator('output').innerText(), 'isolated')
    // Neither frame may become same-origin with its parent. 'null' alone is
    // insufficient: verify actual isolation as well as both fixed URL schemes.
    for (const frame of page.frames().filter(f => f !== page.mainFrame())) {
      assert.match(frame.url(), /^data:text\/html/)
      assert.deepEqual(await frame.evaluate(() => {
        const denied = read => { try { read(); return false } catch (e) { return e.name === 'SecurityError' } }
        return [self.origin, denied(() => parent.document), denied(() => top.document), denied(() => localStorage)]
      }), ['null', true, true, true])
    }
    await inner.locator('button').click()
    await page.waitForTimeout(250)
    assert.deepEqual(attempts, [])
    assert.notEqual(await page.title(), 'host')
  } finally { await fixture.close() }
})

for (const deviceScaleFactor of [2, 3]) {
  test(`mobile visual keeps its CSS viewport and bottom-right touch target at ${deviceScaleFactor}x`, async () => {
    const markup = `<div style="height:260px;display:grid;align-items:end;justify-items:end">
      <button onclick="this.textContent='selected'">Details</button></div>`
    const fixture = await createObservabilityBrowser(state('```neo\n' + markup + '\n```'), null, {
      viewport: { width: 400, height: 861 }, page: { isMobile: true, hasTouch: true, deviceScaleFactor },
    })
    const { page } = fixture
    page.setDefaultTimeout(6000)
    try {
      const panel = page.locator('.visual-panel')
      const inner = page.frameLocator('.inline-visual iframe').frameLocator('iframe')
      await panel.locator('iframe.ready').waitFor()
      await panel.scrollIntoViewIfNeeded()
      await page.waitForFunction(() => document.querySelector('.visual-panel').clientHeight === 260)
      const box = await panel.boundingBox()
      assert.ok(box.width > 300)
      assert.deepEqual(await inner.locator('html').evaluate(() => [innerWidth, innerHeight]), [Math.round(box.width), 260])
      // Use host screen coordinates, not a programmatic click inside the frame.
      await page.touchscreen.tap(box.x + box.width - 24, box.y + box.height - 15)
      await inner.getByText('selected').waitFor()
      await page.setViewportSize({ width: 980, height: 800 })
      await page.waitForFunction(() => document.querySelector('.visual-panel').clientWidth > 400)
      assert.equal(await inner.locator('html').evaluate(() => innerWidth), await panel.evaluate(el => el.clientWidth))
      assert.equal(await inner.locator('button').innerText(), 'selected')
    } finally { await fixture.close() }
  })
}
