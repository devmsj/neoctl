<script setup>
// 新建项目: the folder first (the desktop's own dialog, the folder picker on the web), then a small form with the
// path (editable) and an optional name, defaulting to the folder's name. Mounted per use; it closes itself when the
// folder is not chosen. Anchored under `anchor` when given, else centered.
import { nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import ChromeIcon from './ChromeIcon.vue'
import { projectBaseName } from '../session-projects.mjs'

const props = defineProps({
  anchor: { type: Object, default: null },
  /** ({ title, defaultPath }) -> absolute path, or null when cancelled. */
  pick: Function,
  /** ({ path, name }) -> the new project, or null (the host reports why). */
  create: Function,
  /** A folder already chosen: no picking first. */
  initialPath: { type: String, default: '' },
})
const emit = defineEmits(['close', 'created'])
const form = ref(null), pathInput = ref(null), nameInput = ref(null)
const open = ref(false), busy = ref(false), at = ref(null)
const draft = reactive({ path: '', name: '' })
let picking = false, origin = null

async function choosePath() {
  picking = true
  try { return (await props.pick?.({ title: '选择项目文件夹', defaultPath: draft.path })) || null }
  finally { picking = false }
}
async function place() {
  await nextTick()
  const box = form.value?.getBoundingClientRect()
  if (!box) return
  const anchor = props.anchor?.isConnected ? props.anchor.getBoundingClientRect() : null
  if (!anchor) { at.value = null; return }
  const left = Math.max(8, Math.min(anchor.left, innerWidth - box.width - 8))
  const top = anchor.bottom + 4 + box.height > innerHeight - 8 ? Math.max(8, innerHeight - box.height - 8) : anchor.bottom + 4
  at.value = { left: `${left}px`, top: `${top}px` }
}
async function repick() {
  const path = await choosePath()
  if (path) draft.path = path
  pathInput.value?.focus({ preventScroll: true })
}
async function submit() {
  const path = draft.path.trim()
  if (!path) { pathInput.value?.focus(); return }
  if (busy.value) return
  busy.value = true
  try {
    const project = await props.create?.({ path, name: draft.name.trim() })
    if (project) { emit('created', project); close() }
  } finally { busy.value = false }
}
function close() {
  emit('close')
  if (origin?.isConnected) origin.focus?.({ preventScroll: true })
}
function keydown(event) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
}
function outside(event) {
  if (open.value && !picking && !event.composedPath().includes(form.value)) close()
}
function dismiss() { if (!picking && open.value) close() }
onMounted(async () => {
  origin = document.activeElement
  document.addEventListener('pointerdown', outside, true)
  window.addEventListener('resize', dismiss)
  const path = props.initialPath || await choosePath()
  if (!path) { close(); return }
  draft.path = path
  open.value = true
  await place()
  nameInput.value?.focus({ preventScroll: true })
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outside, true)
  window.removeEventListener('resize', dismiss)
})
</script>

<template>
  <Teleport to="body">
    <form v-if="open" ref="form" class="session-context-menu new-project-form" :class="{ 'is-centered': !at }" role="dialog" aria-label="新建项目" :style="at || undefined" @submit.prevent="submit" @keydown="keydown" @contextmenu.stop>
      <label class="new-project-label" for="new-project-path">目录</label>
      <div class="new-project-field">
        <input id="new-project-path" ref="pathInput" v-model="draft.path" type="text" spellcheck="false" autocomplete="off" class="new-project-path" />
        <button type="button" class="new-project-browse" aria-label="选择文件夹" data-tooltip="选择文件夹" @click="repick"><ChromeIcon name="folder" /></button>
      </div>
      <label class="new-project-label" for="new-project-name">名称</label>
      <input id="new-project-name" ref="nameInput" v-model="draft.name" type="text" spellcheck="false" autocomplete="off" :placeholder="projectBaseName(draft.path) || '默认用目录名'" />
      <div class="new-project-actions">
        <button type="button" class="ghost" @click="close">取消</button>
        <button type="submit" class="primary" :disabled="busy || !draft.path.trim()">创建</button>
      </div>
    </form>
  </Teleport>
</template>

<style scoped>
.new-project-form{display:grid;gap:4px;width:min(288px,calc(100vw - 16px));padding:12px;box-sizing:border-box}
.new-project-form.is-centered{left:50%;top:30%;transform:translate(-50%,0)}
.new-project-label{color:var(--chrome-muted,var(--muted));font-size:11px}
.new-project-field{display:flex;align-items:center;gap:4px;margin-bottom:6px}
:root[data-theme] .new-project-form input{width:100%;min-width:0;height:30px;min-height:0;box-sizing:border-box;font-size:12px}
:root[data-theme] .new-project-form .new-project-path{flex:1;font-family:var(--chrome-mono,ui-monospace,Consolas,monospace)}
:root[data-theme] .new-project-form .new-project-browse{display:grid;place-items:center;flex:0 0 30px;width:30px;height:30px;min-height:0;padding:0!important;border:0!important;border-radius:var(--appearance-radius,5px)!important;background:transparent!important;box-shadow:none!important;color:var(--chrome-muted,var(--muted))!important}
:root[data-theme] .new-project-form .new-project-browse:hover{color:var(--chrome-accent)!important;background:var(--chrome-accent-soft)!important}
.new-project-browse .chrome-icon{width:15px;height:15px;flex-basis:15px}
.new-project-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:10px}
:root[data-theme] .new-project-actions button{min-width:64px;height:28px;min-height:0;padding:0 14px;font-size:12px}
</style>
