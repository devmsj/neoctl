import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionEnvironment } from '../src/session-environment.mjs'

test('without a host the environment is a plain browser page', async () => {
  const env = createSessionEnvironment()
  assert.equal(env.storageKey('tabId'), 'neoctl-web.tabId')
  assert.equal(env.access.isolated(), false)
  assert.equal(env.access.adminViewing(), false)
  assert.equal(env.access.ownerUsername(), '')
  assert.equal(env.desktop.available(), false)
  assert.equal(await env.desktop.openExternal('https://example.com'), false)
  assert.equal(await env.desktop.revealResource('/api/x'), false)
  assert.equal(typeof env.desktop.connectFileDrops({}), 'function')
})

test('a host scopes storage per user and supplies access and desktop abilities', () => {
  const values = new Map(), selected = []
  let user = '.alice'
  const env = createSessionEnvironment({
    storage: { get: key => values.get(key) ?? null, set: (key, value) => values.set(key, value), remove: key => values.delete(key) },
    storageScope: () => user,
    access: { adminViewing: () => true, ownerUsername: () => 'bob', selectOwner: name => selected.push(name) },
    desktop: { available: () => true },
  })
  assert.equal(env.storageKey('sessionId'), 'neoctl-web.sessionId.alice')
  user = '.carol'
  assert.equal(env.storageKey('sessionId'), 'neoctl-web.sessionId.carol', 'the scope is read when the key is made')
  env.storage.set('k', 'v'); assert.equal(env.storage.get('k'), 'v'); env.storage.remove('k'); assert.equal(env.storage.get('k'), null)
  assert.equal(env.access.adminViewing(), true)
  assert.equal(env.access.isolated(), false, 'unspecified abilities keep their defaults')
  env.access.selectOwner('dave'); assert.deepEqual(selected, ['dave'])
  assert.equal(env.desktop.available(), true)
})
