// Picker popovers (date, colour) render in <body> with fixed positioning so a scrolling dialog never clips them.
// They open below their trigger, flip above when there is no room, and stay inside the enclosing dialog when it fits.
import { nextTick, onBeforeUnmount, ref } from 'vue'
import { composedContains, scrollMovesAnchor } from './overlay-anchor.mjs'

const MARGIN = 8
const GAP = 6

function boundsOf(anchor) {
  const view = { left: MARGIN, top: MARGIN, right: window.innerWidth - MARGIN, bottom: window.innerHeight - MARGIN }
  const host = anchor.closest?.('.page-modal, [role="dialog"], [role="alertdialog"]')
  if (!host) return { view, host: view }
  const r = host.getBoundingClientRect()
  const inner = { left: Math.max(view.left, r.left + MARGIN), top: Math.max(view.top, r.top + MARGIN), right: Math.min(view.right, r.right - MARGIN), bottom: Math.min(view.bottom, r.bottom - MARGIN) }
  return { view, host: inner }
}

/** Fixed coordinates for a popover of `width`x`height` next to `anchor`: below, else above, inside the dialog when it fits. */
export function placePopover(anchor, width, height, align = 'start') {
  const rect = anchor.getBoundingClientRect()
  const { view, host } = boundsOf(anchor)
  const area = host.right - host.left >= width && host.bottom - host.top >= height ? host : view
  const below = area.bottom - rect.bottom - GAP
  const above = rect.top - area.top - GAP
  const up = below < height && above > below
  let top = up ? rect.top - GAP - height : rect.bottom + GAP
  top = Math.max(view.top, Math.min(top, view.bottom - height))
  let left = align === 'end' ? rect.right - width : rect.left
  left = Math.max(area.left, Math.min(left, area.right - width))
  left = Math.max(view.left, Math.min(left, view.right - width))
  return { left: Math.round(left), top: Math.round(top), up }
}

/**
 * Open/close state for a popover anchored to `trigger`. Click outside closes; Escape is handled by the caller.
 * Scrolls that move the trigger and window resizes reposition it.
 */
export function usePickerPopover({ align = 'start', onClose } = {}) {
  const open = ref(false)
  const trigger = ref(null)
  const popover = ref(null)
  const style = ref({ left: '0px', top: '0px', visibility: 'hidden' })
  const placement = ref('below')

  function position(event) {
    if (!open.value || !trigger.value || !popover.value) return
    if (event?.type === 'scroll' && (composedContains(popover.value, event.target) || !scrollMovesAnchor(event, trigger.value))) return
    const { offsetWidth: width, offsetHeight: height } = popover.value
    const spot = placePopover(trigger.value, width, height, align)
    placement.value = spot.up ? 'above' : 'below'
    style.value = { left: spot.left + 'px', top: spot.top + 'px' }
  }
  function outside(event) {
    if (!open.value) return
    const target = event.composedPath?.()[0] || event.target
    if (composedContains(popover.value, target) || composedContains(trigger.value, target)) return
    close(false)
  }
  function listen(on) {
    const method = on ? 'addEventListener' : 'removeEventListener'
    window[method]('resize', position)
    document[method]('scroll', position, true)
    document[method]('pointerdown', outside, true)
  }
  async function show() {
    if (open.value) return
    style.value = { left: '0px', top: '0px', visibility: 'hidden' }
    open.value = true
    listen(true)
    await nextTick()
    position()
  }
  function close(restoreFocus = true) {
    if (!open.value) return
    open.value = false
    listen(false)
    onClose?.()
    if (restoreFocus) nextTick(() => trigger.value?.focus({ preventScroll: true }))
  }
  onBeforeUnmount(() => { if (open.value) { open.value = false; listen(false) } })
  return { open, trigger, popover, style, placement, show, close, position }
}

/** Keep Tab inside a popover: wrap from the last focusable element to the first and back. */
export function trapTab(event, container) {
  if (event.key !== 'Tab' || !container) return
  const items = [...container.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex]')].filter(el => el.tabIndex >= 0 && !el.disabled)
  if (!items.length) return
  const first = items[0], last = items.at(-1)
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
}
