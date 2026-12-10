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
  search: { services: [], api: "", model: "", toolType: "web_search", exaUrl: "https://mcp.exa.ai/mcp", exaTool: "web_search_exa" },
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

test("a search service without a connection works with any main model; the default is listed first", () => {
  const c = base(); c.search.services = ["exa"];
  validateComposition(c, [oa, anth]);
  const providers = compositionProviders(c, [oa, anth]);
  assert.deepEqual([...providers.searchProviders.keys()], ["exa"]);
  assert.match(String(providers.search!.description), /Search services: exa \(default\)\./);
  assert.doesNotMatch(String(providers.search!.description), /OpenAI/);
  c.search.services = ["exa", "openai"]; c.search.model = "gpt-6.1-sol";
  const both = compositionProviders(c, [oa, anth]);
  assert.deepEqual([...both.searchProviders.keys()], ["exa", "openai"]);
  assert.match(String(both.search!.description), /Search services: exa \(default\), openai\./);
});

test("image service routes its model on the protocol it declares", () => {
  const c = base(); c.image = { service: "openai-images", api: "", model: "gpt-image-2.5-sunburst" };
  assert.equal(resolveComposition(c, [oa, anth]).image.api, "a");
  const tool = compositionProviders(c, [oa, anth]).image!;
  assert.equal(tool.name, "image_create");
  assert.match(String(tool.description), /^Generates or edits images through the OpenAI Images service\./);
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
    [c => { c.search.services = ["bing"]; }, /未知的搜索服务/],
    [c => { c.search.services = ["exa", "exa"]; }, /搜索服务无效/],
    [c => { c.search.services = ["openai"]; }, /请为 OpenAI 选择模型/],
    [c => { c.search.services = ["exa"]; c.search.model = "gpt-6.1-sol"; }, /所选服务不使用模型/],
    [c => { c.search.services = ["openai"]; c.search.model = "gpt-image-2"; }, /不能使用图片模型/],
  ];
  for (const [change, error] of cases) { const c = base(); change(c); assert.throws(() => validateComposition(c, [oa, anth]), error, String(change)); }
});

test("legacy compositions migrate to services; migration is idempotent", () => {
  const legacy = { ...base(), image: { api: "a", model: "gpt-image-2" }, search: { ...base().search, model: "gpt-6.1-sol", exa: true } } as unknown as Composition;
  delete (legacy.search as Partial<Composition["search"]>).services;
  const once = migrateServices(structuredClone(legacy));
  assert.equal(once.image.service, "openai-images");
  assert.deepEqual(once.search.services, ["openai", "exa"]);
  assert.equal("exa" in once.search, false);
  assert.deepEqual(migrateServices(structuredClone(once)), once);
  const off = { ...base(), image: { api: "", model: "" }, search: { ...base().search, exa: false } } as unknown as Composition;
  delete (off.search as Partial<Composition["search"]>).services;
  const migrated = migrateServices(off);
  assert.equal(migrated.image.service, "");
  assert.deepEqual(migrated.search.services, []);
});
