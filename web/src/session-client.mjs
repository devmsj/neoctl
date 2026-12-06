// One runtime session view's transport, per instance: which runtime scope it is bound to (tab, session,
// observed subagent), how URLs, requests and event streams are made (adapter), and the event stream itself.
// It speaks the Neo web protocol but holds no view state: snapshots and deltas go to the caller's handlers.

/** Read-only views: observing a subagent tags the endpoints it reads and the input endpoints it must not use. */
const OBSERVED_VIEW_PATH = /^\/(?:events|api\/(?:state|history|submit|submit-now|queue\/[a-z-]+|run\/[a-z-]+))$/
/** Events that patch what the latest snapshot established: a snapshot still waiting for paint lands first. */
const ORDERED_EVENTS = new Set(['fast-mode.fallback', 'delta', 'terminal.output'])
/** Events dropped once their stream has been replaced by a newer connection. */
const CURRENT_STREAM_EVENTS = new Set(['fast-mode.fallback', 'model.speed', 'butler.changed'])
export const SESSION_STREAM_EVENTS = Object.freeze([
  'fast-mode.fallback', 'delta', 'model.speed', 'terminal.output', 'session.replaced', 'session.deleted',
  'client.version', 'client.reload', 'runtime.context', 'runtime.context.error', 'butler.changed',
])

/**
 * How one host reaches the runtime. resolve maps a scoped path to a request URL (base path, auth owner);
 * request performs it; events opens the stream. Defaults are resolved at call time, never captured.
 */
export function createBrowserAdapter({
  resolve = value => value,
  request = (input, init) => globalThis.fetch(input, init),
  events = url => new globalThis.EventSource(url),
  origin = () => globalThis.location?.origin || 'http://localhost',
} = {}) {
  return { resolve, request, events, origin }
}

/**
 * @param {object} options
 * @param {ReturnType<typeof createBrowserAdapter>} options.adapter
 * @param {string} [options.tabId] runtime scope; a new one is created when empty
 * @param {string} [options.sessionId] session the scope is bound to; empty until the runtime assigns one
 * @param {() => string} options.createTabId
 * @param {(binding: { tabId: string, sessionId: string }) => void} [options.persist] called on every binding change
 * @param {() => boolean} [options.butlerEvents] include duty invalidations on the main session stream
 * @param {() => string} [options.observedTaskId] subagent task shown read-only, '' for the main agent
 * @param {object} [options.on] connecting, disconnected, open, error, sync(raw, { fallback }), and one handler per stream event (raw data)
 */
export function createSessionClient(options) {
  const {
    adapter, createTabId, persist, observedTaskId = () => '', on = {},
    schedule = callback => requestAnimationFrame(callback),
    cancel = handle => cancelAnimationFrame(handle),
  } = options
  let tabId = String(options.tabId || '') || createTabId()
  let sessionId = String(options.sessionId || '')
  // A fresh scope takes whatever session the runtime creates; a bound one rejects any other.
  let sessionChangeAllowed = !sessionId
  let stream
  let frame = 0
  let pendingSync
  let receivedSync = false

  const save = () => persist?.({ tabId, sessionId })

  function url(path) {
    const target = new URL(path, adapter.origin())
    target.searchParams.set('tabId', tabId)
    if (sessionId) target.searchParams.set('sessionId', sessionId)
    const observed = observedTaskId()
    if (observed && OBSERVED_VIEW_PATH.test(target.pathname)) target.searchParams.set('observe', observed)
    return adapter.resolve(`${target.pathname}${target.search}${target.hash}`)
  }

  // The runtime publishes complete snapshots. Applying each one on arrival makes a long session fall
  // behind the stream, rendering obsolete states after the model has finished: keep the newest until paint.
  function queueSync(raw) {
    pendingSync = raw
    if (frame) return
    frame = schedule(() => {
      frame = 0
      applyPendingSync()
    })
  }

  function applyPendingSync() {
    const raw = pendingSync
    pendingSync = undefined
    if (raw) on.sync?.(raw, { fallback: false })
  }

  function flushSync() {
    if (frame) cancel(frame)
    frame = 0
    applyPendingSync()
  }

  function stopStream() {
    stream?.close()
    if (frame) cancel(frame)
    frame = 0
    pendingSync = undefined
    receivedSync = false
  }

  function connect() {
    stopStream()
    on.connecting?.()
    const current = adapter.events(url(options.butlerEvents?.() ? '/events?butlerEvents=1' : '/events'))
    stream = current
    current.addEventListener('open', () => {
      receivedSync = false
      on.open?.()
    })
    current.addEventListener('error', () => {
      flushSync()
      on.error?.()
    })
    current.addEventListener('sync', event => {
      // The first snapshot on every connection carries catalogs later ones omit: never coalesce it away.
      if (!receivedSync) {
        receivedSync = true
        on.sync?.(event.data, { fallback: current === stream })
        return
      }
      queueSync(event.data)
    })
    for (const type of SESSION_STREAM_EVENTS) {
      current.addEventListener(type, event => {
        if (CURRENT_STREAM_EVENTS.has(type) && current !== stream) return
        if (ORDERED_EVENTS.has(type)) flushSync()
        on[type]?.(event.data)
      })
    }
  }

  function disconnect() {
    stopStream()
    stream = undefined
    on.disconnected?.()
  }

  return {
    get tabId() { return tabId },
    get sessionId() { return sessionId },
    get sessionChangeAllowed() { return sessionChangeAllowed },
    url,
    request: (path, init) => adapter.request(url(path), init),
    /** False for data of another session than the bound one: the binding needs repair, not the view. */
    acceptsSession(incomingSessionId) {
      return !(sessionId && incomingSessionId && incomingSessionId !== sessionId && !sessionChangeAllowed)
    },
    rememberSession(session, force = false) {
      const next = session?.sessionId || ''
      if (!next || next === sessionId) return
      if (!force && !sessionChangeAllowed && sessionId) return
      sessionId = next
      sessionChangeAllowed = false
      save()
    },
    bindSession(next) {
      sessionId = String(next || '')
      sessionChangeAllowed = false
      save()
    },
    clearSession() {
      sessionId = ''
      save()
    },
    /** A new runtime scope that adopts the session the runtime creates; returns the previous binding. */
    startNewScope() {
      const previous = { tabId, sessionId }
      tabId = createTabId()
      sessionId = ''
      sessionChangeAllowed = true
      save()
      return previous
    },
    restore(binding) {
      tabId = binding.tabId
      sessionId = binding.sessionId || ''
      sessionChangeAllowed = !sessionId
      save()
    },
    connect,
    disconnect,
    flushSync,
    /** Teardown: closes the stream without notifying handlers. */
    dispose() {
      stopStream()
      stream = undefined
    },
  }
}
