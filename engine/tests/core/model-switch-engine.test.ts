import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { QueryEngine, type QueryEngineOptions } from "../../src/core/query-engine.js";
import { buildAnthropicRequest, normalizeAnthropicObject } from "../../src/model/anthropic-mapper.js";
import { buildResponsesRequest } from "../../src/model/openai-responses-mapper.js";
import { buildChatRequest } from "../../src/model/openai-chat-mapper.js";
import { ModelAPIError } from "../../src/model/errors.js";
import type { ModelGateway, ModelRequest, ModelStreamEvent } from "../../src/model/model-gateway.js";
import type { Compactor } from "../../src/context/compaction.js";
import { createTextMessage, type Message, type MessageBlock } from "../../src/types/messages.js";
import type { AgentEvent } from "../../src/types/events.js";
import { ToolRegistry } from "../../src/tools/registry.js";
import type { TaskNotificationSource } from "../../src/core/query.js";
import { ModelSettingsStore } from "../../src/model/settings-store.js";
import { sessionModelIdentity } from "../../src/model/composition-runtime.js";

// Engine-level acceptance: a recording gateway assembles every request with the REAL target
// builder (Claude Messages / OpenAI Responses / OpenAI Chat, each ending in its validator).
const home = mkdtempSync(path.join(os.tmpdir(), "neo-switch-engine-"));
const previousHome = process.env.NEO_MODEL_CONFIG_DIR;
process.env.NEO_MODEL_CONFIG_DIR = home;
test.after(() => { if (previousHome === undefined) delete process.env.NEO_MODEL_CONFIG_DIR; else process.env.NEO_MODEL_CONFIG_DIR = previousHome; rmSync(home, { recursive: true, force: true }); });

const CLAUDE = "claude-opus-5-5", GPT = "gpt-5.6-luna";
type Wire = "anthropic" | "responses" | "chat";
interface Sent { wire: Wire; model: string; body: Record<string, unknown>; request: ModelRequest }
type Script = (request: ModelRequest, index: number) => AsyncIterable<ModelStreamEvent>;

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
const answer = (text: string): ModelStreamEvent[] => [{ type: "assistant_message", message: createTextMessage("assistant", text) }, { type: "response_completed", responseId: `r_${text}` }];
const toolCalls = (...calls: Array<{ id: string; input: unknown }>): ModelStreamEvent[] => [
  { type: "assistant_message", message: { ...createTextMessage("assistant", ""), blocks: [{ type: "text", text: "calling" }, ...calls.map(call => ({ type: "tool_use" as const, id: call.id, name: "probe",
    input: call.input && typeof call.input === "object" && !Array.isArray(call.input) ? { ...call.input, description: "Probe it" } : call.input }))] } },
  { type: "response_completed", responseId: "r_tools" },
];
async function* events(list: ModelStreamEvent[]) { yield* list; }

/** Records provider/model/body per request; a target builder rejection fails the request like a real adapter. */
function recordingGateway(script: Script, openaiWire: "responses" | "chat" = "responses") {
  const sent: Sent[] = [];
  const gateway: ModelGateway = {
    async *stream(request) {
      const model = request.model!;
      const wire: Wire = model.startsWith("claude-") ? "anthropic" : openaiWire;
      const body = wire === "anthropic" ? buildAnthropicRequest(request, { model }) : wire === "responses" ? buildResponsesRequest(request, { model }) : buildChatRequest(request, { model });
      sent.push({ wire, model, body, request });
      yield* script(request, sent.length - 1);
    },
  };
  return { gateway, sent };
}

function setup(script: Script, options: Partial<QueryEngineOptions> & { openaiWire?: "responses" | "chat" } = {}) {
  const { gateway, sent } = recordingGateway(script, options.openaiWire);
  const executions: Array<{ id: string; model?: string }> = [];
  const toolGates = new Map<string, Promise<void>>();
  const tools = new ToolRegistry();
  tools.register({
    name: "probe", description: "Probe", inputSchema: { type: "object", properties: { id: { type: "string" } } },
    metadata: { readOnly: true, concurrent: true, visible: true },
    async call(input, context) {
      const id = String((input as { id?: unknown }).id);
      executions.push({ id, model: context.options?.mainLoopModel });
      const wait = toolGates.get(id);
      if (wait) await new Promise<void>((resolve, reject) => {
        void wait.then(resolve);
        context.abortSignal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
      return { ok: true, output: `${id} done` };
    },
  });
  const engine = new QueryEngine({
    model: GPT, tools, session: { enabled: false }, modelGateway: gateway,
    compactor: { async compact(messages) { return { messages: [...messages], changed: false }; } },
    contextManager: { async build() { return { systemPrompt: "System prefix", promptSections: [], userContext: {}, systemContext: { cwd: "workspace", platform: "win32" } }; } },
    ...options,
  });
  return { engine, sent, executions, toolGates };
}

async function waitFor(condition: () => boolean) {
  for (let i = 0; !condition(); i += 1) {
    if (i > 400) throw new Error("condition not reached");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}
async function drain(stream: AsyncIterable<AgentEvent>) {
  const list: AgentEvent[] = [];
  for await (const event of stream) list.push(event);
  return list;
}
function assertNoErrors(list: AgentEvent[]) {
  const errors = list.filter(event => event.type === "error");
  assert.equal(errors.length, 0, errors.map(event => event.type === "error" ? event.error.message : "").join("\n"));
}
const userUtterances = (engine: QueryEngine) => engine.getHistoryMessages().filter(m => m.role === "user" && !m.isMeta)
  .map(m => m.blocks.flatMap(b => b.type === "text" ? [b.text] : []).join(""));
const turns = (sent: Sent) => sent.body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
const turnText = (turn: { content: Array<Record<string, unknown>> }) => turn.content.map(block => String(block.text ?? block.content ?? "")).join("\n");
const roles = (sent: Sent) => turns(sent).map(turn => turn.role);

test("plain alternating chat OpenAI ⇄ Claude: an idle switch is effective immediately and every request uses its model", async () => {
  for (const wire of ["responses", "chat"] as const) {
    const f = setup((_request, index) => events(answer(`answer ${index}`)), { openaiWire: wire });
    assertNoErrors(await drain(f.engine.sendUserText("one")));
    const before = JSON.stringify(f.engine.getHistoryMessages());
    assert.deepEqual(await f.engine.updateSessionSettings({ model: CLAUDE }), { deferred: false });
    assert.equal(f.engine.getModelSettings().model, CLAUDE);
    assert.equal(f.engine.getSettingsCheckpoint(), undefined);
    assertNoErrors(await drain(f.engine.sendUserText("two")));
    await f.engine.updateSessionSettings({ model: GPT });
    assertNoErrors(await drain(f.engine.sendUserText("three")));
    assert.deepEqual(f.sent.map(s => [s.wire, s.model]), [[wire, GPT], ["anthropic", CLAUDE], [wire, GPT]]);
    assert.equal(f.sent[2]!.request.previousResponseId, undefined);
    assert.ok(JSON.stringify(f.engine.getHistoryMessages()).startsWith(before.slice(0, -1)), "earlier canonical history unchanged");
    assert.deepEqual(userUtterances(f.engine), ["one", "two", "three"]);
  }
});

test("pure timer/system wake with no user message, both directions", async () => {
  const f = setup((_request, index) => events(answer(`answer ${index}`)));
  assertNoErrors(await drain(f.engine.sendUserText("watch the build")));
  await f.engine.updateSessionSettings({ model: CLAUDE });
  assertNoErrors(await drain(f.engine.systemWake({ source: "timer", agenda: "Check the nightly build" })));
  const claude = f.sent[1]!;
  assert.equal(claude.wire, "anthropic");
  assert.deepEqual(roles(claude).slice(-3), ["assistant", "user", "system"]);
  assert.match(turnText(turns(claude).at(-2)!), /^<runtime-event>[\s\S]*not written by the user[\s\S]*Check the nightly build/);
  await f.engine.updateSessionSettings({ model: GPT });
  assertNoErrors(await drain(f.engine.systemWake({ source: "timer", agenda: "Second alarm" })));
  assert.equal(f.sent[2]!.wire, "responses");
  assert.match(JSON.stringify(f.sent[2]!.body.input), /Check the nightly build[\s\S]*Second alarm/, "historical Claude-answered wake replays for OpenAI");
  await f.engine.updateSessionSettings({ model: CLAUDE });
  assertNoErrors(await drain(f.engine.sendUserText("and now?")));
  assert.equal(f.sent[3]!.wire, "anthropic", "historical wakes in the middle stay valid for Claude");
  assert.deepEqual(userUtterances(f.engine), ["watch the build", "and now?"], "no user utterance fabricated");
});

test("subagent wake with notifications and with none, after switching to Claude", async () => {
  let pending = [{ taskId: "t1", agentId: "worker", status: "completed", type: "agent", content: "worker finished", runGeneration: 1 }];
  const source: TaskNotificationSource = { collectUnnotifiedCompletions: () => pending, markNotified: () => { pending = []; } };
  const f = setup((_request, index) => events(answer(`answer ${index}`)), { taskNotificationSource: source });
  pending = [];
  assertNoErrors(await drain(f.engine.sendUserText("delegate it")));
  await f.engine.updateSessionSettings({ model: CLAUDE });
  pending = [{ taskId: "t1", agentId: "worker", status: "completed", type: "agent", content: "worker finished", runGeneration: 1 }];
  assertNoErrors(await drain(f.engine.wakeForTaskNotifications()));
  assert.match(turnText(turns(f.sent[1]!).at(-2)!), /task-notification[\s\S]*worker finished/);
  assertNoErrors(await drain(f.engine.wakeForTaskNotifications()));
  assert.match(turnText(turns(f.sent[2]!).at(-2)!), /^<runtime-event>[\s\S]*subagentWake/);
  assert.deepEqual(f.sent.map(s => s.model), [GPT, CLAUDE, CLAUDE]);
});

test("pause during streaming → switch while the stop settles → applies at settle; continue uses the new model with recovery intent", async () => {
  const opened = gate();
  const f = setup(async function* (request, index) {
    if (index === 0) {
      yield { type: "assistant_delta", text: "half an answ", displayChannel: "visible" };
      opened.release();
      await new Promise<void>(resolve => request.cancellation?.addEventListener("abort", () => resolve(), { once: true }));
      return;
    }
    yield* answer("resumed");
  });
  const controller = new AbortController();
  const run = drain(f.engine.sendUserText("explain", { abortSignal: controller.signal }));
  await opened.promise;
  f.engine.markExecutionPaused();
  controller.abort();
  assert.deepEqual(await f.engine.updateSessionSettings({ model: CLAUDE }), { deferred: true }, "stop still settling");
  assert.equal(f.engine.getSettingsCheckpoint(), "stop_settled");
  assert.equal(f.engine.getModelSettings().model, GPT, "effective model unchanged until the checkpoint");
  await run;
  assert.equal(f.engine.getModelSettings().model, CLAUDE);
  assert.deepEqual(f.engine.getPendingSessionSettings(), {});
  assert.equal(f.engine.getExecutionState()?.status, "paused");
  assertNoErrors(await drain(f.engine.continueExecution()));
  const claude = f.sent[1]!;
  assert.equal(claude.model, CLAUDE);
  const wire = JSON.stringify(claude.body);
  assert.match(wire, /The user paused the previous run/);
  assert.match(wire, /Continue the unfinished task/);
  assert.match(wire, /Interrupted assistant output \(quoted\):\\nhalf an answ/);
  assert.deepEqual(userUtterances(f.engine), ["explain"]);
});

test("stop during streaming → switch after the stop settled is immediate; next send uses the new model", async () => {
  for (const [from, to] of [[GPT, CLAUDE], [CLAUDE, GPT]] as const) {
    const opened = gate();
    const f = setup(async function* (request, index) {
      if (index === 0) {
        opened.release();
        await new Promise<void>(resolve => request.cancellation?.addEventListener("abort", () => resolve(), { once: true }));
        return;
      }
      yield* answer("after stop");
    }, { model: from });
    const controller = new AbortController();
    const run = drain(f.engine.sendUserText("go", { abortSignal: controller.signal }));
    await opened.promise;
    controller.abort();
    await run;
    f.engine.markExecutionStopped();
    assert.deepEqual(await f.engine.updateSessionSettings({ model: to }), { deferred: false });
    assert.equal(f.engine.getModelSettings().model, to);
    assertNoErrors(await drain(f.engine.sendUserText("next")));
    assert.deepEqual(f.sent.map(s => s.model), [from, to]);
  }
});

test("stop during a parallel tool batch → switch applies once results are paired at settle; no tool re-executes", async () => {
  for (const [from, to] of [[GPT, CLAUDE], [CLAUDE, GPT]] as const) {
    const toolsRunning = gate();
    const f = setup((_request, index) => events(index === 0 ? toolCalls({ id: "fast", input: { id: "fast" } }, { id: "slow", input: { id: "slow" } }) : answer("summary")), { model: from });
    f.toolGates.set("slow", new Promise<void>(() => undefined));
    const controller = new AbortController();
    const run = drain(f.engine.sendUserText("run both", { abortSignal: controller.signal }));
    await waitFor(() => f.executions.length === 2);
    toolsRunning.release();
    assert.deepEqual(await f.engine.updateSessionSettings({ model: to }), { deferred: true });
    assert.equal(f.engine.getSettingsCheckpoint(), "next_model_call");
    controller.abort();
    await run;
    f.engine.markExecutionStopped();
    assert.equal(f.engine.getModelSettings().model, to, "applied at the settle checkpoint");
    assertNoErrors(await drain(f.engine.sendUserText("what finished?")));
    assert.deepEqual(f.sent.map(s => s.model), [from, to]);
    const wire = JSON.stringify(f.sent[1]!.body);
    assert.match(wire, /fast done/);
    assert.match(wire, /did not have a recorded result/);
    assert.deepEqual(f.executions.map(e => e.id).sort(), ["fast", "slow"], "each tool started exactly once; nothing re-run");
  }
});

test("switch while running: the in-flight stream and its whole tool batch keep the old snapshot; the next call uses the new model", async () => {
  const opened = gate(), resume = gate();
  const f = setup(async function* (_request, index) {
    if (index === 0) { opened.release(); await resume.promise; yield* toolCalls({ id: "a", input: { id: "a" } }, { id: "b", input: { id: "b" } }); return; }
    yield* answer("done");
  });
  const run = drain(f.engine.sendUserText("do it"));
  await opened.promise;
  assert.deepEqual(await f.engine.updateSessionSettings({ model: CLAUDE }), { deferred: true });
  assert.deepEqual(f.engine.getPendingSessionSettings().model, CLAUDE);
  assert.equal(f.engine.getModelSettings().model, GPT);
  resume.release();
  assertNoErrors(await run);
  assert.deepEqual(f.sent.map(s => s.model), [GPT, CLAUDE]);
  assert.deepEqual(f.executions, [{ id: "a", model: GPT }, { id: "b", model: GPT }]);
  assert.deepEqual(roles(f.sent[1]!).slice(-3), ["assistant", "user", "system"], "tool results then runtime time");
});

test("queued input (yield after the turn) + switch: the queued run uses the new model", async () => {
  const opened = gate(), resume = gate();
  let queued = false;
  const f = setup(async function* (_request, index) {
    if (index === 0) { opened.release(); await resume.promise; yield* toolCalls({ id: "a", input: { id: "a" } }); return; }
    yield* answer("queued handled");
  });
  const run = drain(f.engine.sendUserText("first", { stopAfterTurn: () => queued }));
  await opened.promise;
  queued = true;
  await f.engine.updateSessionSettings({ model: CLAUDE });
  resume.release();
  const list = await run;
  assert.ok(list.some(event => event.type === "terminal" && event.reason === "turn_yielded"));
  assert.equal(f.engine.getModelSettings().model, CLAUDE);
  assertNoErrors(await drain(f.engine.sendUserText("queued message")));
  assert.deepEqual(f.sent.map(s => s.model), [GPT, CLAUDE]);
  assert.deepEqual(f.executions.map(e => e.id), ["a"]);
});

test("max_output_tokens continuation + switch: the continuation intent survives as a persisted runtime request", async () => {
  for (const [from, to] of [[GPT, CLAUDE], [CLAUDE, GPT]] as const) {
    const opened = gate(), resume = gate();
    const f = setup(async function* (_request, index) {
      if (index === 0) {
        opened.release(); await resume.promise;
        yield { type: "assistant_message", message: createTextMessage("assistant", "PARTIAL ESSAY") };
        yield { type: "response_incomplete", responseId: "r_partial", reason: "max_output_tokens" };
        return;
      }
      yield* answer("rest of essay");
    }, { model: from });
    const run = drain(f.engine.sendUserText("write an essay"));
    await opened.promise;
    await f.engine.updateSessionSettings({ model: to });
    resume.release();
    assertNoErrors(await run);
    assert.deepEqual(f.sent.map(s => s.model), [from, to]);
    const wire = JSON.stringify(f.sent[1]!.body);
    assert.match(wire, /PARTIAL ESSAY/);
    assert.match(wire, /Continue from the exact point where it stopped/);
    if (to === CLAUDE) assert.match(turnText(turns(f.sent[1]!).at(-2)!), /^<runtime-event>[\s\S]*Continue from the exact point/);
    assert.ok(f.engine.getHistoryMessages().some(m => m.metadata?.runtimeRequestContext && /Continue from the exact point/.test(JSON.stringify(m.blocks))));
    assert.deepEqual(userUtterances(f.engine), ["write an essay"], "the continuation is not a user utterance");
  }
});

test("all-invalid tool-args batch + switch: quoted, anchored, never executed", async () => {
  for (const [from, to] of [[GPT, CLAUDE], [CLAUDE, GPT]] as const) {
    const opened = gate(), resume = gate();
    const f = setup(async function* (_request, index) {
      if (index === 0) { opened.release(); await resume.promise; yield* toolCalls({ id: "bad", input: [] }); return; }
      yield* answer("recovered");
    }, { model: from });
    const run = drain(f.engine.sendUserText("probe"));
    await opened.promise;
    await f.engine.updateSessionSettings({ model: to });
    resume.release();
    assertNoErrors(await run);
    assert.deepEqual(f.sent.map(s => s.model), [from, to]);
    assert.equal(f.executions.length, 0, "the invalid call never executes");
    const wire = JSON.stringify(f.sent[1]!.body);
    assert.match(wire, /non-object arguments, quoted only, do not re-execute/);
    assert.match(wire, /recorded status: failure/);
    if (to === CLAUDE) assert.deepEqual(roles(f.sent[1]!).slice(-3), ["assistant", "user", "system"]);
  }
});

test("idle manual compaction: a switch during the write is pending, applies after commit (and after a clean abort); compaction intact", async () => {
  for (const abort of [false, true]) {
    const started = gate(), finish = gate();
    const compactor: Compactor = {
      async compact(messages) { return { messages: [...messages], changed: false }; },
      async manualCompact(_messages, budget) {
        budget?.onCompactionStart?.("manualcompact");
        started.release();
        await new Promise<void>((resolve, reject) => { void finish.promise.then(resolve); budget?.abortSignal?.addEventListener("abort", () => reject(budget.abortSignal!.reason), { once: true }); });
        return { messages: [createTextMessage("user", "COMPACTED CHECKPOINT")], changed: true, reason: "manualcompact", summary: "checkpoint" };
      },
    };
    const f = setup((_request, index) => events(answer(`answer ${index}`)), { compactor });
    assertNoErrors(await drain(f.engine.sendUserText("old context")));
    const history = JSON.stringify(f.engine.getHistoryMessages());
    const controller = new AbortController();
    const compaction = f.engine.updateSessionSettings({ compact: true }, { abortSignal: controller.signal });
    await started.promise;
    assert.deepEqual(await f.engine.updateSessionSettings({ model: CLAUDE }), { deferred: true });
    assert.equal(f.engine.getSettingsCheckpoint(), "compaction_settled");
    assert.equal(f.engine.getModelSettings().model, GPT);
    if (abort) controller.abort(new Error("stopped")); else finish.release();
    await compaction.catch(() => undefined);
    assert.equal(f.engine.getModelSettings().model, CLAUDE);
    assert.deepEqual(f.engine.getPendingSessionSettings(), {});
    if (abort) assert.equal(JSON.stringify(f.engine.getHistoryMessages()), history, "aborted compaction leaves history untouched");
    else assert.match(JSON.stringify(f.engine.getHistoryMessages()), /COMPACTED CHECKPOINT/);
    // An aborted compaction is redone (not resumed half-way) before the next request, on its own compactor.
    finish.release();
    assertNoErrors(await drain(f.engine.sendUserText("after")));
    assert.equal(f.sent.at(-1)!.model, CLAUDE);
    assert.match(JSON.stringify(f.sent.at(-1)!.body), /COMPACTED CHECKPOINT/);
  }
});

test("auto compaction inside a run + stop + switch: compaction is not committed half-way; the switch applies when the run settles", async () => {
  const started = gate();
  let calls = 0;
  const compactor: Compactor = {
    async compact(messages, budget) {
      calls += 1;
      if (calls !== 2) return { messages: [...messages], changed: false };
      budget?.onCompactionStart?.("autocompact");
      started.release();
      await new Promise<void>((_resolve, reject) => budget?.abortSignal?.addEventListener("abort", () => reject(budget.abortSignal!.reason), { once: true }));
      return { messages: [...messages], changed: false };
    },
  };
  const f = setup((_request, index) => events(answer(`answer ${index}`)), { compactor });
  assertNoErrors(await drain(f.engine.sendUserText("first")));
  const history = JSON.stringify(f.engine.getHistoryMessages());
  const controller = new AbortController();
  const run = drain(f.engine.sendUserText("second", { abortSignal: controller.signal }));
  await started.promise;
  assert.deepEqual(await f.engine.updateSessionSettings({ model: CLAUDE }), { deferred: true });
  controller.abort(new Error("stop"));
  await run;
  assert.equal(f.engine.getModelSettings().model, CLAUDE);
  assert.ok(JSON.stringify(f.engine.getHistoryMessages()).startsWith(history.slice(0, -1)), "no partial compaction committed");
  assert.equal(f.sent.length, 1, "the stopped run never reached its model call");
  assertNoErrors(await drain(f.engine.sendUserText("third")));
  assert.equal(f.sent.at(-1)!.model, CLAUDE);
});

test("manual compaction at a running turn boundary: a switch during that compaction applies right after it commits", async () => {
  const opened = gate(), resume = gate(), compacting = gate(), finish = gate();
  const compactor: Compactor = {
    async compact(messages) { return { messages: [...messages], changed: false }; },
    async manualCompact() {
      compacting.release(); await finish.promise;
      return { messages: [createTextMessage("user", "COMPACTED CHECKPOINT")], changed: true, reason: "manualcompact", summary: "checkpoint" };
    },
  };
  const f = setup(async function* (_request, index) {
    if (index === 0) { opened.release(); await resume.promise; yield* toolCalls({ id: "a", input: { id: "a" } }); return; }
    yield* answer("after compaction");
  }, { compactor });
  const run = drain(f.engine.sendUserText("long task"));
  await opened.promise;
  await f.engine.updateSessionSettings({ compact: true });
  resume.release();
  await compacting.promise;
  assert.deepEqual(await f.engine.updateSessionSettings({ model: CLAUDE }), { deferred: true });
  finish.release();
  assertNoErrors(await run);
  assert.deepEqual(f.sent.map(s => s.model), [GPT, CLAUDE]);
  assert.match(JSON.stringify(f.sent[1]!.body), /COMPACTED CHECKPOINT/);
});

test("reactive compaction + switch during it: the retried request uses the new model", async () => {
  const compacting = gate(), finish = gate();
  const compactor: Compactor = {
    async compact(messages) { return { messages: [...messages], changed: false }; },
    async reactiveCompact() {
      compacting.release(); await finish.promise;
      return { messages: [createTextMessage("user", "REACTIVE CHECKPOINT")], changed: true, reason: "reactive_compact", summary: "checkpoint" };
    },
  };
  const f = setup(async function* (_request, index) {
    if (index === 0) throw new ModelAPIError({ provider: "openai", category: "context_length", message: "prompt is too long" });
    yield* answer("fits now");
  }, { compactor });
  const run = drain(f.engine.sendUserText("huge"));
  await compacting.promise;
  await f.engine.updateSessionSettings({ model: CLAUDE });
  finish.release();
  assertNoErrors(await run);
  assert.deepEqual(f.sent.map(s => s.model), [GPT, CLAUDE]);
  assert.match(JSON.stringify(f.sent[1]!.body), /REACTIVE CHECKPOINT/);
});

test("session reload/restart after a switch restores the effective model; history stays valid for it", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "neo-switch-session-"));
  try {
    const first = setup((_request, index) => events(answer(`answer ${index}`)), { session: { enabled: true, rootDir: root, resume: false } });
    assertNoErrors(await drain(first.engine.sendUserText("before switch")));
    await first.engine.updateSessionSettings({ model: CLAUDE, reasoning: { effort: "high" } });
    const session = first.engine.snapshot().session!;
    await first.engine.settleSessionWrites();
    assert.match(readFileSync(session.transcriptPath, "utf8"), /"type":"session-model"/);
    const restarted = setup((_request, index) => events(answer(`reloaded ${index}`)), { model: GPT, session: { enabled: true, rootDir: root, sessionId: session.sessionId, resume: true } });
    await restarted.engine.initialize();
    assert.deepEqual(restarted.engine.getModelSettings(), { model: CLAUDE, reasoning: { effort: "high" } });
    assertNoErrors(await drain(restarted.engine.sendUserText("after reload")));
    assert.equal(restarted.sent[0]!.model, CLAUDE);
    assert.match(JSON.stringify(restarted.sent[0]!.body), /before switch[\s\S]*after reload/);
    // A provider binding keeps the session's model while it is still served, else adopts (and records) the default.
    restarted.engine.setModelProvider({ modelGateway: recordingGateway(() => events([])).gateway, model: GPT, keepSessionModel: () => true });
    assert.equal(restarted.engine.getModelSettings().model, CLAUDE);
    restarted.engine.setModelProvider({ modelGateway: recordingGateway(() => events([])).gateway, model: GPT, keepSessionModel: () => false });
    assert.equal(restarted.engine.getModelSettings().model, GPT);
    await restarted.engine.settleSessionWrites();
    const again = setup(() => events([]), { model: CLAUDE, session: { enabled: true, rootDir: root, sessionId: session.sessionId, resume: true } });
    await again.engine.initialize();
    assert.equal(again.engine.getModelSettings().model, GPT);
    await again.engine.settleSessionWrites();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Claude-originated tool history (with signed thinking) replays for OpenAI Chat and Responses without provider-private state", async () => {
  for (const wire of ["responses", "chat"] as const) {
    const f = setup(async function* (_request, index) {
      if (index === 0) {
        const blocks: MessageBlock[] = [{ type: "thinking", text: "private", signature: "SIG" }, { type: "text", text: "checking" }, { type: "tool_use", id: "toolu_1", name: "probe", input: { id: "x", description: "Probe it" } }];
        yield { type: "assistant_message", message: { ...createTextMessage("assistant", ""), blocks, metadata: { anthropicReplay: { model: CLAUDE, content: [{ type: "thinking", thinking: "private", signature: "SIG" }], fingerprint: "f" } } } as Message };
        yield { type: "response_completed", responseId: "msg_1" };
        return;
      }
      yield* answer(`answer ${index}`);
    }, { model: CLAUDE, openaiWire: wire });
    assertNoErrors(await drain(f.engine.sendUserText("check")));
    await f.engine.updateSessionSettings({ model: GPT });
    assertNoErrors(await drain(f.engine.sendUserText("now on gpt")));
    const body = JSON.stringify(f.sent.at(-1)!.body);
    assert.equal(f.sent.at(-1)!.wire, wire);
    assert.doesNotMatch(body, /SIG|private|previous_response_id/);
    assert.match(body, /toolu_1/);
    assert.match(body, /x done/);
  }
});

test("auto compaction commits with a switch accepted during it: the same turn's request already uses the new model (no stop)", async () => {
  const started = gate(), finish = gate();
  let calls = 0;
  const compactor: Compactor = {
    async compact(messages, budget) {
      calls += 1;
      if (calls !== 2) return { messages: [...messages], changed: false };
      budget?.onCompactionStart?.("autocompact");
      started.release(); await finish.promise;
      return { messages: [createTextMessage("user", "AUTO CHECKPOINT")], changed: true, reason: "autocompact", summary: "checkpoint" };
    },
  };
  const f = setup((_request, index) => events(answer(`answer ${index}`)), { compactor });
  assertNoErrors(await drain(f.engine.sendUserText("first")));
  const run = drain(f.engine.sendUserText("second"));
  await started.promise;
  assert.deepEqual(await f.engine.updateSessionSettings({ model: CLAUDE }), { deferred: true });
  finish.release();
  assertNoErrors(await run);
  assert.deepEqual(f.sent.map(s => s.model), [GPT, CLAUDE], "the request after the compaction commit uses the switched model");
  assert.match(JSON.stringify(f.sent[1]!.body), /AUTO CHECKPOINT/);
  // The switched model's budget is judged against the committed result (call 3, unchanged); nothing is committed twice.
  assert.equal(calls, 3);
  assert.equal(f.engine.getHistoryMessages().filter(m => /AUTO CHECKPOINT/.test(JSON.stringify(m.blocks))).length, 1);
});

test("an accepted switch survives a restart before it settles: the resumed session starts with it", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "neo-switch-pending-"));
  const opened = gate(), resume = gate();
  try {
    const first = setup(async function* (_request, index) {
      if (index === 0) { opened.release(); await resume.promise; }
      yield* answer("late");
    }, { session: { enabled: true, rootDir: root, resume: false } });
    const run = drain(first.engine.sendUserText("long task"));
    await opened.promise;
    assert.deepEqual(await first.engine.updateSessionSettings({ model: CLAUDE }), { deferred: true });
    // The process ends here (no settle); a new runtime reopens the transcript.
    const restarted = setup(() => events(answer("after restart")), { session: { enabled: true, rootDir: root, sessionId: first.engine.snapshot().session!.sessionId, resume: true } });
    await restarted.engine.initialize();
    assert.equal(restarted.engine.getModelSettings().model, CLAUDE);
    assert.deepEqual(restarted.engine.getPendingSessionSettings(), {});
    assertNoErrors(await drain(restarted.engine.sendUserText("continue")));
    assert.equal(restarted.sent[0]!.model, CLAUDE);
    resume.release(); await run;
    await restarted.engine.settleSessionWrites(); await first.engine.settleSessionWrites();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("env-only: another session starts from the default; a restored model the configuration cannot serve falls back to it", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "neo-switch-default-"));
  try {
    const f = setup(() => events(answer("ok")), { model: GPT, session: { enabled: true, rootDir: root, resume: false } });
    await f.engine.initialize();
    await f.engine.updateSessionSettings({ model: "gpt-5.6-sol" });
    const sessionA = f.engine.snapshot().session!.sessionId;
    const fresh = f.engine.forkForSession(undefined, false);
    await fresh.initialize();
    assert.equal(fresh.getModelSettings().model, GPT, "a new session does not inherit session A's switch");
    const resumed = f.engine.forkForSession(sessionA, true);
    await resumed.initialize();
    assert.equal(resumed.getModelSettings().model, "gpt-5.6-sol");
    await f.engine.updateSessionSettings({ model: CLAUDE });
    await Promise.all([f.engine.settleSessionWrites(), fresh.settleSessionWrites(), resumed.settleSessionWrites()]);
    // The provider changed (OpenAI only now): the recorded Claude model cannot be served.
    const openaiOnly = setup(() => events([]), { model: GPT, canServeModel: (_engine, model) => !model.startsWith("claude-"), session: { enabled: true, rootDir: root, sessionId: sessionA, resume: true } });
    await openaiOnly.engine.initialize();
    assert.equal(openaiOnly.engine.getModelSettings().model, GPT);
    await openaiOnly.engine.settleSessionWrites();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const [from, to] of [[GPT, CLAUDE], [CLAUDE, GPT]] as const) for (const timing of ["context-build", "unchanged-compaction", "after-preparing-events"] as const) {
  test(`commit boundary (${timing}) ${from} → ${to}: the next real request uses the switched model; nothing is compacted, delivered, recorded or ACKed twice`, async () => {
    const entered = gate(), hold = gate();
    let held = false, compactions = 0, acks = 0;
    const wait = async () => { if (held) return; held = true; entered.release(); await hold.promise; };
    let pending = [{ taskId: "t1", agentId: "worker", status: "completed", type: "agent", content: "worker finished", runGeneration: 1 }];
    const f = setup((_request, index) => events(answer(`answer ${index}`)), {
      model: from,
      taskNotificationSource: { collectUnnotifiedCompletions: () => pending, markNotified: () => { acks += 1; pending = []; } },
      contextManager: { async build() { if (timing === "context-build") await wait(); return { systemPrompt: "System prefix", promptSections: [], userContext: {}, systemContext: { cwd: "workspace", platform: "win32" } }; } },
      compactor: { async compact(messages) { compactions += 1; if (timing === "unchanged-compaction") await wait(); return { messages: [...messages], changed: false }; } },
    });
    const list: AgentEvent[] = [];
    const run = (async () => {
      for await (const event of f.engine.systemWake({ source: "timer", agenda: "Nightly check" })) {
        list.push(event);
        if (timing === "after-preparing-events" && event.type === "context.metrics") await wait();
      }
    })();
    await entered.promise;
    assert.equal(f.sent.length, 0);
    assert.deepEqual(await f.engine.updateSessionSettings({ model: to }), { deferred: true });
    hold.release(); await run;
    assertNoErrors(list);
    assert.deepEqual(f.sent.map(s => s.model), [to], "no request with the old model");
    const history = f.engine.getHistoryMessages();
    assert.equal(history.filter(m => m.metadata?.runtimeTime).length, 1);
    assert.equal(history.filter(m => m.metadata?.runtimeRequestContext).length, 1);
    assert.equal(history.filter(m => m.metadata?.taskNotification).length, 1);
    assert.equal(acks, 1);
    assert.equal(compactions, 2, "the budget is judged again for the switched model (an unchanged check, nothing committed)");
    const wire = JSON.stringify(f.sent[0]!.body);
    assert.match(wire, /Nightly check/);
    assert.match(wire, /worker finished/);
  });
}

const signedClaude = (signature: string) => events([...normalizeAnthropicObject({ type: "message", id: `msg_${signature}`, stop_reason: "end_turn", usage: {},
  content: [{ type: "thinking", thinking: "private reasoning", signature }, { type: "redacted_thinking", data: `OPAQUE_${signature}` }, { type: "text", text: "visible claude answer" }] }, CLAUDE)]);

test("provider epoch: switching away and back (idle, aborted before output, after restart) never replays pre-switch signed/redacted thinking", async () => {
  for (const scenario of ["idle-round-trip", "interrupted-no-output", "switched-resume"] as const) {
    const root = mkdtempSync(path.join(os.tmpdir(), "neo-switch-epoch-"));
    try {
      const opened = gate();
      const script: Script = async function* (request, index) {
        if (index === 0) { yield* signedClaude("SIG_OLD"); return; }
        if (scenario === "interrupted-no-output" && request.model === GPT) {
          opened.release();
          await new Promise<void>(resolve => request.cancellation?.addEventListener("abort", () => resolve(), { once: true }));
          return;
        }
        yield* answer(`answer ${index}`);
      };
      const session = { enabled: true, rootDir: root, resume: false };
      let f = setup(script, { model: CLAUDE, session });
      assertNoErrors(await drain(f.engine.sendUserText("first")));
      await f.engine.updateSessionSettings({ model: GPT });
      if (scenario === "interrupted-no-output") {
        const controller = new AbortController();
        const run = drain(f.engine.sendUserText("stop me", { abortSignal: controller.signal }));
        await opened.promise; controller.abort(); await run; f.engine.markExecutionStopped();
      }
      await f.engine.updateSessionSettings({ model: CLAUDE });
      if (scenario === "switched-resume") {
        await f.engine.settleSessionWrites();
        const resumed = setup(script, { model: CLAUDE, session: { ...session, sessionId: f.engine.snapshot().session!.sessionId, resume: true } });
        resumed.sent.push(...f.sent);
        f = resumed;
      }
      assertNoErrors(await drain(f.engine.sendUserText("back on claude")));
      const wire = JSON.stringify(f.sent.at(-1)!.body);
      assert.equal(f.sent.at(-1)!.model, CLAUDE);
      assert.doesNotMatch(wire, /SIG_OLD|OPAQUE_SIG_OLD/, scenario);
      assert.match(wire, /visible claude answer/, `${scenario}: visible content is kept`);
      await f.engine.settleSessionWrites();
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test("provider epoch: same model continues across restart, equivalent rebind and a cancelled pending switch; a connection identity change ends it", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "neo-switch-epoch-keep-"));
  try {
    const identity = "conn-a|https://a.example|anthropic";
    const opened = gate(), resume = gate();
    const script: Script = async function* (_request, index) {
      if (index === 0) { yield* signedClaude("SIG_KEEP"); return; }
      if (index === 1) { opened.release(); await resume.promise; }
      yield* answer(`answer ${index}`);
    };
    const session = { enabled: true, rootDir: root, resume: false };
    const f = setup(script, { model: CLAUDE, session, modelIdentity: () => identity });
    assertNoErrors(await drain(f.engine.sendUserText("first")));
    // A switch requested and withdrawn before it took effect is not an epoch change; it settles its record.
    const run = drain(f.engine.sendUserText("second"));
    await opened.promise;
    await f.engine.updateSessionSettings({ model: GPT });
    await f.engine.updateSessionSettings({ model: CLAUDE });
    resume.release(); assertNoErrors(await run);
    assert.match(JSON.stringify(f.sent[1]!.body), /SIG_KEEP/);
    await f.engine.settleSessionWrites();
    const records = readFileSync(f.engine.snapshot().session!.transcriptPath, "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(entry => entry.type === "session-model");
    assert.deepEqual(records.at(-1).model, { model: CLAUDE }, "the withdrawn request ends with a settled record");
    assert.doesNotMatch(readFileSync(f.engine.snapshot().session!.transcriptPath, "utf8"), /conn-a|a\.example/, "connection identity is stored hashed");
    // Equivalent rebind (new gateway instance, same connection identity) before the restart.
    f.engine.setModelProvider({ modelGateway: recordingGateway(script).gateway, model: CLAUDE, identity: () => identity });
    await f.engine.settleSessionWrites();
    const sessionId = f.engine.snapshot().session!.sessionId;
    const resumed = setup(script, { model: CLAUDE, modelIdentity: () => identity, session: { ...session, sessionId, resume: true } });
    resumed.sent.push(...f.sent);
    assertNoErrors(await drain(resumed.engine.sendUserText("after restart")));
    assert.match(JSON.stringify(resumed.sent.at(-1)!.body), /SIG_KEEP/, "same model and connection after restart keep replay");
    const other = recordingGateway(script);
    resumed.engine.setModelProvider({ modelGateway: other.gateway, model: CLAUDE, identity: () => "conn-b|https://b.example|anthropic" });
    assertNoErrors(await drain(resumed.engine.sendUserText("other backend")));
    assert.doesNotMatch(JSON.stringify(other.sent.at(-1)!.body), /SIG_KEEP/, "another backend for the same model starts a new epoch");
    assert.match(JSON.stringify(other.sent.at(-1)!.body), /visible claude answer/);
    await resumed.engine.settleSessionWrites();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("provider epoch covers every outbound request: another connection's count, main and summary requests get visible content only; the same connection keeps replay", async () => {
  for (const mode of ["count-main", "summary"] as const) {
    const bodies: Array<{ tag: string; kind: string; wire: string }> = [];
    const endpoint = (tag: string): ModelGateway => ({
      async countInputTokens(request) { bodies.push({ tag, kind: "count", wire: JSON.stringify(buildAnthropicRequest(request, { model: request.model ?? CLAUDE })) }); return 100; },
      async *stream(request) {
        bodies.push({ tag, kind: request.queryOrigin === "compact" ? "summary" : "main", wire: JSON.stringify(buildAnthropicRequest(request, { model: request.model ?? CLAUDE })) });
        yield* tag === "X" ? signedClaude("SIG_X") : events(answer("checkpoint summary"));
      },
    });
    const f = setup(() => events([]), { model: CLAUDE, modelGateway: endpoint("X"), modelIdentity: () => "conn-x|http://x|anthropic", compactor: undefined });
    assertNoErrors(await drain(f.engine.sendUserText("first")));
    assertNoErrors(await drain(f.engine.sendUserText("second")));
    const sameConnection = bodies.filter(body => body.tag === "X" && body.wire.includes("second"));
    assert.deepEqual(sameConnection.map(body => body.kind), ["count", "main"]);
    for (const body of sameConnection) assert.match(body.wire, /SIG_X[\s\S]*OPAQUE_SIG_X/, `same connection ${body.kind} keeps replay`);
    f.engine.setModelProvider({ modelGateway: endpoint("Y"), model: CLAUDE, identity: () => "conn-y|http://y|anthropic" });
    if (mode === "summary") await f.engine.compact();
    else assertNoErrors(await drain(f.engine.sendUserText("third")));
    const other = bodies.filter(body => body.tag === "Y");
    assert.deepEqual(other.map(body => body.kind), mode === "summary" ? ["summary"] : ["count", "main"]);
    for (const body of other) {
      assert.doesNotMatch(body.wire, /SIG_X|OPAQUE_SIG_X/, `${mode}: ${body.kind}`);
      assert.match(body.wire, /visible claude answer/);
    }
  }
});

test("late switch large → small window: the main request equals one prepared with the new model from the start", async () => {
  const run = async (late: boolean) => {
    const sent: ModelRequest[] = [], counted: string[] = [], compactions: string[] = [];
    const tools = new ToolRegistry();
    tools.register({ name: "only_small", description: "Small", inputSchema: { type: "object" }, metadata: { readOnly: true, concurrent: true, visible: true }, isEnabled: context => context?.options?.mainLoopModel === GPT, async call() { return { ok: true, output: "ok" }; } });
    const engine = new QueryEngine({
      model: CLAUDE, session: { enabled: false }, tools,
      contextManager: { async build(input) { const model = input.toolUseContext?.options?.mainLoopModel; return { systemPrompt: `prompt for ${model}`, promptSections: [], userContext: { projectMemory: `user context for ${model}` }, systemContext: { cwd: `system context for ${model}`, platform: "win32" } }; } },
      modelGateway: {
        async countInputTokens(request) { counted.push(request.model!); return 300_000; },
        async *stream(request) { sent.push(request); yield* answer(request.queryOrigin === "compact" ? "checkpoint summary" : "ok"); },
      },
    });
    if (!late) await engine.updateSessionSettings({ model: GPT });
    let armed = false;
    for await (const event of engine.sendUserText("a long history")) {
      if (event.type === "error") throw event.error;
      if (event.type === "context.compacted") compactions.push(event.compaction.reason);
      // Last moment: preparation for the large window is complete, the provider request not yet sent.
      if (late && event.type === "context.metrics" && !armed) { armed = true; assert.deepEqual(await engine.updateSessionSettings({ model: GPT }), { deferred: true }); }
    }
    const main = sent.filter(request => request.queryOrigin !== "compact");
    assert.equal(main.length, 1);
    const request = main[0]!;
    assert.ok(request.providerEpoch);
    return {
      compactions, lastCount: counted.at(-1), model: request.model, systemPrompt: request.systemPrompt, tools: request.tools.map(tool => tool.name),
      messages: request.messages.filter(message => !message.metadata?.runtimeTime).map(message => [message.role, message.blocks.map(block => block.type === "text" ? block.text : block.type).join("|")]),
    };
  };
  const before = await run(false), late = await run(true);
  assert.equal(before.model, GPT);
  assert.deepEqual(before.compactions, ["autocompact"], "the small window needs a compaction");
  assert.deepEqual([before.lastCount, before.systemPrompt, before.tools], [GPT, `prompt for ${GPT}`, ["only_small"]]);
  assert.match(JSON.stringify(before.messages), new RegExp(`context for ${GPT}`));
  assert.doesNotMatch(JSON.stringify(before.messages), new RegExp(`context for ${CLAUDE}`));
  assert.deepEqual(late, before);
});

for (const timing of ["during-delivery", "after-calling-model"] as const) {
  test(`late switch (${timing}) with history and a real compaction: this request's committed inputs are sent exactly once and stay in history`, async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "neo-switch-delivery-"));
    try {
      let ready = false, acks = 0, large = true;
      const sent: Array<{ origin?: string; model?: string; request: ModelRequest; wire: string }> = [];
      const options = (resume: boolean, sessionId?: string): QueryEngineOptions => ({
        model: CLAUDE, tools: new ToolRegistry(), session: { enabled: true, rootDir: root, resume, sessionId },
        taskNotificationSource: { collectUnnotifiedCompletions: () => ready && !acks ? [{ taskId: "t1", agentId: "worker", status: "completed", type: "agent", content: "RESULT_T123", runGeneration: 1 }] : [], markNotified: () => { acks += 1; } },
        contextManager: { async build(input) { const model = input.toolUseContext?.options?.mainLoopModel; return { systemPrompt: "System prefix", promptSections: [], userContext: { projectMemory: `context for ${model}` }, systemContext: { cwd: "workspace", platform: "win32" } }; } },
        modelGateway: {
          async countInputTokens() { return large ? 300_000 : 1_000; },
          async *stream(request) {
            const model = request.model ?? CLAUDE;
            const body = request.queryOrigin === "compact" ? request.messages : model === CLAUDE ? buildAnthropicRequest(request, { model }) : buildResponsesRequest(request, { model });
            sent.push({ origin: request.queryOrigin, model: request.model, request, wire: JSON.stringify(body) });
            yield* answer(request.queryOrigin === "compact" ? "checkpoint summary" : `answer ${sent.length}`);
          },
        },
      });
      const engine = new QueryEngine(options(false));
      assertNoErrors(await drain(engine.sendUserText("earlier work")));
      sent.length = 0; ready = true;
      let armed = false;
      const recorded: Message[] = [], compactions: string[] = [];
      for await (const event of engine.systemWake({ source: "timer", agenda: "AGENDA_T123" })) {
        assert.notEqual(event.type, "error");
        if (event.type === "message") recorded.push(event.message);
        if (event.type === "context.compacted") compactions.push(event.compaction.reason);
        const at = timing === "during-delivery" ? event.type === "message" && !!event.message.metadata?.taskNotification : event.type === "state" && event.phase === "calling_model";
        if (at && !armed) { armed = true; assert.deepEqual(await engine.updateSessionSettings({ model: GPT }), { deferred: true }); }
      }
      const count = (text: string, pattern: string) => text.split(pattern).length - 1;
      const main = sent.filter(item => item.origin !== "compact");
      assert.deepEqual(main.map(item => item.model), [GPT], "one main request, on the switched model");
      assert.deepEqual(compactions, ["autocompact"], "the small window compacts the earlier history once");
      assert.equal(sent.filter(item => item.origin === "compact").length, 1);
      assert.equal(acks, 1);
      const request = main[0]!;
      assert.equal(count(request.wire, "RESULT_T123"), 1, "the delivered notification is sent verbatim exactly once");
      assert.equal(count(request.wire, "AGENDA_T123"), 1, "the wake request context is sent exactly once");
      assert.equal(request.request.messages.filter(m => m.metadata?.runtimeTime).length, 1);
      assert.ok(request.request.messages.some(m => m.metadata?.compactBoundary));
      const batch = recorded.filter(m => m.metadata?.taskNotification || m.metadata?.runtimeRequestContext || m.metadata?.runtimeTime);
      assert.equal(batch.length, 3, "notification, request context and time are recorded once");
      const sentIds = request.request.messages.map(m => m.id);
      for (const message of batch) assert.equal(sentIds.filter(id => id === message.id).length, 1, "same IDs as recorded");
      const updates = request.request.messages.filter(m => m.metadata?.runtimeContextUpdate === "user");
      assert.match(JSON.stringify(updates.at(-1)?.blocks), new RegExp(`context for ${GPT}`), "the target model's dynamic context is recomputed");
      const history = engine.getHistoryMessages();
      for (const message of batch) assert.equal(history.filter(m => m.id === message.id).length, 1, "the batch stays in history after the checkpoint");
      large = false; // the next turn fits: its request replays the batch from history
      assertNoErrors(await drain(engine.sendUserText("next")));
      const next = sent.filter(item => item.origin !== "compact").at(-1)!;
      assert.equal(next.model, GPT);
      assert.equal(count(next.wire, "RESULT_T123"), 1);
      assert.equal(count(next.wire, "AGENDA_T123"), 1);
      await engine.settleSessionWrites();
      const resumed = new QueryEngine(options(true, engine.snapshot().session!.sessionId));
      await resumed.initialize();
      const reloaded = resumed.getHistoryMessages();
      for (const message of batch) assert.equal(reloaded.filter(m => m.id === message.id).length, 1, "a reload replays the batch once");
      assert.equal(acks, 1);
      await resumed.settleSessionWrites();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test("a selection accepted while the switched request is being rebuilt wins: the last legal selection is what is sent", async () => {
  let builds = 0;
  const f: ReturnType<typeof setup> = setup((_request, index) => events(answer(`answer ${index}`)), {
    contextManager: { async build() {
      builds += 1;
      if (builds === 1) await f.engine.updateSessionSettings({ model: CLAUDE });
      if (builds === 2) await f.engine.updateSessionSettings({ model: "gpt-5.6-sol" });
      return { systemPrompt: "System prefix", promptSections: [], userContext: {}, systemContext: { cwd: "workspace", platform: "win32" } };
    } },
  });
  assertNoErrors(await drain(f.engine.sendUserText("go")));
  assert.deepEqual(f.sent.map(s => s.model), ["gpt-5.6-sol"]);
  assert.equal(builds, 3);
  assert.equal(f.engine.getModelSettings().model, "gpt-5.6-sol");
  assert.equal(f.engine.getHistoryMessages().filter(m => m.metadata?.runtimeTime).length, 1);
  assert.deepEqual(userUtterances(f.engine), ["go"]);
});

test("fixed composition: the same model on two real connections has distinct identities that never contain a credential", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "neo-switch-identity-"));
  try {
    const state = new ModelSettingsStore(dir).initialize({ MODEL_PROVIDER: "anthropic", ANTHROPIC_MODEL: CLAUDE, ANTHROPIC_BASE_URL: "http://127.0.0.1:10100", ANTHROPIC_API_KEY: "SECRET_KEY_VALUE" });
    const fixed = structuredClone(state.composition);
    delete fixed.order;
    const a = sessionModelIdentity(CLAUDE, { composition: fixed, connections: state.connections });
    const b = sessionModelIdentity(CLAUDE, { composition: fixed, connections: state.connections.map(connection => ({ ...connection, baseUrl: "http://127.0.0.1:10101" })) });
    assert.ok(a && b);
    assert.notEqual(a, b);
    assert.doesNotMatch(`${a}${b}`, /SECRET_KEY_VALUE/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
