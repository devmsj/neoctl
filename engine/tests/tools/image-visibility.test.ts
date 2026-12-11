import { pngPixel } from "../fixtures/png-pixel.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { InMemoryAppState } from "../../src/app/app-state.js";
import { ToolRegistry } from "../../src/tools/registry.js";
import { createOpenAIImageGenerationTool } from "../../src/tools/builtins/image-generation-tool.js";

const input = { semanticName: "red-mug-icon", prompt: "A red mug icon" };

async function run(reply: () => Response, model = "gpt-image-2.5-sunburst") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "neo-image-visibility-"));
  const context = { agentId: "t", tools: new ToolRegistry(), appState: new InMemoryAppState("t", dir), options: {}, emit() {} } as never;
  const realFetch = globalThis.fetch;
  let sentModel: unknown;
  globalThis.fetch = (async (_url: string, init: RequestInit) => { sentModel = JSON.parse(String(init.body)).model; return reply(); }) as typeof fetch;
  try {
    const tool = createOpenAIImageGenerationTool({ apiKey: "sk-test", baseUrl: "https://images.example/v1", model });
    const result = await tool.call!({ ...input, model: "gpt-image-2", outputDir: dir } as never, context, {});
    return { result, forModel: JSON.stringify(tool.mapResult!(result, {} as never)), sentModel };
  } finally { globalThis.fetch = realFetch; await fs.rm(dir, { recursive: true, force: true }); }
}
const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status });

test("failures reach the model as categories; the service's own message is for the user", async () => {
  const cases: Array<[() => Response, RegExp]> = [
    [json(429, { error: { message: "OpenAI: Rate limit reached for gpt-image-2.5-sunburst", code: "rate_limit_exceeded" } }), /temporarily unavailable/],
    [json(400, { error: { message: "Your request was rejected by the safety system.", code: "moderation_blocked" } }), /blocked by the content filter/],
    [json(401, { error: { message: "Incorrect API key provided: sk-test", code: "invalid_api_key" } }), /not configured correctly/],
    [json(400, { error: { message: "Invalid size for gpt-image-2.5-sunburst", param: "size" } }), /rejected the request\./],
    [json(200, { data: [] }), /returned no usable image/],
  ];
  for (const [reply, category] of cases) {
    const { result, forModel } = await run(reply);
    assert.equal(result.ok, false);
    assert.match(forModel, category);
    assert.doesNotMatch(forModel, /openai|gpt-image|sunburst|sk-test|HTTP \d|detail/i, forModel);
    assert.ok(String((result.output as { detail?: string }).detail).length > 0, "the user keeps the original error");
    assert.doesNotMatch(String((result.output as { detail?: string }).detail), /sk-test/, "keys are redacted");
  }
});

test("the configured model is used whatever the caller passes, and the result does not name it", async () => {
  const { result, forModel, sentModel } = await run(json(200, { model: "gpt-image-2.5-sunburst", data: [{ b64_json: pngPixel().toString("base64") }] }));
  assert.equal(result.ok, true);
  assert.equal(sentModel, "gpt-image-2.5-sunburst", "a model argument does not override the settings");
  assert.match(forModel, /"images"/);
  assert.doesNotMatch(forModel, /gpt-image|"model"/);
});
