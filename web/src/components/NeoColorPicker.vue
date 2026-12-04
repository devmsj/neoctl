<script setup>
// Colour field with the app's own picker popover (no OS colour dialog). Value: `#rrggbb`; updates live while dragging.
import { computed, nextTick, ref, watch } from 'vue'
import { trapTab, usePickerPopover } from '../picker-popover.mjs'

const props = defineProps({
  modelValue: { type: String, default: '#000000' },
  ariaLabel: { type: String, default: '颜色' },
  presets: { type: Array, default: () => ['#8c456e', '#b4536a', '#c0703a', '#a3832a', '#4f8a5b', '#3d7f8c', '#4a6fa5', '#6b5ca5'] },
  disabled: Boolean,
})
const emit = defineEmits(['update:modelValue', 'change'])
defineOptions({ inheritAttrs: false })

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
function normalize(value) {
  const text = String(value || '').trim().replace(/^#?/, '#').toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(text)) return text
  if (/^#[0-9a-f]{3}$/.test(text)) return '#' + [...text.slice(1)].map(c => c + c).join('')
  return null
}
function toHsv(hex) {
  const n = parseInt(hex.slice(1), 16), r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b)
  let h = 0
  if (d) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return { h: h * 60, s: max ? d / max : 0, v: max }
}
function toHex({ h, s, v }) {
  const f = k => { const x = (k + h / 60) % 6; return v - v * s * Math.max(0, Math.min(x, 4 - x, 1)) }
  return '#' + [f(5), f(3), f(1)].map(c => Math.round(c * 255).toString(16).padStart(2, '0')).join('')
}

const current = computed(() => normalize(props.modelValue) || '#000000')
const hsv = ref(toHsv(current.value))
const hex = ref(current.value)
let emitted = current.value
// External changes (reset, preset switch) resync; our own emissions keep the hue the user picked on greys.
watch(current, value => { if (value !== emitted) { hsv.value = toHsv(value); emitted = value } if (document.activeElement !== hexInput.value) hex.value = value })

const area = ref(null), hue = ref(null), hexInput = ref(null)
const { open, trigger, popover, style, placement, show, close } = usePickerPopover({ align: 'end' })
const hueColor = computed(() => toHex({ h: hsv.value.h, s: 1, v: 1 }))

function commit(next) {
  hsv.value = next
  const value = toHex(next)
  hex.value = value
  if (value === emitted) return
  emitted = value
  emit('update:modelValue', value)
  emit('change', value)
}
async function toggle() {
  if (props.disabled) return
  if (open.value) { close(); return }
  hsv.value = toHsv(current.value); hex.value = current.value; emitted = current.value
  await show()
  nextTick(() => area.value?.focus({ preventScroll: true }))
}

function drag(event, apply) {
  if (event.button !== 0) return
  const el = event.currentTarget
  el.setPointerCapture?.(event.pointerId)
  el.focus({ preventScroll: true })
  const at = e => { const r = el.getBoundingClientRect(); apply(clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)) }
  at(event)
  const move = e => at(e)
  const end = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', end); el.removeEventListener('pointercancel', end) }
  el.addEventListener('pointermove', move); el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end)
  event.preventDefault()
}
const dragArea = event => drag(event, (x, y) => commit({ h: hsv.value.h, s: x, v: 1 - y }))
const dragHue = event => drag(event, x => commit({ ...hsv.value, h: x * 360 }))

function areaKeydown(event) {
  const step = event.shiftKey ? .1 : .01
  const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[event.key]
  if (!d) return
  event.preventDefault()
  commit({ h: hsv.value.h, s: clamp(hsv.value.s + d[0], 0, 1), v: clamp(hsv.value.v + d[1], 0, 1) })
}
function hueKeydown(event) {
  const step = event.shiftKey ? 10 : 1
  const next = { ArrowLeft: hsv.value.h - step, ArrowDown: hsv.value.h - step, ArrowRight: hsv.value.h + step, ArrowUp: hsv.value.h + step, Home: 0, End: 359 }[event.key]
  if (next === undefined) return
  event.preventDefault()
  commit({ ...hsv.value, h: clamp(next, 0, 359) })
}
function hexTyped(event) {
  hex.value = event.target.value
  const value = /^#?[0-9a-f]{6}$/i.test(hex.value.trim()) ? normalize(hex.value) : null
  if (value) commit({ ...toHsv(value), h: toHsv(value).s ? toHsv(value).h : hsv.value.h })
}
function hexDone() {
  const value = normalize(hex.value)
  if (value) commit({ ...toHsv(value), h: toHsv(value).s ? toHsv(value).h : hsv.value.h })
  else hex.value = toHex(hsv.value)
}
function hexKeydown(event) { if (event.key === 'Enter') { event.preventDefault(); hexDone() } }
function preset(color) { commit(toHsv(color)) }
function popoverKeydown(event) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (document.activeElement === hexInput.value) hexDone(); close(); return }
  trapTab(event, popover.value)
}
</script>

<template>
  <button v-bind="$attrs" ref="trigger" type="button" class="neo-color-trigger" :class="{ open }" :disabled="disabled" aria-haspopup="dialog" :aria-expanded="open" :aria-label="`${ariaLabel} ${current}`" @click="toggle">
    <span class="neo-color-sample" :style="{ background: current }"></span>
  </button>
  <Teleport to="body">
    <div v-if="open" ref="popover" class="neo-picker-popover neo-color-popover" :class="`is-${placement}`" :style="style" role="dialog" :aria-label="ariaLabel" @keydown="popoverKeydown">
      <div ref="area" class="neo-color-area" :style="{ '--hue': hueColor }" role="slider" tabindex="0" aria-label="饱和度与亮度" :aria-valuetext="`饱和度 ${Math.round(hsv.s * 100)}%，亮度 ${Math.round(hsv.v * 100)}%`" :aria-valuenow="Math.round(hsv.s * 100)" aria-valuemin="0" aria-valuemax="100" @pointerdown="dragArea" @keydown="areaKeydown">
        <span class="neo-color-thumb" :style="{ left: hsv.s * 100 + '%', top: (1 - hsv.v) * 100 + '%', background: current }"></span>
      </div>
      <div ref="hue" class="neo-color-hue" role="slider" tabindex="0" aria-label="色相" aria-valuemin="0" aria-valuemax="359" :aria-valuenow="Math.round(hsv.h)" @pointerdown="dragHue" @keydown="hueKeydown">
        <span class="neo-color-thumb" :style="{ left: hsv.h / 3.6 + '%', background: hueColor }"></span>
      </div>
      <div class="neo-color-value">
        <span class="neo-color-sample" :style="{ background: current }"></span>
        <input ref="hexInput" class="neo-color-hex" :value="hex" maxlength="7" spellcheck="false" autocomplete="off" aria-label="十六进制颜色" @input="hexTyped" @change="hexDone" @keydown="hexKeydown" />
      </div>
      <div v-if="presets.length" class="neo-color-presets" role="group" aria-label="预设颜色">
        <button v-for="color in presets" :key="color" type="button" class="neo-color-preset" :class="{ selected: normalize(color) === current }" :style="{ '--swatch': color }" :aria-label="color" :aria-pressed="normalize(color) === current" @click="preset(normalize(color))"></button>
      </div>
    </div>
  </Teleport>
</template>
