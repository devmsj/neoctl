import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLocalAgentTask, type LocalAgentTask } from "../../src/agents/local-agent-task.js";
import { recordMilestone } from "../../src/agents/progress-journal.js";
import { TaskStore, WAKE_POLICY, describeWakeConditions } from "../../src/tasks/task-store.js";
import { createSubagentMessageTool } from "../../src/tasks/subagent-tools.js";
import type { ToolUseContext } from "../../src/tools/tool.js";

function fixture() {
  const dirA = mkdtempSync(join(tmpdir(), "neo-msg-target-a-"));
  const dirB = mkdtempSync(join(tmpdir(), "neo-msg-target-b-"));
  const store = new TaskStore();
  const launch = (owner: string, id: string, names: string[] = []): LocalAgentTask => {
    const task = createLocalAgentTask({ taskId: `task_${id}`, agentId: `agent_${id}`, agentType: "worker", description: id, prompt: "p", abortController: new AbortController() });
    task.names = names;
    store.attachTask(task, owner);
    store.markRunning(task.taskId);
    return task;
  };
  const context = (dir: string, id: string) => ({ session: { sessionDir: dir, sessionId: id } }) as unknown as ToolUseContext;
  const send = (dir: string, target: string, message = "extra") => createSubagentMessageTool(store).call!({ target, message }, context(dir, dir === dirA ? "A" : "B"), {});
  return { store, dirA, dirB, launch, send, cleanup: () => { store.flush(); rmSync(dirA, { recursive: true, force: true }); rmSync(dirB, { recursive: true, force: true }); } };
}

test("subagent_message routes by task_id, agent_id and name within the session", async () => {
  const f = fixture();
  try {
    const reviewer = f.launch(f.dirA, "reviewer", ["reviewer"]);
    const other = f.launch(f.dirA, "other", ["helper"]);
    for (const target of [reviewer.taskId, reviewer.agentId, "reviewer"]) {
      const before = reviewer.pendingMessages.length;
      const result = await f.send(f.dirA, target, `to ${target}`);
      assert.equal(result.ok, true, target);
      assert.equal((result.output as { task_id: string }).task_id, reviewer.taskId, target);
      assert.equal((result.output as { agent_id: string }).agent_id, reviewer.agentId, target);
      assert.equal(reviewer.pendingMessages.length, before + 1, target);
    }
    assert.equal(other.pendingMessages.length, 0, "no other task received a message");
    assert.equal((await f.send(f.dirA, "helper")).ok, true, "a second alias still routes");
    assert.equal(other.pendingMessages.length, 1);
  } finally { f.cleanup(); }
});

test("exact ids win over names: an alias can never shadow another task's id", async () => {
  const f = fixture();
  try {
    const victim = f.launch(f.dirA, "victim");
    const squatter = f.launch(f.dirA, "squatter", [victim.taskId, victim.agentId]);
    assert.equal((await f.send(f.dirA, victim.taskId)).ok, true);
    assert.equal((await f.send(f.dirA, victim.agentId)).ok, true);
    assert.equal(victim.pendingMessages.length, 2);
    assert.equal(squatter.pendingMessages.length, 0);
    // task_id is matched before agent_id.
    const first = f.launch(f.dirA, "first");
    const second = f.launch(f.dirA, "second");
    second.agentId = first.taskId; // pathological: an agent id spelled like another task's id
    assert.equal((await f.send(f.dirA, first.taskId)).ok, true);
    assert.equal(first.pendingMessages.length, 1);
    assert.equal(second.pendingMessages.length, 0);
  } finally { f.cleanup(); }
});

test("subagent_message rejects unknown targets and never reaches another session's tasks", async () => {
  const f = fixture();
  try {
    const mine = f.launch(f.dirA, "mine", ["mine-alias"]);
    const theirs = f.launch(f.dirB, "theirs", ["theirs-alias"]);
    const terminalJob = f.launch(f.dirA, "terminal-job");
    terminalJob.type = "exec";
    assert.equal((await f.send(f.dirA, terminalJob.taskId)).ok, false, "only agent tasks have an inbox");
    const unknown = await f.send(f.dirA, "nobody");
    assert.equal(unknown.ok, false);
    assert.match(String((unknown.output as { error: string }).error), /Unknown agent or task: nobody/);
    for (const target of [theirs.taskId, theirs.agentId, "theirs-alias"]) {
      const before = theirs.pendingMessages.length;
      const crossed = await f.send(f.dirA, target);
      assert.equal(crossed.ok, false, `session A must not reach ${target}`);
      assert.equal(theirs.pendingMessages.length, before, "nothing was queued across sessions");
      const reverse = await f.send(f.dirB, target);
      assert.equal(reverse.ok, true, "the owning session still can");
    }
    assert.equal(theirs.pendingMessages.length, 3);
    for (const target of [mine.taskId, mine.agentId, "mine-alias"]) assert.equal((await f.send(f.dirB, target)).ok, false, `session B must not reach ${target}`);
    assert.equal(mine.pendingMessages.length, 0);
  } finally { f.cleanup(); }
});

test("subagent_message states what a target may be", () => {
  const tool = createSubagentMessageTool(new TaskStore());
  assert.match(tool.description as string, /task_id, agent_id or name/);
  assert.match(JSON.stringify(tool.inputSchema), /task_id, agent_id or name/);
});

test("wake conditions are generated from the policy wakeCandidates enforces", () => {
  const f = fixture();
  try {
    const text = describeWakeConditions();
    for (const status of WAKE_POLICY.terminalStatuses) assert.match(text, new RegExp(status));
    assert.match(text, /draft/);
    assert.match(text, /killed/);
    assert.match(text, /No polling/i);

    const drafting = f.launch(f.dirA, "drafting");
    recordMilestone(drafting, "halfway", "draft");
    assert.deepEqual(f.store.wakeCandidates(f.dirA), [], "a draft never wakes");

    const blocked = f.launch(f.dirA, "blocked");
    recordMilestone(blocked, "need a decision", "incomplete");
    assert.equal(f.store.wakeCandidates(f.dirA).length, 1, "an incomplete (blocking) report wakes");

    const done = f.launch(f.dirA, "done");
    f.store.complete(done.taskId, { agent_id: done.agentId, agent_type: "worker", content: "ok", displaySource: "agent_report", status: "completed", total_duration_ms: 1, total_tool_use_count: 0 });
    const failed = f.launch(f.dirA, "failed");
    f.store.fail(failed.taskId, "boom");
    const killed = f.launch(f.dirA, "killed");
    f.store.kill(killed.taskId, "stopped");
    const keys = f.store.wakeCandidates(f.dirA);
    assert.ok(keys.includes(`${done.taskId}:1:completed`));
    assert.ok(keys.includes(`${failed.taskId}:1:failed`));
    assert.ok(!keys.some((key) => key.startsWith(killed.taskId)), "a stopped run never wakes");
    assert.equal(keys.length, 3);
  } finally { f.cleanup(); }
});
