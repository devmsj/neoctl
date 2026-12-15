<script setup>
import "./appearance.css"
import "./split.css"
import AppearanceSettings from "./components/AppearanceSettings.vue"
import { createAppearanceController } from "./appearance-controller.mjs"
import { authState, authStorageSuffix, isIsolationAdmin } from './auth-state.mjs'
import { appFetch, appRequest, appUrl } from './app-url.mjs'
import { isDesktop, openExternalLink, openResource } from './local-resources.mjs'
import { connectDesktopFileDrops } from './desktop-file-drop.mjs'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import ChromeIcon from './components/ChromeIcon.vue'
import NeoDatePicker from './components/NeoDatePicker.vue'
import LoadingRing from './components/LoadingRing.vue'
import SessionQuickList from './components/SessionQuickList.vue'
import ControlVisibility from './components/ControlVisibility.vue'
import { useControlVisibility } from './control-visibility.mjs'
import SidebarActions from './components/SidebarActions.vue'
import SessionContextMenu from './components/SessionContextMenu.vue'
import ActionMenu from './components/ActionMenu.vue'
import NewProjectDialog from './components/NewProjectDialog.vue'
import SessionTitleEditor from './components/SessionTitleEditor.vue'
import TextContextMenu from './components/TextContextMenu.vue'
import SettingsSaveButton from './components/SettingsSaveButton.vue'
import RightPanel from './components/RightPanel.vue'
import { stableComputed } from './stable-view.mjs'
import ModelSettings from './components/ModelSettings.vue'
import PromptConfigEditor from './components/PromptConfigEditor.vue'
// 撒粉暂时停用，组件源码保留以便恢复。
// import DustStatusText from './components/DustStatusText.vue'

import SplitWorkspace from './SplitWorkspace.vue'
import { SESSION_HOST, createSessionHost, sessionStateView } from './session-host.mjs'
import { SESSION_TRANSPORT, createSessionTransport } from './session-transport.mjs'
import { SESSION_ENVIRONMENT, createSessionEnvironment } from './session-environment.mjs'
import { createSessionState } from './session-state.mjs'
import { ADMIN_OWNER_STORAGE_KEY, actionErrorMessage, formatSessionTime, requestError } from './app-actions.mjs'
import { provide } from 'vue'
import { useSideColumns } from './use-side-columns.mjs'
import { applyTheme, resolveInitialTheme } from './theme.mjs'
import { sessionTitleOf } from './session-title.mjs'
import { createRenameChannel, createSessionTitleSync, editableTitleOf, renameIntent, renamePlaceholder, titleFieldsWith } from './session-rename.mjs'
import { sessionKey } from './session-recency.mjs'
import { isSessionFlag } from './session-flags.mjs'
import { loadFlagFilter, normalizeFlagFilter, saveFlagFilter } from './session-flag-filter.mjs'
import { createSessionFlagSync } from './session-flag-sync.mjs'
import { createProjectApi } from './project-api.mjs'
import { installPointerGlow } from './pointer-glow.mjs'
import { pickDirectory } from './directory-picker.mjs'
import { SESSION_BATCH_RANGES, localDateValue, sessionBatchBefore, sessionBatchConfirmation, sessionBatchNothingMessage, sessionBatchResultMessage } from './session-batch.mjs'

// The chat area holds one session view, or several side by side. The page follows the focused one: its
// state is read through sessionState (a default state until it mounts); its operations are called once mounted.
const workspace = ref(null)
const quickList = ref(null)
const mainView = computed(() => workspace.value?.focusedView || null)
const EMPTY_TASKS = Object.freeze({ count: 0, primary: null, history: [] })
const sessionState = sessionStateView(() => mainView.value?.state, reactive(createSessionState()))
const composerRunning = computed(() => Boolean(mainView.value?.composerRunning))
const quickPendingKey = computed(() => mainView.value?.quickPendingKey || '')
function runtimeUrl(url) { return mainView.value ? mainView.value.runtimeUrl(url) : url }
// A session already shown in a panel is focused there; otherwise it opens in the focused panel.
function resumeSession(session, options) { return workspace.value?.open(session, options) }
/** options.project: create it in that project (see SessionView.newSession). */
// A plain new session while an unstarted one is open in a project: a new one outside it, not that one again.
function newSession(options) {
  if (options?.project) return mainView.value?.newSession({ project: options.project })
  const open = sessionState.session?.sessionId
  return mainView.value?.newSession(open && knownSessionProjects[open] ? { fresh: true } : undefined)
}
function fetchState(options) { return mainView.value?.fetchState(options) }

const adminViewing = computed(isIsolationAdmin)
const canConfigureModel = computed(() => !authState.isolation || adminViewing.value)

const SESSION_PAGE_SIZE = 10
const PANEL_LABELS = {
  chat: '对话工作台',
  sessions: '会话管理',
  users: '用户管理',
  tools: '运行时能力',
  settings: '全局配置',
}
const LOGIN_FIELD_LABELS = {
  'API key': 'API Key',
  'Base URL': 'Base URL',
  Model: '模型',
  'Fallback model': '备用模型',
  Endpoint: 'Endpoint',
  'Reasoning effort': '推理强度',
  'Reasoning summary': '推理摘要',
  'Max output tokens': '最大输出 Token',
  'Timeout ms': '请求超时（ms）',
  'Stream idle timeout ms': '流式空闲超时（ms）',
  'Max retries': '最大重试次数',
}
const LOGIN_PROVIDER_LABELS = {
  openai: 'OpenAI',
}
const CPA_PASSWORD_MASK = '••••••••••••••••••'
if (isIsolationAdmin()) authState.adminOwnerUsername = sessionStorage.getItem(ADMIN_OWNER_STORAGE_KEY) || ''
const CLIENT_REVISION_STORAGE_KEY = 'neoctl-web.clientRevision'
const CLIENT_RELOAD_STORAGE_KEY = 'neoctl-web.clientReloadRequest'
const CLIENT_RELOAD_QUERY_KEY = '__neo_reload'
const state = reactive({
  coreVersion: '',
  coreEasterEgg: false,
  settingsPage: '',
  globalPlugins: { items: [], locked: false, restartRequired: false, installationSupported: false, loading: false },
  globalTools: { items: [], loading: false },
  sessionsLoading: false,
  sessions: [],
  adminUsers: [],
  adminUsersLoading: false,
  adminUserBusy: false,
  adminUserError: '',
  login: undefined,
  loginLoading: false,
  loginSaving: false,
  cpaSaving: false,
  cpaConfig: { url: '', password: '', hasPassword: false, loaded: false },
  cpaQuotas: [],
  cpaQuotaIndex: 0,
  memory: { current: null, history: [], sampleMs: 60_000, retentionMs: 86_400_000 },
  activePanel: 'chat',
  confirmDialog: {
    open: false,
    title: '',
    message: '',
    confirmLabel: '确认',
    cancelLabel: '取消',
    tone: 'warning',
    input: null,
    value: '',
  },
  toast: '',
})

const sessionSearch = ref('')
const sessionPage = ref(1)
const quickListRevision = ref(0)
// The sidebar renders independently of the transcript: every state sync replaces
// sessionState.session, so hand the list only the fields it shows and keep the same
// object while they are unchanged (no sidebar re-render per streaming sync).
/** sessionId -> project path (null for none) learned here (created in a project, moved): rows may not say yet. */
const knownSessionProjects = reactive({})
const QUICK_SESSION_FIELDS = ['sessionId', 'mode', 'title', 'updatedAt', 'createdAt', 'ownerUsername', 'blank', 'draft', 'firstRequest', 'project']
const quickCurrentSession = computed((previous) => {
  if (!sessionState.session?.sessionId) return null
  const title = realSessionTitle.value
  // Untitled stages for the list: the first request while a title is generated, else blank with its draft.
  const firstRequest = title ? '' : String(mainView.value?.firstUserText || '').slice(0, 120)
  const blank = !title && !firstRequest
  const next = {
    sessionId: sessionState.session.sessionId, mode: sessionState.session.mode === 'butler' ? 'butler' : undefined, title,
    updatedAt: sessionState.session.updatedAt, createdAt: sessionState.session.createdAt,
    ownerUsername: adminViewing.value ? authState.adminOwnerUsername : sessionState.session.ownerUsername,
    blank, draft: blank ? String(mainView.value?.draftText || '').replace(/\s+/g, ' ').trim().slice(0, 120) : '', firstRequest,
    // Its project when known here (created in one, moved); the list finds it in its rows otherwise.
    project: knownSessionProjects[sessionState.session.sessionId],
  }
  return previous && QUICK_SESSION_FIELDS.every(field => previous[field] === next[field]) ? previous : next
})
// The quick list can show only flagged sessions; the choice is kept per user (flags are the user's own).
const quickFlagFilter = ref(loadFlagFilter())
const activeQuickFlagFilter = computed(() => adminViewing.value ? '' : quickFlagFilter.value)
function setQuickFlagFilter(filter) {
  quickFlagFilter.value = normalizeFlagFilter(filter)
  saveFlagFilter(quickFlagFilter.value)
}
async function loadQuickPage({ page, pageSize, q, flag, mode, project, signal }) {
  const url = new URL(adminViewing.value ? '/api/admin/sessions' : runtimeUrl('/api/sessions'), location.href)
  url.searchParams.set('page', String(page)); url.searchParams.set('pageSize', String(pageSize))
  if (mode) url.searchParams.set('mode', mode)
  if (q) url.searchParams.set('q', q)
  if (flag && !adminViewing.value) url.searchParams.set('flag', flag)
  // A project's path, or PROJECT_SCOPE_NONE ('__none__') for sessions in no project.
  if (project && !adminViewing.value) url.searchParams.set('project', project)
  const requestedAt = Date.now()
  const response = await appFetch(url.pathname + url.search, { signal })
  const body = await response.json()
  if (!response.ok || body.error) throw requestError(body, response.status)
  if (!adminViewing.value) for (const item of body.sessions || []) flagSync.receive(item.sessionId, isSessionFlag(item.flag) ? item.flag : null)
  return receiveSessionTitles(body, requestedAt)
}
function openQuickSession(session) {
  if (workspace.value?.consumeClick()) return
  closeDrawer()
  return resumeSession(session, { quick: true })
}
function newSessionFromList() {
  closeDrawer()
  return newSession()
}
// A butler is created beside the open session (the server never moves this tab), then opened like any list row.
let butlerCreating = false
async function newButlerFromList() {
  if (adminViewing.value || butlerCreating) return
  closeDrawer()
  butlerCreating = true
  try {
    const created = await postJson('/api/sessions/new', { mode: 'butler' })
    if (!created?.sessionId) throw new Error('新建管家失败')
    quickListRevision.value++
    await resumeSession({ sessionId: created.sessionId, mode: 'butler' }, { quick: true })
  } catch (error) {
    notifyActionError(error, '新建管家失败')
  } finally { butlerCreating = false }
}

// Projects: a project is a directory; a session belongs to the one equal to its primary working directory. Every
// request goes through the runtime-scoped helpers; administrators viewing another owner only read.
const projectApi = createProjectApi({
  get: async path => {
    const response = await appFetch(runtimeUrl(path), { cache: 'no-store' })
    const body = await response.json().catch(() => ({}))
    if (!response.ok || body?.error || body?.ok === false) throw requestError(body, response.status)
    return body
  },
  post: (path, body) => postJson(path, body),
})
const projectState = reactive({ projects: [], ungroupedCount: 0, loaded: false })
let projectsRequest = 0
async function loadProjects() {
  if (adminViewing.value) return false
  const request = ++projectsRequest
  try {
    const result = await projectApi.list()
    if (request !== projectsRequest) return false
    // A runtime without projects keeps the plain list.
    Object.assign(projectState, result || { projects: [], ungroupedCount: 0 }, { loaded: !!result })
    return true
  } catch { return false /* Keep the folders shown until the next refresh. */ }
}
watch(adminViewing, viewing => { if (viewing) Object.assign(projectState, { projects: [], ungroupedCount: 0, loaded: false }); else void loadProjects() }, { immediate: true })
watch(quickListRevision, () => { void loadProjects() })
/** The folders the list shows; null keeps it ungrouped (administrator viewing, a runtime without projects). */
const quickProjects = computed(() => !adminViewing.value && projectState.loaded ? projectState.projects : null)
const projectByPath = path => projectState.projects.find(project => project.path === path) || null
const projectError = error => notify(error?.message || String(error || '操作失败'))
/** The project folder: the desktop's own dialog; on the web the focused view's folder picker. */
async function pickProjectDirectory(options = {}) {
  try {
    return await pickDirectory({ ...options, fallback: picked => mainView.value?.pickDirectoryInApp?.(picked) ?? null })
  } catch (error) { projectError(error); return null }
}
async function createProject({ path, name }) {
  if (adminViewing.value) return null
  try {
    const project = await projectApi.create({ path, name })
    await loadProjects()
    if (project) quickList.value?.expandProject(project.path)
    return project
  } catch (error) { projectError(error); return null }
}
// 添加项目: from the 项目 label, the empty row, or a session's 移到项目 › 添加项目… (which then moves it there).
const newProjectRequest = ref(null)
function openNewProject(anchor, session = null) {
  if (adminViewing.value) return
  newProjectRequest.value = { anchor: anchor || null, session, key: Date.now() }
}
async function projectCreated(project) {
  const session = newProjectRequest.value?.session
  if (session && project?.path) await moveSessionToProject(session, project.path)
}
// A folder's own menu.
const projectMenu = ref(null)
const PROJECT_MENU_ITEMS = [
  { key: 'new', label: '在项目中新建会话', icon: 'plus' },
  { key: 'rename', label: '重命名', icon: 'edit' },
  { key: 'remove', label: '移除项目', icon: 'close' },
]
function openProjectMenu(event, project) {
  if (adminViewing.value) return
  const bounds = event.currentTarget?.getBoundingClientRect()
  const keyboard = event.type === 'keydown' || (!event.clientX && !event.clientY)
  projectMenu.value = { project, origin: event.currentTarget, x: keyboard ? (bounds?.left || 8) + 16 : event.clientX, y: keyboard ? bounds?.bottom || 8 : event.clientY }
}
function chooseProjectAction(action, target) {
  const path = target.project.path
  if (action === 'new') void newSessionInProject(path)
  else if (action === 'rename') void quickList.value?.startProjectRename(path)
  else if (action === 'remove') void removeProject(path)
}
async function renameProject(path, name) {
  if (adminViewing.value) return false
  const project = projectByPath(path), before = project?.name
  if (project) project.name = name
  try {
    const renamed = await projectApi.rename(path, name)
    if (project && renamed) project.name = renamed.name
    return true
  } catch (error) {
    if (project && project.name === name) project.name = before
    projectError(error)
    return false
  } finally { void loadProjects() }
}
/** Ungroups only, at once: the folder goes and its sessions join the ungrouped list (their folder stays). */
async function removeProject(path) {
  if (adminViewing.value) return false
  const name = projectByPath(path)?.name || path
  try {
    await projectApi.remove(path)
    projectState.projects = projectState.projects.filter(project => project.path !== path)
    for (const [sessionId, project] of Object.entries(knownSessionProjects)) if (project === path) knownSessionProjects[sessionId] = null
    notify(`已移除项目 ${name}`)
    quickListRevision.value++
    return true
  } catch (error) { projectError(error); return false }
}
// Pinned sessions (置顶): shown at once here, written to the server, which orders them first in every list.
const sessionPins = reactive({})
const currentPin = session => sessionPins[session.sessionId] !== undefined ? sessionPins[session.sessionId] : session.pinned === true
async function setSessionPinned(session, pinned) {
  if (adminViewing.value || !session?.sessionId) return
  const before = sessionPins[session.sessionId]
  sessionPins[session.sessionId] = pinned
  try {
    await postJson('/api/sessions/pin', { sessionId: session.sessionId, pinned })
    quickListRevision.value++
  } catch (error) {
    if (sessionPins[session.sessionId] === pinned) { if (before === undefined) delete sessionPins[session.sessionId]; else sessionPins[session.sessionId] = before }
    projectError(error)
  }
}
/** path: into that project, or null out of the session's project. From 移到项目, 移出项目 and dropping a row. */
async function moveSessionToProject(session, path) {
  if (adminViewing.value || !session?.sessionId) return false
  try {
    const moved = await projectApi.move(session.sessionId, path || null)
    knownSessionProjects[moved.sessionId] = moved.project || null
    notify(path ? `已移到 ${projectByPath(path)?.name || path}` : '已移出项目')
    if (path) quickList.value?.expandProject(path)
    return true
  } catch (error) { projectError(error); return false }
  finally { quickListRevision.value++ }
}
/** + inside a project: the new session's folder is the project's. */
async function newSessionInProject(project) {
  closeDrawer()
  const created = await newSession({ project })
  const sessionId = sessionState.session?.sessionId
  if (created && sessionId) knownSessionProjects[sessionId] = project
  void loadProjects()
  return created
}

// Phones: the session list is a drawer. It slides in from the left and pushes the chat aside, leaving its edge
// to tap; it follows the finger from the screen's left edge, and a swipe back closes it.
const mobileViewport = ref(false)
const drawerOpen = ref(false)
const shellElement = ref(null)
const drawerButton = ref(null)
let mobileQuery, drawerSwipe = null
const drawerAvailable = computed(() => mobileViewport.value && controls.sessions)
// Motion only once the layout has settled, so crossing the breakpoint (resize, rotation) never slides anything.
const drawerMotion = ref(false)
function updateMobileViewport() {
  mobileViewport.value = Boolean(mobileQuery?.matches)
  drawerMotion.value = false
  requestAnimationFrame(() => requestAnimationFrame(() => { drawerMotion.value = mobileViewport.value }))
}
async function toggleDrawer() {
  closeMobileMenu()
  // The list belongs to the chat: a page open over it closes first.
  if (state.activePanel !== 'chat') { await returnToChat(); if (state.activePanel !== 'chat') return }
  drawerOpen.value = !drawerOpen.value
}
function closeDrawer({ restoreFocus = false } = {}) {
  if (!drawerOpen.value) return
  drawerOpen.value = false
  if (restoreFocus) void nextTick(() => drawerButton.value?.focus({ preventScroll: true }))
}
const drawerWidth = () => Math.min(innerWidth * 0.86, 340)
function drawerTouchStart(event) {
  drawerSwipe = null
  if (!drawerAvailable.value || event.touches.length !== 1 || state.activePanel !== 'chat' && !drawerOpen.value) return
  const touch = event.touches[0]
  if (!drawerOpen.value && touch.clientX > 28) return
  drawerSwipe = { x: touch.clientX, y: touch.clientY, from: drawerOpen.value ? 1 : 0, active: false, progress: drawerOpen.value ? 1 : 0, at: performance.now() }
}
function drawerTouchMove(event) {
  if (!drawerSwipe) return
  const touch = event.touches[0], dx = touch.clientX - drawerSwipe.x, dy = touch.clientY - drawerSwipe.y
  if (!drawerSwipe.active) {
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return
    if (Math.abs(dy) > Math.abs(dx)) { drawerSwipe = null; return }
    drawerSwipe.active = true
    shellElement.value?.classList.add('drawer-dragging')
  }
  drawerSwipe.progress = Math.max(0, Math.min(1, drawerSwipe.from + dx / drawerWidth()))
  shellElement.value?.style.setProperty('--drawer-p', String(drawerSwipe.progress))
}
// A cancelled gesture (system back swipe, incoming call) leaves the drawer where it was.
function drawerTouchEnd(event) {
  const swipe = drawerSwipe
  drawerSwipe = null
  if (!swipe?.active) return
  shellElement.value?.classList.remove('drawer-dragging')
  shellElement.value?.style.removeProperty('--drawer-p')
  if (event.type === 'touchcancel') return
  const quick = performance.now() - swipe.at < 260
  drawerOpen.value = quick ? swipe.progress > swipe.from : swipe.progress > 0.5
}
watch(() => state.activePanel, () => closeDrawer())

// Session flags: known from list pages; changes show at once and are written in order (session-flag-sync.mjs).
const sessionFlags = reactive({})
const flagSync = createSessionFlagSync({
  flags: sessionFlags,
  // Under a filter, a session flagged elsewhere (a split panel) may now belong to the list: refresh it.
  write: async (sessionId, flag) => {
    const result = await postJson('/api/sessions/flag', { sessionId, flag })
    if (activeQuickFlagFilter.value) quickListRevision.value++
    return result
  },
  onError: error => notifyActionError(error, '标记失败'),
})
const currentFlag = session => flagSync.current(session.sessionId, isSessionFlag(session.flag) ? session.flag : null)
function setSessionFlag(session, flag) {
  if (!session?.sessionId || adminViewing.value) return
  void flagSync.set(session.sessionId, flag, isSessionFlag(session.flag) ? session.flag : null)
}
function openFlagMenu(event, session) {
  const bounds = event.currentTarget?.getBoundingClientRect?.() || event.target.getBoundingClientRect()
  sessionContextTarget.value = { session: { ...session, flag: currentFlag(session) }, origin: event.target.closest('button') || event.currentTarget, x: bounds.left - 6, y: bounds.bottom + 4, variant: 'flag' }
}

// Renaming: in place, from the context menu (list rows, session manager cards) or the manager card itself. A rename
// shows at once on this page (session-rename.mjs); the server syncs every view showing the session, other windows
// of this browser refresh their lists.
const sessionTitles = reactive({})
const titleSync = createSessionTitleSync({
  titles: sessionTitles,
  write: (sessionId, title) => postJson('/api/sessions/rename', { sessionId, title }),
  onError: error => notifyActionError(error, '重命名失败'),
})
function receiveSessionTitles(body, requestedAt) {
  if (!Array.isArray(body?.sessions)) return body
  for (const item of body.sessions) titleSync.receive(item.sessionId, requestedAt)
  return { ...body, sessions: body.sessions.map(item => titleSync.apply(item)) }
}
const renameChannel = createRenameChannel(() => {
  void quickList.value?.refresh()
  if (state.activePanel === 'sessions' && !renaming.value) void loadSessionPage(sessionPage.value)
})
/** { key, sessionId, session, value, placeholder, anchor (list rows) | null (manager card), busy } */
const renaming = ref(null)
const isRenaming = session => renaming.value?.key === sessionKey(session) && !renaming.value.anchor
function startRename(session, origin) {
  if (!session?.sessionId || adminViewing.value) return
  // The open session's state is newer than any list row.
  const fresh = titleSync.apply(isCurrentSession(session.sessionId) ? { ...session, ...pickTitles(sessionState.session) } : session)
  const key = sessionKey(session)
  const card = origin?.closest?.('.session-card')
  let anchor = null
  if (!card) {
    const row = origin?.closest?.('.quick-session') || document.querySelector(`.quick-session[data-key="${CSS.escape(key)}"]`)
    anchor = row?.querySelector('.quick-title') || null
    if (!anchor) return
  }
  renaming.value = { key, sessionId: session.sessionId, session: fresh, value: editableTitleOf(fresh), placeholder: renamePlaceholder(fresh), anchor, busy: false }
}
function pickTitles(session) {
  return session ? { title: session.title, customTitle: session.customTitle, autoTitle: session.autoTitle } : {}
}
async function commitRename(value) {
  const current = renaming.value
  if (!current) return
  const intent = renameIntent(current.session, value)
  if (intent.action === 'none') { renaming.value = null; return }
  current.busy = true
  // Panels showing the session (and so the window title) take the name now; the server's sync confirms it.
  const restore = patchOpenSessions(current.sessionId, intent.title)
  try {
    const stored = await titleSync.rename(current.sessionId, intent.title)
    patchOpenSessions(current.sessionId, stored)
    renameChannel.post(current.sessionId, stored)
    // Keep the new text in place until the list row underneath shows it (a short wait at most).
    if (current.anchor) await Promise.race([quickList.value?.refresh(), new Promise(resolve => setTimeout(resolve, 1500))])
    else void quickList.value?.refresh()
  } catch { restore() /* titleSync restored the list titles and reported the error. */ }
  finally { if (renaming.value === current) renaming.value = null }
}
function cancelRename() { renaming.value = null }
/**
 * Sets a session's title in place wherever this page holds it: every open view (panels, and so the window title)
 * and the session manager page. Returns how to undo it. Servers' syncs and later list pages confirm it.
 */
function patchOpenSessions(sessionId, customTitle) {
  const undo = []
  const targets = [...allViews().map(view => view?.state?.session), ...state.sessions]
  for (const session of targets) {
    if (session?.sessionId !== sessionId) continue
    const before = { title: session.title, customTitle: session.customTitle, autoTitle: session.autoTitle }
    const next = titleFieldsWith(session, customTitle)
    Object.assign(session, next)
    undo.push(() => { if (session.customTitle === next.customTitle) Object.assign(session, before) })
  }
  return () => undo.forEach(run => run())
}

// Opening beside the focused panel, from a row's split button or the context menu.
const panelNumbers = computed(() => workspace.value?.panelNumbers || {})
function openSessionBeside(session) {
  if (adminViewing.value) return
  closeDrawer()
  state.activePanel = 'chat'
  workspace.value?.openBeside(session, { isRunning: id => quickRunningIds.value.includes(id) })
}
function splitReason(session) {
  if (adminViewing.value || mobileViewport.value || !session) return null
  return panelNumbers.value[session.sessionId] || isCurrentSession(session.sessionId) ? '已在显示' : ''
}
function pressSessionRow(event, session) {
  if (adminViewing.value || state.activePanel !== 'chat') return
  workspace.value?.beginPress(event, { sessionId: session.sessionId, title: sessionTitleOf(titleSync.apply(session)), flag: currentFlag(session), session })
}

const sessionTotal = ref(0)
const sessionTotalCount = ref(0)
let sessionListRequest = 0
let sessionSearchTimer
let sessionListAbort
const adminUsername = ref('')
const theme = ref(resolveInitialTheme())
const mobileMenu = ref(null)
const mobileCard = ref('')
const { controls, reset: resetControls } = useControlVisibility(notify)
watch(drawerAvailable, available => { if (!available) closeDrawer() })
const controlsOpen = ref(false)
function toggleControls() { closeMobileMenu(); controlsOpen.value = !controlsOpen.value }
function changeControl(key, value) { controls[key] = value }
// Background tasks and model speed come from the open session: an administrator's empty view has neither.
const viewUnopened = computed(() => Boolean(mainView.value?.unopened))
const SESSION_CARDS = ['tasks', 'speed']
const shownCard = id => controls[id] && !(viewUnopened.value && SESSION_CARDS.includes(id))
const rightPanelCards = computed(() => [
  { id: 'tasks', title: '后台任务' },
  ...(currentCpaQuota.value ? [{ id: 'quota', title: '周额度' }] : []),
  { id: 'memory', title: '服务端内存' },
  { id: 'speed', title: '模型速度' },
].filter(card => shownCard(card.id)))
watch(controls, async () => {
  if (mobileCard.value && !controls[mobileCard.value]) mobileCard.value = ''
  document.documentElement.dataset.controlsLeft = String(controls.sessions)
  await nextTick(); remeasureAppearance()
}, { deep: true })
watch(controlsOpen, value => { document.documentElement.dataset.controlsOpen = String(value) })
const rightPanelTitle = id => rightPanelCards.value.find(card => card.id === id)?.title || ''
function openMobileCard(id) {
  closeMobileMenu()
  state.activePanel = 'chat'
  mobileCard.value = id
  nextTick(() => document.querySelector('.mobile-card-close')?.focus())
}
function closeMobileCard() {
  mobileCard.value = ''
  nextTick(() => mobileMenu.value?.querySelector('summary')?.focus())
}
const loginProvider = ref('')
const loginValues = reactive({})
let toastTimer
let cpaStateTimer
let memoryStateTimer
let confirmDialogResolver
let clientReloading = false
let coreEasterEggTimer
removeClientReloadQuery()
const shownSessionTitle = (session) => sessionTitleOf(titleSync.apply(session))
const displaySessionTitle = (session) => shownSessionTitle(session) || '未命名会话'
const realSessionTitle = computed(() => sessionTitleOf(titleSync.apply(sessionState.session)))
// Untitled: the first request while the title is generated, else 新会话 / 新管家 like the session list's row.
const mobileTitle = computed(() => {
  if (realSessionTitle.value) return realSessionTitle.value
  const session = sessionState.session
  if (!session) return ''
  return quickCurrentSession.value?.firstRequest || (session.mode === 'butler' ? '新管家' : '新会话')
})
const currentTitle = computed(() => realSessionTitle.value || '未命名会话')
const sessionTitleViewport = ref(null)
const sessionTitleText = ref(null)
const titleShouldMarquee = ref(false)
let sessionTitleResizeObserver
const updateSessionTitleMarquee = async () => {
  await nextTick()
  const viewport = sessionTitleViewport.value
  const text = sessionTitleText.value
  titleShouldMarquee.value = Boolean(viewport && text && text.scrollWidth > viewport.clientWidth + 2)
}
const liveRunningIds = ref([])
/** Sessions whose hub the server has loaded, from the same poll. */
const liveSessionIds = ref([])
const quickRunningIds = computed((previous) => {
  const next = [...new Set([
    ...liveRunningIds.value, ...sessionState.runningSessionIds,
    ...(composerRunning.value && !sessionState.runControl.canResume && sessionState.session?.sessionId ? [sessionState.session.sessionId] : []),
  ])]
  // Same ids => same array, so state syncs do not re-render the sidebar.
  return previous?.length === next.length && next.every((id, index) => previous[index] === id) ? previous : next
})
let runningStatusTimer, runningStatusController, runningStatusVersion = 0
async function refreshRunningSessions() {
  if (document.hidden) return
  const version = ++runningStatusVersion
  runningStatusController?.abort()
  runningStatusController = new AbortController()
  try {
    const response = await appFetch(runtimeUrl('/api/sessions/running'), { signal: runningStatusController.signal })
    const body = await response.json()
    if (!response.ok || version !== runningStatusVersion) return
    if (Array.isArray(body.runningSessionIds)) liveRunningIds.value = body.runningSessionIds
    if (Array.isArray(body.liveSessionIds)) liveSessionIds.value = body.liveSessionIds
  } catch {}
}
// Opening a session whose hub is loaded (or running) is fast: the opening loader is predicted hot.
const isSessionHot = sessionId => liveSessionIds.value.includes(sessionId) || quickRunningIds.value.includes(sessionId)
watch(() => authState.adminOwnerUsername, () => { liveRunningIds.value = []; liveSessionIds.value = []; void refreshRunningSessions() })
watch(() => [sessionState.busy, sessionState.session?.sessionId], () => { void refreshRunningSessions() })
const sessionTotalPages = computed(() => Math.max(1, Math.ceil(sessionTotal.value / SESSION_PAGE_SIZE)))
const sessionPageNumbers = computed(() => {
  const total = sessionTotalPages.value
  const start = Math.max(1, Math.min(sessionPage.value - 2, total - 4))
  const end = Math.min(total, start + 4)
  return Array.from({ length: end - start + 1 }, (_, index) => start + index)
})
const activePanelLabel = computed(() => ({
  chat: '对话工作台',
  sessions: '会话管理',
  users: '用户管理',
  prompts: '提示词管理',
  settings: '全局配置',
}[state.activePanel] || state.activePanel))
const isDarkTheme = computed(() => theme.value === 'dark')
const themeModeLabel = computed(() => ({ light: '当前：日间', dark: '当前：夜间', system: '当前：跟随系统' }[appearance.state.config.mode]))
const currentCpaQuota = computed(() => {
  if (!state.cpaQuotas.length) return null
  return state.cpaQuotas[state.cpaQuotaIndex % state.cpaQuotas.length] || state.cpaQuotas[0]
})
const rightPanelQuota = stableComputed(() => controls.quota && currentCpaQuota.value ? {
  account: currentCpaQuota.value.account, resetAt: currentCpaQuota.value.resetAt,
  remainingPercent: currentCpaQuota.value.remainingPercent,
  index: state.cpaQuotaIndex, total: state.cpaQuotas.length,
} : null)
watch(theme, applyTheme, { immediate: true })
watch(() => state.activePanel, panel => { document.documentElement.dataset.neoPanel = panel }, { immediate: true })
const appearanceEditor = ref()
const appearance = createAppearanceController({
  onTheme: value => { theme.value = value; applyTheme(value) },
  onLayout: remeasureAppearance,
  notify,
})
async function leaveAppearance() { return !appearanceEditor.value || await appearanceEditor.value.beforeLeave() }
function remeasureAppearance() {
  return Promise.all(Object.values(workspace.value?.views || {}).map(view => view.remeasure()))
}
const allViews = () => Object.values(workspace.value?.views || {})
// Session list and information column: drag to resize on wide screens; too narrow folds them into a rail.
const sideColumns = useSideColumns({
  shell: shellElement, mobile: mobileViewport, onLayout: remeasureAppearance,
  hidden: side => side === 'navigation' ? !controls.sessions : !rightPanelCards.value.length,
})
const { columns: sideColumnState, active: sideColumnsActive, shellClass: sideColumnClass, shellStyle: sideColumnStyle } = sideColumns
// A width saved in the appearance settings takes over from a dragged one (double-click also restores it).
const appearanceWidths = () => ['light', 'dark'].map(mode => [appearance.state.config?.[mode]?.sidebarWidth, appearance.state.config?.[mode]?.informationWidth])
watch(() => appearance.state.loaded && JSON.stringify(appearanceWidths()), (now, before) => {
  if (!now || !before) return
  const [next, previous] = [JSON.parse(now), JSON.parse(before)]
  if (next.some((pair, i) => pair[0] !== previous[i][0])) sideColumns.forget('navigation')
  if (next.some((pair, i) => pair[1] !== previous[i][1])) sideColumns.forget('information')
})

watch([composerRunning, isDarkTheme], ([running, dark]) => {
  const fill = running ? (dark ? '#bef264' : '#a3e635') : (dark ? '#38bdf8' : '#7dd3fc')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M32 4 50 32 32 60 14 32Z" fill="${fill}"/></svg>`
  const favicon = document.querySelector('link[rel="icon"]')
  if (favicon) favicon.href = `data:image/svg+xml,${encodeURIComponent(svg)}`
}, { immediate: true })

watch(realSessionTitle, (title) => {
  document.title = title || '对话工作台'
}, { immediate: true })

watch(currentTitle, updateSessionTitleMarquee, { immediate: true })

watch(sessionSearch, () => {
  clearTimeout(sessionSearchTimer)
  // Invalidate immediately: an older page must not flash while search is debouncing.
  sessionListRequest++
  sessionListAbort?.abort()
  sessionPage.value = 1
  if (state.activePanel !== 'sessions') return
  state.sessionsLoading = true
  sessionSearchTimer = setTimeout(() => loadSessionPage(1), 250)
})

async function logoutUser() {
  sessionStorage.removeItem(ADMIN_OWNER_STORAGE_KEY)
  const response = await appFetch('/api/auth/logout', { method: 'POST' })
  if (response.ok) location.reload()
}

// 外观 › 指针微光: the listener stays idle while the setting is off.
let removePointerGlow
// 外观 › 氛围光晕 breathes behind the conversation while the focused panel works.
const ambientRunning = computed(() => !!mainView.value?.composerRunning)
onMounted(async () => {
  removePointerGlow = installPointerGlow()
  window.addEventListener('neo:cycle-theme', cycleTheme)
  window.addEventListener('neo:display-controls', toggleControls)
  document.documentElement.dataset.controlsLeft = String(controls.sessions)
  window.addEventListener('neo:menu-navigate', onMenuNavigate)
  window.addEventListener('neo:open-settings', openDesktopSettings)
  document.documentElement.dataset.neoThemeReady = ''
  mobileQuery = matchMedia('(max-width: 820px)')
  updateMobileViewport()
  mobileQuery.addEventListener('change', updateMobileViewport)
  sideColumns.observe()
  void appearance.load()
  await Promise.all([fetchClientInfo(), fetchCpaState(), fetchMemoryState()])
  runningStatusTimer = setInterval(refreshRunningSessions, 3000)
  void refreshRunningSessions()
  cpaStateTimer = setInterval(fetchCpaState, 60_000)
  memoryStateTimer = setInterval(fetchMemoryState, 60_000)
  window.addEventListener('keydown', handleGlobalKeydown)
  document.addEventListener('pointerdown', handleMobileMenuOutsidePointer, true)
  if (typeof ResizeObserver !== 'undefined' && sessionTitleViewport.value) {
    sessionTitleResizeObserver = new ResizeObserver(updateSessionTitleMarquee)
    sessionTitleResizeObserver.observe(sessionTitleViewport.value)
  }
  updateSessionTitleMarquee()
})

onBeforeUnmount(() => {
  removePointerGlow?.()
  renameChannel.close()
  window.removeEventListener('neo:cycle-theme', cycleTheme)
  window.removeEventListener('neo:display-controls', toggleControls)
  delete document.documentElement.dataset.controlsLeft
  delete document.documentElement.dataset.controlsOpen
  window.removeEventListener('neo:menu-navigate', onMenuNavigate)
  window.removeEventListener('neo:open-settings', openDesktopSettings)
  delete document.documentElement.dataset.neoThemeReady
  delete document.documentElement.dataset.neoPanel
  appearance.dispose()
  clearInterval(runningStatusTimer); runningStatusVersion++; runningStatusController?.abort()
  if (cpaStateTimer) clearInterval(cpaStateTimer)
  if (memoryStateTimer) clearInterval(memoryStateTimer)
  if (coreEasterEggTimer) clearTimeout(coreEasterEggTimer)
  if (sessionTitleResizeObserver) sessionTitleResizeObserver.disconnect()
  if (confirmDialogResolver) resolveConfirmation(false)
  window.removeEventListener('keydown', handleGlobalKeydown)
  document.removeEventListener('pointerdown', handleMobileMenuOutsidePointer, true)
  mobileQuery?.removeEventListener('change', updateMobileViewport)
})

async function fetchClientInfo() {
  try {
    const res = await appFetch(runtimeUrl('/api/client-info'), { cache: 'no-store' })
    if (!res.ok) return
    handleClientVersion(await res.json())
  } catch {
    // SSE will retry version synchronization when the runtime reconnects.
  }
}

async function fetchGlobalTools() {
  state.globalTools.loading = true
  try {
    const res = await appFetch(runtimeUrl('/api/tools'))
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error || `tools ${res.status}`)
    state.globalTools = { items: Array.isArray(body.items) ? body.items.map((item) => ({ ...item })) : [], loading: false }
  } catch (error) {
    state.globalTools.loading = false
    notify(error.message || String(error))
  }
}

async function saveGlobalTools() {
  if (!canConfigureModel.value || sessionState.busy || state.globalTools.loading) return
  const overrides = Object.fromEntries(state.globalTools.items.map((item) => [item.name, item.configuredEnabled !== false]))
  state.globalTools.loading = true
  try {
    const result = await postJson('/api/tools/global', { overrides })
    state.globalTools = { ...result.state, loading: false }
    await Promise.all(allViews().flatMap(view => [view.fetchSessionTools(), view.fetchRuntimeContext()]))
    notify('全局工具配置已保存，各会话在下一轮或刷新时生效')
  } catch (error) {
    state.globalTools.loading = false
    notifyActionError(error, '工具配置保存失败')
  }
}

async function fetchGlobalPlugins() {
  state.globalPlugins.loading = true
  try {
    const res = await appFetch(runtimeUrl('/api/plugins'))
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error || `plugins ${res.status}`)
    state.globalPlugins = {
      items: Array.isArray(body.items) ? body.items.map((item) => ({ ...item })) : [],
      locked: body.locked === true,
      restartRequired: body.restartRequired !== false,
      installationSupported: body.installationSupported === true,
      loading: false,
    }
  } catch (error) {
    state.globalPlugins.loading = false
    notify(error.message || String(error))
  }
}

async function saveGlobalPlugins() {
  if (!canConfigureModel.value || state.globalPlugins.locked || state.globalPlugins.loading) return
  const enabledIds = state.globalPlugins.items.filter((item) => item.configuredEnabled !== false).map((item) => item.id)
  state.globalPlugins.loading = true
  try {
    const result = await postJson('/api/plugins/global', { enabledIds })
    const enabled = new Set(result.enabledIds || enabledIds)
    state.globalPlugins.items = state.globalPlugins.items.map((item) => ({ ...item, configuredEnabled: enabled.has(item.id) }))
    await fetchGlobalPlugins()
    notify('插件配置已生效；运行中的会话在下一次模型调用前更新')
  } catch (error) {
    notifyActionError(error, '插件配置保存失败')
  } finally {
    state.globalPlugins.loading = false
  }
}

async function installPlugin() {
  const directory = await requestText({
    title: '安装插件',
    message: '仅安装可信插件：插件以本机权限运行。输入服务器上的插件目录绝对路径（需含 neo-plugin.json）。',
    confirmLabel: '安装',
    input: { label: '插件目录', placeholder: 'C:\\plugins\\my-plugin' },
  })
  if (!directory) return
  state.globalPlugins.loading = true
  try {
    await postJson('/api/plugins/install', { directory: directory.trim() })
    await fetchGlobalPlugins()
    notify('插件已安装；运行中的会话在下一次模型调用前更新')
  } catch (error) { notifyActionError(error, '插件安装失败') }
  finally { state.globalPlugins.loading = false }
}

async function uninstallPlugin(plugin) {
  if (!canConfigureModel.value || state.globalPlugins.locked || state.globalPlugins.loading) return
  if (!await requestConfirmation({ title: `卸载“${plugin.name}”？`, message: '历史资源将不可访问，用户数据保留。', confirmLabel: '卸载', tone: 'danger' })) return
  state.globalPlugins.loading = true
  try {
    await postJson('/api/plugins/uninstall', { id: plugin.id })
    await fetchGlobalPlugins()
    notify('插件已卸载，用户数据已保留')
  } catch (error) { notifyActionError(error, '插件卸载失败') }
  finally { state.globalPlugins.loading = false }
}

function handleClientVersion(payload) {
  if (Number(payload?.protocolVersion) !== 1) return
  state.coreVersion = String(payload.coreVersion || '')
  const revision = String(payload.revision || '').trim()
  if (!revision) return
  const previousRevision = localStorage.getItem(CLIENT_REVISION_STORAGE_KEY)
  localStorage.setItem(CLIENT_REVISION_STORAGE_KEY, revision)
  if (previousRevision && previousRevision !== revision) void reloadClient({ ...payload, requestId: `revision:${revision}`, clearCache: true })
}

async function handleClientReload(payload) {
  if (Number(payload?.protocolVersion) !== 1) return
  const requestId = String(payload.requestId || '').trim()
  if (!requestId || sessionStorage.getItem(CLIENT_RELOAD_STORAGE_KEY) === requestId) return
  sessionStorage.setItem(CLIENT_RELOAD_STORAGE_KEY, requestId)
  const revision = String(payload.revision || '').trim()
  if (revision) localStorage.setItem(CLIENT_REVISION_STORAGE_KEY, revision)
  state.coreVersion = String(payload.coreVersion || state.coreVersion || '')
  await reloadClient(payload)
}

async function reloadClient(payload) {
  if (clientReloading) return
  clientReloading = true
  if (payload.clearCache !== false) await clearClientCaches()
  const nextUrl = new URL(window.location.href)
  nextUrl.searchParams.set(CLIENT_RELOAD_QUERY_KEY, String(payload.requestId || payload.revision || Date.now()))
  window.location.replace(nextUrl.href)
}

async function clearClientCaches() {
  const tasks = []
  if ('caches' in window) {
    tasks.push(caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key)))))
  }
  if ('serviceWorker' in navigator) {
    tasks.push(navigator.serviceWorker.getRegistrations().then((registrations) => Promise.all(registrations.map((registration) => registration.unregister()))))
  }
  await Promise.allSettled(tasks)
}

function removeClientReloadQuery() {
  const currentUrl = new URL(window.location.href)
  if (!currentUrl.searchParams.has(CLIENT_RELOAD_QUERY_KEY)) return
  currentUrl.searchParams.delete(CLIENT_RELOAD_QUERY_KEY)
  window.history.replaceState(window.history.state, '', currentUrl.href)
}

function triggerCoreEasterEgg() {
  if (coreEasterEggTimer) clearTimeout(coreEasterEggTimer)
  state.coreEasterEgg = false
  requestAnimationFrame(() => {
    state.coreEasterEgg = true
    coreEasterEggTimer = setTimeout(() => { state.coreEasterEgg = false }, 1300)
  })
}

function requestConfirmation(options) {
  if (confirmDialogResolver) resolveConfirmation(false)
  Object.assign(state.confirmDialog, {
    open: true,
    title: String(options?.title || '请确认'),
    message: String(options?.message || ''),
    confirmLabel: String(options?.confirmLabel || '确认'),
    cancelLabel: String(options?.cancelLabel || '取消'),
    tone: options?.tone === 'danger' ? 'danger' : 'warning',
    // `input: { label, placeholder }` asks for one line of text; the promise then resolves to it (or null).
    input: options?.input ? { label: String(options.input.label || ''), placeholder: String(options.input.placeholder || '') } : null,
    value: '',
  })
  return new Promise((resolve) => {
    confirmDialogResolver = resolve
  })
}

/** The in-app replacement for window.prompt: resolves to the trimmed text, or null when cancelled or empty. */
async function requestText(options) {
  const value = await requestConfirmation({ ...options, input: options?.input || {} })
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function resolveConfirmation(confirmed) {
  const resolve = confirmDialogResolver
  const input = state.confirmDialog.input
  confirmDialogResolver = undefined
  state.confirmDialog.open = false
  resolve?.(input ? (confirmed === true ? state.confirmDialog.value : null) : confirmed === true)
}

const managerMode = ref('normal')
const managerLabel = computed(() => managerMode.value === 'butler' ? '管家' : '会话')
async function openSessions() {
  if (!await leaveAppearance()) return
  const mode = quickList.value?.mode || sessionState.session?.mode || 'normal'
  if (mode !== managerMode.value) { sessionPage.value = 1; sessionSearch.value = '' }
  managerMode.value = mode
  state.activePanel = 'sessions'
  await loadSessionPage(sessionPage.value)
}

async function loadSessionPage(page = 1) {
  clearTimeout(sessionSearchTimer)
  sessionListAbort?.abort()
  const controller = new AbortController()
  sessionListAbort = controller
  const version = ++sessionListRequest
  state.sessionsLoading = true
  try {
    const url = new URL(adminViewing.value ? '/api/admin/sessions' : runtimeUrl('/api/sessions'), location.href)
    url.searchParams.set('page', String(page))
    url.searchParams.set('pageSize', String(SESSION_PAGE_SIZE))
    if (managerMode.value === 'butler') url.searchParams.set('mode', 'butler')
    if (sessionSearch.value.trim()) url.searchParams.set('q', sessionSearch.value.trim())
    // Choosing by time lists exactly the sessions a range deletion would match.
    const before = sessionBatchListBefore()
    if (before !== undefined) url.searchParams.set('before', new Date(before).toISOString())
    const requestedAt = Date.now()
    const res = await appFetch(url.pathname + url.search, { signal: controller.signal })
    const body = await res.json().catch(() => ({}))
    if (version !== sessionListRequest) return
    if (!res.ok || body?.error || body?.ok === false) throw requestError(body, res.status)
    state.sessions = receiveSessionTitles(body, requestedAt).sessions || []
    sessionTotal.value = body.total ?? state.sessions.length
    sessionTotalCount.value = body.totalCount ?? sessionTotal.value
    sessionPage.value = body.page ?? page
    sessionState.runningSessionIds = body.runningSessionIds || []
  } catch (error) {
    if (version === sessionListRequest && error.name !== 'AbortError') {
      state.sessions = []
      sessionTotal.value = 0
      sessionTotalCount.value = 0
      notifyActionError(error, '加载会话失败')
    }
  } finally {
    if (version === sessionListRequest) state.sessionsLoading = false
  }
}

async function openUserManagement() {
  if (!await leaveAppearance()) return
  if (!adminViewing.value) return
  state.activePanel = 'users'
  state.adminUsersLoading = true
  state.adminUserError = ''
  try {
    const res = await appFetch('/api/admin/users')
    const body = await res.json().catch(() => ({}))
    if (!res.ok || body?.error) throw requestError(body, res.status)
    state.adminUsers = body.users || []
  } catch (error) {
    state.adminUserError = actionErrorMessage(error, '加载用户失败')
  } finally {
    state.adminUsersLoading = false
  }
}

async function createManagedUser() {
  state.adminUserBusy = true
  state.adminUserError = ''
  try {
    const res = await appFetch('/api/admin/users', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: adminUsername.value }) })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || body?.error) throw requestError(body, res.status)
    adminUsername.value = ''
    notify('普通用户已创建')
    await openUserManagement()
  } catch (error) {
    state.adminUserError = actionErrorMessage(error, '创建用户失败')
  } finally {
    state.adminUserBusy = false
  }
}

async function deleteManagedUser(user) {
  if (!await requestConfirmation({ title: `删除账号 ${user.username}？`, message: '历史会话将保留。', confirmLabel: '删除', tone: 'danger' })) return
  state.adminUserBusy = true
  state.adminUserError = ''
  try {
    const res = await appFetch('/api/admin/users/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: user.username }) })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || body?.error) throw requestError(body, res.status)
    notify('普通用户已删除')
    await openUserManagement()
  } catch (error) {
    state.adminUserError = actionErrorMessage(error, '删除用户失败')
  } finally {
    state.adminUserBusy = false
  }
}

async function fetchCpaState() {
  try {
    const res = await appFetch(runtimeUrl('/api/cpa-quota'))
    if (!res.ok) throw new Error(`cpa-quota ${res.status}`)
    const body = await res.json()
    state.cpaQuotas = Array.isArray(body?.quotas) ? body.quotas : []
    if (state.cpaQuotaIndex >= state.cpaQuotas.length) state.cpaQuotaIndex = 0
    if (body?.config) {
      if (!state.cpaConfig.loaded) {
        state.cpaConfig.url = String(body.config.url || '')
        state.cpaConfig.password = body.config.hasPassword ? CPA_PASSWORD_MASK : ''
        state.cpaConfig.loaded = true
      }
      state.cpaConfig.hasPassword = Boolean(body.config.hasPassword)
    }
  } catch {
    state.cpaQuotas = []
    state.cpaQuotaIndex = 0
  }
}

async function fetchMemoryState() {
  try {
    const res = await appFetch(runtimeUrl('/api/memory'))
    if (!res.ok) throw new Error(`memory ${res.status}`)
    const body = await res.json()
    state.memory = {
      current: body?.current || null,
      history: Array.isArray(body?.history) ? body.history : [],
      sampleMs: Number(body?.sampleMs) || 60_000,
      retentionMs: Number(body?.retentionMs) || 86_400_000,
    }
  } catch {
    // Memory monitoring is observational and must not interrupt chat usage.
  }
}

function isCurrentSession(sessionId) {
  return Boolean(sessionId) && String(sessionState.session?.sessionId || '') === String(sessionId)
}

function isRunningSession(sessionId) {
  return sessionState.runningSessionIds.includes(sessionId)
}

const sessionContextTarget = ref(null)
const sessionDeleting = ref(false)
function sessionDeleteReason(session) {
  if (!session) return ''
  if (adminViewing.value) return '管理员查看模式不可删除会话'
  if (sessionState.sessionResumeLoading || quickPendingKey.value) return '请等待会话切换完成'
  if (sessionDeleting.value) return '正在删除会话'
  return ''
}
const sessionContextReason = computed(() => sessionDeleteReason(sessionContextTarget.value?.session))
function openSessionContext(event, session) {
  const bounds = event.currentTarget?.getBoundingClientRect()
  const keyboard = event.type === 'keydown' || (!event.clientX && !event.clientY)
  sessionContextTarget.value = {
    session: { ...session, flag: currentFlag(session), pinned: currentPin(session), project: knownSessionProjects[session.sessionId] !== undefined ? knownSessionProjects[session.sessionId] : session.project }, origin: event.currentTarget,
    x: keyboard ? bounds?.left || 8 : event.clientX,
    y: keyboard ? bounds?.bottom || 8 : event.clientY,
  }
}
watch(() => state.activePanel, () => {
  sessionContextTarget.value = null
  if (renaming.value && !renaming.value.busy && !renaming.value.anchor) renaming.value = null
})
async function deleteSession(sessionOrId) {
  const session = typeof sessionOrId === 'object' ? sessionOrId : state.sessions.find(item => item.sessionId === sessionOrId) || {sessionId:sessionOrId}
  const sessionId = session.sessionId
  const reason = sessionDeleteReason(session)
  if (reason) { notify(reason); return }
  const confirmed = await requestConfirmation({
    title: '删除会话？',
    message: `“${sessionTitleOf(titleSync.apply(session)) || sessionId || '这个会话'}”删除后无法恢复。${isRunningSession(sessionId) ? '会先停止它正在运行的工作。' : ''}`,
    confirmLabel: isRunningSession(sessionId) ? '停止并删除' : '确认删除',
    tone: 'danger',
  })
  if (!confirmed) return
  const changedReason = sessionDeleteReason(session)
  if (changedReason) { notify(changedReason); return }
  try {
    sessionDeleting.value = true
    const current = isCurrentSession(sessionId)
    if (current) mainView.value?.disconnect()
    // The row leaves at once; a failure brings it back with the list refresh below.
    quickList.value?.forget(sessionId)
    if (state.activePanel === 'sessions') state.sessions = state.sessions.filter(item => item.sessionId !== sessionId)
    // The user confirmed: the server stops the session's run, subagents and background terminals before deleting.
    await postJson('/api/sessions/delete', { sessionId, stop: true })
    // A split panel showing it closes; the primary panel showing it is left empty (no session, no composer).
    workspace.value?.sessionDeleted(sessionId)
    await nextTick()
    await mainView.value?.sessionDeleted(sessionId, { current: current && isCurrentSession(sessionId) })
    if (state.activePanel === 'sessions') await loadSessionPage(sessionPage.value)
    quickListRevision.value++
    notify('会话已删除')
  } catch (error) {
    notifyActionError(error, '删除会话失败')
    if (isCurrentSession(sessionId)) mainView.value?.reconnect()
    // Show the server's truth instead of a stale row (e.g. already deleted elsewhere).
    quickListRevision.value++
    if (state.activePanel === 'sessions') void loadSessionPage(sessionPage.value)
  } finally { sessionDeleting.value = false }
}

// Batch deletion: pick sessions on the list pages, or every session last updated before a time. Running sessions and
// sessions open in this window (or in a connected view elsewhere) are skipped by the server; the first request counts.
const sessionBatch = reactive({ active: false, mode: 'page', selected: [], range: '30', date: '', anchor: Date.now(), busy: false })
const sessionBatchToday = computed(() => localDateValue(new Date(sessionBatch.anchor)))
function sessionBatchListBefore() {
  if (!sessionBatch.active || sessionBatch.mode !== 'time' || adminViewing.value) return undefined
  return sessionBatchBefore(sessionBatch.range, sessionBatch.date, sessionBatch.anchor)
}
function openSessionIds() {
  return [...new Set([sessionState.session?.sessionId, ...(workspace.value?.layout?.panels || []).map(panel => panel.sessionId)].filter(Boolean))]
}
function sessionBatchBlock(session) {
  if (isRunningSession(session.sessionId)) return '运行中的会话不可删除'
  if (openSessionIds().includes(session.sessionId)) return '已打开的会话不可删除'
  return ''
}
const selectablePageSessions = computed(() => state.sessions.filter(session => !sessionBatchBlock(session)))
const pageSelection = computed(() => {
  const selected = selectablePageSessions.value.filter(session => sessionBatch.selected.includes(session.sessionId)).length
  return { all: selected > 0 && selected === selectablePageSessions.value.length, some: selected > 0 && selected < selectablePageSessions.value.length }
})
const sessionBatchReady = computed(() => !sessionBatch.busy && !sessionDeleting.value && (sessionBatch.mode === 'page'
  ? sessionBatch.selected.length > 0
  : sessionBatchListBefore() > 0 && !state.sessionsLoading && sessionTotal.value > 0))
function toggleSessionBatch() {
  if (adminViewing.value) return
  Object.assign(sessionBatch, { active: !sessionBatch.active, mode: 'page', selected: [], anchor: Date.now() })
}
function setSessionBatchMode(mode) {
  if (sessionBatch.mode === mode) return
  Object.assign(sessionBatch, { mode, anchor: Date.now() })
}
function setSessionBatchRange(range) {
  Object.assign(sessionBatch, { range, anchor: Date.now() })
}
function setSessionBatchDate(value) {
  Object.assign(sessionBatch, { date: value, range: value ? 'date' : sessionBatch.range === 'date' ? '30' : sessionBatch.range, anchor: Date.now() })
}
function toggleSessionSelection(session) {
  const id = session.sessionId
  sessionBatch.selected = sessionBatch.selected.includes(id) ? sessionBatch.selected.filter(item => item !== id) : [...sessionBatch.selected, id]
}
function togglePageSelection() {
  const ids = selectablePageSessions.value.map(session => session.sessionId)
  sessionBatch.selected = pageSelection.value.all
    ? sessionBatch.selected.filter(id => !ids.includes(id))
    : [...new Set([...sessionBatch.selected, ...ids])]
}
// The time list follows the range; the page selection survives paging and searching.
watch(sessionBatchListBefore, () => {
  if (state.activePanel === 'sessions') void loadSessionPage(1)
})
watch(adminViewing, viewing => { if (viewing) Object.assign(sessionBatch, { active: false, selected: [] }) })
watch(() => state.activePanel, panel => { if (panel !== 'sessions') Object.assign(sessionBatch, { active: false, selected: [] }) })
async function deleteSessionBatch() {
  if (!sessionBatchReady.value || adminViewing.value) return
  const request = sessionBatch.mode === 'page'
    ? { sessionIds: [...sessionBatch.selected] }
    : { ...(managerMode.value === 'butler' ? { mode: 'butler' } : {}), before: new Date(sessionBatchListBefore()).toISOString(), ...(sessionSearch.value.trim() ? { q: sessionSearch.value.trim() } : {}) }
  sessionBatch.busy = true
  try {
    const preview = await postJson('/api/sessions/delete-batch', { ...request, protectSessionIds: openSessionIds(), dryRun: true })
    if (!preview.deletable) { notify(sessionBatchNothingMessage(preview)); return }
    sessionBatch.busy = false
    if (!await requestConfirmation(sessionBatchConfirmation(preview))) return
    sessionBatch.busy = true
    sessionDeleting.value = true
    // Re-sent with what is open now: a session opened while confirming is still protected.
    const result = await postJson('/api/sessions/delete-batch', { ...request, protectSessionIds: openSessionIds() })
    const deleted = (result.results || []).filter(item => item.status === 'deleted').map(item => item.sessionId)
    for (const sessionId of deleted) {
      quickList.value?.forget(sessionId)
      workspace.value?.sessionDeleted(sessionId)
      await mainView.value?.sessionDeleted(sessionId, { current: false })
    }
    sessionBatch.selected = sessionBatch.selected.filter(id => !deleted.includes(id))
    notify(sessionBatchResultMessage(result))
  } catch (error) {
    notifyActionError(error, '批量删除失败')
  } finally {
    sessionBatch.busy = false
    sessionDeleting.value = false
    quickListRevision.value++
    if (state.activePanel === 'sessions') void loadSessionPage(sessionPage.value)
  }
}
const sessionPageScrolled = ref(false)

const privilegedSettingsTitles = { prompt: '提示词', model: '模型', cpa: 'CPA', tools: '工具', plugins: '插件' }
const settingsTitles = computed(() => ({ appearance: '外观', ...(canConfigureModel.value ? privilegedSettingsTitles : {}) }))
async function navigateSettings(page) {
  if (state.settingsPage === 'appearance' && page !== 'appearance' && !await leaveAppearance()) return
  const previous = state.settingsPage
  state.settingsPage = page
  await nextTick()
  const root = document.querySelector('.settings-page')
  const target = page ? root?.querySelector('h2') : root?.querySelector(`[data-settings-page="${previous}"]`)
  if (target) {
    if (page) target.setAttribute('tabindex', '-1')
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest' })
  }
}

async function returnToChat() {
  if (!await leaveAppearance()) return
  mobileCard.value = ''; closeMobileMenu(); state.activePanel = 'chat'
}

// Pages (session manager, users, settings) are a dialog over the chat. Opening one moves focus into it unless
// focus is already there; closing it returns focus to whatever opened it.
const pageModal = ref(null)
const pageModalTitle = computed(() => ({ sessions: `${managerLabel.value}管理`, users: '用户管理', settings: '全局配置' })[state.activePanel] || '运行时能力')
let pageModalOrigin = null
watch(() => state.activePanel !== 'chat', async open => {
  if (open) {
    if (!pageModalOrigin) pageModalOrigin = document.activeElement
    await nextTick()
    if (!pageModal.value?.contains(document.activeElement)) pageModal.value?.focus({ preventScroll: true })
    return
  }
  const origin = pageModalOrigin
  pageModalOrigin = null
  if (origin?.isConnected && origin !== document.body && !origin.closest?.('[inert]')) origin.focus?.({ preventScroll: true })
})
function openDesktopSettings() {
  if (state.activePanel === 'settings') void returnToChat()
  else void openLogin()
}
function toggleSessionManager() {
  closeDrawer()
  if (state.activePanel === 'sessions') void returnToChat()
  else void openSessions()
}

async function openLogin(provider, providerOnly = false, page = '') {
  if (!await leaveAppearance()) return
  state.activePanel = 'settings'
  state.settingsPage = canConfigureModel.value ? (providerOnly ? 'model' : page) : ''
  if (!providerOnly) await Promise.all([fetchCpaState(), fetchGlobalPlugins(), fetchGlobalTools()])
}

async function onPromptConfigSaved(result) {
  notify(result?.deferred ? '已保存，下一轮生效' : '提示词已保存')
  await Promise.all(allViews().map(view => view.fetchRuntimeContext()))
}

async function switchLoginProvider() {
  await openLogin(loginProvider.value, true)
}

async function saveLogin() {
  if (!canConfigureModel.value || !state.login || state.loginSaving || state.loginLoading) return
  state.loginSaving = true
  try {
    await postJson('/api/login', { provider: loginProvider.value, values: { ...loginValues } })
    notify('模型配置已保存')
  } catch (error) {
    notifyActionError(error, '模型配置保存失败')
  } finally { state.loginSaving = false }
}

async function saveCpaConfig() {
  if (!canConfigureModel.value || !state.cpaConfig.loaded || state.cpaSaving) return
  state.cpaSaving = true
  try {
    const cpaResult = await postJson('/api/cpa-config', {
      url: state.cpaConfig.url,
      password: state.cpaConfig.password === CPA_PASSWORD_MASK ? '' : state.cpaConfig.password,
      preservePassword: state.cpaConfig.hasPassword && (!state.cpaConfig.password || state.cpaConfig.password === CPA_PASSWORD_MASK),
    })
    state.cpaQuotas = Array.isArray(cpaResult?.quotas) ? cpaResult.quotas : []
    state.cpaQuotaIndex = 0
    state.cpaConfig.hasPassword = Boolean(cpaResult?.config?.hasPassword)
    state.cpaConfig.password = state.cpaConfig.hasPassword ? CPA_PASSWORD_MASK : ''
    notify('CPA 配置已保存')
  } catch (error) {
    notifyActionError(error, 'CPA 配置保存失败')
  } finally { state.cpaSaving = false }
}

function rotateCpaQuota(direction) {
  const count = state.cpaQuotas.length
  if (count < 2) return
  state.cpaQuotaIndex = (state.cpaQuotaIndex + direction + count) % count
}

function formatMemoryTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '等待采样'
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(date)
}

async function postJson(url, body, scoped = false) {
  const res = await appFetch(scoped ? url : runtimeUrl(url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const value = await res.json().catch(() => ({}))
  if (!res.ok || value?.error || value?.ok === false) throw requestError(value, res.status)
  return value
}

function notifyActionError(error, fallback) {
  notify(actionErrorMessage(error, fallback))
}

function loginFieldLabel(label) {
  return LOGIN_FIELD_LABELS[label] || label
}

function loginProviderOptions(providers) {
  return (providers || []).map((provider) => ({ value: provider, label: LOGIN_PROVIDER_LABELS[provider] || provider }))
}

function loginFieldOptions(field) {
  return (field?.options || []).map((option) => ({ value: option, label: option || '默认' }))
}


function cycleTheme() {
  void appearance.quickToggle()
}

function notify(message) {
  state.toast = message
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { state.toast = '' }, 3600)
}

function handleGlobalKeydown(event) {
  if (event.isComposing || event.keyCode === 229 || event.target?.composing) return
  if (event.key === 'Escape' && state.confirmDialog.open) {
    event.preventDefault()
    resolveConfirmation(false)
    return
  }
  if (event.key === 'Escape' && drawerOpen.value) { event.preventDefault(); closeDrawer({ restoreFocus: true }); return }
  // A page dialog owns the keyboard: Escape closes it (after anything inside it took the key), and the chat
  // underneath gets no shortcuts (Ctrl+C there would stop a run).
  if (state.activePanel !== 'chat') {
    const inPage = pageModal.value?.contains(document.activeElement) || document.activeElement === document.body
    if (event.key === 'Escape' && inPage && !event.defaultPrevented && document.querySelectorAll('[aria-modal="true"]').length <= 1) { event.preventDefault(); void returnToChat() }
    return
  }
  mainView.value?.handleGlobalKeydown(event)
}

function closeMobileMenu() {
  mobileMenu.value?.removeAttribute('open')
}

function handleMobileMenuOutsidePointer(event) {
  const menu = mobileMenu.value
  if (menu?.open && !event.composedPath().includes(menu)) closeMobileMenu()
}

function onMenuNavigate(event) {
  if (['chat', 'sessions', 'settings'].includes(event.detail?.panel)) void openMobilePanel(event.detail.panel)
}
async function openMobilePanel(panel) {
  if (!await leaveAppearance()) return
  mobileCard.value = ''
  closeMobileMenu()
  if (panel === 'sessions') return openSessions()
  if (panel === 'users') return openUserManagement()
  if (panel === 'settings') return openLogin()
  state.activePanel = 'chat'
}

function createMobileSession() {
  mobileCard.value = ''
  closeMobileMenu()
  return newSession()
}

// Session views reach the runtime through this transport: base path, admin owner and the auth-required signal.
provide(SESSION_TRANSPORT, createSessionTransport({ resolve: appUrl, request: appRequest }))
// Tab bindings per signed-in user; an isolation administrator may view another owner's sessions; desktop shell abilities.
provide(SESSION_ENVIRONMENT, createSessionEnvironment({
  storageScope: authStorageSuffix,
  access: {
    isolated: () => authState.isolation,
    adminViewing: isIsolationAdmin,
    ownerUsername: () => authState.adminOwnerUsername,
    selectOwner(owner) {
      authState.adminOwnerUsername = owner
      sessionStorage.setItem(ADMIN_OWNER_STORAGE_KEY, owner)
    },
  },
  desktop: { available: () => isDesktop(), openExternal: openExternalLink, revealResource: openResource, connectFileDrops: connectDesktopFileDrops },
}))
provide(SESSION_HOST, createSessionHost({
  notify,
  requestConfirmation,
  theme,
  controls,
  leaveAppearance,
  showChat: () => { state.activePanel = 'chat' },
  sessionsChanged: () => { quickListRevision.value++ },
  isDeleting: () => sessionDeleting.value,
  isSessionHot,
  openModelSettings: () => {
    if (!canConfigureModel.value) return false
    void openLogin(undefined, false, 'model')
    return true
  },
  clientVersion: handleClientVersion,
  clientReload: payload => { void handleClientReload(payload) },
}))
</script>

<template>
  <div ref="shellElement" class="shell" :class="[{ 'controls-no-left': !controls.sessions, 'controls-no-right': !rightPanelCards.length, 'controls-no-composer': !controls.composer, 'drawer-open': drawerOpen, 'drawer-motion': drawerMotion }, sideColumnClass]" :style="sideColumnStyle" @touchstart.passive="drawerTouchStart" @touchmove.passive="drawerTouchMove" @touchend="drawerTouchEnd" @touchcancel="drawerTouchEnd">
    <div class="ambient-glow" :class="{ 'is-running': ambientRunning }" aria-hidden="true"><i></i><i></i><i></i></div>
    <aside v-show="controls.sessions" class="sidebar" :inert="mobileViewport && !drawerOpen" :aria-hidden="mobileViewport && !drawerOpen ? 'true' : undefined">
      <nav v-if="adminViewing" class="sidebar-top" aria-label="全局导航">
        <button v-if="adminViewing" type="button" class="sidebar-top-action" :class="{ active: state.activePanel === 'users' }" aria-label="用户管理" data-tooltip="用户管理" @click="openUserManagement">
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="7" cy="7" r="3"/><path d="M2.5 16c.5-3 2-4.5 4.5-4.5s4 1.5 4.5 4.5M13 7h4M15 5v4"/></svg>
        </button>
      </nav>

      <SessionQuickList ref="quickList" @new-butler="newButlerFromList" :load-page="loadQuickPage" :current="quickCurrentSession" :running-ids="quickRunningIds" :pending-key="quickPendingKey" :revision="quickListRevision" :hold="!!sessionContextTarget || !!renaming?.anchor" :admin="adminViewing" :flag-filter="activeQuickFlagFilter" :panel-numbers="panelNumbers" :flags="sessionFlags" :pending-draft="adminViewing ? null : mainView?.pendingDraft || null" :actions="!adminViewing" :splittable="!mobileViewport" @new="newSessionFromList" @manage="toggleSessionManager" @filter="setQuickFlagFilter" @open="openQuickSession" @context="openSessionContext" @split="openSessionBeside" @flag="openFlagMenu" @press="pressSessionRow" :projects="quickProjects" :pins="sessionPins" @new-project="anchor => openNewProject(anchor)" @new-in-project="newSessionInProject" @project-context="openProjectMenu" @rename-project="renameProject" @move="moveSessionToProject" @projects-stale="loadProjects" />

      <div class="sidebar-footer">
        <SidebarActions :mode="appearance.state.config.mode" :can-create="!adminViewing" @theme="cycleTheme" @settings="openLogin()" @navigate="openMobilePanel" @create="createMobileSession" @controls="toggleControls" />
        <button
          v-if="authState.isolation"
          class="logout-icon-button"
          type="button"
          aria-label="退出登录"
          :data-tooltip="`退出登录（${authState.user?.username}）`"
          @click="logoutUser"
        >
          <svg class="ui-icon" viewBox="0 0 20 20" aria-hidden="true">
            <path d="M8 4H4.75A1.75 1.75 0 0 0 3 5.75v8.5A1.75 1.75 0 0 0 4.75 16H8" />
            <path d="M11 6.5 14.5 10 11 13.5M6.5 10h8" />
          </svg>
        </button>
      </div>
      <template v-if="sideColumnsActive">
        <button v-if="sideColumnState.navigation.collapsed" type="button" class="column-rail column-rail-navigation" data-column-control="navigation" aria-label="展开会话列表" data-tooltip="展开会话列表" @pointerdown="sideColumns.begin('navigation', $event)" @click="sideColumns.expand('navigation')"><ChromeIcon name="right" /></button>
        <div v-else class="column-resize column-resize-navigation" data-column-control="navigation" role="separator" aria-orientation="vertical" aria-label="会话列表宽度" :aria-valuenow="sideColumns.valueOf('navigation')" :aria-valuemin="sideColumns.limits.navigation.min" :aria-valuemax="sideColumns.limits.navigation.max" tabindex="0" @pointerdown="sideColumns.begin('navigation', $event)" @dblclick="sideColumns.reset('navigation')" @keydown="sideColumns.keydown('navigation', $event)"></div>
      </template>
    </aside>

    <div v-if="!controls.sessions && !isDesktop()" class="controls-recovery">
      <SidebarActions :mode="appearance.state.config.mode" :can-create="!adminViewing" @theme="cycleTheme" @settings="openLogin()" @navigate="openMobilePanel" @create="createMobileSession" @controls="toggleControls" />
    </div>
    <ControlVisibility v-if="controlsOpen" :controls="controls" @change="changeControl" @reset="resetControls" @close="controlsOpen = false" />
    <button v-if="drawerOpen" type="button" class="drawer-scrim" aria-label="收起会话列表" @click="closeDrawer({ restoreFocus: true })"></button>
    <main class="workspace" :inert="drawerOpen">
      <header class="topbar">
        <div class="top-actions">
          <button v-if="controls.sessions" ref="drawerButton" type="button" class="mobile-drawer-button" aria-label="会话列表" data-tooltip="会话列表" :aria-expanded="drawerOpen" @click="toggleDrawer">
            <svg class="ui-icon" viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4" width="14" height="12" rx="2.5" /><path d="M8 4v12" /></svg>
          </button>
          <details ref="mobileMenu" class="mobile-nav-menu">
            <summary aria-label="打开导航菜单" data-tooltip="导航菜单">
              <svg class="ui-icon" viewBox="0 0 20 20" aria-hidden="true">
                <path d="M5 10h.01M10 10h.01M15 10h.01" stroke-width="2.4" />
              </svg>
            </summary>
            <nav class="session-context-menu">
              <button type="button" class="session-menu-item" :class="{ active: state.activePanel === 'sessions' }" @click="openMobilePanel('sessions')">会话管理</button>
              <button v-if="adminViewing" type="button" class="session-menu-item" :class="{ active: state.activePanel === 'users' }" @click="openMobilePanel('users')">用户</button>
              <hr class="session-menu-divider" />
              <button type="button" class="session-menu-item" :class="{ active: state.activePanel === 'settings' }" @click="openMobilePanel('settings')">全局配置</button>
              <button type="button" class="session-menu-item" @click="toggleControls">显示控件</button>
              <button type="button" class="session-menu-item" data-theme-cycle @click="cycleTheme">{{ themeModeLabel }}</button>
              <hr v-if="rightPanelCards.length" class="session-menu-divider" />
              <button v-for="card in rightPanelCards" :key="card.id" type="button" class="session-menu-item" @click="openMobileCard(card.id)">{{ card.title }}</button>
              <div v-if="state.coreVersion" :class="['core-version', 'mobile-core-version', { celebrating: state.coreEasterEgg }]" role="button" tabindex="0" @click="triggerCoreEasterEgg" @keydown.enter.prevent="triggerCoreEasterEgg" @keydown.space.prevent="triggerCoreEasterEgg">
                <span class="core-version-spark spark-a" aria-hidden="true"></span>
                <span class="core-version-spark spark-b" aria-hidden="true"></span>
                <span class="core-version-spark spark-c" aria-hidden="true"></span>
                <span>内核版本 {{ state.coreVersion }}</span>
              </div>
            </nav>
          </details>
          <strong v-if="mobileTitle" class="mobile-session-title" :class="{ 'is-placeholder': !realSessionTitle }" :data-tooltip="mobileTitle">{{ mobileTitle }}</strong>
          <button v-if="canConfigureModel" class="ghost desktop-config-button" @click="openLogin(undefined, false, 'model')">配置模型</button>
          <button v-if="!adminViewing" type="button" class="new-session-button" aria-label="新建会话" data-tooltip="新建会话" @click="createMobileSession"><svg class="ui-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" /></svg></button>
        </div>
      </header>

      <!-- The information column follows the focused panel; panels appear only once a session opens beside another. -->
      <section class="content-grid chat-grid split-grid">
        <SplitWorkspace ref="workspace" visible :flags="sessionFlags" :title-of="shownSessionTitle" :splittable="!adminViewing && !mobileViewport" />
        <RightPanel :mobile-card="mobileCard" :show-tasks="shownCard('tasks')" :show-memory="controls.memory" :show-speed="shownCard('speed')" :tasks-title="rightPanelTitle('tasks')" :memory-title="rightPanelTitle('memory')" :speed-title="rightPanelTitle('speed')" :tasks="mainView?.rightPanelTasks || EMPTY_TASKS" :quota="rightPanelQuota" :memory="state.memory" :speed="mainView?.state.modelSpeed || []" :speed-live="mainView?.state.modelSpeedLive || []" @close-card="closeMobileCard" @open-task="task => mainView?.openRightPanelTask(task)" @rotate-quota="rotateCpaQuota" />
        <template v-if="sideColumnsActive && rightPanelCards.length">
          <button v-if="sideColumnState.information.collapsed" type="button" class="column-rail column-rail-information" data-column-control="information" aria-label="展开信息栏" data-tooltip="展开信息栏" @pointerdown="sideColumns.begin('information', $event)" @click="sideColumns.expand('information')"><ChromeIcon name="left" /></button>
          <div v-else class="column-resize column-resize-information" data-column-control="information" role="separator" aria-orientation="vertical" aria-label="信息栏宽度" :aria-valuenow="sideColumns.valueOf('information')" :aria-valuemin="sideColumns.limits.information.min" :aria-valuemax="sideColumns.limits.information.max" tabindex="0" @pointerdown="sideColumns.begin('information', $event)" @dblclick="sideColumns.reset('information')" @keydown="sideColumns.keydown('information', $event)"></div>
        </template>
      </section>

    </main>
    <!-- Session manager, users and settings open over the chat: a centred dialog on wide screens, a full sheet on phones. -->
    <div v-if="state.activePanel !== 'chat'" class="page-modal-backdrop" @mousedown.self="returnToChat">
      <section ref="pageModal" class="page-modal" :class="`is-${state.activePanel}`" role="dialog" aria-modal="true" :aria-label="pageModalTitle" tabindex="-1">
        <button type="button" class="page-modal-close" :aria-label="`关闭${pageModalTitle}`" data-tooltip="关闭" @click="returnToChat"><ChromeIcon name="close" /></button>
        <template v-if="state.activePanel === 'sessions'">
          <div class="panel-page sessions-page">
            <!-- Title, search and batch controls stay in place while the list scrolls under them. -->
            <div class="sessions-page-top" :class="{ scrolled: sessionPageScrolled }">
              <div class="page-head sessions-page-head">
                <div>
                  <h2>{{ managerLabel }}管理</h2>
                </div>
                <div v-if="!adminViewing" class="sessions-head-actions">
                  <button type="button" class="page-icon-button session-batch-toggle" :class="{ active: sessionBatch.active }" :aria-pressed="sessionBatch.active" :data-tooltip="sessionBatch.active ? '退出批量删除' : '批量删除'" aria-label="批量删除" @click="toggleSessionBatch"><ChromeIcon name="select" /></button>
                  <button class="primary page-icon-button" :data-tooltip="`新建${managerLabel}`" :aria-label="`新建${managerLabel}`" @click="managerMode === 'butler' ? newButlerFromList() : newSession()"><ChromeIcon name="plus" /></button>
                </div>
              </div>
              <div class="session-toolbar">
                <label class="session-search" aria-label="搜索会话">
                  <input v-model="sessionSearch" type="search" placeholder="搜索标题或 ID" autocomplete="off" />
                </label>
                <span class="session-count">{{ sessionSearch.trim() || sessionBatchListBefore() !== undefined ? `${sessionTotal} / ${sessionTotalCount}` : `${sessionTotalCount} 个会话` }}</span>
              </div>
              <div v-if="sessionBatch.active && !adminViewing" class="session-batch-bar" role="toolbar" aria-label="批量删除">
                <div class="session-batch-modes" role="group" aria-label="选择方式">
                  <button type="button" :class="{ active: sessionBatch.mode === 'page' }" :aria-pressed="sessionBatch.mode === 'page'" @click="setSessionBatchMode('page')">按页选择</button>
                  <button type="button" :class="{ active: sessionBatch.mode === 'time' }" :aria-pressed="sessionBatch.mode === 'time'" @click="setSessionBatchMode('time')">按时间</button>
                </div>
                <template v-if="sessionBatch.mode === 'page'">
                  <label class="session-batch-check" :data-tooltip="pageSelection.all ? '取消本页' : '全选本页'">
                    <input type="checkbox" :checked="pageSelection.all" :indeterminate="pageSelection.some" :disabled="!selectablePageSessions.length || state.sessionsLoading" aria-label="全选本页" @change="togglePageSelection" />
                    <span>本页</span>
                  </label>
                  <span class="session-batch-count" aria-live="polite">已选 {{ sessionBatch.selected.length }}</span>
                  <button v-if="sessionBatch.selected.length" type="button" class="page-icon-button" data-tooltip="清除选择" aria-label="清除选择" @click="sessionBatch.selected = []"><ChromeIcon name="close" /></button>
                </template>
                <template v-else>
                  <div class="session-batch-ranges" role="group" aria-label="更新早于">
                    <ChromeIcon name="clock" class="session-batch-clock" />
                    <button v-for="range in SESSION_BATCH_RANGES" :key="range.value" type="button" :class="{ active: sessionBatch.range === range.value }" :aria-pressed="sessionBatch.range === range.value" @click="setSessionBatchRange(range.value)">{{ range.label }}</button>
                    <NeoDatePicker class="session-batch-date" :class="{ active: sessionBatch.range === 'date' }" data-tooltip="早于日期" :model-value="sessionBatch.date" :max="sessionBatchToday" aria-label="早于日期" placeholder="指定日期" @update:model-value="setSessionBatchDate" />
                  </div>
                  <span class="session-batch-count" aria-live="polite">{{ state.sessionsLoading ? '计算中' : `匹配 ${sessionTotal}` }}</span>
                </template>
                <button type="button" class="danger page-icon-button session-batch-delete" :disabled="!sessionBatchReady" :aria-busy="sessionBatch.busy" :data-tooltip="sessionBatch.mode === 'page' ? '删除所选会话' : '删除匹配的会话'" :aria-label="sessionBatch.mode === 'page' ? '删除所选会话' : '删除匹配的会话'" @click="deleteSessionBatch"><LoadingRing v-if="sessionBatch.busy" /><ChromeIcon v-else name="trash" /></button>
              </div>
            </div>
            <div class="page-body" @scroll.passive="sessionPageScrolled = $event.target.scrollTop > 0">
            <div v-if="state.sessionsLoading" class="empty-state" role="status" aria-label="正在加载会话"><LoadingRing /></div>
            <div v-else-if="!state.sessions.length" class="empty-state">{{ sessionSearch.trim() ? '没有匹配的会话' : '暂无会话' }}</div>
            <div v-else class="session-list">
              <article v-for="session in state.sessions" :key="`${session.ownerUsername || ''}:${session.sessionId}`" :class="['session-card', { current: isCurrentSession(session.sessionId), running: isRunningSession(session.sessionId), selected: sessionBatch.active && sessionBatch.mode === 'page' && sessionBatch.selected.includes(session.sessionId) }]">
                <label v-if="sessionBatch.active && sessionBatch.mode === 'page' && !adminViewing" class="session-select" :data-tooltip="sessionBatchBlock(session) || undefined">
                  <input type="checkbox" :checked="sessionBatch.selected.includes(session.sessionId)" :disabled="!!sessionBatchBlock(session)" :aria-label="`选择 ${displaySessionTitle(session)}`" @change="toggleSessionSelection(session)" />
                </label>
                <div class="session-card-main">
                  <div class="session-card-title" @contextmenu.prevent.stop="openSessionContext($event, session)" @keydown.shift.f10.prevent.stop="openSessionContext($event, session)" @keydown.f2.self.prevent="startRename(session, $event.currentTarget)" tabindex="0">
                    <SessionTitleEditor v-if="isRenaming(session)" :value="renaming.value" :placeholder="renaming.placeholder" :busy="renaming.busy" @commit="commitRename" @cancel="cancelRename" />
                    <strong v-else @dblclick="!adminViewing && startRename(session, $event.currentTarget)">{{ displaySessionTitle(session) }}</strong>
                    <span v-if="adminViewing" class="current-pill">{{ session.ownerUsername }}{{ session.ownerDeleted ? '（已删除）' : '' }}</span>
                    <span v-if="isCurrentSession(session.sessionId) && (!adminViewing || authState.adminOwnerUsername === session.ownerUsername)" class="current-pill">当前</span>
                    <span v-else-if="isRunningSession(session.sessionId)" class="live-pill">运行中</span>
                  </div>
                  <div class="session-card-meta">
                    <code :data-tooltip="session.sessionId">ID {{ session.sessionId }}</code>
                    <time :datetime="session.updatedAt || session.createdAt">更新于 {{ formatSessionTime(session.updatedAt || session.createdAt) }}</time>
                  </div>
                </div>
                <div class="session-actions">
                  <button class="page-icon-button" :disabled="sessionState.sessionResumeLoading || state.sessionsLoading" :data-tooltip="sessionState.pendingResumeSessionId === session.sessionId && sessionState.sessionResumeLoading ? '打开中' : '打开'" aria-label="打开会话" :aria-busy="sessionState.pendingResumeSessionId === session.sessionId && sessionState.sessionResumeLoading" @click="resumeSession(session)"><LoadingRing v-if="sessionState.pendingResumeSessionId === session.sessionId && sessionState.sessionResumeLoading" /><ChromeIcon v-else name="apply" /></button>
                  <button v-if="!adminViewing" class="page-icon-button" data-tooltip="重命名" aria-label="重命名会话" :disabled="isRenaming(session)" @click="startRename(session, $event.currentTarget)"><ChromeIcon name="edit" /></button>
                  <button v-if="!adminViewing" class="danger page-icon-button" data-tooltip="删除会话" aria-label="删除会话" :disabled="sessionState.sessionResumeLoading || state.sessionsLoading" @click="deleteSession(session.sessionId)"><ChromeIcon name="trash" /></button>
                </div>
              </article>
            </div>
            </div>
            <nav v-if="!state.sessionsLoading && sessionTotal && sessionTotalPages > 1" class="session-pagination" aria-label="会话分页">
              <button type="button" :disabled="sessionPage === 1" @click="loadSessionPage(sessionPage - 1)" data-tooltip="上一页" aria-label="上一页"><ChromeIcon name="back" /></button>
              <button
                v-for="page in sessionPageNumbers"
                :key="page"
                type="button"
                :class="{ active: page === sessionPage }"
                :aria-current="page === sessionPage ? 'page' : undefined"
                @click="page !== sessionPage && loadSessionPage(page)"
              >{{ page }}</button>
              <button type="button" :disabled="sessionPage === sessionTotalPages" @click="loadSessionPage(sessionPage + 1)" data-tooltip="下一页" aria-label="下一页"><ChromeIcon name="apply" /></button>
            </nav>
          </div>
        </template>

        <template v-else-if="adminViewing && state.activePanel === 'users'">
          <div class="panel-page sessions-page admin-users-page">
            <div class="page-head sessions-page-head">
              <div><h2>用户管理</h2></div>
            </div>
            <div class="page-body">
            <form class="admin-user-form" @submit.prevent="createManagedUser">
              <label>用户名<input v-model="adminUsername" maxlength="100" autocomplete="off" required /></label>
              <button class="primary page-icon-button" data-tooltip="创建普通用户" aria-label="创建普通用户" :disabled="state.adminUserBusy"><ChromeIcon name="plus" /></button>
            </form>
            <p v-if="state.adminUserError" class="admin-user-error" role="alert">{{ state.adminUserError }}</p>
            <div v-if="state.adminUsersLoading" class="empty-state" role="status" aria-label="正在加载用户"><LoadingRing /></div>
            <div v-else class="session-list admin-user-list">
              <article v-for="user in state.adminUsers" :key="user.username" class="session-card">
                <div class="session-card-main">
                  <div class="session-card-title"><strong>{{ user.username }}</strong><span class="current-pill">{{ user.role === 'admin' ? '超管' : '普通用户' }}</span></div>
                </div>
                <div class="session-actions"><button v-if="user.role !== 'admin'" class="danger page-icon-button" data-tooltip="删除账号" aria-label="删除账号" :disabled="state.adminUserBusy" @click="deleteManagedUser(user)"><ChromeIcon name="trash" /></button></div>
              </article>
            </div>
            </div>
          </div>
        </template>

        <template v-else-if="state.activePanel === 'settings'">
          <div class="panel-page settings-page" :class="{ 'is-fill': state.settingsPage === 'prompt' }">
            <AppearanceSettings v-if="state.settingsPage === 'appearance'" ref="appearanceEditor" :controller="appearance" :confirm="requestConfirmation" @back="state.settingsPage = ''" />
            <template v-else-if="canConfigureModel && state.settingsPage === 'prompt'">
              <div class="page-head settings-page-head">
                <div class="settings-subpage-title">
                  <button type="button" class="settings-icon-button" data-tooltip="返回全局配置" aria-label="返回全局配置" @click="navigateSettings('')"><ChromeIcon name="back" /></button>
                  <h2>提示词</h2>
                </div>
              </div>
              <PromptConfigEditor :endpoint="appUrl('/api/prompt-config')" :confirm="requestConfirmation" @saved="onPromptConfigSaved" />
            </template>
            <template v-else-if="['model', 'cpa', 'tools', 'plugins'].includes(state.settingsPage)">
              <div class="page-head settings-page-head">
                <div class="settings-subpage-title">
                  <button type="button" class="settings-icon-button" data-tooltip="返回全局配置" aria-label="返回全局配置" @click="navigateSettings('')"><ChromeIcon name="back" /></button>
                  <h2 tabindex="-1">{{ settingsTitles[state.settingsPage] }}</h2>
                </div>
                <!-- Page-level actions live on the title row; the model page teleports its own here. -->
                <div id="settings-head-actions" class="settings-head-actions">
                  <SettingsSaveButton v-if="state.settingsPage === 'cpa'" form="settings-cpa-form" label="保存 CPA 配置" :busy="state.cpaSaving" :disabled="!state.cpaConfig.loaded" />
                  <SettingsSaveButton v-if="state.settingsPage === 'tools'" form="settings-tools-form" label="保存全局工具" :busy="state.globalTools.loading" :disabled="sessionState.busy" />
                  <SettingsSaveButton v-if="state.settingsPage === 'plugins'" form="settings-plugins-form" label="保存全局插件" :busy="state.globalPlugins.loading" :disabled="state.globalPlugins.locked" />
                </div>
              </div>

              <div class="settings-form page-body">
              <ModelSettings v-if="state.settingsPage === 'model'" head-actions :endpoint="runtimeUrl('/api/model-settings')" @applied="fetchState()" @metadata-saved="fetchState()" />

              <form v-if="state.settingsPage === 'cpa'" id="settings-cpa-form" class="settings-card settings-cpa-card" aria-label="CPA 配置" @submit.prevent="saveCpaConfig">
                <div class="settings-field-grid">
                  <label class="settings-field">
                    <span>URL</span>
                    <input v-model="state.cpaConfig.url" :disabled="state.cpaSaving || !state.cpaConfig.loaded" type="text" placeholder="http://127.0.0.1:8317" autocomplete="off" />
                  </label>
                  <label class="settings-field">
                    <span>管理密码</span>
                    <input v-model="state.cpaConfig.password" :disabled="state.cpaSaving || !state.cpaConfig.loaded" type="password" placeholder="请输入管理密码" autocomplete="new-password" />
                  </label>
                </div>
              </form>

              <form v-if="state.settingsPage === 'tools'" id="settings-tools-form" class="settings-card settings-tools-card" aria-label="全局工具" @submit.prevent="saveGlobalTools">
                <div class="plugin-settings-list">
                  <label v-for="tool in state.globalTools.items" :key="tool.name" class="plugin-settings-row">
                    <!-- Built-in is the default; only a plugin or external source is worth saying. -->
                    <span><strong><code>{{ tool.name }}</code></strong><small v-if="tool.source === 'plugin' || tool.source === 'external'">{{ tool.source === 'plugin' ? `${tool.pluginName || tool.pluginId}` : '外部工具' }}</small></span>
                    <span class="plugin-toggle">
                      <input v-model="tool.configuredEnabled" :disabled="sessionState.busy || state.globalTools.loading" type="checkbox" :aria-label="tool.name" />
                      <span aria-hidden="true"></span>
                    </span>
                  </label>
                </div>
              </form>

              <form v-if="state.settingsPage === 'plugins'" id="settings-plugins-form" class="settings-card settings-plugins-card" aria-label="全局插件" @submit.prevent="saveGlobalPlugins">
                <div class="plugin-settings-list">
                  <div v-for="plugin in state.globalPlugins.items" :key="plugin.id" class="plugin-settings-row" :class="{ 'has-action': state.globalPlugins.installationSupported }">
                    <span><strong>{{ plugin.name }}</strong><small>{{ plugin.tools.length }} 个工具</small></span>
                    <span class="plugin-toggle">
                      <input v-model="plugin.configuredEnabled" type="checkbox" :disabled="state.globalPlugins.locked || state.globalPlugins.loading" :aria-label="plugin.name" />
                      <span aria-hidden="true"></span>
                    </span>
                  <button v-if="state.globalPlugins.installationSupported" type="button" class="settings-icon-button plugin-uninstall" :data-tooltip="'卸载 ' + plugin.name" :aria-label="'卸载 ' + plugin.name" :disabled="state.globalPlugins.locked || state.globalPlugins.loading" @click="uninstallPlugin(plugin)"><ChromeIcon name="trash" /></button>
                  </div>
                </div>
              </form>
              </div>
            </template>
            <template v-else>
              <div class="page-head settings-page-head"><h2 tabindex="-1">全局配置</h2></div>
              <div class="page-body">
              <nav class="settings-form settings-index" aria-label="配置分类">
                <button v-for="(title, page) in settingsTitles" :key="page" type="button" class="settings-prompt-entry" :data-settings-page="page" @click="navigateSettings(page)">
                  <strong>{{ title }}</strong><span aria-hidden="true">›</span>
                </button>
              </nav>
              </div>
            </template>
          </div>
        </template>

        <template v-else>
          <div class="panel-page">
            <h2>运行时能力</h2>
            <div class="capability-grid">
              <div v-for="item in ['流式模型循环', '工具执行', '上下文指标', '会话恢复', '后台代理', '登录配置', '图片附件', 'Markdown 输出']" :key="item" class="capability-card">{{ item }}</div>
            </div>
          </div>
        </template>
      </section>
    </div>

    <div v-if="state.toast" class="toast">{{ state.toast }}</div>
  </div>

  <Teleport to="body">
    <div
      v-if="state.coreVersion"
      :class="['core-version', { celebrating: state.coreEasterEgg }]"
      role="button"
      tabindex="0"
      :data-tooltip="`内核版本 ${state.coreVersion}`"
      @click="triggerCoreEasterEgg"
      @keydown.enter.prevent="triggerCoreEasterEgg"
      @keydown.space.prevent="triggerCoreEasterEgg"
    >
      <span class="core-version-spark spark-a" aria-hidden="true"></span>
      <span class="core-version-spark spark-b" aria-hidden="true"></span>
      <span class="core-version-spark spark-c" aria-hidden="true"></span>
      <span>内核版本 {{ state.coreVersion }}</span>
    </div>
  </Teleport>


  <Teleport to="body">
    <div v-if="state.confirmDialog.open" class="confirm-dialog-backdrop" @click.self="resolveConfirmation(false)">
      <section class="confirm-dialog" role="alertdialog" aria-modal="true" :aria-label="state.confirmDialog.title">
        <div :class="['confirm-dialog-icon', `tone-${state.confirmDialog.tone}`]" aria-hidden="true">!</div>
        <div class="confirm-dialog-content">
          <h3>{{ state.confirmDialog.title }}</h3>
          <p>{{ state.confirmDialog.message }}</p>
          <input v-if="state.confirmDialog.input" v-model="state.confirmDialog.value" class="confirm-dialog-input" type="text" spellcheck="false" autofocus :aria-label="state.confirmDialog.input.label || state.confirmDialog.title" :placeholder="state.confirmDialog.input.placeholder" @keydown.enter.prevent="resolveConfirmation(true)" />
        </div>
        <div class="confirm-dialog-actions">
          <button type="button" class="ghost" @click="resolveConfirmation(false)">{{ state.confirmDialog.cancelLabel }}</button>
          <button type="button" :class="['primary', { danger: state.confirmDialog.tone === 'danger' }]" @click="resolveConfirmation(true)">{{ state.confirmDialog.confirmLabel }}</button>
        </div>
      </section>
    </div>
  </Teleport>


  <TextContextMenu @notify="notify" />
  <SessionContextMenu v-if="sessionContextTarget" :target="sessionContextTarget" :variant="sessionContextTarget.variant || 'menu'" :disabled-reason="sessionContextReason" :flaggable="!adminViewing" :renamable="!adminViewing" :split-reason="splitReason(sessionContextTarget.session)" :projects="quickProjects" :pinnable="!adminViewing" @pin="setSessionPinned" @move="moveSessionToProject" @new-project="(session, anchor) => openNewProject(anchor, session)" @close="sessionContextTarget = null" @delete="deleteSession" @split="openSessionBeside" @flag="setSessionFlag" @rename="startRename" />
  <ActionMenu :target="projectMenu" :items="PROJECT_MENU_ITEMS" label="项目操作" @close="projectMenu = null" @select="chooseProjectAction" />
  <NewProjectDialog v-if="newProjectRequest" :key="newProjectRequest.key" :anchor="newProjectRequest.anchor" :pick="pickProjectDirectory" :create="createProject" @created="projectCreated" @close="newProjectRequest = null" />
  <SessionTitleEditor v-if="renaming?.anchor" :key="renaming.key" :anchor="renaming.anchor" :value="renaming.value" :placeholder="renaming.placeholder" :busy="renaming.busy" @commit="commitRename" @cancel="cancelRename" />
</template>
