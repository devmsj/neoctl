import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentViewSnapshot } from '../src/agent-view.mjs'

test('a snapshot of the agent in view applies', () => {
  assert.equal(agentViewSnapshot({ requested: '', incoming: '', previousSessionId: 'S', incomingSessionId: 'S' }), 'apply')
  assert.equal(agentViewSnapshot({ requested: 'task-a', incoming: 'task-a', previousSessionId: '', incomingSessionId: 'S' }), 'apply')
})

test('a snapshot of another subagent than the one requested is stale', () => {
  assert.equal(agentViewSnapshot({ requested: 'task-a', incoming: 'task-b', previousSessionId: 'S', incomingSessionId: 'S', streamFallback: true }), 'ignore')
  assert.equal(agentViewSnapshot({ requested: '', incoming: 'task-a', previousSessionId: '', incomingSessionId: 'S' }), 'ignore')
})

test('a subagent panel ignores the main-agent answer to its first state request and waits for its stream', () => {
  // Regression: the runtime answers /api/state?observe= with the main agent until an observer exists (built by
  // /events). Taking it as a fallback turned the new panel into a second main-agent panel, which gave way at once.
  assert.equal(agentViewSnapshot({ requested: 'task-b', incoming: '', previousSessionId: '', incomingSessionId: 'S' }), 'ignore')
  // The stream's first snapshot decides: the task is gone, the panel shows the main agent.
  assert.equal(agentViewSnapshot({ requested: 'task-b', incoming: '', previousSessionId: '', incomingSessionId: 'S', streamFallback: true }), 'fallback')
})

test('an observing view falls back to the main agent on its stream fallback or a session switch', () => {
  assert.equal(agentViewSnapshot({ requested: 'task-a', incoming: '', previousSessionId: 'S', incomingSessionId: 'S', streamFallback: true }), 'fallback')
  assert.equal(agentViewSnapshot({ requested: 'task-a', incoming: '', previousSessionId: 'S', incomingSessionId: 'T' }), 'fallback')
  // A late main-agent snapshot of the same session never replaces the observed view.
  assert.equal(agentViewSnapshot({ requested: 'task-a', incoming: '', previousSessionId: 'S', incomingSessionId: 'S' }), 'ignore')
})
