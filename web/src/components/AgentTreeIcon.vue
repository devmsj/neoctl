<script setup>
import { useId } from 'vue'
// The subagent glyph (one agent routing to two), drawn on ChromeIcon's grid and stroke. The filled node
// shows whose transcript is in view: the root for the main agent, a branch for a subagent.
// notch ({ x, y, width, height } in viewBox units) cuts a pill-shaped gap for a badge drawn over the glyph;
// a cut-out instead of a background-coloured ring reads cleanly on translucent surfaces.
defineProps({ active: { type: String, default: 'main' }, notch: { type: Object, default: null } })
const maskId = `agent-tree-notch-${useId()}`
</script>
<template>
  <svg class="agent-tree-icon" :data-active="active" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <mask v-if="notch" :id="maskId" maskUnits="userSpaceOnUse" x="-30" y="-30" width="80" height="80">
      <rect x="-30" y="-30" width="80" height="80" fill="#fff" stroke="none" />
      <rect :class="['agent-tree-notch', { open: notch.width > 0 }]" fill="#000" stroke="none" :style="{ x: `${notch.x}px`, y: `${notch.y}px`, width: `${notch.width}px`, height: `${notch.height}px`, rx: `${notch.height / 2}px` }" />
    </mask>
    <g :mask="notch ? `url(#${maskId})` : undefined">
      <rect class="agent-tree-node" :class="{ filled: active === 'main' }" x="2.5" y="7.75" width="4.5" height="4.5" rx="1.2" />
      <path d="M7 10h3M10 5.5v9M10 5.5h2.5M10 14.5h2.5" />
      <rect class="agent-tree-node" :class="{ filled: active === 'sub' }" x="12.5" y="3.25" width="4.5" height="4.5" rx="1.2" />
      <rect class="agent-tree-node" x="12.5" y="12.25" width="4.5" height="4.5" rx="1.2" />
    </g>
  </svg>
</template>
<style>
.agent-tree-icon { display: block; overflow: visible; }
.agent-tree-node.filled { fill: currentColor; }
</style>
