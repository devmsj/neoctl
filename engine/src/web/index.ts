#!/usr/bin/env node
import { resolveModelReasoningUpdate, requiresAnthropicThinking } from "../model/reasoning-switch.js";
import { trackSettingsGateway } from "../model/settings-sync.js";
import { observeModelSettings } from "../model/settings-sync.js";
import { modelProtocols } from "../model/context-window.js";
import { isReasoningEffort } from "../model/model-gateway.js";
import { ModelSettingsStore, routeModel, type SettingsState } from "../model/settings-store.js";
import { registerCompositionTools, createCompositionGateway, sessionModelIdentity, sessionModelRouteError } from "../model/composition-runtime.js";
import { handleModelSettingsRequest } from "./model-settings-api.js";
import { compareListedSessions, filterSessions, paginateSessions, parseSessionBefore, sessionPageOptions, type SessionPageOptions } from "../session/session-pagination.js";
import { isSessionFlag, type SessionFlag } from "../session/session-flags.js";
import {applyToolInputChanges, type ToolInputChange} from "../model/tool-input-stream.js";
import { toolActivity, type ToolActivity } from "./tool-activity.js";
import { toolObservationResult } from "./tool-observation-result.js";
import type { TimingRecord } from "../core/query-timing.js";
import { DemoMode, DEMO_MARKER, DEMO_PROMPT, type DemoWait } from "./demo-mode.js";
import { DemoTools } from "./demo-tools.js";
import { createTextMessage } from "../types/messages.js";
import { imageResultMetadata, type ImageResultMetadata } from "./image-result-metadata.js";
import { subagentHeader, subagentStatusFacts } from "./status-semantics.js";
import { agentCommForNotification, agentCommForToolResult, agentCommForToolUse, agentPeerIndex, mergeAgentComm, resolveAgentComm, type AgentPeerIndex, type UiAgentComm } from "./agent-comm.js";
import { handlePromptConfigRequest } from "./prompt-config-protocol.js";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import { messageFileAttachments, type DisplayFileAttachment } from "./file-attachments.js";
import path from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dockerEnabled, executionCwd } from "../execution/docker.js";
import { executionFs } from "../execution/filesystem.js";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { readSessionPrompt, updateSessionPrompt, SessionPromptError } from "./session-prompt-protocol.js";
import { QueryEngine, type QueryEngineOptions } from "../core/query-engine.js";
import { InMemoryAppPromptStore, type AppPromptInput, type AppPromptStore } from "../app/app-prompt.js";
import { InMemoryAppState } from "../app/app-state.js";
import { loadDefaultDotEnvFiles } from "../model/env.js";
import { readModelProviderConfig, type ModelProviderName } from "../model/config.js";
import { findModelMetadata, loadModelCatalog, reasoningEffortsForModel, resolveContextWindowTokens } from "../model/context-window.js";
import { CommunicationLogger, LoggingModelGateway } from "../model/communication-logger.js";
import { createModelGatewayFromConfig, createModelGatewayFromProcessEnv } from "../model/provider-factory.js";
import type { ModelUsage, ReasoningConfig, ReasoningEffort } from "../model/model-gateway.js";
import { ToolRegistry, isToolEnabledByDefault } from "../tools/registry.js";
import type { Tool, ToolUseContext } from "../tools/tool.js";
import { builtinToolPresentation, toolGroup, toolPresentationForSource, type ToolPresentation } from "../tools/tool-catalog.js";
import { editTool, writeTool } from "../tools/builtins/edit-tool.js";
import { createExecTool, createWriteStdinTool } from "../tools/builtins/exec-tool.js";
import { ExecProcessManager, type ExecProcessOutputDelta } from "../tools/builtins/exec-process-manager.js";
import { listDirectoryTool, readFileTool } from "../tools/builtins/filesystem-tools.js";
import { grepTool } from "../tools/builtins/grep-tool.js";
import { searchTool } from "../tools/builtins/search-tool.js";
import { planTool } from "../tools/builtins/plan-tool.js";
import { createOpenAIImageGenerationTool } from "../tools/builtins/image-generation-tool.js";
import { createLoadImageTool } from "../tools/builtins/image-loader-tool.js";
import { createAgentTool, resumeAgentTask, type AgentToolRuntime } from "../agents/agent-tool.js";
import { globalAgentActivityStore } from "../agents/agent-activity.js";
import { SessionTranscriptView, sessionRoots, SessionStore, type SessionSummary } from "../session/session-store.js";
import { buildContextMetricsAsync, pendingContextMetrics } from "../core/context-metrics.js";
import { prewarmTokenWorkers } from "../core/token-count-pool.js";
import { createSubagentTools, type SubagentResumeHandler } from "../tasks/subagent-tools.js";
import { TaskStore } from "../tasks/task-store.js";
import type { TaskNotificationSource } from "../core/query.js";
import { USER_INTERJECT_ABORT_REASON } from "../core/abort-reason.js";
import { RouterWakeDelivery } from "./wake-delivery.js";
import { DutyStore } from "../agents/duty-store.js";
import { BUTLER_ONLY } from "../tools/builtins/butler-tools.js";
import { closeWakeHost, wakeHost, BUSY_REASON, type SystemWake, type WakeRecipient } from "../agents/wake-scheduler.js";
import { ParentWakeController } from "../agents/parent-wake.js";
import { isModelReasoningArgument, parseReplCommand, pendingModelText, helpText, replCommandDefinitions, type ModelReasoningArgument } from "../repl/commands.js";
import { writeSessionMarkdownExport } from "../session/session-export.js";
import type { CompactionReason, CompactionReport, CompactionResult } from "../context/compaction.js";
import { DefaultContextManager } from "../context/context-manager.js";
import type { PromptSection } from "../context/prompts.js";
import type { NeoPluginResource } from "../plugins/plugin-system.js";
import type { AgentEvent, ContextMetrics } from "../types/events.js";
import { createImageId, userDisplayText, type Message, type MessageBlock, type ToolUseRequest } from "../types/messages.js";
import { readToolCallDetail, toolErrorText, allowToolDetailRequest, sanitizeAgentToolPayload, redactToolDetail } from "./tool-call-detail.js";
import { buildCompactionDetail, compactionDetailMessages, readCompactCheckpointAt, type CompactionDetailPayload } from "./compaction-detail.js";
import { terminalResultText } from "./terminal-presentation.js";
import { toolDetailFieldsFromDetail } from "./tool-detail-fields.js";
import { globalModelSpeedStore, type ModelSpeedLive, type ModelSpeedSample } from "../core/model-speed.js";
import { WEB_HTML } from "./html.js";
import { openDirectory } from "../open-directory.js";
import { validateImageInput } from "../core/image-input.js";
import { imageContextWarning } from "../core/image-context-limit.js";
export { validateImageBytes } from "../core/image-input.js";
import { describeStoredImageSync, resolveImageBlockDataAsync, resolveImageBlockDataResultSync, resolveImageBlockDataSync } from "../core/image-storage.js";
import { isWebPlanPayload, serializeWebPlanPayload, webPlanBodyTitle } from "./plan-payload.js";
import { createWebRuntimeContextPayload, type WebRuntimeContextPayload } from "./runtime-context-protocol.js";

const require = createRequire(import.meta.url);
const corePackage = require("../../package.json") as { version?: string };
const CORE_VERSION = String(corePackage.version || "unknown");
const markedPackageDir = path.dirname(require.resolve("marked/package.json"));
const highlightPackageDir = path.dirname(require.resolve("@highlightjs/cdn-assets/package.json"));
const markedAssetPath = path.join(markedPackageDir, "lib", "marked.esm.js");
const highlightAssetPath = path.join(highlightPackageDir, "highlight.min.js");
const highlightThemeAssetPath = path.join(highlightPackageDir, "styles", "atom-one-dark.min.css");

export interface WebRuntime {
  engine: QueryEngine;
  appPromptStore: AppPromptStore;
  communicationLogger: CommunicationLogger;
  modelGateway: LoggingModelGateway;
  agentRuntime: AgentToolRuntime;
  usage: SessionUsageTracker;
  taskStore: TaskStore;
  execProcessManager: ExecProcessManager;
  tools: ToolRegistry;
  initialMetrics: ContextMetrics;
  /** Set while initialMetrics is a pending estimate: the counted metrics, pushed to the view when ready. */
  initialMetricsReady?: Promise<ContextMetrics | undefined>;
  defaultReasoning?: ReasoningConfig | null;
  envPath: string;
  envNotice?: string;
  pluginSupport?: WebRuntimePluginSupport;
  toolSupport?: WebRuntimeToolSupport;
}

export interface WebRuntimePluginDefinition extends Pick<NeoPluginResource, "id" | "name" | "version" | "tools"> {
  globallyEnabled: boolean;
  promptSections?: readonly PromptSection[];
  presentToolResult?: NeoPluginResource["presentToolResult"];
}

export interface WebPluginSnapshot {
  plugins: readonly WebRuntimePluginDefinition[];
  release: () => void;
}

interface WebRuntimePluginSupport {
  resolveCatalog?: () => readonly WebRuntimePluginDefinition[];
  acquire?: (overrides: Readonly<Record<string, boolean>>) => WebPluginSnapshot;
  pendingOverrides?: Record<string, boolean>;
  catalog: WebRuntimePluginDefinition[];
  overrides: Record<string, boolean>;
  basePromptSections: PromptSection[];
  basePluginIds: string[];
  persist?: (sessionId: string, overrides: Record<string, boolean>) => Promise<void>;
  resolve?: (sessionId: string) => Promise<Record<string, boolean>> | Record<string, boolean>;
}

interface WebRuntimeToolCatalogItem {
  name: string;
  source: "builtin" | "external" | "plugin";
  presentation: ToolPresentation;
  pluginId?: string;
  pluginName?: string;
}

interface WebRuntimeToolSupport {
  catalog: WebRuntimeToolCatalogItem[];
  globalOverrides: Record<string, boolean>;
  sessionOverrides: Record<string, boolean>;
  persistGlobal?: (overrides: Record<string, boolean>) => Promise<void>;
  resolveGlobal?: () => Record<string, boolean>;
  persistSession?: (sessionId: string, overrides: Record<string, boolean>) => Promise<void>;
  resolveSession?: (sessionId: string) => Promise<Record<string, boolean>> | Record<string, boolean>;
}

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  requests: number;
  computedTotalTokens: boolean;
}

export class SessionUsageTracker {
  private totals: UsageTotals = emptyUsageTotals();
  private lastUsage?: ModelUsage;

  add(usage: ModelUsage): void {
    if (usage === this.lastUsage) return;
    this.lastUsage = usage;
    const inputTokens = usageTokenValue(usage.inputTokens);
    const outputTokens = usageTokenValue(usage.outputTokens);
    const reportedTotalTokens = usageTokenValue(usage.totalTokens);
    const computedTotalTokens = reportedTotalTokens ?? sumUsageTokens(inputTokens, outputTokens);
    const reasoningTokens = usageTokenValue(usage.reasoningTokens);
    const cachedTokens = usageTokenValue(usage.cachedTokens);
    if (inputTokens === undefined && outputTokens === undefined && computedTotalTokens === undefined && reasoningTokens === undefined && cachedTokens === undefined) return;
    this.totals = {
      inputTokens: this.totals.inputTokens + (inputTokens ?? 0),
      outputTokens: this.totals.outputTokens + (outputTokens ?? 0),
      totalTokens: this.totals.totalTokens + (computedTotalTokens ?? 0),
      reasoningTokens: this.totals.reasoningTokens + (reasoningTokens ?? 0),
      cachedTokens: this.totals.cachedTokens + (cachedTokens ?? 0),
      requests: this.totals.requests + 1,
      computedTotalTokens: this.totals.computedTotalTokens || (reportedTotalTokens === undefined && computedTotalTokens !== undefined),
    };
  }

  reset(): void {
    this.totals = emptyUsageTotals();
    this.lastUsage = undefined;
  }

  snapshot(): UsageTotals {
    return { ...this.totals };
  }
}

function emptyUsageTotals(): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, totalTokens: 0, reasoningTokens: 0, cachedTokens: 0, requests: 0, computedTotalTokens: false };
}

function usageTokenValue(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function sumUsageTokens(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined && right === undefined) return undefined;
  return (left ?? 0) + (right ?? 0);
}

interface UiLineImage {
  sizeBytes?: number;
  src?: string;
  originalSrc?: string;
  imageId?: string;
  label?: string;
  mimeType: string;
  available: boolean;
  error?: string;
  blockIndex: number;
}

interface UiCompactionReport extends CompactionReport {
  createdAt?: string;
  current?: boolean;
  /** Byte offset of the compact record; the model-visible window is fetched lazily via /api/compaction-detail. */
  transcriptOffset?: number;
}

interface UiResource {
  kind: string;
  url: string;
  reference?: string;
  label?: string;
  downloadName?: string;
  sizeBytes?: number;
  expiresAt?: number;
  mimeType?: string;
  height?: number;
}

interface UiToolResultPresentation {
  title?: string;
  bodyTitle?: string;
  text?: string;
  presentationLevel?: UiLine["presentationLevel"];
  resources?: UiResource[];
}

type UiToolResultPresenter = (toolName: string, output: unknown, ok: boolean) => unknown;

interface UiToolFact {
  label: string;
  value: string;
  code?: boolean;
  tone?: "neutral" | "success" | "warning" | "danger";
}

interface UiToolPreview {
  label?: string;
  kind: "text" | "code" | "diff" | "list";
  content: string;
}

interface UiToolDisplay {
  subject?: string;
  purpose?: string;
  facts: UiToolFact[];
  previews: UiToolPreview[];
}

interface UiToolStreamStep {
  key: string;
  message: string;
  toolName?: string;
  toolLabel?: string;
  status: "running" | "completed" | "failed" | "unknown";
  phase?: string;
  sequence?: number;
}

interface UiToolStreamChunk {
  sequence: number;
  stream: "stdout" | "stderr" | "output";
  text: string;
}

interface UiToolStream {
  message?: string;
  phase?: string;
  channel?: string;
  sequence?: number;
  current?: number;
  total?: number;
  unit?: string;
  stdout?: string;
  stderr?: string;
  output?: string;
  chunks?: UiToolStreamChunk[];
  steps?: UiToolStreamStep[];
  expanded?: boolean;
}

interface UiLine {
  files?: DisplayFileAttachment[];
  connectPreviousTool?: boolean;
  id: number;
  historyOffset?: number;
  kind: "system" | "user" | "assistant" | "thinking" | "tool" | "error" | "meta";
  text: string;
  messageId?: string;
  toolName?: string;
  toolPresentation?: ToolPresentation;
  parentToolName?: string;
  toolUseId?: string;
  timing?: TimingRecord;
  parentToolUseId?: string;
  title?: string;
  bodyTitle?: string;
  titleStatus?: "success" | "failure";
  toolDisplay?: UiToolDisplay;
  toolError?: string;
  toolStream?: UiToolStream;
  activity?: ToolActivity;
  observationOnly?: boolean;
  observation?: Record<string, unknown>;
  format?: "markdown" | "ansi" | "plain" | "diff";
  previewStyle?: "summary";
  summaryMaxLines?: number;
  presentationLevel?: "primary" | "process";
  /** Main agent/subagent communication shown as such (never collapsed into tool groups). */
  agentComm?: UiAgentComm;
  resources?: UiResource[];
  live?: boolean;
  collapsible?: boolean;
  image?: UiLineImage;
  imageResult?: ImageResultMetadata;
  compaction?: UiCompactionReport;
}

type WebActionFailure = { ok: false; error: string; errorCode: string };
type WebActionResult<T extends object = object> = ({ ok: true } & T) | WebActionFailure;

/** `customTitle` is null once the session shows its automatic title again. */
export interface WebSessionRenameResult {
  sessionId: string;
  customTitle: string | null;
}

/** Explicit ids, or every listed session last updated before `before` (optionally narrowed by the list search `q`). */
export interface WebSessionBatchDeleteRequest {
  mode?: "normal" | "butler";
  sessionIds?: unknown;
  before?: unknown;
  q?: unknown;
  /** Sessions the client shows (focused and split panels); never deleted. */
  protectSessionIds?: unknown;
  /** Count only: nothing is deleted and no per-session results are returned. */
  dryRun?: unknown;
}
export type WebSessionBatchDeleteStatus = "deleted" | "skipped-running" | "skipped-open" | "failed";
export interface WebSessionBatchDeleteSummary {
  dryRun: boolean;
  /** Sessions selected by the request (unique ids, or list matches). */
  matched: number;
  /** Matches that are neither running nor open: deleted unless they fail. */
  deletable: number;
  deleted: number;
  skippedRunning: number;
  skippedOpen: number;
  failed: number;
  results?: { sessionId: string; status: WebSessionBatchDeleteStatus; errorCode?: string; error?: string }[];
}
/** Explicit selections come from list pages; a time range has no cap. */
export const MAX_BATCH_DELETE_IDS = 1000;

// UI actions report structured results to the client. They must not append UiLine
// entries: the transcript is reserved for conversation, tool, and user-command events.
function actionFailure(errorCode: string, error: string): WebActionFailure {
  return { ok: false, errorCode, error };
}

interface UiStatus {
  compactionText?: string;
  // Transient observation only: never part of messages or model requests.
  modelOutput?: { kind: "text" } | { kind: "thinking" } | { kind: "tool_call"; callId: string; name?: string };
  // UI-only waiting age, retained in snapshots but never sent to the model.
  responseWaitStartedAt?: number;
  queryTiming?: TimingRecord;
  toolTimings?: TimingRecord[];
  phase: string;
  detail?: string;
  currentTool?: {
    id: string;
    name: string;
    input: unknown;
    startedAt: number;
  };
  metrics?: ContextMetrics;
  usage?: ModelUsage;
  streamedOutputTokens: number;
  activityTick: number;
  inputTokenUpdatedAt?: number;
  outputTokenUpdatedAt?: number;
  retryCooldownUntil?: number;
}

export interface WebServerOptions {
  host: string;
  port: number;
}

export interface RunWebServerOptions {
  createRuntime?: WebRuntimeRouterOptions["createRuntime"];
  createRepl?: WebRuntimeRouterOptions["createRepl"];
}

export interface CreateWebRuntimeOptions {
  mode?: "butler";
  /** Optional storage root for this runtime's session transcripts. */
  sessionRootDir?: string;
  /** Override the initial session id for this runtime. */
  sessionId?: string;
  /** Override whether the initial session should resume transcript history. */
  resume?: boolean;
  /** Override the QueryEngine agent id. Defaults to main. */
  agentId?: string;
  /** Workspace root used by context, tools, and session storage. */
  cwd?: string;
  /** Persisted CWD transition chain shown to the model on the next request only. */
  workspacePaths?: readonly string[];
  cwdTransitionPaths?: readonly string[];
  onCwdTransitionConsumed?: () => void | Promise<void>;
  /** Primary directory (project) requested for a new session; consumed by the embedding app's createRuntime. */
  project?: string;
  /** Whether a primary directory is a scratch directory (a dynamic system context fact for the model). */
  isScratchDirectory?: (cwd: string) => boolean;
  /** A session opened before its first write was just written for the first time. */
  onSessionMaterialized?: QueryEngineOptions["onSessionMaterialized"];
  /** Additional tools to register in the web runtime. */
  externalTools?: readonly Tool[];
  /** Stable or dynamic prompt sections supplied by the embedding application. */
  externalPromptSections?: readonly PromptSection[];
  /** Enabled embedding plugin ids exposed in runtime metadata. */
  plugins?: readonly string[];
  /** Switchable plugins supplied by the embedding application. */
  externalPlugins?: readonly WebRuntimePluginDefinition[];
  resolveExternalPlugins?: WebRuntimePluginSupport["resolveCatalog"];
  acquirePluginSnapshot?: WebRuntimePluginSupport["acquire"];
  reservePluginToolNames?: (names: readonly string[]) => void;
  /** Per-session plugin overrides. Missing ids inherit the global setting. */
  sessionPluginOverrides?: Readonly<Record<string, boolean>>;
  persistSessionPluginOverrides?: WebRuntimePluginSupport["persist"];
  resolveSessionPluginOverrides?: WebRuntimePluginSupport["resolve"];
  /** Global tool overrides. Missing names use registry defaults (delegation tools are opt-in). */
  globalToolOverrides?: Readonly<Record<string, boolean>>;
  /** Per-session tool overrides. Missing names inherit their global default. */
  sessionToolOverrides?: Readonly<Record<string, boolean>>;
  persistGlobalToolOverrides?: WebRuntimeToolSupport["persistGlobal"];
  resolveGlobalToolOverrides?: WebRuntimeToolSupport["resolveGlobal"];
  persistSessionToolOverrides?: WebRuntimeToolSupport["persistSession"];
  resolveSessionToolOverrides?: WebRuntimeToolSupport["resolveSession"];
}

export interface WebRuntimeScope {
  /** Browser-tab or client-instance identifier. Omit for the legacy singleton runtime. */
  tabId?: string;
  /** Optional session id used when a scoped runtime is created after page refresh/process restart. */
  sessionId?: string;
}

export interface WebRuntimeRouterOptions {
  idleMs?: number;
  /** Most cached session hubs before idle ones are evicted, least recently used first (NEO_RUNTIME_MAX_SESSIONS, 64). */
  maxSessions?: number;
  createRuntime?: (options?: CreateWebRuntimeOptions) => Promise<WebRuntime>;
  createRepl?: (runtime: WebRuntime) => WebRepl;
}

const DEFAULT_WEB_RUNTIME_KEY = "__default__";

type LoginProviderName = ModelProviderName;

interface LoginFieldDefinition {
  key: string;
  label: string;
  envKey: string;
  scope: "provider" | "shared";
  required?: boolean;
  secret?: boolean;
  placeholder?: string;
  options?: readonly string[];
}

interface LoginFormPayload {
  envPath: string;
  providers: LoginProviderName[];
  provider: LoginProviderName;
  fields: LoginFieldDefinition[];
  values: Record<string, string>;
}

interface WebImageAttachmentPayload {
  kind: "image";
  imageId: string;
  label: string;
  mimeType: string;
  data: string;
}

interface WebFileAttachmentPayload {
  kind: "file";
  name: string;
  mimeType: string;
  size: number;
  absolutePath: string;
}

type WebAttachmentPayload = WebImageAttachmentPayload | WebFileAttachmentPayload;

interface WebSetAppPromptPayload {
  content?: string;
  id?: string;
  title?: string;
  usage?: string;
  source?: string;
  clear?: boolean;
}

type WebLineOperation =
  | { type: "line.append"; line: UiLine }
  | { type: "line.text.append"; id: number; text: string }
  | { type: "line.patch"; id: number; patch: Partial<UiLine> }
  | { type: "line.activity.input"; id: number; changes: ToolInputChange[]; truncated?: boolean };

interface WebDeltaPayload {
  protocolVersion: 2;
  sessionId?: string;
  operations: WebLineOperation[];
  status: UiStatus;
}

interface WebSubscriber {
  response: ServerResponse;
  blocked: boolean;
  needsSync: boolean;
  snapshotDeltaOffset?: number;
  needsRuntimeContext: boolean;
  needsButlerRefresh?: boolean;
  pendingClientReload?: WebClientReloadPayload;
  pendingFastModeFallback?: { revision: number; sessionId?: string };
  /** Read-only subagent view: lines/status/history come from this observer, everything else from the owner. */
  observer?: AgentObserver;
}

/** Renders one subagent exactly like the main agent: the same WebRepl line model, fed by child events. */
interface AgentObserver {
  taskId: string;
  agentId: string;
  repl: WebRepl;
}

interface WebBackgroundSessionRun {
  sessionId: string;
  title?: string;
  reason: string;
  startedAt: number;
  engine: QueryEngine;
  abortController: AbortController;
  promise: Promise<void>;
}

export async function runWebServer(argv = process.argv.slice(2), runtimeOptions: RunWebServerOptions = {}): Promise<void> {
  const options = parseWebArgs(argv);
  const router = await createWebRuntimeRouter(runtimeOptions);
  const server = http.createServer((req, res) => void handleWebRequest(req, res, router));
  await new Promise<void>((resolve) => server.listen(options.port, options.host, resolve));
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : options.port;
  console.log(`neo web listening on http://${options.host === "0.0.0.0" ? "localhost" : options.host}:${actualPort}`);
}

function parseWebArgs(argv: string[]): WebServerOptions {
  let host = process.env.NEO_WEB_HOST || "127.0.0.1";
  let port = Number(process.env.NEO_WEB_PORT || 3000);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--host" && argv[i + 1]) host = argv[++i];
    else if (arg.startsWith("--host=")) host = arg.slice("--host=".length);
    else if (arg === "--port" && argv[i + 1]) port = Number(argv[++i]);
    else if (arg.startsWith("--port=")) port = Number(arg.slice("--port=".length));
  }
  if (!Number.isFinite(port) || port <= 0) port = 3000;
  return { host, port: Math.round(port) };
}

export async function createWebRuntime(options: CreateWebRuntimeOptions = {}): Promise<WebRuntime> {
  // Boots in parallel with the session load below; a no-op once the resident worker runs.
  prewarmTokenWorkers();
  const envLoad = loadDefaultDotEnvFiles({ override: true });
  loadModelCatalog();
  const settingsStore = new ModelSettingsStore();
  const appliedSettings = settingsStore.read()?.applied;
  const settingsRevisions = new WeakMap<QueryEngine, string>();
  const appliedGateway = appliedSettings ? createCompositionGateway(appliedSettings.composition, appliedSettings.connections) : undefined;
  const modelConfig = appliedGateway ? appliedGateway.config : readModelProviderConfig(process.env);
  const communicationLogger = new CommunicationLogger();
  const modelGateway = trackSettingsGateway(new LoggingModelGateway(appliedGateway ? appliedGateway.gateway : createModelGatewayFromConfig(modelConfig), communicationLogger), appliedSettings?.revision, appliedGateway ? appliedGateway.heldConnections : []);
  const taskStore = new TaskStore();
  const pluginCatalog = normalizeWebRuntimePlugins(options.externalPlugins);
  const pluginOverrides = normalizePluginOverrides(options.sessionPluginOverrides, pluginCatalog);
  const activePlugins = activeWebRuntimePlugins(pluginCatalog, pluginOverrides);
  const tools = new ToolRegistry();
  const toolCatalog: WebRuntimeToolCatalogItem[] = [];
  const catalogedToolNames = new Set<string>();
  const catalogTool = (tool: Tool<any>, item: Omit<WebRuntimeToolCatalogItem, "name" | "presentation">) => {
    if (BUTLER_ONLY.some(name => name === tool.name || tool.aliases?.includes(name))) throw new Error(`Reserved butler tool name: ${tool.name}`);
    if (catalogedToolNames.has(tool.name)) return;
    catalogedToolNames.add(tool.name);
    toolCatalog.push({ name: tool.name, presentation: toolPresentationForSource(tool.name, item.source), ...item });
  };
  const registerTool = (tool: Tool<any>, item: Omit<WebRuntimeToolCatalogItem, "name" | "presentation">) => {
    tools.register(tool);
    catalogTool(tool, item);
  };
  const execProcessManager = new ExecProcessManager();
  registerTool(editTool, { source: "builtin" });
  registerTool(writeTool, { source: "builtin" });
  registerTool(createExecTool({ processManager: execProcessManager }), { source: "builtin" });
  registerTool(createWriteStdinTool(execProcessManager), { source: "builtin" });
  registerTool(listDirectoryTool, { source: "builtin" });
  registerTool(readFileTool, { source: "builtin" });
  registerTool(grepTool, { source: "builtin" });
  registerTool(searchTool, { source: "builtin" });
  registerTool(createLoadImageTool(), { source: "builtin" });
  if (modelConfig?.provider === "openai") registerTool(createOpenAIImageGenerationTool(), { source: "builtin" });
  if (appliedSettings) registerCompositionTools(tools, appliedSettings.composition, appliedSettings.connections);
  for (const name of ["web_search", "image_create"]) { const tool = tools.get(name); if (tool) catalogTool(tool, { source: "builtin" }); }
  registerTool(planTool, { source: "builtin" });
  for (const tool of options.externalTools ?? []) registerTool(tool, { source: "external" });
  for (const plugin of pluginCatalog) {
    for (const tool of plugin.tools) catalogTool(tool, { source: "plugin", pluginId: plugin.id, pluginName: plugin.name });
  }
  for (const plugin of activePlugins) for (const tool of plugin.tools) tools.register(tool);

  const agentRuntime: AgentToolRuntime = { modelGateway, tools, taskStore };
  registerTool(createAgentTool(agentRuntime), { source: "builtin" });

  let runtime: WebRuntime;
  const resumeHandler: SubagentResumeHandler = async (taskId, directive) => {
    const parentContext = createResumeParentContext(runtime.engine, tools, options.cwd);
    return resumeAgentTask(taskId, directive, agentRuntime, taskStore, parentContext);
  };
  for (const tool of createSubagentTools(taskStore, resumeHandler)) registerTool(tool, { source: "builtin" });

  const pluginToolNames = new Set(pluginCatalog.flatMap(plugin => plugin.tools.map(tool => tool.name)));
  options.reservePluginToolNames?.([...BUTLER_ONLY, ...tools.list(undefined, { includeDeferred: true }).filter(tool => !pluginToolNames.has(tool.name)).flatMap(tool => [tool.name, ...(tool.aliases ?? [])]).concat(toolCatalog.filter(tool => tool.source !== "plugin").map(tool => tool.name))]);
  agentRuntime.acquireTurnResources = (sessionId) => acquireWebPluginTurn(runtime, false, runtime.engine, sessionId);

  const globalToolOverrides = normalizeToolOverrides(options.globalToolOverrides, toolCatalog);
  const sessionToolOverrides = normalizeToolOverrides(options.sessionToolOverrides, toolCatalog);
  applyToolOverrides(tools, toolCatalog, globalToolOverrides, sessionToolOverrides);

  const appPromptStore = new InMemoryAppPromptStore();
  const engine = new QueryEngine({
    agentId: options.agentId ?? "main",
    cwd: options.cwd,
    model: modelConfig?.model,
    reasoning: modelConfig?.defaultReasoning,
    queryOrigin: "web",
    modelGateway,
    tools,
    contextManagerFactory: (cwd) => new DefaultContextManager({ cwd }),
    acquireTurnResources: (engine) => acquireWebPluginTurn(runtime, true, engine),
    canServeModel: (engine, model) => !sessionModelError(engine, model),
    // Identity of the gateway bound at construction; later bindings pass their own (setModelProvider).
    modelIdentity: (_engine, model) => sessionModelIdentity(model, appliedSettings, modelConfig),
    beforeQuery: (engine) => {
      const applied = settingsStore.read()?.applied;
      const captureTools = () => {
        const snapshot = tools.clone();
        compositionToolSnapshots.set(engine, snapshot);
        const session = engine.snapshot().session?.sessionId;
        if (session) sessionCompositionSnapshots.set(session, new WeakRef(engine));
      };
      if (!applied) { if (!compositionToolSnapshots.has(engine)) captureTools(); return; }
      const revision = applied.revision;
      if (settingsRevisions.get(engine) === revision) return;
      const routed = createCompositionGateway(applied.composition, applied.connections), config = routed.config;
      const gateway = trackSettingsGateway(new LoggingModelGateway(routed.gateway, communicationLogger), revision, routed.heldConnections);
      // First binding of an engine (opened/resumed session): its persisted session model survives if still served.
      const keepSessionModel = settingsRevisions.has(engine) ? undefined
        : (model: string) => !sessionModelError(engine, model, applied.composition.order ? applied : undefined, config?.provider);
      if (config) effectiveModelProviders.set(engine, config.provider);
      effectiveModelRoutes.set(engine, applied);
      engine.setModelProvider({ modelGateway: gateway, model: config?.model, reasoning: config?.defaultReasoning, keepSessionModel, identity: model => sessionModelIdentity(model, applied) });
      registerCompositionTools(tools, applied.composition, applied.connections);
      for (const name of ["web_search", "image_create"]) { const tool = tools.get(name); if (tool) catalogTool(tool, { source: "builtin" }); }
      runtime.modelGateway = gateway; runtime.agentRuntime.modelGateway = gateway; runtime.defaultReasoning = config?.defaultReasoning;
      settingsRevisions.set(engine, revision);
      captureTools();
    },
    refreshTools: (engine) => {
      if (runtime) refreshRuntimePlugins(runtime, engine);
      if (!options.resolveGlobalToolOverrides) return;
      if (runtime) refreshGlobalToolOverrides(runtime);
      else applyToolOverrides(tools, toolCatalog, normalizeToolOverrides(options.resolveGlobalToolOverrides(), toolCatalog), sessionToolOverrides);
    },
    additionalPromptSections: [
      ...(options.externalPromptSections ?? []),
      ...activePlugins.flatMap((plugin) => plugin.promptSections ?? []),
    ],
    appPromptStore,
    taskNotificationSource: createTaskNotificationSource(taskStore),
    commands: replCommandDefinitions.map((command) => command.usage),
    plugins: [...(options.plugins ?? []), ...activePlugins.map((plugin) => plugin.id)],
    workspacePaths: options.workspacePaths,
    cwdTransitionPaths: options.cwdTransitionPaths,
    onCwdTransitionConsumed: options.onCwdTransitionConsumed,
    isScratchDirectory: options.isScratchDirectory,
    onSessionMaterialized: options.onSessionMaterialized,
    session: {
      mode: options.mode,
      enabled: process.env.AGENT_SESSION_TRANSCRIPT !== "0",
      lazyDisplay: true,
      sessionId: options.sessionId ?? process.env.AGENT_SESSION_ID,
      rootDir: options.sessionRootDir ?? process.env.AGENT_SESSION_DIR,
      resume: options.resume ?? parseResumeFlag(process.env.AGENT_SESSION_RESUME),
      toolResultThresholdChars: process.env.AGENT_TOOL_RESULT_THRESHOLD_CHARS ? Number(process.env.AGENT_TOOL_RESULT_THRESHOLD_CHARS) : undefined,
    },
  });
  await engine.initialize();
  // Task and terminal records are read asynchronously first; activation and the first snapshot then use
  // them without synchronous file reads.
  const opened = engine.snapshot().session;
  await Promise.all([
    taskStore.preloadSession(opened?.sessionDir),
    opened?.sessionId && opened.sessionDir ? execProcessManager.preloadOwnerSession(opened.sessionId, opened.sessionDir) : undefined,
  ]);
  activateSession({ engine, taskStore });
  // Counting a long context takes ~100 ms even in a worker: the session opens with the window and the
  // estimate follows (WebRepl pushes it), instead of every open waiting for the count.
  const initialMetricsReady = engine.contextMetrics();
  const countedMetrics = await settledWithin(initialMetricsReady, OPEN_METRICS_WAIT_MS);
  const initialMetrics = countedMetrics ?? pendingMetricsFor(engine);
  runtime = {
    engine,
    appPromptStore,
    communicationLogger,
    modelGateway,
    agentRuntime,
    usage: new SessionUsageTracker(),
    taskStore,
    execProcessManager,
    tools,
    initialMetrics,
    initialMetricsReady: countedMetrics ? undefined : initialMetricsReady.catch(() => undefined),
    defaultReasoning: modelConfig?.defaultReasoning,
    envPath: process.env.NEO_ENV_FILE?.trim() ? path.resolve(process.env.NEO_ENV_FILE.trim()) : envLoad.userDotEnvPath,
    envNotice: envLoad.createdUserDotEnv ? formatCreatedEnvNotice(envLoad.userDotEnvPath) : undefined,
    pluginSupport: {
      resolveCatalog: options.resolveExternalPlugins,
      acquire: options.acquirePluginSnapshot,
      catalog: pluginCatalog,
      overrides: pluginOverrides,
      basePromptSections: [...(options.externalPromptSections ?? [])],
      basePluginIds: [...(options.plugins ?? [])],
      persist: options.persistSessionPluginOverrides,
      resolve: options.resolveSessionPluginOverrides,
    },
    toolSupport: {
      catalog: toolCatalog,
      globalOverrides: globalToolOverrides,
      sessionOverrides: sessionToolOverrides,
      persistGlobal: options.persistGlobalToolOverrides,
      resolveGlobal: options.resolveGlobalToolOverrides,
      persistSession: options.persistSessionToolOverrides,
      resolveSession: options.resolveSessionToolOverrides,
    },
  };
  return runtime;
}

/** Build first, publish only after all registrations validate. Never called by a child on the parent registry. */
function buildPluginRegistry(runtime: WebRuntime, catalog: readonly WebRuntimePluginDefinition[], overrides: Readonly<Record<string, boolean>>): ToolRegistry {
  const registry = runtime.tools.clone();
  for (const plugin of runtime.pluginSupport?.catalog ?? []) for (const tool of plugin.tools) registry.unregister(tool.name);
  const names = new Set([...BUTLER_ONLY, ...registry.names({ includeDisabled: true })]);
  for (const plugin of catalog) for (const tool of plugin.tools) {
    if (names.has(tool.name)) throw new Error(`duplicate plugin/host tool: ${tool.name}`);
    names.add(tool.name);
  }
  for (const plugin of activeWebRuntimePlugins(catalog, overrides)) for (const tool of plugin.tools) registry.register(tool);
  const support = runtime.toolSupport;
  if (support) {
    const global = support.resolveGlobal?.() ?? support.globalOverrides;
    const all = [...support.catalog.filter(tool => tool.source !== "plugin"), ...catalog.flatMap(plugin => plugin.tools.map(tool => ({ name: tool.name })))];
    for (const tool of all) registry.setEnabled(tool.name, support.sessionOverrides[tool.name] ?? global[tool.name] ?? isToolEnabledByDefault(tool.name));
  }
  return registry;
}

export function refreshRuntimePlugins(runtime: WebRuntime, engine = runtime.engine): void {
  const support = runtime.pluginSupport;
  if (!support) return;
  const catalog = normalizeWebRuntimePlugins(support.resolveCatalog?.() ?? support.catalog);
  const overrides = normalizePluginOverrides(resolveRuntimePluginOverrides(runtime, engine), catalog);
  const registry = buildPluginRegistry(runtime, catalog, overrides);
  // Only plugin registrations change. Built-in objects (including task managers) retain identity.
  for (const plugin of support.catalog) for (const tool of plugin.tools) runtime.tools.unregister(tool.name);
  const active = activeWebRuntimePlugins(catalog, overrides);
  for (const plugin of active) for (const tool of plugin.tools) {
    runtime.tools.register(tool);
    runtime.tools.setEnabled(tool.name, registry.isEnabled(tool.name) === true);
  }
  support.catalog = catalog;
  support.overrides = overrides;
  support.pendingOverrides = undefined;
  if (runtime.toolSupport) runtime.toolSupport.catalog = [
    ...runtime.toolSupport.catalog.filter(tool => tool.source !== "plugin"),
    ...catalog.flatMap(plugin => plugin.tools.map(tool => ({ name: tool.name, source: "plugin" as const, pluginId: plugin.id, pluginName: plugin.name, presentation: toolPresentationForSource(tool.name, "plugin") }))),
  ];
  engine.setRuntimePlugins([...support.basePluginIds, ...active.map(plugin => plugin.id)],
    [...support.basePromptSections, ...active.flatMap(plugin => plugin.promptSections ?? [])]);
}

function resolveRuntimePluginOverrides(runtime: WebRuntime, engine: QueryEngine, sessionId = engine.snapshot().session?.sessionId): Record<string, boolean> {
  const support = runtime.pluginSupport;
  if (!support) return {};
  if (engine === runtime.engine && sessionId === engine.snapshot().session?.sessionId && support.pendingOverrides) return support.pendingOverrides;
  const resolved = sessionId ? support.resolve?.(sessionId) : undefined;
  // Web hosts publish in-memory settings synchronously. Legacy async embedders retain loaded overrides.
  if (resolved && !(resolved instanceof Promise)) return resolved;
  if (resolved instanceof Promise) void resolved.catch(() => {});
  return support.overrides;
}

/** Children acquire independent tools/prompts; they never refresh the parent's in-flight context. */
const compositionToolSnapshots = new WeakMap<QueryEngine, ToolRegistry>();
const sessionCompositionSnapshots = new Map<string, WeakRef<QueryEngine>>();

function acquireWebPluginTurn(runtime: WebRuntime, main: boolean, engine = runtime.engine, sessionId?: string): import("../core/query.js").TurnResources {
  if (main) { refreshRuntimePlugins(runtime, engine); refreshGlobalToolOverrides(runtime); }
  const support = runtime.pluginSupport;
  const overrides = resolveRuntimePluginOverrides(runtime, engine, sessionId);
  const snapshot = support?.acquire?.(overrides);
  try {
    const catalog = normalizeWebRuntimePlugins(snapshot?.plugins ?? support?.resolveCatalog?.() ?? support?.catalog);
    const tools = buildPluginRegistry(runtime, catalog, overrides);
    const owner = sessionId ? sessionCompositionSnapshots.get(sessionId)?.deref() : engine;
    const frozen = owner ? compositionToolSnapshots.get(owner)?.clone() : undefined;
    if (sessionId && !owner) sessionCompositionSnapshots.delete(sessionId);
    if (frozen) for (const name of ["web_search", "image_create"]) {
      const enabled = tools.isEnabled(name) ?? frozen.isEnabled(name);
      frozen.setEnabled(name, true);
      const tool = frozen.get(name);
      tools.unregister(name);
      if (tool) { tools.register(tool); if (enabled === false) tools.setEnabled(name, false); }
    }
    return { tools, release: snapshot?.release ?? (() => {}),
      ...(!main ? { promptSections: [...(support?.basePromptSections ?? []), ...activeWebRuntimePlugins(catalog, overrides).flatMap(plugin => plugin.promptSections ?? [])] } : {}) };
  } catch (error) { snapshot?.release(); throw error; }
}

function normalizeWebRuntimePlugins(value: readonly WebRuntimePluginDefinition[] | undefined): WebRuntimePluginDefinition[] {
  if (!Array.isArray(value)) return [];
  const plugins = value.map((plugin) => ({
    ...plugin,
    id: plugin.id.trim(),
    name: plugin.name.trim() || plugin.id.trim(),
    version: plugin.version.trim() || "0.0.0",
    tools: [...plugin.tools],
    promptSections: [...(plugin.promptSections ?? [])],
  })).filter((plugin) => plugin.id);
  plugins.sort((left, right) => left.id.localeCompare(right.id));
  if (new Set(plugins.map((plugin) => plugin.id)).size !== plugins.length) throw new Error("duplicate web runtime plugin id");
  return plugins;
}

function normalizePluginOverrides(value: Readonly<Record<string, boolean>> | undefined, catalog: readonly WebRuntimePluginDefinition[]): Record<string, boolean> {
  const available = new Set(catalog.map((plugin) => plugin.id));
  return Object.fromEntries(Object.entries(value ?? {}).filter(([id, enabled]) => available.has(id) && typeof enabled === "boolean"));
}

function activeWebRuntimePlugins(catalog: readonly WebRuntimePluginDefinition[], overrides: Readonly<Record<string, boolean>>): WebRuntimePluginDefinition[] {
  return catalog.filter((plugin) => plugin.globallyEnabled && overrides[plugin.id] !== false);
}

function normalizeToolOverrides(value: Readonly<Record<string, boolean>> | undefined, catalog: readonly WebRuntimeToolCatalogItem[]): Record<string, boolean> {
  const available = new Set(catalog.map((tool) => tool.name));
  return Object.fromEntries(Object.entries(value ?? {}).filter(([name, enabled]) => available.has(name) && typeof enabled === "boolean"));
}

function applyToolOverrides(
  registry: ToolRegistry,
  catalog: readonly WebRuntimeToolCatalogItem[],
  globalOverrides: Readonly<Record<string, boolean>>,
  sessionOverrides: Readonly<Record<string, boolean>>,
): void {
  for (const tool of catalog) registry.setEnabled(tool.name, sessionOverrides[tool.name] ?? globalOverrides[tool.name] ?? isToolEnabledByDefault(tool.name));
}

/** Called only at a safe turn boundary or while idle, never during tool execution. */
export function refreshGlobalToolOverrides(runtime: Pick<WebRuntime, "tools" | "toolSupport">): void {
  const support = runtime.toolSupport;
  if (!support?.resolveGlobal) return;
  support.globalOverrides = normalizeToolOverrides(support.resolveGlobal(), support.catalog);
  applyToolOverrides(runtime.tools, support.catalog, support.globalOverrides, support.sessionOverrides);
}

/** Bind only the foreground view; never stop work owned by another session. */
export function activateSession(runtime: Pick<WebRuntime, "engine" | "taskStore">): void {
  const sessionDir = runtime.engine.snapshot().session?.sessionDir || undefined;
  const summary = runtime.taskStore.bindSession?.(sessionDir);
  const interruptedTasks = summary?.loaded ? runtime.taskStore.recoverableInterruptedTasks?.(sessionDir) ?? [] : [];
  if (interruptedTasks.length) {
    runtime.engine.noteRecoverableSubagents(() => {
      for (const task of interruptedTasks) runtime.taskStore.markNotified(task.taskId);
    });
  }
}

export function sessionAgentTasks(runtime: Pick<WebRuntime, "engine" | "taskStore">) {
  const dir = runtime.engine.snapshot().session?.sessionDir || undefined;
  // Older embedders provide minimal TaskStore mocks with no persistence API.
  return runtime.taskStore.list().filter((task) => !runtime.taskStore.bindSession
    || task.ownerSessionDir === (dir ? path.resolve(dir) : undefined));
}

export function createResumeParentContext(
  engine: QueryEngine, tools: ToolUseContext["tools"], cwd?: string,
): ToolUseContext {
  const snapshot = engine.snapshot();
  const session = snapshot.session;
  return {
    agentId: snapshot.agentId ?? "main",
    tools,
    appState: new InMemoryAppState(snapshot.agentId ?? "main", cwd),
    session: session?.sessionDir ? {
      mode: session.mode,
      sessionId: session.sessionId,
      sessionDir: session.sessionDir,
      rootDir: path.dirname(session.sessionDir),
    } : undefined,
    options: { mainLoopModel: snapshot.model, reasoning: snapshot.reasoning,
      contextWindowTokensOverride: snapshot.contextWindowTokensOverride },
    emit: () => undefined,
  };
}

export function createTaskNotificationSource(taskStore: TaskStore): TaskNotificationSource {
  return {
    collectUnnotifiedCompletions(sessionDir?: string) {
      return taskStore.collectUnnotifiedCompletions(sessionDir).filter((task) => !taskStore.bindSession
        || task.ownerSessionDir === (sessionDir ? path.resolve(sessionDir) : undefined)).map((task) => ({
        taskId: task.taskId,
        agentId: task.agentId,
        runGeneration: task.runGeneration,
        status: task.status,
        type: task.type,
        content: task.result?.content ?? task.error ?? "",
        reportStatus: task.result?.status,
        displaySource: task.result?.content ? task.result.displaySource : undefined,
        description: task.description,
        ...(task.duty ? { duty: task.duty } : {}),
      }));
    },
    markNotified(taskId: string, runGeneration?: number) {
      taskStore.markNotified(taskId, runGeneration);
    },
    collectProgressUpdates(sessionDir?: string) {
      return taskStore.collectProgressUpdates(sessionDir);
    },
  };
}

function syncImageGenerationTool(runtime: WebRuntime, provider: ModelProviderName | undefined): void {
  runtime.tools.unregister("image_create");
  if (provider === "openai") runtime.tools.register(createOpenAIImageGenerationTool());
}


function formatCreatedEnvNotice(dotEnvPath: string): string {
  return `Created default config file: ${dotEnvPath}\nSet OPENAI_API_KEY, then restart neo.`;
}

function parseResumeFlag(value: string | undefined): boolean {
  if (!value) return false;
  return ["1", "true", "yes", "latest"].includes(value.toLowerCase());
}

export class WebRuntimeRouter {
  private normalRoot?: string;
  private wakeRoot?: string;
  async butlerOverview(sessionId: string) {
    if (!this.normalRoot || !this.wakeRoot) return undefined;
    const rows = await SessionStore.list({ rootDir: this.normalRoot, mode: "butler" });
    const session = rows.find(s => s.sessionId === sessionId);
    if (session) return wakeHost(this.wakeRoot).scheduler.overview(sessionId, new DutyStore(session.sessionDir).list());
    // A new butler nothing was sent to is only in memory: it has no duties yet.
    const live = this.owners.get(sessionId)?.deref();
    return live?.currentSessionId() === sessionId && live.currentSessionMode() === "butler" ? wakeHost(this.wakeRoot).scheduler.overview(sessionId, []) : undefined;
  }
  async subscribeButlerEvents(res: ServerResponse, sessionId: string) {
    if (!await this.butlerOverview(sessionId)) return sendJson(res, { error: "Butler session not found." }, 404);
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
    const changed = () => { if (!res.destroyed && !res.writableEnded && !res.write("event: butler.changed\ndata: {}\n\n")) res.end(); };
    const off = this.wakeRoot && wakeHost(this.wakeRoot).scheduler.subscribe(changed, sessionId);
    res.once("close", () => { if (off) off(); }); changed();
  }
  cancelButlerAlarm(wakeId: string) { return this.wakeRoot ? wakeHost(this.wakeRoot).scheduler.cancelOwned(wakeId) : undefined; }
  private wakeDelivery?: RouterWakeDelivery<WebRepl>;
  /** A binding contains only an id; live engines/task stores are held by exactly one hub. */
  private readonly wakeCheckpoints = new Map<string, ReturnType<ParentWakeController["checkpoint"]>>();
  private readonly bindings = new Map<string, string>();
  private readonly owners = new Map<string, WeakRef<WebRepl>>();
  private readonly bootstrapKeys = new Map<string, string>();
  private readonly idleTimers = new Map<string, NodeJS.Timeout>();
  private readonly idleMs: number;
  private readonly maxSessions: number;
  private readonly lastUsed = new Map<string, number>();
  private useTick = 0;
  readonly managesSessionHubs = true;
  private isIdle(repl: WebRepl) {
    return !(repl.hasViewers?.() || repl.runningSessionIds?.().length || repl.backgroundTaskCount || repl.hasPendingWake?.() || repl.isProcessing?.());
  }
  private retire(key: string, repl: WebRepl) {
    this.repls.delete(key); this.lastUsed.delete(key);
    clearTimeout(this.idleTimers.get(key)); this.idleTimers.delete(key);
    const id = this.sessionIdOf(repl);
    if (id) {
      this.owners.delete(id); const checkpoint = repl.wakeCheckpoint?.();
      if (checkpoint?.suppressed || checkpoint?.wakes) this.wakeCheckpoints.set(id, checkpoint);
    }
    if (id && this.bootstrapKeys.get(id) === key) { this.bootstrapKeys.delete(id); this.bindings.set(key, id); }
  }
  private retireLater(key: string, entry: Promise<WebRepl>) {
    clearTimeout(this.idleTimers.get(key));
    this.lastUsed.set(key, ++this.useTick);
    const timer = setTimeout(async () => {
      this.idleTimers.delete(key);
      const repl = await entry.catch(() => undefined);
      if (!repl || this.repls.get(key) !== entry) return;
      if (!this.isIdle(repl)) { this.retireLater(key, entry); return; }
      this.retire(key, repl);
    }, this.idleMs);
    timer.unref(); this.idleTimers.set(key, timer);
    void this.enforceSessionLimit(key);
  }
  /** LRU cap on cached session hubs: only idle hubs (no viewers, runs, workers or pending wakes) are evicted. */
  private async enforceSessionLimit(keep: string) {
    for (const key of this.lastUsed.keys()) if (!this.repls.has(key)) this.lastUsed.delete(key);
    const keys = [...this.repls.keys()].filter(key => key.startsWith("session:"));
    let overflow = keys.length - this.maxSessions;
    if (overflow <= 0) return;
    keys.sort((left, right) => (this.lastUsed.get(left) ?? 0) - (this.lastUsed.get(right) ?? 0));
    for (const key of keys) {
      if (overflow <= 0) return;
      const entry = this.repls.get(key);
      if (key === keep || !entry) continue;
      const repl = await entry.catch(() => undefined);
      if (!repl || this.repls.get(key) !== entry || !this.isIdle(repl)) continue;
      this.retire(key, repl); overflow--;
    }
  }
  private sessionIdOf(repl: WebRepl) { return repl.currentSessionId?.() ?? (repl as unknown as { runtime?: WebRuntime }).runtime?.engine.snapshot().session?.sessionId; }
  private promote(id: string) {
    const bootstrap = this.bootstrapKeys.get(id);
    if (bootstrap === undefined) return;
    const entry = this.repls.get(bootstrap);
    this.bootstrapKeys.delete(id);
    if (!entry) return;
    this.repls.delete(bootstrap); clearTimeout(this.idleTimers.get(bootstrap)); this.idleTimers.delete(bootstrap);
    this.bindings.set(bootstrap, id); this.repls.set('session:' + id, entry); this.retireLater('session:' + id, entry);
  }
  /** Navigate a tab without mutating its old hub, even if its subagents still have live controllers. */
  async selectSession(scope: WebRuntimeScope, requested?: string, options: { project?: unknown } = {}): Promise<WebActionResult<{ sessionId: string }>> {
    const tab = scope.tabId ? 'tab:' + scope.tabId : DEFAULT_WEB_RUNTIME_KEY;
    const current = await this.get(scope), old = this.sessionIdOf(current);
    let project: string | undefined;
    if (!requested && options.project !== undefined) {
      const resolved = await resolveProjectFor(current, options.project);
      if (!resolved.ok) return resolved;
      project = resolved.project;
    }
    const unstarted = !requested ? current.unstartedSession?.() : undefined;
    // In a project, the tab's unstarted session is reused only if it already works in that directory.
    if (unstarted && !unstarted.mode && (project === undefined || sameWorkspacePath(current.primaryWorkspace(), project))) return { ok: true as const, sessionId: unstarted.sessionId };
    if (old) this.promote(old);
    const next = requested ? await this.get({ sessionId: requested }) : await this.createHub(undefined, project);
    const id = this.sessionIdOf(next); if (!id) throw new Error("Session storage is required.");
    this.bindings.set(tab, id);
    return { ok: true as const, sessionId: id };
  }
  private createHub(mode?: "butler", project?: string) {
    const sessionId = randomUUID(), key = 'session:' + sessionId;
    const entry = this.createRuntime({ sessionId, resume: false, mode, ...(project ? { project } : {}) }).then(runtime => {
      const owner = this.createRepl(runtime); this.owners.set(sessionId, new WeakRef(owner)); return owner;
    });
    this.repls.set(key, entry); this.retireLater(key, entry);
    void entry.catch(() => this.repls.delete(key)); return entry;
  }
  /** Bind a trusted session root, including at startup before a user connects. */
  enableAlarmDelivery(normalRoot: string) {
    const root = sessionRoots(normalRoot).butler;
    if (this.wakeDelivery) return;
    this.normalRoot = normalRoot; this.wakeRoot = root;
    const host = wakeHost(root);
    const delivery = new RouterWakeDelivery<WebRepl>({
      foreground: id => { const owner = this.owners.get(id)?.deref(); return owner?.hasViewers?.() && owner.currentSessionId() === id ? owner : undefined; },
      resolve: async id => {
        if (!/^[a-zA-Z0-9_.-]+$/.test(id) || [".", "..", "latest"].includes(id)) return undefined;
        const stat = await fs.lstat(path.join(root, id)).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
        if (!stat?.isDirectory() || this.deletedSessions.has(id)) return undefined;
        const owner = await this.get({ sessionId: id });
        return owner.currentSessionId() === id ? owner : undefined;
      },
      release: (id) => { const key = 'session:' + id, entry = this.repls.get(key); if (entry) this.retireLater(key, entry); },
    }, () => host.scheduler.poke());
    this.wakeDelivery = delivery;
    host.delivery.recipient = id => delivery.recipient(id);
    host.delivery.sweep = active => delivery.sweep(active);
    host.scheduler.poke();
  }
  closeAlarmDelivery() {
    this.wakeDelivery?.close(); if (this.wakeRoot) closeWakeHost(this.wakeRoot);
    for (const timer of this.idleTimers.values()) clearTimeout(timer); this.idleTimers.clear();
  }

  /** Create an independent hub, not a mutation of whichever tab called the API. */
  async createButler(scope?: WebRuntimeScope) {
    // The tab already shows a butler nothing was sent to: that one is the new butler.
    const unstarted = scope ? (await this.loaded(scope))?.unstartedSession?.() : undefined;
    if (unstarted?.mode === "butler") return { ok: true, sessionId: unstarted.sessionId, mode: "butler" };
    const repl = await this.createHub("butler");
    const root = repl.alarmRoot(), sessionId = repl.currentSessionId();
    if (!root || !sessionId) throw new Error("Butler creation requires session storage.");
    this.enableAlarmDelivery(root); return { ok: true, sessionId, mode: "butler" };
  }
  private readonly repls = new Map<string, Promise<WebRepl>>();
  private readonly deletedSessions = new Set<string>();
  private readonly deletingSessions = new Set<string>();

  assertSessionAvailable(sessionId?: string): void {
    if (sessionId && (this.deletedSessions.has(sessionId) || this.deletingSessions.has(sessionId))) {
      throw new Error("会话已删除或正在删除");
    }
  }

  /** `keepOpen` (batch deletion): a session someone is viewing is refused instead of being replaced. */
  /** `stop`: the user confirmed; end the session's run, subagents, background terminals and wakes first. */
  async deleteSession(scope: WebRuntimeScope, sessionId: string, options: { keepOpen?: boolean; stop?: boolean } = {}): Promise<WebActionResult<{ replacementSessionId?: string }>> {
    if (!sessionId) return actionFailure("INVALID_REQUEST", "sessionId is required");
    if (this.deletingSessions.has(sessionId)) return actionFailure("SESSION_DELETING", "会话正在删除");
    if (this.deletedSessions.has(sessionId)) return actionFailure("SESSION_NOT_FOUND", "会话已删除");
    if (options.keepOpen && scope.sessionId === sessionId) return actionFailure("SESSION_OPEN", "会话正在打开");
    this.deletingSessions.add(sessionId);
    try {
      const entries = await Promise.all([...this.repls.entries()].map(async ([key, promise]) => ({ key, promise, repl: await promise.catch(() => undefined) })));
      if (options.stop) for (const repl of new Set(entries.flatMap(entry => entry.repl ? [entry.repl] : []))) {
        if (repl.currentSessionId() === sessionId || repl.runningSessionIds().includes(sessionId)) await repl.stopSessionWork(sessionId);
      }
      const owners = [...new Set(entries.filter(entry => entry.repl?.currentSessionId() === sessionId).map(entry => entry.repl!))];
      // Shared hubs should have one owner. Never orphan a legacy second writer.
      if (owners.some(owner => owner.backgroundTaskCount || owner.hasPendingWake?.())) return actionFailure("SESSION_RUNNING", "会话还有后台工作（子代理或后台终端）未结束");
      if (owners.length > 1) return actionFailure("SESSION_IN_USE", "会话被多个运行实例占用，请先关闭其它窗口");
      if (options.keepOpen && owners.some(owner => owner.hasViewers())) return actionFailure("SESSION_OPEN", "会话正在打开");
      // A cold current-session request must restore its owner without passing the deletion gate.
      if (!owners.length && scope.sessionId === sessionId) {
        const key = `session:${sessionId}`;
        const promise = this.createRuntime({ sessionId, resume: true }).then(runtime => this.createRepl(runtime));
        this.repls.set(key, promise);
        try {
          const repl = await promise;
          entries.push({ key, promise, repl });
          owners.push(repl);
        } catch (error) { this.repls.delete(key); throw error; }
      }
      const repl = owners[0] || await this.get(scope);
      if (entries.some(entry => entry.repl?.runningSessionIds().includes(sessionId))) return actionFailure("SESSION_RUNNING", "运行中的会话不可删除");
      const result = await repl.deleteSession(sessionId);
      if (!result.ok) return result;
      // A deleted butler must never be woken again.
      if (this.wakeRoot) wakeHost(this.wakeRoot).scheduler.forgetSession(sessionId);
      this.deletedSessions.add(sessionId); this.owners.delete(sessionId);
      this.bootstrapKeys.delete(sessionId); this.wakeCheckpoints.delete(sessionId);
      for (const [key, id] of this.bindings) if (id === sessionId) {
        if (result.replacementSessionId) this.bindings.set(key, result.replacementSessionId); else this.bindings.delete(key);
      }
      // Retire every cache alias of the deleted writer, then publish only the replacement key.
      if (owners.length) {
        for (const entry of entries) if (entry.repl === repl && this.repls.get(entry.key) === entry.promise) this.repls.delete(entry.key);
        if (result.replacementSessionId) this.repls.set(`session:${result.replacementSessionId}`, Promise.resolve(repl));
      }
      // Publish only after the replacement is routable; SSE clients may reconnect immediately.
      if (owners.length) repl.publishSessionDeletion(sessionId, result.replacementSessionId);
      return result;
    } finally { this.deletingSessions.delete(sessionId); }
  }

  /**
   * Makes `project` the primary directory of one of this router's sessions (loaded or not); `null` moves it out of
   * its project into a fresh scratch directory. Never refused for running: a working session records the move and its
   * hub switches the directory once idle. The session's hub does the change, so every view of it follows.
   */
  async moveSession(scope: WebRuntimeScope, sessionId: string, project: unknown): Promise<WebActionResult<{ sessionId: string; project: string | null }>> {
    if (!sessionId) return actionFailure("INVALID_REQUEST", "sessionId is required");
    if (project !== null && (typeof project !== "string" || !project.trim())) return actionFailure("INVALID_REQUEST", "project must be an absolute directory or null");
    if (this.deletingSessions.has(sessionId) || this.deletedSessions.has(sessionId)) return actionFailure("SESSION_NOT_FOUND", "会话已删除或正在删除");
    type Mover = WebRepl & {
      moveSessionToProject?: (project: string | null) => Promise<WebActionResult<{ project: string | null }>>;
      deferSessionMove?: (sessionId: string, project: string | null) => Promise<WebActionResult<{ project: string | null }>>;
    };
    const loaded = this.owners.get(sessionId)?.deref();
    if (loaded?.currentSessionId() !== sessionId) {
      // Running in another runtime's background (not its current session): record the move without loading a second copy.
      const live = (await Promise.allSettled([...this.repls.values()])).flatMap(entry => entry.status === "fulfilled" ? [entry.value] : []);
      if (live.some(repl => repl.runningSessionIds().includes(sessionId))) {
        const own = await this.get(scope) as Mover;
        if (!own.deferSessionMove) return actionFailure("CWD_NOT_CONFIGURED", "projects are not configured");
        const deferred = await own.deferSessionMove(sessionId, project);
        return deferred.ok ? { ok: true, sessionId, project: deferred.project } : deferred;
      }
    }
    const owner = loaded?.currentSessionId() === sessionId ? loaded : await this.get({ sessionId });
    if (owner.currentSessionId() !== sessionId || (owner !== loaded && !owner.isSessionWritten())) return actionFailure("SESSION_NOT_FOUND", `session not found: ${sessionId}`);
    if (owner.currentSessionMode() === "butler") return actionFailure("INVALID_REQUEST", "管家会话不属于项目");
    const target = owner as Mover;
    if (!target.moveSessionToProject) return actionFailure("CWD_NOT_CONFIGURED", "projects are not configured");
    const result = await target.moveSessionToProject(project);
    return result.ok ? { ok: true, sessionId, project: result.project } : result;
  }

  /** Project list and saved-project edits of the caller's user (the hub only provides access to its storage). */
  async projectAction(scope: WebRuntimeScope, action: "list" | "save" | "rename" | "remove", body: { path?: unknown; name?: unknown } = {}): Promise<unknown> {
    const repl = await this.get(scope) as WebRepl & Partial<Record<"listProjects" | "saveProject" | "renameProject" | "removeProject", (...args: unknown[]) => Promise<unknown>>>;
    const method = ({ list: "listProjects", save: "saveProject", rename: "renameProject", remove: "removeProject" } as const)[action];
    const run = repl[method];
    if (typeof run !== "function") return actionFailure("CWD_NOT_CONFIGURED", "projects are not configured");
    return action === "list" ? run.call(repl) : run.call(repl, body.path, body.name);
  }

  /**
   * Renames a session for every view of it: the caller's runtime stores the title, then each other runtime showing
   * the session (another window, another split panel, a background run) adopts it and syncs its connected views.
   */
  async renameSession(scope: WebRuntimeScope, sessionId: string, title: unknown): Promise<WebActionResult<WebSessionRenameResult>> {
    if (!sessionId) return actionFailure("INVALID_REQUEST", "sessionId is required");
    if (this.deletingSessions.has(sessionId) || this.deletedSessions.has(sessionId)) return actionFailure("SESSION_NOT_FOUND", "会话已删除或正在删除");
    // A session not written yet exists only in its own hub: that hub stores the title.
    const holder = this.owners.get(sessionId)?.deref();
    const own = holder && holder.currentSessionId() === sessionId && !holder.isSessionWritten() ? holder : await this.get(scope);
    const result = await own.renameSession(sessionId, title);
    if (!result.ok) return result;
    const live = (await Promise.allSettled([...this.repls.values()])).flatMap(entry => entry.status === "fulfilled" ? [entry.value] : []);
    for (const repl of new Set(live)) if (repl !== own) repl.applySessionRename(sessionId, result.customTitle ?? undefined);
    return result;
  }

  /**
   * Session manager batch deletion. Each session goes through deleteSession, so runtimes and aliases retire exactly
   * as for a single delete (including per-session ownership checks wrapped around the runtime). Running sessions and
   * sessions that are open (the caller's own, `protectSessionIds`, or one a connected view shows) are skipped.
   * Deletions run one after another: a runtime deletes one session at a time and nothing blocks the event loop.
   */
  async deleteSessions(scope: WebRuntimeScope, request: WebSessionBatchDeleteRequest = {}): Promise<WebActionResult<WebSessionBatchDeleteSummary>> {
    const ids = (value: unknown) => Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0))] : [];
    const explicit = request.sessionIds !== undefined && request.sessionIds !== null;
    const before = parseSessionBefore(request.before);
    if (explicit === (before !== undefined)) return actionFailure("INVALID_REQUEST", "either sessionIds or before is required");
    if (request.protectSessionIds !== undefined && !Array.isArray(request.protectSessionIds)) return actionFailure("INVALID_REQUEST", "protectSessionIds must be an array");
    // The caller's own runtime shows its current session even before an event stream connects.
    const own = await this.get(scope);
    let targets: string[];
    if (explicit) {
      if (!Array.isArray(request.sessionIds) || request.sessionIds.some(id => typeof id !== "string" || !id)) return actionFailure("INVALID_REQUEST", "sessionIds must be session ids");
      targets = ids(request.sessionIds);
      if (!targets.length) return actionFailure("INVALID_REQUEST", "sessionIds is empty");
      if (targets.length > MAX_BATCH_DELETE_IDS) return actionFailure("INVALID_REQUEST", `at most ${MAX_BATCH_DELETE_IDS} sessions per request`);
    } else {
      // The same filter the list pages use: a range deletes exactly what the list shows for it.
      const { sessions } = await own.listSessions(undefined, request.mode);
      targets = filterSessions(sessions, { before, q: request.q }).map(session => session.sessionId);
    }
    const live = (await Promise.allSettled([...this.repls.values()])).flatMap(entry => entry.status === "fulfilled" ? [entry.value] : []);
    const running = new Set(live.flatMap(repl => [...repl.runningSessionIds(), ...(repl.backgroundTaskCount || repl.hasPendingWake?.() ? [repl.currentSessionId()] : [])]));
    const open = new Set([scope.sessionId, own.currentSessionId(), ...ids(request.protectSessionIds), ...live.filter(repl => repl.hasViewers()).map(repl => repl.currentSessionId())]);
    const summary: WebSessionBatchDeleteSummary = { dryRun: request.dryRun === true, matched: targets.length, deletable: 0, deleted: 0, skippedRunning: 0, skippedOpen: 0, failed: 0 };
    const plan = targets.map(sessionId => ({ sessionId, skip: running.has(sessionId) ? "skipped-running" as const : open.has(sessionId) ? "skipped-open" as const : undefined }));
    for (const item of plan) {
      if (item.skip === "skipped-running") summary.skippedRunning++;
      else if (item.skip === "skipped-open") summary.skippedOpen++;
      else summary.deletable++;
    }
    if (summary.dryRun) return { ok: true, ...summary };
    summary.skippedRunning = 0; summary.skippedOpen = 0;
    const results: NonNullable<WebSessionBatchDeleteSummary["results"]> = [];
    for (const { sessionId, skip } of plan) {
      let status: WebSessionBatchDeleteStatus | undefined = skip;
      let failure: WebActionFailure | undefined;
      if (!status) {
        let result: WebActionResult<{ replacementSessionId?: string }>;
        try { result = await this.deleteSession(scope, sessionId, { keepOpen: true }); }
        catch (error) { result = actionFailure("SESSION_DELETE_FAILED", error instanceof Error ? error.message : String(error)); }
        // State can change while earlier sessions are deleted: re-checks inside deleteSession win.
        if (result.ok) status = "deleted";
        else if (result.errorCode === "SESSION_RUNNING") status = "skipped-running";
        else if (result.errorCode === "SESSION_OPEN") status = "skipped-open";
        else { status = "failed"; failure = result; }
      }
      if (status === "deleted") summary.deleted++;
      else if (status === "skipped-running") summary.skippedRunning++;
      else if (status === "skipped-open") summary.skippedOpen++;
      else summary.failed++;
      results.push(failure ? { sessionId, status, errorCode: failure.errorCode, error: failure.error } : { sessionId, status });
    }
    return { ok: true, ...summary, results };
  }
  private readonly createRuntime: (options?: CreateWebRuntimeOptions) => Promise<WebRuntime>;
  private readonly createRepl: (runtime: WebRuntime) => WebRepl;
  private readonly clientRevision = process.env.NEO_CLIENT_REVISION?.trim() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  private readonly coreVersion = process.env.NEO_CORE_VERSION?.trim() || CORE_VERSION;

  constructor(options: WebRuntimeRouterOptions = {}) {
    this.idleMs = options.idleMs ?? (Math.max(60_000, Number(process.env.NEO_RUNTIME_IDLE_MS) || 900_000));
    const maxSessions = options.maxSessions ?? Number(process.env.NEO_RUNTIME_MAX_SESSIONS);
    this.maxSessions = Number.isFinite(maxSessions) && maxSessions > 0 ? Math.max(1, maxSessions) : 64;
    this.createRuntime = options.createRuntime ?? createWebRuntime;
    this.createRepl = options.createRepl ?? ((runtime) => new WebRepl(runtime));
  }

  /** The scope's hub if one is loaded; never creates or restores one. */
  private async loaded(scope: WebRuntimeScope): Promise<WebRepl | undefined> {
    const selection = scope.sessionId ?? this.bindings.get(webRuntimeScopeKey(scope));
    return this.repls.get(selection ? 'session:' + selection : webRuntimeScopeKey(scope))?.catch(() => undefined);
  }

  get(scope: WebRuntimeScope = {}): Promise<WebRepl> {
    this.assertSessionAvailable(scope.sessionId);
    const selection = scope.sessionId ?? this.bindings.get(webRuntimeScopeKey(scope));
    if (selection) { this.assertSessionAvailable(selection); this.promote(selection); }
    const key = selection ? 'session:' + selection : webRuntimeScopeKey(scope);
    let repl = this.repls.get(key);
    if (!repl) {
      repl = this.createRuntime({ sessionId: selection, resume: selection ? true : scope.tabId ? false : undefined }).then(runtime => {
        const owner = this.createRepl(runtime), id = this.sessionIdOf(owner);
        if (id) this.owners.set(id, new WeakRef(owner));
        const saved = id && this.wakeCheckpoints.get(id);
        if (id && saved) { owner.restoreWakeCheckpoint(saved); this.wakeCheckpoints.delete(id); }
        if (!selection && id) this.bootstrapKeys.set(id, key);
        return owner;
      });
      this.repls.set(key, repl);
      repl.catch(() => this.repls.delete(key));
    }
    this.retireLater(key, repl);
    return repl;
  }

  async snapshot(scope: WebRuntimeScope = {}, includeCatalog = true): Promise<ReturnType<WebRepl["snapshot"]>> {
    return (await this.get(scope)).snapshot(includeCatalog);
  }

  async runningSessionIds(): Promise<string[]> {
    // Inspect only existing runtime instances: never restore sessions or read transcripts.
    const entries = await Promise.allSettled([...this.repls.values()]);
    return [...new Set(entries.flatMap(entry => entry.status === "fulfilled" ? entry.value.runningSessionIds() : []))];
  }

  /** Sessions whose hub is loaded now, so opening them is fast. Reading this never loads or restores a session. */
  liveSessionIds(): string[] {
    return [...this.owners].flatMap(([id, owner]) => owner.deref() ? [id] : []);
  }

  async reloadModelConfig(): Promise<void> {
    const repls = await Promise.all([...this.repls.values()]);
    await Promise.all(repls.map(repl => repl.reloadModelConfig()));
  }

  async reloadGlobalTools(overrides: Record<string, boolean>): Promise<void> {
    const repls = await Promise.all([...this.repls.values()]);
    await Promise.all(repls.map(repl => repl.reloadGlobalTools(overrides)));
  }

  activeScopes(): string[] {
    return [...this.repls.keys()];
  }

  clientInfo(): WebClientInfoPayload {
    return {
      protocolVersion: 1,
      revision: this.clientRevision,
      coreVersion: this.coreVersion,
    };
  }

  async requestClientReload(options: { clearCache?: boolean; reason?: string } = {}): Promise<WebClientReloadPayload & { clients: number }> {
    const payload: WebClientReloadPayload = {
      ...this.clientInfo(),
      requestId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      clearCache: options.clearCache !== false,
      reason: options.reason?.trim() || "deployment",
    };
    const repls = await Promise.all([...this.repls.values()]);
    const clients = repls.reduce((total, repl) => total + repl.requestClientReload(payload), 0);
    return { ...payload, clients };
  }
}

interface WebClientInfoPayload {
  protocolVersion: 1;
  revision: string;
  coreVersion: string;
}

interface WebClientReloadPayload extends WebClientInfoPayload {
  requestId: string;
  clearCache: boolean;
  reason: string;
}

export async function createWebRuntimeRouter(options: WebRuntimeRouterOptions = {}): Promise<WebRuntimeRouter> {
  const router = new WebRuntimeRouter(options);
  const repl = await router.get();
  const root = repl.alarmRoot(); if (root) router.enableAlarmDelivery(root);
  return router;
}

function webRuntimeScopeKey(scope: WebRuntimeScope): string {
  const sessionId = scope.sessionId?.trim();
  if (sessionId) return `session:${sessionId}`;
  const tabId = scope.tabId?.trim();
  if (tabId) return `tab:${tabId}`;
  return DEFAULT_WEB_RUNTIME_KEY;
}

type SessionDisplayPageLike = import("../session/session-store.js").SessionDisplayPage;

export class WebRepl {
  replCommandsEnabled = true;
  currentSessionId(): string | undefined { return this.runtime.engine.snapshot().session?.sessionId; }
  currentSessionMode(): "butler" | undefined { return this.runtime.engine.snapshot().session?.mode; }
  /** The current session's primary workspace directory. */
  primaryWorkspace(): string {
    const engine = this.runtime.engine as unknown as { options?: { cwd?: string } };
    return path.resolve(engine.options?.cwd ?? this.runtime.engine.getWorkspacePaths()[0] ?? process.cwd());
  }
  /** Whether the current session is on disk (a new session nothing was written to exists only in memory). */
  isSessionWritten(): boolean { return this.runtime.engine.isSessionWritten(); }
  /** Host hook: adds per-session facts (e.g. the project) to listed summaries. The default lists them unchanged. */
  async decorateSessionList<T extends SessionSummary & { flag?: SessionFlag }>(sessions: T[], _mode: "normal" | "butler"): Promise<Array<T & { project?: string | null }>> { return sessions; }
  /** The current session while nothing was sent in it (no message, no title: it holds no list row) and nothing runs: creating another would only duplicate it. */
  unstartedSession(): { sessionId: string; mode?: "butler" } | undefined {
    const snapshot = this.runtime.engine.snapshot();
    if (!snapshot.session || snapshot.messages || snapshot.session.title || this.isProcessing() || this.backgroundTaskCount || this.hasPendingWake()) return undefined;
    return { sessionId: snapshot.session.sessionId, mode: snapshot.session.mode };
  }
  /** A connected view (event stream) shows this runtime's session. */
  wakeCheckpoint() { return this.parentWake.checkpoint(); }
  restoreWakeCheckpoint(state: ReturnType<ParentWakeController["checkpoint"]>) { this.parentWake.restore(state); }
  isProcessing() { return !!(this.busy || this.foregroundRun || this.compactingSession || this.deletingSession || this.stoppingRun || this.sessionMutations || this.pendingContinuation || this.queuedInput !== undefined); }
  hasPendingWake(): boolean { return this.parentWake.hasPendingWake(); }
  hasViewers(): boolean { return [...this.subscribers].some(subscriber => !subscriber.response?.destroyed) || [...this.observers.values()].some(observer => observer.repl.hasViewers()); }
  private deletingSession = false;
  private sessionMutations = 0;
  private pendingContinuation: { engine: QueryEngine; text: string; attachments: WebAttachmentPayload[] } | undefined;
  private runControl() {
    const execution = this.runtime.engine.getExecutionState?.();
    const resumable = (execution?.status === "paused" || execution?.status === "interrupted")
      && (!this.activeAbortController || this.activeAbortController.signal.aborted);
    const waiting = this.pendingContinuation?.engine === this.runtime.engine;
    return {
      state: waiting ? "resuming" : resumable ? execution.status : this.busy ? "running" : "idle",
      canPause: !waiting && !resumable && !this.stoppingRun && !this.immediateSend && Boolean(this.activeAbortController),
      canResume: resumable && !waiting && !this.immediateSend,
      reason: execution?.reason,
      timer: execution?.elapsedMs === undefined ? undefined : {
        elapsedMs: execution.elapsedMs,
        running: execution.status === "running" && !waiting,
      },
    };
  }
  private readonly subscribers = new Set<WebSubscriber>();
  private eventSequence = 0;
  private pendingDeltaOperations: WebLineOperation[] = [];
  private pendingDeltaStatus = false;
  private pendingDeltaTimer: NodeJS.Timeout | undefined;
  private readonly pendingTerminalOutput = new Map<string, { ownerSessionId: string }>();
  private terminalOutputTimer: NodeJS.Timeout | undefined;
  private lineId = 0;
  private assistantLineId: number | undefined;
  private thinkingLineId: number | undefined;
  private previousTurnToolId: number | undefined;
  private finalizedThinkingLineId: number | undefined;
  private readonly liveToolLineIds = new Map<string, number>();
  private activeAbortController: AbortController | undefined;
  private interruptArmed = false;
  private lines: UiLine[];
  private readonly historyMessages = new Map<string, Message>();
  private historyPage?: { before: number; hasMore: boolean; epoch: string };
  private status: UiStatus;
  private busy = false;
  private compactingSession?: QueryEngine;
  private queuedInput: string | undefined;
  private queuedAttachments: WebAttachmentPayload[] | undefined;
  private foregroundRun: Promise<void> | undefined;
  private foregroundRunToken = 0;
  private stoppingRun: Promise<boolean> | undefined;
  private immediateSend: Promise<{ ok: true; interrupted: boolean }> | undefined;
  private pendingUserImageEchoIds: string[] | undefined;
  private pendingUserImageEchoMessageId: string | undefined;
  private runtimeContextRevision = 0;
  /**
   * Runtime context: one builder at a time; changes arriving while it builds collapse into a single rebuild
   * (latest wins) instead of a queue of full rebuilds. The last payload is cached and sent to new viewers of the
   * same session immediately; a newer revision follows when a rebuild is pending.
   */
  private runtimeContextCache?: WebRuntimeContextPayload;
  private runtimeContextBuild?: Promise<void>;
  private runtimeContextStale = false;
  private runtimeContextBroadcast = false;
  private readonly runtimeContextWaiting = new Set<WebSubscriber>();
  private readonly backgroundSessionRuns = new Map<string, WebBackgroundSessionRun>();
  private readonly suppressReattachedStreaming = new Set<QueryEngine>();
  /** Starts a turn of the idle foreground session when its background subagents finish, fail or block. */
  private readonly parentWake: ParentWakeController;

  private readonly demoSessions = new WeakMap<QueryEngine, DemoMode | null>();
  private readonly demoStatus = new WeakMap<QueryEngine, { key: string; active: boolean }>();
  private readonly demoMessageQueues = new WeakMap<QueryEngine, Promise<unknown>>();
  private demoStarting = false;

  isDemo(engine = this.runtime.engine): boolean {
    const session = engine.snapshot().session;
    const key = `${session?.sessionId}:${session?.firstWindowId}`;
    const cached = this.demoStatus.get(engine);
    if (cached?.key === key) return cached.active || this.demoSessions.has(engine);
    if (cached) this.demoSessions.delete(engine);
    const active = engine.getDemoMode ? engine.getDemoMode() === DEMO_MARKER : engine.getDisplayEntries().some(entry => entry.type === "message" && entry.message.metadata?.demoMode === DEMO_MARKER);
    this.demoStatus.set(engine, { key, active });
    if (active) this.demoSessions.set(engine, null);
    return active;
  }

  async startDemo(expectedSessionId: string): Promise<WebActionResult> {
    const engine = this.runtime.engine;
    if (!expectedSessionId || expectedSessionId !== engine.snapshot().session?.sessionId) return actionFailure("SESSION_MISMATCH", "会话已切换");
    if (this.demoStarting || this.isDemo() || this.busy || this.foregroundRun || this.stoppingRun || this.queuedInput !== undefined
      || this.backgroundTaskCount || (engine.getDisplayCount?.() ?? engine.getDisplayEntries().length) || this.lines.some(line => line.kind !== "system")) {
      return actionFailure("DEMO_REQUIRES_EMPTY_SESSION", "仅空闲的空会话可以进入演示模式");
    }
    // Reserve synchronously before any await: double clicks and concurrent submits cannot start a second run.
    this.demoStarting = true;
    this.busy = true;
    let demo: DemoMode | undefined;
    try {
      demo = new DemoMode(new DemoTools(this.runtime.tools, this.runtime.taskStore, this.runtime.execProcessManager), this.demoOptions.wait);
      this.demoSessions.set(engine, demo);
      const marker = createTextMessage("system", "");
      marker.isMeta = true;
      marker.metadata = { demoMode: DEMO_MARKER };
      await engine.recordDisplayMessage(marker);
      await demo.backend.prepare(engine.snapshot().session!.sessionDir);
      demo.controller.signal.throwIfAborted();
      engine.setSimulation(demo);
      this.startRun(DEMO_PROMPT);
      return { ok: true };
    } catch (error) {
      demo?.stop();
      this.busy = false;
      this.broadcastSync();
      return actionFailure("DEMO_START_FAILED", error instanceof Error ? error.message : String(error));
    } finally { this.demoStarting = false; }
  }

  private async recordDemoInput(text: string, attachments: WebAttachmentPayload[]): Promise<{ ok: true } | { ok: false; error: string }> {
    const engine = this.runtime.engine;
    if (!text.trim() && attachments.length === 0) return { ok: true };
    const previous = this.demoMessageQueues.get(engine) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(async () => {
      const payload = await buildWebPromptPayload(text, attachments, engine.getWorkspacePaths()[0] ?? process.cwd());
      const message = createTextMessage("user", payload.text);
      if (payload.blocks) message.blocks = payload.blocks;
      const stored = await engine.recordDisplayMessage(message);
      if (this.runtime.engine === engine) {
        renderMessage(stored, line => this.append(line));
        this.broadcastSync();
      }
    });
    this.demoMessageQueues.set(engine, pending);
    try { await pending; return { ok: true }; }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
    finally { if (this.demoMessageQueues.get(engine) === pending) this.demoMessageQueues.delete(engine); }
  }

  private readonly settingsListener = () => {
    if (this.deletingSession) return;
    this.runtime.engine.refreshModelConfigurationIfIdle();
    this.discardPendingDeltaOperations();
    for (const subscriber of this.subscribers) this.send(subscriber, "sync", this.snapshot());
  };
  constructor(private runtime: WebRuntime, private readonly demoOptions: { wait?: DemoWait } = {}) {
    observeModelSettings(this.settingsListener);
    const lineId = { current: 0 };
    this.lines = this.initialHistory(runtime, lineId);
    this.lineId = lineId.current;
    this.status = initialStatus(runtime);
    this.parentWake = new ParentWakeController({
      sessionKey: () => this.runtime.engine.snapshot().session?.sessionDir || undefined,
      candidates: (sessionKey) => this.butlerSession() ? [] : this.runtime.taskStore.wakeCandidates?.(sessionKey) ?? [],
      isIdle: () => this.canWakeForeground(),
      startWake: () => this.startWakeRun(),
      onLimitReached: (limit) => this.append(systemLine(`Background subagents woke this session ${limit} times without user input; further wakes wait for your next message (AGENT_SUBAGENT_WAKE_LIMIT).`)),
    });
    this.watchButlerWorkers();
    this.parentWake.markCurrentSeen();
    runtime.taskStore.subscribe(() => {
      this.syncButlerWorkers();
      this.broadcastSync();
      this.parentWake.poke();
    });
    runtime.execProcessManager.subscribe(() => {
      this.terminalHistoryCache.clear();
      this.dropInactiveTerminalOutput();
      this.broadcastSync();
    });
    runtime.execProcessManager.subscribeOutput((delta) => this.queueTerminalOutput(delta));
    runtime.engine.onSessionTitleChange(() => this.broadcastSync());
    if (runtime.initialMetricsReady) this.applyDeferredMetrics(runtime.initialMetricsReady);
  }

  /** Bumped whenever the view is rebuilt for a session: a deferred count only applies to its own view. */
  private metricsEpoch = 0;
  /** Replaces the pending estimate the view opened with, unless newer metrics (a turn, a settings change) came first. */
  private applyDeferredMetrics(ready: Promise<ContextMetrics | undefined>): void {
    const engine = this.runtime.engine, epoch = this.metricsEpoch;
    void ready.then((metrics) => {
      if (!metrics || this.runtime.engine !== engine || this.metricsEpoch !== epoch) return;
      if (this.runtime.initialMetricsReady) { this.runtime.initialMetrics = metrics; this.runtime.initialMetricsReady = undefined; }
      const current = this.status.metrics;
      if (current?.contextUsageRatio !== undefined || current?.estimatedInputTokens) return;
      this.setStatus({ ...this.status, metrics: { ...metrics, messageCount: current?.messageCount ?? metrics.messageCount }, activityTick: this.status.activityTick + 1 });
    }, () => undefined);
  }

  private rememberHistory(page: import("../session/session-store.js").SessionDisplayPage): void {
    for (const entry of page.entries) if (entry.type === "message") {
      this.historyMessages.delete(entry.message.id);
      this.historyMessages.set(entry.message.id, entry.message);
    }
    while (this.historyMessages.size > 1000) this.historyMessages.delete(this.historyMessages.keys().next().value!);
  }

  private initialHistory(runtime: WebRuntime, lineId: { current: number }): UiLine[] {
    this.historyMessages.clear();
    const page = runtime.engine.getDisplayPage?.();
    this.historyPage = page ? { before: page.before, hasMore: page.hasMore, epoch: page.epoch } : undefined;
    if (!page) return initialLines(runtime, lineId);
    this.rememberHistory(page);
    const lines = restoredHistoryLines(runtime, page).map((line, i) => ({ ...line, id: i + 1 }));
    if (runtime.envNotice) lines.unshift({ id: 0, kind: "system", text: runtime.envNotice, title: "Config" });
    lineId.current = lines.length;
    return lines;
  }

  history(before: number, epoch: string, observeTaskId?: string): { sessionId: string | undefined; lines: Array<Omit<UiLine, "id"> & { id: string }>; before: number; hasMore: boolean; epoch: string } {
    if (observeTaskId) {
      const observer = this.observers.get(observeTaskId);
      if (!observer) throw new Error("History changed; refresh session");
      return observer.repl.history(before, epoch);
    }
    if (!this.historyPage || epoch !== this.historyPage.epoch) throw new Error("History changed; refresh session");
    const page = this.runtime.engine.getDisplayPage(before);
    if (!page || page.epoch !== epoch) throw new Error("History changed; refresh session");
    return this.historyResult(page, before, epoch);
  }

  /** Same as history(), reading the page with async I/O so other sessions keep running meanwhile. */
  async historyAsync(before: number, epoch: string, observeTaskId?: string): Promise<ReturnType<WebRepl["history"]>> {
    if (observeTaskId) {
      const observer = this.observers.get(observeTaskId);
      if (!observer) throw new Error("History changed; refresh session");
      return observer.repl.historyAsync(before, epoch);
    }
    if (!this.historyPage || epoch !== this.historyPage.epoch) throw new Error("History changed; refresh session");
    const engine = this.runtime.engine as { getDisplayPageAsync?: (before?: number) => Promise<SessionDisplayPageLike | undefined>; getDisplayPage: (before?: number) => SessionDisplayPageLike | undefined };
    const page = engine.getDisplayPageAsync ? await engine.getDisplayPageAsync(before) : engine.getDisplayPage(before);
    if (!page || page.epoch !== epoch) throw new Error("History changed; refresh session");
    return this.historyResult(page, before, epoch);
  }

  private historyResult(page: SessionDisplayPageLike, before: number, epoch: string) {
    this.rememberHistory(page);
    const lines = restoredHistoryLines(this.runtime, page).map((line, i) => ({ ...line, id: `history:${before}:${i}` }));
    return { sessionId: this.currentSessionId(), lines, before: page.before, hasMore: page.hasMore, epoch };
  }

  async subscribe(res: ServerResponse, clientInfo?: WebClientInfoPayload, observeTaskId?: string, butlerEvents = false): Promise<void> {
    // Building a subagent view reads its transcript: done with async I/O so other sessions keep running.
    const observer = observeTaskId ? await this.observerForAsync(observeTaskId) : undefined;
    if (res.destroyed || res.writableEnded) {
      // The viewer left while the view was being prepared: do not keep an observer nobody watches.
      if (observer && !observer.repl.subscribers.size && this.observers.get(observer.taskId) === observer) this.releaseObserver(observer, undefined);
      return;
    }
    const subscriber: WebSubscriber = { response: res, blocked: false, needsSync: false, needsRuntimeContext: false, observer };
    this.subscribers.add(subscriber);
    observer?.repl.subscribers.add(subscriber);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    if (clientInfo) this.send(subscriber, "client.version", clientInfo);
    this.sendSubscriberSnapshot(subscriber, this.snapshot(true));
    this.publishRuntimeContext([subscriber]);
    reqKeepAlive(res);
    // A butler panel uses one HTTP connection, like any other panel. Three pairs of
    // transcript and duty streams would exhaust the browser's HTTP/1.1 origin pool.
    const butler = butlerEvents && !observeTaskId ? this.butlerSession() : undefined;
    const stopButler = butler?.scheduler.subscribe(() => this.send(subscriber, "butler.changed", {}), butler.id);
    if (butler) this.send(subscriber, "butler.changed", {}); // Also refresh on reconnect.
    this.stopModelSpeed ??= globalModelSpeedStore.subscribe(() => this.publishModelSpeed());
    res.on("close", () => {
      stopButler?.();
      this.subscribers.delete(subscriber);
      if (observer) this.releaseObserver(observer, subscriber);
      if (!this.subscribers.size) { this.stopModelSpeed?.(); this.stopModelSpeed = undefined; }
    });
  }

  // ---- Model speed: a read-only indicator, pushed on its own so it never costs a full sync ----
  private stopModelSpeed?: () => void;
  private lastModelSpeed = "";

  /** This user's sessions (everything under the current session's root, subagents included): completed samples and requests in flight. */
  private modelSpeed(): { samples: ModelSpeedSample[]; live: ModelSpeedLive[] } {
    const sessionDir = this.runtime.engine.snapshot().session?.sessionDir;
    if (!sessionDir) return { samples: [], live: [] };
    const root = path.dirname(sessionDir);
    return { samples: globalModelSpeedStore.recent(root), live: globalModelSpeedStore.inFlight(root) };
  }

  private publishModelSpeed(): void {
    const speed = this.modelSpeed();
    // Elapsed time always moves; a push is due only when a sample or a live request's state changed.
    const key = JSON.stringify([speed.samples, speed.live.map(({ elapsedMs: _elapsed, ...entry }) => entry)]);
    if (key === this.lastModelSpeed) return;
    this.lastModelSpeed = key;
    for (const subscriber of this.subscribers) this.send(subscriber, "model.speed", speed);
  }

  // ---- Read-only subagent observation ----
  private readonly observers = new Map<string, AgentObserver>();
  private stopAgentEvents?: () => void;

  private agentTask(taskId: string) {
    return sessionAgentTasks(this.runtime).find(task => task.taskId === taskId);
  }

  /**
   * A subagent's own terminals are bound to its child session (owner id = agentId,
   * directory under the owner session's "subagents"). Only agents of the current
   * session resolve; the id is matched against the task store, never used as a path as-is.
   */
  private agentTerminalOwner(agentId: string): { ownerId: string; sessionDir: string } | undefined {
    const session = this.runtime.engine.snapshot().session;
    if (!agentId || !session?.sessionDir) return undefined;
    const task = sessionAgentTasks(this.runtime).find(candidate => candidate.agentId === agentId);
    return task?.agentId ? { ownerId: task.agentId, sessionDir: path.join(session.sessionDir, "subagents", task.agentId) } : undefined;
  }

  /**
   * A second WebRepl renders the child: history from its own transcript (read-only), live lines from its events.
   * Everything it reads up front (first page, latest-run timings, last compaction) uses async I/O; the context
   * estimate is counted in worker threads and pushed when ready, so switching to a subagent never blocks the process.
   */
  private observerForAsync(taskId: string): Promise<AgentObserver | undefined> {
    const existing = this.observers.get(taskId);
    if (existing) return Promise.resolve(existing);
    const pending = this.pendingObservers.get(taskId);
    if (pending) return pending;
    const created = this.createObserver(taskId).finally(() => this.pendingObservers.delete(taskId));
    this.pendingObservers.set(taskId, created);
    return created;
  }
  private readonly pendingObservers = new Map<string, Promise<AgentObserver | undefined>>();

  private async createObserver(taskId: string): Promise<AgentObserver | undefined> {
    const main = this.runtime;
    const task = this.agentTask(taskId);
    const session = main.engine.snapshot().session;
    if (!task || !session?.sessionDir) return undefined;
    const view = new SessionTranscriptView(path.join(session.sessionDir, "subagents", task.agentId), task.agentId);
    const activityStore = main.agentRuntime?.agentActivityStore ?? globalAgentActivityStore;
    const running = () => { const current = this.agentTask(taskId); return !!current && !main.taskStore.isTerminal(current); };
    const execution = task.executionOptions ?? {};
    // The child's current context: in memory while this process runs the agent, otherwise read back to its last compaction.
    const metricsInput = { model: execution.model, contextWindowTokensOverride: execution.contextWindowTokensOverride, systemPrompt: "", tools: [] };
    const metricsReady = (async () => buildContextMetricsAsync({ ...metricsInput, messages: task.messages?.length ? task.messages : await view.messagesSinceLastCompactAsync() }))()
      .catch(() => undefined);
    const [firstPage, storedTimings] = await Promise.all([
      view.getDisplayPageAsync().catch(() => undefined),
      view.getLatestRunTimingsAsync(running()).catch(() => [] as TimingRecord[]),
      view.getLastCompactOffsetAsync().catch(() => -1),
    ]);
    // Switched session or another request created it meanwhile.
    if (this.runtime !== main || main.engine.snapshot().session?.sessionDir !== session.sessionDir) return undefined;
    const raced = this.observers.get(taskId);
    if (raced) return raced;
    let preloadedPage = firstPage;
    // The child's own timing events (whole current run) when this process ran it; otherwise its transcript, read once:
    // a run that is not live in this process has finished, so its records no longer change.
    // Running records are re-timed from their wall-clock start so the client clock never jumps back.
    const timings = () => {
      const live = activityStore.liveState(task.agentId)?.timings;
      return (live?.size ? [...live.values()] : storedTimings).map(record => record.status === "running" && record.startedAt
        ? { ...record, elapsedMs: Math.max(record.elapsedMs ?? 0, Date.now() - Date.parse(record.startedAt)) } : { ...record });
    };
    const engine = {
      snapshot: () => {
        const snapshot = main.engine.snapshot();
        return { ...snapshot, messages: this.agentTask(taskId)?.messages.length ?? 0, session: snapshot.session && { ...snapshot.session, mode: undefined, sessionDir: view.sessionDir } };
      },
      redactDisplayValue: <T,>(value: T): T => main.engine.redactDisplayValue(value),
      getDisplayPage: (before?: number, limit?: number) => {
        // The first page was read asynchronously above; use it once for the initial view.
        if (before === undefined && limit === undefined && preloadedPage) { const page = preloadedPage; preloadedPage = undefined; return page; }
        return view.getDisplayPage(before, limit);
      },
      getDisplayPageAsync: (before?: number, limit?: number) => view.getDisplayPageAsync(before, limit),
      findDisplayMessageAsync: (predicate: (message: Message) => boolean) => view.findDisplayMessageAsync(predicate),
      getDisplayEntries: () => view.getDisplayEntries(),
      getLastCompactOffset: () => view.getLastCompactOffset(),
      getStatusTimingRecords: timings,
      getTimingRecords: timings,
      getRegisteredImageBlock: () => undefined,
      refreshModelConfigurationIfIdle: () => undefined,
      onSessionTitleChange: () => () => undefined,
      isFastMode: () => execution.fastMode === true,
      getAppPrompt: () => main.engine.getAppPrompt(),
      getPendingSessionSettings: () => ({}),
      getDemoMode: () => undefined,
      getDisplayCount: () => 0,
    };
    // Counted already (small contexts) or still counting: then the view opens with the window only and the
    // estimate follows; real usage of a finished run is shown meanwhile.
    const placeholder = pendingContextMetrics({ model: execution.model, contextWindowTokensOverride: execution.contextWindowTokensOverride, messageCount: task.messages?.length ?? 0 });
    const counted = await Promise.race([metricsReady, new Promise<undefined>((resolve) => setImmediate(() => resolve(undefined)))]);
    const initialMetrics = counted ?? placeholder;
    const runtime = {
      ...main, engine, initialMetrics, initialMetricsReady: undefined, envNotice: undefined, usage: new SessionUsageTracker(),
      taskStore: { subscribe: () => () => undefined, isTerminal: (value: Parameters<typeof main.taskStore.isTerminal>[0]) => main.taskStore.isTerminal(value), list: () => [] },
      execProcessManager: { subscribe: () => () => undefined, subscribeOutput: () => () => undefined, list: () => [], isBackgroundRunning: () => false },
    } as unknown as WebRuntime;
    const repl = new WebRepl(runtime);
    repl.agentPeers = () => ({ index: this.agentPeers().index, self: this.agentTask(taskId)?.description });
    const lastUsage = task.result?.usage;
    if (lastUsage) repl.status = { ...repl.status, usage: lastUsage };
    // Attached mid-run: the transcript holds every durable message; replay the in-flight remainder
    // (partial text, thinking, running tools) and the latest status inputs, so nothing is skipped.
    // A finished run keeps its last real context/usage figures for the status row.
    const liveState = activityStore.liveState(task.agentId);
    if (liveState) {
      const inFlight = running() ? [liveState.state, ...liveState.tail] : [];
      for (const event of [liveState.metrics, liveState.usage, ...inFlight]) if (event) repl.handleEvent(event);
      repl.discardPendingDeltaOperations(); // no subscriber yet: the first snapshot already contains them
    }
    const observer: AgentObserver = { taskId, agentId: task.agentId, repl };
    repl.snapshot = (includeCatalog = false) => this.observedSnapshot(observer, this.snapshot(includeCatalog));
    this.observers.set(taskId, observer);
    if (!counted) void metricsReady.then((metrics) => {
      // Only replace the placeholder: live metrics from the running agent take precedence.
      if (!metrics || this.observers.get(taskId) !== observer || repl.status.metrics?.contextUsageRatio !== undefined || repl.status.metrics?.estimatedInputTokens) return;
      repl.status = { ...repl.status, metrics: { ...metrics, messageCount: repl.status.metrics?.messageCount ?? metrics.messageCount }, activityTick: repl.status.activityTick + 1 };
      repl.broadcastSync();
    });
    this.stopAgentEvents ??= activityStore.onEvent((agentId, event) => {
      for (const candidate of this.observers.values()) if (candidate.agentId === agentId) this.feedObserver(candidate, event);
    });
    return observer;
  }

  private feedObserver(observer: AgentObserver, event: AgentEvent): void {
    const repl = observer.repl;
    repl.handleEvent(event);
    if (event.type === "terminal") {
      repl.status = { ...repl.status, phase: "ready", detail: undefined, retryCooldownUntil: undefined, activityTick: repl.status.activityTick + 1 };
      repl.broadcastSync();
    }
  }

  /** Owner snapshot (session, tasks, settings) with the observed agent's view. Never writable. */
  private observedSnapshot(observer: AgentObserver, base: ReturnType<WebRepl["snapshot"]>) {
    const task = this.agentTask(observer.taskId);
    const repl = observer.repl;
    const execution = task?.executionOptions ?? {};
    const running = !!task && !this.runtime.taskStore.isTerminal(task);
    const model = execution.model ?? base.modelSettings.model;
    // The observed agent's own background work (its terminals), separate from the owner's task lists,
    // which stay intact for agent switching and owner-level lookups.
    const owner = this.agentTerminalOwner(observer.agentId);
    return {
      ...base,
      observedBackgroundTasks: owner ? this.runningTerminalTasks(owner.ownerId) : [],
      observedTerminalTaskHistory: owner ? this.terminalTaskHistoryFor(owner.ownerId, owner.sessionDir) : [],
      history: repl.historyPage,
      lines: ((peers) => repl.lines.map(line => repl.displayLine(line, peers)))(lazyPeers(repl.agentPeers)),
      status: repl.timedStatus(),
      busy: running,
      runControl: { ...base.runControl, state: running ? "running" : "idle", canPause: false, canResume: false, reason: undefined, timer: undefined },
      queuedInput: undefined,
      queuedAttachments: [],
      pendingSessionSettings: {},
      settingsCheckpoint: undefined,
      modelSettings: { model, reasoning: execution.reasoning ?? undefined, imageInput: findModelMetadata(model || "")?.imageInput },
      fastMode: execution.fastMode === true,
      observing: { taskId: observer.taskId, agentId: observer.agentId, agentType: task?.agentType, description: task?.description, status: task?.status },
    };
  }

  private releaseObserver(observer: AgentObserver, subscriber: WebSubscriber | undefined): void {
    if (subscriber) observer.repl.subscribers.delete(subscriber);
    if (observer.repl.subscribers.size || this.observers.get(observer.taskId) !== observer) return;
    this.observers.delete(observer.taskId);
    observer.repl.discardPendingDeltaOperations();
    if (!this.observers.size) { this.stopAgentEvents?.(); this.stopAgentEvents = undefined; }
  }

  /** Session switch: observed tasks belong to the old session. Clients reconnect and fall back to the owner view. */
  private disposeObservers(): void {
    const observers = [...this.observers.values()];
    this.observers.clear();
    this.stopAgentEvents?.(); this.stopAgentEvents = undefined;
    for (const observer of observers) {
      observer.repl.discardPendingDeltaOperations();
      for (const subscriber of observer.repl.subscribers) subscriber.response.end();
    }
  }

  stateFor(observeTaskId?: string) {
    const observer = observeTaskId ? this.observers.get(observeTaskId) : undefined;
    return observer ? this.observedSnapshot(observer, this.snapshot(true)) : this.snapshot(true);
  }

  get backgroundTaskCount(): number {
    return this.backgroundTasks().length;
  }

  requestClientReload(payload: WebClientReloadPayload): number {
    const subscribers = [...this.subscribers].filter((subscriber) => !subscriber.response.destroyed);
    for (const subscriber of subscribers) this.send(subscriber, "client.reload", payload);
    return subscribers.length;
  }

  async toolCallDetail(sessionId: string, toolUseId: string, messageId?: string, observeTaskId?: string) {
    const observer = observeTaskId ? this.observers.get(observeTaskId) : undefined;
    if (observeTaskId) return observer ? observer.repl.toolCallDetailFor(sessionId, toolUseId, messageId) : undefined;
    return this.toolCallDetailFor(sessionId, toolUseId, messageId);
  }

  private async toolCallDetailFor(sessionId: string, toolUseId: string, messageId?: string) {
    const session = this.runtime.engine.snapshot().session;
    const detail = await readToolCallDetail({ sessionId: session?.sessionId ?? "", expectedSessionId: sessionId, sessionDir: session?.sessionDir, toolUseId, messageId, redact: value => this.runtime.engine.redactDisplayValue(value), entries: this.runtime.engine.getDisplayEntries() });
    return detail ? this.runtime.engine.redactDisplayValue({ ...detail, fields: toolDetailFieldsFromDetail(detail) }) : undefined;
  }

  terminalOutput(sessionId: string, runId: string, stream: string, offset: number, limitBytes: number, tail = false) {
    const session = this.runtime.engine.snapshot().session;
    if (!session?.sessionDir || !sessionId || !runId || !["stdout", "stderr"].includes(stream)) return undefined;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limitBytes) || limitBytes < 4 || limitBytes > 262144) return undefined;
    // Owner session, or one of its subagents (terminals bound to the agent's child session).
    const owner = sessionId === session.sessionId ? { ownerId: session.sessionId, sessionDir: session.sessionDir } : this.agentTerminalOwner(sessionId);
    if (!owner) return undefined;
    const manager = this.runtime.execProcessManager;
    const registered = manager.registerOwnerSession(owner.ownerId, owner.sessionDir);
    if (!registered.ok) return undefined;
    const page = manager.readOutput(owner.ownerId, runId, { stream: stream as "stdout" | "stderr", offset, limitBytes, tail });
    // Cursor addresses stored bytes, not the possibly additionally redacted response length.
    return page.ok ? this.runtime.engine.redactDisplayValue({ sessionId, runId, ...page.value }) : undefined;
  }

  runningSessionIds(): string[] {
    const session = this.runtime.engine.snapshot().session;
    // A session is working while its main run or any of its subagents is.
    const working = (this.busy && !this.runControl().canResume) || this.runtime.taskStore.hasActiveTasks?.(session?.sessionDir);
    return [...new Set([...this.backgroundSessionRuns.keys(), ...(working && session?.sessionId ? [session.sessionId] : [])])];
  }

  queuedImage(imageId: string): { body: Buffer; mimeType: string } | undefined {
    const attachment = this.queuedAttachments?.find(item => item.kind === "image" && item.imageId === imageId);
    return attachment?.kind === "image" ? imagePayloadForBlock({ type: "image", ...attachment }) : undefined;
  }

  private settingsCheckpoint() {
    const checkpoint = this.runtime.engine.getSettingsCheckpoint?.();
    return checkpoint && this.stoppingRun ? "stop_settled" : checkpoint;
  }

  snapshot(includeCatalog = false) {
    const backgroundTasks = this.backgroundTasks();
    this.runtime.engine.refreshModelConfigurationIfIdle?.();
    const engineSnapshot = this.runtime.engine.snapshot();
    const pendingSessionSettings = this.runtime.engine.getPendingSessionSettings?.() ?? {};
    // Include retained reasoning alongside a queued model. Explicit undefined is
    // the default reset and is intentionally omitted by JSON serialization.
    if (Object.hasOwn(pendingSessionSettings, "model") && !Object.hasOwn(pendingSessionSettings, "reasoning")) {
      pendingSessionSettings.reasoning = engineSnapshot.reasoning;
    }
    return {
      history: this.historyPage,
      lines: ((peers) => this.lines.map(line => this.displayLine(line, peers)))(lazyPeers(this.agentPeers)),
      status: this.timedStatus(),
      busy: this.runControl().canResume ? false : this.busy,
      runControl: this.runControl(),
      demoMode: this.isDemo(),
      queuedInput: this.queuedInput,
      // Preview metadata only. Base64 image contents must not inflate every status snapshot.
      queuedAttachments: (this.queuedAttachments ?? []).map(item => item.kind === "image"
        ? { kind: "image" as const, imageId: item.imageId, previewUrl: `/api/queue/images/${encodeURIComponent(item.imageId)}` }
        : { kind: "file" as const, name: item.name }),
      backgroundTaskCount: backgroundTasks.length,
      backgroundTasks,
      terminalTaskHistory: this.terminalTaskHistory(),
      agentTaskHistory: sessionAgentTasks(this.runtime).filter((task) => this.runtime.taskStore.isTerminal(task)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((task) => this.agentTaskSnapshot(task)),
      backgroundSessionRunCount: this.backgroundSessionRuns.size,
      modelSpeed: includeCatalog ? this.modelSpeed() : undefined,
      runningSessionIds: this.runningSessionIds(),
      session: engineSnapshot.session,
      ...(engineSnapshot.session?.mode === "butler" ? { supportsButlerEvents: true } : {}),
      modelSettings: { model: engineSnapshot.model, reasoning: engineSnapshot.reasoning, imageInput: findModelMetadata(engineSnapshot.model || "")?.imageInput },
      pendingSessionSettings,
      // Where queued settings (e.g. a model switch) take effect; modelSettings stays the effective one until then.
      settingsCheckpoint: this.settingsCheckpoint(),
      fastMode: this.runtime.engine.isFastMode(),
      fastModeRevision: engineSnapshot.fastModeRevision,
      appPrompt: this.runtime.engine.getAppPrompt(),
      catalog: webCatalog(this.runtime),
      interactive: includeCatalog ? webInteractiveCatalog(this.runtime) : undefined,
    };
  }

  /**
   * Always current (clients re-fetch after changes that are not pushed, e.g. workspace scope), built by the same
   * coalescing builder: concurrent requests share one build, and the result refreshes the cache new viewers get.
   */
  async runtimeContext(): Promise<WebRuntimeContextPayload> {
    this.runtimeContextStale = true;
    this.requestRuntimeContextBuild();
    await this.runtimeContextIdle();
    // A failed build leaves no payload for this session: build once more here so the error reaches the caller.
    return this.currentRuntimeContext() ?? this.buildRuntimeContext(this.runtimeContextRevision);
  }

  sessionPlugins() {
    this.runtime.engine.refreshToolsIfIdle();
    const support = this.runtime.pluginSupport;
    const sessionId = this.runtime.engine.snapshot().session?.sessionId;
    if (!support) return { sessionId, busy: this.busy, items: [] };
    return {
      sessionId,
      busy: this.busy,
      pending: Boolean(support.pendingOverrides),
      items: (support.resolveCatalog?.() ?? support.catalog).map((plugin) => {
        const override = (support.pendingOverrides ?? support.overrides)[plugin.id];
        return {
          id: plugin.id,
          name: plugin.name,
          version: plugin.version,
          globallyEnabled: plugin.globallyEnabled,
          mode: override === undefined ? "inherit" : override ? "enabled" : "disabled",
          effectiveEnabled: plugin.globallyEnabled && override !== false,
          tools: plugin.tools.map((tool) => tool.name),
          promptSections: plugin.promptSections?.length ?? 0,
        };
      }),
    };
  }

  globalTools() {
    this.runtime.engine.refreshToolsIfIdle();
    const support = this.runtime.toolSupport;
    if (!support) return { items: [] };
    return {
      items: support.catalog.map((tool) => ({
        ...tool,
        configuredEnabled: support.globalOverrides[tool.name] ?? isToolEnabledByDefault(tool.name),
      })),
    };
  }

  sessionTools() {
    this.runtime.engine.refreshToolsIfIdle();
    const support = this.runtime.toolSupport;
    const sessionId = this.runtime.engine.snapshot().session?.sessionId;
    if (!support) return { sessionId, busy: this.busy, items: [] };
    const activePluginIds = new Set(this.runtime.pluginSupport
      ? activeWebRuntimePlugins(this.runtime.pluginSupport.catalog, this.runtime.pluginSupport.overrides).map((plugin) => plugin.id)
      : []);
    return {
      sessionId,
      busy: this.busy,
      items: support.catalog.map((tool) => {
        const override = support.sessionOverrides[tool.name];
        const globallyEnabled = support.globalOverrides[tool.name] ?? isToolEnabledByDefault(tool.name);
        const available = tool.source !== "plugin" || Boolean(tool.pluginId && activePluginIds.has(tool.pluginId));
        return {
          ...tool,
          group: toolGroup(tool),
          available,
          globallyEnabled,
          mode: override === undefined ? "inherit" : override ? "enabled" : "disabled",
          effectiveEnabled: available && (override ?? globallyEnabled),
        };
      }),
    };
  }

  async setGlobalTools(value: unknown): Promise<WebActionResult<{ state: ReturnType<WebRepl["globalTools"]> }>> {
    if (this.busy) return actionFailure("TOOL_UPDATE_BLOCKED", "cannot change global tools while a response is running");
    if (!isRecord(value)) return actionFailure("INVALID_REQUEST", "tool overrides must be an object");
    const support = this.runtime.toolSupport;
    if (!support) return actionFailure("TOOL_NOT_CONFIGURED", "web tools are not configured");
    const normalized = this.parseToolOverrides(value, support);
    if (!normalized.ok) return normalized;
    try {
      // Persist before publishing so a failed write never changes active capabilities.
      if (support.persistGlobal) await support.persistGlobal(normalized.value);
      await this.reloadGlobalTools(normalized.value);
      return { ok: true, state: this.globalTools() };
    } catch (error) {
      return actionFailure("TOOL_UPDATE_FAILED", error instanceof Error ? error.message : String(error));
    }
  }

  async reloadGlobalTools(overrides: Record<string, boolean>): Promise<void> {
    const support = this.runtime.toolSupport;
    if (!support) return;
    support.globalOverrides = normalizeToolOverrides(overrides, support.catalog);
    this.syncPluginToolRegistration();
    applyToolOverrides(this.runtime.tools, support.catalog, support.globalOverrides, support.sessionOverrides);
    await this.refreshToolConfiguration();
  }

  async setSessionTools(value: unknown): Promise<WebActionResult<{ state: ReturnType<WebRepl["sessionTools"]> }>> {
    if (this.deletingSession) return actionFailure("SESSION_DELETING", "会话正在删除");
    if (this.busy) return actionFailure("TOOL_UPDATE_BLOCKED", "cannot change session tools while a response is running");
    if (!isRecord(value)) return actionFailure("INVALID_REQUEST", "tool overrides must be an object");
    const support = this.runtime.toolSupport;
    if (!support) return actionFailure("TOOL_NOT_CONFIGURED", "web tools are not configured");
    const normalized = this.parseToolModes(value, support);
    if (!normalized.ok) return normalized;
    this.sessionMutations++;
    try {
      await this.applySessionToolOverrides(normalized.value, true);
      return { ok: true, state: this.sessionTools() };
    } catch (error) {
      return actionFailure("TOOL_UPDATE_FAILED", error instanceof Error ? error.message : String(error));
    } finally { this.sessionMutations--; }
  }

  async loadSessionTools(sessionId: string): Promise<void> {
    const support = this.runtime.toolSupport;
    if (!support?.resolveSession || !sessionId) return;
    await this.applySessionToolOverrides(await support.resolveSession(sessionId), false);
  }

  async setSessionPlugins(value: unknown): Promise<WebActionResult<{ state: ReturnType<WebRepl["sessionPlugins"]> }>> {
    if (this.deletingSession) return actionFailure("SESSION_DELETING", "会话正在删除");
    if (!isRecord(value)) return actionFailure("INVALID_REQUEST", "plugin overrides must be an object");
    const support = this.runtime.pluginSupport;
    if (!support) return actionFailure("PLUGIN_NOT_CONFIGURED", "web plugins are not configured");
    const available = new Set((support.resolveCatalog?.() ?? support.catalog).map((plugin) => plugin.id));
    const overrides: Record<string, boolean> = {};
    for (const [id, mode] of Object.entries(value)) {
      if (!available.has(id)) return actionFailure("PLUGIN_INVALID", `unknown web plugin: ${id}`);
      if (mode === "enabled" || mode === true) overrides[id] = true;
      else if (mode === "disabled" || mode === false) overrides[id] = false;
      else if (mode !== "inherit" && mode !== null && mode !== undefined) return actionFailure("PLUGIN_INVALID", `invalid plugin mode: ${id}`);
    }
    this.sessionMutations++;
    try {
      await this.applySessionPluginOverrides(overrides, true);
      return { ok: true, state: this.sessionPlugins() };
    } catch (error) {
      return actionFailure("PLUGIN_UPDATE_FAILED", error instanceof Error ? error.message : String(error));
    } finally { this.sessionMutations--; }
  }

  async loadSessionPlugins(sessionId: string): Promise<void> {
    const support = this.runtime.pluginSupport;
    if (!support?.resolve || !sessionId) return;
    await this.applySessionPluginOverrides(await support.resolve(sessionId), false);
  }

  private parseToolOverrides(value: Record<string, unknown>, support: WebRuntimeToolSupport): { ok: true; value: Record<string, boolean> } | WebActionFailure {
    const available = new Set(support.catalog.map((tool) => tool.name));
    const overrides: Record<string, boolean> = {};
    for (const [name, enabled] of Object.entries(value)) {
      if (!available.has(name)) return actionFailure("TOOL_INVALID", `unknown tool: ${name}`);
      if (typeof enabled !== "boolean") return actionFailure("TOOL_INVALID", `invalid tool state: ${name}`);
      overrides[name] = enabled;
    }
    return { ok: true, value: overrides };
  }

  private parseToolModes(value: Record<string, unknown>, support: WebRuntimeToolSupport): { ok: true; value: Record<string, boolean> } | WebActionFailure {
    const available = new Set(support.catalog.map((tool) => tool.name));
    const overrides: Record<string, boolean> = {};
    for (const [name, mode] of Object.entries(value)) {
      if (!available.has(name)) return actionFailure("TOOL_INVALID", `unknown tool: ${name}`);
      if (mode === "enabled" || mode === true) overrides[name] = true;
      else if (mode === "disabled" || mode === false) overrides[name] = false;
      else if (mode !== "inherit" && mode !== null && mode !== undefined) return actionFailure("TOOL_INVALID", `invalid tool mode: ${name}`);
    }
    return { ok: true, value: overrides };
  }

  private async applySessionToolOverrides(overrides: Record<string, boolean>, persist: boolean): Promise<void> {
    const support = this.runtime.toolSupport;
    if (!support) return;
    const normalized = normalizeToolOverrides(overrides, support.catalog);
    const sessionId = this.runtime.engine.snapshot().session?.sessionId;
    if (persist && sessionId && support.persistSession) await support.persistSession(sessionId, normalized);
    support.sessionOverrides = normalized;
    this.runtime.engine.refreshToolsIfIdle();
    this.syncPluginToolRegistration();
    applyToolOverrides(this.runtime.tools, support.catalog, support.globalOverrides, support.sessionOverrides);
    await this.refreshToolConfiguration();
  }

  private syncPluginToolRegistration(): void {
    const pluginSupport = this.runtime.pluginSupport;
    if (!pluginSupport) return;
    for (const plugin of pluginSupport.catalog) for (const tool of plugin.tools) this.runtime.tools.unregister(tool.name);
    for (const plugin of activeWebRuntimePlugins(pluginSupport.catalog, pluginSupport.overrides)) {
      for (const tool of plugin.tools) this.runtime.tools.register(tool);
    }
  }

  private async refreshToolConfiguration(): Promise<void> {
    const metrics = await this.runtime.engine.contextMetrics();
    this.runtime.initialMetrics = metrics;
    this.setStatus({ ...this.status, metrics, activityTick: this.status.activityTick + 1 });
    this.broadcastSync();
    this.publishRuntimeContext();
  }

  private async applySessionPluginOverrides(overrides: Record<string, boolean>, persist: boolean): Promise<void> {
    const support = this.runtime.pluginSupport;
    if (!support) return;
    const catalog = normalizeWebRuntimePlugins(support.resolveCatalog?.() ?? support.catalog);
    const normalized = normalizePluginOverrides(overrides, catalog);
    buildPluginRegistry(this.runtime, catalog, normalized);
    const sessionId = this.runtime.engine.snapshot().session?.sessionId;
    if (persist && sessionId && support.persist) await support.persist(sessionId, normalized);
    support.pendingOverrides = normalized;
    if (this.busy) { this.publishRuntimeContext(); return; }
    refreshRuntimePlugins(this.runtime);
    const metrics = await this.runtime.engine.contextMetrics();
    this.runtime.initialMetrics = metrics;
    this.setStatus({ ...this.status, metrics, activityTick: this.status.activityTick + 1 });
    this.broadcastSync();
    this.publishRuntimeContext();
  }

  /**
   * `/model` is a session-settings action in every host, including hosts whose slash input is otherwise literal:
   * never chat, queued, continuation, submit-now or wake input, and it never touches the foreground run.
   * Any casing; malformed arguments or attachments are reported, never sent.
   */
  private async modelSettingsAction(text: string, attachments: readonly WebAttachmentPayload[]): Promise<{ ok: true } | WebActionFailure | undefined> {
    if (!/^\s*\/model(?:\s|$)/iu.test(text)) return undefined;
    const command = parseReplCommand(text.trim().replace(/^\/model/iu, "/model"));
    if (command.type !== "model" || attachments.length) return actionFailure("MODEL_COMMAND_INVALID", "用法：/model [模型 ID] [推理强度|default|off]，不能带附件；未发送任何内容。");
    this.append(await this.modelCommand(command));
    return { ok: true };
  }

  async submit(text: string, attachments: WebAttachmentPayload[] = []): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.deletingSession) return actionFailure("SESSION_DELETING", "会话正在删除");
    const settings = await this.modelSettingsAction(text, attachments);
    if (settings) return settings;
    if (this.runControl().canResume && (!this.replCommandsEnabled || !text.trimStart().startsWith("/") || !text.trim())) return this.continueRun(text, attachments);
    if (this.pendingContinuation) return { ok: false, error: "续接请求已接收，请勿重复发送" };
    if (this.isDemo()) return this.recordDemoInput(text, attachments);
    if (this.stoppingRun || this.immediateSend) return { ok: false, error: "正在停止上一轮请求，请稍后发送" };
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return { ok: true };
    this.noteWakeInput();
    const command: ReturnType<typeof parseReplCommand> = this.replCommandsEnabled ? parseReplCommand(text) : { type: "input", text };
    if (this.busy && command.type === "new") {
      await this.detachRunningForeground("new session");
    } else if (this.busy && command.type === "sessions") {
      await this.detachRunningForeground("session browser");
    } else if (this.busy) {
      this.enqueueInput(text, attachments);
      this.broadcastSync();
      return { ok: true };
    }
    this.publishRuntimeContext();
    this.startRun(text, attachments);
    return { ok: true };
  }

  async submitImmediately(text: string, attachments: WebAttachmentPayload[] = []): Promise<{ ok: true; interrupted: boolean } | { ok: false; error: string }> {
    if (this.deletingSession) return actionFailure("SESSION_DELETING", "会话正在删除");
    const settings = await this.modelSettingsAction(text, attachments);
    if (settings) return settings.ok ? { ok: true, interrupted: false } : settings;
    if (this.runControl().canResume) { const result = this.continueRun(text, attachments); return result.ok ? { ok: true, interrupted: false } : result; }
    if (this.isDemo()) { const result = await this.recordDemoInput(text, attachments); return result.ok ? { ok: true, interrupted: false } : result; }
    if (this.immediateSend) return { ok: false, error: "正在发送，请勿重复提交" };
    if (this.stoppingRun) return { ok: false, error: "正在停止上一轮请求，请稍后发送" };
    this.noteWakeInput();
    if (!this.busy) {
      this.startRun(text, attachments);
      return { ok: true, interrupted: false };
    }
    this.enqueueInput(text, attachments);
    return this.sendQueuedNow();
  }

  sendQueuedNow(): Promise<{ ok: true; interrupted: boolean }> {
    if (this.deletingSession) return Promise.reject(new Error("会话正在删除"));
    if (this.immediateSend) return this.immediateSend;
    const queuedText = this.queuedInput;
    const queuedAttachments = this.queuedAttachments ?? [];
    if (queuedText === undefined) return Promise.resolve({ ok: true, interrupted: false });
    const pending = (async (): Promise<{ ok: true; interrupted: boolean }> => {
      // A user interjection only ends the parent's wait: synchronous delegations continue as background tasks (see abort-reason.ts).
      const interrupted = await this.stopForegroundRun(USER_INTERJECT_ABORT_REASON, { keepBusy: true });
      this.startRun(queuedText, queuedAttachments);
      return { ok: true, interrupted };
    })();
    this.immediateSend = pending;
    void pending.finally(() => { if (this.immediateSend === pending) this.immediateSend = undefined; }).catch(() => undefined);
    return pending;
  }

  private readonly butlerDirs = new Set<string>();
  private watchButlerWorkers() {
    const s = this.runtime.engine.snapshot().session;
    if (s?.mode === "butler") { this.butlerDirs.add(s.sessionDir); this.syncButlerWorkers(); }
  }
  private syncButlerWorkers() {
    for (const dir of this.butlerDirs) {
      const store = this.runtime.taskStore;
      const keys = store.wakeCandidates(dir), interrupted = store.recoverableInterruptedTasks(dir);
      const tasks = store.listInSession(dir).filter(t => t.type === "agent");
      const candidates = new Map<string, string>();
      for (const t of tasks) {
        const prefix = t.taskId + ':' + t.runGeneration + ':';
        const duty = t.duty ? ' Duty: ' + t.duty + '.' : '';
        for (const key of keys.filter(k => k.startsWith(prefix))) candidates.set(key, 'Review subagent ' + t.agentId + ' (task ' + t.taskId + ', status: ' + t.status + ').' + duty);
        if (interrupted.includes(t)) candidates.set(prefix + 'interrupted', 'Review recoverable interrupted subagent ' + t.agentId + ' (task ' + t.taskId + ', status: killed).' + duty);
      }
      wakeHost(path.dirname(dir)).scheduler.observeWorkers(path.basename(dir), tasks.some(t => !store.isTerminal(t)), candidates,
        tasks.flatMap(t => t.duty && !store.isTerminal(t) ? [t.duty] : []));
      if (dir !== this.runtime.engine.snapshot().session?.sessionDir && !tasks.some(t => !store.isTerminal(t))) this.butlerDirs.delete(dir);
    }
  }
  private butlerSession() {
    const session = this.runtime.engine.snapshot().session;
    if (session?.mode !== "butler") return undefined;
    return { id: session.sessionId, scheduler: wakeHost(path.dirname(session.sessionDir)).scheduler };
  }

  alarmRoot() { return this.runtime.engine.snapshot().session ? this.runtime.engine.sessionRoots().normal : undefined; }
  alarms() { const s = this.butlerSession(); return { wakes: s?.scheduler.list(s.id) ?? [], events: s?.scheduler.events(s.id) ?? [] }; }
  alarmRecipient(id: string): WakeRecipient {
    if (this.currentSessionId() !== id) return { status: "pending", reason: "Session is not foreground in this runtime.", retry: true };
    if (!this.butlerSession()) return { status: "missed", reason: "Owning session is not a butler." };
    const execution = this.runtime.engine.getExecutionState();
    if (this.parentWake.isSuppressed() || execution?.status === "paused" && execution.reason === "user_pause") return { status: "missed", reason: "Session was stopped or paused." };
    if (!this.canWakeForeground()) return { status: "pending", reason: BUSY_REASON, retry: true };
    return { status: "ready", deliver: async (wake, ack) => {
      const s = this.butlerSession()!, engine = this.runtime.engine;
      let accepted = false;
      if (!this.startWakeRun(wake, () => { ack(); accepted = true; })) throw new Error("Session is no longer idle.");
      await this.foregroundRun;
      const state = engine.getExecutionState();
      if (state?.reason !== "user_pause" && !this.parentWake.isSuppressed()) s.scheduler.result(s.id, !accepted || state?.status !== "completed", accepted ? state?.reason ?? "runtime_error" : "Wake turn ended before its first model request.");
    } };
  }
  private noteWakeInput() {
    this.parentWake.noteUserInput(); const s = this.butlerSession(); s?.scheduler.userInput(s.id);
  }
  private suppressWakes() {
    this.parentWake.suppress(); const s = this.butlerSession(); s?.scheduler.suppress(s.id);
  }

  private enqueueInput(text: string, attachments: WebAttachmentPayload[]): void {
    this.queuedInput = mergeWebQueuedInput(this.queuedInput, text);
    this.queuedAttachments = [...(this.queuedAttachments ?? []), ...attachments].slice(0, 20);
  }

  /** Idle in every sense: nothing running, stopping, queued, continuing, compacting or switching, and the
   * execution is neither paused nor interrupted (those wait for the user). */
  private canWakeForeground(): boolean {
    return !this.deletingSession && !this.busy && !this.foregroundRun && !this.stoppingRun && !this.immediateSend
      && !this.pendingContinuation && this.queuedInput === undefined && !this.compactingSession && this.sessionMutations === 0
      && !this.demoStarting && !this.activeAbortController && !this.isDemo()
      && (this.runtime.engine.canWake?.() ?? false);
  }

  /** A runtime-originated turn: no user line; the task notifications render as they are delivered. */
  private startWakeRun(agenda?: SystemWake, acknowledgeWake?: () => void): boolean {
    if (!this.canWakeForeground()) return false;

    const run = this.runEngineTurn("", [], "wake", agenda, acknowledgeWake).catch((error) => {
      this.append({ kind: "error", text: error instanceof Error ? error.message : String(error) });
      this.setBusy(false);
      this.setStatus({ ...this.status, phase: "ready", detail: undefined });
    });
    this.foregroundRun = run;
    run.finally(() => {
      if (this.foregroundRun === run) this.foregroundRun = undefined;
      // A notification that arrived after the wake turn's last request wakes again (bounded by the cap).
      this.parentWake.poke();
    }).catch(() => undefined);
    return true;
  }

  private startRun(text: string, attachments: WebAttachmentPayload[] = [], continuationOnly = false): void {
    const run = this.handleCommandOrPrompt(text, attachments, continuationOnly).catch((error) => {
      this.append({ kind: "error", text: error instanceof Error ? error.message : String(error) });
      this.setBusy(false);
      this.setStatus({ ...this.status, phase: "ready", detail: undefined });
    });
    this.foregroundRun = run;
    run.finally(() => {
      if (this.foregroundRun === run) this.foregroundRun = undefined;
      // Notifications that arrived after this run's last model request: wake the now idle session.
      this.parentWake.poke();
    }).catch(() => undefined);
  }

  /** `project` (normal sessions only): an absolute project directory, or `__none__` (NO_PROJECT) for sessions without one. */
  async listSessions(options?: SessionPageOptions, mode?: "normal" | "butler", project?: string) {
    const listMode = (mode ?? options?.mode) === "butler" ? "butler" : "normal";
    const [listed, flags, pins] = await Promise.all([this.runtime.engine.listSessions(Number.POSITIVE_INFINITY, listMode), this.runtime.engine.sessionFlags(), listMode === "normal" ? this.runtime.engine.sessionPins() : {}]);
    const marked = listed.map(session => ({ ...session, ...(flags[session.sessionId] ? { flag: flags[session.sessionId] } : {}), ...(Object.hasOwn(pins, session.sessionId) ? { pinned: true as const } : {}) }));
    // Pinned first, then by activity: the same order with or without pages.
    let sessions = await this.decorateSessionList(marked.sort(compareListedSessions), listMode);
    if (listMode === "normal" && project) sessions = sessions.filter(session => project === NO_PROJECT ? !session.project : !!session.project && sameWorkspacePath(session.project, project));
    const runningSessionIds = this.runningSessionIds();
    return { ...(options ? paginateSessions(sessions, options) : { sessions }), runningSessionIds };
  }

  async setSessionPinned(sessionId: string, pinned: unknown): Promise<WebActionResult<{ sessionId: string; pinned: boolean }>> {
    if (!sessionId) return actionFailure("INVALID_REQUEST", "sessionId is required");
    if (typeof pinned !== "boolean") return actionFailure("INVALID_REQUEST", "pinned must be a boolean");
    try {
      await this.runtime.engine.setSessionPinned(sessionId, pinned);
    } catch (error) {
      if ((error as { code?: string })?.code === "SESSION_NOT_FOUND") return actionFailure("SESSION_NOT_FOUND", `session not found: ${sessionId}`);
      return actionFailure("INVALID_REQUEST", error instanceof Error ? error.message : String(error));
    }
    return { ok: true, sessionId, pinned };
  }

  async setSessionFlag(sessionId: string, flag: unknown): Promise<WebActionResult<{ sessionId: string; flag: SessionFlag | null }>> {
    if (!sessionId) return actionFailure("INVALID_REQUEST", "sessionId is required");
    if (flag !== null && !isSessionFlag(flag)) return actionFailure("INVALID_REQUEST", "invalid session flag");
    try {
      await this.runtime.engine.setSessionFlag(sessionId, flag);
    } catch (error) {
      if ((error as { code?: string })?.code === "SESSION_NOT_FOUND") return actionFailure("SESSION_NOT_FOUND", `session not found: ${sessionId}`);
      return actionFailure("INVALID_REQUEST", error instanceof Error ? error.message : String(error));
    }
    return { ok: true, sessionId, flag };
  }

  /** The user's title for a session; null or blank restores the automatic title. The router shows it everywhere. */
  async renameSession(sessionId: string, title: unknown): Promise<WebActionResult<WebSessionRenameResult>> {
    if (!sessionId) return actionFailure("INVALID_REQUEST", "sessionId is required");
    if (title !== null && title !== undefined && typeof title !== "string") return actionFailure("INVALID_REQUEST", "title must be a string");
    let customTitle: string | undefined;
    try {
      customTitle = await this.runtime.engine.renameSession(sessionId, title ?? null);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === "SESSION_NOT_FOUND") return actionFailure("SESSION_NOT_FOUND", `session not found: ${sessionId}`);
      if (code === "TITLE_TOO_LONG") return actionFailure("TITLE_TOO_LONG", error instanceof Error ? error.message : String(error));
      return actionFailure("INVALID_REQUEST", error instanceof Error ? error.message : String(error));
    }
    // engine.renameSession already showed it on this runtime's current session; a background run may still need it.
    this.applySessionRename(sessionId, customTitle, true);
    return { ok: true, sessionId, customTitle: customTitle ?? null };
  }

  /**
   * A rename stored by any runtime: this runtime's views of the session (current, or running in background) follow,
   * and connected views receive the new title at once.
   */
  applySessionRename(sessionId: string, customTitle: string | undefined, currentApplied = false): void {
    let changed = currentApplied && this.currentSessionId() === sessionId;
    if (this.runtime.engine.applySessionCustomTitle(sessionId, customTitle)) changed = true;
    const run = this.backgroundSessionRuns.get(sessionId);
    if (run) {
      run.engine.applySessionCustomTitle(sessionId, customTitle);
      run.title = run.engine.snapshot().session?.title;
      changed = true;
    }
    if (changed) this.broadcastSync();
  }

  async resumeSession(sessionId: string): Promise<WebActionResult> {
    if (this.deletingSession) return actionFailure("SESSION_DELETING", "会话正在删除");
    if (!sessionId) return actionFailure("INVALID_REQUEST", "sessionId is required");
    this.sessionMutations++;
    try {
      const running = this.backgroundSessionRuns.get(sessionId);
      if (running) {
        await this.reattachRunningSession(running);
        return { ok: true };
      }
      await this.detachRunningForeground("session switch");
      this.runtime.engine = this.runtime.engine.forkForSession(sessionId, true);
      await this.runtime.engine.initialize();
      await this.runtime.taskStore.preloadSession?.(this.runtime.engine.snapshot().session?.sessionDir);
      activateSession(this.runtime);
      const snapshot = this.runtime.engine.snapshot().session;
      if (!snapshot) throw new Error("session transcripts are disabled");
      await Promise.all([this.loadSessionPlugins(snapshot.sessionId), this.loadSessionTools(snapshot.sessionId)]);
      await this.refreshSessionView();
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return actionFailure("SESSION_RESUME_FAILED", message);
    } finally { this.sessionMutations--; }
  }

  async newSession(): Promise<WebActionResult> {
    if (this.deletingSession) return actionFailure("SESSION_DELETING", "会话正在删除");
    this.sessionMutations++;
    try {
      await this.detachRunningForeground("new session");
      this.runtime.engine = this.runtime.engine.forkForSession(undefined, false);
      await this.runtime.engine.initialize();
      activateSession(this.runtime);
      const snapshot = this.runtime.engine.snapshot().session;
      if (!snapshot) throw new Error("session transcripts are disabled");
      await Promise.all([this.loadSessionPlugins(snapshot.sessionId), this.loadSessionTools(snapshot.sessionId)]);
      await this.refreshSessionView();
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return actionFailure("SESSION_CREATE_FAILED", message);
    } finally { this.sessionMutations--; }
  }

  private async refreshSessionView(publish = true): Promise<void> {
    this.watchButlerWorkers();
    this.disposeObservers();
    const ready = this.runtime.engine.contextMetrics();
    const counted = await settledWithin(ready, OPEN_METRICS_WAIT_MS);
    this.metricsEpoch++;
    this.runtime.usage.reset();
    this.status = initialStatus(this.runtime, counted ?? pendingMetricsFor(this.runtime.engine));
    if (!counted) this.applyDeferredMetrics(ready.catch(() => undefined));
    const lineId = { current: 0 };
    this.previousTurnToolId = undefined;
    this.lines = this.initialHistory(this.runtime, lineId);
    this.lineId = lineId.current;
    this.assistantLineId = undefined;
    this.thinkingLineId = undefined;
    this.finalizedThinkingLineId = undefined;
    this.liveToolLineIds.clear();
    if (publish) {
      this.broadcastSync();
      this.publishRuntimeContext();
    }
  }

  async deleteSession(sessionId: string): Promise<WebActionResult<{ replacementSessionId?: string }>> {
    if (!sessionId) return actionFailure("INVALID_REQUEST", "sessionId is required");
    if (this.deletingSession) return actionFailure("SESSION_DELETING", "会话正在删除");
    if (this.sessionMutations) return actionFailure("SESSION_IN_USE", "会话正在保存或切换，请稍后重试");
    const active = this.runtime.engine.snapshot().session?.sessionId === sessionId;
    if (this.backgroundSessionRuns.has(sessionId) || (active && (this.busy || this.foregroundRun || this.compactingSession || this.pendingContinuation || this.immediateSend || this.backgroundTaskCount))) {
      return actionFailure("SESSION_RUNNING", "运行中的会话不可删除");
    }
    this.deletingSession = true;
    const previous = this.runtime.engine;
    let deleted = false;
    try {
      if (active) {
        // Retire the writer before removing files; an uninitialized fork owns no directory.
        await this.runtimeContextIdle();
        await previous.settleSessionWrites();
        await this.demoMessageQueues.get(previous);
        this.queuedInput = undefined; this.queuedAttachments = undefined;
        this.pendingContinuation = undefined;
        this.runtime.engine = previous.forkForSession(undefined, false);
        activateSession(this.runtime);
      }
      // A current session nothing was written to has nothing on disk: deleting it only replaces it.
      deleted = await this.runtime.engine.deleteSession(sessionId) || (active && !previous.isSessionWritten());
      if (!deleted) {
        if (active) { this.runtime.engine = previous; activateSession(this.runtime); }
        return actionFailure("SESSION_NOT_FOUND", `session not found: ${sessionId}`);
      }
      if (!active) return { ok: true };
      await this.runtime.engine.initialize();
      activateSession(this.runtime);
      const replacementSessionId = this.runtime.engine.snapshot().session?.sessionId;
      if (!replacementSessionId) throw new Error("新会话初始化失败");
      await Promise.all([this.loadSessionPlugins(replacementSessionId), this.loadSessionTools(replacementSessionId)]);
      await this.refreshSessionView(false);
      return { ok: true, replacementSessionId };
    } catch (error) {
      if (active && !deleted) { this.runtime.engine = previous; activateSession(this.runtime); }
      if (active && deleted) {
        // A deletion cannot be rolled back; never restore the deleted writer.
        return { ok: true };
      }
      return actionFailure("SESSION_DELETE_FAILED", error instanceof Error ? error.message : String(error));
    } finally { this.deletingSession = false; }
  }

  publishSessionDeletion(sessionId: string, replacementSessionId?: string): void {
    for (const subscriber of this.subscribers) {
      this.send(subscriber, replacementSessionId ? "session.replaced" : "session.deleted", replacementSessionId
        ? { deletedSessionId: sessionId, sessionId: replacementSessionId } : { sessionId });
    }
  }

  appPrompt() {
    return this.runtime.engine.getAppPrompt();
  }

  setAppPrompt(payload: WebSetAppPromptPayload): WebActionResult<{ appPrompt: ReturnType<QueryEngine["getAppPrompt"]> }> {
    try {
      const shouldClear = payload.clear === true || !payload.content?.trim();
      const appPrompt = shouldClear
        ? this.runtime.engine.clearAppPrompt()
        : this.runtime.engine.setAppPrompt({
            content: payload.content ?? "",
            id: payload.id,
            title: payload.title,
            usage: payload.usage,
            source: payload.source,
          } satisfies AppPromptInput);
      const usage = payload.usage?.trim();
      if (!shouldClear) {
        this.append({
          kind: "meta",
          title: "提示词用法",
          text: usage || "提示词已应用。请在下方输入框中描述你的需求，按提示词要求补充材料后发送；它会用于后续对话。可在提示词管理中切换或清除。",
          format: "markdown",
          presentationLevel: "primary",
        });
      }
      this.broadcastSync();
      this.publishRuntimeContext();
      return { ok: true, appPrompt };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return actionFailure("PROMPT_UPDATE_FAILED", message);
    }
  }

  fileAttachment(messageId: string, index: number): DisplayFileAttachment | undefined {
    const cached = this.historyMessages.get(messageId);
    if (cached) return messageFileAttachments(cached)[index];
    for (const observer of this.observers.values()) {
      const found = observer.repl.fileAttachment(messageId, index);
      if (found) return found;
    }
    for (const entry of this.runtime.engine.getDisplayEntries()) {
      if (entry.type === "message" && entry.message.id === messageId) return messageFileAttachments(entry.message)[index];
    }
    return undefined;
  }

  imagePayload(messageId: string, blockIndex: number): { body: Buffer; mimeType: string } | undefined {
    if (!messageId || !Number.isInteger(blockIndex) || blockIndex < 0) return undefined;
    const cached = this.historyMessages.get(messageId)?.blocks[blockIndex];
    if (cached?.type === "image") return imagePayloadForBlock(cached);
    for (const observer of this.observers.values()) {
      const found = observer.repl.imagePayload(messageId, blockIndex);
      if (found) return found;
    }
    let block: Extract<MessageBlock, { type: "image" }> | undefined;
    for (const entry of this.runtime.engine.getDisplayEntries()) {
      if (entry.type !== "message" || entry.message.id !== messageId) continue;
      const candidate = entry.message.blocks[blockIndex];
      if (candidate?.type === "image") block = candidate;
      break;
    }
    return block ? imagePayloadForBlock(block) : undefined;
  }

  imagePayloadById(imageId: string): { body: Buffer; mimeType: string } | undefined {
    if (!imageId) return undefined;
    if (this.runtime.engine.getRegisteredImageBlock) {
      const block = this.runtime.engine.getRegisteredImageBlock(imageId);
      if (block) return imagePayloadForBlock(block);
    }
    for (const message of this.historyMessages.values()) {
      const block = message.blocks.find((candidate): candidate is Extract<MessageBlock, { type: "image" }> => candidate.type === "image" && candidate.imageId === imageId);
      if (block) return imagePayloadForBlock(block);
    }
    for (const observer of this.observers.values()) {
      const found = observer.repl.imagePayloadById(imageId);
      if (found) return found;
    }
    for (const entry of this.runtime.engine.getDisplayEntries()) {
      if (entry.type !== "message") continue;
      const block = entry.message.blocks.find((candidate): candidate is Extract<MessageBlock, { type: "image" }> => candidate.type === "image" && candidate.imageId === imageId);
      if (block) return imagePayloadForBlock(block);
    }
    return undefined;
  }

  /** Newest displayed message matching `predicate`: async reverse scan when available (stops at the first match). */
  private async findDisplayMessage(predicate: (message: Message) => boolean): Promise<Message | undefined> {
    const engine = this.runtime.engine as { findDisplayMessageAsync?: (predicate: (message: Message) => boolean) => Promise<Message | undefined>; getDisplayEntries: () => SessionDisplayPageLike["entries"] };
    if (engine.findDisplayMessageAsync) return engine.findDisplayMessageAsync(predicate);
    const entries = engine.getDisplayEntries();
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index]!;
      if (entry.type === "message" && predicate(entry.message)) return entry.message;
    }
    return undefined;
  }

  async fileAttachmentAsync(messageId: string, index: number): Promise<DisplayFileAttachment | undefined> {
    const cached = this.historyMessages.get(messageId);
    if (cached) return messageFileAttachments(cached)[index];
    for (const observer of this.observers.values()) {
      const found = await observer.repl.fileAttachmentAsync(messageId, index);
      if (found) return found;
    }
    const message = await this.findDisplayMessage(candidate => candidate.id === messageId);
    return message ? messageFileAttachments(message)[index] : undefined;
  }

  async imagePayloadAsync(messageId: string, blockIndex: number): Promise<{ body: Buffer; mimeType: string } | undefined> {
    if (!messageId || !Number.isInteger(blockIndex) || blockIndex < 0) return undefined;
    const cached = this.historyMessages.get(messageId)?.blocks[blockIndex];
    if (cached?.type === "image") return imagePayloadForBlockAsync(cached);
    for (const observer of this.observers.values()) {
      const found = await observer.repl.imagePayloadAsync(messageId, blockIndex);
      if (found) return found;
    }
    const message = await this.findDisplayMessage(candidate => candidate.id === messageId);
    const block = message?.blocks[blockIndex];
    return block?.type === "image" ? imagePayloadForBlockAsync(block) : undefined;
  }

  async imagePayloadByIdAsync(imageId: string): Promise<{ body: Buffer; mimeType: string } | undefined> {
    if (!imageId) return undefined;
    const isImage = (candidate: MessageBlock): candidate is Extract<MessageBlock, { type: "image" }> => candidate.type === "image" && candidate.imageId === imageId;
    const registered = this.runtime.engine.getRegisteredImageBlock?.(imageId);
    if (registered) return imagePayloadForBlockAsync(registered);
    for (const message of this.historyMessages.values()) {
      const block = message.blocks.find(isImage);
      if (block) return imagePayloadForBlockAsync(block);
    }
    for (const observer of this.observers.values()) {
      const found = await observer.repl.imagePayloadByIdAsync(imageId);
      if (found) return found;
    }
    const block = (await this.findDisplayMessage(candidate => candidate.blocks.some(isImage)))?.blocks.find(isImage);
    return block ? imagePayloadForBlockAsync(block) : undefined;
  }

  private async refreshSessionSettingMetrics(engine: QueryEngine): Promise<void> {
    const metrics = await engine.contextMetrics();
    // A request can finish after its owner session was detached/switched.
    if (this.runtime.engine !== engine) return;
    this.runtime.initialMetrics = metrics;
    this.setStatus({ ...this.status, metrics, activityTick: this.status.activityTick + 1 });
  }

  async setFastMode(enabled: boolean): Promise<WebActionResult<{ fastMode: boolean; deferred: boolean; fastModeRevision: number }>> {
    if (this.deletingSession) return actionFailure("SESSION_DELETING", "会话正在删除");
    const engine = this.runtime.engine;
    try {
      const { deferred } = await engine.updateSessionSettings({ fastMode: enabled });
      if (this.runtime.engine === engine) this.broadcastSync();
      return { ok: true, fastMode: engine.getPendingSessionSettings().fastMode ?? engine.isFastMode(), deferred, fastModeRevision: engine.getFastModeRevision() };
    } catch (error) {
      return actionFailure("FAST_MODE_UPDATE_FAILED", error instanceof Error ? error.message : String(error));
    }
  }

  async setContextWindowK(value: unknown): Promise<WebActionResult<{ contextWindowK: number; contextWindowTokens: number; deferred: boolean }>> {
    if (this.deletingSession) return actionFailure("SESSION_DELETING", "会话正在删除");
    if (typeof value !== "string" || !/^\d+$/u.test(value) || Number(value) <= 0 || !Number.isSafeInteger(Number(value) * 1000)) {
      return actionFailure("CONTEXT_WINDOW_INVALID", "context window must be a positive integer in k");
    }
    const contextWindowK = Number(value);
    const contextWindowTokens = contextWindowK * 1000;
    const engine = this.runtime.engine;
    try {
      const { deferred } = await engine.updateSessionSettings({ contextWindowTokens });
      if (!deferred) await this.refreshSessionSettingMetrics(engine);
      if (this.runtime.engine === engine) this.broadcastSync();
      return { ok: true, contextWindowK, contextWindowTokens, deferred };
    } catch (error) {
      return actionFailure("CONTEXT_WINDOW_UPDATE_FAILED", error instanceof Error ? error.message : String(error));
    }
  }

  async setSessionModel(model: unknown, reasoning: unknown): Promise<WebActionResult<{ modelSettings: { model: string; reasoning?: ReasoningConfig | null }; deferred: boolean; settingsCheckpoint?: string }>> {
    if (this.deletingSession) return actionFailure("SESSION_DELETING", "会话正在删除");
    if (typeof model !== "string" || !model.trim() || model.length > 256 || /[\s\x00-\x1f]/u.test(model.trim())) {
      return actionFailure("MODEL_INVALID", "invalid model");
    }
    if (reasoning !== undefined && (typeof reasoning !== "string" || !(reasoning === "default" || reasoning === "off" || isReasoningEffort(reasoning)))) {
      return actionFailure("MODEL_INVALID", "invalid reasoning effort");
    }
    const engine = this.runtime.engine;
    const nextModel = model.trim();
    const routeError = sessionModelError(engine, nextModel);
    if (routeError) return actionFailure("MODEL_INVALID", routeError);
    const current = { ...engine.getModelSettings(), ...engine.getPendingSessionSettings() };
    const argument = reasoning as ModelReasoningArgument | undefined;
    const validationError = validateModelReasoningArgument(nextModel, argument);
    if (validationError) return actionFailure("MODEL_INVALID", validationError);
    const update = resolveModelReasoningUpdate(argument, current.reasoning, nextModel, nextModel !== current.model);
    try {
      // Current engine only: no env write, provider replacement, transcript message,
      // runtime-context injection or prompt-cache prefix change for UI settings.
      const { deferred } = await engine.updateSessionSettings({ model: nextModel, ...(update.update ? { reasoning: update.reasoning } : {}) });
      if (!deferred) await this.refreshSessionSettingMetrics(engine);
      if (this.runtime.engine === engine) this.broadcastSync();
      const settingsCheckpoint = this.settingsCheckpoint();
      return { ok: true, deferred, ...(settingsCheckpoint ? { settingsCheckpoint } : {}), modelSettings: { model: nextModel, reasoning: update.reasoning } };
    } catch (error) {
      return actionFailure("MODEL_UPDATE_FAILED", error instanceof Error ? error.message : String(error));
    }
  }

  /** `/model` switches this session exactly like the model selector. The persistent default is changed separately (/login, model settings page). */
  private async modelCommand(command: Extract<ReturnType<typeof parseReplCommand>, { type: "model" }>): Promise<Omit<UiLine, "id">> {
    const engine = this.runtime.engine;
    if (command.model !== undefined || command.reasoning !== undefined) {
      const result = await this.setSessionModel(command.model ?? { ...engine.getModelSettings(), ...engine.getPendingSessionSettings() }.model, command.reasoning);
      if (!result.ok) return { kind: "error", text: result.error };
    }
    return systemLine(formatSessionModelSettings(engine, this.runtime.defaultReasoning, this.settingsCheckpoint()));
  }

  sessionPrompt() {
    return readSessionPrompt(this.runtime.engine);
  }

  async saveSessionPrompt(body: unknown) {
    if (this.deletingSession) return actionFailure("SESSION_DELETING", "会话正在删除");
    const engine = this.runtime.engine;
    const result = await updateSessionPrompt(engine, body);
    if (this.runtime.engine === engine) {
      if (!result.deferred) await this.refreshSessionSettingMetrics(engine);
      this.publishRuntimeContext();
      this.broadcastSync();
    }
    return result;
  }

  async compactSession(): Promise<WebActionResult<{ deferred: boolean }>> {
    if (this.deletingSession) return actionFailure("SESSION_DELETING", "会话正在删除");
    const engine = this.runtime.engine;
    if (this.isDemo()) return actionFailure("DEMO_SCRIPTED", "演示会话由后台安排压缩");
    if (this.compactingSession === engine) return actionFailure("COMPACTION_IN_PROGRESS", "Context compaction is already running");
    const showProgress = !this.busy;
    const runToken = this.foregroundRunToken;
    const controller = showProgress ? new AbortController() : undefined;
    if (controller) this.activeAbortController = controller;
    let finishForeground: (() => void) | undefined;
    const foreground = showProgress ? new Promise<void>(resolve => { finishForeground = resolve; }) : undefined;
    if (foreground) this.foregroundRun = foreground;
    if (showProgress) {
      this.compactingSession = engine;
      this.busy = true;
      this.setStatus({ ...this.status, phase: "compacting", compactionText: "", detail: "manualcompact: generating context summary", activityTick: this.status.activityTick + 1 });
    }
    try {
      // An idle click executes now through the settings barrier, not the chat/input queue.
      const result = await engine.updateSessionSettings({ compact: true }, { abortSignal: controller?.signal, onRetry: event => {
        if (showProgress && this.runtime.engine === engine && this.foregroundRunToken === runToken && !controller?.signal.aborted) this.handleEvent(event);
      }, onCompactionDelta: text => {
        if (showProgress && this.runtime.engine === engine && this.foregroundRunToken === runToken && !controller?.signal.aborted) {
          this.handleEvent({ type: "context.compaction.delta", text });
        }
      } });
      if (this.runtime.engine === engine && this.foregroundRunToken === runToken) {
        if (result.compaction?.report) this.appendCompaction(result.compaction.report);
        if (!result.deferred) await this.refreshSessionSettingMetrics(engine);
        this.broadcastSync();
      }
      return { ok: true, deferred: result.deferred };
    } catch (error) {
      return actionFailure("COMPACTION_FAILED", error instanceof Error ? error.message : String(error));
    } finally {
      if (controller && this.activeAbortController === controller) this.activeAbortController = undefined;
      if (this.compactingSession === engine) this.compactingSession = undefined;
      if (this.foregroundRun === foreground) this.foregroundRun = undefined;
      finishForeground?.();
      if (showProgress && this.runtime.engine === engine && this.foregroundRunToken === runToken) {
        this.busy = false;
        this.setStatus({ ...this.status, phase: "ready", detail: undefined, activityTick: this.status.activityTick + 1 });
        const queued = this.queuedInput;
        const attachments = this.queuedAttachments ?? [];
        if (queued !== undefined) {
          this.queuedInput = undefined;
          this.queuedAttachments = undefined;
          this.startRun(queued, attachments);
        }
      }
    }
  }

  loginForm(providerValue?: string): LoginFormPayload {
    const provider = parseLoginProvider(providerValue);
    return createLoginFormPayload(this.runtime.envPath, provider);
  }

  async saveLogin(providerValue: string, values: Record<string, string>): Promise<WebActionResult> {
    const provider = parseLoginProvider(providerValue);
    if (!provider) return actionFailure("LOGIN_INVALID", "provider must be openai or anthropic");
    if (dockerEnabled() && !values.apiKey?.trim()) {
      const key = provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
      values = { ...values, apiKey: parseEnvFileSafe(this.runtime.envPath)[key] || process.env[key] || "" };
    }
    const payload: LoginFormPayload = { ...createLoginFormPayload(this.runtime.envPath, provider), provider, values };
    const validationError = validateLoginFormPayload(payload);
    if (validationError) return actionFailure("LOGIN_INVALID", validationError);
    try {
      await saveLoginPayloadToEnv(payload);
      applyLoginPayloadToProcessEnv(payload);
      await this.reloadModelConfig();
      return { ok: true };
    } catch (error) {
      const message = `Login save failed: ${error instanceof Error ? error.message : String(error)}`;
      return actionFailure("LOGIN_SAVE_FAILED", message);
    }
  }

  async reloadModelConfig(): Promise<void> {
    const config = readModelProviderConfig(process.env);
    if (!config) throw new Error("Saved provider config could not be loaded from environment.");
    const innerGateway = createModelGatewayFromConfig(config);
    this.runtime.modelGateway.setInner(innerGateway);
    this.runtime.agentRuntime.modelGateway = this.runtime.modelGateway;
    const identity = (model: string) => sessionModelIdentity(model, undefined, config);
    this.runtime.engine.setModelProvider({ modelGateway: this.runtime.modelGateway, model: config.model, reasoning: config.defaultReasoning, identity });
    for (const run of this.backgroundSessionRuns.values()) {
      run.engine.setModelProvider({ modelGateway: this.runtime.modelGateway, model: config.model, reasoning: config.defaultReasoning, identity });
    }
    syncImageGenerationTool(this.runtime, config.provider);
    this.runtime.defaultReasoning = config?.defaultReasoning;
    const metrics = await this.runtime.engine.contextMetrics();
    this.setStatus({ ...this.status, metrics, activityTick: this.status.activityTick + 1 });
    this.publishRuntimeContext();
  }

  pauseRun(): WebActionResult {
    if (this.runControl().canResume) {
      if (this.butlerSession()) { this.suppressWakes(); this.runtime.engine.markExecutionPaused(); }
      return { ok: true };
    }
    if (!this.runControl().canPause) return actionFailure("INVALID_REQUEST", "当前没有可暂停的会话执行");
    this.suppressWakes();
    this.runtime.engine.markExecutionPaused();
    const queuedText = this.queuedInput;
    const queuedAttachments = this.queuedAttachments;
    // Do not await cooperative cancellation: the UI must stop immediately.
    void this.stopForegroundRun("用户暂停了会话").catch(() => this.broadcastSync());
    this.queuedInput = queuedText;
    this.queuedAttachments = queuedAttachments;
    this.status = { ...this.status, phase: "ready", detail: "paused", currentTool: undefined, retryCooldownUntil: undefined };
    this.broadcastSync();
    return { ok: true };
  }

  continueRun(text = "", attachments: WebAttachmentPayload[] = []): WebActionResult {
    if (this.deletingSession) return actionFailure("SESSION_DELETING", "会话正在删除");
    if (!this.runControl().canResume) return actionFailure("INVALID_REQUEST", "没有可恢复的执行，或续接请求已经提交");
    this.noteWakeInput();
    const useQueue = !text.trim() && attachments.length === 0 && this.queuedInput !== undefined;
    const request = { engine: this.runtime.engine,
      text: text || (useQueue ? this.queuedInput! : ""),
      attachments: useQueue ? this.queuedAttachments ?? [] : attachments };
    this.queuedInput = undefined;
    this.queuedAttachments = undefined;
    this.pendingContinuation = request;
    this.broadcastSync();
    // Accept immediately, but never overlap two queries on the same mutable engine.
    void (async () => {
      try {
        await this.stoppingRun;
        await this.foregroundRun;
        if (this.pendingContinuation !== request || this.runtime.engine !== request.engine) return;
        this.pendingContinuation = undefined;
        this.startRun(request.text, request.attachments, !request.text.trim() && request.attachments.length === 0);
      } finally {
        if (this.pendingContinuation === request) this.pendingContinuation = undefined;
        this.broadcastSync();
      }
    })().catch(error => this.append({ kind: "error", text: error instanceof Error ? error.message : String(error) }));
    return { ok: true };
  }

  async interrupt(): Promise<{ ok: true; interrupted: boolean }> {
    const { interrupted } = await this.interruptRun(false);
    return { ok: true, interrupted };
  }

  stopAll() { return this.interruptRun(true); }

  /**
   * Ends everything a session still runs here so it can be deleted: pending wakes, its subagents, background
   * terminals it owns, a run continuing in the background after a switch, and its foreground turn. Best effort: a
   * process that ignores kill still blocks the deletion gate, with the gate's error.
   */
  async stopSessionWork(sessionId: string): Promise<void> {
    const active = this.currentSessionId() === sessionId;
    const background = this.backgroundSessionRuns.get(sessionId);
    const engine = active ? this.runtime.engine : background?.engine;
    const sessionDir = engine?.snapshot().session?.sessionDir;
    if (active) this.suppressWakes();
    const store = this.runtime.taskStore;
    if (sessionDir) for (const task of store.listInSession(sessionDir)) if (task.type === "agent" && !store.isTerminal(task)) store.kill(task.taskId, "Stopped before deleting the session");
    const manager = this.runtime.execProcessManager;
    await Promise.all(manager.list(sessionId).filter(terminal => terminal.status === "running")
      .map(terminal => manager.interact(terminal.session_id, { ownerId: sessionId, signal: "kill", yieldTimeMs: 3000 }).catch(() => undefined)));
    if (background) { background.abortController.abort("Session deleted"); await background.promise.catch(() => undefined); }
    if (active) await this.stopForegroundRun("Session deleted", { discardExecution: true });
  }

  private async interruptRun(stopAgents: boolean) {
    const sessionDir = this.runtime.engine.snapshot().session?.sessionDir;
    if (this.immediateSend) await this.immediateSend;
    // Suppress wakes before cancelling workers: their completions notify the parent.
    this.suppressWakes();
    this.demoSessions.get(this.runtime.engine)?.stop();
    let stoppedAgents = 0;
    if (stopAgents) {
      const store = this.runtime.taskStore;
      for (const task of store.listInSession(sessionDir)) {
        if (task.type !== "agent" || store.isTerminal(task)) continue;
        store.kill(task.taskId, "Stopped by user (stop all)");
        stoppedAgents++;
      }
    }
    const interrupted = await this.stopForegroundRun("Interrupted from neo web", { discardExecution: true });
    return { ok: true as const, interrupted, stoppedAgents };
  }

  cancelQueue(): { ok: true; cancelled: boolean } {
    const had = this.queuedInput !== undefined;
    this.queuedInput = undefined;
    this.queuedAttachments = undefined;
    if (had) this.broadcastSync();
    return { ok: true, cancelled: had };
  }

  private append(line: Omit<UiLine, "id">, streaming = false): number {
    const id = ++this.lineId;
    const nextLine = { id, ...line };
    if (line.activity && line.toolName && line.toolUseId && !line.image) {
      nextLine.connectPreviousTool = this.previousTurnToolId !== undefined;
      this.previousTurnToolId = id;
    }
    this.lines.push(nextLine);
    if (streaming) this.broadcastDelta({ type: "line.append", line: nextLine });
    else this.broadcastSync();
    return id;
  }

  private appendCompaction(report: CompactionReport, createdAt?: string): number {
    this.lines = this.lines.map((line) => line.compaction
      ? { ...line, compaction: { ...line.compaction, current: false } }
      : line);
    // The checkpoint is recorded before the compaction event is published, so the last offset is this record.
    const offset = this.runtime.engine.getLastCompactOffset?.();
    return this.append(compactionLine(report, createdAt, true, typeof offset === "number" && offset >= 0 ? offset : undefined));
  }

  /**
   * The model-visible window produced by one compaction, paged by preserved user message. Reads a single
   * compact record at a validated line offset (never the archive), and caches the returned messages so their
   * thumbnails resolve without falling back to a full transcript scan.
   */
  async compactionDetail(sessionId: string, offset: number, before: number | undefined, limit: number | undefined, observeTaskId?: string): Promise<CompactionDetailPayload | undefined> {
    const session = this.runtime.engine.snapshot().session;
    if (!session?.sessionDir || sessionId !== session.sessionId) return undefined;
    let transcriptPath = session.transcriptPath, agentId = this.runtime.engine.getAgentId?.() ?? "main", recordSessionId: string | undefined = session.sessionId;
    if (observeTaskId) {
      const observer = this.observers.get(observeTaskId);
      if (!observer) return undefined;
      transcriptPath = path.join(session.sessionDir, "subagents", observer.agentId, "transcript.jsonl");
      agentId = observer.agentId;
      recordSessionId = undefined;
    }
    const checkpoint = await readCompactCheckpointAt(transcriptPath, offset, agentId, recordSessionId);
    if (!checkpoint) return undefined;
    const detail = buildCompactionDetail(checkpoint, { before, limit });
    for (const message of compactionDetailMessages(checkpoint, detail)) {
      this.historyMessages.delete(message.id);
      this.historyMessages.set(message.id, message);
    }
    while (this.historyMessages.size > 1000) this.historyMessages.delete(this.historyMessages.keys().next().value!);
    return detail;
  }

  private appendLineText(id: number, text: string): void {
    this.lines = this.lines.map((line) => line.id === id ? { ...line, text: line.text + text } : line);
    this.broadcastDelta({ type: "line.text.append", id, text });
  }

  private replaceLineText(id: number, text: string): void {
    this.lines = this.lines.map((line) => line.id === id ? { ...line, text } : line);
    this.broadcastSync();
  }

  private replaceLine(id: number, patch: Partial<UiLine>): void {
    const previous = this.lines.find(line => line.id === id);
    if (previous?.activity && patch.titleStatus) patch.activity = { ...previous.activity, phase: patch.titleStatus === "success" ? "completed" : "failed" };
    this.lines = this.lines.map((line) => line.id === id ? { ...line, ...patch } : line);
    this.broadcastSync();
  }

  private setBusy(next: boolean): void {
    this.busy = next;
    this.broadcastSync();
  }

  private setStatus(next: UiStatus): void {
    if (next.phase !== "compacting") next = { ...next, compactionText: undefined };
    const waiting = next.phase === "calling_model" && !next.modelOutput;
    const wasWaiting = this.status.phase === "calling_model" && !this.status.modelOutput;
    next = { ...next, responseWaitStartedAt: waiting
      ? (wasWaiting ? this.status.responseWaitStartedAt ?? Date.now() : Date.now())
      : undefined };
    this.status = next;
    this.broadcastSync();
  }

  private finalizeForegroundView(): void {
    this.finalizeLiveLine(this.assistantLineId);
    this.finalizeThinkingLine();
    this.assistantLineId = undefined;
    this.finalizedThinkingLineId = undefined;
  }

  private stopForegroundRun(reason: string, { keepBusy = false, discardExecution = false } = {}): Promise<boolean> {
    if (this.stoppingRun) return this.stoppingRun;
    const controller = this.activeAbortController;
    const run = this.foregroundRun;
    const runWasActive = this.busy || Boolean(controller && !controller.signal.aborted);
    this.foregroundRunToken += 1;
    if (controller && !controller.signal.aborted) controller.abort(reason);
    this.interruptArmed = false;
    this.queuedInput = undefined;
    this.queuedAttachments = undefined;
    this.pendingUserImageEchoIds = undefined;
    this.pendingUserImageEchoMessageId = undefined;
    this.finalizeForegroundView();
    this.cancelLiveToolLines(reason);
    this.busy = true;
    this.status = { ...this.status, phase: "running", detail: "stopping", currentTool: undefined, retryCooldownUntil: undefined };
    this.broadcastSync();
    const pending = (async () => {
      // Abort is cooperative: the engine still owns its run until the iterator settles.
      await run;
      // A provider abort is normally recoverable. An explicit user Stop discards that execution.
      if (discardExecution && runWasActive) this.runtime.engine.markExecutionStopped();
      if (this.foregroundRun === run) this.foregroundRun = undefined;
      if (this.activeAbortController === controller) this.activeAbortController = undefined;
      this.runtime.usage.reset();
      this.busy = keepBusy;
      this.status = { ...this.status, phase: keepBusy ? "running" : "ready", detail: undefined, currentTool: undefined, inputTokenUpdatedAt: undefined, outputTokenUpdatedAt: undefined, retryCooldownUntil: undefined };
      this.broadcastSync();
      return runWasActive;
    })();
    this.stoppingRun = pending;
    void pending.finally(() => { if (this.stoppingRun === pending) this.stoppingRun = undefined; }).catch(() => undefined);
    return pending;
  }

  private agentTaskSnapshot(task: ReturnType<WebRuntime["taskStore"]["list"]>[number]) {
    const terminal = this.runtime.taskStore.isTerminal(task);
    // Redact complete values before any public preview boundary: clipping first can expose
    // a credential prefix which no longer matches the runtime registry's full value.
    const safeText = (value: string | undefined) => value === undefined ? undefined : this.runtime.engine.redactDisplayValue(value);
    const result = (value: typeof task.result, limit = 1500) => {
      if (!value) return undefined;
      if (value.displaySource !== "agent_report" && value.displaySource !== "visible_text") {
        return { content: "", truncated: false, status: value.status, availability: "unavailable" as const, reason: "旧报告缺少获准展示来源；不会公开未验证的文本" };
      }
      const content = safeText(value.content)!;
      return { content: content.slice(0, limit), truncated: content.length > limit, status: value.status };
    };
    const error = safeText(task.error);
    return this.runtime.engine.redactDisplayValue({
      kind: "agent" as const, taskId: task.taskId, agentId: task.agentId,
      agentType: task.agentType, type: task.type, status: task.status,
      description: task.description, runGeneration: task.runGeneration ?? 1,
      progress: { visibleText: task.progress.visibleText?.channel === "visible" && task.progress.visibleText.redactionVersion === 1 && task.progress.visibleText.runGeneration === task.runGeneration ? this.runtime.engine.redactDisplayValue(task.progress.visibleText) : undefined, lastActivity: task.progress.lastActivity, currentAction: task.progress.currentAction, totalToolUseCount: task.progress.totalToolUseCount, steps: task.progress.steps?.slice(-8).map((step) => ({ id: step.id, title: step.title, status: step.status })) },
      // What this run's subagent sent the main agent (subagent_report), in order; the journal resets per generation.
      reports: (task.progress.journal?.milestones ?? []).map((milestone) => ({ status: milestone.status, report: safeText(milestone.report)!, at: milestone.at })),
      pendingMessageCount: task.pendingMessages.length,
      deliveredRetainedThisRun: task.messageReceipts?.filter((receipt) => receipt.status === "delivered" && receipt.runGeneration === task.runGeneration).length,
      messageReceipts: (task.messageReceipts ?? []).slice(-20).map(({ id, status, queuedAt, deliveredAt, runGeneration }) => ({ id, status, queuedAt, deliveredAt, runGeneration })),
      result: terminal ? result(task.result) : undefined,
      error: terminal ? error?.slice(0, 1500) : undefined,
      errorTruncated: terminal && (error?.length ?? 0) > 1500,
      runHistory: (task.runHistory ?? []).map((run) => {
        const archivedError = safeText(run.error);
        return { runGeneration: run.runGeneration, status: run.status, startedAt: run.startedAt, durationMs: run.durationMs, completedAt: run.completedAt, result: result(run.result, 600), error: archivedError?.slice(0, 600), errorTruncated: (archivedError?.length ?? 0) > 600 };
      }),
      createdAt: task.createdAt, updatedAt: task.updatedAt, startedAt: task.startedAt, completedAt: task.completedAt, durationMs: task.durationMs,
    });
  }

  private terminalTaskHistory() {
    const session = this.runtime.engine.snapshot().session;
    if (!session?.sessionId || !session.sessionDir) return [];
    return this.terminalTaskHistoryFor(session.sessionId, session.sessionDir);
  }

  /**
   * Every snapshot shows this history, and a session can hold hundreds of runs: it is built once and kept until
   * the process manager reports a change (start, background, exit, cleanup), not rebuilt on every sync.
   */
  private readonly terminalHistoryCache = new Map<string, NonNullable<ReturnType<WebRepl["buildTerminalTaskHistory"]>>>();
  private terminalTaskHistoryFor(ownerId: string, sessionDir: string) {
    const key = `${ownerId}\0${sessionDir}`;
    let history = this.terminalHistoryCache.get(key);
    if (!history) {
      history = this.buildTerminalTaskHistory(ownerId, sessionDir);
      if (history) this.terminalHistoryCache.set(key, history);
    }
    return history ?? [];
  }

  /** Backgrounded terminal history of one owner: the session itself or one of its subagents. Undefined: not registered. */
  private buildTerminalTaskHistory(ownerId: string, sessionDir: string) {
    const manager = this.runtime.execProcessManager;
    if (!manager.registerOwnerSession?.(ownerId, sessionDir).ok) return undefined;
    const records = [];
    let offset = 0;
    do {
      const history = manager.listHistory(ownerId, { offset, limit: 200 });
      if (!history.ok) break;
      records.push(...history.value.records);
      if (history.value.nextOffset === null) break;
      offset = history.value.nextOffset;
    } while (true);
    // Output history includes foreground commands too. Only an explicit durable
    // background transition belongs in this UI; legacy records are not inferred.
    return records.filter(({ record }) => record.metadata.backgrounded === true).reverse().map(({ record }) => ({
      kind: "terminal" as const, taskId: `terminal:${record.runId}`, type: "终端",
      ownerSessionId: ownerId, sessionId: record.runId,
      status: record.lifecycle === "lost" ? "lost" : record.exit?.status ?? "unknown",
      description: record.metadata.description || record.metadata.command || "终端运行",
      command: record.metadata.command, cwd: record.metadata.cwd, shell: record.metadata.shell,
      tty: record.metadata.tty, processId: record.metadata.processId,
      createdAt: record.metadata.startedAt, completedAt: record.exit?.finishedAt,
      durationMs: record.exit?.durationMs, exitCode: record.exit?.exitCode,
      signal: record.exit?.signal, terminationReason: record.exit?.terminationReason,
      outputAvailability: record.availability, outputTruncated: record.truncated,
      metadataTruncated: record.metadata.truncatedFields,
    })).map(task => this.runtime.engine.redactDisplayValue(task));
  }

  private backgroundTasks() {
    const agentTasks = sessionAgentTasks(this.runtime)
      .filter((task) => !this.runtime.taskStore.isTerminal(task))
      .map((task) => this.agentTaskSnapshot(task));
    const ownerSessionId = this.runtime.engine.snapshot().session?.sessionId;
    const terminalTasks = ownerSessionId ? this.runningTerminalTasks(ownerSessionId) : [];
    const sessionTasks = [...this.backgroundSessionRuns.values()].map((run) => ({
      kind: "session" as const,
      taskId: `session:${run.sessionId}`,
      type: "会话",
      status: "running" as const,
      description: run.title || "未命名会话",
      createdAt: run.startedAt,
      sessionId: run.sessionId,
    }));
    const createdAtTime = (value: string | number): number => {
      if (typeof value === "number") return value;
      const parsed = Date.parse(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };
    return [...agentTasks, ...terminalTasks, ...sessionTasks]
      .sort((left, right) => createdAtTime(right.createdAt) - createdAtTime(left.createdAt));
  }

  /** Running backgrounded terminals of one owner: the session itself or one of its subagents. */
  private runningTerminalTasks(ownerSessionId: string) {
    return this.runtime.execProcessManager.list(ownerSessionId)
      .filter((terminal) => terminal.status === "running" && terminal.backgrounded)
      .map((terminal) => ({
        kind: "terminal" as const,
        taskId: `terminal:${terminal.session_id}`,
        type: "终端",
        status: terminal.status,
        description: terminal.description || terminal.command,
        createdAt: terminal.started_at,
        ownerSessionId,
        sessionId: terminal.session_id,
        processId: terminal.process_id,
        command: terminal.command,
        cwd: terminal.cwd,
        shell: terminal.shell,
        tty: terminal.tty,
        durationMs: terminal.duration_ms,
        // Output is loaded from the owner-bound reader, never copied into state snapshots.
        exitCode: terminal.exit_code,
        signal: terminal.signal,
        terminationReason: terminal.termination_reason,
        outputAvailability: terminal.output_ref.availability,
        outputRevision: terminal.output_ref.streams,
      }));
  }

  private async detachRunningForeground(reason: string): Promise<boolean> {
    if (this.pendingContinuation || this.stoppingRun) throw new Error("上一轮请求正在取消，请稍后切换会话");
    if (this.demoStarting) throw new Error("演示模式正在启动");
    if (this.isDemo() && this.busy) { this.demoSessions.get(this.runtime.engine)?.stop(); return this.stopForegroundRun(reason); }
    if (!this.busy) return false;
    const snapshot = this.runtime.engine.snapshot().session;
    const sessionId = snapshot?.sessionId ?? `session-${Date.now().toString(36)}`;
    const run = this.foregroundRun;
    if (run && !this.backgroundSessionRuns.has(sessionId)) {
      const backgroundRun: WebBackgroundSessionRun = {
        sessionId,
        title: snapshot?.title,
        reason,
        startedAt: Date.now(),
        engine: this.runtime.engine,
        abortController: this.activeAbortController ?? new AbortController(),
        promise: run,
      };
      this.backgroundSessionRuns.set(sessionId, backgroundRun);
      run.finally(() => {
        this.backgroundSessionRuns.delete(sessionId);
        this.suppressReattachedStreaming.delete(backgroundRun.engine);
        this.broadcastSync();
      }).catch(() => undefined);
    }
    this.activeAbortController = undefined;
    this.interruptArmed = false;
    this.queuedInput = undefined;
    this.queuedAttachments = undefined;
    this.pendingUserImageEchoIds = undefined;
    this.pendingUserImageEchoMessageId = undefined;
    this.busy = false;
    this.status = { ...this.status, phase: "ready", detail: undefined };
    return true;
  }

  private async reattachRunningSession(run: WebBackgroundSessionRun): Promise<void> {
    await this.detachRunningForeground("session switch");
    this.backgroundSessionRuns.delete(run.sessionId);
    this.runtime.engine = run.engine;
    activateSession(this.runtime);
    this.activeAbortController = run.abortController;
    this.interruptArmed = false;
    this.foregroundRun = run.promise;
    this.suppressReattachedStreaming.add(run.engine);
    await this.refreshSessionView();
    this.setBusy(true);
    this.setStatus({ ...this.status, phase: "running", detail: "working" });
  }

  private timedStatus(): UiStatus {
    const engine = this.runtime.engine;
    const records = (engine.getStatusTimingRecords ? engine.getStatusTimingRecords() : engine.getTimingRecords?.()) ?? [];
    if (records.length === 0) return this.status;
    const queryTiming = records.filter(record => record.kind === "query").at(-1);
    return { ...this.status, queryTiming,
      toolTimings: records.filter(record => record.kind === "tool" && record.runId === queryTiming?.runId) };
  }

  private reduce(event: AgentEvent): void {
    this.status = reduceStatus(this.status, event);
    if (event.type === "usage" && !event.provisional) this.runtime.usage.add(event.usage);
  }

  private finalizeLiveLine(id: number | undefined): void {
    if (id === undefined) return;
    const previous = this.lines.find(line => line.id === id);
    if (previous?.activity && ["generating", "queued", "running"].includes(previous.activity.phase)) {
      const activity: ToolActivity = { ...previous.activity, phase: previous.titleStatus === "success" ? "completed" : previous.titleStatus === "failure" ? "failed" : "interrupted" };
      this.lines = this.lines.map(line => line.id === id ? { ...line, activity } : line);
      this.queueDeltaOperation({ type: "line.patch", id, patch: { activity } });
    }
    this.lines = this.lines.map((line) => line.id === id ? { ...line, live: false } : line);
    this.queueDeltaOperation({ type: "line.patch", id, patch: { live: false } });
  }

  private finalizeThinkingLine(): void {
    const id = this.thinkingLineId;
    if (id === undefined) return;
    this.finalizeLiveLine(id);
    this.finalizedThinkingLineId = id;
    this.thinkingLineId = undefined;
  }

  private finalizeLiveToolLines(): void {
    for (const id of this.liveToolLineIds.values()) this.finalizeLiveLine(id);
    this.liveToolLineIds.clear();
  }

  private cancelLiveToolLines(reason: string): void {
    for (const id of this.liveToolLineIds.values()) {
      const line = this.lines.find((item) => item.id === id);
      if (line?.activity) this.patchLiveToolLine(line.toolUseId!, { activity: { ...line.activity, phase: "interrupted" } });
      const steps = (line?.toolStream?.steps ?? []).map((step) => step.status === "running" ? { ...step, status: "failed" as const, phase: "cancelled" } : step);
      this.lines = this.lines.map((item) => item.id === id ? { ...item, live: false, kind: "error", titleStatus: "failure", bodyTitle: reason, toolStream: { ...item.toolStream, phase: "cancelled", message: reason, steps } } : item);
      this.queueDeltaOperation({ type: "line.patch", id, patch: { live: false, kind: "error", titleStatus: "failure", bodyTitle: reason, toolStream: { ...line?.toolStream, phase: "cancelled", message: reason, steps } } });
    }
    this.liveToolLineIds.clear();
  }

  private patchLiveToolLine(toolUseId: string, patch: Partial<UiLine>): void {
    const id = this.liveToolLineIds.get(toolUseId);
    if (id === undefined) return;
    const line = this.lines.find((item) => item.id === id);
    if (!line) return;
    this.lines = this.lines.map((item) => item.id === id ? { ...item, ...patch } : item);
    this.queueDeltaOperation({ type: "line.patch", id, patch });
  }

  private applyToolProgress(event: Extract<AgentEvent, { type: "tool.progress" }>): void {
    const id = this.liveToolLineIds.get(event.toolUse.id);
    if (id === undefined) return;
    const line = this.lines.find((item) => item.id === id);
    if (!line) return;
    const progress = event.progress;
    const previousStream = line.toolStream ?? {};
    if (progress.sequence !== undefined && previousStream.sequence !== undefined && progress.sequence <= previousStream.sequence) return;
    const channel = progress.channel ?? inferToolStreamChannel(progress.data);
    const operation = progress.operation ?? (channel === "stdout" || channel === "stderr" ? "append" : "replace");
    const stream = { ...previousStream };
    stream.channel = channel;
    stream.phase = progress.phase;
    stream.sequence = progress.sequence ?? stream.sequence;
    if (progress.progress) {
      stream.current = progress.progress.current;
      stream.total = progress.progress.total;
      stream.unit = progress.progress.unit;
    }
    const terminalDelta = terminalOutputDelta(progress.data);
    const textDelta = toolStreamTextDelta(progress.data);
    if (terminalDelta) {
      // Ordered chunks alone carry live terminal output (interleaved stdout/stderr); every patch resends the
      // stream, so the text is not kept a second time per stream.
      const key = terminalDelta.stream === "stderr" ? "stderr" : "stdout";
      stream.chunks = appendToolStreamChunk(stream.chunks, progress.sequence, key, terminalDelta.text, operation, TERMINAL_STREAM_CHARS);
    } else if ((channel === "stdout" || channel === "stderr") && textDelta !== undefined) {
      stream[channel] = operation === "replace"
        ? trimToolStreamText(textDelta, 40_000)
        : appendToolStreamText(stream[channel], textDelta, 40_000);
      stream.chunks = appendToolStreamChunk(stream.chunks, progress.sequence, channel, textDelta, operation);
    } else if ((channel === "patch" || channel === "artifact") && textDelta !== undefined) {
      stream.output = operation === "replace"
        ? trimToolStreamText(textDelta, 40_000)
        : appendToolStreamText(stream.output, textDelta, 40_000);
      stream.chunks = appendToolStreamChunk(stream.chunks, progress.sequence, "output", textDelta, operation);
      stream.message = progress.message;
    } else if (channel === "item") {
      const key = progress.key || progress.phase || `step-${progress.sequence ?? Date.now()}`;
      const steps = [...(stream.steps ?? [])];
      const index = steps.findIndex((step) => step.key === key);
      if (operation === "remove") {
        if (index >= 0) steps.splice(index, 1);
      } else {
        const status = toolStreamStepStatus(progress.phase);
        const message = operation === "append" && index >= 0
          ? `${steps[index].message}${progress.message}`
          : progress.message;
        const stepToolName = childToolName(progress.data) ?? steps[index]?.toolName;
        const step: UiToolStreamStep = {
          key,
          message,
          toolName: stepToolName,
          toolLabel: stepToolName ? toolTitle(stepToolName, "running") : steps[index]?.toolLabel,
          status,
          phase: progress.phase,
          sequence: progress.sequence,
        };
        if (index >= 0) steps[index] = step;
        else steps.push(step);
      }
      stream.steps = steps.slice(-24);
      stream.message = progress.message;
    } else if (operation === "append") {
      stream.message = `${stream.message ?? ""}${progress.message}`;
    } else if (operation === "remove") {
      stream.message = undefined;
    } else {
      stream.message = progress.message;
    }
    const data = progress.data as Record<string, unknown> | undefined;
    const observation = data && typeof data.task_id === "string" && Number.isSafeInteger(data.run_generation)
      ? { ...line.observation, task_id: data.task_id, run_generation: data.run_generation }
      : data && typeof data.session_id === "string" && ["terminal.started","terminal.output.delta"].includes(String(data.type)) && ["terminal_run","terminal_control"].includes(event.toolUse.name)
        ? {...line.observation,session_id:data.session_id,status:"running"} : line.observation;
    this.patchLiveToolLine(event.toolUse.id, { toolStream: stream, observation });
  }

  private applyAvailableToolResult(event: Extract<AgentEvent, { type: "tool.result.available" }>): void {
    const liveLineId = this.liveToolLineIds.get(event.toolUse.id);
    if (liveLineId === undefined) return;
    const liveLine = this.lines.find((item) => item.id === liveLineId);
    if (!liveLine) return;
    let replacement: Omit<UiLine, "id"> | undefined;
    for (const message of event.messages) {
      renderToolResultMessage(message, (line, toolUseId) => {
        if (toolUseId === event.toolUse.id) replacement = line;
        return liveLineId;
      }, runtimeToolResultPresenter(this.runtime));
    }
    const steps = (liveLine.toolStream?.steps ?? []).map((step) => step.status === "running" ? { ...step, status: "unknown" as const } : step);
    if (replacement) {
      this.replaceLine(liveLineId, {
        ...replacement,
        live: false,
        presentationLevel: mergePresentationLevel(replacement.presentationLevel, liveLine.presentationLevel),
        agentComm: mergeAgentComm(replacement.agentComm, liveLine.agentComm),
        toolDisplay: mergeToolDisplays(replacement.toolDisplay, liveLine.toolDisplay),
        toolStream: { ...liveLine.toolStream, steps, message: liveLine.toolStream?.message },
      });
    } else {
      this.replaceLine(liveLineId, { live: false, titleStatus: event.ok ? "success" : "failure", toolStream: { ...liveLine.toolStream, steps } });
    }
  }

  private handleEvent(event: AgentEvent): void {
    if (event.type === "retrying" && event.resetOutput) {
      const drafts = new Set([this.assistantLineId, this.thinkingLineId, this.finalizedThinkingLineId, ...this.liveToolLineIds.values()]);
      this.lines = this.lines.filter(line => !drafts.has(line.id));
      this.assistantLineId = undefined;
      this.thinkingLineId = undefined;
      this.finalizedThinkingLineId = undefined;
      this.liveToolLineIds.clear();
    }
    // Model lifecycle defines membership only. The frontend owns the fixed
    // two-second playback and must not be interrupted by the next request.
    if (event.type === "state" && event.phase === "calling_model") this.previousTurnToolId = undefined;
    // End thinking before publishing the next operation, even for custom/legacy
    // gateways that did not emit an explicit boundary. Keep the text for history.
    const endsThinking = event.type === "thinking.done" || event.type === "assistant.output.done"
      || (event.type === "assistant.delta" && !!event.text)
      || (event.type === "message" && event.message.role === "assistant")
      || event.type === "tool_call.started" || event.type === "tool_call.input" || event.type === "tool_call.delta" || event.type === "tool_call.ready"
      || event.type === "tool.started" || event.type === "retrying" || event.type === "error" || event.type === "terminal"
      || (event.type === "state" && event.phase !== "thinking");
    if (endsThinking) this.reduce({ type: "thinking.done" });
    this.reduce(event);
    if (endsThinking) this.finalizeThinkingLine();
    if (event.type === "thinking.done") {
      this.broadcastSync();
      return;
    }
    if (event.type === "timing.updated") {
      if (event.timing.kind === "tool") {
        const line = this.lines.find(item => item.timing?.id === event.timing.id)
          ?? this.lines.find(item => item.id === this.liveToolLineIds.get(event.timing.toolUseId!));
        if (line) {
          const activity=line.activity && event.timing.status === "running" ? {...line.activity,phase:"running" as const} : line.activity;
          this.lines = this.lines.map(item => item.id === line.id ? { ...item, timing: event.timing,activity } : item);
          this.queueDeltaOperation({ type: "line.patch", id: line.id, patch: { timing: event.timing,activity } });
        }
      }
      this.queueDeltaStatus();
      return;
    }
    if(event.type === "message" && event.message.metadata?.loadedImages === true && typeof event.message.metadata.sourceToolUseId === "string") {
      renderObservedImages(event.message,line=>this.append(line));
      return;
    }
    if (event.type === "message" && this.matchesPendingUserImageEcho(event.message)) {
      const messageId = this.pendingUserImageEchoMessageId;
      this.pendingUserImageEchoIds = undefined;
      this.pendingUserImageEchoMessageId = undefined;
      renderMessageImages(event.message, (line) => this.append(line), messageId);
      this.broadcastSync();
      return;
    }
    if (event.type === "tool_call.started" || event.type === "tool_call.input") {
      let id=this.liveToolLineIds.get(event.callId);
      let previous=this.lines.find(line=>line.id===id);
      const name=event.name||previous?.toolName||"tool";
      if(id===undefined){
        const activity:ToolActivity={phase:"generating",input:{}};
        id=this.append({...formatToolUse({id:event.callId,name,input:{}}),activity,live:true});
        this.liveToolLineIds.set(event.callId,id);
        previous=this.lines.find(line=>line.id===id);
      }
      if(previous?.toolName!==name && name!=="tool")this.patchLiveToolLine(event.callId,{toolName:name,title:toolTitle(name,"running"),toolPresentation:toolPresentationForSource(name)});
      if(event.type === "tool_call.input"){
        const activity:ToolActivity={phase:"generating",input:applyToolInputChanges(previous?.activity?.input||{},event.changes),truncated:event.truncated};
        this.lines=this.lines.map(line=>line.id===id?{...line,activity}:line);
        this.queueDeltaOperation({type:"line.activity.input",id,changes:event.changes,truncated:event.truncated});
      }
      this.queueDeltaStatus();
      return;
    }
    if(event.type === "tool_call.ready") {
      const patch={...formatToolUse(event.toolUse),activity:toolActivity(event.toolUse.input,"queued"),live:true};
      if(this.liveToolLineIds.has(event.toolUse.id))this.patchLiveToolLine(event.toolUse.id,patch);
      else this.liveToolLineIds.set(event.toolUse.id,this.append(patch));
      return;
    }
    if(event.type === "context.compaction.delta") { this.queueDeltaStatus(); return; }
    if(event.type === "tool_call.delta") { this.queueDeltaStatus(); return; }
    if (event.type === "context.compacted") {
      this.appendCompaction(event.compaction);
      return;
    }
    if (event.type === "fast-mode.fallback") {
      this.broadcastSync();
      for (const subscriber of this.subscribers) this.send(subscriber, "fast-mode.fallback", { revision: event.revision, sessionId: this.runtime.engine.snapshot().session?.sessionId });
      return;
    }
    // Every failed attempt shows its reason exactly like the final error line.
    if (event.type === "retrying") this.append({ kind: "error", text: event.error.message });
    if (event.type === "state" || event.type === "context.metrics" || event.type === "usage" || event.type === "retrying") {
      this.broadcastSync();
      return;
    }
    if (event.type === "assistant.output.done") {
      this.queueDeltaStatus();
      return;
    }
    if (event.type === "assistant.delta") {
      this.finalizeThinkingLine();
      const id = this.assistantLineId ?? this.append({ kind: "assistant", text: "", live: true }, true);
      this.assistantLineId = id;
      this.appendLineText(id, event.text);
      return;
    }
    if (event.type === "thinking.delta") {
      if (!event.text) return;
      const id = this.thinkingLineId ?? this.finalizedThinkingLineId ?? this.append(thinkingLine("", true), true);
      // Responses may deliver several summary parts with their own done frames.
      // Reusing the row must reactivate it only while the next part is arriving.
      if (this.thinkingLineId === undefined && this.finalizedThinkingLineId !== undefined) {
        this.lines = this.lines.map(line => line.id === id ? { ...line, live: true } : line);
        this.queueDeltaOperation({ type: "line.patch", id, patch: { live: true } });
      }
      this.thinkingLineId = id;
      this.finalizedThinkingLineId = undefined;
      this.appendLineText(id, event.text);
      return;
    }
    if (event.type === "tool.progress") {
      this.applyToolProgress(event);
      return;
    }
    if (event.type === "tool.result.available") {
      this.applyAvailableToolResult(event);
      return;
    }
    if (event.type === "tool.batch.completed") {
      this.broadcastSync();
      return;
    }
    if (event.type === "message") {
      if (event.message.isMeta === true) {
        renderTaskNotification(event.message, (line) => this.append(line));
        return;
      }
      let replacedStreamingContent = false;
      if (event.message.role === "assistant" && this.assistantLineId !== undefined) {
        const text = assistantText(event.message);
        if (text !== undefined) {
          this.replaceLineText(this.assistantLineId, text);
          this.finalizeLiveLine(this.assistantLineId);
          this.assistantLineId = undefined;
          replacedStreamingContent = true;
        }
      }
      const thinkingId = this.thinkingLineId ?? this.finalizedThinkingLineId;
      if (event.message.role === "assistant" && thinkingId !== undefined) {
        const text = thinkingText(event.message);
        if (text !== undefined) {
          this.replaceLineText(thinkingId, text);
          this.finalizeLiveLine(thinkingId);
          this.thinkingLineId = undefined;
          this.finalizedThinkingLineId = undefined;
          replacedStreamingContent = true;
        }
      }
      if (replacedStreamingContent) {
        renderMessageImages(event.message, (line) => this.append(line));
        this.broadcastSync();
        return;
      }
      if (event.message.role === "tool_result") {
        renderToolResultMessage(event.message, (line, toolUseId) => {
          const liveLineId = this.liveToolLineIds.get(toolUseId);
          if (liveLineId === undefined) {
            const existing = this.lines.find((item) => item.toolUseId === toolUseId);
            if (existing) {
              this.replaceLine(existing.id, { ...line, toolStream: existing.toolStream, presentationLevel: mergePresentationLevel(line.presentationLevel, existing.presentationLevel), agentComm: mergeAgentComm(line.agentComm, existing.agentComm), toolDisplay: mergeToolDisplays(line.toolDisplay, existing.toolDisplay) });
              return existing.id;
            }
            return this.append(line);
          }
          const liveLine = this.lines.find((item) => item.id === liveLineId);
          this.replaceLine(liveLineId, { ...line, toolStream: liveLine?.toolStream, presentationLevel: mergePresentationLevel(line.presentationLevel, liveLine?.presentationLevel), agentComm: mergeAgentComm(line.agentComm, liveLine?.agentComm), toolDisplay: mergeToolDisplays(line.toolDisplay, liveLine?.toolDisplay) });
          this.liveToolLineIds.delete(toolUseId);
          return liveLineId;
        }, runtimeToolResultPresenter(this.runtime));
        renderMessageImages(event.message, (line) => this.append(line));
        return;
      }
      if (event.message.role !== "assistant") {
        this.finalizeLiveLine(this.assistantLineId);
        this.finalizeThinkingLine();
        this.assistantLineId = undefined;
      }
      const rendered = renderMessage(event.message, (line) => this.append(line), this.assistantLineId);
      if (rendered && event.message.role === "assistant") {
        this.finalizeLiveLine(this.assistantLineId);
        this.finalizeThinkingLine();
        this.assistantLineId = undefined;
      }
      this.broadcastSync();
      return;
    }
    if (event.type === "tool.started") {
      this.finalizeLiveLine(this.assistantLineId);
      this.finalizeThinkingLine();
      this.assistantLineId = undefined;
      const patch = { ...formatToolUse(event.toolUse),  activity:toolActivity(event.toolUse.input,"queued"), live: true };
      const existing = this.liveToolLineIds.get(event.toolUse.id);
      if (existing === undefined) this.liveToolLineIds.set(event.toolUse.id, this.append(patch));
      else this.patchLiveToolLine(event.toolUse.id, patch);
      return;
    }
    if (event.type === "tool.finished") {
      const id = this.liveToolLineIds.get(event.toolUse.id);
      if (id !== undefined) this.finalizeLiveLine(id);
      return;
    }
    if (event.type === "terminal") {
      this.finalizeLiveLine(this.assistantLineId);
      this.finalizeThinkingLine();
      this.finalizeLiveToolLines();
      this.assistantLineId = undefined;
      this.broadcastSync();
      return;
    }
    if (event.type === "error") this.append({ kind: "error", text: event.error.message });
  }

  private matchesPendingUserImageEcho(message: Message): boolean {
    const pending = this.pendingUserImageEchoIds;
    if (!pending?.length || message.role !== "user") return false;
    const imageIds = message.blocks
      .filter((block): block is Extract<MessageBlock, { type: "image" }> => block.type === "image" && typeof block.imageId === "string")
      .map((block) => block.imageId as string);
    return imageIds.length === pending.length && imageIds.every((imageId, index) => imageId === pending[index]);
  }

  private async handleCommandOrPrompt(text: string, attachments: WebAttachmentPayload[] = [], continuationOnly = false): Promise<void> {
    const command: ReturnType<typeof parseReplCommand> = this.replCommandsEnabled ? parseReplCommand(text) : { type: "input", text };
    if (command.type === "exit") {
      this.append(systemLine("neo web server is still running. Close this tab or stop the server process with Ctrl+C."));
      return;
    }
    if (command.type === "help") return void this.append(systemLine(helpText, EXPANDED_SUMMARY_MAX_LINES));
    if (command.type === "cost") return void this.append({ kind: "system", text: formatUsageTotals(this.runtime.usage.snapshot()), previewStyle: "summary" });
    if (command.type === "reset") {
      this.runtime.engine.reset();
      activateSession(this.runtime);
      this.runtime.usage.reset();
      this.status = await resetStatus(this.runtime);
      this.append(systemLine("transcript reset"));
      this.publishRuntimeContext();
      return;
    }
    if (command.type === "state") {
      const contextMetrics = await this.runtime.engine.contextMetrics();
      this.append(systemLine(formatReplData({ ...this.runtime.engine.snapshot(), contextMetrics, communicationLog: this.runtime.communicationLogger.snapshot() }, 12000), EXPANDED_SUMMARY_MAX_LINES));
      return;
    }
    if (command.type === "new") {
      await this.newSession();
      return;
    }
    if (command.type === "sessions") {
      const sessions = await this.runtime.engine.listSessions(30);
      void sessions;
      if (sessions.length === 0) this.append(systemLine("No saved sessions found."));
      this.broadcastSync();
      return;
    }
    if (command.type === "export") {
      this.setBusy(true);
      this.setStatus({ ...this.status, phase: "running", detail: "exporting session", activityTick: this.status.activityTick + 1 });
      try {
        this.append(await handleExportCommand(command.path, this.runtime));
      } finally {
        this.setBusy(false);
        this.setStatus({ ...this.status, phase: "ready", detail: undefined, activityTick: this.status.activityTick + 1 });
      }
      return;
    }
    if (command.type === "env") {
      const envDirectory = path.dirname(this.runtime.envPath);
      try {
        await fs.mkdir(envDirectory, { recursive: true });
        await openDirectory(envDirectory);
        this.append({ kind: "system", title: "System", text: `Opened env directory: ${envDirectory}`, format: "plain", previewStyle: "summary" });
      } catch (error) {
        this.append({ kind: "error", text: `Failed to open env directory ${envDirectory}: ${error instanceof Error ? error.message : String(error)}`, format: "plain" });
      }
      return;
    }
    if (command.type === "log") {
      await handleLogCommand(command, this.runtime, (line) => this.append(line));
      return;
    }
    if (command.type === "compact" || command.type === "pure") {
      await this.runCompaction(command.type);
      return;
    }
    if (command.type === "login") {
      this.broadcastSync();
      return;
    }
    if (command.type === "model") {
      this.append(await this.modelCommand(command));
      return;
    }
    if (command.type === "skill") {
      this.append({ kind: "error", text: "/skill is currently available in the interactive REPL only." });
      return;
    }
    if (command.type === "secret") {
      this.append({ kind: "error", text: "/secret is currently available in the interactive REPL only." });
      return;
    }
    if (this.replCommandsEnabled && text.trimStart().startsWith("/")) {
      this.append({ kind: "error", text: `Unknown or incomplete command: ${text.trim()}\nType /help for commands.` });
      return;
    }

    return this.runEngineTurn(command.text, attachments, continuationOnly ? "continue" : "prompt");
  }

  /** One engine turn: a user prompt, a continuation of a paused/interrupted run, or a subagent wake. */
  private async runEngineTurn(text: string, attachments: WebAttachmentPayload[], mode: "prompt" | "continue" | "wake", agenda?: SystemWake, acknowledgeWake?: () => void): Promise<void> {
    const continuationOnly = mode !== "prompt";
    const promptPayload = agenda ? { text: "", displayText: "", blocks: undefined } : await buildWebPromptPayload(text, attachments, this.runtime.engine.getWorkspacePaths()[0] ?? process.cwd());
    const optimisticMessageId = `web-user-${this.lineId + 1}`;
    if (!continuationOnly) this.append({ kind: "user", text: promptPayload.displayText, messageId: optimisticMessageId });
    const optimisticImageIds = (promptPayload.blocks ?? [])
      .filter((block): block is Extract<MessageBlock, { type: "image" }> => block.type === "image" && typeof block.imageId === "string")
      .map((block) => block.imageId as string);
    this.pendingUserImageEchoIds = optimisticImageIds.length ? optimisticImageIds : undefined;
    this.pendingUserImageEchoMessageId = optimisticImageIds.length ? optimisticMessageId : undefined;
    const runToken = ++this.foregroundRunToken;
    const abortController = new AbortController();
    this.activeAbortController = abortController;
    this.interruptArmed = false;
    this.setBusy(true);
    this.setStatus({ ...this.status, phase: "running", detail: "working", modelOutput: undefined, usage: undefined, streamedOutputTokens: 0, inputTokenUpdatedAt: undefined, outputTokenUpdatedAt: undefined, retryCooldownUntil: undefined });
    const engine = this.runtime.engine;
    try {
      const options = {
        abortSignal: abortController.signal,
        blocks: promptPayload.blocks,
        displayText: promptPayload.displayText,
        stopAfterTurn: () => this.queuedInput !== undefined,
      };
      const stream = agenda ? engine.systemWake(agenda, { ...options, acknowledgeWake }) : mode === "wake" ? engine.wakeForTaskNotifications(options)
        : continuationOnly ? engine.continueExecution(options) : engine.sendUserText(promptPayload.text, options);
      let attachedDisplay = false;
      for await (const event of stream) {
        if (!attachedDisplay && attachments.length && !continuationOnly && this.runtime.engine === engine) {
          const storedMessage = await engine.findDisplayMessageAsync(message => message.role === "user" && !message.isMeta);
          const stored = storedMessage ? { type: "message" as const, message: storedMessage } : undefined;
          const optimistic = this.lines.find(line => line.messageId === optimisticMessageId);
          if (stored?.type === "message" && optimistic) {
            this.replaceLine(optimistic.id, { messageId: stored.message.id, files: messageFileAttachments(stored.message) });
            renderMessageImages(stored.message, line => this.append(line));
            attachedDisplay = true;
          }
        }
        if (this.foregroundRunToken !== runToken) continue;
        if (this.runtime.engine !== engine) continue;
        if (this.suppressReattachedStreaming.has(engine)) {
          if (event.type === "message" || event.type === "terminal" || event.type === "error" || event.type === "context.metrics" || event.type === "usage" || event.type === "timing.updated" || event.type === "fast-mode.fallback") {
            if (event.type === "message" || event.type === "terminal" || event.type === "error") this.suppressReattachedStreaming.delete(engine);
            this.handleEvent(event);
          }
          continue;
        }
        this.handleEvent(event);
      }
    } catch (error) {
      if (this.foregroundRunToken === runToken && this.runtime.engine === engine) {
        this.finalizeForegroundView();
        this.append({ kind: "error", text: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      this.demoSessions.get(engine)?.backend.stop();
      if (this.foregroundRunToken !== runToken) return;
      if (this.runtime.engine !== engine) return;
      if (this.activeAbortController === abortController) this.activeAbortController = undefined;
      this.interruptArmed = false;
      this.finalizeForegroundView();
      this.pendingUserImageEchoIds = undefined;
      this.pendingUserImageEchoMessageId = undefined;
      if (engine.getExecutionState?.()?.status === "interrupted") {
        this.setBusy(false);
        this.setStatus({ ...this.status, phase: "ready", detail: "interrupted", retryCooldownUntil: undefined });
        return;
      }
      const queuedText = this.queuedInput;
      const queuedAttach = this.queuedAttachments;
      this.queuedInput = undefined;
      this.queuedAttachments = undefined;
      if (queuedText !== undefined) {
        this.startRun(queuedText, queuedAttach ?? []);
        this.broadcastSync();
      } else {
        this.setBusy(false);
        this.setStatus({ ...this.status, phase: "ready", detail: undefined, inputTokenUpdatedAt: undefined, outputTokenUpdatedAt: undefined, retryCooldownUntil: undefined });
        this.broadcastSync();
      }
    }
  }

  private async runCompaction(type: "compact" | "pure"): Promise<void> {
    const runToken = ++this.foregroundRunToken;
    const abortController = new AbortController();
    this.activeAbortController = abortController;
    this.interruptArmed = false;
    this.setBusy(true);
    this.setStatus({ ...this.status, phase: "compacting", compactionText: "", detail: type === "compact" ? "manual compact" : "pure compact", activityTick: this.status.activityTick + 1 });
    try {
      const result = type === "compact"
        ? await this.runtime.engine.compact({ abortSignal: abortController.signal, onCompactionDelta: text => {
          if (this.foregroundRunToken === runToken && !abortController.signal.aborted) this.handleEvent({ type: "context.compaction.delta", text });
        } })
        : await this.runtime.engine.pureCompact({ abortSignal: abortController.signal });
      if (this.foregroundRunToken !== runToken) return;
      const metrics = await this.runtime.engine.contextMetrics();
      if (this.foregroundRunToken !== runToken) return;
      if (result.report) this.appendCompaction(result.report);
      else this.append(systemLine(type === "compact" ? formatManualCompaction(result) : formatPureCompaction(result)));
      this.handleEvent({ type: "context.metrics", metrics });
    } catch (error) {
      if (this.foregroundRunToken === runToken) this.append({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      if (this.foregroundRunToken !== runToken) return;
      if (this.activeAbortController === abortController) this.activeAbortController = undefined;
      this.interruptArmed = false;
      this.setBusy(false);
      this.setStatus({ ...this.status, phase: "ready", detail: undefined, activityTick: this.status.activityTick + 1 });
    }
  }

  private send(subscriber: WebSubscriber, event: string, data: unknown): void {
    const observer = subscriber.observer;
    if (observer && observer.repl !== this && (event === "delta" || event === "sync")) {
      // The owner's line deltas belong to the owner view; its syncs carry the observed view instead.
      if (event === "sync") observer.repl.sendSubscriberSnapshot(subscriber, this.observedSnapshot(observer, data as ReturnType<WebRepl["snapshot"]>));
      return;
    }
    if (subscriber.blocked) {
      if (event === "client.reload") subscriber.pendingClientReload = data as WebClientReloadPayload;
      else if (event === "fast-mode.fallback") subscriber.pendingFastModeFallback = data as WebSubscriber["pendingFastModeFallback"];
      else if (event === "runtime.context") subscriber.needsRuntimeContext = true;
      else if (event === "butler.changed") subscriber.needsButlerRefresh = true;
      else subscriber.needsSync = true;
      return;
    }
    const eventId = ++this.eventSequence;
    const frame = `id: ${eventId}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    if (subscriber.response.write(frame)) return;
    subscriber.blocked = true;
    subscriber.response.once("drain", () => {
      subscriber.blocked = false;
      if (subscriber.response.destroyed) return;
      if (subscriber.pendingClientReload) {
        const payload = subscriber.pendingClientReload;
        subscriber.pendingClientReload = undefined;
        this.send(subscriber, "client.reload", payload);
      }
      if (subscriber.needsSync) {
        subscriber.needsSync = false;
        this.sendSubscriberSnapshot(subscriber, this.snapshot(false));
      }
      if (subscriber.pendingFastModeFallback) {
        const payload = subscriber.pendingFastModeFallback;
        subscriber.pendingFastModeFallback = undefined;
        this.send(subscriber, "fast-mode.fallback", payload);
      }
      if (subscriber.needsButlerRefresh) {
        subscriber.needsButlerRefresh = false;
        this.send(subscriber, "butler.changed", {});
      }
      if (subscriber.needsRuntimeContext) {
        subscriber.needsRuntimeContext = false;
        this.publishRuntimeContext([subscriber]);
      }
    });
  }

  private async buildRuntimeContext(revision: number): Promise<WebRuntimeContextPayload> {
    const snapshot = await this.runtime.engine.promptExportSnapshot();
    return createWebRuntimeContextPayload(snapshot, {
      revision,
      sessionId: this.runtime.engine.snapshot().session?.sessionId,
      toolPresentations: Object.fromEntries((this.runtime.toolSupport?.catalog ?? []).map((tool) => [tool.name, tool.presentation])),
    });
  }

  /**
   * targets: these viewers need the current context (cached copy now, or the next build).
   * No targets: the context changed; every viewer receives the next build.
   */
  private publishRuntimeContext(targets?: WebSubscriber[]): void {
    if (this.deletingSession) return;
    if (targets) {
      const cached = this.currentRuntimeContext();
      for (const subscriber of targets) {
        if (cached) this.sendRuntimeContext(subscriber, "runtime.context", cached);
        else this.runtimeContextWaiting.add(subscriber);
      }
      if (!cached) { this.runtimeContextStale = true; this.requestRuntimeContextBuild(); }
      return;
    }
    this.runtimeContextStale = true;
    this.runtimeContextBroadcast = true;
    this.requestRuntimeContextBuild();
  }

  /** The cached payload, only if it belongs to the session shown now. */
  private currentRuntimeContext(): WebRuntimeContextPayload | undefined {
    const cached = this.runtimeContextCache;
    return cached && cached.sessionId === this.runtime.engine.snapshot().session?.sessionId ? cached : undefined;
  }

  private requestRuntimeContextBuild(): void {
    if (this.runtimeContextBuild) return; // the running builder loops while anything is still stale
    this.runtimeContextBuild = (async () => {
      while (this.runtimeContextStale && !this.deletingSession) {
        this.runtimeContextStale = false;
        const broadcast = this.runtimeContextBroadcast;
        this.runtimeContextBroadcast = false;
        const waiting = [...this.runtimeContextWaiting];
        this.runtimeContextWaiting.clear();
        // Broadcast recipients are taken when the build finishes: a viewer that joined meanwhile was served the
        // previous cached copy and must still receive this newer one.
        const recipients = () => broadcast ? [...new Set([...this.subscribers, ...waiting])] : waiting;
        try {
          const payload = await this.buildRuntimeContext(++this.runtimeContextRevision);
          this.runtimeContextCache = payload;
          for (const subscriber of recipients()) this.sendRuntimeContext(subscriber, "runtime.context", payload);
        } catch (error) {
          const payload = { protocolVersion: 1, message: error instanceof Error ? error.message : String(error) };
          for (const subscriber of recipients()) this.sendRuntimeContext(subscriber, "runtime.context.error", payload);
        }
      }
    })().finally(() => {
      this.runtimeContextBuild = undefined;
      // A change requested after the loop's last check starts the next build.
      if (this.runtimeContextStale && !this.deletingSession) this.requestRuntimeContextBuild();
    });
  }

  private async runtimeContextIdle(): Promise<void> {
    while (this.runtimeContextBuild) await this.runtimeContextBuild;
  }

  private sendRuntimeContext(subscriber: WebSubscriber, event: "runtime.context" | "runtime.context.error", payload: unknown): void {
    if (!subscriber.response.destroyed && this.subscribers.has(subscriber)) this.send(subscriber, event, payload);
  }

  private broadcastDelta(operation: WebLineOperation): void {
    this.queueDeltaOperation(operation);
  }

  /** Names subagents in communication lines; an observer repl uses the owner's tasks and names itself. */
  agentPeers: () => AgentPeers = () => ({ index: agentPeerIndex(sessionAgentTasks(this.runtime)) });

  /** A line as it leaves the process: redacted, with the other side of any agent communication named. */
  displayLine<T extends { toolError?: string; agentComm?: UiAgentComm }>(line: T, peers: () => AgentPeers = lazyPeers(this.agentPeers)): T {
    return redactDisplayLine(line, this.runtime.engine, peers);
  }

  private queueDeltaOperation(operation: WebLineOperation): void {
    if (operation.type === "line.append") operation = { ...operation, line: this.displayLine(operation.line) };
    if (operation.type === "line.patch") operation = { ...operation, patch: this.displayLine(operation.patch) };
    this.pendingDeltaOperations.push(operation);
    this.scheduleDeltaFlush();
  }

  private queueDeltaStatus(): void {
    this.pendingDeltaStatus = true;
    this.scheduleDeltaFlush();
  }

  private scheduleDeltaFlush(): void {
    if (this.pendingDeltaTimer) return;
    this.pendingDeltaTimer = setTimeout(() => this.flushDeltaOperations(), 25);
    this.pendingDeltaTimer.unref?.();
  }

  private flushDeltaOperations(): void {
    this.pendingDeltaTimer = undefined;
    if (this.pendingDeltaOperations.length === 0 && !this.pendingDeltaStatus) return;
    const pending = this.pendingDeltaOperations;
    const operations = compactLineOperations(pending);
    this.pendingDeltaOperations = [];
    this.pendingDeltaStatus = false;
    const payload: WebDeltaPayload = {
      protocolVersion: 2,
      sessionId: this.runtime.engine.snapshot().session?.sessionId,
      operations,
      status: this.timedStatus(),
    };
    for (const subscriber of this.subscribers) {
      if (subscriber.observer && subscriber.observer.repl !== this) continue;
      const offset = subscriber.snapshotDeltaOffset ?? 0;
      subscriber.snapshotDeltaOffset = undefined;
      // Text appends are not idempotent: skip operations its own snapshot already contains.
      this.send(subscriber, "delta", offset > 0 ? { ...payload, operations: compactLineOperations(pending.slice(offset)) } : payload);
    }
  }

  private discardPendingDeltaOperations(): void {
    if (this.pendingDeltaTimer) clearTimeout(this.pendingDeltaTimer);
    this.pendingDeltaTimer = undefined;
    this.pendingDeltaOperations = [];
    this.pendingDeltaStatus = false;
    for (const subscriber of this.subscribers) if (!subscriber.observer || subscriber.observer.repl === this) subscriber.snapshotDeltaOffset = undefined;
  }

  /** Snapshot for one subscriber; it already includes every currently queued delta operation. */
  private sendSubscriberSnapshot(subscriber: WebSubscriber, snapshot: ReturnType<WebRepl["snapshot"]>): void {
    subscriber.snapshotDeltaOffset = this.pendingDeltaOperations.length;
    this.send(subscriber, "sync", snapshot);
  }

  private dropInactiveTerminalOutput(): void {
    for (const sessionId of this.pendingTerminalOutput.keys()) {
      if (!this.runtime.execProcessManager.isBackgroundRunning(sessionId)) this.pendingTerminalOutput.delete(sessionId);
    }
  }

  private queueTerminalOutput(delta: ExecProcessOutputDelta): void {
    const ownerSessionId = this.runtime.engine.snapshot().session?.sessionId;
    if (!this.subscribers.size || !ownerSessionId || delta.ownerSessionId !== ownerSessionId) return;
    // Invalidation only. The reader owns independent stream cursors; SSE is not a full-output source.
    this.pendingTerminalOutput.set(delta.sessionId, { ownerSessionId });
    if (this.terminalOutputTimer) return;
    this.terminalOutputTimer = setTimeout(() => this.flushTerminalOutput(), TERMINAL_OUTPUT_FLUSH_MS);
    this.terminalOutputTimer.unref?.();
  }

  private flushTerminalOutput(): void {
    this.terminalOutputTimer = undefined;
    const ownerSessionId = this.runtime.engine.snapshot().session?.sessionId;
    const updates = [...this.pendingTerminalOutput.entries()].filter(([, output]) => output.ownerSessionId === ownerSessionId).map(([sessionId, output]) => ({ sessionId, ...output, invalidated: true }));
    this.pendingTerminalOutput.clear();
    if (updates.length) for (const subscriber of this.subscribers) this.send(subscriber, "terminal.output", { updates });
  }

  private broadcastSync(): void {
    if (this.deletingSession) return;
    this.discardPendingDeltaOperations();
    const payload = this.snapshot(false);
    for (const subscriber of this.subscribers) this.send(subscriber, "sync", payload);
  }
}

function appendBoundedText(current: string, incoming: string, limit: number): string {
  const combined = current + incoming;
  return combined.length <= limit ? combined : combined.slice(-limit);
}

export function compactLineOperations(operations: WebLineOperation[]): WebLineOperation[] {
  const compacted: WebLineOperation[] = [];
  for (const operation of operations) {
    const previous = compacted.at(-1);
    if (operation.type === "line.text.append" && previous?.type === "line.text.append" && previous.id === operation.id) {
      previous.text += operation.text;
      continue;
    }
    if(operation.type === "line.activity.input" && previous?.type === "line.activity.input" && previous.id === operation.id) {
      previous.changes.push(...operation.changes);previous.truncated=operation.truncated;continue;
    }
    if (operation.type === "line.patch" && previous?.type === "line.patch" && previous.id === operation.id) {
      previous.patch = { ...previous.patch, ...operation.patch };
      continue;
    }
    compacted.push(operation.type === "line.patch" ? { ...operation, patch: { ...operation.patch } } : operation.type === "line.activity.input" ? {...operation,changes:[...operation.changes]} : { ...operation });
  }
  return compacted;
}

function reqKeepAlive(res: ServerResponse): void {
  const timer = setInterval(() => res.write(": keep-alive\n\n"), 25_000);
  timer.unref?.();
  res.on("close", () => clearInterval(timer));
}

/** Embed runtime HTTP routes behind an application's own authentication/authorization layer. */
export async function handleWebRequest(req: IncomingMessage, res: ServerResponse, router: WebRuntimeRouter): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  try {
    if (req.method === "GET" && url.pathname === "/") return sendHtml(res, WEB_HTML);
    if (req.method === "GET" && url.pathname === "/vendor/marked.esm.js") return sendFile(res, markedAssetPath, "text/javascript; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/vendor/highlight.min.js") return sendFile(res, highlightAssetPath, "text/javascript; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/vendor/highlight-theme.css") return sendFile(res, highlightThemeAssetPath, "text/css; charset=utf-8");
    if (url.pathname === "/api/prompt-config") return handlePromptConfigRequest(req, res);
    if (req.method === "GET" && url.pathname === "/api/butler/overview") {
      const id = optionalSearchParam(url, "sessionId");
      if (!id) return sendJson(res, { error: "sessionId is required." }, 400);
      const data = await router.butlerOverview(id);
      return data ? sendJson(res, data) : sendJson(res, { error: "Butler session not found." }, 404);
    }
    if (req.method === "GET" && url.pathname === "/api/butler/events") {
      const id = optionalSearchParam(url, "sessionId");
      return id ? await router.subscribeButlerEvents(res, id) : sendJson(res, { error: "sessionId is required." }, 400);
    }
    if (req.method === "POST" && url.pathname === "/api/butler/cancel") {
      if (url.searchParams.has("observe")) return sendJson(res, { error: "Observer views are read-only." }, 409);
      const body = await readJsonBody<{ wakeId?: string }>(req);
      if (!body || Object.keys(body).some(k => k !== "wakeId") || typeof body.wakeId !== "string") return sendJson(res, { error: "Expected wakeId." }, 400);
      const receipt = router.cancelButlerAlarm(body.wakeId);
      return receipt ? sendJson(res, { ok: true, ...receipt }) : sendJson(res, { error: "Active alarm not found." }, 404);
    }
    if (req.method === "GET" && url.pathname === "/api/client-info") return sendJson(res, router.clientInfo());
    if (req.method === "POST" && url.pathname === "/api/client-reload") {
      const body = await readJsonBody<{ clearCache?: boolean; reason?: string }>(req);
      return sendJson(res, await router.requestClientReload(body));
    }
    if (["/api/tool-call-detail", "/api/terminal-output", "/api/compaction-detail"].includes(url.pathname) && !allowToolDetailRequest(req.headers.origin, req.headers.host, req.headers["sec-fetch-site"] as string | undefined)) {
      return sendJson(res, { error: "详情访问被拒绝" }, 403);
    }
    if (req.method === "GET" && url.pathname === "/api/sessions/running") return sendJson(res, { runningSessionIds: await router.runningSessionIds(), liveSessionIds: router.liveSessionIds() });
    const scope = webRuntimeScopeFromUrl(url);
    if (req.method === "POST" && url.pathname === "/api/sessions/delete") {
      const body = await readJsonBody<{ sessionId?: string; stop?: boolean }>(req);
      return sendJson(res, await router.deleteSession(scope, String(body.sessionId ?? ""), { stop: body.stop === true }));
    }
    if (req.method === "POST" && url.pathname === "/api/sessions/delete-batch") {
      const body = await readJsonBody<WebSessionBatchDeleteRequest>(req);
      return sendJson(res, await router.deleteSessions(scope, body && typeof body === "object" ? body : {}));
    }
    if (req.method === "POST" && url.pathname === "/api/sessions/rename") {
      if (optionalSearchParam(url, "observe")) return sendJson(res, { error: "Observer views are read-only." }, 409);
      const body = await readJsonBody<{ sessionId?: string; title?: unknown }>(req);
      return sendJson(res, await router.renameSession(scope, String(body.sessionId ?? ""), body.title ?? null));
    }
    if (req.method === "POST" && url.pathname === "/api/sessions/new") {
      if (optionalSearchParam(url, "observe")) return sendJson(res, { error: "Observer views are read-only." }, 409);
      const body = await readJsonBody<{ mode?: unknown; project?: unknown }>(req);
      if (body?.mode === "butler") return sendJson(res, await router.createButler(scope));
      if (body?.mode !== undefined) return sendJson(res, { error: "Invalid session mode." }, 400);
      return sendJson(res, await router.selectSession(scope, undefined, body?.project !== undefined && body.project !== null ? { project: body.project } : {}));
    }
    if (req.method === "POST" && url.pathname === "/api/sessions/move") {
      if (optionalSearchParam(url, "observe")) return sendJson(res, { error: "Observer views are read-only." }, 409);
      const body = await readJsonBody<{ sessionId?: unknown; project?: unknown }>(req);
      return sendJson(res, await router.moveSession(scope, typeof body?.sessionId === "string" ? body.sessionId : "", body && "project" in body ? body.project : undefined));
    }
    if (req.method === "GET" && url.pathname === "/api/projects") return sendJson(res, await router.projectAction(scope, "list"));
    const projectAction = req.method === "POST" ? ({ "/api/projects": "save", "/api/projects/rename": "rename", "/api/projects/remove": "remove" } as const)[url.pathname as "/api/projects"] : undefined;
    if (projectAction) {
      if (optionalSearchParam(url, "observe")) return sendJson(res, { error: "Observer views are read-only." }, 409);
      const body = await readJsonBody<{ path?: unknown; name?: unknown }>(req);
      return sendJson(res, await router.projectAction(scope, projectAction, body && typeof body === "object" ? body : {}));
    }
    const repl = await router.get(scope);
    const observeTaskId = optionalSearchParam(url, "observe");
    // Observing a subagent is read-only: nothing may be written to the owner session through that view.
    if (observeTaskId && req.method !== "GET") return sendJson(res, { error: "观察子代理时为只读" }, 409);
    if (req.method === "GET" && url.pathname === "/events") return repl.subscribe(res, router.clientInfo(), observeTaskId, url.searchParams.get("butlerEvents") === "1");
    if (req.method === "GET" && url.pathname === "/api/tool-call-detail") {
      res.setHeader("Cache-Control", "no-store");
      const detail = await repl.toolCallDetail(url.searchParams.get("sessionId") ?? "", url.searchParams.get("toolUseId") ?? "", url.searchParams.get("messageId") ?? undefined, observeTaskId);
      if (!detail) return sendJson(res, { error: "调用详情不可获取或无权访问" }, 404);
      return sendJson(res, detail);
    }
    if (req.method === "GET" && url.pathname === "/api/compaction-detail") {
      res.setHeader("Cache-Control", "no-store");
      const optionalInt = (name: string) => url.searchParams.has(name) ? Number(url.searchParams.get(name)) : undefined;
      const detail = await repl.compactionDetail(url.searchParams.get("sessionId") ?? "", Number(url.searchParams.get("offset") ?? -1), optionalInt("before"), optionalInt("limit"), observeTaskId);
      return detail ? sendJson(res, detail) : sendJson(res, { error: "压缩记录不可获取或无权访问" }, 404);
    }
    if (req.method === "GET" && url.pathname === "/api/terminal-output") {
      res.setHeader("Cache-Control", "no-store");
      const page = repl.terminalOutput(url.searchParams.get("sessionId") ?? "", url.searchParams.get("runId") ?? "", url.searchParams.get("stream") ?? "stdout", Number(url.searchParams.get("offset") ?? 0), Number(url.searchParams.get("limitBytes") ?? 65536), url.searchParams.get("tail") === "true");
      return page ? sendJson(res, page) : sendJson(res, { error: "终端输出不可获取或无权访问" }, 404);
    }
    const queuedImageMatch = /^\/api\/queue\/images\/(image_[0-9a-f-]{36})$/iu.exec(url.pathname);
    if (req.method === "GET" && queuedImageMatch) {
      const image = repl.queuedImage(queuedImageMatch[1]!);
      return image ? sendImage(res, image, req) : sendJson(res, { error: "图片不可用" }, 404);
    }
    if (req.method === "GET" && url.pathname === "/api/history") {
      res.setHeader("Cache-Control", "no-store");
      try {
        if (url.searchParams.get("sessionId") !== repl.currentSessionId() || !url.searchParams.has("before")) throw new Error("History session changed; refresh session");
        return sendJson(res, await repl.historyAsync(Number(url.searchParams.get("before")), url.searchParams.get("epoch") ?? "", observeTaskId));
      }
      catch (error) { return sendJson(res, { error: error instanceof Error ? error.message : String(error) }, 409); }
    }
    if (req.method === "GET" && url.pathname === "/api/state") return sendJson(res, repl.stateFor(observeTaskId));
    if (req.method === "GET" && url.pathname === "/api/runtime-context") return sendJson(res, await repl.runtimeContext());
    const workspaceRepl = repl as WebRepl & {
      workspaceScope?: () => unknown;
      updateWorkspaceScope?: (value: string | undefined, remove: boolean) => Promise<unknown>;
      browseWorkspace?: (value?: string) => Promise<unknown>;
      changeWorkspace?: (value?: string) => Promise<unknown>;
      createWorkspaceDirectory?: (value?: string) => Promise<unknown>;
      deleteWorkspaceDirectory?: (value?: string) => Promise<unknown>;
    };
    if (req.method === "GET" && url.pathname === "/api/cwd/scope") {
      return sendJson(res, workspaceRepl.workspaceScope?.() ?? actionFailure("CWD_NOT_CONFIGURED", "Workspace scope is not configured"));
    }
    if (req.method === "POST" && ["/api/cwd/add", "/api/cwd/remove"].includes(url.pathname)) {
      const body = await readJsonBody<{ path?: string }>(req);
      return sendJson(res, workspaceRepl.updateWorkspaceScope
        ? await workspaceRepl.updateWorkspaceScope(body.path, url.pathname.endsWith("/remove"))
        : actionFailure("CWD_NOT_CONFIGURED", "Workspace scope is not configured"));
    }
    if (req.method === "GET" && url.pathname === "/api/cwd") {
      return sendJson(res, workspaceRepl.browseWorkspace
        ? await workspaceRepl.browseWorkspace(url.searchParams.get("path") ?? undefined)
        : actionFailure("CWD_NOT_CONFIGURED", "workspace navigation is not configured"));
    }
    if (req.method === "POST" && url.pathname === "/api/cwd/change") {
      const body = await readJsonBody<{ path?: string }>(req);
      return sendJson(res, workspaceRepl.changeWorkspace
        ? await workspaceRepl.changeWorkspace(body.path)
        : actionFailure("CWD_NOT_CONFIGURED", "workspace navigation is not configured"));
    }
    if (req.method === "POST" && url.pathname === "/api/cwd/create") {
      const body = await readJsonBody<{ path?: string }>(req);
      return sendJson(res, workspaceRepl.createWorkspaceDirectory
        ? await workspaceRepl.createWorkspaceDirectory(body.path)
        : actionFailure("CWD_NOT_CONFIGURED", "workspace navigation is not configured"));
    }
    if (req.method === "POST" && url.pathname === "/api/cwd/delete") {
      const body = await readJsonBody<{ path?: string }>(req);
      return sendJson(res, workspaceRepl.deleteWorkspaceDirectory
        ? await workspaceRepl.deleteWorkspaceDirectory(body.path)
        : actionFailure("CWD_NOT_CONFIGURED", "workspace navigation is not configured"));
    }
    if (req.method === "GET" && url.pathname === "/api/tools") return sendJson(res, repl.globalTools());
    if (req.method === "POST" && url.pathname === "/api/tools/global") {
      const body = await readJsonBody<{ overrides?: unknown }>(req);
      return sendJson(res, await repl.setGlobalTools(body.overrides));
    }
    if (req.method === "GET" && url.pathname === "/api/session-tools") return sendJson(res, repl.sessionTools());
    if (req.method === "POST" && url.pathname === "/api/session-tools") {
      const body = await readJsonBody<{ overrides?: unknown }>(req);
      return sendJson(res, await repl.setSessionTools(body.overrides));
    }
    if (req.method === "GET" && url.pathname === "/api/session-plugins") return sendJson(res, repl.sessionPlugins());
    if (req.method === "POST" && url.pathname === "/api/session-plugins") {
      const body = await readJsonBody<{ overrides?: unknown }>(req);
      return sendJson(res, await repl.setSessionPlugins(body.overrides));
    }
    const fileMatch = /^\/api\/message-files\/([^/]+)\/(\d+)$/u.exec(url.pathname);
    if ((req.method === "GET" || req.method === "HEAD") && fileMatch) {
      const file = await repl.fileAttachmentAsync(decodeURIComponent(fileMatch[1]!), Number(fileMatch[2]));
      if (!file) return sendJson(res, { error: "attachment not found" }, 404);
      try {
        const stat = await executionFs.stat(file.absolutePath);
        if (!stat.isFile()) throw new Error("not a file");
        if (url.searchParams.get("preview") === "1") {
          const body = await executionFs.readFile(file.absolutePath);
          const actual = validateImageInput(body.toString("base64"));
          res.writeHead(200, { "Content-Type": actual.mimeType, "Content-Length": String(body.length), "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-cache", ...nativeResourceHeaders(req, file.absolutePath) });
          res.end(req.method === "HEAD" ? undefined : body);
          return;
        }
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(stat.size),
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
          "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store", ...nativeResourceHeaders(req, file.absolutePath) });
        if (req.method === "HEAD") res.end();
        else if (dockerEnabled()) res.end(await executionFs.readFile(file.absolutePath));
        else createReadStream(file.absolutePath).on("error", () => res.destroy()).pipe(res);
      } catch { sendJson(res, { error: "attachment unavailable" }, 404); }
      return;
    }
    const imageIdMatch = /^\/api\/images\/by-id\/([^/]+)$/u.exec(url.pathname);
    if ((req.method === "GET" || req.method === "HEAD") && imageIdMatch) {
      const payload = await repl.imagePayloadByIdAsync(decodeURIComponent(imageIdMatch[1]));
      return payload ? sendImage(res, payload, req) : sendJson(res, { error: "image not found" }, 404);
    }
    const imageMatch = /^\/api\/images\/([^/]+)\/(\d+)$/u.exec(url.pathname);
    if ((req.method === "GET" || req.method === "HEAD") && imageMatch) {
      const payload = await repl.imagePayloadAsync(decodeURIComponent(imageMatch[1]), Number(imageMatch[2]));
      return payload ? sendImage(res, payload, req) : sendJson(res, { error: "image not found" }, 404);
    }
    if (req.method === "GET" && url.pathname === "/api/app-prompt") return sendJson(res, repl.appPrompt());
    if (req.method === "POST" && url.pathname === "/api/app-prompt") {
      const body = await readJsonBody<WebSetAppPromptPayload>(req);
      return sendJson(res, repl.setAppPrompt(body));
    }
    if (url.pathname === "/api/session-prompt" && (req.method === "GET" || req.method === "POST")) {
      res.setHeader("Cache-Control", "no-store");
      try {
        if (req.method === "GET") return sendJson(res, await repl.sessionPrompt());
        let body: unknown;
        try { body = await readJsonBody<unknown>(req); }
        catch { return sendJson(res, actionFailure("SESSION_PROMPT_INVALID", "invalid JSON body"), 400); }
        return sendJson(res, await repl.saveSessionPrompt(body));
      } catch (error) {
        const status = error instanceof SessionPromptError ? error.statusCode : 500;
        const code = status === 409 ? "SESSION_PROMPT_CONFLICT" : status === 400 ? "SESSION_PROMPT_INVALID" : "SESSION_PROMPT_FAILED";
        return sendJson(res, actionFailure(code, error instanceof Error ? error.message : String(error)), status);
      }
    }
    if (req.method === "POST" && url.pathname === "/api/session-model") {
      const body = await readJsonBody<{ model?: unknown; reasoning?: unknown }>(req);
      return sendJson(res, await repl.setSessionModel(body.model, body.reasoning));
    }
    if (req.method === "POST" && url.pathname === "/api/demo") return sendJson(res, await repl.startDemo(url.searchParams.get("sessionId") ?? ""));
    if (req.method === "POST" && url.pathname === "/api/compact") return sendJson(res, await repl.compactSession());
    if (req.method === "POST" && url.pathname === "/api/fast-mode") {
      const body = await readJsonBody<{ enabled?: boolean }>(req);
      return sendJson(res, await repl.setFastMode(body.enabled === true));
    }
    if (req.method === "POST" && url.pathname === "/api/context-window") {
      const body = await readJsonBody<{ value?: unknown }>(req);
      return sendJson(res, await repl.setContextWindowK(body.value));
    }
    if (req.method === "POST" && url.pathname === "/api/submit") {
      const body = await readJsonBody<{ text?: string; attachments?: WebAttachmentPayload[] }>(req);
      // `/new` opens a separate hub: swapping this hub's engine would break its `session:<id>` routing key.
      if (repl.replCommandsEnabled && parseReplCommand(String(body.text ?? "")).type === "new") return sendJson(res, await router.selectSession(scope));
      return sendJson(res, await repl.submit(String(body.text ?? ""), sanitizeWebAttachments(body.attachments)));
    }
    if (req.method === "POST" && url.pathname === "/api/submit-now") {
      const body = await readJsonBody<{ text?: string; attachments?: WebAttachmentPayload[] }>(req);
      if (repl.replCommandsEnabled && parseReplCommand(String(body.text ?? "")).type === "new") return sendJson(res, await router.selectSession(scope));
      return sendJson(res, await repl.submitImmediately(String(body.text ?? ""), sanitizeWebAttachments(body.attachments)));
    }
    if (req.method === "POST" && url.pathname === "/api/run/pause") return sendJson(res, repl.pauseRun());
    if (req.method === "POST" && url.pathname === "/api/run/continue") return sendJson(res, repl.continueRun());
    if (req.method === "POST" && url.pathname === "/api/run/stop-all") return sendJson(res, await repl.stopAll());
    if (req.method === "POST" && url.pathname === "/api/interrupt") return sendJson(res, await repl.interrupt());
    if (req.method === "POST" && url.pathname === "/api/queue/cancel") return sendJson(res, repl.cancelQueue());
    if (req.method === "POST" && url.pathname === "/api/queue/send-now") return sendJson(res, await repl.sendQueuedNow());
    if (req.method === "GET" && url.pathname === "/api/sessions") return sendJson(res, await repl.listSessions(sessionPageOptions(url.searchParams), undefined, url.searchParams.get("project") || undefined));
    if (req.method === "POST" && url.pathname === "/api/sessions/resume") {
      const body = await readJsonBody<{ sessionId?: string }>(req);
      if (!body.sessionId) return sendJson(res, actionFailure("INVALID_REQUEST", "sessionId is required"), 400);
      return sendJson(res, await router.selectSession(scope, body.sessionId));
    }
    if (req.method === "GET" && url.pathname === "/api/session-wakes") return sendJson(res, repl.alarms());
    if (req.method === "POST" && url.pathname === "/api/sessions/pin") {
      if (observeTaskId) return sendJson(res, { error: "Observer views are read-only." }, 409);
      const body = await readJsonBody<{ sessionId?: unknown; pinned?: unknown }>(req);
      return sendJson(res, await repl.setSessionPinned(typeof body?.sessionId === "string" ? body.sessionId : "", body?.pinned));
    }
    if (req.method === "POST" && url.pathname === "/api/sessions/flag") {
      const body = await readJsonBody<{ sessionId?: string; flag?: unknown }>(req);
      return sendJson(res, await repl.setSessionFlag(String(body.sessionId ?? ""), body.flag ?? null));
    }
    if (await handleModelSettingsRequest(req, res, url)) return;
    if (req.method === "GET" && url.pathname === "/api/login") return sendJson(res, repl.loginForm(url.searchParams.get("provider") ?? undefined));
    if (req.method === "POST" && url.pathname === "/api/login") {
      const body = await readJsonBody<{ provider?: string; values?: Record<string, string> }>(req);
      return sendJson(res, await repl.saveLogin(String(body.provider ?? ""), body.values ?? {}));
    }
    sendJson(res, { error: "not found" }, 404);
  } catch (error) {
    sendJson(res, { errorCode: "WEB_REQUEST_FAILED", error: error instanceof Error ? error.message : String(error) }, 500);
  }
}

function webRuntimeScopeFromUrl(url: URL): WebRuntimeScope {
  return {
    tabId: optionalSearchParam(url, "tabId"),
    sessionId: optionalSearchParam(url, "sessionId"),
  };
}

function optionalSearchParam(url: URL, key: string): string | undefined {
  const value = url.searchParams.get(key)?.trim();
  return value ? value : undefined;
}

function sendHtml(res: ServerResponse, body: string): void {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

async function sendFile(res: ServerResponse, filepath: string, contentType: string): Promise<void> {
  const body = await fs.readFile(filepath);
  res.writeHead(200, { "Content-Type": contentType, "Cache-Control": "public, max-age=3600" });
  res.end(body);
}

function sendJson(res: ServerResponse, value: unknown, status = 200): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}

async function imagePayloadForBlockAsync(block: Extract<MessageBlock, { type: "image" }>): Promise<{ body: Buffer; mimeType: string } | undefined> {
  return imagePayloadFromData(block, (await resolveImageBlockDataAsync(block))?.trim());
}

function imagePayloadForBlock(block: Extract<MessageBlock, { type: "image" }>): { body: Buffer; mimeType: string } | undefined {
  return imagePayloadFromData(block, resolveImageBlockDataSync(block)?.trim());
}

function imagePayloadFromData(block: Extract<MessageBlock, { type: "image" }>, resolved: string | undefined): { body: Buffer; mimeType: string } | undefined {
  if (!resolved) return undefined;
  const dataUrl = /^data:([^;,]+);base64,([\s\S]*)$/iu.exec(resolved);
  const mimeType = (dataUrl?.[1] ?? block.mimeType).toLowerCase();
  if (!mimeType.startsWith("image/")) return undefined;
  const base64 = (dataUrl?.[2] ?? resolved).replace(/\s+/gu, "");
  if (!base64 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(base64)) return undefined;
  const body = Buffer.from(base64, "base64");
  try { return body.length ? { body, mimeType: validateImageInput(base64).mimeType } : undefined; } catch { return undefined; }
}

function nativeResourceHeaders(req: IncomingMessage, filePath: string): Record<string, string> {
  if (process.env.NEO_DESKTOP_LOCAL_RESOURCES !== "1" || dockerEnabled() || req.method !== "HEAD" || req.headers["x-neo-resource-action"] !== "reveal") return {};
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") || req.headers["sec-fetch-site"] === "cross-site") return {};
  if (req.headers.origin) { try { if (new URL(req.headers.origin).host !== req.headers.host) return {}; } catch { return {}; } }
  return { "X-Neo-Resource-Path": encodeURIComponent(filePath), Vary: "X-Neo-Resource-Action" };
}
async function sendImage(res: ServerResponse, payload: { body: Buffer; mimeType: string }, req: IncomingMessage): Promise<void> {
  let headers: Record<string, string> = {};
  if (Object.keys(nativeResourceHeaders(req, "probe")).length) {
    const directory = path.join(os.tmpdir(), "neo-desktop-images");
    await fs.mkdir(directory, { recursive: true });
    const name = createHash("sha256").update(payload.body).digest("hex") + "." + payload.mimeType.split("/")[1];
    const target = path.join(directory, name);
    await fs.writeFile(target, payload.body);
    headers = nativeResourceHeaders(req, target);
  }
  res.writeHead(200, {
    ...headers,
    "X-Content-Type-Options": "nosniff",
    "Content-Type": payload.mimeType,
    "Content-Length": String(payload.body.length),
    "Cache-Control": "private, max-age=31536000, immutable",
  });
  res.end(req.method === "HEAD" ? undefined : payload.body);
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  if (chunks.length === 0) return {} as T;
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
}

function sanitizeWebAttachments(value: unknown): WebAttachmentPayload[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).flatMap((item): WebAttachmentPayload[] => {
    if (!isRecord(item)) return [];
    if (item.kind === "image" && typeof item.label === "string" && /^\[img#\d+\]$/.test(item.label) && typeof item.mimeType === "string" && item.mimeType.startsWith("image/") && typeof item.data === "string") {
      const imageId = typeof item.imageId === "string" && /^image_[0-9a-f-]{36}$/iu.test(item.imageId) ? item.imageId : createImageId();
      const image = validateImageInput(item.data);
      return [{ kind: "image", imageId, label: item.label, mimeType: image.mimeType, data: image.data }];
    }
    if (item.kind === "file" && typeof item.name === "string" && typeof item.mimeType === "string" && typeof item.size === "number" && Number.isFinite(item.size) && typeof item.absolutePath === "string" && path.isAbsolute(item.absolutePath)) {
      return [{
        kind: "file",
        name: path.basename(item.name).slice(0, 180),
        mimeType: item.mimeType.slice(0, 160),
        size: Math.max(0, Math.round(item.size)),
        absolutePath: path.resolve(item.absolutePath),
      }];
    }
    return [];
  });
}

const effectiveModelProviders = new WeakMap<QueryEngine, "openai" | "anthropic">();
const effectiveModelRoutes = new WeakMap<QueryEngine, NonNullable<SettingsState["applied"]>>();
/** Applied priority list for this engine (or the stored one before its first turn); undefined for legacy/env setups. */
function appliedRoutes(engine: QueryEngine) {
  const applied = effectiveModelRoutes.get(engine) ?? new ModelSettingsStore().read()?.applied;
  return applied?.composition.order ? applied : undefined;
}
function sessionModelError(engine: QueryEngine, model: string, applied = appliedRoutes(engine), provider = effectiveModelProviders.get(engine) ?? readModelProviderConfig()?.provider): string | undefined {
  return sessionModelRouteError(model, applied, provider, (engine.getActiveModelCatalog?.() ?? loadModelCatalog()).models.find(m => m.modelIds.includes(model)));
}
function webCatalog(runtime: WebRuntime) {
  const catalog = runtime.engine.getActiveModelCatalog?.() ?? loadModelCatalog();
  const provider = effectiveModelProviders.get(runtime.engine) ?? readModelProviderConfig()?.provider;
  const routes = appliedRoutes(runtime.engine);
  const models = routes
    ? catalog.models.filter(model => routeModel(model.id, routes.composition, routes.connections))
    : catalog.models.filter(model => !provider || modelProtocols(model).includes(provider as "openai" | "anthropic"));
  const modelIds = [...new Set(models.flatMap(model => model.modelIds.length ? model.modelIds : [model.id]))].sort((left, right) => left.localeCompare(right, "en", { numeric: true }));
  return {
    commands: replCommandDefinitions,
    modelIds,
    modelProtocol: provider,
    modelReasoning: Object.fromEntries(modelIds.map(model => [model, reasoningEffortsForModel(model, catalog) ?? []])),
    modelReasoningEnabled: Object.fromEntries(models.flatMap(m => m.modelIds.map(id => [id, m.reasoning !== false]))),
    reasoning: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "default", "off"],
    envPath: runtime.envPath,
  };
}

function webInteractiveCatalog(runtime: WebRuntime) {
  return {
    sessions: true,
    login: createLoginFormPayload(runtime.envPath),
  };
}

function initialLines(runtime: WebRuntime, lineId: { current: number }): UiLine[] {
  const lines: UiLine[] = [];
  lineId.current = 0;
  if (runtime.envNotice) lines.push({ id: ++lineId.current, kind: "system", title: "Config", text: runtime.envNotice, format: "plain", previewStyle: "summary" });
  for (const line of restoredHistoryLines(runtime)) lines.push({ id: ++lineId.current, ...line });
  return lines;
}

export function restoreWebHistoryLines(runtime: Pick<WebRuntime, "engine">): Array<Record<string, unknown>> {
  return restoredHistoryLines(runtime).map((line) => ({ ...line }));
}

function restoredHistoryLines(runtime: Pick<WebRuntime, "engine">, page?: import("../session/session-store.js").SessionDisplayPage): Omit<UiLine, "id">[] {
  const lines: Omit<UiLine, "id">[] = [];
  const historyToolLineIndexes = new Map<string, number>();
  let historyOffset: number | undefined;
  const append = (line: Omit<UiLine, "id">) => {
    if (historyOffset !== undefined) line.historyOffset = historyOffset;
    if (line.toolUseId && line.titleStatus && historyToolLineIndexes.has(line.toolUseId)) {
      const index = historyToolLineIndexes.get(line.toolUseId)!;
      const started = lines[index];
      lines[index] = { ...line, activity: started.activity ? { ...started.activity, phase: line.titleStatus === "success" ? "completed" : "failed" } : undefined, presentationLevel: mergePresentationLevel(line.presentationLevel, started.presentationLevel), agentComm: mergeAgentComm(line.agentComm, started.agentComm), toolDisplay: mergeToolDisplays(line.toolDisplay, started.toolDisplay) };
      return index + 1;
    }
    lines.push(line);
    if (line.toolUseId && !line.titleStatus) historyToolLineIndexes.set(line.toolUseId, lines.length - 1);
    return lines.length;
  };
  const toolTimings = new Map<string, TimingRecord[]>();
  for (const record of page?.timings ?? runtime.engine.getTimingRecords?.() ?? []) {
    if (record.kind !== "tool" || !record.toolUseId) continue;
    const matches = toolTimings.get(record.toolUseId) ?? [];
    matches.push(record);
    toolTimings.set(record.toolUseId, matches);
  }
  const entries = page?.entries ?? runtime.engine.getDisplayEntries();
  let lastCompactionIndex = -1;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (entries[index].type === "compact") {
      lastCompactionIndex = index;
      break;
    }
  }
  for (const [entryIndex, entry] of entries.entries()) {
    historyOffset = page?.offsets[entryIndex];
    if (entry.type === "message") {
      if(entry.message.metadata?.loadedImages === true && typeof entry.message.metadata.sourceToolUseId === "string"){renderObservedImages(entry.message,append);continue;}
      renderMessage(entry.message, append, undefined, {
        includeToolUseBlocks: true,
        includeThinkingBlocks: true,
        presentToolResult: runtimeToolResultPresenter(runtime),
      });
      continue;
    }
    const report = entry.report ?? legacyCompactionReport(entry.reason);
    append(compactionLine(report, entry.createdAt, page ? historyOffset === runtime.engine.getLastCompactOffset() : entryIndex === lastCompactionIndex, historyOffset));
  }
  // Legacy histories can reuse call IDs. Ambiguous associations stay unknown.
  for (const line of lines) {
    const matches = line.toolUseId ? toolTimings.get(line.toolUseId) : undefined;
    if (matches?.length === 1) line.timing = matches[0];
    if (line.activity && !line.titleStatus) line.activity = { ...line.activity, phase: "interrupted" };
  }
  return lines;
}

/** How long opening a session waits for its context count before showing the pending estimate. */
const OPEN_METRICS_WAIT_MS = 25;

/** The promise's value if it settles within `ms`, else undefined (a rejection propagates). */
function settledWithin<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([promise, new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); })])
    .finally(() => clearTimeout(timer));
}

function pendingMetricsFor(engine: Pick<QueryEngine, "snapshot">): ContextMetrics {
  const snapshot = engine.snapshot();
  return pendingContextMetrics({ model: snapshot.model, contextWindowTokensOverride: snapshot.contextWindowTokensOverride, messageCount: snapshot.messages });
}

function initialStatus(runtime: WebRuntime, metrics = runtime.initialMetrics): UiStatus {
  return { phase: "ready", metrics: { ...metrics, messageCount: runtime.engine.snapshot().messages }, streamedOutputTokens: 0, activityTick: 0 };
}

async function resetStatus(runtime: WebRuntime): Promise<UiStatus> {
  return initialStatus(runtime, await runtime.engine.contextMetrics());
}

export async function buildWebPromptPayload(displayText: string, attachments: readonly WebAttachmentPayload[], cwd: string): Promise<{ text: string; displayText: string; blocks?: MessageBlock[] }> {
  const candidateAttachments = attachments.filter((attachment): attachment is WebImageAttachmentPayload => attachment.kind === "image" && displayText.includes(attachment.label));
  const labels = new Set<string>();
  const imageIds = new Set<string>();
  for (const attachment of candidateAttachments) {
    if (labels.has(attachment.label)) throw new Error(`Duplicate image label in one submission: ${attachment.label}`);
    if (imageIds.has(attachment.imageId)) throw new Error(`Duplicate image identity in one submission: ${attachment.imageId}`);
    labels.add(attachment.label);
    imageIds.add(attachment.imageId);
  }
  const blocked = new Map<string, string>();
  const files = attachments.filter((attachment): attachment is WebFileAttachmentPayload => attachment.kind === "file");
  for (const attachment of candidateAttachments) {
    const warning = imageContextWarning(attachment.data);
    if (!warning) continue;
    const image = validateImageInput(attachment.data);
    const bytes = Buffer.from(image.data, "base64");
    const paths = dockerEnabled() ? path.posix : path;
    const directory = paths.join(executionCwd(cwd), ".neo-attachments");
    const name = `${createHash("sha256").update(bytes).digest("hex")}.${image.mimeType.split("/")[1]}`;
    const absolutePath = paths.resolve(directory, name);
    await executionFs.mkdir(directory, { recursive: true });
    await executionFs.writeFile(absolutePath, bytes);
    files.push({ kind: "file", name, absolutePath, mimeType: image.mimeType, size: bytes.length });
    blocked.set(attachment.imageId, `${attachment.label} [System image notice] ${warning} Original image file: ${JSON.stringify(absolutePath)}`);
  }
  const activeAttachments = candidateAttachments;
  const fileManifest = buildWebFileAttachmentManifest(files);
  if (activeAttachments.length === 0) {
    const text = [displayText, fileManifest].filter(Boolean).join("\n\n");
    return { text, displayText };
  }
  const blocks: MessageBlock[] = [];
  let cursor = 0;
  while (cursor < displayText.length) {
    const next = nextWebAttachmentOccurrence(displayText, activeAttachments, cursor);
    if (!next) {
      pushTextBlock(blocks, displayText.slice(cursor));
      break;
    }
    pushTextBlock(blocks, displayText.slice(cursor, next.index));
    const notice = blocked.get(next.attachment.imageId);
    if (notice) pushTextBlock(blocks, notice);
    else blocks.push({ type: "image", imageId: next.attachment.imageId, mimeType: next.attachment.mimeType, data: next.attachment.data, label: next.attachment.label });
    cursor = next.index + next.attachment.label.length;
  }
  pushTextBlock(blocks, fileManifest ? `\n\n${fileManifest}` : "");
  const text = blocks.map((block) => block.type === "text" ? block.text : block.type === "image" ? block.label ?? "[image]" : "").join("");
  return { text, displayText, blocks };
}

function buildWebFileAttachmentManifest(attachments: readonly WebFileAttachmentPayload[]): string {
  if (attachments.length === 0) return "";
  return [
    "<<ATTACHMENT_MANIFEST>>",
    "Files attached by the user for this turn:",
    ...attachments.map((attachment, index) => [
      `- file${index + 1}: ${attachment.name || `attachment-${index + 1}`}`,
      `  path: ${attachment.absolutePath}`,
      `  mimeType: ${attachment.mimeType || "application/octet-stream"}`,
      `  size: ${attachment.size} bytes`,
    ].join("\n")),
    "<</ATTACHMENT_MANIFEST>>",
  ].join("\n");
}

export function mergeWebQueuedInput(current: string | undefined, next: string): string {
  return [current?.trimEnd(), next.trim()].filter(Boolean).join("\n");
}

function nextWebAttachmentOccurrence(text: string, attachments: readonly WebImageAttachmentPayload[], start: number): { index: number; attachment: WebImageAttachmentPayload } | undefined {
  let best: { index: number; attachment: WebImageAttachmentPayload } | undefined;
  for (const attachment of attachments) {
    const index = text.indexOf(attachment.label, start);
    if (index === -1) continue;
    if (!best || index < best.index) best = { index, attachment };
  }
  return best;
}

function pushTextBlock(blocks: MessageBlock[], text: string): void {
  if (!text) return;
  const previous = blocks[blocks.length - 1];
  if (previous?.type === "text") previous.text += text;
  else blocks.push({ type: "text", text });
}

function inferToolStreamChannel(data: unknown): UiToolStream["channel"] {
  if (data && typeof data === "object" && !Array.isArray(data) && (data as { type?: unknown }).type === "terminal.output.delta") {
    return (data as { stream?: unknown }).stream === "stderr" ? "stderr" : "stdout";
  }
  return "state";
}

function terminalOutputDelta(data: unknown): { stream: "stdout" | "stderr"; text: string } | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const record = data as { type?: unknown; stream?: unknown; text?: unknown };
  if (record.type !== "terminal.output.delta" || typeof record.text !== "string") return undefined;
  return { stream: record.stream === "stderr" ? "stderr" : "stdout", text: record.text };
}

function toolStreamTextDelta(data: unknown): string | undefined {
  if (typeof data === "string") return data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const record = data as { text?: unknown; delta?: unknown; patch?: unknown; content?: unknown };
  for (const value of [record.text, record.delta, record.patch, record.content]) {
    if (typeof value === "string") return value;
  }
  return undefined;
}

function childToolName(data: unknown): string | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const childEvent = (data as { child_event?: unknown }).child_event;
  if (!childEvent || typeof childEvent !== "object" || Array.isArray(childEvent)) return undefined;
  const toolUse = (childEvent as { toolUse?: unknown }).toolUse;
  if (!toolUse || typeof toolUse !== "object" || Array.isArray(toolUse)) return undefined;
  return stringValue((toolUse as { name?: unknown }).name);
}

/** Live terminal tail kept on the line; the finished result replaces it. */
const TERMINAL_STREAM_CHARS = 24_000;

function appendToolStreamChunk(
  chunks: UiToolStreamChunk[] | undefined,
  sequence: number | undefined,
  stream: UiToolStreamChunk["stream"],
  text: string,
  operation: string,
  maxChars = 40_000,
): UiToolStreamChunk[] {
  const next = operation === "replace" ? [] : [...(chunks ?? [])];
  next.push({ sequence: sequence ?? (next.at(-1)?.sequence ?? 0) + 1, stream, text });
  let total = 0;
  const retained: UiToolStreamChunk[] = [];
  for (let index = next.length - 1; index >= 0; index -= 1) {
    const chunk = next[index];
    if (total >= maxChars) break;
    retained.push(chunk);
    total += chunk.text.length;
  }
  return retained.reverse();
}

function trimToolStreamText(value: string, maxChars: number): string {
  return value.length <= maxChars ? value : value.slice(value.length - maxChars);
}

function appendToolStreamText(current: string | undefined, delta: string, maxChars: number): string {
  return trimToolStreamText(`${current ?? ""}${delta}`, maxChars);
}

function toolStreamStepStatus(phase: string | undefined): UiToolStreamStep["status"] {
  const normalized = phase?.toLowerCase() ?? "";
  if (normalized.includes("fail") || normalized.includes("error") || normalized.includes("cancel") || normalized.includes("abort")) return "failed";
  if (normalized.includes("complete") || normalized.includes("finish") || normalized.includes("done") || normalized.includes("success")) return "completed";
  return "running";
}

function reduceStatus(status: UiStatus, event: AgentEvent): UiStatus {
  if (event.type === "context.compaction.delta") return { ...status, retryCooldownUntil: undefined, phase: "compacting", compactionText: (status.compactionText || "") + event.text, activityTick: status.activityTick + 1 };
  if (event.type === "state") return { ...status, phase: event.phase, detail: event.detail, compactionText: event.phase === "compacting" && status.phase === "compacting" ? status.compactionText : undefined, modelOutput: undefined, currentTool: event.phase === "running_tools" ? status.currentTool : undefined, usage: event.phase === "preparing" ? undefined : status.usage, streamedOutputTokens: event.phase === "preparing" ? 0 : status.streamedOutputTokens, inputTokenUpdatedAt: event.phase === "preparing" ? undefined : status.inputTokenUpdatedAt, outputTokenUpdatedAt: event.phase === "preparing" ? undefined : status.outputTokenUpdatedAt, retryCooldownUntil: event.phase === "preparing" ? undefined : status.retryCooldownUntil, activityTick: status.activityTick + 1 };
  if (event.type === "context.compacted") return { ...status, phase: "compacting", detail: formatCompactionReportSummary(event.compaction), activityTick: status.activityTick + 1 };
  if (event.type === "context.metrics") return { ...status, metrics: event.metrics, inputTokenUpdatedAt: event.metrics.estimatedInputTokens !== status.metrics?.estimatedInputTokens ? Date.now() : status.inputTokenUpdatedAt, activityTick: status.activityTick + 1 };
  if (event.type === "usage") return { ...status, usage: event.usage, inputTokenUpdatedAt: event.usage.inputTokens !== undefined ? Date.now() : status.inputTokenUpdatedAt, outputTokenUpdatedAt: event.usage.outputTokens !== undefined ? Date.now() : status.outputTokenUpdatedAt, activityTick: status.activityTick + 1 };
  if (event.type === "assistant.output.done") return status.modelOutput?.kind === "text" ? { ...status, modelOutput: undefined, activityTick: status.activityTick + 1 } : status;
  if (event.type === "message" && event.message.role === "assistant" && event.message.blocks.some(block => block.type === "text") && status.modelOutput?.kind === "text") return { ...status, modelOutput: undefined, activityTick: status.activityTick + 1 };
  if (event.type === "assistant.delta" && !event.text) return status;
  if (event.type === "assistant.delta") return { ...status, retryCooldownUntil: undefined, phase: "calling_model", modelOutput: { kind: "text" }, streamedOutputTokens: status.streamedOutputTokens + estimateTokens(event.text), outputTokenUpdatedAt: Date.now(), activityTick: status.activityTick + 1 };
  if (event.type === "thinking.done") return status.phase === "thinking" || status.modelOutput?.kind === "thinking" ? { ...status, phase: "calling_model", modelOutput: undefined, activityTick: status.activityTick + 1 } : status;
  if (event.type === "thinking.delta" && !event.text) return status;
  if (event.type === "thinking.delta") return { ...status, retryCooldownUntil: undefined, phase: "thinking", modelOutput: { kind: "thinking" }, streamedOutputTokens: status.streamedOutputTokens + estimateTokens(event.text), outputTokenUpdatedAt: Date.now(), activityTick: status.activityTick + 1 };
  if (event.type === "tool_call.started") return { ...status, retryCooldownUntil: undefined, phase: "calling_model", modelOutput: { kind: "tool_call", callId: event.callId, name: event.name }, activityTick: status.activityTick + 1 };
  if (event.type === "tool_call.delta") return { ...status, phase: "calling_model", modelOutput: { kind: "tool_call", callId: event.callId, name: event.name ?? (status.modelOutput?.kind === "tool_call" && status.modelOutput.callId === event.callId ? status.modelOutput.name : undefined) }, streamedOutputTokens: status.streamedOutputTokens + estimateTokens(event.argumentsDelta), outputTokenUpdatedAt: Date.now(), activityTick: status.activityTick + 1 };
  if (event.type === "retrying") return { ...status, ...(event.resetOutput ? { compactionText: undefined, streamedOutputTokens: 0, usage: undefined } : {}), phase: status.phase === "compacting" ? "compacting" : "calling_model", modelOutput: undefined, detail: `retrying in ${(event.delayMs / 1000).toFixed(1)}s`, retryCooldownUntil: Date.now() + event.delayMs, activityTick: status.activityTick + 1 };
  if (event.type === "tool.started") return { ...status, phase: "running_tools", modelOutput: undefined, currentTool: { id: event.toolUse.id, name: event.toolUse.name, input: event.toolUse.input, startedAt: Date.now() }, activityTick: status.activityTick + 1 };
  if (event.type === "tool.progress") return { ...status, phase: "running_tools", detail: event.progress.message || status.detail, currentTool: { id: event.toolUse.id, name: event.toolUse.name, input: event.toolUse.input, startedAt: status.currentTool?.id === event.toolUse.id ? status.currentTool.startedAt : Date.now() }, activityTick: status.activityTick + 1 };
  if (event.type === "tool.result.available" || event.type === "tool.finished" || event.type === "tool.batch.completed") return { ...status, currentTool: "toolUse" in event && status.currentTool?.id === event.toolUse.id ? undefined : status.currentTool, activityTick: status.activityTick + 1 };
  if (event.type === "terminal") return { ...status, phase: "stopped", modelOutput: undefined, detail: event.reason, currentTool: undefined, inputTokenUpdatedAt: undefined, outputTokenUpdatedAt: undefined, retryCooldownUntil: undefined, activityTick: status.activityTick + 1 };
  if (event.type === "message" || event.type === "error") return { ...status, activityTick: status.activityTick + 1 };
  return status;
}

async function handleExportCommand(outputPath: string, runtime: WebRuntime): Promise<Omit<UiLine, "id">> {
  const snapshot = runtime.engine.snapshot();
  if (!snapshot.session) throw new Error("session transcripts are disabled; cannot export current session");
  const promptSnapshot = await runtime.engine.promptExportSnapshot();
  const result = await writeSessionMarkdownExport({
    outputPath,
    session: snapshot.session,
    agentId: snapshot.agentId,
    promptSnapshot,
    engineSnapshot: { ...snapshot, communicationLog: runtime.communicationLogger.snapshot(), usage: runtime.usage.snapshot() },
  });
  return systemLine(`Exported current session to ${result.outputPath}\nEntries: ${result.entries}\nMessages: ${result.messages}\nBytes: ${result.bytes}`);
}

async function handleLogCommand(command: Extract<ReturnType<typeof parseReplCommand>, { type: "log" }>, runtime: WebRuntime, append: (line: Omit<UiLine, "id">) => number): Promise<void> {
  if (command.off) {
    runtime.communicationLogger.setDirectory(undefined);
    append(systemLine("model communication logging disabled"));
    return;
  }
  if (!command.path || !path.isAbsolute(command.path)) {
    append({ kind: "error", text: "usage: /log <absolute-directory> or /log off" });
    return;
  }
  await fs.mkdir(command.path, { recursive: true });
  runtime.communicationLogger.setDirectory(command.path);
  append(systemLine(`model communication logs: ${path.resolve(command.path)}`));
}

function formatSessionModelSettings(engine: QueryEngine, defaultReasoning: ReasoningConfig | null | undefined, checkpoint: string | undefined): string {
  const pending = pendingModelText(engine, checkpoint);
  return [...(pending ? [pending.trim()] : []), formatModelSettings(engine.getModelSettings(), defaultReasoning),
    "Session only. Change the default model with /login or the model settings page."].join("\n");
}
function currentModelProvider(): ModelProviderName {
  return parseLoginProvider(process.env.MODEL_PROVIDER) ?? "openai";
}

function parseLoginProvider(value: string | undefined): ModelProviderName | undefined {
  if (value === "openai" || value === "anthropic") return value;
  return undefined;
}

const LOGIN_PROVIDERS: LoginProviderName[] = ["openai", "anthropic"];

const SHARED_LOGIN_FIELDS: LoginFieldDefinition[] = [
  { key: "reasoningEffort", label: "Reasoning effort", envKey: "MODEL_REASONING_EFFORT", scope: "shared", options: ["", "off", "none", "minimal", "low", "medium", "high", "xhigh", "max"] },
  { key: "maxOutputTokens", label: "Max output tokens", envKey: "MODEL_MAX_OUTPUT_TOKENS", scope: "shared", placeholder: "Leave empty for server default" },
  { key: "timeoutMs", label: "Timeout ms", envKey: "MODEL_TIMEOUT_MS", scope: "shared", placeholder: "120000" },
  { key: "streamIdleTimeoutMs", label: "Stream idle timeout ms", envKey: "MODEL_STREAM_IDLE_TIMEOUT_MS", scope: "shared", placeholder: "120000" },
  { key: "maxRetries", label: "Max retries", envKey: "MODEL_MAX_RETRIES", scope: "shared", placeholder: "5" },
];

const LOGIN_FIELD_DEFINITIONS: Record<LoginProviderName, LoginFieldDefinition[]> = {
  anthropic: [
    { key: "apiKey", label: "API / CPA key", envKey: "ANTHROPIC_API_KEY", scope: "provider", required: true, secret: true },
    { key: "baseUrl", label: "Base URL", envKey: "ANTHROPIC_BASE_URL", scope: "provider", placeholder: "https://api.anthropic.com" },
    { key: "model", label: "Model", envKey: "ANTHROPIC_MODEL", scope: "provider", required: true, placeholder: "claude-sonnet-5-5" },
    ...SHARED_LOGIN_FIELDS.map(field => field.key === "reasoningEffort" ? { ...field, options: ["", "off", "none", "low", "medium", "high", "xhigh", "max"] } : field.key === "maxOutputTokens" ? { ...field, placeholder: "模型库上限 / 未知模型 64000" } : field),
  ],
  openai: [
    { key: "apiKey", label: "API key", envKey: "OPENAI_API_KEY", scope: "provider", required: true, secret: true, placeholder: "sk-..." },
    { key: "baseUrl", label: "Base URL", envKey: "OPENAI_BASE_URL", scope: "provider", placeholder: "https://api.openai.com" },
    { key: "model", label: "Model", envKey: "OPENAI_MODEL", scope: "provider", required: true, placeholder: "gpt-5.6" },
    ...SHARED_LOGIN_FIELDS,
  ],
};

const DEPRECATED_MODEL_ENV_KEYS = [
  "MODEL_API_KEY", "MODEL_BASE_URL", "MODEL_ID", "MODEL_FALLBACK_ID", "MODEL_ENDPOINT", "OPENAI_PROVIDER",
  "OPENAI_REASONING_EFFORT", "OPENAI_REASONING_SUMMARY", "OPENAI_MAX_OUTPUT_TOKENS", "OPENAI_TIMEOUT_MS", "OPENAI_STREAM_IDLE_TIMEOUT_MS", "OPENAI_MAX_RETRIES",
];

function createLoginFormPayload(envPath: string, provider?: LoginProviderName): LoginFormPayload {
  const env = parseEnvFileSafe(envPath);
  const selectedProvider = provider ?? parseLoginProvider(env.MODEL_PROVIDER ?? process.env.MODEL_PROVIDER) ?? guessLoginProvider(env);
  return {
    envPath,
    providers: LOGIN_PROVIDERS,
    provider: selectedProvider,
    fields: LOGIN_FIELD_DEFINITIONS[selectedProvider],
    values: loginValuesForProvider(selectedProvider, env),
  };
}

function loginValuesForProvider(provider: LoginProviderName, env: Record<string, string>): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of LOGIN_FIELD_DEFINITIONS[provider]) values[field.key] = dockerEnabled() && field.secret ? "" : env[field.envKey] ?? "";
  if (!values.baseUrl) values.baseUrl = defaultBaseUrlForLoginProvider(provider);
  if (!values.model) values.model = defaultModelForLoginProvider(provider);
  return values;
}

function guessLoginProvider(env: Record<string, string>): LoginProviderName {
  return env.ANTHROPIC_API_KEY && !env.OPENAI_API_KEY ? "anthropic" : currentModelProvider();
}

function defaultBaseUrlForLoginProvider(provider: LoginProviderName): string {
  return provider === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com";
}

function defaultModelForLoginProvider(provider: LoginProviderName): string {
  return provider === "anthropic" ? "claude-sonnet-4-6" : "gpt-5.6";
}

function validateLoginFormPayload(payload: LoginFormPayload): string | undefined {
  for (const field of LOGIN_FIELD_DEFINITIONS[payload.provider]) {
    const value = (payload.values[field.key] ?? "").trim();
    if (field.required && !value) return `${field.label} is required.`;
    if (field.options?.length && value && !field.options.includes(value)) return `${field.label} must be one of: ${field.options.filter(Boolean).join(", ")}`;
  }
  for (const fieldKey of ["maxOutputTokens", "timeoutMs", "streamIdleTimeoutMs", "maxRetries"]) {
    const value = payload.values[fieldKey]?.trim();
    if (value && !Number.isFinite(Number(value))) return `${fieldKey} must be a number.`;
  }
  return undefined;
}

async function saveLoginPayloadToEnv(payload: LoginFormPayload): Promise<void> {
  await writeEnvUpdates(payload.envPath, envEntriesForLoginPayload(payload), DEPRECATED_MODEL_ENV_KEYS);
}

function applyLoginPayloadToProcessEnv(payload: LoginFormPayload): void {
  applyEnvUpdatesToProcess(envEntriesForLoginPayload(payload));
  for (const key of DEPRECATED_MODEL_ENV_KEYS) delete process.env[key];
}

function envEntriesForLoginPayload(payload: LoginFormPayload): Record<string, string | undefined> {
  const entries: Record<string, string | undefined> = { MODEL_PROVIDER: payload.provider };
  for (const field of LOGIN_FIELD_DEFINITIONS[payload.provider]) {
    const value = (payload.values[field.key] ?? "").trim();
    entries[field.envKey] = value || undefined;
  }
  return entries;
}

/** Parsed .env per file version: every view snapshot builds the login form from it. */
const parsedEnvFiles = new Map<string, { stamp: string; env: Record<string, string> }>();
function parseEnvFileSafe(envPath: string): Record<string, string> {
  let stat;
  try { stat = statSync(envPath, { throwIfNoEntry: false }); } catch { stat = undefined; }
  if (!stat) { parsedEnvFiles.delete(envPath); return {}; }
  const stamp = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
  const cached = parsedEnvFiles.get(envPath);
  if (cached?.stamp === stamp) return { ...cached.env };
  const env: Record<string, string> = {};
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const parsed = parseEnvLine(line);
    if (parsed) env[parsed.key] = stripEnvQuotes(parsed.value.trim());
  }
  parsedEnvFiles.set(envPath, { stamp, env });
  return { ...env };
}

function stripEnvQuotes(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) return value.slice(1, -1);
  return value;
}

async function writeEnvUpdates(envPath: string, updates: Record<string, string | undefined>, removeKeys: string[] = []): Promise<void> {
  await fs.mkdir(path.dirname(envPath), { recursive: true });
  const existing = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  const next = updateEnvContent(existing, updates, removeKeys);
  await fs.writeFile(envPath, next, "utf8");
}

function updateEnvContent(existing: string, updates: Record<string, string | undefined>, removeKeys: string[] = []): string {
  const keys = new Set(Object.keys(updates));
  const removals = new Set(removeKeys);
  const seen = new Set<string>();
  const lines = existing ? existing.split(/\r?\n/) : [];
  const next = lines.map((line) => {
    const parsed = parseEnvLine(line);
    if (!parsed) return line;
    if (removals.has(parsed.key) && !keys.has(parsed.key)) return undefined;
    if (!keys.has(parsed.key)) return line;
    seen.add(parsed.key);
    const value = updates[parsed.key];
    return value === undefined ? undefined : `${parsed.key}=${formatEnvValue(value)}`;
  }).filter((line): line is string => line !== undefined);
  for (const [key, value] of Object.entries(updates)) {
    if (seen.has(key) || value === undefined) continue;
    next.push(`${key}=${formatEnvValue(value)}`);
  }
  return `${next.join("\n").replace(/\n*$/u, "")}\n`;
}

function parseEnvLine(line: string): { key: string; value: string } | undefined {
  const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
  if (!match) return undefined;
  return { key: match[1], value: match[2] };
}

function formatEnvValue(value: string): string {
  if (/^[A-Za-z0-9_./:@-]*$/.test(value)) return value;
  return JSON.stringify(value);
}

function applyEnvUpdatesToProcess(updates: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function validateModelReasoningArgument(modelId: string | undefined, reasoning: ModelReasoningArgument | undefined): string | undefined {
  if (reasoning === "off" && requiresAnthropicThinking(modelId)) return `Thinking cannot be disabled on ${modelId}`;
  if (!reasoning || reasoning === "default" || reasoning === "off") return undefined;
  if (!modelId) return `Cannot set reasoning effort '${reasoning}' without a configured model. Choose a model first.`;
  const efforts = reasoningEffortsForModel(modelId);
  if (!efforts?.length) return `Model ${modelId} has no configured reasoning effort support; not setting '${reasoning}'.`;
  if (!efforts.includes(reasoning as ReasoningEffort)) return `Model ${modelId} supports reasoning efforts: ${efforts.join(", ")}; not '${reasoning}'.`;
  return undefined;
}

function formatModelSettings(settings: { model?: string; reasoning?: ReasoningConfig | null }, defaultReasoning: ReasoningConfig | null | undefined): string {
  const window = resolveContextWindowTokens(settings.model);
  const lines = ["Model settings:", `  Model: ${settings.model ?? "<provider default>"}`];
  lines.push(`  Reasoning effort: ${formatReasoningSetting(settings.reasoning)}`);
  if (defaultReasoning?.effort) lines.push(`  Env default reasoning: ${defaultReasoning.effort}`);
  if (window.model) {
    const efforts = reasoningEffortsForModel(settings.model);
    lines.push(`  Context window: ${window.tokens ? formatNumber(window.tokens) : "?"} tokens`);
    lines.push(`  Supports reasoning: ${window.model.reasoning ? "yes" : "no"}`);
    lines.push(`  Reasoning efforts: ${efforts?.length ? efforts.join(", ") : "<not configurable>"}`);
    lines.push(`  Image input: ${window.model.imageInput ? "yes" : "no"}`);
  }
  return lines.join("\n");
}

function formatReasoningSetting(reasoning: ReasoningConfig | null | undefined): string {
  if (reasoning === null) return "off";
  return reasoning?.effort ?? "default";
}

function renderMessage(message: Message, append: (line: Omit<UiLine, "id">) => number, activeAssistantId?: number, options: { includeToolUseBlocks?: boolean; includeThinkingBlocks?: boolean; presentToolResult?: UiToolResultPresenter } = {}): boolean {
  if (message.metadata?.syntheticToolUse === true) {
    // OpenAI adapters can emit a call without an assistant message. Core persists its arguments in
    // this meta envelope. Live events already have the call; history needs it to join with the result.
    if (!options.includeToolUseBlocks) return false;
    let rendered = false;
    for (const block of message.blocks) if (block.type === "tool_use") {
      append({ ...formatToolUse(block), messageId: message.id });
      rendered = true;
    }
    return rendered; // The envelope itself is never a visible assistant message.
  }
  if (message.role === "progress" || message.isMeta) return renderTaskNotification(message, append);
  if (message.role === "assistant" && activeAssistantId !== undefined && message.blocks.some((block) => block.type === "text")) return true;
  const parentToolName = typeof message.metadata?.tool === "string" ? message.metadata.tool : undefined;
  const parentToolUseId = message.blocks.find((block) => block.type === "tool_result")?.toolUseId;
  let rendered = false;
  for (const [blockIndex, block] of message.blocks.entries()) {
    if (block.type === "text") {
      const kind = kindForRole(message.role);
      if (kind === "meta") continue;
      if (kind === "system") append({ kind, title: titleForRole(message.role), text: block.text, messageId: message.id, previewStyle: "summary" });
      else append({ kind, text: kind === "user" ? userDisplayText(message, block.text) : block.text, messageId: message.id, ...(kind === "user" ? { files: messageFileAttachments(message) } : {}) });
      rendered = true;
    } else if (block.type === "image") {
      const line = imageLineForBlock(message.role, block, message.id, blockIndex);
      if (!line) continue;
      append({ ...line, messageId: message.id, parentToolName, parentToolUseId });
      rendered = true;
    } else if (block.type === "thinking") {
      // Signed/opaque history may legitimately contain no readable summary.
      if (options.includeThinkingBlocks === false || !block.text.trim()) continue;
      append({ ...thinkingLine(block.text), messageId: message.id });
      rendered = true;
    } else if (block.type === "tool_use" && options.includeToolUseBlocks) {
      append({ ...formatToolUse(block), messageId: message.id, toolUseId: block.id, live: false });
      rendered = true;
    } else if (block.type === "tool_result") {
      append({ ...formatToolResultLine(block.name, block.output, block.ok, options.presentToolResult), messageId: message.id, toolUseId: block.toolUseId });
      rendered = true;
    }
  }
  return rendered;
}

/**
 * Display boundary: free text that may echo a runtime secret (tool errors, agent communication) is redacted
 * before it leaves the process. Lines without such fields pass through untouched (no copy).
 */
function redactDisplayLine<T extends { toolError?: string; agentComm?: UiAgentComm }>(line: T, engine: { redactDisplayValue?: <V>(value: V) => V }, peers?: () => AgentPeers): T {
  if (!line.toolError && !line.agentComm) return line;
  const redact = engine.redactDisplayValue ? engine.redactDisplayValue.bind(engine) : <V,>(value: V) => value;
  const named = line.agentComm && peers ? resolveAgentComm(line.agentComm, peers().index, peers().self) : line.agentComm;
  return { ...line, ...(line.toolError ? { toolError: redact(line.toolError) } : {}), ...(named ? { agentComm: redact(named) } : {}) };
}

interface AgentPeers { index: AgentPeerIndex; self?: string }

/** Builds the peer lookup at most once per display pass, and only when a communication line needs it. */
function lazyPeers(build: () => AgentPeers): () => AgentPeers {
  let value: AgentPeers | undefined;
  return () => (value ??= build());
}

/** A background subagent's completion delivered to the main agent: shown as its final report, never as internal meta text. */
function renderTaskNotification(message: Message, append: (line: Omit<UiLine, "id">) => number): boolean {
  if (!message.metadata?.taskNotification) return false;
  const agentComm = agentCommForNotification(message);
  if (!agentComm) return false;
  append({ kind: "meta", title: "子代理最终汇报", text: "", messageId: message.id, presentationLevel: "primary", agentComm });
  return true;
}

function renderToolResultMessage(message: Message, append: (line: Omit<UiLine, "id">, toolUseId: string) => number, presentToolResult?: UiToolResultPresenter): boolean {
  let rendered = false;
  for (const block of message.blocks) {
    if (block.type !== "tool_result") continue;
    append({ ...formatToolResultLine(block.name, block.output, block.ok, presentToolResult), messageId: message.id, toolUseId: block.toolUseId }, block.toolUseId);
    rendered = true;
  }
  return rendered;
}

function renderMessageImages(message: Message, append: (line: Omit<UiLine, "id">) => number, messageId = message.id): boolean {
  let rendered = false;
  const files = messageFileAttachments(message);
  if (files.length) { append({ kind: "user", text: "", messageId, files }); rendered = true; }
  const parentToolName = typeof message.metadata?.tool === "string" ? message.metadata.tool : undefined;
  const parentToolUseId = message.blocks.find((block) => block.type === "tool_result")?.toolUseId;
  for (const [blockIndex, block] of message.blocks.entries()) {
    if (block.type !== "image") continue;
    const line = imageLineForBlock(message.role, block, message.id, blockIndex);
    if (!line) continue;
    append({ ...line, messageId, parentToolName, parentToolUseId });
    rendered = true;
  }
  return rendered;
}

function renderObservedImages(message:Message,append:(line:Omit<UiLine,"id">)=>number):void {
  for(const [index,block] of message.blocks.entries()){
    if(block.type!=="image")continue;
    const line=imageLineForBlock("tool_result",block,message.id,index);
    if(line)append({...line,observationOnly:true,messageId:message.id,parentToolName:"image_inspect",parentToolUseId:message.metadata?.sourceToolUseId as string});
  }
}
function imageLineForBlock(role: Message["role"], block: Extract<MessageBlock, { type: "image" }>, messageId: string, blockIndex: number): Omit<UiLine, "id"> | undefined {
  const kind = kindForRole(role);
  if (kind === "meta") return undefined;
  // Stored images: metadata only. Rendering a history page must not read/decode/hash every payload (served bytes are validated).
  const full = block.data.trim() ? resolveImageBlockDataResultSync(block) : undefined;
  const resolution = full
    ? (full.available ? { available: true as const, sizeBytes: Buffer.from(full.data.replace(/^data:[^;,]+;base64,/iu, ""), "base64").length } : full)
    : describeStoredImageSync(block.storage);
  return {
    kind,
    text: block.label ?? `[image ${block.mimeType}]`,
    image: {
      src: resolution.available ? (block.imageId ? `/api/images/by-id/${encodeURIComponent(block.imageId)}` : `/api/images/${encodeURIComponent(messageId)}/${blockIndex}`) : undefined,
      originalSrc: resolution.available ? (block.imageId ? `/api/images/by-id/${encodeURIComponent(block.imageId)}` : `/api/images/${encodeURIComponent(messageId)}/${blockIndex}`) : undefined,
      imageId: block.imageId,
      label: block.label,
      mimeType: block.mimeType,
      available: resolution.available,
      error: resolution.available ? undefined : resolution.error,
      sizeBytes: resolution.available ? resolution.sizeBytes : undefined,
      blockIndex,
    },
  };
}

function assistantText(message: Message): string | undefined {
  const text = message.blocks.filter((block) => block.type === "text").map((block) => block.text).join("");
  return text.length > 0 ? text : undefined;
}

function thinkingText(message: Message): string | undefined {
  const text = message.blocks.filter((block) => block.type === "thinking").map((block) => block.text).join("");
  return text.length > 0 ? text : undefined;
}

function kindForRole(role: Message["role"]): UiLine["kind"] {
  if (role === "user") return "user";
  if (role === "assistant") return "assistant";
  if (role === "tool_result") return "tool";
  if (role === "progress") return "meta";
  if (role === "system") return "meta";
  return "system";
}

function titleForRole(role: Message["role"]): string {
  if (role === "progress") return "Meta";
  if (role === "system") return "System";
  if (role === "tool_result") return "Tool result";
  return titleForKind(kindForRole(role));
}

function titleForKind(kind: UiLine["kind"]): string {
  if (kind === "thinking") return "think";
  if (kind === "tool") return "Tool";
  if (kind === "error") return "Error";
  if (kind === "meta") return "Meta";
  if (kind === "system") return "System";
  if (kind === "user") return "User";
  return "Assistant";
}

function systemLine(text: string, summaryMaxLines?: number): Omit<UiLine, "id"> {
  return { kind: "system", title: "System", text, previewStyle: "summary", summaryMaxLines };
}

function legacyCompactionReport(reason: CompactionReason | undefined): CompactionReport {
  return {
    reason: reason && reason !== "none" ? reason : "manualcompact",
    summary: "此检查点由旧版 neoctl 持久化，未保存详细压缩报告。",
    continuationState: "该旧版检查点没有可用的详细续接上下文。",
    sourceMessages: 0,
    preservedUserMessages: 0,
    newWindowMessages: 0,
    charsFreed: 0,
    modelDriven: false,
    imageCount: 0,
  };
}

/** transcriptOffset locates the compact record so its full model-visible window can be fetched on demand (never inlined). */
function compactionLine(report: CompactionReport, createdAt = new Date().toISOString(), current = true, transcriptOffset?: number): Omit<UiLine, "id"> {
  return {
    kind: "meta",
    title: "Context compaction",
    presentationLevel: "primary",
    collapsible: false,
    text: formatCompactionReportSummary(report),
    format: "plain",
    compaction: { ...report, createdAt, current, ...(Number.isSafeInteger(transcriptOffset) && transcriptOffset! >= 0 ? { transcriptOffset } : {}) },
  };
}

function compactionReportFromBoundary(message: Message | undefined): CompactionReport | undefined {
  if (!message?.metadata?.compactBoundary) return undefined;
  const stored = message.metadata.compactionReport as CompactionReport | undefined;
  if (stored?.continuationState) return { ...stored };
  const text = message.blocks.filter((block) => block.type === "text").map((block) => block.text).join("\n");
  const continuationState = /<compact_state>\s*([\s\S]*?)\s*<\/compact_state>/i.exec(text)?.[1]?.trim();
  if (!continuationState) return undefined;
  const reasonValue = typeof message.metadata.compactionReason === "string" ? message.metadata.compactionReason : "autocompact";
  const reason = isCompactionReason(reasonValue) ? reasonValue : "autocompact";
  const imageRegistry = message.metadata.imageRegistry as { images?: unknown[] } | undefined;
  return {
    reason,
    summary: continuationState,
    continuationState,
    sourceMessages: 0,
    preservedUserMessages: 0,
    newWindowMessages: 1,
    charsFreed: 0,
    modelDriven: message.metadata.modelDriven === true,
    imageCount: Array.isArray(imageRegistry?.images) ? imageRegistry.images.length : 0,
    ...(typeof message.metadata.compactFallbackReason === "string" ? { fallbackReason: message.metadata.compactFallbackReason } : {}),
  };
}

function isCompactionReason(value: string): value is CompactionReport["reason"] {
  return ["snip", "microcompact", "autocompact", "reactive_compact", "manualcompact", "purecompact"].includes(value);
}

function formatCompactionReportSummary(report: CompactionReport): string {
  return `${report.newWindowMessages} message(s) in new window, ${report.preservedUserMessages} user message(s) preserved`;
}

function thinkingLine(text: string, live = false): Omit<UiLine, "id"> {
  return { kind: "thinking", title: titleForKind("thinking"), text, previewStyle: "summary", summaryMaxLines: THINKING_SUMMARY_MAX_LINES, live };
}

function formatToolUse(toolUse: ToolUseRequest): Omit<UiLine, "id"> {
  const activity = toolActivity(toolUse.input, "running");
  const toolPresentation = toolPresentationForSource(toolUse.name);
  const presentationLevel = toolPresentationLevel(toolUse.name, toolUse.input);
  if (toolUse.name === "plan_update" && isWebPlanPayload(toolUse.input)) return { kind: "tool", activity, toolName: toolUse.name, toolPresentation, toolUseId: toolUse.id, title: toolPresentation.label, bodyTitle: webPlanBodyTitle(toolUse.input), text: serializeWebPlanPayload(toolUse.input), presentationLevel, collapsible: true };
  if (toolUse.name === "image_create") return { kind: "tool", activity, toolName: toolUse.name, toolPresentation, toolUseId: toolUse.id, title: toolPresentation.label, bodyTitle: "图片模型处理中", text: JSON.stringify(toolUse.input ?? {}, null, 2), format: "plain", previewStyle: "summary", presentationLevel: "primary", collapsible: true };
  const summary = summarizeToolUse(toolUse.name, toolUse.input);
  const agentComm = agentCommForToolUse(toolUse.name, toolUse.input);
  return { kind: "tool", activity, toolName: toolUse.name, toolPresentation, toolUseId: toolUse.id, title: toolPresentation.label, bodyTitle: summary.bodyTitle, text: summary.text, toolDisplay: buildToolUseDisplay(toolUse.name, toolUse.input), previewStyle: "summary", presentationLevel: agentComm ? "primary" : presentationLevel, ...(agentComm ? { agentComm } : {}), collapsible: true };
}

function formatToolResultLine(toolName: string, output: unknown, ok: boolean, presentToolResult?: UiToolResultPresenter): Omit<UiLine, "id"> {
  // Hidden fallback reports in historical agent payloads must not enter line.text
  // even when the frontend suppresses the ordinary result preview.
  const agentComm = agentCommForToolResult(toolName, output, ok);
  const authorized = sanitizeAgentToolPayload(toolName, output);
  if (toolName.startsWith("subagent_")) output = authorized.value;
  const presentation = normalizeToolResultPresentation(presentToolResult?.(toolName, output, ok));
  const resources = presentation?.resources ?? toolResources(output);
  const formatted = resources?.length
    ? { text: ok ? "资源已准备好。" : "资源准备失败。", full: true, bodyTitle: ok ? "资源已就绪" : "资源准备失败" }
    : formatToolResult(toolName, toolName.startsWith("subagent_") ? redactToolDetail(output) : output, ok);
  return {
    kind: ok ? "tool" : "error",
    observation: toolObservationResult(toolName, output),
    toolError: ok ? undefined : toolErrorText(output, ok).slice(0, 2000),
    toolName,
    toolPresentation: toolPresentationForSource(toolName),
    title: presentation?.title ?? toolTitle(toolName, "finished"),
    bodyTitle: presentation?.bodyTitle ?? formatted.bodyTitle,
    titleStatus: ok ? "success" : "failure",
    imageResult: toolName === "image_create" ? imageResultMetadata(output) : undefined,
    text: presentation?.text ?? formatted.text,
    toolDisplay: resources?.length ? undefined : buildToolResultDisplay(toolName, output, ok),
    format: formatted.format,
    live: false,
    previewStyle: formatted.full ? undefined : "summary",
    summaryMaxLines: formatted.summaryMaxLines,
    presentationLevel: agentComm ? "primary" : presentation?.presentationLevel ?? toolPresentationLevel(toolName, output),
    ...(agentComm ? { agentComm } : {}),
    resources,
    collapsible: true,
  };
}

function toolPresentationLevel(toolName: string, payload: unknown): UiLine["presentationLevel"] {
  if (toolName === "image_create") return "primary";
  if (!isRecord(payload)) return "process";
  const direct = payload.presentationLevel;
  const ui = isRecord(payload.ui) ? payload.ui.presentationLevel : undefined;
  const underscoredUi = isRecord(payload._ui) ? payload._ui.presentationLevel : undefined;
  return [direct, ui, underscoredUi].some((value) => value === "primary") ? "primary" : "process";
}

function toolUiMetadata(payload: unknown): Record<string, unknown> | undefined {
  if (!isRecord(payload)) return undefined;
  const containers = [payload, payload.output, payload.result].filter(isRecord);
  for (const container of containers) {
    if (isRecord(container._ui)) return container._ui;
    if (isRecord(container.ui)) return container.ui;
  }
  return undefined;
}

function toolResources(payload: unknown): UiResource[] | undefined {
  const ui = toolUiMetadata(payload);
  if (!ui || !Array.isArray(ui.resources)) return undefined;
  return normalizeUiResources(ui.resources);
}

function normalizeUiResources(values: unknown): UiResource[] | undefined {
  if (!Array.isArray(values)) return undefined;
  const resources = values.flatMap((value): UiResource[] => {
    if (!isRecord(value)) return [];
    const kind = stringValue(value.kind);
    const url = stringValue(value.url);
    if (!kind || !url || !safeResourceUrl(url)) return [];
    return [{
      kind,
      url,
      reference: stringValue(value.reference) ?? canonicalResourceReference(url),
      label: stringValue(value.label),
      downloadName: stringValue(value.downloadName),
      sizeBytes: numberValue(value.sizeBytes),
      expiresAt: numberValue(value.expiresAt),
      mimeType: stringValue(value.mimeType),
      height: clampResourceHeight(numberValue(value.height)),
    }];
  });
  return resources.length > 0 ? resources : undefined;
}

function canonicalResourceReference(url: string): string {
  return url.startsWith("/") ? `sandbox:${url}` : url;
}

function clampResourceHeight(value: number | undefined): number | undefined {
  return value === undefined ? undefined : Math.max(240, Math.min(1600, Math.round(value)));
}

function normalizeToolResultPresentation(value: unknown): UiToolResultPresentation | undefined {
  if (!isRecord(value)) return undefined;
  const level = value.presentationLevel === "primary" || value.presentationLevel === "process" ? value.presentationLevel : undefined;
  return {
    title: stringValue(value.title),
    bodyTitle: stringValue(value.bodyTitle),
    text: stringValue(value.text),
    presentationLevel: level,
    resources: normalizeUiResources(value.resources),
  };
}

function runtimeToolResultPresenter(runtime: Pick<WebRuntime, "engine"> & Partial<Pick<WebRuntime, "pluginSupport">>): UiToolResultPresenter {
  return (toolName, output, ok) => {
    const support = runtime.pluginSupport;
    if (!support) return undefined;
    const sessionId = runtime.engine.snapshot().session?.sessionId;
    for (const plugin of activeWebRuntimePlugins(support.catalog, support.overrides)) {
      if (typeof plugin.presentToolResult !== "function") continue;
      try {
        const presentation = plugin.presentToolResult({ toolName, output, ok, sessionId });
        if (presentation !== undefined && presentation !== null) return presentation;
      } catch (error) {
        console.warn(`plugin ${plugin.id} failed to present ${toolName}:`, error);
      }
    }
    return undefined;
  };
}

function safeResourceUrl(value: string): boolean {
  return /^(?:https?:\/\/|\/)/i.test(value) && !/^\/\//.test(value);
}

function toolTitle(toolName: string, _phase: "running" | "finished"): string {
  return builtinToolPresentation(toolName)?.label ?? toolName;
}

function summarizeToolUse(toolName: string, input: unknown): { text: string; bodyTitle?: string } {
  const purpose = toolUsePurpose(toolName, input);
  return {
    bodyTitle: purpose,
    text: purpose ? `目的：${purpose}` : "正在执行工具…",
  };
}

function toolUsePurpose(toolName: string, input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  const description = typeof input.description === "string" ? input.description.trim() : "";
  if (description) return description;
  const taskId = stringValue(input.task_id);
  if (toolName === "subagent_output") return taskId ? `读取子任务 ${taskId} 的输出` : "读取子任务输出";
  if (toolName === "subagent_list") return "查看子任务状态";
  if (toolName === "subagent_get") return taskId ? `查看子任务 ${taskId}` : "查看子任务";
  if (toolName === "subagent_stop") return taskId ? `停止子任务 ${taskId}` : "停止子任务";
  if (toolName === "subagent_resume") return taskId ? `恢复子任务 ${taskId}` : "恢复子任务";
  if (toolName === "subagent_message") return stringValue(input.target) ? `向 ${stringValue(input.target)} 发送消息` : "发送子任务消息";
  if (toolName === "expose_downloads") return "准备网页下载链接";
  if (toolName === "file_read" && typeof input.path === "string") return `读取 ${path.basename(input.path)}`;
  if (toolName === "file_list" && typeof input.path === "string") return `查看 ${input.path}`;
  if (toolName === "file_search" && typeof input.query === "string") return `搜索 ${input.query}`;
  if (toolName === "file_write" && typeof input.path === "string") return `写入 ${path.basename(input.path)}`;
  if (toolName === "file_edit" && typeof input.path === "string") return `修改 ${path.basename(input.path)}`;
  return undefined;
}

function mergePresentationLevel(result: UiLine["presentationLevel"], started: UiLine["presentationLevel"]): UiLine["presentationLevel"] {
  return result === "primary" || started === "primary" ? "primary" : result ?? started;
}

function mergeToolDisplays(result: UiToolDisplay | undefined, started: UiToolDisplay | undefined): UiToolDisplay | undefined {
  if (!result) return started;
  if (!started) return result;
  const facts = [...started.facts];
  for (const fact of result.facts) {
    const existing = facts.findIndex((item) => item.label === fact.label);
    if (existing >= 0) facts[existing] = fact;
    else facts.push(fact);
  }
  const subject = result.subject || started.subject;
  const purpose = result.purpose || started.purpose;
  return normalizeToolDisplay({
    subject,
    purpose,
    facts,
    previews: result.previews.length > 0 ? result.previews : started.previews,
  });
}

function normalizeToolDisplay(display: UiToolDisplay): UiToolDisplay {
  let subject = display.subject?.trim() || undefined;
  const purpose = display.purpose?.trim() || undefined;
  if (subject && purpose && normalizeDisplayText(subject) === normalizeDisplayText(purpose)) subject = undefined;
  const visibleText = new Set([subject, purpose].filter((value): value is string => Boolean(value)).map(normalizeDisplayText));
  const facts = display.facts.filter((fact) => {
    const normalized = normalizeDisplayText(fact.value);
    const identity = `${fact.label}\0${normalized}`;
    if (!normalized || visibleText.has(identity)) return false;
    visibleText.add(identity);
    return true;
  });
  const previews = display.previews.filter((preview) => {
    // Keep identical nonempty streams, but never render empty output panels.
    if (/^(stdout|stderr)(?:$|[（ ·])/.test(preview.label ?? "")) return !!preview.content.trim();
    const normalized = normalizeDisplayText(preview.content);
    if (!normalized || visibleText.has(normalized)) return false;
    visibleText.add(normalized);
    return true;
  });
  return { subject, purpose, facts, previews };
}

function normalizeDisplayText(value: string): string {
  return value.replace(/\s+/gu, " ").trim().toLowerCase();
}

function buildToolUseDisplay(toolName: string, input: unknown): UiToolDisplay {
  const data = isRecord(input) ? input : {};
  const purpose = toolUsePurpose(toolName, input);
  const subject = toolName === "terminal_run" ? undefined : toolDisplaySubject(toolName, data);
  const facts: UiToolFact[] = [];
  const previews: UiToolPreview[] = [];
  if (TERMINAL_TOOLS.has(toolName)) {
    // Command, session and input are rendered from the call input itself.
  } else if (toolName === "file_search") pushToolFact(facts, "范围", data.path, true);
  else if (toolName === "image_inspect") pushToolFact(facts, "图片", arrayLabel(data.imageRefs), true);
  else if (toolName === "image_create") {
    pushToolFact(facts, "模式", data.mode === "edit" ? "编辑" : "生成");
    pushToolFact(facts, "名称", data.semanticName);
  } else if (toolName === "expose_downloads") pushToolFact(facts, "文件", arrayLabel(data.paths), true);
  else if (toolName === "subagent_message") {
    if (typeof data.message === "string" && data.message.trim()) previews.push({ kind: "text", content: data.message });
  }
  else if (toolName.startsWith("subagent_")) pushToolFact(facts, "任务", data.task_id, true);
  else if (toolName.startsWith("secret_")) {
    pushToolFact(facts, "密钥", data.key, true);
    pushToolFact(facts, "用途", data.reason);
  }
  return normalizeToolDisplay({ subject, purpose, facts, previews });
}

function buildToolResultDisplay(toolName: string, output: unknown, ok: boolean): UiToolDisplay {
  const data = toolName.startsWith("subagent_") ? subagentHeader(output) : isRecord(output) ? output : {};
  const facts: UiToolFact[] = [];
  const previews: UiToolPreview[] = [];
  let subject = toolDisplaySubject(toolName, data);
  let purpose = stringValue(data.description);

  if (FILE_TOOLS.has(toolName)) {
    // Content lives once, in the observation projection (plus the call input for edits/writes).
    subject = toolName === "file_search" ? stringValue(data.query) : stringValue(data.path) || subject;
    if (toolName === "file_read" && numberValue(data.startLine) !== undefined && numberValue(data.endLine) !== undefined) pushToolFact(facts, "范围", `${data.startLine}–${data.endLine} 行`);
  } else if (TERMINAL_TOOLS.has(toolName)) {
    // The command is the call input and the output lives once, in the observation projection.
    subject = undefined;
    purpose = undefined;
  } else if (toolName === "web_search") {
    // The query is the call input; results live once, in the observation projection.
    subject = undefined;
  } else if (toolName === "image_create") {
    subject = stringValue(data.semanticName);
    pushToolFact(facts, "图片", `${numberValue(data.returnedImages) ?? arrayLength(data.images)} 张`);
    pushToolFact(facts, "请求尺寸", data.size === "auto" ? "auto（自动策略）" : data.size);
  } else if (toolName === "image_inspect") {
    subject = arrayLabel(data.imageRefs);
  } else if (toolResources(output)?.length) {
    subject = toolResources(output)?.map((item) => item.label || item.downloadName).filter(Boolean).join("、");
  } else if (toolName.startsWith("subagent_") || toolName === "subagent_run") {
    subject = stringValue(data.description) || stringValue(data.task_id) || stringValue(data.agent_id);
    facts.push(...subagentStatusFacts(toolName, output, ok));
    pushToolFact(facts, "轮次", data.run_generation);
    pushToolFact(facts, "待交付", data.pending_messages);
  } else if (toolName === "subagent_message") {
    subject = stringValue(data.target);
  } else if (toolName.startsWith("secret_")) {
    subject = stringValue(data.key);
    pushToolFact(facts, "密钥", data.key, true);
    if (toolName === "secret_list") pushToolFact(facts, "数量", `${arrayLength(data.secrets)} 项`);
  } else if (toolName === "subagent_report") {
  } else {
    if (!BUTLER_ONLY.some(name => name === toolName)) subject = subject || stringValue(data.path) || stringValue(data.id) || stringValue(data.name);
  }
  return normalizeToolDisplay({ subject, purpose, facts, previews });
}

function toolDisplaySubject(toolName: string, data: Record<string, unknown>): string | undefined {
  if (["file_read", "file_write", "file_edit", "file_list"].includes(toolName)) return stringValue(data.path);
  if (toolName === "terminal_run") return stringValue(data.cmd) || stringValue(data.command);
  if (toolName === "file_search" || toolName === "web_search") return stringValue(data.query);
  if (toolName === "image_create") return stringValue(data.semanticName);
  if (toolName === "subagent_message") return stringValue(data.target);
  if (toolName.startsWith("subagent_")) return stringValue(data.task_id);
  return undefined;
}

function pushToolPreview(previews: UiToolPreview[], label: string | undefined, kind: UiToolPreview["kind"], value: unknown): void {
  if (typeof value !== "string" || !value.trim()) return;
  const content = value.replace(/\r\n/g, "\n").trim();
  previews.push({ label, kind, content: truncate(content, 1400) });
}


function pushToolFact(facts: UiToolFact[], label: string, value: unknown, code = false, tone: UiToolFact["tone"] = "neutral"): void {
  const normalized = stringValue(value);
  if (!normalized || facts.some((fact) => fact.label === label && fact.value === normalized)) return;
  facts.push({ label, value: truncate(normalized, 220), code, tone });
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.replace(/\s+/gu, " ").trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function arrayLength(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function arrayLabel(value: unknown): string | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).join("、") : undefined;
}

function formatDuration(durationMs: number): string {
  return durationMs >= 1000 ? `${(durationMs / 1000).toFixed(durationMs >= 10000 ? 0 : 1)} 秒` : `${durationMs} 毫秒`;
}

function taskStatusDisplay(value: unknown, ok: boolean): string {
  const labels: Record<string, string> = { pending: "排队中", queued: "排队中", running: "运行中", completed: "已完成", failed: "失败", killed: "已停止", stopped: "已停止" };
  const status = stringValue(value);
  return status ? labels[status] ?? status : ok ? "已完成" : "失败";
}

const FILE_TOOLS = new Set(["file_read", "file_list", "file_search", "file_edit", "file_write"]);
const TERMINAL_TOOLS = new Set(["terminal_run", "terminal_control"]);

/** One line only; the content itself is rendered from the observation projection. */
function fileToolResultText(toolName: string, output: Record<string, unknown>, ok: boolean): string {
  const error = typeof output.error === "string" ? output.error : undefined;
  if (!ok || error) return error ?? "failed";
  const target = stringValue(output.path) ?? "";
  if (toolName === "file_read") return output.startLine === undefined ? target : `${target}:${output.startLine}-${output.endLine}/${output.totalLines}`;
  if (toolName === "file_search") {
    const count = typeof output.matches === "number" ? output.matches : Array.isArray(output.matches) ? output.matches.length : 0;
    return `${stringValue(output.query) ?? ""}: ${count}${output.truncated === true ? "+" : ""}`;
  }
  if (toolName === "file_list") return output.type === "file" ? target : `${target}: ${String(output.files ?? output.totalFiles ?? 0)}/${String(output.dirs ?? output.totalDirectories ?? 0)}`;
  if (toolName === "file_edit" && Array.isArray(output.startLines)) return `${target}:${output.startLines.join(",")}`;
  return target;
}

function formatToolResult(toolName: string, output: unknown, ok: boolean): { text: string; bodyTitle?: string; format?: UiLine["format"]; full?: boolean; summaryMaxLines?: number } {
  // The structured observation owns the butler result. Do not duplicate raw alarms, IDs or history in line.text.
  if (BUTLER_ONLY.some(name => name === toolName)) return { text: ok ? "" : toolErrorText(output, ok) };
  if (FILE_TOOLS.has(toolName) && isRecord(output)) return { text: fileToolResultText(toolName, output, ok) };
  if (TERMINAL_TOOLS.has(toolName) && isRecord(output)) return { text: terminalResultText(output, ok) };
  if (toolName === "web_search" && isRecord(output)) return { text: formatWebSearchToolResult(output, ok) };
  if (toolName === "image_create" && isRecord(output)) return { text: formatImageGenerationToolResult(output, ok), format: "plain", summaryMaxLines: 4 };
  const resources = toolResources(output);
  if (resources?.length) return { text: ok ? "资源已准备好。" : "资源准备失败。", full: true, bodyTitle: ok ? "资源已就绪" : "资源准备失败" };
  if (toolName === "plan_update" && isWebPlanPayload(output)) return { text: serializeWebPlanPayload(output), full: true, bodyTitle: webPlanBodyTitle(output) };
  // Current results carry only the progress; the plan itself is the call input.
  if (toolName === "plan_update" && isRecord(output) && typeof output.progress === "string") return { text: output.progress };
  if (typeof output === "string") return { text: output, format: hasAnsi(output) ? "ansi" : undefined, summaryMaxLines: EXPANDED_SUMMARY_MAX_LINES };
  return { text: `${ok ? "ok" : "failed"}\n${formatReplData(output, 6000)}`, summaryMaxLines: EXPANDED_SUMMARY_MAX_LINES };
}

/** One line; images, prompt and parameters are rendered from the image blocks, call input and imageResult. */
function formatImageGenerationToolResult(output: Record<string, unknown>, ok: boolean): string {
  const error = typeof output.error === "string" ? output.error : undefined;
  if (!ok || error) return error ?? "image generation failed";
  const count = typeof output.returnedImages === "number" ? output.returnedImages : Array.isArray(output.images) ? output.images.length : 0;
  const warnings = Array.isArray(output.warnings) ? output.warnings.length : 0;
  return `${count} image${count === 1 ? "" : "s"}${warnings ? `, ${warnings} warning${warnings === 1 ? "" : "s"}` : ""}`;
}

function imageGenerationDuration(output: Record<string, unknown>): number | undefined {
  const value = output.duration ?? output.elapsed ?? output.durationMs ?? output.elapsedMs ?? output.duration_ms;
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : undefined;
}

/** One line; results are rendered from the observation projection. */
function formatWebSearchToolResult(output: Record<string, unknown>, ok: boolean): string {
  const error = typeof output.error === "string" ? output.error : undefined;
  if (!ok || error) return error ?? "search failed";
  if (typeof output.summary === "string") return "summary";
  const count = Array.isArray(output.results) ? output.results.length : 0;
  return `${count} result${count === 1 ? "" : "s"}${output.truncated === true ? "+" : ""}`;
}

function formatReplData(value: unknown, maxLength: number): string {
  return truncate(formatReplValue(value), maxLength);
}

function formatReplValue(value: unknown, indent = 0, seen = new WeakSet<object>()): string {
  if (typeof value === "string") return value;
  if (value === null || typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  if (value === undefined) return "undefined";
  if (typeof value === "function") return `[Function${value.name ? `: ${value.name}` : ""}]`;
  if (typeof value === "symbol") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return formatReplValue({ name: value.name, message: value.message, stack: value.stack }, indent, seen);
  if (Array.isArray(value)) return formatReplArray(value, indent, seen);
  if (isRecord(value)) return formatReplObject(value, indent, seen);
  return String(value);
}

function formatReplArray(value: unknown[], indent: number, seen: WeakSet<object>): string {
  if (value.length === 0) return "[]";
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  const pad = " ".repeat(indent);
  const childIndent = indent + 2;
  const lines = value.map((item) => isReplScalar(item) ? `${pad}- ${formatReplValue(item, childIndent, seen)}` : `${pad}-\n${formatReplValue(item, childIndent, seen)}`);
  seen.delete(value);
  return lines.join("\n");
}

function formatReplObject(value: Record<string, unknown>, indent: number, seen: WeakSet<object>): string {
  const entries = Object.entries(value).filter(([, entryValue]) => entryValue !== undefined);
  if (entries.length === 0) return "{}";
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  const pad = " ".repeat(indent);
  const childIndent = indent + 2;
  const lines = entries.map(([key, entryValue]) => {
    const label = `${pad}${key}:`;
    if (isReplScalar(entryValue)) return `${label} ${formatReplValue(entryValue, childIndent, seen)}`;
    const formatted = formatReplValue(entryValue, childIndent, seen);
    return formatted === "[]" || formatted === "{}" || formatted === "[Circular]" ? `${label} ${formatted}` : `${label}\n${formatted}`;
  });
  seen.delete(value);
  return lines.join("\n");
}

function isReplScalar(value: unknown): boolean {
  return value === null || value === undefined || typeof value !== "object" || value instanceof Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasAnsi(value: string): boolean {
  return /\x1b\[[0-9;]*m/.test(value);
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, Math.max(0, maxLength - 3))}...`;
}

function estimateTokens(text: string): number {
  return text ? Math.max(1, Math.ceil(text.length / 4)) : 0;
}

function formatUsageTotals(totals: UsageTotals): string {
  const totalLabel = totals.computedTotalTokens ? "Total tokens (computed)" : "Total tokens";
  return [
    "Session usage:",
    `  Requests: ${formatNumber(totals.requests)}`,
    `  Input tokens: ${formatNumber(totals.inputTokens)}`,
    `  Output tokens: ${formatNumber(totals.outputTokens)}`,
    `  ${totalLabel}: ${formatNumber(totals.totalTokens)}`,
    `  Reasoning tokens: ${formatNumber(totals.reasoningTokens)}`,
    `  Cached input tokens: ${formatNumber(totals.cachedTokens)}`,
  ].join("\n");
}

function formatManualCompaction(result: CompactionResult): string {
  if (!result.changed) return "No conversation context available to compact.";
  const preservedUsers = result.report?.preservedUserMessages ?? result.messages.filter((message) => message.metadata?.compactPreservedUser === true).length;
  return `context compacted: ${result.messages.length} message(s) in new window, ${preservedUsers} user message(s) preserved`;
}

function formatPureCompaction(result: CompactionResult): string {
  if (!result.changed) return "No context available to purify.";
  return `pure context compacted: ${result.messages.length} sanitized message(s) retained, ${formatNumber(result.charsFreed ?? result.tokensFreed ?? 0)} chars removed; raw command/log/code details omitted`;
}

function formatNumber(value: number | undefined): string {
  return value === undefined ? "?" : new Intl.NumberFormat("en-US").format(Math.round(value));
}

const TERMINAL_OUTPUT_FLUSH_MS = 100;
const TERMINAL_OUTPUT_EVENT_MAX_CHARS = 40_000;
const THINKING_SUMMARY_MAX_LINES = 1000;
const EXPANDED_SUMMARY_MAX_LINES = 1000;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runWebServer().catch((error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exitCode = 1;
  });
}

/** `project` filter value selecting sessions that belong to no project. */
export const NO_PROJECT = "__none__";

/** Same directory (case-insensitive on Windows). */
export function sameWorkspacePath(left: string | undefined | null, right: string | undefined | null): boolean {
  if (!left || !right) return false;
  const a = path.resolve(left), b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function resolveProjectFor(repl: WebRepl, value: unknown): Promise<WebActionResult<{ project: string }>> {
  const host = repl as WebRepl & { resolveProjectDirectory?: (value: string) => Promise<string> };
  if (typeof value !== "string" || !value.trim()) return actionFailure("INVALID_REQUEST", "project must be an absolute directory");
  if (!host.resolveProjectDirectory) return actionFailure("CWD_NOT_CONFIGURED", "projects are not configured");
  try { return { ok: true, project: await host.resolveProjectDirectory(value) }; }
  catch (error) { return actionFailure("PROJECT_INVALID", error instanceof Error ? error.message : String(error)); }
}
