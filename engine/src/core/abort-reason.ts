/**
 * Abort reasons are plain strings (they flow into task errors, rejections and UI text), so the one reason that
 * must be told apart from a stop is a shared constant instead of a new reason type.
 *
 * A user interjection (the user sends a message while a run is busy) only cancels the parent's *waiting*:
 * a synchronous subagent delegation keeps running as a background task. Every other reason (pause, stop all,
 * session deletion, an explicit stop) terminates the delegated work as before.
 */
export const USER_INTERJECT_ABORT_REASON = "Interrupted to send queued web input";

export function isUserInterjectAbort(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true && signal.reason === USER_INTERJECT_ABORT_REASON;
}
