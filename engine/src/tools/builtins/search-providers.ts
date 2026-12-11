import { assertModelNotRemoved, findModelMetadata, reasoningEffortsForModel } from "../../model/context-window.js";
import { requiresAnthropicThinking } from "../../model/reasoning-switch.js";
export type SearchProviderName = "exa" | "openai" | "gpt" | (string & {});

export interface SearchToolInput {
  query: string;
  numResults: number;
  includeDomains?: string[];
  excludeDomains?: string[];
  startPublishedDate?: string;
  endPublishedDate?: string;
}

export interface WebSearchResult {
  title: string;
  url: string;
  published?: string;
  author?: string;
  highlights?: string[];
  text?: string;
  score?: number;
  raw?: Record<string, unknown>;
  /** Provider prose without citations: a summary, not a source. */
  summary?: boolean;
}

export interface SearchProviderResult {
  provider: string;
  query: string;
  results: WebSearchResult[];
  raw?: unknown;
}

export interface SearchProvider {
  readonly name: SearchProviderName;
  search(input: SearchToolInput, signal?: AbortSignal): Promise<SearchProviderResult>;
}

export interface SearchProviderConfig {
  provider?: string;
  exa?: ExaSearchProviderConfig;
  openai?: OpenAISearchProviderConfig;
}

export interface ExaSearchProviderConfig {
  /** Optional: requests then use the key's plan and limits instead of Exa's free rate limit. */
  apiKey?: string;
  mcpUrl?: string;
  toolName?: string;
  timeoutMs?: number;
}

export interface OpenAISearchProviderConfig {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  toolType?: string;
  searchContextSize?: "low" | "medium" | "high";
  maxOutputTokens?: number;
}

export interface ClaudeSearchProviderConfig {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  maxOutputTokens?: number;
}

/** The server tool version with the widest gateway support (CPA translates it for non-Anthropic upstreams). */
export const CLAUDE_WEB_SEARCH_TOOL_TYPE = "web_search_20250305";
export const DEFAULT_SEARCH_PROVIDER = "openai";
export const DEFAULT_EXA_MCP_URL = "https://mcp.exa.ai/mcp";
export const DEFAULT_EXA_MCP_TOOL_NAME = "web_search_exa";
export const DEFAULT_OPENAI_SEARCH_MODEL = "gpt-4.1-mini";
export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com";
export const DEFAULT_OPENAI_WEB_SEARCH_TOOL_TYPE = "web_search";
export const DEFAULT_SEARCH_TIMEOUT_MS = 120_000;
/**
 * Output budget of a model-backed search when none is configured. It is a cap, not a cost: large enough never to
 * cut a cited answer short, within the model's own output limit and below the size Anthropic advises against for
 * non-streaming requests (about 21k tokens).
 */
export const DEFAULT_SEARCH_MAX_OUTPUT_TOKENS = 16_384;
export function defaultSearchOutputTokens(model: string): number {
  const limit = findModelMetadata(model)?.maxOutputTokens;
  return limit && limit > 0 ? Math.min(limit, DEFAULT_SEARCH_MAX_OUTPUT_TOKENS) : DEFAULT_SEARCH_MAX_OUTPUT_TOKENS;
}

/**
 * transient: rate limit, server or network failure; timeout; config: key, model, balance or access rejected;
 * rejected: the request itself was refused (reason says why, without naming the service); cancelled: aborted by the caller.
 */
export type SearchFailure = "transient" | "timeout" | "config" | "rejected" | "cancelled";

export class SearchProviderError extends Error {
  constructor(
    message: string,
    readonly provider: string,
    readonly cause?: unknown,
    readonly kind?: SearchFailure,
    readonly reason?: string,
  ) {
    super(message);
    this.name = "SearchProviderError";
  }
}

// 408/429/5xx: temporary; 401/402/403: the key, balance or access.
const httpFailure = (status: number): SearchFailure => status === 408 || status === 429 || status >= 500 ? "transient" : status >= 401 && status <= 403 ? "config" : "rejected";

/** A failure outside an HTTP status: cancelled by the caller, the request timeout, or the network. */
function transportError(error: unknown, provider: string, signal?: AbortSignal): SearchProviderError {
  if (error instanceof SearchProviderError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const kind: SearchFailure = signal?.aborted ? "cancelled" : /timed out/iu.test(message) ? "timeout" : "transient";
  return new SearchProviderError(message, provider, error, kind);
}

function resolveSearchProviderName(config: SearchProviderConfig, env: NodeJS.ProcessEnv): string {
  const explicit = config.provider ?? env.SEARCH_PROVIDER ?? env.WEB_SEARCH_PROVIDER;
  if (explicit?.trim()) return explicit.trim().toLowerCase();

  return DEFAULT_SEARCH_PROVIDER;
}

export function createSearchProvider(config: SearchProviderConfig = {}, env: NodeJS.ProcessEnv = process.env): SearchProvider {
  const provider = resolveSearchProviderName(config, env);
  switch (provider) {
    case "exa":
      return createExaSearchProvider({
        apiKey: config.exa?.apiKey ?? env.EXA_API_KEY,
        mcpUrl: config.exa?.mcpUrl ?? env.EXA_MCP_URL ?? env.WEB_SEARCH_EXA_MCP_URL,
        toolName: config.exa?.toolName ?? env.EXA_MCP_TOOL_NAME ?? env.WEB_SEARCH_EXA_TOOL_NAME,
        timeoutMs: config.exa?.timeoutMs ?? parseOptionalInteger(env.SEARCH_TIMEOUT_MS ?? env.WEB_SEARCH_TIMEOUT_MS),
      });
    case "openai":
    case "gpt":
      return createOpenAISearchProvider({
        apiKey: config.openai?.apiKey ?? env.OPENAI_SEARCH_API_KEY ?? env.WEB_SEARCH_OPENAI_API_KEY ?? env.OPENAI_API_KEY,
        baseUrl: config.openai?.baseUrl ?? env.OPENAI_SEARCH_BASE_URL ?? env.WEB_SEARCH_OPENAI_BASE_URL ?? env.OPENAI_BASE_URL,
        model: config.openai?.model ?? env.OPENAI_SEARCH_MODEL ?? env.WEB_SEARCH_OPENAI_MODEL ?? env.OPENAI_MODEL,
        toolType: config.openai?.toolType ?? env.OPENAI_SEARCH_TOOL_TYPE ?? env.WEB_SEARCH_OPENAI_TOOL_TYPE,
        searchContextSize: config.openai?.searchContextSize ?? parseOpenAISearchContextSize(env.OPENAI_SEARCH_CONTEXT_SIZE ?? env.WEB_SEARCH_OPENAI_CONTEXT_SIZE),
        maxOutputTokens: config.openai?.maxOutputTokens ?? parseOptionalInteger(env.OPENAI_SEARCH_MAX_OUTPUT_TOKENS ?? env.WEB_SEARCH_OPENAI_MAX_OUTPUT_TOKENS),
        timeoutMs: config.openai?.timeoutMs ?? parseOptionalInteger(env.SEARCH_TIMEOUT_MS ?? env.WEB_SEARCH_TIMEOUT_MS ?? env.OPENAI_SEARCH_TIMEOUT_MS ?? env.WEB_SEARCH_OPENAI_TIMEOUT_MS),
      });
    default:
      throw new SearchProviderError(
        `Unsupported search provider: ${provider}. Add a provider implementation and register it in createSearchProvider().`,
        provider,
      );
  }
}

export function createExaSearchProvider(config: ExaSearchProviderConfig = {}): SearchProvider {
  const mcpUrl = config.mcpUrl?.trim() || DEFAULT_EXA_MCP_URL;
  const toolName = config.toolName?.trim() || DEFAULT_EXA_MCP_TOOL_NAME;
  const timeoutMs = config.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
  const apiKey = config.apiKey?.trim();

  return {
    name: "exa",
    async search(input, signal) {
      const response = await callExaMcpTool(mcpUrl, toolName, input, timeoutMs, signal, apiKey);
      return {
        provider: "exa",
        query: input.query,
        results: extractExaResults(response),
        raw: response,
      };
    },
  };
}

export function createOpenAISearchProvider(config: OpenAISearchProviderConfig = {}): SearchProvider {
  const apiKey = config.apiKey?.trim();
  const baseUrl = stripTrailingSlash(config.baseUrl?.trim() || DEFAULT_OPENAI_BASE_URL);
  const model = config.model?.trim() || DEFAULT_OPENAI_SEARCH_MODEL;
  const toolType = config.toolType?.trim() || DEFAULT_OPENAI_WEB_SEARCH_TOOL_TYPE;
  const timeoutMs = config.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
  const searchContextSize = config.searchContextSize;
  const maxOutputTokens = config.maxOutputTokens ?? defaultSearchOutputTokens(model);

  return {
    name: "openai",
    async search(input, signal) {
      assertModelNotRemoved(model);
      if (!apiKey) throw new SearchProviderError("OpenAI search requires OPENAI_SEARCH_API_KEY or OPENAI_API_KEY", "openai", undefined, "config");
      const response = await callOpenAIWebSearch({
        apiKey,
        baseUrl,
        model,
        toolType,
        searchContextSize,
        maxOutputTokens,
        timeoutMs,
        input,
        signal,
      });
      return {
        provider: "openai",
        query: input.query,
        results: extractOpenAIResults(response).slice(0, input.numResults),
        raw: response,
      };
    },
  };
}

/** Claude's server-side web search through the Messages API: one search per call (max_uses 1). */
export function createClaudeSearchProvider(config: ClaudeSearchProviderConfig = {}): SearchProvider {
  const apiKey = config.apiKey?.trim();
  const base = stripTrailingSlash(config.baseUrl?.trim() || "https://api.anthropic.com");
  const url = base.endsWith("/v1/messages") ? base : base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
  const model = config.model?.trim();
  const timeoutMs = config.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
  const maxOutputTokens = config.maxOutputTokens ?? defaultSearchOutputTokens(model ?? "");
  return {
    name: "claude",
    async search(input, signal) {
      if (!model) throw new SearchProviderError("Claude search requires a model", "claude", undefined, "config");
      assertModelNotRemoved(model);
      if (!apiKey) throw new SearchProviderError("Claude search requires an API key", "claude", undefined, "config");
      // Anthropic accepts allowed_domains or blocked_domains (bare domains, optional path), not both: with both,
      // the allowed list is sent and excluded domains are filtered from the results.
      const include = bareDomains(input.includeDomains), exclude = bareDomains(input.excludeDomains);
      const domains = include.length ? { allowed_domains: include } : exclude.length ? { blocked_domains: exclude } : {};
      const body = {
        model, max_tokens: maxOutputTokens, ...leastClaudeThinking(model),
        tools: [{ type: CLAUDE_WEB_SEARCH_TOOL_TYPE, name: "web_search", max_uses: 1, ...domains }],
        messages: [{ role: "user", content: buildOpenAIWebSearchPrompt(input) }],
      };
      const controller = new AbortController();
      const abort = () => controller.abort(signal?.reason);
      const timeout = setTimeout(() => controller.abort(new Error(`Search request timed out after ${timeoutMs}ms`)), timeoutMs);
      signal?.addEventListener("abort", abort, { once: true });
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "neoctl/anthropic", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        const text = await response.text();
        const raw = text ? parseJsonObject(text, "claude") : {};
        if (!response.ok) throw new SearchProviderError(`Claude search HTTP ${response.status}: ${openAIErrorMessage(raw) ?? text.slice(0, 1000)}`, "claude", undefined, httpFailure(response.status));
        return { provider: "claude", query: input.query, results: extractClaudeResults(raw, input).slice(0, input.numResults), raw };
      } catch (error) {
        throw transportError(error, "claude", signal);
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", abort);
      }
    },
  };
}

/**
 * DeepSeek's Search API (POST {origin}/v1/tools/search): no model; domains and dates become query operators.
 * The connection's base URL may carry a protocol path (e.g. /anthropic); the API lives at its origin.
 */
export function createDeepSeekSearchProvider(config: { apiKey?: string; baseUrl?: string; timeoutMs?: number } = {}): SearchProvider {
  const apiKey = config.apiKey?.trim();
  const url = `${new URL(config.baseUrl?.trim() || "https://api.deepseek.com").origin}/v1/tools/search`;
  const timeoutMs = config.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
  return {
    name: "deepseek",
    async search(input, signal) {
      if (!apiKey) throw new SearchProviderError("DeepSeek search requires an API key", "deepseek", undefined, "config");
      const include = bareDomains(input.includeDomains), exclude = bareDomains(input.excludeDomains);
      const query = [
        input.query.trim(),
        include.map(d => `site:${d}`).join(" OR "),
        ...exclude.map(d => `-site:${d}`),
        input.startPublishedDate ? `after:${input.startPublishedDate}` : "",
        input.endPublishedDate ? `before:${input.endPublishedDate}` : "",
      ].filter(Boolean).join(" ");
      if ([...query].length > 128) throw new SearchProviderError(`DeepSeek query is ${[...query].length} characters`, "deepseek", undefined, "rejected", "query too long (128 characters at most, including domain and date filters)");
      const controller = new AbortController();
      const abort = () => controller.abort(signal?.reason);
      const timeout = setTimeout(() => controller.abort(new Error(`Search request timed out after ${timeoutMs}ms`)), timeoutMs);
      signal?.addEventListener("abort", abort, { once: true });
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ query, count: input.numResults }),
          signal: controller.signal,
        });
        const text = await response.text();
        const raw = text.trim() ? parseJsonObject(text, "deepseek") : {};
        if (!response.ok) throw new SearchProviderError(`DeepSeek search HTTP ${response.status}: ${openAIErrorMessage(raw) ?? text.slice(0, 1000)}`, "deepseek", undefined, httpFailure(response.status));
        // Several passages of one page come back as url#1, url#2: one result per page, its best passage.
        const results = new Map<string, WebSearchResult>();
        for (const r of (Array.isArray(raw.results) ? raw.results : []).filter(isRecord)) {
          const link = stringFrom(r.url)?.replace(/#\d+$/u, "");
          if (!link || results.has(link)) continue;
          results.set(link, { title: stringFrom(r.title) ?? link, url: link, text: stringFrom(r.summary) ?? stringFrom(r.snippet), published: stringFrom(r.date) });
        }
        return { provider: "deepseek", query, results: [...results.values()].slice(0, input.numResults), raw };
      } catch (error) {
        throw transportError(error, "deepseek", signal);
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", abort);
      }
    },
  };
}

/**
 * Cited sources first, in citation order, each with the text that cites it and the quoted passage; then the
 * remaining search results (title and URL only: their page content is encrypted). A search error is thrown.
 */
function extractClaudeResults(message: Record<string, unknown>, input: SearchToolInput): WebSearchResult[] {
  const content = (Array.isArray(message.content) ? message.content : []).filter(isRecord);
  const found: Array<Record<string, unknown>> = [];
  let failed: string | undefined, searched = false;
  for (const block of content) {
    if (block.type !== "web_search_tool_result") continue;
    if (isRecord(block.content)) failed ??= stringFrom(block.content.error_code) ?? "unknown";
    if (Array.isArray(block.content)) { searched = true; found.push(...block.content.filter(isRecord).filter(r => r.type === "web_search_result")); }
  }
  // An error after a successful search (e.g. a second search over max_uses) leaves the results usable.
  if (failed && !searched) {
    const rejected: Record<string, string> = { invalid_tool_input: "invalid query", query_too_long: "query too long", request_too_large: "domain list too long" };
    throw new SearchProviderError(`Claude search error: ${failed}`, "claude", undefined, rejected[failed] ? "rejected" : "transient", rejected[failed]);
  }
  const allowed = (link: string) => withinDomains(link, input.includeDomains, input.excludeDomains);
  const results = new Map<string, WebSearchResult>();
  for (const block of content) {
    if (block.type !== "text" || !Array.isArray(block.citations)) continue;
    const claim = stringFrom(block.text);
    for (const citation of block.citations.filter(isRecord)) {
      const link = stringFrom(citation.url);
      if (!link || !allowed(link)) continue;
      const entry = results.get(link) ?? { title: stringFrom(citation.title) ?? link, url: link, highlights: [] };
      if (claim && !entry.text?.includes(claim)) entry.text = entry.text ? `${entry.text} ${claim}` : claim;
      const quoted = stringFrom(citation.cited_text);
      if (quoted && !entry.highlights!.includes(quoted)) entry.highlights!.push(quoted);
      results.set(link, entry);
    }
  }
  for (const r of found) {
    const link = stringFrom(r.url);
    if (!link || results.has(link) || !allowed(link)) continue;
    results.set(link, { title: stringFrom(r.title) ?? link, url: link, published: stringFrom(r.page_age) });
  }
  if (results.size) return [...results.values()].map(r => r.highlights?.length ? r : { ...r, highlights: undefined });
  const text = content.filter(b => b.type === "text").map(b => stringFrom(b.text) ?? "").join("").trim();
  return text ? [{ title: "", url: "", text, summary: true }] : [];
}

/**
 * Summarizing search results needs no thinking, and thinking tokens count against max_tokens: thinking is off where
 * the model allows it, otherwise adaptive at the model's lowest effort.
 */
function leastClaudeThinking(model: string): Record<string, unknown> {
  if (!requiresAnthropicThinking(model)) return { thinking: { type: "disabled" } };
  const efforts = reasoningEffortsForModel(model) ?? [];
  return { thinking: { type: "adaptive" }, output_config: { effort: ["low", "medium", "high"].find(e => efforts.includes(e as never)) ?? "low" } };
}

/**
 * Whether a result URL satisfies the domain filters, with Anthropic's matching rules: a domain covers its
 * subdomains; an entry with a path matches by prefix. Unparseable URLs pass.
 */
export function withinDomains(link: string, include?: string[], exclude?: string[]): boolean {
  let host: string, at: string;
  try { const u = new URL(link); host = u.hostname.toLowerCase().replace(/^www\./u, ""); at = `${host}${u.pathname}`; } catch { return true; }
  const matches = (entry: string) => {
    const slash = entry.indexOf("/"), domain = (slash < 0 ? entry : entry.slice(0, slash)).toLowerCase().replace(/^www\./u, "");
    if (host !== domain && !host.endsWith(`.${domain}`)) return false;
    return slash < 0 || at.startsWith(`${host}${entry.slice(slash)}`);
  };
  const included = bareDomains(include), excluded = bareDomains(exclude);
  return (!included.length || included.some(matches)) && !excluded.some(matches);
}

/** Domain filter entries without scheme or trailing slash ("https://example.com/" -> "example.com"). */
function bareDomains(list: string[] | undefined): string[] {
  return [...new Set((list ?? []).map(d => d.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "").replace(/\/+$/u, "")).filter(Boolean))];
}

async function callExaMcpTool(
  mcpUrl: string,
  toolName: string,
  input: SearchToolInput,
  timeoutMs: number,
  signal?: AbortSignal,
  apiKey?: string,
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  const timeout = setTimeout(() => controller.abort(new Error(`Search request timed out after ${timeoutMs}ms`)), timeoutMs);
  signal?.addEventListener("abort", abort, { once: true });

  try {
    const response = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        ...(apiKey ? { "x-api-key": apiKey } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: toolName,
          arguments: buildExaArguments(input),
        },
      }),
      signal: controller.signal,
    });

    const text = await response.text();
    if (!response.ok) {
      throw new SearchProviderError(`Exa MCP HTTP ${response.status}: ${text.slice(0, 1000)}`, "exa", undefined, httpFailure(response.status));
    }

    return parseJsonRpcOrSseResponse(text);
  } catch (error) {
    throw transportError(error, "exa", signal);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

interface OpenAIWebSearchRequestOptions {
  apiKey: string;
  baseUrl: string;
  model: string;
  toolType: string;
  searchContextSize?: "low" | "medium" | "high";
  maxOutputTokens: number;
  timeoutMs: number;
  input: SearchToolInput;
  signal?: AbortSignal;
}

async function callOpenAIWebSearch(options: OpenAIWebSearchRequestOptions): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const abort = () => controller.abort(options.signal?.reason);
  const timeout = setTimeout(() => controller.abort(new Error(`Search request timed out after ${options.timeoutMs}ms`)), options.timeoutMs);
  options.signal?.addEventListener("abort", abort, { once: true });

  try {
    const response = await fetch(openAIResponsesUrl(options.baseUrl), {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify(buildOpenAIWebSearchBody(options)),
      signal: controller.signal,
    });

    const text = await response.text();
    const body = text ? parseJsonObject(text, "openai") : {};
    if (!response.ok) {
      throw new SearchProviderError(`OpenAI search HTTP ${response.status}: ${openAIErrorMessage(body) ?? text.slice(0, 1000)}`, "openai", undefined, httpFailure(response.status));
    }
    return body;
  } catch (error) {
    throw transportError(error, "openai", options.signal);
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
  }
}

function buildOpenAIWebSearchBody(options: OpenAIWebSearchRequestOptions): Record<string, unknown> {
  const tool = dropUndefined({
    type: options.toolType,
    search_context_size: options.searchContextSize,
  });
  return dropUndefined({
    model: options.model,
    input: buildOpenAIWebSearchPrompt(options.input),
    tools: [tool],
    tool_choice: "auto",
    max_output_tokens: options.maxOutputTokens,
    store: false,
  });
}

function buildOpenAIWebSearchPrompt(input: SearchToolInput): string {
  const constraints: string[] = [`Return up to ${input.numResults} highly relevant web results.`];
  if (input.includeDomains?.length) constraints.push(`Only include these domains when possible: ${input.includeDomains.join(", ")}.`);
  if (input.excludeDomains?.length) constraints.push(`Exclude these domains: ${input.excludeDomains.join(", ")}.`);
  if (input.startPublishedDate) constraints.push(`Prefer sources published on or after ${input.startPublishedDate}.`);
  if (input.endPublishedDate) constraints.push(`Prefer sources published on or before ${input.endPublishedDate}.`);
  constraints.push("Write one short paragraph per result: one or two sentences on what that source says, ending with its citation. Do not repeat titles or URLs in the text.");
  return `Search the web for: ${input.query}\n\n${constraints.join("\n")}`;
}

function extractOpenAIResults(response: Record<string, unknown>): WebSearchResult[] {
  const output = Array.isArray(response.output) ? response.output : [];
  const results = new Map<string, WebSearchResult>();

  for (const item of output) {
    if (!isRecord(item) || item.type !== "message") continue;
    const content = Array.isArray(item.content) ? item.content : [];
    for (const part of content) {
      if (!isRecord(part)) continue;
      const messageText = stringFromUntrimmed(part.text) ?? stringFromUntrimmed(part.output_text) ?? "";
      // In citation order, each source gets the text written since the previous citation in its paragraph,
      // so several sources cited in one paragraph do not all receive the same snippet.
      const annotations = (Array.isArray(part.annotations) ? part.annotations : [])
        .filter(isRecord)
        .sort((a, b) => (typeof a.start_index === "number" ? a.start_index : 0) - (typeof b.start_index === "number" ? b.start_index : 0));
      let previousEnd: number | undefined;
      for (const annotation of annotations) {
        const citation = mapOpenAICitation(annotation, messageText, previousEnd);
        if (typeof annotation.end_index === "number") previousEnd = annotation.end_index;
        if (citation && !results.has(citation.url)) results.set(citation.url, citation);
      }
    }
  }

  if (results.size > 0) return [...results.values()];

  // No citations: the provider's prose is a summary, not a source with a URL.
  const text = output.map((item) => (isRecord(item) && item.type === "message" ? extractOpenAIMessageText(item) : "")).filter(Boolean).join("\n\n").trim();
  return text ? [{ title: "", url: "", text, summary: true }] : [];
}

function extractOpenAIMessageText(message: Record<string, unknown>): string {
  const content = Array.isArray(message.content) ? message.content : [];
  return content
    .map((part) => (isRecord(part) ? stringFrom(part.text) ?? stringFrom(part.output_text) ?? "" : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
}

function mapOpenAICitation(annotation: unknown, messageText: string, previousEnd?: number): WebSearchResult | undefined {
  if (!isRecord(annotation)) return undefined;
  const url = stringFrom(annotation.url);
  if (!url) return undefined;
  const title = stringFrom(annotation.title) ?? url;
  const start = typeof annotation.start_index === "number" ? annotation.start_index : undefined;
  const end = typeof annotation.end_index === "number" ? annotation.end_index : undefined;
  // Citation offsets locate the citation marker, not the source summary: take the text before the marker
  // within its paragraph, starting after the previous citation; offsets are into this exact, untrimmed part.
  const paragraph = citationParagraphBounds(messageText, start, end);
  if (!paragraph.valid || start === undefined) return { title, url, text: messageText.trim() || undefined };
  const from = previousEnd !== undefined && previousEnd > paragraph.from && previousEnd <= start ? previousEnd : paragraph.from;
  const own = start > from ? messageText.slice(from, start).trim() : "";
  const snippet = own || messageText.slice(paragraph.from, paragraph.to).trim();
  return { title, url, text: snippet || undefined };
}

function stringFromUntrimmed(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function citationParagraphBounds(text: string, start: number | undefined, end: number | undefined): { from: number; to: number; valid: boolean } {
  if (start === undefined || end === undefined || !Number.isInteger(start) || !Number.isInteger(end)
    || start < 0 || end <= start || end > text.length) return { from: 0, to: text.length, valid: false };
  let from = 0, to = text.length;
  for (const boundary of text.matchAll(/\r?\n[ \t]*\r?\n/gu)) {
    if (boundary.index + boundary[0].length <= start) from = boundary.index + boundary[0].length;
    else if (boundary.index >= end) { to = boundary.index; break; }
  }
  return { from, to, valid: true };
}

function openAIErrorMessage(body: Record<string, unknown>): string | undefined {
  const error = isRecord(body.error) ? body.error : undefined;
  return stringFrom(error?.message);
}

function buildExaArguments(input: SearchToolInput): Record<string, unknown> {
  const args: Record<string, unknown> = {
    query: input.query,
    numResults: input.numResults,
  };
  if (input.includeDomains?.length) args.includeDomains = input.includeDomains;
  if (input.excludeDomains?.length) args.excludeDomains = input.excludeDomains;
  if (input.startPublishedDate) args.startPublishedDate = input.startPublishedDate;
  if (input.endPublishedDate) args.endPublishedDate = input.endPublishedDate;
  return args;
}

function parseJsonRpcOrSseResponse(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  if (!trimmed) throw new SearchProviderError("Exa MCP returned an empty response", "exa");

  const dataMessages = trimmed
    .split(/\r?\n/u)
    .map((rawLine) => rawLine.trim())
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .filter((data) => data && data !== "[DONE]");

  if (dataMessages.length === 0) return parseJsonRpcMessage(trimmed);
  return parseJsonRpcMessage(dataMessages[0] ?? "{}");
}

/** Exa reports some failures, its free rate limit among them, inside a 200 response; those are not empty results. */
function exaFailure(message: string): SearchProviderError {
  const transient = /rate limit|too many|429|temporar|unavailable|timed? ?out|overload/iu.test(message);
  return new SearchProviderError(`Exa MCP error: ${message.slice(0, 1000)}`, "exa", undefined, transient ? "transient" : undefined);
}

function parseJsonRpcMessage(jsonText: string): Record<string, unknown> {
  const message = JSON.parse(jsonText) as Record<string, unknown>;
  if (isRecord(message.error)) throw exaFailure(typeof message.error.message === "string" ? message.error.message : JSON.stringify(message.error));
  const result = isRecord(message.result) ? message.result : message;
  // An MCP tool error: the tool ran and failed; its text says why.
  if (result.isError === true) throw exaFailure(extractMcpText(result) || "tool error");
  return result;
}

function extractExaResults(response: Record<string, unknown>): WebSearchResult[] {
  const structured = extractStructuredExaResults(response);
  if (structured.length > 0) return structured;

  const text = extractMcpText(response);
  if (!text) return [];
  return parseExaTextResults(text);
}

function extractStructuredExaResults(response: Record<string, unknown>): WebSearchResult[] {
  const structuredContent = isRecord(response.structuredContent) ? response.structuredContent : undefined;
  const candidates = [
    response.results,
    response.documents,
    structuredContent?.results,
    structuredContent?.documents,
  ];

  for (const candidate of candidates) {
    if (!Array.isArray(candidate)) continue;
    const results = candidate.map(mapStructuredResult).filter((result): result is WebSearchResult => result !== undefined);
    if (results.length > 0) return results;
  }
  return [];
}

function mapStructuredResult(value: unknown): WebSearchResult | undefined {
  if (!isRecord(value)) return undefined;
  const url = stringFrom(value.url) ?? stringFrom(value.id);
  if (!url) return undefined;
  const title = stringFrom(value.title) ?? url;
  const highlights = arrayOfStrings(value.highlights ?? value.snippets ?? value.texts);
  return {
    title,
    url,
    published: stringFrom(value.publishedDate ?? value.published ?? value.date),
    author: stringFrom(value.author),
    highlights: highlights.length ? highlights : undefined,
    text: stringFrom(value.text ?? value.summary),
    score: typeof value.score === "number" ? value.score : undefined,
    raw: value,
  };
}

function extractMcpText(response: Record<string, unknown>): string {
  const content = response.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((item) => (isRecord(item) && item.type === "text" && typeof item.text === "string" ? item.text.trim() : ""))
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

function parseExaTextResults(text: string): WebSearchResult[] {
  return text
    .split(/\n---\n/u)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map(parseExaTextEntry)
    .filter((result): result is WebSearchResult => result !== undefined);
}

function parseExaTextEntry(entry: string): WebSearchResult | undefined {
  const lines = entry.split(/\r?\n/u);
  const title = readLabel(lines, "Title") ?? "Untitled";
  const url = readLabel(lines, "URL");
  if (!url) return undefined;
  const published = normalizeOptionalLabel(readLabel(lines, "Published"));
  const author = normalizeOptionalLabel(readLabel(lines, "Author"));
  const highlights = readHighlights(lines);
  return {
    title,
    url,
    published,
    author,
    highlights: highlights.length ? highlights : undefined,
    text: highlights.join("\n"),
  };
}

function readLabel(lines: readonly string[], label: string): string | undefined {
  const prefix = `${label}:`;
  const line = lines.find((value) => value.startsWith(prefix));
  return line?.slice(prefix.length).trim();
}

function normalizeOptionalLabel(value: string | undefined): string | undefined {
  if (!value || value === "N/A") return undefined;
  return value;
}

function readHighlights(lines: readonly string[]): string[] {
  const start = lines.findIndex((line) => line.trim() === "Highlights:");
  if (start < 0) return [];
  return lines
    .slice(start + 1)
    .map((line) => line.trim())
    .filter((line) => line && line !== "[...]" && !line.startsWith("Title:") && !line.startsWith("URL:"));
}

function stringFrom(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function arrayOfStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function parseOptionalInteger(value: string | undefined): number | undefined {
  if (!value?.trim()) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function parseOpenAISearchContextSize(value: string | undefined): "low" | "medium" | "high" | undefined {
  if (value === "low" || value === "medium" || value === "high") return value;
  return undefined;
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

export function openAIResponsesUrl(baseUrl: string): string {
  const normalized = stripTrailingSlash(baseUrl.trim());
  return `${normalized.endsWith("/v1") ? normalized : `${normalized}/v1`}/responses`;
}

function dropUndefined<T extends Record<string, unknown>>(value: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

function parseJsonObject(text: string, provider: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (isRecord(parsed)) return parsed;
    throw new Error("JSON response was not an object");
  } catch (error) {
    // Usually a gateway error page instead of the API response.
    throw new SearchProviderError(`Invalid JSON response: ${error instanceof Error ? error.message : String(error)}`, provider, error, "transient");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
