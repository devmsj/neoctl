import test from 'node:test'
import assert from 'node:assert/strict'
import { checkpointPages } from '../src/checkpoint-pages.mjs'
import { createIncrementalMarkdown } from '../src/incremental-markdown.mjs'
import { marked } from '../src/markdown.mjs'

test('short checkpoints retain exact Markdown and whole safe blocks are paged without text loss', () => {
  const short = '## One\n- a\n- b\n'
  assert.deepEqual(checkpointPages(short), [{text:short, literal:false}])
  assert.deepEqual(checkpointPages(''), [])
  const text = Array.from({length:100},(_,i)=>`## H${i}\n\n- a\n- b\n\n\`\`\`js\nconst n=${i}\n\`\`\`\n\n`).join('')
  const pages = checkpointPages(text, 165)
  assert.ok(pages.length > 10 && pages.every(p => !p.literal && p.text.length <= 165))
  assert.equal(pages.map(p=>p.text).join(''), text)
  assert.equal(pages.map(p=>marked.parse(p.text)).join(''), marked.parse(text))
})

test('unusually long indivisible blocks remain readable in bounded literal pages, including CRLF and surrogate pairs', () => {
  const text = '# Start\r\n\r\n```js\r\n'+'a🙂b'.repeat(350)+'\r\n\r\n```\r\n\r\n# End\r\n'
  const pages = checkpointPages(text, 71)
  assert.ok(pages.some(p => p.literal) && !pages.at(-1).literal)
  assert.ok(pages.every(p => p.text.length <= 71 && !/[\uD800-\uDBFF]$/.test(p.text)))
  for (let i = 1; i < pages.length; i++) assert.ok(!(pages[i - 1].text.endsWith('\r') && pages[i].text.startsWith('\n')), 'CRLF is not split')
  assert.equal(pages.map(p=>p.text).join(''),text)
})

test('a backlogged live preview parses only recent complete blocks; giant unclosed chunks are shown as escaped text', () => {
  const md = createIncrementalMarkdown(s => marked.parse(s), {liveWindow:true})
  const text = Array.from({length:600},(_,i)=>`# Stage ${i}\n\n**body ${i}**\n\n`).join('')
  let {append,tail} = md.update(text)
  assert.match(append+tail,/Stage 599/); assert.doesNotMatch(append+tail,/Stage 0</)
  assert.ok(md.metrics.parsedChars < 1500)
  const literal = '```html\n' + '<long & invalid>'.repeat(1000)
  const replaced = md.update(literal)
  assert.ok(replaced.reset); assert.match(replaced.tail,/&lt;long &amp; invalid&gt;/); assert.doesNotMatch(replaced.tail,/<long/)
  assert.ok(replaced.tail.length < 4096)
})
