import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLocalAgentTask, updateProgressFromEvent, updateProgressFromMessage } from '../../src/agents/local-agent-task.js';
import { TaskStore } from '../../src/tasks/task-store.js';
import { loadTasks, persistTask } from '../../src/tasks/task-persistence.js';
import { createSubagentGetTool, createSubagentListTool } from '../../src/tasks/subagent-tools.js';
import type { ToolUseContext } from '../../src/tools/tool.js';
import type { Message } from '../../src/types/messages.js';

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'neo-progress-'));
  const store = new TaskStore();
  store.bindSession(dir);
  const task = createLocalAgentTask({ taskId: 'task-p', agentId: 'agent-p', description: 'p', prompt: 'p', outputFile: join(dir, 'tasks', 'task-p.txt') });
  store.upsert(task);
  store.markRunning(task.taskId);
  const ctx = (isSubagent = false) => ({ isSubagent, session: { sessionId: dir, sessionDir: dir } }) as ToolUseContext;
  return { dir, store, task, ctx, cleanup: () => { store.flush(); rmSync(dir, { recursive: true, force: true }); } };
}

const toolResult = (task: any, name: string, ok: boolean, description?: string, error?: unknown) => {
  const id = `${name}-${Math.random()}`;
  const messages = error === undefined ? [] : [{ id: `r-${id}`, role: 'tool_result', createdAt: new Date().toISOString(),
    blocks: [{ type: 'tool_result', toolUseId: id, name, ok, output: error }] }];
  updateProgressFromEvent(task, { type: 'tool.result.available', toolUse: { id, name, input: { description } }, ok, messages } as any, task.runGeneration);
};

const report = (text: string, status = 'draft'): Message => ({ id: `m-${Math.random()}`, role: 'tool_result', createdAt: new Date().toISOString(),
  blocks: [{ type: 'tool_result', toolUseId: 'r', name: 'subagent_report', ok: true, output: { report: text, status } } as any] });

test('pushed updates carry reports only: no tool counts, no status echo, no isolated failures', () => {
  const f = fixture();
  try {
    for (let i = 0; i < 200; i += 1) toolResult(f.task, 'file_read', true);
    f.store.updateProgress(f.task);
    assert.deepEqual(f.store.collectProgressUpdates(f.dir), [], '200 successful calls must not reach the main agent');

    toolResult(f.task, 'terminal_run', false, 'Run unit tests', { error: 'npm.ps1 cannot be loaded' });
    toolResult(f.task, 'terminal_run', true, 'Run unit tests with npm.cmd');
    f.store.updateProgress(f.task);
    assert.deepEqual(f.store.collectProgressUpdates(f.dir), [], 'a failure the subagent recovered from is not news');

    updateProgressFromMessage(f.task, report('Step 1 done; next: step 2'));
    f.store.updateProgress(f.task);
    const [update, ...rest] = f.store.collectProgressUpdates(f.dir);
    assert.equal(rest.length, 0);
    assert.equal(update.content, 'report: Step 1 done; next: step 2', 'just the report: the header already says running');
    assert.deepEqual(f.store.collectProgressUpdates(f.dir), [], 'consumed updates never repeat');
  } finally { f.cleanup(); }
});

test('an unresolved run of failed calls is pushed once; each doubling again; a success resets it', () => {
  const f = fixture();
  try {
    toolResult(f.task, 'terminal_run', false, 'Build', 'boom 1');
    toolResult(f.task, 'file_read', false, 'Read config', 'ENOENT: no such file');
    f.store.updateProgress(f.task);
    assert.deepEqual(f.store.collectProgressUpdates(f.dir), [], 'two failures are still routine');
    toolResult(f.task, 'terminal_run', false, 'Run unit tests', { error: 'TOKEN=sk-secret-value leaked in output' });
    f.store.updateProgress(f.task);
    const [alert] = f.store.collectProgressUpdates(f.dir);
    assert.equal(alert.content, 'repeated failures: 3 tool calls failed in a row, still failing; latest terminal_run (Run unit tests)');
    assert.doesNotMatch(alert.content, /sk-secret/, 'raw tool output never crosses into the main agent context');

    for (let i = 0; i < 2; i += 1) toolResult(f.task, 'terminal_run', false, 'Retry', 'still failing');
    f.store.updateProgress(f.task);
    assert.deepEqual(f.store.collectProgressUpdates(f.dir), [], 'no repeat before the run doubles');
    toolResult(f.task, 'terminal_run', false, 'Retry', 'x');
    f.store.updateProgress(f.task);
    const [doubled] = f.store.collectProgressUpdates(f.dir);
    assert.equal(doubled.content, 'repeated failures: 6 tool calls failed in a row, still failing; latest terminal_run (Retry)');

    toolResult(f.task, 'terminal_run', true, 'Fixed');
    for (let i = 0; i < 2; i += 1) toolResult(f.task, 'terminal_run', false, 'Again', 'nope');
    f.store.updateProgress(f.task);
    assert.deepEqual(f.store.collectProgressUpdates(f.dir), [], 'a success starts the count over');

    f.store.flush();
    const [reloaded] = loadTasks(f.dir).tasks;
    assert.equal(reloaded.progress.journal?.failStreak, 2, 'the running count survives a restart');
    assert.equal(reloaded.progress.journal?.lastFailure?.streak, 6);
  } finally { f.cleanup(); }
});

test('a failure run that recovers before the main agent reads it is not pushed', () => {
  const f = fixture();
  try {
    for (let i = 0; i < 3; i += 1) toolResult(f.task, 'terminal_run', false, 'Install deps', 'proxy refused');
    toolResult(f.task, 'terminal_run', true, 'Install deps via mirror');
    f.store.updateProgress(f.task);
    assert.deepEqual(f.store.collectProgressUpdates(f.dir), [], 'already self-healed: no longer news');
    f.store.flush();
    assert.equal(loadTasks(f.dir).tasks[0].progress.journal?.lastFailure?.recovered, true, 'recovery survives a restart');
  } finally { f.cleanup(); }
});

test('legacy per-failure records (no streak) are dropped on load instead of resurfacing', () => {
  const f = fixture();
  try {
    f.task.progress.journal = { seq: 1, milestones: [], tools: { terminal_run: { calls: 1, failed: 1 } },
      lastFailure: { seq: 1, at: new Date().toISOString(), tool: 'terminal_run', purpose: 'dry check' } } as any;
    persistTask(f.task);
    const [reloaded] = loadTasks(f.dir).tasks;
    assert.equal(reloaded.progress.journal?.lastFailure, undefined);
  } finally { f.cleanup(); }
});

test('child loop states (model stream opened, turn started) never reach the main agent', async () => {
  const f = fixture();
  try {
    for (const detail of ['turn 2 started (tool_results)', 'messages prepared for model', 'model stream opened (some-model)']) {
      updateProgressFromEvent(f.task, { type: 'state', phase: 'calling_model', detail } as any, f.task.runGeneration);
    }
    updateProgressFromMessage(f.task, report('milestone'));
    f.store.updateProgress(f.task);
    const [update] = f.store.collectProgressUpdates(f.dir);
    assert.doesNotMatch(update.content, /model stream opened|messages prepared|turn 2 started|current:/);
    const quiet = (await createSubagentGetTool(f.store).call!({ task_id: f.task.taskId }, f.ctx(), {})).output as any;
    assert.equal(quiet.since_last_check, 'No new report since your last check (status: running).');
  } finally { f.cleanup(); }
});

test('status check shows what the subagent is doing now and its latest report, not loop internals', async () => {
  const f = fixture();
  try {
    updateProgressFromMessage(f.task, report('Step 1 done; running tests'));
    f.store.updateProgress(f.task);
    const first = (await createSubagentGetTool(f.store).call!({ task_id: f.task.taskId }, f.ctx(), {})).output as any;
    assert.match(first.since_last_check, /Step 1 done/);
    assert.equal(first.latest_report, undefined, 'a new report is shown once, in since_last_check');

    const toolUse = { id: 'run-1', name: 'terminal_run', input: { description: 'Run unit tests' } };
    updateProgressFromEvent(f.task, { type: 'tool.started', toolUse } as any, f.task.runGeneration);
    const now = (await createSubagentGetTool(f.store).call!({ task_id: f.task.taskId }, f.ctx(), {})).output as any;
    assert.equal(now.working_on, 'terminal_run: Run unit tests');
    assert.match(now.elapsed, /^\d+s$/);
    assert.deepEqual({ status: now.latest_report.status, content: now.latest_report.content, displaySource: now.latest_report.displaySource },
      { status: 'draft', content: 'Step 1 done; running tests', displaySource: 'agent_report' }, 'already-seen report stays visible as current state');
    const listed = (await createSubagentListTool(f.store).call!({}, f.ctx(), {})).output as any;
    assert.equal(listed.tasks[0].working_on, 'terminal_run: Run unit tests');

    updateProgressFromEvent(f.task, { type: 'tool.result.available', toolUse, ok: true } as any, f.task.runGeneration);
    const after = (await createSubagentGetTool(f.store).call!({ task_id: f.task.taskId }, f.ctx(), {})).output as any;
    assert.equal(after.working_on, undefined, 'finished tools are no longer "now"');
    assert.ok(JSON.stringify(after).length < 600, 'compact');
  } finally { f.cleanup(); }
});

test('main-agent reads consume; subagent reads and list never hide updates', async () => {
  const f = fixture();
  try {
    updateProgressFromMessage(f.task, report('milestone A'));
    f.store.updateProgress(f.task);
    const list = (await createSubagentListTool(f.store).call!({}, f.ctx(), {})).output as any;
    assert.equal(list.tasks[0].has_new_report, true);
    const peek = (await createSubagentGetTool(f.store).call!({ task_id: f.task.taskId }, f.ctx(true), {})).output as any;
    assert.match(peek.since_last_check, /milestone A/);
    const read = (await createSubagentGetTool(f.store).call!({ task_id: f.task.taskId }, f.ctx(), {})).output as any;
    assert.match(read.since_last_check, /milestone A/);
    const again = (await createSubagentGetTool(f.store).call!({ task_id: f.task.taskId }, f.ctx(), {})).output as any;
    assert.match(again.since_last_check, /No new report since your last check/);
    assert.deepEqual(f.store.collectProgressUpdates(f.dir), [], 'an explicit read already delivered it');
  } finally { f.cleanup(); }
});

test('wait_ms resolves on the next milestone instead of polling, and on timeout', async () => {
  const f = fixture();
  try {
    const started = Date.now();
    const pending = createSubagentGetTool(f.store).call!({ task_id: f.task.taskId, wait_ms: 5000 }, f.ctx(), {});
    setTimeout(() => { toolResult(f.task, 'file_read', true); f.store.updateProgress(f.task); }, 20);
    setTimeout(() => { updateProgressFromMessage(f.task, report('woke')); f.store.updateProgress(f.task); }, 60);
    const output = (await pending).output as any;
    assert.match(output.since_last_check, /woke/);
    assert.ok(Date.now() - started < 2000);
    const idle = Date.now();
    const timedOut = (await createSubagentGetTool(f.store).call!({ task_id: f.task.taskId, wait_ms: 50 }, f.ctx(), {})).output as any;
    assert.ok(Date.now() - idle >= 40);
    assert.match(timedOut.since_last_check, /No new report/);
  } finally { f.cleanup(); }
});

test('journal and read cursor survive restart; a resumed run starts a fresh journal', () => {
  const f = fixture();
  try {
    updateProgressFromMessage(f.task, report('before restart'));
    f.store.updateProgress(f.task);
    assert.equal(f.store.collectProgressUpdates(f.dir).length, 1);
    updateProgressFromMessage(f.task, report('unread'));
    persistTask(f.task);
    const loaded = loadTasks(f.dir).tasks.find((task) => task.taskId === f.task.taskId)!;
    assert.equal(loaded.progress.journal?.milestones.length, 2);
    const restored = new TaskStore();
    restored.bindSession(f.dir);
    restored.upsert({ ...loaded, status: 'running' } as any, { persist: false });
    const [update] = restored.collectProgressUpdates(f.dir);
    assert.match(update.content, /unread/);
    assert.doesNotMatch(update.content, /before restart/);

    f.store.complete(f.task.taskId, { agent_id: f.task.agentId, agent_type: 't', content: 'done', total_duration_ms: 1, total_tool_use_count: 0 } as any);
    f.store.markNotified(f.task.taskId);
    f.store.prepareResume(f.task.taskId, new AbortController());
    f.store.markRunning(f.task.taskId, f.task.runGeneration);
    updateProgressFromMessage(f.task, report('second run'));
    f.store.updateProgress(f.task);
    const [resumed] = f.store.collectProgressUpdates(f.dir);
    assert.match(resumed.content, /second run/);
    assert.doesNotMatch(resumed.content, /unread|before restart/);
  } finally { f.cleanup(); }
});
