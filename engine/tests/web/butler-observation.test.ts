import assert from 'node:assert/strict';
import test from 'node:test';
import { butlerTools, BUTLER_ONLY } from '../../src/tools/builtins/butler-tools.js';
import { readFileTool } from '../../src/tools/builtins/filesystem-tools.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { runToolUseToMessages } from '../../src/tools/run-tool-use.js';
import type { ToolUseContext } from '../../src/tools/tool.js';
import { toolObservationResult } from '../../src/web/tool-observation-result.js';
import { toolActivity } from '../../src/web/tool-activity.js';
import { restoreWebHistoryLines } from '../../src/web/index.js';
import { createToolResultMessage } from '../../src/types/messages.js';

test('butler provider and execution schemas use the same runtime description contract as file_read', async () => {
  const base = new ToolRegistry(); base.register(readFileTool);
  const tools = butlerTools(base), defs = tools.definitions();
  const ordinary = defs.find(d => d.name === 'file_read')!;
  for (const name of BUTLER_ONLY) {
    const tool = tools.get(name)!, schema = defs.find(d => d.name === name)!.inputSchema;
    assert.ok(tool.metadata.visible);
    assert.deepEqual(schema.properties!.description, ordinary.inputSchema.properties!.description);
    assert.ok(schema.required?.includes('description'));
    const fields = name === 'wake_me' ? { after: 90, note: 'Check back.' } : name === 'cancel_wake' ? { wakeId: 'wake-test' } : ['duty_set', 'duty_remove'].includes(name) ? { id: 'test' } : {};
    const input = { description: 'Review this duty', ...fields };
    const context = { tools, emit() {} } as unknown as ToolUseContext;
    const run = async (args: object) => (await runToolUseToMessages({ name, id: 'test', input: args }, context))[0]!.blocks[0]!;
    // The description passes validation; the separate mode check then rejects this non-butler context.
    const valid = await run(input), missing = await run(fields);
    assert.ok(valid.type === 'tool_result' && !valid.ok); assert.match(JSON.stringify(valid.output), /Only the main agent/);
    assert.ok(missing.type === 'tool_result' && !missing.ok); assert.match(JSON.stringify(missing.output), /description/);
    assert.equal(toolActivity(input, 'running').input.description, input.description);
  }
});

test('history joins only the tool block from an internal call envelope, never its prose or raw result', () => {
  const input = { description: 'Report greenhouse condition', id: 'opaque-key', result: 'Healthy.' };
  const request = { id: 'call', name: 'duty_set', input };
  const messages = [{ id: 'assistant', role: 'assistant', isMeta: true, metadata: { syntheticToolUse: true },
    blocks: [{ type: 'text', text: 'Internal envelope' }, { type: 'tool_use', ...request }] },
    createToolResultMessage(request, true, { id: input.id, status: 'active' })];
  const lines = restoreWebHistoryLines({ engine: { getDisplayEntries: () => messages.map(message => ({ type: 'message', message })) } } as never);
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0]!.activity, { phase: 'completed', input, truncated: undefined });
  assert.equal(lines[0]!.text, '');
  assert.doesNotMatch(JSON.stringify(lines[0]!.toolDisplay), /opaque-key/);
  assert.doesNotMatch(JSON.stringify(lines), /Internal envelope/);
});

test('butler observations project list results, omit history/session metadata and suppress machine-authored worker notes', () => {
  const duty = { id: 'a', title: 'Garden', status: 'active', result: { text: 'Watered', at: 'stamp' }, history: [{ text: 'old' }] };
  assert.deepEqual(toolObservationResult('duty_list', [duty]), { duties: [{ id: 'a', title: 'Garden', status: 'active', result: 'Watered' }] });
  const alarm = { wakeId: 'wake', sessionId: 'private', taskKey: 'a', kind: 'alarm', dueAt: 'due', status: 'scheduled', note: 'Check garden' };
  const { sessionId, kind, ...shown } = alarm;
  assert.deepEqual(toolObservationResult('list_wakes', [alarm, { ...alarm, kind: undefined, note: 'Review subagent private (task machine-id).' }]),
    { wakes: [{ wakeId: 'wake', dueAt: 'due', status: 'scheduled', worker: true }, shown], more: 0 });
  const recent = toolObservationResult('list_wakes', Array.from({ length: 9 }, (_, i) => ({ ...alarm, note: String(i) })))!;
  assert.equal(recent.more, 1); assert.equal((recent.wakes as Array<{note: string}>)[0]?.note, '8');
  assert.deepEqual(toolObservationResult('duty_remove', { id: 'a', removed: true, alarms: [alarm] }), { id: 'a', removed: true, remaining: 1 });
});
