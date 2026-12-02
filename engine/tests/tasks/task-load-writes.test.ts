import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLocalAgentTask } from "../../src/agents/local-agent-task.js";
import { TaskStore } from "../../src/tasks/task-store.js";
import { loadTasks, loadTasksAsync, persistTask } from "../../src/tasks/task-persistence.js";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "neo-task-load-"));
  const store = new TaskStore(); store.bindSession(root);
  const make = (id: string) => {
    const task = createLocalAgentTask({ taskId: `task_${id}`, agentId: `agent_${id}`, description: id, prompt: "p", abortController: new AbortController() });
    store.attachTask(task, root);
    task.outputFile = join(root, "subagents", task.agentId, "output.txt");
    return task;
  };
  return { root, store, make, dispose: () => rmSync(root, { recursive: true, force: true }) };
}

test("opening a session rewrites no unchanged task records or outputs; an interrupted run is still recorded", async () => {
  const f = fixture();
  try {
    const done = ["a", "b", "c", "d"].map(f.make);
    for (const task of done) {
      f.store.markRunning(task.taskId, task.runGeneration);
      f.store.complete(task.taskId, { agent_id: task.agentId, agent_type: "general", content: `result ${task.description}`, total_duration_ms: 1, total_tool_use_count: 0 }, task.runGeneration);
    }
    const running = f.make("e");
    f.store.markRunning(running.taskId, running.runGeneration);
    // A first load normalizes everything once (outputs regenerated from records, interrupted run recorded).
    new TaskStore().bindSession(f.root);
    const files = (task: { agentId: string }) => ["task.json", "output.txt"].map((name) => join(f.root, "subagents", task.agentId, name));
    const mtimes = () => [...done, running].flatMap(files).map((file) => statSync(file).mtimeMs);
    const before = mtimes();
    await wait(60);
    const summary = new TaskStore().bindSession(f.root);
    assert.equal(summary.loaded, 5);
    assert.deepEqual(summary.errors, []);
    assert.deepEqual(mtimes(), before, "no task.json or output.txt was rewritten");
    assert.equal(JSON.parse(readFileSync(files(running)[0]!, "utf8")).status, "killed", "the interrupted run was recorded by the first load");
  } finally { f.dispose(); }
});

test("progress snapshots are readable at once and never block a following rename-over (Windows)", async () => {
  const f = fixture();
  try {
    const task = f.make("p");
    const file = join(f.root, "subagents", task.agentId, "task.json");
    for (let i = 0; i < 20; i++) {
      task.progress.lastText = `PROGRESS_${i}`;
      persistTask(task, { durable: i % 3 !== 0 ? false : undefined });
      assert.ok(readFileSync(file, "utf8").includes(`PROGRESS_${i}`));
    }
  } finally { f.dispose(); }
});

test("async loading equals synchronous loading; preloadSession makes the following bind read nothing", async () => {
  const f = fixture();
  try {
    const done = ["a", "b"].map(f.make);
    for (const task of done) {
      f.store.markRunning(task.taskId, task.runGeneration);
      f.store.complete(task.taskId, { agent_id: task.agentId, agent_type: "general", content: `result ${task.description}`, total_duration_ms: 1, total_tool_use_count: 0 }, task.runGeneration);
    }
    const running = f.make("r"); f.store.markRunning(running.taskId, running.runGeneration);
    const shape = (loaded: { tasks: { id: string; status: string; error?: string }[]; summary: unknown; changed: Set<unknown> }) =>
      ({ tasks: loaded.tasks.map((t) => [t.id, t.status, t.error]).sort(), summary: loaded.summary, changed: loaded.changed.size });
    const asyncLoaded = await loadTasksAsync(f.root);
    assert.deepEqual(shape(asyncLoaded), shape(loadTasks(f.root)));
    assert.equal(asyncLoaded.summary.interrupted, 1);

    const store = new TaskStore();
    await Promise.all([store.preloadSession(f.root), store.preloadSession(f.root)]);
    // Bound after the preload: the records are already in memory, the files may even be gone.
    rmSync(join(f.root, "subagents"), { recursive: true, force: true });
    const summary = store.bindSession(f.root);
    assert.equal(summary.loaded, 3);
    assert.equal(summary.interrupted, 1);
    assert.equal(store.bindSession(f.root).loaded, 0, "reported once");
    assert.equal(store.getInSession(running.taskId, f.root)?.status, "killed");
  } finally { f.dispose(); }
});
