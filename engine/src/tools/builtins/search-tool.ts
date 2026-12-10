import type { Tool, ToolResult } from "../tool.js";
import { createSearchProvider, type SearchProvider, type SearchToolInput, type WebSearchResult } from "./search-providers.js";
import { cleanSearchSnippet, cleanSearchUrl, type CleanSearchResult } from "./search-result-text.js";

export interface WebSearchToolInput extends SearchToolInput {
  provider?: string;
}

/** One entry per source: what it is, where it is and what it says. The query is the call input. */
export interface WebSearchToolOutput {
  results?: CleanSearchResult[];
  /** Provider prose when it cited no sources. */
  summary?: string;
  truncated?: boolean;
  error?: string;
}

export interface CreateSearchToolOptions {
  provider?: SearchProvider;
  resolveProvider?: (name?: string) => SearchProvider;
  description?: string;
  /** Configured search service ids, default first; stated in the description and the provider parameter. */
  services?: readonly string[];
}

const SEARCH_DESCRIPTION = "Searches the web for current information. Returns results with title, url and a snippet of what each source says. Local workspace text is covered by file_search.";

const DEFAULT_NUM_RESULTS = 5;
const MAX_NUM_RESULTS = 10;
const MAX_SUMMARY_CHARS = 4000;

export function createSearchTool(options: CreateSearchToolOptions = {}): Tool<WebSearchToolInput> {
  const services = options.services?.length ? options.services : ["openai", "exa"];
  const serviceList = services.map((id, i) => i ? id : `${id} (default)`).join(", ");
  return {
    name: "web_search",
    description: options.description ?? `${SEARCH_DESCRIPTION} Search services: ${serviceList}.`,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Web search query." },
        provider: { type: "string", description: `Search service: ${services.join(" or ")}. Default ${services[0]}.` },
        numResults: { type: "integer", description: `Maximum number of results to return, 1-${MAX_NUM_RESULTS}. Defaults to ${DEFAULT_NUM_RESULTS}.` },
        includeDomains: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of domains to include, such as openai.com.",
        },
        excludeDomains: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of domains to exclude.",
        },
        startPublishedDate: { type: "string", description: "Optional earliest published date filter, YYYY-MM-DD when supported by the provider." },
        endPublishedDate: { type: "string", description: "Optional latest published date filter, YYYY-MM-DD when supported by the provider." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    metadata: {
      readOnly: true,
      concurrent: true,
      visible: true,
      maxResultSizeChars: 24000,
      searchHint: "web search via provider backend",
    },
    validate(input) {
      const record = input as Partial<WebSearchToolInput>;
      return {
        query: record.query ?? "",
        provider: record.provider,
        numResults: record.numResults ?? DEFAULT_NUM_RESULTS,
        includeDomains: record.includeDomains,
        excludeDomains: record.excludeDomains,
        startPublishedDate: record.startPublishedDate,
        endPublishedDate: record.endPublishedDate,
      };
    },
    validateInput(input) {
      if (!input.query.trim()) return { ok: false, message: "search.query cannot be empty" };
      if (input.provider !== undefined && !input.provider.trim()) return { ok: false, message: "search.provider cannot be empty" };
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
        provider = options.resolveProvider ? options.resolveProvider(input.provider) : options.provider ?? createSearchProvider({ provider: input.provider }, process.env);
      } catch (error) {
        return {
          ok: false,
          output: { error: error instanceof Error ? error.message : String(error) } satisfies WebSearchToolOutput,
        };
      }

      callOptions.onProgress?.({ toolName: "web_search", message: `Searching the web with ${provider.name}` });
      try {
        const providerResult = await provider.search(input, context.abortSignal);
        const output = searchOutput(providerResult.results);
        return { ok: true, output, summary: output.summary ? "search summary" : `${output.results?.length ?? 0} web result(s)` };
      } catch (error) {
        const providerName = provider.name;
        return {
          ok: false,
          output: { error: `${providerName}: ${error instanceof Error ? error.message : String(error)}` } satisfies WebSearchToolOutput,
        };
      }
    },
    mapResult(result, request) {
      if (request.input && typeof request.input === "object" && typeof (request.input as { maxResultChars?: unknown }).maxResultChars === "number") return result.output;
      return shrinkSearchOutputForTransport(result.output, 21_000);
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

function trimText(value: string, maxChars: number): string {
  const trimmed = value.trim();
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, maxChars)}…`;
}
