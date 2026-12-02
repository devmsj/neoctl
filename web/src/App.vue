<script setup>
import "./rows-history.css"
import { createTranscriptHistory } from "./transcript-history.mjs"
import "./appearance.css"
import AppearanceSettings from "./components/AppearanceSettings.vue"
import { createAppearanceController } from "./appearance-controller.mjs"
import { reconcileActivitySnapshot, runtimeActivitySignal, terminalObservation, referencedImages } from "./tool-runtime-observation.mjs"
import { applyActivityInput } from "./tool-input-changes.mjs"
import ToolActivityRow from "./components/ToolActivityRow.vue"
import ToolTurnConnector from "./components/ToolTurnConnector.vue"
import { useToolConnections } from './tool-concurrency.mjs'
import ToolActivityIcon from "./components/ToolActivityIcon.vue"
import ToolObservation from "./components/ToolObservation.vue"
import ProcessFoldRow from "./components/ProcessFoldRow.vue"
import ObservationFeed from "./components/ObservationFeed.vue"
import { useTranscriptMode, createProcessFolder, isProcessLine } from "./transcript-mode.mjs"
import { isActivityLine, agentObservation } from "./tool-activity.mjs"
import { useToolObservation, hasUnansweredToolActivity } from "./use-tool-observation.mjs"
import { createRuntimeLines, indexRuntimeTasks } from './runtime-lines.mjs'
import { createTranscriptLookup } from './transcript-lookup.mjs'
import { composerRunAction } from './run-control.mjs'
import { createComposerDrafts, composerDraftKey, labelAttachments, PENDING_NEW_SESSION } from './composer-drafts.mjs'
import { executionLabel } from './execution-label.mjs'
import { retrySecondsRemaining } from './retry-countdown.mjs'
import './retry-countdown.css'
import { authState, authStorageSuffix, isIsolationAdmin } from './auth-state.mjs'
import { appFetch, appUrl } from './app-url.mjs'
import { createDemoTrigger } from './demo-trigger.js'
import { isDesktop, resourceActionTitle, openResource, openExternalLink } from './local-resources.mjs'
import { imageFileType } from './attachment-input.mjs'
import { connectDesktopFileDrops } from './desktop-file-drop.mjs'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { marked } from './markdown.mjs'
import { renderMath } from './math-markdown.mjs'
import TerminalOutputReader from './TerminalOutputReader.vue'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/vue-virtual'
import ChromeIcon from './components/ChromeIcon.vue'
import CompactionModelView from './components/CompactionModelView.vue'
import AgentCommCard from './components/AgentCommCard.vue'
import ReasoningSlider from './components/ReasoningSlider.vue'
import LoadingRing from './components/LoadingRing.vue'
import SessionQuickList from './components/SessionQuickList.vue'
import ControlVisibility from './components/ControlVisibility.vue'
import { useControlVisibility } from './control-visibility.mjs'
import SidebarActions from './components/SidebarActions.vue'
import SessionContextMenu from './components/SessionContextMenu.vue'
import TextContextMenu from './components/TextContextMenu.vue'
import SystemNotice from './components/SystemNotice.vue'
import SettingsSaveButton from './components/SettingsSaveButton.vue'
import TaskStatusIcon from './components/TaskStatusIcon.vue'
import AgentTreeIcon from './components/AgentTreeIcon.vue'
import RightPanel from './components/RightPanel.vue'
import { stableComputed } from './stable-view.mjs'
import { highlightSource, normalizeCodeLanguage } from './code-highlight.mjs'
import NeoSelect from './components/NeoSelect.vue'
import ModelSettings from './components/ModelSettings.vue'
import FrameworkFeedbackList from './components/FrameworkFeedbackList.vue'
import PromptConfigEditor from './components/PromptConfigEditor.vue'
import StreamingMarkdown from './components/StreamingMarkdown.vue'
import ElapsedClock from './components/ElapsedClock.vue'
import FlipStatusText from './components/FlipStatusText.vue'
// 撒粉暂时停用，组件源码保留以便恢复。
// import DustStatusText from './components/DustStatusText.vue'
import { createTranscriptFollow } from './transcript-follow.mjs'
import { formatDuration, receiveTimings, timingElapsedMs, executionElapsedMs } from './core-timing.mjs'
import CwdTreeNode from './components/CwdTreeNode.vue'
import { agentTaskResult, callStatus } from './agent-task-presentation.mjs'
import { formatModelDisplay } from './composer-presentation.mjs'
import ExecutionSignal from './components/ExecutionSignal.vue'
import { executionSignal } from './execution-signal.mjs'
import { createUploadProgress } from './upload-progress.mjs'
import { uploadFileChunks } from './chunk-upload.mjs'
import { createOriginalDimensions, originalDimensionFacts } from './image-original-dimensions.mjs'
import { originalImageResource, generatedImageMetadata, alphaChannelLabel } from './image-result-metadata.mjs'

const composerActionPending = ref(false)
const adminViewing = computed(isIsolationAdmin)
const canConfigureModel = computed(() => !authState.isolation || adminViewing.value)

const IMAGE_MAX_EDGE = 2048
const IMAGE_MAX_BYTES = 1_800_000
const IMAGE_MIN_QUALITY = 0.62
const SESSION_PAGE_SIZE = 10
const SESSION_PLUGIN_MODE_OPTIONS = [
  { value: 'inherit', label: '跟随全局' },
  { value: 'enabled', label: '启用' },
  { value: 'disabled', label: '关闭' },
]
// Kept only to hide hints already persisted by older web clients. New requests never append them.
const LEGACY_IMAGE_GENERATION_HINT = 'System hint: if the user is asking you to draw, render, create, generate, or illustrate a new image, you must call the image2 tool with mode=generate instead of replying with text-only description. After the tool returns images, continue the response normally so the UI can display them in the conversation.'
const LEGACY_IMAGE_OPERATION_HINT = 'System hint: the user attached an image. If this request involves image editing, modification, redraw, background replacement, style transfer, repair, object removal, or localized changes, you must call the image2 tool with mode=edit and use the attached or most recent image as the source image. Image operations may take a while, so wait up to 10 minutes by default unless the tool returns an error or the user interrupts.'
const LEGACY_DOWNLOAD_EXPOSURE_HINT = 'System hint from web UI: if your final answer produces, creates, modifies, exports, packages, or identifies local files that the user should receive, you must call the expose_downloads tool with all relevant absolute file paths before your final textual response. Do not paste absolute paths as the primary delivery method; expose them as browser downloads.'
const ATTACHMENT_MANIFEST_START = '<<ATTACHMENT_MANIFEST>>'
const ATTACHMENT_MANIFEST_END = '<</ATTACHMENT_MANIFEST>>'
const PANEL_LABELS = {
  chat: '对话工作台',
  sessions: '会话管理',
  users: '用户管理',
  tools: '运行时能力',
  settings: '全局配置',
}
const LINE_TITLE_LABELS = {
  Assistant: '助手',
  You: '你',
  User: '你',
  System: '系统',
  'Context compaction': '上下文压缩',
  Config: '配置',
  Reasoning: '思考',
  'Runtime tool': '运行时工具',
  multi_tool_use: '并行执行工具',
  '文件下载': '文件下载',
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
const ACTION_ERROR_MESSAGES = {
  INVALID_REQUEST: '请求参数无效',
  SESSION_ACTIVE: '当前会话不能删除，请先切换到其他会话',
  SESSION_RUNNING: '运行中的会话不能删除，请等待运行结束',
  SESSION_NOT_FOUND: '会话不存在或已被删除',
  SESSION_RESUME_FAILED: '打开会话失败',
  RUNTIME_UNAVAILABLE: '核心连接暂时不可用，请稍后重试',
  SESSION_CREATE_FAILED: '新建会话失败',
  SESSION_DELETE_FAILED: '删除会话失败',
  PLUGIN_UPDATE_BLOCKED: '模型回答期间不能修改会话插件',
  PLUGIN_NOT_CONFIGURED: '插件功能未配置',
  PLUGIN_INVALID: '插件配置无效',
  PLUGIN_UPDATE_FAILED: '插件配置更新失败',
  PLUGINS_LOCKED: '插件配置已由环境变量锁定',
  TOOL_UPDATE_BLOCKED: '模型回答期间不能修改会话工具',
  TOOL_NOT_CONFIGURED: '工具配置功能未启用',
  TOOL_INVALID: '工具配置无效',
  TOOL_UPDATE_FAILED: '工具配置更新失败',
  PROMPT_UPDATE_FAILED: '提示词更新失败',
  PROMPT_INVALID: '提示词内容无效',
  FAST_MODE_UPDATE_FAILED: '快速模式切换失败',
  CONTEXT_WINDOW_UPDATE_BLOCKED: '回答期间不能调整上下文窗口',
  CONTEXT_WINDOW_INVALID: '请输入大于 0 的整数',
  CONTEXT_WINDOW_UPDATE_FAILED: '上下文窗口调整失败',
  CWD_NOT_CONFIGURED: '当前运行时不支持工作目录切换',
  CWD_INVALID: '路径不存在或不可访问',
  CWD_UPDATE_BLOCKED: '模型回答期间不能切换工作目录',
  CWD_UPDATE_FAILED: '工作目录切换失败',
  CWD_CREATE_FAILED: '文件夹新建失败',
  CWD_DELETE_FAILED: '只能删除空文件夹，且不能删除当前目录或其上级目录',
  LOGIN_INVALID: '模型配置无效',
  LOGIN_SAVE_FAILED: '模型配置保存失败',
  API_NOT_FOUND: '当前运行时不支持此功能，请重启服务',
  WEB_REQUEST_FAILED: '请求处理失败',
}
const CPA_PASSWORD_MASK = '••••••••••••••••••'
const ADMIN_OWNER_STORAGE_KEY = 'neoctl-web.adminOwnerUsername'
if (isIsolationAdmin()) authState.adminOwnerUsername = sessionStorage.getItem(ADMIN_OWNER_STORAGE_KEY) || ''
const RUNTIME_TAB_ID_KEY = 'neoctl-web.tabId' + authStorageSuffix()
const RUNTIME_SESSION_ID_KEY = 'neoctl-web.sessionId' + authStorageSuffix()
const THEME_STORAGE_KEY = 'neoctl-web.theme' + authStorageSuffix()
const CLIENT_REVISION_STORAGE_KEY = 'neoctl-web.clientRevision'
const CLIENT_RELOAD_STORAGE_KEY = 'neoctl-web.clientReloadRequest'
const CLIENT_RELOAD_QUERY_KEY = '__neo_reload'
const MESSAGE_VIRTUAL_ESTIMATED_HEIGHT = 112
let runtimeTabId = getOrCreateRuntimeTabId()
let runtimeSessionId = sessionStorage.getItem(RUNTIME_SESSION_ID_KEY) || ''
let allowRuntimeSessionChange = !runtimeSessionId
let runtimeSessionRepairing = false

const DEFAULT_APP_PROMPT_LIBRARY = []

function createEmptyPromptDraft() {
  return {
    id: '',
    title: '',
    content: '',
    usage: '',
  }
}

function clonePromptItem(item) {
  return { ...item }
}

function normalizePromptItem(item) {
  if (!item || typeof item !== 'object') return null
  const title = String(item.title || '').trim()
  const content = String(item.content || '').trim()
  if (!title || !content) return null
  return {
    id: String(item.id || createPromptId()).trim(),
    title,
    content,
    usage: String(item.usage || '').trim(),
  }
}

function createPromptId() {
  return `prompt-${Math.random().toString(36).slice(2, 10)}`
}

function getOrCreateRuntimeTabId() {
  let id = sessionStorage.getItem(RUNTIME_TAB_ID_KEY)
  if (!id) {
    id = randomRuntimeId()
    sessionStorage.setItem(RUNTIME_TAB_ID_KEY, id)
  }
  return id
}

function randomRuntimeId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  const bytes = new Uint8Array(16)
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, '0'))
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`
}

function runtimeUrl(url) {
  const target = new URL(url, window.location.origin)
  target.searchParams.set('tabId', runtimeTabId)
  if (runtimeSessionId) target.searchParams.set('sessionId', runtimeSessionId)
  // Observing a subagent: its view is read from the same endpoints; input endpoints carry the
  // marker too so the runtime rejects anything sent from a read-only view.
  if (agentView.taskId && OBSERVED_VIEW_PATH.test(target.pathname)) target.searchParams.set('observe', agentView.taskId)
  return appUrl(`${target.pathname}${target.search}${target.hash}`)
}
const OBSERVED_VIEW_PATH = /^\/(?:events|api\/(?:state|history|submit|submit-now|queue\/[a-z-]+|run\/[a-z-]+))$/
/** Which agent the transcript shows: '' is the main agent; otherwise a subagent task (read-only). */
const agentView = reactive({ taskId: '', switching: false, entering: false, menuOpen: false, menuX: 0, menuY: 0 })

function rememberRuntimeSession(session, force = false) {
  const sessionId = session?.sessionId || ''
  if (!sessionId || sessionId === runtimeSessionId) return
  if (!force && !allowRuntimeSessionChange && runtimeSessionId) return
  runtimeSessionId = sessionId
  allowRuntimeSessionChange = false
  sessionStorage.setItem(RUNTIME_SESSION_ID_KEY, sessionId)
}

const runtimeLines = createRuntimeLines()
const state = reactive({
  connected: false,
  connecting: true,
  coreVersion: '',
  coreEasterEgg: false,
  lines: runtimeLines.lines,
  /** Set while the transcript shows a subagent (read-only): { taskId, agentId, agentType, description, status }. */
  observing: undefined,
  status: { phase: 'ready', streamedOutputTokens: 0 },
  appPrompt: { hasActivePrompt: false, activePrompt: undefined },
  runtimeContext: undefined,
  runtimeContextLoading: true,
  runtimeContextError: '',
  runtimeContextModal: '',
  runtimeContextDetail: undefined,
  settingsPage: '',
  projectContextOpen: false,
  projectContextDocument: undefined,
  globalPlugins: { items: [], locked: false, restartRequired: false, installationSupported: false, loading: false },
  sessionPlugins: { items: [], busy: false, loading: false },
  globalTools: { items: [], loading: false },
  sessionTools: { items: [], busy: false, loading: false },
  fastMode: false,
  fastModeMutating: false,
  fastModeDraft: false,
  pendingSessionSettings: {},
  compactSaving: false,
  modelModalOpen: false,
  modelDraft: '',
  reasoningDraft: 'high',
  modelSearch: '',
  modelError: '',
  modelSaving: false,
  contextWindowModalOpen: false,
  contextWindowDraft: '',
  contextWindowError: '',
  contextWindowSaving: false,
  busy: false,
  runControl: { state: 'idle', canPause: false, canResume: false },
  demoMode: false,
  queuedInput: undefined,
  queuedAttachments: [],
  backgroundTaskCount: 0,
  backgroundTasks: [],
  agentTaskHistory: [],
  terminalTaskHistory: [],
  // While observing a subagent: that agent's own background terminals (running / finished).
  observedBackgroundTasks: [],
  observedTerminalTaskHistory: [],
  backgroundSessionRunCount: 0,
  runningSessionIds: [],
  session: undefined,
  modelSettings: undefined,
  cwd: '',
  workspaceScope: { open: false, paths: [], loading: false, mutating: false, error: '' },
  cwdPicker: {
    open: false,
    cwd: '',
    parent: '',
    home: '',
    entries: [],
    locations: [],
    treeRoots: [],
    treeChildren: {},
    treeExpanded: {},
    selectedPath: '',
    selectionExplicit: false,
    input: '',
    loading: false,
    mutating: false,
    error: '',
  },
  sessionsLoading: false,
  sessionResumeLoading: false,
  pendingResumeSessionId: '',
  catalog: { commands: [], modelIds: [], reasoning: [] },
  interactive: {},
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
  modelSpeed: [],
  modelSpeedLive: [],
  activePanel: 'chat',
  toolDetailLineId: undefined,
  expandedToolGroups: {},
  compactionDetailLineId: undefined,
  backgroundTaskDetail: undefined,
  imagePreview: undefined,
  confirmDialog: {
    open: false,
    title: '',
    message: '',
    confirmLabel: '确认',
    cancelLabel: '取消',
    tone: 'warning',
  },
  promptLibrary: [],
  promptLibraryLoading: true,
  promptManagerOpen: false,
  selectedPromptId: '',
  composerDropActive: false,
  composerDropMode: 'prompt',
  attachments: [],
  uploadingFiles: false,
  uploadProgress: 0,
  messageImagePreviews: [],
  coreToolTimings: [],
  coreQueryTiming: undefined,
  timingTick: performance.now(),
  clockTick: Date.now(),
  composerMetrics: {
    context: { display: 0, target: 0, bump: 0, initialized: false },
    inputTokens: { display: 0, target: 0, bump: 0, initialized: false },
    outputTokens: { display: 0, target: 0, bump: 0, initialized: false },
  },
  toast: '',
})

const input = ref('')
// Unsent text/attachments follow their session; swapped only on user-initiated session switches.
const composerDrafts = createComposerDrafts()
function currentComposerDraftKey() {
  return composerDraftKey(state.session?.sessionId, adminViewing.value ? authState.adminOwnerUsername : '')
}
function switchComposerDraft(key) {
  const next = composerDrafts.switchTo(key, { text: input.value, attachments: state.attachments })
  if (!next) return
  input.value = next.text
  state.attachments = next.attachments
  void nextTick(() => { if (next.text) autosize(); else resetComposerHeight() })
}
const sessionSearch = ref('')
const sessionPage = ref(1)
const quickListRevision = ref(0)
const quickPendingKey = ref('')
let sessionOpenVersion = 0, sessionOpenController
// The sidebar renders independently of the transcript: every state sync replaces
// state.session, so hand the list only the fields it shows and keep the same
// object while they are unchanged (no sidebar re-render per streaming sync).
const QUICK_SESSION_FIELDS = ['sessionId', 'title', 'updatedAt', 'createdAt', 'ownerUsername']
const quickCurrentSession = computed((previous) => {
  if (!state.session?.sessionId) return null
  const next = {
    sessionId: state.session.sessionId, title: currentTitle.value,
    updatedAt: state.session.updatedAt, createdAt: state.session.createdAt,
    ownerUsername: adminViewing.value ? authState.adminOwnerUsername : state.session.ownerUsername,
  }
  return previous && QUICK_SESSION_FIELDS.every(field => previous[field] === next[field]) ? previous : next
})
async function loadQuickPage({ page, pageSize, q, signal }) {
  const url = new URL(adminViewing.value ? '/api/admin/sessions' : runtimeUrl('/api/sessions'), location.href)
  url.searchParams.set('page', String(page)); url.searchParams.set('pageSize', String(pageSize))
  if (q) url.searchParams.set('q', q)
  const response = await appFetch(url.pathname + url.search, { signal })
  const body = await response.json()
  if (!response.ok || body.error) throw requestError(body, response.status)
  return body
}
function openQuickSession(session) { return resumeSession(session, { quick: true }) }

const sessionTotal = ref(0)
const sessionTotalCount = ref(0)
let sessionListRequest = 0
let sessionSearchTimer
let sessionListAbort
const adminUsername = ref('')
const theme = ref(resolveInitialTheme())
const composer = ref(null)
const composerForm = ref(null)
let disconnectDesktopFileDrops
const fileInput = ref(null)
const transcript = ref(null)
const messageList = ref(null)
const backgroundTaskOutput = ref(null)
const mobileMenu = ref(null)
const mobileCard = ref('')
const { controls, reset: resetControls } = useControlVisibility(notify)
const controlsOpen = ref(false)
function toggleControls() { closeMobileMenu(); controlsOpen.value = !controlsOpen.value }
function changeControl(key, value) { controls[key] = value }
const rightPanelCards = computed(() => [
  { id: 'tasks', title: '后台任务' },
  ...(currentCpaQuota.value ? [{ id: 'quota', title: '周额度' }] : []),
  { id: 'memory', title: '服务端内存' },
  { id: 'speed', title: '模型速度' },
].filter(card => controls[card.id]))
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
const promptDraft = reactive(createEmptyPromptDraft())
const draggingPromptId = ref('')
const sortingPromptId = ref('')
const promptSortTargetId = ref('')
const promptSortPosition = ref('before')
let es
let toastTimer
const transcriptFollow = createTranscriptFollow({ getElement: () => transcript.value })
const historyStatus = ref({ hasMore: false, loading: false, error: '' })
const transcriptHistory = createTranscriptHistory({
  changed: value => { historyStatus.value = value },
  fetchPage: async ({ sessionId, before, epoch, signal }) => {
    const url = new URL(runtimeUrl('/api/history'), location.href)
    url.searchParams.set('sessionId', sessionId)
    url.searchParams.set('before', String(before)); url.searchParams.set('epoch', epoch)
    const response = await fetch(url, { signal })
    const body = await response.json()
    if (!response.ok || body.error) throw new Error(body.error || '加载历史失败')
    return body
  },
})
let historyInserting = false
async function loadEarlierHistory() {
  if (historyInserting || !historyStatus.value.hasMore) return
  historyInserting = true
  const sessionId = state.session?.sessionId
  try {
    const rows = await transcriptHistory.take()
    if (state.session?.sessionId !== sessionId) return
    if (!rows.length) {
      if (historyStatus.value.hasMore && !historyStatus.value.error) requestAnimationFrame(() => loadEarlierHistory())
      return
    }
    const scroller = transcript.value
    if (!scroller) return
    const anchor = messageVirtualizer.value.getVirtualItems().find(item => item.end > scroller.scrollTop)
    const anchorId = anchor ? visibleLines.value[anchor.index]?.id : undefined
    const delta = anchor ? scroller.scrollTop - anchor.start : 0
    const anchorElement = [...scroller.querySelectorAll('.virtual-message-row')].find(row => row.dataset.lineId === String(anchorId))
    const anchorY = anchorElement?.getBoundingClientRect().top
    const wasFollowing = transcriptFollow.following
    let interrupted = false
    const interruptAnchor = () => { interrupted = true }
    for (const event of ['wheel', 'touchmove', 'keydown', 'pointerdown']) scroller.addEventListener(event, interruptAnchor, { passive: true })
    pendingMessageResizes.value++
    try {
      runtimeLines.replace([...rows, ...state.lines])
      syncMessageImagePreviewsFromLines(rows)
      await nextTick()
      if (!wasFollowing && anchorId !== undefined) {
        const index = visibleLines.value.findIndex(line => line.id === anchorId)
        if (index >= 0) {
          const target = messageVirtualizer.value.getOffsetForIndex(index, 'start')
          if (target) scroller.scrollTop = target[0] + delta
          // Prepending exposes unmeasured rows. Retain the actual reading position after
          // Vue layout and ResizeObserver have replaced their estimates (not only before).
          for (let frame = 0; frame < 4; frame++) {
            await new Promise(resolve => requestAnimationFrame(resolve))
            if (interrupted || state.session?.sessionId !== sessionId || anchorY === undefined) break
            const row = [...scroller.querySelectorAll('.virtual-message-row')].find(row => row.dataset.lineId === String(anchorId))
            if (row) scroller.scrollTop += row.getBoundingClientRect().top - anchorY
          }
        }
      } else if (wasFollowing) scheduleTranscriptScrollBottom()
    } finally {
      pendingMessageResizes.value--
      for (const event of ['wheel', 'touchmove', 'keydown', 'pointerdown']) scroller.removeEventListener(event, interruptAnchor)
    }
    void transcriptHistory.prefetch().then(() => {
      const el = transcript.value
      if (el && el.scrollHeight <= el.clientHeight + 1 && historyStatus.value.hasMore && !historyStatus.value.error) void loadEarlierHistory()
    })
  } finally { historyInserting = false }
}
function onTranscriptHistoryScroll() {
  const el = transcript.value
  if (!el || !historyStatus.value.hasMore || transcriptFollow.following) return
  if (el.scrollTop < el.clientHeight * 5) void transcriptHistory.prefetch()
  if (el.scrollTop < el.clientHeight * 2) void loadEarlierHistory()
}
let syncRaf = 0
let lineTextRaf = 0
let pendingSyncPayload
let hasReceivedEventSync = false
let acceptingObservationFallback = false
let clockTimer
let cpaStateTimer
let memoryStateTimer
let metricsRaf = 0
let fastModeMutationQueue = Promise.resolve()
let fastModeMutationVersion = 0
let fastModeServerRevision = 0
let fastModeFallbackRevision = -1
let fastModeNotifiedRevision = -1
let sessionSettingsEpoch = 0
let sessionSettingsSyncRevision = 0
let settingsReturnFocus
let previousBackgroundTaskStatuses = new Map()
let confirmDialogResolver
let clientReloading = false
let coreEasterEggTimer
let virtualLayoutResizeObserver

removeClientReloadQuery()
const renderedLineCache = new Map()
const pendingLineText = new Map()
const virtualScrollMargin = ref(0)
const BACKGROUND_TASK_OUTPUT_MAX_CHARS = 40_000

const liveImageCreateLine = computed(() => [...(state.lines || [])].reverse().find((line) => isImageCreateLiveLine(line)) || null)
const phaseLabel = computed(() => phaseText(state.status?.phase))
const compactButtonLabel = computed(() => state.status?.phase === 'compacting' ? '正在压缩上下文'
  : state.compactSaving ? (state.busy ? '正在安排压缩' : '正在压缩上下文')
  : state.pendingSessionSettings.compact ? '已安排压缩' : '压缩会话')
const compactionLabel = computed(() => {
  const detail = String(state.status?.detail || '')
  if (/autocompact/.test(detail)) return '自动压缩上下文'
  if (/reactive_compact/.test(detail)) return '上下文超限，正在压缩'
  if (/purecompact|pure compact/.test(detail)) return '精简上下文'
  return '压缩上下文'
})
const exactPhaseLabel = computed(() => {
  if (state.status?.phase === 'compacting') return compactionLabel.value
  if (liveImageCreateLine.value) {
    return isImageCreatePendingReplacementLine(liveImageCreateLine.value) ? '整理图片结果' : '图片生成中'
  }
  if (state.status?.phase === 'running_tools') {
    const tool = state.status?.currentTool
    if (String(tool?.name || '').toLowerCase() === 'image_create') return '图片生成中'
    if (tool?.name) return `调用 ${tool.name}${tool.kind ? `（${tool.kind}）` : ''}`
  }
  return phaseLabel.value
})

const active = computed(() => !state.runControl.canResume && state.runControl.state !== 'resuming' && isActivePhase(state.status?.phase))
const showTranscriptLoading = computed(() => active.value || state.busy || state.runControl.canResume || state.runControl.state === 'resuming' || state.sessionResumeLoading || state.compactSaving)
const showFinishedClock = computed(() => !showTranscriptLoading.value && !state.busy && state.coreQueryTiming?.status === 'finished' && !!formatDuration(transcriptElapsedMs.value))
const retrySeconds = computed(() => retrySecondsRemaining(state.status?.retryCooldownUntil, state.clockTick, { connected: state.connected, paused: state.runControl.canResume, busy: state.busy || active.value }))
const transcriptLoadingLabel = computed(() => executionLabel({
  loading: state.sessionResumeLoading, runState: state.runControl.state, phase: state.status?.phase,
  compactSaving: state.compactSaving, busy: state.busy,
  image: !!liveImageCreateLine.value,
  imagePending: !!liveImageCreateLine.value && isImageCreatePendingReplacementLine(liveImageCreateLine.value),
  imageQueued: !!liveImageCreateLine.value && lineElapsedText(liveImageCreateLine.value) === '排队中',
  outputKind: state.status?.modelOutput?.kind,
}))
const transcriptSignal = computed(() => executionSignal(state.status, state.runControl.state, state.sessionResumeLoading,
  showMainObservation.value ? activityObserved.value : activityPinnedLine.value))
const transcriptElapsedMs = computed(() => {
  if (state.sessionResumeLoading) return undefined
  const elapsed = executionElapsedMs(state.runControl, state.timingTick, state.connected)
  if (elapsed !== undefined) return elapsed
  return timingElapsedMs(state.coreQueryTiming, state.timingTick,
    state.connected && !state.runControl.canResume && state.runControl.state !== 'resuming')
})
const cleanSessionTitle = (value) => String(value || '').replace(/设计/g, '').trim()
const displaySessionTitle = (session) => cleanSessionTitle(session?.title) || '未命名会话'
const realSessionTitle = computed(() => {
  const title = cleanSessionTitle(state.session?.title)
  return title && title !== 'neo' ? title : ''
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
const currentSessionId = computed(() => state.session?.sessionId || '暂无会话')
const currentCwd = computed(() => state.cwd || '—')
const selectedModelSettings = computed(() => {
  const pending = state.pendingSessionSettings
  const current = state.modelSettings || { model: state.status?.metrics?.model }
  return {
    model: pending.model ?? current.model,
    reasoning: Object.hasOwn(pending, 'reasoning') || Object.hasOwn(pending, 'model') ? pending.reasoning : current.reasoning,
  }
})
const modelName = computed(() => formatModelDisplay(selectedModelSettings.value.model))
const selectedFastMode = computed(() => state.fastModeMutating ? state.fastModeDraft : (state.pendingSessionSettings.fastMode ?? state.fastMode))
const modelOptions = computed(() => [...new Set([
  ...(state.catalog.modelIds || []),
].filter(Boolean))])
const filteredModelOptions = computed(() => modelOptions.value.filter(model => model.toLowerCase().includes(state.modelSearch.trim().toLowerCase())))
const modelReasoningOptions = computed(() => {
  const supported = state.catalog.modelReasoning?.[state.modelDraft] || []
  return supported.filter(effort => effort !== 'default' && effort !== 'off')
})
watch(() => state.modelDraft, () => {
  if (modelReasoningOptions.value.length && !modelReasoningOptions.value.includes(state.reasoningDraft)) state.modelError = '请选择此模型支持的推理强度'
  else state.modelError = ''
})
const contextPercent = computed(() => {
  const actualInput = state.status?.metrics?.inputTokenSource ? undefined : state.status?.usage?.inputTokens
  const window = state.status?.metrics?.contextWindowTokens
  const ratio = actualInput !== undefined && window > 0 ? actualInput / window : state.status?.metrics?.contextUsageRatio
  return ratio === undefined ? '—' : `${(ratio * 100).toFixed(1)}%`
})
const inputTokens = computed(() => compactNumber(state.status?.metrics?.inputTokenSource ? state.status?.metrics?.estimatedInputTokens : state.status?.usage?.inputTokens ?? state.status?.metrics?.estimatedInputTokens))
const outputTokens = computed(() => compactNumber(state.status?.usage?.outputTokens ?? state.status?.streamedOutputTokens))
const composerContextValue = computed(() => `${state.composerMetrics.context.display.toFixed(1)}%`)
const currentContextWindowK = computed(() => {
  const tokens = Number(state.pendingSessionSettings.contextWindowTokens ?? state.status?.metrics?.contextWindowTokens)
  return Number.isFinite(tokens) && tokens > 0 ? String(Math.max(1, Math.round(tokens / 1000))) : ''
})
const composerInputTokens = computed(() => compactNumber(state.composerMetrics.inputTokens.display))
const composerOutputTokens = computed(() => compactNumber(state.composerMetrics.outputTokens.display))
const composerRunning = computed(() => !state.runControl.canResume && (active.value || state.busy))
// Background tasks belong to the agent being viewed. Subagents are reached through the
// agent switch, never listed here; observing one shows that agent's own terminals.
const panelRunningTasks = computed(() => state.observing
  ? state.observedBackgroundTasks
  : state.backgroundTasks.filter(task => task.kind !== 'agent'))
const backgroundTaskCount = computed(() => panelRunningTasks.value.length)
const backgroundTaskHistory = computed(() => [...(state.observing ? state.observedTerminalTaskHistory : state.terminalTaskHistory)].sort((a, b) => {
  const stamp = task => typeof task.completedAt === 'number' ? task.completedAt : Date.parse(task.completedAt || task.updatedAt || '') || (typeof task.createdAt === 'number' ? task.createdAt : 0)
  return stamp(b) - stamp(a)
}))
const allBackgroundTasks = computed(() => {
  const seen = new Set()
  return [...panelRunningTasks.value, ...backgroundTaskHistory.value].filter(task => {
    const key = backgroundTaskKey(task)
    if (seen.has(key)) return false
    seen.add(key); return true
  })
})
const primaryBackgroundTask = computed(() => panelRunningTasks.value[0])
// Terminals in the viewed transcript are owned by that agent: the session, or the observed subagent.
const viewTerminalOwnerId = computed(() => state.observing ? state.observing.agentId : state.session?.sessionId)
const queuedDisplayText = computed(() => stripHiddenAttachmentManifest(stripImageOperationHint(stripImageLabels(state.queuedInput || ''))).replace(/\[file#\d+\]/g, ''))
const queuedImages = computed(() => state.queuedAttachments.filter(item => item.kind === 'image' && item.previewUrl))
const queuedFiles = computed(() => state.queuedAttachments.filter(item => item.kind === 'file'))
const liveRunningIds = ref([])
const quickRunningIds = computed((previous) => {
  const next = [...new Set([
    ...liveRunningIds.value, ...state.runningSessionIds,
    ...(composerRunning.value && !state.runControl.canResume && state.session?.sessionId ? [state.session.sessionId] : []),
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
    if (response.ok && version === runningStatusVersion && Array.isArray(body.runningSessionIds)) liveRunningIds.value = body.runningSessionIds
  } catch {}
}
watch(() => authState.adminOwnerUsername, () => { liveRunningIds.value = []; void refreshRunningSessions() })
watch(() => [state.busy, state.session?.sessionId], () => { void refreshRunningSessions() })
const composerHasDraft = computed(() => Boolean(input.value.trim() || state.attachments.length))
const composerAction = computed(() => composerRunAction({
  running: composerRunning.value && !(state.demoMode && composerHasDraft.value),
  control: state.runControl, hasDraft: composerHasDraft.value, queued: state.queuedInput,
  pending: composerActionPending.value, uploading: state.uploadingFiles, queueByDefault: isDesktop(),
}))
const composerActionLabel = computed(() => composerAction.value.label)
async function handleComposerAction() {
  if (composerAction.value.disabled) return
  if (composerAction.value.action === 'continue' || composerAction.value.action === 'pause') return toggleRunPause()
  if (composerRunning.value && !isDesktop()) return interruptAndSubmit()
  return submit()
}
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
const historyView = computed(() => 'rows')
const activityPaused = computed(()=>state.runControl.canResume || !state.connected)
const activityEntranceIds=reactive(new Set())
const terminalOutputRevisions=reactive(new Map())
const activityPinnedAnchor=ref(null)
function setActivityPinnedAnchor(element){if(element)activityPinnedAnchor.value=element}
function measureObservationRow(anchor) {
  const row=anchor?.closest('.virtual-message-row')
  if(!row)return
  // measureElement intentionally defers sizes during user scrolling. A known
  // observation content change must update its row before that frame paints.
  messageVirtualizer.value.resizeItem(Number(row.dataset.index),row.offsetHeight)
}
const transcriptLookup = createTranscriptLookup(() => state.lines)
const runtimeTaskIndex = computed(()=>indexRuntimeTasks([...(state.backgroundTasks||[]),...(state.terminalTaskHistory||[]),...(state.agentTaskHistory||[]),...(state.observedBackgroundTasks||[]),...(state.observedTerminalTaskHistory||[])]))
const activityLines = computed(()=>(state.lines || []).filter(line=>!shouldHideLine(line) || (historyView.value==='rows' && isActivityLine(line) && line.toolName?.startsWith('subagent_'))))
// Subagent observation: every agent of the session (running first, then finished), switchable in place.
const observableAgents = computed(() => {
  const seen = new Set()
  return [...(state.backgroundTasks || []), ...(state.agentTaskHistory || [])].filter(task => {
    if (task?.kind !== 'agent' || !task.taskId || seen.has(task.taskId)) return false
    seen.add(task.taskId); return true
  })
})
const showAgentSwitch = computed(() => observableAgents.value.length > 0 || !!state.observing)
/** Identity of what the transcript shows; per-view UI state (observation, signals) is keyed by it. */
const agentViewKey = computed(() => `${state.session?.sessionId || ''}|${state.observing?.taskId || ''}`)
const agentSwitchLabel = computed(() => state.observing ? `正在观察子代理：${agentDisplayName(state.observing)}` : '正在观察主代理')
function agentDisplayName(task) { return task?.description || task?.agentType || '子代理' }
// While the menu is open its rows keep the order they had when it opened (a task finishing moves it
// from the running list to history), and syncs that change nothing it shows do not re-render it.
let agentMenuOrder = []
const agentMenuItems = stableComputed(() => {
  const items = observableAgents.value.map(({ taskId, description, agentType, status }) => ({ taskId, description, agentType, status }))
  if (!agentView.menuOpen) return items
  const rank = new Map(agentMenuOrder.map((taskId, index) => [taskId, index]))
  return items.sort((a, b) => (rank.get(a.taskId) ?? Infinity) - (rank.get(b.taskId) ?? Infinity))
})
const agentSwitchButton = ref(null), agentSwitchMenu = ref(null)
let agentSwitchTimer, agentEnterTimer, agentMenuFrame = 0
function toggleAgentMenu() {
  if (agentView.menuOpen) return closeAgentMenu()
  agentMenuOrder = observableAgents.value.map(task => task.taskId)
  agentView.menuOpen = true
  placeAgentMenu()
  document.addEventListener('keydown', agentMenuKeydown, true)
}
// The switch sits in the streaming transcript. The backdrop blocks user scrolling while the menu is
// open, so the entry only moves with the run's output (auto-follow may lag a frame or two): the
// menu follows it and stays inside the window instead of closing.
function placeAgentMenu() {
  agentMenuFrame = 0
  if (!agentView.menuOpen) return
  const button = agentSwitchButton.value
  if (!button?.isConnected) return closeAgentMenu()
  const rect = button.getBoundingClientRect()
  const width = agentSwitchMenu.value?.offsetWidth || 220, height = agentSwitchMenu.value?.offsetHeight || 0
  const x = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
  const y = Math.max(8, Math.min(window.innerHeight - rect.top + 6, window.innerHeight - height - 8))
  if (x !== agentView.menuX) agentView.menuX = x
  if (y !== agentView.menuY) agentView.menuY = y
  agentMenuFrame = requestAnimationFrame(placeAgentMenu)
}
function agentMenuKeydown(event) {
  if (event.key !== 'Escape') return
  event.stopPropagation()
  closeAgentMenu()
  agentSwitchButton.value?.focus({ preventScroll: true })
}
function closeAgentMenu() {
  agentView.menuOpen = false
  if (agentMenuFrame) cancelAnimationFrame(agentMenuFrame)
  agentMenuFrame = 0
  document.removeEventListener('keydown', agentMenuKeydown, true)
}
function observeAgent(taskId = '') {
  closeAgentMenu()
  if (taskId === agentView.taskId) return
  agentView.taskId = taskId
  agentView.entering = false
  agentView.switching = true
  clearTimeout(agentSwitchTimer)
  agentSwitchTimer = setTimeout(() => { agentView.switching = false }, 2000)
  connectEvents()
}
function finishAgentViewSwitch() {
  clearTimeout(agentSwitchTimer)
  void nextTick(() => requestAnimationFrame(() => {
    if (!agentView.switching) return
    agentView.switching = false
    agentView.entering = true
    clearTimeout(agentEnterTimer)
    agentEnterTimer = setTimeout(() => { agentView.entering = false }, 260)
  }))
}
const { pinned: activityPinned, lastId: activityLastId, observed: activityObserved, pinnedLine: activityPinnedLine, toggle: toggleActivityObservation } = useToolObservation(activityLines,()=>agentViewKey.value,line=>runtimeActivitySignal(line,runtimeTaskIndex.value.forLine(line)).concat(terminalOutputRevisions.get(line.observation?.session_id || line.activity?.input?.session_id)||0))
// Expanding/collapsing an activity anchors its header like any manual expansion: it never scrolls the transcript.
function toggleActivityPin(line, event){return resizeMessageFromInteraction(event, () => toggleActivityObservation(line))}
// Brief mode: one process fold expands in place; switching modes keeps the reading position.
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const foldMotion = reactive(new Map())
function foldRowMotion(line) { const motion = line && foldMotion.get(line.id); return motion ? { class: `fold-${motion.type}`, index: motion.index } : null }
function foldOpen(item) { return expandedFolds.has(item.foldKey) || (activityPinned.value != null && item.lines.some(line => line.id === activityPinned.value)) }
function toggleProcessFold(item, event) {
  const key = item.foldKey, target = event.currentTarget
  if (!foldOpen(item)) {
    if (!reducedMotion()) item.lines.slice(0, 8).forEach((line, index) => foldMotion.set(line.id, { type: 'enter', index }))
    setTimeout(() => item.lines.forEach(line => { if (foldMotion.get(line.id)?.type === 'enter') foldMotion.delete(line.id) }), 600)
    return resizeMessageFromInteraction(event, () => expandedFolds.add(key))
  }
  const collapse = () => resizeMessageFromInteraction({ currentTarget: target }, () => {
    expandedFolds.delete(key)
    if (item.lines.some(line => line.id === activityPinned.value)) activityPinned.value = null
    item.lines.forEach(line => foldMotion.delete(line.id))
  })
  if (reducedMotion()) return collapse()
  transcriptFollow.pause()
  item.lines.forEach(line => foldMotion.set(line.id, { type: 'leave', index: 0 }))
  setTimeout(collapse, 120)
}
const modeMotion = ref('')
let modeBusy = false
const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => resolve()))
// Switching keeps the conversation you are reading where it is; at the bottom it stays at the bottom.
async function toggleTranscriptMode() {
  if (modeBusy) return
  modeBusy = true
  try {
    const scroller = transcript.value, following = transcriptFollow.following, motion = !reducedMotion()
    let anchor
    if (scroller && !following) {
      const top = scroller.getBoundingClientRect().top
      const rows = [...scroller.querySelectorAll('.virtual-message-row')].map(el => { const rect = el.getBoundingClientRect(); return { el, top: rect.top, bottom: rect.bottom } }).filter(row => row.bottom > top + 4).sort((a, b) => a.top - b.top)
      const isMessage = row => row.el.querySelector(':scope > article.message.user, :scope > article.message.assistant')
      const pick = rows.find(row => isMessage(row) && row.top >= top - 2) || rows.find(isMessage) || rows[0]
      if (pick) anchor = { id: pick.el.dataset.lineId, offset: pick.top - top }
    }
    if (motion) { modeMotion.value = 'leave'; await new Promise(resolve => setTimeout(resolve, 120)) }
    transcriptMode.value = transcriptMode.value === 'brief' ? 'detail' : 'brief'
    await nextTick()
    if (following) scheduleTranscriptScrollBottom()
    else if (anchor) {
      let index = visibleLines.value.findIndex(line => String(line.id) === anchor.id)
      if (index < 0) index = visibleLines.value.findIndex(line => line.kind === 'process-fold' && line.lines.some(member => String(member.id) === anchor.id))
      if (index >= 0) {
        const id = String(visibleLines.value[index].id)
        for (let attempt = 0; attempt < 6; attempt++) {
          const el = scroller.querySelector(`.virtual-message-row[data-line-id="${CSS.escape(id)}"]`)
          if (!el) messageVirtualizer.value.scrollToIndex(index, { align: 'start' })
          else {
            const delta = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset
            if (Math.abs(delta) < 1 && attempt > 1) break
            scroller.scrollTop += delta
          }
          await nextFrame()
        }
      }
    }
    modeMotion.value = motion ? 'enter' : ''
    if (motion) setTimeout(() => { if (modeMotion.value === 'enter') modeMotion.value = '' }, 220)
  } finally { modeBusy = false }
}
function projectActivityObservation(line){return agentObservation(terminalObservation(line,[...(state.backgroundTasks||[]),...(state.terminalTaskHistory||[]),...(state.observedBackgroundTasks||[]),...(state.observedTerminalTaskHistory||[])],activityLines.value),[...(state.backgroundTasks||[]),...(state.agentTaskHistory||[])])}
const pinnedActivityLine=computed(()=>projectActivityObservation(activityPinnedLine.value))
const compactionObservation = computed(() => state.status?.phase === 'compacting' ? { id: `compaction:${state.session?.sessionId}`, kind: 'system', text: state.status.compactionText || '', live: true } : null)
// The automatic preview belongs to live work: a run in progress in this view (the main agent, or the subagent
// being viewed), or a subagent call whose task is still running. A finished run shows none, even when its last
// step was a tool (a subagent ends on its final report).
function subagentLineRunning(line) {
  return !!line?.toolName?.startsWith('subagent_') && runtimeTaskIndex.value.forLine(line).some(task => task.kind === 'agent' && ['running', 'pending'].includes(task.status))
}
// Brief mode folds the work between two pieces of conversation into one row.
const transcriptMode = useTranscriptMode()
const expandedFolds = reactive(new Set())
const processFolder = createProcessFolder()
const rowLines = computed(() => {
  const lines = activityLines.value
  const parents=new Set(lines.filter(isActivityLine).map(line=>line.toolUseId))
  return lines.filter(line=>!(line.image&&line.parentToolUseId&&parents.has(line.parentToolUseId)))
})
const foldResult = computed(() => historyView.value==='rows' && transcriptMode.value==='brief' ? processFolder(rowLines.value, { expanded: expandedFolds, pinnedId: activityPinned.value }) : null)
const showMainObservation=computed(()=>(showTranscriptLoading.value || subagentLineRunning(activityObserved.value)) && !compactionObservation.value && !!activityObserved.value && activityObserved.value.id!==activityPinned.value && !foldResult.value?.hidden.has(activityObserved.value.id) && hasUnansweredToolActivity(activityLines.value))
// The live preview keeps the last few observed steps of the current tool phase, oldest first; it resets
// when the phase ends (the preview closes) or the viewed agent changes.
const feedIds = ref([])
// A step from before the last assistant reply belongs to an earlier phase, even if it is briefly still the observed one.
function inCurrentToolPhase(lines, id) {
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]
    if (line.id === id) return true
    if (line.kind === 'assistant' && typeof line.text === 'string' && line.text.trim()) return false
  }
  return false
}
watch(() => showMainObservation.value ? activityObserved.value?.id ?? null : null, id => {
  if (id == null) { if (!showMainObservation.value && feedIds.value.length) feedIds.value = []; return }
  if (feedIds.value.includes(id) || !inCurrentToolPhase(activityLines.value, id)) return
  feedIds.value = [...feedIds.value, id].slice(-3)
}, { immediate: true })
watch(agentViewKey, () => { feedIds.value = [] })
// A step the user pinned is shown in its pinned window, never a second time in the feed.
const observationFeed = computed(() => feedIds.value.filter(id => id !== activityPinned.value).map(id => activityLines.value.find(line => line.id === id)).filter(Boolean).map(raw => ({ raw, view: projectActivityObservation(raw) })))
const visibleLines = computed(() => {
  if (state.sessionResumeLoading) return []
  if(historyView.value==='rows') return foldResult.value?.lines ?? rowLines.value
  const lines = activityLines.value
  return groupVisibleToolLines(lines.filter(line=>!line.observationOnly && (line.activity?.phase!=='generating' || line.titleStatus)))
})
// The fold still receiving work: the last fold with no conversation after it.
const liveFoldKey = computed(() => {
  if (!foldResult.value) return null
  const lines = foldResult.value.lines
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (line.kind === 'process-fold') return line.foldKey
    if (!isProcessLine(line) && !(line.kind === 'assistant' && !String(line.text || '').trim())) return null
  }
  return null
})
const showModeToggle = computed(() => historyView.value==='rows' && activityLastId.value != null)
watch(agentViewKey, () => expandedFolds.clear())
const turnConnections=useToolConnections(visibleLines,()=>`${state.session?.sessionId||''}:${historyView.value}`)
// Pin relocation/removal changes both the previous row and the new row.
// Measure the mounted rows after the Teleport update, before the next paint.
watch(activityPinned,()=>{
  for(const row of messageList.value?.querySelectorAll('.virtual-message-row')||[])measureObservationRow(row)
},{flush:'post'})
const pendingMessageResizes = ref(0)
const messageVirtualizer = useVirtualizer(computed(() => ({
  count: visibleLines.value.length,
  getScrollElement: () => transcript.value,
  estimateSize: estimateVirtualMessageSize,
  getItemKey: (index) => virtualMessageKey(visibleLines.value[index]),
  rangeExtractor: (range) => {
    const indexes = new Set(defaultRangeExtractor(range))
    visibleLines.value.forEach((line, index) => {
      if (line?.live === true || (historyView.value==='rows' && line?.id===activityPinned.value)) indexes.add(index)
    })
    return [...indexes].sort((left, right) => left - right)
  },
  overscan: 8,
  scrollMargin: virtualScrollMargin.value,
  // A single controller owns bottom following; virtualizer only anchors history.
  anchorTo: 'start',
  followOnAppend: false,
  useAnimationFrameWithResizeObserver: true,
})))
messageVirtualizer.value.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
  if (transcriptFollow.following || transcriptFollow.interacting || pendingMessageResizes.value) return false
  const offset = (instance.scrollOffset || 0) + instance.scrollAdjustments
  return !instance.itemSizeCache.has(item.key)
    ? item.start < offset
    : item.end <= offset && instance.scrollDirection !== 'backward'
}
const virtualMessageRows = computed(() => messageVirtualizer.value.getVirtualItems().filter((item) => visibleLines.value[item.index]))
const virtualMessageTotalHeight = computed(() => messageVirtualizer.value.getTotalSize())
const runtimePromptSections = computed(() => Array.isArray(state.runtimeContext?.prompt?.sections) ? state.runtimeContext.prompt.sections : [])
const runtimeTools = computed(() => Array.isArray(state.runtimeContext?.tools) ? state.runtimeContext.tools : [])
const runtimeProjectDocuments = computed(() => Array.isArray(state.runtimeContext?.project?.documents) ? state.runtimeContext.project.documents : [])
const effectiveSessionPluginCount = computed(() => state.sessionPlugins.items.filter((item) => item.effectiveEnabled).length)
const effectiveSessionToolCount = computed(() => state.sessionTools.items.filter((item) => item.effectiveEnabled).length)
const toolDetailLine = computed(() => state.lines.find((line) => String(line.id) === String(state.toolDetailLineId)) || null)
const compactionDetailLine = computed(() => state.lines.find((line) => String(line.id) === String(state.compactionDetailLineId)) || null)
const activeAppPrompt = computed(() => state.appPrompt?.activePrompt || undefined)
const activeAppPromptTitle = computed(() => activeAppPrompt.value?.title || activeAppPrompt.value?.id || '')
const selectedPrompt = computed(() => state.promptLibrary.find((item) => item.id === state.selectedPromptId) || state.promptLibrary[0] || null)
const isDarkTheme = computed(() => theme.value === 'dark')
const themeModeLabel = computed(() => ({ light: '切到夜间', dark: '日夜跟随系统', system: '切到白天' }[appearance.state.config.mode]))
const currentCpaQuota = computed(() => {
  if (!state.cpaQuotas.length) return null
  return state.cpaQuotas[state.cpaQuotaIndex % state.cpaQuotas.length] || state.cpaQuotas[0]
})
// The right panel gets small view models that keep their identity while unchanged,
// so transcript streaming (which replaces state arrays every sync) never re-renders it.
const rightPanelTaskView = (task) => ({
  key: backgroundTaskKey(task), status: task.status,
  title: backgroundTaskTitle(task), displayTitle: backgroundTaskDisplayTitle(task),
})
const rightPanelTasks = stableComputed(() => ({
  count: backgroundTaskCount.value,
  primary: primaryBackgroundTask.value ? rightPanelTaskView(primaryBackgroundTask.value) : null,
  history: backgroundTaskHistory.value.map(rightPanelTaskView),
}))
const rightPanelQuota = stableComputed(() => controls.quota && currentCpaQuota.value ? {
  account: currentCpaQuota.value.account, resetAt: currentCpaQuota.value.resetAt,
  remainingPercent: currentCpaQuota.value.remainingPercent,
  index: state.cpaQuotaIndex, total: state.cpaQuotas.length,
} : null)
function openRightPanelTask(key) {
  const task = allBackgroundTasks.value.find((item) => backgroundTaskKey(item) === key)
  if (task) openBackgroundTaskDetail(task)
}

watch(theme, applyTheme, { immediate: true })
watch(() => state.activePanel, panel => { document.documentElement.dataset.neoPanel = panel }, { immediate: true })
const appearanceEditor = ref()
const appearance = createAppearanceController({
  onTheme: value => { theme.value = value; applyTheme(value) },
  onLayout: remeasureAppearance,
  notify,
})
async function leaveAppearance() { return !appearanceEditor.value || await appearanceEditor.value.beforeLeave() }
async function remeasureAppearance() {
  const scroller = transcript.value
  if (!scroller) return
  const following = transcriptFollow.following
  const row = [...scroller.querySelectorAll('.virtual-message-row')].find(el => el.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top)
  const index = row ? Number(row.dataset.index) : -1
  const offset = row ? row.getBoundingClientRect().top - scroller.getBoundingClientRect().top : 0
  resetVirtualMessages()
  await nextTick()
  updateVirtualScrollMargin(); autosize()
  if (following) scheduleTranscriptScrollBottom()
  else if (index >= 0) {
    messageVirtualizer.value.scrollToIndex(index, { align: 'start' })
    await nextTick()
    const anchor = scroller.querySelector(`[data-index="${index}"]`)
    if (anchor) scroller.scrollTop += anchor.getBoundingClientRect().top - scroller.getBoundingClientRect().top - offset
  }
}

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

watch(() => state.backgroundTaskDetail?.output, async () => {
  await nextTick()
  const output = backgroundTaskOutput.value
  if (output) output.scrollTop = output.scrollHeight
})

watch(transcript, (el) => transcriptFollow.attach(el), { flush: 'post' })

watch(() => visibleLines.value.length, async () => {
  await nextTick()
  observeVirtualLayout()
  updateVirtualScrollMargin()
})

watch(() => state.activePanel, async (panel) => {
  if (panel !== 'chat') return
  await nextTick()
  observeVirtualLayout()
  updateVirtualScrollMargin()
})

async function logoutUser() {
  sessionStorage.removeItem(ADMIN_OWNER_STORAGE_KEY)
  const response = await appFetch('/api/auth/logout', { method: 'POST' })
  if (response.ok) location.reload()
}

onMounted(async () => {
  window.addEventListener('neo:cycle-theme', cycleTheme)
  window.addEventListener('neo:display-controls', toggleControls)
  document.documentElement.dataset.controlsLeft = String(controls.sessions)
  window.addEventListener('neo:menu-navigate', onMenuNavigate)
  window.addEventListener('neo:open-settings', openDesktopSettings)
  document.documentElement.dataset.neoThemeReady = ''
  void appearance.load()
  disconnectDesktopFileDrops = connectDesktopFileDrops({
    getTarget: () => composerForm.value,
    onHover: (active) => { state.composerDropActive = active; state.composerDropMode = active ? 'files' : 'prompt' },
    onFiles: async (files) => {
      const isImage = file => file.kind !== 'directory' && (file.mimeType?.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file.name))
      // Synchronous items first, so a session switch during image reads cannot move them to another session.
      for (const file of files) {
        if (file.kind === 'directory') input.value += (input.value && !input.value.endsWith('\n') ? '\n' : '') + file.absolutePath
        else if (!isImage(file)) state.attachments.push(...labelAttachments(state.attachments, [{ ...file, kind: 'file', localReference: true }]))
      }
      for (const file of files) {
        if (isImage(file)) {
          const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(file.absolutePath))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
          const response = await appFetch(runtimeUrl('/api/local-images/' + encoded))
          if (!response.ok) throw new Error(file.name + '：图片内容无法读取')
          await uploadFiles([new File([await response.blob()], file.name, { type: response.headers.get('Content-Type') || '' })])
        }
      }
      await nextTick()
      autosize()
      composer.value?.focus()
      if (files.some(file => file.kind !== 'directory')) notify(`已添加 ${files.filter(file => file.kind !== 'directory').length} 个文件`)
    },
    onError: (error) => notify(String(error?.message || error)),
  })
  if (typeof ResizeObserver !== 'undefined') {
    virtualLayoutResizeObserver = new ResizeObserver(() => {
      updateVirtualScrollMargin()
      transcriptFollow.schedule()
    })
    observeVirtualLayout()
  }
  updateVirtualScrollMargin()
  await Promise.all([fetchState(), fetchClientInfo(), fetchRuntimeContext(), fetchSessionPlugins(), fetchSessionTools(), fetchPromptLibrary(), fetchCpaState(), fetchMemoryState()])
  connectEvents()
  clockTimer = setInterval(() => { state.clockTick = Date.now(); state.timingTick = performance.now() }, 1000)
  runningStatusTimer = setInterval(refreshRunningSessions, 3000)
  void refreshRunningSessions()
  cpaStateTimer = setInterval(fetchCpaState, 60_000)
  memoryStateTimer = setInterval(fetchMemoryState, 60_000)
  window.addEventListener('keydown', handleGlobalKeydown)
  document.addEventListener('click', handleDocumentImageClick)
  document.addEventListener('click', handleDocumentResourceClick)
  document.addEventListener('pointerdown', resetDemoGestureOutside, true)
  document.addEventListener('pointerdown', handleMobileMenuOutsidePointer, true)
  if (typeof ResizeObserver !== 'undefined' && sessionTitleViewport.value) {
    sessionTitleResizeObserver = new ResizeObserver(updateSessionTitleMarquee)
    sessionTitleResizeObserver.observe(sessionTitleViewport.value)
  }
  updateSessionTitleMarquee()
})

onBeforeUnmount(() => {
  window.removeEventListener('neo:cycle-theme', cycleTheme)
  window.removeEventListener('neo:display-controls', toggleControls)
  delete document.documentElement.dataset.controlsLeft
  delete document.documentElement.dataset.controlsOpen
  window.removeEventListener('neo:menu-navigate', onMenuNavigate)
  window.removeEventListener('neo:open-settings', openDesktopSettings)
  delete document.documentElement.dataset.neoThemeReady
  delete document.documentElement.dataset.neoPanel
  appearance.dispose()
  sessionOpenVersion++; sessionOpenController?.abort()
  disconnectDesktopFileDrops?.()
  clearInterval(runningStatusTimer); runningStatusVersion++; runningStatusController?.abort()
  if (es) es.close()
  closeAgentMenu(); clearTimeout(agentSwitchTimer); clearTimeout(agentEnterTimer)
  transcriptFollow.dispose()
  transcriptHistory.reset()
  if (syncRaf) cancelAnimationFrame(syncRaf)
  resetLineTextScheduler()
  pendingSyncPayload = undefined
  if (metricsRaf) cancelAnimationFrame(metricsRaf)
  if (clockTimer) clearInterval(clockTimer)
  if (cpaStateTimer) clearInterval(cpaStateTimer)
  if (memoryStateTimer) clearInterval(memoryStateTimer)
  if (coreEasterEggTimer) clearTimeout(coreEasterEggTimer)
  if (sessionTitleResizeObserver) sessionTitleResizeObserver.disconnect()
  if (virtualLayoutResizeObserver) virtualLayoutResizeObserver.disconnect()
  document.body.classList.remove('tool-detail-open', 'image-preview-open', 'runtime-context-open', 'context-window-open', 'cwd-picker-lock')
  if (confirmDialogResolver) resolveConfirmation(false)
  window.removeEventListener('keydown', handleGlobalKeydown)
  document.removeEventListener('click', handleDocumentImageClick)
  document.removeEventListener('click', handleDocumentResourceClick)
  document.removeEventListener('pointerdown', resetDemoGestureOutside, true)
  document.removeEventListener('pointerdown', handleMobileMenuOutsidePointer, true)
})

async function fetchState(options = {}) {
  try {
    const res = await appFetch(runtimeUrl('/api/state'))
    if (!res.ok) throw new Error(`state ${res.status}`)
    applySync(await res.json())
    return true
  } catch (error) {
    if (!options.silent) notify(`运行时不可用：${error.message || error}`)
    return false
  }
}

async function fetchClientInfo() {
  try {
    const res = await appFetch(runtimeUrl('/api/client-info'), { cache: 'no-store' })
    if (!res.ok) return
    handleClientVersion(await res.json())
  } catch {
    // SSE will retry version synchronization when the runtime reconnects.
  }
}

async function fetchRuntimeContext() {
  state.runtimeContextLoading = true
  try {
    const res = await appFetch(runtimeUrl('/api/runtime-context'))
    const payload = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(payload.error || `runtime-context ${res.status}`)
    applyRuntimeContext(payload)
    return true
  } catch (error) {
    state.runtimeContextError = error.message || String(error)
    return false
  } finally {
    state.runtimeContextLoading = false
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
  if (!canConfigureModel.value || state.busy || state.globalTools.loading) return
  const overrides = Object.fromEntries(state.globalTools.items.map((item) => [item.name, item.configuredEnabled !== false]))
  state.globalTools.loading = true
  try {
    const result = await postJson('/api/tools/global', { overrides })
    state.globalTools = { ...result.state, loading: false }
    await Promise.all([fetchSessionTools(), fetchRuntimeContext()])
    notify('全局工具配置已保存，各会话在下一轮或刷新时生效')
  } catch (error) {
    state.globalTools.loading = false
    notifyActionError(error, '工具配置保存失败')
  }
}

async function fetchSessionTools() {
  state.sessionTools.loading = true
  try {
    const res = await appFetch(runtimeUrl('/api/session-tools'))
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error || `session-tools ${res.status}`)
    state.sessionTools = { ...body, items: Array.isArray(body.items) ? body.items : [], loading: false }
  } catch (error) {
    state.sessionTools.loading = false
    notify(error.message || String(error))
  }
}

async function updateSessionTool(item, mode) {
  const overrides = Object.fromEntries(state.sessionTools.items.map((entry) => [entry.name, entry.name === item.name ? mode : entry.mode]))
  state.sessionTools.busy = true
  try {
    const result = await postJson('/api/session-tools', { overrides })
    state.sessionTools = { ...result.state, loading: false, busy: false }
  } catch (error) {
    state.sessionTools.busy = false
    notifyActionError(error, '会话工具更新失败')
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
  const directory = window.prompt('仅安装可信插件：插件以本机权限运行。输入服务器上的插件目录绝对路径（需含 neo-plugin.json）')
  if (!directory?.trim()) return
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
  if (!window.confirm(`卸载“${plugin.name}”？历史资源将不可访问，用户数据保留。`)) return
  state.globalPlugins.loading = true
  try {
    await postJson('/api/plugins/uninstall', { id: plugin.id })
    await fetchGlobalPlugins()
    notify('插件已卸载，用户数据已保留')
  } catch (error) { notifyActionError(error, '插件卸载失败') }
  finally { state.globalPlugins.loading = false }
}

async function fetchSessionPlugins() {
  state.sessionPlugins.loading = true
  try {
    const res = await appFetch(runtimeUrl('/api/session-plugins'))
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error || `session-plugins ${res.status}`)
    state.sessionPlugins = { ...body, items: Array.isArray(body.items) ? body.items : [], loading: false }
  } catch (error) {
    state.sessionPlugins.loading = false
    notify(error.message || String(error))
  }
}

async function updateSessionPlugin(item, mode) {
  const overrides = Object.fromEntries(state.sessionPlugins.items.map((entry) => [entry.id, entry.id === item.id ? mode : entry.mode]))
  state.sessionPlugins.busy = true
  try {
    const result = await postJson('/api/session-plugins', { overrides })
    state.sessionPlugins = { ...result.state, loading: false, busy: false }
    if (result.state?.pending) notify('已保存，将在下一次模型调用前生效')
  } catch (error) {
    state.sessionPlugins.busy = false
    notifyActionError(error, '会话插件更新失败')
  }
}

async function fetchPromptLibrary() {
  if (authState.isolation) { state.promptLibraryLoading = false; return }
  state.promptLibraryLoading = true
  try {
    const res = await appFetch(runtimeUrl('/api/prompt-library'))
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error || `prompt-library ${res.status}`)
    syncPromptLibrary(Array.isArray(body.items) ? body.items : DEFAULT_APP_PROMPT_LIBRARY)
  } catch (error) {
    syncPromptLibrary([])
    notify(error.message || String(error))
  } finally {
    state.promptLibraryLoading = false
  }
}

function connectEvents() {
  if (es) es.close()
  if (syncRaf) cancelAnimationFrame(syncRaf)
  syncRaf = 0
  resetLineTextScheduler()
  pendingSyncPayload = undefined
  hasReceivedEventSync = false
  state.connecting = true
  es = new EventSource(runtimeUrl('/events'))
  const source = es
  es.addEventListener('fast-mode.fallback', (event) => {
    if (source !== es) return
    flushQueuedSync()
    try {
      const payload = JSON.parse(event.data)
      if (payload.sessionId !== state.session?.sessionId || payload.revision < fastModeServerRevision) return
      fastModeFallbackRevision = payload.revision
      fastModeServerRevision = payload.revision
      state.fastMode = false
      delete state.pendingSessionSettings.fastMode
      if (!state.fastModeMutating) notifyFastModeFallback()
    } catch {}
  })
  es.addEventListener('open', () => {
    hasReceivedEventSync = false
    state.connected = true
    state.connecting = false
  })
  es.addEventListener('error', () => {
    flushQueuedSync()
    state.connected = false
    state.connecting = false
  })
  es.addEventListener('sync', (event) => {
    // The first snapshot on every connection carries catalogs that later
    // snapshots intentionally omit, so it must never be coalesced away.
    if (!hasReceivedEventSync) {
      hasReceivedEventSync = true
      acceptingObservationFallback = source === es
      try { applyRawSync(event.data) } finally { acceptingObservationFallback = false }
      return
    }
    queueSync(event.data)
  })
  es.addEventListener('delta', (event) => {
    // A queued structural snapshot must land before later line deltas, or its
    // animation-frame callback could overwrite text that already arrived.
    flushQueuedSync()
    applyRawDelta(event.data)
  })
  es.addEventListener('model.speed', (event) => {
    if (source !== es) return
    try { applyModelSpeed(JSON.parse(event.data)) } catch {}
  })
  es.addEventListener('terminal.output', (event) => {
    try {
      flushQueuedSync()
      applyTerminalOutput(JSON.parse(event.data))
    } catch {
      // A later sync snapshot repairs malformed or missed output events.
    }
  })
  es.addEventListener('session.replaced', (event) => {
    try {
      const payload = JSON.parse(event.data)
      if (payload.deletedSessionId === runtimeSessionId && payload.sessionId) void openReplacementSession(payload.sessionId)
    } catch { /* Ignore invalid notifications. */ }
  })
  es.addEventListener('session.deleted', (event) => {
    try { if (JSON.parse(event.data).sessionId === runtimeSessionId) void replaceDeletedSession() } catch { /* Ignore invalid notifications. */ }
  })
  es.addEventListener('client.version', (event) => {
    try {
      handleClientVersion(JSON.parse(event.data))
    } catch {
      // Ignore malformed deployment metadata; the connection remains usable.
    }
  })
  es.addEventListener('client.reload', (event) => {
    try {
      void handleClientReload(JSON.parse(event.data))
    } catch {
      // Ignore malformed reload requests.
    }
  })
  es.addEventListener('runtime.context', (event) => {
    try {
      applyRuntimeContext(JSON.parse(event.data))
    } catch (error) {
      state.runtimeContextError = error.message || String(error)
    }
  })
  es.addEventListener('runtime.context.error', (event) => {
    try {
      const payload = JSON.parse(event.data)
      state.runtimeContextError = payload.message || '运行上下文同步失败'
    } catch {
      state.runtimeContextError = '运行上下文同步失败'
    }
  })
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

function applyRuntimeContext(payload) {
  if (![1, 2].includes(Number(payload?.protocolVersion))) throw new Error(`不支持的运行上下文协议版本：${payload?.protocolVersion ?? '未知'}`)
  const incomingRevision = Number(payload.revision || 0)
  const currentRevision = Number(state.runtimeContext?.revision || 0)
  const sameSession = !payload.sessionId || !state.runtimeContext?.sessionId || payload.sessionId === state.runtimeContext.sessionId
  if (sameSession && incomingRevision < currentRevision) return
  state.runtimeContext = payload
  if (state.projectContextDocument && !runtimeProjectDocuments.value.some((document) => document.path === state.projectContextDocument.path)) {
    state.projectContextDocument = undefined
  }
  if (state.projectContextOpen && runtimeProjectDocuments.value.length === 0) {
    state.projectContextOpen = false
    document.body.classList.remove('runtime-context-open')
  }
  state.runtimeContextLoading = false
  state.runtimeContextError = ''
}

// The runtime publishes complete conversation snapshots. Processing each one as
// soon as it arrives makes a long session fall behind the stream: the browser
// spends its time rendering obsolete intermediate states after the model has
// already finished. Keep only the newest snapshot until the next paint.
function queueSync(rawPayload) {
  pendingSyncPayload = rawPayload
  if (syncRaf) return
  syncRaf = requestAnimationFrame(() => {
    syncRaf = 0
    applyPendingSync()
  })
}

function flushQueuedSync() {
  if (syncRaf) cancelAnimationFrame(syncRaf)
  syncRaf = 0
  applyPendingSync()
}

function applyPendingSync() {
  const payload = pendingSyncPayload
  pendingSyncPayload = undefined
  if (payload) applyRawSync(payload)
}

function applyRawSync(rawPayload) {
  try {
    applySync(JSON.parse(rawPayload))
  } catch (error) {
    notify(`运行状态同步失败：${error.message || error}`)
  }
}

function applyRawDelta(rawPayload) {
  try {
    applyDelta(JSON.parse(rawPayload))
  } catch (error) {
    notify(`流式增量同步失败：${error.message || error}`)
    void fetchState()
  }
}

function queueLineText(id, text) {
  const delta = String(text || '')
  if (!delta) return
  const key = String(id)
  pendingLineText.set(key, `${pendingLineText.get(key) || ''}${delta}`)
  scheduleLineTextPaint()
}

function scheduleLineTextPaint() {
  if (lineTextRaf) return
  lineTextRaf = requestAnimationFrame(paintLineText)
}

function paintLineText() {
  lineTextRaf = 0
  const shouldFollow = transcriptFollow.following
  const updates = [...pendingLineText]
  pendingLineText.clear()
  for (const [id, buffered] of updates) {
    const line = runtimeLines.get(id)
    if (!line) continue
    runtimeLines.patch(id, { text: `${line.text || ''}${buffered}` })
  }
  if (shouldFollow) scheduleTranscriptScrollBottom()
  if (pendingLineText.size) scheduleLineTextPaint()
}

function flushLineText(id) {
  const key = String(id)
  const buffered = pendingLineText.get(key)
  if (!buffered) return
  pendingLineText.delete(key)
  const line = runtimeLines.get(key)
  if (!line) return
  runtimeLines.patch(key, { text: `${line.text || ''}${buffered}` })
}

function resetLineTextScheduler() {
  if (lineTextRaf) cancelAnimationFrame(lineTextRaf)
  lineTextRaf = 0
  pendingLineText.clear()
}

function applyDelta(payload) {
  const incomingSessionId = String(payload.sessionId || '')
  if (runtimeSessionId && incomingSessionId && incomingSessionId !== runtimeSessionId && !allowRuntimeSessionChange) {
    repairRuntimeSessionBinding()
    return
  }
  const shouldFollow = transcriptFollow.following
  for (const operation of payload.operations || []) {
    if (operation.type === 'line.append') {
      if (runtimeLines.append(operation.line)) {
        if(isActivityLine(operation.line))activityEntranceIds.add(operation.line.id)
      }
      continue
    }
    const line = runtimeLines.get(operation.id)
    if (!line) throw new Error(`找不到增量消息行 ${operation.id}`)
    if (operation.type === 'line.text.append') {
      queueLineText(operation.id, operation.text)
    } else if (operation.type === 'line.activity.input') {
      runtimeLines.patch(operation.id,{activity:{...line.activity,phase:'generating',input:applyActivityInput(line.activity?.input||{},operation.changes||[]),truncated:operation.truncated}})
    } else if (operation.type === 'line.patch') {
      flushLineText(operation.id)
      runtimeLines.patch(operation.id, operation.patch || {})
    }
  }
  if (payload.status) { state.status = payload.status; syncCoreTimings(payload.status) }
  updateComposerMetricTargets()
  state.connected = true
  state.connecting = false
  if (shouldFollow) scheduleTranscriptScrollBottom()
}

function applyTerminalOutput(payload) {
  for (const update of payload?.updates || []) {
    const sessionId = String(update?.sessionId || '')
    if (!sessionId || update.ownerSessionId !== state.session?.sessionId) continue
    if (update.invalidated === true) {terminalOutputRevisions.set(sessionId,(terminalOutputRevisions.get(sessionId)||0)+1);continue} // Only invalidates the owner-bound reader, never copies output.
    const taskIndex = state.backgroundTasks.findIndex((task) => String(task?.sessionId || '') === sessionId)
    if (taskIndex < 0) continue
    const chunk = String(update.text || '')
    if (!chunk) continue
    const task = state.backgroundTasks[taskIndex]
    const currentOutput = String(task.output || '')
    const currentEnd = Number(task.outputEnd ?? currentOutput.length)
    const outputStart = Number(update.outputStart ?? currentEnd)
    const outputEnd = Number(update.outputEnd ?? outputStart + chunk.length)
    const output = outputStart === currentEnd
      ? appendBoundedText(currentOutput, chunk, BACKGROUND_TASK_OUTPUT_MAX_CHARS)
      : chunk.slice(-BACKGROUND_TASK_OUTPUT_MAX_CHARS)
    state.backgroundTasks[taskIndex] = { ...task, output, outputEnd }
    if (String(state.backgroundTaskDetail?.sessionId || '') === sessionId) {
      state.backgroundTaskDetail = { ...state.backgroundTaskDetail, output, outputEnd }
    }
  }
}

function appendBoundedText(current, incoming, limit) {
  const combined = `${current}${incoming}`
  return combined.length <= limit ? combined : combined.slice(-limit)
}

// Completed samples, and requests in flight anchored to this page's clock: the panel keeps counting
// from elapsedMs without asking the server again.
function applyModelSpeed(speed) {
  if (Array.isArray(speed?.samples)) state.modelSpeed = speed.samples
  if (Array.isArray(speed?.live)) {
    const receivedAt = performance.now()
    state.modelSpeedLive = speed.live.map(entry => ({ ...entry, startedAt: receivedAt - (Number(entry.elapsedMs) || 0) }))
  }
}

function applySync(payload) {
  activityEntranceIds.clear()
  resetLineTextScheduler()
  const incomingSessionId = String(payload.session?.sessionId || '')
  const previousSessionId = String(state.session?.sessionId || '')
  if (incomingSessionId && incomingSessionId !== previousSessionId) closeToolDetail()
  if (runtimeSessionId && incomingSessionId && incomingSessionId !== runtimeSessionId && !allowRuntimeSessionChange) {
    repairRuntimeSessionBinding()
    return
  }
  // Views never mix: a snapshot of another agent's view than the one requested is stale, except the
  // first snapshot of an observing connection that falls back to the main agent (task gone/session switched).
  const incomingViewTaskId = String(payload.observing?.taskId || '')
  if (incomingViewTaskId !== agentView.taskId) {
    if (incomingViewTaskId || !(acceptingObservationFallback || incomingSessionId !== previousSessionId)) return
    agentView.taskId = ''
  }
  const viewChanged = incomingSessionId === previousSessionId && incomingViewTaskId !== String(state.observing?.taskId || '')
  sessionSettingsSyncRevision += 1
  const shouldFollow = transcriptFollow.following || viewChanged
  if (viewChanged) {
    // Another agent's line model (its own ids): start clean, like a session switch, but keep session state.
    closeToolDetail()
    // Background tasks are per viewed agent; a detail of the previous agent's task no longer applies.
    if (state.backgroundTaskDetail) closeBackgroundTaskDetail()
    if (state.compactionDetailLineId !== undefined) closeCompactionDetail()
    transcriptFollow.reset()
    resetVirtualMessages()
    runtimeLines.replace([])
  }
  state.observing = payload.observing || undefined
  if (incomingSessionId !== previousSessionId) {
    transcriptFollow.reset()
    resetSessionSettingsUi()
    resetVirtualMessages()
    terminalOutputRevisions.clear()
    runtimeLines.replace([])
    state.messageImagePreviews = state.messageImagePreviews.filter((item) => item.sessionId === incomingSessionId)
  }
  const snapshotLines = transcriptHistory.sync(incomingSessionId, payload.history, payload.lines || [])
  runtimeLines.replace(incomingSessionId === previousSessionId && !viewChanged ? reconcileActivitySnapshot(snapshotLines, state.lines) : snapshotLines)
  if (viewChanged) finishAgentViewSwitch()
  void transcriptHistory.prefetch().then(async () => {
    await nextTick()
    const el = transcript.value
    if (el && el.scrollHeight <= el.clientHeight + 1 && historyStatus.value.hasMore && !historyStatus.value.error) void loadEarlierHistory()
  })
  if (state.toolDetailLineId !== undefined && !state.lines.some((line) => String(line.id) === String(state.toolDetailLineId))) closeToolDetail()
  if (state.compactionDetailLineId !== undefined && !state.lines.some((line) => String(line.id) === String(state.compactionDetailLineId))) closeCompactionDetail()
  syncMessageImagePreviewsFromLines(state.lines)
  state.status = payload.status || state.status
  syncCoreTimings(payload.status)
  updateComposerMetricTargets()
  state.demoMode = payload.demoMode === true
  state.busy = !!payload.busy
  state.runControl = payload.runControl ? { ...payload.runControl, receivedAt: performance.now() } : { state: 'idle', canPause: false, canResume: false }
  state.queuedInput = payload.queuedInput
  state.queuedAttachments = payload.queuedAttachments || []
  state.backgroundTaskCount = payload.backgroundTaskCount || 0
  state.backgroundTasks = payload.backgroundTasks || []
  state.agentTaskHistory = payload.agentTaskHistory || []
  state.terminalTaskHistory = payload.terminalTaskHistory || []
  state.observedBackgroundTasks = payload.observedBackgroundTasks || []
  state.observedTerminalTaskHistory = payload.observedTerminalTaskHistory || []
  if (state.backgroundTaskDetail) {
    const currentTask = allBackgroundTasks.value.find((task) => backgroundTaskKey(task) === backgroundTaskKey(state.backgroundTaskDetail))
    if (currentTask) state.backgroundTaskDetail = { ...currentTask }
    else if (state.backgroundTaskDetail.kind === 'terminal' && state.backgroundTaskDetail.ownerSessionId === payload.session?.sessionId) {
      state.backgroundTaskDetail = { ...state.backgroundTaskDetail, status: 'unknown', outputAvailability: 'unavailable' }
    } else closeBackgroundTaskDetail()
  }
  state.backgroundSessionRunCount = payload.backgroundSessionRunCount || 0
  state.runningSessionIds = payload.runningSessionIds || []
  // Only the first snapshot of a connection carries it; later changes arrive as model.speed events.
  if (payload.modelSpeed) applyModelSpeed(payload.modelSpeed)
  state.session = payload.session
  state.modelSettings = payload.modelSettings
  const acceptFastMode = payload.fastModeRevision === undefined || payload.fastModeRevision >= fastModeServerRevision
  const previousPendingFastMode = state.pendingSessionSettings.fastMode
  state.pendingSessionSettings = { ...(payload.pendingSessionSettings || {}) }
  if (!acceptFastMode) {
    if (previousPendingFastMode === undefined) delete state.pendingSessionSettings.fastMode
    else state.pendingSessionSettings.fastMode = previousPendingFastMode
  }
  state.cwd = payload.cwd || ''
  if (acceptFastMode) {
    state.fastMode = payload.fastMode === true
    fastModeServerRevision = payload.fastModeRevision ?? fastModeServerRevision
  }
  state.appPrompt = payload.appPrompt || { hasActivePrompt: false, activePrompt: undefined }
  rememberRuntimeSession(payload.session, allowRuntimeSessionChange)
  if (incomingSessionId && incomingSessionId !== previousSessionId) void Promise.all([fetchSessionPlugins(), fetchSessionTools()])
  if (state.sessionResumeLoading) {
    const sessionId = payload.session?.sessionId || ''
    if (state.pendingResumeSessionId && sessionId === state.pendingResumeSessionId) {
      state.sessionResumeLoading = false
      state.pendingResumeSessionId = ''
    }
  }
  if (payload.catalog) state.catalog = payload.catalog
  if (payload.interactive) state.interactive = payload.interactive
  if (payload.tips) state.tips = payload.tips
  if (payload.tipIndex !== undefined && state.tipIndex === 0) state.tipIndex = payload.tipIndex
  state.connected = true
  state.connecting = false
  previousBackgroundTaskStatuses = backgroundTaskStatusMap(state.backgroundTasks)
  pruneRenderedLineCache()
  if (shouldFollow) scheduleTranscriptScrollBottom()
}

function syncPromptLibrary(items, preferredId = state.selectedPromptId) {
  const nextItems = (items || []).map(normalizePromptItem).filter(Boolean)
  state.promptLibrary = nextItems
  const current = nextItems.find((item) => item.id === preferredId) || nextItems[0] || null
  state.selectedPromptId = current?.id || ''
  syncPromptDraft(current || createEmptyPromptDraft())
}

function syncPromptDraft(item) {
  promptDraft.id = item?.id || ''
  promptDraft.title = item?.title || ''
  promptDraft.content = item?.content || ''
  promptDraft.usage = item?.usage || ''
}

function togglePromptManager() {
  openPromptManager()
}

async function openPromptManager(promptId) {
  if (authState.isolation || !await leaveAppearance()) return
  state.activePanel = 'prompts'
  state.promptManagerOpen = true
  if (promptId) state.selectedPromptId = promptId
  const current = state.promptLibrary.find((item) => item.id === state.selectedPromptId) || state.promptLibrary[0] || createEmptyPromptDraft()
  state.selectedPromptId = current.id || ''
  syncPromptDraft(current)
}

function editPromptItem(item) {
  state.selectedPromptId = item.id
  openPromptManager(item.id)
}

function newPromptItem() {
  state.selectedPromptId = ''
  syncPromptDraft(createEmptyPromptDraft())
  state.activePanel = 'prompts'
  state.promptManagerOpen = true
}

function selectPromptItem(item) {
  state.selectedPromptId = item.id
  syncPromptDraft(item)
}

async function savePromptItem() {
  const normalized = normalizePromptItem({
    id: promptDraft.id || createPromptId(),
    title: promptDraft.title,
    content: promptDraft.content,
    usage: promptDraft.usage,
  })
  if (!normalized) {
    notify('标题和内容不能为空')
    return
  }
  try {
    const result = await postJson('/api/prompt-library', { item: normalized })
    syncPromptLibrary(result.items, normalized.id)
  } catch (error) {
    notify(error.message || String(error))
    return
  }
  notify('已保存提示词')
}

async function deletePromptItem() {
  const id = String(promptDraft.id || '').trim()
  if (!id) {
    syncPromptDraft(createEmptyPromptDraft())
    return
  }
  const removed = state.promptLibrary.find((item) => item.id === id)
  if (!removed) return
  const confirmed = await requestConfirmation({
    title: '删除提示词？',
    message: `“${removed.title}”删除后无法恢复。`,
    confirmLabel: '确认删除',
    tone: 'danger',
  })
  if (!confirmed) return
  try {
    const result = await postJson('/api/prompt-library/delete', { id })
    syncPromptLibrary(result.items)
  } catch (error) {
    notify(error.message || String(error))
    return
  }
  if (activeAppPrompt.value?.id === removed.id) void clearAppPrompt({ confirm: false })
  notify('已删除提示词')
}

async function applyPromptItem(item) {
  const normalized = normalizePromptItem(item)
  if (!normalized) {
    notify('提示词无效')
    return
  }
  const current = activeAppPrompt.value
  const isDifferentPrompt = current && (
    current.id !== normalized.id
    || String(current.content || '').trim() !== normalized.content
  )
  if (isDifferentPrompt) {
    const samePromptUpdated = current.id === normalized.id
    const confirmed = await requestConfirmation({
      title: samePromptUpdated ? '更新当前提示词？' : '切换当前提示词？',
      message: samePromptUpdated
        ? `“${normalized.title}”的内容已经变化。重新应用会影响模型对后续问题的理解和回答方式。`
        : `将从“${current.title || current.id || '当前提示词'}”切换为“${normalized.title}”。提示词变化会影响模型对后续问题的理解和回答方式。`,
      confirmLabel: samePromptUpdated ? '确认更新' : '确认切换',
    })
    if (!confirmed) return
  }
  try {
    const result = await postJson('/api/app-prompt', {
      id: normalized.id,
      title: normalized.title,
      usage: normalized.usage,
      source: 'sidebar-library',
      content: normalized.content,
    })
    if (result?.ok !== false) {
      state.appPrompt = result.appPrompt || { hasActivePrompt: true, activePrompt: normalized }
      notify(`已应用：${normalized.title}`)
    }
  } catch (error) {
    notifyActionError(error, '应用提示词失败')
  }
}

async function clearAppPrompt(options = {}) {
  if (!activeAppPrompt.value) return
  if (options.confirm !== false) {
    const confirmed = await requestConfirmation({
      title: '清除当前提示词？',
      message: '清除后，模型将不再遵循当前应用提示词，这会改变它对后续问题的理解和回答方式。',
      confirmLabel: '确认清除',
      tone: 'danger',
    })
    if (!confirmed) return
  }
  try {
    const result = await postJson('/api/app-prompt', { clear: true })
    if (result?.ok !== false) {
      state.appPrompt = result.appPrompt || { hasActivePrompt: false, activePrompt: undefined }
      notify('已清空应用提示词')
    }
  } catch (error) {
    notifyActionError(error, '清空提示词失败')
  }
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
  })
  return new Promise((resolve) => {
    confirmDialogResolver = resolve
  })
}

function resolveConfirmation(confirmed) {
  const resolve = confirmDialogResolver
  confirmDialogResolver = undefined
  state.confirmDialog.open = false
  resolve?.(confirmed === true)
}

function handlePromptDragStart(event, item) {
  draggingPromptId.value = item.id
  if (!event?.dataTransfer) return
  event.dataTransfer.effectAllowed = 'copy'
  event.dataTransfer.setData('application/x-neoctl-prompt-id', item.id)
  event.dataTransfer.setData('text/plain', item.title)
}

function handleComposerDragOver(event) {
  const types = Array.from(event?.dataTransfer?.types || [])
  const draggingFiles = hasDraggedFiles(event)
  if (!types.includes('application/x-neoctl-prompt-id') && !draggingFiles) return
  event.preventDefault()
  state.composerDropActive = true
  state.composerDropMode = draggingFiles ? 'files' : 'prompt'
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

function handleComposerDragLeave(event) {
  if (event?.currentTarget && event?.relatedTarget && event.currentTarget.contains(event.relatedTarget)) return
  state.composerDropActive = false
  state.composerDropMode = 'prompt'
}

async function handleComposerDrop(event) {
  const files = filesFromDataTransfer(event?.dataTransfer)
  if (files.length) {
    event.preventDefault()
    state.composerDropActive = false
    state.composerDropMode = 'prompt'
    draggingPromptId.value = ''
    if (isDesktop()) {
      notify('请更新桌面端后重试')
      return
    }
    await uploadFiles(files)
    composer.value?.focus()
    return
  }

  const promptId = event?.dataTransfer?.getData('application/x-neoctl-prompt-id') || draggingPromptId.value
  state.composerDropActive = false
  state.composerDropMode = 'prompt'
  if (!promptId) return
  event.preventDefault()
  const item = state.promptLibrary.find((entry) => entry.id === promptId)
  draggingPromptId.value = ''
  if (!item) {
    notify('未找到提示词')
    return
  }
  await applyPromptItem(item)
}

function hasDraggedFiles(event) {
  const types = Array.from(event?.dataTransfer?.types || [])
  if (types.includes('Files')) return true
  return Array.from(event?.dataTransfer?.items || []).some((item) => item.kind === 'file')
}

function filesFromDataTransfer(dataTransfer) {
  const files = Array.from(dataTransfer?.files || [])
  if (files.length) return files
  return Array.from(dataTransfer?.items || [])
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter(Boolean)
}

function handlePromptDragEnd() {
  draggingPromptId.value = ''
  state.composerDropActive = false
  state.composerDropMode = 'prompt'
}

function handlePromptSortDragStart(event, item) {
  sortingPromptId.value = item.id
  promptSortTargetId.value = ''
  if (!event?.dataTransfer) return
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-neoctl-prompt-sort-id', item.id)
  event.dataTransfer.setData('text/plain', item.title)
}

function handlePromptSortDragOver(event, item) {
  const sourceId = sortingPromptId.value || event?.dataTransfer?.getData('application/x-neoctl-prompt-sort-id')
  if (!sourceId || sourceId === item.id) return
  event.preventDefault()
  const rect = event.currentTarget?.getBoundingClientRect?.()
  promptSortTargetId.value = item.id
  promptSortPosition.value = rect && event.clientY > rect.top + rect.height / 2 ? 'after' : 'before'
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
}

async function handlePromptSortDrop(event, targetItem) {
  event.preventDefault()
  const sourceId = event?.dataTransfer?.getData('application/x-neoctl-prompt-sort-id') || sortingPromptId.value
  const position = promptSortPosition.value
  resetPromptSortState()
  if (!sourceId || sourceId === targetItem.id) return
  const current = [...state.promptLibrary]
  const sourceIndex = current.findIndex((item) => item.id === sourceId)
  if (sourceIndex < 0) return
  const [source] = current.splice(sourceIndex, 1)
  const targetIndex = current.findIndex((item) => item.id === targetItem.id)
  if (targetIndex < 0) return
  current.splice(targetIndex + (position === 'after' ? 1 : 0), 0, source)
  state.promptLibrary = current
  try {
    const result = await postJson('/api/prompt-library/reorder', { ids: current.map((item) => item.id) })
    syncPromptLibrary(result.items, state.selectedPromptId)
    notify('提示词顺序已更新')
  } catch (error) {
    await fetchPromptLibrary()
    notify(error.message || String(error))
  }
}

function resetPromptSortState() {
  sortingPromptId.value = ''
  promptSortTargetId.value = ''
  promptSortPosition.value = 'before'
}

const demoTrigger = createDemoTrigger()
const demoStarting = ref(false)
watch(() => state.session?.sessionId, () => demoTrigger.reset())
watch(() => [state.busy, state.lines.length, input.value, state.attachments.length], () => demoTrigger.reset())

function resetDemoGestureOutside(event) {
  if (!event.target?.closest?.('[data-demo-trigger]')) demoTrigger.reset()
}

async function onRuntimeContextClick() {
  // Disabled: keep the runtime-context presentation, but do not enter demo on five clicks.
  /*
  const sessionId = state.session?.sessionId || ''
  const eligible = !adminViewing.value && state.connected && !state.busy && !state.demoMode && !demoStarting.value
    && !composerActionPending.value && !input.value.trim() && !state.attachments.length
    && !state.queuedInput && !state.backgroundTaskCount && !state.lines.some(line => line.kind !== 'system')
  if (!demoTrigger.click(sessionId, eligible)) return
  demoStarting.value = true
  const url = runtimeUrl('/api/demo')
  try {
    const response = await appFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    const result = await response.json()
    if (!response.ok || !result.ok) throw new Error(result.error || '无法进入演示模式')
    if (state.session?.sessionId === sessionId) notify('已进入演示模式')
  } catch (error) {
    if (state.session?.sessionId === sessionId) notify(error.message || String(error))
  } finally { demoStarting.value = false }
  */
}

async function submit() {
  if (state.observing) return // a subagent view is read-only
  if (state.runControl.state === 'resuming') return
  if (composerActionPending.value) return
  if (adminViewing.value) return
  const text = input.value
  if (!text.trim() && state.attachments.length === 0) return
  const attachments = [...state.attachments]
  const imageAttachments = attachments.filter((attachment) => attachment.kind === 'image')
  const fileAttachments = attachments.filter((attachment) => attachment.kind === 'file' && attachment.absolutePath)
  const submitText = textWithAttachmentLabels(text, imageAttachments)
  cacheMessageImagePreviews(imageAttachments, submitText)
  const draftOwner = composerDrafts.owner
  input.value = ''
  state.attachments = []
  resetComposerHeight()
  composerActionPending.value = true
  try {
    const res = await appFetch(runtimeUrl('/api/submit'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: submitText, attachments: [...imageAttachments, ...fileAttachments] }),
    })
    const body = await res.json()
    if (!res.ok || body?.error) throw new Error(body.error || `submit ${res.status}`)
  } catch (error) {
    // Restore into the session it was typed in; the user may have switched while sending.
    if (!composerDrafts.isLive(draftOwner)) composerDrafts.stashIfEmpty(draftOwner, { text, attachments })
    else if (!input.value && !state.attachments.length) {
      input.value = text
      state.attachments = attachments
    }
    notify(error.message || String(error))
  } finally {
    composerActionPending.value = false
  }
}

async function interruptAndSubmit() {
  if (state.observing) return
  if (state.demoMode && composerHasDraft.value) return submit()
  if (composerActionPending.value) return
  if (!composerHasDraft.value) {
    if (state.queuedInput) await sendQueuedNow()
    else await toggleRunPause()
    return
  }
  const text = input.value
  const attachments = [...state.attachments]
  const imageAttachments = attachments.filter((attachment) => attachment.kind === 'image')
  const fileAttachments = attachments.filter((attachment) => attachment.kind === 'file' && attachment.absolutePath)
  const submitText = textWithAttachmentLabels(text, imageAttachments)
  cacheMessageImagePreviews(imageAttachments, submitText)
  input.value = ''
  state.attachments = []
  resetComposerHeight()
  composerActionPending.value = true
  try {
    await postJson('/api/submit-now', { text: submitText, attachments: [...imageAttachments, ...fileAttachments] })
  } catch (error) {
    notify(error.message || String(error))
  } finally {
    composerActionPending.value = false
  }
}

async function toggleRunPause() {
  if (composerActionPending.value || state.observing) return
  composerActionPending.value = true
  try {
    await postJson(state.runControl.canResume ? '/api/run/continue' : '/api/run/pause', {})
  } catch (error) {
    notifyActionError(error, '暂停或继续失败')
  } finally {
    composerActionPending.value = false
  }
}

async function retractQueuedInput() {
  if (composerActionPending.value) return
  composerActionPending.value = true
  try {
    const result = await postJson('/api/queue/cancel', {})
    notify(result.cancelled ? '已撤回排队消息' : '没有待撤回的消息')
  } catch (error) {
    notifyActionError(error, '撤回排队消息失败')
  } finally {
    composerActionPending.value = false
  }
}

async function sendQueuedNow() {
  if (composerActionPending.value) return
  composerActionPending.value = true
  try {
    const result = await postJson('/api/queue/send-now', {})
    notify(result.interrupted ? '已打断并发送排队消息' : '已发送排队消息')
  } catch (error) {
    notifyActionError(error, '发送排队消息失败')
  } finally {
    composerActionPending.value = false
  }
}

// Freeze both the URL and UI generation before any await (including queued toggles).
function captureSessionSetting(path) {
  const url = runtimeUrl(path)
  const epoch = sessionSettingsEpoch
  const revision = sessionSettingsSyncRevision
  return { url, revision, isCurrent: () => epoch === sessionSettingsEpoch && url === runtimeUrl(path) }
}

async function reconcileSessionSetting(request, isLatest = () => true) {
  if (!request.isCurrent() || !isLatest() || request.revision === sessionSettingsSyncRevision) return
  // A next-round SSE can overtake its deferred HTTP acknowledgement. Read the
  // owner again rather than reviving an already-applied pending patch forever.
  const revision = sessionSettingsSyncRevision
  try {
    const target = new URL(request.url, window.location.origin)
    target.pathname = '/api/state'
    const res = await appFetch(`${target.pathname}${target.search}`, { cache: 'no-store' })
    const snapshot = await res.json()
    if (res.ok && request.isCurrent() && isLatest() && revision === sessionSettingsSyncRevision) applySync(snapshot)
  } catch {
    // Subsequent SSE/reconnection will reconcile the owner if the read is offline.
  }
}

function resetSessionSettingsUi() {
  fastModeServerRevision = 0
  fastModeFallbackRevision = -1
  fastModeNotifiedRevision = -1
  sessionSettingsEpoch += 1
  fastModeMutationVersion += 1
  fastModeMutationQueue = Promise.resolve()
  state.fastModeMutating = false
  state.compactSaving = false
  state.modelSaving = false
  state.contextWindowSaving = false
  state.modelModalOpen = false
  state.contextWindowModalOpen = false
  state.modelError = ''
  state.contextWindowError = ''
  state.workspaceScope.open = false
  state.workspaceScope.paths = []
  state.workspaceScope.loading = false
  state.workspaceScope.mutating = false
  state.cwdPicker.open = false
  state.cwdPicker.loading = false
  state.cwdPicker.mutating = false
  document.body.classList.remove('cwd-picker-lock')
  state.pendingSessionSettings = {}
  settingsReturnFocus = undefined
  document.body.classList.remove('context-window-open')
}

function notifySetting(label, result) {
  notify(`${label}${result.deferred === true ? '将在下一轮生效' : '已生效'}`)
}

function focusSettingsDialog(selector) {
  settingsReturnFocus = document.activeElement
  document.body.classList.add('context-window-open')
  nextTick(() => document.querySelector(selector)?.focus())
}

function restoreSettingsFocus() {
  document.body.classList.remove('context-window-open')
  if (settingsReturnFocus?.isConnected) settingsReturnFocus.focus()
  settingsReturnFocus = undefined
}

function trapSettingsFocus(event) {
  if (event.key !== 'Tab') return
  const controls = [...event.currentTarget.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]')]
    .filter(el => el.getClientRects().length)
  const first = controls[0]
  const last = controls.at(-1)
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
}

async function compressSession() {
  if (state.compactSaving || state.pendingSessionSettings.compact) return
  const request = captureSessionSetting('/api/compact')
  state.compactSaving = true
  try {
    const result = await postJson(request.url, {}, true)
    if (!request.isCurrent()) return
    if (result.deferred) state.pendingSessionSettings.compact = true
    notify(result.deferred ? '将在下次调用前压缩上下文' : '上下文压缩完成')
    await reconcileSessionSetting(request)
  } catch (error) {
    if (request.isCurrent()) notifyActionError(error, '压缩上下文失败')
  } finally {
    if (request.isCurrent()) state.compactSaving = false
  }
}

function openModelModal() {
  state.modelDraft = selectedModelSettings.value.model || ''
  const reasoning = selectedModelSettings.value.reasoning
  state.reasoningDraft = reasoning?.effort || 'high'
  state.modelSearch = ''
  state.modelError = ''
  state.modelModalOpen = true
  focusSettingsDialog('#session-model-search')
}

function closeModelModal() {
  state.modelModalOpen = false
  state.modelError = ''
  restoreSettingsFocus()
}

async function saveSessionModel() {
  if (state.modelSaving || !state.modelDraft) return
  const request = captureSessionSetting('/api/session-model')
  const model = state.modelDraft
  if (!modelOptions.value.includes(model)) { state.modelError = '当前模型不支持此接口，请重新选择'; return }
  if (!modelReasoningOptions.value.length && state.catalog.modelReasoningEnabled?.[model] !== false) { state.modelError = '请先在模型库配置可用推理档位'; return }
  if (modelReasoningOptions.value.length && !modelReasoningOptions.value.includes(state.reasoningDraft)) { state.modelError = '请选择此模型支持的推理强度'; return }
  const reasoning = modelReasoningOptions.value.length ? state.reasoningDraft : 'off'
  state.modelSaving = true
  state.modelError = ''
  try {
    const result = await postJson(request.url, { model, reasoning }, true)
    if (!request.isCurrent()) return
    delete state.pendingSessionSettings.model
    delete state.pendingSessionSettings.reasoning
    if (result.deferred) Object.assign(state.pendingSessionSettings, { model: result.modelSettings.model, reasoning: result.modelSettings.reasoning })
    else state.modelSettings = result.modelSettings
    closeModelModal()
    notifySetting('模型', result)
    await reconcileSessionSetting(request)
  } catch (error) {
    if (request.isCurrent()) state.modelError = actionErrorMessage(error, '模型切换失败')
  } finally {
    if (request.isCurrent()) state.modelSaving = false
  }
}

function openContextWindowModal() {
  state.contextWindowDraft = currentContextWindowK.value
  state.contextWindowError = ''
  state.contextWindowModalOpen = true
  focusSettingsDialog('#context-window-input')
}

function closeContextWindowModal() {
  state.contextWindowModalOpen = false
  state.contextWindowError = ''
  restoreSettingsFocus()
}

function normalizeContextWindowDraft() {
  state.contextWindowError = ''
}

async function saveContextWindow() {
  if (state.contextWindowSaving) return
  const value = String(state.contextWindowDraft || '').trim()
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value) * 1000) || Number(value) <= 0) {
    state.contextWindowError = '请输入大于 0 的整数'
    return
  }
  const request = captureSessionSetting('/api/context-window')
  state.contextWindowSaving = true
  state.contextWindowError = ''
  try {
    const result = await postJson(request.url, { value }, true)
    if (!request.isCurrent()) return
    const tokens = Number(result.contextWindowTokens)
    if (result.deferred) {
      state.pendingSessionSettings.contextWindowTokens = tokens
    } else {
      delete state.pendingSessionSettings.contextWindowTokens
      const metrics = state.status?.metrics || {}
      state.status = {
        ...state.status,
        metrics: {
          ...metrics,
          contextWindowTokens: tokens,
          contextWindowSource: 'session',
          contextUsageRatio: tokens > 0 ? Number(metrics.estimatedInputTokens || 0) / tokens : undefined,
        },
      }
      updateComposerMetricTargets()
    }
    closeContextWindowModal()
    notifySetting('上下文窗口', result)
    await reconcileSessionSetting(request)
  } catch (error) {
    if (request.isCurrent()) state.contextWindowError = actionErrorMessage(error, '调整失败')
  } finally {
    if (request.isCurrent()) state.contextWindowSaving = false
  }
}

function notifyFastModeFallback() {
  if (fastModeFallbackRevision !== fastModeServerRevision || fastModeNotifiedRevision === fastModeFallbackRevision) return
  fastModeNotifiedRevision = fastModeFallbackRevision
  notify('快速模式不可用，已切换普通模式，继续执行')
}

function toggleFastMode() {
  const enabled = !selectedFastMode.value
  const version = ++fastModeMutationVersion
  const request = captureSessionSetting('/api/fast-mode')
  state.fastModeDraft = enabled
  state.fastModeMutating = true

  fastModeMutationQueue = fastModeMutationQueue
    .catch(() => undefined)
    .then(() => postJson(request.url, { enabled }, true))
    .then(async (result) => {
      if (!request.isCurrent() || version !== fastModeMutationVersion) return
      if (result.fastModeRevision !== undefined && (result.fastModeRevision < fastModeServerRevision || result.fastModeRevision === fastModeFallbackRevision)) {
        state.fastModeMutating = false
        notifyFastModeFallback()
        return
      }
      fastModeServerRevision = result.fastModeRevision ?? fastModeServerRevision
      if (result.deferred) state.pendingSessionSettings.fastMode = result.fastMode === true
      else {
        delete state.pendingSessionSettings.fastMode
        state.fastMode = result.fastMode === true
      }
      state.fastModeMutating = false
      notify(result.fastMode === true
        ? (result.deferred ? '快速模式将在下一轮 API 调用时生效，消耗倍率增加' : '已开启快速模式，消耗倍率增加')
        : (result.deferred ? '普通模式将在下一轮 API 调用时生效' : '已切换普通模式'))
      await reconcileSessionSetting(request, () => version === fastModeMutationVersion)
    })
    .catch(async (error) => {
      if (!request.isCurrent() || version !== fastModeMutationVersion) return
      state.fastModeMutating = false
      notify('切换失败，已恢复原状态')
      // This refresh is also owner-bound; never apply an old session's response.
      try {
        const res = await appFetch(request.url.replace('/api/fast-mode?', '/api/state?'))
        const snapshot = await res.json()
        if (res.ok && request.isCurrent() && version === fastModeMutationVersion) applySync(snapshot)
      } catch {}
    })
}

async function openSessions() {
  if (!await leaveAppearance()) return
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
    if (sessionSearch.value.trim()) url.searchParams.set('q', sessionSearch.value.trim())
    const res = await appFetch(url.pathname + url.search, { signal: controller.signal })
    const body = await res.json().catch(() => ({}))
    if (version !== sessionListRequest) return
    if (!res.ok || body?.error || body?.ok === false) throw requestError(body, res.status)
    state.sessions = body.sessions || []
    sessionTotal.value = body.total ?? state.sessions.length
    sessionTotalCount.value = body.totalCount ?? sessionTotal.value
    sessionPage.value = body.page ?? page
    state.runningSessionIds = body.runningSessionIds || []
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
  if (!window.confirm(`删除账号 ${user.username}？历史会话将保留。`)) return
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

async function resumeSession(sessionOrId, { quick = false } = {}) {
  if (sessionDeleting.value) return
  if (!await leaveAppearance()) return
  const session = typeof sessionOrId === 'object' ? sessionOrId : { sessionId: sessionOrId }
  const sessionId = session.sessionId
  const owner = adminViewing.value ? session.ownerUsername || authState.adminOwnerUsername : ''
  const key = `${owner}:${sessionId}`
  if (quickPendingKey.value === key) return
  if (isCurrentSession(sessionId) && (!adminViewing.value || owner === authState.adminOwnerUsername) && !quickPendingKey.value) {
    state.activePanel = 'chat'
    return
  }
  sessionOpenController?.abort()
  const controller = new AbortController(), version = ++sessionOpenVersion
  sessionOpenController = controller
  quickPendingKey.value = key
  state.pendingResumeSessionId = sessionId
  // Keep the current transcript visible while fetching a quick-switch target.
  state.sessionResumeLoading = !quick
  try {
    const target = new URL(runtimeUrl('/api/state'), location.href)
    target.searchParams.set('sessionId', sessionId)
    if (owner) target.searchParams.set('ownerUsername', owner)
    // runtimeUrl already applies the app base; preserve the explicitly selected admin owner.
    const response = await fetch(target.href, { signal: controller.signal })
    if (response.status === 401) window.dispatchEvent(new Event('neo-auth-required'))
    const snapshot = await response.json()
    if (version !== sessionOpenVersion) return
    if (!response.ok || snapshot.error || snapshot.session?.sessionId !== sessionId) throw requestError(snapshot, response.status)
    disconnectRuntimeEvents()
    resetSessionSettingsUi()
    if (adminViewing.value) {
      authState.adminOwnerUsername = owner
      sessionStorage.setItem(ADMIN_OWNER_STORAGE_KEY, owner)
    }
    runtimeSessionId = sessionId
    allowRuntimeSessionChange = false
    sessionStorage.setItem(RUNTIME_SESSION_ID_KEY, sessionId)
    switchComposerDraft(key)
    applySync(snapshot)
    state.activePanel = 'chat'
    connectEvents()
    if (!quick) notify(adminViewing.value ? `已打开 ${owner} 的会话` : '已打开会话')
  } catch (error) {
    if (version === sessionOpenVersion && error.name !== 'AbortError') notifyActionError(error, '打开会话失败，保留原会话')
  } finally {
    if (version === sessionOpenVersion) {
      state.sessionResumeLoading = false
      state.pendingResumeSessionId = ''
      quickPendingKey.value = ''
    }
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

async function newSession() {
  if (sessionDeleting.value && runtimeSessionId) return
  if (!await leaveAppearance()) return
  if (adminViewing.value) return
  sessionOpenVersion++; sessionOpenController?.abort(); quickPendingKey.value = ''
  resetSessionSettingsUi()
  const previousDraftKey = composerDrafts.owner
  switchComposerDraft(PENDING_NEW_SESSION)
  const previousTabId = runtimeTabId
  const previousSessionId = runtimeSessionId
  disconnectRuntimeEvents()
  runtimeTabId = randomRuntimeId()
  runtimeSessionId = ''
  allowRuntimeSessionChange = true
  sessionStorage.setItem(RUNTIME_TAB_ID_KEY, runtimeTabId)
  sessionStorage.removeItem(RUNTIME_SESSION_ID_KEY)
  state.sessionResumeLoading = true
  state.pendingResumeSessionId = ''
  const connected = await fetchState({ silent: true })
  if (connected) {
    state.activePanel = 'chat'
    quickListRevision.value++
    notify('已创建新会话')
    connectEvents()
  } else {
    const restored = await restoreRuntimeBinding(previousTabId, previousSessionId)
    if (restored && previousDraftKey !== null) switchComposerDraft(previousDraftKey)
    notify(restored ? '新建会话失败，已恢复原会话' : '新建会话失败，运行时连接已断开')
  }
  state.sessionResumeLoading = false
}

function isCurrentSession(sessionId) {
  return Boolean(sessionId) && String(state.session?.sessionId || '') === String(sessionId)
}

function isRunningSession(sessionId) {
  return state.runningSessionIds.includes(sessionId)
}

const sessionContextTarget = ref(null)
const sessionDeleting = ref(false)
function sessionDeleteReason(session) {
  if (!session) return ''
  if (adminViewing.value) return '管理员查看模式不可删除会话'
  if (state.sessionResumeLoading || quickPendingKey.value) return '请等待会话切换完成'
  if (sessionDeleting.value) return '正在删除会话'
  if (isRunningSession(session.sessionId)) return '运行中的会话不可删除'
  return ''
}
const sessionContextReason = computed(() => sessionDeleteReason(sessionContextTarget.value?.session))
function openSessionContext(event, session) {
  const bounds = event.currentTarget?.getBoundingClientRect()
  const keyboard = event.type === 'keydown' || (!event.clientX && !event.clientY)
  sessionContextTarget.value = {
    session, origin: event.currentTarget,
    x: keyboard ? bounds?.left || 8 : event.clientX,
    y: keyboard ? bounds?.bottom || 8 : event.clientY,
  }
}
watch(() => state.activePanel, () => { sessionContextTarget.value = null })
// First load, or a new session receiving its id: bind the live composer without swapping its content.
watch(() => state.session?.sessionId, () => composerDrafts.adopt(currentComposerDraftKey()), { immediate: true })

async function replaceDeletedSession() {
  disconnectRuntimeEvents()
  runtimeSessionId = ''; sessionStorage.removeItem(RUNTIME_SESSION_ID_KEY)
  state.session = null; runtimeLines.replace([])
  await newSession()
}

async function openReplacementSession(sessionId) {
  sessionOpenVersion++; sessionOpenController?.abort(); quickPendingKey.value = ''
  disconnectRuntimeEvents()
  rememberRuntimeSession({ sessionId }, true)
  switchComposerDraft(composerDraftKey(sessionId))
  state.sessionResumeLoading = true
  state.activePanel = 'chat'
  try { await fetchState({ silent: true }); quickListRevision.value++; connectEvents() }
  finally { state.sessionResumeLoading = false }
}

async function deleteSession(sessionOrId) {
  const session = typeof sessionOrId === 'object' ? sessionOrId : state.sessions.find(item => item.sessionId === sessionOrId) || {sessionId:sessionOrId}
  const sessionId = session.sessionId
  const reason = sessionDeleteReason(session)
  if (reason) { notify(reason); return }
  const confirmed = await requestConfirmation({
    title: '删除会话？',
    message: `“${session?.title || sessionId || '这个会话'}”删除后无法恢复。${isCurrentSession(sessionId) ? '删除后将打开新会话。' : ''}`,
    confirmLabel: '确认删除',
    tone: 'danger',
  })
  if (!confirmed) return
  const changedReason = sessionDeleteReason(session)
  if (changedReason) { notify(changedReason); return }
  try {
    sessionDeleting.value = true
    const current = isCurrentSession(sessionId)
    if (current) disconnectRuntimeEvents()
    const result = await postJson('/api/sessions/delete', { sessionId })
    // Unsent content goes away with its session.
    if (composerDrafts.release(composerDraftKey(sessionId))) { input.value = ''; state.attachments = []; resetComposerHeight() }
    if (current) {
      if (result.replacementSessionId) await openReplacementSession(result.replacementSessionId)
      else {
        await replaceDeletedSession()
      }
    }
    if (state.activePanel === 'sessions') await loadSessionPage(sessionPage.value)
    quickListRevision.value++
    notify('会话已删除')
  } catch (error) {
    notifyActionError(error, '删除会话失败')
    if (isCurrentSession(sessionId)) connectEvents()
    // Show the server's truth instead of a stale row (e.g. already deleted elsewhere).
    quickListRevision.value++
    if (state.activePanel === 'sessions') void loadSessionPage(sessionPage.value)
  } finally { sessionDeleting.value = false }
}

const privilegedSettingsTitles = { prompt: '提示词', model: '模型', cpa: 'CPA', tools: '工具', plugins: '插件', feedback: '框架改进建议' }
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
function openDesktopSettings() {
  if (state.activePanel === 'settings') void returnToChat()
  else void openLogin()
}
function toggleSessionManager() {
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
  await fetchRuntimeContext()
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

function formatSessionTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date)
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

class ActionRequestError extends Error {
  constructor(message, code = '') {
    super(message)
    this.name = 'ActionRequestError'
    this.code = code
  }
}

function requestError(value, status) {
  const code = String(value?.errorCode || (status === 404 ? 'API_NOT_FOUND' : ''))
  return new ActionRequestError(value?.error || `请求失败（${status}）`, code)
}

function actionErrorMessage(error, fallback = '操作失败') {
  const code = String(error?.code || '')
  if (code && ACTION_ERROR_MESSAGES[code]) return ACTION_ERROR_MESSAGES[code]
  const detail = String(error?.message || error || '').trim()
  return detail ? `${fallback}：${detail}` : fallback
}

function notifyActionError(error, fallback) {
  notify(actionErrorMessage(error, fallback))
}

function lineText(line) {
  const baseText = stripHiddenAttachmentManifest(stripImageOperationHint(stripImageLabels(line.text || '')))
  const text = line.kind === 'system' || line.kind === 'meta' ? localizeSystemText(baseText) : baseText
  return text
}

function localizeSystemText(text) {
  return String(text || '')
    .replace(/^Interactive web UI enabled\.\s*Type \/help for commands\.\s*/i, '工作台已连接。')
    .replace(/\bSession:\s*/gi, '会话：')
    .replace(/\bTip:\s*/gi, '提示：')
    .replace(/Start fresh/gi, '重新开始')
    .replace(/\/reset clears the visible conversation and adds a reset marker so you can start a fresh thread in the same session\./gi, '`/reset` 会清空当前可见对话，并插入一个重置标记，方便你在同一会话中重新开始。')
    .replace(/^new session\s+/i, '已新建会话：')
    .replace(/^deleted session\s+/i, '已删除会话：')
    .replace(/^resumed session\s+(.+?):\s+(\d+)\s+messages?\s+from\s+(.+)$/i, '已恢复会话：$1，共载入 $2 条消息，来源：$3')
    .replace(/\((\d+)\s+resumed messages\)/gi, '（已恢复 $1 条消息）')
    .replace(/\bType \/help for commands\./gi, '')
}

function lineTitle(line) {
  if (line.kind === 'tool' || line.toolName) {
    const name = exactToolName(line)
    if (line?.toolPresentation?.label) return String(line.toolPresentation.label)
    if (isPlanToolLine(line)) return '任务计划'
    if (line.title) return LINE_TITLE_LABELS[line.title] || LINE_TITLE_LABELS[String(line.title).toLowerCase()] || line.title
    return LINE_TITLE_LABELS[name] || name
  }
  if (line.title) return LINE_TITLE_LABELS[line.title] || LINE_TITLE_LABELS[String(line.title).toLowerCase()] || line.title
  if (line.kind === 'assistant') return '助手'
  if (line.kind === 'user') return '你'
  if (line.kind === 'thinking') return '思考'
  return '系统'
}

function exactToolName(line) {
  return String(line?.toolName || 'tool').trim() || 'tool'
}

function isPlanToolLine(line) {
  return line?.kind === 'tool' && exactToolName(line) === 'plan_update'
}

function isInlineRichToolLine(line) {
  return isPlanToolLine(line) || isImageCreateLine(line) || lineResources(line).length > 0
}

/** Main agent/subagent communication (assignment, message, directive, report): a folded row like any tool; expanding it shows the exchange. */
function isAgentCommLine(line) {
  return Boolean(line?.agentComm) && line.kind !== 'error'
}

/** A background subagent's completion (not a tool call): folded row, expanded per line on demand. */
function isAgentCommNotice(line) {
  return isAgentCommLine(line) && !line.toolName
}
const expandedCommNotices = reactive(new Set())
function toggleCommNotice(event, line) {
  resizeMessageFromInteraction(event, () => { if (!expandedCommNotices.delete(line.id)) expandedCommNotices.add(line.id) })
}
function commNoticePurpose(line) {
  const peer = line.agentComm?.peer
  return peer ? `子代理汇报：${peer}` : '子代理汇报'
}
function commNoticePhase(line) {
  const status = line.agentComm?.status
  return status === 'failed' ? 'failed' : ['killed', 'cancelled'].includes(status) ? 'interrupted' : 'completed'
}

const agentCommHtmlCache = new Map()
/** Communication markdown, cached by text (bounded) so re-renders and virtual remounts never re-parse. */
function renderAgentCommMarkdown(text) {
  const key = String(text || '')
  let html = agentCommHtmlCache.get(key)
  if (html !== undefined) return html
  html = sanitizeMarkdown(marked.parse(key))
  if (agentCommHtmlCache.size >= 200) agentCommHtmlCache.delete(agentCommHtmlCache.keys().next().value)
  agentCommHtmlCache.set(key, html)
  return html
}

function isPromptUsageLine(line) {
  return line?.kind === 'meta' && String(line?.title || '') === '提示词用法'
}

function isCompactionLine(line) {
  return Boolean(line?.compaction && typeof line.compaction === 'object')
}

function compactionModeText(line) {
  if (line?.compaction?.modelDriven) return '模型生成摘要'
  return line?.compaction?.fallbackReason ? '确定性摘要（模型摘要失败）' : '确定性摘要'
}

const contextFocusOrigins = new Map()
function focusContextDialog(selector) {
  contextFocusOrigins.set(selector, document.activeElement)
  // Called by synchronous open handlers; wait until their state changes are queued.
  queueMicrotask(() => nextTick(() => document.querySelector(selector + ' button')?.focus()))
}
function restoreContextFocus(selector) {
  const origin = contextFocusOrigins.get(selector)
  contextFocusOrigins.delete(selector)
  nextTick(() => { if (origin?.isConnected) origin.focus() })
}
function openCompactionDetail(line) {
  if (!isCompactionLine(line)) return
  focusContextDialog('.compaction-detail-modal')
  state.compactionDetailLineId = line.id
  document.body.classList.add('runtime-context-open')
}

/** One page of the model-visible window of the open compaction line; loaded only when the dialog is open. */
async function fetchCompactionDetailPage(before, limit) {
  const compaction = compactionDetailLine.value?.compaction
  const url = new URL(runtimeUrl('/api/compaction-detail'), location.href)
  url.searchParams.set('sessionId', String(state.session?.sessionId || runtimeSessionId || ''))
  url.searchParams.set('offset', String(compaction?.transcriptOffset ?? -1))
  if (limit) url.searchParams.set('limit', String(limit))
  if (before !== undefined) url.searchParams.set('before', String(before))
  // Observed subagent lines locate records in the child transcript.
  if (agentView.taskId) url.searchParams.set('observe', agentView.taskId)
  const res = await appFetch(url.pathname + url.search)
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body?.error || !body?.users) throw new Error(body?.error || '压缩记录加载失败')
  return body
}

function closeCompactionDetail() {
  restoreContextFocus('.compaction-detail-modal')
  state.compactionDetailLineId = undefined
  if (!state.runtimeContextModal && !state.runtimeContextDetail && !state.projectContextOpen) document.body.classList.remove('runtime-context-open')
}

function shouldCollapseToolLine(line) {
  const isToolResult = line?.kind === 'tool' || (line?.kind === 'error' && line?.toolName)
  return isToolResult && !isInlineRichToolLine(line)
}

function isToolGroup(line) {
  return line?.kind === 'tool-group' && Array.isArray(line.lines)
}

function isSystemNotice(line) {
  return !!line && !isCompactionLine(line) && !line.agentComm && !line.toolName && !line.image && ['system', 'error', 'meta'].includes(line.kind) && !isPromptUsageLine(line)
}

function isPrimaryPresentationLine(line) {
  if (!line) return true
  if (line.presentationLevel === 'primary' || isPromptUsageLine(line) || isCompactionLine(line)) return true
  if (line.kind === 'user' || line.kind === 'assistant' || isSystemNotice(line)) return true
  return isImageCreateLine(line)
}

function isGroupableProcessLine(line) {
  if (!line || isPrimaryPresentationLine(line)) return false
  return ['thinking', 'tool', 'error', 'meta', 'system', 'agent'].includes(String(line.kind || 'system'))
}

function groupVisibleToolLines(lines) {
  const grouped = []
  let pending = []

  const flush = () => {
    if (!pending.length) return
    const hasProcessAction = pending.some((line) => line?.kind !== 'thinking')
    if (pending.length === 1 || !hasProcessAction) {
      grouped.push(...pending)
    } else {
      grouped.push({
        id: `tool-group:${pending[0].id}`,
        kind: 'tool-group',
        lines: pending,
        live: pending.some((line) => line?.live === true),
      })
    }
    pending = []
  }

  for (const line of lines || []) {
    if (isGroupableProcessLine(line)) {
      pending.push(line)
    } else {
      flush()
      grouped.push(line)
    }
  }
  flush()
  return grouped
}

function toolGroupExpanded(group) {
  return state.expandedToolGroups[group?.id] === true
}

function toggleToolGroup(group, event) {
  if (!isToolGroup(group)) return
  return resizeMessageFromInteraction(event, () => {
    state.expandedToolGroups[group.id] = !toolGroupExpanded(group)
  })
}

function toolGroupLabels(group) {
  const counts = new Map()
  for (const line of group?.lines || []) {
    const name = line?.kind === 'thinking' ? '思考' : lineTitle(line)
    if (!name) continue
    counts.set(name, (counts.get(name) || 0) + 1)
  }
  const labels = [...counts.entries()].map(([name, count]) => ({ name, count }))
  return labels.length ? labels : [{ name: '过程', count: 1 }]
}

function toolGroupPurposes(group) {
  return (group?.lines || []).flatMap((line, index) => {
    const purpose = String(line?.toolDisplay?.purpose || '').trim()
    return purpose ? [{ id: `${line.id}:purpose:${index}`, text: purpose, live: line?.live === true }] : []
  })
}

let toolDetailTrigger
function openToolDetail(line, event) {
  if (!isImageCreateResultLine(line)) return
  toolDetailTrigger = event?.currentTarget || document.activeElement
  state.toolDetailLineId = line.id
  document.body.classList.add('tool-detail-open')
  nextTick(() => document.querySelector('.tool-result-modal-close')?.focus())
}
function closeToolDetail() {
  state.toolDetailLineId = undefined
  document.body.classList.remove('tool-detail-open')
  const trigger = toolDetailTrigger
  nextTick(() => { if (trigger?.isConnected) trigger.focus() })
}
function toolDetailKeydown(event) {
  if (event.key !== 'Tab') return
  const nodes = Array.from(event.currentTarget.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]'))
  const first = nodes[0], last = nodes.at(-1)
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
}
function handleDocumentImageClick(event) {
  const image = event.target instanceof HTMLImageElement ? event.target : null
  if (!image || image.closest('.image-preview-modal')) return
  const previewSource = image.closest('[data-preview-src]')?.dataset.previewSrc || image.currentSrc || image.src
  if (!previewSource) return
  event.preventDefault()
  event.stopPropagation()
  openImagePreview(previewSource, image.alt)
}

async function handleDocumentResourceClick(event) {
  const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
  if (!(anchor instanceof HTMLAnchorElement) || event.defaultPrevented) return
  if (anchor.dataset.resourceDownload !== 'true') {
    if (isDesktop() && /^https?:|^mailto:/i.test(anchor.href) && (anchor.target === '_blank' || new URL(anchor.href).origin !== location.origin)) {
      event.preventDefault()
      try { await openExternalLink(anchor.href) } catch (error) { notify(error.message || String(error)) }
    }
    return
  }
  event.preventDefault()
  event.stopPropagation()
  if (isDesktop()) {
    try { await openResource(anchor.href, { fetch: appFetch }) }
    catch (error) { notify(error instanceof Error ? error.message : String(error || '无法打开文件')) }
    return // Never silently download a second copy after a native open failure.
  }
  const expiresAt = Number(anchor.dataset.resourceExpiresAt)
  if (Number.isFinite(expiresAt) && expiresAt > 0 && Date.now() >= expiresAt) {
    notify('下载链接已过期，请重新生成')
    return
  }
  try {
    const response = await appFetch(anchor.href)
    if (!response.ok) {
      notify(response.status === 404 || response.status === 410 ? '下载链接已过期，请重新生成' : `下载失败（${response.status}）`)
      return
    }
    const blobUrl = URL.createObjectURL(await response.blob())
    const downloadAnchor = document.createElement('a')
    downloadAnchor.href = blobUrl
    downloadAnchor.download = anchor.download || 'download'
    document.body.appendChild(downloadAnchor)
    downloadAnchor.click()
    downloadAnchor.remove()
    setTimeout(() => URL.revokeObjectURL(blobUrl), 30_000)
  } catch {
    notify('下载失败，请稍后重试')
  }
}

function openImagePreview(src, caption = '') {
  state.imagePreview = { src: String(src || ''), caption: String(caption || '').trim() }
  document.body.classList.add('image-preview-open')
}

function closeImagePreview() {
  state.imagePreview = undefined
  document.body.classList.remove('image-preview-open')
}

function toolResultStatus(line) {
  return callStatus(line)
}

function toolResultSummary(line) {
  return toolResultPresentation(line).summary
}

function visibleToolPreviews(line) {
  return (line?.toolDisplay?.previews || []).filter(preview => preview.content !== undefined && preview.content !== null && String(preview.content).trim() !== '')
}

function toolStreamSteps(line) {
  return Array.isArray(line?.toolStream?.steps) ? line.toolStream.steps : []
}

function isAgentToolLine(line) {
  return exactToolName(line) === 'subagent_run'
}

function isFileMutationLine(line) {
  return ['file_write', 'file_edit', 'write_file', 'edit_file'].includes(exactToolName(line).toLowerCase())
}

function isTerminalToolLine(line) {
  const name = exactToolName(line).toLowerCase()
  return name === 'terminal_run' || name === 'terminal_control'
}

function showToolResultPreviews(line) {
  return Array.isArray(line?.toolDisplay?.previews)
    && line.toolDisplay.previews.length > 0
    && (!exactToolName(line).startsWith('subagent_') || exactToolName(line) === 'subagent_message')
    && !(isTerminalToolLine(line) && line?.live === true && hasToolStream(line))
}

function toolStreamOutput(line) {
  const chunks = Array.isArray(line?.toolStream?.chunks) ? line.toolStream.chunks : []
  if (chunks.length) return chunks.map((chunk) => String(chunk?.text || '')).join('').trimEnd()
  const stdout = String(line?.toolStream?.stdout || '')
  const stderr = String(line?.toolStream?.stderr || '')
  const output = String(line?.toolStream?.output || '')
  return [stdout, stderr, output].filter(Boolean).join('\n').trimEnd()
}

function toolStreamCurrentText(line) {
  const message = String(line?.toolStream?.message || '').trim()
  const purpose = String(line?.toolDisplay?.purpose || line?.toolDisplay?.subject || '').trim()
  return message && message !== purpose ? message : ''
}

function toolStreamStepsText(line) {
  return toolStreamSteps(line).map((step) => {
    const mark = step?.status === 'completed' ? '✓' : step?.status === 'failed' ? '×' : '•'
    return `${mark} ${String(step?.message || '').trim()}${step?.status === 'unknown' || (!line?.live && step?.status === 'running') ? '（阶段结果未提供）' : ''}`.trimEnd()
  }).join('\n')
}

function agentToolSummary(line) {
  const summaries = new Map()
  for (const step of toolStreamSteps(line)) {
    const name = String(step?.toolName || '').trim()
    if (!name) continue
    const current = summaries.get(name)
    summaries.set(name, {
      label: current?.label || String(step?.toolLabel || name),
      count: (current?.count || 0) + 1,
    })
  }
  return [...summaries.entries()].map(([name, summary]) => ({
    name,
    label: summary.label,
    count: summary.count,
  }))
}

function agentToolPurposes(line) {
  return toolStreamSteps(line).flatMap((step, index) => {
    const purpose = String(step?.message || '').trim()
    return purpose ? [{ key: `${step.key}:${index}`, purpose }] : []
  })
}

function agentToolExpanded(line) {
  return state.expandedToolGroups[`agent:${line?.id}`] === true
}

function toggleAgentTool(line, event) {
  return resizeMessageFromInteraction(event, () => {
    const key = `agent:${line?.id}`
    state.expandedToolGroups[key] = !state.expandedToolGroups[key]
  })
}

function hasToolStream(line) {
  return Boolean(toolStreamCurrentText(line) || toolStreamSteps(line).length || toolStreamOutput(line))
}

function toolStreamProgressText(line) {
  const current = Number(line?.toolStream?.current)
  const total = Number(line?.toolStream?.total)
  if (!Number.isFinite(current)) return ''
  const unit = String(line?.toolStream?.unit || '').trim()
  return Number.isFinite(total) && total > 0 ? `${current}/${total}${unit ? ` ${unit}` : ''}` : `${current}${unit ? ` ${unit}` : ''}`
}

function toolResultPresentation(line) {
  const live = line?.live === true
  const failed = line?.titleStatus === 'failure' || line?.kind === 'error'
  const status = live
    ? { key: 'running', label: '运行中' }
    : failed ? { key: 'failed', label: '失败' } : { key: 'completed', label: '成功' }
  const display = line?.toolDisplay && typeof line.toolDisplay === 'object' ? line.toolDisplay : undefined
  const summary = String(display?.purpose || display?.subject || line?.bodyTitle || '').trim()
  return { status, summary }
}

function truncateSummary(value, maxLength) {
  const compact = String(value || '').replace(/\s+/g, ' ').trim()
  return compact.length > maxLength ? `${compact.slice(0, maxLength)}…` : compact
}

function isImageCreateLine(line) {
  return line?.kind === 'tool' && String(line?.toolName || '').toLowerCase() === 'image_create'
}

function isImageCreateLiveLine(line) {
  return line?.live && isImageCreateLine(line)
}

function isImageCreatePendingReplacementLine(line) {
  return isImageCreateLine(line) && line?.pendingReplacement === true
}

function shouldHideLine(line) {
  if (isGeneratedImageLine(line) && !isImageCreateLine(line)) return true
  if (isAgentCommLine(line)) return false
  if (line?.toolPresentation?.visibility === 'hidden' && line?.kind !== 'error') return true
  if (line?.kind !== 'user') return false
  const group = userMessageGroup(line)
  if (userGroupHasImages(group)) return String(userMessageOwner(group)?.id) !== String(line?.id)
  return !lineText(line)
    && directLineImagePreviews(line).length === 0
    && imageLabelsFromText(line?.text).length === 0
}

function syncCoreTimings(status) {
  const now = performance.now()
  state.coreToolTimings = receiveTimings(status?.toolTimings, now)
  state.coreQueryTiming = receiveTimings(status?.queryTiming ? [status.queryTiming] : [], now)[0]
  state.timingTick = now
}

function lineElapsedText(line) {
  if (!line?.toolUseId) return ''
  const timing = state.coreToolTimings.find(item => item.id === line.timing?.id) ?? line.timing
  if (timing?.status === 'queued') return '排队中'
  const elapsed = timingElapsedMs(timing, state.timingTick, state.connected)
  return elapsed === undefined ? '' : formatDuration(elapsed)
}

function updateComposerMetricTargets() {
  const actualInput = state.status?.metrics?.inputTokenSource ? undefined : state.status?.usage?.inputTokens
  const window = state.status?.metrics?.contextWindowTokens
  const ratio = actualInput !== undefined && window > 0 ? actualInput / window : state.status?.metrics?.contextUsageRatio
  animateComposerMetric('context', ratio === undefined ? 0 : ratio * 100)
  animateComposerMetric('inputTokens', Number(state.status?.metrics?.inputTokenSource ? state.status?.metrics?.estimatedInputTokens : state.status?.usage?.inputTokens ?? state.status?.metrics?.estimatedInputTokens ?? 0))
  animateComposerMetric('outputTokens', Number(state.status?.usage?.outputTokens ?? state.status?.streamedOutputTokens ?? 0))
}

function animateComposerMetric(key, target) {
  const metric = state.composerMetrics[key]
  const next = Number.isFinite(target) ? Math.max(0, target) : 0
  if (!metric.initialized) {
    metric.display = next
    metric.target = next
    metric.initialized = true
    return
  }
  if (Math.abs(metric.target - next) < 0.001) return
  metric.target = next
  metric.bump += 1
  startMetricsAnimation()
}

function startMetricsAnimation() {
  if (metricsRaf) return
  const tick = () => {
    let active = false
    for (const metric of Object.values(state.composerMetrics)) {
      const delta = metric.target - metric.display
      if (Math.abs(delta) < 0.01) {
        metric.display = metric.target
        continue
      }
      const speed = Math.min(0.42, Math.max(0.14, Math.abs(delta) > 1000 ? 0.32 : 0.2))
      const overshoot = Math.sin(Date.now() / 90) * Math.min(Math.abs(delta) * 0.018, metric.target * 0.006 + 1)
      metric.display += delta * speed + overshoot
      if (metric.display < 0) metric.display = 0
      active = true
    }
    if (active) metricsRaf = requestAnimationFrame(tick)
    else metricsRaf = 0
  }
  metricsRaf = requestAnimationFrame(tick)
}

function metricBumpClass(key) {
  return `bump-${state.composerMetrics[key].bump % 2}`
}

function backgroundTaskStatusMap(tasks = []) {
  return new Map(tasks.map((task) => [String(task.taskId || task.agentId || task.description || task.type), task.status]))
}

function backgroundTaskKey(task) {
  const identity = String(task?.taskId || task?.agentId || task?.sessionId || '')
  return task?.kind === 'terminal' ? `${task.ownerSessionId || state.session?.sessionId || ''}:${identity}` : identity
}

function backgroundTaskTitle(task) {
  const value = String(task?.description || task?.command || task?.type || '后台任务').replace(/\s+/g, ' ').trim()
  return value || '后台任务'
}

function backgroundTaskDisplayTitle(task) {
  const value = backgroundTaskTitle(task)
  return value.length > 72 ? `${value.slice(0, 72)}…` : value
}

function backgroundTaskElapsed(task) {
  if (task?.kind === 'terminal') {
    if (task.status !== 'running') return Number.isFinite(task.durationMs) && task.durationMs >= 0 ? formatDuration(task.durationMs) : ''
    return Number.isFinite(task.createdAt) && task.createdAt <= state.clockTick ? formatDuration(state.clockTick - task.createdAt) : ''
  }
  const raw = task?.createdAt
  const numeric = Number(raw)
  const createdAt = Number.isFinite(numeric) && numeric > 0 ? numeric : Date.parse(String(raw || ''))
  if (!Number.isFinite(createdAt) || createdAt <= 0) return ''
  return formatDuration((task?.completedAt ? Date.parse(task.completedAt) : state.clockTick) - createdAt)
}

function backgroundTaskPrompt(task) {
  return String(task?.prompt || task?.command || '').trim()
}

let backgroundTaskTrigger
function openBackgroundTaskDetail(task) {
  const opening = !state.backgroundTaskDetail
  if (opening) backgroundTaskTrigger = document.activeElement
  state.backgroundTaskDetail = { ...task }
  document.body.classList.add('tool-detail-open')
  if (opening) nextTick(() => document.querySelector('.background-task-modal .tool-result-modal-close')?.focus())
}

function closeBackgroundTaskDetail() {
  state.backgroundTaskDetail = undefined
  document.body.classList.remove('tool-detail-open')
  nextTick(() => { if (backgroundTaskTrigger?.isConnected) backgroundTaskTrigger.focus() })
}

function phaseText(phase = 'ready') {
  const labels = {
    ready: '就绪',
    running: '运行中',
    preparing: '准备中',
    calling_model: '调用模型',
    thinking: '推理中',
    running_tools: '调用工具',
    injecting_context: '注入上下文',
    compacting: '压缩上下文',
    stopped: '已停止',
    error: '出错',
  }
  return labels[phase] || phase
}

function resultCompletenessText(status) {
  return ({ completed: '完整', incomplete: '不完整' })[status] || (status ? '未知状态' : '未提供')
}

function taskStatusText(status) {
  return ({ pending: '排队中', running: '运行中', completed: '已完成', failed: '失败', killed: '已停止', stopped: '已停止', exited: '已退出', lost: '已失联', unknown: '未提供' })[status] || (status ? '未知状态' : '未提供')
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

function shouldMarkdown(line) {
  return !['ansi', 'plain', 'diff'].includes(line.format)
    && (isPromptUsageLine(line) || ['assistant', 'thinking', 'system', 'tool'].includes(line.kind))
}

function runtimeToolSummary(tool) {
  const description = String(tool?.description || '').split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim()
  if (!description) return '未提供说明'
  return description.length > 150 ? `${description.slice(0, 150)}…` : description
}

function runtimeToolSchema(tool) {
  return JSON.stringify(tool?.inputSchema || {}, null, 2)
}

function openRuntimeContextModal(kind) {
  if (authState.isolation && kind === 'prompt') return
  focusContextDialog('.runtime-context-modal')
  state.runtimeContextModal = kind
  state.runtimeContextDetail = undefined
  document.body.classList.add('runtime-context-open')
  if (kind === 'plugins') void fetchSessionPlugins()
  if (kind === 'tools') void fetchSessionTools()
}

function closeRuntimeContextModal() {
  restoreContextFocus('.runtime-context-modal')
  state.runtimeContextDetail = undefined
  state.runtimeContextModal = ''
  document.body.classList.remove('runtime-context-open')
}

function closeRuntimeContextDetail() {
  restoreContextFocus('.runtime-context-detail-modal')
  state.runtimeContextDetail = undefined
}

function openProjectContext() {
  state.projectContextOpen = true
  state.projectContextDocument = undefined
  document.body.classList.add('runtime-context-open')
}

function openProjectContextDocument(document) {
  state.projectContextDocument = document
}

function closeProjectContext() {
  if (state.projectContextDocument) {
    state.projectContextDocument = undefined
    return
  }
  state.projectContextOpen = false
  document.body.classList.remove('runtime-context-open')
}

async function openWorkspaceScope() {
  settingsReturnFocus = document.activeElement
  state.workspaceScope.open = true
  state.workspaceScope.error = ''
  state.workspaceScope.loading = true
  document.body.classList.add('cwd-picker-lock')
  nextTick(() => document.querySelector('.workspace-scope-modal')?.focus())
  const request = captureSessionSetting('/api/cwd/scope')
  try {
    const res = await appFetch(request.url)
    const result = await res.json()
    if (!res.ok || result.ok === false) throw requestError(result, res.status)
    if (!Array.isArray(result.paths)) throw new Error('服务需更新后重启')
    if (request.isCurrent()) state.workspaceScope.paths = result.paths
  } catch (error) {
    if (request.isCurrent()) state.workspaceScope.error = actionErrorMessage(error, '读取失败')
  } finally { if (request.isCurrent()) state.workspaceScope.loading = false }
}

function closeWorkspaceScope() {
  if (state.workspaceScope.mutating) return
  state.workspaceScope.open = false
  document.body.classList.remove('cwd-picker-lock')
  restoreSettingsFocus()
}

async function removeWorkspacePath(path) {
  const request = captureSessionSetting('/api/cwd/remove')
  state.workspaceScope.mutating = true
  state.workspaceScope.error = ''
  try {
    const result = await postJson(request.url, { path }, true)
    if (!request.isCurrent()) return
    state.workspaceScope.paths = result.paths || []
    if (result.cwd) state.cwd = result.cwd
    await fetchRuntimeContext()
  } catch (error) {
    if (request.isCurrent()) state.workspaceScope.error = actionErrorMessage(error, '移除失败')
  } finally { if (request.isCurrent()) state.workspaceScope.mutating = false }
}

async function openCwdPicker() {
  state.cwdPicker.open = true
  state.cwdPicker.input = state.cwd || ''
  state.cwdPicker.selectionExplicit = false
  state.cwdPicker.error = ''
  document.body.classList.add('cwd-picker-lock')
  await browseCwd(state.cwd)
  nextTick(() => document.querySelector('.cwd-picker-path input')?.focus())
}

function closeCwdPicker() {
  if (state.cwdPicker.mutating) return
  state.cwdPicker.open = false
  state.cwdPicker.error = ''
  nextTick(() => document.querySelector('.workspace-scope-add')?.focus())
}

async function browseCwd(path = state.cwdPicker.input) {
  const request = captureSessionSetting('/api/cwd')
  state.cwdPicker.loading = true
  state.cwdPicker.error = ''
  try {
    const target = new URL('/api/cwd', window.location.origin)
    if (String(path || '').trim()) target.searchParams.set('path', String(path).trim())
    const url = new URL(request.url, window.location.origin)
    if (target.searchParams.has('path')) url.searchParams.set('path', target.searchParams.get('path'))
    const res = await appFetch(url.pathname + url.search)
    const result = await res.json().catch(() => ({}))
    if (!res.ok || result?.error || result?.ok === false) throw requestError(result, res.status)
    if (request.isCurrent()) applyCwdBrowseResult(result)
  } catch (error) {
    if (request.isCurrent()) state.cwdPicker.error = actionErrorMessage(error, '无法打开路径')
  } finally {
    if (request.isCurrent()) state.cwdPicker.loading = false
  }
}

function cwdPathName(value) {
  const normalized = String(value || '').replace(/[\\/]+$/, '')
  return normalized.split(/[\\/]/).filter(Boolean).at(-1) || String(value || '')
}

function applyCwdBrowseResult(result) {
  const cwd = String(result.cwd || '')
  const root = { name: cwdPathName(cwd), path: cwd }
  state.cwdPicker.cwd = cwd
  state.cwdPicker.parent = result.parent || ''
  state.cwdPicker.home = result.home || ''
  state.cwdPicker.locations = Array.isArray(result.locations) ? result.locations : state.cwdPicker.locations
  state.cwdPicker.entries = Array.isArray(result.entries) ? result.entries : []
  state.cwdPicker.input = cwd
  state.cwdPicker.selectedPath = result.fallback ? '' : cwd
  state.cwdPicker.selectionExplicit = false
  state.cwdPicker.treeRoots = [root]
  state.cwdPicker.treeChildren = { [cwd]: state.cwdPicker.entries }
  state.cwdPicker.treeExpanded = { [cwd]: true }
}

async function fetchCwdBranch(path) {
  const request = captureSessionSetting('/api/cwd')
  const target = new URL('/api/cwd', window.location.origin)
  target.searchParams.set('path', path)
  const url = new URL(request.url, window.location.origin)
  url.searchParams.set('path', path)
  const res = await appFetch(url.pathname + url.search)
  const result = await res.json().catch(() => ({}))
  if (!request.isCurrent()) throw new Error('Session changed')
  if (!res.ok || result?.error || result?.ok === false) throw requestError(result, res.status)
  if (Array.isArray(result.locations)) state.cwdPicker.locations = result.locations
  return result
}

async function toggleCwdTree(node) {
  const request = captureSessionSetting('/api/cwd')
  const path = node.path
  if (state.cwdPicker.treeExpanded[path]) {
    state.cwdPicker.treeExpanded = { ...state.cwdPicker.treeExpanded, [path]: false }
    return
  }
  state.cwdPicker.error = ''
  try {
    if (!state.cwdPicker.treeChildren[path]) {
      const result = await fetchCwdBranch(path)
      if (!request.isCurrent()) return
      state.cwdPicker.treeChildren = { ...state.cwdPicker.treeChildren, [path]: result.entries || [] }
    }
    state.cwdPicker.treeExpanded = { ...state.cwdPicker.treeExpanded, [path]: true }
  } catch (error) {
    if (request.isCurrent()) state.cwdPicker.error = actionErrorMessage(error, '无法展开路径')
  }
}

function selectCwdTreeNode(node) {
  state.cwdPicker.selectedPath = node.path
  state.cwdPicker.selectionExplicit = true
  state.cwdPicker.input = node.path
}

async function createCwdDirectory() {
  const request = captureSessionSetting('/api/cwd/create')
  const target = String(state.cwdPicker.input || '').trim()
  if (!target) return
  state.cwdPicker.mutating = true
  state.cwdPicker.error = ''
  try {
    const result = await postJson(request.url, { path: target }, true)
    if (request.isCurrent()) applyCwdBrowseResult(result)
  } catch (error) {
    if (request.isCurrent()) state.cwdPicker.error = actionErrorMessage(error, '新建失败')
  } finally {
    if (request.isCurrent()) state.cwdPicker.mutating = false
  }
}

async function deleteCwdDirectory(entry) {
  const confirmed = await requestConfirmation({
    title: '删除文件夹？',
    message: entry.path,
    confirmLabel: '删除',
    tone: 'danger',
  })
  if (!confirmed) return
  state.cwdPicker.mutating = true
  try {
    const result = await postJson('/api/cwd/delete', { path: entry.path })
    applyCwdBrowseResult(result)
  } catch (error) {
    state.cwdPicker.error = actionErrorMessage(error, '删除失败')
  } finally {
    state.cwdPicker.mutating = false
  }
}

async function selectCwd() {
  const target = String(state.cwdPicker.selectionExplicit ? state.cwdPicker.selectedPath : state.cwdPicker.input).trim()
  if (!target) return
  if (!state.cwdPicker.selectionExplicit && !state.cwdPicker.selectedPath && target === state.cwdPicker.cwd) return
  const request = captureSessionSetting('/api/cwd/add')
  state.cwdPicker.mutating = true
  state.cwdPicker.error = ''
  try {
    const result = await postJson(request.url, { path: target }, true)
    if (!request.isCurrent()) return
    state.workspaceScope.paths = result.paths || []
    state.cwd = result.cwd || state.cwd
    state.cwdPicker.open = false
    nextTick(() => document.querySelector('.workspace-scope-add')?.focus())
    await fetchRuntimeContext()
  } catch (error) {
    if (request.isCurrent()) state.cwdPicker.error = actionErrorMessage(error, '添加失败')
  } finally {
    if (request.isCurrent()) state.cwdPicker.mutating = false
  }
}

function openRuntimeToolDetail(tool) {
  if (!tool) return
  focusContextDialog('.runtime-context-detail-modal')
  state.runtimeContextDetail = {
    kind: 'tool',
    title: tool.name,
    meta: tool.strict ? '严格模式' : '',
    description: tool.description || '',
    schema: runtimeToolSchema(tool),
  }
}

function renderLine(line) {
  if (isPlanToolLine(line)) return renderPlanResult(line)
  if (isImageCreateResultLine(line)) return renderImageCreateResult(line)
  if (lineResources(line).length) return renderLineResources(line)
  if (isImageNoteLine(line)) return renderImageNoteResult(line)
  if (isSkillReadLine(line)) return renderSkillReadResult(line)
  const text = lineText(line)
  const exposedResources = exposedResourcesBeforeLine(line)
  const resourceKey = exposedResources.map((item) => `${item.kind}:${item.reference || ''}:${item.url}:${item.label || item.downloadName || ''}:${item.expiresAt || ''}`).join('|')
  const key = [line.id, line.kind, line.format, line.title, line.titleStatus, line.live ? '1' : '0', resourceKey, text].join('\u001f')
  const cached = renderedLineCache.get(key)
  if (cached !== undefined) return cached
  let html
  if (line.format === 'diff') html = renderDiff(text)
  else if (line.format === 'ansi' || !shouldMarkdown(line)) html = linkify(escapeHtml(stripAnsi(text)))
  else html = enhanceExposedResourceLinks(sanitizeMarkdown(marked.parse(text || ''), exposedResources.map(resourceReference)), exposedResources)
  renderedLineCache.set(key, html)
  return html
}

function renderToolDetail(line) {
  if (!line) return ''
  if (isImageCreateLine(line)) return renderImageCreateDetail(line)
  const text = lineText(line)
  if (line.format === 'diff' || /(?:^|\n)---\s+.+\n\+\+\+\s+/.test(text)) return renderDiff(text)
  if (line.format === 'ansi') return `<pre class="tool-detail-pre">${escapeHtml(stripAnsi(text))}</pre>`
  const parsed = parseFirstJsonObject(text)
  if (parsed) {
    const json = JSON.stringify(parsed, null, 2)
    return sanitizeMarkdown(marked.parse(`\`\`\`json\n${json}\n\`\`\``))
  }
  return `<pre class="tool-detail-pre">${escapeHtml(stripAnsi(text))}</pre>`
}

function renderPlanResult(line) {
  const plan = parsePlanResult(line)
  const items = Array.isArray(plan?.items) ? plan.items : []
  if (!plan || !items.length) return sanitizeMarkdown(marked.parse(lineText(line) || ''))
  const counts = countPlanItems(items)
  const completed = Number.isFinite(Number(plan.completed))
    ? Number(plan.completed)
    : counts.completed
  const total = Number.isFinite(Number(plan.total)) ? Number(plan.total) : counts.total
  const title = escapeHtml(plan.title || '任务计划')
  const rows = renderPlanItems(items)
  return `<section class="plan-card"><div class="plan-card-head"><strong>${title}</strong><span class="plan-progress-label">${completed} / ${total}</span></div><ol class="plan-items">${rows}</ol></section>`
}

function renderPlanItems(items, depth = 0) {
  return items.map((item, index) => {
    const status = normalizePlanStatus(item?.status)
    const icon = status === 'completed' ? '✓' : status === 'in_progress' ? '●' : status === 'failed' ? '!' : String(index + 1)
    const children = Array.isArray(item?.subitems) ? item.subitems : []
    const nested = children.length
      ? `<ol class="plan-subitems" aria-label="${escapeHtml(item?.description || `步骤 ${index + 1}`)}的子步骤">${renderPlanItems(children, depth + 1)}</ol>`
      : ''
    return `<li class="plan-item status-${status}" data-plan-depth="${depth}"><div class="plan-item-row"><span class="plan-item-marker" role="img" aria-label="${planStatusLabel(status)}">${icon}</span><span class="plan-item-text">${escapeHtml(item?.description || `步骤 ${index + 1}`)}</span></div>${nested}</li>`
  }).join('')
}

function countPlanItems(items) {
  return items.reduce((counts, item) => {
    counts.total += 1
    if (normalizePlanStatus(item?.status) === 'completed') counts.completed += 1
    if (Array.isArray(item?.subitems) && item.subitems.length) {
      const nested = countPlanItems(item.subitems)
      counts.total += nested.total
      counts.completed += nested.completed
    }
    return counts
  }, { total: 0, completed: 0 })
}

function parsePlanResult(line) {
  const raw = String(line?.text || '')
  const parsed = parseFirstJsonObject(raw)
  const structured = parsed?.output && typeof parsed.output === 'object' ? parsed.output : parsed
  if (Array.isArray(structured?.items)) return structured

  const lines = raw.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)
  const summary = /^(\d+)\s*\/\s*(\d+)\s+completed/i.exec(lines[0] || '')
  const itemLines = lines.filter((item) => /^[-*]\s+/.test(item))
  const items = itemLines.map((item) => {
    let description = item.replace(/^[-*]\s+/, '').trim()
    let status = 'pending'
    if (/^~~[\s\S]+~~$/.test(description)) {
      status = 'completed'
      description = description.slice(2, -2).trim()
    } else if (/^[▶►●]\s*/.test(description)) {
      status = 'in_progress'
      description = description.replace(/^[▶►●]\s*/, '').trim()
    } else if (/^[!✗×]\s*/.test(description)) {
      status = 'failed'
      description = description.replace(/^[!✗×]\s*/, '').trim()
    }
    return { description, status }
  })
  const note = lines
    .slice(summary ? 1 : 0)
    .filter((item) => !/^[-*]\s+/.test(item))
    .join(' ')
  return {
    title: '当前执行计划',
    note,
    items,
    completed: summary ? Number(summary[1]) : items.filter((item) => item.status === 'completed').length,
    total: summary ? Number(summary[2]) : items.length,
  }
}

function normalizePlanStatus(status) {
  const value = String(status || 'pending').toLowerCase().replace(/[\s-]+/g, '_')
  if (value === 'complete' || value === 'done') return 'completed'
  if (value === 'running' || value === 'inprogress') return 'in_progress'
  if (value === 'error') return 'failed'
  return ['completed', 'in_progress', 'failed', 'pending'].includes(value) ? value : 'pending'
}

function planStatusLabel(status) {
  return {
    completed: '已完成',
    in_progress: '进行中',
    failed: '失败',
    pending: '待处理',
  }[status] || '待处理'
}

function renderDiff(text) {
  return `<pre class="diff-block">${escapeHtml(text)}</pre>`
}

function isImageCreateResultLine(line) {
  if(historyView.value==='rows' && line?.activity)return isImageCreateLine(line) && ['completed','failed','interrupted'].includes(line.activity.phase)
  return isImageCreateLine(line) && /\b(ok|failed|generated|edited|image\s+(?:generate|edit)\s+failed)\b/i.test(String(line?.text || ''))
}

function isImageNoteLine(line) {
  const title = String(line?.title || '').toLowerCase()
  return line?.kind === 'tool' && title === 'image_note'
}

function isSkillReadLine(line) {
  const title = String(line?.title || '').toLowerCase()
  return line?.kind === 'tool' && title === 'skill_read'
}

function renderSkillReadResult(line) {
  return sanitizeMarkdown(marked.parse(`技能${skillReadName(line?.text || '')}`))
}

function skillReadName(text) {
  const value = String(text || '')
  const name = /\bname:\s*([^\s]+)/i.exec(value)?.[1] ||
    /(?:^|\s)skill:\s*([^\s]+)/i.exec(value)?.[1] ||
    /(?:^|\s)id:\s*([^\s]+)/i.exec(value)?.[1]
  const cleaned = String(name || '').trim()
  return cleaned ? cleaned : ''
}

function renderImageNoteResult(line) {
  return sanitizeMarkdown(marked.parse(`图片记录${imageNoteLabel(line?.text || '')}`))
}

function imageNoteLabel(text) {
  const label = firstImageNoteLabel(text)
  return label ? ` ${label}` : ''
}

function firstImageNoteLabel(text) {
  const value = String(text || '')
  const filename = /(?:^|\s)(?:storagePath|path|file|filename):\s*([^\s]+\.(?:png|jpe?g|webp|gif|bmp|avif|txt))/i.exec(value)?.[1]
  const filenameLabel = filename ? cleanImageNoteLabel(filename.split(/[\\/]/).pop() || '') : ''
  if (filenameLabel) return filenameLabel
  const imageRef = /(?:^|\s)imageRef:\s*([^\s]+)/i.exec(value)?.[1]
  const refLabel = cleanImageNoteLabel(imageRef || '')
  if (refLabel) return refLabel
  const tag = /(?:^|\s)tags:\s*(?:[-*]\s*)?([^\n\r,，]+)/i.exec(value)?.[1] ||
    /(?:^|\s)detectedText:\s*(?:[-*]\s*)?([^\n\r,，]+)/i.exec(value)?.[1] ||
    /(?:^|\s)caption:\s*([^.,，。;\n\r]{2,24})/i.exec(value)?.[1]
  return cleanImageNoteLabel(tag || '')
}

function cleanImageNoteLabel(value) {
  let text = String(value || '').trim()
  text = text.replace(/\.base64\.txt$/i, '').replace(/\.(?:png|jpe?g|webp|gif|bmp|avif|txt)$/i, '')
  text = text.replace(/^[-*]\s*/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!text || /^ok$/i.test(text)) return ''
  return text.length > 18 ? `${text.slice(0, 18)}...` : text
}

async function repairRuntimeSessionBinding() {
  if (runtimeSessionRepairing || !runtimeSessionId) return
  runtimeSessionRepairing = true
  try {
    const connected = await bindRuntimeSession(runtimeSessionId)
    if (!connected) throw new Error('无法重新绑定目标会话')
  } catch (error) {
    notify(`会话恢复失败：${error.message || error}`)
  } finally {
    runtimeSessionRepairing = false
  }
}

async function bindRuntimeSession(sessionId) {
  const targetSessionId = String(sessionId || '').trim()
  if (!targetSessionId) return false
  if (targetSessionId !== runtimeSessionId) resetSessionSettingsUi()
  disconnectRuntimeEvents()
  runtimeSessionId = targetSessionId
  allowRuntimeSessionChange = false
  sessionStorage.setItem(RUNTIME_SESSION_ID_KEY, targetSessionId)
  const connected = await fetchState({ silent: true })
  if (!connected || String(state.session?.sessionId || '') !== targetSessionId) return false
  connectEvents()
  return true
}

async function restoreRuntimeBinding(tabId, sessionId) {
  resetSessionSettingsUi()
  disconnectRuntimeEvents()
  runtimeTabId = tabId
  runtimeSessionId = sessionId
  allowRuntimeSessionChange = !sessionId
  sessionStorage.setItem(RUNTIME_TAB_ID_KEY, tabId)
  if (sessionId) sessionStorage.setItem(RUNTIME_SESSION_ID_KEY, sessionId)
  else sessionStorage.removeItem(RUNTIME_SESSION_ID_KEY)
  const restored = await fetchState({ silent: true })
  if (restored) connectEvents()
  return restored
}

function disconnectRuntimeEvents() {
  if (es) es.close()
  es = undefined
  if (syncRaf) cancelAnimationFrame(syncRaf)
  syncRaf = 0
  resetLineTextScheduler()
  pendingSyncPayload = undefined
  hasReceivedEventSync = false
  state.connected = false
  state.connecting = true
}

function lineResources(line) {
  return Array.isArray(line?.resources)
    ? line.resources.filter((item) => item && typeof item === 'object' && typeof item.url === 'string' && item.url)
    : []
}

function embeddedLineResources(line) {
  return lineResources(line).filter((item) => item.kind === 'embed')
}

function linkedLineResources(line) {
  return lineResources(line).filter((item) => item.kind !== 'embed')
}

function pluginResourceUrl(item) {
  const url = new URL(item.url, window.location.origin)
  url.searchParams.set('theme', theme.value)
  return url.origin === window.location.origin ? appUrl(`${url.pathname}${url.search}${url.hash}`) : url.href
}

function pluginResourceHeight(item) {
  const height = Number(item?.height)
  return Number.isFinite(height) ? Math.max(240, Math.min(1600, Math.round(height))) : 640
}

function renderLineResources(line) {
  const resources = linkedLineResources(line)
  if (!resources.length) return linkify(escapeHtml(stripAnsi(lineText(line))))
  const items = resources.map((item, index) => {
    const label = escapeHtml(item.label || item.downloadName || `资源 ${index + 1}`)
    const href = escapeHtml(appUrl(item.url))
    const size = item.sizeBytes ? formatBytes(item.sizeBytes) : ''
    const expires = item.expiresAt ? formatDownloadExpiry(item.expiresAt) : ''
    const meta = [size, expires].filter(Boolean).join('  ')
    const downloadable = item.kind === 'download' || item.downloadName
    const action = downloadable && !isDesktop() ? '下载' : '打开'
    const download = downloadable ? ` download="${escapeHtml(item.downloadName || item.label || '')}"` : ' target="_blank" rel="noreferrer noopener"'
    if (downloadable) {
      const compactSize = escapeHtml(size.replace(/\s+/g, ''))
      const expiresAt = Number(item.expiresAt) || 0
      return `<a class="resource-file-link" data-tooltip="${escapeHtml(resourceActionTitle(item.label || item.downloadName))}" href="${href}"${download} data-resource-download="true" data-resource-expires-at="${expiresAt}"><span class="resource-file-name">${label}</span><span class="resource-file-action">${isDesktop() ? '' : '下载'}</span>${compactSize ? `<span class="resource-file-size">(${compactSize})</span>` : ''}</a>`
    }
    return `<a class="resource-card resource-${escapeHtml(item.kind || 'link')}" href="${href}"${download}><span class="resource-icon" aria-hidden="true"></span><span class="resource-main"><strong>${label}</strong><span>${escapeHtml(meta || (downloadable ? '文件已就绪' : '资源已就绪'))}</span></span><span class="resource-action"><span>${action}</span><i aria-hidden="true">${downloadable ? '↓' : '↗'}</i></span></a>`
  }).join('')
  return `<div class="resource-result"><div class="resource-grid">${items}</div></div>`
}

function exposedResourcesBeforeLine(line) {
  return transcriptLookup.resourcesBefore(line)
}

function enhanceExposedResourceLinks(html, resources) {
  if (!resources.length) return html
  const allowed = new Map(resources.map((item) => [resourceReference(item), item]).filter(([reference]) => reference))
  const template = document.createElement('template')
  template.innerHTML = String(html || '')
  for (const anchor of template.content.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href') || ''
    const item = allowed.get(href)
    if (!item) continue
    anchor.classList.add('inline-resource-link', `inline-resource-${item.kind || 'link'}`)
    anchor.setAttribute('href', appUrl(item.url))
    if (item.kind === 'download' || item.downloadName) {
      anchor.setAttribute('download', item.downloadName || item.label || '')
      anchor.removeAttribute('target')
      anchor.removeAttribute('rel')
      anchor.setAttribute('data-tooltip', resourceActionTitle(item.label || item.downloadName))
      anchor.dataset.resourceAction = isDesktop() ? '' : '下载'
      anchor.dataset.resourceDownload = 'true'
      anchor.dataset.resourceExpiresAt = String(Number(item.expiresAt) || 0)
      if (item.sizeBytes) anchor.dataset.resourceSize = `(${formatBytes(item.sizeBytes).replace(/\s+/g, '')})`
    }
  }
  return template.innerHTML
}

function resourceReference(item) {
  return String(item?.reference || '').trim()
}

function parseFirstJsonObject(text) {
  const raw = String(text || '')
  if (!raw.includes('{')) return null
  const candidates = balancedJsonObjectCandidates(raw)
  candidates.sort((left, right) => left.start - right.start || right.end - left.end)
  for (const { start, end } of candidates) {
    try {
      return JSON.parse(raw.slice(start, end + 1))
    } catch {}
  }
  return null
}

function balancedJsonObjectCandidates(raw) {
  const candidates = []
  const stack = []
  let inString = false
  let escaped = false
  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index]
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      else if (character === '\n' || character === '\r') {
        // Raw newlines are invalid inside JSON strings. Recover so a malformed
        // source snippet cannot hide a valid JSON object later in the output.
        inString = false
        escaped = false
      }
      continue
    }
    if (stack.length && character === '"') {
      inString = true
      continue
    }
    if (character === '{') {
      stack.push(index)
      continue
    }
    if (character === '}' && stack.length) {
      candidates.push({ start: stack.pop(), end: index })
    }
  }
  return candidates
}

function formatDownloadExpiry(value) {
  const time = Number(value)
  if (!Number.isFinite(time)) return ''
  const remaining = time - Date.now()
  if (remaining <= 0) return '已过期'
  const duration = formatDuration(remaining)
  return duration ? `${duration} 后过期` : '即将过期'
}

function renderImageCreateStage(line) {
  const images = lineImagePreviews(line)
  if (images.length) return renderImageCreateResult(line)
  if (isImageCreateResultLine(line)) return renderImageCreateResult(line)
  return renderImageCreateSkeleton(line)
}

function renderImageCreateSkeleton(line) {
  const metadata = imageCreateInvocationMetadata(line)
  const prompt = metadata.prompt
    ? `<div class="image2-stage-prompt"><p>${escapeHtml(truncateSummary(metadata.prompt, 240))}</p></div>`
    : ''
  const diamonds = Array.from({ length: 11 }, (_, index) => `<i class="diamond-${index + 1}"></i>`).join('')
  return `<div class="image2-stage"><div class="image2-diamond-field" aria-hidden="true">${diamonds}<b></b></div>${prompt}</div>`
}

function imageCreateInvocationMetadata(line) {
  const parsed = parseFirstJsonObject(line?.text || '') || {}
  const input = parsed.input || parsed.arguments || parsed.args || parsed
  return {
    mode: String(input.mode || '').toLowerCase(),
    model: String(input.model || ''),
    size: String(input.size || ''),
    prompt: String(input.prompt || ''),
  }
}

function renderImageGrid(images) {
  const items = images.map((item, index) => {
    const caption = escapeHtml(imageCaption(item, index))
    if (!item.available || !item.previewUrl) {
      return `<figure class="message-image-attachment image-unavailable"><div class="image-unavailable-placeholder" role="status">图片不可用</div><figcaption>${caption}</figcaption></figure>`
    }
    const href = escapeHtml(item.originalUrl || item.previewUrl)
    const src = escapeHtml(item.previewUrl)
    const download = escapeHtml(imageDownloadName(item, index))
    return `<figure class="message-image-attachment"><button type="button" class="image-preview-trigger" data-preview-src="${href}" aria-label="预览 ${caption}"><img src="${src}" alt="${caption}" loading="lazy" decoding="async" /></button><figcaption>${caption}</figcaption><a class="image-download" href="${href}" download="${download}" data-resource-download="true" data-tooltip="${escapeHtml(resourceActionTitle(caption))}">${isDesktop() ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 7V5h6l2 2h10v13H3V7Zm0 3h18"/></svg>' : '下载'}</a></figure>`
  }).join('')
  return `<div class="message-image-attachments image2-output-images">${items}</div>`
}

function renderImageCreateResult(line) {
  const parsed = parseImageCreateResult(line.text || '', line.imageResult)
  const text = String(line.text || '')
  const failed = line.titleStatus ? line.titleStatus === 'failure' : /^(?:image_create\s+)?(?:failed|failure|error)\b/i.test(text.trim())
  const status = failed ? '生成失败' : parsed.mode === 'edit' || /^edited\b/i.test(text.trim()) ? '修改完成' : '生成完成'
  const chips = [parsed.count ? `${parsed.count} 张` : '', parsed.model, `请求尺寸 ${originalDimensionFacts(parsed.size).requested}`, parsed.quality, parsed.outputFormat, parsed.sourceImages ? `源图 ${parsed.sourceImages} 张` : '', parsed.duration].filter(Boolean)
  return `<div class="image2-result"><div class="image2-summary"><strong>${escapeHtml(status)}</strong>${chips.map((chip) => `<span>${escapeHtml(chip)}</span>`).join('')}</div></div>`
}

const originalDimensions = createOriginalDimensions()
const imageDimensionResults = ref([])
let imageDimensionEpoch = 0
const imageDimensionTarget = computed(() => {
  const line = toolDetailLine.value
  return JSON.stringify([state.session?.sessionId || '', line?.id, line?.toolUseId, line?.messageId,
    line && isImageCreateResultLine(line) ? lineImagePreviews(line).map(item => [item.originalDecodeUrl, item.available, imagePreviewIdentity(item)]) : []])
})
watch(imageDimensionTarget, async (target) => {
  const epoch = ++imageDimensionEpoch
  imageDimensionResults.value = []
  originalDimensions.clear() // Reopen/revised resources must revalidate, not reuse old success.
  const sessionId = state.session?.sessionId || ''
  originalDimensions.setSession(sessionId)
  const line = toolDetailLine.value
  if (!line || !isImageCreateResultLine(line)) return
  const images = lineImagePreviews(line)
  imageDimensionResults.value = images.map(item => ({ state: item.available ? 'loading' : 'unavailable' }))
  await Promise.all(images.map(async (item, index) => {
    const result = await originalDimensions.load({ sessionId, originalUrl: item.originalDecodeUrl, available: item.available })
    // Target includes session, call/message identity, resource URLs and availability.
    if (epoch !== imageDimensionEpoch || target !== imageDimensionTarget.value || result.state === 'stale') return
    imageDimensionResults.value[index] = result
  }))
}, { immediate: true, flush: 'sync' })
onBeforeUnmount(() => { ++imageDimensionEpoch; originalDimensions.clear() })

function renderImageDimensionDetails(line, requested) {
  const images = lineImagePreviews(line)
  if (!images.length) return '<p>实际尺寸：未知（未提供原图资源）</p>'
  return images.map((item, index) => {
    const result = imageDimensionResults.value[index]
    const facts = originalDimensionFacts(requested, item.available ? result : { state: 'unavailable' })
    const actual = result?.state === 'loading' && item.available ? '加载中…' : facts.actual
    const metadata = generatedImageMetadata(line, item)
    const alpha = `<div><dt>Alpha 通道</dt><dd>${alphaChannelLabel(metadata?.hasAlphaChannel)}</dd></div><div><dt>透明像素</dt><dd>${alphaChannelLabel(metadata?.hasTransparentPixels)}</dd></div>`
    return `<section class="image2-detail-prompt" data-original-dimensions="${index}">${historyView.value==='rows'?'':`<span>${escapeHtml(imageCaption(item, index))}</span>`}<dl class="image2-detail-grid"><div><dt>请求尺寸</dt><dd>${escapeHtml(facts.requested)}</dd></div><div><dt>实际尺寸</dt><dd>${escapeHtml(actual)}</dd></div>${alpha}</dl>${facts.mismatch ? '<p>实际尺寸与请求尺寸不同（保留原图）</p>' : ''}</section>`
  }).join('')
}

function renderImageCreateDetail(line) {
  const parsed = historyView.value==='rows' ? structuredImageDetail(line) : parseImageCreateResult(line?.text || '', line?.imageResult)
  const fields = [
    ['模型', parsed.model],
    ['模式', parsed.mode],
    ['请求尺寸', originalDimensionFacts(parsed.size).requested],
    ['质量', parsed.quality],
    ['格式', parsed.outputFormat],
    ['背景', parsed.background],
    ['图片数量', parsed.count ? `${parsed.count} 张` : ''],
    ['源图数量', parsed.sourceImages ? `${parsed.sourceImages} 张` : ''],
    ['耗时', parsed.duration],
    ['语义名称', parsed.semanticName],
    ['开始时间', parsed.startedAt],
    ['完成时间', parsed.finishedAt],
  ].filter(([label, value]) => value && (historyView.value!=='rows' || !['请求尺寸','语义名称'].includes(label)))
  const metadata = fields.length
    ? `<dl class="image2-detail-grid">${fields.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join('')}</dl>`
    : ''
  const prompt = parsed.prompt
    ? `<section class="image2-detail-prompt"><span>调用提示词</span><p>${escapeHtml(parsed.prompt)}</p></section>`
    : `<section class="image2-detail-prompt empty"><span>调用提示词</span><p>当前历史记录未保存提示词；新执行的 image_create 调用会在这里显示。</p></section>`
  const revisedPrompt = parsed.revisedPrompt && parsed.revisedPrompt !== parsed.prompt
    ? `<section class="image2-detail-prompt"><span>修订提示词</span><p>${escapeHtml(parsed.revisedPrompt)}</p></section>`
    : ''
  return `<div class="image2-detail-view">${metadata}${renderImageDimensionDetails(line, parsed.size)}${prompt}${revisedPrompt}</div>`
}

function structuredImageDetail(line) {
  const p=line?.activity?.input||{},r=line?.imageResult||{}
  return {...p,...r,count:r.images?.length,duration:Number.isFinite(r.durationMs)?formatDuration(r.durationMs):''}
}
function parseImageCreateResult(text, metadata) {
  const raw = String(text || '')
  const compact = raw.replace(/\s+/g, ' ').trim()
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const generated = /^(generated|edited)\s+(\d+)\s+images?/i.exec(lines[0] || compact)
  const detailsLine = (lines.find((line) => /^requested:/i.test(line) || line.includes(' · ') || /^\S+ {2,}\S+ {2,}/.test(line)) || '').replace(/^requested:\s*/i, '')
  const detailParts = detailsLine.split(/ · | {2,}/).map((part) => part.trim()).filter(Boolean)
  const durationMs = numberField(compact, ['duration', 'durationMs', 'elapsed', 'elapsedMs'])
  return {
    provider: matchImageCreateField(compact, 'provider', ['model', 'prompt']) || detailParts[0] || '',
    model: matchImageCreateField(compact, 'model', ['prompt']) || detailParts[1] || '',
    prompt: matchImageCreateField(compact, 'prompt', ['revisedPrompt', 'mode', 'semanticName', 'size', 'quality', 'outputFormat', 'background', 'returnedImages', 'startedAt', 'finishedAt', 'duration']),
    mode: matchImageCreateField(compact, 'mode', ['semanticName', 'prompt', 'size', 'quality']),
    semanticName: matchImageCreateField(compact, 'semanticName', ['prompt', 'size', 'quality', 'outputFormat']),
    size: matchImageCreateField(compact, 'size', ['quality', 'outputFormat', 'background', 'returnedImages', 'duration']) || detailParts.find((part) => part === 'auto' || /^\d+x\d+$/i.test(part)) || '',
    quality: matchImageCreateField(compact, 'quality', ['outputFormat', 'background', 'returnedImages', 'duration']) || detailParts.find((part) => ['auto', 'low', 'medium', 'high', 'xhigh', 'max'].includes(part.toLowerCase())) || '',
    outputFormat: matchImageCreateField(compact, 'outputFormat', ['background', 'returnedImages', 'images', 'duration']) || detailParts.find((part) => ['png', 'jpeg', 'jpg', 'webp'].includes(part.toLowerCase())) || '',
    background: matchImageCreateField(compact, 'background', ['returnedImages', 'images', 'startedAt', 'finishedAt', 'duration']),
    sourceImages: matchImageCreateField(compact, 'source images', ['prompt', 'mode', 'semanticName', 'duration']),
    count: matchImageCreateField(compact, 'returnedImages', ['images', 'index', 'duration']) || generated?.[2] || '',
    revisedPrompt: matchImageCreateField(compact, 'revisedPrompt', ['mode', 'semanticName', 'raw', 'created', 'data', 'b64_json', 'background', 'output_format', 'quality', 'size', 'usage', 'startedAt', 'finishedAt', 'duration']),
    usage: matchImageCreateField(compact, 'usage', ['duration']),
    startedAt: matchImageCreateField(compact, 'startedAt', ['finishedAt', 'duration']),
    finishedAt: matchImageCreateField(compact, 'finishedAt', ['duration']),
    duration: durationMs === undefined ? '' : formatDuration(durationMs),
    ...Object.fromEntries(Object.entries(metadata || {}).filter(([key, value]) => ['model', 'size', 'quality', 'outputFormat', 'background', 'prompt', 'mode', 'semanticName'].includes(key) && typeof value === 'string')),
  }
}

function matchImageCreateField(text, field, nextFields) {
  const next = nextFields.length ? `(?=\\s(?:${nextFields.map(escapeRegExp).join('|')}):)` : '$'
  const pattern = new RegExp(`(?:^|\\s)${escapeRegExp(field)}:\\s*([\\s\\S]*?)${next}`, 'i')
  const match = pattern.exec(text)
  return match?.[1]?.replace(/\[(?:base64 image|data URL) omitted[^\]]*\]/gi, '').trim().replace(/\s{2,}/g, ' ') || ''
}

function numberField(text, fields) {
  for (const field of fields) {
    const match = new RegExp(`(?:^|\\s)${escapeRegExp(field)}:\\s*(\\d+(?:\\.\\d+)?)\\s*ms?\\b`, 'i').exec(text)
    if (match) return Number(match[1])
  }
  return undefined
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function sanitizeMarkdown(html, resourceReferences = []) {
  const allowedResourceReferences = new Set(resourceReferences.map((value) => String(value || '').trim()).filter(Boolean))
  const template = document.createElement('template')
  template.innerHTML = String(html)
  const allowed = new Set(['A', 'P', 'BR', 'STRONG', 'B', 'EM', 'I', 'CODE', 'PRE', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'DEL', 'S', 'INPUT'])
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_ELEMENT)
  const nodes = []
  while (walker.nextNode()) nodes.push(walker.currentNode)
  for (const node of nodes) {
    if (!allowed.has(node.tagName)) {
      node.replaceWith(document.createTextNode(node.textContent || ''))
      continue
    }
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name.toLowerCase()
      const value = attr.value
      const keep = (node.tagName === 'A' && name === 'href' && (safeHref(value) || allowedResourceReferences.has(value))) ||
        (node.tagName === 'A' && name === 'title') ||
        (node.tagName === 'CODE' && name === 'class' && /^language-[\w-]+$/.test(value)) ||
        (node.tagName === 'PRE' && name === 'data-lang' && /^[\w-]+$/.test(value)) ||
        (node.tagName === 'INPUT' && ['type', 'checked', 'disabled'].includes(name))
      if (!keep) node.removeAttribute(attr.name)
    }
    if (node.tagName === 'A' && !allowedResourceReferences.has(node.getAttribute('href') || '')) {
      node.setAttribute('target', '_blank')
      node.setAttribute('rel', 'noreferrer noopener')
    }
  }
  renderMath(template.content)
  highlightCodeBlocks(template.content)
  // Wide rich content stays keyboard-scrollable within the transcript.
  for (const pre of template.content.querySelectorAll('pre')) {
    pre.tabIndex = 0
    pre.setAttribute('role', 'region')
    pre.setAttribute('aria-label', pre.dataset.lang ? pre.dataset.lang + ' 代码块' : '代码块')
  }
  for (const table of template.content.querySelectorAll('table')) {
    const viewport = document.createElement('div')
    viewport.className = 'markdown-table-scroll'
    viewport.tabIndex = 0
    viewport.setAttribute('role', 'region')
    viewport.setAttribute('aria-label', '表格')
    table.replaceWith(viewport)
    viewport.append(table)
  }
  return template.innerHTML
}

function highlightCodeBlocks(root) {
  for (const code of root.querySelectorAll('pre > code')) {
    const language = normalizeCodeLanguage(code.className)
    const source = code.textContent || ''
    const pre = code.parentElement
    if (pre && language) pre.setAttribute('data-lang', language)
    try {
      const result = highlightSource(source, language)
      if (!result) continue
      code.innerHTML = result.html
      code.className = ['hljs', result.language ? `language-${result.language}` : language ? `language-${language}` : ''].filter(Boolean).join(' ')
      if (pre && result.language && !pre.hasAttribute('data-lang')) pre.setAttribute('data-lang', result.language)
    } catch {
      code.textContent = source
    }
  }
}


function handleKeydown(event) {
  if (event.isComposing || event.keyCode === 229 || event.target?.composing) return
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    submit()
  }
}

function handleGlobalKeydown(event) {
  if (event.isComposing || event.keyCode === 229 || event.target?.composing) return
  if (event.key === 'Escape' && state.confirmDialog.open) {
    event.preventDefault()
    resolveConfirmation(false)
    return
  }
  if (event.key === 'Escape' && state.modelModalOpen) {
    event.preventDefault()
    closeModelModal()
    return
  }
  if (event.key === 'Escape' && state.contextWindowModalOpen) {
    event.preventDefault()
    closeContextWindowModal()
    return
  }
  if (event.key === 'Escape' && state.compactionDetailLineId !== undefined) {
    event.preventDefault()
    closeCompactionDetail()
    return
  }
  if (event.key === 'Escape' && state.backgroundTaskDetail) {
    event.preventDefault()
    closeBackgroundTaskDetail()
    return
  }
  if (event.key === 'Escape' && state.projectContextOpen) {
    event.preventDefault()
    closeProjectContext()
    return
  }
  if (event.key === 'Escape' && state.cwdPicker.open) {
    event.preventDefault()
    closeCwdPicker()
    return
  }
  if (event.key === 'Escape' && state.workspaceScope.open) {
    event.preventDefault()
    closeWorkspaceScope()
    return
  }
  if (event.key === 'Escape' && state.runtimeContextDetail) {
    event.preventDefault()
    closeRuntimeContextDetail()
    return
  }
  if (event.key === 'Escape' && state.runtimeContextModal) {
    event.preventDefault()
    closeRuntimeContextModal()
    return
  }
  if (event.key === 'Escape' && state.imagePreview) {
    event.preventDefault()
    closeImagePreview()
    return
  }
  if (event.key === 'Escape' && state.toolDetailLineId !== undefined) {
    event.preventDefault()
    closeToolDetail()
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    composer.value?.focus()
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c' && !input.value) {
    interrupt()
  }
}

function resolveInitialTheme() {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // Fall through to the operating-system preference when storage is unavailable.
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function applyTheme(value) {
  document.documentElement.dataset.theme = value
  document.documentElement.style.colorScheme = value
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', value === 'dark' ? '#0c0c0f' : '#ffffff')
  // The desktop adapter observes the theme and synchronizes both native surfaces.
  try {
    localStorage.setItem(THEME_STORAGE_KEY, value)
  } catch {
    // Theme switching still works for the current page when storage is unavailable.
  }
}

function cycleTheme() {
  void appearance.quickToggle()
}

async function handlePaste(event) {
  const files = Array.from(event.clipboardData?.files || [])
  if (!files.length) return
  event.preventDefault()
  // A clipboard may contain both files and text. Preventing the native paste
  // for files must not discard the accompanying text or its whitespace.
  const text = event.clipboardData?.getData('text/plain') || ''
  if (text) {
    const target = event.target
    const start = target.selectionStart ?? input.value.length
    const end = target.selectionEnd ?? start
    const pasted = text.replace(/\r\n?/g, '\n')
    input.value = input.value.slice(0, start) + pasted + input.value.slice(end)
    await nextTick()
    target.setSelectionRange(start + pasted.length, start + pasted.length)
    autosize()
  }
  await uploadFiles(files)
}

function triggerFilePicker() {
  fileInput.value?.click()
}

async function handleFileInputChange(event) {
  const files = Array.from(event?.target?.files || [])
  if (!files.length) return
  await uploadFiles(files)
  if (event?.target) event.target.value = ''
}

async function uploadFiles(files) {
  if (!files.length || state.uploadingFiles) return
  state.uploadingFiles = true
  const draftOwner = composerDrafts.owner
  const progress = createUploadProgress(files, (value) => { state.uploadProgress = value })
  const uploadUrl = runtimeUrl('/api/uploads')
  try {
    const uploaded = []
    const compressionRates = []
    for (const [index, file] of files.entries()) {
      const actualImageType = await imageFileType(file)
      if (actualImageType) {
        if (state.modelSettings?.imageInput === false) throw new Error("当前主模型未启用图片输入，请先在模型库确认能力或切换模型。");
        const payload = await fileToDataUrlPayload(new File([file], file.name, { type: actualImageType }), (fraction) => progress.update(index, fraction * 0.9))
        if (payload.compressionRate > 0) compressionRates.push(payload.compressionRate)
        uploaded.push({
          kind: 'image',
          imageId: createClientImageId(),
          name: file.name || '',
          mimeType: payload.mimeType,
          data: payload.data,
          previewUrl: payload.previewUrl,
          size: estimateBase64Bytes(payload.data),
        })
        progress.complete(index)
        continue
      }
      const result = await uploadFileChunks(uploadUrl, file, (fraction) => progress.update(index, fraction))
      if (!result?.file?.absolutePath) throw new Error('upload response missing path')
      uploaded.push({
        kind: 'file',
        name: result.file.name || file.name || '',
        mimeType: result.file.mimeType || file.type || 'application/octet-stream',
        size: Number(result.file.size || file.size || 0),
        absolutePath: result.file.absolutePath,
        relativePath: result.file.relativePath || '',
        url: result.file.url || '',
      })
      progress.complete(index)
    }
    // Attachments belong to the session they were added in, even if the user switched meanwhile.
    // Labels are assigned against the composer they land in (live or stashed), never a session-global counter.
    if (!composerDrafts.appendAttachments(draftOwner, uploaded)) state.attachments.push(...labelAttachments(state.attachments, uploaded))
    progress.succeed()
    if (compressionRates.length) setTimeout(() => notify(compressionToastText(compressionRates)), 0)
    notify(`已上传 ${uploaded.length} 个附件`)
  } catch (error) {
    progress.fail()
    notify(error.message || String(error))
  } finally {
    state.uploadingFiles = false
    state.uploadProgress = 0
  }
}

function createClientImageId() {
  if (typeof crypto?.randomUUID === 'function') return `image_${crypto.randomUUID()}`
  return `image_${Date.now().toString(16).slice(-8).padStart(8, '0')}-${Math.random().toString(16).slice(2, 6).padEnd(4, '0')}-4${Math.random().toString(16).slice(2, 5).padEnd(3, '0')}-a${Math.random().toString(16).slice(2, 5).padEnd(3, '0')}-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`
}

function textWithAttachmentLabels(text, attachments) {
  if (!attachments.length) return text
  const suffix = attachments.map((attachment) => attachment.label).join(' ')
  return text ? `${text}\n\n${suffix}` : suffix
}

function stripImageLabels(text) {
  // textWithAttachmentLabels appends exactly two newlines before its metadata.
  // Remove that separator with the suffix, not the user's own trailing whitespace.
  return String(text)
    .replace(/(?:\r?\n){2}(?:\[img#\d+\][ \t]*)+$/, '')
    .replace(/\[img#\d+\]/g, '')
}

function stripImageOperationHint(text) {
  return String(text)
    .replace(LEGACY_IMAGE_GENERATION_HINT, '')
    .replace(LEGACY_IMAGE_OPERATION_HINT, '')
    .replace(LEGACY_DOWNLOAD_EXPOSURE_HINT, '')
}

function stripHiddenAttachmentManifest(text) {
  // Metadata removal must not collapse code indentation, blank lines or TeX spacing.
  return String(text || '')
    .replace(new RegExp(`${escapeRegExp(ATTACHMENT_MANIFEST_START)}[\\s\\S]*?${escapeRegExp(ATTACHMENT_MANIFEST_END)}`, 'g'), '')
}

function imageLabelsFromText(text) {
  return Array.from(new Set(String(text || '').match(/\[img#\d+\]/g) || []))
}

function cacheMessageImagePreviews(attachments) {
  const sessionId = String(state.session?.sessionId || runtimeSessionId || '')
  const previews = attachments
    .filter((attachment) => attachment?.kind === 'image' && attachment.imageId && attachment.previewUrl)
    .map((attachment) => ({
      sessionId,
      imageId: attachment.imageId,
      label: attachment.label,
      mimeType: attachment.mimeType,
      previewUrl: attachment.previewUrl,
      originalUrl: attachment.previewUrl,
      name: attachment.name,
      available: true,
      pending: true,
    }))
  mergeMessageImagePreviews(previews)
}

function syncMessageImagePreviewsFromLines(lines) {
  const previews = []
  for (const line of lines || []) collectLineImageItems(line, previews)
  mergeMessageImagePreviews(previews.map(normalizeImagePreview).filter(Boolean))
}

function imagePreviewIdentity(item) {
  const sessionId = String(item?.sessionId || state.session?.sessionId || runtimeSessionId || '')
  if (item?.imageId) return `${sessionId}:image:${item.imageId}`
  if (item?.messageId && Number.isInteger(Number(item?.blockIndex))) return `${sessionId}:block:${item.messageId}:${Number(item.blockIndex)}`
  return ''
}

function mergeMessageImagePreviews(previews) {
  if (!previews.length) return
  const normalized = previews.map((item) => ({ ...item, sessionId: String(item.sessionId || state.session?.sessionId || runtimeSessionId || '') }))
  const identities = new Set(normalized.map(imagePreviewIdentity).filter(Boolean))
  state.messageImagePreviews = [
    ...state.messageImagePreviews.filter((item) => {
      const identity = imagePreviewIdentity(item)
      return !identity || !identities.has(identity)
    }),
    ...normalized,
  ].slice(-200)
}

function activityTerminalTask(line){
  const id=line.observation?.session_id||line.activity?.input?.session_id
  return id?[...(state.backgroundTasks||[]),...(state.terminalTaskHistory||[]),...(state.observedBackgroundTasks||[]),...(state.observedTerminalTaskHistory||[])].find(t=>t.kind==='terminal'&&t.sessionId===id):undefined
}
function observationImages(line){
  if(!['image_inspect','image_note'].includes(line?.toolName))return []
  const direct=lineImagePreviews(line)
  if(direct.length)return direct
  const images=(state.lines||[]).flatMap(directLineImagePreviews)
  return dedupeImages(referencedImages(line,images))
}
function lineFileAttachments(line) {
  if (line?.kind !== 'user') return []
  const files = userMessageGroup(line).flatMap(item => item.files || [])
  return [...new Map(files.map(file => [file.url || file.absolutePath, file])).values()].filter(file => !isImageFileReference(file))
}
function isImageFileReference(file) {
  return String(file?.mimeType || '').startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(file?.name || '')
}
function historicalFileImages(line) {
  if (line?.kind !== 'user') return []
  return (line.files || []).filter(isImageFileReference).map(file => ({
    kind: 'image', name: file.name, label: file.name, sizeBytes: file.size, available: true,
    imageId: `file:${file.url}`, mimeType: file.mimeType,
    previewUrl: runtimeUrl(`${file.url}?preview=1`), originalUrl: runtimeUrl(`${file.url}?preview=1`),
  }))
}

function lineImagePreviews(line) {
  if (isImageCreateLine(line)) return imageCreateLineImages(line)
  const group = line?.kind === 'user' ? userMessageGroup(line) : line?.toolUseId ? [line, ...transcriptLookup.toolImages(line)] : [line]
  const images = []
  for (const item of group) {
    images.push(...directLineImagePreviews(item), ...historicalFileImages(item))
    for (const label of historyView.value==='rows' && line?.toolName ? [] : imageLabelsFromText(item?.text)) {
      const sessionId = String(state.session?.sessionId || runtimeSessionId || '')
      const candidates = state.messageImagePreviews.filter((image) => image.sessionId === sessionId && image.label === label)
      const cached = String(item?.messageId || '').startsWith('web-user-')
        ? [...candidates].reverse().find((image) => image.pending)
        : candidates.length === 1 ? candidates[0] : undefined
      if (cached) images.push(cached)
    }
  }
  return dedupeImages(images)
}

function imageCreateLineImages(line) {
  const images = []
  collectLineImageItems(line, images)
  for (const generatedLine of generatedImageLinesAfter(line)) collectLineImageItems(generatedLine, images)
  return dedupeImages(images.map(normalizeImagePreview).filter(Boolean))
}

function directLineImagePreviews(line) {
  const images = []
  collectLineImageItems(line, images)
  return dedupeImages(images.map((item) => normalizeImagePreview(item, line)).filter(Boolean))
}

function userMessageGroup(line) {
  return transcriptLookup.userGroup(line)
}

function userGroupHasImages(group) {
  return group.some((line) => line.files?.length || directLineImagePreviews(line).length > 0 || imageLabelsFromText(line?.text).length > 0)
}

function userMessageOwner(group) {
  return group.find((line) => lineText(line))
    || group.find((line) => directLineImagePreviews(line).length > 0 || imageLabelsFromText(line?.text).length > 0)
    || group[0]
}

function generatedImageLinesAfter(line) {
  const lines = state.lines || []
  const toolUseId = String(line?.toolUseId || '')
  if (toolUseId) {
    return lines.filter((item) => isGeneratedImageLine(item) && String(item?.parentToolUseId || '') === toolUseId)
  }
  const index = lines.findIndex((item) => item?.id === line?.id)
  if (index < 0) return []
  const result = []
  for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
    const next = lines[cursor]
    if (isGeneratedImageLine(next) && !isImageCreateLine(next)) {
      result.push(next)
      continue
    }
    if (next?.kind === 'tool' || next?.kind === 'user') break
    if (next?.kind === 'assistant' && String(next?.text || '').trim()) break
  }
  return result
}

function collectLineImageItems(line, images) {
  if (!line || typeof line !== 'object') return
  const append = (item) => images.push({
    ...item,
    messageId: item.messageId || line.messageId,
    sessionId: item.sessionId || state.session?.sessionId || runtimeSessionId || '',
  })
  const collections = [line.images, line.imageAttachments, line.attachments, line.thumbnails]
  for (const collection of collections) {
    if (!Array.isArray(collection)) continue
    for (const item of collection) {
      if (!item || (item.kind && item.kind !== 'image') || (item.type && item.type !== 'image')) continue
      append(item)
    }
  }
  if (Array.isArray(line.blocks)) {
    for (const block of line.blocks) {
      if (block?.type === 'image') append(block)
    }
  }
  if (line.image) append(line.image)
}

function normalizeImagePreview(item) {
  if (!item || typeof item !== 'object') return undefined
  const mimeType = item.mimeType || item.thumbnail?.mimeType || item.original?.mimeType || 'image/png'
  const rawPreviewUrl = item.thumbnailSrc || item.thumbnail?.src || item.previewUrl || item.src || item.originalSrc || item.original?.src || item.originalUrl || dataToImageSrc(item.data, mimeType)
  if (!rawPreviewUrl && item.available !== false) return undefined
  const previewUrl = rawPreviewUrl ? scopedImageUrl(rawPreviewUrl) : ''
  const originalRawUrl = originalImageResource(item, dataToImageSrc(item.data, mimeType)) || item.src || item.previewUrl || rawPreviewUrl
  return {
    sessionId: String(item.sessionId || state.session?.sessionId || runtimeSessionId || ''),
    messageId: item.messageId,
    blockIndex: Number.isInteger(Number(item.blockIndex ?? item.index)) ? Number(item.blockIndex ?? item.index) : undefined,
    imageId: item.imageId,
    label: item.label,
    mimeType,
    available: item.available !== false && Boolean(previewUrl),
    error: item.error,
    previewUrl,
    originalUrl: originalRawUrl ? scopedImageUrl(originalRawUrl) : '',
    // Only explicit original resources qualify for pixel measurement; never preview fallback.
    originalDecodeUrl: originalImageResource(item, dataToImageSrc(item.data, mimeType))
      ? scopedImageUrl(originalImageResource(item, dataToImageSrc(item.data, mimeType))) : '',
    name: item.name || item.filename || item.label,
    sizeBytes: item.sizeBytes,
    pending: item.pending === true,
  }
}

function dataToImageSrc(data, mimeType) {
  if (!data || typeof data !== 'string') return ''
  if (data.startsWith('data:')) return data
  return `data:${mimeType || 'image/png'};base64,${data}`
}

function dedupeImages(images) {
  const seen = new Set()
  const result = []
  for (const [index, image] of images.entries()) {
    const key = imagePreviewIdentity(image)
      || (image.previewUrl ? `url:${image.previewUrl}` : `position:${image.messageId || 'unknown'}:${image.blockIndex ?? index}`)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(image)
  }
  return result
}

function imageCaption(item, index) {
  return item?.label || (item?.name && !/^\[img#\d+\]$/.test(item.name) ? item.name : `图片 ${index + 1}`)
}

function imageDownloadName(item, index) {
  if (item?.imageId?.startsWith('file:')) return item.name || `image-${index + 1}`
  const ext = mimeExtension(item?.mimeType)
  const base = (item?.name || item?.label || `image-${index + 1}`).replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '') || `image-${index + 1}`
  return `${base.replace(/\.[a-z0-9]{2,5}$/i, '')}.${ext}`
}

function mimeExtension(mimeType) {
  const value = String(mimeType || '').toLowerCase()
  if (value.includes('jpeg')) return 'jpg'
  if (value.includes('webp')) return 'webp'
  if (value.includes('gif')) return 'gif'
  return 'png'
}

function isGeneratedImageLine(line) {
  return line?.kind === 'tool' && String(line?.parentToolName || '').toLowerCase() === 'image_create'
}

function removeOmittedImageDetails(line) {
  return isGeneratedImageLine(line) && lineImagePreviews(line).length > 0
}

function removeAttachment(label) {
  state.attachments = state.attachments.filter((attachment) => attachment.label !== label)
}

function fileAttachments() {
  return state.attachments.filter((attachment) => attachment.kind === 'file')
}

function imageAttachments() {
  return state.attachments.filter((attachment) => attachment.kind === 'image')
}

function fileAttachmentLabel(item, index) {
  return item?.name || `附件 ${index + 1}`
}

function fileAttachmentMeta(item) {
  return `${item?.localReference ? '本地' : ''}${fileAttachmentType(item)} ${formatBytes(item?.size)}`
}

function fileAttachmentType(item) {
  const mimeType = String(item?.mimeType || '').toLowerCase()
  if (!mimeType) return '文件'
  if (mimeType.includes('pdf')) return 'PDF'
  if (mimeType.includes('spreadsheet') || mimeType.includes('excel') || mimeType.includes('csv')) return '表格'
  if (mimeType.includes('word') || mimeType.includes('document')) return '文档'
  if (mimeType.startsWith('text/')) return '文本'
  if (mimeType.startsWith('image/')) return '图片'
  return '文件'
}

function formatBytes(value) {
  const size = Number(value || 0)
  if (!Number.isFinite(size) || size <= 0) return '0 B'
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0).replace(/\.0$/, '')} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(size < 10 * 1024 * 1024 ? 1 : 0).replace(/\.0$/, '')} MB`
  return `${(size / (1024 * 1024 * 1024)).toFixed(1).replace(/\.0$/, '')} GB`
}

function insertAtCursor(value) {
  const el = composer.value
  const start = el?.selectionStart || input.value.length
  const end = el?.selectionEnd || start
  input.value = input.value.slice(0, start) + value + input.value.slice(end)
  nextTick(() => {
    if (el) el.selectionStart = el.selectionEnd = start + value.length
    autosize()
  })
}

async function fileToDataUrlPayload(file, onProgress) {
  const dataUrl = await readFileAsDataUrl(file, onProgress)
  return normalizeImageDataUrlPayload(dataUrl, file.type || 'image/png')
}

async function readFileAsDataUrl(file, onProgress) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total)
    }
    reader.onload = () => {
      onProgress?.(1)
      resolve(String(reader.result || ''))
    }
    reader.onabort = () => reject(new Error('文件读取已取消'))
    reader.onerror = () => reject(reader.error || new Error('read failed'))
    reader.readAsDataURL(file)
  })
}

async function normalizeImageDataUrlPayload(dataUrl, fallbackMimeType = 'image/png') {
  const original = parseImageDataUrl(dataUrl, fallbackMimeType)
  const originalBytes = estimateBase64Bytes(original.base64)
  const image = await loadImageFromDataUrl(original.dataUrl).catch(() => undefined)
  if (!image || !(image.naturalWidth || image.width) || !(image.naturalHeight || image.height)) {
    throw new Error('图片内容损坏或无法解码，请重新导出后添加')
  }

  const scale = Math.min(1, IMAGE_MAX_EDGE / Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height))
  let width = Math.max(1, Math.round((image.naturalWidth || image.width) * scale))
  let height = Math.max(1, Math.round((image.naturalHeight || image.height) * scale))
  let quality = 0.88
  let encoded

  for (let attempt = 0; attempt < 8; attempt += 1) {
    encoded = await encodeImageWithCanvas(image, width, height, 'image/jpeg', quality)
    if (encoded.bytes <= IMAGE_MAX_BYTES || (quality <= IMAGE_MIN_QUALITY && Math.max(width, height) <= 1280)) break
    if (quality > IMAGE_MIN_QUALITY) quality = Math.max(IMAGE_MIN_QUALITY, quality - 0.1)
    else {
      width = Math.max(1, Math.round(width * 0.82))
      height = Math.max(1, Math.round(height * 0.82))
    }
  }

  const base64 = normalizeBase64Data(encoded?.base64)
  if (!base64) throw new Error('图片格式异常，无法转换为有效图片')
  return {
    mimeType: encoded.mimeType,
    data: base64,
    previewUrl: `data:${encoded.mimeType};base64,${base64}`,
    compressionRate: compressionRatePercent(originalBytes, encoded.bytes),
  }
}

function parseImageDataUrl(value, fallbackMimeType) {
  const text = String(value || '').trim()
  const match = /^data:([^;,]+);base64,([\s\S]*)$/i.exec(text)
  const mimeType = match?.[1]?.startsWith('image/') ? match[1] : fallbackMimeType
  const base64 = match ? match[2] : text
  return { mimeType, base64, dataUrl: match ? text : `data:${mimeType};base64,${base64}` }
}

function estimateBase64Bytes(value) {
  const normalized = normalizeBase64Data(value)
  if (!normalized) return 0
  const padding = normalized.endsWith('==') ? 2 : normalized.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor(normalized.length * 0.75) - padding)
}

function compressionRatePercent(beforeBytes, afterBytes) {
  if (!beforeBytes || !afterBytes || afterBytes >= beforeBytes) return 0
  return Math.round((1 - afterBytes / beforeBytes) * 100)
}

function compressionToastText(rates) {
  const rate = Math.max(...rates)
  return rates.length > 1 ? `图片已压缩，最高压缩率为 ${rate}%` : `图片已压缩，压缩率为 ${rate}%`
}

function normalizeBase64Data(value) {
  let text = String(value || '').trim().replace(/^data:[^;,]+;base64,/i, '').replace(/\s+/g, '')
  if (!text) return ''
  text = text.replace(/-/g, '+').replace(/_/g, '/')
  const remainder = text.length % 4
  if (remainder) text += '='.repeat(4 - remainder)
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return ''
  try {
    atob(text)
    return text
  } catch {
    return ''
  }
}

function loadImageFromDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('image decode failed'))
    image.src = dataUrl
  })
}

async function encodeImageWithCanvas(image, width, height, mimeType, quality) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('canvas unavailable')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, width, height)
  context.drawImage(image, 0, 0, width, height)
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, mimeType, quality))
  if (!blob) throw new Error('image encode failed')
  const dataUrl = await readFileAsDataUrl(blob)
  const parsed = parseImageDataUrl(dataUrl, mimeType)
  return { mimeType: parsed.mimeType, base64: parsed.base64, bytes: blob.size }
}

function composerMinimumHeight() {
  return window.matchMedia('(max-width: 820px)').matches ? 50 : 64
}

function resetComposerHeight() {
  const el = composer.value
  if (!el) return
  el.style.height = `${composerMinimumHeight()}px`
  el.scrollTop = 0
}

function handleComposerCompositionEnd() {
  nextTick(() => autosize())
}

function autosize(event) {
  const el = composer.value
  // Keep the IME anchor stable while candidate text is changing.
  if (!el || event?.isComposing || el.composing) return
  el.style.height = 'auto'
  const maxHeight = window.innerHeight * (window.matchMedia('(max-width: 820px)').matches ? 0.28 : 0.34)
  el.style.height = `${Math.max(composerMinimumHeight(), Math.min(el.scrollHeight, maxHeight))}px`
}

function virtualMessageKey(line) {
  return String(line?.id ?? '')
}

/** Expanded communication height without a layout read: meta line per part plus text, within the 360px viewport. */
function agentCommEstimatedHeight(line) {
  if (!isAgentCommLine(line)) return 0
  const part = (text) => {
    if (!text) return 18
    const value = String(text)
    return 21 + Math.min(20, Math.ceil(value.length / 55) + (value.match(/\n/g)?.length || 0)) * 19
  }
  return Math.min(360, part(line.agentComm.text) + (line.agentComm.reply?.text ? 6 + part(line.agentComm.reply.text) : 0))
}

function estimateVirtualMessageSize(index) {
  const line = visibleLines.value[index]
  if (line?.kind === 'process-fold') return 36
  if(historyView.value==='rows' && isActivityLine(line)) return 26 + (line.toolName==='image_create'?286:line.resources?.length?100:0)
  if (historyView.value==='rows' && isAgentCommNotice(line)) return 26 + (expandedCommNotices.has(line.id) ? 20 + agentCommEstimatedHeight(line) : 0)
  if (!line) return MESSAGE_VIRTUAL_ESTIMATED_HEIGHT
  if (historyView.value==='rows' && line.kind==='thinking') return 26
  if (isToolGroup(line)) {
    return toolGroupExpanded(line)
      ? Math.min(1200, 72 + line.lines.reduce((height, item) => height + estimateLineTextHeight(item), 0))
      : Math.max(72, 52 + toolGroupPurposes(line).length * 28)
  }
  if (isSystemNotice(line)) return Math.min(340, estimateLineTextHeight(line))
  if (isCompactionLine(line)) return 74
  if (shouldCollapseToolLine(line)) return 88
  const embeds = embeddedLineResources(line)
  if (embeds.length) return 64 + embeds.reduce((height, item) => height + pluginResourceHeight(item), 0)
  if (isImageCreateLine(line) || lineHasInlineImages(line)) return Math.max(560, estimateLineTextHeight(line))
  return estimateLineTextHeight(line)
}

function estimateLineTextHeight(line) {
  const text = lineText(line)
  const explicitLines = Math.max(1, text.split('\n').length)
  const wrappedLines = Math.ceil(text.length / 72)
  return Math.max(72, Math.min(1200, 52 + Math.max(explicitLines, wrappedLines) * 24))
}

function lineHasInlineImages(line) {
  if (line?.image) return true
  if ([line?.images, line?.imageAttachments, line?.thumbnails].some((items) => Array.isArray(items) && items.length)) return true
  if (Array.isArray(line?.attachments) && line.attachments.some((item) => item?.kind === 'image' || item?.type === 'image' || String(item?.mimeType || '').startsWith('image/'))) return true
  return Array.isArray(line?.blocks) && line.blocks.some((block) => block?.type === 'image')
}

function updateVirtualScrollMargin() {
  const scroller = transcript.value
  const list = messageList.value
  if (!scroller || !list) return
  virtualScrollMargin.value = Math.max(0, list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop)
}

function observeVirtualLayout() {
  if (!virtualLayoutResizeObserver) return
  virtualLayoutResizeObserver.disconnect()
  if (transcript.value) virtualLayoutResizeObserver.observe(transcript.value)
  if (messageList.value) virtualLayoutResizeObserver.observe(messageList.value)
  for (const child of transcript.value?.children || []) virtualLayoutResizeObserver.observe(child)
}

function measureVirtualMessageElement(element) {
  if (element instanceof Element) messageVirtualizer.value.measureElement(element)
}

async function resizeMessageFromInteraction(event, update) {
  const row = event?.currentTarget?.closest('.virtual-message-row')
  // Manual expansion anchors the header, not the bottom of the transcript.
  // Keep measured history: measure() would replace offscreen sizes with estimates.
  pendingMessageResizes.value++
  transcriptFollow.pause()
  try {
    update()
    await nextTick()
    if (row?.isConnected) {
      messageVirtualizer.value.resizeItem(Number(row.dataset.index), row.getBoundingClientRect().height)
    }
    await nextTick()
  } finally {
    pendingMessageResizes.value--
  }
}

function resetVirtualMessages() {
  messageVirtualizer.value.measure()
}

function scheduleTranscriptScrollBottom() {
  transcriptFollow.schedule()
}

function pruneRenderedLineCache() {
  if (renderedLineCache.size < 300) return
  const liveIds = new Set(state.lines.map((line) => line.id))
  for (const key of renderedLineCache.keys()) {
    const id = Number(String(key).split('\u001f', 1)[0])
    if (!liveIds.has(id)) renderedLineCache.delete(key)
  }
  if (renderedLineCache.size > 500) renderedLineCache.clear()
}

function notify(message) {
  state.toast = message
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { state.toast = '' }, 3600)
}

function isActivePhase(phase) {
  return ['running', 'preparing', 'calling_model', 'thinking', 'running_tools', 'compacting', 'injecting_context'].includes(phase)
}

function compactNumber(value) {
  if (value === undefined || value === null || !Number.isFinite(Number(value))) return '—'
  const n = Math.max(0, Math.round(Number(value)))
  if (n >= 1_000_000) return `${trimFixed(n / 1_000_000)}m`
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  if (n >= 1000) return `${trimFixed(n / 1000)}k`
  return String(n)
}

function trimFixed(v) {
  return v >= 10 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, '')
}

function stripAnsi(value) {
  return String(value).replace(/\x1b\[[0-9;]*m/g, '')
}

function safeHref(value) {
  try {
    const url = new URL(value, window.location.href)
    return ['http:', 'https:', 'mailto:'].includes(url.protocol)
  } catch {
    return false
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
}

function linkify(value) {
  return value.replace(/(https?:\/\/[^\s<]+)/g, '<a target="_blank" rel="noreferrer noopener" href="$1">$1</a>')
}

function scopedImageUrl(value) {
  const url = String(value || '')
  return url.startsWith('/api/images/') ? runtimeUrl(url) : url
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
  if (panel === 'prompts') return openPromptManager()
  if (panel === 'settings') return openLogin()
  state.activePanel = 'chat'
}

function createMobileSession() {
  mobileCard.value = ''
  closeMobileMenu()
  return newSession()
}
</script>

<template>
  <div class="shell" :class="{ 'controls-no-left': !controls.sessions, 'controls-no-right': !rightPanelCards.length, 'controls-no-composer': !controls.composer }">
    <aside v-show="controls.sessions" class="sidebar">
      <nav v-if="adminViewing" class="sidebar-top" aria-label="全局导航">
        <button v-if="adminViewing" type="button" class="sidebar-top-action" :class="{ active: state.activePanel === 'users' }" aria-label="用户管理" data-tooltip="用户管理" @click="openUserManagement">
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="7" cy="7" r="3"/><path d="M2.5 16c.5-3 2-4.5 4.5-4.5s4 1.5 4.5 4.5M13 7h4M15 5v4"/></svg>
        </button>
      </nav>

      <SessionQuickList :load-page="loadQuickPage" :current="quickCurrentSession" :running-ids="quickRunningIds" :pending-key="quickPendingKey" :revision="quickListRevision" :hold="!!sessionContextTarget" :admin="adminViewing" :managing="state.activePanel === 'sessions'" @new="newSession" @manage="toggleSessionManager" @open="openQuickSession" @context="openSessionContext" />

      <!-- 提示词管理侧栏入口暂时隐藏，保留模板及功能以便恢复。
      <section v-if="!authState.isolation" class="sidebar-card prompt-stack">
        <div class="prompt-stack-head">
          <button type="button" class="mini-button chrome-label" @click="openPromptManager()"><ChromeIcon name="prompts" /><span>提示词管理</span></button>
        </div>

        <div class="prompt-list">
          <div v-if="state.promptLibraryLoading" class="prompt-list-empty" role="status" aria-label="正在加载"><LoadingRing /></div>
          <div v-else-if="!state.promptLibrary.length" class="prompt-list-empty">暂无提示词</div>
          <article
            v-else
            v-for="item in state.promptLibrary"
            :key="item.id"
            :class="['prompt-card', { active: activeAppPrompt?.id === item.id }]"
            draggable="true"
            @dragstart="handlePromptDragStart($event, item)"
            @dragend="handlePromptDragEnd"
            @dblclick="applyPromptItem(item)"
          >
            <div class="prompt-card-body">
              <strong>{{ item.title }}</strong>
            </div>
            <div class="prompt-card-actions">
              <button type="button" class="mini-button chrome-icon-button" aria-label="应用" :data-tooltip="`应用：${item.title}`" @click="applyPromptItem(item)"><ChromeIcon name="apply" /></button>
              <button type="button" class="mini-button chrome-icon-button" aria-label="编辑" :data-tooltip="`编辑：${item.title}`" @click="editPromptItem(item)"><ChromeIcon name="edit" /></button>
            </div>
          </article>
        </div>
      </section>
      -->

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
    </aside>

    <div v-if="!controls.sessions && !isDesktop()" class="controls-recovery">
      <SidebarActions :mode="appearance.state.config.mode" :can-create="!adminViewing" @theme="cycleTheme" @settings="openLogin()" @navigate="openMobilePanel" @create="createMobileSession" @controls="toggleControls" />
    </div>
    <ControlVisibility v-if="controlsOpen" :controls="controls" @change="changeControl" @reset="resetControls" @close="controlsOpen = false" />
    <main class="workspace">
      <header class="topbar">
        <div class="top-actions">
          <details ref="mobileMenu" class="mobile-nav-menu">
            <summary aria-label="打开导航菜单" data-tooltip="导航菜单">
              <svg class="ui-icon" viewBox="0 0 20 20" aria-hidden="true">
                <path d="M4 5.5h12M4 10h12M4 14.5h12" />
              </svg>
            </summary>
            <nav>
              <button type="button" :class="{ active: state.activePanel === 'chat' }" @click="openMobilePanel('chat')">回到对话</button>
              <button v-if="!adminViewing" type="button" @click="createMobileSession">新建会话</button>
              <button type="button" :class="{ active: state.activePanel === 'sessions' }" @click="openMobilePanel('sessions')">会话管理</button>
              <button v-if="adminViewing" type="button" :class="{ active: state.activePanel === 'users' }" @click="openMobilePanel('users')">用户</button>
              <hr class="app-menu-divider" />
              <button type="button" :class="{ active: state.activePanel === 'settings' }" @click="openMobilePanel('settings')">全局配置</button>
              <button type="button" @click="toggleControls">显示控件</button>
              <button type="button" data-theme-cycle @click="cycleTheme">{{ themeModeLabel }}</button>
              <hr v-if="rightPanelCards.length" class="app-menu-divider" />
              <button v-for="card in rightPanelCards" :key="card.id" type="button" @click="openMobileCard(card.id)">{{ card.title }}</button>
              <div v-if="state.coreVersion" :class="['core-version', 'mobile-core-version', { celebrating: state.coreEasterEgg }]" role="button" tabindex="0" @click="triggerCoreEasterEgg" @keydown.enter.prevent="triggerCoreEasterEgg" @keydown.space.prevent="triggerCoreEasterEgg">
                <span class="core-version-spark spark-a" aria-hidden="true"></span>
                <span class="core-version-spark spark-b" aria-hidden="true"></span>
                <span class="core-version-spark spark-c" aria-hidden="true"></span>
                <span>内核版本 {{ state.coreVersion }}</span>
              </div>
            </nav>
          </details>
          <strong v-if="realSessionTitle" class="mobile-session-title" :data-tooltip="realSessionTitle">{{ realSessionTitle }}</strong>
          <button v-if="canConfigureModel" class="ghost desktop-config-button" @click="openLogin(undefined, false, 'model')">配置模型</button>
          <button v-if="!adminViewing" type="button" class="new-session-button" aria-label="新建会话" data-tooltip="新建会话" @click="createMobileSession"><svg class="ui-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" /></svg></button>
        </div>
      </header>

      <section v-if="state.activePanel === 'chat'" class="content-grid chat-grid">
        <div class="chat-panel">
          <button v-if="showModeToggle" type="button" :class="['transcript-mode-button', { brief: transcriptMode === 'brief' }]" :aria-pressed="transcriptMode === 'brief'" aria-label="简略显示" :data-tooltip="transcriptMode === 'brief' ? '简略' : '详尽'" @click="toggleTranscriptMode">
            <svg viewBox="0 0 20 20" aria-hidden="true"><g class="tm-a"><circle cx="4.5" cy="5" r="1.3" /><path d="M8 5h8" /></g><g class="tm-b"><circle cx="4.5" cy="10" r="1.3" /><path d="M8 10h8" /></g><g class="tm-c"><circle cx="4.5" cy="15" r="1.3" /><path d="M8 15h8" /></g></svg>
          </button>
          <div ref="transcript" @scroll.passive="onTranscriptHistoryScroll" class="transcript" :class="{'rows-transcript':historyView==='rows','agent-view-switching':agentView.switching,'agent-view-entering':agentView.entering,'mode-leaving':modeMotion==='leave','mode-entering':modeMotion==='enter'}" tabindex="0" :aria-label="state.observing ? `子代理对话记录（只读）：${agentDisplayName(state.observing)}` : '对话记录'" :aria-busy="agentView.switching">
            <section v-if="state.runtimeContext || state.runtimeContextLoading || state.runtimeContextError" class="runtime-context-bar">
              <div class="runtime-context-bar-title">
                <ChromeIcon name="context" /><strong data-demo-trigger role="button" tabindex="0" @click="onRuntimeContextClick" @keydown.enter.prevent="onRuntimeContextClick" @keydown.space.prevent="onRuntimeContextClick">运行上下文</strong>
              </div>
              <div v-if="state.runtimeContext" class="runtime-context-bar-actions">
                <button v-if="!authState.isolation" type="button" :data-tooltip="'系统提示词 ' + runtimePromptSections.length" :aria-label="'系统提示词 ' + runtimePromptSections.length" @click="openRuntimeContextModal('prompt')"><ChromeIcon name="prompts" /><strong>{{ runtimePromptSections.length }}</strong></button>
                <button type="button" :data-tooltip="'工具 ' + runtimeTools.length" :aria-label="'工具 ' + runtimeTools.length" @click="openRuntimeContextModal('tools')"><ChromeIcon name="tools" /><strong>{{ runtimeTools.length }}</strong></button>
                <button type="button" :data-tooltip="'插件 ' + effectiveSessionPluginCount" :aria-label="'插件 ' + effectiveSessionPluginCount" @click="openRuntimeContextModal('plugins')"><ChromeIcon name="plugins" /><strong>{{ effectiveSessionPluginCount }}</strong></button>
              </div>
              <button v-else-if="state.runtimeContextError" type="button" class="runtime-context-retry" data-tooltip="重新加载上下文" aria-label="重新加载上下文" @click="fetchRuntimeContext"><ChromeIcon name="refresh" /></button>
              <span v-else class="runtime-context-syncing" role="status" aria-label="同步运行上下文" data-tooltip="同步运行上下文"><LoadingRing /></span>
            </section>
            <section v-if="runtimeProjectDocuments.length" class="runtime-context-bar project-context-bar">
              <div class="runtime-context-bar-title"><ChromeIcon name="document" /><strong>项目上下文</strong></div>
              <div class="runtime-context-bar-actions">
                <button type="button" :data-tooltip="'项目文档 ' + runtimeProjectDocuments.length" :aria-label="'项目文档 ' + runtimeProjectDocuments.length" @click="openProjectContext"><ChromeIcon name="document" /><strong>{{ runtimeProjectDocuments.length }}</strong></button>
              </div>
            </section>

            <div v-if="historyStatus.error" class="history-retry" role="status"><button type="button" @click="loadEarlierHistory">历史加载失败，点击重试</button></div>
            <div ref="messageList" class="virtual-message-list" :class="{'rows-history':historyView==='rows'}" :style="{ height: `${virtualMessageTotalHeight}px` }">
            <ToolTurnConnector v-if="historyView==='rows'" :connections="turnConnections" :host="messageList" />
            <template v-for="virtualRow in virtualMessageRows" :key="virtualRow.key">
              <div
                :ref="measureVirtualMessageElement"
                class="virtual-message-row"
                :class="foldRowMotion(visibleLines[virtualRow.index])?.class"
                :data-index="virtualRow.index"
                :data-line-id="visibleLines[virtualRow.index]?.id"
                :style="{ transform: `translateY(${virtualRow.start - virtualScrollMargin}px)`, '--fold-index': foldRowMotion(visibleLines[virtualRow.index])?.index ?? 0 }"
              >
              <template v-for="line in [visibleLines[virtualRow.index]]" :key="line.id">

              <ProcessFoldRow v-if="line.kind==='process-fold'" :fold="line" :expanded="foldOpen(line)" :running="showTranscriptLoading && line.foldKey===liveFoldKey" :paused="activityPaused" :timings="state.coreToolTimings" :tick="showTranscriptLoading && line.foldKey===liveFoldKey ? state.timingTick : 0" :connected="state.connected" @toggle="toggleProcessFold(line, $event)" />
              <SystemNotice v-else-if="isSystemNotice(line)" :text="lineText(line)" />
              <div v-else-if="historyView==='rows' && isActivityLine(line)" class="tool-history-entry" :class="{'is-tool-group-start':!isActivityLine(visibleLines[virtualRow.index-1]) && visibleLines[virtualRow.index-1]?.kind!=='thinking' && visibleLines[virtualRow.index-1]?.kind!=='process-fold'}">
                <ToolActivityRow :line="line" :entering="activityEntranceIds.has(line.id)" @entered="activityEntranceIds.delete(line.id)" :terminal-task="activityTerminalTask(line)" :pinned="activityPinned===line.id" :paused="activityPaused" :images="lineImagePreviews(line)" :download-name="imageDownloadName" :resource-url="pluginResourceUrl" :resource-height="pluginResourceHeight" @observe="toggleActivityPin" @details="openToolDetail" />
                <div v-if="line.id===activityPinned" :ref="setActivityPinnedAnchor" class="tool-pinned-observation-anchor"></div>
              </div>
              <div v-else-if="historyView==='rows' && isAgentCommNotice(line)" class="tool-history-entry agent-comm-entry" :class="{'is-tool-group-start':!isActivityLine(visibleLines[virtualRow.index-1]) && visibleLines[virtualRow.index-1]?.kind!=='thinking' && visibleLines[virtualRow.index-1]?.kind!=='process-fold'}">
                <div class="tool-activity-entry" data-tool="subagent_report" :data-phase="commNoticePhase(line)">
                  <button class="tool-activity-row" type="button" :aria-pressed="expandedCommNotices.has(line.id)" :aria-expanded="expandedCommNotices.has(line.id)" :data-tooltip="commNoticePurpose(line)" @click="toggleCommNotice($event, line)"><ToolActivityIcon name="subagent_report" :phase="commNoticePhase(line)" :paused="activityPaused"/><span class="activity-purpose">{{ commNoticePurpose(line) }}</span><svg v-if="expandedCommNotices.has(line.id)" class="activity-pin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M8 3h8l-1 7 4 4v2H5v-2l4-4zM12 16v6"/></svg></button>
                </div>
                <section v-if="expandedCommNotices.has(line.id)" class="tool-observation is-pinned is-rich is-comm" aria-label="活动内容"><div class="tool-observation-viewport" tabindex="0"><AgentCommCard :comm="line.agentComm" :render="renderAgentCommMarkdown" :open-agent="observeAgent" :clamp="false" /></div></section>
              </div>
              <div v-else-if="historyView==='rows' && line.kind==='thinking'" class="thinking-history-entry">
                <button type="button" class="tool-activity-row thinking-activity-row" :data-live="line.live===true||undefined" :aria-pressed="activityPinned===line.id" @click="toggleActivityPin(line, $event)"><ToolActivityIcon class="reasoning-icon" name="thinking" :phase="line.live?'running':'completed'" :paused="activityPaused"/><span class="activity-purpose">思考</span><svg v-if="activityPinned===line.id" class="activity-pin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M8 3h8l-1 7 4 4v2H5v-2l4-4zM12 16v6"/></svg></button>
                <div v-if="line.id===activityPinned" :ref="setActivityPinnedAnchor" class="tool-pinned-observation-anchor"></div>
              </div>
              <article v-else-if="isToolGroup(line)" :class="['message', 'tool-group-message', { live: line.live, expanded: toolGroupExpanded(line) }]">
                <div class="tool-group-shell">
                  <button type="button" class="tool-group-trigger" :aria-expanded="toolGroupExpanded(line)" @click="toggleToolGroup(line, $event)">
                    <span class="tool-group-label">
                      <template v-for="(label, labelIndex) in toolGroupLabels(line)" :key="label.name">
                        <span class="tool-group-label-name">{{ label.name }}</span><span v-if="label.count > 1" class="tool-group-label-count">×{{ label.count }}</span><span v-if="labelIndex < toolGroupLabels(line).length - 1" class="tool-group-label-separator">、</span>
                      </template>
                    </span>
                    <span class="tool-group-chevron" aria-hidden="true"></span>
                  </button>
                  <TransitionGroup v-if="!toolGroupExpanded(line) && toolGroupPurposes(line).length" name="tool-purpose" tag="div" class="tool-group-purposes">
                    <div
                      v-for="(purpose, purposeIndex) in toolGroupPurposes(line)"
                      :key="purpose.id"
                      :class="['tool-group-purpose', { live: purpose.live }]"
                      :style="{ '--purpose-index': purposeIndex }"
                    >
                      <span>{{ purpose.text }}</span>
                    </div>
                  </TransitionGroup>
                  <div v-if="toolGroupExpanded(line)" class="tool-group-lines">
                    <div v-for="item in line.lines" :key="item.id" :class="['tool-group-result', `kind-${item.kind || 'system'}`]">
                      <details v-if="item.kind === 'thinking'" class="reasoning-sheet" :open="item.live || undefined">
                        <summary>
                          <ToolActivityIcon class="reasoning-icon" name="thinking" :phase="item.live ? 'running' : 'completed'" :paused="activityPaused" />
                          <span class="reasoning-heading">思考</span>
                        </summary>
                        <div v-if="String(item.text || '').trim()" class="reasoning-reveal">
                          <div class="reasoning-paper">
                            <div class="message-text markdown reasoning-text" v-html="renderLine(item)"></div>
                          </div>
                        </div>
                      </details>
                      <section v-else-if="isCompactionLine(item)" :class="['compaction-context-bar', { current: item.compaction.current }]" role="button" tabindex="0" aria-label="查看压缩上下文" @click="openCompactionDetail(item)" @keydown.enter.prevent="openCompactionDetail(item)" @keydown.space.prevent="openCompactionDetail(item)">
                    <div class="compaction-context-title"><ChromeIcon name="compact" /><strong>上下文已压缩</strong></div>
                    <div class="compaction-context-actions">
                      <span :data-tooltip="'摘要 ' + String(item.compaction.summary || '').length + ' 字符'"><ChromeIcon name="document" /><strong>{{ compactNumber(String(item.compaction.summary || '').length) }}</strong></span>
                      <span v-if="item.compaction.imageCount" :data-tooltip="'图片引用 ' + item.compaction.imageCount"><ChromeIcon name="image" /><strong>{{ item.compaction.imageCount }}</strong></span>
                      <ChromeIcon class="context-chevron" name="chevron" />
                    </div>
                  </section>
                      <div v-else-if="shouldCollapseToolLine(item)" :class="['tool-result-summary', `status-${toolResultStatus(item).key}`]">
                        <div class="tool-result-title-row">
                          <svg :class="['tool-result-diamond', { spinning: item.live }]" viewBox="0 0 20 20" aria-hidden="true">
                            <path d="M10 2.75 17.25 10 10 17.25 2.75 10Z" />
                          </svg>
                          <strong class="tool-result-name">{{ lineTitle(item) }}</strong>
                          <span v-if="lineElapsedText(item)" class="elapsed-pill">{{ lineElapsedText(item) }}</span>
                          <span v-if="toolResultStatus(item).key === 'failed'" class="tool-result-failure-mark" aria-label="执行失败">×</span>

                        </div>
                        <div class="tool-result-detail-row">
                          <p v-if="item.toolDisplay?.purpose || item.toolDisplay?.subject" class="tool-result-primary">{{ item.toolDisplay?.purpose || item.toolDisplay?.subject }}</p>
                          <p v-if="item.toolError">{{ item.toolError }}</p>
                          <div v-if="isAgentToolLine(item) && toolStreamSteps(item).length" class="tool-group-shell">
                            <button type="button" class="tool-group-trigger" :aria-expanded="agentToolExpanded(item)" @click="toggleAgentTool(item, $event)">
                              <span class="tool-group-label">
                                <template v-for="(tool, toolIndex) in agentToolSummary(item)" :key="tool.name">
                                  <span class="tool-group-label-name">{{ tool.label }}</span><span v-if="tool.count > 1" class="tool-group-label-count">×{{ tool.count }}</span><span v-if="toolIndex < agentToolSummary(item).length - 1" class="tool-group-label-separator">、</span>
                                </template>
                              </span>
                              <span class="tool-group-chevron" aria-hidden="true"></span>
                            </button>
                            <div v-if="agentToolExpanded(item)" class="tool-group-purposes">
                              <div v-for="(purpose, purposeIndex) in agentToolPurposes(item)" :key="purpose.key" class="tool-group-purpose" :style="{ '--purpose-index': purposeIndex }"><span>{{ purpose.purpose }}</span></div>
                            </div>
                          </div>
                          <p v-else-if="!isFileMutationLine(item) && toolStreamCurrentText(item)" class="tool-result-primary">{{ toolStreamCurrentText(item) }}<span v-if="toolStreamProgressText(item)"> {{ toolStreamProgressText(item) }}</span></p>
                          <div v-if="!isFileMutationLine(item) && !isAgentToolLine(item) && toolStreamSteps(item).length" class="tool-result-previews">
                            <section class="tool-result-preview kind-list"><pre tabindex="0">{{ toolStreamStepsText(item) }}</pre></section>
                          </div>
                          <div v-if="!isAgentToolLine(item) && toolStreamOutput(item) && (!isTerminalToolLine(item) || item.live === true)" class="tool-result-previews">
                            <section class="tool-result-preview kind-code"><pre tabindex="0">{{ toolStreamOutput(item) }}</pre></section>
                          </div>
                          <div v-if="!isAgentToolLine(item) && showToolResultPreviews(item)" class="tool-result-previews">
                            <section v-for="(preview, previewIndex) in visibleToolPreviews(item)" :key="`${preview.kind}-${previewIndex}`" :class="['tool-result-preview', `kind-${preview.kind}`]">

                              <pre tabindex="0">{{ preview.content }}</pre>
                            </section>
                          </div>
                        </div>
                      </div>
                      <div v-else>
                        <div v-if="!isPlanToolLine(item)" class="message-head"><strong>{{ lineTitle(item) }}</strong><span v-if="item.toolName && toolResultStatus(item).key === 'failed'" class="tool-result-failure-mark" aria-label="执行失败">×</span></div>
                        <div class="message-text markdown" v-html="renderLine(item)"></div>
                      </div>
                    </div>
                  </div>
                </div>
              </article>
              <article v-else :aria-label="historyView==='rows' && ['user','assistant'].includes(line.kind)?lineTitle(line):undefined" :class="['message', line.kind || 'system', { live: line.live, 'prompt-usage': isPromptUsageLine(line), 'context-compaction': isCompactionLine(line), 'compact-tool': shouldCollapseToolLine(line) }]">
              <div v-if="!isCompactionLine(line) && !(historyView==='rows' && ['user','assistant'].includes(line.kind))" :class="['message-marker', { spinning: line.live }]">
                <svg class="message-marker-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.75 17.25 10 10 17.25 2.75 10Z" /></svg>
              </div>
              <div v-if="isCompactionLine(line)" class="message-body compaction-message-body">
                <section :class="['compaction-context-bar', { current: line.compaction.current }]" role="button" tabindex="0" aria-label="查看压缩上下文" @click="openCompactionDetail(line)" @keydown.enter.prevent="openCompactionDetail(line)" @keydown.space.prevent="openCompactionDetail(line)">
                    <div class="compaction-context-title"><ChromeIcon name="compact" /><strong>上下文已压缩</strong></div>
                    <div class="compaction-context-actions">
                      <span :data-tooltip="'摘要 ' + String(line.compaction.summary || '').length + ' 字符'"><ChromeIcon name="document" /><strong>{{ compactNumber(String(line.compaction.summary || '').length) }}</strong></span>
                      <span v-if="line.compaction.imageCount" :data-tooltip="'图片引用 ' + line.compaction.imageCount"><ChromeIcon name="image" /><strong>{{ line.compaction.imageCount }}</strong></span>
                      <ChromeIcon class="context-chevron" name="chevron" />
                    </div>
                  </section>
              </div>
              <div v-else-if="line.kind === 'thinking'" class="message-body reasoning-body">
                <details class="reasoning-sheet" :open="line.live || undefined">
                  <summary>
                    <ToolActivityIcon class="reasoning-icon" name="thinking" :phase="line.live ? 'running' : 'completed'" :paused="activityPaused" />
                    <span class="reasoning-heading">思考</span>
                    <span v-if="lineElapsedText(line)" class="reasoning-elapsed">{{ lineElapsedText(line) }}</span>
                  </summary>
                  <div v-if="String(line.text || '').trim()" class="reasoning-reveal">
                    <div class="reasoning-paper">
                      <div class="message-text markdown reasoning-text" v-html="renderLine(line)"></div>
                    </div>
                  </div>
                </details>
              </div>
              <div v-else class="message-body">
                <div v-if="!(historyView==='rows' && ['user','assistant'].includes(line.kind)) && !isPlanToolLine(line) && (line.kind !== 'tool' || lineResources(line).length) && !shouldCollapseToolLine(line)" class="message-head">
                  <strong>{{ lineTitle(line) }}</strong>
                  <span v-if="line.toolName && toolResultStatus(line).key === 'failed'" class="tool-result-failure-mark" aria-label="执行失败">×</span>
                  <span v-if="!line.toolName && line.titleStatus">{{ line.titleStatus }}</span>
                  <span v-if="lineElapsedText(line)" class="elapsed-pill">{{ lineElapsedText(line) }}</span>
                </div>
                <div v-if="isImageCreateLine(line)" class="image2-result-shell">
                  <div class="message-text markdown image2-stage-wrap" v-html="renderImageCreateStage(line)"></div>
                  <template v-for="images in [lineImagePreviews(line)]" :key="`${line.id}-image2-images`">
                    <div v-if="images.length" class="message-image-attachments image2-output-images">
                      <figure v-for="(item, index) in images" :key="imagePreviewIdentity(item) || item.previewUrl || index" :class="['message-image-attachment', { 'image-unavailable': !item.available }]">
                        <button v-if="item.available && item.previewUrl" type="button" class="image-preview-trigger" :data-preview-src="appUrl(item.originalUrl || item.previewUrl)" :aria-label="`预览 ${imageCaption(item, index)}`">
                          <img :src="appUrl(item.previewUrl)" :alt="imageCaption(item, index)" loading="lazy" decoding="async" />
                        </button>
                        <div v-else class="image-unavailable-placeholder" role="status">图片不可用</div>
                        <figcaption>{{ imageCaption(item, index) }}</figcaption>
                        <div class="image-card-actions">
                          <a v-if="item.available && item.previewUrl" class="image-download" :data-tooltip="resourceActionTitle(imageCaption(item, index))" :aria-label="resourceActionTitle(imageCaption(item, index))" :href="appUrl(item.originalUrl || item.previewUrl)" :download="imageDownloadName(item, index)" data-resource-download="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path :d="isDesktop() ? 'M3 7V5h6l2 2h10v13H3V7Zm0 3h18' : 'M12 3v12m-4-4 4 4 4-4M5 16v5h14v-5'" /></svg>{{ isDesktop() ? '' : '下载' }}<span v-if="item.sizeBytes !== undefined" class="attachment-size">{{ formatBytes(item.sizeBytes) }}</span></a>
                          <button v-if="index === 0 && isImageCreateResultLine(line)" type="button" class="image2-detail-button" @click="openToolDetail(line)">详情</button>
                        </div>
                      </figure>
                    </div>
                    <button v-else-if="isImageCreateResultLine(line)" type="button" class="image2-detail-button" @click="openToolDetail(line)">详情</button>
                  </template>
                </div>
                <div v-else-if="shouldCollapseToolLine(line)" :class="['tool-result-summary', `status-${toolResultStatus(line).key}`]">
                  <div class="tool-result-title-row">
                    <svg :class="['tool-result-diamond', { spinning: line.live }]" viewBox="0 0 20 20" aria-hidden="true">
                      <path d="M10 2.75 17.25 10 10 17.25 2.75 10Z" />
                    </svg>
                    <strong class="tool-result-name">{{ lineTitle(line) }}</strong>
                    <span v-if="lineElapsedText(line)" class="elapsed-pill">{{ lineElapsedText(line) }}</span>
                    <span v-if="toolResultStatus(line).key === 'failed'" class="tool-result-failure-mark" aria-label="执行失败">×</span>

                  </div>
                  <div class="tool-result-detail-row">
                    <p v-if="line.toolDisplay?.purpose || line.toolDisplay?.subject" class="tool-result-primary">
                      {{ line.toolDisplay?.purpose || line.toolDisplay?.subject }}
                    </p>
                    <p v-if="line.toolError">{{ line.toolError }}</p>
                    <div v-if="isAgentToolLine(line) && toolStreamSteps(line).length" class="tool-group-shell">
                      <button type="button" class="tool-group-trigger" :aria-expanded="agentToolExpanded(line)" @click="toggleAgentTool(line, $event)">
                        <span class="tool-group-label">
                          <template v-for="(tool, toolIndex) in agentToolSummary(line)" :key="tool.name">
                            <span class="tool-group-label-name">{{ tool.label }}</span><span v-if="tool.count > 1" class="tool-group-label-count">×{{ tool.count }}</span><span v-if="toolIndex < agentToolSummary(line).length - 1" class="tool-group-label-separator">、</span>
                          </template>
                        </span>
                        <span class="tool-group-chevron" aria-hidden="true"></span>
                      </button>
                      <div v-if="agentToolExpanded(line)" class="tool-group-purposes">
                        <div v-for="(purpose, purposeIndex) in agentToolPurposes(line)" :key="purpose.key" class="tool-group-purpose" :style="{ '--purpose-index': purposeIndex }"><span>{{ purpose.purpose }}</span></div>
                      </div>
                    </div>
                    <p v-else-if="!isFileMutationLine(line) && toolStreamCurrentText(line)" class="tool-result-primary">{{ toolStreamCurrentText(line) }}<span v-if="toolStreamProgressText(line)"> {{ toolStreamProgressText(line) }}</span></p>
                    <div v-if="!isFileMutationLine(line) && !isAgentToolLine(line) && toolStreamSteps(line).length" class="tool-result-previews">
                      <section class="tool-result-preview kind-list"><pre tabindex="0">{{ toolStreamStepsText(line) }}</pre></section>
                    </div>
                    <div v-if="!isAgentToolLine(line) && toolStreamOutput(line) && (!isTerminalToolLine(line) || line.live === true)" class="tool-result-previews">
                      <section class="tool-result-preview kind-code"><pre tabindex="0">{{ toolStreamOutput(line) }}</pre></section>
                    </div>
                    <div v-if="!isAgentToolLine(line) && showToolResultPreviews(line)" class="tool-result-previews">
                      <section v-for="(preview, previewIndex) in visibleToolPreviews(line)" :key="`${preview.kind}-${previewIndex}`" :class="['tool-result-preview', `kind-${preview.kind}`]">

                        <pre tabindex="0">{{ preview.content }}</pre>
                      </section>
                    </div>
                  </div>
                </div>
                <template v-else>
                  <template v-if="embeddedLineResources(line).length">
                    <div class="plugin-resource-stack">
                      <iframe
                        v-for="resource in embeddedLineResources(line)"
                        :key="resource.url"
                        class="plugin-resource-frame"
                        :src="pluginResourceUrl(resource)"
                        :title="resource.label || '插件资源'"
                        :style="{ height: `${pluginResourceHeight(resource)}px` }"
                        loading="lazy"
                        allow="fullscreen"
                        allowfullscreen
                      ></iframe>
                    </div>
                    <div v-if="linkedLineResources(line).length" class="message-text markdown" v-html="renderLineResources(line)"></div>
                  </template>
                  <div v-else-if="line.kind === 'assistant' && line.live" class="message-text markdown streaming-markdown">
                    <StreamingMarkdown :text="line.text || ''" :exposed-resources="exposedResourcesBeforeLine(line)" />
                  </div>
                  <div v-else-if="!removeOmittedImageDetails(line)" class="message-text markdown" v-html="renderLine(line)"></div>
                  <div v-if="lineFileAttachments(line).length" class="message-file-attachments">
                    <span v-for="file in lineFileAttachments(line)" :key="file.url" class="message-file-attachment">{{ file.name }}</span>
                  </div>
                  <template v-for="images in [lineImagePreviews(line)]" :key="`${line.id}-images`">
                    <div v-if="images.length" class="message-image-attachments chat-image-thumbnails">
                      <figure v-for="(item, index) in images" :key="imagePreviewIdentity(item) || item.previewUrl || index" :class="['message-image-attachment', { 'image-unavailable': !item.available }]">
                        <button v-if="item.available && item.previewUrl" type="button" class="image-preview-trigger" :data-preview-src="appUrl(item.originalUrl || item.previewUrl)" aria-label="放大预览图片">
                          <img :src="appUrl(item.previewUrl)" alt="图片" loading="lazy" decoding="async" />
                        </button>
                        <div v-else class="image-unavailable-placeholder" role="status">图片不可用</div>
                      </figure>
                    </div>
                  </template>
                </template>
              </div>
              </article>
              </template>
              </div>
            </template>
            </div>
            <!-- The live preview sits after the rows, not inside one: a new step never moves it between rows,
                 and its height never feeds back into virtual row measurement. -->
            <Transition name="main-observation" appear><div v-if="historyView==='rows' && showMainObservation" class="observation-presence main-observation-presence"><div class="observation-presence-content">
              <ObservationFeed :entries="observationFeed" :current-id="activityObserved?.id" :render-text="renderLine" :owner-session-id="viewTerminalOwnerId" :paused="activityPaused" :revision-of="line => terminalOutputRevisions.get(line?.observation?.session_id || line?.activity?.input?.session_id)||0" :images-of="observationImages" />
            </div></div></Transition>
            <Teleport v-if="historyView==='rows' && activityPinnedAnchor" :to="activityPinnedAnchor">
              <ToolObservation @height="measureObservationRow(activityPinnedAnchor)" :render-text="renderLine" v-if="pinnedActivityLine" variant="pinned" :line="pinnedActivityLine" :terminal-revision="terminalOutputRevisions.get(pinnedActivityLine?.observation?.session_id || pinnedActivityLine?.activity?.input?.session_id)||0" :owner-session-id="viewTerminalOwnerId" :images="observationImages(activityPinnedLine)" :paused="activityPaused" :comm-render="renderAgentCommMarkdown" :comm-open="observeAgent" @details="openToolDetail" />
            </Teleport>
            <ToolObservation v-if="compactionObservation" class="compaction-observation" variant="main" :line="compactionObservation" :owner-session-id="state.session?.sessionId" :paused="activityPaused" />
            <!-- One persistent status row: the run state on the left changes while streaming, the agent switch on the right stays mounted. -->
            <div v-if="showTranscriptLoading || showFinishedClock || showAgentSwitch" class="message-loading" role="status" :aria-live="showTranscriptLoading ? 'polite' : undefined">
              <div class="message-loading-body">
                <ElapsedClock v-if="!showTranscriptLoading && showFinishedClock" :elapsed-ms="transcriptElapsedMs" :completed="state.coreQueryTiming?.outcome === 'completed'" />
                <template v-if="showTranscriptLoading">
                <ElapsedClock :elapsed-ms="transcriptElapsedMs" :show-zero="true" />
                <span v-if="transcriptElapsedMs !== undefined" class="execution-signal-divider" aria-hidden="true"></span>
                <button v-if="retrySeconds !== undefined" class="execution-retry" type="button" :disabled="composerActionPending || adminViewing || !!state.observing" :aria-label="`取消自动重试（${retrySeconds} 秒）`" :data-tooltip="`${retrySeconds} 秒后自动重试，点击取消`" @click="toggleRunPause()">
                  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m6 4 10 6-10 6Z" /></svg>
                  <span class="execution-retry-count" aria-hidden="true">{{ retrySeconds }}</span>
                </button>
                <button v-else-if="state.runControl.canResume || state.runControl.state === 'resuming'" class="execution-resume" type="button" :disabled="composerActionPending || adminViewing || state.runControl.state === 'resuming'" :aria-busy="composerActionPending || state.runControl.state === 'resuming'" aria-label="继续执行" data-tooltip="继续执行" @click="state.runControl.canResume && toggleRunPause()">
                  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m6 4 10 6-10 6Z" /></svg>
                </button>
                <ExecutionSignal v-else :mode="transcriptSignal.mode" :tools="transcriptSignal.tools" :wait-started-at="state.status?.responseWaitStartedAt" :session-key="agentViewKey" :paused="!state.connected || transcriptSignal.mode === 'paused'" :label="transcriptLoadingLabel" />
                </template>
                <span v-if="showAgentSwitch && (showTranscriptLoading || showFinishedClock)" class="execution-signal-divider" aria-hidden="true"></span>
                <button v-if="showAgentSwitch" ref="agentSwitchButton" type="button" :class="['agent-switch-button', { observing: !!state.observing, open: agentView.menuOpen }]" aria-haspopup="menu" :aria-expanded="agentView.menuOpen" :aria-label="agentSwitchLabel" :data-tooltip="agentSwitchLabel" @click.stop="toggleAgentMenu"><AgentTreeIcon :active="state.observing ? 'sub' : 'main'" /></button>
              </div>
              <!-- 彩色旋转方块暂时停用，保留模板和样式以便恢复。
              <span class="message-loading-emblem" aria-hidden="true">
                <i></i><i></i><i></i>
              </span>
              -->
            </div>
          </div>

          <div v-if="(state.queuedInput !== undefined || state.queuedAttachments.length) && !adminViewing" class="queued-message" role="group" aria-label="排队消息" :aria-busy="composerActionPending">
            <span class="queued-message-marker" data-tooltip="等待发送" aria-label="等待发送"><ChromeIcon name="queue" /></span>
            <div class="queued-message-preview" role="status">
              <div v-if="queuedDisplayText" class="queued-message-text">{{ queuedDisplayText }}</div>
              <div v-if="queuedImages.length" class="message-image-attachments chat-image-thumbnails queued-images">
                <figure v-for="item in queuedImages" :key="item.imageId" class="message-image-attachment">
                  <button type="button" class="image-preview-trigger" :data-preview-src="runtimeUrl(item.previewUrl)" aria-label="放大预览图片"><img :src="runtimeUrl(item.previewUrl)" alt="图片" /></button>
                </figure>
              </div>
              <div v-if="queuedFiles.length" class="message-file-attachments"><span v-for="(file, index) in queuedFiles" :key="index" class="message-file-attachment">{{ file.name }}</span></div>
            </div>
            <div class="queued-message-actions">
              <button type="button" :disabled="composerActionPending" data-tooltip="立即发送" aria-label="立即发送" @click="sendQueuedNow"><ChromeIcon name="sendNow" /></button>
              <button type="button" :disabled="composerActionPending" data-tooltip="取消排队" aria-label="取消排队" @click="retractQueuedInput"><ChromeIcon name="close" /></button>
            </div>
          </div>

          <form
            ref="composerForm"
            v-show="controls.composer"
            v-if="!adminViewing"
            :class="['composer', { 'drop-active': state.composerDropActive, 'composer-observing': !!state.observing }]"
            :aria-readonly="state.observing ? 'true' : undefined"
            @submit.prevent="!state.observing && submit()"
            @dragover="!state.observing && handleComposerDragOver($event)"
            @dragleave="handleComposerDragLeave"
            @drop="state.observing ? $event.preventDefault() : handleComposerDrop($event)"
          >
            <div v-if="state.appPrompt?.hasActivePrompt && !state.observing" class="composer-app-prompt">
              <span class="composer-app-prompt-label" data-tooltip="当前提示词" aria-label="当前提示词"><ChromeIcon name="prompts" /></span>
              <strong>{{ activeAppPromptTitle }}</strong>
              <button type="button" class="mini-button danger chrome-icon-button" data-tooltip="清空当前提示词" aria-label="清空当前提示词" @click="clearAppPrompt"><ChromeIcon name="close" /></button>
            </div>
            <div v-if="fileAttachments().length && !state.observing" class="attachments file-attachments">
              <figure v-for="(item, index) in fileAttachments()" :key="item.label" class="file-attachment">
                <figcaption>
                  <strong :data-tooltip="item.localReference ? item.absolutePath : undefined">{{ fileAttachmentLabel(item, index) }}</strong>
                  <span>{{ fileAttachmentMeta(item) }}</span>
                </figcaption>
                <button type="button" aria-label="移除附件" data-tooltip="移除附件" @click="removeAttachment(item.label)"><ChromeIcon name="close" /></button>
              </figure>
            </div>
            <div v-if="imageAttachments().length && !state.observing" class="attachments image-attachments">
              <figure v-for="(item, index) in imageAttachments()" :key="item.label" class="image-attachment">
                <img :src="appUrl(item.previewUrl)" :alt="item.name || `图片 ${index + 1}`" />
                <figcaption>图片 {{ index + 1 }}</figcaption>
                <button type="button" aria-label="移除图片" data-tooltip="移除图片" @click="removeAttachment(item.label)"><ChromeIcon name="close" /></button>
              </figure>
            </div>
            <input ref="fileInput" type="file" multiple hidden @change="handleFileInputChange" />
            <textarea v-show="!state.observing" ref="composer" v-model="input" placeholder="有什么想做的？" aria-label="消息" @keydown="handleKeydown" @paste="handlePaste" @input="autosize" @compositionend="handleComposerCompositionEnd"></textarea>
            <div class="composer-footer">
              <div id="composer-session-metrics" class="composer-metrics" aria-label="运行状态指标">
                <div class="composer-usage" role="group" aria-label="模型与用量">
                <button type="button" class="metric-chip model-chip context-window-trigger model-trigger" :data-tooltip="modelName" :aria-label="state.observing ? `子代理模型 ${modelName}` : '选择模型'" :tabindex="state.observing ? -1 : undefined" @click="!state.observing && openModelModal()"><strong>{{ modelName }}</strong></button>
                <button type="button" class="metric-chip numeric context-window-trigger" data-tooltip="上下文窗口" :tabindex="state.observing ? -1 : undefined" @click="!state.observing && openContextWindowModal()"><em>上下文</em><strong>{{ composerContextValue }}</strong></button>
                <span class="metric-chip numeric" data-tooltip="输入 Token"><em>输入</em><strong>{{ composerInputTokens }}</strong></span>
                <span class="metric-chip numeric" data-tooltip="输出 Token"><em>输出</em><strong>{{ composerOutputTokens }}</strong></span>
                </div>
              </div>
              <div v-show="!state.observing" class="composer-actions">
                <button type="button" class="workspace-scope-trigger" data-tooltip="工作区范围" aria-label="工作区范围" @click="openWorkspaceScope"><ChromeIcon name="folder" /></button>
                <button
                  type="button"
                  :class="['fast-mode-button', { active: selectedFastMode, syncing: state.fastModeMutating }]"
                  :aria-pressed="selectedFastMode"
                  aria-label="快速模式"
                  :data-tooltip="selectedFastMode ? '关闭当前会话的快速模式' : '为当前会话启动快速模式'"
                  @click="toggleFastMode"
                >
                  <ChromeIcon name="fast" />
                </button>
                <span class="compress-wrap">
                  <button type="button" class="compact-button" :class="{ 'is-compacting': state.status?.phase === 'compacting' || (state.compactSaving && !state.busy), 'is-pending': state.pendingSessionSettings.compact || (state.compactSaving && state.busy) }" :data-tooltip="compactButtonLabel" :aria-label="compactButtonLabel" :disabled="state.compactSaving || state.pendingSessionSettings.compact === true || state.status?.phase === 'compacting'" @click="compressSession"><LoadingRing v-if="state.pendingSessionSettings.compact || state.compactSaving" /><ChromeIcon v-else name="compact" /></button>
                </span>

                <button
                  type="button"
                  class="ghost upload-button"
                  :style="{ '--upload-progress': state.uploadProgress + '%' }"
                  :disabled="state.uploadingFiles"
                  :aria-busy="state.uploadingFiles"
                  :aria-label="state.uploadingFiles ? `上传中 ${state.uploadProgress}%` : '上传附件'"
                  :data-tooltip="state.uploadingFiles ? `上传中 ${state.uploadProgress}%` : '上传附件'"
                  @click="triggerFilePicker"
                >
                  <svg class="composer-button-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m7 10 5-5a3 3 0 0 1 4 4l-7 7a4.25 4.25 0 0 1-6-6l7-7M6 11l6-6" /></svg>
                </button>
                <button
                  v-if="composerRunning && (composerHasDraft || state.queuedInput) && state.runControl.canPause"
                  type="button" class="ghost composer-pause-toggle"
                  :disabled="composerActionPending" @click="toggleRunPause" data-tooltip="立即暂停当前执行" aria-label="暂停"
                ><svg class="composer-button-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4v12M14 4v12" stroke-width="3" /></svg></button>
                <button
                  type="button"
                  :class="['primary', 'composer-action', { stop: composerRunning }]"
                  :disabled="composerAction.disabled"
                  :aria-busy="composerAction.action === 'waiting'"
                  :aria-label="composerActionLabel"
                  :data-tooltip="composerActionLabel"
                  @click="handleComposerAction"
                >
                  <LoadingRing v-if="composerAction.action === 'waiting'" class="composer-button-icon" data-action="waiting" />
                  <svg v-else-if="composerAction.action === 'send'" class="composer-button-icon" data-action="send" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 16V4m-5 5 5-5 5 5" /></svg>
                  <svg v-else-if="composerAction.action === 'interrupt-send'" class="composer-button-icon" data-action="interrupt-send" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 5v10M11 16V4m-4 4 4-4 4 4" /></svg>
                  <svg v-else-if="composerAction.action === 'send-now'" class="composer-button-icon" data-action="send-now" viewBox="0 0 20 20" aria-hidden="true"><path d="m4 5 7 5-7 5Zm10 0v10" /></svg>
                  <svg v-else-if="composerAction.action === 'continue'" class="composer-button-icon" data-action="continue" viewBox="0 0 20 20" aria-hidden="true"><path d="m6 4 10 6-10 6Z" /></svg>
                  <svg v-else class="composer-button-icon" data-action="pause" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4v12M14 4v12" stroke-width="3" /></svg>
                </button>
              </div>
            </div>
          </form>
          <Teleport to="body">
            <div v-if="agentView.menuOpen" class="agent-switch-backdrop" @pointerdown="closeAgentMenu"></div>
            <Transition name="agent-switch-menu">
              <div v-if="agentView.menuOpen" ref="agentSwitchMenu" class="session-context-menu agent-switch-menu" role="menu" aria-label="切换观察代理" :style="{ left: `${agentView.menuX}px`, bottom: `${agentView.menuY}px` }">
                <button type="button" role="menuitemradio" :aria-checked="!state.observing" :class="{ current: !state.observing }" @click="observeAgent('')"><AgentTreeIcon active="main" /><span class="agent-switch-name">主代理</span></button>
                <button v-for="task in agentMenuItems" :key="task.taskId" type="button" role="menuitemradio" :aria-checked="state.observing?.taskId === task.taskId" :class="{ current: state.observing?.taskId === task.taskId }" @click="observeAgent(task.taskId)"><TaskStatusIcon :status="task.status" /><span class="agent-switch-name">{{ agentDisplayName(task) }}</span></button>
              </div>
            </Transition>
          </Teleport>
        </div>

        <RightPanel :mobile-card="mobileCard" :show-tasks="controls.tasks" :show-memory="controls.memory" :show-speed="controls.speed" :tasks-title="rightPanelTitle('tasks')" :memory-title="rightPanelTitle('memory')" :speed-title="rightPanelTitle('speed')" :tasks="rightPanelTasks" :quota="rightPanelQuota" :memory="state.memory" :speed="state.modelSpeed" :speed-live="state.modelSpeedLive" @close-card="closeMobileCard" @open-task="openRightPanelTask" @rotate-quota="rotateCpaQuota" />
      </section>

      <section v-else-if="state.activePanel === 'sessions'" class="content-grid single">
        <div class="panel-page sessions-page">
          <div class="page-head sessions-page-head">
            <div>
              <h2>会话管理</h2>

            </div>
            <button v-if="!adminViewing" class="primary page-icon-button" data-tooltip="新建会话" aria-label="新建会话" @click="newSession"><ChromeIcon name="plus" /></button>
          </div>
          <div class="session-toolbar">
            <label class="session-search" aria-label="搜索会话">
              <input v-model="sessionSearch" type="search" placeholder="搜索标题或 ID" autocomplete="off" />
            </label>
            <span class="session-count">{{ sessionSearch.trim() ? `${sessionTotal} / ${sessionTotalCount}` : `${sessionTotalCount} 个会话` }}</span>
          </div>
          <div v-if="state.sessionsLoading" class="empty-state" role="status" aria-label="正在加载会话"><LoadingRing /></div>
          <div v-else-if="!state.sessions.length" class="empty-state">{{ sessionSearch.trim() ? '没有匹配的会话' : '暂无会话' }}</div>
          <div v-else class="session-list">
            <article v-for="session in state.sessions" :key="`${session.ownerUsername || ''}:${session.sessionId}`" :class="['session-card', { current: isCurrentSession(session.sessionId), running: isRunningSession(session.sessionId) }]">
              <div class="session-card-main">
                <div class="session-card-title" @contextmenu.prevent.stop="openSessionContext($event, session)" @keydown.shift.f10.prevent.stop="openSessionContext($event, session)" tabindex="0">
                  <strong>{{ displaySessionTitle(session) }}</strong>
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
                <button class="page-icon-button" :disabled="state.sessionResumeLoading || state.sessionsLoading" :data-tooltip="state.pendingResumeSessionId === session.sessionId && state.sessionResumeLoading ? '打开中' : '打开'" aria-label="打开会话" :aria-busy="state.pendingResumeSessionId === session.sessionId && state.sessionResumeLoading" @click="resumeSession(session)"><LoadingRing v-if="state.pendingResumeSessionId === session.sessionId && state.sessionResumeLoading" /><ChromeIcon v-else name="apply" /></button>
                <button v-if="!adminViewing" class="danger page-icon-button" data-tooltip="删除会话" aria-label="删除会话" :disabled="state.sessionResumeLoading || state.sessionsLoading" @click="deleteSession(session.sessionId)"><ChromeIcon name="trash" /></button>
              </div>
            </article>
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
      </section>

      <section v-else-if="adminViewing && state.activePanel === 'users'" class="content-grid single">
        <div class="panel-page sessions-page admin-users-page">
          <div class="page-head sessions-page-head">
            <div><h2>用户管理</h2></div>
          </div>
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
      </section>

      <section v-else-if="!authState.isolation && state.activePanel === 'prompts'" class="content-grid single">
        <div class="panel-page prompt-page">
          <div class="page-head">
            <h2>提示词</h2>
            <div class="page-head-actions">
              <button class="ghost page-icon-button" data-tooltip="回到对话" aria-label="回到对话" @click="state.activePanel = 'chat'"><ChromeIcon name="back" /></button>
              <button class="primary page-icon-button" data-tooltip="新建提示词" aria-label="新建提示词" @click="newPromptItem"><ChromeIcon name="plus" /></button>
            </div>
          </div>
          <div class="prompt-workbench">
            <aside class="prompt-library-panel">
              <div class="prompt-library-head">
                <strong>{{ state.promptLibrary.length }} 个提示词</strong>
              </div>
              <div class="prompt-library-list">
                <div v-if="state.promptLibraryLoading" class="prompt-list-empty" role="status" aria-label="正在加载"><LoadingRing /></div>
                <div v-else-if="!state.promptLibrary.length" class="prompt-list-empty">暂无提示词</div>
                <button
                  v-else
                  v-for="item in state.promptLibrary"
                  :key="item.id"
                  :class="['prompt-library-item', {
                    active: selectedPrompt?.id === item.id,
                    applied: activeAppPrompt?.id === item.id,
                    dragging: sortingPromptId === item.id,
                    'drop-before': promptSortTargetId === item.id && promptSortPosition === 'before',
                    'drop-after': promptSortTargetId === item.id && promptSortPosition === 'after',
                  }]"
                  type="button"
                  draggable="true"
                  @click="selectPromptItem(item)"
                  @dblclick="applyPromptItem(item)"
                  @dragstart="handlePromptSortDragStart($event, item)"
                  @dragover="handlePromptSortDragOver($event, item)"
                  @drop="handlePromptSortDrop($event, item)"
                  @dragend="resetPromptSortState"
                >
                  <strong>{{ item.title }}</strong>
                  <span v-if="item.usage">用法：{{ item.usage }}</span>
                </button>
              </div>
            </aside>

            <section class="prompt-editor-panel">
              <div class="prompt-editor-toolbar">
                <strong class="prompt-editor-current">{{ promptDraft.title || '新提示词' }}</strong>
                <div class="prompt-editor-toolbar-actions">
                  <button class="mini-button page-icon-button" type="button" data-tooltip="应用提示词" aria-label="应用提示词" :disabled="!selectedPrompt" @click="selectedPrompt && applyPromptItem(selectedPrompt)"><ChromeIcon name="apply" /></button>
                  <button class="mini-button page-icon-button" type="button" data-tooltip="保存提示词" aria-label="保存提示词" @click="savePromptItem"><ChromeIcon name="save" /></button>
                  <button class="mini-button danger page-icon-button" type="button" data-tooltip="删除提示词" aria-label="删除提示词" :disabled="!promptDraft.id" @click="deletePromptItem"><ChromeIcon name="trash" /></button>
                </div>
              </div>

              <div class="prompt-editor-grid">
                <label class="prompt-editor-field">
                  <span>名称</span>
                  <input v-model="promptDraft.title" type="text" placeholder="名称" />
                </label>
                <label class="prompt-editor-field prompt-editor-field-full">
                  <span>提示词内容</span>
                  <textarea v-model="promptDraft.content" rows="14" placeholder="输入提示词内容"></textarea>
                </label>
                <label class="prompt-editor-field prompt-editor-field-full">
                  <span>用法（选填）</span>
                  <textarea v-model="promptDraft.usage" rows="4" placeholder="输入适用场景"></textarea>
                </label>
              </div>
            </section>
          </div>
        </div>
      </section>

      <section v-else-if="state.activePanel === 'settings'" class="content-grid single">
        <div class="panel-page settings-page">
          <AppearanceSettings v-if="state.settingsPage === 'appearance'" ref="appearanceEditor" :controller="appearance" :confirm="requestConfirmation" @back="state.settingsPage = ''" />
          <template v-else-if="canConfigureModel && state.settingsPage === 'prompt'">
            <div class="page-head settings-page-head">
              <div class="settings-subpage-title">
                <button type="button" class="settings-icon-button" data-tooltip="返回全局配置" aria-label="返回全局配置" @click="navigateSettings('')"><ChromeIcon name="back" /></button>
                <h2>提示词</h2>
              </div>
            </div>
            <PromptConfigEditor :endpoint="appUrl('/api/prompt-config')" @saved="onPromptConfigSaved" />
          </template>
          <template v-else-if="state.settingsPage === 'feedback'">
            <div class="page-head settings-page-head">
              <div class="settings-subpage-title">
                <button type="button" class="settings-icon-button" data-tooltip="返回全局配置" aria-label="返回全局配置" @click="navigateSettings('')"><ChromeIcon name="back" /></button>
                <h2>框架改进建议</h2>
              </div>
            </div>
            <FrameworkFeedbackList :endpoint="runtimeUrl('/api/framework-feedback')" :confirm-delete="requestConfirmation" />
          </template>
          <template v-else-if="['model', 'cpa', 'tools', 'plugins'].includes(state.settingsPage)">
            <div class="page-head settings-page-head">
              <div class="settings-subpage-title">
                <button type="button" class="settings-icon-button" data-tooltip="返回全局配置" aria-label="返回全局配置" @click="navigateSettings('')"><ChromeIcon name="back" /></button>
                <h2 tabindex="-1">{{ settingsTitles[state.settingsPage] }}</h2>
              </div>
            </div>

            <div class="settings-form">
            <ModelSettings v-if="state.settingsPage === 'model'" :endpoint="runtimeUrl('/api/model-settings')" @applied="fetchState()" @metadata-saved="fetchState()" />

            <form v-if="state.settingsPage === 'cpa'" class="settings-card settings-cpa-card" aria-label="CPA 配置" @submit.prevent="saveCpaConfig">
              <header class="settings-card-head"><strong>CPA</strong><SettingsSaveButton label="保存 CPA 配置" :busy="state.cpaSaving" :disabled="!state.cpaConfig.loaded" /></header>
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

            <form v-if="state.settingsPage === 'tools'" class="settings-card settings-tools-card" aria-label="全局工具" @submit.prevent="saveGlobalTools">
              <header class="settings-card-head">
                <strong>工具</strong>
                <SettingsSaveButton label="保存全局工具" :busy="state.globalTools.loading" :disabled="state.busy" />
              </header>
              <div class="plugin-settings-list">
                <label v-for="tool in state.globalTools.items" :key="tool.name" class="plugin-settings-row">
                  <span><strong><code>{{ tool.name }}</code></strong><small>{{ tool.source === 'plugin' ? `${tool.pluginName || tool.pluginId}` : tool.source === 'external' ? '外部工具' : '内置工具' }}</small></span>
                  <span class="plugin-toggle">
                    <input v-model="tool.configuredEnabled" :disabled="state.busy || state.globalTools.loading" type="checkbox" :aria-label="tool.name" />
                    <span aria-hidden="true"></span>
                  </span>
                </label>
              </div>
            </form>

            <form v-if="state.settingsPage === 'plugins'" class="settings-card settings-plugins-card" aria-label="全局插件" @submit.prevent="saveGlobalPlugins">
              <header class="settings-card-head">
                <strong>插件</strong>
                <!-- <button v-if="state.globalPlugins.installationSupported" type="button" class="mini-button" :disabled="state.globalPlugins.locked || state.globalPlugins.loading" @click="installPlugin">安装可信插件</button> -->
                <SettingsSaveButton label="保存全局插件" :busy="state.globalPlugins.loading" :disabled="state.globalPlugins.locked" />
              </header>
              <div class="plugin-settings-list">
                <div v-for="plugin in state.globalPlugins.items" :key="plugin.id" class="plugin-settings-row">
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
            <nav class="settings-form" aria-label="配置分类">
              <button v-for="(title, page) in settingsTitles" :key="page" type="button" class="settings-prompt-entry" :data-settings-page="page" @click="navigateSettings(page)">
                <strong>{{ title }}</strong><span aria-hidden="true">›</span>
              </button>
            </nav>
          </template>
        </div>
      </section>

      <section v-else class="content-grid single">
        <div class="panel-page">
          <h2>运行时能力</h2>
          <div class="capability-grid">
            <div v-for="item in ['流式模型循环', '工具执行', '上下文指标', '会话恢复', '后台代理', '登录配置', '图片附件', 'Markdown 输出']" :key="item" class="capability-card">{{ item }}</div>
          </div>
        </div>
      </section>
    </main>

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
    <div v-if="state.workspaceScope.open && !state.cwdPicker.open" class="cwd-picker-backdrop" @click.self="closeWorkspaceScope">
      <section class="workspace-scope-modal" role="dialog" aria-modal="true" aria-label="工作区范围" tabindex="-1" @keydown="trapSettingsFocus">
        <header class="cwd-picker-head">
          <strong>工作区范围</strong>
          <div class="workspace-scope-actions">
            <button type="button" class="workspace-scope-add" data-tooltip="添加路径" aria-label="添加路径" :disabled="state.busy || state.workspaceScope.mutating || state.workspaceScope.loading" @click="openCwdPicker"><ChromeIcon name="plus" /></button>
            <button type="button" data-tooltip="关闭" aria-label="关闭" @click="closeWorkspaceScope"><ChromeIcon name="close" /></button>
          </div>
        </header>
        <div class="workspace-scope-list" :aria-busy="state.workspaceScope.loading">
          <div v-for="path in state.workspaceScope.paths" :key="path" class="workspace-scope-path">
            <ChromeIcon name="folder" />
            <span>{{ path }}</span>
            <button type="button" :data-tooltip="'移除 ' + path" :aria-label="'移除 ' + path" :disabled="state.busy || state.workspaceScope.mutating" @click="removeWorkspacePath(path)"><ChromeIcon name="trash" /></button>
          </div>
          <span v-if="!state.workspaceScope.paths.length" class="workspace-scope-empty">{{ state.workspaceScope.loading ? '读取中' : '暂无路径' }}</span>
        </div>
        <p v-if="state.workspaceScope.error" class="cwd-picker-error" role="alert">{{ state.workspaceScope.error }}</p>
      </section>
    </div>
  </Teleport>

  <Teleport to="body">
    <div v-if="state.cwdPicker.open" class="cwd-picker-backdrop" @click.self="closeCwdPicker">
      <section class="cwd-picker-modal" role="dialog" aria-modal="true" aria-label="选择工作目录" @keydown="trapSettingsFocus">
        <header class="cwd-picker-head">
          <strong>添加路径</strong>
          <button type="button" aria-label="返回" data-tooltip="返回" @click="closeCwdPicker"><ChromeIcon name="back" /></button>
        </header>
        <form class="cwd-picker-path" @submit.prevent="browseCwd()">
          <input v-model="state.cwdPicker.input" autocomplete="off" spellcheck="false" aria-label="工作目录路径" />
          <button type="submit" :disabled="state.cwdPicker.loading" data-tooltip="前往" aria-label="前往"><ChromeIcon name="apply" /></button>
          <button type="button" :disabled="state.cwdPicker.mutating" data-tooltip="新建目录" aria-label="新建目录" @click="createCwdDirectory"><ChromeIcon name="folderPlus" /></button>
        </form>
        <div class="cwd-picker-shortcuts">
          <button v-if="state.cwdPicker.parent" type="button" data-tooltip="上级目录" aria-label="上级目录" @click="browseCwd(state.cwdPicker.parent)"><ChromeIcon name="back" /></button>
          <span>{{ state.cwdPicker.selectedPath || state.cwdPicker.cwd }}</span>
        </div>
        <div class="cwd-picker-browser">
          <nav class="cwd-picker-locations" aria-label="常用位置">
            <button
              v-for="location in state.cwdPicker.locations"
              :key="`${location.id}-${location.path}`"
              type="button"
              :class="{ active: state.cwdPicker.cwd === location.path }"
              :data-tooltip="location.path"
              @click="browseCwd(location.path)"
            >
              <ChromeIcon :name="location.kind === 'drive' || location.kind === 'volume' ? 'drive' : location.kind === 'home' ? 'home' : 'folder'" />
              <strong>{{ location.label }}</strong>
            </button>
          </nav>
          <div class="cwd-picker-tree">
            <div v-if="state.cwdPicker.loading" class="cwd-picker-empty">读取中</div>
            <div v-else-if="state.cwdPicker.error" class="cwd-picker-error">{{ state.cwdPicker.error }}</div>
            <CwdTreeNode
              v-else
              :nodes="state.cwdPicker.treeRoots"
              :children="state.cwdPicker.treeChildren"
              :expanded="state.cwdPicker.treeExpanded"
              :selected-path="state.cwdPicker.selectedPath"
              :allow-delete="false"
              @toggle="toggleCwdTree"
              @select="selectCwdTreeNode"
              @delete="deleteCwdDirectory"
            />
          </div>
        </div>
        <footer class="cwd-picker-actions">
          <button type="button" data-tooltip="取消" aria-label="取消" @click="closeCwdPicker"><ChromeIcon name="close" /></button>
          <button type="button" class="primary" :disabled="state.cwdPicker.mutating || state.cwdPicker.loading" data-tooltip="选择" aria-label="选择" @click="selectCwd"><ChromeIcon name="check" /></button>
        </footer>
      </section>
    </div>
  </Teleport>

  <Teleport to="body">
    <div v-if="state.projectContextOpen" class="runtime-context-modal-backdrop" @click.self="closeProjectContext">
      <section class="runtime-context-modal" @keydown="toolDetailKeydown" role="dialog" aria-modal="true" aria-label="项目上下文">
        <header class="runtime-context-modal-head">
          <div>
            <span v-if="state.projectContextDocument" class="runtime-context-kicker">{{ state.projectContextDocument.path }}</span>
            <strong>{{ state.projectContextDocument?.name || '项目上下文' }}</strong>
          </div>
          <button type="button" :aria-label="state.projectContextDocument ? '返回' : '关闭'" @click="closeProjectContext"><ChromeIcon name="close" /></button>
        </header>
        <div class="runtime-context-modal-content">
          <div v-if="!state.projectContextDocument" class="runtime-context-index">
            <button v-for="document in runtimeProjectDocuments" :key="document.path" type="button" class="runtime-context-index-item" @click="openProjectContextDocument(document)">
              <span><strong>{{ document.name }}</strong><small>{{ compactNumber(document.chars || 0) }} 字符</small></span>
              <b>›</b>
            </button>
          </div>
          <pre v-else class="project-context-document">{{ state.projectContextDocument.content }}</pre>
        </div>
      </section>
    </div>
  </Teleport>

  <Teleport to="body">
    <div v-if="state.confirmDialog.open" class="confirm-dialog-backdrop" @click.self="resolveConfirmation(false)">
      <section class="confirm-dialog" role="alertdialog" aria-modal="true" :aria-label="state.confirmDialog.title">
        <div :class="['confirm-dialog-icon', `tone-${state.confirmDialog.tone}`]" aria-hidden="true">!</div>
        <div class="confirm-dialog-content">
          <h3>{{ state.confirmDialog.title }}</h3>
          <p>{{ state.confirmDialog.message }}</p>
        </div>
        <div class="confirm-dialog-actions">
          <button type="button" class="ghost" @click="resolveConfirmation(false)">{{ state.confirmDialog.cancelLabel }}</button>
          <button type="button" :class="['primary', { danger: state.confirmDialog.tone === 'danger' }]" @click="resolveConfirmation(true)">{{ state.confirmDialog.confirmLabel }}</button>
        </div>
      </section>
    </div>
  </Teleport>

  <Teleport to="body">
    <div v-if="state.modelModalOpen" class="context-window-backdrop" @click.self="closeModelModal">
      <section class="context-window-modal session-model-modal" role="dialog" aria-modal="true" aria-label="选择模型" @keydown="trapSettingsFocus">
        <form @submit.prevent="saveSessionModel">
          <header class="session-model-header"><h2>模型</h2><button type="button" class="ghost" aria-label="关闭模型选择" data-tooltip="关闭" @click="closeModelModal"><ChromeIcon name="close" /></button></header>
          <input id="session-model-search" v-model="state.modelSearch" type="search" placeholder="搜索模型" aria-label="搜索模型" autocomplete="off" />
          <div class="session-model-list" role="radiogroup" aria-label="模型">
            <label v-for="model in filteredModelOptions" :key="model" class="session-model-option" :class="{ selected: state.modelDraft === model }">
              <input v-model="state.modelDraft" type="radio" name="session-model" :value="model" :disabled="state.modelSaving" />
              <span>{{ model }}</span>
            </label>
          </div>
          <ReasoningSlider v-model="state.reasoningDraft" :options="modelReasoningOptions" :disabled="state.modelSaving" :empty-label="state.catalog.modelReasoningEnabled?.[state.modelDraft] === false ? '不支持推理' : '未配置档位'" />
          <p v-if="state.modelError" class="context-window-error" role="alert">{{ state.modelError }}</p>
          <div class="context-window-actions">
            <button type="button" class="ghost" data-tooltip="取消" aria-label="取消" @click="closeModelModal"><ChromeIcon name="close" /></button>
            <button type="submit" class="primary" :disabled="state.modelSaving || !state.modelDraft" :aria-busy="state.modelSaving" :aria-label="state.modelSaving ? '保存中' : '确认'" :data-tooltip="state.modelSaving ? '保存中' : '确认'"><LoadingRing v-if="state.modelSaving" /><ChromeIcon v-else name="check" /></button>
          </div>
        </form>
      </section>
    </div>
  </Teleport>

  <Teleport to="body">
    <div v-if="state.contextWindowModalOpen" class="context-window-backdrop" @click.self="closeContextWindowModal">
      <section class="context-window-modal" role="dialog" aria-modal="true" aria-label="上下文窗口" @keydown="trapSettingsFocus">
        <form @submit.prevent="saveContextWindow">
          <label for="context-window-input">上下文窗口</label>
          <div class="context-window-input-wrap">
            <input
              id="context-window-input"
              v-model="state.contextWindowDraft"
              type="text"
              inputmode="numeric"
              autocomplete="off"
              autofocus
              aria-describedby="context-window-unit"
              @input="normalizeContextWindowDraft"
            />
            <span id="context-window-unit">k</span>
          </div>
          <p v-if="state.contextWindowError" class="context-window-error" role="alert">{{ state.contextWindowError }}</p>
          <div class="context-window-actions">
            <button type="button" class="ghost" data-tooltip="取消" aria-label="取消" @click="closeContextWindowModal"><ChromeIcon name="close" /></button>
            <button type="submit" class="primary" :disabled="state.contextWindowSaving" :aria-busy="state.contextWindowSaving" :aria-label="state.contextWindowSaving ? '保存中' : '确认'" :data-tooltip="state.contextWindowSaving ? '保存中' : '确认'"><LoadingRing v-if="state.contextWindowSaving" /><ChromeIcon v-else name="check" /></button>
          </div>
        </form>
      </section>
    </div>
  </Teleport>

  <Teleport to="body">
    <div v-if="state.imagePreview" class="image-preview-backdrop" @click.self="closeImagePreview">
      <section class="image-preview-modal" role="dialog" aria-modal="true" :aria-label="state.imagePreview.caption || '图片预览'">
        <button type="button" class="image-preview-close" aria-label="关闭图片预览" @click="closeImagePreview">×</button>
        <div class="image-preview-canvas">
          <img :src="state.imagePreview.src" :alt="state.imagePreview.caption || '图片预览'" />
        </div>
        <footer v-if="state.imagePreview.caption" class="image-preview-caption">{{ state.imagePreview.caption }}</footer>
      </section>
    </div>
  </Teleport>

  <Teleport to="body">
    <div v-if="compactionDetailLine" class="runtime-context-detail-backdrop" @click.self="closeCompactionDetail">
      <section class="runtime-context-detail-modal compaction-detail-modal" @keydown="toolDetailKeydown" role="dialog" aria-modal="true" aria-label="压缩上下文详情">
        <header class="runtime-context-modal-head">
          <div>
            <strong><ChromeIcon name="compact" />压缩上下文</strong>
          </div>
          <button type="button" aria-label="关闭" @click="closeCompactionDetail"><ChromeIcon name="close" /></button>
        </header>
        <div class="runtime-context-detail-content compaction-detail-content">
          <CompactionModelView
            :compaction="compactionDetailLine.compaction"
            :fetch-page="fetchCompactionDetailPage"
            :image-url="scopedImageUrl"
            :format-time="formatSessionTime"
            :compact-number="compactNumber"
            :mode-text="compactionModeText(compactionDetailLine)"
            @preview="openImagePreview"
          />
        </div>
      </section>
    </div>
  </Teleport>

  <Teleport to="body">
    <div v-if="state.runtimeContextModal" class="runtime-context-modal-backdrop" @click.self="closeRuntimeContextModal">
      <section class="runtime-context-modal" @keydown="toolDetailKeydown" role="dialog" aria-modal="true" aria-label="运行上下文">
        <header class="runtime-context-modal-head">
          <div>
            <strong>{{ state.runtimeContextModal === 'prompt' ? '系统提示词' : state.runtimeContextModal === 'tools' ? '可用工具' : '会话插件' }}</strong>
          </div>
          <button type="button" aria-label="关闭" @click="closeRuntimeContextModal"><ChromeIcon name="close" /></button>
        </header>

        <div class="runtime-context-modal-content">
          <PromptConfigEditor
            v-if="!authState.isolation && state.runtimeContextModal === 'prompt'"
            :endpoint="runtimeUrl('/api/session-prompt')"
            session
            :runtime-prompt="state.runtimeContext?.prompt"
            @saved="onPromptConfigSaved"
          />

          <div v-else-if="state.runtimeContextModal === 'tools'" class="runtime-plugin-list">
            <div v-if="state.sessionTools.loading" class="runtime-context-empty">同步中</div>
            <template v-else>
              <div class="runtime-tool-status"><span>可用 {{ effectiveSessionToolCount }} / {{ state.sessionTools.items.length }}</span></div>
              <div v-for="tool in state.sessionTools.items" :key="tool.name" class="runtime-plugin-row">
                <button type="button" class="runtime-tool-detail-button" :disabled="!runtimeTools.some((item) => item.name === tool.name)" @click="openRuntimeToolDetail(runtimeTools.find((item) => item.name === tool.name))">
                  <code>{{ tool.name }}</code><small>{{ tool.available === false ? `${tool.pluginName || tool.pluginId}（未启用）` : tool.source === 'plugin' ? `${tool.pluginName || tool.pluginId}` : tool.source === 'external' ? '外部工具' : '内置工具' }}</small>
                </button>
                <NeoSelect
                  class="runtime-plugin-control"
                  :model-value="tool.mode"
                  :options="SESSION_PLUGIN_MODE_OPTIONS"
                  :disabled="state.busy || state.sessionTools.busy || tool.available === false"
                  :aria-label="`${tool.name}状态`"
                  :data-mode="tool.mode"
                  @update:model-value="updateSessionTool(tool, $event)"
                />
              </div>
            </template>
          </div>

          <div v-else class="runtime-plugin-list">
            <div v-if="state.sessionPlugins.loading" class="runtime-context-empty">同步中</div>
            <template v-else>
              <div v-for="plugin in state.sessionPlugins.items" :key="plugin.id" class="runtime-plugin-row">
                <span><strong>{{ plugin.name }}</strong><small>{{ plugin.tools.length }} 个工具</small></span>
                <NeoSelect
                  class="runtime-plugin-control"
                  :model-value="plugin.mode"
                  :options="SESSION_PLUGIN_MODE_OPTIONS"
                  :disabled="state.sessionPlugins.busy || !plugin.globallyEnabled"
                  :aria-label="`${plugin.name}状态`"
                  :data-mode="plugin.mode"
                  @update:model-value="updateSessionPlugin(plugin, $event)"
                />
              </div>
            </template>
          </div>

        </div>
      </section>
    </div>
  </Teleport>

  <Teleport to="body">
    <div v-if="state.runtimeContextDetail" class="runtime-context-detail-backdrop" @click.self="closeRuntimeContextDetail">
      <section class="runtime-context-detail-modal" @keydown="toolDetailKeydown" role="dialog" aria-modal="true" :aria-label="state.runtimeContextDetail.title">
        <header class="runtime-context-modal-head">
          <div>
            <span v-if="state.runtimeContextDetail.meta" class="runtime-context-kicker">{{ state.runtimeContextDetail.meta }}</span>
            <strong>{{ state.runtimeContextDetail.title }}</strong>
          </div>
          <button type="button" aria-label="返回" @click="closeRuntimeContextDetail"><ChromeIcon name="close" /></button>
        </header>
        <div class="runtime-context-detail-content">
          <template v-if="state.runtimeContextDetail.kind === 'tool'">
            <p v-if="state.runtimeContextDetail.description">{{ state.runtimeContextDetail.description }}</p>
            <pre>{{ state.runtimeContextDetail.schema }}</pre>
          </template>
          <pre v-else>{{ state.runtimeContextDetail.content }}</pre>
        </div>
      </section>
    </div>
  </Teleport>

  <Teleport to="body">
    <div v-if="state.backgroundTaskDetail" class="tool-result-modal-backdrop" @click.self="closeBackgroundTaskDetail">
      <section class="tool-result-modal background-task-modal" @keydown="toolDetailKeydown" role="dialog" aria-modal="true" aria-label="后台任务">
        <header class="tool-result-modal-head">
          <div class="tool-result-modal-title">
            <ChromeIcon name="tasks" /><strong>后台任务</strong>
            <span class="background-task-modal-count">{{ allBackgroundTasks.length }}</span>
          </div>
          <button type="button" class="tool-result-modal-close" aria-label="关闭" data-tooltip="关闭" @click="closeBackgroundTaskDetail"><ChromeIcon name="close" /></button>
        </header>
        <div :class="['tool-result-modal-content', 'background-task-page', { single: allBackgroundTasks.length <= 1 }]">
          <nav v-if="allBackgroundTasks.length > 1" class="background-task-index" aria-label="后台任务列表">
            <button
              v-for="task in allBackgroundTasks"
              :key="backgroundTaskKey(task)"
              type="button"
              :class="['background-task-index-item', { active: backgroundTaskKey(task) === backgroundTaskKey(state.backgroundTaskDetail) }]"
              :aria-current="backgroundTaskKey(task) === backgroundTaskKey(state.backgroundTaskDetail) ? 'true' : undefined"
              :data-tooltip="backgroundTaskTitle(task)"
              @click="openBackgroundTaskDetail(task)"
            >
              <TaskStatusIcon :status="task.status" />
              <span class="background-task-index-copy">
                <strong>{{ backgroundTaskDisplayTitle(task) }}</strong>
              </span>
            </button>
          </nav>
          <article class="background-task-detail">
            <header class="background-task-detail-head">
              <div class="background-task-detail-title">
                <TaskStatusIcon :status="state.backgroundTaskDetail.status" />
                <strong :data-tooltip="backgroundTaskTitle(state.backgroundTaskDetail)">{{ backgroundTaskTitle(state.backgroundTaskDetail) }}</strong>
              </div>

            </header>
            <dl class="background-task-meta" :class="{ empty: !backgroundTaskElapsed(state.backgroundTaskDetail) }">
              <div v-if="backgroundTaskElapsed(state.backgroundTaskDetail)"><dt data-tooltip="耗时" aria-label="耗时"><ChromeIcon name="clock" /></dt><dd>{{ backgroundTaskElapsed(state.backgroundTaskDetail) }}</dd></div>

            </dl>
            <div class="background-task-detail-body">
              <section v-if="backgroundTaskPrompt(state.backgroundTaskDetail)" class="background-task-command-section">
                <header class="chrome-label"><ChromeIcon name="terminal" /><span>命令</span></header>
                <pre class="background-task-command" tabindex="0" aria-label="运行命令">{{ backgroundTaskPrompt(state.backgroundTaskDetail) }}</pre>
              </section>
              <TerminalOutputReader v-if="state.backgroundTaskDetail.kind === 'terminal'" :owner-session-id="state.backgroundTaskDetail.ownerSessionId || state.session?.sessionId" :run-id="state.backgroundTaskDetail.sessionId" />
            </div>
          </article>
        </div>
      </section>
    </div>

    <div v-if="toolDetailLine" class="tool-result-modal-backdrop" @click.self="closeToolDetail">
      <section class="tool-result-modal" @keydown="toolDetailKeydown" role="dialog" aria-modal="true" :aria-label="`${lineTitle(toolDetailLine)}详情`">
        <header class="tool-result-modal-head">
          <div>
            <div class="tool-result-modal-title">
              <strong>{{ lineTitle(toolDetailLine) }}</strong>
              <span :class="['tool-result-modal-status', `status-${toolResultStatus(toolDetailLine).key}`]">{{ toolResultStatus(toolDetailLine).label }}</span>
            </div>
            <p v-if="toolResultSummary(toolDetailLine)">{{ toolResultSummary(toolDetailLine) }}</p>
          </div>
          <button type="button" class="tool-result-modal-close" aria-label="关闭工具结果" @click="closeToolDetail">×</button>
        </header>
        <div class="tool-result-modal-content">
          <div v-if="isImageCreateResultLine(toolDetailLine)" class="message-text markdown tool-detail-markdown" v-html="renderToolDetail(toolDetailLine)"></div>

        </div>
        <footer class="tool-result-modal-footer">
          <button type="button" class="primary" @click="closeToolDetail">关闭</button>
        </footer>
      </section>
    </div>
  </Teleport>
  <TextContextMenu @notify="notify" />
  <SessionContextMenu v-if="sessionContextTarget" :target="sessionContextTarget" :disabled-reason="sessionContextReason" @close="sessionContextTarget = null" @delete="deleteSession" />
</template>

<style>
.tool-pinned-observation-anchor{display:flow-root}.observation-presence{display:grid;grid-template-rows:1fr;opacity:1}.observation-presence-content{min-height:0;overflow:hidden}.main-observation-enter-active,.main-observation-leave-active{transition:opacity 240ms ease,grid-template-rows 240ms ease}.main-observation-enter-from,.main-observation-leave-to{opacity:0;grid-template-rows:0fr}@media(prefers-reduced-motion:reduce){.main-observation-enter-active,.main-observation-leave-active{transition:none}}
.tool-history-entry{padding:0;min-width:0}
</style>
