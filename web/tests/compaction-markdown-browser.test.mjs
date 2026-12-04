import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'
import { emptyAppearance } from '../shared/appearance.mjs'

const shots = process.env.COMPACTION_SHOTS_DIR || join(tmpdir(), 'neo-compaction-markdown')
mkdirSync(shots, { recursive: true })

// Browser entries arrive asynchronously (including buffered navigation tasks). Attribute each task
// by its start timestamp, from the real action through the settled final paint, not by callback time.
async function measureFrom(page, eventName) {
  // On a freshly provisioned Windows runner the first CJK/fixed-width paint also builds the OS
  // font fallback cache. Measure that baseline separately using plain text, not the app or renderer.
  // The first actual Markdown packet, all 80 updates and the final layout remain inside the gate.
  const fontMs = await page.evaluate(async sampleText => {
    const start = performance.now()
    const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const sample = document.createElement('div')
    sample.setAttribute('aria-hidden', 'true')
    sample.style.cssText = 'position:fixed;left:1px;top:1px;pointer-events:none;background:white;color:black;z-index:99999'
    try {
      for (const family of ['system-ui', 'Consolas, monospace', 'Microsoft YaHei', 'Segoe UI', 'serif', 'Arial']) {
        for (const weight of [400, 600]) {
          const span = document.createElement('span')
          span.style.cssText = `font: ${weight} 13px ${family}`
          span.textContent = sampleText
          sample.append(span)
        }
      }
      document.body.append(sample)
      await document.fonts.ready
      sample.getBoundingClientRect()
      await paint()
    } finally { sample.remove() }
    await paint()
    return Math.round(performance.now() - start)
  }, '阶段 0123456789：性能审计 现状审计（用）：第 轮基线已记录 子项：长会话滚动保持 平稳 待办：补齐浏览器测试 结论 保持现有接口，不新增依赖。 temp/perf/sdk-audit.cjs')
  console.log(`[compaction-markdown] first font/layout sample (outside Markdown, no session data): ${fontMs}ms`)
  await page.evaluate(eventName => {
    window.measureObserver?.disconnect()
    window.operationTasks = []
    window.measureObserver = new PerformanceObserver(list => window.operationTasks.push(...list.getEntries()))
    window.measureObserver.observe({ type: 'longtask' })
    window.operationFrom = null
    // Exclude driver-side actionability polling, but include the event dispatch itself (also the
    // synchronous part of the first render). If the target event never fires this is a test failure.
    const target = eventName === 'sync' ? window.compactionEvents : document
    target.addEventListener(eventName, () => { window.operationFrom = performance.now() }, {capture:true, once:true})
    window.profileFrames = []
    if (PerformanceObserver.supportedEntryTypes.includes('long-animation-frame')) {
      window.frameObserver = new PerformanceObserver(list => window.profileFrames.push(...list.getEntries()))
      window.frameObserver.observe({type:'long-animation-frame'})
    }
  }, eventName)
}
async function measureTo(page) {
  const {tasks, frames} = await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const end = performance.now()
    await new Promise(resolve => setTimeout(resolve, 0))
    window.operationTasks.push(...window.measureObserver.takeRecords())
    window.measureObserver.disconnect()
    const start = window.operationFrom
    if (start === null) throw new Error('The measured event did not fire')
    const overlap = e => Math.max(0, Math.min(e.startTime + e.duration, end) - Math.max(e.startTime, start))
    window.profileFrames.push(...(window.frameObserver?.takeRecords() || []))
    window.frameObserver?.disconnect()
    return { tasks: window.operationTasks.map(overlap).filter(n => n > 0),
      frames: window.profileFrames.filter(e => overlap(e) > 100).slice(0, 4).map(e => ({
        start: Math.round(e.startTime - start), duration: Math.round(e.duration),
        render: Math.round(e.renderStart - start), style: Math.round(e.styleAndLayoutStart - start),
        scripts: e.scripts?.map(s => [s.invoker, s.sourceFunctionName, Math.round(s.duration), Math.round(s.forcedStyleAndLayoutDuration)]),
      })) }
  })
  if (tasks.some(n => n > 120)) console.log('[compaction-markdown] slow frame details:', JSON.stringify(frames))
  return tasks
}

// Use the same appearance source of truth as the app. The legacy theme-only storage key can
// be replaced by the full appearance config during an asynchronous reload.
function withAppearance(handle) {
  const config = emptyAppearance(); config.mode = 'light'
  return { config, async route(route) {
    if (new URL(route.request().url()).pathname === '/api/appearance') {
      await route.fulfill({json:{config,revision:'1'}}); return true
    }
    return handle ? handle(route) : false
  } }
}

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
  const appearance = withAppearance()
  const fixture = await createObservabilityBrowser(() => snapshot, appearance.route)
  try {
    const { page } = fixture
    await page.addInitScript(() => {
      window.EventSource = class extends EventTarget {
        constructor() { super(); window.compactionEvents = this; queueMicrotask(() => this.dispatchEvent(new Event('open'))) }
        close() {}
      }
    })
    await page.reload()
    await page.locator('.execution-signal[data-mode="compacting"]').waitFor()
    const emit = () => page.evaluate(value => window.compactionEvents.dispatchEvent(new MessageEvent('sync', { data: JSON.stringify(value) })), snapshot)
    const full = summary(150)
    assert.ok(full.length > 20000, String(full.length))
    await measureFrom(page, 'sync')
    const steps = 80
    const started = Date.now()
    for (let i = 1; i <= steps; i++) {
      snapshot.status.compactionText = full.slice(0, Math.round(full.length * i / steps))
      await emit()
      if (i === 1) await page.locator('.compaction-observation .compaction-markdown').waitFor()
      if (i === 1) await page.evaluate(() => {
        window.headingSeen = new Map()
        const blocks = document.querySelector('.compaction-observation .compaction-markdown-blocks')
        const track = node => { if (node.nodeName === 'H2') window.headingSeen.set(node.textContent, 1 + (window.headingSeen.get(node.textContent) || 0)) }
        for (const n of blocks.children) track(n)
        new MutationObserver(records => { for (const r of records) for (const n of r.addedNodes) track(n) }).observe(blocks, { childList: true })
      })
      await page.waitForTimeout(15)
    }
    const preview = page.locator('.compaction-observation .compaction-markdown')
    await page.waitForFunction(() => document.querySelector('.compaction-observation .compaction-markdown')?.textContent.includes('结论 150'))
    const longTasks = await measureTo(page)
    const streamMs = Date.now() - started
    const facts = await page.evaluate(() => {
      const root = document.querySelector('.compaction-observation .compaction-markdown')
      const viewport = root.closest('.tool-observation-viewport')
      return {
        strong: root.querySelectorAll('strong').length, code: root.querySelectorAll(':not(pre) > code').length, li: root.querySelectorAll('li').length,
        h2: root.querySelectorAll('h2').length, pre: root.querySelectorAll('pre').length, rawStars: root.textContent.includes('**'),
        height: viewport.getBoundingClientRect().height, bottomGap: Math.round(Math.abs(root.getBoundingClientRect().bottom - viewport.getBoundingClientRect().bottom)),
        h2Size: parseFloat(getComputedStyle(root.querySelector('h2')).fontSize), bodySize: parseFloat(getComputedStyle(root.querySelector('li')).fontSize),
        resident: root.querySelector('.compaction-markdown-blocks').childElementCount,
        seen: [...window.headingSeen.entries()],
      }
    })
    console.log(`[compaction-markdown] streamed ${full.length} chars in ${steps} updates (${streamMs}ms wall), long tasks: ${JSON.stringify(longTasks.map(Math.round))}`)
    assert.equal(facts.rawStars, false)
    assert.ok(facts.strong && facts.code && facts.li && facts.h2 && facts.pre, JSON.stringify(facts))
    assert.ok(facts.resident <= 24 && facts.h2 < 150, 'layout is bounded to the live window')
    assert.ok(facts.seen.length > facts.h2 && facts.seen.every(([,count]) => count === 1), 'even evicted sections were not rebuilt')
    assert.ok(facts.height <= 191, `preview keeps its fixed height: ${facts.height}`)
    assert.ok(facts.bottomGap <= 2, `preview follows the end of the summary: ${facts.bottomGap}`)
    assert.ok(facts.h2Size <= 14 && facts.h2Size >= facts.bodySize, JSON.stringify(facts))
    assert.ok(!longTasks.some(duration => duration > 120), `no long main-thread task while streaming: ${longTasks}`)
    // Screenshots of the live preview in both themes (shorter text, so the shot shows structure).
    snapshot.status.compactionText = ''
    await emit()
    snapshot.status.compactionText = section(1) + '\n' + section(2).split('```')[0]
    await emit()
    await page.waitForFunction(() => document.querySelector('.compaction-observation .compaction-markdown')?.textContent.includes('阶段 2'))
    for (const theme of ['light', 'dark']) {
      // The app's own theme switch (palette + appearance tokens), not just the attribute.
      appearance.config.mode = theme
      await page.reload()
      await page.waitForFunction(() => document.querySelector('.compaction-observation .compaction-markdown')?.textContent.includes('阶段 2'))
      await page.waitForFunction(t => document.documentElement.dataset.appearanceMode === t && document.documentElement.dataset.theme === t, theme)
      await page.waitForTimeout(400)
      await page.locator('.compaction-observation').screenshot({ path: join(shots, `stream-${theme}.png`) })
      await page.screenshot({ path: join(shots, `stream-page-${theme}.png`) })
    }
    assert.doesNotMatch(await preview.textContent(), /\*\*/)
    assert.deepEqual(fixture.errors, [])
  } finally { await fixture.close() }
})

test('compaction dialog shows the checkpoint summary as Markdown, raw text on demand', async () => {
  const body = summary(150) // 23k chars: only the visible page is parsed when the dialog opens
  const checkpoint = ['Internal continuation state from context compaction (manual).', 'This is not a user message.', '<compact_state>', body, '</compact_state>'].join('\n')
  const lines = [{ id: 1, kind: 'meta', text: 'compacted', compaction: { current: true, summary: body, continuationState: body, transcriptOffset: 0, createdAt: new Date().toISOString(), modelDriven: true, newWindowMessages: 2, preservedUserMessages: 1, charsFreed: 24000, imageCount: 0 } }]
  let detailRequests = 0
  const appearance = withAppearance(async route => {
    if (new URL(route.request().url()).pathname !== '/api/compaction-detail') return false
    detailRequests++
    await route.fulfill({ json: { ok: true, createdAt: new Date().toISOString(), window: { messages: 2, userMessages: 1, historicalUserMessages: 1, pendingUserMessages: 0, images: 0, placeholderImages: 0, checkpointChars: checkpoint.length, otherMessages: 0 }, users: { items: [{ id: 'u1', status: 'historical', blocks: [{ type: 'text', text: '优化压缩摘要显示' }], modelText: '优化压缩摘要显示' }], start: 0, end: 1, total: 1 }, checkpoint: { text: checkpoint } } })
    return true
  })
  const fixture = await createObservabilityBrowser(observabilitySnapshot({ lines }), appearance.route)
  try {
    const { page } = fixture
    await page.locator('.compaction-context-bar').waitFor()
    assert.equal(detailRequests, 0, 'nothing is fetched or parsed before the dialog opens')
    for (const theme of ['light', 'dark']) {
      appearance.config.mode = theme
      await page.reload()
      await page.locator('.compaction-context-bar').waitFor()
      await page.waitForFunction(t => document.documentElement.dataset.appearanceMode === t && document.documentElement.dataset.theme === t, theme)
      await measureFrom(page, 'click')
      await page.locator('.compaction-context-bar').click()
      const modal = page.getByRole('dialog', { name: '压缩上下文详情', exact: true })
      const markdown = modal.locator('.compaction-checkpoint.compaction-markdown')
      await markdown.waitFor()
      const opened = await measureTo(page)
      const facts = await markdown.evaluate(root => ({
        strong: root.querySelectorAll('strong').length, code: root.querySelectorAll(':not(pre) > code').length, li: root.querySelectorAll('li').length,
        h2: root.querySelectorAll('h2').length, text: root.textContent, h2Size: parseFloat(getComputedStyle(root.querySelector('h2')).fontSize),
        align: getComputedStyle(root.querySelector('li')).textAlign, overflowY: getComputedStyle(root).overflowY,
      }))
      assert.ok(facts.strong >= 6 && facts.code >= 3 && facts.li >= 9 && facts.h2 > 0 && facts.h2 < 150, JSON.stringify(facts))
      console.log(`[compaction-markdown] dialog ${theme}: long tasks while opening a ${body.length}-char checkpoint: ${JSON.stringify(opened.map(Math.round))}`)
      assert.ok(!opened.some(duration => duration > 150), String(opened))
      assert.doesNotMatch(facts.text, /\*\*|compact_state|Internal continuation/)
      assert.ok(facts.h2Size <= 14, String(facts.h2Size))
      assert.equal(facts.align, 'left')
      assert.equal(facts.overflowY, 'auto')
      await markdown.scrollIntoViewIfNeeded()
      await page.waitForTimeout(250)
      await modal.screenshot({ path: join(shots, `dialog-${theme}.png`) })
      // Every heading remains available in document order; paging does not fetch again.
      const pager = modal.getByRole('navigation', { name: '检查点分页' })
      const next = pager.getByRole('button', { name: '下一页' })
      const headings = [], callsBeforePaging = detailRequests
      for (;;) {
        headings.push(...await markdown.locator('h2').allTextContents())
        if (await next.isDisabled()) break
        await next.click()
      }
      assert.deepEqual(headings, Array.from({length:150}, (_,i) => '阶段 '+(i+1)+'：性能审计'))
      assert.match(await markdown.textContent(), /结论 150/)
      assert.equal(detailRequests, callsBeforePaging)
      await pager.getByRole('button', { name: '上一页' }).click()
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
