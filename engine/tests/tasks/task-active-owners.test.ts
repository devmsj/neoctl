import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLocalAgentTask } from "../../src/agents/local-agent-task.js";
import { TaskStore } from "../../src/tasks/task-store.js";

test("hasActiveTasks tracks each owner session through the task lifecycle", () => {
  const dirA = mkdtempSync(join(tmpdir(), "neo-active-a-")), dirB = mkdtempSync(join(tmpdir(), "neo-active-b-"));
  const store = new TaskStore();
  try {
    const launch = (owner: string, id: string) => {
      const task = createLocalAgentTask({ taskId: `task_${id}`, agentId: `agent_${id}`, agentType: "worker", description: id, prompt: "p", abortController: new AbortController() });
      store.attachTask(task, owner);
      return task;
    };
    assert.equal(store.hasActiveTasks(dirA), false);
    const a = launch(dirA, "a");
    assert.equal(store.hasActiveTasks(dirA), true, "pending counts as working");
    assert.equal(store.hasActiveTasks(dirB), false, "other sessions are unaffected");
    store.markRunning(a.taskId);
    const b = launch(dirA, "b");
    store.kill(a.taskId, "stopped");
    assert.equal(store.hasActiveTasks(dirA), true, "one unfinished task keeps the session working");
    store.fail(b.taskId, "boom");
    assert.equal(store.hasActiveTasks(dirA), false);
    store.prepareResume(b.taskId, new AbortController());
    assert.equal(store.hasActiveTasks(dirA), true, "a resumed task is working again");
  } finally {
    store.flush();
    rmSync(dirA, { recursive: true, force: true }); rmSync(dirB, { recursive: true, force: true });
  }
});
