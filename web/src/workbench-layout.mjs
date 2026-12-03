// Which sessions the workbench shows, and where. Pure state transitions over a plain object, so the rules
// are testable without a browser: panels the user is reading are never replaced by themselves.
export const PANEL_LIMIT = Object.freeze({ min: 1, max: 4, initial: 2 })
export const WORKBENCH_STORAGE_KEY = 'neoctl-web.workbench.v1'

let sequence = 0
const newKey = () => `p${Date.now().toString(36)}${(++sequence).toString(36)}`
const clampCapacity = value => Math.min(PANEL_LIMIT.max, Math.max(PANEL_LIMIT.min, Math.round(Number(value)) || PANEL_LIMIT.initial))

export function createLayout(saved) {
  const panels = []
  const seen = new Set()
  for (const item of Array.isArray(saved?.panels) ? saved.panels : []) {
    const sessionId = String(item?.sessionId || '').trim()
    if (!sessionId || seen.has(sessionId)) continue
    seen.add(sessionId)
    panels.push({ key: newKey(), sessionId, pinned: item.pinned === true, focusedAt: 0 })
  }
  const layout = { panels, capacity: clampCapacity(saved?.capacity), focusedKey: '', maximizedKey: '' }
  fitCapacity(layout)
  layout.focusedKey = layout.panels[0]?.key || ''
  return layout
}

export function serializeLayout(layout) {
  return {
    capacity: layout.capacity,
    panels: layout.panels.filter(panel => panel.sessionId).map(panel => ({ sessionId: panel.sessionId, pinned: panel.pinned })),
  }
}

export function focusPanel(layout, key, now = Date.now()) {
  const panel = layout.panels.find(item => item.key === key)
  if (!panel) return
  layout.focusedKey = key
  panel.focusedAt = now
}

/**
 * Show a session: focus it when already shown, add a panel while there is room, otherwise replace the
 * panel the user is least likely to be reading (unpinned, not focused, idle first, least recently focused).
 * Returns { action: 'focus' | 'add' | 'replace' | 'full', key }.
 */
export function openSession(layout, sessionId, { isRunning = () => false, now = Date.now() } = {}) {
  const existing = sessionId ? layout.panels.find(panel => panel.sessionId === sessionId) : undefined
  if (existing) { focusPanel(layout, existing.key, now); return { action: 'focus', key: existing.key } }
  if (layout.panels.length < layout.capacity) {
    const panel = { key: newKey(), sessionId, pinned: false, focusedAt: now }
    layout.panels.push(panel)
    layout.focusedKey = panel.key
    if (layout.maximizedKey) layout.maximizedKey = panel.key
    return { action: 'add', key: panel.key }
  }
  const victim = replaceable(layout, isRunning)
  if (!victim) return { action: 'full', key: '' }
  const replacement = { key: newKey(), sessionId, pinned: false, focusedAt: now }
  layout.panels.splice(layout.panels.indexOf(victim), 1, replacement)
  layout.focusedKey = replacement.key
  if (layout.maximizedKey) layout.maximizedKey = replacement.key
  return { action: 'replace', key: replacement.key }
}

function replaceable(layout, isRunning) {
  const candidates = layout.panels.filter(panel => !panel.pinned && panel.key !== layout.focusedKey)
  candidates.sort((left, right) => Number(isRunning(left.sessionId)) - Number(isRunning(right.sessionId)) || left.focusedAt - right.focusedAt)
  return candidates[0]
}

export function closePanel(layout, key) {
  const index = layout.panels.findIndex(panel => panel.key === key)
  if (index < 0) return
  layout.panels.splice(index, 1)
  if (layout.maximizedKey === key) layout.maximizedKey = ''
  if (layout.focusedKey === key) {
    const next = [...layout.panels].sort((left, right) => right.focusedAt - left.focusedAt)[0]
    layout.focusedKey = next?.key || ''
  }
}

export function togglePin(layout, key) {
  const panel = layout.panels.find(item => item.key === key)
  if (panel) panel.pinned = !panel.pinned
}

export function toggleMaximize(layout, key) {
  layout.maximizedKey = layout.maximizedKey === key ? '' : key
  if (layout.maximizedKey) layout.focusedKey = key
}

/** A panel's view created or switched its session (new session, server-side replacement). */
export function assignSession(layout, key, sessionId) {
  const panel = layout.panels.find(item => item.key === key)
  if (!panel || !sessionId || panel.sessionId === sessionId) return
  // Two panels never show one session: the one that just arrived gives way.
  const other = layout.panels.find(item => item !== panel && item.sessionId === sessionId)
  panel.sessionId = sessionId
  if (other) closePanel(layout, panel.key)
}

/** Fewer panels fit: the least recently focused unpinned ones close (their sessions keep running). */
export function setCapacity(layout, capacity) {
  layout.capacity = clampCapacity(capacity)
  fitCapacity(layout)
}

function fitCapacity(layout) {
  while (layout.panels.length > layout.capacity) {
    const victim = layout.panels.filter(panel => !panel.pinned && panel.key !== layout.focusedKey).sort((left, right) => left.focusedAt - right.focusedAt)[0]
      ?? layout.panels.filter(panel => !panel.pinned).sort((left, right) => left.focusedAt - right.focusedAt)[0]
    if (!victim) break
    closePanel(layout, victim.key)
  }
}

/** Empty slots take running sessions that are not shown yet; occupied panels are never replaced. */
export function fillWithRunning(layout, runningSessionIds, now = Date.now()) {
  const added = []
  for (const sessionId of runningSessionIds) {
    if (layout.panels.length >= layout.capacity) break
    if (!sessionId || layout.panels.some(panel => panel.sessionId === sessionId)) continue
    const panel = { key: newKey(), sessionId, pinned: false, focusedAt: 0 }
    layout.panels.push(panel)
    added.push(panel.key)
  }
  if (!layout.focusedKey && layout.panels[0]) focusPanel(layout, layout.panels[0].key, now)
  return added
}

/** Grid shape for n visible panels: side by side up to three, two by two for four. */
export function panelColumns(count) {
  return count >= 4 ? 2 : Math.max(1, count)
}
