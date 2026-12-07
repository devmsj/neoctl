import { DutyStore, type Duty } from "./duty-store.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface SystemWake { source: string; agenda: string }
export type WakeStatus = "scheduled" | "pending" | "fired" | "missed" | "cancelled";
export interface WakeRecord {
  id: string; sessionId: string; createdAt: string; dueAt: string; note: string; status: WakeStatus;
  reason?: string; firedAt?: string; taskKey?: string;
  /** `retry` re-delivers an accepted batch whose turn failed: note holds its agenda items, error the failure. */
  kind?: "alarm" | "retry"; error?: string;
}
interface WakeEvent { catchup?: boolean; batchId?: string; agenda?: string; wakeId: string; sessionId: string; at: string; status: Exclude<WakeStatus, "scheduled" | "pending"> | "error"; reason?: string }
interface Counter { suppressed?: boolean; workersRunning?: boolean; failures?: number; retryAt?: number; failureSince?: number; lastError?: string }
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
const alarmView = (r: WakeRecord) => ({ wakeId: r.id, note: r.kind === "retry" ? `Retry after failed wake: ${r.note}` : r.note, dueAt: r.dueAt, status: r.status === "scheduled" ? "scheduled" : "queued" });
const agendaItem = (r: WakeRecord, now: number) => isWorker(r) ? r.note
  : r.kind === "retry" ? `A previous wake turn failed at ${r.createdAt}: ${r.error}. It may have run partially; verify before repeating work. Its agenda was:\n${r.note}`
  : `${r.taskKey ? `Duty: ${r.taskKey}. ` : ""}Scheduled for ${r.dueAt}; late by ${Math.max(0, now - Date.parse(r.dueAt))} ms. Note: ${JSON.stringify(r.note)}`;
// English runtime/model-facing agenda, not a synthesized user message. Notes are data supplied by the butler.
export function alarmAgenda(records: WakeRecord[], now: number, recovered = false): SystemWake {
  return { source: records.every(isWorker) ? "worker" : "alarm", agenda: "No user message: the runtime woke you. Handle only this agenda, then end the turn.\n"
    + `Actual wake time: ${iso(now)}. ` + (recovered ? "This is catch-up delivery after a restart. Decide what to do next.\n" : "\n")
    + records.map(r => agendaItem(r, now)).join("\n") };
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
  constructor(private readonly root: string, private readonly delivery: WakeDelivery, private readonly now = Date.now) {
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
    }
    for (const r of this.table.records) if (live(r) && Date.parse(r.dueAt) <= this.now()) this.recovering.add(r.id);
    this.poke();
  }
  private commit(id: string, change: (draft: Table) => void) {
    const draft = structuredClone(this.table);
    change(draft);
    const temp = `${this.file}.${randomUUID()}.tmp`;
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
    const duties = records.map(d => ({ ...d, history: d.history.slice(0, 3), alarms: this.linkedAlarms(id, d.id).sort((a, b) => a.dueAt.localeCompare(b.dueAt)) }));
    const state = this.table.counters['session:' + id];
    const attention: Array<{ kind: "user_paused" | "persistent_error"; reason: string; since?: string }> = [];
    if (state?.suppressed) attention.push({ kind: "user_paused", reason: "Automatic wakes wait for user input or Continue." });
    if ((state?.failures ?? 0) >= 2 && state?.failureSince !== undefined && this.now() >= state.failureSince + this.attentionMs)
      attention.push({ kind: "persistent_error", since: iso(state.failureSince), reason: state.lastError || "Repeated wake errors." });
    return { duties, upcoming, attention };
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
  /** Mirror only wake-worthy transitions, never model progress tokens. A stable key includes the run generation. */
  observeWorkers(id: string, running: boolean, candidates: Map<string, string>) {
    const records = this.table.records.filter(r => r.sessionId === id && isWorker(r));
    const add = [...candidates].filter(([key]) => !records.some(r => r.taskKey === key));
    const stale = records.filter(r => live(r) && !candidates.has(r.taskKey!));
    if (!add.length && (!stale.length || this.inflight.has(id)) && !!this.table.counters['session:' + id]?.workersRunning === running) return;
    this.commit(id, t => {
      this.counter(t, id).workersRunning = running;
      for (const [key, note] of add) t.records.push(this.taskRecord(id, key, note));
      if (!this.inflight.has(id)) for (const r of t.records) if (stale.some(s => s.id === r.id)) this.finish(t, r, "cancelled", iso(this.now()), "Worker update is no longer pending.");
    }); this.poke();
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
  schedule(sessionId: string, due: number, note: string, duty?: string) {
    if (duty !== undefined && !new DutyStore(path.join(this.root, sessionId)).list().some(d => d.id === duty)) throw new Error("No duty with that ID in this session.");
    const now = this.now();
    if (!Number.isFinite(due) || due <= now || due > 8.64e15) throw new Error("Schedule a time in the future.");
    if (!note.trim() || note.length > 1000) throw new Error("Provide an English agenda of 1 to 1000 characters.");
    const r: WakeRecord = { id: randomUUID(), sessionId, createdAt: iso(now), dueAt: iso(due), note, status: "scheduled", ...(duty ? { kind: "alarm", taskKey: duty } as const : {}) };
    this.commit(sessionId, t => t.records.push(r)); this.poke(); return { ...r };
  }
  private finish(t: Table, r: WakeRecord, status: Exclude<WakeEvent["status"], "error">, at: string, reason?: string) {
    r.status = status; r.reason = reason;
    if (status === "fired") r.firedAt = at;
    t.events.push({ sessionId: r.sessionId, wakeId: r.id, at, status, reason });
  }
  cancel(sessionId: string, wakeId: string) {
    const match = this.table.records.find(r => r.sessionId === sessionId && r.id === wakeId && !isWorker(r) && live(r) && (!this.inflight.has(sessionId) || Date.parse(r.dueAt) > this.now()));
    if (!match) throw new Error("No active alarm with that ID in this session.");
    this.commit(sessionId, t => this.finish(t, t.records.find(r => r.id === wakeId)!, "cancelled", iso(this.now())));
    this.poke(); return { wakeId, dueAt: match.dueAt };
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
    const now = this.now(), due = this.table.records.filter(r => live(r) && Date.parse(r.dueAt) <= now);
    let retry = false;
    for (const id of new Set(due.map(r => r.sessionId))) {
      if (this.inflight.has(id)) continue;
      const records = due.filter(r => r.sessionId === id);
      const c = this.table.counters[`session:${id}`];
      const recipient: WakeRecipient = c?.suppressed ? { status: "missed", reason: "Session was stopped or paused." }
        : (c?.retryAt ?? 0) > now ? { status: "pending", reason: "Waiting after an interrupted wake." }
        : this.delivery.recipient(id);
      if (!c?.suppressed && (recipient.status === "pending" || recipient.status === "error")) {
        if (records.some(r => r.status !== "pending" || r.reason !== recipient.reason)) this.commit(id, t => {
          for (const r of t.records) if (r.sessionId === id && live(r) && Date.parse(r.dueAt) <= now) { r.status = "pending"; r.reason = recipient.reason; }
        });
        if (recipient.status === "error") this.result(id, true, recipient.reason);
        // Busy/transition states may end without a new binding. Unopened sessions wait for registration.
        retry ||= !!recipient.retry;
        continue;
      }
      // Resolving a cold hub can supersede recovery placeholders with the real task IDs.
      const ids = new Set(records.map(r => r.id));
      const finish = (status: Exclude<WakeEvent["status"], "error">, reason?: string, wake?: SystemWake) => {
        this.commit(id, t => {
          const batchId = records[0]!.id;
          for (const r of t.records) if (ids.has(r.id) && live(r)) {
            this.finish(t, r, status, iso(this.now()), reason);
            if (wake) Object.assign(t.events.at(-1)!, { batchId, catchup: this.recovering.has(r.id), ...(r.id === batchId ? { agenda: wake.agenda } : {}) });
          }
        });
      };
      if (recipient.status !== "ready") { finish("missed", recipient.reason); continue; }
      // Still live on disk until the engine accepts the agenda at the first provider request boundary.
      // An unacknowledged claim dies with this process; on restart it is eligible again.
      const recovered = records.some(r => this.recovering.has(r.id));
      // A retry repeats the original items, not its own failure notice, so retries never nest.
      const run = { batchId: records[0]!.id, items: records.map(r => r.kind === "retry" ? r.note : agendaItem(r, now)).join("\n"), accepted: false };
      this.inflight.set(id, run);
      this.invalidate(id);
      const wake = alarmAgenda(records, now, recovered);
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
    const future = this.table.records.filter(r => r.status === "scheduled" && !this.inflight.has(r.sessionId)).map(r => Date.parse(r.dueAt));
    for (const [key, c] of Object.entries(this.table.counters)) if (c.failureSince !== undefined) {
      if ((c.retryAt ?? 0) > now) future.push(c.retryAt!);
      if ((c.failures ?? 0) < 2) continue;
      const due = c.failureSince + this.attentionMs;
      if (due > now) future.push(due);
      else if (this.attentionNotified.get(key) !== c.failureSince) { this.attentionNotified.set(key, c.failureSince); this.invalidate(key.slice(8)); }
    }
    if (future.length || retry) this.arm(Math.min(retry ? 1000 : Infinity, future.reduce((min, time) => Math.min(min, time - now), Infinity)));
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
