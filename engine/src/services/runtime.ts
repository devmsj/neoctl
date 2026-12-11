import type { Tool } from "../tools/tool.js";
import { createOpenAIImageGenerationTool, DEFAULT_IMAGE_TIMEOUT_MS } from "../tools/builtins/image-generation-tool.js";
import { createClaudeSearchProvider, createDeepSeekSearchProvider, createExaSearchProvider, createOpenAISearchProvider, type SearchProvider, type SearchProviderResult } from "../tools/builtins/search-providers.js";
import type { ApiConnection, Composition } from "../model/settings-store.js";
import { CAPABILITY_SERVICES, findService, type ServiceCapability } from "./catalog.js";

/** Implementations of the services listed in ./catalog.ts, keyed by service id. */
export interface ImageServiceRuntime {
  /** The image_create tool for this service. connection is the routed connection when the service declares a protocol. */
  createTool(options: { connection?: ApiConnection; model: string; timeoutMs?: number }): Tool<any>;
}
export interface SearchServiceRuntime {
  createProvider(options: { connection?: ApiConnection; search: Composition["search"]; integer: (value: unknown, label: string) => number | undefined }): SearchProvider;
  /** Configuration check: throw when a result does not prove the service really searched. */
  verify?(result: SearchProviderResult): void;
}

const IMAGE_RUNTIMES: Record<string, ImageServiceRuntime> = {
  "openai-images": {
    createTool: ({ connection, model, timeoutMs }) => createOpenAIImageGenerationTool({ apiKey: connection?.key, baseUrl: connection?.baseUrl, model, timeoutMs: timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS }),
  },
};

const SEARCH_RUNTIMES: Record<string, SearchServiceRuntime> = {
  openai: {
    createProvider: ({ connection, search, integer }) => createOpenAISearchProvider({
      apiKey: connection?.key, baseUrl: connection?.baseUrl, model: search.model, toolType: search.toolType,
      maxOutputTokens: integer(search.tokens, "搜索 Token"), searchContextSize: search.context as "low" | "medium" | "high" || undefined,
      timeoutMs: integer(search.timeout, "搜索超时"),
    }),
    verify(result) {
      const raw = result.raw as { output?: Array<{ type?: string }> };
      if (!raw?.output?.some(x => x.type === "web_search_call")) throw new Error("网关未提供 web_search 调用记录，不能确认原生搜索能力。");
    },
  },
  claude: {
    createProvider: ({ connection, search, integer }) => createClaudeSearchProvider({
      apiKey: connection?.key, baseUrl: connection?.baseUrl, model: search.model,
      maxOutputTokens: integer(search.tokens, "搜索 Token"), timeoutMs: integer(search.timeout, "搜索超时"),
    }),
    verify(result) {
      const raw = result.raw as { content?: Array<{ type?: string; content?: unknown }> };
      if (!raw?.content?.some(x => x.type === "web_search_tool_result" && Array.isArray(x.content))) throw new Error("网关未返回 web_search 结果，不能确认 Claude 原生搜索能力。");
    },
  },
  deepseek: {
    createProvider: ({ connection, search, integer }) => createDeepSeekSearchProvider({ apiKey: connection?.key, baseUrl: connection?.baseUrl, timeoutMs: integer(search.timeout, "搜索超时") }),
  },
  exa: {
    createProvider: ({ search, integer }) => createExaSearchProvider({ apiKey: search.exaKey, mcpUrl: search.exaUrl, toolName: search.exaTool, timeoutMs: integer(search.exaTimeout, "Exa 超时") }),
  },
};

function runtime<T>(table: Record<string, T>, capability: ServiceCapability, id: string): T {
  const info = findService(capability, id), found = info && table[info.id];
  if (!found) throw new Error(`${capability === "image" ? "图片生成" : "搜索"}服务不可用：${id}`);
  return found;
}
export const imageServiceRuntime = (id: string) => runtime(IMAGE_RUNTIMES, "image", id);
export const searchServiceRuntime = (id: string) => runtime(SEARCH_RUNTIMES, "search", id);

/** Catalog entries without an implementation (kept empty by a test). */
export function unimplementedServices(): string[] {
  return [...CAPABILITY_SERVICES.image.filter(s => !IMAGE_RUNTIMES[s.id]).map(s => `image:${s.id}`), ...CAPABILITY_SERVICES.search.filter(s => !SEARCH_RUNTIMES[s.id]).map(s => `search:${s.id}`)];
}
