import type { WakeDelivery, WakeRecipient } from "../agents/wake-scheduler.js";

export interface AlarmRuntime {
  alarmRecipient(id: string): WakeRecipient;
  hasViewers(): boolean;
}
export interface AlarmRouter<R extends AlarmRuntime> {
  /** Return a loaded owner or load its canonical session hub without changing another view. */
  resolve(id: string): Promise<R | undefined>;
  foreground?(id: string): R | undefined;
  /** Host owns its own eviction policy; never evict a hub with viewers or active work. */
  release(id: string, runtime: R): void;
}

/** Process-wide, including independent per-user routers. Limit cold provisioning as well as model calls. */
class WakeSlots {
  active = 0;
  private readonly queue: Array<() => void> = [];
  async acquire() {
    const configured = Number(process.env.AGENT_BUTLER_BACKGROUND_CONCURRENCY ?? 2);
    const max = Number.isSafeInteger(configured) && configured >= 1 ? configured : 2;
    if (this.active >= max) await new Promise<void>(resolve => this.queue.push(resolve));
    else this.active++;
    let released = false;
    return () => { if (released) return; released = true; const next = this.queue.shift(); if (next) next(); else this.active--; };
  }
}
const slots = new WakeSlots();

/** Wrap the foreground adapter with bounded background acquisition. No timer or durable data depends on WebRepl. */
export class RouterWakeDelivery<R extends AlarmRuntime> implements WakeDelivery {
  private preparing = new Set<string>();
  private ready = new Map<string, { runtime?: R; release(): void; error?: string }>();
  private closed = false;
  constructor(private readonly router: AlarmRouter<R>, private readonly poke: () => void) {}
  recipient(id: string): WakeRecipient {
    if (this.closed) return { status: "pending", reason: "Wake delivery is offline." };
    const prepared = this.ready.get(id);
    if (prepared) {
      this.ready.delete(id);
      const { runtime, release, error } = prepared;
      if (!runtime) { release(); return error ? { status: "pending", reason: error, retry: true } : { status: "missed", reason: "Owning butler session no longer exists." }; }
      const target = runtime.alarmRecipient(id);
      if (target.status !== "ready") { release(); this.router.release(id, runtime); return target; }
      // Ready is a one-tick capability. Release an unused reservation too.
      let started = false;
      queueMicrotask(() => { if (!started) { release(); this.router.release(id, runtime); } });
      return { ...target, deliver: async (agenda, ack) => {
        started = true;
        try { await target.deliver(agenda, ack); }
        finally { release(); this.router.release(id, runtime); }
      } };
    }
    if (!this.preparing.has(id)) {
      const viewed = this.router.foreground?.(id);
      if (viewed) return viewed.alarmRecipient(id);
      this.preparing.add(id);
      void (async () => {
        const release = await slots.acquire();
        try {
          const runtime = this.closed ? undefined : await this.router.resolve(id);
          if (this.closed) { release(); return; }
          this.ready.set(id, { runtime, release });
        } catch {
          if (this.closed) release(); else this.ready.set(id, { release, error: "Runtime loading failed; waiting to retry." });
        }
        finally { this.preparing.delete(id); if (!this.closed) this.poke(); }
      })();
    }
    return { status: "pending", reason: "Waiting for the owning runtime or a background wake slot." };
  }
  /** Pending work may have been cancelled or stopped while an async load was in flight. */
  sweep(active: (id: string) => boolean) {
    for (const [id, r] of this.ready) if (!active(id)) { this.ready.delete(id); r.release(); if (r.runtime) this.router.release(id, r.runtime); }
  }
  close() { this.closed = true; this.sweep(() => false); }
}
