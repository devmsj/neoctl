<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { inMenuTriangle, runMenuItems } from '../run-menu.mjs'
import LoadingRing from './LoadingRing.vue'

const props = defineProps({ action: Object, running: Boolean, backgroundTasks: Array, teleportTo: String })
const emit = defineEmits(['activate', 'choose'])
const available = computed(() => props.running && props.action.action === 'pause' && !props.action.disabled)
const items = computed(() => runMenuItems(props.backgroundTasks))
const button = ref(null), menu = ref(null), open = ref(false)
let intent, grace, press, frame, listeners, origin, touchStart, consumedPress = false
const point = e => ({ x: e.clientX, y: e.clientY })
function cancelPress() { clearTimeout(press); touchStart = null }
function cancelClose() { clearTimeout(grace); grace = undefined }
function close(returnFocus = false) {
  clearTimeout(intent); cancelClose(); cancelPress(); cancelAnimationFrame(frame)
  listeners?.abort(); open.value = false; origin = null
  if (returnFocus) button.value?.focus({ preventScroll: true })
}
function scheduleClose() { grace ??= setTimeout(close, 270) }

// A split/embedded view's fixed-position containing block is its panel, not the viewport.
function position() {
  if (!open.value || !menu.value) return
  const r = button.value.getBoundingClientRect()
  if (!r.width || !r.height) return close()
  const layer = props.teleportTo === 'body' ? null : menu.value.parentElement.getBoundingClientRect()
  const left = Math.max(4, Math.min(r.right - (layer?.left || 0) - menu.value.offsetWidth, (layer?.width || innerWidth) - menu.value.offsetWidth - 4))
  const bottom = (layer?.bottom ?? innerHeight) - r.top + 10
  menu.value.style.left = `${left}px`; menu.value.style.bottom = `${bottom}px`
  frame = requestAnimationFrame(position)
}
function inside(target) { return button.value?.contains(target) || menu.value?.contains(target) }
function track(e) {
  if (e.pointerType === 'touch') return
  if (button.value.contains(e.target)) origin = point(e)
  if (inside(e.target) || inMenuTriangle(point(e), origin, menu.value?.getBoundingClientRect())) cancelClose()
  else scheduleClose()
}
function escape(e) {
  if (e.key !== 'Escape') return
  e.preventDefault(); e.stopPropagation(); close(true)
}
async function show(focusFirst = false) {
  if (!available.value) return
  cancelClose()
  if (!open.value) {
    open.value = true
    listeners = new AbortController()
    const options = { capture: true, signal: listeners.signal }
    document.addEventListener('pointermove', track, options)
    document.addEventListener('pointerdown', e => { if (!inside(e.target)) close() }, options)
    document.addEventListener('focusin', e => { if (!inside(e.target)) close() }, options)
    document.addEventListener('keydown', escape, options)
    window.addEventListener('blur', () => close(), { signal: listeners.signal })
    await nextTick(); position()
  }
  if (focusFirst) menu.value?.querySelector('button')?.focus({ preventScroll: true })
}
function enter(e) {
  if (!available.value || e.pointerType === 'touch' || !matchMedia('(any-hover: hover)').matches) return
  origin = point(e); cancelClose()
  if (!open.value) intent = setTimeout(show, 120)
}
function leave(e) {
  clearTimeout(intent)
  if (open.value && e.pointerType !== 'touch') scheduleClose()
}
function down(e) {
  consumedPress = false
  if (!available.value || e.pointerType !== 'touch' || !e.isPrimary) return
  touchStart = point(e)
  press = setTimeout(() => { consumedPress = true; show() }, 450)
}
function move(e) {
  if (e.pointerType !== 'touch') origin = point(e)
  else if (touchStart && Math.hypot(e.clientX - touchStart.x, e.clientY - touchStart.y) > 10) cancelPress()
}
function activate(e) {
  if (consumedPress && e.detail) { consumedPress = false; return }
  close(); emit('activate')
}
function buttonKey(e) {
  if (!available.value || !['ArrowDown', 'ArrowUp'].includes(e.key)) return
  e.preventDefault(); e.stopPropagation(); show(true)
}
function menuKey(e) {
  if (e.key === 'Tab') { close(true); return }
  if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
  e.preventDefault(); e.stopPropagation(); cancelClose()
  const rows = [...menu.value.querySelectorAll('button')], index = rows.indexOf(document.activeElement)
  rows[(index + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length].focus()
}
function choose(item) { close(true); emit('choose', item.path) }
watch(available, ok => { if (!ok) close() })
onBeforeUnmount(close)
</script>

<template>
  <button ref="button" type="button" :class="['primary', 'composer-action', { stop: running }]"
    :disabled="action.disabled" :aria-busy="action.action === 'waiting'" :aria-label="action.label" :data-tooltip="action.label"
    :aria-haspopup="available ? 'menu' : undefined" :aria-expanded="available ? open : undefined"
    @pointerenter="enter" @pointerleave="leave" @pointermove="move" @pointerdown="down" @pointerup="cancelPress" @pointercancel="cancelPress"
    @contextmenu="available && $event.pointerType === 'touch' && $event.preventDefault()" @keydown="buttonKey" @click="activate">
    <LoadingRing v-if="action.action === 'waiting'" class="composer-button-icon" data-action="waiting" />
    <svg v-else-if="action.action === 'send'" class="composer-button-icon" data-action="send" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 16V4m-5 5 5-5 5 5" /></svg>
    <svg v-else-if="action.action === 'interrupt-send'" class="composer-button-icon" data-action="interrupt-send" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 5v10M11 16V4m-4 4 4-4 4 4" /></svg>
    <svg v-else-if="action.action === 'send-now'" class="composer-button-icon" data-action="send-now" viewBox="0 0 20 20" aria-hidden="true"><path d="m4 5 7 5-7 5Zm10 0v10" /></svg>
    <svg v-else-if="action.action === 'continue'" class="composer-button-icon" data-action="continue" viewBox="0 0 20 20" aria-hidden="true"><path d="m6 4 10 6-10 6Z" /></svg>
    <svg v-else class="composer-button-icon" data-action="pause" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4v12M14 4v12" stroke-width="3" /></svg>
  </button>
  <Teleport :to="teleportTo" :defer="teleportTo !== 'body'">
    <div v-if="open" ref="menu" class="session-context-menu composer-run-menu" role="menu" aria-label="运行控制"
      @pointerenter="cancelClose" @pointerleave="leave" @keydown="menuKey">
      <button v-for="item in items" :key="item.path" type="button" class="session-menu-item" role="menuitem" tabindex="-1" @click="choose(item)">
        <span>{{ item.title }}</span><span class="run-menu-hint">{{ item.hint }}</span>
      </button>
    </div>
  </Teleport>
</template>

<style>
.composer-run-menu { white-space: nowrap; pointer-events: auto; }
.run-menu-hint { margin-inline-start: auto; color: var(--chrome-muted, var(--muted)); }
:is(.split-overlay, .neo-sdk-layer):has(> .composer-run-menu:only-child) { pointer-events: none; }
@media (prefers-reduced-motion: no-preference) {
  .composer-run-menu { animation: run-menu-in .1s ease-out; }
  @keyframes run-menu-in { from { opacity: 0; } }
}
</style>
