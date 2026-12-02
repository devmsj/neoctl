import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { WebRepl } from "../../src/web/index.js";
import type { ContextMetrics } from "../../src/types/events.js";

function sse() {
  const frames: Array<{ event: string; data: any }> = [];
  const response = Object.assign(new EventEmitter(), {
    writeHead() {}, end() { response.emit("close"); }, destroyed: false,
    write(chunk: string) { const event = /event: (\S+)/.exec(chunk)?.[1]; const data = chunk.split("data: ")[1]; if (event && data) frames.push({ event, data: JSON.parse(data) }); return true; },
  });
  return { response, frames, last: (event: string) => frames.filter(frame => frame.event === event).at(-1)?.data };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 20));
const pending: ContextMetrics = { model: "m", estimatedInputTokens: 0, estimatedChars: 0, messageCount: 3, toolCount: 0, contextWindowTokens: 100_000 } as ContextMetrics;
const counted: ContextMetrics = { model: "m", estimatedInputTokens: 42_000, estimatedChars: 1, messageCount: 3, toolCount: 5, contextWindowTokens: 100_000, contextUsageRatio: 0.42 } as ContextMetrics;

function replWith(ready: Promise<ContextMetrics | undefined>) {
  const runtime = {
    engine: { getTimingRecords: () => [], getDisplayEntries: () => [], snapshot: () => ({ session: { sessionId: "s", sessionDir: "/none" }, messages: 3 }), isFastMode: () => false,
      getAppPrompt: () => ({ hasActivePrompt: false }), onSessionTitleChange: () => () => undefined, redactDisplayValue: <T,>(value: T) => value },
    usage: { snapshot: () => ({}), add: () => undefined, reset: () => undefined },
    taskStore: { subscribe: () => () => undefined, list: () => [], isTerminal: () => true },
    execProcessManager: { subscribe: () => () => undefined, subscribeOutput: () => () => undefined, list: () => [] },
    initialMetrics: pending,
    initialMetricsReady: ready,
  };
  return { repl: new WebRepl(runtime as never), runtime };
}

test("a session opens with the pending estimate; the counted metrics are pushed when ready", async () => {
  let resolve!: (metrics: ContextMetrics) => void;
  const { repl, runtime } = replWith(new Promise(r => { resolve = r; }));
  const client = sse();
  await repl.subscribe(client.response as never);
  assert.equal(client.last("sync").status.metrics.estimatedInputTokens, 0, "opened without waiting for the count");
  assert.equal(client.last("sync").status.metrics.contextWindowTokens, 100_000);
  resolve(counted);
  await tick();
  const metrics = client.last("sync").status.metrics;
  assert.equal(metrics.estimatedInputTokens, 42_000);
  assert.equal(metrics.contextUsageRatio, 0.42);
  assert.equal(runtime.initialMetrics, counted, "later status resets start from the counted metrics");
  assert.equal(runtime.initialMetricsReady, undefined);
});

test("newer metrics (a turn started meanwhile) are never replaced by the late open count", async () => {
  let resolve!: (metrics: ContextMetrics) => void;
  const { repl } = replWith(new Promise(r => { resolve = r; }));
  const client = sse();
  await repl.subscribe(client.response as never);
  (repl as unknown as { handleEvent(event: unknown): void }).handleEvent({ type: "context.metrics", metrics: { ...counted, estimatedInputTokens: 50_000, contextUsageRatio: 0.5 } });
  resolve(counted);
  await tick();
  assert.equal(client.last("sync").status.metrics.estimatedInputTokens, 50_000);
});
