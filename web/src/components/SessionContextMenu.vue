<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ChromeIcon from './ChromeIcon.vue'
import { scrollMovesAnchor } from '../overlay-anchor.mjs'
import { SESSION_FLAGS, flagColor } from '../session-flags.mjs'
const props = defineProps({
  target: Object, disabledReason: String,
  /** Flag swatches at the top of the menu. */
  flaggable: Boolean,
  /** '' when the session can open beside the current one, otherwise why not (shown / full). */
  splitReason: { type: String, default: null },
  /** 'flag' shows only the swatches (the row's flag button). */
  variant: { type: String, default: 'menu' },
  /** Offers renaming in place (off for read-only administrator viewing). */
  renamable: Boolean,
})
const emit = defineEmits(['close', 'delete', 'split', 'flag', 'rename'])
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
  // Keyboard opening lands on the first action, not on a color.
  const first = menu.value?.querySelector('.session-menu-item:not([aria-disabled="true"])') || menu.value?.querySelector('button:not([aria-disabled="true"])')
  first?.focus({ preventScroll: true })
}
watch(() => props.target, position, { immediate: true })
function close(restore = false) {
  emit('close')
  if (restore && origin?.isConnected) origin.focus?.({ preventScroll: true })
}
function outside(event) { if (!menu.value?.contains(event.target)) close() }
// Streaming in the transcript scrolls continuously; only a scroll that moves
// the clicked session row dismisses the menu.
function scroll(event) { if (!menu.value?.contains(event.target) && scrollMovesAnchor(event, origin)) close() }
function keydown(event) {
  if (!props.target) return
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true) }
  else if (event.key === 'Tab') close()
  else if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault()
    const items = [...(menu.value?.querySelectorAll('button:not([aria-disabled="true"])') || [])]
    const index = items.indexOf(document.activeElement)
    const step = ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : ['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 0
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + step + items.length) % items.length
    items[next]?.focus()
  }
}
function remove() {
  if (props.disabledReason) return
  const session = props.target.session
  close(true); emit('delete', session)
}
function split() {
  if (props.splitReason) return
  const session = props.target.session
  close(true); emit('split', session)
}
function rename() {
  const session = props.target.session, anchor = origin
  close(true); emit('rename', session, anchor)
}
function flag(id) {
  const session = props.target.session
  close(true); emit('flag', session, session.flag === id ? null : id)
}
onMounted(() => {
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('keydown', keydown, true)
  document.addEventListener('scroll', scroll, true)
  window.addEventListener('resize', close)
  window.addEventListener('blur', close)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outside, true)
  document.removeEventListener('keydown', keydown, true)
  document.removeEventListener('scroll', scroll, true)
  window.removeEventListener('resize', close)
  window.removeEventListener('blur', close)
})
</script>
<template>
  <Teleport to="body">
    <div v-if="target" ref="menu" class="session-context-menu" :class="{ 'is-flags': variant === 'flag' }" role="menu" :aria-label="variant === 'flag' ? '标记会话' : '会话操作'" :style="{left:left+'px',top:top+'px'}" @contextmenu.prevent>
      <div v-if="flaggable" class="session-flag-swatches" role="group" aria-label="标记">
        <button v-for="item in SESSION_FLAGS" :key="item.id" type="button" role="menuitemradio" class="session-flag-swatch" :aria-checked="target.session.flag === item.id" :aria-label="item.name" :data-tooltip="item.name" :style="{ '--flag': flagColor(item.id) }" @click="flag(item.id)"></button>
        <button type="button" role="menuitem" class="session-flag-swatch is-clear" :aria-disabled="!target.session.flag" aria-label="清除标记" data-tooltip="清除标记" @click="target.session.flag && flag(null)"><ChromeIcon name="close" /></button>
      </div>
      <template v-if="variant !== 'flag'">
        <hr v-if="flaggable" class="session-menu-divider" />
        <button v-if="renamable" type="button" role="menuitem" class="session-menu-item" data-tooltip="重命名会话" @click="rename"><ChromeIcon name="edit" /><span>重命名</span></button>
        <button v-if="splitReason !== null" type="button" role="menuitem" class="session-menu-item" :aria-disabled="Boolean(splitReason)" :data-tooltip="splitReason || undefined" @click="split"><ChromeIcon name="split" /><span>分屏打开</span></button>
        <button type="button" role="menuitem" class="session-menu-item is-danger" :aria-disabled="Boolean(disabledReason)" :data-tooltip="disabledReason || '删除会话'" @click="remove"><ChromeIcon name="trash"/><span>删除</span></button>
      </template>
    </div>
  </Teleport>
</template>
<style>
.session-context-menu{position:fixed;z-index:10000;min-width:150px;padding:5px;border:var(--appearance-border-width, 1px) solid var(--chrome-line,var(--line));border-radius:var(--appearance-radius, 6px);background:var(--chrome-surface,var(--panel));box-shadow:0 6px 20px #0003;color:var(--chrome-text,var(--text));font:12px/1.5 var(--chrome-sans,sans-serif)}
.session-context-menu.is-flags{min-width:0}
.session-context-menu .session-menu-item{display:flex;align-items:center;gap:9px;width:100%;min-height:32px;padding:7px 10px;border:0!important;border-radius:var(--appearance-radius, 3px);background:transparent!important;color:var(--chrome-text,var(--text));box-shadow:none!important;cursor:pointer;font:inherit;transform:none!important;transition:none!important}
.session-context-menu .session-menu-item.is-danger{color:var(--chrome-danger,var(--red))}
.session-context-menu .session-menu-item .chrome-icon{width:15px;height:15px;flex:0 0 15px}
.session-context-menu .session-menu-item:is(:hover,:focus-visible){background:var(--chrome-hover)!important;outline:none}
.session-context-menu .session-menu-item:is([aria-disabled='true'],:disabled){color:var(--chrome-muted,var(--muted));opacity:.5;cursor:not-allowed}
.session-context-menu .session-menu-divider{border:0;border-top:1px solid var(--chrome-line-soft,var(--line));margin:4px 2px}
.session-flag-swatches{display:flex;align-items:center;gap:7px;padding:6px 6px}
.session-context-menu .session-flag-swatch{display:grid;place-items:center;flex:0 0 16px;width:16px;height:16px;min-height:0;padding:0;border:0!important;border-radius:50%!important;background:var(--flag)!important;box-shadow:none!important;cursor:pointer;transition:transform .12s ease!important}
.session-context-menu .session-flag-swatch:hover{transform:scale(1.15)!important}
.session-context-menu .session-flag-swatch:focus-visible{outline:1px solid var(--chrome-accent);outline-offset:2px}
.session-context-menu .session-flag-swatch[aria-checked='true']{box-shadow:0 0 0 2px var(--chrome-surface,var(--panel)),0 0 0 3px var(--flag)!important}
.session-context-menu .session-flag-swatch.is-clear{margin-left:2px;background:transparent!important;border:1px solid var(--chrome-line,var(--line))!important;color:var(--chrome-faint,var(--muted))}
.session-context-menu .session-flag-swatch.is-clear .chrome-icon{width:9px;height:9px}
.session-context-menu .session-flag-swatch.is-clear[aria-disabled='true']{opacity:.35;cursor:default;transform:none!important}
@media(prefers-reduced-motion:reduce){.session-context-menu .session-flag-swatch{transition:none!important}}
</style>
