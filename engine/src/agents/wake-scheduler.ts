import { DutyStore, type Duty } from "./duty-store.js";
import { exec, execFile } from "node:child_process";
import { dockerEnabled, executionCwd } from "../execution/docker.js";
import { executionLaunch } from "../execution/process.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** `duties` lists the duty IDs this agenda concerns (alarms linked to a duty), for the turn-end duty check. */
export interface SystemWake { source: string; agenda: string; duties?: string[] }
export type WakeStatus = "scheduled" | "pending" | "fired" | "missed" | "cancelled";
/** When a probe wakes the butler: its output changed since the previous run, the command failed, or the output matches. */
export type ProbeCondition = "changed" | "failed" | { match: string };
export interface WakeProbe {
  cmd: string; cwd?: string; when: ProbeCondition;
  /** The previous run, for `changed` and for the agenda. Output is bounded. */
  last?: { at: string; output: string; ok: boolean };
  /** Set when a run met the condition (or the window ended): the record is now deliverable. */
  trigger?: string;
}
export interface WakeRecord {
  id: string; sessionId: string; createdAt: string; dueAt: string; note: string; status: WakeStatus;
  reason?: string; firedAt?: string; taskKey?: string;
  /** `retry` re-delivers an accepted batch whose turn failed: note holds its agenda items, error the failure. */
  kind?: "alarm" | "retry"; error?: string;
  /** Repeat every `every` seconds until `until` (one final wake when the window ends); `probe` runs without the model. */
  every?: number; until?: string; probe?: WakeProbe;
}
export interface ProbeResult { ok: boolean; output: string }
export type ProbeRunner = (probe: WakeProbe) => Promise<ProbeResult>;
/** Floors and caps (seconds / per hour), overridable by environment. */
export const WAKE_LIMITS = {
  repeatMinS: () => delay(process.env.AGENT_BUTLER_REPEAT_MIN_S, 300),
  probeMinS: () => delay(process.env.AGENT_BUTLER_PROBE_MIN_S, 15),
  /** Below these intervals a window (`until`) is required. */
  denseRepeatS: 900, denseProbeS: 60,
  budgetPerHour: () => delay(process.env.AGENT_BUTLER_WAKE_BUDGET_PER_HOUR, 12),
};
interface WakeEvent { catchup?: boolean; batchId?: string; agenda?: string; wakeId: string; sessionId: string; at: string; status: Exclude<WakeStatus, "scheduled" | "pending"> | "error"; reason?: string }
/** `workingDuties`: duties with a running worker (mirrored from the task store). `staleDuties`: duties a turn should
 * have updated but did not, even after the runtime's reminder; cleared by the next duty_set/duty_remove of that ID. */
interface Counter { suppressed?: boolean; workersRunning?: boolean; failures?: number; retryAt?: number; failureSince?: number; lastError?: string;
  workingDuties?: string[]; staleDuties?: Record<string, { since: string; reason: string }>;
  /** Accepted alarm wakes in the last hour (ms timestamps): the per-session budget. Worker wakes are not counted. */
  wakes?: number[] }
interface Table { version: 1; records: WakeRecord[]; events: WakeEvent[]; counters: Record<string, Counter> }
/** Two-phase delivery: resolve a ready recipient, then submit the batch with a durable acceptance callback.
 * `error` (e.g. the runtime failed to load) counts as a failed wake and waits for the error backoff. */
export type WakeRecipient = { status: "pending" | "missed" | "error"; reason: string; retry?: boolean } | {
  status: "ready"; deliver(wake: SystemWake, acknowledge: () => void): Promise<void>;
};
export interface WakeDelivery { recipient(sessionId: string): WakeRecipient; sweep?(active: (id: string) => boolean): void }

const iso = (ms: number) => new Date(ms).toISOString();
const delay = (raw: string | undefined, fallback: number) => raw?.trim() && Number.isSafeInteger(+raw) && +raw >= 0 ? +raw : fallback;
const live = (r: WakeRecord) => r.status === "pending" || r.status === "scheduled";
// Legacy worker intents carry taskKey but no kind. An explicitly typed alarm may carry a duty ID in the same field.
const isWorker = (r: WakeRecord) => r.kind !== "alarm" && r.taskKey !== undefined;
const alarmView = (r: WakeRecord) => ({ wakeId: r.id, note: r.kind === "retry" ? `Retry after failed wake: ${r.note}` : r.note, dueAt: r.dueAt, status: r.status === "scheduled" ? "scheduled" : "queued",
  ...(r.every ? { every: r.every } : {}), ...(r.until ? { until: r.until } : {}), ...(r.probe ? { probe: { cmd: r.probe.cmd, when: r.probe.when } } : {}) });
const whenText = (when: ProbeCondition) => typeof when === "string" ? when : `output matches /${when.match}/`;
const cut = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}… (${text.length - max} more chars)` : text;
const probeItem = (r: WakeRecord) => {
  const p = r.probe!, last = p.last;
  return `Probe ${JSON.stringify(p.cmd)} every ${r.every} s, wake when ${whenText(p.when)}. Triggered: ${p.trigger}.`
    + (last ? `\nLatest run at ${last.at} (${last.ok ? "exit 0" : "failed"}):\n${cut(last.output, 1500) || "(no output)"}` : "");
};
/** The next slot of a repeating record after `now`, on its own grid; undefined when the window has closed. */
const nextDue = (r: WakeRecord, now: number): number | undefined => {
  if (!r.every) return undefined;
  const due = Date.parse(r.dueAt), step = r.every * 1000;
  const next = due + step * Math.max(1, Math.floor((now - due) / step) + 1);
  return r.until && next > Date.parse(r.until) ? undefined : next;
};
const windowText = (r: WakeRecord, now: number) => !r.every ? ""
  : nextDue(r, now) === undefined ? ` This was the last run of this repeat${r.until ? ` (window ended ${r.until})` : ""}; decide whether to continue.`
  : ` Repeats every ${r.every} s${r.until ? ` until ${r.until}` : ""}.`;
/** The duty an alarm belongs to, as the butler last recorded it: the wake turn starts with its context instead of a duty_list call. */
const dutySnapshot = (d: Duty | undefined, id: string) => d
  ? `Duty ${id} (${JSON.stringify(d.title)}, status ${d.status}${d.cadence.trim() ? `, cadence ${JSON.stringify(d.cadence.trim())}` : ""}; last result${d.result ? ` at ${d.result.at}: ${JSON.stringify(d.result.text.split("\n")[0])}` : ": none"}). `
  : `Duty ${id} (no longer exists). `;
const agendaItem = (r: WakeRecord, now: number, duties: readonly Duty[]) => isWorker(r) ? r.note
  : r.kind === "retry" ? `A previous wake turn failed at ${r.createdAt}: ${r.error}. It may have run partially; verify before repeating work. Its agenda was:\n${r.note}`
  : `${r.taskKey ? dutySnapshot(duties.find(d => d.id === r.taskKey), r.taskKey) : ""}${r.probe ? probeItem(r) : `Scheduled for ${r.dueAt}; late by ${Math.max(0, now - Date.parse(r.dueAt))} ms.`}${windowText(r, now)} Note: ${JSON.stringify(r.note)}`;
// English runtime/model-facing agenda, not a synthesized user message. Notes are data supplied by the butler.
export function alarmAgenda(records: WakeRecord[], now: number, recovered = false, duties: readonly Duty[] = [], budget?: { used: number; limit: number }): SystemWake {
  const linked = [...new Set(records.flatMap(r => r.kind === "alarm" && r.taskKey ? [r.taskKey] : []))];
  return { source: records.every(isWorker) ? "worker" : "alarm", agenda: "No user message: the runtime woke you. Handle only this agenda, then end the turn.\n"
    + `Actual wake time: ${iso(now)}. ` + (recovered ? "This is catch-up delivery after a restart. Decide what to do next.\n" : "\n")
    + records.map(r => agendaItem(r, now, duties)).join("\n")
    + (budget ? `\nAlarm wakes in the last hour: ${budget.used} of ${budget.limit}. Beyond the limit, alarms wait; use a probe for anything watched closely.` : ""), ...(linked.length ? { duties: linked } : {}) };
}

/** Local probes retain Node's platform shell. Docker probes must never interpret the command on the host. */
export const runShellProbe: ProbeRunner = async (probe) => {
  const cwd = executionCwd(probe.cwd);
  // Use terminal_run's container launcher (including its environment allowlist and process group).
  // pipefail prevents a failed upstream check from being masked by a successful filter such as sha256sum.
  const launch = dockerEnabled() ? executionLaunch("bash", ["-o", "pipefail", "-lc", probe.cmd], cwd, {}) : undefined;
  const options = { timeout: 30_000, maxBuffer: 256 * 1024, windowsHide: true, killSignal: "SIGKILL" as const };
  return new Promise((resolve) => {
    const done = (error: import("node:child_process").ExecFileException | null, stdout: string, stderr: string) => {
      const overflow = error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
      // Killing the docker client alone would leave its process running inside the container.
      if (error?.killed || overflow) launch?.signal?.("SIGKILL");
      const output = `${stdout}${stderr ? `\n${stderr}` : ""}`.trim();
      // execFile errors may contain the entire Docker invocation (runner, random marker and credentials).
      const failure = overflow ? "Probe output exceeded 256 KiB" : error?.killed ? "Probe timed out after 30 s"
        : error ? `Probe failed (${error.code ?? error.signal ?? "unknown error"})` : "";
      resolve({ ok: !error, output: cut((overflow || error?.killed) ? failure : output || failure, 2000) });
    };
    const child = launch
      ? execFile(launch.file, launch.args, { ...options, cwd: launch.cwd, env: launch.env }, done)
      : exec(probe.cmd, { ...options, cwd }, done);
    child.stdin?.end();
  });
};

function changedReason(previous: WakeProbe["last"], ok: boolean, output: string): string | undefined {
  if (!ok && previous?.ok !== false) return "the command failed";
  if (ok && previous?.ok === false) return "the command recovered";
  if (previous && previous.output !== output) return "output changed since the previous run";
  return undefined;
}

export class WakeScheduler {
  private table: Table;
  private readonly recovering = new Set<string>();
  /** Per session: first record ID, agenda items to repeat on a retry, and whether the engine accepted the batch. */
  private readonly inflight = new Map<string, { batchId: string; items: string; accepted: boolean }>();
  private listeners = new Set<(ids: ReadonlySet<string>) => void>();
  private dirty?: Set<string>;
  subscribe(listener: () => void, sessionId?: string) {
    const onChange = (ids: ReadonlySet<string>) => { if (!sessionId || ids.has(sessionId)) listener(); };
    this.listeners.add(onChange); return () => this.listeners.delete(onChange);
  }
  invalidate(id: string) {
    if (this.dirty) { this.dirty.add(id); return; }
    this.dirty = new Set([id]); queueMicrotask(() => {
      const ids = this.dirty!; this.dirty = undefined; for (const listener of this.listeners) listener(ids);
    });
  }
  private timer?: NodeJS.Timeout;
  private closed = false;
  private readonly file: string;
  /** Probes running right now (record IDs): one run per record at a time. */
  private readonly probing = new Set<string>();
  constructor(private readonly root: string, private readonly delivery: WakeDelivery, private readonly now = Date.now, private readonly probe: ProbeRunner = runShellProbe) {
    this.file = path.join(root, ".butler-wakes.json");
    try {
      const stat = fs.lstatSync(this.file);
      if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unsafe wake table.");
      this.table = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (this.table.version !== 1 || !Array.isArray(this.table.records) || !Array.isArray(this.table.events) || !this.table.counters) throw new Error("Invalid wake table.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.table = { version: 1, records: [], events: [], counters: {} };
    }
    // An agent may finish just before process death, or a running agent may be recovered as interrupted.
    for (const [key, c] of Object.entries(this.table.counters)) if (c.workersRunning) {
      const id = key.slice("session:".length);
      if (!this.table.records.some(r => r.sessionId === id && isWorker(r) && r.taskKey === "restore" && live(r))) this.table.records.push(this.taskRecord(id, "restore", "Review recovered subagent state."));
      delete c.workingDuties; // No worker survives a process restart; the task store reports real workers again.
    }
    for (const r of this.table.records) if (live(r) && Date.parse(r.dueAt) <= this.now()) this.recovering.add(r.id);
    this.poke();
  }
  private commit(id: string, change: (draft: Table) => void) {
    const draft = structuredClone(this.table);
    change(draft);
    const temp = `${this.file}.${randomUUID()}.tmp`;
    // The butlers root exists only once a butler has written something; a table change may come first
    // (deleting a butler that was never sent anything).
    fs.mkdirSync(this.root, { recursive: true });
    try {
      fs.writeFileSync(temp, JSON.stringify(draft), { flag: "wx", mode: 0o600, flush: true });
      fs.renameSync(temp, this.file);
      this.table = draft; this.invalidate(id);
    } finally { fs.rmSync(temp, { force: true }); }
  }
  list(sessionId: string) { return this.table.records.filter(r => r.sessionId === sessionId).map(r => ({ ...r })); }
  events(sessionId: string) { return this.table.events.filter(e => e.sessionId === sessionId).map(e => ({ ...e })); }
  /** Tagged attention entries can later include decisions. Transient model failures stay out of this view. */
  linkedAlarms(sessionId: string, dutyId: string) {
    return this.table.records.filter(r => r.sessionId === sessionId && !isWorker(r) && r.taskKey === dutyId && live(r)).map(alarmView);
  }
  overview(id: string, records: readonly Duty[] = []) {
    const known = new Set(records.map(d => d.id));
    const upcoming = this.table.records.filter(r => r.sessionId === id && !isWorker(r) && live(r) && (!r.taskKey || !known.has(r.taskKey)))
      .map(alarmView).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    const state = this.table.counters['session:' + id];
    // Per-duty facts the runtime knows without inferring duty status: a worker is on it, a turn left it unrecorded,
    // or an active recurring duty has nothing scheduled to come back to it.
    const duties = records.map(d => {
      const alarms = this.linkedAlarms(id, d.id).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
      const working = state?.workingDuties?.includes(d.id) === true, stale = state?.staleDuties?.[d.id];
      return { ...d, alarms, working, ...(stale ? { stale } : {}),
        ...(d.status === "active" && d.cadence.trim() && !alarms.length && !working ? { unscheduled: true } : {}) };
    });
    const attention: Array<{ kind: "user_paused" | "persistent_error" | "wake_budget"; reason: string; since?: string }> = [];
    if (state?.suppressed) attention.push({ kind: "user_paused", reason: "Automatic wakes wait for user input or Continue." });
    if ((state?.failures ?? 0) >= 2 && state?.failureSince !== undefined && this.now() >= state.failureSince + this.attentionMs)
      attention.push({ kind: "persistent_error", since: iso(state.failureSince), reason: state.lastError || "Repeated wake errors." });
    const budget = this.budget(id);
    if (budget.used >= budget.limit) attention.push({ kind: "wake_budget", reason: `${budget.used} alarm wakes in the last hour; alarms wait until the hour passes.` });
    return { duties, upcoming, attention };
  }
  /** Alarm wakes accepted in the last hour against the per-session cap. */
  private budget(id: string) {
    const since = this.now() - 3_600_000;
    return { used: (this.table.counters['session:' + id]?.wakes ?? []).filter(at => at > since).length, limit: WAKE_LIMITS.budgetPerHour() };
  }
  private attentionNotified = new Map<string, number>();
  private readonly attentionMs = delay(process.env.AGENT_BUTLER_ERROR_ATTENTION_MS, 30 * 60_000);
  cancelOwned(wakeId: string) {
    const r = this.table.records.find(r => r.id === wakeId && !isWorker(r) && live(r));
    return r ? this.cancel(r.sessionId, wakeId) : undefined;
  }
  private taskRecord(sessionId: string, taskKey: string, note: string): WakeRecord {
    const at = iso(this.now());
    return { id: randomUUID(), sessionId, taskKey, note, createdAt: at, dueAt: at, status: "scheduled" };
  }
  /** Mirror only wake-worthy transitions, never model progress tokens. A stable key includes the run generation.
   * `working` lists the duties of still-running workers (shown as in progress). */
  observeWorkers(id: string, running: boolean, candidates: Map<string, string>, working: readonly string[] = []) {
    const records = this.table.records.filter(r => r.sessionId === id && isWorker(r));
    const add = [...candidates].filter(([key]) => !records.some(r => r.taskKey === key));
    const stale = records.filter(r => live(r) && !candidates.has(r.taskKey!));
    const c = this.table.counters['session:' + id];
    const workingNow = [...new Set(working)].sort(), workingSame = (c?.workingDuties ?? []).join("\n") === workingNow.join("\n");
    if (!add.length && (!stale.length || this.inflight.has(id)) && !!c?.workersRunning === running && workingSame) return;
    this.commit(id, t => {
      const counter = this.counter(t, id);
      counter.workersRunning = running;
      if (workingNow.length) counter.workingDuties = workingNow; else delete counter.workingDuties;
      for (const [key, note] of add) t.records.push(this.taskRecord(id, key, note));
      if (!this.inflight.has(id)) for (const r of t.records) if (stale.some(s => s.id === r.id)) this.finish(t, r, "cancelled", iso(this.now()), "Worker update is no longer pending.");
    }); this.poke();
  }
  /** The butler recorded (or removed) this duty: it is no longer stale. */
  dutyUpdated(id: string, dutyId: string) {
    const c = this.table.counters['session:' + id];
    if (c?.staleDuties?.[dutyId]) this.commit(id, t => {
      const counter = this.counter(t, id);
      delete counter.staleDuties![dutyId];
      if (!Object.keys(counter.staleDuties!).length) delete counter.staleDuties;
    });
    else this.invalidate(id);
  }
  /** A turn concerned these duties but recorded nothing for them, even after the runtime's reminder. */
  markStaleDuties(id: string, dutyIds: readonly string[], reason: string) {
    const known = new Set(this.duties(id).map(d => d.id)), ids = dutyIds.filter(dutyId => known.has(dutyId));
    if (!ids.length) return;
    this.commit(id, t => {
      const counter = this.counter(t, id), at = iso(this.now());
      counter.staleDuties ??= {};
      for (const dutyId of ids) counter.staleDuties[dutyId] = { since: counter.staleDuties[dutyId]?.since ?? at, reason: reason.slice(0, 200) };
    });
  }
  result(id: string, failed: boolean, reason = "Wake turn interrupted by a model or runtime error.") {
    if (!failed && !this.table.counters[`session:${id}`]?.failures) return;
    this.commit(id, t => {
      const c = this.counter(t, id);
      const run = this.inflight.get(id);
      c.failureSince = failed ? c.failureSince ?? this.now() : undefined;
      c.lastError = failed ? reason.slice(0, 200) : undefined;
      if (failed && run) t.events.push({ status: "error", sessionId: id, wakeId: run.batchId, at: iso(this.now()), reason: c.lastError });
      c.failures = failed ? (c.failures ?? 0) + 1 : 0;
      c.retryAt = failed ? this.now() + Math.min(delay(process.env.AGENT_BUTLER_BACKOFF_MAX_MS, 600_000), delay(process.env.AGENT_BUTLER_BACKOFF_BASE_MS, 30_000) * 2 ** Math.min(30, c.failures - 1)) : undefined;
      // Accepted records are already fired; unaccepted ones stay live and need no copy. Keep one retry per session.
      if (failed && run?.accepted) {
        const at = iso(this.now()), prior = t.records.find(r => r.sessionId === id && r.kind === "retry" && live(r));
        if (prior) this.finish(t, prior, "cancelled", at, "Superseded by a newer retry.");
        t.records.push({ id: randomUUID(), sessionId: id, kind: "retry", createdAt: at, dueAt: iso(c.retryAt!), status: "scheduled",
          note: prior ? `${prior.note}\n${run.items}` : run.items, error: c.lastError });
      }
    });
    this.poke();
  }
  /** The session's duty records; an unreadable store reads as empty here (tools report the error themselves). */
  private duties(sessionId: string): Duty[] {
    try { return new DutyStore(path.join(this.root, sessionId)).list(); } catch { return []; }
  }
  /**
   * One-shot (`due`) or repeating (`every` seconds from `due`, until `until`). Floors keep the model from waking itself
   * too often: without a probe at least WAKE_LIMITS.repeatMinS; a probe runs at least every probeMinS and wakes the
   * model only when its condition holds. Dense repeats need a window; its end delivers one last wake.
   */
  schedule(sessionId: string, due: number, note: string, duty?: string, options: { every?: number; until?: number; probe?: { cmd: string; cwd?: string; when: ProbeCondition } } = {}) {
    if (duty !== undefined && !new DutyStore(path.join(this.root, sessionId)).list().some(d => d.id === duty)) throw new Error("No duty with that ID in this session.");
    const now = this.now();
    if (!Number.isFinite(due) || due <= now || due > 8.64e15) throw new Error("Schedule a time in the future.");
    if (!note.trim() || note.length > 1000) throw new Error("Provide an agenda of 1 to 1000 characters.");
    const { every, until, probe } = options;
    if (probe && !every) throw new Error("A probe needs `every`: it runs on a schedule and wakes you only when its condition holds.");
    if (every !== undefined) {
      const floor = probe ? WAKE_LIMITS.probeMinS() : WAKE_LIMITS.repeatMinS();
      if (!Number.isFinite(every) || every < floor) throw new Error(probe ? `A probe runs at most every ${floor} s.` : `Without a probe a repeat wakes you at most every ${floor} s (${Math.round(floor / 60)} min). Use a probe to watch something more closely.`);
      if (until === undefined && every < (probe ? WAKE_LIMITS.denseProbeS : WAKE_LIMITS.denseRepeatS)) throw new Error("A close watch needs a window: set `until` (or `for`). Its end delivers one last wake.");
      if (until !== undefined && (!Number.isFinite(until) || until <= due)) throw new Error("`until` must be after the first run.");
    } else if (until !== undefined) throw new Error("`until` only applies to a repeat (`every`).");
    if (probe) {
      if (!probe.cmd.trim() || probe.cmd.length > 2000) throw new Error("Provide a probe command of 1 to 2000 characters.");
      if (typeof probe.when !== "string") { try { new RegExp(probe.when.match); } catch { throw new Error("`when.match` must be a valid regular expression."); } }
    }
    const r: WakeRecord = { id: randomUUID(), sessionId, createdAt: iso(now), dueAt: iso(due), note, status: "scheduled", ...(duty ? { kind: "alarm", taskKey: duty } as const : {}),
      ...(every ? { every: Math.round(every) } : {}), ...(until !== undefined ? { until: iso(until) } : {}), ...(probe ? { probe: { cmd: probe.cmd, when: probe.when, ...(probe.cwd ? { cwd: probe.cwd } : {}) } } : {}) };
    this.commit(sessionId, t => t.records.push(r)); this.poke(); return { ...r };
  }
  /** A fired or missed repeat rolls to its next slot instead of ending; its last slot (window closed) ends it. */
  private finish(t: Table, r: WakeRecord, status: Exclude<WakeEvent["status"], "error">, at: string, reason?: string) {
    t.events.push({ sessionId: r.sessionId, wakeId: r.id, at, status, reason });
    const next = status !== "cancelled" && !(r.probe?.trigger === "window ended") ? nextDue(r, this.now()) : undefined;
    if (next !== undefined) {
      r.dueAt = iso(next); r.status = "scheduled"; r.reason = undefined;
      if (status === "fired") r.firedAt = at;
      if (r.probe) r.probe.trigger = undefined;
      return;
    }
    r.status = status; r.reason = reason;
    if (status === "fired") r.firedAt = at;
  }
  cancel(sessionId: string, wakeId: string) {
    const match = this.table.records.find(r => r.sessionId === sessionId && r.id === wakeId && !isWorker(r) && live(r) && (!this.inflight.has(sessionId) || Date.parse(r.dueAt) > this.now()));
    if (!match) throw new Error("No active alarm with that ID in this session.");
    this.commit(sessionId, t => this.finish(t, t.records.find(r => r.id === wakeId)!, "cancelled", iso(this.now())));
    this.poke(); return { wakeId, dueAt: match.dueAt };
  }
  /** The session was deleted: nothing of it may wake again, and its counters are gone. */
  forgetSession(id: string) {
    if (!this.table.records.some(r => r.sessionId === id && live(r)) && !this.table.counters['session:' + id]) return;
    this.commit(id, t => {
      for (const r of t.records) if (r.sessionId === id && live(r)) this.finish(t, r, "cancelled", iso(this.now()), "Session was deleted.");
      delete t.counters['session:' + id];
    });
    this.inflight.delete(id); this.poke();
  }
  private counter(t: Table, id: string): Counter { return t.counters['session:' + id] ??= {}; }
  suppress(id: string) { this.commit(id, t => { this.counter(t, id).suppressed = true; }); this.poke(); }
  userInput(id: string) {
    const now = this.now();
    this.commit(id, t => {
      const c = this.counter(t, id);
      if (c.suppressed) for (const r of t.records) if (r.sessionId === id && live(r) && Date.parse(r.dueAt) <= now) this.finish(t, r, "missed", iso(now), "Session was stopped or paused.");
      c.suppressed = false;
    }); this.poke();
  }
  /** Called at startup, when a recipient changes, and at the next deadline. No model polling. */
  poke() { if (!this.closed) this.arm(0); }
  private arm(ms: number) {
    this.dispose();
    this.timer = setTimeout(() => {
      try { this.tick(); } catch (error) { console.error("Wake scheduling failed", error); this.arm(5000); }
    }, Math.min(2_147_483_647, Math.max(0, ms)));
    this.timer.unref();
  }
  tick() {
    this.dispose();
    const now = this.now();
    const suppressed = (id: string) => this.table.counters[`session:${id}`]?.suppressed === true;
    // A due probe runs first, without the model; it becomes deliverable only when its condition holds (or its window
    // ends). While the user has stopped the session, probes stay quiet and roll like any missed alarm.
    for (const r of this.table.records) if (live(r) && r.probe && !r.probe.trigger && Date.parse(r.dueAt) <= now && !suppressed(r.sessionId) && !this.probing.has(r.id)) this.runProbe(r);
    const due = this.table.records.filter(r => live(r) && Date.parse(r.dueAt) <= now && (!r.probe || r.probe.trigger || suppressed(r.sessionId)));
    let retry = false;
    for (const id of new Set(due.map(r => r.sessionId))) {
      if (this.inflight.has(id)) continue;
      let records = due.filter(r => r.sessionId === id);
      const c = this.table.counters[`session:${id}`];
      // The hourly cap holds alarms (never worker results) until the hour passes.
      const budget = this.budget(id);
      if (!c?.suppressed && budget.used >= budget.limit && records.some(r => !isWorker(r))) {
        const reason = `Alarm wake budget exhausted (${budget.used} of ${budget.limit} in the last hour).`;
        if (records.some(r => !isWorker(r) && (r.status !== "pending" || r.reason !== reason))) this.commit(id, t => {
          for (const r of t.records) if (r.sessionId === id && !isWorker(r) && records.some(x => x.id === r.id)) { r.status = "pending"; r.reason = reason; }
        });
        records = records.filter(isWorker);
        if (!records.length) continue;
      }
      const recipient: WakeRecipient = c?.suppressed ? { status: "missed", reason: "Session was stopped or paused." }
        : (c?.retryAt ?? 0) > now ? { status: "pending", reason: "Waiting after an interrupted wake." }
        : this.delivery.recipient(id);
      if (!c?.suppressed && (recipient.status === "pending" || recipient.status === "error")) {
        if (records.some(r => r.status !== "pending" || r.reason !== recipient.reason)) this.commit(id, t => {
          for (const r of t.records) if (r.sessionId === id && live(r) && Date.parse(r.dueAt) <= now && (!r.probe || r.probe.trigger)) { r.status = "pending"; r.reason = recipient.reason; }
        });
        if (recipient.status === "error") this.result(id, true, recipient.reason);
        // Busy/transition states may end without a new binding. Unopened sessions wait for registration.
        retry ||= !!recipient.retry;
        continue;
      }
      // Resolving a cold hub can supersede recovery placeholders with the real task IDs.
      const ids = new Set(records.map(r => r.id));
      const alarmBatch = !records.every(isWorker);
      const finish = (status: Exclude<WakeEvent["status"], "error">, reason?: string, wake?: SystemWake) => {
        this.commit(id, t => {
          const batchId = records[0]!.id;
          for (const r of t.records) if (ids.has(r.id) && live(r)) {
            this.finish(t, r, status, iso(this.now()), reason);
            if (wake) Object.assign(t.events.at(-1)!, { batchId, catchup: this.recovering.has(r.id), ...(r.id === batchId ? { agenda: wake.agenda } : {}) });
          }
          if (wake && alarmBatch) { const counter = this.counter(t, id); counter.wakes = [...(counter.wakes ?? []).filter(at => at > this.now() - 3_600_000), this.now()]; }
        });
      };
      if (recipient.status !== "ready") { finish("missed", recipient.reason); continue; }
      // Still live on disk until the engine accepts the agenda at the first provider request boundary.
      // An unacknowledged claim dies with this process; on restart it is eligible again.
      const recovered = records.some(r => this.recovering.has(r.id));
      const duties = records.some(r => r.kind === "alarm" && r.taskKey) ? this.duties(id) : [];
      // A retry repeats the original items, not its own failure notice, so retries never nest.
      const run = { batchId: records[0]!.id, items: records.map(r => r.kind === "retry" ? r.note : agendaItem(r, now, duties)).join("\n"), accepted: false };
      this.inflight.set(id, run);
      this.invalidate(id);
      const wake = alarmAgenda(records, now, recovered, duties, alarmBatch ? { used: budget.used + 1, limit: budget.limit } : undefined);
      void recipient.deliver(wake, () => {
        if (run.accepted) return;
        finish("fired", undefined, wake); run.accepted = true;
      }).finally(() => {
        this.inflight.delete(id); this.invalidate(id);
        if (!run.accepted && this.table.counters['session:' + id]?.suppressed) finish("missed", "Session was stopped or paused.");
        else if (!run.accepted && (this.table.counters['session:' + id]?.retryAt ?? 0) <= this.now()) this.result(id, true);
        this.poke();
      }).catch(error => console.error("Wake delivery failed", error));
    }
    // A reserved slot is kept only while a batch is deliverable now; a future wake must not hold it until it is due.
    this.delivery.sweep?.(id => !((this.table.counters[`session:${id}`]?.retryAt ?? 0) > now)
      && this.table.records.some(r => r.sessionId === id && live(r) && Date.parse(r.dueAt) <= now));
    // A long model turn blocks another delivery, not the next probe. Once triggered, the result waits
    // for that turn to finish; do not spin on the overdue delivery or overwrite its pending result.
    const future = this.table.records.filter(r => {
      if (r.status !== "scheduled" || this.probing.has(r.id)) return false;
      if (r.probe && !r.probe.trigger) return !suppressed(r.sessionId);
      return !this.inflight.has(r.sessionId);
    }).map(r => Date.parse(r.dueAt));
    for (const [key, c] of Object.entries(this.table.counters)) {
      // Alarms held by the hourly cap come back when the oldest counted wake leaves the hour.
      const recent = (c.wakes ?? []).filter(at => at > now - 3_600_000);
      if (recent.length >= WAKE_LIMITS.budgetPerHour()) future.push(Math.min(...recent) + 3_600_000);
      if (c.failureSince === undefined) continue;
      if ((c.retryAt ?? 0) > now) future.push(c.retryAt!);
      if ((c.failures ?? 0) < 2) continue;
      const due = c.failureSince + this.attentionMs;
      if (due > now) future.push(due);
      else if (this.attentionNotified.get(key) !== c.failureSince) { this.attentionNotified.set(key, c.failureSince); this.invalidate(key.slice(8)); }
    }
    if (future.length || retry) this.arm(Math.min(retry ? 1000 : Infinity, future.reduce((min, time) => Math.min(min, time - now), Infinity)));
  }
  private runProbe(r: WakeRecord) {
    this.probing.add(r.id);
    const started = this.now();
    void this.probe(r.probe!).catch((error: unknown) => ({ ok: false, output: error instanceof Error ? error.message : String(error) })).then((result) => {
      this.probing.delete(r.id);
      if (this.closed) return;
      const current = this.table.records.find(x => x.id === r.id);
      if (!current || !live(current) || !current.probe) return;
      const now = this.now(), when = current.probe.when, output = cut(result.output, 2000);
      const previous = current.probe.last;
      const reason = when === "failed" ? (!result.ok ? "the command failed" : undefined)
        : when === "changed" ? changedReason(previous, result.ok, output)
        : new RegExp(when.match).test(output) ? `output matched /${when.match}/` : undefined;
      const next = nextDue(current, now);
      this.commit(current.sessionId, t => {
        const x = t.records.find(y => y.id === r.id)!, p = x.probe!;
        p.last = { at: iso(started), output, ok: result.ok };
        if (reason) p.trigger = reason;
        else if (next === undefined) p.trigger = "window ended";
        else { x.dueAt = iso(next); x.status = "scheduled"; x.reason = undefined; }
      });
      this.poke();
    });
  }
  close() { this.listeners.clear(); this.closed = true; this.dispose(); }
  dispose() { clearTimeout(this.timer); this.timer = undefined; }
}

export function closeWakeHost(root: string) {
  const key = path.resolve(root), host = hosts.get(key);
  host?.scheduler.close(); hosts.delete(key);
}
export const BUSY_REASON = "Session is busy.";
/** A single scheduler per trusted, user-specific session root, never per tab or worker. */
const hosts = new Map<string, { scheduler: WakeScheduler; delivery: WakeDelivery }>();
export function wakeHost(root: string) {
  const key = path.resolve(root);
  let host = hosts.get(key);
  if (!host) {
    const delivery: WakeDelivery = { recipient: () => ({ status: "pending", reason: "Session is not open in a foreground runtime." }) };
    const scheduler = new WakeScheduler(key, delivery);
    hosts.set(key, host = { scheduler, delivery });
  }
  return host;
}
