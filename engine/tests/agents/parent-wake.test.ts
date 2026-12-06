import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ParentWakeController, resolveParentWakeLimit, DEFAULT_PARENT_WAKE_LIMIT, PARENT_WAKE_REQUEST_NOTE, type ParentWakeHost } from "../../src/agents/parent-wake.js";
import { resolveSubagentWallTimeoutMs } from "../../src/agents/agent-tool.js";
import { createLocalAgentTask, type AgentToolResult } from "../../src/agents/local-agent-task.js";
import { recordMilestone } from "../../src/agents/progress-journal.js";
import { TaskStore } from "../../src/tasks/task-store.js";
import { QueryEngine } from "../../src/core/query-engine.js";
import type { TaskNotificationSource } from "../../src/core/query.js";
import { ToolRegistry } from "../../src/tools/registry.js";
import type { ModelRequest, ModelStreamEvent } from "../../src/model/model-gateway.js";
import type { AgentEvent } from "../../src/types/events.js";
import { createTextMessage, type Message } from "../../src/types/messages.js";

function fakeHost(initial: string[] = []) {
  const state = { key: "session-a" as string | undefined, candidates: new Map<string, string[]>([["session-a", [...initial]]]), idle: true, wakes: 0, limitNotices: [] as number[], accept: true };
  const host: ParentWakeHost = {
    sessionKey: () => state.key,
    candidates: (key) => [...(state.candidates.get(key ?? "") ?? [])],
    isIdle: () => state.idle,
    startWake: () => { if (!state.accept) return false; state.wakes += 1; return true; },
    onLimitReached: (limit) => { state.limitNotices.push(limit); },
  };
  const set = (...keys: string[]) => state.candidates.set(state.key ?? "", keys);
  return { state, host, set };
}

test("an idle session wakes once for a new completion; pending work at the first look does not wake it", () => {
  const { state, host, set } = fakeHost(["old:1:completed"]);
  const wake = new ParentWakeController(host, { limit: 5, debounceMs: 0 });
  wake.markCurrentSeen();
  assert.equal(wake.check(), false, "already pending when the session became foreground");
  set("old:1:completed", "t1:1:completed");
  assert.equal(wake.check(), true);
  assert.equal(state.wakes, 1);
  assert.equal(wake.check(), false, "the same event never wakes twice");
  assert.equal(state.wakes, 1);
});

test("no wake while the session runs; the run delivers it, or the session wakes when it becomes idle", () => {
  const { state, host, set } = fakeHost();
  const wake = new ParentWakeController(host, { limit: 5, debounceMs: 0 });
  wake.markCurrentSeen();
  state.idle = false;
  set("t1:1:completed");
  assert.equal(wake.check(), false);
  set(); // the running turn delivered it before its next request
  state.idle = true;
  assert.equal(wake.check(), false, "delivered by the run: nothing left to wake for");
  state.idle = false;
  set("t2:1:failed"); // arrived after the run's last request
  assert.equal(wake.check(), false);
  state.idle = true;
  assert.equal(wake.check(), true, "wakes once the run has ended");
  assert.equal(state.wakes, 1);
});

test("several notifications arriving together coalesce into one wake turn (debounced pokes)", async () => {
  const { state, host, set } = fakeHost();
  const wake = new ParentWakeController(host, { limit: 5, debounceMs: 20 });
  wake.markCurrentSeen();
  set("t1:1:completed");
  wake.poke();
  set("t1:1:completed", "t2:1:completed", "t3:1:report:4");
  wake.poke();
  wake.poke();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(state.wakes, 1);
  wake.dispose();
});

test("the wake cap stops automatic turns until user input; the notice is shown once", () => {
  const { state, host, set } = fakeHost();
  const wake = new ParentWakeController(host, { limit: 2, debounceMs: 0 });
  wake.markCurrentSeen();
  for (const id of ["a", "b", "c", "d"]) { set(`${id}:1:completed`); wake.check(); }
  assert.equal(state.wakes, 2);
  assert.deepEqual(state.limitNotices, [2]);
  wake.noteUserInput();
  set("e:1:completed");
  assert.equal(wake.check(), true, "user input restarts the budget");
  assert.equal(state.wakes, 3);
});

test("a user Stop or Pause suppresses wakes until the user sends again", () => {
  const { state, host, set } = fakeHost();
  const wake = new ParentWakeController(host, { limit: 5, debounceMs: 0 });
  wake.markCurrentSeen();
  wake.suppress();
  set("t1:1:completed");
  assert.equal(wake.check(), false);
  assert.equal(wake.isSuppressed(), true);
  wake.noteUserInput();
  set("t2:1:completed");
  assert.equal(wake.check(), true);
  assert.equal(state.wakes, 1);
});

test("a wake that cannot start keeps its candidates eligible; limit 0 disables waking", () => {
  const { state, host, set } = fakeHost();
  const wake = new ParentWakeController(host, { limit: 5, debounceMs: 0 });
  wake.markCurrentSeen();
  state.accept = false;
  set("t1:1:completed");
  assert.equal(wake.check(), false);
  state.accept = true;
  assert.equal(wake.check(), true);
  const disabled = new ParentWakeController(fakeHost().host, { limit: 0, debounceMs: 0 });
  assert.equal(disabled.check(), false);
});

test("a session switch does not wake the new session for its already pending work; wake state is per session", () => {
  const { state, host, set } = fakeHost();
  const wake = new ParentWakeController(host, { limit: 5, debounceMs: 0 });
  wake.markCurrentSeen();
  wake.suppress();
  state.key = "session-b";
  set("b1:1:completed");
  assert.equal(wake.check(), false, "first look at session-b");
  set("b1:1:completed", "b2:1:completed");
  assert.equal(wake.check(), true, "session-a's Stop does not suppress session-b");
});

test("AGENT_SUBAGENT_WAKE_LIMIT overrides the default cap", () => {
  assert.equal(resolveParentWakeLimit({}), DEFAULT_PARENT_WAKE_LIMIT);
  assert.equal(resolveParentWakeLimit({ AGENT_SUBAGENT_WAKE_LIMIT: "3" }), 3);
  assert.equal(resolveParentWakeLimit({ AGENT_SUBAGENT_WAKE_LIMIT: "0" }), 0);
  assert.equal(resolveParentWakeLimit({ AGENT_SUBAGENT_WAKE_LIMIT: "nope" }), DEFAULT_PARENT_WAKE_LIMIT);
});

test("subagent runs have no wall clock by default; a positive AGENT_SUBAGENT_WALL_TIMEOUT_MS still limits them", () => {
  const previous = process.env.AGENT_SUBAGENT_WALL_TIMEOUT_MS;
  try {
    delete process.env.AGENT_SUBAGENT_WALL_TIMEOUT_MS;
    assert.equal(resolveSubagentWallTimeoutMs(), 0);
    process.env.AGENT_SUBAGENT_WALL_TIMEOUT_MS = "";
    assert.equal(resolveSubagentWallTimeoutMs(), 0);
    process.env.AGENT_SUBAGENT_WALL_TIMEOUT_MS = "0";
    assert.equal(resolveSubagentWallTimeoutMs(), 0);
    process.env.AGENT_SUBAGENT_WALL_TIMEOUT_MS = "-5";
    assert.equal(resolveSubagentWallTimeoutMs(), 0);
    process.env.AGENT_SUBAGENT_WALL_TIMEOUT_MS = "1500.7";
    assert.equal(resolveSubagentWallTimeoutMs(), 1500);
  } finally {
    if (previous === undefined) delete process.env.AGENT_SUBAGENT_WALL_TIMEOUT_MS;
    else process.env.AGENT_SUBAGENT_WALL_TIMEOUT_MS = previous;
  }
});

const result = (status: "completed" | "incomplete" = "completed"): AgentToolResult => ({ agent_id: "w", agent_type: "worker", content: "done", displaySource: "agent_report", status, total_duration_ms: 1, total_tool_use_count: 0 });

test("wake candidates: completions, failures and blocking reports; never drafts, stops or tool failures", () => {
  const store = new TaskStore();
  const add = (id: string) => {
    const task = createLocalAgentTask({ taskId: id, agentId: `agent-${id}`, agentType: "worker", description: id, prompt: "p", abortController: new AbortController() });
    store.attachTask(task, undefined);
    store.markRunning(id);
    return task;
  };
  add("done"); store.complete("done", result());
  add("blocked"); store.complete("blocked", result("incomplete"));
  add("failed"); store.fail("failed", "boom");
  add("stopped"); store.kill("stopped", "Task stopped");
  const drafting = add("drafting"); recordMilestone(drafting, "halfway", "draft");
  const toolFailure = add("toolfail"); toolFailure.progress.journal = { seq: 1, milestones: [], tools: { terminal_run: { calls: 1, failed: 1 } }, lastFailure: { seq: 1, at: "", tool: "terminal_run", streak: 1 } };
  const asking = add("asking"); recordMilestone(asking, "need a decision", "incomplete");
  const candidates = store.wakeCandidates(undefined).sort();
  assert.deepEqual(candidates, ["asking:1:report:1", "blocked:1:completed", "done:1:completed", "failed:1:failed"]);
  store.markNotified("done");
  assert.ok(!store.wakeCandidates(undefined).includes("done:1:completed"), "delivered completions stop being candidates");
  assert.deepEqual(store.wakeCandidates("/elsewhere"), [], "scoped to the owning session");
});

async function collect(source: AsyncIterable<AgentEvent>) { const events: AgentEvent[] = []; for await (const event of source) events.push(event); return events; }
const textOf = (message: Message) => message.blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");

test("an engine wake turn delivers pending notifications without a user message and labels itself as a runtime wake", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "neo-wake-engine-"));
  try {
    const completions: ReturnType<TaskNotificationSource["collectUnnotifiedCompletions"]> = [];
    const notified: string[] = [];
    const source: TaskNotificationSource = {
      collectUnnotifiedCompletions: () => completions.filter((task) => !notified.includes(task.taskId)),
      markNotified: (taskId) => { notified.push(taskId); },
    };
    const requests: ModelRequest[] = [];
    const gateway = { async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
      requests.push(request);
      yield { type: "assistant_message", message: createTextMessage("assistant", "noted") };
    } };
    const engine = new QueryEngine({ model: "test-model", tools: new ToolRegistry(), modelGateway: gateway, session: { rootDir: dir }, taskNotificationSource: source,
      compactor: { async compact(messages: Message[]) { return { messages, changed: false }; } } });
    await collect(engine.sendUserText("start the workers"));
    assert.equal(engine.canWake(), true);
    completions.push({ taskId: "task-1", agentId: "worker-1", status: "completed", type: "agent", content: "All tests pass.", reportStatus: "completed" });
    completions.push({ taskId: "task-2", agentId: "worker-2", status: "failed", type: "agent", content: "Build broke." });
    const userBefore = engine.getHistoryMessages().filter((message) => message.role === "user" && !message.isMeta).length;
    const events = await collect(engine.wakeForTaskNotifications());
    assert.equal(requests.length, 2);
    const wakeRequest = requests[1]!.messages.map(textOf).join("\n");
    assert.match(wakeRequest, /task_id="task-1"[\s\S]*All tests pass\./);
    assert.match(wakeRequest, /task_id="task-2"[\s\S]*Build broke\./, "both notifications coalesce into the one wake turn");
    assert.ok(wakeRequest.includes(PARENT_WAKE_REQUEST_NOTE), "the model is told this turn is a runtime wake");
    assert.deepEqual(notified.sort(), ["task-1", "task-2"]);
    assert.equal(engine.getHistoryMessages().filter((message) => message.role === "user" && !message.isMeta).length, userBefore, "no user message is invented");
    assert.ok(events.some((event) => event.type === "terminal" && event.reason === "completed"));
    await collect(engine.sendUserText("thanks"));
    const later = requests[2]!.messages.map(textOf).join("\n");
    assert.equal(later.split(PARENT_WAKE_REQUEST_NOTE).length - 1, 1, "history replays the wake note in place; a later user turn adds none");

    engine.markExecutionPaused();
    assert.equal(engine.canWake(), false, "a paused session waits for the user");
    await assert.rejects(collect(engine.wakeForTaskNotifications()), /not woken/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
