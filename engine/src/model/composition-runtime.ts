import { createSearchTool } from "../tools/builtins/search-tool.js";
import type { SearchProvider } from "../tools/builtins/search-providers.js";
import { findService } from "../services/catalog.js";
import { imageServiceRuntime, searchServiceRuntime } from "../services/runtime.js";
import { compositionModelConfig, connectionModelConfig, connectionProtocols, migrateServices, optionalInteger, resolveComposition, routeModel, type ApiConnection, type ApiProtocol, type Composition } from "./settings-store.js";
import { modelProtocols, type ModelMetadata } from "./context-window.js";
import { createModelGatewayFromConfig } from "./provider-factory.js";
import type { ModelGateway } from "./model-gateway.js";
import type { ModelProviderConfig } from "./config.js";
import type { ToolRegistry } from "../tools/registry.js";

/**
 * Main-model gateway for an applied composition. With a priority list, a session that switches
 * to another model is sent to that model's own top-most connection; requests never fail over.
 */
export function createCompositionGateway(c: Composition, connections: ApiConnection[]): { gateway: ModelGateway; config: ModelProviderConfig | undefined; heldConnections: () => string[] } {
  const resolved = resolveComposition(c, connections), config = compositionModelConfig(resolved, connections);
  const main = createModelGatewayFromConfig(config);
  const fixed = [resolved.image.api, resolved.search.api];
  if (!resolved.order || !config) return { gateway: main, config, heldConnections: () => [resolved.main.api, ...fixed] };
  const routes = new Map<string, ModelGateway>(), same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  let current = resolved.main.api;
  const select = (model = config.model): ModelGateway => {
    if (same(model, config.model)) { current = resolved.main.api; return main; }
    const route = routeModel(model, resolved, connections);
    if (!route) throw new Error(`没有已启用的 API 提供模型 ${model}，请在模型页为 API 添加该模型。`);
    current = route.connection.id;
    const key = route.connection.id + "\u0000" + route.protocol + "\u0000" + model.trim().toLowerCase();
    let routed = routes.get(key);
    if (!routed) { routed = createModelGatewayFromConfig(connectionModelConfig(resolved, route.connection, route.protocol, model, false)); routes.set(key, routed); }
    return routed;
  };
  const gateway: ModelGateway = {
    stream: request => select(request.model).stream(request),
    estimateInputTokens: request => select(request.model).estimateInputTokens?.(request),
    estimateInputTokensAsync: async request => {
      const target = select(request.model);
      return target.estimateInputTokensAsync ? target.estimateInputTokensAsync(request) : target.estimateInputTokens?.(request);
    },
    countInputTokens: async request => select(request.model).countInputTokens?.(request),
  };
  return { gateway, config, heldConnections: () => [current, ...fixed] };
}

/**
 * Whether a session may use `model` as its main model (selector, `/model`, restoring a resumed session):
 * a priority list must route it; otherwise the single main connection's protocol must fit the model.
 */
export function sessionModelRouteError(model: string, applied: { composition: Composition; connections: ApiConnection[] } | undefined, provider: ApiProtocol | undefined, metadata: ModelMetadata | undefined): string | undefined {
  if (applied?.composition.order) return routeModel(model, applied.composition, applied.connections) ? undefined : "没有已启用的 API 提供此模型";
  return metadata && provider && !modelProtocols(metadata).includes(provider) ? "模型不支持当前主连接接口。如需在会话中切换 OpenAI 与 Claude，请在模型页配置并应用提供这两种接口的连接。" : undefined;
}

/**
 * Identity of the connection serving `model` in a bound configuration: id, endpoint and protocol, never a
 * credential. A priority list routes per model; a fixed composition serves every model on its main connection.
 */
export function sessionModelIdentity(model: string, applied: { composition: Composition; connections: ApiConnection[] } | undefined, env?: { provider: string; baseUrl?: string }): string | undefined {
  if (applied?.composition.order) {
    const route = routeModel(model, applied.composition, applied.connections);
    return route && `${route.connection.id}|${route.connection.baseUrl}|${route.protocol}`;
  }
  if (applied) {
    const config = compositionModelConfig(applied.composition, applied.connections);
    return config && `${applied.composition.main.api}|${config.baseUrl ?? ""}|${config.provider}`;
  }
  return env && `${env.provider}|${env.baseUrl ?? ""}`;
}

/**
 * The image_create and web_search tools of a composition, built from its chosen services (services/catalog.ts).
 * A capability with no service has no tool. searchProviders: each enabled search service, in order.
 */
export function compositionProviders(c: Composition, connections: ApiConnection[]) {
  c = resolveComposition(migrateServices(structuredClone(c)), connections);
  const connectionFor = (id: string, protocol: string | undefined) => {
    if (!protocol) return undefined;
    const a = connections.find(a => a.id === id);
    if (!a || !connectionProtocols(a).includes(protocol as ApiProtocol)) throw new Error(`需要 ${protocol === "openai" ? "OpenAI" : "Anthropic"} 兼容连接。`);
    return a;
  };
  const imageInfo = findService("image", c.image.service);
  const image = imageInfo && c.image.model.trim() && (!imageInfo.protocol || c.image.api)
    ? imageServiceRuntime(imageInfo.id).createTool({ connection: connectionFor(c.image.api, imageInfo.protocol), model: c.image.model, timeoutMs: optionalInteger(c.image.timeout, "图片超时") })
    : undefined;
  const searchProviders = new Map<string, SearchProvider>();
  for (const id of c.search.services) {
    const info = findService("search", id);
    if (!info || (info.protocol && !c.search.api)) continue;
    searchProviders.set(info.id, searchServiceRuntime(info.id).createProvider({ connection: connectionFor(c.search.api, info.protocol), search: c.search, integer: optionalInteger }));
  }
  const ids = [...searchProviders.keys()];
  const search = ids.length ? createSearchTool({
    services: ids,
    resolveProvider(name) {
      const id = name?.trim() ? findService("search", name)?.id : ids[0], p = id && searchProviders.get(id);
      if (!p) throw new Error(`Search service ${name} is not configured. Configured: ${ids.join(", ")}.`);
      return p;
    },
  }) : undefined;
  return { image, search, searchProviders };
}
export function registerCompositionTools(tools: ToolRegistry, c: Composition, connections: ApiConnection[]): void {
  const providers = compositionProviders(c, connections);
  for (const name of ["image_create", "web_search"] as const) {
    const enabled = tools.isEnabled(name); tools.unregister(name);
    const tool = name === "image_create" ? providers.image : providers.search;
    if (tool) { tools.register(tool); if (enabled === false) tools.setEnabled(name, false); }
  }
}
