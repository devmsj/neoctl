<script setup>
// A terminal step rendered as it reads in a terminal. A run shows its prompt and command; a later interaction
// with the same terminal continues it (typed input or a signal, then the new output), with the command only as
// faint context when nothing above shows it. The caret's color carries the outcome.
// The prompt sticks to the top while the output scrolls under it. A command taller than three lines keeps a
// three-line window: the live preview scrolls through it by itself; an expanded view lets the reader scroll it.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { decodeTerminalParts } from '../terminal-observation.mjs'
const props = defineProps({ view: { type: Object, required: true }, continued: Boolean, autoscroll: { type: Boolean, default: true }, paused: Boolean })
const commandLines = computed(() => props.view.command ? props.view.command.split('\n') : [])
const showPrompt = computed(() => props.view.run || (!props.continued && commandLines.value.length > 0))
const commandText = computed(() => {
  const lines = commandLines.value
  if (!props.view.run) return lines.length > 1 ? `${lines[0]} …` : lines[0] || ''
  return lines.join('\n')
})
const box = ref(null), text = ref(null), overflow = ref(0)
// Distance the command text extends beyond its three-line window (wrapping included).
function measure() {
  const outer = box.value, inner = text.value
  overflow.value = outer && inner ? Math.max(0, Math.ceil(inner.scrollHeight - outer.clientHeight)) : 0
}
let resizeObserver
onMounted(() => { resizeObserver = new ResizeObserver(measure); if (box.value) resizeObserver.observe(box.value); if (text.value) resizeObserver.observe(text.value); measure() })
onBeforeUnmount(() => resizeObserver?.disconnect())
watch(() => [commandText.value, showPrompt.value], () => nextTick(() => {
  resizeObserver?.disconnect()
  if (box.value) resizeObserver?.observe(box.value)
  if (text.value) resizeObserver?.observe(text.value)
  measure()
}))
// The window advances one whole line at a time, so it always shows complete lines: rest at the top, step down at
// a reading pace, rest at the end, return. A command being written shows its end.
const LINE = 18, offset = ref(0)
let timer = 0
function stopTicker() { clearTimeout(timer); timer = 0 }
function tick(at) {
  const lines = Math.round(overflow.value / LINE)
  if (!lines) { offset.value = 0; return }
  const next = at >= lines ? 0 : at + 1
  timer = setTimeout(() => { offset.value = next; tick(next) }, at === 0 ? 1600 : at >= lines ? 2000 : 1000)
}
watch(() => [props.autoscroll, overflow.value, props.view.draft, props.paused], () => {
  stopTicker(); offset.value = 0
  if (props.autoscroll && overflow.value && !props.view.draft && !props.paused && !matchMedia('(prefers-reduced-motion: reduce)').matches) tick(0)
}, { immediate: true })
onBeforeUnmount(stopTicker)
const commandMotion = computed(() => {
  if (!props.autoscroll || !overflow.value) return undefined
  return { transform: `translateY(-${props.view.draft ? overflow.value : offset.value * LINE}px)` }
})
// Decoding is per finished view; a live step re-decodes only when its output changes.
const segments = computed(() => decodeTerminalParts(props.view.output))
const cursor = computed(() => props.view.live && !props.view.draft)
const SIGNALS = { interrupt: '^C', terminate: 'SIGTERM', kill: 'SIGKILL' }
const end = computed(() => props.view.end || {})
const footer = computed(() => {
  const e = end.value
  switch (e.kind) {
    case 'background': return { text: '后台运行' }
    case 'exit': return { text: `exit ${e.code}`, duration: e.duration }
    case 'timeout': return { text: '超时', duration: e.duration }
    case 'killed': return { text: e.signal != null ? `已终止 ${e.signal}` : '已终止', duration: e.duration }
    case 'failed': return { text: '启动失败' }
    case 'error': return { text: e.text }
    case 'interrupted': return { text: '已中断' }
    case 'ok': return e.duration ? { duration: e.duration } : null
    default: return null
  }
})
const groupNumber = value => Number(value).toLocaleString('en-US')
</script>

<template>
  <div class="tv terminal-text" :class="['tone-' + view.tone, { 'is-live': view.live, 'is-continued': continued, 'is-manual': !autoscroll }]">
    <div v-if="showPrompt" class="tv-prompt" :class="{ 'is-ghost': !view.run }">
      <span class="tv-ps"><b v-if="view.dir" class="tv-dir">{{ view.dir }}</b><span class="tv-caret">❯</span></span>
      <span ref="box" class="tv-cmd"><span ref="text" class="tv-cmd-text" :class="{ 'is-scrolling': commandMotion && !view.draft }" :style="commandMotion">{{ commandText }}<i v-if="view.draft" class="tv-cursor"></i></span></span>
    </div>
    <div v-if="view.typed.length || view.signal" class="tv-typed">
      <template v-for="(key, index) in view.typed" :key="index"><kbd v-if="key.key" class="tv-key">{{ key.key }}</kbd><template v-else>{{ key.text }}</template></template>
      <kbd v-if="view.signal" class="tv-key is-signal">{{ SIGNALS[view.signal] }}</kbd>
    </div>
    <div v-if="segments.length || cursor" class="tv-out">
      <template v-for="(part, index) in segments" :key="index">
        <span v-if="part.gap !== undefined" class="tv-gap">省略 {{ groupNumber(part.gap) }} 字符</span>
        <span v-else-if="part.stream === 'stderr'" class="terminal-stderr"><span v-for="(span, spanIndex) in part.spans" :key="spanIndex" :style="span.style">{{ span.text }}</span></span>
        <template v-else><span v-for="(span, spanIndex) in part.spans" :key="spanIndex" :style="span.style">{{ span.text }}</span></template>
      </template>
      <i v-if="cursor" class="tv-cursor"></i>
    </div>
    <div v-if="footer" class="tv-end" :class="['is-' + end.kind, { 'is-zero': end.kind === 'exit' && end.code === 0 }]">
      <span v-if="footer.text">{{ footer.text }}</span><span v-if="footer.duration" class="tv-duration">{{ footer.duration }}</span>
    </div>
  </div>
</template>

<style>
.tv{min-width:0;font:inherit}
/* Sticks like a file header: the output scrolls under it. Ghost context dims its text, never its background. */
.tv-prompt{position:sticky;top:0;z-index:1;display:flex;align-items:baseline;gap:.7ch;min-width:0;background:var(--bg)}
/* Output passing under the prompt fades out instead of being cut mid-line. */
.tv-prompt::after{content:'';position:absolute;left:0;right:0;top:100%;height:6px;background:linear-gradient(var(--bg),transparent);pointer-events:none}
.tv-ps{flex-shrink:0;white-space:nowrap}
.tv-dir{font-weight:600;color:var(--terminal-color-6);margin-right:.7ch}
.tv-caret{font-weight:700;color:var(--purple);transition:color .3s ease}
.tone-ok .tv-caret{color:var(--green)}
.tone-fail .tv-caret{color:var(--red)}
.tone-muted .tv-caret{color:color-mix(in srgb,currentColor 45%,transparent)}
.tv-cmd{display:block;min-width:0;max-height:3lh;overflow:hidden;font-weight:600;white-space:pre-wrap;overflow-wrap:anywhere}
.tv-cmd-text{display:block}
.tv-cmd-text.is-scrolling{transition:transform .32s cubic-bezier(.2,.8,.2,1)}
@media(prefers-reduced-motion:reduce){.tv-cmd-text.is-scrolling{transition:none}}
/* An expanded view never moves by itself: its command window is scrolled by the reader (wheel/touch, no bar). */
.tv.is-manual .tv-cmd{overflow-y:auto;scrollbar-width:none;overscroll-behavior:contain}
.tv.is-manual .tv-cmd::-webkit-scrollbar{display:none}
.tv-prompt.is-ghost>*{opacity:.5}
.tv-prompt.is-ghost .tv-cmd{font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tv-prompt.is-ghost .tv-cmd-text{display:inline}
.tv-typed{white-space:pre-wrap;overflow-wrap:anywhere;font-weight:600;color:var(--purple)}
.tv-key{font:inherit;font-weight:600;padding:0 3px;border-radius:3px;background:color-mix(in srgb,currentColor 13%,transparent)}
.tv-key.is-signal{color:var(--red)}
.tv-out{white-space:pre-wrap;overflow-wrap:anywhere;tab-size:4}
.tv-gap{display:block;margin:2px 0;padding-left:1ch;border-left:2px solid color-mix(in srgb,currentColor 18%,transparent);color:color-mix(in srgb,currentColor 50%,transparent)}
.tv-cursor{display:inline-block;width:.62em;height:1.1em;margin-left:1px;vertical-align:-.18em;background:var(--purple);opacity:.7;animation:tv-blink 1.06s steps(1) infinite}
@keyframes tv-blink{50%{opacity:0}}
@media(prefers-reduced-motion:reduce){.tv-cursor{animation:none}}
.tv-end{display:flex;gap:1.2ch;color:var(--red)}
.tv-end.is-zero{color:var(--green)}
.tv-end.is-timeout{color:var(--terminal-color-3)}
.tv-end.is-background{color:var(--purple)}
.tv-end:is(.is-ok,.is-interrupted){color:color-mix(in srgb,currentColor 50%,transparent)}
.tv-end.is-error span{white-space:pre-wrap;overflow-wrap:anywhere}
.tv-duration{color:color-mix(in srgb,var(--text) 50%,transparent)}
</style>
