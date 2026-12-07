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
  // The field's border + padding (6px) sit outside the title box so the text keeps its exact position.
  const height = Math.max(24, Math.round(box.height) + 8)
  place.value = {
    left: `${Math.round(box.left) - 6}px`, top: `${Math.round(box.top + box.height / 2 - height / 2)}px`,
    width: `${Math.max(80, Math.round(box.width) + 12)}px`, height: `${height}px`,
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
[data-renaming] .quick-title{visibility:hidden}
/* The overlay is teleported to <body>, outside the chrome-scoped form rules, so the legacy global
   `input:not(...)` rules of neo-brutalist-soft.css (2px dark border, code font, hard offset focus shadow) and its
   `* { border-radius: 0 !important }` would win. Important declarations in a cascade layer outrank every unlayered
   important declaration, so the field keeps the chrome look wherever it is mounted without touching other inputs. */
@layer session-title-editor {
  .session-title-editor .session-title-input{box-sizing:border-box!important;width:100%!important;min-width:0!important;height:100%!important;min-height:0!important;margin:0!important;padding:0 5px!important;border:1px solid color-mix(in srgb,var(--chrome-accent) 60%,var(--chrome-line))!important;border-radius:var(--appearance-radius, 5px)!important;background:var(--chrome-surface)!important;color:var(--chrome-text)!important;caret-color:var(--chrome-accent)!important;font:inherit!important;letter-spacing:inherit!important;line-height:normal!important;text-overflow:clip!important;outline:none!important;box-shadow:0 0 0 3px color-mix(in srgb,var(--chrome-accent) 16%,transparent)!important;transform:none!important;transition:border-color .16s ease,box-shadow .16s ease!important;animation:session-title-editor-in .18s ease-out!important}
  /* In place of a manager card title: same type as `.session-card-title strong`, padding and border pulled outside. */
  .session-title-editor:not(.is-overlay) .session-title-input{height:auto!important;margin:-1px 0 -1px -6px!important;font-size:calc(14px * var(--appearance-ui-scale, 1))!important;font-weight:500!important;line-height:1.6!important}
  .session-title-editor .session-title-input::selection{background:color-mix(in srgb,var(--chrome-accent) 26%,transparent)!important;color:inherit!important}
  .session-title-editor .session-title-input::placeholder{color:var(--chrome-faint)!important;opacity:1!important}
  .session-title-editor.is-busy .session-title-input{color:var(--chrome-muted)!important;border-color:var(--chrome-line)!important;box-shadow:0 0 0 3px color-mix(in srgb,var(--chrome-accent) 8%,transparent)!important;cursor:progress!important}
}
@keyframes session-title-editor-in{from{border-color:var(--chrome-line);box-shadow:0 0 0 0 transparent}}
@media(prefers-reduced-motion:reduce){@layer session-title-editor{.session-title-editor .session-title-input{transition:none!important;animation:none!important}}}
</style>
