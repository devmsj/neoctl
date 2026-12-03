import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { countTokensInWorkers, prewarmTokenWorkers, stopTokenWorkers, tokenWorkerCount } from "../../src/core/token-count-pool.js";
import {
  buildContextMetrics, buildContextMetricsAsync, buildContextMetricsConcurrent, computeStaticTokens, computeStaticTokensAsync,
  estimatePartsTokens, estimatePartsTokensAsync, estimateTextTokens, estimateTextTokensAsync,
} from "../../src/core/context-metrics.js";
import { buildPromptCacheDiagnostics, buildPromptCacheDiagnosticsAsync } from "../../src/core/prompt-cache-telemetry.js";
import { AnthropicAdapter } from "../../src/model/anthropic-adapter.js";
import { createTextMessage, type Message } from "../../src/types/messages.js";

test.after(() => stopTokenWorkers());

const encode = createRequire(import.meta.url)("gpt-tokenizer").encode as (text: string) => number[];
// Non-repeating text (no periodic chunks a cache could short-circuit), distinct per call.
const WORDS = ["render", "row", "index", "line", "text", "渲染", "第", "项", "中文", "mixed", "const", "=>", "{", "}", "return", "await", "😀", "\n"];
let seed = 1;
const sample = (chars: number) => {
  let out = "";
  while (out.length < chars) { seed = (seed * 1103515245 + 12345) % 2147483648; out += WORDS[seed % WORDS.length] + (seed % 7 === 0 ? "" : " ") + (seed % 13 === 0 ? String(seed % 1000) : ""); }
  return out.slice(0, chars);
};

test("worker counts are the exact BPE counts of the main-thread tokenizer", async () => {
  const texts = [sample(10), sample(5000), sample(9000), "", "😀 emoji and \u0000 control"];
  assert.deepEqual(await countTokensInWorkers(texts), texts.map((text) => encode(text).length));
  assert.ok(tokenWorkerCount() >= 1);
});

test("async and sync APIs return identical numbers", async () => {
  const text = sample(70_000), parts = [sample(3000), sample(20_000), ""], prompt = sample(12_000);
  assert.equal(await estimateTextTokensAsync(text), estimateTextTokens(text));
  assert.equal(await estimatePartsTokensAsync(parts), estimatePartsTokens(parts));
  const tools = [{ name: "t", description: sample(4000), inputSchema: { type: "object" } }] as never;
  assert.equal(await computeStaticTokensAsync(prompt, tools), computeStaticTokens(prompt, tools));
});

test("context metrics: async equals sync, including stored and inline images", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "neo-token-pool-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const stored = path.join(dir, "img.base64.txt"); await writeFile(stored, "A".repeat(600_000));
  const messages: Message[] = [
    createTextMessage("user", sample(30_000)),
    { ...createTextMessage("assistant", ""), blocks: [{ type: "thinking", text: "ignored" }, { type: "tool_use", id: "c1", name: "file_read", input: { path: sample(200) } }] },
    { ...createTextMessage("tool_result", ""), blocks: [{ type: "tool_result", toolUseId: "c1", name: "file_read", ok: true, output: { content: sample(50_000) } }] },
    { ...createTextMessage("user", ""), blocks: [{ type: "image", mimeType: "image/png", data: "", storage: { path: stored, format: "base64" } }, { type: "image", mimeType: "image/png", data: "QUJD" }] },
  ];
  const tools = [{ name: "file_read", description: sample(2000), inputSchema: { type: "object" } }] as never;
  for (const input of [
    { model: "gpt-5", messages, systemPrompt: sample(8000), tools },
    { model: "gpt-5", messages, systemPrompt: sample(8000), tools, cachedToolsAndPromptTokens: 1234 },
  ]) {
    const asyncMetrics = await buildContextMetricsAsync(input);
    assert.deepEqual(asyncMetrics, buildContextMetrics(input));
    assert.ok(asyncMetrics.estimatedInputTokens > 20_000);
  }
  // Static count and diagnostics still pending while the messages are counted: same numbers.
  const base = { model: "gpt-5", messages, systemPrompt: sample(8000), tools };
  const diagnostics = buildPromptCacheDiagnostics({ ...base, promptSections: [] });
  const concurrent = await buildContextMetricsConcurrent(base, {
    cachedToolsAndPromptTokens: computeStaticTokensAsync(base.systemPrompt, tools),
    cacheDiagnostics: Promise.resolve(diagnostics),
  });
  assert.deepEqual(concurrent, buildContextMetrics({ ...base, cachedToolsAndPromptTokens: computeStaticTokens(base.systemPrompt, tools), cacheDiagnostics: diagnostics }));
});

test("sentinel text such as <|endoftext|> is counted, not rejected, on every path", async () => {
  const sentinels = "<|endoftext|> <|fim_prefix|><|fim_middle|><|fim_suffix|> <|endofprompt|>";
  const allowAll = (text: string) => (encode as (text: string, options: { disallowedSpecial: Set<string> }) => number[])(text, { disallowedSpecial: new Set() }).length;
  // The tokenizer's default rejects these: this is the input that used to fail state/history loads.
  assert.throws(() => encode(sentinels));
  const short = `upstream error: ${sentinels}`, long = `${sample(20_000)} ${sentinels} ${sample(20_000)}`;
  assert.deepEqual(await countTokensInWorkers([short, sentinels]), [allowAll(short), allowAll(sentinels)]);
  assert.equal(estimateTextTokens(short), allowAll(short));
  assert.equal(await estimateTextTokensAsync(long), estimateTextTokens(long));
  const messages: Message[] = [
    createTextMessage("user", "open the session"),
    { ...createTextMessage("assistant", ""), blocks: [{ type: "tool_use", id: "s1", name: "terminal_run", input: { cmd: "curl" } }] },
    { ...createTextMessage("tool_result", ""), blocks: [{ type: "tool_result", toolUseId: "s1", name: "terminal_run", ok: false, output: { stderr: `${sample(9000)} ${sentinels}` } }] },
  ];
  const input = { model: "gpt-5", messages, systemPrompt: `system ${sentinels}`, tools: [] as never };
  const asyncMetrics = await buildContextMetricsAsync(input);
  assert.deepEqual(asyncMetrics, buildContextMetrics(input));
  assert.ok(asyncMetrics.estimatedInputTokens > 0);
});

test("a large async count leaves the event loop responsive", async () => {
  const text = sample(3_000_000);
  let last = performance.now(), maxGap = 0;
  const ticker = setInterval(() => { const now = performance.now(); maxGap = Math.max(maxGap, now - last); last = now; }, 5);
  try {
    const count = await estimateTextTokensAsync(text);
    assert.ok(count > 100_000);
  } finally { clearInterval(ticker); }
  // Synchronous BPE of 3 MB takes ~300 ms; off-thread, only chunk hashing and message passing remain.
  assert.ok(maxGap < 120, `event loop blocked for ${maxGap.toFixed(0)} ms`);
});

test("concurrent counts of the same text share work and agree", async () => {
  const text = sample(40_000);
  const [a, b] = await Promise.all([estimateTextTokensAsync(text), estimateTextTokensAsync(text)]);
  assert.equal(a, b);
  assert.equal(a, estimateTextTokens(text));
});

test("without workers (NEO_TOKEN_WORKERS=0) results are unchanged", async () => {
  const previous = process.env.NEO_TOKEN_WORKERS;
  process.env.NEO_TOKEN_WORKERS = "0";
  try {
    assert.equal(await countTokensInWorkers(["x"]), undefined);
    const text = sample(20_000);
    assert.equal(await estimateTextTokensAsync(text), encodeChunks(text));
  } finally {
    if (previous === undefined) delete process.env.NEO_TOKEN_WORKERS; else process.env.NEO_TOKEN_WORKERS = previous;
  }
});

test("prewarm starts exactly one resident worker, and none when workers are disabled", async () => {
  await stopTokenWorkers();
  const previous = process.env.NEO_TOKEN_WORKERS;
  try {
    process.env.NEO_TOKEN_WORKERS = "0";
    prewarmTokenWorkers();
    assert.equal(tokenWorkerCount(), 0);
    delete process.env.NEO_TOKEN_WORKERS;
    prewarmTokenWorkers(); prewarmTokenWorkers();
    assert.equal(tokenWorkerCount(), 1);
    // The prewarmed worker serves the next count without another spawn.
    assert.deepEqual(await countTokensInWorkers(["prewarmed worker"]), [encode("prewarmed worker").length]);
    assert.equal(tokenWorkerCount(), 1);
  } finally {
    if (previous === undefined) delete process.env.NEO_TOKEN_WORKERS; else process.env.NEO_TOKEN_WORKERS = previous;
  }
});

test("a big batch is not held up by a worker that is still booting", async () => {
  await stopTokenWorkers();
  const previous = process.env.NEO_TOKEN_WORKERS;
  process.env.NEO_TOKEN_WORKERS = "2";
  try {
    prewarmTokenWorkers();
    await countTokensInWorkers(["boot"]); // the resident worker is ready once this returns
    const texts = Array.from({ length: 12 }, () => sample(9000));
    const started = performance.now();
    const counts = await countTokensInWorkers(texts);
    const elapsed = performance.now() - started;
    assert.deepEqual(counts, texts.map((text) => encode(text).length));
    // The second worker was started for later batches, but this one did not wait for it to load.
    assert.equal(tokenWorkerCount(), 2);
    assert.ok(elapsed < 1500, `took ${elapsed.toFixed(0)} ms`);
  } finally {
    if (previous === undefined) delete process.env.NEO_TOKEN_WORKERS; else process.env.NEO_TOKEN_WORKERS = previous;
  }
});

function encodeChunks(text: string): number {
  let total = 0;
  for (let i = 0; i < text.length; i += 8192) total += encode(text.slice(i, i + 8192)).length;
  return total;
}

test("a process awaiting a count gets it, and idle workers never keep the process alive", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "neo-token-exit-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const script = path.join(dir, "probe.mts");
  const moduleUrl = new URL("../../src/core/context-metrics.ts", import.meta.url).href;
  // Top-level await with no other handles: an unref'd busy worker would let the process exit early.
  await writeFile(script, `import { estimateTextTokensAsync } from ${JSON.stringify(moduleUrl)};\nconsole.log("count", await estimateTextTokensAsync("hello world ".repeat(3000)));\n`);
  const started = Date.now();
  const result = await new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", script], { cwd: path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")) });
    let out = ""; child.stdout.on("data", (d) => out += d); child.stderr.on("data", (d) => out += d);
    const timer = setTimeout(() => child.kill(), 20_000);
    child.on("exit", (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /count \d+/);
  assert.ok(Date.now() - started < 15_000, "process lingered after the count");
});

test("Anthropic local estimate: async equals sync", async () => {
  const adapter = new AnthropicAdapter({ model: "claude-haiku-5-5" });
  const request = { model: "claude-haiku-5-5", systemPrompt: sample(5000), messages: [createTextMessage("user", sample(30_000)), createTextMessage("assistant", sample(9000)), createTextMessage("user", sample(400))], tools: [], stream: true, reasoning: null } as never;
  const sync = adapter.estimateInputTokens(request);
  assert.ok(sync! > 1000);
  assert.equal(await adapter.estimateInputTokensAsync(request), sync);
});

test("prompt-cache diagnostics: async equals sync; prefix hashes follow message content", async () => {
  const user = createTextMessage("user", "first"), reply = { ...createTextMessage("assistant", "answer"), blocks: [{ type: "thinking", text: "t" }, { type: "text", text: "answer" }] } as Message;
  const thinkingOnly = { ...createTextMessage("assistant", ""), blocks: [{ type: "thinking", text: "only" }] } as Message;
  const next = createTextMessage("user", "second");
  const systemPrompt = sample(3000), section = sample(2000);
  const input = (messages: Message[]) => ({ model: "m", systemPrompt, promptSections: [{ name: "a", content: section }], tools: [], messages });
  const base = buildPromptCacheDiagnostics(input([user, reply, next]));
  assert.deepEqual(await buildPromptCacheDiagnosticsAsync(input([user, reply, next])), base);
  // Thinking is never model input: thinking-only messages and thinking blocks do not change any hash.
  const withThinking = buildPromptCacheDiagnostics(input([user, { ...reply, blocks: reply.blocks.filter((b) => b.type !== "thinking") }, thinkingOnly, next]));
  assert.equal(withThinking.messagePrefixHash, base.messagePrefixHash);
  // The previous breakpoint (first user turn) is a prefix of the next request.
  const longer = buildPromptCacheDiagnostics(input([user, reply, next, createTextMessage("assistant", "more"), createTextMessage("user", "third")]));
  assert.equal(longer.priorImplicitBreakpointHash, base.implicitBreakpointHash);
  // Replacing an earlier message's blocks invalidates its memoized digest.
  const edited = buildPromptCacheDiagnostics(input([{ ...user, blocks: [{ type: "text", text: "changed" }] }, reply, next]));
  assert.notEqual(edited.messagePrefixHash, base.messagePrefixHash);
});
