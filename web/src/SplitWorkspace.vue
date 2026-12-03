<script setup>
// The chat area: one session, or up to four side by side. With one panel it renders exactly the plain
// chat; panels, heads and gutters appear only once a second session is opened beside it. Rules for what
// goes where live in split-layout.mjs; this component only measures, renders and routes pointer input.
import { computed, onBeforeUnmount, reactive, shallowReactive, watch } from 'vue'
import SessionView from './SessionView.vue'
import ChromeIcon from './components/ChromeIcon.vue'
import { cleanSessionTitle } from './session-title.mjs'
import { flagColor, flagName } from './session-flags.mjs'
import {
  PRIMARY_KEY, closePanel, createLayout, dropAction, focusPanel, insertPanel, isSplit, movePanel, openBeside,
  panelOf, resizePair, toggleMaximize, zoneAt, assignSession,
} from './split-layout.mjs'

const props = defineProps({
  visible: Boolean,
  /** sessionId -> flag, as known to the page. */
  flags: { type: Object, default: () => ({}) },
  /** Splitting needs pointer space; read-only administrator viewing never splits. */
  splittable: { type: Boolean, default: true },
})
const emit = defineEmits(['changed'])

const SLOW_OPEN_MS = 260
const MIN_PANEL_WIDTH = 300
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
const shownPanels = computed(() => layout.maximizedKey ? layout.panels.filter(panel => panel.key === layout.maximizedKey) : layout.panels)
/** sessionId -> panel number, only while split (a single panel needs no numbers). */
const panelNumbers = computed(() => split.value ? Object.fromEntries(layout.panels.filter(panel => panel.sessionId).map((panel, index) => [panel.sessionId, index + 1])) : {})
const panelNumber = key => layout.panels.findIndex(panel => panel.key === key) + 1

// A view can switch session by itself (new session, server replacement): the layout follows it.
watch(() => layout.panels.map(panel => [panel.key, views[panel.key]?.state.session?.sessionId || '']), entries => {
  for (const [key, sessionId] of entries) {
    const removed = assignSession(layout, key, sessionId)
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
  const title = cleanSessionTitle(view?.state.session?.title)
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
  if (result.action === 'replace') views[result.key]?.resumeSession(session, { quick: true })
  if (result.action !== 'focus' && before.length !== layout.panels.length) emit('changed')
  return result
}
function close(key) {
  const result = closePanel(layout, key)
  if (result.removed) dropView(result.removed)
  if (result.resume) views[PRIMARY_KEY]?.resumeSession({ sessionId: result.resume }, { quick: true })
}
/** A deleted session leaves the screen: a secondary panel showing it closes. */
function sessionDeleted(sessionId) {
  const panel = panelOf(layout, sessionId)
  if (panel && panel.key !== PRIMARY_KEY && split.value) close(panel.key)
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
function panelElement(key) { return el => { if (el) panelElements.set(key, el); else panelElements.delete(key) } }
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

onBeforeUnmount(() => { cancelDrag(); endResize(); for (const timer of timers.values()) clearTimeout(timer) })

defineExpose({ layout, views, focusedView, panelNumbers, split, open, openBeside: openBesideSession, beginPress, consumeClick, sessionDeleted, close })
</script>

<template>
  <div class="split-workspace" :class="{ 'is-split': split, 'is-maximized': Boolean(layout.maximizedKey) }">
    <nav v-if="layout.maximizedKey && visible" class="split-strip" aria-label="其他面板">
      <template v-for="panel in layout.panels" :key="panel.key">
        <button v-if="panel.key !== layout.maximizedKey" type="button" class="split-strip-item" :data-tooltip="panelLabel(panel).text || '新会话'" @click="focusPanel(layout, panel.key)">
          <span class="split-number">{{ panelNumber(panel.key) }}</span>
          <span v-if="panelFlag(panel)" class="split-flag" :style="{ '--flag': flagColor(panelFlag(panel)) }" role="img" :aria-label="`标记：${flagName(panelFlag(panel))}`"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 17V3.5"/><path d="M5.5 4h9l-2.2 3.5 2.2 3.5h-9z"/></svg></span>
          <span class="session-label" :data-state="panelLabel(panel).state"><span>{{ panelLabel(panel).text }}</span></span>
          <span v-if="panelSession(panel).running" class="split-running" role="img" aria-label="运行中"><i/><i/></span>
        </button>
      </template>
      <button type="button" class="split-strip-restore" aria-label="还原" data-tooltip="还原" @click="toggleMaximize(layout, layout.maximizedKey)"><ChromeIcon name="restore" /></button>
    </nav>
    <div class="split-panels">
      <template v-for="(panel, index) in layout.panels" :key="panel.key">
        <section
          v-show="!layout.maximizedKey || layout.maximizedKey === panel.key"
          :ref="panelElement(panel.key)"
          class="split-panel"
          :class="{ 'is-focused': split && layout.focusedKey === panel.key, 'is-loading': opening[panel.key]?.slow, 'is-settling': opening[panel.key]?.settling }"
          :style="{ flexGrow: layout.maximizedKey ? 1 : panel.grow }"
          :data-panel-key="panel.key"
          :data-session-id="panel.sessionId || undefined"
          :data-secondary-session="panel.key === PRIMARY_KEY ? undefined : ''"
          @pointerdown.capture="focus(panel.key)"
          @focusin="focus(panel.key)"
          @click="forwardClick(panel, $event)"
        >
          <span class="split-load-line" aria-hidden="true"></span>
          <header v-if="split" class="split-panel-head" @pointerdown="pressHead($event, panel)">
            <span class="split-number">{{ panelNumber(panel.key) }}</span>
            <span v-if="panelFlag(panel)" class="split-flag" :style="{ '--flag': flagColor(panelFlag(panel)) }" role="img" :aria-label="`标记：${flagName(panelFlag(panel))}`"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 17V3.5"/><path d="M5.5 4h9l-2.2 3.5 2.2 3.5h-9z"/></svg></span>
            <strong class="split-panel-title session-label" :data-state="panelLabel(panel).state" :data-tooltip="panelLabel(panel).text || undefined"><span>{{ panelLabel(panel).text }}</span></strong>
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
              :visible="visible && (!layout.maximizedKey || layout.maximizedKey === panel.key)"
              :teleport-to="panel.key === PRIMARY_KEY ? 'body' : `#split-overlay-${panel.key}`"
            />
          </div>
          <div v-if="panel.key !== PRIMARY_KEY" :id="`split-overlay-${panel.key}`" class="split-overlay"></div>
          <div v-if="drag.active && drag.target?.key === panel.key" class="split-drop" :data-zone="drag.target.zone" aria-hidden="true">
            <span class="split-drop-area"><span class="split-drop-icon"><ChromeIcon :name="dropIcon(drag.target.zone)" /></span></span>
          </div>
        </section>
        <div v-if="index < layout.panels.length - 1" v-show="!layout.maximizedKey" class="split-gutter" role="separator" aria-orientation="vertical" aria-label="调整宽度" @pointerdown="beginResize($event, index)"></div>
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
