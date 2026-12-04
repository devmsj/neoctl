<script setup>
// Date field with the app's own calendar popover (no browser date picker). Value: local `YYYY-MM-DD` or ''.
import { computed, nextTick, ref } from 'vue'
import ChromeIcon from './ChromeIcon.vue'
import { trapTab, usePickerPopover } from '../picker-popover.mjs'

const props = defineProps({
  modelValue: { type: String, default: '' },
  min: { type: String, default: '' },
  max: { type: String, default: '' },
  ariaLabel: { type: String, default: '日期' },
  placeholder: { type: String, default: '选择日期' },
  disabled: Boolean,
})
const emit = defineEmits(['update:modelValue', 'change'])
// Two roots (trigger + teleported popover): class/data-tooltip belong on the trigger.
defineOptions({ inheritAttrs: false })

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']
const pad = n => String(n).padStart(2, '0')
const keyOf = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
function parse(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''))
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) || keyOf(date) !== value ? null : date
}
const addDays = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
function addMonths(date, months) {
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1)
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()
  return new Date(target.getFullYear(), target.getMonth(), Math.min(date.getDate(), last))
}
const spoken = date => `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 星期${WEEKDAYS[(date.getDay() + 6) % 7]}`

const uid = Math.random().toString(36).slice(2, 10)
const titleId = `neo-date-title-${uid}`
const selected = computed(() => parse(props.modelValue))
const maxDate = computed(() => parse(props.max))
const minDate = computed(() => parse(props.min))
const label = computed(() => selected.value ? `${selected.value.getFullYear()}/${pad(selected.value.getMonth() + 1)}/${pad(selected.value.getDate())}` : props.placeholder)
const outOfRange = date => (maxDate.value && date > maxDate.value) || (minDate.value && date < minDate.value)
function clamp(date) {
  if (maxDate.value && date > maxDate.value) return maxDate.value
  if (minDate.value && date < minDate.value) return minDate.value
  return date
}

const focused = ref(clamp(new Date(new Date().setHours(0, 0, 0, 0))))
const todayKey = ref(keyOf(new Date()))
const grid = ref(null)
const { open, trigger, popover, style, placement, show, close } = usePickerPopover()

const monthTitle = computed(() => `${focused.value.getFullYear()}年${focused.value.getMonth() + 1}月`)
// Six Monday-first weeks so the popover keeps one height across months.
const weeks = computed(() => {
  const first = new Date(focused.value.getFullYear(), focused.value.getMonth(), 1)
  const start = addDays(first, -((first.getDay() + 6) % 7))
  return Array.from({ length: 6 }, (_, week) => Array.from({ length: 7 }, (_, day) => {
    const date = addDays(start, week * 7 + day)
    const key = keyOf(date)
    return { date, key, day: date.getDate(), outside: date.getMonth() !== first.getMonth(), today: key === todayKey.value, selected: key === props.modelValue, disabled: !!outOfRange(date), focus: key === keyOf(focused.value) }
  }))
})
const prevDisabled = computed(() => !!minDate.value && new Date(focused.value.getFullYear(), focused.value.getMonth(), 0) < minDate.value)
const nextDisabled = computed(() => !!maxDate.value && new Date(focused.value.getFullYear(), focused.value.getMonth() + 1, 1) > maxDate.value)

function focusDay() { nextTick(() => grid.value?.querySelector('button[tabindex="0"]')?.focus({ preventScroll: true })) }
async function openPicker() {
  if (props.disabled) return
  if (open.value) { close(); return }
  todayKey.value = keyOf(new Date())
  focused.value = clamp(selected.value || new Date(new Date().setHours(0, 0, 0, 0)))
  await show()
  focusDay()
}
function move(date, keepFocus = true) {
  focused.value = clamp(date)
  if (keepFocus) focusDay()
}
function shiftMonth(months) { move(addMonths(focused.value, months), false) }
function choose(cell) {
  if (cell.disabled) return
  emit('update:modelValue', cell.key)
  emit('change', cell.key)
  close()
}
function gridKeydown(event) {
  const current = focused.value
  const weekday = (current.getDay() + 6) % 7
  const moves = {
    ArrowLeft: () => addDays(current, -1), ArrowRight: () => addDays(current, 1),
    ArrowUp: () => addDays(current, -7), ArrowDown: () => addDays(current, 7),
    Home: () => addDays(current, -weekday), End: () => addDays(current, 6 - weekday),
    PageUp: () => addMonths(current, event.shiftKey ? -12 : -1), PageDown: () => addMonths(current, event.shiftKey ? 12 : 1),
  }
  if (moves[event.key]) { event.preventDefault(); move(moves[event.key]()); return }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    const key = keyOf(current)
    choose({ key, disabled: !!outOfRange(current) })
  }
}
function popoverKeydown(event) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return }
  trapTab(event, popover.value)
}
function triggerKeydown(event) {
  if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !open.value) { event.preventDefault(); void openPicker() }
}
</script>

<template>
  <button v-bind="$attrs" ref="trigger" type="button" class="neo-date-trigger" :class="{ open, empty: !selected }" :disabled="disabled" aria-haspopup="dialog" :aria-expanded="open" :aria-label="selected ? `${ariaLabel} ${spoken(selected)}` : ariaLabel" @click="openPicker" @keydown="triggerKeydown">
    <ChromeIcon name="calendar" /><span>{{ label }}</span>
  </button>
  <Teleport to="body">
    <div v-if="open" ref="popover" class="neo-picker-popover neo-date-popover" :class="`is-${placement}`" :style="style" role="dialog" :aria-label="ariaLabel" @keydown="popoverKeydown">
      <div class="neo-date-head">
        <button type="button" class="neo-picker-icon" aria-label="上个月" :disabled="prevDisabled" @click="shiftMonth(-1)"><ChromeIcon name="left" /></button>
        <strong :id="titleId" aria-live="polite">{{ monthTitle }}</strong>
        <button type="button" class="neo-picker-icon" aria-label="下个月" :disabled="nextDisabled" @click="shiftMonth(1)"><ChromeIcon name="right" /></button>
      </div>
      <div ref="grid" class="neo-date-grid" role="grid" :aria-labelledby="titleId" @keydown="gridKeydown">
        <div class="neo-date-row" role="row">
          <span v-for="day in WEEKDAYS" :key="day" class="neo-date-weekday" role="columnheader" :aria-label="`星期${day}`">{{ day }}</span>
        </div>
        <div v-for="(week, w) in weeks" :key="w" class="neo-date-row" role="row">
          <span v-for="cell in week" :key="cell.key" role="gridcell" :aria-selected="cell.selected">
            <button type="button" class="neo-date-day" :class="{ outside: cell.outside, today: cell.today, selected: cell.selected }" :tabindex="cell.focus ? 0 : -1" :disabled="cell.disabled" :aria-label="spoken(cell.date)" :aria-current="cell.today ? 'date' : undefined" @click="choose(cell)" @focus="focused = cell.date">{{ cell.day }}</button>
          </span>
        </div>
      </div>
    </div>
  </Teleport>
</template>
