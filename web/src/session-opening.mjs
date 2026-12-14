// Opening a session: when the loader shows, how long it stays and when the new content enters.
// Hot = the session's hub is already loaded on the server (fast); cold = it is restored from disk.
// A hot open that is still loading after escalateAt was mispredicted: it turns cold.

// The loader only covers real waits: an open finishing within showDelay never shows it, and a shown loader holds
// arrived content back for minVisible at most (enough to read as a deliberate state, not a flicker).
export const OPENING_POLICY = {
  hot: { showDelay: 250, minVisible: 240, escalateAt: 1000, exit: 150 },
  cold: { showDelay: 250, minVisible: 300, exit: 220 },
}
/** Exit with reduced motion: a plain fade. */
export const REDUCED_EXIT_MS = 140
/** Rows enter after the loader: 340ms each, 38ms apart (a dozen rows at most are staggered). */
export const CONTENT_ENTER_MS = 340 + 38 * 12
export const OPENING_LABELS = { cold: '会话预热中', hot: '快速打开中' }

export const idleOpening = () => ({ phase: 'idle', kind: 'hot', keep: false, arrived: false, escalated: false, entering: false })

export const openingKind = (sessionId, hotIds) => sessionId && hotIds.includes(sessionId) ? 'hot' : 'cold'

/**
 * Drives `state` (see idleOpening): phase idle -> waiting -> shown -> leaving -> idle. An open that finishes
 * while still waiting never shows the loader. `arrived`: the new content is there (held back while the loader
 * shows); `entering`: the content rows are entering.
 */
export function createSessionOpening(state, { now = () => performance.now(), reducedMotion = () => false, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let timers = [], visibleSince = 0
  const later = (ms, fn) => { timers.push(setTimer(fn, ms)) }
  const clear = () => { timers.forEach(clearTimer); timers = [] }
  function enter() {
    state.entering = true
    later(CONTENT_ENTER_MS, () => { state.entering = false })
  }
  function leave() {
    state.phase = 'leaving'
    const exit = reducedMotion() ? REDUCED_EXIT_MS : OPENING_POLICY[state.kind].exit
    // The content starts entering in the second half of the exit: a hand-over, not a cut.
    later(Math.round(exit * .55), enter)
    later(exit + 40, () => { state.phase = 'idle' })
  }
  return {
    start(kind, { keep = false } = {}) {
      clear()
      Object.assign(state, idleOpening(), { phase: 'waiting', kind, keep })
      const policy = OPENING_POLICY[kind]
      later(policy.showDelay, () => {
        state.phase = 'shown'; visibleSince = now()
        if (kind === 'hot') later(policy.escalateAt - policy.showDelay, () => { state.kind = 'cold'; state.escalated = true; visibleSince = now() })
      })
    },
    finish() {
      if (state.phase !== 'waiting' && state.phase !== 'shown') return
      clear()
      state.arrived = true
      if (state.phase === 'waiting') { state.phase = 'idle'; enter(); return }
      later(Math.max(0, visibleSince + OPENING_POLICY[state.kind].minVisible - now()), leave)
    },
    cancel() { clear(); Object.assign(state, idleOpening()) },
  }
}
