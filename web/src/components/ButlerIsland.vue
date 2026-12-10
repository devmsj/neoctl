<script setup>
// The duty island of a butler session view: one line at the top of the conversation, centered, not scrolling with
// it. It reads the session's overview, follows its change stream while the view is shown and stops when it closes.
// Duty/reminder changes are requests to the butler, never direct writes to the scheduler.
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { butlerIslandModel, islandSummaryText } from '../butler-island.mjs'
import '../butler-island.css'

const props = defineProps({
  sessionId: { type: String, required: true },
  /** The view's transport: fetch(path, init), resolve(path), events(url). */
  transport: { type: Object, required: true },
  /** The session's run is paused, so Continue is possible. */
  canResume: Boolean, canCompose: Boolean, canSend: Boolean,
  sharedEvents: Boolean, revision: Number,
})
const emit = defineEmits(['shown', 'draft', 'request', 'compose', 'resume', 'configure'])

const overview = ref(null)
const now = ref(Date.now())
const open = ref(false), openKey = ref(''), doneOpen = ref(false)
const root = ref(null), pill = ref(null)
const sheetId = `butler-island-${useId()}`
const model = computed(() => butlerIslandModel(overview.value, { now: now.value, canResume: props.canResume }))
const summaryText = computed(() => islandSummaryText(model.value))
// Groups follow one another, a hairline between them; finished duties fold into one line at the end.
const sections = computed(() => {
  const { groups, done, attention } = model.value
  const list = groups.map((items, index) => ({ key: items[0].status, gap: index > 0 || attention.length > 0, items }))
  if (done.length) list.push({ key: 'done', gap: list.length > 0 || attention.length > 0, toggle: true, items: doneOpen.value ? done : [] })
  return list
})
watch(() => model.value.visible, visible => {
  emit('shown', visible)
  if (!visible) close()
}, { immediate: true })

// One request at a time: changes arriving meanwhile ask for one more read afterwards.
let version = 0, controller, inflight = null, again = false, stream, clock, disposed = false
async function load() {
  const request = ++version
  controller = new AbortController()
  try {
    const response = await props.transport.fetch(`/api/butler/overview?sessionId=${encodeURIComponent(props.sessionId)}`, { signal: controller.signal })
    const body = await response.json().catch(() => ({}))
    // A failed read keeps the last known overview; the next change notice tries again.
    if (request === version && !disposed && response.ok && !body?.error) { overview.value = body; now.value = Date.now() }
  } catch { /* Aborted or offline: keep what is shown. */ }
}
function refresh() {
  if (disposed) return Promise.resolve()
  if (inflight) { again = true; return inflight }
  inflight = load().finally(() => {
    inflight = null
    if (again) { again = false; void refresh() }
  })
  return inflight
}
watch(() => props.revision, () => void refresh())
// Older cores have only the dedicated change stream. New cores share the panel's
// session stream so split views leave room for state, submissions and list requests.
watch(() => props.sharedEvents, shared => {
  stream?.close(); stream = undefined
  if (shared) return
  try {
    stream = props.transport.events(props.transport.resolve(`/api/butler/events?sessionId=${encodeURIComponent(props.sessionId)}`))
    stream.addEventListener('butler.changed', () => void refresh())
  } catch { /* No stream: the island still shows what was read. */ }
}, { immediate: true })
onMounted(() => {
  void refresh()
  // Day labels (今天/明天) and the length of an incident follow the clock.
  clock = setInterval(() => { now.value = Date.now() }, 30_000)
  document.addEventListener('pointerdown', outside, true)
})
onBeforeUnmount(() => {
  disposed = true; version++
  controller?.abort(); stream?.close(); clearInterval(clock)
  document.removeEventListener('pointerdown', outside, true)
})

function toggle() { if (open.value) close(); else open.value = true }
function close(restoreFocus = false) {
  if (!open.value) return
  open.value = false
  if (restoreFocus) pill.value?.focus({ preventScroll: true })
}
function outside(event) { if (open.value && !event.composedPath().includes(root.value)) close() }
function toggleItem(item) { openKey.value = openKey.value === item.key ? '' : item.key }
function draft(item) { close(); emit('draft', item.title) }
function act(entry) {
  close()
  if (entry.action === 'resume') emit('resume')
  else if (entry.action === 'compose') emit('compose')
  else if (entry.action === 'configure') emit('configure')
}
function request(item) {
  if (!props.canSend || !item.requestLabel) return
  close(true)
  emit('request', `${item.requestLabel}「${item.title}」（${item.id}）。请先向我确认，等我回复后再操作。`)
}
</script>

<template>
  <div v-if="model.visible" ref="root" class="butler-island" :class="{ 'is-open': open }" @keydown.esc.stop.prevent="close(true)">
    <button ref="pill" type="button" class="butler-summary" :class="`is-${model.tone}`" :aria-expanded="open" :aria-controls="sheetId" :aria-label="`值守：${summaryText}`" @click="toggle">
      <span class="butler-summary-edge" aria-hidden="true"></span>
      <span class="butler-summary-body">
        <template v-for="(part, index) in model.summary.parts" :key="index">
          <span v-if="index" class="butler-summary-sep" aria-hidden="true"></span>
          <b v-if="part.strong" class="butler-summary-strong">{{ part.text }}</b>
          <span v-else class="butler-summary-text" :class="{ 'is-numeric': part.numeric, 'is-title': part.title }">{{ part.text }}</span>
        </template>
        <span v-if="model.summary.more" class="butler-summary-more">{{ model.summary.more }}</span>
      </span>
    </button>
    <div :id="sheetId" class="butler-sheet" :class="{ 'is-open': open }" role="region" aria-label="托管任务" :inert="!open">
      <div v-for="entry in model.attention" :key="entry.kind" class="butler-attention" :data-kind="entry.kind">
        <p><span>{{ entry.text }}</span><span v-if="entry.reason" class="butler-attention-reason">{{ entry.reason }}</span></p>
        <button v-if="entry.action" type="button" class="butler-btn" :disabled="entry.action === 'compose' && !canCompose || entry.action === 'resume' && !canSend" @click="act(entry)">{{ entry.actionLabel }}</button>
      </div>
      <template v-for="section in sections" :key="section.key">
        <div v-if="section.gap" class="butler-gap" aria-hidden="true"></div>
        <button v-if="section.toggle" type="button" class="butler-done-toggle" :aria-expanded="doneOpen" @click="doneOpen = !doneOpen">{{ doneOpen ? '收起已结束' : `展开已结束 ${model.done.length}` }}</button>
        <div v-for="item in section.items" :key="item.key" class="butler-task" :class="[`is-${item.status}`, { 'is-open': openKey === item.key, 'is-working': item.working }]" :data-key="item.key">
          <button type="button" class="butler-task-row" :aria-expanded="openKey === item.key" @click="toggleItem(item)">
            <span class="butler-task-name">{{ item.title }}</span>
            <span v-if="item.value" class="butler-task-value" :class="item.valueTone && `is-${item.valueTone}`">{{ item.value }}</span>
            <span v-if="item.sub" class="butler-task-sub"><time>{{ item.sub.when }}</time><span>{{ item.sub.text }}</span></span>
          </button>
          <div v-if="item.status === 'needs_user'" class="butler-task-ask">
            <span v-if="item.ask">{{ item.ask }}</span>
            <button type="button" class="butler-btn is-primary" :disabled="!canCompose" @click="draft(item)">写回复</button>
          </div>
          <div class="butler-task-more" :inert="openKey !== item.key">
            <div>
              <div class="butler-task-detail">
                <p v-if="item.detail" class="butler-detail-now">{{ item.detail }}</p>
                <p v-for="(line, position) in item.meta" :key="position" class="butler-detail-meta">{{ line }}</p>
                <ul v-if="item.history.length" class="butler-detail-history">
                  <li v-for="(entry, position) in item.history" :key="position"><time>{{ entry.when }}</time><span>{{ entry.text }}</span></li>
                </ul>
                <div v-if="item.reply || item.requestLabel" class="butler-detail-actions">
                  <button v-if="item.reply" type="button" class="butler-btn" :disabled="!canCompose" @click="draft(item)">引用到输入框</button>
                  <button v-if="item.requestLabel" type="button" class="butler-btn" :data-tooltip="`向管家发送${item.requestLabel}请求`" :disabled="!canSend" @click="request(item)">{{ item.requestLabel }}</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
