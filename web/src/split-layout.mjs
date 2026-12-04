// Which sessions the chat area shows side by side, and where. Pure transitions over a plain object, so the
// rules are testable without a browser. The primary panel hosts the page's main view (it keeps the tab
// binding across reloads); it can move and take over another panel's session, but never disappears.
export const MAX_PANELS = 4
export const PRIMARY_KEY = 'main'
/** Edge bands of a panel that split it instead of replacing its session. */
export const SIDE_BAND = 0.28

let sequence = 0
const newKey = () => `p${Date.now().toString(36)}${(++sequence).toString(36)}`
const find = (layout, key) => layout.panels.find(panel => panel.key === key)

export function createLayout() {
  return { panels: [{ key: PRIMARY_KEY, sessionId: '', grow: 1, focusedAt: 0 }], focusedKey: PRIMARY_KEY, maximizedKey: '' }
}
export const isSplit = layout => layout.panels.length > 1
/** The panel showing a session's main agent, or with observe, one of its subagents. */
export const panelOf = (layout, sessionId, observe = '') => sessionId ? layout.panels.find(panel => panel.sessionId === sessionId && (panel.observe || '') === observe) : undefined
export const panelNumber = (layout, key) => layout.panels.findIndex(panel => panel.key === key) + 1

export function focusPanel(layout, key, now = Date.now()) {
  const panel = find(layout, key)
  if (!panel) return
  layout.focusedKey = key
  panel.focusedAt = now
  if (layout.maximizedKey && layout.maximizedKey !== key) layout.maximizedKey = key
}

/** Pointer position across a panel (0..1) to the drop band it falls in. */
export function zoneAt(ratio) {
  return ratio < SIDE_BAND ? 'left' : ratio > 1 - SIDE_BAND ? 'right' : 'center'
}

/** Adds a panel beside refKey, taking half of that panel's width. Returns the new key, or '' when full. */
export function insertPanel(layout, sessionId, refKey, side = 'right', now = Date.now(), observe = '') {
  if (layout.panels.length >= MAX_PANELS) return ''
  const ref = find(layout, refKey) || layout.panels[layout.panels.length - 1]
  const grow = ref.grow / 2
  ref.grow = grow
  const panel = { key: newKey(), sessionId, observe, grow, focusedAt: now }
  layout.panels.splice(layout.panels.indexOf(ref) + (side === 'left' ? 0 : 1), 0, panel)
  layout.maximizedKey = ''
  layout.focusedKey = panel.key
  return panel.key
}

/**
 * Show a session beside the current one: focus it when shown, add a panel while there is room, otherwise
 * reuse the panel the user is least likely to be reading (not focused, idle first, least recently focused).
 * observe opens one of the session's subagents. A reused panel showing a subagent gets a new key: its view
 * is created again for the new content. Returns { action: 'focus' | 'add' | 'replace', key, previousKey }.
 */
export function openBeside(layout, sessionId, { refKey = layout.focusedKey, isRunning = () => false, now = Date.now(), observe = '' } = {}) {
  const shown = panelOf(layout, sessionId, observe)
  if (shown) { focusPanel(layout, shown.key, now); return { action: 'focus', key: shown.key } }
  const added = insertPanel(layout, sessionId, refKey, 'right', now, observe)
  if (added) return { action: 'add', key: added }
  const victim = layout.panels
    .filter(panel => panel.key !== layout.focusedKey)
    // The primary view keeps its own identity; it is replaced only when it is the one choice left.
    .sort((left, right) => Number(left.key === PRIMARY_KEY && Boolean(observe)) - Number(right.key === PRIMARY_KEY && Boolean(observe))
      || Number(isRunning(left.sessionId)) - Number(isRunning(right.sessionId)) || left.focusedAt - right.focusedAt)[0]
  const previousKey = victim.key
  const remount = Boolean(observe || victim.observe) && victim.key !== PRIMARY_KEY
  victim.sessionId = sessionId
  victim.observe = observe
  if (remount) victim.key = newKey()
  if (layout.focusedKey === previousKey) layout.focusedKey = victim.key
  focusPanel(layout, victim.key, now)
  return { action: 'replace', key: victim.key, previousKey }
}

/**
 * Closes a panel; its width goes to the neighbour. Closing the primary panel moves it into its neighbour's
 * place with that neighbour's session instead: returns { resume: sessionId } so the caller switches the main view.
 */
export function closePanel(layout, key) {
  const index = layout.panels.findIndex(panel => panel.key === key)
  if (index < 0 || layout.panels.length < 2) return {}
  const neighbor = layout.panels[index + 1] || layout.panels[index - 1]
  if (key === PRIMARY_KEY) {
    const primary = layout.panels[index]
    layout.panels.splice(index, 1)
    const at = layout.panels.indexOf(neighbor)
    primary.sessionId = neighbor.sessionId
    primary.observe = neighbor.observe || ''
    primary.grow += neighbor.grow
    layout.panels.splice(at, 1, primary)
    if (layout.focusedKey === neighbor.key) layout.focusedKey = PRIMARY_KEY
    if (layout.maximizedKey === neighbor.key || layout.panels.length < 2) layout.maximizedKey = ''
    return { resume: primary.sessionId, removed: neighbor.key }
  }
  const [removed] = layout.panels.splice(index, 1)
  ;(layout.panels[index - 1] || layout.panels[index]).grow += removed.grow
  if (layout.maximizedKey === key || layout.panels.length < 2) layout.maximizedKey = ''
  if (layout.focusedKey === key) layout.focusedKey = [...layout.panels].sort((a, b) => b.focusedAt - a.focusedAt)[0]?.key || PRIMARY_KEY
  return { removed: key, index }
}

/** Drag a panel by its head: center swaps the two, a side moves it next to the target. */
export function movePanel(layout, sourceKey, targetKey, side) {
  if (sourceKey === targetKey) return false
  const from = layout.panels.findIndex(panel => panel.key === sourceKey)
  const to = layout.panels.findIndex(panel => panel.key === targetKey)
  if (from < 0 || to < 0) return false
  if (side === 'center') {
    [layout.panels[from], layout.panels[to]] = [layout.panels[to], layout.panels[from]]
  } else {
    const [panel] = layout.panels.splice(from, 1)
    layout.panels.splice(layout.panels.findIndex(item => item.key === targetKey) + (side === 'left' ? 0 : 1), 0, panel)
  }
  layout.maximizedKey = ''
  return true
}

/**
 * What dropping something on a panel does. source is { sessionId } for a list row or { panelKey } for a
 * dragged panel head. Returns { zone, action } where action is 'insert' | 'replace' | 'move' | '' (blocked).
 */
export function dropAction(layout, source, targetKey, zone) {
  if (!find(layout, targetKey)) return { zone: '', action: '' }
  const shown = source.panelKey ? find(layout, source.panelKey) : panelOf(layout, source.sessionId)
  if (shown) {
    if (shown.key === targetKey) return { zone: source.panelKey ? '' : 'blocked', action: '' }
    return { zone, action: 'move', sourceKey: shown.key }
  }
  if (zone !== 'center' && layout.panels.length >= MAX_PANELS) return { zone: 'blocked', action: '' }
  return { zone, action: zone === 'center' ? 'replace' : 'insert' }
}

export function toggleMaximize(layout, key) {
  if (!find(layout, key) || !isSplit(layout)) return
  layout.maximizedKey = layout.maximizedKey === key ? '' : key
  if (layout.maximizedKey) layout.focusedKey = key
}

/**
 * Gutter drag: the two neighbours share their combined width. Neither is dragged below minWidth pixels; one that
 * is already narrower may only grow (the limit never pushes the gutter on its own).
 */
export function resizePair(layout, leftKey, rightKey, leftWidth, rightWidth, delta, minWidth = 300) {
  const left = find(layout, leftKey), right = find(layout, rightKey)
  if (!left || !right) return
  const total = leftWidth + rightWidth
  const width = Math.max(Math.min(minWidth, leftWidth), Math.min(total - Math.min(minWidth, rightWidth), leftWidth + delta))
  const grow = left.grow + right.grow
  left.grow = grow * width / total
  right.grow = grow - left.grow
}

/**
 * A panel's view switched session or agent by itself (new session, server-side replacement, the agent menu,
 * a subagent that no longer exists falling back to the main agent).
 */
export function assignSession(layout, key, sessionId, observe = '') {
  const panel = find(layout, key)
  if (!panel || !sessionId || (panel.sessionId === sessionId && (panel.observe || '') === observe)) return ''
  panel.sessionId = sessionId
  panel.observe = observe
  // Two panels never show one session's same agent: the newcomer gives way, unless it is the primary view.
  const other = layout.panels.find(item => item !== panel && item.sessionId === sessionId && (item.observe || '') === observe)
  if (!other) return ''
  const leaving = panel.key === PRIMARY_KEY ? other : panel
  closePanel(layout, leaving.key)
  return leaving.key
}
