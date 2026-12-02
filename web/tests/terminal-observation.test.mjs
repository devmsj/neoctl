import test from 'node:test'
import assert from 'node:assert/strict'
import { applyCarriageReturns, decodeTerminalParts, echoInput, formatDuration, terminalSessionOf, terminalView, terminalViewSize } from '../src/terminal-observation.mjs'
import { terminalObservation } from '../src/tool-runtime-observation.mjs'

const run = (extra = {}) => ({ id: 1, toolName: 'terminal_run', titleStatus: 'success', activity: { input: { cmd: 'npm test', workdir: 'C:\\work\\neoctl\\web' } }, observation: { exit_code: 0, duration_ms: 812, stdout: 'ok 1\nok 2\n' }, ...extra })
const control = (input, observation, extra = {}) => ({ id: 2, toolName: 'terminal_control', titleStatus: 'success', activity: { input: { session_id: 's1', ...input } }, observation, ...extra })

test('a run reads like a terminal: prompt with the working folder, command, output; success needs no words', () => {
  const view = terminalView(run(), 'completed')
  assert.equal(view.dir, 'web')
  assert.equal(view.command, 'npm test')
  assert.deepEqual(view.output, [{ stream: 'stdout', text: 'ok 1\nok 2' }])
  assert.equal(view.end.kind, 'ok')
  assert.equal(view.end.duration, '', 'short commands carry no duration')
  assert.equal(view.tone, 'ok')
  assert.equal(terminalView({ toolName: 'file_read' }, 'completed'), null)
})

test('failure, timeout, kill, background and long durations are named once, at the end', () => {
  assert.deepEqual(terminalView(run({ observation: { exit_code: 2, duration_ms: 65_000 } }), 'failed').end, { kind: 'exit', code: 2, duration: '1m 05s' })
  assert.equal(terminalView(run({ observation: { exit_code: 2 } }), 'failed').tone, 'fail')
  assert.equal(terminalView(run({ observation: { status: 'timed_out', duration_ms: 3000 } }), 'failed').end.kind, 'timeout')
  assert.equal(terminalView(run({ observation: { status: 'killed', signal: 'SIGTERM' } }), 'failed').end.signal, 'SIGTERM')
  const background = terminalView(run({ observation: { status: 'running', session_id: 's1', stdout: 'listening' } }), 'completed')
  assert.equal(background.end.kind, 'background')
  assert.equal(background.tone, 'live')
  assert.equal(terminalSessionOf(run({ observation: { status: 'running', session_id: 's1' } })), 's1')
})

test('a later interaction appends: typed input or a signal, then only its own output; the session ending shows its code', () => {
  const typed = terminalView(control({ chars: 'y\n' }, { status: 'running', stdout: 'Proceeding\n' }), 'completed')
  assert.equal(typed.run, false)
  assert.deepEqual(typed.typed, [{ text: 'y' }])
  assert.deepEqual(typed.output, [{ stream: 'stdout', text: 'Proceeding' }])
  assert.equal(typed.end.kind, 'continues')
  const stop = terminalView(control({ signal: 'interrupt' }, { exit_code: 130 }), 'completed')
  assert.equal(stop.signal, 'interrupt')
  assert.deepEqual(stop.end, { kind: 'exit', code: 130, duration: '' })
  const ended = terminalView(control({ chars: '' }, { exit_code: 0 }), 'completed')
  assert.equal(ended.end.kind, 'exit')
  assert.equal(ended.tone, 'ok')
  const empty = terminalView(control({ chars: '' }, { status: 'running' }), 'completed')
  assert.equal(terminalViewSize(empty), 0, 'a poll that returned nothing adds nothing')
  assert.equal(terminalViewSize(typed), 2)
  assert.equal(terminalSessionOf(control({}, {})), 's1')
})

test('live output keeps stdout/stderr order from chunks, and a final newline so the cursor sits below', () => {
  const live = { id: 3, toolName: 'terminal_run', live: true, activity: { input: { cmd: 'build' } }, toolStream: { chunks: [{ stream: 'stdout', text: 'a\n' }, { stream: 'stderr', text: 'warn\n' }, { stream: 'stdout', text: 'b\n\n\n' }] }, observation: { session_id: 's9', status: 'running' } }
  const view = terminalView(live, 'running')
  assert.deepEqual(view.output, [{ stream: 'stdout', text: 'a\n' }, { stream: 'stderr', text: 'warn\n' }, { stream: 'stdout', text: 'b\n' }])
  assert.equal(view.live, true)
  assert.equal(view.end.kind, 'live')
  // Finished: the streamed chunks account for the result exactly, so their interleaving is kept.
  const done = terminalView({ ...live, live: false, titleStatus: 'success', observation: { exit_code: 0, stdout: 'a\nb\n\n\n', stderr: 'warn\n' } }, 'completed')
  assert.deepEqual(done.output.map(part => part.stream), ['stdout', 'stderr', 'stdout'])
  // A poll's chunks only cover its wait; the result (all unread output) wins.
  const poll = terminalView(control({ chars: '' }, { status: 'running', stdout: 'earlier\nlater\n' }, { toolStream: { chunks: [{ stream: 'stdout', text: 'later\n' }] } }), 'completed')
  assert.deepEqual(poll.output, [{ stream: 'stdout', text: 'earlier\nlater' }])
})

test('a command being written shows a cursor after it; omitted output and carriage returns read like a terminal', () => {
  const draft = terminalView({ id: 4, toolName: 'terminal_run', live: true, activity: { input: { cmd: 'npm r' } } }, 'generating')
  assert.equal(draft.draft, true)
  assert.deepEqual(draft.output, [])
  const omitted = terminalView(run({ observation: { exit_code: 0, stdout: 'head\n[... 1234 characters omitted ...]\ntail' } }), 'completed')
  assert.deepEqual(omitted.output, [{ stream: 'stdout', text: 'head' }, { gap: 1234 }, { stream: 'stdout', text: 'tail' }])
  assert.equal(applyCarriageReturns('10%\r50%\r100%\ndone\r\n'), '100%\ndone\n')
  assert.deepEqual(echoInput('ab\u0003\r\n'), [{ text: 'ab' }, { key: '^C' }])
  assert.deepEqual(echoInput('q'), [{ text: 'q' }])
  assert.equal(formatDuration(2345), '2.3s')
})

test('colors continue per stream across interleaved parts and split escape sequences', () => {
  const parts = decodeTerminalParts([{ stream: 'stdout', text: '\u001b[3' }, { stream: 'stderr', text: 'warn ' }, { stream: 'stdout', text: '1mred' }, { gap: 5 }, { stream: 'stdout', text: ' still\u001b[0m plain' }])
  assert.deepEqual(parts[0].spans, [])
  assert.deepEqual(parts[1].spans.map(span => span.text), ['warn '])
  assert.equal(parts[2].spans[0].text, 'red')
  assert.match(parts[2].spans[0].style.color, /terminal-color-1/)
  assert.deepEqual(parts[3], { gap: 5 })
  assert.deepEqual(parts[4].spans.map(span => [span.text, !!span.style.color]), [[' still', true], [' plain', false]])
})

test('an error without a result is shown as the step outcome', () => {
  const view = terminalView({ id: 5, toolName: 'terminal_control', kind: 'error', titleStatus: 'failure', toolError: 'Unknown terminal session: x', activity: { input: { session_id: 'x' } }, observation: {} }, 'failed')
  assert.deepEqual(view.end, { kind: 'error', text: 'Unknown terminal session: x' })
  assert.equal(view.tone, 'fail')
})

test('a later interaction gets its session command from the terminal record, else from the run that started it', () => {
  const poll = control({ chars: '' }, { status: 'running' })
  assert.equal(terminalObservation(poll, [{ kind: 'terminal', sessionId: 's1', command: 'npm run dev' }]).observation.command, 'npm run dev')
  const started = { toolName: 'terminal_run', activity: { input: { cmd: 'npm run watch' } }, observation: { session_id: 's1', status: 'running' } }
  assert.equal(terminalObservation(poll, [], [started, poll]).observation.command, 'npm run watch')
  assert.equal(terminalObservation(poll, [], []), poll)
  // A run's own recorded result is never replaced by the session's later state.
  const finished = run({ observation: { status: 'running', session_id: 's1' } })
  assert.equal(terminalObservation(finished, [{ kind: 'terminal', sessionId: 's1', status: 'exited', exitCode: 1 }]), finished)
})
