import assert from "node:assert/strict";
import test from "node:test";
import { parseReplCommand, pendingModelText, replSubmitRoute } from "../../src/repl/commands.js";
import { QueryEngine } from "../../src/core/query-engine.js";
import { ToolRegistry } from "../../src/tools/registry.js";
import { createTextMessage } from "../../src/types/messages.js";

test("Ink REPL: /model is a settings action while running (never queued, never wake input); other input keeps its routing", () => {
  assert.equal(replSubmitRoute(parseReplCommand("/model claude-opus-5-5"), true), "settings");
  assert.equal(replSubmitRoute(parseReplCommand("/model"), true), "settings");
  assert.equal(replSubmitRoute(parseReplCommand("/model high"), false), "settings");
  assert.equal(replSubmitRoute(parseReplCommand("hello"), true), "queue");
  assert.equal(replSubmitRoute(parseReplCommand("/new"), true), "run");
  assert.equal(replSubmitRoute(parseReplCommand("hello"), false), "run");
});

test("querying /model shows the pending switch and its checkpoint", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const engine = new QueryEngine({
    model: "gpt-5.6-luna", tools: new ToolRegistry(), session: { enabled: false },
    contextManager: { async build() { return { systemPrompt: "s", promptSections: [], userContext: {}, systemContext: { cwd: "w", platform: "win32" } }; } },
    modelGateway: { async *stream() { await gate; yield { type: "assistant_message", message: createTextMessage("assistant", "done") }; } },
  });
  assert.equal(pendingModelText(engine), undefined);
  const run = (async () => { for await (const _event of engine.sendUserText("go")) { /* drain */ } })();
  await new Promise(resolve => setTimeout(resolve, 50));
  await engine.updateSessionSettings({ model: "claude-opus-5-5" });
  assert.equal(pendingModelText(engine), "  Pending: claude-opus-5-5, applies at next_model_call");
  release(); await run;
  assert.equal(pendingModelText(engine), undefined);
});
