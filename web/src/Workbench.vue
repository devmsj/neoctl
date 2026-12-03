<script setup>
// Several live sessions side by side. Each panel is a SessionView with its own connection; sessions that
// are not shown keep running on the server. Which sessions are shown, and where: workbench-layout.mjs.
import './workbench.css'
import { computed, onBeforeUnmount, onMounted, provide, reactive, ref, shallowReactive, watch } from 'vue'
import SessionView from './SessionView.vue'
import SessionQuickList from './components/SessionQuickList.vue'
import ChromeIcon from './components/ChromeIcon.vue'
import TextContextMenu from './components/TextContextMenu.vue'
import { SESSION_HOST, createSessionHost } from './session-host.mjs'
import { createAppearanceController } from './appearance-controller.mjs'
import { applyTheme, resolveInitialTheme } from './theme.mjs'
import { appFetch } from './app-url.mjs'
import { authStorageSuffix, isIsolationAdmin } from './auth-state.mjs'
import { requestError } from './app-actions.mjs'
import {
  PANEL_LIMIT, WORKBENCH_STORAGE_KEY, assignSession, closePanel, createLayout, fillWithRunning, focusPanel,
  openSession, panelColumns, serializeLayout, setCapacity, toggleMaximize, togglePin,
} from './workbench-layout.mjs'

const storageKey = WORKBENCH_STORAGE_KEY + authStorageSuffix()
const layout = reactive(createLayout(readSavedLayout()))
/** Mounted views by panel key: each is a SessionView's exposed API. */
const views = shallowReactive({})
const runningIds = ref([])
const listRevision = ref(0)
const toast = ref('')
const confirmDialog = reactive({ open: false, title: '', message: '', confirmLabel: '确认', cancelLabel: '取消', tone: 'warning' })
const theme = ref(resolveInitialTheme())
const capacities = Array.from({ length: PANEL_LIMIT.max - PANEL_LIMIT.min + 1 }, (_, index) => PANEL_LIMIT.min + index)
const mainUrl = location.pathname
let toastTimer, confirmResolver, runningTimer, runningController, disposed = false
const viewWaiters = []

function readSavedLayout() {
  try { return JSON.parse(localStorage.getItem(storageKey) || 'null') } catch { return null }
}
watch(() => JSON.stringify(serializeLayout(layout)), value => {
  try { localStorage.setItem(storageKey, value) } catch {}
})

function notify(message) {
  toast.value = message
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 3600)
}
function requestConfirmation(options) {
  if (confirmResolver) resolveConfirmation(false)
  Object.assign(confirmDialog, {
    open: true,
    title: String(options?.title || '请确认'),
    message: String(options?.message || ''),
    confirmLabel: String(options?.confirmLabel || '确认'),
    cancelLabel: String(options?.cancelLabel || '取消'),
    tone: options?.tone === 'danger' ? 'danger' : 'warning',
  })
  return new Promise(resolve => { confirmResolver = resolve })
}
function resolveConfirmation(confirmed) {
  const resolve = confirmResolver
  confirmResolver = undefined
  confirmDialog.open = false
  resolve?.(confirmed === true)
}

watch(theme, applyTheme, { immediate: true })
const appearance = createAppearanceController({
  onTheme: value => { theme.value = value; applyTheme(value) },
  onLayout: () => { for (const view of Object.values(views)) void view.remeasure() },
  notify,
})

provide(SESSION_HOST, createSessionHost({
  notify,
  requestConfirmation,
  theme,
  controls: { composer: true },
  sessionsChanged: () => { listRevision.value++ },
  clientReload: () => { location.reload() },
}))

// One stable ref callback per panel: an inline one would detach and reattach the view on every render.
const viewRefs = new Map()
function viewRef(key) {
  if (!viewRefs.has(key)) viewRefs.set(key, view => {
    if (view) {
      if (views[key] !== view) views[key] = view
      for (const resolve of viewWaiters.splice(0)) resolve()
    } else if (key in views) {
      delete views[key]
      viewRefs.delete(key)
    }
  })
  return viewRefs.get(key)
}
const runningSet = computed(() => new Set(runningIds.value))
const shownPanels = computed(() => layout.maximizedKey ? layout.panels.filter(panel => panel.key === layout.maximizedKey) : layout.panels)
const columns = computed(() => panelColumns(shownPanels.value.length))
const isShown = panel => !layout.maximizedKey || layout.maximizedKey === panel.key

function panelSession(panel) { return views[panel.key]?.state.session }
function panelTitle(panel) {
  const title = String(panelSession(panel)?.title || '').replace(/设计/g, '').trim()
  return title && title !== 'neo' ? title : panel.sessionId ? '未命名会话' : '新会话'
}
const panelRunning = panel => Boolean(views[panel.key]?.composerRunning)

// A panel opened for a new session learns its id from its view; a duplicate panel gives way.
watch(() => layout.panels.map(panel => [panel.key, panelSession(panel)?.sessionId || '']), entries => {
  for (const [key, sessionId] of entries) assignSession(layout, key, sessionId)
}, { deep: true })

const QUICK_FIELDS = ['sessionId', 'title', 'updatedAt', 'createdAt', 'ownerUsername']
const currentSummary = computed(previous => {
  const panel = layout.panels.find(item => item.key === layout.focusedKey)
  const session = panel && panelSession(panel)
  if (!session?.sessionId) return null
  const next = { sessionId: session.sessionId, title: panelTitle(panel), updatedAt: session.updatedAt, createdAt: session.createdAt, ownerUsername: session.ownerUsername }
  return previous && QUICK_FIELDS.every(field => previous[field] === next[field]) ? previous : next
})
const quickRunningIds = computed(previous => {
  const next = [...new Set([...runningIds.value, ...layout.panels.filter(panelRunning).map(panel => panel.sessionId).filter(Boolean)])]
  return previous?.length === next.length && next.every((id, index) => previous[index] === id) ? previous : next
})

// Listing sessions needs a runtime scope: borrow a mounted panel's (waits for the first one).
async function scopeView() {
  const view = views[layout.focusedKey] || Object.values(views)[0]
  if (view) return view
  await new Promise(resolve => viewWaiters.push(resolve))
  return views[layout.focusedKey] || Object.values(views)[0]
}
async function loadPage({ page, pageSize, q, signal }) {
  const view = await scopeView()
  const url = new URL(isIsolationAdmin() ? '/api/admin/sessions' : view.runtimeUrl('/api/sessions'), location.href)
  url.searchParams.set('page', String(page)); url.searchParams.set('pageSize', String(pageSize))
  if (q) url.searchParams.set('q', q)
  const response = await appFetch(url.pathname + url.search, { signal })
  const body = await response.json()
  if (!response.ok || body.error) throw requestError(body, response.status)
  return body
}

// Sessions whose panel the user closed stay out of the empty slots until they stop running.
const dismissed = new Set()
async function refreshRunning() {
  if (document.hidden) return
  runningController?.abort()
  runningController = new AbortController()
  try {
    const response = await appFetch('/api/sessions/running', { signal: runningController.signal })
    const body = await response.json()
    if (!response.ok || !Array.isArray(body.runningSessionIds)) return
    const previous = new Set(runningIds.value)
    runningIds.value = body.runningSessionIds
    for (const id of [...dismissed]) if (!body.runningSessionIds.includes(id)) dismissed.delete(id)
    if (filled) fillWithRunning(layout, body.runningSessionIds.filter(id => !previous.has(id) && !dismissed.has(id)))
  } catch {}
}
let filled = false
function close(panel) {
  if (panel.sessionId && runningSet.value.has(panel.sessionId)) dismissed.add(panel.sessionId)
  closePanel(layout, panel.key)
}

function show(sessionId) {
  const result = openSession(layout, sessionId, { isRunning: id => runningSet.value.has(id) })
  if (result.action === 'full') notify('面板已满：固定的面板和当前面板不会被替换')
}
const openFromList = session => show(session.sessionId)
const newPanel = () => show('')
const focus = panel => { if (layout.focusedKey !== panel.key) focusPanel(layout, panel.key) }
function changeCapacity(value) { setCapacity(layout, value) }

function forwardClick(panel, event) {
  const view = views[panel.key]
  if (!view) return
  view.handleDocumentImageClick(event)
  view.handleDocumentResourceClick(event)
}
function handleKeydown(event) {
  if (event.isComposing || event.keyCode === 229 || event.target?.composing) return
  if (event.key === 'Escape' && confirmDialog.open) {
    event.preventDefault()
    resolveConfirmation(false)
    return
  }
  views[layout.focusedKey]?.handleGlobalKeydown(event)
}

onMounted(async () => {
  document.documentElement.dataset.neoThemeReady = ''
  document.documentElement.dataset.neoPanel = 'workbench'
  document.title = '工作台'
  void appearance.load()
  window.addEventListener('keydown', handleKeydown)
  await refreshRunning()
  if (disposed) return
  // Active sessions first: empty slots take running sessions; never an occupied panel.
  fillWithRunning(layout, runningIds.value)
  filled = true
  if (!layout.panels.length) show('')
  runningTimer = setInterval(refreshRunning, 3000)
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('keydown', handleKeydown)
  clearInterval(runningTimer); runningController?.abort()
  clearTimeout(toastTimer)
  if (confirmResolver) resolveConfirmation(false)
  appearance.dispose()
  delete document.documentElement.dataset.neoThemeReady
  delete document.documentElement.dataset.neoPanel
})
</script>

<template>
  <div class="shell workbench-shell controls-no-right">
    <aside class="sidebar workbench-nav">
      <SessionQuickList :load-page="loadPage" :current="currentSummary" :running-ids="quickRunningIds" pending-key="" :revision="listRevision" :manageable="false" @open="openFromList" @new="newPanel" />
      <footer class="sidebar-footer">
        <a class="workbench-back" :href="mainUrl" aria-label="回到对话" data-tooltip="回到对话"><ChromeIcon name="back" /></a>
        <div class="workbench-capacity" role="radiogroup" aria-label="同屏面板数">
          <button v-for="count in capacities" :key="count" type="button" role="radio" :aria-checked="layout.capacity === count" :data-tooltip="`同屏 ${count} 个`" @click="changeCapacity(count)">{{ count }}</button>
        </div>
      </footer>
    </aside>

    <main class="workspace workbench-main">
      <div v-if="!layout.panels.length" class="workbench-empty">
        <button type="button" class="workbench-empty-new" aria-label="新建会话" @click="newPanel"><ChromeIcon name="plus" /><span>新建会话</span></button>
      </div>
      <div v-else class="workbench-panels" :style="{ '--workbench-columns': columns }">
        <section
          v-for="panel in layout.panels"
          v-show="isShown(panel)"
          :key="panel.key"
          :class="['workbench-panel', { 'is-focused': layout.focusedKey === panel.key, 'is-running': panelRunning(panel), 'is-pinned': panel.pinned }]"
          :data-session-id="panel.sessionId || undefined"
          @pointerdown.capture="focus(panel)"
          @focusin="focus(panel)"
          @click="forwardClick(panel, $event)"
        >
          <header class="workbench-panel-head">
            <span class="workbench-panel-state" :aria-label="panelRunning(panel) ? '运行中' : '空闲'" role="img"></span>
            <strong class="workbench-panel-title" :data-tooltip="panelTitle(panel)">{{ panelTitle(panel) }}</strong>
            <div class="workbench-panel-actions">
              <button type="button" :class="{ active: panel.pinned }" :aria-pressed="panel.pinned" :aria-label="panel.pinned ? '取消固定' : '固定'" :data-tooltip="panel.pinned ? '取消固定' : '固定'" @click="togglePin(layout, panel.key)"><ChromeIcon name="pin" /></button>
              <button v-if="layout.panels.length > 1" type="button" :aria-pressed="layout.maximizedKey === panel.key" :aria-label="layout.maximizedKey === panel.key ? '还原' : '放大'" :data-tooltip="layout.maximizedKey === panel.key ? '还原' : '放大'" @click="toggleMaximize(layout, panel.key)"><ChromeIcon :name="layout.maximizedKey === panel.key ? 'restore' : 'maximize'" /></button>
              <button type="button" aria-label="关闭面板" data-tooltip="关闭面板" @click="close(panel)"><ChromeIcon name="close" /></button>
            </div>
          </header>
          <div class="workbench-panel-body">
            <SessionView
              :ref="viewRef(panel.key)"
              :session-id="panel.sessionId"
              :visible="isShown(panel)"
              :teleport-to="`#workbench-overlay-${panel.key}`"
            />
          </div>
          <div :id="`workbench-overlay-${panel.key}`" class="workbench-overlay"></div>
        </section>
      </div>
    </main>
    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>

  <Teleport to="body">
    <div v-if="confirmDialog.open" class="confirm-dialog-backdrop" @click.self="resolveConfirmation(false)">
      <section class="confirm-dialog" role="alertdialog" aria-modal="true" :aria-label="confirmDialog.title">
        <div :class="['confirm-dialog-icon', `tone-${confirmDialog.tone}`]" aria-hidden="true">!</div>
        <div class="confirm-dialog-content">
          <h3>{{ confirmDialog.title }}</h3>
          <p>{{ confirmDialog.message }}</p>
        </div>
        <div class="confirm-dialog-actions">
          <button type="button" class="ghost" @click="resolveConfirmation(false)">{{ confirmDialog.cancelLabel }}</button>
          <button type="button" :class="['primary', { danger: confirmDialog.tone === 'danger' }]" @click="resolveConfirmation(true)">{{ confirmDialog.confirmLabel }}</button>
        </div>
      </section>
    </div>
  </Teleport>
  <TextContextMenu @notify="notify" />
</template>
