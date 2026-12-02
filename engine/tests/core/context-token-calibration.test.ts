import assert from "node:assert/strict";
import test from "node:test";
import { ContextTokenCalibration } from "../../src/core/context-token-calibration.js";
import type { ModelGateway, ModelRequest } from "../../src/model/model-gateway.js";
import type { ContextMetrics } from "../../src/types/events.js";

const request = { model: "m", messages: [], systemPrompt: "", tools: [], stream: true } as unknown as ModelRequest;
const metrics = (tokens: number): ContextMetrics => ({ model: "m", estimatedInputTokens: tokens, estimatedChars: 0, messageCount: 0, toolCount: 0, contextWindowTokens: 1000 }) as ContextMetrics;
const later = <T>(value: T, ms: number) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

test("local estimate and remote count run while the metrics are still being computed", async () => {
  const events: string[] = [];
  const gateway = {
    async estimateInputTokensAsync() { events.push("local"); return later(100, 5); },
    async countInputTokens() { events.push("remote"); return later(130, 5); },
  } as unknown as ModelGateway;
  const calibration = new ContextTokenCalibration();
  const pending = later(metrics(90), 40).then((value) => { events.push("metrics"); return value; });
  const corrected = await calibration.correct(pending, gateway, request);
  assert.deepEqual(events, ["local", "remote", "metrics"]);
  assert.equal(corrected.estimatedInputTokens, 130);
  // The anchor (remote - local = +30) still applies to the next local estimate.
  const applied = await calibration.apply(later(metrics(95), 10), gateway, request);
  assert.equal(applied.estimatedInputTokens, 130);
  assert.equal(applied.contextUsageRatio, 0.13);
});

test("plain metrics values still work, and a failing counter falls back to the local estimate", async () => {
  const gateway = {
    estimateInputTokens: () => 70,
    async countInputTokens() { throw new Error("unsupported"); },
  } as unknown as ModelGateway;
  const calibration = new ContextTokenCalibration();
  assert.equal((await calibration.correct(metrics(50), gateway, request)).estimatedInputTokens, 70);
  assert.equal((await calibration.apply(metrics(50), gateway)).estimatedInputTokens, 50);
});
