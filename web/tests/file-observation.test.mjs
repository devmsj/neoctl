import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileObservation, fileObservationSize, searchHighlighter, splitPath } from '../src/file-observation.mjs'
import { activityContent } from '../src/tool-activity.mjs'

const line = (toolName, input = {}, extra = {}) => ({ id: 1, kind: 'tool', toolName, activity: { phase: extra.titleStatus ? 'completed' : 'running', input }, ...extra })

test('a running file tool never shows its purpose in the observation', () => {
  for (const toolName of ['file_read', 'file_list', 'file_search', 'file_edit', 'file_write']) {
    const view = activityContent(line(toolName, { description: '读取配置', path: 'C:\\repo\\a.ts', query: 'x' }, { live: true, text: '目的：读取配置' }))
    assert.ok(!JSON.stringify(view).includes('读取配置'), `${toolName} observation repeats the purpose`)
  }
  // Generic tools: a call line's purpose text is not observation content either.
  assert.equal(activityContent(line('custom_plugin', { description: 'p' }, { live: true, text: '目的：p' })).text, '')
  assert.equal(activityContent(line('custom_plugin', {}, { titleStatus: 'success', text: 'plugin result' })).text, 'plugin result')
})

test('read rows carry real line numbers and the file header data', () => {
  const view = fileObservation(line('file_read', { path: 'x' }, { titleStatus: 'success', observation: { path: 'C:\\repo\\src\\a.ts', startLine: 9, endLine: 10, totalLines: 40, content: '9\tconst a = 1\n10\t\treturn a' } }), 'completed')
  assert.deepEqual(view.rows, [{ n: 9, text: 'const a = 1' }, { n: 10, text: '\treturn a' }])
  assert.deepEqual(view.range, { start: 9, end: 10, total: 40 })
  assert.equal(view.pending, false)
  assert.deepEqual(splitPath(view.path), { name: 'a.ts', dir: 'C:\\repo\\src' })
  const running = fileObservation(line('file_read', { path: 'C:\\repo\\b.ts' }), 'running')
  assert.equal(running.pending, true)
  assert.equal(running.path, 'C:\\repo\\b.ts', 'the header shows the file before its content arrives')
  assert.equal(fileObservationSize(running), 0)
})

test('search groups by file, marks context, and inserts a gap between distant hits', () => {
  const view = fileObservation(line('file_search', { query: 'needle' }, { titleStatus: 'success', observation: { query: 'needle', path: 'C:\\repo', matches: 2, files: [{ file: 'src\\a.ts', lines: ['1-a', '2:needle', '9:needle'] }] } }), 'completed')
  assert.equal(view.files.length, 1)
  assert.equal(view.files[0].name, 'a.ts')
  assert.deepEqual(view.files[0].rows.map(row => [row.kind, row.n]), [['context', 1], ['match', 2], ['gap', undefined], ['match', 9]])
})

test('list entries parse indentation, directories and sizes', () => {
  const view = fileObservation(line('file_list', {}, { titleStatus: 'success', observation: { path: 'C:\\repo', type: 'directory', files: 2, dirs: 1, entries: ['src/', '  my file.ts  1.2KB', 'README.md  20B'] } }), 'completed')
  assert.deepEqual(view.entries, [
    { name: 'src', type: 'directory', depth: 0, size: undefined },
    { name: 'my file.ts', type: 'file', depth: 1, size: '1.2KB' },
    { name: 'README.md', type: 'file', depth: 0, size: '20B' },
  ])
  assert.deepEqual(view.counts, { files: 2, dirs: 1 })
})

test('writes number the streamed content from line 1 and cap long drafts', () => {
  const draft = fileObservation(line('file_write', { path: 'a.txt', content: 'x\ny\n' }), 'generating')
  assert.equal(draft.draft, true)
  assert.deepEqual(draft.rows.map(row => [row.n, row.text]), [[1, 'x'], [2, 'y']])
  const long = fileObservation(line('file_write', { path: 'a.txt', content: Array.from({ length: 450 }, (_, i) => `l${i}`).join('\n') }), 'generating')
  assert.equal(long.rows.length, 400)
  assert.equal(long.more, 50)
})

test('edits diff by line: unchanged lines are context, removals keep old numbers', () => {
  const view = fileObservation(line('file_edit', { path: 'a.css', oldString: 'a\nkeep\nb', newString: 'A\nkeep\nb\nc' }, { titleStatus: 'success', observation: { path: 'a.css', replacements: 1, startLines: [10] } }), 'completed')
  assert.deepEqual(view.rows.map(row => [row.kind, row.n, row.text]), [
    ['del', 10, 'a'], ['add', 10, 'A'], ['same', 11, 'keep'], ['same', 12, 'b'], ['add', 13, 'c'],
  ])
})

test('failed edits keep the attempted change and surface the error', () => {
  const view = fileObservation(line('file_edit', { path: 'a.ts', oldString: 'a', newString: 'b' }, { kind: 'error', titleStatus: 'failure', toolError: 'String to replace not found in file.' }), 'failed')
  assert.equal(view.error, 'String to replace not found in file.')
  assert.equal(view.rows.length, 2)
})

test('search highlighting follows ripgrep case rules and tolerates non-JS patterns', () => {
  const smart = searchHighlighter('needle')
  assert.deepEqual(smart('A Needle and needle'), [{ text: 'A ' }, { text: 'Needle', hit: true }, { text: ' and ' }, { text: 'needle', hit: true }])
  assert.deepEqual(searchHighlighter('Needle')('needle Needle'), [{ text: 'needle ' }, { text: 'Needle', hit: true }], 'an uppercase letter makes smart case sensitive')
  assert.deepEqual(searchHighlighter('a.b', { fixedStrings: true })('axb a.b'), [{ text: 'axb ' }, { text: 'a.b', hit: true }])
  assert.equal(searchHighlighter('(?<!x'), null)
  assert.deepEqual(searchHighlighter('x*')('ab'), [{ text: 'ab' }], 'zero-length matches never loop')
})
