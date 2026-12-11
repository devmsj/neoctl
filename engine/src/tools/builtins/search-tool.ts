import type { Tool, ToolResult } from "../tool.js";
import { createSearchProvider, SearchProviderError, withinDomains, type SearchProvider, type SearchToolInput, type WebSearchResult } from "./search-providers.js";
import { cleanSearchSnippet, cleanSearchUrl, type CleanSearchResult } from "./search-result-text.js";

export type WebSearchToolInput = SearchToolInput;

/** One entry per source: what it is, where it is and what it says. The query is the call input. */
export interface WebSearchToolOutput {
  results?: CleanSearchResult[];
  /** Provider prose when it cited no sources. */
  summary?: string;
  truncated?: boolean;
  /** What failed, without naming the search backend. */
  error?: string;
  /** The backend's own error, shown to the user; never sent to the model. */
  detail?: string;
}

export interface CreateSearchToolOptions {
  provider?: SearchProvider;
  description?: string;
}

const SEARCH_DESCRIPTION = "Searches the web for current information. Returns results with title, url and a snippet of what each source says. Local workspace text is covered by file_search.";

const DEFAULT_NUM_RESULTS = 5;
const MAX_NUM_RESULTS = 10;
const MAX_SUMMARY_CHARS = 4000;

export function createSearchTool(options: CreateSearchToolOptions = {}): Tool<WebSearchToolInput> {
  return {
    name: "web_search",
    description: options.description ?? SEARCH_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Web search query." },
        numResults: { type: "integer", description: `Maximum number of results to return, 1-${MAX_NUM_RESULTS}. Defaults to ${DEFAULT_NUM_RESULTS}.` },
        includeDomains: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of domains to include, such as example.com.",
        },
        excludeDomains: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of domains to exclude.",
        },
        startPublishedDate: { type: "string", description: "Optional earliest published date, YYYY-MM-DD. Applied on a best-effort basis." },
        endPublishedDate: { type: "string", description: "Optional latest published date, YYYY-MM-DD. Applied on a best-effort basis." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    metadata: {
      readOnly: true,
      concurrent: true,
      visible: true,
      maxResultSizeChars: 24000,
      searchHint: "web search",
    },
    validate(input) {
      const record = input as Partial<WebSearchToolInput>;
      return {
        query: record.query ?? "",
        numResults: record.numResults ?? DEFAULT_NUM_RESULTS,
        includeDomains: record.includeDomains,
        excludeDomains: record.excludeDomains,
        startPublishedDate: record.startPublishedDate,
        endPublishedDate: record.endPublishedDate,
      };
    },
    validateInput(input) {
      if (!input.query.trim()) return { ok: false, message: "search.query cannot be empty" };
      if (!Number.isInteger(input.numResults) || input.numResults < 1 || input.numResults > MAX_NUM_RESULTS) {
        return { ok: false, message: `search.numResults must be between 1 and ${MAX_NUM_RESULTS}` };
      }
      if (input.includeDomains?.some((domain) => !domain.trim())) return { ok: false, message: "search.includeDomains entries cannot be empty" };
      if (input.excludeDomains?.some((domain) => !domain.trim())) return { ok: false, message: "search.excludeDomains entries cannot be empty" };
      if (input.startPublishedDate !== undefined && !input.startPublishedDate.trim()) return { ok: false, message: "search.startPublishedDate cannot be empty" };
      if (input.endPublishedDate !== undefined && !input.endPublishedDate.trim()) return { ok: false, message: "search.endPublishedDate cannot be empty" };
      return { ok: true, value: input };
    },
    isConcurrencySafe() {
      return true;
    },
    async call(input, context, callOptions): Promise<ToolResult> {
      let provider: SearchProvider;
      try {
        provider = options.provider ?? createSearchProvider({}, process.env);
      } catch (error) {
        return {
          ok: false,
          output: { error: searchFailureText(error), detail: error instanceof Error ? error.message : String(error) } satisfies WebSearchToolOutput,
        };
      }

      callOptions.onProgress?.({ toolName: "web_search", message: `Searching the web with ${provider.name}` });
      try {
        const providerResult = await provider.search(input, context.abortSignal);
        // Domain filters hold whichever service answered: some apply them only partly or as a hint.
        const output = searchOutput(providerResult.results.filter(r => !r.url || withinDomains(r.url, input.includeDomains, input.excludeDomains)));
        return { ok: true, output, summary: output.summary ? "search summary" : `${output.results?.length ?? 0} web result(s)` };
      } catch (error) {
        return {
          ok: false,
          output: { error: searchFailureText(error), detail: `${provider.name}: ${error instanceof Error ? error.message : String(error)}` } satisfies WebSearchToolOutput,
        };
      }
    },
    mapResult(result, request) {
      const output = withoutDetail(result.output);
      if (request.input && typeof request.input === "object" && typeof (request.input as { maxResultChars?: unknown }).maxResultChars === "number") return output;
      return shrinkSearchOutputForTransport(output, 21_000);
    },
  };
}

export const searchTool = createSearchTool();

function searchOutput(results: readonly WebSearchResult[]): WebSearchToolOutput {
  const summary = results.find((result) => result.summary)?.text?.trim();
  if (summary && results.every((result) => result.summary)) return { summary: trimText(summary, MAX_SUMMARY_CHARS) };
  return { results: results.filter((result) => !result.summary && result.url).map(cleanResult) };
}

/** Title, clean URL, one snippet (highlights and text are the same prose from providers), date when known. */
function cleanResult(result: WebSearchResult): CleanSearchResult {
  const title = trimText(result.title, 300);
  const snippet = cleanSearchSnippet(result.highlights?.length ? result.highlights.join("\n") : result.text, title, result.url);
  return { title, url: cleanSearchUrl(result.url), ...(snippet ? { snippet } : {}), ...(result.published ? { published: result.published } : {}) };
}

function shrinkSearchOutputForTransport(output: unknown, maxChars: number): unknown {
  if (!isSearchOutput(output) || !output.results || JSON.stringify(output).length <= maxChars) return output;
  const shrunk: WebSearchToolOutput = { results: output.results.map((result) => ({ ...result, ...(result.snippet ? { snippet: trimText(result.snippet, 240) } : {}) })), truncated: true };
  return JSON.stringify(shrunk).length <= maxChars ? shrunk : { ...shrunk, results: shrunk.results!.slice(0, Math.max(1, Math.floor(shrunk.results!.length / 2))) };
}

function isSearchOutput(value: unknown): value is WebSearchToolOutput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Array.isArray(record.results) || typeof record.summary === "string";
}

/** What the model learns about a failure: its category, never the backend or its raw message. */
function searchFailureText(error: unknown): string {
  const kind = error instanceof SearchProviderError ? error.kind : undefined;
  if (kind === "transient") return "Web search is temporarily unavailable (rate limit, server or network error).";
  if (kind === "timeout") return "Web search timed out.";
  if (kind === "config") return "Web search is not configured correctly.";
  if (kind === "cancelled") return "Web search was cancelled.";
  if (kind === "rejected") return `Web search rejected the request${(error as SearchProviderError).reason ? `: ${(error as SearchProviderError).reason}` : ""}.`;
  return "Web search failed.";
}

function withoutDetail(output: unknown): unknown {
  if (!output || typeof output !== "object" || Array.isArray(output) || !("detail" in output)) return output;
  const { detail: _detail, ...rest } = output as WebSearchToolOutput;
  return rest;
}

function trimText(value: string, maxChars: number): string {
  const trimmed = value.trim();
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, maxChars)}…`;
}
