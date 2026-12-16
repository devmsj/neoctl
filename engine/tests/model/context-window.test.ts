import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  findModelMetadata,
  reasoningEffortsForModel,
  resolveContextWindowTokens,
  supportsImageInput,
} from "../../src/model/context-window.js";

// Assert the bundled catalog, not whatever the developer's own ~/.neoctl/model-metadata.json overrides.
const configDir = mkdtempSync(path.join(os.tmpdir(), "neo-context-window-"));
const previousConfigDir = process.env.NEO_MODEL_CONFIG_DIR;
process.env.NEO_MODEL_CONFIG_DIR = configDir;
test.after(() => {
  if (previousConfigDir === undefined) delete process.env.NEO_MODEL_CONFIG_DIR; else process.env.NEO_MODEL_CONFIG_DIR = previousConfigDir;
  rmSync(configDir, { recursive: true, force: true });
});

for (const model of ["gpt-6-sol", "gpt-6.1-sol"]) {
  test(`${model} has a 256k context and configured capabilities`, () => {
    const window = resolveContextWindowTokens(model, {});
    assert.equal(window.source, "known");
    assert.equal(window.tokens, 256000);
    assert.equal(window.model?.id, model);
    assert.equal(window.model?.provider, "openai");
    assert.equal(window.model?.maxOutputTokens, 128000);
    assert.equal(window.model?.reasoning, true);
    assert.equal(supportsImageInput(model), true);
    assert.deepEqual(reasoningEffortsForModel(model), ["none", "low", "medium", "high", "xhigh", "max"]);
    assert.equal(findModelMetadata(` ${model.toUpperCase()} `)?.id, model);
    assert.equal(findModelMetadata(`${model}-unknown`), undefined);
  });

  test(`${model} still respects context window environment overrides`, () => {
    assert.deepEqual(resolveContextWindowTokens(model, {
      MODEL_CONTEXT_WINDOW_TOKENS: "64000",
      OPENAI_CONTEXT_WINDOW_TOKENS: "128000",
    }), { tokens: 64000, source: "env" });
    assert.deepEqual(resolveContextWindowTokens(model, {
      OPENAI_CONTEXT_WINDOW_TOKENS: "128000",
    }), { tokens: 128000, source: "env" });
  });
}

for (const model of ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol"]) {
  test(`${model} has a 1.05M context and reasoning that cannot be disabled`, () => {
    const window = resolveContextWindowTokens(model, {});
    assert.equal(window.source, "known");
    assert.equal(window.tokens, 1050000);
    assert.equal(window.model?.id, model);
    assert.equal(window.model?.provider, "openai");
    assert.equal(window.model?.maxOutputTokens, 128000);
    assert.equal(window.model?.reasoning, true);
    assert.equal(supportsImageInput(model), true);
    assert.deepEqual(reasoningEffortsForModel(model), ["low", "medium", "high", "xhigh", "max"]);
    assert.equal(findModelMetadata(model.toUpperCase())?.id, model);
  });
}
