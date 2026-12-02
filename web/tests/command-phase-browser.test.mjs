// Run after npm run build. Uses real Edge with read-only mocked API data.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

// A command observation reads like a terminal in every phase: a plain prompt line (no card, no icons), the output,
// a cursor only while it runs, and the caret color for the outcome.
for (const theme of ['dark', 'light']) {
  test(`${theme}: command observations read like a terminal in every phase`, async () => {
    let phase = 'queued'
    const command = 'node tests/example.test.mjs'
    const snapshot = () => observabilitySnapshot({ busy: true, status: { phase: 'running_tools' }, lines: [
      { id: 'command', kind: 'tool', toolName: 'terminal_run', toolUseId: 'command-call', live: true,
        activity: { phase, input: { cmd: command } }, observation: { stdout: 'visible output' } },
    ] })
    const fixture = await createObservabilityBrowser(snapshot)
    try {
      const { page } = fixture
      await page.addInitScript(value => localStorage.setItem('neoctl-web.theme', value), theme)
      for (const value of ['queued', 'generating', 'running', 'completed', 'failed', 'interrupted']) {
        phase = value
        await page.reload()
        await page.locator('.tool-activity-row').waitFor()
        await page.locator('.tool-activity-row').click()
        const observation = page.locator('.is-pinned')
        const prompt = observation.locator('.tv-prompt')
        await prompt.waitFor()
        assert.equal(await prompt.locator('.tv-cmd').innerText(), command)
        assert.equal(await observation.locator('svg').count(), 0, 'no icons inside the terminal')
        assert.equal(await observation.locator('.tv-out .tv-cursor').count(), value === 'running' ? 1 : 0, `${value}: cursor only while running`)
        assert.equal(await observation.locator('.tv-cmd .tv-cursor').count(), value === 'generating' ? 1 : 0, `${value}: a command being written ends in the cursor`)
        assert.equal(await page.locator('.tool-activity-row > .activity-icon').count(), 1, 'keep the consistent tool-row icon')
        assert.equal((await observation.innerText()).includes('visible output'), value !== 'generating', value)
        // A plain line pinned to the top like a file header: page background, no card chrome.
        const style = await prompt.evaluate(el => {
          const s = getComputedStyle(el), probe = document.createElement('div')
          probe.style.background = 'var(--bg)'; document.body.append(probe)
          const page = getComputedStyle(probe).backgroundColor; probe.remove()
          return { position: s.position, top: s.top, pageBackground: s.backgroundColor === page, padding: s.padding, border: s.borderTopWidth }
        })
        assert.deepEqual(style, { position: 'sticky', top: '0px', pageBackground: true, padding: '0px', border: '0px' }, `${theme}/${value}`)
      }
      assert.deepEqual(fixture.errors, [])
    } finally { await fixture.close() }
  })
}
