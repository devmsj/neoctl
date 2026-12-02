// What a terminal step looks like in a real terminal: the prompt and command, then exactly the output this
// interaction produced. A later interaction with the same terminal appends to it: typed input or a signal,
// then the new output. Nothing here repeats earlier output.
import { createTerminalAnsi } from './terminal-ansi.mjs'
const TERMINAL_TOOLS = new Set(['terminal_run', 'terminal_control'])
const OMITTED = /\n?\[\.\.\. (\d+) characters omitted \.\.\.\]\n?/g
const CONTROL_KEYS = { 3: '^C', 4: '^D', 26: '^Z', 27: '^[', 8: '^H', 127: '^?' }

export const isTerminalTool = name => TERMINAL_TOOLS.has(name)

/** Decode SGR colors per stream, continuing across interleaved parts: a style set on stdout survives a stderr
 * line in between, as each stream is its own byte sequence. Returns each part's own spans. */
export function decodeTerminalParts(parts) {
  const decoders = {}, seen = {}
  return parts.map(part => {
    if (part.gap !== undefined) return part
    const decoder = decoders[part.stream] ||= createTerminalAnsi({ maxChars: Infinity })
    const state = seen[part.stream] ||= { count: 0, last: 0 }
    const all = decoder.push(part.text)
    // The previous last span may have grown by merging with this part's first text.
    const spans = all.slice(Math.max(0, state.count - 1)).map(span => ({ text: span.text, style: span.style }))
    if (state.count > 0 && spans.length) {
      spans[0] = { ...spans[0], text: spans[0].text.slice(state.last) }
      if (!spans[0].text) spans.shift()
    }
    state.count = all.length
    state.last = all.at(-1)?.text.length || 0
    return { stream: part.stream, spans }
  })
}

/** The terminal session a step belongs to (a run only has one while it keeps running). */
export function terminalSessionOf(line) {
  if (!isTerminalTool(line?.toolName)) return undefined
  return line.observation?.session_id || line.activity?.input?.session_id || undefined
}

/** Like a terminal: a carriage return moves back to the start of the line, so only the last overwrite shows. */
export function applyCarriageReturns(text) {
  if (!text.includes('\r')) return text
  return text.replace(/\r+\n/g, '\n').split('\n').map(line => {
    if (!line.includes('\r')) return line
    const parts = line.split('\r')
    for (let index = parts.length - 1; index >= 0; index--) if (parts[index]) return parts[index]
    return ''
  }).join('\n')
}

function lastSegment(path) {
  if (typeof path !== 'string' || !path.trim()) return ''
  const parts = path.trim().split(/[\\/]+/).filter(Boolean)
  return parts.at(-1) || path.trim()
}

/** Ordered output parts: live chunks keep stdout/stderr interleaved; a finished step shows its result, unless the
 * chunks it streamed account for exactly that result (then their order is the true one). */
function outputParts(line, finished) {
  const result = line.observation || {}
  const chunks = (Array.isArray(line.toolStream?.chunks) ? line.toolStream.chunks : [])
    .filter(chunk => (chunk?.stream === 'stdout' || chunk?.stream === 'stderr') && typeof chunk.text === 'string')
  let parts
  if (!finished && chunks.length) parts = chunks.map(chunk => [chunk.stream, chunk.text])
  else if (!finished) parts = [['stdout', typeof result.stdout === 'string' ? result.stdout : ''], ['stderr', typeof result.stderr === 'string' ? result.stderr : '']]
  else {
    const joined = stream => chunks.filter(chunk => chunk.stream === stream).map(chunk => chunk.text).join('')
    const stdout = typeof result.stdout === 'string' ? result.stdout : ''
    const stderr = typeof result.stderr === 'string' ? result.stderr : ''
    parts = chunks.length && joined('stdout') === stdout && joined('stderr') === stderr
      ? chunks.map(chunk => [chunk.stream, chunk.text])
      : [['stdout', stdout], ['stderr', stderr]]
  }
  const merged = []
  for (const [stream, text] of parts) {
    if (!text) continue
    const last = merged.at(-1)
    if (last?.stream === stream) last.text += text
    else merged.push({ stream, text })
  }
  const output = []
  for (const part of merged) {
    const text = applyCarriageReturns(part.text.replace(/\r\n/g, '\n'))
    let index = 0
    for (const match of text.matchAll(OMITTED)) {
      if (match.index > index) output.push({ stream: part.stream, text: text.slice(index, match.index) })
      output.push({ gap: Number(match[1]) })
      index = match.index + match[0].length
    }
    if (index < text.length) output.push({ stream: part.stream, text: text.slice(index) })
  }
  // Finished output ends where its text ends; live output keeps a final newline so the cursor sits below it.
  for (let index = output.length - 1; index >= 0; index--) {
    const part = output[index]
    if (part.gap !== undefined) break
    const text = finished ? part.text.trimEnd() : part.text.replace(/[ \t]+$/, '').replace(/\n{2,}$/, '\n')
    if (text) { output[index] = { ...part, text }; break }
    output.splice(index, 1)
  }
  return output
}

/** Typed input as it would appear: printable text, Enter as a line break, control keys in caret notation. */
export function echoInput(chars) {
  const keys = []
  let text = ''
  const flush = () => { if (text) keys.push({ text }); text = '' }
  for (const ch of String(chars).replace(/\r\n?/g, '\n')) {
    const code = ch.codePointAt(0)
    if (ch === '\n' || ch === '\t' || (code >= 32 && code !== 127)) { text += ch; continue }
    flush()
    keys.push({ key: CONTROL_KEYS[code] || `^${String.fromCharCode((code + 64) % 128)}` })
  }
  flush()
  const last = keys.at(-1)
  if (last?.text) last.text = last.text.replace(/\n$/, '')
  return keys.filter(key => key.key || key.text)
}

export function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
  const minutes = Math.floor(ms / 60_000), seconds = Math.round((ms % 60_000) / 1000)
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

function endState(line, phase, run, finished) {
  const result = line.observation || {}
  if (phase === 'generating') return { kind: 'draft' }
  if (phase === 'interrupted') return { kind: 'interrupted' }
  if (phase === 'queued') return { kind: 'queued' }
  if (!finished) return { kind: 'live' }
  const duration = typeof result.duration_ms === 'number' && result.duration_ms >= 2000 ? formatDuration(result.duration_ms) : ''
  if (line.toolError && result.exit_code === undefined && !result.status) return { kind: 'error', text: line.toolError }
  if (result.status === 'running') return { kind: run ? 'background' : 'continues' }
  if (result.status === 'timed_out') return { kind: 'timeout', duration }
  if (result.status === 'killed') return { kind: 'killed', signal: result.signal, code: result.exit_code, duration }
  if (result.status === 'failed') return { kind: 'failed', duration }
  if (result.status === 'lost') return { kind: 'interrupted' }
  // A command's own success needs no words; a terminal that ends during a later interaction says so.
  if (typeof result.exit_code === 'number' && (result.exit_code !== 0 || !run)) return { kind: 'exit', code: result.exit_code, duration }
  return { kind: 'ok', duration }
}

const TONES = { draft: 'live', live: 'live', queued: 'live', ok: 'ok', background: 'live', continues: 'ok', interrupted: 'muted' }

export function terminalView(line, phase) {
  if (!isTerminalTool(line?.toolName)) return null
  const input = line.activity?.input || {}, result = line.observation || {}
  const run = line.toolName === 'terminal_run'
  const finished = !!line.titleStatus || phase === 'completed' || phase === 'failed'
  const commandSource = run ? input.cmd : result.command
  const command = typeof commandSource === 'string' ? commandSource.replace(/\r\n?/g, '\n').replace(/\s+$/, '') : ''
  const output = phase === 'generating' ? [] : outputParts(line, finished)
  const typed = !run && typeof input.chars === 'string' && input.chars ? echoInput(input.chars) : []
  const signal = !run && ['interrupt', 'terminate', 'kill'].includes(input.signal) ? input.signal : undefined
  const end = endState(line, phase, run, finished)
  const size = output.reduce((total, part) => total + (part.text?.length || 1), 0)
  return {
    mode: 'terminal', terminal: true, run,
    key: [line.id, end.kind, command.length, size, typed.length, signal || ''].join(':'),
    dir: run ? lastSegment(input.workdir) : '',
    command, output, typed, signal, end,
    tone: end.kind === 'exit' ? (end.code === 0 ? 'ok' : 'fail') : TONES[end.kind] || 'fail',
    live: end.kind === 'live' || end.kind === 'draft',
    draft: end.kind === 'draft',
  }
}

/** How much a step adds to the terminal; a poll that returned nothing adds nothing. */
export function terminalViewSize(view) {
  if (!view?.terminal) return 0
  if (view.run) return 1
  return view.output.length + view.typed.length + (view.signal ? 1 : 0) + (['ok', 'continues', 'live', 'queued', 'draft'].includes(view.end.kind) ? 0 : 1)
}
