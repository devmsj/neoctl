<script setup>
// One row standing for the work between two pieces of conversation (brief transcript mode).
// Transitions wait for their transition only: the live shimmer and the breathing icon are infinite
// animations, and Vue would otherwise wait for them and never remove the leaving element.
// Live motion has one focus: the step label rolls like a ticker. Everything else stays put: the lead
// icon cross-fades in its own slot, digits roll only where they change, nothing shifts sideways.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import ToolActivityIcon from './ToolActivityIcon.vue'
import { activityPhase, activityPurpose } from '../tool-activity.mjs'
import { formatDuration, timingElapsedMs } from '../core-timing.mjs'
const props = defineProps({ fold: Object, expanded: Boolean, running: Boolean, paused: Boolean, timings: { type: Array, default: () => [] }, tick: Number, connected: Boolean })
const emit = defineEmits(['toggle'])
const iconName = line => line.kind === 'thinking' ? 'thinking' : line.toolName || 'subagent_report'
const steps = computed(() => props.fold.lines.filter(line => line.kind !== 'thinking'))
const last = computed(() => props.fold.lines.at(-1))
// While running the lead is what is happening now; once settled it is the last tool (the model almost
// always thinks right before it writes, which says nothing).
const lead = computed(() => props.running || !steps.value.length ? last.value : steps.value.at(-1))
const leadName = computed(() => lead.value ? iconName(lead.value) : 'thinking')
const trail = computed(() => {
  const source = props.running || !steps.value.length ? props.fold.lines : steps.value
  const names = []
  for (let i = source.length - 1; i >= 0 && names.length < 2; i--) {
    const name = iconName(source[i])
    if (name !== leadName.value && !names.includes(name)) names.push(name)
  }
  return names
})
const isLive = line => !!line && (line.kind === 'thinking' ? line.live === true : ['running', 'queued', 'generating'].includes(activityPhase(line)))
// Between two steps (the model is choosing the next one) nothing runs: the row breathes instead of freezing.
const waiting = computed(() => props.running && !isLive(last.value))
const leadPhase = computed(() => {
  if (props.running) return waiting.value ? 'completed' : 'running'
  return lead.value?.kind === 'thinking' ? 'completed' : activityPhase(lead.value)
})
const failed = computed(() => steps.value.filter(line => activityPhase(line) === 'failed').length)
const digits = computed(() => [...String(steps.value.length)])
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
// Each label stays at least 900ms, so bursts of quick steps read as a steady ticker, not a flicker.
const shown = ref(props.running ? purposeOf(last.value) : '')
let lastSwitch = 0, timer
watch(() => props.running ? purposeOf(last.value) : '', target => {
  clearTimeout(timer)
  const wait = 900 - (Date.now() - lastSwitch)
  if (!target || wait <= 0 || !shown.value) { shown.value = target; lastSwitch = Date.now(); return }
  timer = setTimeout(() => { shown.value = target; lastSwitch = Date.now() }, wait)
})
onBeforeUnmount(() => clearTimeout(timer))
const tooltip = computed(() => [...new Set(props.fold.lines.map(purposeOf))].slice(0, 6).join('；'))
// A fold born during this run arrives softly; one scrolled back into view (virtual remount) does not.
const born = window.__neoFoldBorn ||= new Map()
const fresh = props.running && !born.has(props.fold.foldKey)
born.set(props.fold.foldKey, true)
</script>
<template>
  <div class="process-fold-entry" :class="{ 'is-running': running, 'is-waiting': waiting, 'is-expanded': expanded, 'is-fresh': fresh, 'is-paused': paused }">
    <button type="button" class="tool-activity-row process-fold-row" :aria-expanded="expanded" :data-tooltip="tooltip" @click="emit('toggle', $event)">
      <span class="process-fold-icons">
        <span class="process-fold-lead"><Transition name="fold-icon" type="transition"><ToolActivityIcon :key="leadName" :name="leadName" :phase="leadPhase" :paused="paused" /></Transition></span>
        <TransitionGroup name="fold-trail" type="transition" tag="span" class="process-fold-trail"><ToolActivityIcon v-for="name in trail" :key="name" :name="name" phase="completed" class="is-trailing" /></TransitionGroup>
      </span>
      <span v-if="steps.length" class="process-fold-count" :aria-label="String(steps.length)">
        <span v-for="(digit, index) in digits" :key="digits.length - index" class="process-fold-digit" aria-hidden="true"><Transition name="fold-digit" type="transition"><span :key="digit">{{ digit }}</span></Transition></span>
      </span>
      <span v-if="failed" class="process-fold-failed">×{{ failed }}</span>
      <span v-if="duration" class="process-fold-duration">{{ duration }}</span>
      <span v-if="steps.length || shown" class="process-fold-ticker"><Transition name="fold-tick" type="transition"><span v-if="shown" :key="shown" class="process-fold-purpose">{{ shown }}</span></Transition></span>
      <span v-else class="process-fold-purpose is-static">思考</span>
      <svg class="process-fold-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>
    </button>
  </div>
</template>
<style>
.process-fold-entry { padding-top: 10px; }
.process-fold-entry.is-fresh { animation: fold-arrive .32s cubic-bezier(.2,.8,.2,1) both; }
.process-fold-row.tool-activity-row { width: 100%; gap: 8px; color: var(--history-secondary); }
.process-fold-icons { display: inline-flex; align-items: center; gap: 3px; flex: none; color: var(--history-icon, var(--purple)); }
.process-fold-lead { display: inline-grid; width: 16px; height: 16px; }
.process-fold-lead > .activity-icon { grid-area: 1 / 1; width: 16px; height: 16px; stroke-width: 2.4; }
.process-fold-trail { position: relative; display: inline-flex; align-items: center; gap: 3px; }
.process-fold-icons .activity-icon.is-trailing { width: 14px; height: 14px; opacity: .45; }
.process-fold-count { display: inline-flex; font-variant-numeric: tabular-nums; color: var(--history-text); }
.process-fold-digit { display: inline-grid; height: 20px; overflow: hidden; }
.process-fold-digit > span { grid-area: 1 / 1; }
.process-fold-failed { color: #cf3f3f; font-variant-numeric: tabular-nums; }
:root[data-theme='dark'] .process-fold-failed { color: #f07878; }
.process-fold-duration { flex: none; font-variant-numeric: tabular-nums; opacity: .7; }
.process-fold-ticker { display: inline-grid; min-width: 0; flex: 0 1 auto; height: 20px; overflow: hidden; }
.process-fold-ticker > .process-fold-purpose { grid-area: 1 / 1; }
.process-fold-purpose { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: opacity .3s ease; }
.process-fold-purpose.is-static { opacity: .85; }
/* Live: a soft highlight drifts through the current step; between steps the label rests and the icon breathes. */
/* A moving mask, not background-clip text: the text keeps its own colour, so themes that restyle
   backgrounds can never make it disappear. */
.is-running:not(.is-waiting) .process-fold-ticker > .process-fold-purpose {
  color: var(--history-text);
  -webkit-mask-image: linear-gradient(100deg, rgb(0 0 0 / .5) 0 38%, #000 50%, rgb(0 0 0 / .5) 62% 100%);
  mask-image: linear-gradient(100deg, rgb(0 0 0 / .5) 0 38%, #000 50%, rgb(0 0 0 / .5) 62% 100%);
  -webkit-mask-size: 260% 100%; mask-size: 260% 100%;
  animation: fold-shimmer 2.6s cubic-bezier(.45,0,.55,1) infinite;
}
.is-waiting .process-fold-ticker > .process-fold-purpose { opacity: .55; }
.is-waiting .process-fold-lead > .activity-icon { animation: fold-breathe 1.8s ease-in-out infinite; }
.is-paused .process-fold-purpose, .is-paused .activity-icon { animation-play-state: paused !important; }
.process-fold-chevron { flex: none; width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; opacity: 0; transition: transform .2s ease, opacity .15s ease; }
.process-fold-row:hover .process-fold-chevron, .process-fold-row:focus-visible .process-fold-chevron, .is-expanded .process-fold-chevron { opacity: .55; }
.is-expanded .process-fold-chevron { transform: rotate(90deg); }
/* Ticker: old label rolls up and out while the new one rolls in, in the same cell. */
.fold-tick-enter-active, .fold-tick-leave-active { transition: transform .28s cubic-bezier(.2,.8,.2,1), opacity .28s ease; }
.fold-tick-enter-from { transform: translateY(65%); opacity: 0; }
.fold-tick-leave-to { transform: translateY(-65%); opacity: 0; }
/* Digits roll only where they change. */
.fold-digit-enter-active, .fold-digit-leave-active { transition: transform .22s cubic-bezier(.2,.8,.2,1), opacity .22s ease; }
.fold-digit-enter-from { transform: translateY(80%); opacity: 0; }
.fold-digit-leave-to { transform: translateY(-80%); opacity: 0; }
/* Lead icon cross-fades in place; trailing icons glide to their new places. */
.fold-icon-enter-active, .fold-icon-leave-active { transition: transform .24s cubic-bezier(.2,.8,.2,1), opacity .2s ease; }
.fold-icon-enter-from, .fold-icon-leave-to { transform: scale(.6); opacity: 0; }
.fold-trail-move, .fold-trail-enter-active, .fold-trail-leave-active { transition: transform .26s cubic-bezier(.2,.8,.2,1), opacity .2s ease; }
.fold-trail-enter-from, .fold-trail-leave-to { transform: scale(.6); opacity: 0; }
.fold-trail-leave-active { position: absolute; }
@keyframes fold-shimmer { from { -webkit-mask-position: 100% 0; mask-position: 100% 0; } to { -webkit-mask-position: 0% 0; mask-position: 0% 0; } }
@keyframes fold-breathe { 0%, 100% { opacity: .45; } 50% { opacity: 1; } }
@keyframes fold-arrive { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .process-fold-entry.is-fresh, .is-running .process-fold-purpose, .is-waiting .activity-icon { animation: none !important; }
  .is-running:not(.is-waiting) .process-fold-ticker > .process-fold-purpose { -webkit-mask-image: none; mask-image: none; }
  .process-fold-chevron, .fold-tick-enter-active, .fold-tick-leave-active, .fold-digit-enter-active, .fold-digit-leave-active,
  .fold-icon-enter-active, .fold-icon-leave-active, .fold-trail-move, .fold-trail-enter-active, .fold-trail-leave-active { transition: none; }
}
</style>
