import test from 'node:test'
import assert from 'node:assert/strict'
import { createVisualParser } from '../src/visual-markdown.mjs'

const fence = '```neo right\n<svg></svg>\n```'
test('visual fences preserve adjacent Markdown, order, CRLF and placement', () => {
  const text = `# One\n\n${fence}\n*two*\n~~~neo left\n<div/>\n~~~\n\n\`\`\`neo\nthree\n\`\`\``
  const parts = createVisualParser()(text.replaceAll('\n', '\r\n'), false)
  assert.deepEqual(parts.map(p => p.placement ?? p.text), ['# One\r\n\r\n', 'right', '*two*\r\n', 'left', 'block'])
  assert.deepEqual(parts.filter(p => p.placement).map(p => p.source), ['<svg></svg>', '<div/>', 'three'])
})

test('only top-level dedicated fences execute, not ordinary code, quotes, examples, lists or HTML', () => {
  for (const text of [fence.replace('neo right','html'), fence.replace('right','unknown'), `\`\`\`\`markdown\n${fence}\n\`\`\`\``,
    fence.replace(/^/gm, '> '), fence.replace(/^/gm, '    '), '- nested\n' + fence.replace(/^/gm, '  '), '<pre>\n' + fence + '\n</pre>']) {
    assert.deepEqual(createVisualParser()(text, false), [{ text, key: 0, live: false }])
  }
})

test('streaming never executes an unfinished fence; only a complete closing line commits', () => {
  const parse = createVisualParser()
  for (let i = 1; i <= fence.length; i++) {
    const part = parse(fence.slice(0, i), true)[0]
    assert.equal(part.source, undefined)
    if (i > fence.indexOf('\n')) assert.equal(part.pending, true)
  }
  const [first] = parse(fence + '\n', true)
  assert.equal(first.source, '<svg></svg>')
  assert.equal(parse(fence + '\nafter', false)[0], first)
  assert.equal(parse('replacement', false)[0].text, 'replacement')
  assert.equal(parse(fence, false)[0].source, '<svg></svg>')
})

test('an interrupted or oversized visual never runs and later prose is preserved', () => {
  const [incomplete] = createVisualParser()(fence.slice(0,-1), false)
  assert.ok(incomplete.error); assert.equal(incomplete.source, undefined)
  const [large, next] = createVisualParser()(fence.replace('<svg></svg>', 'x'.repeat(100000)) + '\nOK', false)
  assert.ok(large.error); assert.equal(next.text, 'OK')
  const many = createVisualParser()(Array(9).fill(fence).join('\n'), false)
  assert.ok(many.at(-1).error)
})
