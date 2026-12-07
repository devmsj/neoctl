// What a session view needs from the page that hosts it. The app shell provides one shared by all its
// panels. Every member is optional: missing ones fall back to the defaults below.
import { ref } from 'vue'

export const SESSION_HOST = Symbol('neo-session-host')

export function createSessionHost(overrides = {}) {
  return {
    /** Short status message for the user. */
    notify: message => console.info(message),
    /** Resolves true when the user confirms. */
    requestConfirmation: async () => false,
    /** Current color theme ('light' | 'dark'); rendered resources follow it. */
    theme: ref('light'),
    /** Visibility of composer-level chrome (the app's display controls). */
    controls: { composer: true },
    /** Resolves false when the page cannot be left now (unsaved editor). */
    leaveAppearance: async () => true,
    /** The view became the user's focus (opened, created or replaced a session). */
    showChat: () => {},
    /** Session list content changed (created, opened, replaced). */
    sessionsChanged: () => {},
    /** The session's hub is loaded on the server (or running), so opening it is fast. */
    isSessionHot: () => false,
    /** A session deletion is in progress: switching must wait. */
    isDeleting: () => false,
    /** Opens the page's model configuration; false when this user cannot change it (the view falls back). */
    openModelSettings: () => false,
    /** Deployment metadata pushed by the runtime. */
    clientVersion: () => {},
    clientReload: () => {},
    ...overrides,
  }
}

/**
 * Reads (and writes) the state of a session view that may not exist yet: before it mounts, a default
 * state stands in, so a shell can render session-derived chrome on its first pass.
 */
export function sessionStateView(read, fallback) {
  const target = () => read() ?? fallback
  return new Proxy({}, {
    get: (_, key) => target()[key],
    set: (_, key, value) => { target()[key] = value; return true },
    has: (_, key) => key in target(),
    ownKeys: () => Reflect.ownKeys(target()),
    getOwnPropertyDescriptor: (_, key) => ({ ...Reflect.getOwnPropertyDescriptor(target(), key), configurable: true }),
  })
}
