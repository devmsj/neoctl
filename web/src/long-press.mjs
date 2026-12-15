// Touch long press opens the same context menu as a right click, everywhere: holding a finger still fires a
// contextmenu event at the pressed element. Only a press some handler took (preventDefault) counts: then the
// platform's own late contextmenu and the click that ends the press are dropped. Text fields and selected text
// keep the platform's own long press (selection, copy and paste).

export function installLongPress({ target = window, delay = 450, slop = 10, now = () => performance.now() } = {}) {
  let press = null, swallowUntil = 0
  const native = el => el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') || String(getSelection?.() || '')
  function cancel() { if (press) clearTimeout(press.timer); press = null }
  function fire() {
    const current = press
    if (!current) return
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, clientX: current.x, clientY: current.y, button: 2, view: window })
    current.target.dispatchEvent(event)
    current.fired = event.defaultPrevented
    if (!current.fired) cancel()
  }
  function down(event) {
    cancel()
    if (event.pointerType !== 'touch' || !event.isPrimary || !(event.target instanceof Element) || native(event.target)) return
    press = { x: event.clientX, y: event.clientY, target: event.target, fired: false, timer: setTimeout(fire, delay) }
  }
  function move(event) {
    if (press && !press.fired && event.isPrimary && Math.hypot(event.clientX - press.x, event.clientY - press.y) > slop) cancel()
  }
  function up() {
    if (press?.fired) swallowUntil = now() + 700
    cancel()
  }
  function contextmenu(event) {
    if (!event.isTrusted) return
    // The platform's own long press: after ours it is a duplicate; before ours it wins and ours stands down.
    if (press?.fired || now() < swallowUntil) { event.preventDefault(); event.stopImmediatePropagation(); return }
    cancel()
  }
  function click(event) {
    if (now() >= swallowUntil) return
    swallowUntil = 0
    event.preventDefault(); event.stopImmediatePropagation()
  }
  const options = { capture: true }
  target.addEventListener('pointerdown', down, options)
  target.addEventListener('pointermove', move, options)
  target.addEventListener('pointerup', up, options)
  target.addEventListener('pointercancel', cancel, options)
  target.addEventListener('contextmenu', contextmenu, options)
  target.addEventListener('click', click, options)
  return () => {
    cancel()
    for (const [type, fn] of [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', cancel], ['contextmenu', contextmenu], ['click', click]]) target.removeEventListener(type, fn, options)
  }
}
