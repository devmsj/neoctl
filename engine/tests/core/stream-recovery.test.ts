import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { QueryEngine } from '../../src/core/query-engine.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { streamWithRetry } from '../../src/model/retry-runner.js';
import { createTextMessage } from '../../src/types/messages.js';
import type { ModelGateway, ModelRequest, ModelStreamEvent } from '../../src/model/model-gateway.js';
import type { AgentEvent } from '../../src/types/events.js';
import type { TaskNotificationSource } from '../../src/core/query.js';
import { createAgentTool } from '../../src/agents/agent-tool.js';
import { AgentActivityStore } from '../../src/agents/agent-activity.js';
import { GENERAL_PURPOSE_AGENT } from '../../src/agents/agent-definition.js';
import { TaskStore } from '../../src/tasks/task-store.js';
import { USER_INTERJECT_ABORT_REASON } from '../../src/core/abort-reason.js';

function engine(gateway: ModelGateway, tools = new ToolRegistry(), rootDir?: string) {
  return new QueryEngine({ model: 'gpt-5', contextWindowTokensOverride: 100000, tools, modelGateway: gateway,
    compactor: { async compact(messages) { return { messages: [...messages], changed: false }; } },
    contextManager: { async build() { return { systemPrompt: 'test', promptSections: [], userContext: {}, systemContext: { cwd: "test", platform: "win32" } }; } },
    session: rootDir ? { rootDir, sessionId: 'test', enabled: true } : { enabled: false },
  });
}
async function drain(source: AsyncIterable<AgentEvent>) { const events: AgentEvent[] = []; for await (const e of source) events.push(e); return events; }
const terminal = (events: AgentEvent[]) => [...events].reverse().find(e => e.type === 'terminal')?.reason;

test('retry discards partial text/thinking/tools and executes only the successful batch once', async () => {
  let attempts = 0, turns = 0, executions = 0;
  const tools = new ToolRegistry();
  tools.register({ name: 'probe', description: 'test', inputSchema: { type: 'object' }, metadata: { readOnly: true, concurrent: true, visible: true }, async call() { executions++; return { ok: true, output: 'ok' }; } });
  const e = engine({ stream() {
    if (++turns > 1) return (async function* (): AsyncIterable<ModelStreamEvent> { yield { type: 'assistant_message', message: createTextMessage('assistant', 'finished') }; })();
    return streamWithRetry(async function* () {
      attempts++;
      yield { type: 'assistant_delta', text: attempts === 1 ? 'BAD_DRAFT' : 'GOOD_DRAFT', displayChannel: 'visible' };
      yield { type: 'thinking_delta', text: attempts === 1 ? 'BAD_THINKING' : 'GOOD_THINKING' };
      yield { type: 'tool_call_started', callId: `t${attempts}`, name: 'probe' };
      yield { type: 'tool_use', toolUse: { id: `t${attempts}`, name: 'probe', input: { description: "Run the test probe" } } };
      if (attempts === 1) throw new Error('reset');
      yield { type: 'response_completed' };
    }, { provider: 'test', delayMs: 0, maxRetries: 1 });
  } }, tools);
  const events = await drain(e.sendUserText('test'));
  assert.equal(terminal(events), 'completed'); assert.equal(executions, 1); assert.equal(attempts, 2);
  const history = JSON.stringify(e.getHistoryMessages());
  assert(!history.includes('BAD_DRAFT')); assert(!history.includes('BAD_THINKING')); assert(!history.includes('"id":"t1"'));
  assert(history.includes('GOOD_DRAFT')); assert(history.includes('GOOD_THINKING'));
  assert.equal(events.filter(e => e.type === 'tool_call.ready').length, 1);
});

test('settled tool is persisted before available event and survives cancellation/reload without duplicates', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-tool-settlement-'));
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  try {
    const tools = new ToolRegistry();
    tools.register({ name: 'probe', description: 'test', inputSchema: { type: 'object' }, metadata: { readOnly: true, concurrent: true, visible: true }, async call(_input, ctx) {
      if (ctx.toolUseId === 'slow') await gate;
      return { ok: true, output: ctx.toolUseId };
    } });
    const gateway: ModelGateway = { async *stream() { for (const id of ['fast', 'slow']) yield { type: 'tool_use', toolUse: { id, name: 'probe', input: { description: "Run the test probe" } } }; yield { type: 'response_completed' }; } };
    const e = engine(gateway, tools, root), controller = new AbortController();
    const events: AgentEvent[] = [];
    for await (const event of e.sendUserText('test', { abortSignal: controller.signal })) {
      events.push(event);
      if (event.type === 'tool.result.available' && event.toolUse.id === 'fast') {
        assert.equal(e.getHistoryMessages().flatMap(m => m.blocks).filter(b => b.type === 'tool_result' && b.toolUseId === 'fast').length, 1);
        controller.abort();
      }
    }
    release();
    assert.equal(terminal(events), 'aborted_tools');
    assert.equal(e.getHistoryMessages().flatMap(m => m.blocks).filter(b => b.type === 'tool_result' && b.toolUseId === 'fast').length, 1);
    const { SessionStore } = await import('../../src/session/session-store.js');
    const store = await SessionStore.open({ rootDir: root, agentId: 'main', sessionId: 'test', resume: true });
    assert.equal(store.getInitialMessages().flatMap(m => m.blocks).filter(b => b.type === 'tool_result' && b.toolUseId === 'fast').length, 1);
    await store.flushResumeCache();
  } finally { release(); await fs.rm(root, { recursive: true, force: true }); }
});

test('repeated output limit does not report success; continuation without response ID retains input', async () => {
  let calls = 0;
  const e = engine({ async *stream(request) {
    calls++;
    if (calls === 2) { assert(JSON.stringify(request.messages).includes('ORIGINAL_INPUT')); assert.equal(request.previousResponseId, undefined); }
    yield { type: 'assistant_message', message: createTextMessage('assistant', 'partial') };
    yield { type: 'response_incomplete', reason: 'max_output_tokens' };
  } });
  const events = await drain(e.sendUserText('ORIGINAL_INPUT'));
  assert.equal(calls, 2); assert.equal(terminal(events), 'model_error');
});

test('pause_turn continues once with current history, never reports a second pause as success', async () => {
  let calls = 0;
  const e = engine({ async *stream() { calls++; yield { type: 'assistant_message', message: createTextMessage('assistant', 'paused') }; yield { type: 'response_completed', stopReason: 'pause_turn' }; } });
  const events = await drain(e.sendUserText('test')); assert.equal(calls, 2); assert.equal(terminal(events), 'model_error');
});

test('pause during retry countdown sends no second request', async () => {
  let calls = 0; const controller = new AbortController();
  const e = engine({ stream() { return streamWithRetry(async function* () { calls++; yield { type: 'response_started', responseId: 'r' }; throw new Error('reset'); }, { provider: 'test', signal: controller.signal }); } });
  const events: AgentEvent[] = [];
  for await (const event of e.sendUserText('test', { abortSignal: controller.signal })) { events.push(event); if (event.type === 'retrying') controller.abort(); }
  assert.equal(calls, 1); assert.equal(terminal(events), 'aborted_streaming');
});


test('parallel settlement order matches persisted history and the next model input', async () => {
  const tools = new ToolRegistry(); let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  tools.register({ name: 'probe', description: 'test', inputSchema: { type: 'object' }, metadata: { readOnly: true, concurrent: true, visible: true }, async call(_input, ctx) {
    if (ctx.toolUseId === 'first') await gate;
    return { ok: true, output: ctx.toolUseId };
  } });
  let turns = 0; let nextOrder: string[] = [];
  const e = engine({ async *stream(request) {
    if (++turns === 1) {
      for (const id of ['first', 'second']) yield { type: 'tool_use', toolUse: { id, name: 'probe', input: { description: "Run the test probe" } } };
    } else nextOrder = request.messages.flatMap(m => m.blocks).filter(b => b.type === 'tool_result').map(b => b.toolUseId);
    yield { type: 'response_completed' };
  } }, tools);
  for await (const event of e.sendUserText('test')) if (event.type === 'tool.result.available' && event.toolUse.id === 'second') release();
  const historyOrder = e.getHistoryMessages().flatMap(m => m.blocks).filter(b => b.type === 'tool_result').map(b => b.toolUseId);
  assert.deepEqual(nextOrder, ['second', 'first']); assert.deepEqual(historyOrder, nextOrder);
});

test('retry exhaustion preserves last draft as interrupted, never executes buffered calls', async () => {
  let attempts = 0, executed = 0;
  const tools = new ToolRegistry();
  tools.register({ name: 'probe', description: 'test', inputSchema: { type: 'object' }, metadata: { readOnly: true, concurrent: true, visible: true }, async call() { executed++; return { ok: true, output: 'ok' }; } });
  const e = engine({ stream() { return streamWithRetry(async function* () {
    attempts++; yield { type: 'assistant_delta', text: `LAST_${attempts}`, displayChannel: 'visible' };
    yield { type: 'tool_use', toolUse: { id: `t${attempts}`, name: 'probe', input: { description: "Run the test probe" } } };
    throw new Error('reset');
  }, { provider: 'test', maxRetries: 2, delayMs: 0 }); } }, tools);
  const events = await drain(e.sendUserText('test'));
  assert.equal(attempts, 3); assert.equal(executed, 0); assert.equal(terminal(events), 'model_error');
  assert.equal(e.getExecutionState()?.status, 'interrupted');
  const history = JSON.stringify(e.getHistoryMessages()); assert(history.includes('LAST_3')); assert(!history.includes('LAST_1'));
});

// --- an unsettled synchronous delegation when the parent run is interrupted -------------------------------

async function delegationFixture(t: import('node:test').TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-delegation-interrupt-'));
  const taskStore = new TaskStore();
  let releaseChild!: () => void; const childGate = new Promise<void>(resolve => { releaseChild = resolve; });
  const child: { calls: number; signal?: AbortSignal } = { calls: 0 };
  // A subagent inherits the parent's gateway: one gateway serves both and tells them apart by queryOrigin.
  const childTurn = async function* (request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    child.calls++; child.signal = request.cancellation;
    await Promise.race([childGate, new Promise<void>(resolve => request.cancellation?.addEventListener('abort', () => resolve(), { once: true }))]);
    if (request.cancellation?.aborted) return;
    yield { type: 'assistant_message', message: { ...createTextMessage('assistant', 'CHILD_REPORT'), blocks: [{ type: 'text', text: 'CHILD_REPORT', displayChannel: 'visible' }] } };
    yield { type: 'response_completed', stopReason: 'completed' };
  };
  const tools = new ToolRegistry();
  tools.register(createAgentTool({ taskStore, modelGateway: { stream: childTurn }, tools: new ToolRegistry(), agentActivityStore: new AgentActivityStore(),
    agent: { ...GENERAL_PURPOSE_AGENT, requiresReport: false },
    contextManager: { async build() { return { systemPrompt: 'child', promptSections: [], userContext: {}, systemContext: { cwd: root, platform: process.platform } }; } },
    compactor: { async compact(messages) { return { messages: [...messages], changed: false }; } } }));
  const requests: ModelRequest[] = [];
  const parentGateway: ModelGateway = { async *stream(request) {
    if (request.queryOrigin === 'subagent') { yield* childTurn(request); return; }
    requests.push(structuredClone({ ...request, cancellation: undefined }));
    if (requests.length === 1) yield { type: 'tool_use', toolUse: { id: 'call-delegate', name: 'subagent_run', input: { prompt: 'long job', description: 'Long job' } } };
    else yield { type: 'assistant_message', message: createTextMessage('assistant', `reply ${requests.length}`) };
    yield { type: 'response_completed' };
  } };
  const source: TaskNotificationSource = {
    collectUnnotifiedCompletions: (dir) => taskStore.collectUnnotifiedCompletions(dir).map(task => ({ taskId: task.taskId, agentId: task.agentId, status: task.status, type: task.type, runGeneration: task.runGeneration,
      content: task.result?.content ?? task.error ?? '', reportStatus: task.result?.status, displaySource: task.result?.content ? task.result.displaySource : undefined, description: task.description })),
    markNotified: (taskId, gen) => taskStore.markNotified(taskId, gen),
  };
  const e = new QueryEngine({ model: 'gpt-5', contextWindowTokensOverride: 100000, tools, modelGateway: parentGateway, taskNotificationSource: source,
    compactor: { async compact(messages) { return { messages: [...messages], changed: false }; } },
    contextManager: { async build() { return { systemPrompt: 'test', promptSections: [], userContext: {}, systemContext: { cwd: 'test', platform: 'win32' } }; } },
    session: { rootDir: root, sessionId: 'test', enabled: true } });
  await e.initialize();
  taskStore.bindSession(e.snapshot().session!.sessionDir);
  t.after(async () => { releaseChild(); taskStore.flush(); await fs.rm(root, { recursive: true, force: true }); });
  /** Runs the first turn and aborts it with `reason` as soon as the delegated worker reports it started. */
  const interruptedTurn = async (reason: string) => {
    const controller = new AbortController(); const events: AgentEvent[] = []; let aborted = false;
    for await (const event of e.sendUserText('delegate the long job', { abortSignal: controller.signal })) {
      events.push(event);
      if (!aborted && event.type === 'tool.progress' && event.toolUse.name === 'subagent_run') {
        for (let i = 0; i < 400 && !child.calls; i++) await new Promise(resolve => setTimeout(resolve, 5));
        assert.equal(child.calls, 1, 'the worker is mid-run (its model request is open) when the user interrupts');
        aborted = true; controller.abort(reason);
      }
    }
    assert.ok(aborted, 'the delegation started before the interruption');
    return events;
  };
  const toolResult = () => e.getHistoryMessages().flatMap(m => m.blocks).filter(b => b.type === 'tool_result' && b.toolUseId === 'call-delegate');
  const textOf = (request: ModelRequest) => JSON.stringify(request.messages);
  const notifications = (request: ModelRequest) => textOf(request).split('<task-notification task_id=').length - 1;
  return { e, taskStore, child, requests, releaseChild, interruptedTurn, toolResult, textOf, notifications };
}

test('user interjection while a sync delegation is unsettled: structured detached result, same child keeps running, one notification', async (t) => {
  const f = await delegationFixture(t);
  const events = await f.interruptedTurn(USER_INTERJECT_ABORT_REASON);
  assert.equal(terminal(events), 'aborted_tools');
  const task = f.taskStore.list()[0];
  assert.equal(task.status, 'running', 'the child was not killed');
  assert.equal(f.child.signal?.aborted, false);
  assert.equal(f.child.calls, 1);

  const results = f.toolResult();
  assert.equal(results.length, 1);
  const recorded = results[0] as { ok: boolean; output: Record<string, unknown> };
  assert.equal(recorded.ok, true);
  assert.equal(recorded.output.status, 'detached');
  assert.equal(recorded.output.task_id, task.taskId);
  assert.equal(recorded.output.agent_id, task.agentId);
  assert.ok(events.some(event => event.type === 'tool.result.available' && event.toolUse.id === 'call-delegate'), 'published like any settled result');
  const synthetic = JSON.stringify(f.e.getHistoryMessages());
  assert.doesNotMatch(synthetic, /did not have a recorded result|syntheticToolResult/);

  // The next user turn sees the structured result, not a generic repair, and no completion yet.
  for await (const _ of f.e.sendUserText('anything new?')) { /* drain */ }
  assert.doesNotMatch(f.textOf(f.requests[1]), /did not have a recorded result/);
  assert.match(f.textOf(f.requests[1]), /detached/);
  assert.equal(f.notifications(f.requests[1]), 0);

  // The same run finishes: exactly one notification ever reaches the parent, then none.
  f.releaseChild();
  const statusOf = () => f.taskStore.get(task.taskId)!.status as string;
  for (let i = 0; i < 400 && statusOf() !== 'completed'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(statusOf(), 'completed');
  assert.equal(f.child.calls, 1, 'completed by the original run, not a relaunch');
  for await (const _ of f.e.sendUserText('and now?')) { /* drain */ }
  assert.equal(f.notifications(f.requests[2]), 1);
  assert.match(f.textOf(f.requests[2]), /CHILD_REPORT/);
  for await (const _ of f.e.sendUserText('once more')) { /* drain */ }
  assert.equal(f.notifications(f.requests[3]), 1, 'the terminal state is not announced again');
  assert.equal(f.taskStore.collectUnnotifiedCompletions(f.e.snapshot().session!.sessionDir).length, 0);
});

for (const reason of ['用户暂停了会话', 'Interrupted from neo web']) test(`"${reason}" while a sync delegation is unsettled: structured cancelled result and the child is stopped`, async (t) => {
  const f = await delegationFixture(t);
  const events = await f.interruptedTurn(reason);
  assert.equal(terminal(events), 'aborted_tools');
  const task = f.taskStore.list()[0];
  const recorded = f.toolResult()[0] as { ok: boolean; output: Record<string, unknown> };
  assert.equal(recorded.ok, false);
  assert.equal(recorded.output.status, 'cancelled');
  assert.equal(recorded.output.task_id, task.taskId);
  assert.equal(recorded.output.agent_id, task.agentId);
  assert.doesNotMatch(JSON.stringify(f.e.getHistoryMessages()), /did not have a recorded result|syntheticToolResult/);
  for (let i = 0; i < 400 && task.status !== 'killed'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(task.status, 'killed');
  assert.equal(f.child.signal?.aborted, true);
  for await (const _ of f.e.sendUserText('status?')) { /* drain */ }
  assert.doesNotMatch(f.textOf(f.requests[1]), /did not have a recorded result/);
  assert.equal(f.notifications(f.requests[1]), 0, 'a stopped run was already reported through the cancelled result');
});

test('a call that never started its delegation still gets the generic repair (nothing to report)', async () => {
  const tools = new ToolRegistry();
  tools.register({ name: 'probe', description: 'test', inputSchema: { type: 'object' }, metadata: { readOnly: true, concurrent: true, visible: true }, async call(_input, ctx) { await new Promise<void>(resolve => ctx.abortSignal?.addEventListener('abort', () => resolve(), { once: true })); return { ok: false, output: 'late' }; } });
  const requests: string[] = []; const controller = new AbortController();
  const e = engine({ async *stream(request) {
    requests.push(JSON.stringify(request.messages));
    if (requests.length === 1) yield { type: 'tool_use', toolUse: { id: 'p1', name: 'probe', input: { description: 'Run the test probe' } } };
    else yield { type: 'assistant_message', message: createTextMessage('assistant', 'ok') };
    yield { type: 'response_completed' };
  } }, tools);
  for await (const event of e.sendUserText('test', { abortSignal: controller.signal })) if (event.type === 'tool.started') controller.abort('stop');
  for await (const _ of e.sendUserText('again')) { /* drain */ }
  assert.match(requests[1], /did not have a recorded result/, 'tools without an interruptedResult hook keep the generic repair');
});
