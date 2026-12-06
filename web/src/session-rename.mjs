// Renaming sessions: what an edit means, and the titles this page shows before every list has caught up.
import { cleanSessionTitle } from './session-title.mjs'

/** Same limit as the core (characters); the input's maxlength (UTF-16 units) can never exceed it. */
export const SESSION_TITLE_MAX_LENGTH = 80

/** One line, collapsed spaces, at most SESSION_TITLE_MAX_LENGTH characters. Empty string means "automatic". */
export function normalizeTitleInput(value) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()
  return [...text].slice(0, SESSION_TITLE_MAX_LENGTH).join('')
}

/** The automatic title of a session object, whether or not a custom title hides it. */
export function autoTitleOf(session) {
  return cleanSessionTitle(session?.customTitle ? session.autoTitle : session?.title)
}

/** What the editor starts with: the shown title. */
export function editableTitleOf(session) {
  return normalizeTitleInput(session?.customTitle || autoTitleOf(session))
}

/**
 * What finishing an edit means. Unchanged text (including an untouched automatic title) changes nothing; an empty
 * field returns a renamed session to its automatic title; anything else becomes the session's own title.
 * @returns {{ action: 'none' } | { action: 'rename', title: string | null }}
 */
export function renameIntent(session, input) {
  const next = normalizeTitleInput(input)
  const custom = normalizeTitleInput(session?.customTitle)
  if (!next) return custom ? { action: 'rename', title: null } : { action: 'none' }
  if (next === custom) return { action: 'none' }
  if (!custom && next === editableTitleOf(session)) return { action: 'none' }
  return { action: 'rename', title: next }
}

/** The title fields of a session object once `customTitle` (null: none) is its title. */
export function titleFieldsWith(session, customTitle) {
  const auto = session?.customTitle ? session.autoTitle : session?.title
  return customTitle
    ? { title: customTitle, customTitle, autoTitle: auto || undefined }
    : { title: auto || '', customTitle: undefined, autoTitle: undefined }
}

/** Placeholder of an emptied field: what the session will be called. */
export function renamePlaceholder(session) {
  const auto = autoTitleOf(session)
  return auto ? `留空恢复为“${auto}”` : '留空恢复自动标题'
}

/**
 * Titles renamed on this page, shown at once on every surface (list rows, session manager, the open session)
 * while lists and state snapshots catch up. `titles` is a reactive object: sessionId -> { customTitle, at }.
 * A list response requested after a rename was confirmed is the server's truth and retires the local entry.
 */
export function createSessionTitleSync({ titles, write, onError = () => {}, now = () => Date.now() }) {
  const pending = new Map()

  // Plain property reads (never Object.hasOwn): a reactive `titles` tracks them, so shown titles follow at once.
  function apply(session) {
    const entry = session?.sessionId ? titles[session.sessionId] : undefined
    if (!entry || typeof entry !== 'object') return session
    return { ...session, ...titleFieldsWith(session, entry.customTitle || null) }
  }

  /** Renames now on this page and stores it; resolves to the stored title, rejects (and restores) on failure. */
  async function rename(sessionId, title) {
    if (!sessionId) throw new Error('sessionId is required')
    const previous = typeof titles[sessionId] === 'object' ? titles[sessionId] : undefined
    titles[sessionId] = { customTitle: title || null, at: Infinity }
    const token = {}
    pending.set(sessionId, token)
    try {
      const result = await write(sessionId, title || null)
      const stored = typeof result?.customTitle === 'string' ? result.customTitle : null
      if (pending.get(sessionId) === token) titles[sessionId] = { customTitle: stored, at: now() }
      return stored
    } catch (error) {
      if (pending.get(sessionId) === token) {
        if (previous) titles[sessionId] = previous
        else delete titles[sessionId]
      }
      onError(error)
      throw error
    } finally {
      if (pending.get(sessionId) === token) pending.delete(sessionId)
    }
  }

  /** A list page (requested at `requestedAt`) reported a session: newer than the rename, it is the truth. */
  function receive(sessionId, requestedAt) {
    const entry = sessionId ? titles[sessionId] : undefined
    if (entry && typeof entry === 'object' && !pending.has(sessionId) && requestedAt > entry.at) delete titles[sessionId]
  }

  return { apply, rename, receive, busy: sessionId => pending.has(sessionId) }
}

/**
 * Other windows of this browser learn of a rename at once (their open views of the session are synced by the
 * server; their lists refresh). Returns { post, close }; a browser without BroadcastChannel just refreshes later.
 */
export function createRenameChannel(onRename, Channel = globalThis.BroadcastChannel) {
  if (typeof Channel !== 'function') return { post() {}, close() {} }
  const channel = new Channel('neo-session-titles')
  channel.onmessage = event => {
    const data = event?.data
    if (data && typeof data.sessionId === 'string') onRename(data)
  }
  return {
    post: (sessionId, customTitle) => { try { channel.postMessage({ sessionId, customTitle: customTitle || null }) } catch {} },
    close: () => channel.close(),
  }
}
