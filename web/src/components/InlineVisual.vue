<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { frameUrl, visualSandbox, visualDocument, visualTheme } from '../visual-frame.mjs'

const props = defineProps({ part: Object, paused: Boolean })
const root = ref(), frame = ref()
const near = ref(false), height = ref(84), wide = ref(false)
const ready = ref(false), failed = ref(false)
const mounted = computed(() => (props.part.pending || !!props.part.source) && !props.part.error && near.value && !failed.value)
let visibility, appearance, expire, timeout, update, lastTheme, previewTimer
let connected = false, sentSource, sentPreview

function sendContent() {
  if (!connected || !frame.value) return
  const { pending, preview, source } = props.part
  const target = frame.value.contentWindow
  if (pending) {
    if (sentPreview === undefined) {
      target.postMessage({ content: visualDocument(), preview }, '*')
    } else if (preview !== sentPreview) target.postMessage({ preview }, '*')
    sentPreview = preview
  } else if (source && source !== sentSource) {
    target.postMessage({ content: visualDocument(source) }, '*')
    sentSource = source
  }
}
watch(() => props.part, part => {
  if (!connected) return
  if (!part.pending) {
    clearTimeout(previewTimer); previewTimer = 0
    sendContent()
  } else if (!previewTimer && part.preview !== sentPreview) {
    previewTimer = setTimeout(() => { previewTimer = 0; sendContent() }, 110)
  }
})

function syncTheme() {
  if (!frame.value) return
  const theme = visualTheme(root.value)
  const key = JSON.stringify(theme)
  if (key !== lastTheme) frame.value.contentWindow?.postMessage({ theme }, '*')
  lastTheme = key
}
function receive(event) {
  if (!frame.value || event.source !== frame.value.contentWindow || event.origin !== 'null') return
  const data = event.data
  if (data?.ready === true) {
    connected = true
    sendContent()
    lastTheme = null
    syncTheme()
  } else if (Number.isFinite(data?.height)) {
    clearTimeout(timeout)
    if (data.height <= 0 && props.part.pending) return
    // Float long panels with the transcript, not in a second scroll viewport.
    height.value = Math.max(32, Math.min(16384, Math.ceil(data.height)))
    if (data.wide) wide.value = true
    ready.value = true
  }
}
watch(frame, (element, _, cleanup) => {
  connected = false; sentPreview = sentSource = undefined
  ready.value = false
  if (!element) return
  window.addEventListener('message', receive)
  appearance = new MutationObserver(() => {
    if (!update) update = requestAnimationFrame(() => { update = 0; syncTheme() })
  })
  appearance.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme'] })
  timeout = setTimeout(() => { if (!ready.value) failed.value = true }, 7000)
  cleanup(() => {
    window.removeEventListener('message', receive)
    appearance.disconnect()
    cancelAnimationFrame(update); update = 0
    clearTimeout(timeout); clearTimeout(previewTimer); previewTimer = 0
  })
}, { flush: 'post' })

onMounted(() => {
  visibility = new IntersectionObserver(([entry]) => {
    clearTimeout(expire)
    if (entry.isIntersecting) near.value = true
    else expire = setTimeout(() => { near.value = false }, 1800)
  }, { rootMargin: '360px' })
  visibility.observe(root.value)
})
onBeforeUnmount(() => {
  visibility?.disconnect()
  clearTimeout(expire)
})

</script>

<template>
  <div ref="root" class="inline-visual" :class="[part.placement, { wide }]" :style="{ '--visual-height': height + 'px' }">
    <div v-if="part.error" class="visual-notice">{{ part.error }}</div>
    <div v-else class="visual-panel" :class="{ loading: !ready && !failed, streaming: part.pending }">
      <iframe v-if="mounted" ref="frame" :src="frameUrl" title="对话图示"
        :sandbox="visualSandbox" referrerpolicy="no-referrer" :class="{ ready }"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; fullscreen 'none'; display-capture 'none'" />
      <div v-if="failed" class="visual-notice">图示未能加载</div>
      <div v-else-if="part.pending && near" class="visual-drawing" :class="{ paused }" role="status" :aria-label="paused ? '图示生成暂停' : '正在绘制图示'">
        <span v-if="!ready" class="visual-drawing-label" aria-hidden="true">
          <svg viewBox="0 0 32 18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.65">
            <path pathLength="1" d="M2 14C7 14 8 5 13 5S18 12 22 12 26 4 30 3" />
          </svg>
          {{ paused ? '图示生成暂停' : '正在绘制图示' }}
        </span>
      </div>
    </div>
  </div>
</template>

<style>
.inline-visual { position: relative; max-width: 100%; }
.visual-panel { position: relative; height: var(--visual-height); width: 100%; border: none; padding: 0; background: transparent; color: var(--chrome-text); border-radius: 0; }
.visual-panel iframe { display: block; width: 100%; height: 100%; border: 0; opacity: 0; border-radius: 0; }
.visual-panel iframe.ready { opacity: 1; }
.visual-panel.streaming iframe { pointer-events: none; }
.visual-notice { padding: .65em 0; font-size: 13px; color: var(--chrome-faint); }
.visual-drawing { position: absolute; inset: 0 0 -5px; display: grid; align-items: center; overflow: hidden; pointer-events: none; color: var(--chrome-accent); }
.visual-drawing-label { display: inline-flex; align-items: center; gap: 9px; color: var(--chrome-muted); font: 13px/1.5 var(--chrome-sans); }
.visual-drawing-label svg { width: 30px; height: 18px; color: var(--chrome-accent); }
.visual-drawing::after { content: ''; position: absolute; bottom: 0; left: 0; width: 100%; height: 2px; background: linear-gradient(90deg, transparent, currentColor, transparent); opacity: .48; }
@media (prefers-reduced-motion: no-preference) {
  .visual-panel iframe.ready { animation: visual-enter .24s ease-out; }
  .visual-drawing:not(.paused) path { stroke-dasharray: 1; animation: visual-sketch 1.9s ease-in-out infinite; }
  .visual-drawing:not(.paused)::after { width: 42%; animation: visual-sweep 2.2s ease-in-out infinite; }
  @keyframes visual-enter { from { opacity: 0; transform: translateY(5px); } to { opacity: 1; transform: none; } }
  @keyframes visual-sketch {
    0% { stroke-dashoffset: 1; }
    45%, 58% { stroke-dashoffset: 0; }
    100% { stroke-dashoffset: -1; }
  }
  @keyframes visual-sweep {
    from { transform: translateX(-100%); opacity: .25; }
    50% { opacity: .95; }
    to { transform: translateX(238%); opacity: .25; }
  }
}
</style>
