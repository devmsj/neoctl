import assert from 'node:assert/strict';
import test from 'node:test';
import { createTaskNotificationMessage, createTextMessage } from '../../src/types/messages.js';
import { AGENT_COMM_TEXT_LIMIT, agentCommForNotification, agentCommForToolResult, agentCommForToolUse, agentPeerIndex, mergeAgentComm, resolveAgentComm } from '../../src/web/agent-comm.js';
import { restoreWebHistoryLines } from '../../src/web/index.js';
import type { Message } from '../../src/types/messages.js';

test('restored history: call and result merge into one primary communication line; completions become final reports', () => {
  const call: Message = { id: 'a1', role: 'assistant', createdAt: '2026-11-30T00:00:00.000Z', blocks: [{ type: 'tool_use', id: 'c1', name: 'subagent_message', input: { target: 'reviewer', message: '补充：检查暗色主题' } }] };
  const result: Message = { id: 'r1', role: 'tool_result', createdAt: '2026-11-30T00:00:01.000Z', blocks: [{ type: 'tool_result', toolUseId: 'c1', name: 'subagent_message', ok: true, output: { status: 'queued', message_id: 'm', task_id: 't', pending_messages: 1 } }] };
  const done = createTaskNotificationMessage({ taskId: 't', agentId: 'a', status: 'completed', type: 'agent', content: '已检查，无问题', reportStatus: 'completed', displaySource: 'agent_report', description: '主题检查' });
  const engine = { getDisplayEntries: () => [call, result, done].map(message => ({ type: 'message' as const, message })), getTimingRecords: () => [], getLastCompactOffset: () => -1 };
  const lines = restoreWebHistoryLines({ engine } as never) as Array<Record<string, any>>;
  const comms = lines.filter(line => line.agentComm);
  assert.equal(comms.length, 2);
  assert.deepEqual([comms[0].presentationLevel, comms[0].agentComm], ['primary', { kind: 'message', direction: 'down', target: 'reviewer', taskId: 't', text: '补充：检查暗色主题', status: 'queued' }]);
  assert.deepEqual([comms[1].kind, comms[1].agentComm.kind, comms[1].agentComm.text, comms[1].agentComm.taskId], ['meta', 'final', '已检查，无问题', 't']);
});

test('parent -> subagent: only what the parent wrote and the delivery status, never parameters', () => {
  const message = agentCommForToolUse('subagent_message', { target: 'reviewer', message: '请同时检查暗色主题' });
  assert.deepEqual(message, { kind: 'message', direction: 'down', target: 'reviewer', text: '请同时检查暗色主题' });
  const merged = mergeAgentComm(agentCommForToolResult('subagent_message', { status: 'queued', message_id: 'm1', task_id: 't1', pending_messages: 1 }, true), message);
  assert.deepEqual(merged, { kind: 'message', direction: 'down', target: 'reviewer', taskId: 't1', text: '请同时检查暗色主题', status: 'queued' });

  const resume = mergeAgentComm(agentCommForToolResult('subagent_resume', { status: 'resumed', task_id: 't1', run_generation: 2 }, true), agentCommForToolUse('subagent_resume', { task_id: 't1', directive: '改用方案 B' }));
  assert.deepEqual(resume, { kind: 'resume', direction: 'down', taskId: 't1', text: '改用方案 B', status: 'resumed' });
  assert.equal(agentCommForToolResult('subagent_message', { status: 'failed', error: 'x' }, false), undefined, 'failures keep the ordinary error display');
});

test('every exchange is named by the subagent label the switcher shows; foreign ids are never shown', () => {
  const index = agentPeerIndex([
    { taskId: 'mx2vvktx-pvcd2cwx', agentId: 'agent-7f3a9c21', description: '核对前端暗色主题', names: ['reviewer'] },
    { taskId: 'mx2vvkty-aaaa1111', agentId: 'agent-8b', description: '接口核对' },
  ]);
  const byAlias = resolveAgentComm({ kind: 'message', direction: 'down', target: 'reviewer', text: 'hi' }, index);
  assert.deepEqual(byAlias, { kind: 'message', direction: 'down', text: 'hi', peer: '核对前端暗色主题', taskId: 'mx2vvktx-pvcd2cwx' });
  assert.equal(resolveAgentComm({ kind: 'message', direction: 'down', target: 'agent-7f3a9c21' }, index).peer, '核对前端暗色主题', 'agent ids resolve too');
  assert.equal(resolveAgentComm({ kind: 'resume', direction: 'down', taskId: 'mx2vvkty-aaaa1111' }, index).peer, '接口核对');
  // The current task label wins over the label recorded at call time.
  assert.equal(resolveAgentComm({ kind: 'final', direction: 'up', peer: '旧描述', taskId: 'mx2vvkty-aaaa1111' }, index).peer, '接口核对');
  // Unknown: a human target name is kept, an opaque id and the foreign task id are dropped.
  assert.deepEqual(resolveAgentComm({ kind: 'message', direction: 'down', target: 'writer' }, index), { kind: 'message', direction: 'down', peer: 'writer' });
  assert.deepEqual(resolveAgentComm({ kind: 'message', direction: 'down', target: 'zz9vvktx-qqqq2cwx', taskId: 'zz9vvktx-qqqq2cwx' }, index), { kind: 'message', direction: 'down' });
  // In a subagent's own view its reports name itself.
  assert.equal(resolveAgentComm({ kind: 'report', direction: 'up', text: '一半' }, new Map(), '核对前端暗色主题').peer, '核对前端暗色主题');
});

test('delegation shows the assignment and only an authorized final report', () => {
  const started = agentCommForToolUse('subagent_run', { prompt: '核对接口', description: '接口核对', name: 'api', run_in_background: false, disallowed_tools: ['file_edit'] });
  assert.deepEqual(started, { kind: 'delegate', direction: 'down', peer: '接口核对', text: '核对接口' });
  const authorized = agentCommForToolResult('subagent_run', { status: 'completed', task_id: 't', displaySource: 'agent_report', content: '全部通过' }, true);
  assert.deepEqual(mergeAgentComm(authorized, started)?.reply, { text: '全部通过', truncated: false, status: 'completed' });
  const unproven = agentCommForToolResult('subagent_run', { status: 'completed', task_id: 't', content: 'hidden fallback text' }, true);
  assert.equal(unproven?.reply, undefined, 'content without a display source is never shown');
  assert.deepEqual(agentCommForToolResult('subagent_run', { status: 'async_launched', task_id: 't' }, true), { kind: 'delegate', direction: 'down', taskId: 't', status: 'async_launched' });
});

test('subagent reports: draft is a progress report, completed/incomplete is the final report; long text is clipped', () => {
  assert.deepEqual(agentCommForToolUse('subagent_report', { content: '完成一半', status: 'draft' }), { kind: 'report', direction: 'up', status: 'draft', text: '完成一半' });
  assert.deepEqual(agentCommForToolResult('subagent_report', { report: 'INCOMPLETE: 缺少权限', status: 'incomplete', final: true }, true), { kind: 'final', direction: 'up', status: 'incomplete', text: 'INCOMPLETE: 缺少权限' });
  const long = agentCommForToolUse('subagent_report', { content: 'x'.repeat(AGENT_COMM_TEXT_LIMIT + 50), status: 'completed' });
  assert.equal(long?.text?.length, AGENT_COMM_TEXT_LIMIT);
  assert.equal(long?.truncated, true);
  assert.equal(agentCommForToolUse('file_read', { path: 'a' }), undefined);
});

test('background completion notifications show their body only with an authorized display source', () => {
  const authorized = createTaskNotificationMessage({ taskId: 't', agentId: 'a', status: 'completed', type: 'agent', content: '结论：可以上线', reportStatus: 'completed', displaySource: 'agent_report', description: '上线核对' });
  assert.deepEqual(agentCommForNotification(authorized), { kind: 'final', direction: 'up', peer: '上线核对', taskId: 't', status: 'completed', text: '结论：可以上线' });
  const legacy = createTaskNotificationMessage({ taskId: 't', agentId: 'a', status: 'completed', type: 'agent', content: 'unverified', reportStatus: 'completed' });
  assert.equal(agentCommForNotification(legacy)?.text, undefined);
  const failed = createTaskNotificationMessage({ taskId: 't', agentId: 'a', status: 'failed', type: 'agent', content: 'Model error' });
  assert.equal(agentCommForNotification(failed)?.text, 'Model error');
  assert.equal(agentCommForNotification(createTaskNotificationMessage({ taskId: 't', agentId: 'a', status: 'running', type: 'progress', content: 'delta' })), undefined);
  assert.equal(agentCommForNotification(createTextMessage('user', 'plain')), undefined);
  // The model-facing notification text is unchanged by the display metadata.
  assert.ok(!(authorized.blocks[0] as { text: string }).text.includes('agent_report'));
});
