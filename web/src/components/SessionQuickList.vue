<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import { useQuickPager } from './useQuickPager.mjs'
import LoadingRing from './LoadingRing.vue'
import ChromeIcon from './ChromeIcon.vue'
import { sessionKey as key, sessionDateGroup, mergeSessionActivity, sortSessionActivity } from '../session-recency.mjs'
import { SESSION_FLAGS, flagColor, flagName } from '../session-flags.mjs'
import { FLAG_FILTER_ANY, flagFilterLabel, matchesFlagFilter } from '../session-flag-filter.mjs'
import { formatSessionTime } from '../app-actions.mjs'
const props = defineProps({
  loadPage: Function, current: Object, runningIds: { type: Array, default: () => [] }, pendingKey: String, revision: Number,
  butlers: { type: Array, default: () => [] },
  hold: Boolean, admin: Boolean,
  /** sessionId -> panel number while the chat area is split. */
  panelNumbers: { type: Object, default: () => ({}) },
  /** Session actions on hover (open beside, flag); off for read-only administrator viewing. */
  actions: { type: Boolean, default: true },
  /** Phones show one session at a time: no open-beside action. */
  splittable: { type: Boolean, default: true },
  /** sessionId -> flag set in this window before the next list refresh. */
  flags: { type: Object, default: () => ({}) },
  /** Unsent draft of a new session the user left: { text, attachments, at } or null. */
  pendingDraft: { type: Object, default: null },
  /** '' for every session, a flag id, or 'any' (any flag): the pages come filtered from the server. */
  flagFilter: { type: String, default: '' },
})
const emit = defineEmits(['open', 'context', 'new', 'new-butler', 'manage', 'split', 'flag', 'press', 'filter'])
const rows = ref([]), query = ref(''), searchOpen = ref(false), searchInput = ref(null), searchArea = ref(null), searchToggle = ref(null)
const viewport = ref(null), sentinel = ref(null), loading = ref(false), error = ref(''), finished = ref(false)
const id = useId(), labels = ['会话', '管家']
const { root, pager, active, settle, pointerDown, touchStart, clickCapture, onWheel } = useQuickPager(beginSplit)
const butlerQuery = ref(''), butlerKey = ref(''), butlerViewport = ref(null)
const searchQuery = computed({ get: () => active.value ? butlerQuery.value : query.value, set: q => { (active.value ? butlerQuery : query).value = q } })
const runningButler = computed(() => props.butlers.some(item => props.runningIds.includes(item.sessionId)))
const visibleButlers = computed(() => {
  const q = butlerQuery.value.trim().toLocaleLowerCase()
  return sortSessionActivity(q ? props.butlers.filter(item => item.title?.toLocaleLowerCase().includes(q)) : props.butlers)
})
let page = 0, version = 0, controller, observer, resizeObserver, debounce, disposed = false
const calendarDay = ref(new Date().toDateString())
let calendarTimer, refreshTimer, refreshing = false
// Retain newly persisted sessions when switching away; do not inject unrelated search or filter results.
const currentListed = () => !query.value.trim() && !!props.current && matchesFlagFilter(flagOf(props.current), props.flagFilter)
function mergeCurrent(items) {
  return mergeSessionActivity(items, props.current, { insert: currentListed() && !!props.current?.updatedAt })
}
watch(() => [key(props.current), props.current?.updatedAt, props.current?.title], () => {
  rows.value = mergeCurrent(rows.value)
}, { immediate: true })
const currentKey = computed(() => key(props.current))
// Flags changed here since the page loaded apply at once: a session unflagged under a filter leaves the list.
const liveRows = computed(() => {
  const merged = mergeSessionActivity(rows.value, props.current, { insert: currentListed() })
  return props.flagFilter ? merged.filter(item => matchesFlagFilter(flagOf(item), props.flagFilter)) : merged
})
// While a row's context menu is open, activity elsewhere (a running session
// moving to the top, background refresh) must not shift rows under the menu.
const heldRows = shallowRef(null)
watch(() => props.hold, hold => { heldRows.value = hold ? liveRows.value : null }, { immediate: true })
const visibleRows = computed(() => heldRows.value || liveRows.value)
// A new session left with an unsent draft is not a saved session: it keeps a row of its own, which opens a new
// session with that draft (the + button does the same).
const PENDING_DRAFT_ID = '__pending-new__'
const listRows = computed(() => {
  const draft = props.pendingDraft
  if (!draft || props.admin || query.value.trim() || props.flagFilter) return visibleRows.value
  return sortSessionActivity([...visibleRows.value, { sessionId: PENDING_DRAFT_ID, pendingDraft: draft, updatedAt: new Date(draft.at || Date.now()).toISOString() }])
})
const pendingDraftText = draft => draft.text || `${draft.attachments} 个附件`
const pages = computed(() => [listRows.value, visibleButlers.value])
function setViewport(i, el) { (i ? butlerViewport : viewport).value = el }
function group(item) {
  calendarDay.value // Midnight invalidates grouping even without incoming activity.
  return sessionDateGroup(item)
}

/**
 * A session without a title is shown by stage, never as a placeholder name:
 * blank (a caret waiting for input) -> draft (the unsent text) -> naming (the first request while the
 * title is generated) -> titled. Other untitled rows show when they were last active.
 */
function titleState(item, list) {
  const current = !list && key(item) === currentKey.value ? props.current : null
  if (item.title || current?.title) return { kind: 'title', text: current?.title || item.title }
  if (current?.blank) return current.draft ? { kind: 'draft', text: current.draft } : { kind: 'blank', text: '' }
  if (current?.firstRequest) return { kind: 'naming', text: current.firstRequest }
  return { kind: 'time', text: formatSessionTime(item.updatedAt || item.createdAt) }
}
// The current session's title arriving is the one moment worth a small reveal.
const revealKey = ref('')
let revealTimer
watch(() => [currentKey.value, props.current?.title || ''], ([nextKey, title], [previousKey, previousTitle] = []) => {
  if (nextKey !== previousKey || !title || previousTitle) return
  revealKey.value = nextKey
  clearTimeout(revealTimer)
  revealTimer = setTimeout(() => { revealKey.value = '' }, 900)
})
const flagOf = item => props.flags[item.sessionId] !== undefined ? props.flags[item.sessionId] : item.flag

const rowFlag = (item, list) => list ? item.flag : flagOf(item)

// One selection indicator for the whole list: it moves between rows instead of being redrawn per row, so an
// interrupted move turns smoothly. Opening a session selects its row at once; a session that is still not
// open after SLOW_OPEN_MS (a cold, long transcript) shows the quieter loading look until it is.
const SLOW_OPEN_MS = 260
const selections = ref(labels.map(() => ({ visible: false, top: 0, height: 0, instant: true })))
const slowOpen = ref(false)
let slowTimer
const selectedKey = computed(() => props.pendingKey || currentKey.value)
watch(() => props.pendingKey, pending => {
  clearTimeout(slowTimer)
  slowOpen.value = false
  if (pending) slowTimer = setTimeout(() => { slowOpen.value = true }, SLOW_OPEN_MS)
})
function placeSelection(i) {
  const selected = i ? butlerKey.value : selectedKey.value
  const el = i ? butlerViewport.value : viewport.value
  const row = selected && el?.querySelector(`.quick-session[data-key="${CSS.escape(selected)}"]`)
  if (!row) { selections.value[i] = { ...selections.value[i], visible: false, instant: true }; return }
  const next = { visible: true, top: row.offsetTop, height: row.offsetHeight, instant: !selections.value[i].visible }
  const now = selections.value[i]
  if (now.visible === next.visible && now.top === next.top && now.height === next.height) return
  selections.value[i] = next
}
watch([selectedKey, listRows, calendarDay], () => placeSelection(0), { flush: 'post' })
watch([butlerKey, visibleButlers, calendarDay], () => placeSelection(1), { flush: 'post' })

function nearEnd() {
  const el = viewport.value
  return el && el.clientHeight > 0 && el.scrollHeight - el.clientHeight - el.scrollTop <= 4
}
function checkEnd() { if (nearEnd() && !error.value) void more() }
async function more() {
  if (disposed || loading.value || refreshing || finished.value) return
  loading.value = true; error.value = ''
  const request = version, nextPage = page + 1
  controller = new AbortController()
  try {
    const result = await props.loadPage({ page: nextPage, pageSize: 10, q: query.value.trim(), flag: props.flagFilter, signal: controller.signal })
    if (disposed || request !== version) return
    const batch = Array.isArray(result.sessions) ? result.sessions : []
    const known = new Set(rows.value.map(key))
    rows.value = mergeCurrent([...rows.value, ...batch.filter(item => { const id = key(item); if (known.has(id)) return false; known.add(id); return true })])
    page = nextPage
    finished.value = batch.length === 0 || (Number.isFinite(result.totalPages) ? nextPage >= result.totalPages : nextPage * 10 >= (result.total ?? batch.length)) || (result.page && result.page < nextPage)
  } catch (cause) {
    if (request === version && cause.name !== 'AbortError') error.value = '加载失败，重试'
  } finally {
    if (request === version && !disposed) { loading.value = false; await nextTick(); checkEnd() }
  }
}
// Refresh loaded pages in place: background titles/new sessions must not require
// reopening the app, and refreshing must not reset the scroll or pagination.
// Everything loaded comes back in one request when it fits the server's page size limit.
const MAX_PAGE_SIZE = 100
let refreshQueued = false
async function refresh({ force = false } = {}) {
  if (disposed || !page || (!force && document.hidden)) return
  // Asked while busy (a deletion, a new session): run once more afterwards instead of dropping the request.
  if (loading.value || refreshing) { refreshQueued = refreshQueued || force; return }
  refreshing = true
  const request = version, loadedPages = page
  controller = new AbortController()
  try {
    const batches = []
    let last
    if (loadedPages * 10 <= MAX_PAGE_SIZE) {
      last = await props.loadPage({ page: 1, pageSize: loadedPages * 10, q: query.value.trim(), flag: props.flagFilter, signal: controller.signal })
      if (disposed || request !== version) return
      batches.push(...(last.sessions || []))
    } else {
      for (let n = 1; n <= loadedPages; n++) {
        last = await props.loadPage({ page: n, pageSize: 10, q: query.value.trim(), flag: props.flagFilter, signal: controller.signal })
        if (disposed || request !== version) return
        batches.push(...(last.sessions || []))
        if (last.totalPages && n >= last.totalPages) break
      }
    }
    const unique = [...new Map(batches.map(item => [key(item), item])).values()]
    rows.value = mergeCurrent(unique)
    const total = Number.isFinite(last?.total) ? last.total : undefined
    page = Math.max(1, Math.min(loadedPages, Math.ceil(unique.length / 10)))
    finished.value = total !== undefined ? unique.length >= total : unique.length < loadedPages * 10
  } catch { /* Keep the last usable list on transient refresh failures. */ }
  finally {
    if (request === version) {
      refreshing = false
      if (refreshQueued) { refreshQueued = false; void refresh({ force: true }) }
      await nextTick(); checkEnd()
    }
  }
}
/** A session is gone (deleted here): drop its row now; the next refresh confirms or restores it. */
function forget(sessionId) {
  rows.value = rows.value.filter(item => item.sessionId !== sessionId)
  if (heldRows.value) heldRows.value = heldRows.value.filter(item => item.sessionId !== sessionId)
}
defineExpose({ refresh: () => refresh({ force: true }), forget })
function reset() {
  version++; controller?.abort(); clearTimeout(debounce)
  rows.value = []; page = 0; finished.value = false; error.value = ''; loading.value = false; refreshing = false
  if (viewport.value) viewport.value.scrollTop = 0
  void more()
}
watch(query, () => {
  version++; controller?.abort(); clearTimeout(debounce)
  loading.value = true; error.value = ''
  debounce = setTimeout(reset, 250)
})
// Another view of the data changed (new session, deletion, replacement): update in place, keep the scroll.
// A different owner list (administrator) is a different list and starts over.
watch(() => props.revision, () => { if (page) void refresh({ force: true }); else reset() })
watch(() => props.admin, reset)
watch(() => props.flagFilter, reset)

// Filtering by flag: a small menu under the head's flag button. The list's own '会话管理' entry moved here.
const FILTER_OPTIONS = [{ id: '', name: '全部' }, { id: FLAG_FILTER_ANY, name: '已标记' }, ...SESSION_FLAGS]
const filterOpen = ref(false), filterButton = ref(null), filterMenu = ref(null), filterAt = ref({ left: 0, top: 0 })
const filterTint = computed(() => props.flagFilter && props.flagFilter !== FLAG_FILTER_ANY ? flagColor(props.flagFilter) : 'var(--chrome-accent)')
// Any flag is the neutral filled flag, so it never reads as one of the colors.
const optionTint = id => id === FLAG_FILTER_ANY ? 'var(--chrome-muted,var(--chrome-text))' : id ? flagColor(id) : 'currentColor'
async function toggleFilter() {
  if (filterOpen.value) { closeFilter(); return }
  filterOpen.value = true
  await nextTick()
  const button = filterButton.value?.getBoundingClientRect(), menu = filterMenu.value?.getBoundingClientRect()
  if (!button || !menu) return
  // Right-aligned under the button, so the menu stays over the session column.
  filterAt.value = { left: Math.max(8, Math.min(button.right - menu.width, innerWidth - menu.width - 8)), top: Math.min(button.bottom + 4, innerHeight - menu.height - 8) }
  const checked = filterMenu.value?.querySelector('[aria-checked="true"]') || filterMenu.value?.querySelector('button')
  checked?.focus({ preventScroll: true })
}
function closeFilter(restore = false) {
  if (!filterOpen.value) return
  filterOpen.value = false
  if (restore) filterButton.value?.focus({ preventScroll: true })
}
function chooseFilter(id) { closeFilter(true); if (id !== props.flagFilter) emit('filter', id) }
function openManager() { closeFilter(true); emit('manage') }
function filterOutside(event) {
  const path = event.composedPath()
  if (filterOpen.value && !path.includes(filterMenu.value) && !path.includes(filterButton.value)) closeFilter()
}
function filterKeydown(event) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeFilter(true); return }
  if (event.key === 'Tab') { closeFilter(); return }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const items = [...(filterMenu.value?.querySelectorAll('button') || [])], index = items.indexOf(document.activeElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length
  items[next]?.focus()
}
const closeFilterQuietly = () => closeFilter()
watch(active, closeFilterQuietly)
async function toggleSearch() {
  searchOpen.value = !searchOpen.value
  if (searchOpen.value) { await nextTick(); searchInput.value?.focus() }

}
function closeSearch(event) {
  if (!searchOpen.value || event.composedPath().includes(searchArea.value) || event.composedPath().includes(searchToggle.value) || event.target.closest?.('.quick-tabs')) return
  searchOpen.value = false
}
function clearSearch() { if (!searchOpen.value) { query.value = ''; butlerQuery.value = '' } }
function beginSplit(event) {
  if (active.value || props.admin || !props.splittable || event.pointerType === 'touch' || event.target.closest('.quick-acts')) return false
  const rowKey = event.target.closest('.quick-session')?.dataset.key
  const item = rowKey && visibleRows.value.find(item => key(item) === rowKey)
  if (!item) return false
  emit('press', event, item)
  return true
}
onMounted(() => {
  calendarTimer = setInterval(() => { calendarDay.value = new Date().toDateString() }, 30000)
  refreshTimer = setInterval(refresh, 15000)
  window.addEventListener('focus', refresh)
  document.addEventListener('visibilitychange', refresh)
  document.addEventListener('click', closeSearch)
  document.addEventListener('pointerdown', filterOutside, true)
  window.addEventListener('resize', closeFilterQuietly)
  window.addEventListener('blur', closeFilterQuietly)
  observer = new IntersectionObserver(checkEnd, { root: viewport.value, rootMargin: '0px 0px 36px 0px' })
  observer.observe(sentinel.value)
  resizeObserver = new ResizeObserver(() => { checkEnd(); placeSelection(0); placeSelection(1) })
  resizeObserver.observe(viewport.value); resizeObserver.observe(butlerViewport.value)
  void more()
})
onBeforeUnmount(() => { clearInterval(calendarTimer); clearInterval(refreshTimer); clearTimeout(slowTimer); clearTimeout(revealTimer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); document.removeEventListener('click', closeSearch); document.removeEventListener('pointerdown', filterOutside, true); window.removeEventListener('resize', closeFilterQuietly); window.removeEventListener('blur', closeFilterQuietly); disposed = true; version++; controller?.abort(); clearTimeout(debounce); observer?.disconnect(); resizeObserver?.disconnect() })
</script>

<template>
  <section ref="root" class="quick-sessions" aria-label="会话与管家快速切换">
    <div class="quick-head">
      <div class="quick-tabs" role="tablist" aria-label="左栏列表">
        <span class="quick-tab-block" aria-hidden="true"></span>
        <button v-for="(label, i) in labels" :key="label" :id="`${id}-tab-${i}`" role="tab" type="button" class="quick-tab" :aria-controls="`${id}-page-${i}`" :aria-selected="i === active" @click="settle(i)">
          {{ label }}<span v-if="i && runningButler" class="quick-running" role="img" aria-label="有管家正在运行"><i/><i/></span>
        </button>
      </div>
      <div class="quick-actions">
        <button ref="searchToggle" class="quick-action quick-search-toggle" type="button" :aria-label="`搜索最近${labels[active]}`" :data-tooltip="`搜索${labels[active]}`" :aria-expanded="searchOpen" @click="toggleSearch"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5"/><path d="m12.5 12.5 4 4"/></svg></button>
        <button v-if="!active && !admin" ref="filterButton" class="quick-action quick-filter-toggle" :class="{ 'is-active': flagFilter }" type="button" aria-label="按旗帜筛选" :data-tooltip="flagFilter ? `筛选：${flagFilterLabel(flagFilter)}` : '按旗帜筛选'" aria-haspopup="menu" :aria-expanded="filterOpen" :data-filter="flagFilter || undefined" :style="{ '--filter-tint': filterTint }" @click="toggleFilter"><ChromeIcon name="flag" /></button>
        <button v-if="!admin" class="quick-action" type="button" :aria-label="`新建${labels[active]}`" :data-tooltip="`新建${labels[active]}`" @click="emit(active ? 'new-butler' : 'new')"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg></button>
      </div>
    </div>
    <Transition name="quick-search-reveal" @after-leave="clearSearch"><div v-if="searchOpen" ref="searchArea" class="quick-search"><input ref="searchInput" v-model="searchQuery" type="search" :placeholder="`搜索${labels[active]}`" :aria-label="`搜索最近${labels[active]}标题`" autocomplete="off" @keydown.esc="searchOpen = false; searchToggle?.focus()" /></div></Transition>
    <div ref="pager" class="quick-pager" @pointerdown="pointerDown" @wheel="onWheel" @click.capture="clickCapture" @touchstart.passive="touchStart">
      <div class="quick-track">
        <div v-for="(items, i) in pages" :key="i" :ref="el => setViewport(i, el)" :id="`${id}-page-${i}`" class="quick-page" :class="i ? 'butler-scroll' : 'quick-scroll'" role="tabpanel" :aria-labelledby="`${id}-tab-${i}`" :inert="active !== i" tabindex="0" :aria-busy="!i && loading" @scroll.passive="!i && checkEnd()">
          <template v-for="(item, index) in items" :key="key(item)">
            <div v-if="index === 0 || group(item) !== group(items[index - 1])" class="quick-group">{{ group(item) }}</div>
            <button v-if="!i && item.pendingDraft" type="button" class="quick-session" data-state="pending-draft" :data-key="key(item)" :aria-label="`新会话草稿：${pendingDraftText(item.pendingDraft)}`" :data-tooltip="pendingDraftText(item.pendingDraft)" @click="emit('new')">
              <span class="quick-draft-mark" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M4 16h3.2l8.3-8.3a2 2 0 0 0-2.9-2.9L4.3 13.1z"/><path d="m11.5 5.9 2.6 2.6"/></svg></span>
              <span class="quick-title" data-state="pending"><span>{{ pendingDraftText(item.pendingDraft) }}</span></span>
            </button>
            <button v-else type="button" class="quick-session" :data-key="key(item)" :aria-current="key(item) === (i ? butlerKey : currentKey) ? 'true' : undefined" :aria-busy="!i && pendingKey === key(item)" :data-tooltip="`${titleState(item, i).text || `新${labels[i]}`}${admin ? ' / ' + item.ownerUsername : ''}`" @click="i ? butlerKey = key(item) : emit('open', item, $event)" @contextmenu.prevent.stop="!i && emit('context', $event, item)" @keydown.shift.f10.prevent.stop="!i && emit('context', $event, item)">
              <span v-if="rowFlag(item, i)" class="quick-flag" :style="{ '--flag': flagColor(rowFlag(item, i)) }" :aria-label="`标记：${flagName(rowFlag(item, i))}`" role="img"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 17V3.5"/><path d="M5.5 4h9l-2.2 3.5 2.2 3.5h-9z"/></svg></span>
              <span class="quick-title" :data-state="titleState(item, i).kind"><span :class="{ 'quick-title-reveal': !i && revealKey === key(item) }">{{ titleState(item, i).text }}</span></span>
              <span v-if="admin" class="quick-owner">{{ item.ownerUsername }}</span>
              <span v-if="!i && panelNumbers[item.sessionId]" class="quick-panel-number" :aria-label="`显示在面板 ${panelNumbers[item.sessionId]}`">{{ panelNumbers[item.sessionId] }}</span>
              <span v-if="runningIds.includes(item.sessionId)" class="quick-running" role="img" aria-label="运行中" data-tooltip="运行中"><i/><i/></span>
              <span v-if="!i && actions && !admin" class="quick-acts">
                <span role="button" tabindex="-1" class="quick-act" aria-label="标记" data-tooltip="标记" @click.stop="emit('flag', $event, item)"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 17V3.5M5.5 4h9l-2.2 3.5 2.2 3.5h-9"/></svg></span>
                <span v-if="splittable && !panelNumbers[item.sessionId] && key(item) !== currentKey" role="button" tabindex="-1" class="quick-act" aria-label="分屏打开" data-tooltip="分屏打开" @click.stop="emit('split', item)"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4" width="14" height="12" rx="2"/><path d="M9 4v12M13 8.3v3.4M11.3 10h3.4"/></svg></span>
              </span>
            </button>
          </template>
          <div v-if="!items.length && (i || !loading && !error)" class="quick-empty">
            <span>{{ (i ? butlerQuery.trim() : query.trim() || flagFilter) ? `没有匹配的${labels[i]}` : `暂无${labels[i]}` }}</span>
            <button v-if="!i && flagFilter && !query.trim()" type="button" class="quick-empty-action" @click="emit('filter', '')">显示全部</button>
          </div>
          <div v-if="!i" :ref="el => sentinel = el" class="quick-load" role="status" aria-live="polite">
            <LoadingRing v-if="loading" aria-label="正在加载会话" />
            <button v-else-if="error" class="quick-retry" type="button" @click="more">{{ error }}</button>
            <span v-else-if="finished && items.length > 10">已显示全部</span>
          </div>
          <span v-if="!i || items.length" class="quick-selection" :class="{ 'is-loading': !i && slowOpen && pendingKey, 'is-instant': selections[i].instant, 'is-hidden': !selections[i].visible }" :style="{ transform: `translateY(${selections[i].top}px)`, height: `${selections[i].height}px` }" aria-hidden="true"></span>
        </div>
      </div>
    </div>
    <Teleport to="body">
      <div v-if="filterOpen" ref="filterMenu" class="session-context-menu quick-filter-menu" role="menu" aria-label="按旗帜筛选" :style="{ left: `${filterAt.left}px`, top: `${filterAt.top}px` }" @keydown="filterKeydown" @contextmenu.prevent>
        <template v-for="option in FILTER_OPTIONS" :key="option.id || 'all'">
          <button type="button" role="menuitemradio" class="session-menu-item quick-filter-option" :data-filter="option.id || 'all'" :aria-checked="flagFilter === option.id" :style="{ '--option-tint': optionTint(option.id) }" @click="chooseFilter(option.id)">
            <ChromeIcon name="flag" :class="{ 'is-filled': option.id }" /><span>{{ option.name }}</span><ChromeIcon v-if="flagFilter === option.id" name="check" class="quick-filter-check" />
          </button>
          <hr v-if="option.id === FLAG_FILTER_ANY" class="session-menu-divider" />
        </template>
        <hr class="session-menu-divider" />
        <button type="button" role="menuitem" class="session-menu-item quick-filter-manage" @click="openManager"><ChromeIcon name="list" /><span>会话管理</span></button>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.quick-sessions{container:quick-list / inline-size;min-height:0;flex:1;display:flex;flex-direction:column;margin:2px 12px 8px;color:var(--chrome-muted,var(--muted))}
.quick-head{display:flex;align-items:center;justify-content:space-between;padding:0 4px 8px 0;gap:4px;flex-shrink:0;font-size:calc(11px * var(--appearance-ui-scale, 1));letter-spacing:.04em}
.quick-actions{display:flex;align-items:center;gap:0;flex-shrink:0}
.quick-sessions .quick-action{display:grid;place-items:center;width:26px;height:28px;min-height:0;padding:0;border:0!important;background:none!important;color:inherit!important;box-shadow:none!important}
.quick-action svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round}
.quick-sessions .quick-action:hover,.quick-sessions .quick-action[aria-current="page"]{color:var(--chrome-accent)!important;background:var(--chrome-accent-soft)!important}
/* Flag filter: on, the button keeps the accent wash and its flag takes the chosen color (accent for any flag). */
.quick-action .chrome-icon{width:14px;height:14px;flex:0 0 14px}
.quick-sessions .quick-action.is-active{color:var(--chrome-accent)!important;background:var(--chrome-accent-soft)!important}
.quick-sessions .quick-action.is-active .chrome-icon{color:var(--filter-tint);fill:currentColor;fill-opacity:.85}
.quick-filter-menu{min-width:148px}
.quick-filter-menu .quick-filter-option .chrome-icon{width:14px;height:14px;flex:0 0 14px;color:var(--chrome-faint,var(--chrome-muted))}
.quick-filter-menu .quick-filter-option .chrome-icon.is-filled{color:var(--option-tint);fill:currentColor;fill-opacity:.85}
.quick-filter-menu .quick-filter-option>span{flex:1;min-width:0;text-align:left}
.quick-filter-menu .quick-filter-option[aria-checked='true']{color:var(--chrome-accent)}
.quick-filter-menu .quick-filter-option .quick-filter-check{width:13px;height:13px;flex-basis:13px;margin-right:-2px;color:var(--chrome-accent);fill:none}
.quick-filter-menu .quick-filter-manage{color:var(--chrome-muted,var(--chrome-text))}
.quick-filter-menu .quick-filter-manage .chrome-icon{width:14px;height:14px;flex:0 0 14px}
.quick-search{position:relative;margin:0 6px 10px;height:33px;flex-shrink:0;transform-origin:left center;}
.quick-search::after{content:'';position:absolute;left:0;right:0;bottom:0;height:1px;background:var(--chrome-accent);transform-origin:left center;}
:root[data-theme] .quick-sessions .quick-search input{width:100%;min-width:0;height:33px;min-height:0;padding:0 3px!important;border:0!important;border-radius:0!important;background:transparent!important;color:var(--chrome-text)!important;outline:none!important;box-shadow:none!important;font-size:calc(12px * var(--appearance-ui-scale,1))!important;}
.quick-search-reveal-enter-active,.quick-search-reveal-leave-active{transition:clip-path .25s ease,opacity .25s ease,height .25s ease,margin-bottom .25s ease;overflow:hidden;}
.quick-search-reveal-enter-from,.quick-search-reveal-leave-to{clip-path:inset(0 100% 0 0);opacity:0;height:0;margin-bottom:0;}
.quick-search-reveal-enter-to,.quick-search-reveal-leave-from{clip-path:inset(0);opacity:1;height:33px;}
@media(prefers-reduced-motion:reduce){.quick-search-reveal-enter-active,.quick-search-reveal-leave-active{transition:none}}
.quick-tabs{position:relative;display:grid;grid-template-columns:repeat(2,1fr)}
.quick-tab-block{position:absolute;inset:0 var(--block-right,50%) 0 var(--block-left,0%);background:color-mix(in srgb,var(--chrome-accent-soft) 80%,transparent);border-radius:var(--appearance-radius,5px);pointer-events:none}
:root[data-theme] .quick-sessions .quick-tabs .quick-tab{transition:none!important;position:relative;display:flex;align-items:center;justify-content:center;gap:4px;height:28px;min-height:0;padding:0 10px!important;border:0!important;background:transparent!important;box-shadow:none!important;transform:none!important;color:color-mix(in srgb,var(--chrome-faint) var(--butler-color-weight,0%),var(--chrome-text))!important;font-size:calc(12px * var(--appearance-ui-scale,1));letter-spacing:.04em;white-space:nowrap}
:root[data-theme] .quick-sessions .quick-tabs .quick-tab:last-child{color:color-mix(in srgb,var(--chrome-text) var(--butler-color-weight,0%),var(--chrome-faint))!important}
@container quick-list (max-width:210px){
  .quick-head{padding-right:0;gap:2px}
  .quick-sessions .quick-action{width:22px}
  :root[data-theme] .quick-sessions .quick-tabs .quick-tab{padding:0 1px!important;gap:1px}
  .quick-tab .quick-running{flex-basis:9px;width:9px}
}
.quick-tab:focus-visible{outline:1px solid var(--chrome-accent);outline-offset:1px}
.quick-pager{min-height:0;flex:1;overflow:clip;touch-action:pan-y pinch-zoom;user-select:none}
.quick-track{display:flex;height:100%;width:200%;transform:translateX(var(--track-x,0%))}
.quick-page{position:relative;min-height:0;overflow:auto;overscroll-behavior:contain;flex:0 0 50%;min-width:0;box-sizing:border-box;padding:0 0 14px;scrollbar-width:none;mask-image:linear-gradient(to bottom,#000 calc(100% - 14px),transparent)}
.quick-page::-webkit-scrollbar{display:none}.quick-page:focus-visible{outline:1px solid var(--chrome-accent);outline-offset:-1px}
.quick-group{color:var(--chrome-muted,var(--muted));opacity:.7;font-size:calc(10px * var(--appearance-ui-scale, 1));line-height:18px;margin:10px 10px 6px;letter-spacing:.06em}.quick-group:first-child{margin-top:1px}
.quick-sessions .quick-session{position:relative;z-index:1;display:flex;align-items:center;width:100%;height:42px;min-height:42px;text-align:left;border:0!important;border-radius:var(--appearance-radius, 5px)!important;padding:0 11px!important;gap:9px;box-shadow:none!important;background:transparent!important;color:var(--chrome-muted,var(--muted))!important;transition:background .16s,color .16s;transform:none!important;touch-action:pan-y}
.quick-sessions .quick-session:hover{color:var(--chrome-text,var(--text))!important;background:color-mix(in srgb,var(--pink) 5%,transparent)!important}
.quick-sessions .quick-session[aria-current='true']{color:var(--chrome-text,var(--text))!important;background:transparent!important}
.quick-sessions .quick-session[aria-busy='true']{color:var(--chrome-text,var(--text))!important}
.quick-title{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;min-width:0;flex:1;font-size:calc(12px * var(--appearance-ui-scale, 1));line-height:18px;font-weight:400}
.quick-title>span{display:inline-block;max-width:100%;overflow:hidden;text-overflow:ellipsis;vertical-align:top}
.quick-owner{max-width:48px;overflow:hidden;text-overflow:ellipsis;font-size:calc(10px * var(--appearance-ui-scale, 1));opacity:.6}

/* Untitled stages: every color derives from the accent and text roles. */
.quick-title[data-state='blank']>span{width:1px;height:13px;margin-top:2px;background:var(--chrome-accent);animation:quick-caret 1.1s steps(1) infinite}
.quick-title[data-state='draft']>span{color:var(--chrome-faint,var(--muted))}
.quick-title[data-state='draft']>span::after{content:'';display:inline-block;width:1px;height:12px;margin-left:2px;vertical-align:-2px;background:var(--chrome-accent);animation:quick-caret 1.1s steps(1) infinite}
.quick-title[data-state='naming']>span{color:transparent;background:linear-gradient(90deg,var(--chrome-faint,var(--muted)) 0 35%,var(--chrome-accent) 50%,var(--chrome-faint,var(--muted)) 65% 100%);background-size:300% 100%;-webkit-background-clip:text;background-clip:text;animation:quick-shimmer 1.8s linear infinite}
/* A new session's unsent draft waiting in the list: the draft look, without the live caret. */
.quick-title[data-state='pending']>span{color:var(--chrome-faint,var(--muted))}
.quick-draft-mark{display:grid;place-items:center;flex:0 0 12px;width:12px;height:12px;margin-right:-3px;color:var(--chrome-accent)}
.quick-draft-mark svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.quick-title[data-state='time']>span{color:var(--chrome-faint,var(--muted));font-variant-numeric:tabular-nums}
.quick-title-reveal{animation:quick-reveal .6s cubic-bezier(.3,.7,.3,1)}
@keyframes quick-caret{50%{opacity:.2}}
@keyframes quick-shimmer{from{background-position:100% 0}to{background-position:0 0}}
@keyframes quick-reveal{from{clip-path:inset(0 100% 0 0)}to{clip-path:inset(0)}}

.quick-flag{display:grid;place-items:center;flex:0 0 12px;width:12px;height:12px;margin-right:-3px;color:var(--flag)}
.quick-flag svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.quick-flag svg path+path{fill:currentColor}
.quick-panel-number{flex:0 0 auto;min-width:10px;font:600 calc(10px * var(--appearance-ui-scale, 1))/1 var(--chrome-sans);font-variant-numeric:tabular-nums;color:var(--chrome-faint,var(--muted));text-align:center}
.quick-session[aria-current='true'] .quick-panel-number{color:var(--chrome-accent)}
.quick-acts{display:none;align-items:center;gap:0;margin-right:-6px}
.quick-session:is(:hover,:focus-visible) .quick-acts{display:flex}
.quick-session:is(:hover,:focus-visible) .quick-panel-number{display:none}
.quick-act{display:grid;place-items:center;width:24px;height:24px;border-radius:var(--appearance-radius,5px);color:var(--chrome-muted,var(--muted))}
.quick-act:hover{color:var(--chrome-accent);background:var(--chrome-accent-soft)}
.quick-act svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}

/* The selection: one block that glides between rows. Opening a cold session for longer than a moment turns it
   quieter (a lighter wash with a soft sweep); the accent roles keep it in the user's palette. */
.quick-selection{position:absolute;left:0;right:0;top:0;z-index:0;border-radius:var(--appearance-radius,5px);overflow:hidden;pointer-events:none;background:color-mix(in srgb,var(--chrome-accent-soft) 80%,transparent);transition:transform .32s cubic-bezier(.25,.8,.25,1),height .32s cubic-bezier(.25,.8,.25,1),background-color .45s ease}
.butler-scroll{background:radial-gradient(circle,color-mix(in srgb,var(--chrome-text) 7%,transparent) .6px,transparent 1px) 0 0/12px 12px!important}
.butler-scroll .quick-selection{background:repeating-linear-gradient(135deg,color-mix(in srgb,var(--chrome-accent) 16%,transparent) 0 1px,transparent 1px 5px),color-mix(in srgb,var(--chrome-accent-soft) 55%,transparent)!important}
.quick-sessions .butler-scroll .quick-session:hover{background:repeating-linear-gradient(135deg,color-mix(in srgb,var(--chrome-text) 5%,transparent) 0 1px,transparent 1px 5px)!important}
.quick-selection.is-hidden{opacity:0}
.quick-selection.is-instant{transition:none}
.quick-selection.is-loading{background:color-mix(in srgb,var(--chrome-accent-soft) 38%,transparent)}
.quick-selection.is-loading::after{content:'';position:absolute;inset:0;background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--appearance-accent-faint,var(--chrome-accent)) 24%,transparent),transparent);transform:translateX(-100%);animation:quick-sweep 1.5s ease-in-out infinite}
@keyframes quick-sweep{to{transform:translateX(100%)}}
.quick-session[aria-busy='true'] .quick-title{color:var(--chrome-muted,var(--muted))}

.quick-sessions .quick-loading{width:12px!important;height:12px!important;flex:0 0 12px;color:var(--pink)!important}.quick-running{display:flex;align-items:center;justify-content:center;gap:3px;width:12px;height:12px;flex:0 0 12px}.quick-running i{width:1px;height:6px;background:var(--chrome-accent);animation:quick-pulse 1.5s ease-in-out infinite}.quick-running i+i{animation-delay:.4s}
.quick-load{min-height:34px;display:flex;align-items:center;justify-content:center;font-size:calc(10px * var(--appearance-ui-scale, 1));color:var(--chrome-muted,var(--muted))}.quick-load .loading-ring{width:15px;height:15px}.quick-sessions .quick-retry{border:0!important;background:none!important;font-size:calc(11px * var(--appearance-ui-scale, 1));color:var(--pink)!important;padding:6px!important}.quick-empty{display:flex;align-items:baseline;gap:10px;padding:18px 10px;font-size:calc(12px * var(--appearance-ui-scale, 1))}.quick-sessions .quick-empty-action{min-height:0;padding:0!important;border:0!important;background:none!important;box-shadow:none!important;color:var(--chrome-accent)!important;font:inherit;cursor:pointer}.quick-sessions .quick-empty-action:hover{text-decoration:underline;text-underline-offset:3px}
@keyframes quick-pulse{50%{opacity:.25;transform:scaleY(.5)}}
@media(prefers-reduced-motion:reduce){.quick-running i,.quick-selection::after,.quick-title>span,.quick-title>span::after{animation:none!important}.quick-session,.quick-selection{transition:none}.quick-title[data-state='naming']>span{color:var(--chrome-faint,var(--muted));background:none}}
</style>
