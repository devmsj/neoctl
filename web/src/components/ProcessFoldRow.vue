<script setup>
// One row standing for the work between two pieces of conversation (brief transcript mode).
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import ToolActivityIcon from './ToolActivityIcon.vue'
import FlipStatusText from './FlipStatusText.vue'
import { activityPhase, activityPurpose } from '../tool-activity.mjs'
import { formatDuration, timingElapsedMs } from '../core-timing.mjs'
const props = defineProps({ fold: Object, expanded: Boolean, running: Boolean, paused: Boolean, timings: { type: Array, default: () => [] }, tick: Number, connected: Boolean })
const emit = defineEmits(['toggle'])
const iconName = line => line.kind === 'thinking' ? 'thinking' : line.toolName || 'subagent_report'
const steps = computed(() => props.fold.lines.filter(line => line.kind !== 'thinking'))
const last = computed(() => props.fold.lines.at(-1))
// Most recent kinds first. While running the lead icon is what is happening now; once finished it is
// the last tool (the model almost always thinks right before it writes, which says nothing).
const icons = computed(() => {
  const source = props.running || !steps.value.length ? props.fold.lines : steps.value
  const names = []
  for (let i = source.length - 1; i >= 0 && names.length < 3; i--) {
    const name = iconName(source[i])
    if (!names.includes(name)) names.push(name)
  }
  return names
})
const lead = computed(() => props.running || !steps.value.length ? last.value : steps.value.at(-1))
const failed = computed(() => steps.value.filter(line => activityPhase(line) === 'failed').length)
const leadPhase = computed(() => {
  const phase = lead.value?.kind === 'thinking' ? (lead.value.live ? 'running' : 'completed') : activityPhase(lead.value)
  if (!props.running && ['running', 'queued', 'generating'].includes(phase)) return 'completed'
  return phase
})
// Concurrent calls overlap: count each concurrent group once, at its longest member.
const duration = computed(() => {
  void props.tick
  let total = 0, group = 0, any = false
  for (const line of steps.value) {
    const record = props.timings.find(item => item.id === line.timing?.id) ?? line.timing
    const ms = timingElapsedMs(record, props.tick, props.connected)
    if (!line.connectPreviousTool) { total += group; group = 0 }
    if (ms !== undefined) { any = true; group = Math.max(group, ms) }
  }
  total += group
  return any ? formatDuration(total) : ''
})
const purposeOf = line => !line ? '' : line.kind === 'thinking' ? '思考' : activityPurpose(line)
// The live step label changes at most every 800ms, like the automatic preview, so bursts do not flicker.
const shown = ref(props.running ? purposeOf(last.value) : '')
let lastSwitch = 0, timer
watch(() => props.running ? purposeOf(last.value) : '', target => {
  clearTimeout(timer)
  const wait = 800 - (Date.now() - lastSwitch)
  if (!target || wait <= 0 || !shown.value) { shown.value = target; lastSwitch = Date.now(); return }
  timer = setTimeout(() => { shown.value = target; lastSwitch = Date.now() }, wait)
})
onBeforeUnmount(() => clearTimeout(timer))
const tooltip = computed(() => [...new Set(props.fold.lines.map(purposeOf))].slice(0, 6).join('；'))
</script>
<template>
  <div class="process-fold-entry" :class="{ 'is-running': running, 'is-expanded': expanded }">
    <button type="button" class="tool-activity-row process-fold-row" :aria-expanded="expanded" :data-tooltip="tooltip" @click="emit('toggle', $event)">
      <span class="process-fold-icons">
        <ToolActivityIcon v-for="(name, index) in icons" :key="name" :name="name" :phase="index === 0 ? leadPhase : 'completed'" :paused="paused" :class="{ 'is-trailing': index > 0 }" />
      </span>
      <span v-if="steps.length" class="process-fold-count"><FlipStatusText :text="String(steps.length)" /></span>
      <span v-if="failed" class="process-fold-failed">×{{ failed }}</span>
      <Transition name="process-fold-purpose"><span v-if="shown" :key="shown" class="process-fold-purpose">{{ shown }}</span></Transition>
      <span v-if="!steps.length && !shown" class="process-fold-purpose is-static">思考</span>
      <span v-if="duration" class="process-fold-duration">{{ duration }}</span>
      <svg class="process-fold-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>
    </button>
  </div>
</template>
<style>
.process-fold-entry { padding-top: 10px; }
.process-fold-row.tool-activity-row { width: 100%; gap: 8px; color: var(--history-secondary); }
.process-fold-icons { display: inline-flex; align-items: center; gap: 3px; flex: none; color: var(--history-icon, var(--purple)); }
.process-fold-icons .activity-icon { width: 16px; height: 16px; stroke-width: 2.4; }
.process-fold-icons .activity-icon.is-trailing { width: 14px; height: 14px; opacity: .5; }
.process-fold-count { font-variant-numeric: tabular-nums; color: var(--history-text); }
.process-fold-failed { color: #cf3f3f; font-variant-numeric: tabular-nums; }
:root[data-theme='dark'] .process-fold-failed { color: #f07878; }
.process-fold-purpose { min-width: 0; flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.process-fold-purpose.is-static { opacity: .85; }
.process-fold-duration { flex: none; font-variant-numeric: tabular-nums; opacity: .75; }
.process-fold-chevron { flex: none; width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; opacity: 0; transition: transform .2s ease, opacity .15s ease; }
.process-fold-row:hover .process-fold-chevron, .process-fold-row:focus-visible .process-fold-chevron, .is-expanded .process-fold-chevron { opacity: .55; }
.is-expanded .process-fold-chevron { transform: rotate(90deg); }
.process-fold-purpose-enter-active { transition: opacity .18s ease, transform .18s ease; }
.process-fold-purpose-leave-active { transition: opacity .12s ease; position: absolute; visibility: hidden; }
.process-fold-purpose-enter-from { opacity: 0; transform: translateY(4px); }
.process-fold-purpose-leave-to { opacity: 0; }
@media (prefers-reduced-motion: reduce) {
  .process-fold-chevron, .process-fold-purpose-enter-active, .process-fold-purpose-leave-active { transition: none; }
}
</style>
