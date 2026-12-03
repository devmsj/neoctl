// Session flags as the page shows them. Changes show at once; writes for one session are sent one at a time
// and only the latest wish is sent, so fast toggling never lands out of order on the server. A failed write
// restores the last value the server confirmed. List pages never overwrite a session with a write in flight.
export function createSessionFlagSync({ flags, write, onError = () => {} }) {
  const pending = new Map()

  /** The flag shown for a session: a known value (including an explicit null) wins over the row's copy. */
  function current(sessionId, fallback = null) {
    return Object.hasOwn(flags, sessionId) ? flags[sessionId] : fallback ?? null
  }

  function set(sessionId, flag, fallback = null) {
    if (!sessionId) return Promise.resolve()
    const entry = pending.get(sessionId) || { confirmed: current(sessionId, fallback), desired: undefined, done: null }
    entry.desired = flag ?? null
    flags[sessionId] = entry.desired
    if (!pending.has(sessionId)) {
      pending.set(sessionId, entry)
      entry.done = drain(sessionId, entry)
    }
    return entry.done
  }

  async function drain(sessionId, entry) {
    try {
      while (entry.confirmed !== entry.desired) {
        const target = entry.desired
        await write(sessionId, target)
        entry.confirmed = target
      }
    } catch (error) {
      flags[sessionId] = entry.confirmed
      onError(error)
    } finally {
      pending.delete(sessionId)
    }
  }

  /** A list page reported the server's flag. */
  function receive(sessionId, flag) {
    if (sessionId && !pending.has(sessionId)) flags[sessionId] = flag ?? null
  }

  return { current, set, receive, busy: sessionId => pending.has(sessionId) }
}
