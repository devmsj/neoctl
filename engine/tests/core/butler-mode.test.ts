import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QueryEngine } from "../../src/core/query-engine.js";
import { resolveAgentTools } from "../../src/core/run-agent.js";
import { BUTLER_EXECUTOR } from "../../src/agents/agent-definition.js";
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
