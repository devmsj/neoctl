import { projectToolHistory } from "./tool-history.js";
import { requiresAnthropicThinking } from "./reasoning-switch.js";
import { createHash } from "node:crypto";
import { createTextMessage, type Message, type MessageBlock } from "../types/messages.js";
import { splitSystemPromptPrefix } from "../context/prompts.js";
import { resolveModelImageSync } from "../core/image-storage.js";
import { ModelAPIError } from "./errors.js";
import { discardsPartialOutput, type ModelRequest, type ModelStreamEvent, type ModelUsage, type ReasoningConfig } from "./model-gateway.js";
import { decodeSSE } from "./sse-decoder.js";
import { withThinkingLifecycle } from "./thinking-lifecycle.js";
import { findModelMetadata } from "./context-window.js";

type Block = Record<string, unknown>;
interface Turn { role: "user" | "assistant" | "system"; content: Block[] }
export interface AnthropicMapperOptions {
  model: string;
  defaultMaxOutputTokens?: number;
  defaultReasoning?: ReasoningConfig | null;
  thinkingBudgetTokens?: number;
}

export function anthropicInvalid(message: string): never {
  throw new ModelAPIError({ provider: "anthropic", category: "invalid_request", message, retryable: false });
}
function protocolError(message: string): never {
  throw new ModelAPIError({ provider: "anthropic", category: "provider_bug", message, retryable: false });
}
function record(value: unknown): value is Block { return !!value && typeof value === "object" && !Array.isArray(value); }
function visibleFingerprint(blocks: readonly MessageBlock[]): string {
  return createHash("sha256").update(JSON.stringify(blocks.filter(b => b.type !== "thinking"))).digest("hex");
}

/**
 * imagePayloads=false maps images to empty placeholders for local estimation (no disk reads or decoding).
 * eagerInputStreaming=false omits fine-grained tool streaming for a backend that rejected it.
 * foldSystemTurns=true moves mid-conversation system turns into the user turn for a backend that rejected them.
 */
export function buildAnthropicRequest(request: ModelRequest, options: AnthropicMapperOptions, build: { imagePayloads?: boolean; eagerInputStreaming?: boolean; foldSystemTurns?: boolean } = {}): Block {
  request = { ...request, messages: projectToolHistory(request.messages) };
  const model = request.model ?? options.model;
  const metadata = findModelMetadata(model);
  const maxTokens = request.maxOutputTokens ?? options.defaultMaxOutputTokens ?? metadata?.maxOutputTokens ?? 64000;
  if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) anthropicInvalid("Claude max_tokens must be a positive integer");
  if (metadata?.provider === "anthropic" && metadata.maxOutputTokens && maxTokens > metadata.maxOutputTokens) anthropicInvalid(`max_tokens exceeds the configured limit for ${model}: ${metadata.maxOutputTokens}`);
  const split = splitSystemPromptPrefix(request.instructions ?? request.systemPrompt ?? "");
  const system: Block[] = [split.stablePrefix, split.dynamicSuffix].filter(Boolean).map(text => ({ type: "text", text }));
  const turns: Turn[] = [];
  // Runtime-recorded content not yet placed. Facts (time, context updates) are
  // system content after a complete user/tool-result turn. An event (wake,
  // recovery, continuation) with no real input before it becomes a labelled,
  // wire-only input turn: Claude has no other legal place for it, and it is
  // never presented as something the user said.
  let runtimeContent: Array<{ block: Block; event: boolean }> = [];
  const flushRuntime = () => {
    if (!runtimeContent.length) return;
    let items = runtimeContent;
    if (!turns.length || turns.at(-1)!.role === "assistant") {
      const events = runtimeContent.filter(item => item.event).map(item => String(item.block.text));
      turns.push({ role: "user", content: [{ type: "text", text: runtimeEventText(events) }] });
      items = runtimeContent.filter(item => !item.event);
    }
    const last = turns.at(-1)!;
    if (last.role === "system") last.content.push(...items.map(item => item.block));
    else if (items.length) turns.push({ role: "system", content: items.map(item => item.block) });
    runtimeContent = [];
  };
  const uses = new Set<string>(), results = new Set<string>();
  for (const m of request.messages) for (const b of m.blocks) {
    if (b.type === "tool_use") uses.add(b.id);
    if (b.type === "tool_result") results.add(b.toolUseId);
  }
  const paired = new Set([...uses].filter(id => results.has(id)));
  for (const message of request.messages) {
    if (message.role === "progress" || message.role === "tombstone" || message.metadata?.displayOnly || message.metadata?.systemInit) continue;
    if (message.role === "system") {
      const content = message.blocks.flatMap(b => b.type === "text" && b.text.trim() ? [{ type: "text", text: b.text }] : []);
      if (!content.length) continue;
      const event = !!message.metadata?.runtimeRequestContext;
      if ((!turns.length && !runtimeContent.length && !event) || message.metadata?.compactBoundary) { system.push(...content); continue; }
      // An aborted request may leave runtime content with no assistant turn.
      // Carry that unsatisfied tail past later user input, never across an
      // assistant response (and never rewrite a completed cached prefix).
      if (event || message.metadata?.runtimeTime || message.metadata?.runtimeContextUpdate) {
        runtimeContent.push(...content.map(block => ({ block, event })));
        continue;
      }
      flushRuntime();
      const last = turns.at(-1)!;
      if (last.role === "system") last.content.push(...content);
      else turns.push({ role: "system", content });
      continue;
    }
    const role = message.role === "assistant" ? "assistant" : "user";
    let content: Block[] = [];
    // Preserve the provider's signed/opaque blocks through neo's local thinking
    // filtering and session persistence. Never replay another provider/model's
    // signatures, blocks from another model/connection epoch (e.g. before switching
    // away and back) or content changed by compaction. A stamped artifact replays only
    // in a request of the same epoch (any other outbound request sends its visible
    // content); unstamped ones (callers without epochs, e.g. subagents) in requests without one.
    const replay = message.metadata?.anthropicReplay;
    if (role === "assistant" && record(replay) && replay.epoch === request.providerEpoch && replay.model === model && replay.fingerprint === visibleFingerprint(message.blocks) && Array.isArray(replay.content)) {
      content = (replay.content as Block[]).filter(b => b.type !== "tool_use" || paired.has(String(b.id))).map(b => ({ ...b }));
    } else {
      for (const b of message.blocks) {
        if (b.type === "text" && b.text.trim()) content.push({ type: "text", text: b.text });
        else if (b.type === "image" && role === "user") {
          if (build.imagePayloads === false) { content.push({ type: "image", source: { type: "base64", media_type: b.mimeType, data: "" } }); continue; }
          const image = resolveModelImageSync(b);
          if (!image) anthropicInvalid("Claude image data is missing");
          content.push({ type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } });
        } else if (b.type === "tool_use" && role === "assistant" && paired.has(b.id)) {
          if (!record(b.input)) anthropicInvalid(`Tool input for ${b.name} must be a JSON object`);
          content.push({ type: "tool_use", id: b.id, name: b.name, input: b.input });
        } else if (b.type === "tool_result" && paired.has(b.toolUseId)) {
          content.push({ type: "tool_result", tool_use_id: b.toolUseId, is_error: !b.ok, content: typeof b.output === "string" ? b.output : JSON.stringify(b.output) ?? "null" });
        }
      }
    }
    if (!content.length) continue;
    if (role === "assistant") flushRuntime();
    const last = turns[turns.length - 1];
    if (last?.role === role) last.content.push(...content);
    else turns.push({ role, content });
  }
  // A paused visible-only stream is not a completed assistant turn and cannot
  // be sent as Claude prefill. Retain it as quoted runtime state in the pending
  // system tail; never invent a user utterance just to resume the request.
  const lastMessage = [...request.messages].reverse().find(message => message.role === "assistant" || message.role === "user" || message.role === "tool_result");
  const lastTurn = turns.at(-1);
  if (runtimeContent.length && lastMessage?.metadata?.streamedPartial && lastTurn?.role === "assistant" && lastTurn.content.every(block => block.type === "text")) {
    turns.pop();
    runtimeContent.unshift({ block: { type: "text", text: `Interrupted assistant output (quoted):\n${lastTurn.content.map(block => block.text).join("\n")}` }, event: false });
  }
  flushRuntime();
  // Mid-conversation system turns are sent to every backend (no model-name
  // gate). Only after a backend rejects them does the adapter ask for the same
  // text in the preceding user turn (their only valid position), marked as
  // system context.
  if (build.foldSystemTurns) {
    for (let index = turns.length - 1; index > 0; index -= 1) {
      const turn = turns[index]!, previous = turns[index - 1]!;
      if (turn.role !== "system" || previous.role !== "user") continue;
      previous.content.push(...turn.content.map(block => block.type === "text" ? { type: "text", text: `<system-reminder>\n${String(block.text)}\n</system-reminder>` } : block));
      turns.splice(index, 1);
    }
  }
  // Multiple parallel tool results and injected runtime context share a user
  // turn. Anthropic requires all tool_result blocks before ordinary user text.
  for (const turn of turns) if (turn.role === "user") turn.content = [...turn.content.filter(b => b.type === "tool_result"), ...turn.content.filter(b => b.type !== "tool_result")];
  let pending = new Set<string>();
  for (const [index, turn] of turns.entries()) {
    if (turn.role === "system") {
      if (pending.size || turns[index - 1]?.role !== "user" || (turns[index + 1] && turns[index + 1]!.role !== "assistant")) {
        anthropicInvalid("Claude mid-conversation system content must follow a complete user/tool-result turn and precede an assistant turn or end the request");
      }
      continue;
    }
    if (turn.role === "user") {
      const ids = turn.content.filter(b => b.type === "tool_result").map(b => String(b.tool_use_id));
      if (ids.length !== new Set(ids).size || ids.some(id => !pending.has(id)) || [...pending].some(id => !ids.includes(id))) anthropicInvalid("Claude tool results must immediately follow and match all assistant tool calls");
      pending.clear();
    } else {
      pending = new Set(turn.content.filter(b => b.type === "tool_use").map(b => String(b.id)));
    }
  }
  if (pending.size) anthropicInvalid("Claude tool calls are missing their following results");
  if (!turns.length || turns[0]!.role !== "user") anthropicInvalid("Claude messages must start with a non-empty user turn");
  if (turns[turns.length - 1]!.role === "assistant") anthropicInvalid("Claude assistant prefill is not supported; append a user turn");
  const body: Block = { model, max_tokens: maxTokens, messages: turns, stream: request.stream !== false };
  if (system.length) body.system = system;
  // Standard Claude streaming buffers each parameter value. Request fragments
  // for every client tool so tool input (e.g. file content) is visible while it
  // is generated; previews remain non-executable until final validation. Sent
  // to every backend; the adapter drops it only after a backend rejects it.
  const eager = request.stream !== false && build.eagerInputStreaming !== false;
  const tools = request.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema, ...(eager ? { eager_input_streaming: true } : {}) }));
  if (tools.length) {
    body.tools = tools;
    const choice = request.toolChoice;
    if (typeof choice === "object") {
      if (!tools.some(t => t.name === choice.name)) anthropicInvalid(`Unknown Claude tool choice: ${choice.name}`);
      body.tool_choice = { type: "tool", name: choice.name };
    } else body.tool_choice = { type: choice === "required" ? "any" : choice ?? "auto" };
  } else if (request.toolChoice === "required" || typeof request.toolChoice === "object") anthropicInvalid("Claude tool choice requires tools");
  configureThinking(body, request, options, model, maxTokens);
  if (request.textFormat?.type === "json_schema") {
    if (!request.textFormat.schema) anthropicInvalid("Claude JSON schema output requires a schema");
    body.output_config = { ...(body.output_config as Block ?? {}), format: { type: "json_schema", schema: request.textFormat.schema } };
  } else if (request.textFormat?.type === "json_object") anthropicInvalid("Claude requires json_schema rather than OpenAI json_object output");
  if (request.serviceTier && request.serviceTier !== "auto" && request.serviceTier !== "default") anthropicInvalid(`Claude does not map OpenAI service tier '${request.serviceTier}'`);
  if (request.serviceTier === "auto") body.service_tier = "auto";
  if (request.serviceTier === "default") body.service_tier = "standard_only";
  if (request.fastMode) body.speed = "fast";
  if (request.metadata?.user_id) body.metadata = { user_id: request.metadata.user_id };
  // Deliberately no OpenAI-only fields, previous_response_id, or arbitrary
  // providerOptions spreading. Claude history is sent explicitly each time.
  return body;
}

/** Provenance label for a runtime event sent in Claude's input position. */
function runtimeEventText(events: readonly string[]): string {
  return [
    "<runtime-event>",
    "Recorded by the runtime, not written by the user. This request has no new user message.",
    ...events,
    "</runtime-event>",
  ].join("\n");
}

function configureThinking(body: Block, request: ModelRequest, options: AnthropicMapperOptions, model: string, maxTokens: number): void {
  const reasoning = request.reasoning === undefined ? options.defaultReasoning : request.reasoning;
  if (reasoning?.summary) anthropicInvalid("OpenAI reasoning.summary is not a Claude parameter");
  const effort = reasoning?.effort;
  const metadata = findModelMetadata(model);
  if (effort && metadata?.provider === "anthropic" && metadata.reasoningEfforts && !metadata.reasoningEfforts.includes(effort)) anthropicInvalid(`Claude model ${model} does not support effort '${effort}'`);
  const adaptive = /claude-(?:opus-4-[678]|sonnet-4-6|(?:opus|sonnet|haiku|fable|mythos)-5|mythos-preview)/i.test(model);
  const alwaysOn = requiresAnthropicThinking(model);
  const disabled = reasoning === null || effort === "none";
  if (disabled) {
    if (alwaysOn) anthropicInvalid(`Thinking cannot be disabled on ${model}`);
    body.thinking = { type: "disabled" };
  } else if (effort) {
    if (effort === "minimal" && !metadata?.reasoningEfforts?.includes(effort)) anthropicInvalid("Claude has no 'minimal' effort; select low, medium, or high");
    if (adaptive) {
      body.thinking = { type: "adaptive" };
      body.output_config = { effort };
    } else {
      if (!["low", "medium", "high"].includes(effort)) anthropicInvalid("Legacy Claude thinking supports low/medium/high budget mapping only");
      const budget = options.thinkingBudgetTokens ?? Math.min(({ low: 1024, medium: 2048, high: 4096 }[effort as "low" | "medium" | "high"]), maxTokens - 1);
      if (!Number.isSafeInteger(budget) || budget! < 1024 || budget! >= maxTokens) anthropicInvalid("Claude thinking budget must be >=1024 and less than max_tokens; raise MODEL_MAX_OUTPUT_TOKENS or set ANTHROPIC_THINKING_BUDGET_TOKENS");
      body.thinking = { type: "enabled", budget_tokens: budget };
    }
  }
  const defaultThinking = /claude-(?:(?:opus|sonnet|haiku|fable|mythos)-5|mythos-preview)/i.test(model) && !disabled;
  // Claude 5 gateways may omit readable thinking and send only a signature.
  // Request the supported summary explicitly; signatures remain opaque.
  if (defaultThinking && !body.thinking) body.thinking = { type: "adaptive" };
  if ((body.thinking as Block | undefined)?.type === "adaptive") (body.thinking as Block).display = "summarized";
  const choice = body.tool_choice as Block | undefined;
  const thinkingEnabled = !!body.thinking && (body.thinking as Block).type !== "disabled";
  if ((thinkingEnabled || defaultThinking) && (choice?.type === "any" || choice?.type === "tool")) anthropicInvalid("Claude thinking requires auto or none tool choice");
}

export function anthropicUsage(raw: Block): ModelUsage {
  const number = (key: string) => typeof raw[key] === "number" ? raw[key] as number : 0;
  const inputTokens = number("input_tokens") + number("cache_creation_input_tokens") + number("cache_read_input_tokens");
  const outputTokens = number("output_tokens");
  const details = record(raw.output_tokens_details) ? raw.output_tokens_details : undefined;
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, cachedTokens: number("cache_read_input_tokens"), ...(typeof details?.thinking_tokens === "number" ? { reasoningTokens: details.thinking_tokens } : {}), raw };
}

function assistantMessage(content: Block[], model: string, id?: string): Message {
  const blocks: MessageBlock[] = [];
  for (const b of content) {
    if (b.type === "text" && typeof b.text === "string") blocks.push({ type: "text", text: b.text, displayChannel: "visible" });
    else if (b.type === "thinking") blocks.push({ type: "thinking", text: String(b.thinking ?? ""), signature: typeof b.signature === "string" ? b.signature : undefined });
    else if (b.type === "tool_use") {
      if (typeof b.id !== "string" || typeof b.name !== "string" || !record(b.input)) protocolError("Invalid Claude tool_use block");
      blocks.push({ type: "tool_use", id: b.id as string, name: b.name as string, input: b.input });
    }
  }
  const message = { ...createTextMessage("assistant", ""), blocks, providerMessageId: id };
  return { ...message, metadata: { anthropicReplay: { model, content, fingerprint: visibleFingerprint(blocks) } } };
}

export function* normalizeAnthropicObject(body: Block, model: string): Generator<ModelStreamEvent> {
  if (body.type === "error") throw anthropicStreamError(body);
  if (body.type !== "message" || !Array.isArray(body.content)) protocolError("Expected an Anthropic Message response");
  if (typeof body.stop_reason !== "string" || !body.stop_reason) protocolError("Incomplete Claude Message response: missing stop_reason");
  if (!body.content.every(record)) protocolError("Invalid Claude Message content block");
  const reason = body.stop_reason as string;
  const truncated = isIncompleteStopReason(reason);
  // Match streaming safety: no tool from an incomplete response may execute.
  const content = (body.content as Block[]).filter(b => !truncated || b.type === "text" || b.type === "thinking");
  const id = typeof body.id === "string" ? body.id : undefined;
  if (id) yield { type: "response_started", responseId: id };
  if (!discardsPartialOutput(reason)) yield { type: "assistant_message", message: assistantMessage(content, model, id) };
  yield completionEvent(reason, anthropicUsage(record(body.usage) ? body.usage : {}), stopDetailsText(body.stop_details));
}

/** Optional, provider-specific explanation; compatible servers may omit it entirely. */
function stopDetailsText(value: unknown): string | undefined {
  if (!record(value)) return undefined;
  const text = typeof value.explanation === "string" ? value.explanation.trim() : "";
  return text || undefined;
}

export async function* normalizeAnthropicStream(stream: ReadableStream<Uint8Array>, model: string, idleTimeoutMs = 120000): AsyncGenerator<ModelStreamEvent> {
  yield* withThinkingLifecycle(normalizeAnthropicStreamEvents(stream, model, idleTimeoutMs));
}

async function* normalizeAnthropicStreamEvents(stream: ReadableStream<Uint8Array>, model: string, idleTimeoutMs: number): AsyncGenerator<ModelStreamEvent> {
  const blocks = new Map<number, Block>();
  const partialJson = new Map<number, string>();
  const invalidToolInputs = new Set<number>();
  const openBlocks = new Set<number>();
  let id: string | undefined, started = false, stopped = false, reason: string | undefined, stopDetail: string | undefined;
  let usage: Block = {};
  for await (const sse of decodeSSE(stream, idleTimeoutMs)) {
    if (!record(sse.data)) protocolError("Invalid JSON in Claude SSE event");
    const event = sse.data as Block;
    const type = event.type ?? sse.event;
    if (type === "error") throw anthropicStreamError(event);
    yield { type: "provider_event", event };
    if (type === "message_start") {
      if (started || !record(event.message)) protocolError("Invalid Claude message_start");
      started = true;
      const message = event.message as Block;
      id = typeof message.id === "string" ? message.id : undefined;
      if (record(message.usage)) usage = { ...message.usage };
      if (id) yield { type: "response_started", responseId: id };
      if (record(message.usage)) {
        const input = anthropicUsage(usage);
        yield { type: "usage", provisional: true, usage: { inputTokens: input.inputTokens, cachedTokens: input.cachedTokens } };
      }
    } else if (type === "content_block_start") {
      const index = event.index as number;
      if (!started || !Number.isInteger(index) || blocks.has(index) || !record(event.content_block)) protocolError("Invalid Claude content_block_start");
      const block = { ...(event.content_block as Block) };
      blocks.set(index, block); openBlocks.add(index);
      // Compatible servers may include initial text in the start frame.
      if (block.type === "text" && typeof block.text === "string" && block.text) yield { type: "assistant_delta", text: block.text, displayChannel: "visible" };
      else if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking) yield { type: "thinking_delta", text: block.thinking };
      else if (block.type === "tool_use") {
        partialJson.set(index, "");
        yield { type: "tool_call_started", callId: String(block.id), name: String(block.name) };
      }
    } else if (type === "content_block_delta") {
      const index = event.index as number, block = blocks.get(index);
      if (!block || !openBlocks.has(index) || !record(event.delta)) protocolError("Claude delta has no open content block");
      const b = block!, delta = event.delta as Block;
      if (delta.type === "text_delta") {
        const text = String(delta.text ?? ""); b.text = String(b.text ?? "") + text;
        if (text) yield { type: "assistant_delta", text, displayChannel: "visible" };
      } else if (delta.type === "thinking_delta") {
        const text = String(delta.thinking ?? ""); b.thinking = String(b.thinking ?? "") + text;
        if (text) yield { type: "thinking_delta", text };
      } else if (delta.type === "signature_delta") b.signature = String(b.signature ?? "") + String(delta.signature ?? "");
      else if (delta.type === "input_json_delta") {
        const text = String(delta.partial_json ?? "");
        partialJson.set(index, (partialJson.get(index) ?? "") + text);
        yield { type: "tool_call_delta", callId: String(b.id), name: String(b.name), argumentsDelta: text };
      } else if (delta.type === "citations_delta") {
        b.citations = [...(Array.isArray(b.citations) ? b.citations : []), delta.citation];
      }
    } else if (type === "content_block_stop") {
      const index = event.index as number, block = blocks.get(index);
      if (!block || !openBlocks.delete(index)) protocolError("Claude stopped an unopened content block");
      if (block!.type === "tool_use") {
        const json = partialJson.get(index);
        // A max_tokens response can end inside tool JSON. Wait for stop_reason
        // before classifying it; never publish these arguments for execution.
        if (json) { try { block!.input = JSON.parse(json); } catch { invalidToolInputs.add(index); } }
        if (!record(block!.input)) invalidToolInputs.add(index);
      }
      if (block!.type === "text") yield { type: "assistant_text_done" };
      else if (block!.type === "thinking") yield { type: "thinking_done" };
    } else if (type === "message_delta") {
      if (record(event.delta) && typeof event.delta.stop_reason === "string") reason = event.delta.stop_reason;
      if (record(event.delta)) stopDetail = stopDetailsText(event.delta.stop_details) ?? stopDetail;
      if (record(event.usage)) usage = { ...usage, ...event.usage };
    } else if (type === "message_stop") {
      if (!started || !reason) protocolError("Incomplete Claude message at message_stop");
      if (isIncompleteStopReason(reason!)) {
        // Some compatible servers omit block_stop on truncation or a mid-stream
        // refusal. Preserve usage and the real stop reason, but discard the
        // entire executable tool batch.
        // A refusal's partial output is discarded (Claude docs: reset, do not continue from it).
        const visible = [...blocks.entries()].sort(([a], [b]) => a - b).map(([, b]) => b).filter(b => b.type === "text" || b.type === "thinking");
        if (visible.length && !discardsPartialOutput(reason)) yield { type: "assistant_message", message: assistantMessage(visible, model, id) };
        yield completionEvent(reason!, anthropicUsage(usage), stopDetail);
        stopped = true;
        break;
      }
      if (openBlocks.size) protocolError("Incomplete Claude message at message_stop");
      if (invalidToolInputs.size) protocolError("Claude returned incomplete or malformed tool JSON");
      stopped = true;
      const content = [...blocks.entries()].sort(([a], [b]) => a - b).map(([, b]) => b);
      // Emit completed tool calls only after the whole message validates. A
      // truncated stream must never execute a partially received command.
      yield { type: "assistant_message", message: assistantMessage(content, model, id) };
      yield completionEvent(reason!, anthropicUsage(usage));
      break;
    }
  }
  if (!stopped) throw new ModelAPIError({ provider: "anthropic", category: "network", message: "Claude stream closed before message_stop" });
}

// "refusal" is Claude's safety stop (streaming classifiers may cut a reply
// mid-way). Like OpenAI's content_filter it is incomplete, never a success.
const INCOMPLETE_STOP_REASONS = new Set(["max_tokens", "model_context_window_exceeded", "refusal"]);

function isIncompleteStopReason(reason: string): boolean {
  return INCOMPLETE_STOP_REASONS.has(reason);
}

function completionEvent(reason: string, usage: ModelUsage, detail?: string): ModelStreamEvent {
  return isIncompleteStopReason(reason)
    ? { type: "response_incomplete", reason, usage, ...(detail ? { detail } : {}) }
    : { type: "response_completed", stopReason: reason, usage };
}

function anthropicStreamError(event: Block): ModelAPIError {
  const error = record(event.error) ? event.error : event;
  const type = String(error.type ?? "api_error"), message = String(error.message ?? "Claude stream error");
  const category = /prompt is too long|context.*(?:length|limit)/i.test(message) ? "context_length"
    : type === "overloaded_error" ? "overloaded" : type === "rate_limit_error" ? "rate_limit"
    : type === "authentication_error" ? "auth_unavailable" : type === "permission_error" ? "permission_denied"
    : type === "invalid_request_error" ? "invalid_request" : "server_error";
  return new ModelAPIError({ provider: "anthropic", category, code: type, message, raw: event });
}
