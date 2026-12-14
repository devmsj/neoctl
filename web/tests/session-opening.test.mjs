import test from 'node:test'
import assert from 'node:assert/strict'
import { CONTENT_ENTER_MS, OPENING_POLICY, createSessionOpening, idleOpening, openingKind } from '../src/session-opening.mjs'

function clock() {
  let time = 0, timers = []
  return {
    now: () => time,
    setTimer: (fn, ms) => { const timer = { at: time + ms, fn }; timers.push(timer); return timer },
    clearTimer: timer => { timers = timers.filter(item => item !== timer) },
    advance(ms) {
      const end = time + ms
      for (let next; (next = timers.filter(item => item.at <= end).sort((a, b) => a.at - b.at)[0]);) {
        timers = timers.filter(item => item !== next); time = next.at; next.fn()
      }
      time = end
    },
  }
}
function opening(options = {}) {
  const c = clock(), state = idleOpening()
  return { c, state, open: createSessionOpening(state, { ...c, ...options }) }
}

test('an open finishing before the show delay never shows the loader; its content still enters', () => {
  const { c, state, open } = opening()
  open.start('hot')
  c.advance(OPENING_POLICY.hot.showDelay - 1)
  open.finish()
  assert.equal(state.phase, 'idle'); assert.equal(state.entering, true)
  c.advance(1000)
  assert.equal(state.phase, 'idle'); assert.equal(state.entering, false)
  open.start('cold'); c.advance(99); open.finish()
  assert.equal(state.phase, 'idle')
})

test('a shown loader stays for its minimum time, then leaves and hands over to the content', () => {
  const { c, state, open } = opening()
  open.start('cold', { keep: true })
  assert.equal(state.phase, 'waiting'); assert.equal(state.keep, true)
  const cold = OPENING_POLICY.cold
  c.advance(cold.showDelay - 1); assert.equal(state.phase, 'waiting')
  c.advance(1); assert.equal(state.phase, 'shown')
  c.advance(50); open.finish()
  assert.equal(state.arrived, true)
  c.advance(cold.minVisible - 51); assert.equal(state.phase, 'shown')
  c.advance(1); assert.equal(state.phase, 'leaving'); assert.equal(state.entering, false)
  c.advance(Math.round(OPENING_POLICY.cold.exit * .55)); assert.equal(state.entering, true)
  c.advance(OPENING_POLICY.cold.exit + 40); assert.equal(state.phase, 'idle')
  c.advance(CONTENT_ENTER_MS); assert.equal(state.entering, false)
})

test('a slow finish leaves at once; hot exits quicker', () => {
  const { c, state, open } = opening()
  open.start('hot'); c.advance(900); open.finish()
  c.advance(0); assert.equal(state.phase, 'leaving')
  c.advance(190); assert.equal(state.phase, 'idle')
})

test('a hot open still loading at 1000ms turns cold and then stays at least the cold minimum', () => {
  const { c, state, open } = opening()
  open.start('hot')
  c.advance(999); assert.equal(state.kind, 'hot')
  c.advance(1); assert.equal(state.kind, 'cold'); assert.equal(state.escalated, true)
  c.advance(100); open.finish()
  c.advance(OPENING_POLICY.cold.minVisible - 101); assert.equal(state.phase, 'shown')
  c.advance(1); assert.equal(state.phase, 'leaving')
})

test('reduced motion exits with a short fade; cancel and restart drop pending work', () => {
  const { c, state, open } = opening({ reducedMotion: () => true })
  open.start('cold'); c.advance(800); open.finish(); c.advance(0)
  c.advance(180); assert.equal(state.phase, 'idle')
  open.start('cold'); c.advance(200); open.cancel()
  assert.deepEqual(state, idleOpening())
  c.advance(5000); assert.deepEqual(state, idleOpening())
  open.start('hot'); c.advance(500); open.start('cold', { keep: true })
  assert.equal(state.phase, 'waiting'); c.advance(2000); assert.equal(state.kind, 'cold'); assert.equal(state.escalated, false)
})

test('prediction: hot only for sessions known to be loaded', () => {
  assert.equal(openingKind('a', ['a', 'b']), 'hot')
  assert.equal(openingKind('c', ['a']), 'cold')
  assert.equal(openingKind('', ['']), 'cold')
})
