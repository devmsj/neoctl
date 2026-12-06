// Which agent a session view shows: '' is the main agent, otherwise a subagent task (read-only).

/**
 * What a snapshot does to a view that asked for the agent `requested`. Views never mix: a snapshot of another
 * agent than the one requested is stale ('ignore'). A main-agent snapshot ends an observation ('fallback') only
 * when it is the first snapshot of an observing stream (task gone, session refreshed) or the view switched to
 * another session. A view opened on a subagent (a split panel) shows no session yet, and the runtime answers its
 * plain state request with the main agent until that agent's stream has built the view: that is not a fallback,
 * only the stream decides.
 * @returns {'apply' | 'fallback' | 'ignore'}
 */
export function agentViewSnapshot({ requested = '', incoming = '', previousSessionId = '', incomingSessionId = '', streamFallback = false }) {
  if (incoming === requested) return 'apply'
  if (incoming) return 'ignore'
  if (streamFallback) return 'fallback'
  return previousSessionId && incomingSessionId !== previousSessionId ? 'fallback' : 'ignore'
}
