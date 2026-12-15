<script setup>
// The session list's +: a click creates (a session or a butler). With `items`, hovering opens a small menu below it
// (新建会话 / 添加项目), held open along the path from the button to the menu like the run button's menu; arrow
// keys open it from the keyboard and a touch long press opens it on touch screens.
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { inMenuTriangle } from '../run-menu.mjs'
import ChromeIcon from './ChromeIcon.vue'

const props = defineProps({
  label: { type: String, required: true },
  /** [{ key, label, icon }]; empty: a plain button. */
  items: { type: Array, default: () => [] },
})
const emit = defineEmits(['activate', 'choose'])
const button = ref(null), menu = ref(null), open = ref(false)
let intent, grace, press, listeners, origin, touchStart, consumedPress = false
const point = e => ({ x: e.clientX, y: e.clientY })
const available = () => props.items.length > 0
function cancelPress() { clearTimeout(press); touchStart = null }
function cancelClose() { clearTimeout(grace); grace = undefined }
function close(returnFocus = false) {
  clearTimeout(intent); cancelClose(); cancelPress()
  listeners?.abort(); listeners = null; open.value = false; origin = null
  if (returnFocus) button.value?.focus({ preventScroll: true })
}
function scheduleClose() { grace ??= setTimeout(close, 270) }
function position() {
  if (!open.value || !menu.value || !button.value) return
  const r = button.value.getBoundingClientRect()
  if (!r.width || !r.height) return close()
  const width = menu.value.offsetWidth, height = menu.value.offsetHeight
  menu.value.style.left = `${Math.max(4, Math.min(r.right - width, innerWidth - width - 4))}px`
  menu.value.style.top = `${Math.min(r.bottom + 6, innerHeight - height - 4)}px`
}
function inside(target) { return button.value?.contains(target) || menu.value?.contains(target) }
function track(e) {
  if (e.pointerType === 'touch') return
  if (button.value?.contains(e.target)) origin = point(e)
  if (inside(e.target) || inMenuTriangle(point(e), origin, menu.value?.getBoundingClientRect())) cancelClose()
  else scheduleClose()
}
function escape(e) {
  if (e.key !== 'Escape') return
  e.preventDefault(); e.stopPropagation(); close(true)
}
async function show(focusFirst = false) {
  if (!available()) return
  cancelClose()
  if (!open.value) {
    open.value = true
    listeners = new AbortController()
    const options = { capture: true, signal: listeners.signal }
    document.addEventListener('pointermove', track, options)
    document.addEventListener('pointerdown', e => { if (!inside(e.target)) close() }, options)
    document.addEventListener('focusin', e => { if (!inside(e.target)) close() }, options)
    document.addEventListener('keydown', escape, options)
    document.addEventListener('scroll', () => close(), options)
    window.addEventListener('blur', () => close(), { signal: listeners.signal })
    window.addEventListener('resize', () => close(), { signal: listeners.signal })
    await nextTick(); position()
  }
  if (focusFirst) menu.value?.querySelector('button')?.focus({ preventScroll: true })
}
function enter(e) {
  if (!available() || e.pointerType === 'touch' || !matchMedia('(any-hover: hover)').matches) return
  origin = point(e); cancelClose()
  if (!open.value) intent = setTimeout(show, 120)
}
function leave(e) {
  clearTimeout(intent)
  if (open.value && e.pointerType !== 'touch') scheduleClose()
}
function down(e) {
  consumedPress = false
  if (!available() || e.pointerType !== 'touch' || !e.isPrimary) return
  touchStart = point(e)
  press = setTimeout(() => { consumedPress = true; show() }, 450)
}
function move(e) {
  if (e.pointerType !== 'touch') origin = point(e)
  else if (touchStart && Math.hypot(e.clientX - touchStart.x, e.clientY - touchStart.y) > 10) cancelPress()
}
function activate(e) {
  if (consumedPress && e.detail) { consumedPress = false; return }
  close(); emit('activate', button.value)
}
function buttonKey(e) {
  if (!available() || !['ArrowDown', 'ArrowUp'].includes(e.key)) return
  e.preventDefault(); e.stopPropagation(); show(true)
}
function menuKey(e) {
  if (e.key === 'Tab') { close(true); return }
  if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
  e.preventDefault(); e.stopPropagation(); cancelClose()
  const rows = [...menu.value.querySelectorAll('button')], index = rows.indexOf(document.activeElement)
  rows[(index + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length].focus()
}
function choose(item) {
  const anchor = button.value
  close(true); emit('choose', item.key, anchor)
}
watch(() => props.items.length, n => { if (!n) close() })
onBeforeUnmount(close)
</script>

<template>
  <button ref="button" type="button" class="quick-action quick-new"
    :aria-label="label" :data-tooltip="items.length ? undefined : label"
    :aria-haspopup="items.length ? 'menu' : undefined" :aria-expanded="items.length ? open : undefined"
    @pointerenter="enter" @pointerleave="leave" @pointermove="move" @pointerdown="down" @pointerup="cancelPress" @pointercancel="cancelPress"
    @contextmenu="items.length && $event.pointerType === 'touch' && $event.preventDefault()" @keydown="buttonKey" @click="activate">
    <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" /></svg>
  </button>
  <Teleport to="body">
    <div v-if="open" ref="menu" class="session-context-menu quick-new-menu" role="menu" :aria-label="label"
      @pointerenter="cancelClose" @pointerleave="leave" @keydown="menuKey">
      <button v-for="item in items" :key="item.key" type="button" class="session-menu-item" role="menuitem" tabindex="-1" @click="choose(item)">
        <ChromeIcon v-if="item.icon" :name="item.icon" /><span>{{ item.label }}</span>
      </button>
    </div>
  </Teleport>
</template>

<style>
/* The list's one button: outlined, larger than the search and flag tools beside it. (Global: the list's own
   styles are scoped and do not reach into this component.) */
:root[data-theme] .quick-sessions .quick-new {
  display: grid; place-items: center; flex-shrink: 0; width: 32px; height: 28px; min-height: 0; padding: 0 !important;
  /* Everything derives from the theme accent: a faint accent outline and wash, the accent itself for the mark. */
  border: var(--appearance-border-width, 1px) solid color-mix(in srgb, var(--chrome-accent) 38%, transparent) !important;
  border-radius: var(--appearance-radius, 5px) !important;
  background: color-mix(in srgb, var(--chrome-accent) 7%, color-mix(in srgb, var(--chrome-surface, var(--panel)) 45%, transparent)) !important;
  box-shadow: none !important; transform: none !important;
  color: var(--chrome-accent) !important;
  transition: border-color .15s, color .15s, background .15s;
}
:root[data-theme] .quick-sessions .quick-new:is(:hover, [aria-expanded="true"]) {
  border-color: color-mix(in srgb, var(--chrome-accent) 62%, transparent) !important;
  background: color-mix(in srgb, var(--chrome-accent) 15%, color-mix(in srgb, var(--chrome-surface, var(--panel)) 45%, transparent)) !important;
}
.quick-sessions .quick-new svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; }
.quick-sessions .quick-new:focus-visible { outline: 1px solid var(--chrome-accent); outline-offset: 1px; }
@container quick-list (max-width: 210px) {
  :root[data-theme] .quick-sessions .quick-new { width: 26px; height: 26px; margin-left: 2px; }
}
.quick-new-menu { position: fixed; white-space: nowrap; min-width: 128px; }
@media (prefers-reduced-motion: no-preference) {
  .quick-new-menu { animation: quick-new-menu-in .1s ease-out; }
  @keyframes quick-new-menu-in { from { opacity: 0; transform: translateY(-3px); } }
}
</style>
