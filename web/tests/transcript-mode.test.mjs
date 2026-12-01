import test from 'node:test'
import assert from 'node:assert/strict'
import { createProcessFolder, isProcessLine } from '../src/transcript-mode.mjs'

const tool = (id, extra = {}) => ({ id, kind: 'tool', toolName: 'file_read', toolUseId: `c${id}`, ...extra })
const say = (id, kind = 'assistant', text = `text ${id}`) => ({ id, kind, text })
const fold = (lines, options = {}) => createProcessFolder()(lines, { expanded: new Set(), pinnedId: null, ...options })
const shape = result => result.lines.map(line => line.kind === 'process-fold' ? `[${line.lines.map(l => l.id).join(',')}]` : String(line.id))

test('conversation stays, the work between two pieces of conversation becomes one fold', () => {
  const lines = [say(1, 'user'), { id: 2, kind: 'thinking', text: 'x' }, tool(3), tool(4), say(5), tool(6), say(7)]
  const result = fold(lines)
  assert.deepEqual(shape(result), ['1', '[2,3,4]', '5', '[6]', '7'])
  assert.deepEqual([...result.hidden].sort(), [2, 3, 4, 6])
})

test('deliverables, notices and compaction stay visible and bound the folds', () => {
  const lines = [tool(1), tool(2, { toolName: 'image_create' }), tool(3), tool(4, { toolName: 'expose_downloads', resources: [{ url: '/r' }] }), tool(5), { id: 6, kind: 'error', text: 'interrupted' }, tool(7), { id: 8, kind: 'system', compaction: { summary: 's' } }, tool(9)]
  assert.deepEqual(shape(fold(lines)), ['[1]', '2', '[3]', '4', '[5]', '6', '[7]', '8', '[9]'])
})

test('subagent communication notices fold, user images do not', () => {
  assert.equal(isProcessLine({ id: 1, kind: 'meta', agentComm: { kind: 'final' } }), true)
  assert.equal(isProcessLine({ id: 2, kind: 'user', text: 'hi' }), false)
  assert.equal(isProcessLine({ id: 3, kind: 'tool', toolName: 'subagent_run', agentComm: { kind: 'delegate' } }), true)
})

test('an empty streaming placeholder does not split the work around it', () => {
  const lines = [say(1, 'user'), tool(2), say(3, 'assistant', ''), tool(4)]
  assert.deepEqual(shape(fold(lines)), ['1', '[2,4]', '3'])
  // Once it has text it is conversation and splits the work.
  assert.deepEqual(shape(fold([say(1, 'user'), tool(2), say(3, 'assistant', 'go'), tool(4)])), ['1', '[2]', '3', '[4]'])
})

test('an expanded or pinned fold shows its members right after the fold row', () => {
  const lines = [say(1, 'user'), tool(2), tool(3), say(4), tool(5)]
  assert.deepEqual(shape(fold(lines, { expanded: new Set(['2']) })), ['1', '[2,3]', '2', '3', '4', '[5]'])
  const pinned = fold(lines, { pinnedId: 5 })
  assert.deepEqual(shape(pinned), ['1', '[2,3]', '4', '[5]', '5'])
  assert.equal(pinned.hidden.has(5), false)
})

test('a fold keeps its object while its members are unchanged; only the changed fold is new', () => {
  const folder = createProcessFolder(), options = { expanded: new Set(), pinnedId: null }
  const a = tool(2), b = tool(3), c = tool(5)
  const first = folder([say(1, 'user'), a, b, say(4), c], options)
  const d = tool(6)
  const second = folder([say(1, 'user'), a, b, say(4), c, d], options)
  assert.equal(second.lines[1], first.lines[1], 'untouched fold keeps identity')
  assert.notEqual(second.lines[3], first.lines[3], 'growing fold is a new object')
  assert.equal(second.lines[3].id, first.lines[3].id, 'and keeps its key')
})
