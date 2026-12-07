import { withToolRuntimeInput, stripToolRuntimeInput, resolveToolResultBudget } from "./runtime-input.js";
import { DEFAULT_OPENAI_IMAGE_MODEL, imageValidationError } from "./builtins/image-capabilities.js";
import { truncateToolText } from "../session/tool-result-memory.js";
import { createTextMessage, createToolResultMessage, type Message, type ToolUseRequest } from "../types/messages.js";
import { validateJsonSchema } from "./schema.js";
import { redactWithRegistry } from "../secrets/secret-redaction.js";
import type {
  CanUseTool,
  Tool,
  ToolPermissionDecision,
  ToolProgressEvent,
  ToolResult,
  ToolUseContext,
} from "./tool.js";

export interface ToolMessageUpdate {
  message: Message;
  context?: ToolUseContext;
  progress?: ToolProgressEvent;
}

export interface RunToolUseOptions {
  canUseTool?: CanUseTool;
  parentMessage?: Message;
}

export async function runToolUse(
  request: ToolUseRequest,
  context: ToolUseContext,
  options: RunToolUseOptions = {},
): Promise<ToolMessageUpdate[]> {
  const tool = context.tools.get(request.name) ?? context.tools.getByAlias?.(request.name);
  if (!tool) {
    return [{ message: createToolResultMessage(request, false, { error: `Unknown tool: ${request.name}` }) }];
  }

  if (context.abortSignal?.aborted) {
    return [{ message: createToolResultMessage(request, false, { error: "Tool use aborted before execution" }) }];
  }

  const updates: ToolMessageUpdate[] = [];
  const contextWithToolUseId = { ...context, toolUseId: request.id };
  const onProgress = (event: ToolProgressEvent) => {
    const progress = { ...event, toolUseId: event.toolUseId ?? request.id, transient: event.transient ?? true };
    context.emit(progress);
    if (progress.transient !== false) return;
    const rendered = tool.renderToolProgressMessage?.(progress) ?? createTextMessage("progress", progress.message);
    updates.push({ message: rendered, progress });
  };

  try {
    const parsed = parseAndValidateInput(tool, request.input, contextWithToolUseId);
    if (!parsed.ok) return [{ message: createToolResultMessage(request, false, { error: parsed.message }) }];

    const customValidation = tool.validateInput
      ? await tool.validateInput(parsed.value, contextWithToolUseId)
      : { ok: true as const, value: parsed.value };
    if (!customValidation.ok) {
      return [{ message: createToolResultMessage(request, false, { error: customValidation.message }) }];
    }

    const decision = await resolvePermissionDecision(request, contextWithToolUseId, options.canUseTool);
    if (!decision.allowed) {
      return [{ message: createToolResultMessage(request, false, { error: decision.reason ?? "Tool use denied" }) }];
    }

    // Approval/validation can finish after cancellation. Never start work in an already-closed batch.
    if (context.abortSignal?.aborted) return [{ message: createToolResultMessage(request, false, { error: "Tool use aborted before execution" }) }];
    const sanitizedInput = stripToolRuntimeInput(customValidation.value, tool);
    const result = await callTool(tool, sanitizedInput, contextWithToolUseId, {
      canUseTool: options.canUseTool,
      parentMessage: options.parentMessage,
      onProgress,
    });

    const normalizedResult = await renderToolOutcome(tool, request, result, contextWithToolUseId);
    updates.push({ message: normalizedResult, context: result.contextModifier?.(contextWithToolUseId) });

    for (const message of result.newMessages ?? []) {
      const sourced={...message,metadata:{...message.metadata,sourceToolUseId:request.id,sourceToolName:request.name}};
      updates.push({ message: context.imageStore ? await context.imageStore.persistMessage(sourced) : sourced });
    }

    return updates;
  } catch (error) {
    return [
      ...updates,
      {
        message: createToolResultMessage(request, false, {
          error: error instanceof Error ? error.message : String(error),
        }),
      },
    ];
  }
}

// Normal settlement and interrupted history repair can race while an output file is being written.
// Share the rendering promise within this batch, including redaction, budgeting and persistence.
const batchRenders = new WeakMap<object, Map<string, Promise<Message>>>();
export function renderToolOutcome(tool: Tool, request: ToolUseRequest, result: ToolResult, context: ToolUseContext): Promise<Message> {
  if (!context.toolBatch || !tool.interruptedResult) return render();
  let renders = batchRenders.get(context.toolBatch);
  if (!renders) batchRenders.set(context.toolBatch, renders = new Map());
  const existing = renders.get(request.id);
  if (existing) return existing;
  const pending = render();
  renders.set(request.id, pending);
  return pending;

  async function render(): Promise<Message> {
    const safeResult = { ...result, output: redactWithRegistry(context.secretRedactions, result.output), summary: redactWithRegistry(context.secretRedactions, result.summary) };
    // Render first: custom image renderers need the structured result, but their
    // final textual output must pass through the same budget/persistence path.
    const rendered = tool.renderToolResultMessage?.(safeResult, request);
    const resultMessage = rendered ?? createToolResultMessage(request, safeResult.ok,
      tool.mapResult ? tool.mapResult(safeResult, request) : safeResult.output);
    for (const block of resultMessage.blocks) {
      if (block.type !== "tool_result") continue;
      block.output = await processToolOutput(tool, request,
        redactWithRegistry(context.secretRedactions, block.output), context);
    }
    resultMessage.metadata = { ...resultMessage.metadata, toolResultBudgetApplied: true, ...(result.taskDelivery ? { taskDelivery: result.taskDelivery } : {}) };
    return context.imageStore ? await context.imageStore.persistMessage(resultMessage) : resultMessage;
  }
}

export async function runToolUseToMessages(
  request: ToolUseRequest,
  context: ToolUseContext,
  options: RunToolUseOptions = {},
): Promise<Message[]> {
  return (await runToolUse(request, context, options)).map((update) => update.message);
}

function parseAndValidateInput<TInput>(
  tool: Tool<TInput>,
  input: unknown,
  context: ToolUseContext,
): { ok: true; value: TInput } | { ok: false; message: string } {
  const schemaInput = tool.metadata.ignoreUnknownInputProperties
    ? stripUnknownInputProperties(input, withToolRuntimeInput(tool.inputSchema, tool))
    : input;
  const schemaResult = validateJsonSchema(schemaInput, withToolRuntimeInput(tool.inputSchema, tool));
  if (!schemaResult.ok) {
    const hint = tool.metadata.shouldDefer
      ? ` ${buildSchemaNotSentHint(tool.name)}`
      : "";
    if (tool.name === "image_create") {
      const model = input && typeof input === "object" && "model" in input && typeof input.model === "string" ? input.model : String(tool.inputSchema.properties?.model?.default || process.env.OPENAI_IMAGE_MODEL?.trim() || DEFAULT_OPENAI_IMAGE_MODEL);
      return { ok: false, message: imageValidationError(model, "input", schemaResult.message) };
    }
    return { ok: false, message: `${schemaResult.message}.${hint}`.trim() };
  }

  const description = (schemaResult.value as Record<string, unknown>).description;
  if (typeof description !== "string" || !description.trim()) return { ok: false, message: "input.description must be a non-empty string" };

  try {
    const validatedInput = stripToolRuntimeInput(schemaResult.value, tool);
    const value = tool.validate ? tool.validate(validatedInput, context) : (validatedInput as TInput);
    return { ok: true, value };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

async function resolvePermissionDecision(
  request: ToolUseRequest,
  context: ToolUseContext,
  canUseTool?: CanUseTool,
): Promise<ToolPermissionDecision> {
  if (!canUseTool) return { allowed: true };
  const decision = await canUseTool(request, context);
  if (typeof decision === "boolean") return { allowed: decision };
  return decision;
}

async function callTool<TInput>(
  tool: Tool<TInput>,
  input: TInput,
  context: ToolUseContext,
  options: {
    canUseTool?: CanUseTool;
    parentMessage?: Message;
    onProgress: (event: ToolProgressEvent) => void;
  },
): Promise<ToolResult> {
  if (tool.call) {
    return tool.call(input, context, options);
  }
  if (tool.execute) {
    return tool.execute(input, context);
  }
  return { ok: false, output: { error: `Tool ${tool.name} has no call implementation` } };
}

async function processToolOutput(tool: Tool, request: ToolUseRequest, mapped: unknown, context: ToolUseContext): Promise<unknown> {
  const resultBudget = resolveToolResultBudget(request.input, tool);
  if (context.toolResultMemory) {
    const processed = await context.toolResultMemory.processToolResult(
      request.id,
      mapped,
      resultBudget,
    );
    if (processed.record) context.recordContentReplacements?.([processed.record]);
    return processed.output;
  }

  const maxSize = resultBudget;
  if (!maxSize) return mapped;

  const serialized = typeof mapped === "string" ? mapped : JSON.stringify(mapped);
  if (serialized.length <= maxSize) return mapped;

  const marker = `[Tool result truncated by transport: original ${serialized.length} chars; no persistent result store available.]\n`;
  return marker.length < maxSize
    ? marker + truncateToolText(serialized, maxSize - marker.length)
    : truncateToolText("[Tool result truncated]", maxSize);
}

function buildSchemaNotSentHint(toolName: string): string {
  return `If ${toolName} is deferred, select it with ToolSearch before retrying.`;
}

function stripUnknownInputProperties(input: unknown, schema: Tool["inputSchema"]): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const effectiveSchema = schema;
  if (effectiveSchema.type !== "object" || !effectiveSchema.properties || effectiveSchema.additionalProperties !== false) return input;

  let changed = false;
  const allowed = new Set(Object.keys(effectiveSchema.properties));
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!allowed.has(key)) {
      changed = true;
      continue;
    }
    output[key] = value;
  }
  return changed ? output : input;
}
