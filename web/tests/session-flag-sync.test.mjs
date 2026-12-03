import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionFlagSync } from '../src/session-flag-sync.mjs'

function deferredWriter() {
  const calls = []
  const write = (sessionId, flag) => new Promise((resolve, reject) => calls.push({ sessionId, flag, resolve, reject }))
  return { calls, write }
}
const flush = () => new Promise(resolve => setImmediate(resolve))

test('a cleared flag stays cleared: the row copy never comes back as the current value', () => {
  const flags = {}
  const sync = createSessionFlagSync({ flags, write: async () => {} })
  assert.equal(sync.current('a', 'red'), 'red')
  flags.a = null
  assert.equal(sync.current('a', 'red'), null)
})

test('fast toggling sends writes one at a time and finishes on the latest choice', async () => {
  const flags = {}, { calls, write } = deferredWriter()
  const sync = createSessionFlagSync({ flags, write })
  sync.set('a', 'red', null)
  sync.set('a', null)
  sync.set('a', 'blue')
  assert.equal(flags.a, 'blue')
  assert.deepEqual(calls.map(call => call.flag), ['red'], 'one write in flight')
  calls[0].resolve(); await flush()
  assert.deepEqual(calls.map(call => call.flag), ['red', 'blue'], 'intermediate choices are skipped')
  calls[1].resolve(); await flush()
  assert.equal(sync.busy('a'), false)
  assert.equal(flags.a, 'blue')
})

test('returning to the confirmed value sends nothing more; list pages never overwrite a pending write', async () => {
  const flags = { a: 'green' }, { calls, write } = deferredWriter()
  const sync = createSessionFlagSync({ flags, write })
  sync.set('a', 'red')
  sync.set('a', 'green')
  sync.receive('a', 'orange')
  assert.equal(flags.a, 'green')
  calls[0].resolve(); await flush()
  assert.deepEqual(calls.map(call => call.flag), ['red', 'green'])
  calls[1].resolve(); await flush()
  sync.receive('a', 'orange')
  assert.equal(flags.a, 'orange', 'idle sessions follow the server')
})

test('a failed write restores the last confirmed flag and reports the error', async () => {
  const flags = {}, errors = [], { calls, write } = deferredWriter()
  const sync = createSessionFlagSync({ flags, write, onError: error => errors.push(error.message) })
  const done = sync.set('a', 'purple', 'gray')
  calls[0].reject(new Error('offline'))
  await done
  assert.equal(flags.a, 'gray')
  assert.deepEqual(errors, ['offline'])
  assert.equal(sync.busy('a'), false)
})
