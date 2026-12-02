import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundTerminalText, terminalProjection, terminalResultText } from '../../src/web/terminal-presentation.js';
import { toolObservationResult } from '../../src/web/tool-observation-result.js';
import { toToolOutput } from '../../src/tools/builtins/exec-tool.js';
import type { ExecProcessResult } from '../../src/tools/builtins/exec-process-manager.js';

const legacy = {
  status: 'exited', session_id: '1_ab', process_id: 9, command: 'npm test', description: 'run', cwd: 'C:\\w', shell: 'powershell', tty: false,
  exit_code: 0, signal: null, termination_reason: 'completed', duration_ms: 320, timed_out: false, stdout: '\n  first\n\n\tlast  \n\n', stderr: '',
  output_chars: { stdout: 20, stderr: 0 }, omitted_chars: { stdout: 0, stderr: 0 }, owner_session_id: 'o', started_at: 1, finished_at: 2,
  output_kind: 'incremental', output_cursor_unit: 'utf8_bytes', stream_mode: 'separate', output_ranges: {}, output_ref: { availability: 'available' },
};

test('current and older terminal results project to one shape: the state and the output, whitespace intact', () => {
  assert.deepEqual(terminalProjection('terminal_run', legacy), { exit_code: 0, duration_ms: 320, stdout: legacy.stdout });
  assert.deepEqual(toolObservationResult('terminal_run', legacy), { exit_code: 0, duration_ms: 320, stdout: legacy.stdout });
  assert.deepEqual(toolObservationResult('terminal_run', { session_id: '2_cd', status: 'running', duration_ms: 10000, stdout: 'listening' }),
    { session_id: '2_cd', status: 'running', duration_ms: 10000, stdout: 'listening' });
  // A later interaction recorded by an older version keeps the session command as context.
  assert.equal(toolObservationResult('terminal_control', { ...legacy, command: 'npm run dev', status: 'running' })?.command, 'npm run dev');
  assert.equal(terminalProjection('terminal_run', { exit_code: null, status: 'exited', timed_out: true }).status, 'timed_out');
});

test('long output keeps its start and above all its end, marked like the model-side window', () => {
  const text = 'H'.repeat(5000) + 'x'.repeat(20000) + 'T'.repeat(12000);
  const bounded = boundTerminalText(text);
  assert.ok(bounded.startsWith('H'.repeat(4000)));
  assert.ok(bounded.endsWith('T'.repeat(12000)));
  assert.match(bounded, /\n\[\.\.\. 21000 characters omitted \.\.\.\]\n/);
  assert.equal(boundTerminalText('short'), 'short');
});

test('the line text is a single status line, never the output', () => {
  for (const [input, expected] of [
    [{ exit_code: 0, stdout: 'big output' }, 'exit 0'], [{ exit_code: 7 }, 'exit 7'], [{ status: 'running', session_id: 's' }, 'running'],
    [{ status: 'timed_out' }, 'timed out'], [{ status: 'killed', signal: 'SIGTERM' }, 'killed SIGTERM'], [{ ...legacy, exit_code: 3 }, 'exit 3'],
    [{ error: 'Unknown terminal session: x\nmore' }, 'Unknown terminal session: x'],
  ] as const) assert.equal(terminalResultText(input), expected);
});

test('the model gets only what it lacks: state, duration and non-empty output', () => {
  const base = { session_id: '3_ef', process_id: 1, command: 'x', cwd: 'c', shell: 'sh', tty: false, signal: null, termination_reason: null,
    duration_ms: 5, timed_out: false, stdout: '', stderr: '', started_at: 0, finished_at: null } as unknown as ExecProcessResult;
  assert.deepEqual(toToolOutput({ ...base, status: 'exited', exit_code: 0, stdout: 'ok\n' }), { exit_code: 0, duration_ms: 5, stdout: 'ok\n' });
  assert.deepEqual(toToolOutput({ ...base, status: 'running', exit_code: null }), { session_id: '3_ef', status: 'running', duration_ms: 5 });
  assert.deepEqual(toToolOutput({ ...base, status: 'running', exit_code: null }, { sessionId: false }), { status: 'running', duration_ms: 5 });
  assert.deepEqual(toToolOutput({ ...base, status: 'timed_out', exit_code: null, signal: 'SIGTERM', stderr: 'e' }), { status: 'timed_out', signal: 'SIGTERM', duration_ms: 5, stderr: 'e' });
});
