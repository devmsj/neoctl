<script setup>
// Session tools by group: a group switch sets the whole family, a toggle flips one tool, and its context menu
// (right click, or long press on touch) holds the tool's other actions.
import { computed, ref } from 'vue'
import ToolActivityIcon from './ToolActivityIcon.vue'
import ActionMenu from './ActionMenu.vue'
import { groupTools, resetChanges, toggleGroupChanges, toggleToolChanges } from '../tool-groups.mjs'

const props = defineProps({
  items: { type: Array, default: () => [] },
  /** A response is running: the core refuses changes until it ends. */
  locked: Boolean,
  saving: Boolean,
})
const emit = defineEmits(['apply', 'detail'])
const groups = computed(() => groupTools(props.items))
const usable = computed(() => props.items.filter(tool => tool.available !== false))
const enabledCount = computed(() => usable.value.filter(tool => tool.effectiveEnabled).length)
const customized = computed(() => props.items.some(tool => tool.mode && tool.mode !== 'inherit'))
const switchState = group => group.state === 'on' ? 'true' : group.state === 'mixed' ? 'mixed' : 'false'
const label = tool => tool.presentation?.label || tool.name
// The tool's real name, and only what the toggle itself does not show.
function toggleHint(tool) {
  if (tool.available === false) return `${tool.name}，插件未启用`
  return tool.mode && tool.mode !== 'inherit' ? `${tool.name}，本会话单独设置` : tool.name
}
function apply(changes) { if (!props.locked && !props.saving && Object.keys(changes).length) emit('apply', changes) }

const menu = ref(null)
const menuItems = [{ key: 'detail', label: '查看说明', icon: 'document' }]
function openMenu(event, tool) {
  const box = event.currentTarget.getBoundingClientRect()
  // Keyboard (Shift+F10, menu key) has no pointer position: open below the toggle.
  const pointer = event.clientX > 0 || event.clientY > 0
  menu.value = { x: pointer ? event.clientX : box.left, y: pointer ? event.clientY : box.bottom + 4, origin: event.currentTarget, tool }
}
function onMenu(key, target) {
  if (key === 'detail' && target?.tool) emit('detail', target.tool.name)
}
</script>

<template>
  <div class="tool-board" :aria-busy="saving || undefined">
    <div class="tool-board-head">
      <span class="tool-board-count"><strong>{{ enabledCount }}</strong> / {{ usable.length }} 已启用</span>
      <span v-if="locked" class="tool-board-note" role="status">运行中，结束后可调整</span>
      <button v-else-if="customized" type="button" class="tool-board-reset" :disabled="saving" @click="apply(resetChanges(items))">恢复全局设置</button>
    </div>
    <section v-for="group in groups" :key="group.key" class="tool-group" :data-state="group.state" :aria-label="group.label">
      <header class="tool-group-head">
        <ToolActivityIcon class="tool-group-icon" :name="group.tools[0].name" />
        <strong>{{ group.label }}</strong>
        <span class="tool-group-count">{{ group.on }}/{{ group.total }}</span>
        <span v-if="group.custom" class="tool-group-custom" data-tooltip="本会话已调整" aria-label="本会话已调整" role="img"></span>
        <button
          type="button" role="switch" class="tool-switch" :aria-checked="switchState(group)" :aria-label="`${group.label}：全部开关`"
          :disabled="locked || saving || group.state === 'unavailable'" @click="apply(toggleGroupChanges(group))"
        ><span class="tool-switch-thumb"></span></button>
      </header>
      <div class="tool-toggles">
        <button
          v-for="tool in group.tools" :key="tool.name" type="button" class="tool-toggle"
          :aria-pressed="Boolean(tool.effectiveEnabled)" aria-haspopup="menu" :aria-expanded="menu?.tool.name === tool.name" :data-custom="tool.mode && tool.mode !== 'inherit' ? '' : undefined"
          :disabled="locked || saving || tool.available === false" :data-tooltip="toggleHint(tool)"
          @click="apply(toggleToolChanges(tool))" @contextmenu.prevent="openMenu($event, tool)"
        ><span class="tool-toggle-dot" aria-hidden="true"></span>{{ label(tool) }}</button>
      </div>
    </section>
    <ActionMenu :target="menu" :items="menuItems" :label="menu ? label(menu.tool) : '工具'" @select="onMenu" @close="menu = null" />
  </div>
</template>

<style>
:root[data-theme] .tool-board { display: grid; gap: 10px; }
.tool-board-head { display: flex; align-items: center; gap: 12px; min-height: 30px; color: var(--chrome-muted); font-size: calc(12px * var(--appearance-ui-scale, 1)); }
.tool-board-count strong { color: var(--chrome-text); font: 600 calc(13px * var(--appearance-ui-scale, 1))/1 var(--mono); font-variant-numeric: tabular-nums; }
.tool-board-note { margin-left: auto; color: var(--chrome-faint); }
:root[data-theme] .tool-board-reset {
  margin-left: auto; min-height: 28px; padding: 0 10px; border: 0 !important; box-shadow: none !important;
  background: transparent !important; color: var(--chrome-accent) !important; font-size: calc(12px * var(--appearance-ui-scale, 1));
  border-radius: var(--appearance-radius, 5px) !important;
}
:root[data-theme] .tool-board-reset:hover:not(:disabled) { background: var(--chrome-accent-soft) !important; }

:root[data-theme] .tool-group {
  display: grid; gap: 10px; padding: 12px 12px 12px 14px;
  border: var(--appearance-border-width, 1px) solid var(--chrome-line-soft); border-radius: calc(var(--appearance-radius, 5px) + 3px) !important;
  background: color-mix(in srgb, var(--chrome-surface, transparent) 60%, transparent);
  transition: border-color .18s ease, background-color .18s ease;
}
:root[data-theme] .tool-group[data-state='off'] { background: transparent; }
:root[data-theme] .tool-group[data-state='unavailable'] { opacity: .55; }
.tool-group-head { display: flex; align-items: center; gap: 8px; min-height: 28px; }
.tool-group-head > strong { color: var(--chrome-text); font-size: calc(13px * var(--appearance-ui-scale, 1)); font-weight: 550; }
:root[data-theme] .tool-group-icon { width: 20px; height: 20px; color: var(--chrome-muted); }
.tool-group[data-state='on'] .tool-group-icon, .tool-group[data-state='mixed'] .tool-group-icon { color: var(--chrome-accent); }
.tool-group-count { color: var(--chrome-faint); font: calc(11px * var(--appearance-ui-scale, 1))/1 var(--mono); font-variant-numeric: tabular-nums; }
.tool-group-custom { width: 6px; height: 6px; border-radius: 50% !important; background: var(--chrome-accent); opacity: .8; }

/* Group switch: on, off, or "some" with the thumb resting in the middle. */
:root[data-theme] .tool-switch {
  position: relative; flex: 0 0 34px; width: 34px; height: 20px; min-height: 0; margin-left: auto; padding: 0;
  border: 0 !important; border-radius: 999px !important; box-shadow: none !important; cursor: pointer;
  background: var(--chrome-line) !important; transition: background-color .2s ease;
}
:root[data-theme] .tool-switch[aria-checked='true'] { background: var(--chrome-accent) !important; }
:root[data-theme] .tool-switch[aria-checked='mixed'] { background: color-mix(in srgb, var(--chrome-accent) 45%, var(--chrome-line)) !important; }
.tool-switch-thumb {
  position: absolute; top: 3px; left: 3px; width: 14px; height: 14px; border-radius: 50% !important;
  background: #fff; box-shadow: 0 1px 2px #0000003d; transition: transform .22s cubic-bezier(.2, .7, .2, 1);
}
.tool-switch[aria-checked='true'] .tool-switch-thumb { transform: translateX(14px); }
.tool-switch[aria-checked='mixed'] .tool-switch-thumb { transform: translateX(7px); }
:root[data-theme] .tool-switch:disabled { cursor: default; opacity: .45; }
.tool-switch:focus-visible { outline: 2px solid var(--chrome-accent); outline-offset: 2px; }

.tool-toggles { display: flex; flex-wrap: wrap; gap: 6px; }
:root[data-theme] .tool-toggle {
  display: inline-flex; align-items: center; gap: 7px; min-height: 30px; padding: 0 11px 0 9px;
  border: var(--appearance-border-width, 1px) dashed var(--chrome-line) !important; border-radius: 999px !important;
  background: transparent !important; box-shadow: none !important; transform: none !important;
  color: var(--chrome-faint) !important; font-size: calc(12px * var(--appearance-ui-scale, 1)); line-height: 1;
  -webkit-touch-callout: none; user-select: none; cursor: pointer;
  transition: background-color .16s ease, color .16s ease, border-color .16s ease;
}
:root[data-theme] .tool-toggle[aria-pressed='true'] {
  border-style: solid !important; border-color: transparent !important;
  background: var(--chrome-accent-soft) !important; color: var(--chrome-text) !important;
}
:root[data-theme] .tool-toggle:hover:not(:disabled) { border-color: var(--chrome-accent) !important; }
:root[data-theme] .tool-toggle:disabled { cursor: default; opacity: .5; }
.tool-toggle:focus-visible { outline: 2px solid var(--chrome-accent); outline-offset: 1px; }
.tool-toggle-dot { width: 7px; height: 7px; flex: 0 0 7px; border-radius: 50% !important; border: 1.5px solid currentColor; box-sizing: border-box; transition: background-color .16s ease, border-color .16s ease; }
.tool-toggle[aria-pressed='true'] .tool-toggle-dot { border-color: var(--chrome-accent); background: var(--chrome-accent); }
/* Set in this session (not following the global settings): a ring around the dot. */
.tool-toggle[data-custom] .tool-toggle-dot { box-shadow: 0 0 0 2px color-mix(in srgb, var(--chrome-accent) 28%, transparent); }

@media (pointer: coarse) {
  :root[data-theme] .tool-toggle { min-height: 36px; padding: 0 13px 0 11px; }
  :root[data-theme] .tool-switch { flex-basis: 40px; width: 40px; height: 24px; }
  .tool-switch-thumb { width: 18px; height: 18px; }
  .tool-switch[aria-checked='true'] .tool-switch-thumb { transform: translateX(16px); }
  .tool-switch[aria-checked='mixed'] .tool-switch-thumb { transform: translateX(8px); }
}
@media (prefers-reduced-motion: reduce) { .tool-switch-thumb, .tool-toggle, .tool-group { transition: none; } }
</style>
