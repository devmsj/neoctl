import test from 'node:test'
import assert from 'node:assert/strict'
import { CHAT_GUTTERS, COLUMN_LIMITS, DEFAULT_TRACKS, MIN_CHAT_WIDTH, RAIL_WIDTH, columnTrack, dragLimit, readColumns, resetColumn, resizeColumn } from '../src/side-columns.mjs'

const open = { width: null, collapsed: false }

test('saved columns are normalized: unknown or broken values fall back to the default width', () => {
  assert.deepEqual(readColumns(null), { navigation: open, information: open })
  assert.deepEqual(readColumns('oops'), { navigation: open, information: open })
  assert.deepEqual(readColumns({ navigation: { width: 'wide', collapsed: 'yes' }, information: { width: -4 } }), { navigation: open, information: open })
  assert.deepEqual(readColumns({ navigation: { width: null, collapsed: true } }).navigation, { width: null, collapsed: true })
  // Out-of-range widths are brought back inside the column's limits.
  assert.deepEqual(readColumns({ navigation: { width: 40 }, information: { width: 9000, collapsed: true } }), {
    navigation: { width: COLUMN_LIMITS.navigation.min, collapsed: false },
    information: { width: COLUMN_LIMITS.information.max, collapsed: true },
  })
  assert.equal(readColumns({ navigation: { width: 300.6 } }).navigation.width, 301)
})

test('a drag resizes within limits, resists between minimum and threshold, and folds below it', () => {
  const { min, max, collapseBelow } = COLUMN_LIMITS.navigation
  assert.deepEqual(resizeColumn('navigation', open, 300), { width: 300, collapsed: false })
  assert.deepEqual(resizeColumn('navigation', open, 9000), { width: max, collapsed: false })
  // Between the fold threshold and the minimum the column holds its minimum.
  assert.deepEqual(resizeColumn('navigation', open, collapseBelow), { width: min, collapsed: false })
  assert.deepEqual(resizeColumn('navigation', open, min - 1), { width: min, collapsed: false })
  // Below the threshold it folds and keeps the width it had for when it opens again.
  assert.deepEqual(resizeColumn('navigation', { width: 312, collapsed: false }, collapseBelow - 1), { width: 312, collapsed: true })
  assert.deepEqual(resizeColumn('information', open, COLUMN_LIMITS.information.collapseBelow - 1), { width: null, collapsed: true })
  // Dragged out of a rail it opens again.
  assert.deepEqual(resizeColumn('information', { width: 250, collapsed: true }, 260), { width: 260, collapsed: false })
  // The room the chat can give caps it, but never below the minimum.
  assert.deepEqual(resizeColumn('navigation', open, 400, 330), { width: 330, collapsed: false })
  assert.deepEqual(resizeColumn('navigation', open, 400, 20), { width: min, collapsed: false })
  assert.deepEqual(resizeColumn('navigation', { width: 200, collapsed: false }, NaN), { width: 200, collapsed: false })
  assert.ok(RAIL_WIDTH < COLUMN_LIMITS.navigation.collapseBelow && COLUMN_LIMITS.navigation.collapseBelow < min)
})

test('the drag limit keeps the chat its minimum, now and against the viewport cap', () => {
  // Room in the chat: start + (chat - MIN_CHAT_WIDTH).
  assert.equal(dragLimit({ start: 260, chat: 700, viewport: 2400, other: 260 }), 260 + 700 - MIN_CHAT_WIDTH)
  // A chat already at or under its minimum gives nothing.
  assert.equal(dragLimit({ start: 260, chat: 380, viewport: 2400, other: 260 }), 260)
  // The viewport cap (the same rule the CSS track applies) can be tighter.
  assert.equal(dragLimit({ start: 260, chat: 900, viewport: 1065, other: 225 }), 1065 - 225 - MIN_CHAT_WIDTH - CHAT_GUTTERS)
})

test('tracks: the rail, the default (appearance) track, or a dragged width that gives way to the chat', () => {
  const columns = readColumns({ navigation: { width: 320 }, information: { collapsed: true } })
  assert.equal(columnTrack('information', columns), `${RAIL_WIDTH}px`)
  assert.equal(columnTrack('navigation', columns), `clamp(168px, 320px, calc(100vw - ${RAIL_WIDTH}px - ${MIN_CHAT_WIDTH + CHAT_GUTTERS}px))`)
  assert.equal(columnTrack('navigation', readColumns({})), undefined, 'no drag: the appearance setting applies')
  // The cap leaves room for the other column as it shows: its default track, its dragged width, or nothing.
  assert.equal(columnTrack('navigation', readColumns({ navigation: { width: 320 } })), `clamp(168px, 320px, calc(100vw - ${DEFAULT_TRACKS.information} - 468px))`)
  assert.equal(columnTrack('information', readColumns({ navigation: { width: 300 }, information: { width: 280 } })), 'clamp(176px, 280px, calc(100vw - 300px - 468px))')
  assert.equal(columnTrack('information', readColumns({ information: { width: 280 } }), { otherHidden: true }), 'clamp(176px, 280px, calc(100vw - 0px - 468px))')
  assert.deepEqual(resetColumn(), open)
})

test('with both columns dragged wide, a narrowing window keeps the chat at its minimum while it can', () => {
  // Evaluate the CSS rule: each column = clamp(min, width, viewport - other width - reserve).
  const width = { navigation: 400, information: 380 }
  for (const viewport of [1600, 1400, 1250, 1065, 980]) {
    const navigation = Math.max(168, Math.min(width.navigation, viewport - width.information - MIN_CHAT_WIDTH - CHAT_GUTTERS))
    const information = Math.max(176, Math.min(width.information, viewport - width.navigation - MIN_CHAT_WIDTH - CHAT_GUTTERS))
    const chat = viewport - navigation - information - CHAT_GUTTERS
    if (viewport >= 168 + 176 + MIN_CHAT_WIDTH + CHAT_GUTTERS) assert.ok(chat >= MIN_CHAT_WIDTH, `${viewport}: chat ${chat}`)
  }
})
