<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createIncrementalMarkdown, createRenderThrottle } from '../incremental-markdown.mjs'

/**
 * Streamed compaction summary as Markdown. Completed blocks are parsed and inserted
 * once; only the trailing block is re-rendered, at most once per throttle interval.
 * DOM is written directly (no v-html of the whole text on every token).
 */
const props = defineProps({
  text: { type: String, default: '' },
  /** (markdown: string) => sanitized html */
  render: { type: Function, required: true },
  liveWindow: Boolean,
})

const root = ref(null)
const stable = ref(null)
const tail = ref(null)
let markdown = createIncrementalMarkdown(text => props.render(text), { liveWindow: props.liveWindow })
let renderedTail = ''

function paint() {
  if (!stable.value || !tail.value) return
  const result = markdown.update(props.text)
  if (result.reset) stable.value.replaceChildren()
  if (result.append) {
    const blocks = stable.value
    blocks.insertAdjacentHTML('beforeend', result.append)
    // The automatic observation is a small tail-following viewport, not the archive.
    // Keep surviving elements intact; evict only full old blocks and their leading whitespace.
    if (props.liveWindow) while (blocks.childElementCount > 24) {
      while (blocks.firstChild && blocks.firstChild.nodeType !== 1) blocks.firstChild.remove()
      blocks.firstElementChild.remove()
    }
  }
  if (result.reset || result.tail !== renderedTail) {
    tail.value.innerHTML = result.tail
    renderedTail = result.tail
  }
  // The observation viewport follows its output (sticky bottom) on this event.
  if (result.append || result.reset || result.tail) root.value?.dispatchEvent(new CustomEvent('observation-output', { bubbles: true }))
}

const throttle = createRenderThrottle(paint, { interval: 120 })
onMounted(paint)
watch(() => props.text, () => throttle.request())
watch([() => props.render, () => props.liveWindow], () => {
  markdown = createIncrementalMarkdown(text => props.render(text), { liveWindow: props.liveWindow })
  renderedTail = ''
  stable.value?.replaceChildren()
  throttle.request()
})
onBeforeUnmount(() => throttle.dispose())
defineExpose({ metrics: () => markdown.metrics })
</script>

<template>
  <div ref="root" class="compaction-markdown markdown"><div ref="stable" class="compaction-markdown-blocks"></div><div ref="tail" class="compaction-markdown-tail"></div></div>
</template>
