import assert from 'node:assert/strict'
import test from 'node:test'
import { performance } from 'node:perf_hooks'
import { marked } from '../src/markdown.mjs'
import { createBlockScanner, createIncrementalMarkdown, createRenderThrottle, normalizeBlockMarkdown, splitContinuationState } from '../src/incremental-markdown.mjs'

const render = text => marked.parse(text)

const section = i => [
  `## 阶段 ${i}`,
  '',
  `- **现状审计**（用 \`temp/perf/sdk-audit.cjs\`）：第 ${i} 轮`,
  '  - 子项：保持 *原样* 输出',
  '- 第二项',
  '',
  '- 松散列表的下一项',
  '',
  '```js',
  `const value = ${i}`,
  '',
  'console.log(value)',
  '```',
  '',
  '1. 有序一',
  '2. 有序二',
  '',
  '> 引用说明',
  '',
  '| 列 | 值 |',
  '| --- | --- |',
  `| a | ${i} |`,
  '',
  `普通段落 ${i}，包含 [链接](https://example.com/${i}) 与 \`code\`。`,
  '紧随的一行。',
  '',
].join('\n')
const sample = (count) => Array.from({ length: count }, (_, i) => section(i + 1)).join('\n')

function stream(text, sizes) {
  const md = createIncrementalMarkdown(render)
  let html = '', tail = '', at = 0, i = 0
  while (at < text.length) {
    at = Math.min(text.length, at + sizes[i++ % sizes.length])
    const result = md.update(text.slice(0, at))
    if (result.reset) html = ''
    html += result.append
    tail = result.tail
  }
  return { html: html + tail, md }
}

test('streamed chunks render exactly like parsing the whole text at once', () => {
  const text = sample(6)
  const expected = render(normalizeBlockMarkdown(text))
  for (const sizes of [[1], [7, 3, 19], [64], [text.length]]) assert.equal(stream(text, sizes).html, expected, `chunk sizes ${sizes}`)
  const html = stream(text, [11]).html
  assert.match(html, /<strong>现状审计<\/strong>/)
  assert.match(html, /<code>temp\/perf\/sdk-audit\.cjs<\/code>/)
  assert.match(html, /<li>/)
  assert.doesNotMatch(html.replace(/<pre>[\s\S]*?<\/pre>/g, ''), /\*\*/)
})

test('never splits inside fences, display math or a loose list', () => {
  const scanner = createBlockScanner()
  const fenced = 'intro\n\n```\na\n\nb\n```\n'
  assert.equal(scanner.scan(fenced), 'intro\n\n'.length)
  assert.equal(scanner.scan(fenced + '\nafter\n'), fenced.length + 1)
  const math = createBlockScanner()
  assert.equal(math.scan('$$\nx\n\ny\n$$\n'), 0)
  const loose = createBlockScanner()
  assert.equal(loose.scan('- a\n\n- b\n\n  continued\n\n- c\n'), 0)
  assert.equal(loose.scan('- a\n\n- b\n\n  continued\n\n- c\n\nnext\n'), '- a\n\n- b\n\n  continued\n\n- c\n\n'.length)
  // A heading interrupts anything at column 0; an incomplete line is never a boundary.
  const heading = createBlockScanner()
  assert.equal(heading.scan('para\n# Head'), 0)
  assert.equal(heading.scan('para\n# Head\n'), 5)
})

test('wrapper tags do not swallow the Markdown that follows them', () => {
  const text = 'Preamble line.\n<compact_state>\n- **目标**：完成\n</compact_state>'
  assert.deepEqual(splitContinuationState(text), { preamble: 'Preamble line.', body: '- **目标**：完成', after: '' })
  assert.deepEqual(splitContinuationState('plain **summary**'), { preamble: '', body: 'plain **summary**', after: '' })
  assert.equal(normalizeBlockMarkdown('<summary>\n- **a**\n</summary>\n```\n<keep>\n```'), '\n- **a**\n\n```\n<keep>\n```')
  const html = stream('<summary>\n- **a**\n</summary>\n', [3]).html
  assert.match(html, /<li><strong>a<\/strong><\/li>/)
  assert.doesNotMatch(html, /summary/)
})

test('a non-append edit starts over', () => {
  const md = createIncrementalMarkdown(render)
  md.update('# One\n\nbody\n\nmore')
  const result = md.update('# Two\n\nbody')
  assert.equal(result.reset, true)
  assert.equal(result.append + result.tail, render('# Two\n\nbody'))
})

test('long summaries parse each completed block once; per-update work stays bounded', () => {
  const text = sample(90)
  assert.ok(text.length > 20000, String(text.length))
  const chunk = 40
  const started = performance.now()
  const { md } = stream(text, [chunk])
  const incrementalMs = performance.now() - started
  const updates = Math.ceil(text.length / chunk)
  // Every char is committed once; the re-parsed tail is at most one section per update.
  assert.equal(md.metrics.stableChars + (text.length - md.committed), text.length)
  assert.ok(md.metrics.parsedChars < text.length + updates * section(99).length, JSON.stringify(md.metrics))
  let fullMs = 0
  for (let i = 0; i < 5; i++) { const t = performance.now(); render(text); fullMs += performance.now() - t }
  fullMs /= 5
  const perUpdate = incrementalMs / updates
  console.log(`[incremental-markdown] ${text.length} chars, ${updates} updates: full parse ${fullMs.toFixed(2)}ms, incremental ${perUpdate.toFixed(3)}ms/update (${incrementalMs.toFixed(1)}ms total); naive re-parse would cost ~${(fullMs * updates / 2).toFixed(0)}ms`)
  assert.ok(perUpdate < fullMs, `incremental ${perUpdate}ms/update vs full ${fullMs}ms`)
})

test('render throttle: leading run, coalesced trailing run, adaptive interval, flush and dispose', () => {
  let clock = 0, runs = 0, cost = 0
  const timers = new Map(); let ids = 0
  const throttle = createRenderThrottle(() => { runs++; clock += cost }, {
    interval: 100, maxInterval: 400, now: () => clock,
    setTimer: (fn, delay) => { timers.set(++ids, { fn, at: clock + delay }); return ids },
    clearTimer: id => timers.delete(id),
  })
  const advance = ms => {
    clock += ms
    for (const [id, timer] of [...timers]) if (timer.at <= clock) { timers.delete(id); timer.fn() }
  }
  throttle.request(); assert.equal(runs, 1)
  throttle.request(); throttle.request(); assert.equal(runs, 1); assert.equal(throttle.pending, true)
  advance(99); assert.equal(runs, 1)
  advance(1); assert.equal(runs, 2)
  cost = 80 // slow render: next interval stretches to 4x, capped at maxInterval
  advance(100); throttle.request(); assert.equal(runs, 3)
  throttle.request(); advance(200); assert.equal(runs, 3)
  advance(40); assert.equal(runs, 4)
  cost = 0
  throttle.request(); assert.equal(throttle.pending, true)
  throttle.flush(); assert.equal(runs, 5); assert.equal(throttle.pending, false)
  throttle.request(); throttle.dispose(); advance(1000); assert.equal(runs, 5)
})
