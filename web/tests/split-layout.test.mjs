import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_PANELS, PRIMARY_KEY, assignSession, closePanel, createLayout, dropAction, focusPanel, insertPanel, isSplit,
  movePanel, openBeside, panelNumber, panelOf, resizePair, toggleMaximize, zoneAt,
} from '../src/split-layout.mjs'

const ids = layout => layout.panels.map(panel => panel.sessionId)
function layoutWith(...sessionIds) {
  const layout = createLayout()
  layout.panels[0].sessionId = sessionIds[0]
  for (const id of sessionIds.slice(1)) insertPanel(layout, id, layout.panels.at(-1).key, 'right', 1)
  focusPanel(layout, PRIMARY_KEY, 2)
  return layout
}

test('a single primary panel is the plain chat; inserting splits the reference panel width', () => {
  const layout = createLayout()
  assert.equal(isSplit(layout), false)
  layout.panels[0].sessionId = 'a'
  const key = insertPanel(layout, 'b', PRIMARY_KEY, 'right', 5)
  assert.deepEqual(ids(layout), ['a', 'b'])
  assert.deepEqual(layout.panels.map(panel => panel.grow), [0.5, 0.5])
  assert.equal(layout.focusedKey, key)
  insertPanel(layout, 'c', PRIMARY_KEY, 'left', 6)
  assert.deepEqual(ids(layout), ['c', 'a', 'b'])
  assert.equal(panelNumber(layout, PRIMARY_KEY), 2)
  assert.equal(panelOf(layout, 'b').key, key)
})

test('at most four panels; a full layout reuses the least recently read idle panel, never the focused one', () => {
  const layout = layoutWith('a', 'b', 'c', 'd')
  assert.equal(layout.panels.length, MAX_PANELS)
  assert.equal(insertPanel(layout, 'e', PRIMARY_KEY), '')
  layout.panels.forEach((panel, index) => { panel.focusedAt = 10 + index })
  focusPanel(layout, layout.panels[1].key, 50)
  const result = openBeside(layout, 'e', { isRunning: id => id === 'a' || id === 'c', now: 60 })
  assert.equal(result.action, 'replace')
  assert.deepEqual(ids(layout), ['a', 'b', 'c', 'e'], 'the idle panel goes before older running ones')
  assert.equal(layout.focusedKey, result.key)
  assert.equal(openBeside(layout, 'b').action, 'focus', 'a shown session is focused, not opened twice')
})

test('closing a panel hands its width to a neighbour; closing the primary takes over the neighbour session', () => {
  const layout = layoutWith('a', 'b', 'c')
  const [, second, third] = layout.panels.map(panel => panel.key)
  focusPanel(layout, third, 9)
  assert.deepEqual(closePanel(layout, third), { removed: third, index: 2 })
  assert.deepEqual(ids(layout), ['a', 'b'])
  assert.equal(layout.panels.reduce((sum, panel) => sum + panel.grow, 0), 1)
  assert.equal(layout.focusedKey, PRIMARY_KEY)
  const result = closePanel(layout, PRIMARY_KEY)
  assert.deepEqual(result, { resume: 'b', removed: second })
  assert.deepEqual(layout.panels.map(panel => [panel.key, panel.sessionId, panel.grow]), [[PRIMARY_KEY, 'b', 1]])
  assert.deepEqual(closePanel(layout, PRIMARY_KEY), {}, 'the last panel stays')
})

test('drop rules: sides split, center replaces, a shown session moves, a full layout blocks sides', () => {
  const layout = layoutWith('a', 'b')
  const other = layout.panels[1].key
  assert.equal(zoneAt(0.1), 'left'); assert.equal(zoneAt(0.5), 'center'); assert.equal(zoneAt(0.9), 'right')
  assert.deepEqual(dropAction(layout, { sessionId: 'x' }, other, 'left'), { zone: 'left', action: 'insert' })
  assert.deepEqual(dropAction(layout, { sessionId: 'x' }, other, 'center'), { zone: 'center', action: 'replace' })
  assert.deepEqual(dropAction(layout, { sessionId: 'b' }, other, 'right'), { zone: 'blocked', action: '' })
  assert.deepEqual(dropAction(layout, { sessionId: 'a' }, other, 'right'), { zone: 'right', action: 'move', sourceKey: PRIMARY_KEY })
  assert.deepEqual(dropAction(layout, { panelKey: other }, other, 'left'), { zone: '', action: '' })
  insertPanel(layout, 'c', other); insertPanel(layout, 'd', other)
  assert.deepEqual(dropAction(layout, { sessionId: 'x' }, other, 'left'), { zone: 'blocked', action: '' })
  assert.deepEqual(dropAction(layout, { sessionId: 'x' }, other, 'center'), { zone: 'center', action: 'replace' })
})

test('moving panels swaps on center and reorders on sides; maximize follows focus and clears on structure changes', () => {
  const layout = layoutWith('a', 'b', 'c')
  const [first, second, third] = layout.panels.map(panel => panel.key)
  movePanel(layout, first, third, 'center')
  assert.deepEqual(ids(layout), ['c', 'b', 'a'])
  movePanel(layout, first, second, 'left')
  assert.deepEqual(ids(layout), ['c', 'a', 'b'])
  assert.equal(movePanel(layout, first, first, 'left'), false)
  toggleMaximize(layout, second)
  assert.equal(layout.maximizedKey, second)
  focusPanel(layout, third, 99)
  assert.equal(layout.maximizedKey, third, 'focusing another panel while maximized shows that panel')
  insertPanel(layout, 'd', third)
  assert.equal(layout.maximizedKey, '')
})

test('gutter resizing keeps the pair width and a minimum; view-side session changes never duplicate a panel', () => {
  const layout = layoutWith('a', 'b')
  const [left, right] = layout.panels.map(panel => panel.key)
  resizePair(layout, left, right, 500, 500, 100)
  assert.deepEqual(layout.panels.map(panel => +panel.grow.toFixed(2)), [0.6, 0.4])
  resizePair(layout, left, right, 600, 400, 900, 300)
  assert.deepEqual(layout.panels.map(panel => +panel.grow.toFixed(2)), [0.7, 0.3])
  // A panel already below the minimum is not pushed wider by dragging the other way.
  layout.panels[0].grow = 0.8; layout.panels[1].grow = 0.2
  resizePair(layout, left, right, 800, 200, 50, 300)
  assert.deepEqual(layout.panels.map(panel => +panel.grow.toFixed(2)), [0.8, 0.2])
  resizePair(layout, left, right, 800, 200, -100, 300)
  assert.deepEqual(layout.panels.map(panel => +panel.grow.toFixed(2)), [0.7, 0.3])
  assert.equal(assignSession(layout, right, 'n'), '')
  assert.deepEqual(ids(layout), ['a', 'n'])
  assert.equal(assignSession(layout, PRIMARY_KEY, 'n'), right, 'the primary view keeps its panel')
  assert.deepEqual(ids(layout), ['n'])
})

test('a session and its subagents open side by side; one agent per panel; a reused subagent panel is created again', () => {
  const layout = layoutWith('s')
  const sub = openBeside(layout, 's', { observe: 'task-1', now: 3 })
  assert.equal(sub.action, 'add')
  assert.deepEqual(layout.panels.map(panel => [panel.sessionId, panel.observe || '']), [['s', ''], ['s', 'task-1']])
  assert.equal(panelOf(layout, 's').key, PRIMARY_KEY, 'the main agent panel stays the session panel')
  assert.equal(panelOf(layout, 's', 'task-1').key, sub.key)
  assert.equal(openBeside(layout, 's', { observe: 'task-1', now: 4 }).action, 'focus')
  // A panel switching to an agent another panel already shows gives way.
  const other = openBeside(layout, 's', { observe: 'task-2', now: 5 })
  assert.equal(assignSession(layout, other.key, 's', 'task-1'), other.key)
  assert.equal(layout.panels.length, 2)
  // A subagent that is gone falls back to the main agent: that panel duplicates the primary and closes.
  assert.equal(assignSession(layout, sub.key, 's', ''), sub.key)
  assert.equal(isSplit(layout), false)
  // Full: a subagent panel that is reused gets a new key so its view is created for the new content.
  const full = layoutWith('a', 'b', 'c')
  openBeside(full, 'a', { observe: 't', now: 9 })
  focusPanel(full, PRIMARY_KEY, 10)
  const replaced = openBeside(full, 'd', { now: 11 })
  assert.equal(replaced.action, 'replace')
  assert.ok(full.panels.some(panel => panel.sessionId === 'd' && panel.key === replaced.key))
  const again = openBeside(full, 'a', { observe: 'u', now: 12 })
  assert.equal(again.action, 'replace')
  assert.notEqual(again.key, again.previousKey)
  assert.ok(full.panels.every(panel => panel.key !== PRIMARY_KEY || !panel.observe), 'the primary view is never turned into a subagent panel')
})
