// Widths of the session list (navigation) and the information column on wide screens. Pure rules, so they
// are testable without a browser. A width the user dragged overrides the appearance setting; a column dragged
// narrower than its content can show folds into a thin rail that opens again with a click.
export const RAIL_WIDTH = 12
export const MIN_CHAT_WIDTH = 420
// The chat grid's padding and gap around the conversation at their widest (3 x 16px).
export const CHAT_GUTTERS = 48
export const COLUMN_LIMITS = Object.freeze({
  // collapseBelow sits under min: between them the column resists, below it folds.
  navigation: Object.freeze({ min: 168, max: 420, collapseBelow: 128 }),
  information: Object.freeze({ min: 176, max: 420, collapseBelow: 136 }),
})
// What a column shows when nobody dragged it: the appearance setting, else the responsive default.
export const DEFAULT_TRACKS = Object.freeze({
  navigation: 'var(--appearance-navigation-track, clamp(168px, calc(28vw - 64px), 280px))',
  information: 'var(--appearance-information-track, clamp(176px, calc(26vw - 52px), 300px))',
})
export const COLUMNS_STORAGE_KEY = 'neoctl-web.columns.v1'
export const SIDES = Object.freeze(['navigation', 'information'])
export const otherSide = side => side === 'navigation' ? 'information' : 'navigation'

/** Saved state, normalized: { navigation, information } each { width: number | null, collapsed }. */
export function readColumns(saved) {
  const columns = {}
  for (const [side, limits] of Object.entries(COLUMN_LIMITS)) {
    const value = saved?.[side]
    const width = Number(value?.width)
    columns[side] = {
      width: value?.width != null && Number.isFinite(width) && width > 0 ? Math.round(Math.min(limits.max, Math.max(limits.min, width))) : null,
      collapsed: value?.collapsed === true,
    }
  }
  return columns
}

/**
 * A drag proposes a width. Below collapseBelow the column folds (its last width is kept for when it opens);
 * otherwise it stays between its minimum and maxWidth (the room the chat can give).
 */
export function resizeColumn(side, column, proposed, maxWidth = Infinity) {
  const limits = COLUMN_LIMITS[side]
  if (!Number.isFinite(proposed)) return { ...column }
  if (proposed < limits.collapseBelow) return { width: column.width, collapsed: true }
  const upper = Math.max(limits.min, Math.min(limits.max, maxWidth))
  return { width: Math.round(Math.min(upper, Math.max(limits.min, proposed))), collapsed: false }
}

/**
 * The widest a drag may make a column: the chat keeps MIN_CHAT_WIDTH now (start + chat - min), and the
 * column stays within the viewport cap columnTrack applies, so the edge never runs ahead of the column.
 */
export function dragLimit({ start, chat, viewport, other }) {
  return Math.min(start + Math.max(0, chat - MIN_CHAT_WIDTH), viewport - other - MIN_CHAT_WIDTH - CHAT_GUTTERS)
}

// The other column's track as CSS: what the cap leaves room for. Its own cap is not repeated (no cycle).
function otherTrack(side, columns, otherHidden) {
  if (otherHidden) return '0px'
  const other = columns[otherSide(side)]
  if (other.collapsed) return `${RAIL_WIDTH}px`
  return other.width == null ? DEFAULT_TRACKS[otherSide(side)] : `${other.width}px`
}

/**
 * The CSS track for a column: the rail, a dragged width, or undefined for the default (appearance) track.
 * A dragged width gives way when the window narrows, so the chat keeps MIN_CHAT_WIDTH while it can; the
 * column's minimum still wins in a window too small for both.
 */
export function columnTrack(side, columns, { otherHidden = false } = {}) {
  const column = columns[side]
  if (column.collapsed) return `${RAIL_WIDTH}px`
  if (column.width == null) return undefined
  const limits = COLUMN_LIMITS[side]
  return `clamp(${limits.min}px, ${column.width}px, calc(100vw - ${otherTrack(side, columns, otherHidden)} - ${MIN_CHAT_WIDTH + CHAT_GUTTERS}px))`
}

export function resetColumn() { return { width: null, collapsed: false } }
