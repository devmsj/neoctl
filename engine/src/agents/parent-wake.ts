/**
 * Waking an idle main agent when its background subagents need it.
 *
 * Background subagent notifications normally ride on the main agent's next model request. When the main agent
 * is idle (its turn ended, waiting for the user), a finished, failed or blocked subagent starts a new main-agent
 * turn instead ("wake"), which then delivers every pending notification at its first request (coalesced).
 *
 * Rules:
 * - Only when the host reports the session idle (no run, stop, continuation, compaction or queued input; the
 *   execution is not paused or interrupted). While a run is active nothing happens here: the run delivers the
 *   notifications before its next request, and a notification that arrives after its last request wakes the
 *   session once the run ends.
 * - Candidates come from TaskStore.wakeCandidates (drafts never wake). Each candidate key wakes at most once;
 *   candidates already pending when a session becomes foreground do not wake it (they reach the next request).
 * - Several candidates arriving together (within the debounce window) produce one wake turn; never two turns
 *   at once, since a wake only starts from idle and the host's run makes it busy.
 * - A user Stop or Pause suppresses wakes for that session until the user next sends input or continues.
 * - At most `limit` wake turns per session without user input (AGENT_SUBAGENT_WAKE_LIMIT, default 10; 0 disables
 *   waking), so agents cannot keep each other busy forever.
 */

export const DEFAULT_PARENT_WAKE_LIMIT = 10;
export const DEFAULT_PARENT_WAKE_DEBOUNCE_MS = 250;

/** Runtime/model-facing note for a wake turn. English: it is sent to the model. */
export const PARENT_WAKE_REQUEST_NOTE = "No user message: background subagent notifications woke you while you were idle. "
  + "This turn is a runtime wake-up, not user input. Handle the task notifications (review results, decide on blocked workers, "
  + "resume or relaunch as needed, tell the user what changed); if nothing needs doing, reply briefly and end the turn.";

export function resolveParentWakeLimit(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AGENT_SUBAGENT_WAKE_LIMIT?.trim();
  if (!raw) return DEFAULT_PARENT_WAKE_LIMIT;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULT_PARENT_WAKE_LIMIT;
}

export interface ParentWakeHost {
  /** Foreground session key (session directory); undefined when there is no session to wake. */
  sessionKey(): string | undefined;
  /** Current wake candidate keys for that session (TaskStore.wakeCandidates). */
  candidates(sessionKey: string | undefined): string[];
  /** True only when a new turn may start now without disturbing anything. */
  isIdle(): boolean;
  /** Start one wake turn. Return false if it could not start (the candidates stay eligible). */
  startWake(): boolean;
  /** Called once per session when the cap stops further wakes until user input. */
  onLimitReached?(limit: number): void;
}

interface SessionWakeState { wakes: number; suppressed: boolean; limitNoticed: boolean; seen: Set<string> }

export class ParentWakeController {
  private readonly sessions = new Map<string, SessionWakeState>();
  private timer: NodeJS.Timeout | undefined;
  private disposed = false;
  private foregroundKey: string | undefined;
  readonly limit: number;
  private readonly debounceMs: number;

  constructor(private readonly host: ParentWakeHost, options: { limit?: number; debounceMs?: number } = {}) {
    this.limit = options.limit ?? resolveParentWakeLimit();
    this.debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_PARENT_WAKE_DEBOUNCE_MS);
  }

  private state(key = this.host.sessionKey()): SessionWakeState {
    const id = key ?? "";
    let state = this.sessions.get(id);
    if (!state) this.sessions.set(id, state = { wakes: 0, suppressed: false, limitNoticed: false, seen: new Set() });
    return state;
  }

  /** Something changed (task store, run ended): check again after the debounce window. */
  poke(): void {
    if (this.disposed || this.limit <= 0 || this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.check(); }, this.debounceMs);
    this.timer.unref?.();
  }

  /** The user sent input or continued: the cap restarts and a Stop/Pause suppression ends. */
  noteUserInput(): void {
    const state = this.state();
    state.wakes = 0;
    state.suppressed = false;
    state.limitNoticed = false;
  }

  /** The user stopped or paused the session: no wakes until noteUserInput. */
  suppress(): void {
    this.state().suppressed = true;
  }

  /** A session became foreground: what is pending now reaches its next request instead of waking it.
   * check() does this itself on the first look at a session; hosts may call it eagerly at a switch. */
  markCurrentSeen(): void {
    const key = this.host.sessionKey();
    if (key === undefined) return;
    this.foregroundKey = key;
    const state = this.state(key);
    for (const candidate of this.host.candidates(key)) state.seen.add(candidate);
  }

  /** Evaluate now (tests call this directly; poke() debounces into it). Returns true when a wake turn started. */
  check(): boolean {
    if (this.disposed || this.limit <= 0) return false;
    const key = this.host.sessionKey();
    if (key === undefined) return false;
    const state = this.state(key);
    const candidates = this.host.candidates(key);
    if (key !== this.foregroundKey) {
      // First look at this session (startup or a session switch): pending work waits for its next request.
      this.foregroundKey = key;
      for (const candidate of candidates) state.seen.add(candidate);
      return false;
    }
    // Delivered candidates never come back (keys carry the run generation): forget them.
    for (const seen of [...state.seen]) if (!candidates.includes(seen)) state.seen.delete(seen);
    const fresh = candidates.filter((candidate) => !state.seen.has(candidate));
    if (!fresh.length || state.suppressed || !this.host.isIdle()) return false;
    if (state.wakes >= this.limit) {
      for (const candidate of fresh) state.seen.add(candidate);
      if (!state.limitNoticed) { state.limitNoticed = true; this.host.onLimitReached?.(this.limit); }
      return false;
    }
    if (!this.host.startWake()) return false;
    for (const candidate of fresh) state.seen.add(candidate);
    state.wakes += 1;
    return true;
  }

  hasPendingWake(): boolean {
    const key = this.host.sessionKey(), state = this.state(key);
    return key !== undefined && !state.suppressed && state.wakes < this.limit
      && this.host.isIdle() && this.host.candidates(key).some(candidate => !state.seen.has(candidate));
  }

  checkpoint() { const { wakes, suppressed, limitNoticed } = this.state(); return { wakes, suppressed, limitNoticed }; }
  restore(checkpoint: ReturnType<ParentWakeController["checkpoint"]>) { Object.assign(this.state(), checkpoint); }

  wakeCount(): number { return this.state().wakes; }
  isSuppressed(): boolean { return this.state().suppressed; }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
