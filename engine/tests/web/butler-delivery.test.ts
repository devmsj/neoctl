import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionStore, sessionRoots } from "../../src/session/session-store.js";
import { wakeHost, WakeScheduler } from "../../src/agents/wake-scheduler.js";
import { createLocalAgentTask } from "../../src/agents/local-agent-task.js";
import { TaskStore } from "../../src/tasks/task-store.js";
import { QueryEngine } from "../../src/core/query-engine.js";
import { ToolRegistry } from "../../src/tools/registry.js";
import { createTextMessage } from "../../src/types/messages.js";
import type { ModelRequest } from "../../src/model/model-gateway.js";
import { activateSession, createTaskNotificationSource, WebRepl, WebRuntimeRouter, type WebRuntime } from "../../src/web/index.js";

async function waitFor(test: () => boolean, detail: string) { for (let i = 0; i < 500 && !test(); i++) await new Promise(r => setTimeout(r, 10)); assert.ok(test(), detail); }
const requestContext = (r: ModelRequest) => r.messages.filter(m => m.role === "system" && m.metadata?.runtimeRequestContext).map(m => m.blocks.map(b => b.type === "text" ? b.text : "").join("\n")).join("\n");
async function host(t: import("node:test").TestContext, respond?: (id: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "alarm-host-"));
  const requests: Array<{ id: string; request: ModelRequest }> = [], loads: string[] = [];
  const router = new WebRuntimeRouter({ idleMs: 150, createRuntime: async (options = {}) => {
    const id = options.sessionId!, taskStore = new TaskStore(); loads.push(id);
    const engine = new QueryEngine({ model: "test-model", tools: new ToolRegistry(), modelGateway: { async *stream(request) {
      requests.push({ id, request }); await respond?.(id);
      yield { type: "assistant_message", message: createTextMessage("assistant", "reviewed") }; yield { type: "response_completed" };
    } }, session: { mode: options.mode, sessionId: id, resume: options.resume, rootDir: root }, taskNotificationSource: createTaskNotificationSource(taskStore) });
    await engine.initialize(); await taskStore.preloadSession(engine.snapshot().session!.sessionDir);
    const runtime = { engine, initialMetrics: {}, usage: { reset() {}, add() {} }, taskStore,
      execProcessManager: { subscribe() {}, subscribeOutput() {}, list: () => [], isBackgroundRunning: () => false } } as unknown as WebRuntime;
    activateSession(runtime);
    return runtime;
  }, createRepl: runtime => {
    const repl = new WebRepl(runtime); (repl as unknown as { publishRuntimeContext(): void }).publishRuntimeContext = () => {};
    return repl;
  } });
  t.after(async () => { router.closeAlarmDelivery(); await rm(sessionRoots(root).butler, { recursive: true, force: true, maxRetries: 5 }); await rm(root, { recursive: true, force: true, maxRetries: 5 }); });
  // A butler with alarms has been written to (a new one exists on disk only from its first record).
  const create = async (id: string) => { const store = await SessionStore.open({ sessionId: id, agentId: "main", mode: "butler", rootDir: root }); store.recordTitle(id); return store; };
  return { root, router, requests, loads, create };
}

test("two cold alarms merged on restart without opening a view; simultaneous browser open joins the same writer", async t => {
  const h = await host(t); const journal = await h.create("A"); journal.recordExecutionState({ status: "running" });
  const beforeCrash = new WakeScheduler(sessionRoots(h.root).butler, { recipient: () => assert.fail("host offline") }, () => Date.now() - 5000);
  beforeCrash.schedule("A", Date.now() - 1000, "Inspect output."); beforeCrash.schedule("A", Date.now() - 500, "Verify tests."); beforeCrash.dispose();
  h.router.enableAlarmDelivery(h.root);
  await waitFor(() => h.loads.length === 1, "background load starts with no viewer");
  const repl = await h.router.get({ tabId: "late", sessionId: "A" });
  await waitFor(() => h.requests.length === 1 && !repl.snapshot().busy, "one delivery settles");
  assert.deepEqual(h.loads, ["A"]); const ctx = requestContext(h.requests[0]!.request);
  for (const text of ["after a restart", "Inspect output.", "Verify tests.", "Actual wake time", "runtime_terminated", "Work may be partial"]) assert.ok(ctx.includes(text), ctx);
  assert.equal(repl.snapshot().lines.filter(l => l.kind === "user").length, 0); assert.equal(repl.alarms().events.filter(e => e.status === "fired").length, 2);
  await waitFor(() => !h.router.activeScopes().includes("session:A"), "idle, unviewed hub retires");
});

test("background wake slots queue other sessions; an active writer cannot be recycled", async t => {
  const old = process.env.AGENT_BUTLER_BACKGROUND_CONCURRENCY; process.env.AGENT_BUTLER_BACKGROUND_CONCURRENCY = "1";
  t.after(() => { if (old === undefined) delete process.env.AGENT_BUTLER_BACKGROUND_CONCURRENCY; else process.env.AGENT_BUTLER_BACKGROUND_CONCURRENCY = old; });
  let finish!: () => void; const gate = new Promise<void>(r => finish = r);
  const h = await host(t, id => id === "A" ? gate : Promise.resolve());
  await h.create("A"); await h.create("B"); const store = wakeHost(sessionRoots(h.root).butler).scheduler;
  const due = Date.now() + 100; store.schedule("A", due, "Review A."); store.schedule("B", due, "Review B."); h.router.enableAlarmDelivery(h.root);
  await waitFor(() => h.requests.length === 1, "first request"); await new Promise(r => setTimeout(r, 250));
  assert.deepEqual(h.loads, ["A"]); assert.match(store.list("B")[0]!.reason!, /slot/); assert.deepEqual(await h.router.runningSessionIds(), ["A"]);
  const overview = await h.router.butlerOverview("B"); assert.equal(overview?.upcoming[0]?.status, "queued");
  finish(); await waitFor(() => h.requests.length === 2, "queued session starts after A releases its slot"); assert.deepEqual(h.loads, ["A", "B"]);
  await waitFor(() => h.router.activeScopes().length === 0, "both idle hubs retire");
});

test("recovered unfinished workers and unnotified failures wake without any browser or timer alarm", async t => {
  const h = await host(t); const s = await h.create("owner"), oldTasks = new TaskStore();
  for (const id of ["unfinished", "failed"]) {
    const task = createLocalAgentTask({ agentId: id, taskId: id, description: "scope", prompt: "task", type: "agent" });
    oldTasks.attachTask(task, s.sessionDir); oldTasks.markRunning(id); if (id === "failed") oldTasks.fail(id, "failed check");
  }
  const before = new WakeScheduler(sessionRoots(h.root).butler, { recipient: () => assert.fail("host offline") }); before.observeWorkers("owner", true, new Map()); before.dispose();
  h.router.enableAlarmDelivery(h.root);
  await waitFor(() => h.requests.length === 1, "worker-recovery batch opens the owning hub");
  assert.match(requestContext(h.requests[0]!.request), /recoverable interrupted subagent unfinished/); assert.match(requestContext(h.requests[0]!.request), /subagent failed.*status: failed/);
  await waitFor(() => h.router.activeScopes().length === 0, "no repeated wake"); assert.equal(h.requests.length, 1);
});

test("a wake turn that fails after acceptance is delivered again after the error backoff", async t => {
  const old = process.env.AGENT_BUTLER_BACKOFF_BASE_MS; process.env.AGENT_BUTLER_BACKOFF_BASE_MS = "200";
  t.after(() => { if (old === undefined) delete process.env.AGENT_BUTLER_BACKOFF_BASE_MS; else process.env.AGENT_BUTLER_BACKOFF_BASE_MS = old; });
  let calls = 0; const h = await host(t, async () => { if (++calls === 1) throw new Error("network down"); });
  await h.create("A"); const store = wakeHost(sessionRoots(h.root).butler).scheduler;
  store.schedule("A", Date.now() + 50, "Renew the certificate."); h.router.enableAlarmDelivery(h.root);
  await waitFor(() => store.events("A").some(e => e.status === "error"), "the accepted turn fails");
  assert.equal(store.overview("A").upcoming.length, 1); assert.match(store.overview("A").upcoming[0]!.note, /^Retry after failed wake: /);
  await waitFor(() => h.requests.length === 2, "the failed wake is delivered again");
  const ctx = requestContext(h.requests[1]!.request);
  for (const text of ["A previous wake turn failed at", "Renew the certificate."]) assert.ok(ctx.includes(text), ctx);
  await waitFor(() => h.router.activeScopes().length === 0, "settled"); assert.equal(h.requests.length, 2);
  assert.deepEqual(store.overview("A").upcoming, []); assert.deepEqual(store.overview("A").attention, []);
});

test("persisted user pause suppresses a cold alarm but an interrupted model request does not", async t => {
  const h = await host(t); const paused = await h.create("paused"), failed = await h.create("failed");
  paused.recordExecutionState({ status: "paused", reason: "user_pause" }); failed.recordExecutionState({ status: "interrupted", reason: "model_error", observedAt: "2026-03-01T00:00:00.000Z" });
  const store = wakeHost(sessionRoots(h.root).butler).scheduler; const due = Date.now() + 100;
  store.schedule("paused", due, "Check paused."); store.schedule("failed", due, "Check failure."); h.router.enableAlarmDelivery(h.root);
  await waitFor(() => store.events("paused").length === 1 && h.requests.length === 1, "both outcomes recorded");
  assert.equal(store.events("paused")[0]!.status, "missed"); assert.match(store.events("paused")[0]!.reason!, /paused/);
  assert.equal(h.requests[0]!.id, "failed"); assert.match(requestContext(h.requests[0]!.request), /2026-03-01.*model_error/);
  await waitFor(() => h.router.activeScopes().length === 0, "settled");
});
