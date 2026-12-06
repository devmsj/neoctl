import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface SystemWake { source: string; agenda: string }
export type WakeStatus = "scheduled" | "pending" | "fired" | "missed" | "cancelled";
export interface WakeRecord {
  id: string; sessionId: string; createdAt: string; dueAt: string; note: string; status: WakeStatus;
  reason?: string; firedAt?: string; taskKey?: string;
}
interface WakeEvent { catchup?: boolean; batchId?: string; agenda?: string; wakeId: string; sessionId: string; at: string; status: Exclude<WakeStatus, "scheduled" | "pending"> | "error"; reason?: string }
interface Counter { suppressed?: boolean; workersRunning?: boolean; failures?: number; retryAt?: number }
interface Table { version: 1; records: WakeRecord[]; events: WakeEvent[]; counters: Record<string, Counter> }
/** Two-phase delivery: resolve a ready recipient, then submit the batch with a durable acceptance callback. */
export type WakeRecipient = { status: "pending" | "missed"; reason: string; retry?: boolean } | {
  status: "ready"; deliver(wake: SystemWake, acknowledge: () => void): Promise<void>;
};
export interface WakeDelivery { recipient(sessionId: string): WakeRecipient; sweep?(active: (id: string) => boolean): void }

const iso = (ms: number) => new Date(ms).toISOString();
const delay = (raw: string | undefined, fallback: number) => raw?.trim() && Number.isSafeInteger(+raw) && +raw >= 0 ? +raw : fallback;
const live = (r: WakeRecord) => r.status === "pending" || r.status === "scheduled";
// English runtime/model-facing agenda, not a synthesized user message. Notes are data supplied by the butler.
export function alarmAgenda(records: WakeRecord[], now: number, recovered = false): SystemWake {
  return { source: records.every(r => r.taskKey) ? "worker" : "alarm", agenda: "No user message: the runtime woke you. Handle only this agenda, then end the turn.\n"
    + `Actual wake time: ${iso(now)}. ` + (recovered ? "This is catch-up delivery after a restart. Decide what to do next.\n" : "\n")
    + records.map(r => r.taskKey ? r.note : `Scheduled for ${r.dueAt}; late by ${Math.max(0, now - Date.parse(r.dueAt))} ms. Note: ${JSON.stringify(r.note)}`).join("\n") };
}

export class WakeScheduler {
  private table: Table;
  private readonly recovering = new Set<string>();
  private readonly inflight = new Map<string, { source: "alarm" | "restart_catchup" | "subagent"; startedAt: string; wakeId: string }>();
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
  constructor(root: string, private readonly delivery: WakeDelivery, private readonly now = Date.now) {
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
      if (!this.table.records.some(r => r.sessionId === id && r.taskKey === "restore" && live(r))) this.table.records.push(this.taskRecord(id, "restore", "Review recovered subagent state."));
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
  /** Read-only projection; never opens a session or a model stream. */
  overview(titles: Map<string, string>, recentCount: number, sessionId?: string) {
    const rows = new Map(this.table.records.map(r => [r.id, r]));
    const title = (id: string) => titles.get(id) || id;
    const upcoming = this.table.records.filter(r => (!sessionId || r.sessionId === sessionId) && !r.taskKey && live(r)).map(r => {
      const retryAt = this.table.counters['session:' + r.sessionId]?.retryAt;
      return { wakeId: r.id, sessionId: r.sessionId, title: title(r.sessionId), note: r.note, dueAt: r.dueAt,
        status: r.status, reason: r.reason, ...(retryAt && retryAt > this.now() && retryAt >= Date.parse(r.dueAt) ? { retry: true, retryAt: iso(retryAt) } : {}) };
    }).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    const running = [...this.inflight].filter(([id]) => !sessionId || id === sessionId).map(([sessionId, run]) => ({ sessionId, title: title(sessionId), ...run }));
    const recent = this.table.events.filter(e => !sessionId || e.sessionId === sessionId).slice(-recentCount).reverse().map(e => {
      const r = rows.get(e.wakeId), delayMs = r ? Math.max(0, Date.parse(e.at) - Date.parse(r.dueAt)) : 0;
      return { at: e.at, sessionId: e.sessionId, title: title(e.sessionId), wakeId: e.wakeId, dueAt: r?.dueAt, delayMs,
        kind: e.status === "fired" && (e.catchup || delayMs >= 1000) ? "late" : e.status, summary: (e.reason || r?.note || e.status).slice(0, 200) };
    });
    return { upcoming, running, recent };
  }
  cancelOwned(wakeId: string) {
    const r = this.table.records.find(r => r.id === wakeId && !r.taskKey && live(r));
    return r ? this.cancel(r.sessionId, wakeId) : undefined;
  }
  private taskRecord(sessionId: string, taskKey: string, note: string): WakeRecord {
    const at = iso(this.now());
    return { id: randomUUID(), sessionId, taskKey, note, createdAt: at, dueAt: at, status: "scheduled" };
  }
  /** Mirror only wake-worthy transitions, never model progress tokens. A stable key includes the run generation. */
  observeWorkers(id: string, running: boolean, candidates: Map<string, string>) {
    const records = this.table.records.filter(r => r.sessionId === id && r.taskKey);
    const add = [...candidates].filter(([key]) => !records.some(r => r.taskKey === key));
    const stale = records.filter(r => live(r) && !candidates.has(r.taskKey!));
    if (!add.length && (!stale.length || this.inflight.has(id)) && !!this.table.counters['session:' + id]?.workersRunning === running) return;
    this.commit(id, t => {
      this.counter(t, id).workersRunning = running;
      for (const [key, note] of add) t.records.push(this.taskRecord(id, key, note));
      if (!this.inflight.has(id)) for (const r of t.records) if (stale.some(s => s.id === r.id)) this.finish(t, r, "cancelled", iso(this.now()), "Worker update is no longer pending.");
    }); this.poke();
  }
  result(id: string, failed: boolean) {
    if (!failed && !this.table.counters[`session:${id}`]?.failures) return;
    this.commit(id, t => {
      const c = this.counter(t, id);
      const run = this.inflight.get(id);
      if (failed && run) t.events.push({ status: "error", sessionId: id, wakeId: run.wakeId, at: iso(this.now()), reason: "Wake turn interrupted by a model or runtime error." });
      c.failures = failed ? (c.failures ?? 0) + 1 : 0;
      c.retryAt = failed ? this.now() + Math.min(delay(process.env.AGENT_BUTLER_BACKOFF_MAX_MS, 600_000), delay(process.env.AGENT_BUTLER_BACKOFF_BASE_MS, 30_000) * 2 ** Math.min(30, c.failures - 1)) : undefined;
    });
  }
  schedule(sessionId: string, due: number, note: string) {
    const now = this.now();
    if (!Number.isFinite(due) || due <= now || due > 8.64e15) throw new Error("Schedule a time in the future.");
    if (!note.trim() || note.length > 1000) throw new Error("Provide an English agenda of 1 to 1000 characters.");
    const r: WakeRecord = { id: randomUUID(), sessionId, createdAt: iso(now), dueAt: iso(due), note, status: "scheduled" };
    this.commit(sessionId, t => t.records.push(r)); this.poke(); return { ...r };
  }
  private finish(t: Table, r: WakeRecord, status: Exclude<WakeEvent["status"], "error">, at: string, reason?: string) {
    r.status = status; r.reason = reason;
    if (status === "fired") r.firedAt = at;
    t.events.push({ sessionId: r.sessionId, wakeId: r.id, at, status, reason });
  }
  cancel(sessionId: string, wakeId: string) {
    const match = this.table.records.find(r => r.sessionId === sessionId && r.id === wakeId && !r.taskKey && live(r) && (!this.inflight.has(sessionId) || Date.parse(r.dueAt) > this.now()));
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
        : (c?.retryAt ?? 0) > now ? { status: "pending", reason: "Waiting after an interrupted wake.", retry: true }
        : this.delivery.recipient(id);
      if (!c?.suppressed && recipient.status === "pending") {
        if (records.some(r => r.status !== "pending" || r.reason !== recipient.reason)) this.commit(id, t => {
          for (const r of t.records) if (r.sessionId === id && live(r) && Date.parse(r.dueAt) <= now) { r.status = "pending"; r.reason = recipient.reason; }
        });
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
      this.inflight.set(id, { source: recovered ? "restart_catchup" : records.every(r => r.taskKey) ? "subagent" : "alarm", startedAt: iso(now), wakeId: records[0]!.id });
      this.invalidate(id);
      let acknowledged = false;
      const wake = alarmAgenda(records, now, recovered);
      void recipient.deliver(wake, () => {
        if (acknowledged) return;
        finish("fired", undefined, wake); acknowledged = true;
      }).finally(() => {
        this.inflight.delete(id); this.invalidate(id);
        if (!acknowledged && this.table.counters['session:' + id]?.suppressed) finish("missed", "Session was stopped or paused.");
        else if (!acknowledged && (this.table.counters['session:' + id]?.retryAt ?? 0) <= this.now()) this.result(id, true);
        this.poke();
      }).catch(error => console.error("Wake delivery failed", error));
    }
    this.delivery.sweep?.(id => this.table.records.some(r => r.sessionId === id && live(r)));
    const future = this.table.records.filter(r => r.status === "scheduled" && !this.inflight.has(r.sessionId)).map(r => Date.parse(r.dueAt));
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
