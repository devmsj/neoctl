import test from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserAdapter, createSessionClient } from '../src/session-client.mjs'

class FakeStream extends EventTarget {
  constructor(url) { super(); this.url = url; this.closed = false }
  close() { this.closed = true }
  emit(type, data) { this.dispatchEvent(new MessageEvent(type, { data })) }
}

function setup({ tabId = 'tab-1', sessionId = '', observed = '' } = {}) {
  const streams = [], saved = [], log = [], frames = []
  let ids = 0
  const view = { observed }
  const adapter = createBrowserAdapter({
    resolve: value => `/base${value}`,
    request: async (input, init) => ({ input, init }),
    events: url => { const stream = new FakeStream(url); streams.push(stream); return stream },
    origin: () => 'http://neo.test',
  })
  const handler = name => (...args) => log.push([name, ...args])
  const client = createSessionClient({
    adapter, tabId, sessionId,
    createTabId: () => `tab-new-${++ids}`,
    persist: binding => saved.push({ ...binding }),
    observedTaskId: () => view.observed,
    schedule: callback => { frames.push(callback); return frames.length },
    cancel: handle => { frames[handle - 1] = null },
    on: {
      connecting: handler('connecting'), disconnected: handler('disconnected'), open: handler('open'), error: handler('error'),
      sync: handler('sync'), delta: handler('delta'), 'model.speed': handler('model.speed'),
      'fast-mode.fallback': handler('fast-mode.fallback'), 'terminal.output': handler('terminal.output'), 'session.deleted': handler('session.deleted'),
    },
  })
  const paint = () => { const pending = frames.splice(0); for (const callback of pending) callback?.() }
  return { client, streams, saved, log, view, paint }
}

test('scoped URLs carry the binding and mark only observed-view endpoints', async () => {
  const { client, view } = setup({ sessionId: 's-1' })
  assert.equal(client.url('/api/state'), '/base/api/state?tabId=tab-1&sessionId=s-1')
  assert.equal(client.url('/api/images/a.png?preview=1#x'), '/base/api/images/a.png?preview=1&tabId=tab-1&sessionId=s-1#x')
  view.observed = 'task-7'
  assert.equal(client.url('/events'), '/base/events?tabId=tab-1&sessionId=s-1&observe=task-7')
  assert.equal(client.url('/api/submit'), '/base/api/submit?tabId=tab-1&sessionId=s-1&observe=task-7')
  assert.equal(client.url('/api/queue/send-now'), '/base/api/queue/send-now?tabId=tab-1&sessionId=s-1&observe=task-7')
  assert.equal(client.url('/api/tools'), '/base/api/tools?tabId=tab-1&sessionId=s-1')
  assert.deepEqual(await client.request('/api/state', { method: 'GET' }), { input: '/base/api/state?tabId=tab-1&sessionId=s-1&observe=task-7', init: { method: 'GET' } })
})

test('a fresh scope adopts the first session; a bound one rejects others until rebound', () => {
  const { client, saved } = setup()
  assert.equal(client.sessionChangeAllowed, true)
  assert.equal(client.acceptsSession('s-1'), true)
  client.rememberSession({ sessionId: 's-1' }, client.sessionChangeAllowed)
  assert.equal(client.sessionId, 's-1')
  assert.equal(client.sessionChangeAllowed, false)
  assert.equal(client.acceptsSession('s-2'), false)
  assert.equal(client.acceptsSession(''), true)
  client.rememberSession({ sessionId: 's-2' }, client.sessionChangeAllowed)
  assert.equal(client.sessionId, 's-1', 'a stale snapshot never moves a bound scope')
  client.rememberSession({ sessionId: 's-2' }, true)
  assert.equal(client.sessionId, 's-2')
  client.bindSession('s-3')
  assert.deepEqual(saved, [{ tabId: 'tab-1', sessionId: 's-1' }, { tabId: 'tab-1', sessionId: 's-2' }, { tabId: 'tab-1', sessionId: 's-3' }])
})

test('a new scope can be rolled back to the previous binding', () => {
  const { client, saved } = setup({ sessionId: 's-1' })
  const previous = client.startNewScope()
  assert.deepEqual(previous, { tabId: 'tab-1', sessionId: 's-1' })
  assert.equal(client.tabId, 'tab-new-1')
  assert.equal(client.sessionId, '')
  assert.equal(client.sessionChangeAllowed, true)
  client.restore(previous)
  assert.equal(client.tabId, 'tab-1')
  assert.equal(client.sessionId, 's-1')
  assert.equal(client.sessionChangeAllowed, false)
  client.clearSession()
  assert.deepEqual(saved.at(-1), { tabId: 'tab-1', sessionId: '' })
  assert.equal(setup({ tabId: '' }).client.tabId, 'tab-new-1')
})

test('the first snapshot applies at once; later ones coalesce to the newest before paint', () => {
  const { client, streams, log, paint } = setup({ sessionId: 's-1' })
  client.connect()
  const [stream] = streams
  assert.equal(stream.url, '/base/events?tabId=tab-1&sessionId=s-1')
  stream.emit('open')
  stream.emit('sync', 'first')
  stream.emit('sync', 'second')
  stream.emit('sync', 'third')
  assert.deepEqual(log.slice(1), [['open'], ['sync', 'first', { fallback: true }]])
  paint()
  assert.deepEqual(log.at(-1), ['sync', 'third', { fallback: false }])
  assert.equal(log.filter(entry => entry[0] === 'sync').length, 2)
})

test('ordered events land after a waiting snapshot; others do not force it', () => {
  const { client, streams, log, paint } = setup()
  client.connect()
  const [stream] = streams
  stream.emit('sync', 'first')
  stream.emit('sync', 'queued')
  stream.emit('model.speed', 'speed')
  stream.emit('session.deleted', 'deleted')
  assert.deepEqual(log.slice(-2), [['model.speed', 'speed'], ['session.deleted', 'deleted']])
  stream.emit('delta', 'd1')
  assert.deepEqual(log.slice(-2), [['sync', 'queued', { fallback: false }], ['delta', 'd1']])
  stream.emit('sync', 'again')
  stream.emit('terminal.output', 't1')
  assert.deepEqual(log.slice(-2), [['sync', 'again', { fallback: false }], ['terminal.output', 't1']])
  stream.emit('sync', 'before-error')
  stream.emit('error')
  assert.deepEqual(log.slice(-2), [['sync', 'before-error', { fallback: false }], ['error']])
  paint()
  assert.equal(log.filter(entry => entry[1] === 'before-error').length, 1, 'a flushed snapshot is not applied twice')
})

test('reconnecting replaces the stream; replaced-stream events that must be current are dropped', () => {
  const { client, streams, log } = setup()
  client.connect()
  client.connect()
  const [old, current] = streams
  assert.equal(old.closed, true)
  assert.deepEqual(log.filter(entry => entry[0] === 'connecting').length, 2)
  old.emit('model.speed', 'old-speed')
  old.emit('fast-mode.fallback', 'old-fallback')
  current.emit('model.speed', 'new-speed')
  assert.deepEqual(log.filter(entry => entry[0] === 'model.speed'), [['model.speed', 'new-speed']])
  assert.equal(log.some(entry => entry[0] === 'fast-mode.fallback'), false)
  // A replaced stream's first snapshot cannot return the view to the main agent.
  old.emit('sync', 'old-first')
  assert.deepEqual(log.at(-1), ['sync', 'old-first', { fallback: false }])
})

test('disconnect notifies and drops a waiting snapshot; dispose is silent', () => {
  const { client, streams, log, paint } = setup()
  client.connect()
  streams[0].emit('sync', 'first')
  streams[0].emit('sync', 'waiting')
  client.disconnect()
  paint()
  assert.equal(log.some(entry => entry[1] === 'waiting'), false)
  assert.deepEqual(log.at(-1), ['disconnected'])
  client.connect()
  client.dispose()
  assert.equal(streams[1].closed, true)
  assert.deepEqual(log.at(-1), ['connecting'])
})
