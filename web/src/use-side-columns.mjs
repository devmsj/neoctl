// Drag to resize the session list and the information column on wide screens; a column dragged too narrow
// folds into a rail, and the rail opens it again (click) or can be dragged out. Rules: side-columns.mjs.
import { computed, nextTick, onBeforeUnmount, reactive, watch } from 'vue'
import { authStorageSuffix } from './auth-state.mjs'
import { COLUMNS_STORAGE_KEY, COLUMN_LIMITS, RAIL_WIDTH, SIDES, columnTrack, dragLimit, otherSide, readColumns, resetColumn, resizeColumn } from './side-columns.mjs'

const KEY_STEP = 16
const CLICK_SLOP = 4
// The click a browser sends right after a drag's pointerup; a deliberate click comes later.
const CLICK_AFTER_DRAG_MS = 80
// Folding and opening glide; the window resizing or a drag never animates.
const SETTLE_MS = 200

/**
 * shell: ref to .shell; mobile: ref, true on phones (drawer and menu cards, untouched here);
 * hidden: side => true when the user hid that column (display controls); onLayout: re-measure the views.
 */
export function useSideColumns({ shell, mobile, hidden = () => false, onLayout = () => {} }) {
  const storageKey = COLUMNS_STORAGE_KEY + authStorageSuffix()
  let saved = null
  try { saved = JSON.parse(localStorage.getItem(storageKey) || 'null') } catch {}
  const columns = reactive(readColumns(saved))
  const persist = () => { try { localStorage.setItem(storageKey, JSON.stringify(columns)) } catch {} }

  const query = side => side === 'navigation' ? ':scope > .sidebar' : '.chat-grid > .right-panel'
  const element = side => shell.value?.querySelector(query(side))
  const control = side => shell.value?.querySelector(`[data-column-control="${side}"]`)
  const chatWidth = () => shell.value?.querySelector('.chat-grid > .split-workspace')?.getBoundingClientRect().width || 0
  const sizes = reactive({ navigation: 0, information: 0 })
  const widthOf = side => {
    if (hidden(side)) return 0
    if (columns[side].collapsed) return RAIL_WIDTH
    return element(side)?.getBoundingClientRect().width || sizes[side] || COLUMN_LIMITS[side].min
  }
  const limitFor = (side, start) => dragLimit({ start, chat: chatWidth(), viewport: innerWidth, other: widthOf(otherSide(side)) })

  // Only wide screens: phones keep the drawer and the menu cards.
  const active = computed(() => !mobile.value)
  const state = reactive({ dragging: '', settling: false })
  const shellClass = computed(() => active.value ? {
    'navigation-collapsed': columns.navigation.collapsed && !hidden('navigation'),
    'information-collapsed': columns.information.collapsed && !hidden('information'),
    'columns-resizing': Boolean(state.dragging),
    'columns-settling': state.settling,
  } : {})
  const shellStyle = computed(() => {
    if (!active.value) return {}
    const style = {}
    for (const side of SIDES) {
      const track = columnTrack(side, columns, { otherHidden: hidden(otherSide(side)) })
      if (track) style[`--${side}-width`] = track
    }
    return style
  })

  // The desktop shell lines its title-bar drag area up with the list and moves its app button off a folded one.
  watch(() => active.value && columns.navigation.collapsed && !hidden('navigation'), collapsed => {
    if (collapsed) document.documentElement.dataset.navigationCollapsed = ''
    else delete document.documentElement.dataset.navigationCollapsed
  }, { immediate: true })
  let observer
  function observe() {
    observer?.disconnect()
    if (typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const side = entry.target.matches('.sidebar') ? 'navigation' : 'information'
        const width = Math.round(entry.borderBoxSize?.[0]?.inlineSize ?? entry.target.getBoundingClientRect().width)
        if (width <= 0) continue
        sizes[side] = width
        if (side === 'navigation') document.documentElement.style.setProperty('--neo-navigation-width', `${width}px`)
      }
    })
    for (const side of SIDES) { const target = element(side); if (target) observer.observe(target) }
  }

  let settleTimer = 0
  /** A fold, an opening or a reset: glide, then let the views re-measure at the final width. */
  function settle() {
    persist()
    state.settling = true
    clearTimeout(settleTimer)
    settleTimer = setTimeout(() => { state.settling = false; onLayout() }, SETTLE_MS)
  }

  let drag = null, suppressClickUntil = 0
  function begin(side, event) {
    if (!active.value || event.button !== 0 || drag) return
    event.preventDefault()
    const start = widthOf(side)
    drag = { side, x: event.clientX, start, max: limitFor(side, start), moved: false, before: { ...columns[side] } }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', cancel)
  }
  function move(event) {
    if (!drag) return
    const delta = (event.clientX - drag.x) * (drag.side === 'navigation' ? 1 : -1)
    if (!drag.moved && Math.abs(delta) < CLICK_SLOP) return
    if (!drag.moved) { drag.moved = true; state.dragging = drag.side; clearTimeout(settleTimer); state.settling = false }
    Object.assign(columns[drag.side], resizeColumn(drag.side, drag.before, drag.start + delta, drag.max))
  }
  function end() {
    const finished = drag
    stop()
    if (!finished?.moved) return
    // The click the browser delivers after a drag must not also open or fold anything.
    suppressClickUntil = performance.now() + CLICK_AFTER_DRAG_MS
    persist()
    nextTick(onLayout)
  }
  function cancel() {
    const cancelled = drag
    stop()
    if (!cancelled?.moved) return
    Object.assign(columns[cancelled.side], cancelled.before)
    suppressClickUntil = performance.now() + CLICK_AFTER_DRAG_MS
    nextTick(onLayout)
  }
  function escape(event) {
    if (event.key !== 'Escape' || !drag?.moved) return
    event.preventDefault(); event.stopPropagation()
    cancel()
  }
  function stop() {
    drag = null
    state.dragging = ''
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', cancel)
    window.removeEventListener('keydown', escape, true)
    window.removeEventListener('blur', cancel)
  }
  // Keyboard users keep their place: the control that replaces the one they used takes the focus.
  function refocus(side, had) {
    if (had) nextTick(() => control(side)?.focus({ preventScroll: true }))
  }
  const holdsFocus = side => Boolean(control(side)?.contains(document.activeElement))

  /** Rail click (mouse or keyboard): opens the folded column at its previous width. */
  function expand(side) {
    if (!active.value || performance.now() < suppressClickUntil || !columns[side].collapsed) return
    const had = holdsFocus(side)
    columns[side].collapsed = false
    refocus(side, had)
    settle()
  }
  function fold(side) {
    const had = holdsFocus(side)
    columns[side].collapsed = true
    refocus(side, had)
    settle()
  }
  /** Double-click or Home: back to the appearance setting (or the responsive default). */
  function reset(side) {
    if (!active.value || performance.now() < suppressClickUntil) return
    const had = holdsFocus(side)
    Object.assign(columns[side], resetColumn())
    refocus(side, had)
    settle()
  }
  /** Keyboard on a resize handle: arrows resize, Enter folds, Home restores the default width. */
  function keydown(side, event) {
    if (!active.value || event.altKey || event.ctrlKey || event.metaKey) return
    const outward = side === 'navigation' ? 'ArrowRight' : 'ArrowLeft', inward = side === 'navigation' ? 'ArrowLeft' : 'ArrowRight'
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); fold(side); return }
    if (event.key === 'Home') { event.preventDefault(); reset(side); return }
    if (event.key !== outward && event.key !== inward) return
    event.preventDefault()
    const start = widthOf(side)
    const step = (event.shiftKey ? 4 : 1) * KEY_STEP
    const next = resizeColumn(side, columns[side], start + (event.key === outward ? step : -step), limitFor(side, start))
    // Keys never fold by accident: they stop at the minimum.
    Object.assign(columns[side], next.collapsed ? { width: COLUMN_LIMITS[side].min, collapsed: false } : next)
    persist()
    nextTick(onLayout)
  }
  /** A newly saved appearance width takes over from a dragged one. */
  function forget(side) {
    if (columns[side].width == null) return
    columns[side].width = null
    settle()
  }
  /** For the separator's aria-valuenow. */
  const valueOf = side => Math.round(columns[side].width ?? sizes[side]) || undefined

  onBeforeUnmount(() => {
    stop()
    clearTimeout(settleTimer)
    observer?.disconnect()
    delete document.documentElement.dataset.navigationCollapsed
    document.documentElement.style.removeProperty('--neo-navigation-width')
  })

  return { columns, sizes, state, active, shellClass, shellStyle, begin, expand, fold, reset, forget, keydown, observe, valueOf, limits: COLUMN_LIMITS }
}
