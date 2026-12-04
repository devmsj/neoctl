import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionTransport } from '../src/session-transport.mjs'

test('transport resolves host-relative paths once and passes resolved URLs through', async () => {
  const calls = []
  const transport = createSessionTransport({
    resolve: path => `/base${path}`,
    request: async (url, init) => { calls.push([url, init?.method]); return { ok: true } },
    origin: () => 'http://host.test',
  })
  await transport.fetch('/api/state?tabId=a', { method: 'GET' })
  await transport.request('/base/api/history?tabId=a')
  assert.deepEqual(calls, [['/base/api/state?tabId=a', 'GET'], ['/base/api/history?tabId=a', undefined]])
  assert.equal(transport.origin(), 'http://host.test')
})

test('transport href resolves only host-relative media and links', () => {
  const transport = createSessionTransport({ resolve: path => `/base${path}` })
  assert.equal(transport.href('/api/local-images/x.png'), '/base/api/local-images/x.png')
  assert.equal(transport.href('https://example.com/a.png'), 'https://example.com/a.png')
  assert.equal(transport.href('data:image/png;base64,AA'), 'data:image/png;base64,AA')
  assert.equal(transport.href(''), '')
  assert.equal(transport.href(undefined), undefined)
})
