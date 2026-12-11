import test from "node:test";
import assert from "node:assert/strict";
import { CAPABILITY_SERVICES, findService } from "../../src/services/catalog.js";
import { unimplementedServices } from "../../src/services/runtime.js";
import { migrateServices, resolveComposition, validateComposition, type ApiConnection, type Composition } from "../../src/model/settings-store.js";
import { compositionProviders } from "../../src/model/composition-runtime.js";

const oa: ApiConnection = { id: "a", name: "A", kind: "openai", protocols: ["openai"], baseUrl: "https://a.invalid", key: "k", models: ["gpt-6.1-sol", "gpt-image-2.5-sunburst"] };
const anth: ApiConnection = { id: "b", name: "B", kind: "anthropic", protocols: ["anthropic"], baseUrl: "https://b.invalid", key: "k", models: ["claude-haiku-5-5"] };
const base = (): Composition => ({
  order: [{ id: "a", enabled: true }, { id: "b", enabled: true }],
  main: { api: "", model: "claude-haiku-5-5", effort: "high" },
  image: { service: "", api: "", model: "" },
  search: { service: "", api: "", model: "", toolType: "web_search", exaUrl: "https://mcp.exa.ai/mcp", exaTool: "web_search_exa" },
});

test("every catalog service has an implementation and a unique id", () => {
  assert.deepEqual(unimplementedServices(), []);
  for (const list of Object.values(CAPABILITY_SERVICES)) assert.equal(new Set(list.map(s => s.id)).size, list.length);
  assert.equal(findService("search", "gpt")?.id, "openai", "aliases resolve");
});

test("no service means no tool: image and search are optional", () => {
  const providers = compositionProviders(base(), [oa, anth]);
  assert.equal(providers.image, undefined);
  assert.equal(providers.search, undefined);
  validateComposition(base(), [oa, anth]);
});

test("search uses exactly one service; Exa needs no connection", () => {
  const c = base(); c.search.service = "exa";
  validateComposition(c, [oa, anth]);
  const exa = compositionProviders(c, [oa, anth]);
  assert.equal(exa.searchService, "exa"); assert.equal(exa.searchProvider?.name, "exa");
  assert.equal("provider" in (exa.search!.inputSchema as { properties: object }).properties, false, "the model does not choose a service");
  c.search.service = "openai"; c.search.model = "gpt-6.1-sol";
  const openai = compositionProviders(c, [oa, anth]);
  assert.equal(openai.searchService, "openai");
  // The model sees the same tool whichever service answers.
  assert.equal(JSON.stringify([openai.search!.description, openai.search!.inputSchema]), JSON.stringify([exa.search!.description, exa.search!.inputSchema]));
  assert.doesNotMatch(JSON.stringify([exa.search!.description, exa.search!.inputSchema]), /\b(?:exa|openai|claude|anthropic|gpt|provider|backend|fallback)\b/i);
});

test("DeepSeek search uses the key of a chosen, enabled connection and no model", () => {
  const ds: ApiConnection = { id: "d", name: "D", kind: "anthropic", protocols: ["anthropic"], baseUrl: "https://api.deepseek.com/anthropic", key: "k", models: ["deepseek-flash"] };
  const c = base(); c.order = [...c.order!, { id: "d", enabled: true }]; c.search.service = "deepseek";
  assert.throws(() => validateComposition(c, [oa, anth, ds]), /请为 DeepSeek 选择 API 连接/);
  c.search.api = "d";
  validateComposition(c, [oa, anth, ds]);
  assert.equal(resolveComposition(c, [oa, anth, ds]).search.api, "d", "the chosen connection is kept, not routed");
  assert.equal(compositionProviders(c, [oa, anth, ds]).searchProvider?.name, "deepseek");
  c.search.model = "deepseek-flash";
  assert.throws(() => validateComposition(c, [oa, anth, ds]), /所选服务不使用模型/);
  c.search.model = ""; c.order = c.order.map(o => o.id === "d" ? { ...o, enabled: false } : o);
  assert.throws(() => validateComposition(c, [oa, anth, ds]), /未启用/);
});

test("Claude search routes its model on an Anthropic connection", () => {
  const c = base(); c.search.service = "claude"; c.search.model = "claude-haiku-5-5";
  validateComposition(c, [oa, anth]);
  assert.equal(resolveComposition(c, [oa, anth]).search.api, "b");
  assert.equal(compositionProviders(c, [oa, anth]).searchProvider?.name, "claude");
  c.search.model = "gpt-6.1-sol";
  assert.throws(() => validateComposition(c, [oa, anth]), /搜索：没有已启用的 API/);
});

test("image service routes its model on the protocol it declares", () => {
  const c = base(); c.image = { service: "openai-images", api: "", model: "gpt-image-2.5-sunburst" };
  assert.equal(resolveComposition(c, [oa, anth]).image.api, "a");
  const tool = compositionProviders(c, [oa, anth]).image!;
  assert.equal(tool.name, "image_create");
  assert.match(String(tool.description), /^Generates new images/);
  assert.doesNotMatch(JSON.stringify([tool.description, tool.inputSchema]), /openai|gpt-image|sunburst/i, "the image service stays out of the tool");
  // Only an Anthropic connection enabled: the OpenAI Images model has no route.
  const anthropicOnly = { ...c, order: [{ id: "a", enabled: false }, { id: "b", enabled: true }] };
  assert.throws(() => validateComposition(anthropicOnly, [oa, anth]), /图片生成：没有已启用的 API/);
});

test("validation: known services, a model exactly when the service needs one", () => {
  const cases: Array<[(c: Composition) => void, RegExp]> = [
    [c => { c.image.service = "dall-x"; c.image.model = "m"; }, /未知的图片生成服务/],
    [c => { c.image.service = "openai-images"; }, /图片生成：请选择模型/],
    [c => { c.image.model = "gpt-image-2"; }, /请先选择服务/],
    [c => { c.image.service = "openai-images"; c.image.model = "gpt-6.1-sol"; }, /不支持模型/],
    [c => { c.search.service = "bing"; }, /未知的搜索服务/],
    [c => { (c.search as { service: unknown }).service = ["exa"]; }, /搜索服务无效/],
    [c => { c.search.service = "openai"; }, /请为 OpenAI 选择模型/],
    [c => { c.search.service = "exa"; c.search.model = "gpt-6.1-sol"; }, /所选服务不使用模型/],
    [c => { c.search.service = "openai"; c.search.model = "gpt-image-2"; }, /不能使用图片模型/],
  ];
  for (const [change, error] of cases) { const c = base(); change(c); assert.throws(() => validateComposition(c, [oa, anth]), error, String(change)); }
});

test("legacy compositions migrate to services; migration is idempotent", () => {
  const legacy = { ...base(), image: { api: "a", model: "gpt-image-2" }, search: { ...base().search, model: "gpt-6.1-sol", exa: true } } as unknown as Composition;
  delete (legacy.search as Partial<Composition["search"]>).service;
  const once = migrateServices(structuredClone(legacy));
  assert.equal(once.image.service, "openai-images");
  assert.equal(once.search.service, "openai", "a search model meant OpenAI; the Exa fallback is dropped");
  assert.equal("exa" in once.search, false);
  assert.deepEqual(migrateServices(structuredClone(once)), once);
  const exaOnly = { ...base(), search: { ...base().search, exa: true } } as unknown as Composition;
  delete (exaOnly.search as Partial<Composition["search"]>).service;
  assert.equal(migrateServices(exaOnly).search.service, "exa");
  const off = { ...base(), image: { api: "", model: "" }, search: { ...base().search, exa: false } } as unknown as Composition;
  delete (off.search as Partial<Composition["search"]>).service;
  const migrated = migrateServices(off);
  assert.equal(migrated.image.service, "");
  assert.equal(migrated.search.service, "");
  // The ordered list of the previous build keeps its first service; a model it does not use is dropped.
  const listed = { ...base(), search: { ...base().search, model: "gpt-6.1-sol", services: ["exa", "openai"] } } as unknown as Composition;
  delete (listed.search as Partial<Composition["search"]>).service;
  const fromList = migrateServices(listed);
  assert.deepEqual([fromList.search.service, fromList.search.model, "services" in fromList.search], ["exa", "", false]);
});
