<script setup>
// The subagent glyph (one agent routing to two), drawn on ChromeIcon's grid and stroke. The filled node
// shows whose transcript is in view: the root for the main agent, a branch for a subagent.
defineProps({ active: { type: String, default: 'main' } })
</script>
<template>
  <svg class="agent-tree-icon" :data-active="active" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect class="agent-tree-node" :class="{ filled: active === 'main' }" x="2.5" y="7.75" width="4.5" height="4.5" rx="1.2" />
    <path d="M7 10h3M10 5.5v9M10 5.5h2.5M10 14.5h2.5" />
    <rect class="agent-tree-node" :class="{ filled: active === 'sub' }" x="12.5" y="3.25" width="4.5" height="4.5" rx="1.2" />
    <rect class="agent-tree-node" x="12.5" y="12.25" width="4.5" height="4.5" rx="1.2" />
  </svg>
</template>
<style>
.agent-tree-icon { display: block; overflow: visible; }
.agent-tree-node.filled { fill: currentColor; }
</style>
