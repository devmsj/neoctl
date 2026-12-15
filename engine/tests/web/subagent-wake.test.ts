import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { QueryEngine } from "../../src/core/query-engine.js";
import { ToolRegistry } from "../../src/tools/registry.js";
import { WebRepl, WebRuntimeRouter, createTaskNotificationSource, type WebRuntime } from "../../src/web/index.js";
import type { ModelGateway, ModelRequest } from "../../src/model/model-gateway.js";
import { createTextMessage, type Message } from "../../src/types/messages.js";
import { TaskStore } from "../../src/tasks/task-store.js";
import { createLocalAgentTask, type AgentToolResult } from "../../src/agents/local-agent-task.js";
import { recordMilestone } from "../../src/agents/progress-journal.js";
import { createAgentTool } from "../../src/agents/agent-tool.js";
import { AgentActivityStore } from "../../src/agents/agent-activity.js";
import { GENERAL_PURPOSE_AGENT } from "../../src/agents/agent-definition.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate: () => boolean, message: string) {
  for (let i = 0; i < 300 && !predicate(); i++) await sleep(10);
  assert.ok(predicate(), message);
}
const textOf = (message: Message) => message.blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
const hasNotification = (request: ModelRequest | undefined, taskId: string) => Boolean(request?.messages.some((message) => textOf(message).includes(`<task-notification task_id="${taskId}"`)));
const result: AgentToolResult = { agent_id: "w", agent_type: "worker", content: "Report: all green.", displaySource: "agent_report", status: "completed", total_duration_ms: 1, total_tool_use_count: 0 };

async function setup(t: import("node:test").TestContext, options: { tools?: ToolRegistry; onRequest?: (request: ModelRequest, index: number) => AsyncIterable<import("../../src/model/model-gateway.js").ModelStreamEvent> | undefined } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "neo-subagent-wake-")));
  const taskStore = new TaskStore();
  const requests: ModelRequest[] = [];
  const gateway: ModelGateway = { async *stream(request) {
    requests.push(request);
    const custom = options.onRequest?.(request, requests.length);
    if (custom) { yield* custom; return; }
    yield { type: "assistant_message", message: createTextMessage("assistant", `reply ${requests.length}`) };
    yield { type: "response_completed" };
  } };
  const engine = new QueryEngine({ modelGateway: gateway, tools: options.tools ?? new ToolRegistry(), model: "test-model",
    taskNotificationSource: createTaskNotificationSource(taskStore),
    compactor: { async compact(messages: Message[]) { return { messages, changed: false }; } },
    session: { rootDir: root, sessionId: "wake-session", resume: false } });
  await engine.initialize();
  // A session is on disk only once something is written to it.
  await engine.recordDisplayMessage({ ...createTextMessage("assistant", "note") });
  const sessionDir = engine.snapshot().session!.sessionDir;
  taskStore.bindSession(sessionDir);
  const repl = new WebRepl({ engine, initialMetrics: {}, usage: { reset() {}, add() {} }, taskStore,
    execProcessManager: { subscribe() { return () => undefined; }, subscribeOutput() { return () => undefined; }, list: () => [], isBackgroundRunning: () => false },
  } as unknown as WebRuntime);
  (repl as unknown as { publishRuntimeContext(): void }).publishRuntimeContext = () => undefined;
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  let n = 0;
  const launch = (owner = sessionDir) => {
    const id = `task-${++n}`;
    const task = createLocalAgentTask({ taskId: id, agentId: `worker-${n}`, agentType: "worker", description: `job ${n}`, prompt: "p", abortController: new AbortController() });
    taskStore.attachTask(task, owner);
    taskStore.markRunning(id);
    return task;
  };
  const idle = () => !repl.snapshot().busy && !(engine as unknown as { running: boolean }).running;
  const userLines = () => repl.snapshot().lines.filter((line) => line.kind === "user").length;
  return { repl, engine, taskStore, requests, launch, idle, userLines };
}

test("web: a finished background subagent wakes the idle session once; coalesced; no user line", { timeout: 15000 }, async (t) => {
  const { repl, taskStore, requests, launch, idle, userLines } = await setup(t);
  await repl.submit("start two workers");
  await waitFor(() => requests.length === 1 && idle(), "first turn ends");
  const first = launch(), second = launch();
  taskStore.complete(first.taskId, result);
  taskStore.fail(second.taskId, "Build broke");
  await waitFor(() => requests.length === 2 && idle(), "the idle session is woken");
  assert.ok(hasNotification(requests[1], first.taskId) && hasNotification(requests[1], second.taskId), "one wake turn carries both notifications");
  assert.equal(userLines(), 1, "the wake is not rendered as a user message");
  await sleep(500);
  assert.equal(requests.length, 2, "delivered events never wake again");
});

test("web: progress drafts do not wake the idle session; they ride on the next request", { timeout: 15000 }, async (t) => {
  const { repl, taskStore, requests, launch, idle } = await setup(t);
  await repl.submit("start");
  await waitFor(() => requests.length === 1 && idle(), "first turn ends");
  const task = launch();
  recordMilestone(task, "halfway there", "draft");
  taskStore.updateProgress(task);
  await sleep(600);
  assert.equal(requests.length, 1, "no wake for a draft");
  await repl.submit("status?");
  await waitFor(() => requests.length === 2 && idle(), "user turn");
  assert.ok(hasNotification(requests[1], task.taskId), "the draft reaches the next user turn");
});

test("web: while the session runs, a completion is delivered before its next request and does not wake it afterwards", { timeout: 15000 }, async (t) => {
  const tools = new ToolRegistry();
  let finish: (() => void) | undefined;
  tools.register({ name: "probe", description: "probe", inputSchema: { type: "object" }, metadata: { readOnly: true, concurrent: true, visible: true },
    validate() { return {}; }, async call() { finish?.(); return { ok: true, output: "probed" }; } });
  const { repl, taskStore, requests, launch, idle } = await setup(t, { tools, onRequest: (_request, index) => index === 1 ? (async function* () {
    yield { type: "tool_use" as const, toolUse: { id: "call-probe", name: "probe", input: { description: "Probe" } } };
    yield { type: "response_completed" as const };
  })() : undefined });
  const task = launch();
  finish = () => taskStore.complete(task.taskId, result);
  await repl.submit("work");
  await waitFor(() => requests.length === 2 && idle(), "run ends");
  assert.ok(hasNotification(requests[1], task.taskId), "delivered at the run's next request");
  await sleep(600);
  assert.equal(requests.length, 2, "nothing left to wake for");
});

test("web: after a user Stop, subagents do not wake the session until the user sends again", { timeout: 15000 }, async (t) => {
  const { repl, taskStore, requests, launch, idle } = await setup(t);
  await repl.submit("start");
  await waitFor(() => requests.length === 1 && idle(), "first turn ends");
  await repl.interrupt();
  const task = launch();
  taskStore.complete(task.taskId, result);
  await sleep(600);
  assert.equal(requests.length, 1, "Stop suppresses wakes");
  await repl.submit("go on");
  await waitFor(() => requests.length === 2 && idle(), "user turn");
  assert.ok(hasNotification(requests[1], task.taskId), "the user's turn delivers the completion");
  const next = launch();
  taskStore.complete(next.taskId, result);
  await waitFor(() => requests.length === 3 && idle(), "wakes resume after user input");
  assert.ok(hasNotification(requests[2], next.taskId));
});

test("web: stop all interrupts foreground and kills only live workers of this session", async t => {
  const { repl, engine, requests, taskStore, launch, idle } = await setup(t, {
    onRequest: (request, index) => index === 1 ? (async function* () {
      await new Promise<void>(resolve => request.cancellation!.addEventListener("abort", () => resolve(), { once: true }));
    })() : undefined,
  });
  await repl.submit("start");
  await waitFor(() => requests.length === 1, "foreground starts");
  await repl.submit("queued");
  const a = launch(), b = launch(), done = launch();
  const otherDir = path.resolve(engine.snapshot().session!.sessionDir, "../other-session");
  await mkdir(otherDir);
  const other = launch(otherDir);
  taskStore.complete(done.taskId, result);
  assert.deepEqual(await repl.stopAll(), { ok: true, interrupted: true, stoppedAgents: 2 });
  assert.ok(requests[0].cancellation?.aborted);
  assert.equal(repl.snapshot().runControl.canResume, false);
  assert.equal(repl.continueRun().ok, false);
  assert.equal(repl.snapshot().queuedInput, undefined);
  assert.ok(idle());
  for (const task of [a, b]) {
    assert.equal(task.status, "killed");
    assert.equal(task.error, "Stopped by user (stop all)");
  }
  assert.equal(other.status, "running");
  assert.equal(done.status, "completed");
  taskStore.complete(launch().taskId, result);
  await sleep(600);
  assert.equal(requests.length, 1, "worker completions did not wake the stopped foreground");
});

// --- a synchronous delegation when the user interjects, pauses or stops everything -----------------------------

async function setupDelegation(t: import("node:test").TestContext) {
  const tools = new ToolRegistry();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const child: { calls: number; signal?: AbortSignal } = { calls: 0 };
  let parentTurns = 0;
  const base = await setup(t, { tools, onRequest: (request) => {
    // A subagent inherits the parent's gateway; tell them apart by origin.
    if (request.queryOrigin === "subagent") return (async function* () {
      child.calls++; child.signal = request.cancellation;
      await Promise.race([gate, new Promise<void>((resolve) => request.cancellation?.addEventListener("abort", () => resolve(), { once: true }))]);
      if (request.cancellation?.aborted) return;
      yield { type: "assistant_message" as const, message: { ...createTextMessage("assistant", "CHILD_REPORT"), blocks: [{ type: "text" as const, text: "CHILD_REPORT", displayChannel: "visible" as const }] } };
      yield { type: "response_completed" as const };
    })();
    return ++parentTurns === 1 ? (async function* () {
      yield { type: "tool_use" as const, toolUse: { id: "call-delegate", name: "subagent_run", input: { prompt: "long job", description: "Long job" } } };
      yield { type: "response_completed" as const };
    })() : undefined;
  } });
  tools.register(createAgentTool({ taskStore: base.taskStore, modelGateway: { async *stream() { throw new Error("the parent's gateway is inherited"); } }, tools: new ToolRegistry(),
    agentActivityStore: new AgentActivityStore(), agent: { ...GENERAL_PURPOSE_AGENT, requiresReport: false },
    contextManager: { async build() { return { systemPrompt: "child", promptSections: [], userContext: {}, systemContext: { cwd: process.cwd(), platform: process.platform } }; } },
    compactor: { async compact(messages: Message[]) { return { messages, changed: false }; } } }));
  t.after(() => release());
  const parentRequests = () => base.requests.filter((request) => request.queryOrigin !== "subagent");
  const delegated = async () => {
    await base.repl.submit("delegate the long job");
    await waitFor(() => child.calls === 1, "the worker is running inside the parent's sync call");
    return base.taskStore.list().find((task) => task.type === "agent")!;
  };
  const notifications = (request: ModelRequest | undefined) => JSON.stringify(request?.messages).split("<task-notification task_id=").length - 1;
  const recorded = () => base.engine.getHistoryMessages().flatMap((message) => message.blocks).find((block) => block.type === "tool_result" && block.toolUseId === "call-delegate") as { ok: boolean; output: Record<string, unknown> } | undefined;
  return { ...base, child, release, parentRequests, delegated, notifications, recorded };
}

test("web: submitImmediately detaches a sync delegation (not killed), records it, and wakes once when it finishes", { timeout: 20000 }, async (t) => {
  const f = await setupDelegation(t);
  const task = await f.delegated();
  assert.deepEqual(await f.repl.submitImmediately("change of plan"), { ok: true, interrupted: true });
  await waitFor(() => f.parentRequests().length === 2 && f.idle(), "the interjected turn runs and ends");
  assert.equal(task.status, "running", "an interjection does not stop the worker");
  assert.equal(f.child.signal?.aborted, false);
  assert.equal(f.recorded()?.output.status, "detached");
  assert.equal(f.recorded()?.output.task_id, task.taskId);
  assert.equal(f.recorded()?.output.agent_id, task.agentId);
  const second = JSON.stringify(f.parentRequests()[1].messages);
  assert.doesNotMatch(second, /did not have a recorded result/);
  assert.match(second, /detached/);
  assert.equal(f.notifications(f.parentRequests()[1]), 0);

  f.release();
  await waitFor(() => task.status === "completed" && f.parentRequests().length === 3 && f.idle(), "the idle session is woken by the detached run");
  assert.equal(f.child.calls, 1, "the same run finished; nothing was relaunched");
  assert.equal(f.notifications(f.parentRequests()[2]), 1);
  assert.ok(hasNotification(f.parentRequests()[2], task.taskId));
  await sleep(500);
  assert.equal(f.parentRequests().length, 3, "the terminal state does not wake or notify twice");
});

test("web: stop all still kills a delegation that an interjection detached", { timeout: 20000 }, async (t) => {
  const f = await setupDelegation(t);
  const task = await f.delegated();
  await f.repl.submitImmediately("change of plan");
  await waitFor(() => f.parentRequests().length === 2 && f.idle(), "interjected turn ends");
  assert.equal(task.status, "running");
  const stopped = await f.repl.stopAll();
  assert.equal(stopped.stoppedAgents, 1);
  assert.equal(task.status, "killed");
  assert.equal(task.error, "Stopped by user (stop all)");
  assert.equal(f.child.signal?.aborted, true);
  await sleep(500);
  assert.equal(f.parentRequests().length, 2, "a stop never wakes the session");
});

test("web: pause kills the delegation and records a cancelled result; no wake follows", { timeout: 20000 }, async (t) => {
  const f = await setupDelegation(t);
  const task = await f.delegated();
  assert.equal(f.repl.pauseRun().ok, true);
  await waitFor(() => task.status === "killed", "pause stops the delegated worker");
  assert.equal(f.child.signal?.aborted, true);
  await waitFor(() => f.recorded() !== undefined, "the interrupted call has a recorded result");
  assert.equal(f.recorded()?.output.status, "cancelled");
  assert.equal(f.recorded()?.output.task_id, task.taskId);
  assert.doesNotMatch(JSON.stringify(f.engine.getHistoryMessages()), /did not have a recorded result/);
  await sleep(500);
  assert.equal(f.parentRequests().length, 1, "a paused session is not woken by the stopped worker");
});

test("web: stop all kills a sync delegation and records a cancelled result", { timeout: 20000 }, async (t) => {
  const f = await setupDelegation(t);
  const task = await f.delegated();
  const stopped = await f.repl.stopAll();
  assert.equal(stopped.stoppedAgents, 1);
  assert.equal(task.status, "killed");
  assert.equal(f.recorded()?.output.status, "cancelled");
  assert.equal(f.recorded()?.output.task_id, task.taskId);
  assert.equal(f.child.signal?.aborted, true);
});

test("web: the wake cap bounds automatic turns without user input", { timeout: 20000 }, async (t) => {
  const previous = process.env.AGENT_SUBAGENT_WAKE_LIMIT;
  process.env.AGENT_SUBAGENT_WAKE_LIMIT = "2";
  t.after(() => { if (previous === undefined) delete process.env.AGENT_SUBAGENT_WAKE_LIMIT; else process.env.AGENT_SUBAGENT_WAKE_LIMIT = previous; });
  const { repl, taskStore, requests, launch, idle } = await setup(t);
  await repl.submit("start");
  await waitFor(() => requests.length === 1 && idle(), "first turn ends");
  for (let i = 0; i < 3; i++) {
    const task = launch();
    taskStore.complete(task.taskId, result);
    await sleep(500);
    await waitFor(() => idle(), "settles");
  }
  assert.equal(requests.length, 3, "two wakes, then the cap");
  assert.ok(repl.snapshot().lines.some((line) => line.kind === "system" && /AGENT_SUBAGENT_WAKE_LIMIT/.test(line.text)), "the cap is visible to the user");
});


test("a tab switch preserves the original writer and worker; its wake never enters the new view", async t => {
  const a = await setup(t), b = await setup(t);
  // The fixtures are independent users by default; assign a distinct new hub id to B for this router.
  await b.engine.newSession();
  const A = a.repl.currentSessionId()!, B = b.repl.currentSessionId()!;
  const router = new WebRuntimeRouter({ idleMs: 2000, createRuntime: async () => { throw Error("duplicate writer"); } });
  const hubs = (router as unknown as { repls: Map<string, Promise<WebRepl>> }).repls;
  hubs.set('session:' + A, Promise.resolve(a.repl)); hubs.set('session:' + B, Promise.resolve(b.repl));
  t.after(() => router.closeAlarmDelivery());
  await a.repl.submit("start a worker"); await waitFor(a.idle, "A settles");
  const worker = a.launch(), controller = worker.abortController;
  await router.selectSession({ sessionId: A, tabId: "tab" }, B);
  assert.equal(await router.get({ tabId: "tab" }), b.repl);
  assert.equal((await router.deleteSession({ tabId: "tab" }, A)).ok, false, "worker protects its owner");
  const preview = await router.deleteSessions({ tabId: "tab" }, { sessionIds: [A, B], dryRun: true });
  assert.ok(preview.ok && preview.skippedOpen === 1 && preview.skippedRunning === 1);
  a.taskStore.complete(worker.taskId, result);
  await waitFor(() => a.requests.length === 2 && a.idle(), "A wakes with no viewer");
  assert.ok(hasNotification(a.requests[1], worker.taskId)); assert.equal(controller?.signal.aborted, false);
  assert.equal(b.requests.length, 0); assert.equal(b.userLines(), 0);
  const restored = await router.selectSession({ tabId: "tab" }, A);
  assert.equal(restored.sessionId, A); assert.equal(await router.get({ tabId: "tab" }), a.repl);
  assert.equal(a.repl.snapshot().lines.filter(line => line.kind === "user").length, 1);
  assert.ok(a.engine.getDisplayEntries().some(e => e.type === 'message' && textOf(e.message).includes('reply 2')));
});
