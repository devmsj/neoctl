import test from 'node:test'
import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

const observation = { results: [
  { title: 'Memory overview', url: 'https://docs.example.dev/concepts/memory', snippet: 'Explains short-term vs long-term memory.', published: '2026-10-02' },
  { title: 'Agent design notes', url: 'https://blog.example.org/agents' },
] }
const line = { id: 's', kind: 'tool', toolName: 'web_search', toolUseId: 'ws', live: true, text: '', activity: { phase: 'running', input: { description: '调研', query: 'agent memory' } }, observation }

test('live search preview stays visible while activity is paused (disconnected) and reads as query, sources, snippets', async () => {
  const f = await createObservabilityBrowser(observabilitySnapshot({ busy: true, status: { phase: 'tool' }, lines: [{ id: 'u', kind: 'user', text: 'q' }, line] }))
  try {
    const obs = f.page.locator('.tool-observation.is-main')
    await obs.locator('.so-query').waitFor()
    await f.page.waitForTimeout(500)
    // Paused activity must not freeze the entrance animation at its invisible first frame.
    assert.equal(await obs.locator('.observation-swap').evaluate(el => getComputedStyle(el).opacity), '1')
    assert.equal(await obs.locator('.so-query').innerText(), 'agent memory')
    assert.deepEqual(await obs.locator('.so-host').allInnerTexts(), ['docs.example.dev', 'blog.example.org'])
    assert.equal(await obs.locator('.so-snippet').count(), 1)
    assert.equal(await obs.locator('.so-title[href]').count(), 0, 'live preview is not interactive')
    const text = await obs.innerText()
    assert.doesNotMatch(text, /·|调研/)
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})
