import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activeAgentCount, agentBadgeBox, agentBadgeNotch, agentCountLabel, agentCountText } from '../src/agent-count.mjs'

test('only running and queued subagents are counted', () => {
  const agents = ['running', 'pending', 'completed', 'failed', 'killed', 'lost', 'running'].map(status => ({ status }))
  assert.equal(activeAgentCount(agents), 3)
  assert.equal(activeAgentCount([]), 0)
})

test('the badge shows 1-9 and caps at 9+', () => {
  assert.deepEqual([1, 9, 10, 12, 140].map(agentCountText), ['1', '9', '9+', '9+', '9+'])
})

test('the button label mentions running subagents only when there are some', () => {
  assert.equal(agentCountLabel(0), '')
  assert.equal(agentCountLabel(3), '，3 个子代理运行中')
})

test('9+ widens outward from a fixed left edge on whole pixels', () => {
  assert.deepEqual(agentBadgeBox(3), { x: 20, y: -3, width: 12, height: 12 })
  assert.deepEqual(agentBadgeBox(12), { x: 20, y: -3, width: 16, height: 12 })
})

test('the notch is the badge plus 1.5px in icon units, closed at the badge centre', () => {
  assert.deepEqual(agentBadgeNotch(agentBadgeBox(1), true), { x: 15.294, y: -11.765, width: 17.647, height: 17.647 })
  assert.deepEqual(agentBadgeNotch(agentBadgeBox(12), true), { x: 15.294, y: -11.765, width: 22.353, height: 17.647 })
  assert.deepEqual(agentBadgeNotch(agentBadgeBox(1), false), { x: 24.118, y: -2.941, width: 0, height: 0 })
})
