import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PANEL_LIMIT, assignSession, closePanel, createLayout, fillWithRunning, focusPanel, openSession, panelColumns,
  serializeLayout, setCapacity, toggleMaximize, togglePin,
} from '../src/workbench-layout.mjs'

const ids = layout => layout.panels.map(panel => panel.sessionId)

test('saved layouts are normalized: capacity clamped, duplicates and empty sessions dropped', () => {
  const layout = createLayout({ capacity: 9, panels: [{ sessionId: 'a', pinned: true }, { sessionId: 'a' }, { sessionId: '' }, { sessionId: 'b' }] })
  assert.equal(layout.capacity, PANEL_LIMIT.max)
  assert.deepEqual(ids(layout), ['a', 'b'])
  assert.equal(layout.panels[0].pinned, true)
  assert.equal(layout.focusedKey, layout.panels[0].key)
  assert.equal(createLayout(undefined).capacity, PANEL_LIMIT.initial)
  assert.equal(createLayout({ capacity: 0 }).capacity, PANEL_LIMIT.initial)
  assert.deepEqual(serializeLayout(layout), { capacity: 4, panels: [{ sessionId: 'a', pinned: true }, { sessionId: 'b', pinned: false }] })
})

test('opening a shown session focuses it; room adds a panel', () => {
  const layout = createLayout({ capacity: 2, panels: [{ sessionId: 'a' }] })
  assert.equal(openSession(layout, 'a', { now: 5 }).action, 'focus')
  const added = openSession(layout, 'b', { now: 6 })
  assert.equal(added.action, 'add')
  assert.equal(layout.focusedKey, added.key)
  assert.deepEqual(ids(layout), ['a', 'b'])
})

test('a full workbench replaces the panel least likely being read; pinned and focused panels stay', () => {
  const layout = createLayout({ capacity: 3, panels: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }] })
  const [a, b, c] = layout.panels
  focusPanel(layout, a.key, 10); focusPanel(layout, b.key, 20); focusPanel(layout, c.key, 30)
  togglePin(layout, a.key)
  // b is unpinned and not focused; c is focused.
  const first = openSession(layout, 'd', { now: 40 })
  assert.equal(first.action, 'replace')
  assert.deepEqual(ids(layout), ['a', 'd', 'c'])
  // Now d is focused, a pinned: c is the only candidate.
  assert.equal(openSession(layout, 'e', { now: 50 }).action, 'replace')
  assert.deepEqual(ids(layout), ['a', 'd', 'e'])
})

test('idle panels are replaced before running ones', () => {
  const layout = createLayout({ capacity: 3, panels: [{ sessionId: 'old-running' }, { sessionId: 'new-idle' }, { sessionId: 'focused' }] })
  const [running, idle, focused] = layout.panels
  focusPanel(layout, running.key, 1); focusPanel(layout, idle.key, 2); focusPanel(layout, focused.key, 3)
  openSession(layout, 'next', { isRunning: id => id === 'old-running', now: 4 })
  assert.deepEqual(ids(layout), ['old-running', 'next', 'focused'])
})

test('when every other panel is pinned the workbench reports full and changes nothing', () => {
  const layout = createLayout({ capacity: 2, panels: [{ sessionId: 'a', pinned: true }, { sessionId: 'b' }] })
  focusPanel(layout, layout.panels[1].key, 5)
  assert.deepEqual(openSession(layout, 'c'), { action: 'full', key: '' })
  assert.deepEqual(ids(layout), ['a', 'b'])
})

test('closing refocuses the most recently focused panel and clears maximize', () => {
  const layout = createLayout({ capacity: 3, panels: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }] })
  const [a, b, c] = layout.panels
  focusPanel(layout, a.key, 1); focusPanel(layout, c.key, 2); focusPanel(layout, b.key, 3)
  toggleMaximize(layout, b.key)
  closePanel(layout, b.key)
  assert.equal(layout.maximizedKey, '')
  assert.equal(layout.focusedKey, c.key)
})

test('maximize toggles and follows the session opened while maximized', () => {
  const layout = createLayout({ capacity: 2, panels: [{ sessionId: 'a' }] })
  toggleMaximize(layout, layout.panels[0].key)
  const added = openSession(layout, 'b')
  assert.equal(layout.maximizedKey, added.key)
  toggleMaximize(layout, added.key)
  assert.equal(layout.maximizedKey, '')
})

test('lowering capacity closes least recently focused unpinned panels', () => {
  const layout = createLayout({ capacity: 4, panels: [{ sessionId: 'a', pinned: true }, { sessionId: 'b' }, { sessionId: 'c' }, { sessionId: 'd' }] })
  const [, b, c, d] = layout.panels
  focusPanel(layout, b.key, 3); focusPanel(layout, c.key, 1); focusPanel(layout, d.key, 2)
  focusPanel(layout, b.key, 4)
  setCapacity(layout, 2)
  assert.deepEqual(ids(layout), ['a', 'b'])
  setCapacity(layout, 1)
  assert.deepEqual(ids(layout), ['a'], 'a focused-but-unpinned panel goes before a pinned one')
})

test('running sessions fill empty slots only, never replacing shown panels', () => {
  const layout = createLayout({ capacity: 3, panels: [{ sessionId: 'a' }] })
  const added = fillWithRunning(layout, ['a', 'r1', 'r2', 'r3'])
  assert.equal(added.length, 2)
  assert.deepEqual(ids(layout), ['a', 'r1', 'r2'])
  assert.deepEqual(fillWithRunning(layout, ['r4']), [])
  const empty = createLayout({ capacity: 2 })
  fillWithRunning(empty, ['x'])
  assert.equal(empty.focusedKey, empty.panels[0].key)
})

test('a new panel adopts the session its view created; a duplicate gives way', () => {
  const layout = createLayout({ capacity: 3, panels: [{ sessionId: 'a' }] })
  const fresh = openSession(layout, '')
  assignSession(layout, fresh.key, 'created')
  assert.deepEqual(ids(layout), ['a', 'created'])
  const another = openSession(layout, '')
  assignSession(layout, another.key, 'a')
  assert.deepEqual(ids(layout), ['a', 'created'])
})

test('grid shape', () => {
  assert.deepEqual([1, 2, 3, 4].map(panelColumns), [1, 2, 3, 2])
})
