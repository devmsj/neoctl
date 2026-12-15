import test from 'node:test'
import assert from 'node:assert/strict'
import { inMenuTriangle, runMenuItems } from '../src/run-menu.mjs'

test('safe corridor widens from the exit point to the bottom menu corners', () => {
  const origin = { x: 50, y: 50 }, menu = { left: 0, right: 60, bottom: 30 }
  for (const [x, y, inside] of [[50, 50, true], [25, 40, true], [55, 40, true], [24, 40, false], [56, 40, false], [0, 30, true], [60, 30, true], [50, 51, false], [50, 29, false]]) {
    assert.equal(inMenuTriangle({ x, y }, origin, menu), inside)
  }
  assert.equal(inMenuTriangle(origin, null, menu), false)
  assert.equal(inMenuTriangle(origin, origin, { ...menu, bottom: 50 }), false)
})

test('the same corridor reaches a menu that opens below the button, to its top corners', () => {
  const origin = { x: 50, y: 50 }, menu = { left: 0, right: 60, top: 70, bottom: 120 }
  for (const [x, y, inside] of [[50, 50, true], [25, 60, true], [55, 60, true], [24, 60, false], [56, 60, false], [0, 70, true], [60, 70, true], [50, 49, false], [50, 71, false]]) {
    assert.equal(inMenuTriangle({ x, y }, origin, menu), inside)
  }
})

test('offer stop all only for live agents, not background sessions, terminals or image jobs', () => {
  const others = [{ kind: 'terminal' }, { kind: 'session' }, { kind: 'agent', type: 'image' }]
  assert.deepEqual(runMenuItems(others).map(i => i.path), ['/api/run/pause', '/api/interrupt'])
  assert.equal(runMenuItems([...others, { kind: 'agent', type: 'agent' }]).at(-1).path, '/api/run/stop-all')
})

import { composerRunAction } from '../src/run-control.mjs'

for (const state of ['paused', 'interrupted']) {
  test(`${state}: empty composer continues, draft sends new instruction, deleting draft restores continue`, () => {
    const base = { control: { state, canResume: true }, running: false }
    assert.deepEqual(composerRunAction(base), { action: 'continue', label: '继续', disabled: false })
    assert.equal(composerRunAction({ ...base, hasDraft: true }).action, 'send')
    assert.equal(composerRunAction({ ...base, hasDraft: false }).action, 'continue')
    assert.equal(composerRunAction({ ...base, hasDraft: true, uploading: true }).disabled, true)
  })
}
test('running uses pause; drafts and queues preserve send actions', () => {
  const base = { running: true, control: { canPause: true } }
  assert.equal(composerRunAction(base).action, 'pause')
  assert.equal(composerRunAction({ ...base, hasDraft: true }).action, 'interrupt-send')
  assert.equal(composerRunAction({ ...base, queued: 'next' }).action, 'send-now')
})
test('accepted continuation blocks duplicate submissions, completed does not offer continue', () => {
  assert.deepEqual(composerRunAction({ control: { state: 'resuming' }, hasDraft: true }), {
    action: 'waiting', label: '已接收，等待旧请求取消', disabled: true,
  })
  assert.equal(composerRunAction({ running: false }).disabled, true)
  assert.equal(composerRunAction({ pending: true, control: { canResume: true } }).disabled, true)
})

test('desktop draft queues by default and queued-only composer keeps pause', () => {
 const base={running:true,queueByDefault:true,control:{canPause:true}}
 assert.equal(composerRunAction({...base,hasDraft:true}).action,'send')
 assert.equal(composerRunAction({...base,queued:'pending'}).action,'pause')
 assert.equal(composerRunAction({...base,hasDraft:true,uploading:true}).disabled,true)
})
