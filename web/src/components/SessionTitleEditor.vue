<script setup>
// In-place session title editing. Enter or leaving the field saves, Esc cancels. Without `anchor` the field takes
// the title's place in the surrounding layout; with `anchor` (a title element in a list this component does not
// own) it is laid over that element, follows it while open and hides the text underneath.
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { SESSION_TITLE_MAX_LENGTH } from '../session-rename.mjs'
const props = defineProps({
  value: { type: String, default: '' },
  placeholder: { type: String, default: '' },
  anchor: { type: Object, default: null },
  busy: Boolean,
  label: { type: String, default: '会话名称' },
})
const emit = defineEmits(['commit', 'cancel'])
const input = ref(null), editor = ref(null), text = ref(props.value), place = ref(null)
let finished = false, frame = 0, host = null

function finish(kind) {
  if (finished || props.busy) return
  finished = true
  if (kind === 'commit') emit('commit', text.value)
  else emit('cancel')
}
function keydown(event) {
  // An IME composition's Enter picks a candidate, it does not save.
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); finish('commit') }
  else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish('cancel') }
}
// A menu opened from the field (copy / paste) takes focus for a moment: that is not leaving the field.
const inMenu = node => Boolean(node?.closest?.('[role="menu"]'))
function blur(event) { if (!inMenu(event.relatedTarget)) finish('commit') }
function outside(event) {
  const target = event.target
  if (!editor.value?.contains(target) && !inMenu(target)) finish('commit')
}

// Overlay: copy the title's type so the text does not jump, and track the title while the list scrolls.
function track() {
  frame = 0
  const anchor = props.anchor
  if (!anchor) return
  if (!anchor.isConnected) { finish('cancel'); return }
  const box = anchor.getBoundingClientRect(), style = getComputedStyle(anchor)
  // The list was hidden (a drawer closed, the column folded): leaving the title saves like leaving the field.
  if (!box.width && !box.height) { finish('commit'); return }
  const height = Math.max(22, Math.round(box.height) + 6)
  place.value = {
    left: `${Math.round(box.left) - 5}px`, top: `${Math.round(box.top + box.height / 2 - height / 2)}px`,
    width: `${Math.max(80, Math.round(box.width) + 10)}px`, height: `${height}px`,
    fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight, letterSpacing: style.letterSpacing,
  }
  frame = requestAnimationFrame(track)
}
onMounted(async () => {
  document.addEventListener('pointerdown', outside, true)
  if (props.anchor) {
    host = props.anchor.closest('.quick-session, [data-key]') || props.anchor
    host.setAttribute('data-renaming', '')
    track()
  }
  await nextTick()
  input.value?.focus({ preventScroll: true })
  input.value?.select()
})
// While saving (busy) the field keeps the new text in place until the surfaces underneath show it.
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outside, true)
  cancelAnimationFrame(frame)
  host?.removeAttribute('data-renaming')
})
</script>

<template>
  <Teleport to="body" :disabled="!anchor">
    <span ref="editor" class="session-title-editor" :class="{ 'is-overlay': anchor, 'is-busy': busy }" :style="anchor ? place : undefined" @pointerdown.stop @click.stop @contextmenu.stop>
      <input ref="input" v-model="text" type="text" class="session-title-input" :maxlength="SESSION_TITLE_MAX_LENGTH" :placeholder="placeholder" :aria-label="label" :aria-busy="busy" :readonly="busy" autocomplete="off" spellcheck="false" @keydown="keydown" @blur="blur" />
    </span>
  </Teleport>
</template>

<style>
.session-title-editor{display:flex;flex:1;min-width:0;align-items:center}
.session-title-editor.is-overlay{position:fixed;z-index:9000;display:flex}
.session-title-editor .session-title-input{width:100%;min-width:0;height:100%;min-height:22px;margin:0;padding:0 4px;border:1px solid var(--chrome-accent)!important;border-radius:var(--appearance-radius, 4px);background:var(--chrome-surface,var(--panel))!important;color:var(--chrome-text,var(--text));font:inherit;letter-spacing:inherit;box-shadow:0 0 0 2px var(--chrome-accent-soft)!important;outline:none}
.session-title-editor:not(.is-overlay) .session-title-input{height:auto;padding:1px 5px;font-weight:600}
.session-title-editor .session-title-input::placeholder{color:var(--chrome-faint,var(--muted));opacity:1}
.session-title-editor.is-busy .session-title-input{color:var(--chrome-muted,var(--muted));cursor:progress}
[data-renaming] .quick-title{visibility:hidden}
</style>
