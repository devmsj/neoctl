// How session views reach the Neo runtime: URL resolution (base path, auth owner), requests and event
// streams. A host provides one transport for all its views and their components; nothing below it imports
// the app's fetch or location. Without a host the plain browser transport is used (same origin, no base path).
import { inject } from 'vue'
import { createBrowserAdapter } from './session-client.mjs'

export const SESSION_TRANSPORT = Symbol('neo-session-transport')

/**
 * @param {Parameters<typeof createBrowserAdapter>[0]} [options]
 * resolve(path) -> URL string; request(url, init) -> Response; events(url) -> EventSource-like; origin() -> string
 */
export function createSessionTransport(options) {
  const adapter = createBrowserAdapter(options)
  return {
    ...adapter,
    /** A host-relative path (/api/...): resolved, then requested. */
    fetch: (path, init) => adapter.request(adapter.resolve(path), init),
    /** A host-relative media or link URL for src/href; other origins pass through. */
    href(value) {
      if (!value) return value
      const raw = String(value)
      if (!raw.startsWith('/')) return raw
      return adapter.resolve(raw)
    },
  }
}

const browserTransport = createSessionTransport()
export function useSessionTransport() {
  return inject(SESSION_TRANSPORT, null) ?? browserTransport
}
