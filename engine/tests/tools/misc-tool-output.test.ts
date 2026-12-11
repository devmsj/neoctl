import test from "node:test";
import assert from "node:assert/strict";
import { planTool } from "../../src/tools/builtins/plan-tool.js";
import { compactImageGenerationOutput } from "../../src/tools/builtins/image-generation-tool.js";
import { cleanSearchSnippet, cleanSearchUrl } from "../../src/tools/builtins/search-result-text.js";
import { createSearchTool } from "../../src/tools/builtins/search-tool.js";
import { formatImageRegistryForContext } from "../../src/core/image-registry.js";
import { applyImageRetention } from "../../src/core/query.js";
import { toolObservationResult } from "../../src/web/tool-observation-result.js";
import type { ToolUseContext } from "../../src/tools/tool.js";
import type { Message } from "../../src/types/messages.js";

const context = { agentId: "t", emit() {} } as unknown as ToolUseContext;

test("plan_update returns only the progress the caller does not already have", async () => {
  const result = await planTool.call!({ items: [{ description: "a", status: "completed" }, { description: "b", status: "pending", subitems: [{ description: "c", status: "completed" }] }] }, context, {});
  assert.deepEqual(result.output, { progress: "2/3" });
  assert.ok(JSON.stringify(planTool.inputSchema).length < 1400, "nested item schema stays small");
});

test("image_create tells the model each image's id, actual size/format and path; mismatches as requested vs actual", () => {
  const full = {
    startedAt: 1, startedAtIso: "x", finishedAt: 2, finishedAtIso: "y", duration: 52435, elapsed: 52435, durationMs: 52435, elapsedMs: 52435,
    provider: "openai", mode: "generate", model: "gpt-image-2.5-sunburst", prompt: "long prompt", semanticName: "cat", size: "1536x1024", quality: "high",
    outputFormat: "png", background: "auto", returnedImages: 1, requested: { prompt: "long prompt" }, actual: { model: null }, raw: { data: [] },
    images: [{ index: 0, imageId: "image_abc", imageAlias: "img_7", base64: "AAA", dataUrl: "data:", label: "cat", path: "C:/x/cat.png", storagePath: "C:/x/cat.png.base64.txt", mimeType: "image/png", width: 1254, height: 1254, hasAlphaChannel: false, hasTransparentPixels: false }],
    warnings: [
      { code: "MODEL_UNVERIFIED", field: "model", message: "The response does not identify its model." },
      { code: "SIZE_MISMATCH", field: "images[0].size", requested: "1536x1024", actual: "1254x1254", message: "Decoded dimensions differ" },
    ],
  };
  assert.deepEqual(compactImageGenerationOutput(full), {
    images: [{ id: "img_7", label: "cat", size: "1254x1254", format: "png", path: "C:/x/cat.png" }],
    duration_ms: 52435, warnings: ["size: requested 1536x1024, got 1254x1254"],
  }, "the image model is not part of what the caller sees");
  assert.deepEqual(compactImageGenerationOutput({ provider: "openai", mode: "edit", model: "m", prompt: "p", requested: {}, duration: 5, warnings: [], error: "Image generation rejected the request.", detail: "OpenAI image edit HTTP 400: bad" }), { error: "Image generation rejected the request.", duration_ms: 5 });
});

test("search snippets drop numbering, repeated title/URL lines, labels and citation links; URLs drop tracking", () => {
  const raw = "1. **Memory overview — LangChain**  \n   URL: https://langchain-ai.github.io/x/  \n   **Snippet:** Explains short-term vs long-term memory. ([langchain-ai.github.io](https://langchain-ai.github.io/x/?utm_source=openai))";
  assert.equal(cleanSearchSnippet(raw, "Memory overview — LangChain"), "Explains short-term vs long-term memory.");
  // "<title> — #123 summary": the lead repeats the title and the issue number repeats the URL.
  assert.equal(cleanSearchSnippet("Memory leak in compaction — #4512 Fixed by streaming the summary.", "Memory leak in compaction · Issue #4512 · org/repo", "https://github.com/org/repo/issues/4512"), "Fixed by streaming the summary.");
  // A reworded title is still a header when followed by the source's own number.
  assert.equal(cleanSearchSnippet("Tool references are not restored downstream — #5044 Reports generated aliases.", "Claude cloaking: tool_reference names are lost", "https://github.com/o/r/issues/5044"), "Reports generated aliases.");
  assert.equal(cleanSearchSnippet("Version 2 — #12 items changed.", "Release notes", "https://a.dev/notes"), "Version 2 — #12 items changed.");
  // A dash that does not follow a title echo is kept.
  assert.equal(cleanSearchSnippet("Fast — but costly at scale.", "Benchmark results"), "Fast — but costly at scale.");
  assert.equal(cleanSearchUrl("https://a.dev/p?utm_source=openai"), "https://a.dev/p");
  assert.equal(cleanSearchUrl("https://a.dev/p?id=3&utm_source=openai"), "https://a.dev/p?id=3");
});

test("web_search returns results (title, url, one snippet) or a summary, without echoing the request", async () => {
  const provider = (results: unknown[]) => ({ name: "openai", async search() { return { provider: "openai", query: "q", results } as never; } });
  const tool = createSearchTool({ provider: provider([{ title: "T", url: "https://a.dev/x?utm_source=openai", highlights: ["T\nSays this. ([a.dev](https://a.dev/x))"], text: "T\nSays this." }]) });
  const result = await tool.call!({ query: "q", numResults: 5 }, context, {});
  assert.deepEqual(result.output, { results: [{ title: "T", url: "https://a.dev/x", snippet: "Says this." }] });
  const summary = await createSearchTool({ provider: provider([{ title: "", url: "", text: "Plain answer.", summary: true }]) }).call!({ query: "q", numResults: 5 }, context, {});
  assert.deepEqual(summary.output, { summary: "Plain answer." });
  // Older records render the same: highlights/text prose cleaned, fake summary URL becomes a summary.
  assert.deepEqual(toolObservationResult("web_search", { query: "q", provider: "openai", returnedResults: 1, results: [{ title: "OpenAI web search summary", url: "https://openai.com/search", text: "Prose" }] }), { summary: "Prose" });
});

test("images are named once, by their img_N id, in the registry and when their pixels expire", () => {
  const registry = { images: [{ id: "img_3", imageId: "image_aaaa-bbbb", label: "shot.png", mimeType: "image/png", origin: "tool" as const, storagePath: "C:/s/shot.png.b64", sourceMessageId: "m", sourceRole: "user", turnIndex: 0 }] };
  const listing = formatImageRegistryForContext(registry);
  assert.match(listing, /- img_3: "shot\.png" \(tool\)/);
  assert.doesNotMatch(listing, /neo:\/\/|image\/png|image_aaaa/);
  const message: Message = { id: "m", role: "user", createdAt: "", isMeta: true, metadata: { loadedImages: true, imageRetention: "next_turn" }, blocks: [{ type: "image", imageId: "image_aaaa-bbbb", imageAlias: "img_3", mimeType: "image/png", data: "", label: "shot.png" }] };
  const later = [message, { id: "a1", role: "assistant", createdAt: "", blocks: [] }, { id: "a2", role: "assistant", createdAt: "", blocks: [] }] as Message[];
  const [expired] = applyImageRetention(later);
  const text = expired!.blocks[0]!.type === "text" ? expired!.blocks[0]!.text : "";
  assert.equal(text, '[img_3 "shot.png": pixels no longer visible (next_turn); image_inspect it to look again]');
});
