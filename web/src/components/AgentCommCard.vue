<script setup>
import { computed, ref } from 'vue'
import { useMainAgentLabel } from '../agent-names.mjs'

/**
 * What the main agent and a subagent said to each other (assignment, message, resume directive, progress
 * report, final report), shown when its activity row is expanded, in the light activity style: one meta line
 * and the text behind a thin rule. Only the communication and its status, never tool parameters. The
 * server-clipped remainder is available through the tool detail.
 */
const props = defineProps({
  comm: { type: Object, required: true },
  live: { type: Boolean, default: false },
  /** (markdown: string) => sanitized html; cached by the caller. */
  render: { type: Function, required: true },
  /** Whether the full call can be opened (tool detail); false for notifications. */
  hasDetail: { type: Boolean, default: false },
  /** (event, update) => void: lets the virtualized transcript keep the row anchored while the height changes. */
  resize: { type: Function, default: (_event, update) => update() },
  /** (taskId) => void: opens that subagent's view; the name becomes a link only when its task is known. */
  openAgent: { type: Function, default: null },
  /** false inside a scrolling container (the expanded activity), which already bounds the height. */
  clamp: { type: Boolean, default: true },
})
const emit = defineEmits(['detail'])

const KINDS = { delegate: '委派', message: '消息', resume: '续跑指令', report: '进度报告', final: '最终汇报' }
const STATUS = {
  queued: ['已入队', ''], queued_for_resume: ['待续跑', 'warn'], resumed: ['已续跑', ''], async_launched: ['后台运行', ''],
  draft: ['', ''], completed: ['已完成', 'ok'], incomplete: ['未完成', 'warn'], failed: ['失败', 'bad'], killed: ['已停止', 'warn'], cancelled: ['已取消', 'warn'],
}
/** Above this size the text starts height-limited (no layout measurement needed). */
const LONG_CHARS = 600
const LONG_LINES = 8

const expanded = ref(false)
const replyExpanded = ref(false)
const mainLabel = useMainAgentLabel()

/** Sender then recipient; the subagent side carries its name (or a generic label when it is not known). */
function route(direction, peer) {
  const agent = { key: 'agent', label: peer || '子代理', named: Boolean(peer) }
  const main = { key: 'main', label: mainLabel() }
  return direction === 'up' ? [agent, main] : [main, agent]
}
const canOpen = computed(() => Boolean(props.openAgent && props.comm.taskId))
function openPeer() { if (canOpen.value) props.openAgent(props.comm.taskId) }
function statusOf(code) {
  const value = STATUS[code]
  return value?.[0] ? value : null
}
function isLong(text) {
  const value = String(text || '')
  if (value.length > LONG_CHARS) return true
  let lines = 1
  for (let index = value.indexOf('\n'); index !== -1 && lines <= LONG_LINES; index = value.indexOf('\n', index + 1)) lines += 1
  return lines > LONG_LINES
}

const parts = computed(() => {
  const comm = props.comm
  const list = [{
    key: 'main', kind: KINDS[comm.kind] || '通信', route: route(comm.direction, comm.peer), up: comm.direction === 'up',
    // A delegation's outcome is stated once, on its final report.
    status: props.live ? ['进行中', 'live'] : comm.reply?.text ? null : statusOf(comm.status),
    text: comm.text || '', truncated: comm.truncated === true,
  }]
  if (comm.reply?.text) list.push({ key: 'reply', kind: KINDS.final, route: route('up', comm.peer), up: true, status: statusOf(comm.reply.status), text: comm.reply.text, truncated: comm.reply.truncated === true })
  return list.map(part => ({ ...part, html: part.text ? props.render(part.text) : '', long: props.clamp && isLong(part.text) }))
})

function isOpen(key) { return key === 'reply' ? replyExpanded.value : expanded.value }
function toggle(event, key) {
  const state = key === 'reply' ? replyExpanded : expanded
  props.resize(event, () => { state.value = !state.value })
}
</script>

<template>
  <div class="agent-comm">
    <section v-for="part in parts" :key="part.key" :class="['agent-comm-part', part.up ? 'is-up' : 'is-down', { 'is-live': part.status?.[1] === 'live' }]" :aria-label="part.kind">
      <div class="agent-comm-meta">
        <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path v-if="part.up" d="M14 9H4m4-4L4 9l4 4" /><path v-else d="M4 9h10m-4-4 4 4-4 4" /></svg>
        <span class="agent-comm-kind">{{ part.kind }}</span>
        <span class="agent-comm-route">
          <template v-for="(party, index) in part.route" :key="party.key">
            <span v-if="index" class="agent-comm-arrow" aria-label="发给">→</span>
            <button v-if="party.key === 'agent' && canOpen" type="button" class="agent-comm-peer is-link" :data-tooltip="`查看子代理：${party.label}`" @click="openPeer">{{ party.label }}</button>
            <span v-else-if="party.key === 'agent'" :class="['agent-comm-peer', { 'is-generic': !party.named }]" :data-tooltip="party.label">{{ party.label }}</span>
            <span v-else class="agent-comm-main">{{ party.label }}</span>
          </template>
        </span>
        <span v-if="part.status" :class="['agent-comm-state', part.status[1]]">{{ part.status[0] }}</span>
      </div>
      <div v-if="part.html" :class="['agent-comm-text', { clamped: part.long && !isOpen(part.key) }]" v-html="part.html"></div>
      <div v-if="part.html && (part.long || (part.truncated && hasDetail))" class="agent-comm-actions">
        <button v-if="part.long" type="button" :aria-expanded="isOpen(part.key)" @click="toggle($event, part.key)">{{ isOpen(part.key) ? '收起' : '展开全文' }}</button>
        <button v-if="part.truncated && hasDetail" type="button" @click="emit('detail')">完整内容</button>
      </div>
    </section>
  </div>
</template>

<style>
.agent-comm{display:grid;gap:6px;max-width:720px;min-width:0}
.agent-comm-part{min-width:0}
.agent-comm-meta{display:flex;align-items:center;gap:6px;min-width:0;font-size:calc(12px * var(--appearance-ui-scale, 1));line-height:18px}
.agent-comm-meta svg{width:13px;height:13px;flex-shrink:0;color:var(--purple)}
.agent-comm-part.is-up .agent-comm-meta svg{color:var(--green)}
.agent-comm-kind{flex-shrink:0}
.agent-comm-route{display:flex;align-items:center;gap:5px;min-width:0;white-space:nowrap}
.agent-comm-main,.agent-comm-arrow{flex-shrink:0;opacity:.55}
.agent-comm-peer{min-width:0;overflow:hidden;text-overflow:ellipsis;font-weight:600}
.agent-comm-peer.is-generic{font-weight:inherit;opacity:.55}
button.agent-comm-peer{display:block;height:auto;min-height:0;min-width:0;max-width:100%;line-height:inherit;box-shadow:none;padding:0;border:0;background:none;color:inherit;font:inherit;font-weight:600;cursor:pointer;text-decoration:underline;text-decoration-color:color-mix(in srgb,currentColor 25%,transparent);text-underline-offset:3px}
button.agent-comm-peer:hover{color:var(--purple);text-decoration-color:currentColor}
button.agent-comm-peer:focus-visible{outline:1px solid var(--purple);outline-offset:2px;border-radius:2px}
.agent-comm-state{flex-shrink:0;padding:0 6px;border-radius:var(--appearance-radius, 4px);font-size:calc(11px * var(--appearance-ui-scale, 1));opacity:.75}
.agent-comm-state.ok{color:var(--green);opacity:1}
.agent-comm-state.warn{color:var(--amber);opacity:1}
.agent-comm-state.bad{color:var(--red);opacity:1}
.agent-comm-state.live{color:var(--purple);opacity:1;background:color-mix(in srgb,var(--purple) 7%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--purple) 20%,transparent)}
.agent-comm-text{position:relative;margin:3px 0 0 6px;padding-left:12px;border-left:var(--appearance-border-width, 1px) solid color-mix(in srgb,currentColor 15%,transparent);font-size:calc(12px * var(--appearance-ui-scale, 1));line-height:19px;overflow-wrap:anywhere;opacity:.92}
.agent-comm-text :is(h1,h2,h3,h4,h5,h6){margin:6px 0 2px;font-size:inherit;line-height:inherit;font-weight:600}
.agent-comm-text :is(p,ul,ol,pre,blockquote,table){margin:0 0 6px}
.agent-comm-text :is(ul,ol){padding-left:18px}
.agent-comm-text>:first-child{margin-top:0}
.agent-comm-text>:last-child{margin-bottom:0}
.agent-comm-text pre{max-width:100%;overflow:auto;font-size:calc(11px * var(--appearance-ui-scale, 1))}
.agent-comm-text.clamped{max-height:152px;overflow:hidden;mask-image:linear-gradient(to bottom,#000 calc(100% - 36px),transparent)}
.agent-comm-actions{display:flex;gap:4px;margin:2px 0 0 18px}
.agent-comm-actions button{padding:0 6px;min-height:22px;border:0;border-radius:var(--appearance-radius, 4px);background:none;color:inherit;font:inherit;font-size:calc(11px * var(--appearance-ui-scale, 1));opacity:.65;cursor:pointer}
.agent-comm-actions button:hover{opacity:1;color:var(--purple);background:color-mix(in srgb,var(--purple) 7%,transparent)}
.agent-comm-actions button:focus-visible{outline:1px solid var(--purple);opacity:1}
</style>
