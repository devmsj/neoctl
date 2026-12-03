import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import { createRequire } from "node:module";
import type { ToolDefinition } from "../tools/tool.js";
import type { ContextMetrics, PromptCacheDiagnostics } from "../types/events.js";
import { withoutThinkingBlocks, type Message, type MessageBlock } from "../types/messages.js";
import { resolveContextWindowTokens } from "../model/context-window.js";
import { resolveImageBlockDataLengthSync } from "./image-storage.js";
import { countTokensInWorkers } from "./token-count-pool.js";

type EncodeOptions = { disallowedSpecial?: Set<string> };
type Encode = (text: string, options?: EncodeOptions) => number[];

let _encode: Encode | undefined;
let _encoderLoadFailed = false;

function getEncoder(): Encode | undefined {
  if (_encode || _encoderLoadFailed) return _encode;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = createRequire(import.meta.url)("gpt-tokenizer");
    _encode = mod.encode ?? mod.default?.encode;
    if (!_encode) _encoderLoadFailed = true;
  } catch {
    _encoderLoadFailed = true;
  }
  return _encode;
}

/**
 * Token counts are exact BPE per chunk (≤ CHUNK_CHARS), cached by content. Long-running paths use the async
 * API: missing chunks are counted in worker threads (token-count-pool), so the event loop shared by every
 * session never runs BPE. The sync API remains for callers outside async flows and returns identical numbers
 * (it hits the same cache, and counts on the main thread only on a miss).
 *
 * Messages are chunked one message at a time, so a change to one message (tool-result budgeting, image
 * retention, a new turn) only misses that message's chunks instead of shifting every later chunk.
 */
const TOKEN_CACHE_MAX = 32_768;
const TOKEN_CACHE_INLINE_KEY_CHARS = 256;
const CHUNK_CHARS = 8192;
/**
 * Transcripts may legitimately contain model sentinel text such as `<|endoftext|>` (for example inside
 * an upstream error that was quoted back into a tool result). Counting tokens must not reject that input:
 * an exception here fails the whole state/history request and makes the session impossible to open.
 */
const NO_DISALLOWED_SPECIAL: EncodeOptions = { disallowedSpecial: new Set() };
const _tokenCache = new Map<string, number>();
/** Chunks already being counted by a worker: concurrent callers share one count. */
const _inflight = new Map<string, Promise<number | undefined>>();

function tokenCacheKey(text: string): string {
  return text.length <= TOKEN_CACHE_INLINE_KEY_CHARS ? `s:${text}` : `h:${text.length}:${createHash("sha1").update(text).digest("base64")}`;
}

function rememberTokenCount(cacheKey: string, count: number): void {
  if (_tokenCache.size >= TOKEN_CACHE_MAX) {
    const first = _tokenCache.keys().next().value;
    if (first !== undefined) _tokenCache.delete(first);
  }
  _tokenCache.set(cacheKey, count);
}

function countChunkSync(chunk: string, cacheKey = tokenCacheKey(chunk)): number {
  const cached = _tokenCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const encode = getEncoder();
  const count = encode ? encode(chunk, NO_DISALLOWED_SPECIAL).length : heuristicTokenCount(chunk);
  rememberTokenCount(cacheKey, count);
  return count;
}

function chunksOf(text: string): string[] {
  if (!text) return [];
  if (text.length <= CHUNK_CHARS) return [text];
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += CHUNK_CHARS) chunks.push(text.slice(i, i + CHUNK_CHARS));
  return chunks;
}

/**
 * Exact counts for every chunk of the given texts, computed off the main thread when uncached.
 * Returns the per-text totals. Falls back to main-thread counting only if workers are unavailable.
 */
async function countTextsAsync(texts: readonly string[]): Promise<number[]> {
  const perText = texts.map((text) => chunksOf(text).map((chunk) => ({ chunk, key: tokenCacheKey(chunk) })));
  const missing = new Map<string, string>();
  const waiting: Promise<unknown>[] = [];
  for (const chunks of perText) for (const { chunk, key } of chunks) {
    if (_tokenCache.has(key) || missing.has(key)) continue;
    const inflight = _inflight.get(key);
    if (inflight) waiting.push(inflight);
    else missing.set(key, chunk);
  }
  if (missing.size) {
    const keys = [...missing.keys()];
    const batch = countTokensInWorkers([...missing.values()]).then((counts) => {
      if (counts) keys.forEach((key, index) => rememberTokenCount(key, counts[index]!));
      return counts;
    });
    keys.forEach((key, index) => _inflight.set(key, batch.then((counts) => counts?.[index])));
    try { await batch; } finally { for (const key of keys) _inflight.delete(key); }
  }
  if (waiting.length) await Promise.all(waiting);
  // Every chunk is cached now unless workers were unavailable; countChunkSync covers that case identically.
  return perText.map((chunks) => chunks.reduce((total, { chunk, key }) => total + countChunkSync(chunk, key), 0));
}

/** Warm the cache for later synchronous calls (e.g. a sync API that must stay sync). */
export async function primeTokenCounts(texts: readonly string[]): Promise<void> {
  await countTextsAsync(texts.filter(Boolean));
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  return chunksOf(text).reduce((total, chunk) => total + countChunkSync(chunk), 0);
}

export async function estimateTextTokensAsync(text: string): Promise<number> {
  if (!text) return 0;
  return (await countTextsAsync([text]))[0]!;
}

/** Sum of independent counts, e.g. one per message: `parts.length - 1` separators are counted as one token each. */
export function estimatePartsTokens(parts: readonly string[]): number {
  return parts.reduce((total, part) => total + estimateTextTokens(part), 0) + Math.max(0, parts.length - 1);
}

export async function estimatePartsTokensAsync(parts: readonly string[]): Promise<number> {
  const counts = await countTextsAsync(parts);
  return counts.reduce((total, count) => total + count, 0) + Math.max(0, parts.length - 1);
}

export interface BuildContextMetricsInput {
  model?: string;
  contextWindowTokensOverride?: number;
  messages: readonly Message[];
  systemPrompt: string;
  tools: readonly ToolDefinition[];
  cachedToolsAndPromptTokens?: number;
  cacheDiagnostics?: PromptCacheDiagnostics;
}

interface MetricsParts { parts: string[]; chars: number; fixedTokens: number }

function metricsParts(input: BuildContextMetricsInput): MetricsParts {
  const messageParts = withoutThinkingBlocks(input.messages).map(serializeMessageForMetrics);
  const messageChars = messageParts.reduce((total, part) => total + part.length, 0) + Math.max(0, messageParts.length - 1);
  if (input.cachedToolsAndPromptTokens !== undefined) {
    return { parts: messageParts, chars: input.systemPrompt.length + messageChars, fixedTokens: input.cachedToolsAndPromptTokens };
  }
  const tools = serializeToolsForMetrics(input.tools);
  const parts = [input.systemPrompt, ...messageParts, tools];
  return { parts, chars: parts.reduce((total, part) => total + part.length, 0) + parts.length - 1, fixedTokens: 0 };
}

export function buildContextMetrics(input: BuildContextMetricsInput): ContextMetrics {
  const { parts, chars, fixedTokens } = metricsParts(input);
  return finishContextMetrics(input, fixedTokens + estimatePartsTokens(parts), chars);
}

/** Same result as buildContextMetrics; token counting runs in worker threads and image sizes are read asynchronously. */
export async function buildContextMetricsAsync(input: BuildContextMetricsInput): Promise<ContextMetrics> {
  await primeImageDataLengths(input.messages);
  const { parts, chars, fixedTokens } = metricsParts(input);
  return finishContextMetrics(input, fixedTokens + await estimatePartsTokensAsync(parts), chars);
}

/**
 * buildContextMetricsAsync with the static (prompt + tools) count and the cache diagnostics still computing:
 * the messages are counted at the same time instead of after them. Same result as awaiting both first.
 */
export async function buildContextMetricsConcurrent(
  input: Omit<BuildContextMetricsInput, "cachedToolsAndPromptTokens" | "cacheDiagnostics">,
  pending: { cachedToolsAndPromptTokens: Promise<number>; cacheDiagnostics?: Promise<PromptCacheDiagnostics | undefined> },
): Promise<ContextMetrics> {
  const messages = (async () => {
    await primeImageDataLengths(input.messages);
    const parts = withoutThinkingBlocks(input.messages).map(serializeMessageForMetrics);
    return { parts, counts: await countTextsAsync(parts) };
  })();
  const [cachedToolsAndPromptTokens, cacheDiagnostics, counted] = await Promise.all([pending.cachedToolsAndPromptTokens, pending.cacheDiagnostics, messages]);
  const full = { ...input, cachedToolsAndPromptTokens, cacheDiagnostics };
  // Same arithmetic as metricsParts + estimatePartsTokens with a cached static count.
  const separators = Math.max(0, counted.parts.length - 1);
  const chars = input.systemPrompt.length + counted.parts.reduce((total, part) => total + part.length, 0) + separators;
  return finishContextMetrics(full, cachedToolsAndPromptTokens + counted.counts.reduce((total, count) => total + count, 0) + separators, chars);
}

/**
 * Model and window only, with the token estimate still pending: the UI shows the window and any real usage
 * immediately and the estimate once it is counted (never a misleading 0%).
 */
export function pendingContextMetrics(input: Pick<BuildContextMetricsInput, "model" | "contextWindowTokensOverride"> & { messageCount?: number }): ContextMetrics {
  const metrics = finishContextMetrics({ ...input, messages: [], systemPrompt: "", tools: [] }, 0, 0);
  return { ...metrics, messageCount: input.messageCount ?? 0, contextUsageRatio: undefined };
}

function finishContextMetrics(input: BuildContextMetricsInput, estimatedInputTokens: number, estimatedChars: number): ContextMetrics {
  const resolvedWindow = resolveContextWindowTokens(input.model);
  const contextWindowTokensOverride = normalizePositiveInteger(input.contextWindowTokensOverride);
  const contextWindowTokens = contextWindowTokensOverride ?? resolvedWindow.tokens;
  const contextWindowSource = contextWindowTokensOverride ? "session" as const : resolvedWindow.source;
  return {
    model: input.model,
    estimatedInputTokens,
    estimatedChars,
    messageCount: input.messages.length,
    toolCount: input.tools.length,
    contextWindowTokens,
    contextWindowSource,
    contextUsageRatio: contextWindowTokens ? estimatedInputTokens / contextWindowTokens : undefined,
    cacheDiagnostics: input.cacheDiagnostics,
    modelMetadata: resolvedWindow.model
      ? {
          id: resolvedWindow.model.id,
          provider: resolvedWindow.model.provider,
          maxOutputTokens: resolvedWindow.model.maxOutputTokens,
          knowledgeCutoff: resolvedWindow.model.knowledgeCutoff,
          reasoning: resolvedWindow.model.reasoning,
          imageInput: resolvedWindow.model.imageInput,
          source: resolvedWindow.model.source,
        }
      : undefined,
  };
}

function normalizePositiveInteger(value: number | undefined): number | undefined {
  return Number.isInteger(value) && Number(value) > 0 ? Number(value) : undefined;
}

function serializeToolsForMetrics(tools: readonly ToolDefinition[]): string {
  return JSON.stringify(tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.inputSchema })));
}

export function computeStaticTokens(systemPrompt: string, tools: readonly ToolDefinition[]): number {
  return estimateTextTokens(systemPrompt) + estimateTextTokens(serializeToolsForMetrics(tools));
}

export async function computeStaticTokensAsync(systemPrompt: string, tools: readonly ToolDefinition[]): Promise<number> {
  const [prompt, toolTokens] = await countTextsAsync([systemPrompt, serializeToolsForMetrics(tools)]);
  return prompt! + toolTokens!;
}

function heuristicTokenCount(text: string): number {
  if (!text) return 0;
  let tokens = 0;
  let asciiRun = 0;

  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x4e00 && code <= 0x9fff) {
      tokens += Math.ceil(asciiRun / 4);
      asciiRun = 0;
      tokens += 2;
      continue;
    }
    if (code >= 0x3000 && code <= 0x303f || code >= 0xff00 && code <= 0xffef ||
        code >= 0xac00 && code <= 0xd7af || code >= 0x3400 && code <= 0x4dbf) {
      tokens += Math.ceil(asciiRun / 4);
      asciiRun = 0;
      tokens += 2;
      continue;
    }
    if (/\s/.test(char)) {
      tokens += Math.ceil(asciiRun / 4);
      asciiRun = 0;
      continue;
    }
    asciiRun += 1;
  }

  tokens += Math.ceil(asciiRun / 4);
  return Math.max(1, tokens);
}

export function serializeMessageForMetrics(message: Message): string {
  return `${message.role}: ${message.blocks.map(serializeBlockForMetrics).join("\n")}`;
}

/**
 * Most vision APIs charge ~85 tokens per tile (typically 512x512).
 * A typical base64 image of ~200KB decodes to roughly 150K pixels ≈ ~1 tile ≈ 85 tokens.
 * Larger images get more tiles. We estimate based on base64 length as a proxy for pixel count.
 */
function estimateImageTokens(base64Length: number): number {
  const estimatedBytes = Math.floor(base64Length * 0.75);
  const tiles = Math.max(1, Math.ceil(estimatedBytes / 200_000));
  return tiles * 85;
}

/**
 * Stored image payloads are content-addressed and immutable, so their size is read once per process.
 * The async path stats them in parallel before serializing; the sync path stats only what is still unknown.
 */
const IMAGE_LENGTH_CACHE_MAX = 8192;
const _imageLengths = new Map<string, number>();

function rememberImageLength(path: string, length: number): void {
  if (_imageLengths.size >= IMAGE_LENGTH_CACHE_MAX) _imageLengths.delete(_imageLengths.keys().next().value!);
  _imageLengths.set(path, length);
}

function imageDataLength(block: Extract<MessageBlock, { type: "image" }>): number {
  const inline = block.data.trim();
  if (inline) return inline.length;
  const path = block.storage?.path;
  if (!path) return 0;
  const cached = _imageLengths.get(path);
  if (cached !== undefined) return cached;
  const length = resolveImageBlockDataLengthSync(block);
  if (length) rememberImageLength(path, length);
  return length;
}

export async function primeImageDataLengths(messages: readonly Message[]): Promise<void> {
  const paths = new Set<string>();
  for (const message of messages) for (const block of message.blocks) {
    if (block.type === "image" && !block.data.trim() && block.storage?.path && !_imageLengths.has(block.storage.path)) paths.add(block.storage.path);
  }
  await Promise.all([...paths].map(async (path) => {
    try { const stat = await fsp.stat(path); if (stat.size) rememberImageLength(path, stat.size); } catch { /* Missing payloads count as 0, as before. */ }
  }));
}

function serializeBlockForMetrics(block: MessageBlock): string {
  if (block.type === "text") return block.text;
  if (block.type === "image") {
    const imageTokens = estimateImageTokens(imageDataLength(block));
    return `${"x".repeat(imageTokens * 4)}`;
  }
  if (block.type === "thinking") return "";
  if (block.type === "tool_use") return `tool_use ${block.name} ${JSON.stringify(block.input)}`;
  return `tool_result ${block.name} ${JSON.stringify(block.output)}`;
}
