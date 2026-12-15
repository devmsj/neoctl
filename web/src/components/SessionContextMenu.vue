<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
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
  /** Projects the session can move to ([{ path, name }]); null hides 移到项目 (read-only, no projects support). */
  projects: { type: Array, default: null },
  /** Offers 置顶 / 取消置顶 (sessions only, not for read-only viewing). */
  pinnable: Boolean,
})
const emit = defineEmits(['close', 'delete', 'split', 'flag', 'rename', 'move', 'new-project', 'pin'])
function pin() {
  const session = props.target.session
  close(true); emit('pin', session, !session.pinned)
}
const menu = ref(null), left = ref(0), top = ref(0)
// 移到项目 opens its projects beside the menu (hover, click or the arrow keys), ending with 新建项目…; butlers are
// not grouped.
const movable = computed(() => props.variant !== 'flag' && Array.isArray(props.projects) && props.target?.session?.mode !== 'butler')
const moveItem = ref(null), submenu = ref(null), submenuOpen = ref(false), submenuAt = ref({ left: 0, top: 0 })
async function openSubmenu(focus = false) {
  if (!movable.value) return
  submenuOpen.value = true
  await nextTick()
  const item = moveItem.value?.getBoundingClientRect(), box = submenu.value?.getBoundingClientRect()
  if (!item || !box) return
  // Beside the menu where it fits, else on its other side, else over it under the item (narrow screens).
  let x = item.right + 4, y = item.top - 5
  if (x + box.width > innerWidth - 8) x = item.left - box.width - 4
  if (x < 8) { x = Math.max(8, Math.min(item.left + 16, innerWidth - box.width - 8)); y = item.bottom + 2 }
  submenuAt.value = { left: x, top: Math.max(8, Math.min(y, innerHeight - box.height - 8)) }
  if (focus) submenu.value?.querySelector('button')?.focus({ preventScroll: true })
}
function closeSubmenu(refocus = false) {
  if (!submenuOpen.value) return
  submenuOpen.value = false
  if (refocus) moveItem.value?.focus({ preventScroll: true })
}
function hoverItem(event) {
  if (event.pointerType === 'touch') return
  if (event.target.closest?.('.session-move-item')) void openSubmenu()
  else if (!event.target.closest?.('.session-submenu') && event.target.closest?.('.session-menu-item, .session-flag-swatch')) closeSubmenu()
}
/** path: a project, or null out of the session's project. */
function move(path) {
  const session = props.target.session
  close(true)
  if (path !== (session.project ?? null)) emit('move', session, path)
}
function newProject() {
  const session = props.target.session, anchor = origin
  close(true); emit('new-project', session, anchor)
}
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
  const inSubmenu = submenuOpen.value && submenu.value?.contains(document.activeElement)
  if (inSubmenu && ['Escape', 'ArrowLeft'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); closeSubmenu(true); return }
  if (!inSubmenu && event.key === 'ArrowRight' && document.activeElement === moveItem.value) { event.preventDefault(); void openSubmenu(true); return }
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true) }
  else if (event.key === 'Tab') close()
  else if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault()
    const scope = inSubmenu ? submenu.value : menu.value
    const items = [...(scope?.querySelectorAll('button:not([aria-disabled="true"])') || [])].filter(item => inSubmenu || !submenu.value?.contains(item))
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
    <div v-if="target" ref="menu" class="session-context-menu" :class="{ 'is-flags': variant === 'flag' }" role="menu" :aria-label="variant === 'flag' ? '标记会话' : '会话操作'" :style="{left:left+'px',top:top+'px'}" @contextmenu.prevent @pointerover="hoverItem">
      <div v-if="flaggable" class="session-flag-swatches" role="group" aria-label="标记">
        <button v-for="item in SESSION_FLAGS" :key="item.id" type="button" role="menuitemradio" class="session-flag-swatch" :aria-checked="target.session.flag === item.id" :aria-label="item.name" :data-tooltip="item.name" :style="{ '--flag': flagColor(item.id) }" @click="flag(item.id)"></button>
        <button type="button" role="menuitem" class="session-flag-swatch is-clear" :aria-disabled="!target.session.flag" aria-label="清除标记" data-tooltip="清除标记" @click="target.session.flag && flag(null)"><ChromeIcon name="close" /></button>
      </div>
      <template v-if="variant !== 'flag'">
        <hr v-if="flaggable" class="session-menu-divider" />
        <button v-if="renamable" type="button" role="menuitem" class="session-menu-item" data-tooltip="重命名会话" @click="rename"><ChromeIcon name="edit" /><span>重命名</span></button>
        <button v-if="pinnable && target.session.mode !== 'butler'" type="button" role="menuitem" class="session-menu-item" @click="pin"><ChromeIcon name="pin" /><span>{{ target.session.pinned ? '取消置顶' : '置顶' }}</span></button>
        <button v-if="splitReason !== null" type="button" role="menuitem" class="session-menu-item" :aria-disabled="Boolean(splitReason)" :data-tooltip="splitReason || undefined" @click="split"><ChromeIcon name="split" /><span>分屏打开</span></button>
        <button v-if="movable" ref="moveItem" type="button" role="menuitem" class="session-menu-item session-move-item" aria-haspopup="menu" :aria-expanded="submenuOpen" @click="openSubmenu(true)"><ChromeIcon name="folder" /><span>移到项目</span><ChromeIcon name="chevron" class="session-move-chevron" /></button>
        <div v-if="submenuOpen" ref="submenu" class="session-context-menu session-submenu" role="menu" aria-label="移到项目" :style="{ left: submenuAt.left + 'px', top: submenuAt.top + 'px' }">
          <button v-for="project in projects" :key="project.path" type="button" role="menuitemradio" class="session-menu-item session-move-target" :aria-checked="target.session.project === project.path" :data-tooltip="project.path" @click="move(project.path)">
            <span class="session-move-check"><ChromeIcon v-if="target.session.project === project.path" name="check" /></span><span class="session-move-name">{{ project.name }}</span>
          </button>
          <hr v-if="projects.length" class="session-menu-divider" />
          <button type="button" role="menuitem" class="session-menu-item session-move-target" @click="newProject"><span class="session-move-check"></span><span class="session-move-name">新建项目…</span></button>
        </div>
        <button v-if="movable && target.session.project" type="button" role="menuitem" class="session-menu-item" @click="move(null)"><ChromeIcon name="incoming" /><span>移出项目</span></button>
        <button type="button" role="menuitem" class="session-menu-item is-danger" :aria-disabled="Boolean(disabledReason)" :data-tooltip="disabledReason || '删除会话'" @click="remove"><ChromeIcon name="trash"/><span>删除</span></button>
      </template>
    </div>
  </Teleport>
</template>
<style>
.session-flag-swatches{display:flex;align-items:center;gap:7px;padding:6px 6px}
.session-context-menu .session-flag-swatch{display:grid;place-items:center;flex:0 0 16px;width:16px;height:16px;min-height:0;padding:0;border:0!important;border-radius:50%!important;background:var(--flag)!important;box-shadow:none!important;cursor:pointer;transition:transform .12s ease!important}
.session-context-menu .session-flag-swatch:hover{transform:scale(1.15)!important}
.session-context-menu .session-flag-swatch:focus-visible{outline:1px solid var(--chrome-accent);outline-offset:2px}
.session-context-menu .session-flag-swatch[aria-checked='true']{box-shadow:0 0 0 2px var(--chrome-surface,var(--panel)),0 0 0 3px var(--flag)!important}
.session-context-menu .session-flag-swatch.is-clear{margin-left:2px;background:transparent!important;border:1px solid var(--chrome-line,var(--line))!important;color:var(--chrome-faint,var(--muted))}
.session-context-menu .session-flag-swatch.is-clear .chrome-icon{width:9px;height:9px}
.session-context-menu .session-flag-swatch.is-clear[aria-disabled='true']{opacity:.35;cursor:default;transform:none!important}
@media(prefers-reduced-motion:reduce){.session-context-menu .session-flag-swatch{transition:none!important}}
.session-context-menu .session-move-item>span{flex:1;text-align:left}
.session-context-menu .session-move-item .session-move-chevron{width:12px;height:12px;flex-basis:12px;color:var(--chrome-faint,var(--chrome-muted))}
.session-context-menu .session-move-item[aria-expanded='true']{background:var(--chrome-hover)!important}
.session-context-menu.session-submenu{min-width:150px;max-width:min(260px,calc(100vw - 16px));max-height:calc(100vh - 16px);overflow:auto;box-sizing:border-box}
.session-context-menu .session-move-target{gap:8px}
.session-context-menu .session-move-target[aria-checked='true']{color:var(--chrome-accent)}
.session-move-check{display:grid;place-items:center;flex:0 0 14px;width:14px;height:14px}
.session-context-menu .session-move-target .session-move-check .chrome-icon{width:13px;height:13px;flex-basis:13px}
.session-move-name{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;text-align:left}
</style>
