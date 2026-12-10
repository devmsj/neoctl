import { ToolInputStream } from '../model/tool-input-stream.js';
import { QueryTimingState, type TimingClock, type TimingRecord } from "./query-timing.js";
import { ModelSpeedMeter, globalModelSpeedStore, type ModelSpeedLiveHandle } from "./model-speed.js";
import { abortableStream } from "./abortable-stream.js";
import { withThinkingLifecycle } from "../model/thinking-lifecycle.js";
import { InMemoryAppState } from "../app/app-state.js";
import type { Compactor, ContextBudgetOptions, CompactionResult } from "../context/compaction.js";
import { ModelDrivenCompactor, withCompactionReport } from "../context/compaction.js";
import type { ContextManager, RuntimeContext } from "../context/context-manager.js";
import type { PromptSection } from "../context/prompts.js";
import { AdditionalPromptContextManager, DefaultContextManager } from "../context/context-manager.js";
import { discardsPartialOutput, type ModelGateway, type ModelRequest, type ModelStreamEvent, type ReasoningConfig } from "../model/model-gateway.js";
import { ModelAPIError } from "../model/errors.js";
import { AGENT_REPORT_TOOL_NAME } from "../agents/agent-report-tool.js";
import { supportsImageInput } from "../model/context-window.js";
import type { ToolRegistry } from "../tools/registry.js";
import { renderToolOutcome } from "../tools/run-tool-use.js";
import { runTools, type RunToolsEvent } from "../tools/tool-orchestration.js";
import type { CanUseTool, ToolResult, ToolUseContext } from "../tools/tool.js";
import type { ContextMetrics, AgentEvent } from "../types/events.js";
import { createTaskNotificationMessage, createTextMessage, createThinkingMessage, withoutThinkingBlocks, type Message, type MessageBlock, type ToolUseRequest } from "../types/messages.js";
import {
  applyToolResultBudget,
  ensureToolResultPairing,
  getMessagesAfterCompactBoundary,
  applyRuntimeContextForPromptCache,
  createRuntimeContextMessage,
  createRuntimeTimeMessage,
} from "./message-pipeline.js";
import {
  createInitialState,
  MAX_REACTIVE_COMPACT_ATTEMPTS,
  nextTracking,
  type QueryState,
  type TerminalReason,
} from "./state.js";
import { AssistantOutputFilter } from "./assistant-output-filter.js";
import { buildContextMetricsAsync, buildContextMetricsConcurrent, computeStaticTokensAsync } from "./context-metrics.js";
import { ContextTokenCalibration } from "./context-token-calibration.js";
import { buildPromptCacheDiagnosticsAsync } from "./prompt-cache-telemetry.js";
import type { ImageRetention } from "./image-registry.js";
import { withCompactionProgress, type CompactionStarted } from "./compaction-progress.js";
import { SessionImageStore } from "./session-images.js";
import { getImageRegistryFromMessages } from "./message-pipeline.js";
import { imageReference, isHistoricalUserMessage, omitHistoricalUserImagePixels } from "./historical-images.js";

export interface SessionSettingsPatch {
  model?: string;
  reasoning?: ReasoningConfig | null;
  fastMode?: boolean;
  contextWindowTokens?: number;
  compact?: boolean;
}

import { streamWithFastModeFallback } from "../model/fast-mode.js";

export interface BeforeTurnUpdate {
  modelGateway?: ModelGateway;
  /** Only changed fields; never a full settings snapshot. */
  settings?: SessionSettingsPatch;
  compaction?: CompactionResult;
}

export interface QueryOptions {
  /** Safe boundary before context construction, never inside streaming/retries/tools.
   * Compaction is calculated from these authoritative query messages, not engine history.
   */
  beforeTurn?: (messages: readonly Message[], onCompactionStart?: CompactionStarted, onCompactionDelta?: (text: string) => void, onRetry?: ContextBudgetOptions["onRetry"]) => BeforeTurnUpdate | undefined | Promise<BeforeTurnUpdate | undefined>;
  /** Provider-private replay epoch for the next request (see QueryEngine); new artifacts are stamped with it. */
  providerEpoch?: () => string;
  /** Synchronous check at a request's commit boundary: session settings were accepted after the turn boundary. */
  hasPendingSettings?: () => boolean;
  /** Applies those settings (never a compaction) and returns what changed. */
  takePendingSettings?: () => Promise<BeforeTurnUpdate | undefined>;
  /** Synchronous inbox handoff immediately before a model request. */
  takePendingMessages?: () => Message[];
  agentId: string;
  model?: string;
  reasoning?: ReasoningConfig | null;
  queryOrigin?: string;
  serviceTier?: ModelRequest["serviceTier"];
  fastMode?: boolean;
  getFastModeRevision?: () => number;
  onFastModeFallback?: (revision: number) => number | undefined;
  maxOutputTokensOverride?: number;
  contextWindowTokensOverride?: number;
  maxTurns?: number;
  abortSignal?: AbortSignal;
  /** Stop the query loop immediately after a successful agent_report tool result. */
  stopOnAgentReport?: boolean;
  /** Tool name that counts as the final subagent report. */
  agentReportToolName?: string;
  /** Force model tool selection for this query run. Used for protocol finalization turns. */
  toolChoice?: ModelRequest["toolChoice"];
  /** Resolved workspace root for tools (e.g. subagent `cwd` from parent `agent` tool). */
  workspaceCwd?: string;
  /** Runtime instructions appended at the next model-turn boundary. */
  requestContext?: Record<string, unknown>;
  /** Called immediately before the model gateway receives this request context. */
  onRequestContextConsumed?: () => void;
  /**
   * Native cooperative yield point checked after a complete model turn and its
   * tool results have been appended. Returning true stops before the next model
   * turn, so callers can enqueue another user input without aborting a tool or
   * cutting through provider streaming.
   */
  stopAfterTurn?: (state: QueryState) => boolean;
  /**
   * Consulted when the model ends the run on its own (no tool calls, or a butler's wake_me). A returned runtime
   * message is appended and one more model turn runs instead of ending; undefined ends the run as usual. Callers
   * decide how often they intervene (e.g. once per run).
   */
  beforeTurnEnd?: (state: QueryState) => Message | undefined;
}

export interface TurnResources {
  tools: ToolRegistry;
  promptSections?: readonly PromptSection[];
  release: () => void;
}

export interface QueryDependencies {
  /** Acquired synchronously at each model-turn boundary, held through its tool batch. */
  acquireTurnResources?: () => TurnResources;
  /** Observability sink only; never included in prompt/context construction. */
  onTiming?: (record: TimingRecord) => void;
  onTimingState?: (state: QueryTimingState) => void;
  timingClock?: TimingClock;
  /** Wall clock for model-visible time, independent of observability timing. */
  runtimeNow?: () => Date;
  modelGateway: ModelGateway;
  contextTokenCalibration?: ContextTokenCalibration;
  tools: ToolRegistry;
  contextManager?: ContextManager;
  compactor?: Compactor;
  contextBudget?: ContextBudgetOptions;
  canUseTool?: CanUseTool;
  maxToolResultSerializedLength?: number;
  toolResultMemory?: ToolUseContext["toolResultMemory"];
  session?: ToolUseContext["session"];
  imageStore?: SessionImageStore;
  secrets?: ToolUseContext["secrets"];
  secretRedactions?: ToolUseContext["secretRedactions"];
  recordContentReplacements?: ToolUseContext["recordContentReplacements"];
  taskNotificationSource?: TaskNotificationSource;
  exportToolCalls?: (calls: ToolUseRequest[]) => void;
  applyCompaction?: (result: CompactionResult) => void | Promise<void>;
}

export interface TaskNotificationSource {
  /** displaySource/description are display metadata only; they never enter the notification text the model reads. */
  collectUnnotifiedCompletions(sessionDir?: string): { taskId: string; agentId: string; status: string; type: string; content: string; runGeneration?: number; reportStatus?: string; displaySource?: string; description?: string; duty?: string }[];
  markNotified(taskId: string, runGeneration?: number): void;
  /** Semantic progress of running subagents since the main agent last saw it (consumed on collection). */
  collectProgressUpdates?(sessionDir?: string): { taskId: string; agentId: string; content: string; duty?: string }[];
}

interface ModelTurnOutput {
  assistantMessages: Message[];
  toolUses: ToolUseRequest[];
  previousResponseId?: string;
  incompleteReason?: string;
  incompleteDetail?: string;
}

interface PreparedMessages {
  messagesForQuery: Message[];
  compactedMessages: Message[];
  compaction?: CompactionResult;
  metrics: ContextMetrics;
}

export async function* query(
  messages: Message[],
  dependencies: QueryDependencies,
  options: QueryOptions,
): AsyncGenerator<AgentEvent, TerminalReason, void> {
  const imageStore = dependencies.imageStore ?? await SessionImageStore.open(dependencies.session?.sessionDir, options.agentId);
  if (!dependencies.imageStore) await imageStore.seedLegacyRegistry(getImageRegistryFromMessages(messages));
  dependencies = { ...dependencies, imageStore, contextTokenCalibration: dependencies.contextTokenCalibration ?? new ContextTokenCalibration() };
  // One catalog transaction for the whole history (not one lock + read + compare per image message per turn).
  const normalizedMessages = await imageStore.persistMessages(messages, { touch: false });
  // Restart between transcript append and task ACK: consume the existing receipt, never inject it twice.
  reconcileTaskDeliveries(normalizedMessages, dependencies.taskNotificationSource, dependencies.session?.sessionDir);
  const initialState = createInitialState(normalizedMessages, {
    model: options.model,
  });
  initialState.maxOutputTokensOverride = options.maxOutputTokensOverride;

  const timing = new QueryTimingState(dependencies.timingClock, messages.slice().reverse().find(message => message.role === "user" && !message.isMeta)?.id);
  let outcome = "consumer_closed";
  try {
    dependencies.onTimingState?.(timing);
    const started = timing.snapshot();
    dependencies.onTiming?.(started);
    yield { type: "timing.updated", timing: started };
    const terminal = yield* queryLoop(initialState, dependencies, options, timing);
    outcome = terminal;
    const completed = timing.finish(terminal);
    for (const record of completed) dependencies.onTiming?.(record);
    for (const record of completed) yield { type: "timing.updated", timing: record };
    yield { type: "terminal", reason: terminal };
    return terminal;
  } catch (error) {
    outcome = options.abortSignal?.aborted ? "aborted_streaming" : "error";
    if (options.abortSignal?.aborted) {
      for (const record of timing.finish(outcome)) { dependencies.onTiming?.(record); yield { type: "timing.updated", timing: record }; }
      yield { type: "terminal", reason: "aborted_streaming" };
      return "aborted_streaming";
    }
    throw error;
  } finally {
    // Never yield here: a consumer calling return() may never resume us.
    for (const record of timing.finish(outcome)) dependencies.onTiming?.(record);
  }
}

async function* queryLoop(
  initialState: QueryState,
  dependencies: QueryDependencies,
  options: QueryOptions,
  timing: QueryTimingState,
): AsyncGenerator<AgentEvent, TerminalReason, void> {
  const contextManager = dependencies.contextManager ?? new DefaultContextManager();
  const compactor = dependencies.compactor ?? new ModelDrivenCompactor(dependencies.modelGateway);
  const appState = new InMemoryAppState(options.agentId, options.workspaceCwd);
  const maxTurns = options.maxTurns;
  let state = initialState;
  let toolContext: ToolUseContext = {
    agentId: options.agentId,
    isSubagent: options.queryOrigin === "subagent",
    abortSignal: options.abortSignal,
    tools: dependencies.tools,
    appState,
    options: {
      mainLoopModel: options.model,
      modelGateway: dependencies.modelGateway,
      reasoning: options.reasoning,
      contextWindowTokensOverride: options.contextWindowTokensOverride,
      maxOutputTokensOverride: options.maxOutputTokensOverride,
      serviceTier: options.serviceTier,
      fastMode: options.fastMode,
    },
    toolResultMemory: dependencies.toolResultMemory,
    trackTaskDelivery: !!dependencies.taskNotificationSource,
    session: dependencies.session,
    imageStore: dependencies.imageStore,
    secrets: dependencies.secrets,
    secretRedactions: dependencies.secretRedactions,
    recordContentReplacements: dependencies.recordContentReplacements,
    emit: () => undefined,
  };

  while (true) {
    if (options.abortSignal?.aborted) return "aborted_streaming";
    if (maxTurns !== undefined && state.turnCount >= maxTurns) return "max_turns";

    const update = yield* withCompactionProgress((started, delta, retry) => options.beforeTurn?.(state.messages, started, delta, retry), options.abortSignal);
    applySettingsUpdate(update, state, options, dependencies);
    if (update?.compaction && !update.compaction.changed) await dependencies.applyCompaction?.(update.compaction);
    if (update?.compaction?.changed) {
      dependencies.contextTokenCalibration?.reset();
      state = { ...state, messages: update.compaction.messages, modelInputMessages: undefined, previousResponseId: undefined };
      await dependencies.applyCompaction?.(update.compaction);
      if (update.compaction.report) yield { type: "context.compacted", compaction: update.compaction.report };
      yield { type: "state", phase: "compacting", detail: formatCompactionDetail(update.compaction) };
    }
    if (options.abortSignal?.aborted) return "aborted_streaming";
    const turnResources = dependencies.acquireTurnResources?.();
    try {
      const turnTools = turnResources?.tools ?? dependencies.tools.clone();
      state = beginTurn(state);
      yield { type: "state", phase: state.phase, detail: `turn ${state.turnCount + 1} started (${state.transition.reason})` };
      const turnContextManager = turnResources?.promptSections
        ? new AdditionalPromptContextManager(contextManager, turnResources.promptSections) : contextManager;
      const requestContextForTurn = options.requestContext;
      // Preparation (tools, context, budget/count, projection; a compaction commits as its own new checkpoint) is
      // side-effect free and is redone whenever a model switch was accepted meanwhile, exactly as if the turn had
      // started with that model. The request's one-time inputs (inbox, notifications + ACK, runtime records,
      // request context) are committed once; a redo carries them verbatim past the history it may compact. The last
      // synchronous check precedes the provider request, so the last accepted selection is what is sent.
      let request: { messages: Message[]; systemPrompt: string; toolDefinitions: ReturnType<ToolRegistry["definitions"]> };
      let committedBatch: Message[] = [];
      for (;;) {
        toolContext = {
          ...toolContext,
          tools: turnTools,
          queryTracking: state.queryTracking,
          messages: state.messages,
          options: {
            ...toolContext.options,
            mainLoopModel: state.currentModel ?? options.model,
            modelGateway: dependencies.modelGateway,
            reasoning: options.reasoning,
            serviceTier: options.serviceTier,
            fastMode: options.fastMode,
            contextWindowTokensOverride: options.contextWindowTokensOverride,
            maxOutputTokensOverride: state.maxOutputTokensOverride ?? options.maxOutputTokensOverride,
          },
        };
        const toolDefinitions = turnTools.definitions(toolContext);
        const context = await turnContextManager.build({
          agentId: options.agentId,
          messages: state.messages,
          cwd: options.workspaceCwd,
          enabledTools: toolDefinitions.map((tool) => tool.name),
          toolUseContext: toolContext,
        });
        const systemPrompt = context.systemPrompt;
        const prepared = yield* withCompactionProgress((started, delta, retry) => prepareMessagesForQuery(state, committedBatch, context, dependencies, compactor, {
          model: state.currentModel ?? options.model,
          contextWindowTokensOverride: options.contextWindowTokensOverride,
          systemPrompt,
          toolDefinitions,
          toolUseContext: toolContext,
          requestContext: options.requestContext,
          reasoning: options.reasoning,
          maxOutputTokens: state.maxOutputTokensOverride ?? options.maxOutputTokensOverride,
          toolChoice: options.toolChoice,
          providerEpoch: options.providerEpoch?.(),
        }, started, options.abortSignal, delta, retry), options.abortSignal);
        options.abortSignal?.throwIfAborted();
        if (prepared.compaction?.changed) {
          state = { ...state, messages: prepared.compactedMessages };
          await dependencies.applyCompaction?.(prepared.compaction);
          if (prepared.compaction.report) yield { type: "context.compacted", compaction: prepared.compaction.report };
          yield { type: "state", phase: "compacting", detail: formatCompactionDetail(prepared.compaction) };
          if (!dependencies.applyCompaction) {
            for (const message of prepared.compactedMessages.filter((message) => message.metadata?.compactBoundary === true)) {
              yield { type: "message", message };
            }
          }
        }
        yield { type: "state", phase: "preparing", detail: "messages prepared for model" };
        yield { type: "context.metrics", metrics: prepared.metrics };
        if (options.hasPendingSettings?.()) { applySettingsUpdate(await options.takePendingSettings?.(), state, options, dependencies); continue; }
        let committed: { base: Message[]; added: Message[] };
        try {
          committed = yield* commitRequestInputs(state, prepared.messagesForQuery, dependencies, options, !committedBatch.length);
        } catch (error) {
          // A failed delivery (e.g. an ACK) fails the request like a model error; nothing is sent.
          yield { type: "error", error: error instanceof Error ? error : new Error(String(error)) };
          return terminalForModelError(error);
        }
        committedBatch = [...committedBatch, ...committed.added];
        const model = state.currentModel ?? options.model;
        yield { type: "state", phase: "calling_model", detail: model ? `model stream opened (${model})` : "model stream opened" };
        if (options.abortSignal?.aborted) return "aborted_streaming";
        if (options.hasPendingSettings?.()) { applySettingsUpdate(await options.takePendingSettings?.(), state, options, dependencies); continue; }
        request = { messages: [...committed.base, ...committed.added], systemPrompt, toolDefinitions };
        break;
      }
      toolContext = { ...toolContext, messages: state.messages };
      const modelOutput = yield* callModelForTurn(state, request.messages, dependencies, options, toolContext, request, timing);
      if (requestContextForTurn) options.requestContext = undefined;
      if (modelOutput.reactiveCompact) {
        state = modelOutput.reactiveCompact;
        continue;
      }
      if (modelOutput.terminal) return modelOutput.terminal;
      if (!modelOutput.output) return "model_error";

      const { assistantMessages, toolUses, previousResponseId, incompleteReason, incompleteDetail } = modelOutput.output;

      if (toolUses.length === 0) {
        const recovery = maybeRecoverWithoutTools(state, incompleteReason, assistantMessages, options);
        if (recovery) {
          state = recovery;
          continue;
        }
        if (incompleteReason) {
          yield { type: "error", error: new Error(`Model response incomplete: ${incompleteReason}${incompleteDetail ? ` (${incompleteDetail})` : ""}`) };
          return "model_error";
        }
        const notice = options.beforeTurnEnd?.(state);
        if (notice) {
          yield { type: "message", message: notice };
          state = buildNextTurnState(state, { assistantMessages, toolResults: [notice] });
          continue;
        }
        return "completed";
      }

      const toolResult = yield* executeToolsForTurn(toolUses, dependencies, options, toolContext, timing);
      if (toolResult.terminal) return toolResult.terminal;
      toolContext = toolResult.context;

      // Subagent notifications are injected right before the next model request (callModelForTurn).
      const allToolResults = toolResult.messages;
      state = buildNextTurnState(state, {
        assistantMessages,
        toolResults: allToolResults,
        previousResponseId,
      });
      if (dependencies.session?.mode === "butler" && !toolContext.isSubagent && allToolResults.some(message => message.blocks.some(
        block => block.type === "tool_result" && block.ok && block.name === "wake_me"))) {
        const notice = options.beforeTurnEnd?.(state);
        if (!notice) return "completed";
        yield { type: "message", message: notice };
        state = { ...state, messages: [...state.messages, notice], modelInputMessages: undefined, previousResponseId: undefined };
        continue;
      }
      if (options.stopOnAgentReport && hasSuccessfulAgentReport(allToolResults, options.agentReportToolName)) return "completed";
      if (options.stopAfterTurn?.(state)) return "turn_yielded";
    } finally {
      turnResources?.release();
    }
  }
}

/** Applies accepted session settings; a real model or gateway change drops provider-private state. */
function applySettingsUpdate(update: BeforeTurnUpdate | undefined, state: QueryState, options: QueryOptions, dependencies: QueryDependencies): void {
  if (update?.modelGateway && update.modelGateway !== dependencies.modelGateway) {
    dependencies.contextTokenCalibration?.reset();
    dependencies.modelGateway = update.modelGateway;
    state.previousResponseId = undefined;
    state.modelInputMessages = undefined;
  }
  const settings = update?.settings;
  if (!settings) return;
  if (Object.hasOwn(settings, "model")) {
    if (settings.model !== (state.currentModel ?? options.model)) {
      dependencies.contextTokenCalibration?.reset();
      state.previousResponseId = undefined;
      state.modelInputMessages = undefined;
    }
    state.currentModel = settings.model;
    options.model = settings.model;
  }
  if (Object.hasOwn(settings, "reasoning")) options.reasoning = settings.reasoning;
  if (Object.hasOwn(settings, "fastMode")) options.fastMode = settings.fastMode === true;
  if (Object.hasOwn(settings, "contextWindowTokens")) options.contextWindowTokensOverride = settings.contextWindowTokens;
}

function beginTurn(state: QueryState): QueryState {
  return {
    ...state,
    phase: "preparing",
    queryTracking: nextTracking(state.queryTracking),
  };
}

function hasSuccessfulAgentReport(messages: readonly Message[], reportToolName = AGENT_REPORT_TOOL_NAME): boolean {
  return messages.some((message) =>
    message.blocks.some((block) => {
      if (block.type !== "tool_result" || block.name !== reportToolName || !block.ok) return false;
      const output = block.output;
      if (!output || typeof output !== "object") return false;
      const status = (output as { status?: unknown }).status;
      const final = (output as { final?: unknown }).final;
      return final === true || status === "completed" || status === "incomplete";
    }),
  );
}

/**
 * `committed`: this request's inputs already committed (recorded, ACKed) before a switch made the preparation
 * redo. They count toward the budget but are never compacted; they follow the history in their original order
 * and IDs (also inside a new checkpoint), and the target model's dynamic context is computed after them.
 */
async function prepareMessagesForQuery(
  state: QueryState,
  committed: readonly Message[],
  context: RuntimeContext,
  dependencies: QueryDependencies,
  compactor: Compactor,
  telemetry: { model?: string; contextWindowTokensOverride?: number; systemPrompt: string; toolDefinitions: ReturnType<ToolRegistry["definitions"]>; toolUseContext?: ToolUseContext; requestContext?: Record<string, unknown>; reasoning?: ModelRequest["reasoning"]; maxOutputTokens?: number; toolChoice?: ModelRequest["toolChoice"]; providerEpoch?: string },
  onCompactionStart?: CompactionStarted,
  abortSignal?: AbortSignal,
  onCompactionDelta?: (text: string) => void,
  onRetry?: ContextBudgetOptions["onRetry"],
): Promise<PreparedMessages> {
  const committedIds = new Set(committed.map(message => message.id));
  const baseMessages = (state.modelInputMessages ?? getMessagesAfterCompactBoundary(state.messages)).filter(message => !committedIds.has(message.id));
  const budgetResult = telemetry.toolUseContext?.toolResultMemory
    ? await telemetry.toolUseContext.toolResultMemory.applyBudget(baseMessages, {
        maxSerializedLength: dependencies.maxToolResultSerializedLength,
      })
    : {
        messages: applyToolResultBudget(baseMessages, {
          maxSerializedLength: dependencies.maxToolResultSerializedLength,
        }),
        records: [],
      };
  if (budgetResult.records.length) telemetry.toolUseContext?.recordContentReplacements?.(budgetResult.records);
  const budgeted = budgetResult.messages;
  const pairedBudgeted = ensureToolResultPairing(budgeted);

  // Token counting runs in worker threads (async API): the event loop is shared by every session.
  // Independent counts start together (static, messages, diagnostics, local estimate) instead of in sequence.
  const staticTokensReady = computeStaticTokensAsync(telemetry.systemPrompt, telemetry.toolDefinitions);
  const pairedBudgetedWithRuntimeContext = applyRequestContext(
    applyRuntimeContextForPromptCache([...pairedBudgeted, ...committed], context.userContext, context.systemContext),
    telemetry.requestContext,
  );

  const countRequest: ModelRequest = {
    model: telemetry.model, messages: withoutThinkingBlocks(adaptMessagesForModelCapabilities(applyImageRetention(pairedBudgetedWithRuntimeContext), telemetry.model)), systemPrompt: telemetry.systemPrompt,
    tools: telemetry.toolDefinitions, stream: true, reasoning: telemetry.reasoning, maxOutputTokens: telemetry.maxOutputTokens,
    toolChoice: telemetry.toolChoice, cancellation: abortSignal, providerEpoch: telemetry.providerEpoch,
  };
  const metricsBeforeCompact = await dependencies.contextTokenCalibration!.correct(buildContextMetricsConcurrent({
    model: telemetry.model,
    contextWindowTokensOverride: telemetry.contextWindowTokensOverride,
    messages: pairedBudgetedWithRuntimeContext,
    systemPrompt: telemetry.systemPrompt,
    tools: telemetry.toolDefinitions,
  }, {
    cachedToolsAndPromptTokens: staticTokensReady,
    cacheDiagnostics: buildPromptCacheDiagnosticsAsync({
      model: telemetry.model,
      systemPrompt: telemetry.systemPrompt,
      promptSections: context.promptSections,
      tools: telemetry.toolDefinitions,
      messages: pairedBudgetedWithRuntimeContext,
    }),
  }), dependencies.modelGateway, countRequest);
  const staticTokens = await staticTokensReady;
  const compacted = withCompactionReport(await compactor.compact(pairedBudgeted, {
    ...dependencies.contextBudget,
    onCompactionStart,
    onCompactionDelta,
    onRetry,
    abortSignal,
    imageRegistry: dependencies.imageStore?.snapshot(),
    estimatedInputTokens: metricsBeforeCompact.estimatedInputTokens,
    contextWindowTokens: metricsBeforeCompact.contextWindowTokens,
  }), pairedBudgeted.length);
  const compaction = committed.length ? { ...compacted, messages: [...compacted.messages, ...committed] } : compacted;
  if (compaction.changed) dependencies.contextTokenCalibration?.reset();
  const compactedMessages = ensureToolResultPairing(compaction.messages);
  const retentionAppliedMessages = applyImageRetention(compactedMessages);
  const messagesForQuery = applyRequestContext(
    applyRuntimeContextForPromptCache(retentionAppliedMessages, context.userContext, context.systemContext),
    telemetry.requestContext,
  );
  const localMetrics = buildContextMetricsConcurrent({
    model: telemetry.model,
    contextWindowTokensOverride: telemetry.contextWindowTokensOverride,
    messages: messagesForQuery,
    systemPrompt: telemetry.systemPrompt,
    tools: telemetry.toolDefinitions,
  }, {
    cachedToolsAndPromptTokens: Promise.resolve(staticTokens),
    cacheDiagnostics: buildPromptCacheDiagnosticsAsync({
      model: telemetry.model,
      systemPrompt: telemetry.systemPrompt,
      promptSections: context.promptSections,
      tools: telemetry.toolDefinitions,
      messages: messagesForQuery,
    }),
  });
  const finalCountRequest = { ...countRequest, messages: withoutThinkingBlocks(adaptMessagesForModelCapabilities(messagesForQuery, telemetry.model)) };
  const metrics = compaction.changed
    ? await dependencies.contextTokenCalibration!.correct(localMetrics, dependencies.modelGateway, finalCountRequest)
    : await dependencies.contextTokenCalibration!.apply(localMetrics, dependencies.modelGateway, finalCountRequest);
  return {
    messagesForQuery,
    compactedMessages,
    compaction: compaction.changed ? compaction : undefined,
    metrics,
  };
}

function applyRequestContext(messages: readonly Message[], requestContext: Record<string, unknown> | undefined): Message[] {
  const message = requestContext && createRuntimeContextMessage({}, requestContext);
  return message
    ? [...messages, { ...message, metadata: { ...message.metadata, runtimeRequestContext: true } }]
    : [...messages];
}

/**
 * The request's one-time inputs, committed once per request: inbox messages, subagent notifications (ACKed),
 * new runtime context records, the request context and the runtime time. Persisted before sending: later
 * requests replay these exact values in the same positions, including across tool rounds, pause and reload.
 */
async function* commitRequestInputs(
  state: QueryState,
  messagesForQuery: Message[],
  dependencies: QueryDependencies,
  options: QueryOptions,
  includeTime: boolean,
): AsyncGenerator<AgentEvent, { base: Message[]; added: Message[] }, void> {
  const historyIds = new Set((state.modelInputMessages ?? state.messages).map(message => message.id));
  const contextUpdates = messagesForQuery.filter(message => !historyIds.has(message.id)
    && (message.metadata?.runtimeContextUpdate || message.metadata?.runtimeRequestContext));
  const updateIds = new Set(contextUpdates.map(message => message.id));
  const pending = options.takePendingMessages?.() ?? [];
  if (pending.length) {
    state.messages = [...state.messages, ...pending];
    if (state.modelInputMessages) state.modelInputMessages = [...state.modelInputMessages, ...pending];
  }
  // Subagent notifications (completions and new reports/failures) that arrived since the last request,
  // including while the main agent was idle. They ride on the next request of a run; waking an idle session is
  // the host's job (ParentWakeController starts a wake run, whose first request delivers them here).
  const notifications = collectTaskNotifications(dependencies.taskNotificationSource, dependencies.session?.sessionDir);
  const runtimeMessages = [...contextUpdates, ...notifications, ...(includeTime ? [createRuntimeTimeMessage(dependencies.runtimeNow?.())] : [])];
  for (const message of runtimeMessages) {
    state.messages = [...state.messages, message];
    if (state.modelInputMessages) state.modelInputMessages = [...state.modelInputMessages, message];
    yield { type: "message", message };
    acknowledgeDelivery(message, dependencies.taskNotificationSource);
  }
  if (options.requestContext) {
    // One-shot: a later runtime request context (e.g. a continuation) is not the caller's.
    const consumed = options.onRequestContextConsumed;
    options.onRequestContextConsumed = undefined;
    options.requestContext = undefined;
    consumed?.();
  }
  return { base: messagesForQuery.filter(message => !updateIds.has(message.id)), added: [...pending, ...runtimeMessages] };
}

/** Sends the prepared request; the model and epoch are read synchronously before the provider is called. */
async function* callModelForTurn(
  state: QueryState,
  messages: Message[],
  dependencies: QueryDependencies,
  options: QueryOptions,
  toolContext: ToolUseContext,
  telemetry: { systemPrompt: string; toolDefinitions: ReturnType<ToolRegistry["definitions"]> },
  timing: QueryTimingState,
): AsyncGenerator<AgentEvent, { terminal?: TerminalReason; output?: ModelTurnOutput; reactiveCompact?: QueryState }, void> {
  const assistantMessages: Message[] = [];
  const toolUses: ToolUseRequest[] = [];
  let outputFilter = new DisplayOutputFilter(dependencies.secretRedactions);
  const thinkingParts: string[] = [];
  const inputStreams = new Map<string, ToolInputStream>();
  let previousResponseId = state.previousResponseId;
  let incompleteReason: string | undefined;
  let incompleteDetail: string | undefined;
  const activeModel = state.currentModel ?? options.model;
  let liveSpeed: ModelSpeedLiveHandle | undefined;
  try {
    if (options.abortSignal?.aborted) return { terminal: "aborted_streaming" };
    const requestMessages = withoutThinkingBlocks(adaptMessagesForModelCapabilities(messages, activeModel));
    const providerEpoch = options.providerEpoch?.();
    const fastModeRevision = options.getFastModeRevision?.() ?? 0;
    const speed = new ModelSpeedMeter(activeModel);
    const speedSessionDir = dependencies.session?.sessionDir;
    liveSpeed = activeModel && speedSessionDir ? globalModelSpeedStore.begin(activeModel, speedSessionDir) : undefined;
    for await (const event of withThinkingLifecycle(abortableStream(streamWithFastModeFallback(dependencies.modelGateway, {
      model: activeModel,
      messages: requestMessages,
      systemPrompt: telemetry.systemPrompt,
      tools: telemetry.toolDefinitions,
      toolChoice: options.toolChoice,
      stream: true,
      maxOutputTokens: state.maxOutputTokensOverride ?? options.maxOutputTokensOverride,
      reasoning: options.reasoning,
      previousResponseId: state.previousResponseId,
      providerEpoch,
      queryOrigin: options.queryOrigin,
      serviceTier: options.serviceTier,
      fastMode: options.fastMode,
      cancellation: options.abortSignal,
    }), options.abortSignal))) {
      if (event.type === "retrying") { speed.retry(event.delayMs); liveSpeed?.restart(event.delayMs); }
      if (event.type === "fast_mode_fallback") { speed.retry(); liveSpeed?.restart(); }
      if (event.type === "usage") speed.usage(event.usage, event.provisional);
      if (event.type === "response_completed" || event.type === "response_incomplete") speed.usage(event.usage);
      if (event.type === "retrying" && event.resetOutput) {
        outputFilter = new DisplayOutputFilter(dependencies.secretRedactions);
        assistantMessages.length = 0;
        toolUses.length = 0;
        thinkingParts.length = 0;
        inputStreams.clear();
        previousResponseId = state.previousResponseId;
        incompleteReason = undefined;
        incompleteDetail = undefined;
      }
      if (event.type === "fast_mode_fallback") {
        options.fastMode = false;
        if (toolContext.options) toolContext.options.fastMode = false;
        const revision = options.onFastModeFallback?.(fastModeRevision);
        if (revision !== undefined) yield { type: "fast-mode.fallback", revision };
        continue;
      }
      if (event.type === "thinking_done") {
        yield { type: "thinking.done" };
        continue;
      }
      if (options.abortSignal?.aborted) {
        const thinkingMessage = finalizeThinkingMessage(assistantMessages, thinkingParts);
        if (thinkingMessage) yield { type: "message", message: thinkingMessage };
        yield* outputFilter.finishVisibleMessage(assistantMessages);
        return { terminal: "aborted_streaming" };
      }
      if (((event.type === "assistant_delta" || event.type === "thinking_delta") && event.text.length > 0)
        || (event.type === "tool_call_delta" && event.argumentsDelta.length > 0)
        || event.type === "tool_use"
        || (event.type === "assistant_message" && event.message.blocks.some(block => block.type === "tool_use" || ((block.type === "text" || block.type === "thinking") && block.text.length > 0)))) { timing.firstOutput(); speed.firstOutput(); liveSpeed?.firstOutput(); }
      // For model speed, a tool call opening is already the model's first output: the transcript shows the
      // tool (command, purpose, edited file) from this point, before any argument characters arrive.
      if (event.type === "tool_call_started") { speed.firstOutput(); liveSpeed?.firstOutput(); }
      if(event.type === 'tool_call_started'&&!inputStreams.has(event.callId)) inputStreams.set(event.callId,new ToolInputStream());
      if(event.type === 'tool_call_delta') {
        const decoder=inputStreams.get(event.callId)??new ToolInputStream();
        inputStreams.set(event.callId,decoder);
        const changes=decoder.append(event.argumentsDelta);
        if(changes.length||decoder.truncated)yield {type:'tool_call.input',callId:event.callId,name:event.name,changes,truncated:decoder.truncated||undefined};
      }
      const readyUses=event.type==='tool_use'?[event.toolUse]:event.type==='assistant_message'?extractToolUses(event.message):[];
      for(const toolUse of readyUses){
        inputStreams.delete(toolUse.id);
        yield {type:'tool_call.ready',toolUse};
      }
      const replay = event.type === "assistant_message" ? event.message.metadata?.anthropicReplay : undefined;
      const stamped = replay && providerEpoch && event.type === "assistant_message"
        ? { ...event, message: { ...event.message, metadata: { ...event.message.metadata, anthropicReplay: { ...replay as object, epoch: providerEpoch } } } } : event;
      const handled = yield* handleModelEvent(stamped, assistantMessages, toolUses, outputFilter, thinkingParts, dependencies.imageStore);
      previousResponseId = handled.previousResponseId ?? previousResponseId;
      incompleteReason = handled.incompleteReason ?? incompleteReason;
      incompleteDetail = handled.incompleteDetail ?? incompleteDetail;

    }
    // Completed requests only: aborted and failed ones never reach this point or are excluded here.
    // Recorded before the live entry ends, so a viewer never sees the request vanish before its sample lands.
    const sample = options.abortSignal?.aborted ? undefined : speed.finish();
    if (sample && speedSessionDir) globalModelSpeedStore.record({ ...sample, sessionDir: speedSessionDir });
    liveSpeed?.end();
  } catch (error) {
    // A failed request is not shown in flight while the error is handled (e.g. reactive compaction).
    liveSpeed?.end();
    const attempts = state.reactiveCompactAttempts ?? 0;
    if (isContextLengthError(error) && attempts < MAX_REACTIVE_COMPACT_ATTEMPTS) {
      const compactor = dependencies.compactor ?? new ModelDrivenCompactor(dependencies.modelGateway);
      const normalized = error instanceof Error ? error : new Error(String(error));
      const reactiveMetrics = await buildContextMetricsAsync({
        model: activeModel,
        contextWindowTokensOverride: options.contextWindowTokensOverride,
        messages: state.messages,
        systemPrompt: telemetry.systemPrompt,
        tools: telemetry.toolDefinitions,
      });

      const escalationFactor = attempts + 1;
      const baseSummaryMax = dependencies.contextBudget?.summaryMaxChars ?? 6000;
      const escalatedSummaryMax = Math.max(1000, baseSummaryMax - escalationFactor * 1500);

      const reactiveBudget: ContextBudgetOptions = {
        ...dependencies.contextBudget,
        abortSignal: options.abortSignal,
        imageRegistry: dependencies.imageStore?.snapshot(),
        estimatedInputTokens: reactiveMetrics.estimatedInputTokens,
        contextWindowTokens: reactiveMetrics.contextWindowTokens,
        summaryMaxChars: escalatedSummaryMax,
      };
      const compacted = withCompactionReport(
        yield* withCompactionProgress((started, delta, retry) => {
          const budget = { ...reactiveBudget, onCompactionStart: started, onCompactionDelta: delta, onRetry: retry };
          const pending = compactor.reactiveCompact?.(state.messages, normalized, budget) ?? compactor.compact(state.messages, budget);
          started("reactive_compact");
          return pending;
        }, options.abortSignal),
        state.messages.length,
      );
      options.abortSignal?.throwIfAborted();
      if (!compacted.changed) {
        yield* outputFilter.finishVisibleMessage(assistantMessages);
        yield { type: "error", error: normalized };
        return { terminal: terminalForModelError(normalized) };
      }
      dependencies.contextTokenCalibration?.reset();
      await dependencies.applyCompaction?.(compacted);
      if (compacted.report) yield { type: "context.compacted", compaction: compacted.report };
      yield { type: "state", phase: "compacting", detail: `reactive compact retry ${attempts + 1}/${MAX_REACTIVE_COMPACT_ATTEMPTS} after prompt-too-long` };
      if (!dependencies.applyCompaction) {
        for (const message of compacted.messages.filter((message) => message.metadata?.compactBoundary === true)) {
          yield { type: "message", message };
        }
      }
      return {
        reactiveCompact: {
          ...state,
          messages: compacted.messages,
          modelInputMessages: compacted.messages,
          hasAttemptedReactiveCompact: attempts + 1 >= MAX_REACTIVE_COMPACT_ATTEMPTS,
          reactiveCompactAttempts: attempts + 1,
          turnCount: state.turnCount + 1,
          transition: { reason: "reactive_compact_retry", detail: `attempt ${attempts + 1}: ${normalized.message}` },
        },
      };
    }

    const thinkingMessage = finalizeThinkingMessage(assistantMessages, thinkingParts);
    if (thinkingMessage) yield { type: "message", message: thinkingMessage };
    yield* outputFilter.finishVisibleMessage(assistantMessages);
    const terminal = terminalForModelError(error);
    yield { type: "error", error: error instanceof Error ? error : new Error(String(error)) };
    return { terminal };
  } finally {
    // Every exit (completion, abort, error, an abandoned stream) ends the live entry; ending twice is a no-op.
    liveSpeed?.end();
  }

  if (options.abortSignal?.aborted) {
    yield* outputFilter.finishVisibleMessage(assistantMessages);
    const thinkingMessage = finalizeThinkingMessage(assistantMessages, thinkingParts);
    if (thinkingMessage) yield { type: "message", message: thinkingMessage };
    return { terminal: "aborted_streaming" };
  }

  // Some providers end a tool-calling turn without a finalized text message.
  // Release the filter's safety hold-back before the tool boundary so the UI
  // does not defer the last part of the assistant's pre-tool narration.
  yield* outputFilter.finishVisibleMessage(assistantMessages);

  if (toolUses.length) dependencies.exportToolCalls?.(toolUses);
  const syntheticToolUseMessage = appendSyntheticToolUseMessage(assistantMessages, toolUses);
  if (syntheticToolUseMessage) yield { type: "message", message: syntheticToolUseMessage };
  return { output: { assistantMessages, toolUses, previousResponseId, incompleteReason, incompleteDetail } };
}

function adaptMessagesForModelCapabilities(messages: Message[], model: string | undefined): Message[] {
  if (supportsImageInput(model) !== false) return messages;

  let changed = false;
  const adapted = messages.map((message) => {
    let messageChanged = false;
    const blocks = message.blocks.map((block): MessageBlock => {
      if (block.type !== "image") return block;
      changed = true;
      messageChanged = true;
      return {
        type: "text",
        text: formatUnsupportedImagePlaceholder(block),
      };
    });

    return messageChanged
      ? {
          ...message,
          blocks,
          metadata: { ...message.metadata, imageInputDowngraded: true },
        }
      : message;
  });

  return changed ? adapted : messages;
}

function formatUnsupportedImagePlaceholder(block: { mimeType: string; label?: string; storage?: { path: string; format: string } }): string {
  const label = block.label?.trim();
  const storage = block.storage?.path ? ` Stored ${block.storage.format} payload: ${block.storage.path}. Use the image_inspect tool with this image label/id on a vision-capable model for visual inspection, or view/read only for the stored base64 text.` : "";
  const suffix = `[image ${block.mimeType} omitted: current model does not support image input.${storage}]`;
  return label ? `${label} ${suffix}` : suffix;
}

async function* handleModelEvent(
  event: ModelStreamEvent,
  assistantMessages: Message[],
  toolUses: ToolUseRequest[],
  outputFilter: DisplayOutputFilter,
  thinkingParts: string[],
  imageStore?: SessionImageStore,
): AsyncGenerator<AgentEvent, { previousResponseId?: string; incompleteReason?: string; incompleteDetail?: string }, void> {
  if (event.type === "assistant_delta") {
    yield* outputFilter.pushEvent(event);
    return {};
  }

  if (event.type === "assistant_text_done") {
    // Flush the existing output hold-back before publishing the actual text boundary.
    yield* outputFilter.flushEvents();
    yield { type: "assistant.output.done" };
    return {};
  }

  if (event.type === "thinking_delta") {
    thinkingParts.push(event.text);
    yield { type: "thinking.delta", text: event.text };
    return {};
  }

  if (event.type === "assistant_message") {
    const sanitized = outputFilter.sanitizeMessage(event.message);
    const message = imageStore ? await imageStore.persistMessage(sanitized) : sanitized;
    yield* outputFilter.flushEvents();
    assistantMessages.push(message);
    for (const toolUse of extractToolUses(message)) toolUses.push(toolUse);
    yield { type: "message", message };
    return {};
  }

  if (event.type === "tool_use") {
    toolUses.push(event.toolUse);
    return {};
  }

  if (event.type === "tool_call_started") {
    yield { type: "tool_call.started", callId: event.callId, name: event.name };
    return {};
  }

  if (event.type === "tool_call_delta") {
    yield {
      type: "tool_call.delta",
      callId: event.callId,
      name: event.name,
      argumentsDelta: event.argumentsDelta,
    };
    return {};
  }

  if (event.type === "usage") {
    yield { type: "usage", usage: event.usage, ...(event.provisional ? { provisional: true } : {}) };
    return {};
  }

  if (event.type === "retrying") {
    yield { type: "retrying", attempt: event.attempt, delayMs: event.delayMs, error: event.error, ...(event.resetOutput ? { resetOutput: true } : {}) };
    return {};
  }

  if (event.type === "response_completed") {
    const thinkingMessage = finalizeThinkingMessage(assistantMessages, thinkingParts);
    if (thinkingMessage) yield { type: "message", message: thinkingMessage };
    if (event.usage) yield { type: "usage", usage: event.usage };
    return { previousResponseId: event.responseId, ...(event.stopReason === "pause_turn" ? { incompleteReason: "pause_turn" } : {}) };
  }

  if (event.type === "response_incomplete") {
    const thinkingMessage = finalizeThinkingMessage(assistantMessages, thinkingParts);
    if (thinkingMessage) yield { type: "message", message: thinkingMessage };
    if (event.usage) yield { type: "usage", usage: event.usage };
    if (event.reason === "max_tokens") throw new ModelAPIError({ provider: "anthropic", category: "max_output_tokens", message: "Claude reached max_tokens before completing the response. No incomplete tool call was executed; increase the output limit or split the work into smaller calls.", retryable: false });
    if (event.reason === "model_context_window_exceeded") throw new ModelAPIError({ provider: "anthropic", category: "context_length", message: "Claude model context window exceeded", retryable: false });
    if (discardsPartialOutput(event.reason)) outputFilter.discardVisibleDraft();
    return { previousResponseId: event.responseId, incompleteReason: event.reason ?? "unknown", ...(event.detail ? { incompleteDetail: event.detail } : {}) };
  }

  if (event.type === "error") {
    // Provider error events are terminal failures, not successful empty turns.
    throw event.error;
  }

  return {};
}

function finalizeThinkingMessage(assistantMessages: Message[], thinkingParts: string[]): Message | undefined {
  const text = thinkingParts.join("").trim();
  if (!text) return undefined;
  const providerFinalizedThinking = assistantMessages.some((message) =>
    message.blocks.some((block) => block.type === "thinking"),
  );
  thinkingParts.length = 0;
  if (providerFinalizedThinking) return undefined;
  const message = createThinkingMessage(text);
  assistantMessages.push(message);
  return message;
}

async function* executeToolsForTurn(
  toolUses: ToolUseRequest[],
  dependencies: QueryDependencies,
  options: QueryOptions,
  context: ToolUseContext,
  timing: QueryTimingState,
): AsyncGenerator<AgentEvent, { terminal?: TerminalReason; messages: Message[]; context: ToolUseContext }, void> {
  yield { type: "state", phase: "running_tools", detail: `${toolUses.length} tool call(s)` };
  // Preserve legacy card creation order; timing distinguishes queued from executing.
  const queued = toolUses.map(toolUse => timing.queueTool(toolUse.id));
  for (const record of queued) dependencies.onTiming?.(record);
  for (const [index, toolUse] of toolUses.entries()) {
    yield { type: "tool.started", toolUse, index, total: toolUses.length };
    yield { type: "timing.updated", timing: queued[index] };
  }

  if (options.abortSignal?.aborted) return { terminal: "aborted_tools", messages: [], context };

  context = { ...context, toolBatch: {} };
  const settledMessages: Message[] = [];
  const events = new AsyncEventQueue<RunToolsEvent & { timing?: TimingRecord }>(2048, compactRunToolsQueue);
  const closeOnAbort = () => events.close();
  options.abortSignal?.addEventListener("abort", closeOnAbort, { once: true });
  const running = abortable(
    runTools(toolUses, context, {
      canUseTool: dependencies.canUseTool,
      onEvent: (event) => {
        // Timestamp at dispatch/settlement, not when a UI drains the event queue.
        const record = event.type === "started" ? timing.startTool(event.request.id)
          : event.type === "settled" ? timing.finishTool(event.request.id, event.ok) : undefined;
        if (record) dependencies.onTiming?.(record);
        events.push({ ...event, ...(record ? { timing: record } : {}) });
      },
    }).finally(() => events.close()),
    options.abortSignal,
  );

  try {
    for await (const event of events) {
      if (event.timing) yield { type: "timing.updated", timing: event.timing };
      if (event.type === "started") continue;
      if (event.type === "progress") {
        yield { type: "tool.progress", toolUse: event.request, progress: event.progress, index: event.index, total: event.total };
        continue;
      }
      const messages = event.updates.map((update) => update.message);
      settledMessages.push(...messages);
      yield { type: "tool.result.available", toolUse: event.request, ok: event.ok, messages, index: event.index, total: event.total };
      for (const message of messages) acknowledgeDelivery(message, dependencies.taskNotificationSource);
      yield { type: "tool.finished", toolUse: event.request, ok: event.ok, index: event.index, total: event.total };
      for (const message of messages) {
        context.appState.appendMessage(message);
        yield { type: "message", message };
      }
    }
  } finally {
    options.abortSignal?.removeEventListener("abort", closeOnAbort);
  }

  const result = await running;
  if (!result.completed) {
    // The event queue is closed: a late result of an unsettled call would be discarded and the history
    // repaired with a generic "no recorded result". Let tools that know what became of their call say so.
    yield* interruptedToolResults(toolUses, settledMessages, context, dependencies.taskNotificationSource);
    return { terminal: "aborted_tools", messages: [], context };
  }

  const succeeded = toolUses.filter((toolUse) => {
    const resultMessage = result.value.messages.find((message) =>
      message.blocks.some((block) => block.type === "tool_result" && block.toolUseId === toolUse.id),
    );
    return resultMessage ? toolResultOk(resultMessage) : false;
  }).length;
  yield { type: "tool.batch.completed", total: toolUses.length, succeeded, failed: toolUses.length - succeeded };

  return { messages: settledMessages, context: result.value.context };
}

async function* interruptedToolResults(
  toolUses: readonly ToolUseRequest[],
  settledMessages: readonly Message[],
  context: ToolUseContext,
  source?: TaskNotificationSource,
): AsyncGenerator<AgentEvent, void, void> {
  const settledIds = new Set(settledMessages.flatMap((message) => message.blocks.flatMap((block) => block.type === "tool_result" ? [block.toolUseId] : [])));
  for (const [index, toolUse] of toolUses.entries()) {
    if (settledIds.has(toolUse.id)) continue;
    const tool = context.tools.get(toolUse.name) ?? context.tools.getByAlias?.(toolUse.name);
    if (!tool?.interruptedResult) continue;
    let outcome: ToolResult | undefined;
    try { outcome = tool.interruptedResult(toolUse, { ...context, toolUseId: toolUse.id }); } catch { outcome = undefined; }
    if (!outcome) continue;
    const message = await renderToolOutcome(tool, toolUse, outcome, { ...context, toolUseId: toolUse.id });
    message.metadata = { ...message.metadata, interruptedToolResult: true };
    yield { type: "tool.result.available", toolUse, ok: outcome.ok, messages: [message], index, total: toolUses.length };
    acknowledgeDelivery(message, source);
    yield { type: "tool.finished", toolUse, ok: outcome.ok, index, total: toolUses.length };
    context.appState.appendMessage(message);
    yield { type: "message", message };
  }
}

const MAX_OUTPUT_TOKENS_CONTINUATION = "The previous response reached the output token limit. Continue from the exact point where it stopped; do not repeat completed output.";

function maybeRecoverWithoutTools(
  state: QueryState,
  incompleteReason: string | undefined,
  assistantMessages: Message[],
  options: QueryOptions,
): QueryState | undefined {
  if (incompleteReason === "pause_turn" && state.maxOutputTokensRecoveryCount === 0) {
    return { ...state, messages: [...state.messages, ...assistantMessages],
      modelInputMessages: [...state.messages, ...assistantMessages], previousResponseId: undefined,
      maxOutputTokensRecoveryCount: state.maxOutputTokensRecoveryCount + 1, turnCount: state.turnCount + 1,
      transition: { reason: "next_turn", detail: "pause_turn" } };
  }
  if (incompleteReason === "max_output_tokens" && state.maxOutputTokensRecoveryCount === 0) {
    // Resend the full history: compatible gateways may silently ignore
    // previous_response_id/store, which would leave the model with no context.
    // The continuation is a runtime request (persisted with the next request,
    // like any request context), not a user utterance; it survives a model
    // switch at the next turn boundary.
    options.requestContext = { ...options.requestContext, continuation: MAX_OUTPUT_TOKENS_CONTINUATION };
    return {
      ...state,
      messages: [...state.messages, ...assistantMessages],
      modelInputMessages: undefined,
      previousResponseId: undefined,
      maxOutputTokensOverride: Math.max(options.maxOutputTokensOverride ?? 0, 64000),
      maxOutputTokensRecoveryCount: state.maxOutputTokensRecoveryCount + 1,
      turnCount: state.turnCount + 1,
      transition: { reason: "max_output_tokens_escalate", detail: incompleteReason },
    };
  }
  return undefined;
}

function compactRunToolsQueue(values: RunToolsEvent[], incoming: RunToolsEvent): boolean {
  if (incoming.type === "progress") {
    for (let index = values.length - 1; index >= 0; index -= 1) {
      const existing = values[index];
      if (existing.type === "settled" && existing.request.id === incoming.request.id) break;
      if (existing.type !== "progress" || existing.request.id !== incoming.request.id) continue;
      if (existing.progress.channel !== incoming.progress.channel || existing.progress.key !== incoming.progress.key) break;
      values[index] = incoming;
      return true;
    }
  }
  const disposable = values.findIndex((event) => event.type === "progress");
  if (disposable < 0) return false;
  values.splice(disposable, 1);
  values.push(incoming);
  return true;
}

class AsyncEventQueue<T> implements AsyncIterable<T> {
  private readonly values: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private closed = false;

  constructor(
    private readonly maxValues = Number.POSITIVE_INFINITY,
    private readonly compact?: (values: T[], incoming: T) => boolean,
  ) {}

  push(value: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value, done: false });
    else if (this.values.length < this.maxValues || !this.compact?.(this.values, value)) this.values.push(value);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined as T, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const value = this.values.shift();
        if (value !== undefined) return Promise.resolve({ value, done: false });
        if (this.closed) return Promise.resolve({ value: undefined as T, done: true });
        return new Promise<IteratorResult<T>>((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<{ completed: true; value: T } | { completed: false }> {
  if (!signal) return promise.then((value) => ({ completed: true, value }));
  if (signal.aborted) return Promise.resolve({ completed: false });

  return new Promise((resolve, reject) => {
    const onAbort = () => resolve({ completed: false });
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve({ completed: true, value });
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function buildNextTurnState(
  state: QueryState,
  input: {
    assistantMessages: Message[];
    toolResults: Message[];
    previousResponseId?: string;
  },
): QueryState {
  const allMessages = [...state.messages, ...input.assistantMessages, ...input.toolResults];
  return {
    ...state,
    phase: "injecting_context",
    messages: allMessages,
    modelInputMessages: undefined,
    previousResponseId: undefined,
    turnCount: state.turnCount + 1,
    maxOutputTokensRecoveryCount: 0,
    hasAttemptedReactiveCompact: false,
    reactiveCompactAttempts: 0,
    maxOutputTokensOverride: undefined,
    transition: { reason: "next_turn" },
  };
}

function appendSyntheticToolUseMessage(assistantMessages: Message[], toolUses: ToolUseRequest[]): Message | undefined {
  const missing = toolUses.filter((toolUse) =>
    !assistantMessages.some((message) =>
      message.blocks.some((block) => block.type === "tool_use" && block.id === toolUse.id),
    ),
  );
  if (!missing.length) return undefined;

  const message: Message = {
    id: `tool-use-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    role: "assistant",
    createdAt: new Date().toISOString(),
    blocks: missing.map((toolUse) => ({
      type: "tool_use",
      id: toolUse.id,
      name: toolUse.name,
      input: toolUse.input,
    })),
    isMeta: true,
    metadata: { syntheticToolUse: true },
  };
  assistantMessages.push(message);
  return message;
}

function extractToolUses(message: Message): ToolUseRequest[] {
  return message.blocks
    .filter((block): block is { type: "tool_use"; id: string; name: string; input: unknown } => block.type === "tool_use")
    .map((block) => ({ id: block.id, name: block.name, input: block.input }));
}

function toolResultOk(message: Message): boolean {
  return message.blocks.every((block) => block.type !== "tool_result" || block.ok);
}

function formatCompactionDetail(compaction: CompactionResult): string {
  if (compaction.reason === "microcompact" && compaction.summary) return compaction.summary;
  return `${compaction.reason ?? "compact"} reduced context by ${compaction.charsFreed ?? compaction.tokensFreed ?? 0} chars`;
}

export function applyImageRetention(messages: readonly Message[]): Message[] {
  let changed = false;
  let assistantTurnsSinceImage = 0;
  const next = [...messages];

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === "assistant") assistantTurnsSinceImage += 1;
    if (!message.blocks.some((block) => block.type === "image")) continue;
    // Historical user messages preserved by compaction never carry pixels, whatever their retention
    // (user attachments default to pinned): the model loads them on demand via image_inspect.
    if (isHistoricalUserMessage(message)) {
      next[index] = omitHistoricalUserImagePixels(message);
      changed = true;
      continue;
    }

    const retentionPolicy = resolveMessageImageRetention(message);
    if (!retentionPolicy) continue;
    const { retention, ttlTurns } = retentionPolicy;
    const shouldKeepPixels = retention === "pinned" || (retention === "while_relevant" && assistantTurnsSinceImage <= ttlTurns) || (retention === "next_turn" && assistantTurnsSinceImage <= 1);
    if (shouldKeepPixels) continue;

    const blocks: MessageBlock[] = message.blocks.flatMap((block) => {
      if (block.type !== "image") return [block];
      // Same id the registry lists, so the model never sees two names for one image.
      const ref = imageReference(block) ?? block.label ?? "image";
      const label = block.label && block.label !== ref ? ` "${block.label}"` : "";
      return [{ type: "text", text: `[${ref}${label}: pixels no longer visible (${retention}); image_inspect it to look again]` }];
    });
    next[index] = {
      ...message,
      blocks,
      metadata: { ...message.metadata, imagePixelsOmittedByRetention: true },
    };
    changed = true;
  }

  return changed ? next : [...messages];
}

// Retention is decided when the pixels are loaded and recorded on the message; nothing is read from disk here.
function resolveMessageImageRetention(message: Message): { retention: ImageRetention; ttlTurns: number } | undefined {
  const retention = message.metadata?.imageRetention;
  if (!isImageRetention(retention)) return undefined;
  const metadataTtl = message.metadata?.imageTtlTurns;
  const ttlTurns = typeof metadataTtl === "number" && Number.isFinite(metadataTtl)
    ? Math.max(1, Math.min(12, Math.round(metadataTtl)))
    : 4;
  return { retention, ttlTurns };
}

function isImageRetention(value: unknown): value is ImageRetention {
  return value === "next_turn" || value === "while_relevant" || value === "pinned";
}

function terminalForModelError(error: unknown): TerminalReason {
  if (error instanceof ModelAPIError) {
    if (error.category === "context_length") return "prompt_too_long";
    if (error.category === "user_abort") return "aborted_streaming";
    if (error.category === "unsupported_image_input") return "image_error";
    if (error.category === "max_output_tokens") return "model_error";
  }
  return "model_error";
}

function isContextLengthError(error: unknown): boolean {
  return error instanceof ModelAPIError && error.category === "context_length";
}

/** Receipts live in runtime metadata, independent of model-controlled content or a truncated result. */
function taskDelivery(message: Message) {
  const receipt = message.metadata?.taskDelivery as { taskId?: unknown; runGeneration?: number } | undefined;
  return receipt && typeof receipt.taskId === "string" ? { taskId: receipt.taskId, runGeneration: receipt.runGeneration } : undefined;
}

function acknowledgeDelivery(message: Message, source?: TaskNotificationSource): void {
  const receipt = taskDelivery(message);
  if (source && receipt) source.markNotified(receipt.taskId, receipt.runGeneration);
}

function reconcileTaskDeliveries(history: Message[], source?: TaskNotificationSource, sessionDir?: string): void {
  if (!source) return;
  const pending = new Map(source.collectUnnotifiedCompletions(sessionDir).map(task => [task.taskId, task.runGeneration]));
  if (!pending.size) return;
  for (const message of history) {
    const receipt = taskDelivery(message);
    if (receipt && pending.has(receipt.taskId) && pending.get(receipt.taskId) === receipt.runGeneration) {
      source.markNotified(receipt.taskId, receipt.runGeneration);
      pending.delete(receipt.taskId);
    }
  }
}

function collectTaskNotifications(source?: TaskNotificationSource, sessionDir?: string): Message[] {
  if (!source) return [];
  const completed = source.collectUnnotifiedCompletions(sessionDir);
  const completions = completed.map((task) => {
    const message = createTaskNotificationMessage({
      taskId: task.taskId,
      agentId: task.agentId,
      status: task.status,
      type: task.type,
      content: task.content,
      reportStatus: task.reportStatus,
      displaySource: task.displaySource,
      description: task.description,
      duty: task.duty,
    });
    message.metadata!.taskDelivery = { taskId: task.taskId, runGeneration: task.runGeneration };
    return message;
  });
  // Milestones/failures of still-running subagents: compact deltas, each delivered once.
  const progress = (source.collectProgressUpdates?.(sessionDir) ?? []).map((update) => createTaskNotificationMessage({
    taskId: update.taskId, agentId: update.agentId, status: "running", type: "progress", content: update.content, duty: update.duty,
  }));
  return [...completions, ...progress];
}

// Preserve provenance across the existing safety filter's hold-back without
// changing filtering semantics or relabelling buffered text from another channel.
class DisplayOutputFilter extends AssistantOutputFilter {
  private visibleParts: string[] = [];
  private secretStream?: ReturnType<NonNullable<NonNullable<QueryDependencies["secretRedactions"]>["createStreamingRedactor"]>>;

  constructor(private readonly secrets?: QueryDependencies["secretRedactions"]) {
    super();
    this.secretStream = secrets?.createStreamingRedactor?.({ incompleteSecret: "redact" });
  }

  *finishVisibleMessage(messages: Message[]): Generator<AgentEvent> {
    yield* this.flushEvents();
    // The registry's streaming flush masks ambiguous credential prefixes; never
    // release raw held text at an interrupted provider boundary.
    const tail = this.secretStream?.flush() ?? "";
    if (tail) {
      this.visibleParts.push(tail);
      yield { type: "assistant.delta", text: tail, displayChannel: "visible" };
    }
    const text = this.visibleParts.join("");
    this.visibleParts = [];
    if (!text) return;
    const message: Message = { ...createTextMessage("assistant", text),
      blocks: [{ type: "text", text, displayChannel: "visible" }],
      metadata: { streamedPartial: true } };
    messages.push(message);
    yield { type: "message", message };
  }

  private pending: { length: number; displayChannel?: "visible" }[] = [];

  pushEvent(event: Extract<ModelStreamEvent, { type: "assistant_delta" }>): AgentEvent[] {
    this.pending.push({ length: event.text.length, displayChannel: event.displayChannel });
    return this.events(super.push(event.text));
  }

  flushEvents(): AgentEvent[] {
    return this.events(super.flush());
  }

  /** Refused/filtered output: drop held-back and already-streamed draft so it is never committed. */
  discardVisibleDraft(): void {
    super.flush();
    this.pending = [];
    this.visibleParts = [];
    this.secretStream = this.secrets?.createStreamingRedactor?.({ incompleteSecret: "redact" });
  }

  override sanitizeMessage(message: Message): Message {
    const hasVisibleFinal = message.role === "assistant" && message.isMeta !== true &&
      message.blocks.some(block => block.type === "text" && block.displayChannel === "visible");
    // The base filter consumes its hold-back on ANY final text. An unmarked or
    // analysis-only final must not consume the visible draft (including its tail).
    // Sanitize such messages with a separate filter so provenance is not reset.
    const sanitized = hasVisibleFinal ? super.sanitizeMessage(message) : new AssistantOutputFilter().sanitizeMessage(message);
    if (hasVisibleFinal) {
      this.pending = [];
      this.visibleParts = []; // Final text replaces the streamed draft.
      this.secretStream = this.secrets?.createStreamingRedactor?.({ incompleteSecret: "redact" });
    }
    if (!this.secrets) return sanitized;
    // Provider-finalized visible blocks must pass the same prefix-safe boundary.
    // Other channels retain model provenance, but can never become public text.
    const redactor = this.secrets.createStreamingRedactor?.({ incompleteSecret: "redact" });
    const blocks = sanitized.blocks.map(block => block.type === "text" && block.displayChannel === "visible"
      ? { ...block, text: redactor?.push(block.text) ?? "" } : block);
    const tail = redactor?.flush() ?? "";
    if (tail) {
      const last = [...blocks].reverse().find(block => block.type === "text" && block.displayChannel === "visible");
      if (last?.type === "text") last.text += tail;
    }
    return { ...sanitized, blocks };
  }

  private events(text: string): AgentEvent[] {
    const events: AgentEvent[] = [];
    while (text && this.pending.length) {
      const part = this.pending[0];
      const length = Math.min(text.length, part.length);
      if (length) {
        const piece = text.slice(0, length);
        if (part.displayChannel === "visible") {
          // If a custom registry lacks streaming support, fail closed rather
          // than expose half a credential using whole-value redact(piece).
          const safe = this.secrets ? this.secretStream?.push(piece) ?? "" : piece;
          if (safe) {
            this.visibleParts.push(safe);
            events.push({ type: "assistant.delta", text: safe, displayChannel: "visible" });
          }
        } else events.push({ type: "assistant.delta", text: piece });
      }
      text = text.slice(length);
      part.length -= length;
      if (!part.length) this.pending.shift();
    }
    return events;
  }
}
