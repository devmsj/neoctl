<script setup>
// The chat area: one session, or up to four side by side. With one panel it renders exactly the plain
// chat; panels, heads and gutters appear only once a second session is opened beside it. Rules for what
// goes where live in split-layout.mjs; this component only measures, renders and routes pointer input.
import { computed, inject, onBeforeUnmount, onMounted, provide, reactive, ref, shallowReactive, watch } from 'vue'
import SessionView from './SessionView.vue'
import ChromeIcon from './components/ChromeIcon.vue'
import AgentTreeIcon from './components/AgentTreeIcon.vue'
import { SESSION_HOST, createSessionHost } from './session-host.mjs'
import { sessionTitleOf } from './session-title.mjs'
import { flagColor, flagName } from './session-flags.mjs'
import {
  PRIMARY_KEY, closePanel, createLayout, dropAction, focusPanel, insertPanel, isSplit, movePanel, openBeside,
  panelOf, resizePair, toggleMaximize, zoneAt, assignSession,
} from './split-layout.mjs'

const props = defineProps({
  visible: Boolean,
  /** sessionId -> flag, as known to the page. */
  flags: { type: Object, default: () => ({}) },
  /** A panel's session title as the page shows it (a rename here shows before the view's state catches up). */
  titleOf: { type: Function, default: sessionTitleOf },
  /** Splitting needs pointer space; read-only administrator viewing never splits. */
  splittable: { type: Boolean, default: true },
})
const emit = defineEmits(['changed'])

const SLOW_OPEN_MS = 260
// A panel can be dragged very narrow (a session kept in view at a glance); its content compacts to fit.
const MIN_PANEL_WIDTH = 150
const layout = reactive(createLayout())
/** Mounted views by panel key: each is a SessionView's exposed API. */
const views = shallowReactive({})
const viewRefs = new Map()
function viewRef(key) {
  if (!viewRefs.has(key)) viewRefs.set(key, view => {
    if (view) { if (views[key] !== view) views[key] = view }
    else if (key in views) { delete views[key]; viewRefs.delete(key) }
  })
  return viewRefs.get(key)
}

const split = computed(() => isSplit(layout))
const focusedView = computed(() => views[layout.focusedKey] || views[PRIMARY_KEY] || null)

// Panels stay side by side only while each gets a readable width. Narrower (a small window, a phone, the
// information column taking room) they stack: one panel shows, the others wait as tabs above it.
// A panel stays readable down to about a phone's width: the transcript wraps and the composer compacts.
const STACK_BELOW_PANEL_WIDTH = 240
const root = ref(null)
const width = ref(0)
const narrowViewport = ref(false)
let resizeObserver, viewportQuery
const updateViewport = () => { narrowViewport.value = Boolean(viewportQuery?.matches) }
onMounted(() => {
  viewportQuery = matchMedia('(max-width: 820px)')
  updateViewport()
  viewportQuery.addEventListener('change', updateViewport)
  resizeObserver = new ResizeObserver(([entry]) => { width.value = entry.contentRect.width })
  if (root.value) resizeObserver.observe(root.value)
})
const stacked = computed(() => split.value && (narrowViewport.value || (width.value > 0 && width.value / layout.panels.length < STACK_BELOW_PANEL_WIDTH)))
/** Rendered now: the focused panel when stacked, the maximized one, or all. */
function panelShown(panel) {
  if (stacked.value) return panel.key === layout.focusedKey
  return !layout.maximizedKey || layout.maximizedKey === panel.key
}
/** sessionId -> panel number, only while split (a single panel needs no numbers). */
// A session shown in several panels (its main agent and subagents) is numbered by its main-agent panel.
const panelNumbers = computed(() => {
  if (!split.value) return {}
  const numbers = {}
  const numbered = layout.panels.map((panel, index) => [panel, index + 1]).filter(([panel]) => panel.sessionId)
  for (const [panel, number] of [...numbered.filter(([panel]) => !panel.observe), ...numbered.filter(([panel]) => panel.observe)]) {
    if (!(panel.sessionId in numbers)) numbers[panel.sessionId] = number
  }
  return numbers
})
const panelNumber = key => layout.panels.findIndex(panel => panel.key === key) + 1

// A view can switch session by itself (new session, server replacement): the layout follows it.
watch(() => layout.panels.map(panel => [panel.key, views[panel.key]?.state.session?.sessionId || '', views[panel.key]?.state.observing?.taskId || '']), entries => {
  for (const [key, sessionId, observe] of entries) {
    const removed = assignSession(layout, key, sessionId, observe)
    if (removed) dropView(removed)
  }
}, { deep: true })
function dropView(key) { delete views[key]; viewRefs.delete(key); delete opening[key] }

function panelSession(panel) {
  const view = views[panel.key]
  return { view, session: view?.state.session, running: Boolean(view?.composerRunning) }
}
/** The head of a panel shows the same untitled stages as the session list. */
function panelLabel(panel) {
  const view = views[panel.key]
  const agent = view?.state.observing
  if (agent) return { state: 'title', text: agent.description || agent.agentType || '子代理', agent: true }
  if (panel.observe && !view?.state.session) return { state: 'naming', text: panel.title || '子代理', agent: true }
  const title = props.titleOf(view?.state.session)
  if (title) return { state: 'title', text: title }
  const request = view?.firstUserText || ''
  if (request) return { state: 'naming', text: request }
  const draft = String(view?.draftText || '').trim()
  return draft ? { state: 'draft', text: draft } : { state: 'blank', text: '' }
}
const panelFlag = panel => panel.sessionId ? props.flags[panel.sessionId] || null : null

// Opening a session in a panel keeps the previous content until the new one arrives. Only an open that is
// still running after SLOW_OPEN_MS (a cold, long transcript) shows the loading look; it fades in when done.
const opening = reactive({})
const timers = new Map()
watch(() => layout.panels.map(panel => [panel.key, isOpening(panel)]), entries => {
  for (const [key, busy] of entries) {
    const entry = opening[key] || (opening[key] = { slow: false, settling: false })
    if (busy && !timers.has(key) && !entry.slow) timers.set(key, setTimeout(() => { timers.delete(key); entry.slow = true }, SLOW_OPEN_MS))
    if (!busy) {
      clearTimeout(timers.get(key)); timers.delete(key)
      if (entry.slow) { entry.slow = false; entry.settling = true; setTimeout(() => { entry.settling = false }, 360) }
    }
  }
}, { deep: true, immediate: true })
function isOpening(panel) {
  const view = views[panel.key]
  if (!view) return Boolean(panel.sessionId)
  if (view.quickPendingKey) return true
  return panel.key !== PRIMARY_KEY && Boolean(panel.sessionId) && view.state.session?.sessionId !== panel.sessionId
}

function focus(key) {
  if (layout.focusedKey !== key || (layout.maximizedKey && layout.maximizedKey !== key)) focusPanel(layout, key)
}

/** Open from the list or the session manager: a shown session is focused, otherwise it opens in the focused panel. */
function open(session, options = {}) {
  const shown = panelOf(layout, session.sessionId)
  if (shown && shown.key !== layout.focusedKey) { focusPanel(layout, shown.key); return }
  return focusedView.value?.resumeSession(session, options)
}
/** Open beside the focused panel; four panels reuse the one least likely being read. */
function openBesideSession(session, { isRunning } = {}) {
  if (!props.splittable) return open(session, { quick: true })
  const before = layout.panels.map(panel => panel.key)
  const result = openBeside(layout, session.sessionId, { isRunning })
  if (result.action === 'replace') replaced(result, session)
  if (result.action !== 'focus' && before.length !== layout.panels.length) emit('changed')
  return result
}
function replaced(result, session) {
  if (result.previousKey && result.previousKey !== result.key) {
    // The panel's view is created again (it showed a subagent, or will): its drafts go to the primary view.
    views[PRIMARY_KEY]?.receiveDrafts?.(views[result.previousKey]?.takeDrafts?.() || [])
    dropView(result.previousKey)
    return
  }
  views[result.key]?.resumeSession(session, { quick: true })
}
/** A view's agent menu: one of the session's agents ('' the main agent) beside the current panel. */
function openAgentBeside({ sessionId, taskId = '', title = '' } = {}, { isRunning } = {}) {
  if (!sessionId) return
  if (!props.splittable) return
  const before = layout.panels.length
  const result = openBeside(layout, sessionId, { isRunning, observe: taskId })
  const panel = layout.panels.find(item => item.key === result.key)
  if (panel && taskId) panel.title = title
  if (result.action === 'replace') replaced(result, { sessionId })
  if (before !== layout.panels.length) emit('changed')
}
const parentHost = inject(SESSION_HOST, null) ?? createSessionHost()
// Read when a view renders its agent menu, so the entry follows whether splitting is possible now.
provide(SESSION_HOST, Object.defineProperty({ ...parentHost }, 'openAgentBeside', {
  enumerable: true,
  get: () => props.splittable ? openAgentBeside : undefined,
}))

// The view that goes away hands its unsent drafts to the primary view. When the primary takes over its
// neighbour's session the draft shows at once; otherwise it waits until that session is opened there again.
// A deleted session's draft goes with it.
function close(key, { deletedSessionId = '' } = {}) {
  const index = layout.panels.findIndex(panel => panel.key === key)
  const leaving = key === PRIMARY_KEY ? (layout.panels[index + 1] || layout.panels[index - 1])?.key : key
  const drafts = (leaving && views[leaving]?.takeDrafts?.()) || []
  const result = closePanel(layout, key)
  if (!result.removed) return
  dropView(result.removed)
  views[PRIMARY_KEY]?.receiveDrafts?.(deletedSessionId ? drafts.filter(([draftKey]) => !draftKey.endsWith(`:${deletedSessionId}`)) : drafts)
  if (result.resume) views[PRIMARY_KEY]?.resumeSession({ sessionId: result.resume }, { quick: true })
}
// Phones show one session at a time: narrowing a split window to phone size keeps the focused panel and closes
// the others (their sessions keep running); widening again does not undo it.
function keepFocusedOnly() {
  const focused = layout.panels.find(panel => panel.key === layout.focusedKey)
  const keep = focused?.sessionId ? focused.key : PRIMARY_KEY
  for (const panel of [...layout.panels]) if (panel.key !== keep && panel.key !== PRIMARY_KEY) close(panel.key)
  if (keep !== PRIMARY_KEY) close(PRIMARY_KEY)
}
watch(() => props.splittable, splittable => { if (!splittable && split.value) keepFocusedOnly() })
/** A deleted session leaves the screen: a secondary panel showing it closes. */
function sessionDeleted(sessionId) {
  for (const panel of layout.panels.filter(item => item.sessionId === sessionId && item.key !== PRIMARY_KEY)) {
    if (split.value) close(panel.key, { deletedSessionId: sessionId })
  }
}

// ---------- Dragging: list rows and panel heads onto panels ----------
const drag = reactive({ active: false, source: null, x: 0, y: 0, target: null })
let press = null
function canDrag(event) {
  return props.splittable && props.visible && event.button === 0 && event.pointerType !== 'touch' && !matchMedia('(max-width: 820px)').matches
}
/** Pointer down on a session row or a panel head; a drag starts after a few pixels of movement. */
function beginPress(event, source) {
  if (!canDrag(event)) return
  press = { x: event.clientX, y: event.clientY, source }
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('keydown', onDragKey, true)
  window.addEventListener('blur', cancelDrag)
}
function onPointerMove(event) {
  if (!press) return
  if (!drag.active) {
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 6) return
    drag.active = true
    drag.source = press.source
    document.body.classList.add('split-dragging')
  }
  drag.x = event.clientX; drag.y = event.clientY
  const panel = document.elementFromPoint(event.clientX, event.clientY)?.closest('.split-panel[data-panel-key]')
  if (!panel) { drag.target = null; return }
  const bounds = panel.getBoundingClientRect()
  const zone = zoneAt((event.clientX - bounds.left) / Math.max(1, bounds.width))
  const result = dropAction(layout, drag.source, panel.dataset.panelKey, zone)
  drag.target = result.zone ? { key: panel.dataset.panelKey, ...result } : null
}
let suppressClickUntil = 0
function onPointerUp() {
  const target = drag.active ? drag.target : null
  const source = drag.source
  const dragged = drag.active
  cancelDrag()
  if (!dragged) return
  suppressClickUntil = performance.now() + 400
  if (!target?.action) return
  if (target.action === 'move') { movePanel(layout, target.sourceKey, target.key, target.zone); focusPanel(layout, target.sourceKey) }
  else if (target.action === 'insert') { insertPanel(layout, source.sessionId, target.key, target.zone); emit('changed') }
  else if (target.action === 'replace') { focusPanel(layout, target.key); views[target.key]?.resumeSession(source.session || { sessionId: source.sessionId }, { quick: true }) }
}
function onDragKey(event) {
  if (event.key !== 'Escape' || !drag.active) return
  event.preventDefault(); event.stopPropagation()
  cancelDrag()
}
function cancelDrag() {
  press = null
  drag.active = false; drag.source = null; drag.target = null
  document.body.classList.remove('split-dragging')
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('keydown', onDragKey, true)
  window.removeEventListener('blur', cancelDrag)
}
/** True right after a drag: the click the browser may still deliver must not also open the row. */
const consumeClick = () => performance.now() < suppressClickUntil
function pressHead(event, panel) {
  if (event.target.closest('button')) return
  beginPress(event, { panelKey: panel.key })
}
const dropIcon = zone => ({ left: 'splitLeft', right: 'splitRight', center: 'swap', blocked: 'blocked' }[zone])
const ghostLabel = computed(() => {
  const source = drag.source
  if (!source) return null
  if (source.panelKey) {
    const panel = layout.panels.find(item => item.key === source.panelKey)
    return panel ? { number: panelNumber(panel.key), text: panelLabel(panel).text || '新会话', flag: panelFlag(panel) } : null
  }
  return { number: 0, text: source.title || '新会话', flag: props.flags[source.sessionId] || source.flag || null }
})

// ---------- Gutters: drag to share width between neighbours ----------
let resize = null
const panelElements = new Map()
// Each panel's own width (not the window's) decides how compact its context bars are.
const panelWidths = reactive({})
const panelResize = new ResizeObserver(entries => {
  for (const entry of entries) if (entry.target.dataset.panelKey && entry.contentRect.width) panelWidths[entry.target.dataset.panelKey] = Math.round(entry.contentRect.width)
})
const panelElementRefs = new Map()
function panelElement(key) {
  if (!panelElementRefs.has(key)) panelElementRefs.set(key, el => {
    const previous = panelElements.get(key)
    if (previous && previous !== el) panelResize.unobserve(previous)
    if (el) { panelElements.set(key, el); panelResize.observe(el) }
    else { panelElements.delete(key); panelElementRefs.delete(key); delete panelWidths[key] }
  })
  return panelElementRefs.get(key)
}
function widthClass(key) {
  const value = panelWidths[key] || 0
  return { 'is-medium': value > 0 && value < 1040, 'is-narrow': value > 0 && value < 600, 'is-tight': value > 0 && value < 420, 'is-tiny': value > 0 && value < 260 }
}
function beginResize(event, index) {
  if (event.button !== 0) return
  const left = layout.panels[index], right = layout.panels[index + 1]
  const leftEl = panelElements.get(left.key), rightEl = panelElements.get(right.key)
  if (!leftEl || !rightEl) return
  event.preventDefault()
  resize = { left: left.key, right: right.key, x: event.clientX, leftWidth: leftEl.offsetWidth, rightWidth: rightEl.offsetWidth, grows: [left.grow, right.grow] }
  document.body.classList.add('split-resizing')
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', endResize)
}
function onResizeMove(event) {
  if (!resize) return
  const left = layout.panels.find(panel => panel.key === resize.left), right = layout.panels.find(panel => panel.key === resize.right)
  if (!left || !right) return endResize()
  ;[left.grow, right.grow] = resize.grows
  resizePair(layout, resize.left, resize.right, resize.leftWidth, resize.rightWidth, event.clientX - resize.x, MIN_PANEL_WIDTH)
}
function endResize() {
  resize = null
  document.body.classList.remove('split-resizing')
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('pointerup', endResize)
}

// Clicks inside a secondary panel belong to its own view (image preview, resource downloads).
function forwardClick(panel, event) {
  if (panel.key === PRIMARY_KEY) return
  const view = views[panel.key]
  if (!view) return
  view.handleDocumentImageClick(event)
  view.handleDocumentResourceClick(event)
}

onBeforeUnmount(() => {
  cancelDrag(); endResize(); for (const timer of timers.values()) clearTimeout(timer)
  resizeObserver?.disconnect(); panelResize.disconnect(); viewportQuery?.removeEventListener('change', updateViewport)
})

defineExpose({ layout, views, focusedView, panelNumbers, split, stacked, open, openBeside: openBesideSession, beginPress, consumeClick, sessionDeleted, close })
</script>

<template>
  <div ref="root" class="split-workspace" :class="{ 'is-split': split, 'is-stacked': stacked, 'is-maximized': Boolean(layout.maximizedKey) && !stacked }">
    <nav v-if="stacked && visible" class="split-tabs" role="tablist" aria-label="面板">
      <div
        v-for="panel in layout.panels"
        :key="panel.key"
        class="split-tab"
        :class="{ 'is-active': panel.key === layout.focusedKey }"
        role="tab"
        tabindex="0"
        :aria-selected="panel.key === layout.focusedKey"
        :data-tooltip="panelLabel(panel).text || '新会话'"
        @click="focusPanel(layout, panel.key)"
        @contextmenu.prevent.stop="close(panel.key)"
        @keydown.enter.prevent="focusPanel(layout, panel.key)"
        @keydown.space.prevent="focusPanel(layout, panel.key)"
      >
        <span class="split-number">{{ panelNumber(panel.key) }}</span>
        <span v-if="panelFlag(panel)" class="split-flag" :style="{ '--flag': flagColor(panelFlag(panel)) }" role="img" :aria-label="`标记：${flagName(panelFlag(panel))}`"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 17V3.5"/><path d="M5.5 4h9l-2.2 3.5 2.2 3.5h-9z"/></svg></span>
        <AgentTreeIcon v-if="panelLabel(panel).agent" class="split-agent" active="sub" /><span class="session-label" :data-state="panelLabel(panel).state"><span>{{ panelLabel(panel).text }}</span></span>
        <span v-if="panelSession(panel).running" class="split-running" role="img" aria-label="运行中"><i/><i/></span>
        <button type="button" class="split-tab-close" aria-label="关闭面板" data-tooltip="关闭面板" @click.stop="close(panel.key)"><ChromeIcon name="close" /></button>
      </div>
    </nav>
    <nav v-else-if="layout.maximizedKey && visible" class="split-strip" aria-label="其他面板">
      <template v-for="panel in layout.panels" :key="panel.key">
        <button v-if="panel.key !== layout.maximizedKey" type="button" class="split-strip-item" :data-tooltip="panelLabel(panel).text || '新会话'" @click="focusPanel(layout, panel.key)">
          <span class="split-number">{{ panelNumber(panel.key) }}</span>
          <span v-if="panelFlag(panel)" class="split-flag" :style="{ '--flag': flagColor(panelFlag(panel)) }" role="img" :aria-label="`标记：${flagName(panelFlag(panel))}`"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 17V3.5"/><path d="M5.5 4h9l-2.2 3.5 2.2 3.5h-9z"/></svg></span>
          <AgentTreeIcon v-if="panelLabel(panel).agent" class="split-agent" active="sub" /><span class="session-label" :data-state="panelLabel(panel).state"><span>{{ panelLabel(panel).text }}</span></span>
          <span v-if="panelSession(panel).running" class="split-running" role="img" aria-label="运行中"><i/><i/></span>
        </button>
      </template>
      <button type="button" class="split-strip-restore" aria-label="还原" data-tooltip="还原" @click="toggleMaximize(layout, layout.maximizedKey)"><ChromeIcon name="restore" /></button>
    </nav>
    <div class="split-panels">
      <template v-for="(panel, index) in layout.panels" :key="panel.key">
        <section
          v-show="panelShown(panel)"
          :ref="panelElement(panel.key)"
          class="split-panel"
          :class="[{ 'is-focused': split && layout.focusedKey === panel.key, 'is-loading': opening[panel.key]?.slow, 'is-settling': opening[panel.key]?.settling }, widthClass(panel.key)]"
          :style="{ flexGrow: layout.maximizedKey || stacked ? 1 : panel.grow }"
          :data-panel-key="panel.key"
          :data-session-id="panel.sessionId || undefined"
          :data-secondary-session="panel.key === PRIMARY_KEY ? undefined : ''"
          @pointerdown.capture="focus(panel.key)"
          @focusin="focus(panel.key)"
          @click="forwardClick(panel, $event)"
        >
          <span class="split-load-line" aria-hidden="true"></span>
          <header v-if="split && !stacked" class="split-panel-head" @pointerdown="pressHead($event, panel)">
            <span class="split-number">{{ panelNumber(panel.key) }}</span>
            <span v-if="panelFlag(panel)" class="split-flag" :style="{ '--flag': flagColor(panelFlag(panel)) }" role="img" :aria-label="`标记：${flagName(panelFlag(panel))}`"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 17V3.5"/><path d="M5.5 4h9l-2.2 3.5 2.2 3.5h-9z"/></svg></span>
            <AgentTreeIcon v-if="panelLabel(panel).agent" class="split-agent" active="sub" /><strong class="split-panel-title session-label" :data-state="panelLabel(panel).state" :data-tooltip="panelLabel(panel).text || undefined"><span>{{ panelLabel(panel).text }}</span></strong>
            <span v-if="panelSession(panel).running" class="split-running" role="img" aria-label="运行中" data-tooltip="运行中"><i/><i/></span>
            <span class="split-panel-actions">
              <button type="button" :aria-pressed="layout.maximizedKey === panel.key" :aria-label="layout.maximizedKey === panel.key ? '还原' : '放大'" :data-tooltip="layout.maximizedKey === panel.key ? '还原' : '放大'" @click="toggleMaximize(layout, panel.key)"><ChromeIcon :name="layout.maximizedKey === panel.key ? 'restore' : 'maximize'" /></button>
              <button type="button" aria-label="关闭面板" data-tooltip="关闭面板" @click="close(panel.key)"><ChromeIcon name="close" /></button>
            </span>
          </header>
          <div class="split-panel-body">
            <SessionView
              :ref="viewRef(panel.key)"
              embedded
              :primary="panel.key === PRIMARY_KEY"
              :persist-binding="panel.key === PRIMARY_KEY"
              :session-id="panel.key === PRIMARY_KEY ? '' : panel.sessionId"
              :observe="panel.key === PRIMARY_KEY ? '' : panel.observe || ''"
              :visible="visible && panelShown(panel)"
              :teleport-to="panel.key === PRIMARY_KEY ? 'body' : `#split-overlay-${panel.key}`"
            />
          </div>
          <div v-if="panel.key !== PRIMARY_KEY" :id="`split-overlay-${panel.key}`" class="split-overlay"></div>
          <div v-if="drag.active && drag.target?.key === panel.key" class="split-drop" :data-zone="drag.target.zone" aria-hidden="true">
            <span class="split-drop-area"><span class="split-drop-icon"><ChromeIcon :name="dropIcon(drag.target.zone)" /></span></span>
          </div>
        </section>
        <div v-if="index < layout.panels.length - 1" v-show="!layout.maximizedKey && !stacked" class="split-gutter" role="separator" aria-orientation="vertical" aria-label="调整宽度" @pointerdown="beginResize($event, index)"></div>
      </template>
    </div>
    <Teleport to="body">
      <div v-if="drag.active && ghostLabel" class="split-ghost" :style="{ transform: `translate(${drag.x + 14}px, ${drag.y + 12}px)` }" aria-hidden="true">
        <span v-if="ghostLabel.number" class="split-number">{{ ghostLabel.number }}</span>
        <span v-if="ghostLabel.flag" class="split-flag" :style="{ '--flag': flagColor(ghostLabel.flag) }"><svg viewBox="0 0 20 20"><path d="M5.5 17V3.5"/><path d="M5.5 4h9l-2.2 3.5 2.2 3.5h-9z"/></svg></span>
        <span class="split-ghost-text">{{ ghostLabel.text }}</span>
      </div>
    </Teleport>
  </div>
</template>
