// Unsent composer content per session, kept in page memory only (a reload or core restart may drop it).
// Nothing runs while typing: the live composer is stashed and restored only when the user switches session.
export const PENDING_NEW_SESSION = '\u0000new'

export function composerDraftKey(sessionId, ownerUsername = '') {
  return `${ownerUsername || ''}:${sessionId || ''}`
}

const ATTACHMENT_LABEL = /^\[(?:img|file)#(\d+)\]$/

/**
 * Label new attachments after those already in the composer they join, so labels stay unique within
 * one submission even when a stashed draft (with its own labels) comes back after a session switch.
 */
export function labelAttachments(existing, attachments) {
  let last = 0
  for (const item of existing || []) last = Math.max(last, Number(ATTACHMENT_LABEL.exec(item?.label || '')?.[1] || 0))
  return attachments.map((item) => {
    const label = `[${item.kind === 'image' ? 'img' : 'file'}#${++last}]`
    return { ...item, label, name: item.name || label }
  })
}

/** @param {{ changed?: () => void }} [options] changed: called after stashed drafts change (not the live composer). */
export function createComposerDrafts({ changed } = {}) {
  const drafts = new Map()
  // A pending/id-less session that later received its id: old key -> new key, for in-flight sends/uploads.
  const aliases = new Map()
  let owner = null

  function resolve(key) {
    for (let hops = 0; key !== null && aliases.has(key) && hops < 8; hops++) key = aliases.get(key)
    return key
  }

  function store(key, draft) {
    if (draft && (draft.text || draft.attachments?.length)) drafts.set(key, { text: draft.text || '', attachments: [...(draft.attachments || [])] })
    else drafts.delete(key)
  }

  return {
    /** Session key the live composer currently belongs to (null until the first session is known). */
    get owner() { return owner },
    /** Bind the live composer to a key without swapping content (initial load, new session getting its id). */
    adopt(key) {
      if (owner === key) return
      if (owner === null || owner === PENDING_NEW_SESSION || (owner.endsWith(':') && !key.endsWith(':'))) {
        if (owner !== null) aliases.set(owner, key)
        aliases.delete(key) // a session handed back its draft (failed new session) owns it again
        owner = key
      }
    },
    /**
     * User-initiated switch: stash the live draft under the current owner and return the draft to show
     * for `key` (empty when none). Returns null when `key` already owns the composer (nothing to change).
     * `fresh`: the composer belongs to a new session nothing was sent in yet. Such a session is not listed
     * and is never reopened by id, so its draft waits as the pending new session's and comes back with the
     * next new session; in-flight work for it (uploads, a failed send) follows it there.
     */
    switchTo(key, live, { fresh = false, toFresh = false } = {}) {
      if (owner === key) return null
      if (owner !== null && fresh && owner !== PENDING_NEW_SESSION) {
        aliases.delete(PENDING_NEW_SESSION)
        aliases.set(owner, PENDING_NEW_SESSION)
        // A blank composer leaves an older pending draft alone; anything typed here is newer.
        if (live?.text || live?.attachments?.length) store(PENDING_NEW_SESSION, live)
      } else if (owner !== null) store(owner, live)
      owner = key
      aliases.delete(key)
      // `toFresh`: opening such a new session by id (a split panel showing it) takes the pending draft too.
      const source = toFresh && !drafts.has(key) && drafts.has(PENDING_NEW_SESSION) ? PENDING_NEW_SESSION : key
      const next = drafts.get(source)
      drafts.delete(source)
      changed?.()
      return next || { text: '', attachments: [] }
    },
    /** Keep content for a session that is not shown now, without overwriting newer content. */
    stashIfEmpty(key, draft) {
      key = resolve(key)
      if (key === null || key === owner || drafts.has(key)) return false
      store(key, draft)
      changed?.()
      return drafts.has(key)
    },
    /** Attachments finished after the user left `key`: add them to that session's stash. False = live composer. */
    appendAttachments(key, attachments) {
      key = resolve(key)
      if (key === null || key === owner) return false
      const draft = drafts.get(key) || { text: '', attachments: [] }
      drafts.set(key, { text: draft.text, attachments: [...draft.attachments, ...labelAttachments(draft.attachments, attachments)] })
      changed?.()
      return true
    },
    /** True when `key` (following id assignment) is the session shown in the live composer. */
    isLive(key) { return resolve(key) === owner },
    /** Forget a deleted session's draft. Returns true when it owned the live composer (caller clears it). */
    release(key) {
      if (drafts.delete(key)) changed?.()
      if (owner !== key) return false
      owner = PENDING_NEW_SESSION
      aliases.delete(PENDING_NEW_SESSION)
      return true
    },
    /** Stashed drafts (not the live composer), for handing them to another view. */
    entries() { return [...drafts].map(([key, draft]) => [key, { text: draft.text, attachments: [...draft.attachments] }]) },
    /**
     * Take a draft handed over from another view: it is newer than any stash here; empty ones change nothing.
     * The pending new session's draft is kept as such, never resolved into whatever session this view created.
     */
    put(key, draft) {
      if (key !== PENDING_NEW_SESSION) key = resolve(key)
      if (key === null || key === owner || !(draft?.text || draft?.attachments?.length)) return false
      store(key, draft)
      changed?.()
      return true
    },
    /** A copy of the stash for key (null when none); the live composer is not a stash. */
    peek(key) {
      const draft = drafts.get(key)
      return draft ? { text: draft.text, attachments: [...draft.attachments] } : null
    },
    has(key) { return drafts.has(key) },
    get size() { return drafts.size },
  }
}
