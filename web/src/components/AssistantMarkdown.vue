<script setup>
import { computed } from 'vue'
import StreamingMarkdown from './StreamingMarkdown.vue'
import InlineVisual from './InlineVisual.vue'
import { createVisualParser } from '../visual-markdown.mjs'

const props = defineProps({ line: Object, paused: Boolean, resources: Array, renderLine: Function })
const parse = createVisualParser()
const parts = computed(() => parse(props.line.text || '', !!props.line.live))
const visual = computed(() => parts.value.length !== 1 || !!parts.value[0].placement)
</script>

<template>
  <div v-if="!visual && !line.live" class="message-text markdown" v-html="renderLine(line)"></div>
  <div v-else class="message-text markdown" :class="{ 'streaming-markdown': line.live, 'visual-reply': visual }">
    <template v-for="part in parts" :key="part.key">
      <InlineVisual v-if="part.placement" :part="part" :paused="paused" />
      <StreamingMarkdown v-else-if="part.live" :text="part.text" :exposed-resources="resources" />
      <div v-else class="visual-prose" v-html="renderLine({ ...line, text: part.text, live: false })"></div>
    </template>
  </div>
</template>

<style>
.visual-reply { display: flow-root; container: reply / inline-size; width: 100%; }
.visual-prose { display: contents; }
.visual-reply :is(h1,h2,h3,h4,h5,h6,hr,pre,table,blockquote,.markdown-table-scroll,.math-display) { clear: both; }
.visual-reply :is(ul,ol) { display: flow-root; }
.visual-reply .inline-visual { clear: both; margin: .85em 0; }
@container reply (min-width: 540px) {
  .visual-reply .inline-visual:is(.left,.right):not(.wide) { width: 42%; margin-top: .25em; }
  .visual-reply .inline-visual.left:not(.wide) { float: left; margin-right: 1.3em; }
  .visual-reply .inline-visual.right:not(.wide) { float: right; margin-left: 1.3em; }
}
</style>
