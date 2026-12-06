// A session's title as shown: '设计' is dropped and the model's placeholder 'neo' counts as no title.
export function cleanSessionTitle(value) {
  const title = String(value || '').replace(/设计/g, '').trim()
  return title === 'neo' ? '' : title
}

/**
 * The title shown for a session object (list row or state snapshot): a title the user chose is shown exactly as
 * written; only automatic (model) titles are cleaned.
 */
export function sessionTitleOf(session) {
  const custom = typeof session?.customTitle === 'string' ? session.customTitle.trim() : ''
  return custom || cleanSessionTitle(session?.title)
}
