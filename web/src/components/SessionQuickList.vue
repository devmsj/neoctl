<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, useId, watch } from 'vue'
import { useQuickPager } from './useQuickPager.mjs'
import { useSessionPages } from './useSessionPages.mjs'
import LoadingRing from './LoadingRing.vue'
import ChromeIcon from './ChromeIcon.vue'
import { sessionKey as key, sessionDateGroup, mergeSessionActivity, sortSessionActivity } from '../session-recency.mjs'
import { SESSION_FLAGS, flagColor, flagName } from '../session-flags.mjs'
import { FLAG_FILTER_ANY, flagFilterLabel, matchesFlagFilter } from '../session-flag-filter.mjs'
import { formatSessionTime } from '../app-actions.mjs'
import { PROJECT_NONE, PROJECT_PREVIEW, projectDropTarget } from '../session-projects.mjs'
import { useProjectFolders } from './useProjectFolders.mjs'
import QuickNewButton from './QuickNewButton.vue'
const props = defineProps({
  /** ({ page, pageSize, q, flag, mode, signal }) -> list page; mode 'butler' lists butlers. */
  loadPage: Function,
  /** The open session (mode 'butler' for a butler): its row is current in its own list. */
  current: Object, runningIds: { type: Array, default: () => [] }, pendingKey: String, revision: Number,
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
  /**
   * Project folders above the sessions in no project ([{ path, name, sessionCount }] by recent activity); null when
   * there are none to show (a runtime without projects, administrator viewing). current.project, when known, places
   * the open session.
   */
  projects: { type: Array, default: null },
  /** sessionId -> pinned, set in this window before the next list refresh. */
  pins: { type: Object, default: () => ({}) },
})
const emit = defineEmits(['open', 'context', 'new', 'new-butler', 'manage', 'split', 'flag', 'press', 'filter',
  'new-project', 'new-in-project', 'project-context', 'rename-project', 'move', 'projects-stale'])
const query = ref(''), searchOpen = ref(false), searchInput = ref(null), searchArea = ref(null), searchToggle = ref(null)
const viewport = ref(null), butlerViewport = ref(null), sentinels = [null, null]
const id = useId(), labels = ['会话', '管家']
const { root, pager, active, settle, pointerDown, touchStart, clickCapture, onWheel, cancelGesture } = useQuickPager(beginSplit)
const butlerQuery = ref('')
const searchQuery = computed({ get: () => active.value ? butlerQuery.value : query.value, set: q => { (active.value ? butlerQuery : query).value = q } })
const flagOf = item => props.flags[item.sessionId] !== undefined ? props.flags[item.sessionId] : item.flag
// The open session belongs to one of the two lists, by its mode.
const isButler = item => item?.mode === 'butler'
const currentSession = computed(() => props.current && !isButler(props.current) ? props.current : null)
const currentButler = computed(() => isButler(props.current) ? props.current : null)
// Both pages load the same way: a page at a time as the end comes into view, refreshed in place.
const sessions = reactive(useSessionPages({
  load: options => props.loadPage(options),
  // Below the folders: the sessions in no project (an administrator's list is not grouped).
  params: () => ({ q: query.value.trim(), flag: props.flagFilter, project: props.admin ? '' : PROJECT_NONE }),
  merge: mergeCurrent,
  viewport,
}))
const editable = computed(() => props.actions && !props.admin)
// The + on the session page also adds projects (hover menu); on the butler page it only creates a butler.
const newItems = computed(() => active.value === 0 && editable.value && Array.isArray(props.projects)
  ? [{ key: 'session', label: '新建会话', icon: 'plus' }, { key: 'project', label: '添加项目', icon: 'folderPlus' }]
  : [])
function chooseNew(key, anchor) {
  if (key === 'project') emit('new-project', anchor)
  else emit('new')
}
const projectsShown = computed(() => Array.isArray(props.projects) && !props.admin)
const filtering = () => !!(query.value.trim() || props.flagFilter)
const folders = useProjectFolders({
  load: options => props.loadPage(options),
  params: () => ({ q: query.value.trim(), flag: props.flagFilter }),
  projects: () => props.projects || [],
  enabled: () => projectsShown.value,
  filtering,
})
const butlers = reactive(useSessionPages({
  load: options => props.loadPage({ ...options, mode: 'butler' }),
  params: () => ({ q: butlerQuery.value.trim(), flag: props.flagFilter }),
  merge: mergeButler,
  viewport: butlerViewport,
}))
const lists = [sessions, butlers]
let observer, resizeObserver
const calendarDay = ref(new Date().toDateString())
let calendarTimer, refreshTimer
// Retain newly persisted sessions when switching away; do not inject unrelated search or filter results.
// A session nothing was sent in (blank) has a row only while it is open (新会话 / 新管家), never a retained one:
// it is not saved until something is sent.
// The open session joins the list it belongs to: its project's folder, or the sessions in no project.
function mergeList(items, current, search, live = false, belongs = true) {
  const insert = !!current && belongs && (!current.blank || live) && !search.trim() && matchesFlagFilter(flagOf(current), props.flagFilter) && (live || !!current.updatedAt)
  const merged = mergeSessionActivity(items, current, { insert })
  return live && props.flagFilter ? merged.filter(item => matchesFlagFilter(flagOf(item), props.flagFilter)) : merged
}
function mergeCurrent(items, live) { return mergeList(items, currentSession.value, query.value, live, !currentProject.value) }
function mergeButler(items, live) { return mergeList(items, currentButler.value, butlerQuery.value, live) }
/** The open session's project: a path, null for none, undefined while unknown (treated as none). */
const currentProject = computed(() => {
  const current = currentSession.value
  if (!current) return undefined
  if (current.project !== undefined) return current.project
  const id = key(current)
  for (const [path, state] of Object.entries(folders.bodies)) if (state.rows.some(item => key(item) === id)) return path
  const row = sessions.rows.find(item => key(item) === id)
  return row ? row.project ?? null : undefined
})
// The folder holding the open session opens by itself.
watch(() => [currentProject.value, props.projects], () => {
  const path = currentProject.value
  if (path && projectsShown.value && props.projects.some(project => project.path === path)) folders.expand(path)
}, { immediate: true })
watch(() => [key(props.current), props.current?.updatedAt, props.current?.title, props.current?.mode, props.current?.blank, currentProject.value], () => {
  sessions.rows = mergeCurrent(sessions.rows)
  butlers.rows = mergeButler(butlers.rows)
}, { immediate: true })
const currentKey = computed(() => key(props.current))
// Something that just appeared in the list plays a short entrance (ambience.css): the new session's row, a newly
// added project's folder, and the 项目 label with the first project. Rows loading with the list do not.
const arrivingKey = ref(''), arrivingProject = ref(''), projectsLabelArriving = ref(false)
const arrivalTimers = new Set()
function arrive(target, value, rest) {
  target.value = value
  const timer = setTimeout(() => { arrivalTimers.delete(timer); if (target.value === value) target.value = rest }, 700)
  arrivalTimers.add(timer)
}
watch(() => props.current?.blank ? currentKey.value : '', (next, before) => { if (next && next !== before) arrive(arrivingKey, next, '') })
let knownProjects = null
watch(() => Array.isArray(props.projects) ? props.projects.map(project => project.path).join('\n') : null, joined => {
  if (joined === null) { knownProjects = null; return }
  const paths = joined ? joined.split('\n') : []
  if (knownProjects) {
    const added = paths.find(path => !knownProjects.has(path))
    if (added) arrive(arrivingProject, added, '')
    if (!knownProjects.size && paths.length) arrive(projectsLabelArriving, true, false)
  }
  knownProjects = new Set(paths)
}, { immediate: true })
const liveRows = computed(() => mergeCurrent(sessions.rows, true))
const liveButlers = computed(() => mergeButler(butlers.rows, true))
const runningButler = computed(() => liveButlers.value.some(item => props.runningIds.includes(item.sessionId)))
// While a row's context menu is open, activity elsewhere (a running session
// moving to the top, background refresh) must not shift rows under the menu.
const heldRows = shallowRef(null)
watch(() => props.hold, hold => { heldRows.value = hold ? [liveRows.value, liveButlers.value] : null }, { immediate: true })
const visibleRows = computed(() => heldRows.value?.[0] || liveRows.value)
const visibleButlers = computed(() => heldRows.value?.[1] || liveButlers.value)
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

// Project folders: open ones list their sessions (the open session joins its own). Under a filter only folders
// with matches show, all open.
// Pinned sessions (会话 only) come first: under 置顶 in the ungrouped list, at the top of their folder.
const isPinned = item => props.pins[item.sessionId] !== undefined ? props.pins[item.sessionId] : item.pinned === true
const pinnedFirst = rows => rows.some(isPinned) ? [...rows.filter(isPinned), ...rows.filter(item => !isPinned(item))] : rows
/** The label a row of the list sits under: 置顶 for pinned sessions on the session page, else its date. */
function rowGroup(i, item) { return !i && isPinned(item) ? '置顶' : group(item) }
function folderRows(path, state) {
  return pinnedFirst(mergeList(state?.rows || [], currentSession.value, query.value, true, currentProject.value === path)).slice(0, Math.max(state?.wanted || 0, PROJECT_PREVIEW))
}
const folderSections = computed(() => {
  if (!projectsShown.value) return []
  const filtered = filtering()
  return props.projects.flatMap(project => {
    const state = folders.bodies[project.path]
    if (filtered && !(state?.loaded && state.total > 0)) return []
    const open = folders.isOpen(project.path)
    const rows = open ? folderRows(project.path, state) : []
    return [{
      kind: 'project', key: `project:${project.path}`, project, open, rows,
      more: open && state?.loaded ? Math.max(0, state.total - rows.length) : 0,
      // A background reload (window focus, revision) keeps the note: hiding it while loading made the list jump.
      empty: open && !!state?.loaded && !rows.length,
      current: !!project.path && currentProject.value === project.path,
    }]
  })
})
/** Page 0: the folders, then the sessions in no project; the butler page is one list. */
function sectionsOf(i, items) {
  const loose = { kind: 'loose', key: 'loose', rows: i ? items : pinnedFirst(items) }
  return i ? [loose] : [...folderSections.value, loose]
}
const findRow = rowKey => [...visibleRows.value, ...visibleButlers.value, ...folderSections.value.flatMap(section => section.rows)].find(item => key(item) === rowKey)

// Renaming a folder in place (from its menu): Enter or leaving keeps the name, Escape leaves it.
const renamingProject = ref(null)
let projectRenameInput = null
const setProjectRenameInput = el => { projectRenameInput = el }
async function startProjectRename(path) {
  const project = props.projects?.find(item => item.path === path)
  if (!project || !editable.value) return
  renamingProject.value = { path, value: project.name, original: project.name }
  await nextTick()
  projectRenameInput?.focus({ preventScroll: true }); projectRenameInput?.select()
}
function focusFolder(path) {
  void nextTick(() => viewport.value?.querySelector(`.quick-project-head[data-project="${CSS.escape(path)}"]`)?.focus({ preventScroll: true }))
}
function finishProjectRename(save) {
  const edit = renamingProject.value
  if (!edit) return
  renamingProject.value = null
  focusFolder(edit.path)
  const name = edit.value.trim()
  if (save && name && name !== edit.original) emit('rename-project', edit.path, name)
}
function projectRenameKeydown(event) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter') { event.preventDefault(); finishProjectRename(true) }
  else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finishProjectRename(false) }
}
function group(item) {
  calendarDay.value // Midnight invalidates grouping even without incoming activity.
  return sessionDateGroup(item)
}

/**
 * A session without a title is shown by stage, never as a placeholder name:
 * its time (a new session waiting for input, like any other untitled row) -> draft (the unsent text) ->
 * naming (the first request while the title is generated) -> titled.
 */
function titleState(item) {
  const current = key(item) === currentKey.value ? props.current : null
  if (item.title || current?.title) return { kind: 'title', text: current?.title || item.title }
  // Nothing sent yet: a plain row named 新会话 (新管家 for a butler).
  if (current?.blank) return { kind: 'title', text: current.mode === 'butler' ? '新管家' : '新会话' }
  if (current?.firstRequest) return { kind: 'naming', text: current.firstRequest }
  return { kind: 'time', text: formatSessionTime(current?.createdAt || current?.updatedAt || item.updatedAt || item.createdAt || Date.now()) }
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

// One selection indicator for the whole list: it moves between rows instead of being redrawn per row, so an
// interrupted move turns smoothly. Opening a session selects its row at once; the opening loader over the
// transcript tells how it goes.
const selections = ref(labels.map(() => ({ visible: false, top: 0, height: 0, instant: true })))
const selectedKey = computed(() => props.pendingKey || currentKey.value)
function placeSelection(i) {
  const selected = selectedKey.value
  const el = i ? butlerViewport.value : viewport.value
  const row = selected && el?.querySelector(`.quick-session[data-key="${CSS.escape(selected)}"]`)
  if (!row) { selections.value[i] = { ...selections.value[i], visible: false, instant: true }; return }
  // A row still opening (ambience.css) is measured once it has its height (animationend places it again).
  if (row.classList.contains('is-arriving') && row.getAnimations?.().some(a => a.playState === 'running')) { selections.value[i] = { ...selections.value[i], visible: false, instant: true }; return }
  const next = { visible: true, top: row.offsetTop, height: row.offsetHeight, instant: !selections.value[i].visible }
  const now = selections.value[i]
  if (now.visible === next.visible && now.top === next.top && now.height === next.height) return
  selections.value[i] = next
}
watch([selectedKey, listRows, calendarDay], () => placeSelection(0), { flush: 'post' })
watch([selectedKey, visibleButlers, calendarDay], () => placeSelection(1), { flush: 'post' })

// The butler page loads when it is first shown: until then nothing on it needs a request.
let butlersStarted = false
function startButlers() { if (!butlersStarted) { butlersStarted = true; butlers.reset() } }
watch(active, i => { if (i === 1) startButlers() })
watch(currentButler, butler => { if (butler) startButlers() }, { immediate: true })
const startedLists = () => butlersStarted ? lists : [sessions]
function refresh() {
  for (const list of startedLists()) void list.refresh()
  if (projectsShown.value && !document.hidden) { folders.refresh(); emit('projects-stale') }
}
/** A session is gone (deleted here): drop its row now; the next refresh confirms or restores it. */
function forget(sessionId) {
  for (const list of lists) list.forget(sessionId)
  folders.forget(sessionId)
  if (heldRows.value) heldRows.value = heldRows.value.map(rows => rows.filter(item => item.sessionId !== sessionId))
}
defineExpose({
  mode: computed(() => active.value ? 'butler' : 'normal'),
  refresh: () => { for (const list of startedLists()) void list.refresh({ force: true }); folders.refresh() },
  forget, startProjectRename, expandProject: path => folders.expand(path),
})
watch(query, () => sessions.search())
watch(butlerQuery, () => { if (butlersStarted) butlers.search() })
// Another view of the data changed (new session, deletion, replacement): update in place, keep the scroll.
// A different owner list (administrator) is a different list and starts over.
watch(() => props.revision, () => { for (const list of startedLists()) list.changed(); folders.refresh() })
watch(() => props.admin, () => { for (const list of startedLists()) list.reset() })
watch(() => props.flagFilter, () => { for (const list of startedLists()) list.reset(); folders.reset() })
// Folders follow the search once typing pauses, like the list.
let folderSearchTimer
watch(query, () => { clearTimeout(folderSearchTimer); folderSearchTimer = setTimeout(() => folders.reset(), 250) })
watch(folderSections, () => placeSelection(0), { flush: 'post' })
watch(() => ({ ...props.pins }), () => placeSelection(0), { flush: 'post' })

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
  if (props.admin || !props.splittable || event.pointerType === 'touch' || event.target.closest('.quick-acts')) return false
  const rowKey = event.target.closest('.quick-session')?.dataset.key
  const item = rowKey && findRow(rowKey)
  if (!item) return false
  emit('press', event, item)
  return true
}
// Dragging a session into a project folder, or out of its project into the ungrouped area, with a mouse or pen
// (touch long-presses for the context menu instead). A press moving past 6px starts it, unless it goes sideways:
// that stays the page swipe or the drag out to open beside. Escape or any other place cancels.
const projectDrag = ref(null)
let dragPress = null, dropped = false
function rowPointerDown(event, item, fromProject) {
  dropped = false
  stopDrag()
  if (!projectsShown.value || !editable.value || event.pointerType === 'touch' || event.button !== 0 || !event.isPrimary || event.target.closest('.quick-acts')) return
  dragPress = { id: event.pointerId, x: event.clientX, y: event.clientY, item, from: fromProject || null }
  window.addEventListener('pointermove', dragMove, true)
  window.addEventListener('pointerup', dragEnd, true)
  window.addEventListener('pointercancel', stopDrag, true)
  window.addEventListener('keydown', dragKeydown, true)
  window.addEventListener('blur', stopDrag)
}
function dragMove(event) {
  if (event.pointerId !== dragPress?.id) return
  const dx = event.clientX - dragPress.x, dy = event.clientY - dragPress.y
  if (!projectDrag.value) {
    if (Math.abs(dx) > 8 && Math.abs(dx) > 1.2 * Math.abs(dy)) { stopDrag(); return }
    if (Math.hypot(dx, dy) <= 6 || Math.abs(dy) < Math.abs(dx)) return
    cancelGesture()
    const { item, from } = dragPress
    projectDrag.value = { session: { ...item, project: from }, from, key: key(item), title: titleState(item).text, x: 0, y: 0, target: '' }
    document.documentElement.classList.add('neo-session-dragging')
  }
  const drag = projectDrag.value
  drag.x = event.clientX; drag.y = event.clientY
  drag.target = projectDropTarget(document.elementFromPoint(event.clientX, event.clientY), drag.from)
}
function dragEnd(event) {
  if (event.pointerId !== dragPress?.id) return
  const drag = projectDrag.value
  stopDrag()
  if (!drag) return
  dropped = true
  if (drag.target) emit('move', drag.session, drag.target === PROJECT_NONE ? null : drag.target)
}
function dragKeydown(event) {
  if (event.key !== 'Escape' || !projectDrag.value) return
  event.preventDefault(); event.stopPropagation()
  dropped = true
  stopDrag()
}
function stopDrag() {
  window.removeEventListener('pointermove', dragMove, true)
  window.removeEventListener('pointerup', dragEnd, true)
  window.removeEventListener('pointercancel', stopDrag, true)
  window.removeEventListener('keydown', dragKeydown, true)
  window.removeEventListener('blur', stopDrag)
  dragPress = null
  projectDrag.value = null
  document.documentElement.classList.remove('neo-session-dragging')
}
// The click that ends a drag does not open the session.
function rowClick(item, event) {
  if (dropped && event.detail) { dropped = false; return }
  dropped = false
  emit('open', item, event)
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
  // Each page has its own scroll root, so each needs its own observer for its end.
  observer = lists.map((list, i) => {
    const watcher = new IntersectionObserver(() => { if (startedLists().includes(list)) list.checkEnd() }, { root: i ? butlerViewport.value : viewport.value, rootMargin: '0px 0px 36px 0px' })
    watcher.observe(sentinels[i])
    return watcher
  })
  resizeObserver = new ResizeObserver(() => { for (const list of startedLists()) list.checkEnd(); placeSelection(0); placeSelection(1) })
  resizeObserver.observe(viewport.value); resizeObserver.observe(butlerViewport.value)
  void sessions.more()
})
onBeforeUnmount(() => { for (const timer of arrivalTimers) clearTimeout(timer); stopDrag(); clearTimeout(folderSearchTimer); clearInterval(calendarTimer); clearInterval(refreshTimer); clearTimeout(revealTimer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); document.removeEventListener('click', closeSearch); document.removeEventListener('pointerdown', filterOutside, true); window.removeEventListener('resize', closeFilterQuietly); window.removeEventListener('blur', closeFilterQuietly); for (const list of lists) list.dispose(); for (const watcher of observer || []) watcher.disconnect(); resizeObserver?.disconnect() })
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
        <button v-if="!admin" ref="filterButton" class="quick-action quick-filter-toggle" :class="{ 'is-active': flagFilter }" type="button" aria-label="按旗帜筛选" :data-tooltip="flagFilter ? `筛选：${flagFilterLabel(flagFilter)}` : '按旗帜筛选'" aria-haspopup="menu" :aria-expanded="filterOpen" :data-filter="flagFilter || undefined" :style="{ '--filter-tint': filterTint }" @click="toggleFilter"><ChromeIcon name="flag" /></button>
        <template v-if="!admin">
          <span class="quick-action-sep" aria-hidden="true"></span>
          <QuickNewButton :label="`新建${labels[active]}`" :items="newItems" @activate="emit(active ? 'new-butler' : 'new')" @choose="chooseNew" />
        </template>
      </div>
    </div>
    <Transition name="quick-search-reveal" @after-leave="clearSearch"><div v-if="searchOpen" ref="searchArea" class="quick-search"><input ref="searchInput" v-model="searchQuery" type="search" :placeholder="`搜索${labels[active]}`" :aria-label="`搜索最近${labels[active]}标题`" autocomplete="off" @keydown.esc="searchOpen = false; searchToggle?.focus()" /></div></Transition>
    <div ref="pager" class="quick-pager" @pointerdown="pointerDown" @wheel="onWheel" @click.capture="clickCapture" @touchstart.passive="touchStart">
      <div class="quick-track">
        <div v-for="(items, i) in pages" :key="i" :ref="el => setViewport(i, el)" :id="`${id}-page-${i}`" class="quick-page" :class="i ? 'butler-scroll' : 'quick-scroll'" role="tabpanel" :aria-labelledby="`${id}-tab-${i}`" :inert="active !== i" tabindex="0" :aria-busy="lists[i].loading" @scroll.passive="startedLists().includes(lists[i]) && lists[i].checkEnd()">
          <!-- 项目 shows once there is a project; adding one is in the + menu. -->
          <div v-if="!i && projectsShown && projects.length" class="quick-projects-label" :class="{ 'is-arriving': projectsLabelArriving }"><span>项目</span></div>
          <div
            v-for="section in sectionsOf(i, items)" :key="section.key"
            :class="section.kind === 'project'
              ? ['quick-project', { 'is-open': section.open, 'has-current': section.current, 'is-drop-target': projectDrag?.target === section.project.path, 'is-arriving': arrivingProject === section.project.path }]
              : ['quick-loose', { 'is-drop-target': !i && projectDrag?.target === PROJECT_NONE }]"
            :data-drop-project="section.kind === 'project' && editable ? section.project.path : undefined"
            :data-drop-loose="!i && section.kind === 'loose' && projectsShown && editable ? '' : undefined"
          >
            <template v-if="section.kind === 'project'">
              <div v-if="renamingProject?.path === section.project.path" class="quick-project-head is-renaming">
                <ChromeIcon name="chevron" class="quick-project-chevron" /><ChromeIcon name="folder" class="quick-project-folder" />
                <input :ref="setProjectRenameInput" v-model="renamingProject.value" class="quick-project-rename" type="text" spellcheck="false" autocomplete="off" aria-label="项目名称" @keydown="projectRenameKeydown" @blur="finishProjectRename(true)" />
              </div>
              <button
                v-else type="button" class="quick-project-head" :data-project="section.project.path" :aria-expanded="section.open" :data-tooltip="section.project.path"
                @click="folders.toggle(section.project.path)" @contextmenu.prevent.stop="emit('project-context', $event, section.project)" @keydown.shift.f10.prevent.stop="emit('project-context', $event, section.project)"
              >
                <ChromeIcon name="chevron" class="quick-project-chevron" /><ChromeIcon name="folder" class="quick-project-folder" /><span class="quick-project-name">{{ section.project.name }}</span>
                <span v-if="editable" role="button" tabindex="-1" class="quick-act quick-project-add" :aria-label="`在 ${section.project.name} 中新建会话`" :data-tooltip="`在 ${section.project.name} 中新建会话`" @click.stop="emit('new-in-project', section.project.path)"><ChromeIcon name="plus" /></span>
              </button>
            </template>
            <div v-else-if="!i && projectDrag?.from" class="quick-drop-out">移出项目</div>
            <template v-if="section.kind === 'loose' || section.open">
          <template v-for="(item, index) in section.rows" :key="key(item)">
            <div v-if="section.kind === 'loose' && (index === 0 || rowGroup(i, item) !== rowGroup(i, section.rows[index - 1]))" class="quick-group">{{ rowGroup(i, item) }}</div>
            <button v-if="!i && item.pendingDraft" type="button" class="quick-session" data-state="pending-draft" :data-key="key(item)" :aria-label="`新会话草稿：${pendingDraftText(item.pendingDraft)}`" :data-tooltip="pendingDraftText(item.pendingDraft)" @click="emit('new')">
              <span class="quick-draft-mark" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M4 16h3.2l8.3-8.3a2 2 0 0 0-2.9-2.9L4.3 13.1z"/><path d="m11.5 5.9 2.6 2.6"/></svg></span>
              <span class="quick-title" data-state="pending"><span>{{ pendingDraftText(item.pendingDraft) }}</span></span>
            </button>
            <button v-else type="button" class="quick-session" :class="{ 'is-dragging': !i && projectDrag?.key === key(item), 'is-arriving': key(item) === arrivingKey }" :data-key="key(item)" @animationend.self="placeSelection(i)" :aria-current="key(item) === currentKey ? 'true' : undefined" :aria-busy="pendingKey === key(item)" :data-tooltip="`${titleState(item).text || `新${labels[i]}`}${admin ? ' / ' + item.ownerUsername : ''}`" @pointerdown="!i && rowPointerDown($event, item, section.kind === 'project' ? section.project.path : null)" @click="rowClick(item, $event)" @contextmenu.prevent.stop="emit('context', $event, item)" @keydown.shift.f10.prevent.stop="emit('context', $event, item)">
              <span v-if="flagOf(item)" class="quick-flag" :style="{ '--flag': flagColor(flagOf(item)) }" :aria-label="`标记：${flagName(flagOf(item))}`" role="img"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 17V3.5"/><path d="M5.5 4h9l-2.2 3.5 2.2 3.5h-9z"/></svg></span>
              <span class="quick-title" :data-state="titleState(item).kind"><span :class="{ 'quick-title-reveal': revealKey === key(item) }">{{ titleState(item).text }}</span></span>
              <span v-if="admin" class="quick-owner">{{ item.ownerUsername }}</span>
              <span v-if="section.kind === 'project' && isPinned(item)" class="quick-pin" role="img" aria-label="已置顶"><ChromeIcon name="pin" /></span>
              <span v-if="panelNumbers[item.sessionId]" class="quick-panel-number" :aria-label="`显示在面板 ${panelNumbers[item.sessionId]}`">{{ panelNumbers[item.sessionId] }}</span>
              <span v-if="runningIds.includes(item.sessionId)" class="quick-running" role="img" aria-label="运行中" data-tooltip="运行中"><i/><i/></span>
              <span v-if="actions && !admin" class="quick-acts">
                <span role="button" tabindex="-1" class="quick-act" aria-label="标记" data-tooltip="标记" @click.stop="emit('flag', $event, item)"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 17V3.5M5.5 4h9l-2.2 3.5 2.2 3.5h-9"/></svg></span>
                <span v-if="splittable && !panelNumbers[item.sessionId] && key(item) !== currentKey" role="button" tabindex="-1" class="quick-act" aria-label="分屏打开" data-tooltip="分屏打开" @click.stop="emit('split', item)"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4" width="14" height="12" rx="2"/><path d="M9 4v12M13 8.3v3.4M11.3 10h3.4"/></svg></span>
              </span>
            </button>
          </template>
              <div v-if="section.empty" class="quick-project-note">还没有会话</div>
              <button v-if="section.more" type="button" class="quick-project-more" @click="folders.showAll(section.project.path)">更多 {{ section.more }} 个</button>
            </template>
          </div>
          <!-- An empty list is simply empty; only a search or flag filter with no match says so (and offers 显示全部). -->
          <div v-if="!items.length && ((i ? butlerQuery : query).trim() || flagFilter) && !(i === 0 && folderSections.length) && !lists[i].loading && !lists[i].error" class="quick-empty">
            <span>没有匹配的{{ labels[i] }}</span>
            <button v-if="active === i && flagFilter && !(i ? butlerQuery : query).trim()" type="button" class="quick-empty-action" @click="emit('filter', '')">显示全部</button>
          </div>
          <div :ref="el => sentinels[i] = el" class="quick-load" role="status" aria-live="polite">
            <LoadingRing v-if="lists[i].loading" :aria-label="`正在加载${labels[i]}`" />
            <button v-else-if="lists[i].error" class="quick-retry" type="button" @click="lists[i].more()">{{ lists[i].error }}</button>
            <span v-else-if="lists[i].finished && items.length > 10">已显示全部</span>
          </div>
          <span v-if="!i || items.length" class="quick-selection" :class="{ 'is-instant': selections[i].instant, 'is-hidden': !selections[i].visible }" :style="{ transform: `translateY(${selections[i].top}px)`, height: `${selections[i].height}px` }" aria-hidden="true"></span>
        </div>
      </div>
    </div>
    <Teleport to="body">
      <div v-if="projectDrag" class="quick-drag-chip" :style="{ transform: `translate(${projectDrag.x + 12}px, ${projectDrag.y + 10}px)` }" aria-hidden="true">{{ projectDrag.title }}</div>
    </Teleport>
    <Teleport to="body">
      <div v-if="filterOpen" ref="filterMenu" class="session-context-menu quick-filter-menu" role="menu" aria-label="按旗帜筛选" :style="{ left: `${filterAt.left}px`, top: `${filterAt.top}px` }" @keydown="filterKeydown" @contextmenu.prevent>
        <template v-for="option in FILTER_OPTIONS" :key="option.id || 'all'">
          <button type="button" role="menuitemradio" class="session-menu-item quick-filter-option" :data-filter="option.id || 'all'" :aria-checked="flagFilter === option.id" :style="{ '--option-tint': optionTint(option.id) }" @click="chooseFilter(option.id)">
            <ChromeIcon name="flag" :class="{ 'is-filled': option.id }" /><span>{{ option.name }}</span><ChromeIcon v-if="flagFilter === option.id" name="check" class="quick-filter-check" />
          </button>
          <hr v-if="option.id === FLAG_FILTER_ANY" class="session-menu-divider" />
        </template>
        <hr class="session-menu-divider" />
        <button type="button" role="menuitem" class="session-menu-item quick-filter-manage" @click="openManager"><ChromeIcon name="list" /><span>{{ labels[active] }}管理</span></button>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.quick-sessions{container:quick-list / inline-size;min-height:0;flex:1;display:flex;flex-direction:column;margin:2px 12px 8px;color:var(--chrome-muted,var(--muted))}
.quick-head{display:flex;align-items:center;justify-content:space-between;padding:0 4px 8px 0;gap:4px;flex-shrink:0;font-size:calc(11px * var(--appearance-ui-scale, 1));letter-spacing:.04em}
.quick-actions{display:flex;align-items:center;gap:0;flex-shrink:0}
/* Search and flag are small tools; the + after a thin rule is the list's one button (outlined, a larger target). */
.quick-sessions .quick-actions > .quick-action{width:24px;height:24px}
.quick-action-sep{width:1px;height:16px;margin:0 5px 0 4px;background:var(--chrome-line,var(--line))}
.quick-sessions .quick-action{display:grid;place-items:center;width:26px;height:28px;min-height:0;padding:0;border:0!important;background:none!important;color:inherit!important;box-shadow:none!important}
.quick-action svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round}
.quick-sessions .quick-action:hover,.quick-sessions .quick-action[aria-current="page"]{color:var(--chrome-accent)!important;background:var(--chrome-accent-soft)!important}
/* Flag filter: on, the button keeps the accent wash and its flag takes the chosen color (accent for any flag). */
.quick-action .chrome-icon{width:14px;height:14px;flex:0 0 14px}
.quick-sessions .quick-action.is-active{color:var(--chrome-accent)!important;background:var(--chrome-accent-soft)!important}
.quick-sessions .quick-action.is-active .chrome-icon{color:var(--filter-tint);fill:currentColor;fill-opacity:.85}
.quick-filter-menu{min-width:148px}
/* Row icons keep the shared 15px menu size (SessionContextMenu.vue); only their tint is local. */
.quick-filter-menu .quick-filter-option .chrome-icon{color:var(--chrome-faint,var(--chrome-muted))}
.quick-filter-menu .quick-filter-option .chrome-icon.is-filled{color:var(--option-tint);fill:currentColor;fill-opacity:.85}
.quick-filter-menu .quick-filter-option>span{flex:1;min-width:0;text-align:left}
.quick-filter-menu .quick-filter-option[aria-checked='true']{color:var(--chrome-accent)}
.quick-filter-menu .quick-filter-option .quick-filter-check{width:13px;height:13px;flex-basis:13px;margin-right:-2px;color:var(--chrome-accent);fill:none}
.quick-filter-menu .quick-filter-manage{color:var(--chrome-muted,var(--chrome-text))}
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
  .quick-sessions .quick-actions > .quick-action{width:20px}
  .quick-action-sep{display:none}
  :root[data-theme] .quick-sessions .quick-tabs .quick-tab{padding:0 6px!important;gap:2px;letter-spacing:0}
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
/* Project folders: the 项目 label reads like the date labels; folders and their sessions use the row vocabulary.
   Every accent follows the user's theme accent. */
.quick-projects-label{display:flex;align-items:center;justify-content:space-between;height:18px;margin:1px 4px 6px 10px;color:var(--chrome-muted,var(--muted));font-size:calc(10px * var(--appearance-ui-scale, 1));line-height:18px;letter-spacing:.06em}
.quick-projects-label>span{opacity:.7}
:root[data-theme] .quick-sessions :is(.quick-project-head,.quick-project-more){display:flex;align-items:center;width:100%;min-height:0;border:0!important;border-radius:var(--appearance-radius,5px)!important;background:transparent!important;box-shadow:none!important;transform:none!important;color:var(--chrome-muted,var(--muted))!important;text-align:left;font-size:calc(12px * var(--appearance-ui-scale, 1));line-height:18px;cursor:pointer}
:root[data-theme] .quick-sessions .quick-project-head{position:relative;z-index:1;gap:6px;height:38px;padding:0 6px 0 9px!important}
:root[data-theme] .quick-sessions :is(.quick-project-head,.quick-project-more):hover{color:var(--chrome-text,var(--text))!important;background:color-mix(in srgb,var(--pink) 5%,transparent)!important}
.quick-project-folder{width:14px;height:14px;flex:0 0 14px}
.quick-project-head:focus-visible,.quick-project-more:focus-visible{outline:1px solid var(--chrome-accent);outline-offset:-1px}
.quick-project-head .quick-project-chevron{width:12px;height:12px;flex:0 0 12px;color:var(--chrome-faint,var(--muted));transition:transform .15s ease}
.quick-project.is-open .quick-project-chevron{transform:rotate(90deg)}
.quick-project.has-current .quick-project-folder{color:var(--chrome-accent)}
.quick-project-name{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.quick-project-head .quick-project-add{display:none;width:22px;height:22px}
.quick-project-add .chrome-icon{width:13px;height:13px;flex-basis:13px}
.quick-project-head:is(:hover,:focus-visible) .quick-project-add{display:grid}
.quick-project-head.is-renaming{cursor:default}
:root[data-theme] .quick-sessions .quick-project-rename{flex:1;min-width:0;height:26px;min-height:0;padding:0 6px!important;border:1px solid var(--chrome-accent)!important;border-radius:var(--appearance-radius,4px)!important;background:var(--chrome-surface,var(--panel))!important;box-shadow:none!important;color:var(--chrome-text,var(--text))!important;font:inherit;outline:none}
.quick-sessions .quick-project .quick-session{padding-left:29px!important}
:root[data-theme] .quick-sessions .quick-project-more{height:30px;padding:0 0 0 29px!important;color:var(--chrome-faint,var(--muted))!important;font-size:calc(11px * var(--appearance-ui-scale, 1))}
.quick-project-note{height:30px;padding-left:29px;color:var(--chrome-faint,var(--muted));font-size:calc(11px * var(--appearance-ui-scale, 1));line-height:30px}
.quick-project,.quick-loose{border-radius:var(--appearance-radius,5px)}
.quick-loose{min-height:40px}
.quick-project+.quick-loose>.quick-group:first-child,.quick-drop-out+.quick-group{margin-top:10px}
/* Dragging: the target takes the accent wash with a thin accent edge; leaving a project shows a dashed zone. */
.quick-project.is-drop-target,.quick-loose.is-drop-target{background:var(--chrome-accent-soft);outline:1px solid color-mix(in srgb,var(--chrome-accent) 45%,transparent);outline-offset:-1px}
.quick-drop-out{display:flex;align-items:center;justify-content:center;height:32px;margin:6px 0 0;border:1px dashed color-mix(in srgb,var(--chrome-accent) 50%,transparent);border-radius:var(--appearance-radius,5px);color:var(--chrome-accent);font-size:calc(11px * var(--appearance-ui-scale, 1))}
.quick-sessions .quick-session.is-dragging{opacity:.4}
.quick-pin{display:grid;place-items:center;flex:0 0 12px;width:12px;height:12px;color:var(--chrome-faint,var(--muted))}
.quick-pin .chrome-icon{width:12px;height:12px;flex-basis:12px}
.quick-session:is(:hover,:focus-visible) .quick-pin{display:none}
:global(.neo-session-dragging),:global(.neo-session-dragging *){cursor:grabbing!important}
.quick-drag-chip{position:fixed;left:0;top:0;z-index:10001;max-width:220px;padding:4px 10px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;border:var(--appearance-border-width,1px) solid var(--chrome-line,var(--line));border-left:2px solid var(--chrome-accent);border-radius:var(--appearance-radius,5px);background:var(--chrome-surface,var(--panel));box-shadow:0 4px 14px #0002;color:var(--chrome-text,var(--text));font:12px/18px var(--chrome-sans,sans-serif);pointer-events:none}

/* Untitled stages: every color derives from the accent and text roles. */
.quick-title[data-state='blank']>span{width:1px;height:13px;margin-top:2px;background:var(--chrome-accent);animation:quick-caret 1.1s steps(1) infinite}
.quick-title[data-state='draft']>span{color:var(--chrome-faint,var(--muted))}
.quick-title[data-state='draft']>span::after{content:'';display:inline-block;width:1px;height:12px;margin-left:2px;vertical-align:-2px;background:var(--chrome-accent);animation:quick-caret 1.1s steps(1) infinite}
.quick-title[data-state='naming']>span{color:transparent;--neo-surface-image:linear-gradient(90deg,var(--chrome-faint,var(--muted)) 0 35%,var(--chrome-accent) 50%,var(--chrome-faint,var(--muted)) 65% 100%);background-size:300% 100%;-webkit-background-clip:text;background-clip:text;animation:quick-shimmer 1.8s linear infinite}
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
.quick-session[aria-busy='true'] .quick-title{color:var(--chrome-muted,var(--muted))}

.quick-sessions .quick-loading{width:12px!important;height:12px!important;flex:0 0 12px;color:var(--pink)!important}.quick-running{display:flex;align-items:center;justify-content:center;gap:3px;width:12px;height:12px;flex:0 0 12px}.quick-running i{width:1px;height:6px;background:var(--chrome-accent);animation:quick-pulse 1.5s ease-in-out infinite}.quick-running i+i{animation-delay:.4s}
.quick-load{min-height:34px;display:flex;align-items:center;justify-content:center;font-size:calc(10px * var(--appearance-ui-scale, 1));color:var(--chrome-muted,var(--muted))}.quick-load .loading-ring{width:15px;height:15px}.quick-sessions .quick-retry{border:0!important;background:none!important;font-size:calc(11px * var(--appearance-ui-scale, 1));color:var(--pink)!important;padding:6px!important}.quick-empty{display:flex;align-items:baseline;gap:10px;padding:18px 10px;font-size:calc(12px * var(--appearance-ui-scale, 1))}.quick-sessions .quick-empty-action{min-height:0;padding:0!important;border:0!important;background:none!important;box-shadow:none!important;color:var(--chrome-accent)!important;font:inherit;cursor:pointer}.quick-sessions .quick-empty-action:hover{text-decoration:underline;text-underline-offset:3px}
@keyframes quick-pulse{50%{opacity:.25;transform:scaleY(.5)}}
@media(prefers-reduced-motion:reduce){.quick-running i,.quick-title>span,.quick-title>span::after{animation:none!important}.quick-session,.quick-selection{transition:none}.quick-title[data-state='naming']>span{color:var(--chrome-faint,var(--muted));--neo-surface-image:none}}
</style>
