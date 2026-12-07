import type { AppStatePort } from "../app/app-state.js";
import type { Message, ToolUseRequest } from "../types/messages.js";
import type { ContentReplacementRecord, ToolResultMemory } from "../session/tool-result-memory.js";
import type { SecretRedactionRegistry, SecretResolver } from "../secrets/secret-types.js";

export interface JsonSchema {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  enum?: unknown[];
  description?: string;
  [key: string]: unknown;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  strict?: boolean;
}

export interface ToolMetadata {
  readOnly: boolean;
  concurrent: boolean;
  visible: boolean;
  requiresApproval?: boolean;
  destructive?: boolean;
  shouldDefer?: boolean;
  alwaysLoad?: boolean;
  isMcp?: boolean;
  isLsp?: boolean;
  maxResultSizeChars?: number;
  searchHint?: string;
  /** Strip unknown top-level object fields before JSON schema validation. Use only for simple, non-destructive tools. */
  ignoreUnknownInputProperties?: boolean;
}

export type ToolStreamChannel = "state" | "item" | "stdout" | "stderr" | "patch" | "artifact" | "metric";
export type ToolStreamOperation = "replace" | "append" | "upsert" | "remove";

export interface ToolProgressEvent {
  toolName: string;
  toolUseId?: string;
  message: string;
  data?: unknown;
  channel?: ToolStreamChannel;
  operation?: ToolStreamOperation;
  key?: string;
  phase?: string;
  sequence?: number;
  progress?: {
    current?: number;
    total?: number;
    unit?: string;
  };
  transient?: boolean;
}

export type ValidationResult<TInput> =
  | { ok: true; value: TInput }
  | { ok: false; message: string };

export interface ToolResult {
  ok: boolean;
  output: unknown;
  summary?: string;
  /** Internal receipt, kept even when the model-facing output is truncated. */
  taskDelivery?: { taskId: string; runGeneration: number };
  newMessages?: Message[];
  contextModifier?: (context: ToolUseContext) => ToolUseContext;
  mcpMeta?: {
    meta?: Record<string, unknown>;
    structuredContent?: Record<string, unknown>;
  };
}

export interface ToolRegistryLike {
  get(name: string): Tool | undefined;
  getByAlias?(name: string): Tool | undefined;
}

export interface ActiveSkillRuntimeState {
  name: string;
  allowedTools?: readonly string[];
  model?: string;
  effort?: string;
  source?: unknown;
}

export interface ToolRuntimeOptions {
  debug?: boolean;
  verbose?: boolean;
  mainLoopModel?: string;
  modelGateway?: import("../model/model-gateway.js").ModelGateway;
  tools?: ToolRegistryLike;
  thinkingConfig?: unknown;
  reasoning?: import("../model/model-gateway.js").ReasoningConfig | null;
  contextWindowTokensOverride?: number;
  maxOutputTokensOverride?: number;
  fastMode?: boolean;
  serviceTier?: import("../model/model-gateway.js").ModelRequest["serviceTier"];
  activeSkill?: ActiveSkillRuntimeState;
  loadedSkillStructures?: Set<string>;
  isNonInteractiveSession?: boolean;
  refreshTools?: () => Promise<void> | void;
}

export interface ToolUseContextSession {
  mode?: import("../session/session-store.js").SessionMode;
  sessionId: string;
  sessionDir: string;
  rootDir?: string;
}

export interface ToolUseContext {
  agentId: string;
  agentType?: string;
  /** Runtime-owned marker: child agents may not delegate or resume other agents. */
  isSubagent?: boolean;
  toolUseId?: string;
  /** Identity of this tool batch; per-call recovery records expire with it. */
  toolBatch?: object;
  /** Parent query commits task-delivery receipts after its history writer consumes the message. */
  trackTaskDelivery?: boolean;
  abortSignal?: AbortSignal;
  tools: ToolRegistryLike;
  appState: AppStatePort;
  messages?: readonly Message[];
  imageStore?: import("../core/session-images.js").SessionImageStore;
  queryTracking?: unknown;
  requestPrompt?: string;
  session?: ToolUseContextSession;
  options?: ToolRuntimeOptions;
  toolResultMemory?: ToolResultMemory;
  secrets?: SecretResolver;
  secretRedactions?: SecretRedactionRegistry;
  emit(event: ToolProgressEvent): void;
  recordContentReplacements?(records: ContentReplacementRecord[]): void;
  appendSystemMessage?(message: Message): void;
  setResponseLength?(length: "short" | "medium" | "long"): void;
  pushApiMetricsEntry?(entry: Record<string, unknown>): void;
}

export interface ToolCallOptions<TInput> {
  canUseTool?: CanUseTool;
  parentMessage?: Message;
  onProgress?: (event: ToolProgressEvent) => void;
}

export type CanUseTool = (
  toolUse: ToolUseRequest,
  context: ToolUseContext,
) => boolean | ToolPermissionDecision | Promise<boolean | ToolPermissionDecision>;

export interface ToolPermissionDecision {
  allowed: boolean;
  reason?: string;
}

export interface Tool<TInput = unknown> {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly searchHint?: string;
  readonly description: string | ((input?: TInput, context?: ToolUseContext) => string);
  readonly inputSchema: JsonSchema;
  readonly outputSchema?: JsonSchema;
  readonly metadata: ToolMetadata;

  validate?(input: unknown, context: ToolUseContext): TInput;
  validateInput?(input: TInput, context: ToolUseContext): ValidationResult<TInput> | Promise<ValidationResult<TInput>>;
  isConcurrencySafe?(input: TInput, context: ToolUseContext): boolean;
  isEnabled?(context?: ToolUseContext): boolean;
  isReadOnly?(input: TInput, context: ToolUseContext): boolean;
  isDestructive?(input: TInput, context: ToolUseContext): boolean;
  interruptBehavior?(input: TInput, context: ToolUseContext): "cancel" | "block";
  backfillObservableInput?(input: TInput, context: ToolUseContext): unknown;
  /**
   * Called synchronously when the parent run was aborted while this call had not settled and its late result
   * would be discarded. Return a structured result to record in history instead of a generic synthetic failure
   * (e.g. "the delegated task is detached/cancelled: task_id ..."); undefined keeps the generic repair.
   * context.toolUseId identifies the call. Must not throw or await.
   */
  interruptedResult?(request: ToolUseRequest, context: ToolUseContext): ToolResult | undefined;

  execute?(input: TInput, context: ToolUseContext): Promise<ToolResult>;
  call?(input: TInput, context: ToolUseContext, options: ToolCallOptions<TInput>): Promise<ToolResult>;
  mapResult?(result: ToolResult, request: ToolUseRequest): unknown;
  renderToolUseMessage?(input: TInput): Message | undefined;
  renderToolResultMessage?(result: ToolResult, request?: ToolUseRequest): Message | undefined;
  renderToolProgressMessage?(progress: ToolProgressEvent): Message | undefined;
}

export function resolveToolDescription(tool: Tool, context?: ToolUseContext): string {
  return typeof tool.description === "function" ? tool.description(undefined, context) : tool.description;
}
