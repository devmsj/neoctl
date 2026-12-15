<script setup>
// A context menu of plain actions, styled and driven like the session menu (keyboard, outside press, scroll).
// target: { x, y, origin } or null; items: [{ key, label, icon, disabled }].
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ChromeIcon from './ChromeIcon.vue'
import { scrollMovesAnchor } from '../overlay-anchor.mjs'

const props = defineProps({ target: Object, items: { type: Array, default: () => [] }, label: { type: String, default: '操作' } })
const emit = defineEmits(['close', 'select'])
const menu = ref(null), left = ref(0), top = ref(0)
let origin
async function position() {
  if (!props.target) return
  origin = props.target.origin || document.activeElement
  left.value = props.target.x; top.value = props.target.y
  await nextTick()
  const bounds = menu.value?.getBoundingClientRect()
  if (!bounds) return
  left.value = Math.max(8, Math.min(props.target.x, innerWidth - bounds.width - 8))
  top.value = Math.max(8, Math.min(props.target.y, innerHeight - bounds.height - 8))
  menu.value?.querySelector('.session-menu-item:not([aria-disabled="true"])')?.focus({ preventScroll: true })
}
watch(() => props.target, position, { immediate: true })
function close(restore = false) {
  if (!props.target) return
  emit('close')
  if (restore && origin?.isConnected) origin.focus?.({ preventScroll: true })
}
// The choice carries its target: closing clears it in the parent. Focus is back on the origin first, so a
// dialog the action opens returns there.
function choose(item) {
  if (item.disabled) return
  const target = props.target
  close(true); emit('select', item.key, target)
}
function outside(event) { if (props.target && !menu.value?.contains(event.target)) close() }
function scroll(event) { if (props.target && !menu.value?.contains(event.target) && scrollMovesAnchor(event, origin)) close() }
function keydown(event) {
  if (!props.target) return
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true) }
  else if (event.key === 'Tab') close()
  else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault()
    const rows = [...(menu.value?.querySelectorAll('.session-menu-item:not([aria-disabled="true"])') || [])]
    const index = rows.indexOf(document.activeElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
    rows[next]?.focus()
  }
}
const onBlur = () => close(), onResize = () => close()
onMounted(() => {
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('keydown', keydown, true)
  document.addEventListener('scroll', scroll, true)
  window.addEventListener('resize', onResize)
  window.addEventListener('blur', onBlur)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outside, true)
  document.removeEventListener('keydown', keydown, true)
  document.removeEventListener('scroll', scroll, true)
  window.removeEventListener('resize', onResize)
  window.removeEventListener('blur', onBlur)
})
</script>

<template>
  <Teleport to="body">
    <div v-if="target" ref="menu" class="session-context-menu" role="menu" :aria-label="label" :style="{ left: left + 'px', top: top + 'px' }" @contextmenu.prevent>
      <button
        v-for="item in items" :key="item.key" type="button" role="menuitem" class="session-menu-item"
        :aria-disabled="item.disabled ? 'true' : undefined" @click="choose(item)"
      ><ChromeIcon v-if="item.icon" :name="item.icon" /><span>{{ item.label }}</span></button>
    </div>
  </Teleport>
</template>
