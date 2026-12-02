// One page shape for terminal results, for current results and the larger shape older versions recorded:
// the state of the interaction and the output it produced. The command, cwd and shell are the call's input.
export interface TerminalProjection {
  /** Absent for a normal exit. */
  status?: string;
  exit_code?: number;
  signal?: string | number;
  duration_ms?: number;
  /** Only while the terminal keeps running: later interactions refer to it. */
  session_id?: string;
  stdout?: string;
  stderr?: string;
  /** Older terminal_control results echoed (part of) the session's command. */
  command?: string;
}

const STREAM_HEAD_CHARS = 4_000;
const STREAM_TAIL_CHARS = 12_000;

/** Keep the start and, above all, the end of long output, marked like the model-side output window. */
export function boundTerminalText(text: string): string {
  if (text.length <= STREAM_HEAD_CHARS + STREAM_TAIL_CHARS) return text;
  let head = text.slice(0, STREAM_HEAD_CHARS);
  let tail = text.slice(text.length - STREAM_TAIL_CHARS);
  if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
  if (/^[\uDC00-\uDFFF]/.test(tail)) tail = tail.slice(1);
  return `${head}\n[... ${text.length - head.length - tail.length} characters omitted ...]\n${tail}`;
}

export function terminalProjection(toolName: string, data: Record<string, unknown>): TerminalProjection {
  const status = typeof data.status === 'string' && data.status !== 'exited' ? data.status
    : data.timed_out === true ? 'timed_out' : undefined;
  const projection: TerminalProjection = {};
  if (status) projection.status = status;
  if (typeof data.exit_code === 'number') projection.exit_code = data.exit_code;
  if (typeof data.signal === 'string' || typeof data.signal === 'number') projection.signal = data.signal;
  if (typeof data.duration_ms === 'number' && Number.isFinite(data.duration_ms)) projection.duration_ms = data.duration_ms;
  if (status === 'running' && typeof data.session_id === 'string') projection.session_id = data.session_id;
  for (const stream of ['stdout', 'stderr'] as const) {
    const value = data[stream];
    if (typeof value === 'string' && value) projection[stream] = boundTerminalText(value);
  }
  if (toolName === 'terminal_control' && typeof data.command === 'string' && data.command) projection.command = data.command.slice(0, 2_000);
  return projection;
}

/** One line only; the output itself is rendered from the observation projection. */
export function terminalResultText(data: Record<string, unknown>, ok = true): string {
  if (typeof data.error === 'string') return data.error.split('\n')[0]!.slice(0, 300);
  const status = typeof data.status === 'string' && data.status !== 'exited' ? data.status : data.timed_out === true ? 'timed_out' : undefined;
  if (status === 'running') return 'running';
  if (status === 'timed_out') return 'timed out';
  if (status === 'killed') return `killed${data.signal != null ? ` ${String(data.signal)}` : ''}`;
  if (status) return status;
  if (typeof data.exit_code === 'number') return `exit ${data.exit_code}`;
  return ok ? 'done' : 'failed';
}
