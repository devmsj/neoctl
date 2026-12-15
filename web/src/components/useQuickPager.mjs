import { onBeforeUnmount, ref } from 'vue'

const clamp = value => Math.max(0, Math.min(1, value))
const ease = value => 1 - (1 - clamp(value)) ** 3
const mix = (from, to, t) => from + (to - from) * t
// Keep a little spring at either end, without letting the next page fly out of view.
const spring = distance => .15 * distance / (.4 + distance)
const resist = p => p < 0 ? -spring(-p) : p > 1 ? 1 + spring(p - 1) : p
const destination = (p, velocity) => Math.abs(velocity) > .45 ? Number(velocity > 0) : Number(p > .5)

export function useQuickPager(beginSplit) {
  const root = ref(null), pager = ref(null), active = ref(0)
  let position = 0, left = 0, right = 0, frame, drag, wheel, wheelTimer, suppressClick = false

  // Only paint the track, tab colors and the two block edges; don't rerender rows on every frame.
  function paint(p, l = p, r = p) {
    position = p; left = l; right = r
    const style = root.value.style
    style.setProperty('--track-x', `${-50 * p}%`)
    style.setProperty('--block-left', `${50 * l}%`)
    style.setProperty('--block-right', `${50 * (1 - r)}%`)
    style.setProperty('--butler-color-weight', `${100 * clamp(p)}%`)
  }
  function stopMotion() {
    cancelAnimationFrame(frame)
    clearTimeout(wheelTimer); wheel = null
  }
  function settle(target) {
    stopMotion()
    active.value = target
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || position === target && left === target && right === target) {
      paint(target); return
    }
    const from = position, l = left, r = right, forward = target > from, start = performance.now()
    function step(now) {
      const t = clamp((now - start) / 420)
      const lead = ease(t / .62), trail = ease((t - .16) / .84)
      paint(mix(from, target, ease(t)), mix(l, target, forward ? trail : lead), mix(r, target, forward ? lead : trail))
      if (t < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
  }

  // Reserve the last 28px of the open phone drawer for its existing swipe-to-close gesture.
  const drawerEdge = x => pager.value.closest('.drawer-open') && x >= pager.value.closest('.sidebar').getBoundingClientRect().right - 28
  function touchStart(event) {
    if (event.touches.length === 1 && !drawerEdge(event.touches[0].clientX)) event.stopPropagation()
  }
  function pointerDown(event) {
    if (event.pointerType === 'touch' && drawerEdge(event.clientX)) return
    if (!event.isPrimary || event.button !== 0 || drag) return
    suppressClick = false
    drag = { id: event.pointerId, event, x: event.clientX, y: event.clientY, lastX: event.clientX, lastAt: event.timeStamp, v: 0, live: false }
    window.addEventListener('pointermove', pointerMove, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    window.addEventListener('blur', cancel)
  }
  function stopTracking() {
    if (drag && pager.value?.hasPointerCapture(drag.id)) pager.value.releasePointerCapture(drag.id)
    window.removeEventListener('pointermove', pointerMove, true)
    window.removeEventListener('pointerup', release, true)
    window.removeEventListener('pointercancel', release, true)
    window.removeEventListener('blur', cancel)
    drag = null
  }
  function pointerMove(event) {
    if (event.pointerId !== drag?.id) return
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y
    // Once a desktop session row leaves the sidebar to the right, hand the original
    // press to the existing workspace drag code, not a second, competing gesture.
    if (dx > 8 && event.clientX > pager.value.getBoundingClientRect().right && beginSplit(drag.event)) {
      if (drag.live) settle(active.value)
      stopTracking(); return
    }
    if (!drag.live) {
      if (Math.abs(dx) <= 8 || Math.abs(dx) <= 1.2 * Math.abs(dy)) return
      stopMotion(); drag.live = true; drag.from = position
      pager.value.setPointerCapture(drag.id)
    }
    drag.v = (drag.lastX - event.clientX) / Math.max(1, event.timeStamp - drag.lastAt)
    drag.lastX = event.clientX; drag.lastAt = event.timeStamp
    paint(resist(drag.from - dx / Math.max(1, pager.value.clientWidth)))
  }
  function release(event) {
    if (event.pointerId !== drag?.id) return
    if (event.type === 'pointercancel') { cancel(); return }
    if (drag.live) {
      suppressClick = true
      settle(destination(position, event.timeStamp - drag.lastAt < 100 ? drag.v : 0))
    }
    stopTracking()
  }
  function cancel() {
    if (drag?.live) settle(active.value)
    stopTracking()
  }
  function clickCapture(event) {
    if (!suppressClick || event.detail === 0) return
    suppressClick = false; event.preventDefault(); event.stopPropagation()
  }
  function onWheel(event) {
    if (event.ctrlKey || drag || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return
    event.preventDefault()
    cancelAnimationFrame(frame); clearTimeout(wheelTimer)
    const width = Math.max(1, pager.value.clientWidth)
    const dx = event.deltaX * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? width : 1)
    wheel ??= { p: position, at: event.timeStamp - 16 }
    wheel.p += dx / width
    const velocity = dx / Math.max(1, event.timeStamp - wheel.at)
    wheel.at = event.timeStamp
    paint(resist(wheel.p))
    wheelTimer = setTimeout(() => settle(destination(position, velocity)), 110)
  }
  onBeforeUnmount(() => { stopTracking(); stopMotion() })
  // Another gesture took the press (dragging a session onto a project): stop tracking it here.
  return { root, pager, active, settle, pointerDown, touchStart, clickCapture, onWheel, cancelGesture: cancel }
}
