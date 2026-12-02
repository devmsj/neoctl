import { createHash } from "node:crypto";
import type { PromptSection } from "../context/prompts.js";
import type { ToolDefinition } from "../tools/tool.js";
import type { Message, MessageBlock } from "../types/messages.js";
import type { PromptCacheDiagnostics, PromptCacheSectionMetric } from "../types/events.js";
import { estimateTextTokens, primeTokenCounts } from "./context-metrics.js";
import { buildPromptCacheIdentity } from "./prompt-cache-key.js";

export interface BuildPromptCacheDiagnosticsInput {
  model?: string;
  systemPrompt: string;
  promptSections: readonly PromptSection[];
  tools: readonly ToolDefinition[];
  messages: readonly Message[];
}

/**
 * Message hashes are a chain of per-message digests: two requests share a prefix hash exactly when their
 * messages up to that point serialize identically. Each message is serialized and hashed once while its
 * blocks/metadata stay the same object, so a request no longer re-serializes the whole window three times.
 */
export function buildPromptCacheDiagnostics(input: BuildPromptCacheDiagnosticsInput): PromptCacheDiagnostics {
  const digests: string[] = [];
  const kept: Message[] = [];
  for (const message of input.messages) {
    const digest = messageDigest(message);
    if (digest === undefined) continue; // thinking-only messages are never model input
    digests.push(digest); kept.push(message);
  }
  const promptSections = input.promptSections.map(sectionMetric);
  const toolsSerialized = serializeToolDefinitions(input.tools);
  const identity = buildPromptCacheIdentity(input.systemPrompt, input.tools, input.model, withoutThinking(kept));
  const implicitBreakpoints = kept
    .map((message, index) => ({ message, index }))
    .filter(({ message }) => (message.role === "user" && !message.isMeta) || message.role === "tool_result");
  const currentBreakpoint = implicitBreakpoints.at(-1)?.index;
  const priorBreakpoint = implicitBreakpoints.at(-2)?.index;

  return {
    systemPromptHash: stableHash(input.systemPrompt),
    stableSystemPromptHash: stableHash(identity.stableSystemPrompt),
    dynamicSystemPromptHash: stableHash(identity.dynamicSystemPrompt),
    toolDefinitionsHash: stableHash(toolsSerialized),
    stablePrefixHash: identity.stablePrefixHash,
    promptCacheKey: identity.key,
    messagePrefixHash: prefixHash(digests, digests.length),
    implicitBreakpointIndex: currentBreakpoint,
    implicitBreakpointHash: currentBreakpoint === undefined ? undefined : prefixHash(digests, currentBreakpoint + 1),
    priorImplicitBreakpointHash: priorBreakpoint === undefined ? undefined : prefixHash(digests, priorBreakpoint + 1),
    promptSections,
    stablePromptTokens: sumTokens(promptSections.filter((section) => section.cacheStable)),
    dynamicPromptTokens: sumTokens(promptSections.filter((section) => !section.cacheStable)),
    toolDefinitionTokens: estimateTextTokens(toolsSerialized),
    cacheablePrefixTokens: estimateTextTokens(identity.stableSystemPrompt) + estimateTextTokens(toolsSerialized) + estimateTextTokens(identity.stableRuntimeContext),
  };
}

/** Same result; the prompt/tool texts it counts are tokenized in worker threads first. */
export async function buildPromptCacheDiagnosticsAsync(input: BuildPromptCacheDiagnosticsInput): Promise<PromptCacheDiagnostics> {
  // Only the first model-visible message can carry the stable runtime context (see buildPromptCacheIdentity).
  const identity = buildPromptCacheIdentity(input.systemPrompt, input.tools, input.model, withoutThinking(input.messages).slice(0, 1));
  await primeTokenCounts([
    ...input.promptSections.map((section) => section.content),
    serializeToolDefinitions(input.tools),
    identity.stableSystemPrompt,
    identity.stableRuntimeContext,
  ]);
  return buildPromptCacheDiagnostics(input);
}

const digestMemo = new WeakMap<Message, { blocks: readonly MessageBlock[]; metadata: unknown; role: string; isMeta: unknown; digest: string | undefined }>();

function messageDigest(message: Message): string | undefined {
  const memo = digestMemo.get(message);
  if (memo && memo.blocks === message.blocks && memo.metadata === message.metadata && memo.role === message.role && memo.isMeta === message.isMeta) return memo.digest;
  const blocks = message.blocks.filter((block) => block.type !== "thinking");
  const digest = blocks.length ? createHash("sha256").update(serializeMessageForHash(message, blocks)).digest("hex") : undefined;
  digestMemo.set(message, { blocks: message.blocks, metadata: message.metadata, role: message.role, isMeta: message.isMeta, digest });
  return digest;
}

function prefixHash(digests: readonly string[], end: number): string {
  return stableHash(digests.slice(0, end).join("\n"));
}

function withoutThinking(messages: readonly Message[]): Message[] {
  return messages.flatMap((message) => {
    const blocks = message.blocks.filter((block) => block.type !== "thinking");
    if (blocks.length === message.blocks.length) return [message];
    return blocks.length ? [{ ...message, blocks }] : [];
  });
}

function sectionMetric(section: PromptSection): PromptCacheSectionMetric {
  return {
    name: section.name,
    cacheStable: section.cacheStable !== false,
    estimatedTokens: estimateTextTokens(section.content),
    chars: section.content.length,
    hash: stableHash(section.content),
  };
}

function sumTokens(sections: readonly PromptCacheSectionMetric[]): number {
  return sections.reduce((total, section) => total + section.estimatedTokens, 0);
}

function serializeToolDefinitions(tools: readonly ToolDefinition[]): string {
  return JSON.stringify(tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
    strict: tool.strict ?? false,
  })));
}

function serializeMessageForHash(message: Message, blocks: readonly MessageBlock[]): string {
  return JSON.stringify({
    role: message.role,
    isMeta: message.isMeta === true,
    metadata: stableMetadataForHash(message.metadata),
    blocks: blocks.map(serializeBlockForHash),
  });
}

function serializeBlockForHash(block: MessageBlock): unknown {
  if (block.type === "text") return { type: "text", text: block.text };
  if (block.type === "thinking") return { type: "thinking", text: block.text, signature: block.signature };
  if (block.type === "tool_use") return { type: "tool_use", id: block.id, name: block.name, input: block.input };
  if (block.type === "tool_result") return { type: "tool_result", toolUseId: block.toolUseId, name: block.name, ok: block.ok, output: block.output };
  return {
    type: "image",
    mimeType: block.mimeType,
    label: block.label,
    storage: block.storage,
    dataHash: block.data ? stableHash(block.data) : undefined,
  };
}

function stableMetadataForHash(metadata: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!metadata) return undefined;
  const ignored = new Set(["createdAt", "requestId"]);
  return Object.fromEntries(Object.entries(metadata).filter(([key]) => !ignored.has(key)).sort(([left], [right]) => left.localeCompare(right)));
}

function stableHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}
