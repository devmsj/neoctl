<script setup>
// The live preview as a short feed: each step's output is appended at the bottom and earlier outputs glide
// up and fade at the top, so the slot is always full of real output. The slot only grows during a tool phase
// (up to the cap), so nothing below moves up and down; it collapses once when the phase ends.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ToolObservation from './ToolObservation.vue'
import { activityContent } from '../tool-activity.mjs'
import { fileObservationSize } from '../file-observation.mjs'
import { terminalSessionOf, terminalViewSize } from '../terminal-observation.mjs'
import { searchViewSize } from '../search-observation.mjs'
const props = defineProps({ entries: { type: Array, default: () => [] }, currentId: [String, Number], renderText: Function, ownerSessionId: String, paused: Boolean, revisionOf: Function, imagesOf: Function })
const CAP = 190
// Earlier output is there to fill the slot; an earlier step that produced nothing is left out.
const hasOutput = line => { const c = activityContent(line); if (c.file) return fileObservationSize(c) > 0; if (c.terminal) return terminalViewSize(c) > 0; if (c.search) return searchViewSize(c) > 0; return !!(String(c.text || '').trim() || c.command || c.items?.length || c.entries?.length || c.matches?.length || c.results?.length || c.tasks?.length) }
const shown = computed(() => props.entries.filter(entry => entry.view.id === props.currentId || hasOutput(entry.view)))
// A step with the same terminal as the one above continues it, like more lines in the same scrollback.
const continued = computed(() => shown.value.map((entry, index) => { const session = terminalSessionOf(entry.view); return index > 0 && !!session && session === terminalSessionOf(shown.value[index - 1].view) }))
const root = ref(null), stack = ref(null), slot = ref(0), overflow = ref(false)
let observer, glideFrame = 0
function measure() {
  const el = stack.value
  if (!el) return
  const natural = Math.ceil(el.getBoundingClientRect().height)
  if (Math.min(natural, CAP) > slot.value) slot.value = Math.min(natural, CAP)
  overflow.value = natural > slot.value + 1
}
onMounted(() => { observer = new ResizeObserver(measure); if (stack.value) observer.observe(stack.value); measure() })
onBeforeUnmount(() => { observer?.disconnect(); cancelAnimationFrame(glideFrame) })
// A new step's output pushes the earlier ones up: glide them from where they were (FLIP on the stack).
let before = 0
watch(() => shown.value.map(e => e.view.id).join(','), () => { before = stack.value?.getBoundingClientRect().height || 0 }, { flush: 'pre' })
watch(() => shown.value.map(e => e.view.id).join(','), async () => {
  await nextTick()
  const el = stack.value
  if (!el || !before || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const grew = el.getBoundingClientRect().height - before
  if (grew <= 1) return
  cancelAnimationFrame(glideFrame)
  el.style.transition = 'none'; el.style.transform = `translateY(${grew}px)`
  void el.offsetHeight
  glideFrame = requestAnimationFrame(() => { el.style.transition = 'transform .34s cubic-bezier(.2,.8,.2,1)'; el.style.transform = '' })
}, { flush: 'post' })
</script>
<template>
  <div ref="root" class="observation-feed" :class="{ 'is-overflow': overflow }" :style="slot ? { height: slot + 'px' } : undefined">
    <div ref="stack" class="observation-feed-stack">
      <div v-for="(entry, index) in shown" :key="entry.view.id" class="observation-feed-item" :class="{ 'is-stale': entry.view.id !== currentId, 'is-continued': continued[index] }">
        <ToolObservation :render-text="renderText" variant="main" :line="entry.view" :terminal-revision="revisionOf(entry.view)" :owner-session-id="ownerSessionId" :images="imagesOf(entry.raw)" :paused="paused" :continued="continued[index]" />
      </div>
    </div>
  </div>
</template>
<style>
.observation-feed { position: relative; display: flex; flex-direction: column; justify-content: flex-end; overflow: hidden; transition: height .28s cubic-bezier(.2,.8,.2,1); }
/* A thin rail continues the tool icon column down through the feed, tying it to the steps above. */
/* Drawn as a border with a mask fade: themes restyle pseudo-element backgrounds, never this. */
.observation-feed::before { content: ''; position: absolute; z-index: 1; left: calc(var(--activity-icon-inset, 30px) + 8px); top: 0; bottom: 2px; width: 0; border-left: 1px solid color-mix(in srgb, var(--history-icon, var(--purple)) 50%, transparent); -webkit-mask-image: linear-gradient(to bottom, rgb(0 0 0 / .25), #000); mask-image: linear-gradient(to bottom, rgb(0 0 0 / .25), #000); }
.observation-feed.is-overflow { -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 36px); mask-image: linear-gradient(to bottom, transparent 0, #000 36px); }
/* The current file view pins its header at the top edge; keep that edge readable. */
.observation-feed.is-overflow:has(.observation-feed-item:not(.is-stale) :is(.fo-head, .tv-prompt, .so-head)) { -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 6px); mask-image: linear-gradient(to bottom, transparent 0, #000 6px); }
.observation-feed-stack { flex: none; will-change: transform; }
.observation-feed-item.is-stale .tool-observation-viewport { opacity: .42 !important; }
/* Consecutive outputs are separated by a faint short rule that starts at the content column. */
.observation-feed-item + .observation-feed-item { position: relative; margin-top: 6px; }
.observation-feed-item + .observation-feed-item::after { content: ''; position: absolute; top: 0; left: var(--activity-content-inset, 30px); width: 48px; border-top: 1px solid color-mix(in srgb, var(--history-icon, var(--purple)) 22%, transparent); }
/* The same terminal continues without a break: no rule, no gap. */
.observation-feed-item + .observation-feed-item.is-continued { margin-top: 0; }
.observation-feed-item + .observation-feed-item.is-continued::after { content: none; }
.observation-feed-item.is-continued .tool-observation { padding-top: 0; }
@media (prefers-reduced-motion: reduce) { .observation-feed { transition: none; } }
</style>
