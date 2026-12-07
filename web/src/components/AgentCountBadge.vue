<script setup>
import { computed, ref, watch } from 'vue'
import AgentTreeIcon from './AgentTreeIcon.vue'
import { agentBadgeBox, agentBadgeNotch, agentCountText } from '../agent-count.mjs'
// The agent-switch glyph with the number of subagents still working in its top-right corner (none at 0).
const props = defineProps({ count: { type: Number, default: 0 }, active: { type: String, default: 'main' } })
// The box keeps its last size while the badge leaves, so the notch closes where the badge was.
const box = ref(agentBadgeBox(props.count))
const direction = ref('up')
watch(() => props.count, (count, previous) => {
  direction.value = count < previous ? 'down' : 'up'
  if (count > 0) box.value = agentBadgeBox(count)
})
const notch = computed(() => agentBadgeNotch(box.value, props.count > 0))
const text = computed(() => agentCountText(props.count))
</script>
<template>
  <AgentTreeIcon :active="active" :notch="notch" />
  <Transition name="agent-count">
    <span v-if="count > 0" class="agent-count" :style="{ left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` }" aria-hidden="true">
      <Transition :name="`agent-count-roll-${direction}`">
        <span :key="text" class="agent-count-digit">{{ text }}</span>
      </Transition>
    </span>
  </Transition>
</template>
