// 指针微光 (外观): the composer and the information cards light up near the pointer (ambience.css). Each lit surface
// gets the pointer in its own coordinates (--neo-px/--neo-py) and how near it is (--neo-pointer-near, 0..1).
// One listener, one update per frame, and nothing at all while the setting is off.
const SURFACES = '.composer, .right-panel > section[data-card]'
const REACH = 90

export function installPointerGlow({ root = document.documentElement, scope = window } = {}) {
  let frame = 0, point = null
  const enabled = () => root.dataset.appearancePointer === 'on'
  function paint() {
    frame = 0
    for (const el of root.querySelectorAll(SURFACES)) {
      if (!point) { el.style.setProperty('--neo-pointer-near', '0'); continue }
      const r = el.getBoundingClientRect()
      const dx = Math.max(r.left - point.x, 0, point.x - r.right), dy = Math.max(r.top - point.y, 0, point.y - r.bottom)
      const near = Math.max(0, 1 - Math.hypot(dx, dy) / REACH)
      el.style.setProperty('--neo-px', `${Math.round(point.x - r.left)}px`)
      el.style.setProperty('--neo-py', `${Math.round(point.y - r.top)}px`)
      el.style.setProperty('--neo-pointer-near', near.toFixed(2))
    }
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(paint) }
  function move(event) {
    if (!enabled() || event.pointerType === 'touch') return
    point = { x: event.clientX, y: event.clientY }; schedule()
  }
  function leave() { if (!point) return; point = null; schedule() }
  scope.addEventListener('pointermove', move, { passive: true })
  scope.document?.addEventListener('pointerleave', leave)
  scope.addEventListener('blur', leave)
  return () => {
    cancelAnimationFrame(frame)
    scope.removeEventListener('pointermove', move)
    scope.document?.removeEventListener('pointerleave', leave)
    scope.removeEventListener('blur', leave)
  }
}
