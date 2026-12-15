import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QueryEngine } from "../../src/core/query-engine.js";
import { resolveAgentTools } from "../../src/core/run-agent.js";
import { BUTLER_EXECUTOR, GENERAL_PURPOSE_AGENT } from "../../src/agents/agent-definition.js";
import { createAgentTool, type AgentToolRuntime } from "../../src/agents/agent-tool.js";
import { AgentActivityStore } from "../../src/agents/agent-activity.js";
import { resolveDelegationMode } from "../../src/agents/delegation-mode.js";
import { InMemoryAppState } from "../../src/app/app-state.js";
import { TaskStore, describeWakeConditions } from "../../src/tasks/task-store.js";
import { finalizeAgentTool } from "../../src/core/run-agent.js";
import { ToolRegistry } from "../../src/tools/registry.js";
import { butlerTools } from "../../src/tools/builtins/butler-tools.js";
import type { ToolUseContext } from "../../src/tools/tool.js";
import { wakeHost } from "../../src/agents/wake-scheduler.js";
import { SessionStore, sessionRoots } from "../../src/session/session-store.js";
import { filterSessions } from "../../src/session/session-pagination.js";
import { createTextMessage } from "../../src/types/messages.js";
import type { ModelRequest } from "../../src/model/model-gateway.js";

const catalog = () => {
  const tools = new ToolRegistry();
  for (const name of ["file_read", "file_write", "terminal_run", "web_search", "plan_update", "subagent_run", "plugin_write"]) tools.register({ name, inputSchema: {}, description: name, metadata: { visible: true, readOnly: true, concurrent: true } });
  return tools;
};

test("immutable mode replaces only global sections; leased and preview registries agree; successful wake_me ends the turn", async t => {
  const root = await mkdtemp(join(tmpdir(), "butler-mode-"));
  const tools = catalog(), requests: ModelRequest[] = [];
  const engine = new QueryEngine({ model: "test", tools, acquireTurnResources: () => ({ tools, release() {} }),
    additionalPromptSections: [{ name: "Plugin", content: "Keep this plugin section." }], modelGateway: { async *stream(request) {
      requests.push(request);
      if (requests.length === 1) yield { type: "tool_use", toolUse: { id: "alarm", name: "wake_me", input: { after: 500, note: "Review evidence.", description: "Set alarm" } } };
      yield { type: "response_completed" };
    } }, session: { rootDir: root, sessionId: "s", mode: "butler" } });
  t.after(async () => { wakeHost(sessionRoots(root).butler).scheduler.dispose(); await rm(sessionRoots(root).butler, { force: true, recursive: true }); await rm(root, { force: true, recursive: true }); });
  await engine.initialize(); const prompt = await engine.getSessionPrompt();
  assert.match(prompt.effectiveContent, /running as a butler/); assert.doesNotMatch(prompt.effectiveContent, /Do not proactively delegate/); assert.match(prompt.effectiveContent, /Keep this plugin/); assert.match(prompt.effectiveContent, /Runtime Tool Capabilities/);
  await assert.rejects(engine.updateSessionPrompt({ mode: "replace_base", content: "replace", revision: prompt.revision }), /only allow appended/);
  const saved = await engine.updateSessionPrompt({ mode: "append", content: "Extra instruction.", revision: prompt.revision }); assert.match(saved.effectiveContent, /Extra instruction/);
  for await (const _ of engine.sendUserText("Schedule a check.")) { /* drain */ }
  assert.equal(requests.length, 1); const names = requests[0]!.tools.map(x => x.name);
  for (const name of ["file_read", "file_write", "terminal_run", "plugin_write", "plan_update", "subagent_run", "wake_me", "cancel_wake", "list_wakes", "duty_set"]) assert.ok(names.includes(name), `butler keeps ${name}`);
  assert.equal(wakeHost(sessionRoots(root).butler).scheduler.list("s").length, 1);
  const normal = engine.forkForSession("normal", false); await normal.initialize(); assert.equal(normal.snapshot().session?.mode, undefined);
  // On disk once written: only then does its id conflict with a new butler's.
  await normal.recordDisplayMessage(createTextMessage("assistant", "note"));
  const restored = engine.forkForSession("s", true); await restored.initialize(); assert.equal(restored.snapshot().session?.mode, "butler");
  assert.deepEqual(filterSessions(await engine.listSessions(10, "butler"), { mode: "butler" }).map(s => s.sessionId), ["s"]);
  await assert.rejects(SessionStore.open({ rootDir: root, sessionId: "s", agentId: "main", mode: "butler" }), /already exists/);
  assert.equal(engine.snapshot().session?.sessionDir, join(sessionRoots(root).butler, "s"));
  assert.equal(normal.snapshot().session?.sessionDir, join(root, "normal"));
  assert.ok(!(await normal.listSessions()).some(s => s.sessionId === "s"));
  await normal.setSessionFlag("s", "red"); assert.equal((await normal.sessionFlags()).s, "red");
  await assert.rejects(SessionStore.open({ rootDir: root, sessionId: "normal", mode: "butler", agentId: "main" }), /already exists/);
  await assert.rejects(SessionStore.open({ rootDir: root, sessionId: "s", agentId: "main" }), /already exists/);
  assert.equal(await normal.deleteSession("s"), true); assert.deepEqual(await normal.listSessions(10, "butler"), []);
  assert.ok(tools.get("terminal_run")); const child = resolveAgentTools(tools, BUTLER_EXECUTOR, ["file_write"]);
  assert.ok(child.get("terminal_run")); assert.ok(child.get("subagent_report")); assert.ok(!child.get("file_write"));
  assert.ok(!resolveAgentTools(butlerTools(tools), BUTLER_EXECUTOR).get("wake_me"));
});

test("a wake about a duty that ends unrecorded gets one runtime reminder turn; still unrecorded, the duty shows as stale", async t => {
  const root = await mkdtemp(join(tmpdir(), "butler-duty-check-"));
  const tools = catalog(), requests: ModelRequest[] = [];
  let recordOnReminder = false;
  const engine = new QueryEngine({ model: "test", tools, acquireTurnResources: () => ({ tools, release() {} }), modelGateway: { async *stream(request) {
    requests.push(request);
    const text = request.messages.slice(-3).flatMap(m => m.blocks.map(b => b.type === "text" ? b.text : "")).join("\n");
    if (recordOnReminder && text.includes("<system-notice>")) yield { type: "tool_use", toolUse: { id: `set${requests.length}`, name: "duty_set", input: { id: "deps", result: "全部通过", description: "记录结果" } } };
    else yield { type: "assistant_message", message: { ...createTextMessage("assistant", "Looks fine."), blocks: [{ type: "text", text: "Looks fine.", displayChannel: "visible" }] } };
    yield { type: "response_completed" };
  } }, session: { rootDir: root, sessionId: "s", mode: "butler" } });
  const scheduler = wakeHost(sessionRoots(root).butler).scheduler;
  t.after(async () => { scheduler.dispose(); await rm(sessionRoots(root).butler, { force: true, recursive: true }); await rm(root, { force: true, recursive: true }); });
  await engine.initialize();
  // A session is on disk only once something is written to it.
  await engine.recordDisplayMessage(createTextMessage("assistant", "note"));
  const sessionDir = engine.snapshot().session!.sessionDir;
  const { DutyStore } = await import("../../src/agents/duty-store.js");
  new DutyStore(sessionDir).set({ id: "deps", title: "依赖巡检", status: "active" });
  const duties = () => scheduler.overview("s", new DutyStore(sessionDir).list()).duties;
  // Wake about "deps"; the model only talks. Reminder once, a second request carries it, then the duty is stale.
  for await (const _ of engine.systemWake({ source: "alarm", agenda: "Scheduled check.", duties: ["deps"] })) { /* drain */ }
  assert.equal(requests.length, 2);
  const reminder = requests[1]!.messages.slice(-3).flatMap(m => m.blocks.map(b => b.type === "text" ? b.text : "")).join("\n");
  assert.match(reminder, /<system-notice>[\s\S]*- deps: its alarm woke you[\s\S]*duty_set/);
  assert.doesNotMatch(requests[0]!.messages.map(m => JSON.stringify(m.blocks)).join(), /system-notice/);
  assert.match(duties()[0]!.stale!.reason, /without recording/);
  assert.ok(engine.getHistoryMessages().some(m => m.metadata?.agentMessageKind === "duty_update_required"), "the notice is part of the session history");
  // Next wake: the reminder works, the record clears the stale mark, no third request.
  recordOnReminder = true; requests.length = 0;
  for await (const _ of engine.systemWake({ source: "alarm", agenda: "Scheduled check.", duties: ["deps"] })) { /* drain */ }
  assert.equal(requests.length, 3, "wake, reminder turn with duty_set, final turn");
  assert.equal(duties()[0]!.stale, undefined); assert.equal(duties()[0]!.result?.text, "全部通过");
  // A wake about nothing in particular never reminds.
  requests.length = 0;
  for await (const _ of engine.systemWake({ source: "alarm", agenda: "Just a note." })) { /* drain */ }
  assert.equal(requests.length, 1);
});

test("a butler's first user request schedules a title, notifies the open view and persists it in the butler list", async t => {
  const parent = await mkdtemp(join(tmpdir(), "butler-title-")), root = join(parent, "sessions");
  t.after(async () => { wakeHost(sessionRoots(root).butler).scheduler.dispose(); await rm(parent, { recursive: true, force: true, maxRetries: 5 }); });
  const delay = process.env.AGENT_SESSION_TITLE_DELAY_MS;
  process.env.AGENT_SESSION_TITLE_DELAY_MS = "0";
  t.after(() => { if (delay === undefined) delete process.env.AGENT_SESSION_TITLE_DELAY_MS; else process.env.AGENT_SESSION_TITLE_DELAY_MS = delay; });
  const engine = new QueryEngine({ model: "test", tools: catalog(), session: { rootDir: root, sessionId: "watch", mode: "butler" }, modelGateway: {
    async *stream(request) {
      const text = request.systemPrompt?.includes("conversation titles") ? "Certificate watch" : "OK";
      yield { type: "assistant_message", message: { ...createTextMessage("assistant", text), blocks: [{ type: "text", text, displayChannel: "visible" }] } };
      yield { type: "response_completed" };
    },
  } });
  const titles: string[] = [];
  engine.onSessionTitleChange(session => { if (session?.title) titles.push(session.title); });
  for await (const _ of engine.sendUserText("Watch my certificates")) { /* drain */ }
  for (let i = 0; !titles.length && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(titles, ["Certificate watch"]);
  assert.equal((await engine.listSessions(1, "butler"))[0]?.title, titles[0]);
  const restored = engine.forkForSession("watch", true); await restored.initialize();
  assert.equal(restored.snapshot().session?.title, titles[0]);
});

test("alarm tools bind mode, owner and subagent identity at execution", async t => {
  const root = await mkdtemp(join(tmpdir(), "butler-tools-"));
  const tools = butlerTools(catalog());
  t.after(async () => { wakeHost(root).scheduler.dispose(); await rm(root, { force: true, recursive: true }); });
  const ctx = (id: string, mode?: "butler", isSubagent = false) => ({ session: { mode, sessionDir: join(root, id), sessionId: id }, isSubagent }) as ToolUseContext;
  const call = (name: string, args: object, context: ToolUseContext) => tools.get(name)!.call!(args, context, {});
  const input = { after: 500, note: "Check results." };
  const { output, ok } = await call("wake_me", input, ctx("A", "butler")); assert.ok(ok);
  const { wakeId, dueAt } = output as { wakeId: string; dueAt: string }; assert.ok(wakeId && Date.parse(dueAt));
  assert.equal((await call("cancel_wake", { wakeId, sessionId: "A" }, ctx("B", "butler"))).ok, false);
  assert.deepEqual((await call("list_wakes", { sessionId: "A" }, ctx("B", "butler"))).output, []);
  for (const name of ["wake_me", "cancel_wake", "list_wakes"]) for (const context of [ctx("A", "butler", true), ctx("A")]) assert.equal((await call(name, { ...input, wakeId }, context)).ok, false);
  assert.deepEqual((await call("cancel_wake", { wakeId }, ctx("A", "butler"))).output, { wakeId, dueAt });
});

// --- subagent_run effective mode: one resolver for concurrency and execution ---------------------------------

function delegationFixture(root: string, store: TaskStore) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let launches = 0;
  const rt: AgentToolRuntime = {
    taskStore: store, modelGateway: { async *stream() { throw new Error("runner is faked"); } }, tools: new ToolRegistry(), agentActivityStore: new AgentActivityStore(),
    agent: { ...GENERAL_PURPOSE_AGENT, requiresReport: false },
    async *runAgent(options) {
      launches++;
      await gate;
      return { status: "completed", messages: [], terminalReason: "completed",
        result: finalizeAgentTool({ agentId: options.agentId, agentType: options.agent.agentType, messages: [], durationMs: 1 }) };
    },
  };
  const context = (mode?: "butler") => ({ agentId: "parent", messages: [], appState: new InMemoryAppState("parent", root),
    session: { mode, sessionId: mode ?? "normal", sessionDir: root } }) as unknown as ToolUseContext;
  return { rt, release, launches: () => launches, normal: context(), butler: context("butler"), tool: createAgentTool(rt) };
}

test("butler delegation defaults to background, normal to sync, an explicit choice wins and parallel is not background", () => {
  const f = delegationFixture(tmpdir(), new TaskStore());
  assert.equal(BUTLER_EXECUTOR.background, undefined, "the default comes from the resolver, not a background flag that would override explicit sync");
  type Row = [label: string, input: Record<string, unknown>, normal: "sync" | "background", butler: "sync" | "background", normalConcurrent: boolean, butlerConcurrent: boolean];
  const rows: Row[] = [
    ["omitted", {}, "sync", "background", false, true],
    ["mode=sync", { mode: "sync" }, "sync", "sync", false, false],
    ["run_in_background=false", { run_in_background: false }, "sync", "sync", false, false],
    ["mode=background", { mode: "background" }, "background", "background", true, true],
    ["run_in_background=true", { run_in_background: true }, "background", "background", true, true],
    ["parallel alone", { parallel: true }, "sync", "background", true, true],
    ["parallel + mode=sync", { parallel: true, mode: "sync" }, "sync", "sync", true, true],
    ["parallel + run_in_background=false", { parallel: true, run_in_background: false }, "sync", "sync", true, true],
    ["parallel=false", { parallel: false }, "sync", "background", false, true],
    ["mode=sync + run_in_background=true (background wins, never blocks by accident)", { mode: "sync", run_in_background: true }, "background", "background", true, true],
  ];
  for (const [label, input, normalMode, butlerMode, normalConcurrent, butlerConcurrent] of rows) {
    for (const [name, context, mode, concurrent] of [["normal", f.normal, normalMode, normalConcurrent], ["butler", f.butler, butlerMode, butlerConcurrent]] as const) {
      assert.equal(resolveDelegationMode(input, context), mode, `${name}: ${label}`);
      assert.equal(f.tool.isConcurrencySafe!(input as never, context), concurrent, `${name} concurrency: ${label}`);
    }
  }
  // A worker definition does not turn its caller into a butler.
  f.rt.agent = { ...BUTLER_EXECUTOR, background: true };
  assert.equal(f.tool.isConcurrencySafe!({ prompt: "p" }, f.normal), false);
});

test("the execution branch follows the resolver: butler returns a receipt at once, explicit sync waits, normal waits", async () => {
  const root = await mkdtemp(join(tmpdir(), "butler-delegation-"));
  const store = new TaskStore();
  store.bindSession(root);
  const f = delegationFixture(root, store);
  try {
    const receipt = await f.tool.call!({ prompt: "p", description: "butler default" }, f.butler, {});
    const output = receipt.output as Record<string, unknown>;
    assert.equal(output.status, "async_launched");
    assert.equal(output.wake, describeWakeConditions(), "the wake line is generated by code from the wake policy");
    assert.match(String(output.wake), /draft/);
    assert.equal(store.get(output.task_id as string)?.notified, false, "a background task is announced when it ends");

    const settled: string[] = [];
    const calls = [
      f.tool.call!({ prompt: "p", description: "butler sync", mode: "sync" }, f.butler, {}).then((r) => { settled.push("butler sync"); return r; }),
      f.tool.call!({ prompt: "p", description: "normal default" }, f.normal, {}).then((r) => { settled.push("normal default"); return r; }),
    ];
    const normalBackground = await f.tool.call!({ prompt: "p", description: "normal explicit background", run_in_background: true }, f.normal, {});
    assert.equal((normalBackground.output as { status: string }).status, "async_launched");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(settled, [], "sync calls wait for the worker");
    f.release();
    const results = await Promise.all(calls);
    // The butler executor requires a subagent_report; the faked runner sends none, so that worker is "incomplete" - but it did wait.
    assert.deepEqual(results.map((r) => (r.output as { status: string }).status), ["incomplete", "completed"]);
    assert.equal(f.launches(), 4);
  } finally { f.release(); store.flush(); await rm(root, { recursive: true, force: true }); }
});
