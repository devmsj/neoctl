import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

const shots = process.env.COMPACTION_SHOTS_DIR || join(tmpdir(), 'neo-compaction-markdown')
mkdirSync(shots, { recursive: true })

const section = i => [
  `## 阶段 ${i}：性能审计`,
  `- **现状审计**（用 \`temp/perf/sdk-audit.cjs\`）：第 ${i} 轮基线已记录`,
  '  - 子项：长会话滚动保持 *平稳*',
  '- **待办**：补齐浏览器测试',
  '',
  '```js',
  `const round = ${i}`,
  '```',
  '',
  `结论 ${i}：保持现有接口，不新增依赖。`,
  '',
].join('\n')
const summary = count => Array.from({ length: count }, (_, i) => section(i + 1)).join('\n')

test('streamed compaction summary renders as Markdown, incrementally and pinned to the bottom', async () => {
  const snapshot = observabilitySnapshot({ busy: true, status: { phase: 'compacting', compactionText: '', queryTiming: { version: 1, id: 'q', kind: 'query', status: 'running', elapsedMs: 5000 } }, lines: [{ id: 1, kind: 'tool', toolName: 'file_read', text: 'Old tool output', titleStatus: 'success' }] })
  const fixture = await createObservabilityBrowser(() => snapshot)
  try {
    const { page } = fixture
    await page.addInitScript(() => {
      window.EventSource = class extends EventTarget {
        constructor() { super(); window.compactionEvents = this; queueMicrotask(() => this.dispatchEvent(new Event('open'))) }
        close() {}
      }
      window.longTasks = []
      new PerformanceObserver(list => { for (const entry of list.getEntries()) window.longTasks.push(entry.duration) }).observe({ type: 'longtask', buffered: true })
    })
    await page.reload()
    await page.locator('.execution-signal[data-mode="compacting"]').waitFor()
    const emit = () => page.evaluate(value => window.compactionEvents.dispatchEvent(new MessageEvent('sync', { data: JSON.stringify(value) })), snapshot)
    const full = summary(150)
    assert.ok(full.length > 20000, String(full.length))
    // Count DOM writes to completed blocks: each finished block must be inserted once, never rebuilt.
    await page.evaluate(() => { window.longTasks.length = 0 })
    const steps = 80
    const started = Date.now()
    for (let i = 1; i <= steps; i++) {
      snapshot.status.compactionText = full.slice(0, Math.round(full.length * i / steps))
      await emit()
      if (i === 1) await page.locator('.compaction-observation .compaction-markdown').waitFor()
      if (i === 1) await page.evaluate(() => {
        window.blockRemovals = 0
        const blocks = document.querySelector('.compaction-observation .compaction-markdown-blocks')
        new MutationObserver(records => { for (const r of records) window.blockRemovals += r.removedNodes.length }).observe(blocks, { childList: true })
      })
      await page.waitForTimeout(15)
    }
    const preview = page.locator('.compaction-observation .compaction-markdown')
    await page.waitForFunction(() => document.querySelector('.compaction-observation .compaction-markdown')?.textContent.includes('结论 150'))
    const streamMs = Date.now() - started
    const facts = await page.evaluate(() => {
      const root = document.querySelector('.compaction-observation .compaction-markdown')
      const viewport = root.closest('.tool-observation-viewport')
      return {
        strong: root.querySelectorAll('strong').length, code: root.querySelectorAll(':not(pre) > code').length, li: root.querySelectorAll('li').length,
        h2: root.querySelectorAll('h2').length, pre: root.querySelectorAll('pre').length, rawStars: root.textContent.includes('**'),
        height: viewport.getBoundingClientRect().height, bottomGap: viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop,
        h2Size: parseFloat(getComputedStyle(root.querySelector('h2')).fontSize), bodySize: parseFloat(getComputedStyle(root.querySelector('li')).fontSize),
        removals: window.blockRemovals, longTasks: window.longTasks.slice(),
      }
    })
    console.log(`[compaction-markdown] streamed ${full.length} chars in ${steps} updates (${streamMs}ms wall), long tasks: ${JSON.stringify(facts.longTasks.map(Math.round))}`)
    assert.equal(facts.rawStars, false)
    assert.ok(facts.strong >= 300 && facts.code >= 150 && facts.li >= 450 && facts.h2 === 150 && facts.pre === 150, JSON.stringify(facts))
    assert.equal(facts.removals, 0, 'completed blocks are appended once, never re-rendered')
    assert.ok(facts.height <= 191, `preview keeps its fixed height: ${facts.height}`)
    assert.ok(facts.bottomGap <= 2, `preview follows the end of the summary: ${facts.bottomGap}`)
    assert.ok(facts.h2Size <= 14 && facts.h2Size >= facts.bodySize, JSON.stringify(facts))
    assert.ok(!facts.longTasks.some(duration => duration > 120), `no long main-thread task while streaming: ${facts.longTasks}`)
    // Screenshots of the live preview in both themes (shorter text, so the shot shows structure).
    snapshot.status.compactionText = ''
    await emit()
    snapshot.status.compactionText = section(1) + '\n' + section(2).split('```')[0]
    await emit()
    await page.waitForFunction(() => document.querySelector('.compaction-observation .compaction-markdown')?.textContent.includes('阶段 2'))
    for (const theme of ['light', 'dark']) {
      // The app's own theme switch (palette + appearance tokens), not just the attribute.
      await page.evaluate(theme => localStorage.setItem('neoctl-web.theme', theme), theme)
      await page.reload()
      await page.waitForFunction(() => document.querySelector('.compaction-observation .compaction-markdown')?.textContent.includes('阶段 2'))
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme)
      await page.waitForTimeout(400)
      await page.locator('.compaction-observation').screenshot({ path: join(shots, `stream-${theme}.png`) })
      await page.screenshot({ path: join(shots, `stream-page-${theme}.png`) })
    }
    assert.doesNotMatch(await preview.textContent(), /\*\*/)
    assert.deepEqual(fixture.errors, [])
  } finally { await fixture.close() }
})

test('compaction dialog shows the checkpoint summary as Markdown, raw text on demand', async () => {
  const body = summary(150) // 23k chars: one parse when the dialog opens
  const checkpoint = ['Internal continuation state from context compaction (manual).', 'This is not a user message.', '<compact_state>', body, '</compact_state>'].join('\n')
  const lines = [{ id: 1, kind: 'meta', text: 'compacted', compaction: { current: true, summary: body, continuationState: body, transcriptOffset: 0, createdAt: new Date().toISOString(), modelDriven: true, newWindowMessages: 2, preservedUserMessages: 1, charsFreed: 24000, imageCount: 0 } }]
  let detailRequests = 0
  const fixture = await createObservabilityBrowser(observabilitySnapshot({ lines }), async route => {
    if (new URL(route.request().url()).pathname !== '/api/compaction-detail') return false
    detailRequests++
    await route.fulfill({ json: { ok: true, createdAt: new Date().toISOString(), window: { messages: 2, userMessages: 1, historicalUserMessages: 1, pendingUserMessages: 0, images: 0, placeholderImages: 0, checkpointChars: checkpoint.length, otherMessages: 0 }, users: { items: [{ id: 'u1', status: 'historical', blocks: [{ type: 'text', text: '优化压缩摘要显示' }], modelText: '优化压缩摘要显示' }], start: 0, end: 1, total: 1 }, checkpoint: { text: checkpoint } } })
    return true
  })
  try {
    const { page } = fixture
    await page.locator('.compaction-context-bar').waitFor()
    assert.equal(detailRequests, 0, 'nothing is fetched or parsed before the dialog opens')
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => localStorage.setItem('neoctl-web.theme', theme), theme)
      await page.reload()
      await page.locator('.compaction-context-bar').waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme)
      await page.evaluate(() => {
        window.dialogLongTasks = []
        new PerformanceObserver(list => { for (const entry of list.getEntries()) window.dialogLongTasks.push(entry.duration) }).observe({ type: 'longtask' })
      })
      await page.locator('.compaction-context-bar').click()
      const modal = page.getByRole('dialog', { name: '压缩上下文详情', exact: true })
      const markdown = modal.locator('.compaction-checkpoint.compaction-markdown')
      await markdown.waitFor()
      const facts = await markdown.evaluate(root => ({
        strong: root.querySelectorAll('strong').length, code: root.querySelectorAll(':not(pre) > code').length, li: root.querySelectorAll('li').length,
        h2: root.querySelectorAll('h2').length, text: root.textContent, h2Size: parseFloat(getComputedStyle(root.querySelector('h2')).fontSize),
        align: getComputedStyle(root.querySelector('li')).textAlign, overflowY: getComputedStyle(root).overflowY,
      }))
      assert.ok(facts.strong >= 6 && facts.code >= 3 && facts.li >= 9 && facts.h2 === 150, JSON.stringify(facts))
      const opened = await page.evaluate(() => window.dialogLongTasks?.slice() || [])
      console.log(`[compaction-markdown] dialog ${theme}: long tasks while opening a ${body.length}-char checkpoint: ${JSON.stringify(opened.map(Math.round))}`)
      assert.ok(!opened.some(duration => duration > 150), String(opened))
      assert.doesNotMatch(facts.text, /\*\*|compact_state|Internal continuation/)
      assert.ok(facts.h2Size <= 14, String(facts.h2Size))
      assert.equal(facts.align, 'left')
      assert.equal(facts.overflowY, 'auto')
      await markdown.scrollIntoViewIfNeeded()
      await page.waitForTimeout(250)
      await modal.screenshot({ path: join(shots, `dialog-${theme}.png`) })
      // Raw view: the exact model text, plain.
      const toggle = modal.locator('.compaction-model-section[aria-label="续接检查点"] .compaction-raw-toggle')
      await toggle.click()
      assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
      assert.equal(await modal.locator('pre.compaction-checkpoint').textContent(), checkpoint)
      await toggle.click()
      await markdown.waitFor()
      await page.keyboard.press('Escape')
    }
    assert.deepEqual(fixture.errors, [])
  } finally { await fixture.close() }
})
