import assert from 'node:assert/strict'
import { test } from 'node:test'
import { groupTools, previewItems, resetChanges, toggleGroupChanges, toggleToolChanges, withChanges } from '../src/tool-groups.mjs'

const tool = (name, group, { on = true, global = true, mode = 'inherit', available = true } = {}) =>
  ({ name, group: { key: group, label: group.toUpperCase() }, effectiveEnabled: available && on, globallyEnabled: global, mode, available })

test('tools group by the core-reported family, in catalog order, with on/off/mixed state', () => {
  const groups = groupTools([
    tool('file_read', 'fs'), tool('terminal_run', 'term', { on: false, mode: 'disabled' }), tool('file_edit', 'fs', { on: false, mode: 'disabled' }),
    tool('p_one', 'plugin:p', { available: false }),
  ])
  assert.deepEqual(groups.map(g => [g.key, g.label, g.tools.map(t => t.name), g.on, g.total, g.state, g.custom]), [
    ['fs', 'FS', ['file_read', 'file_edit'], 1, 2, 'mixed', true],
    ['term', 'TERM', ['terminal_run'], 0, 1, 'off', true],
    ['plugin:p', 'PLUGIN:P', ['p_one'], 0, 0, 'unavailable', false],
  ])
})

test('switching to what the global setting says follows it again; otherwise the session pins it', () => {
  assert.deepEqual(toggleToolChanges(tool('a', 'g', { on: true, global: true })), { a: 'disabled' })
  assert.deepEqual(toggleToolChanges(tool('a', 'g', { on: false, global: true, mode: 'disabled' })), { a: 'inherit' })
  assert.deepEqual(toggleToolChanges(tool('a', 'g', { on: false, global: false })), { a: 'enabled' })
  assert.deepEqual(toggleToolChanges(tool('a', 'g', { available: false })), {})
})

test('a group switch turns every usable tool on unless all are on, then all off', () => {
  const [mixed] = groupTools([tool('a', 'g'), tool('b', 'g', { on: false, global: false }), tool('c', 'g', { available: false })])
  assert.deepEqual(toggleGroupChanges(mixed), { a: 'inherit', b: 'enabled' })
  const [on] = groupTools([tool('a', 'g'), tool('b', 'g', { global: false, mode: 'enabled' })])
  assert.deepEqual(toggleGroupChanges(on), { a: 'disabled', b: 'inherit' })
})

test('reset, full override map and optimistic preview', () => {
  const items = [tool('a', 'g', { on: false, mode: 'disabled' }), tool('b', 'g'), tool('c', 'g', { on: true, global: false, mode: 'enabled' })]
  assert.deepEqual(resetChanges(items), { a: 'inherit', c: 'inherit' })
  assert.deepEqual(withChanges(items, { b: 'disabled' }), { a: 'disabled', b: 'disabled', c: 'enabled' })
  const preview = previewItems(items, resetChanges(items))
  assert.deepEqual(preview.map(t => [t.mode, t.effectiveEnabled]), [['inherit', true], ['inherit', true], ['inherit', false]])
})
