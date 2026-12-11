import test from "node:test";
import assert from "node:assert/strict";
import { createClaudeSearchProvider, defaultSearchOutputTokens, SearchProviderError, type SearchProvider } from "../../src/tools/builtins/search-providers.js";
import { loadModelCatalog } from "../../src/model/context-window.js";
import { createSearchTool } from "../../src/tools/builtins/search-tool.js";
import { defaultComposition, publicComposition, withStoredExaKey } from "../../src/model/settings-store.js";

const context = { agentId: "t", abortSignal: undefined } as never;
const failing = (kind: SearchProviderError["kind"], times: number): SearchProvider & { calls: number } => {
  const p = {
    name: "backend-x", calls: 0,
    async search(input: { query: string }) {
      p.calls++;
      if (p.calls <= times) throw new SearchProviderError("backend-x HTTP 503: upstream secret detail", "backend-x", undefined, kind);
      return { provider: "backend-x", query: input.query, results: [{ title: "T", url: "https://a.dev/x", text: "Says this." }] };
    },
  };
  return p;
};

test("a failure goes straight to the model as its category; the backend's own error is for the user only", async () => {
  const provider = failing("transient", 9);
  const tool = createSearchTool({ provider });
  const result = await tool.call!({ query: "q", numResults: 5 }, context, {});
  assert.equal(result.ok, false);
  assert.equal(provider.calls, 1, "no framework retry: the model decides what to do");
  const forModel = JSON.stringify(tool.mapResult!(result, { input: { query: "q" } } as never));
  assert.match(forModel, /temporarily unavailable/);
  assert.doesNotMatch(forModel, /backend-x|503|secret/);
  assert.match(String((result.output as { detail?: string }).detail), /backend-x HTTP 503/);
  const rejected = await createSearchTool({ provider: { name: "b", search: async () => { throw new SearchProviderError("x", "b", undefined, "rejected", "query too long"); } } }).call!({ query: "q", numResults: 5 }, context, {});
  assert.equal((rejected.output as { error: string }).error, "Web search rejected the request: query too long.");
});

test("Claude search: official request shape, cited results first, errors classified", async () => {
  const realFetch = globalThis.fetch;
  let sent: Record<string, any> = {}, headers: Record<string, string> = {}, reply: unknown = {}, status = 200;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent = { url, ...JSON.parse(String(init.body)) }; headers = init.headers as Record<string, string>;
    return new Response(JSON.stringify(reply), { status });
  }) as typeof fetch;
  try {
    const provider = createClaudeSearchProvider({ apiKey: "k", baseUrl: "https://gw.example/", model: "claude-haiku-5-5" });
    reply = { content: [
      { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "q" } },
      { type: "web_search_tool_result", tool_use_id: "s1", content: [
        { type: "web_search_result", url: "https://b.dev/2", title: "B", page_age: "May 1, 2026", encrypted_content: "x" },
        { type: "web_search_result", url: "https://a.dev/1", title: "A", encrypted_content: "x" },
        { type: "web_search_result", url: "https://skip.dev/3", title: "S", encrypted_content: "x" }] },
      { type: "text", text: "A says this.", citations: [{ type: "web_search_result_location", url: "https://a.dev/1", title: "A", cited_text: "quoted A", encrypted_index: "i" }] },
    ] };
    const r = await provider.search({ query: "q", numResults: 5, includeDomains: ["https://a.dev/"], excludeDomains: ["skip.dev"] });
    assert.equal(sent.url, "https://gw.example/v1/messages");
    assert.equal(headers["x-api-key"], "k"); assert.equal(headers["anthropic-version"], "2023-06-01");
    assert.deepEqual(sent.tools, [{ type: "web_search_20250305", name: "web_search", max_uses: 1, allowed_domains: ["a.dev"] }], "allowed or blocked, never both; bare domains");
    assert.deepEqual(sent.thinking, { type: "disabled" }, "thinking is off where the model allows it");
    assert.equal(sent.max_tokens, 16384, "unconfigured budget: large, within the model's limit");
    assert.deepEqual(r.results.map(x => x.url), ["https://a.dev/1"], "results outside the allowed domains are dropped");
    assert.deepEqual(r.results[0]!.highlights, ["quoted A"]);
    const all = await provider.search({ query: "q", numResults: 5, excludeDomains: ["skip.dev"] });
    assert.deepEqual(all.results.map(x => x.url), ["https://a.dev/1", "https://b.dev/2"], "cited first; excluded domain filtered");
    assert.equal(all.results[1]!.published, "May 1, 2026");
    assert.deepEqual((sent.tools as Array<Record<string, unknown>>)[0]!.blocked_domains, ["skip.dev"]);

    reply = { content: [{ type: "web_search_tool_result", tool_use_id: "s1", content: { type: "web_search_tool_result_error", error_code: "too_many_requests" } }] };
    await assert.rejects(provider.search({ query: "q", numResults: 5 }), (e: SearchProviderError) => e.kind === "transient");
    reply = { content: [{ type: "web_search_tool_result", tool_use_id: "s1", content: { type: "web_search_tool_result_error", error_code: "query_too_long" } }] };
    await assert.rejects(provider.search({ query: "q", numResults: 5 }), (e: SearchProviderError) => e.kind === "rejected" && e.reason === "query too long");
    status = 529; reply = { type: "error", error: { type: "overloaded_error", message: "Overloaded" } };
    await assert.rejects(provider.search({ query: "q", numResults: 5 }), (e: SearchProviderError) => e.kind === "transient");
    status = 401;
    await assert.rejects(provider.search({ query: "q", numResults: 5 }), (e: SearchProviderError) => e.kind === "config");

    status = 200; reply = { content: [] };
    await createClaudeSearchProvider({ apiKey: "k", model: "claude-opus-5-5" }).search({ query: "q", numResults: 5 });
    assert.deepEqual([sent.thinking, sent.output_config], [{ type: "adaptive" }, { effort: "low" }], "models that always think: lowest effort");
  } finally { globalThis.fetch = realFetch; }
});

test("domain filters hold at the tool, whichever service answered", async () => {
  const provider: SearchProvider = { name: "x", search: async (input) => ({ provider: "x", query: input.query, results: [
    { title: "a", url: "https://nodejs.org/en/about", text: "a" }, { title: "b", url: "https://docs.nodejs.org/x", text: "b" },
    { title: "c", url: "https://github.com/nodejs/Release", text: "c" }, { title: "d", url: "https://example.com/blog/post", text: "d" }] }) };
  const tool = createSearchTool({ provider });
  const urls = async (input: object) => ((await tool.call!({ query: "q", numResults: 5, ...input } as never, context, {})).output as { results: Array<{ url: string }> }).results.map(r => r.url);
  assert.deepEqual(await urls({ includeDomains: ["https://nodejs.org/"] }), ["https://nodejs.org/en/about", "https://docs.nodejs.org/x"], "subdomains included, scheme ignored");
  assert.deepEqual(await urls({ excludeDomains: ["nodejs.org", "example.com/blog"] }), ["https://github.com/nodejs/Release"], "path entries match by prefix");
  assert.equal((await urls({})).length, 4);
});

test("the default search budget never exceeds the model's own output limit", () => {
  assert.equal(defaultSearchOutputTokens("claude-haiku-5-5"), 16384);
  assert.equal(defaultSearchOutputTokens("unknown-model-x"), 16384);
  const small = loadModelCatalog().models.find(m => m.maxOutputTokens && m.maxOutputTokens < 16384);
  if (small) assert.equal(defaultSearchOutputTokens(small.id), small.maxOutputTokens);
});

test("the Exa key is never published; empty keeps it, null clears it", () => {
  const stored = defaultComposition(); stored.search.exaKey = "secret";
  const shown = publicComposition(stored);
  assert.equal("exaKey" in shown.search, false); assert.equal(shown.search.hasExaKey, true);
  assert.equal(withStoredExaKey(shown, stored).search.exaKey, "secret", "a client sending back what it was shown keeps the key");
  assert.equal(withStoredExaKey({ ...shown, search: { ...shown.search, exaKey: "new" } }, stored).search.exaKey, "new");
  const cleared = withStoredExaKey({ ...shown, search: { ...shown.search, exaKey: null as never } }, stored);
  assert.equal("exaKey" in cleared.search, false);
  assert.equal("hasExaKey" in cleared.search, false);
});
