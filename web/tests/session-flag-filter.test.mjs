import assert from 'node:assert/strict'
import { test } from 'node:test'
import { authState } from '../src/auth-state.mjs'
import { FLAG_FILTER_ANY, flagFilterLabel, loadFlagFilter, matchesFlagFilter, normalizeFlagFilter, saveFlagFilter } from '../src/session-flag-filter.mjs'

function memoryStorage() {
  const values = new Map()
  return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) }
}

test('a filter matches one flag or any flag; no filter matches everything', () => {
  assert.equal(matchesFlagFilter(null, ''), true)
  assert.equal(matchesFlagFilter('red', 'red'), true)
  assert.equal(matchesFlagFilter('blue', 'red'), false)
  assert.equal(matchesFlagFilter(null, 'red'), false)
  assert.equal(matchesFlagFilter('gray', FLAG_FILTER_ANY), true)
  assert.equal(matchesFlagFilter('bogus', FLAG_FILTER_ANY), false)
  assert.equal(normalizeFlagFilter('pink'), '')
  assert.equal(flagFilterLabel('red'), '紧急')
  assert.equal(flagFilterLabel(FLAG_FILTER_ANY), '已标记')
})

test('the choice is kept per user and cleared by choosing everything', () => {
  const storage = memoryStorage()
  const saved = { isolation: authState.isolation, user: authState.user }
  try {
    saveFlagFilter('green', storage)
    assert.equal(loadFlagFilter(storage), 'green')
    Object.assign(authState, { isolation: true, user: { username: 'alice' } })
    assert.equal(loadFlagFilter(storage), '', 'another user does not inherit it')
    saveFlagFilter(FLAG_FILTER_ANY, storage)
    assert.equal(loadFlagFilter(storage), FLAG_FILTER_ANY)
    saveFlagFilter('', storage)
    assert.equal(loadFlagFilter(storage), '')
    Object.assign(authState, saved)
    assert.equal(loadFlagFilter(storage), 'green')
    storage.setItem([...storage.values.keys()][0], 'nonsense')
    assert.equal(loadFlagFilter(storage), '', 'stored garbage is no filter')
    assert.equal(loadFlagFilter({ getItem() { throw new Error('denied') } }), '')
  } finally { Object.assign(authState, saved) }
})
