import test from 'node:test'
import assert from 'node:assert/strict'
import { searchView, searchViewSize, urlParts } from '../src/search-observation.mjs'

const line = (observation, extra = {}) => ({ id: 1, toolName: 'web_search', titleStatus: 'success', activity: { input: { query: 'agent memory' } }, observation, ...extra })

test('a search reads like a results page: query on top, then title, site and snippet per source', () => {
  const view = searchView(line({ results: [{ title: 'Memory overview', url: 'https://docs.langchain.com/oss/python/concepts/memory/overview', snippet: 'Short-term vs long-term memory.', published: '2025-03-02T10:00:00Z' }] }), 'completed')
  assert.equal(view.query, 'agent memory')
  assert.deepEqual(view.results[0], { title: 'Memory overview', url: 'https://docs.langchain.com/oss/python/concepts/memory/overview', host: 'docs.langchain.com', path: '…/memory/overview', snippet: 'Short-term vs long-term memory.', published: '2025-03-02' })
  assert.equal(searchViewSize(view), 1)
  assert.equal(searchView({ toolName: 'file_read' }, 'completed'), null)
})

test('older records (highlights + text, citation markdown) and summaries render the same way', () => {
  const view = searchView(line({ query: 'old', results: [{ title: 'T', url: 'https://example.com/a', highlights: ['**Snippet** text ([example.com](https://example.com/a))'], text: 'dup' }] }), 'completed')
  assert.equal(view.results[0].snippet, 'Snippet text')
  const summary = searchView(line({ summary: 'No citations, just prose.' }), 'completed')
  assert.equal(summary.summary, 'No citations, just prose.')
  assert.equal(searchViewSize(summary), 1)
})

test('a running search shows its query and progress; a failure shows the error', () => {
  const running = searchView(line(undefined, { titleStatus: undefined, live: true }), 'running')
  assert.equal(running.pending, true)
  assert.equal(searchViewSize(running), 1)
  const failed = searchView(line({ error: 'openai: HTTP 429' }, { titleStatus: 'failure', toolError: 'openai: HTTP 429' }), 'failed')
  assert.equal(failed.error, 'openai: HTTP 429')
  assert.deepEqual(urlParts('not a url'), { host: '', path: '' })
  assert.deepEqual(urlParts('https://www.example.com/'), { host: 'example.com', path: '' })
})
