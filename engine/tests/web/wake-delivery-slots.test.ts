import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { WakeScheduler, type WakeRecipient } from "../../src/agents/wake-scheduler.js";
import { RouterWakeDelivery, type AlarmRuntime } from "../../src/web/wake-delivery.js";

async function waitFor(check: () => boolean, detail: string) {
  for (let i = 0; i < 300 && !check(); i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(check(), detail);
}

function runtime(delivered: string[]): AlarmRuntime {
  return {
    hasViewers: () => false,
    alarmRecipient: (id): WakeRecipient => ({ status: "ready", deliver: async (_wake, ack) => { ack(); delivered.push(id); } }),
  };
}

test("a slot reserved by a cold load is released when its only due wake is cancelled while a future wake remains", async t => {
  const old = process.env.AGENT_BUTLER_BACKGROUND_CONCURRENCY; process.env.AGENT_BUTLER_BACKGROUND_CONCURRENCY = "1";
  const root = await mkdtemp(path.join(os.tmpdir(), "neo-wake-slots-"));
  const delivered: string[] = [], resolving: string[] = [];
  let openA!: () => void; const gateA = new Promise<void>(r => openA = r);
  let scheduler!: WakeScheduler;
  const delivery = new RouterWakeDelivery({
    resolve: async id => { resolving.push(id); if (id === "A") await gateA; return runtime(delivered); },
    release: () => {},
  }, () => scheduler.poke());
  scheduler = new WakeScheduler(root, { recipient: id => delivery.recipient(id), sweep: active => delivery.sweep(active) });
  t.after(async () => {
    delivery.close(); scheduler.close();
    if (old === undefined) delete process.env.AGENT_BUTLER_BACKGROUND_CONCURRENCY; else process.env.AGENT_BUTLER_BACKGROUND_CONCURRENCY = old;
    await rm(root, { recursive: true, force: true });
  });
  const due = scheduler.schedule("A", Date.now() + 30, "Due soon.");
  scheduler.schedule("A", Date.now() + 3_600_000, "Much later.");
  await waitFor(() => resolving.includes("A"), "A starts loading with the only slot");
  scheduler.cancel("A", due.id);
  openA();
  await new Promise(r => setTimeout(r, 50));
  scheduler.schedule("B", Date.now() + 30, "Review B.");
  await waitFor(() => delivered.includes("B"), "B gets the slot A no longer needs");
  assert.deepEqual(delivered, ["B"]);
  assert.equal(scheduler.list("A").find(r => r.id !== due.id)?.status, "scheduled", "the future wake of A stays scheduled");
});

test("a failing runtime load counts as a wake error and retries with backoff, not every second", async t => {
  const env = { AGENT_BUTLER_BACKOFF_BASE_MS: "100", AGENT_BUTLER_ERROR_ATTENTION_MS: "0" } as Record<string, string>;
  const old = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  const root = await mkdtemp(path.join(os.tmpdir(), "neo-wake-load-"));
  const loads: number[] = []; let failing = true, delivered = 0;
  let scheduler!: WakeScheduler;
  const delivery = new RouterWakeDelivery<AlarmRuntime>({ resolve: async () => {
    loads.push(Date.now()); if (failing) throw new Error("load failed");
    return { hasViewers: () => false, alarmRecipient: id => ({ status: "ready", deliver: async (_wake, ack) => { ack(); delivered++; scheduler.result(id, false); } }) };
  }, release: () => {} }, () => scheduler.poke());
  scheduler = new WakeScheduler(root, { recipient: id => delivery.recipient(id), sweep: active => delivery.sweep(active) });
  t.after(async () => {
    delivery.close(); scheduler.close();
    for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await rm(root, { recursive: true, force: true });
  });
  scheduler.schedule("A", Date.now() + 10, "Review A.");
  await waitFor(() => scheduler.overview("A").attention.some(a => a.kind === "persistent_error"), "two load failures form an error incident");
  assert.match(scheduler.overview("A").attention[0]!.reason, /Runtime loading failed/);
  await waitFor(() => loads.length === 4, "loads continue with backoff");
  const gaps = loads.slice(1).map((at, i) => at - loads[i]!);
  gaps.forEach((gap, i) => assert.ok(gap >= 90 * 2 ** i, `gap ${i} is ${gap} ms`));
  failing = false;
  await waitFor(() => delivered === 1, "the next retry delivers");
  assert.deepEqual(scheduler.overview("A").attention, []); assert.equal(scheduler.list("A")[0]!.status, "fired");
});

test("a cold load that fails after close returns its slot", async t => {
  const old = process.env.AGENT_BUTLER_BACKGROUND_CONCURRENCY; process.env.AGENT_BUTLER_BACKGROUND_CONCURRENCY = "1";
  t.after(() => { if (old === undefined) delete process.env.AGENT_BUTLER_BACKGROUND_CONCURRENCY; else process.env.AGENT_BUTLER_BACKGROUND_CONCURRENCY = old; });
  let fail!: () => void; const gate = new Promise<void>(r => fail = r);
  let started = false;
  const first = new RouterWakeDelivery({ resolve: async () => { started = true; await gate; throw new Error("load failed"); }, release: () => {} }, () => {});
  assert.equal(first.recipient("A").status, "pending");
  await waitFor(() => started, "A starts loading");
  first.close(); fail();
  const delivered: string[] = []; let polls = 0;
  const second = new RouterWakeDelivery({ resolve: async () => runtime(delivered), release: () => {} }, () => { polls++; });
  t.after(() => second.close());
  assert.equal(second.recipient("B").status, "pending");
  await waitFor(() => polls > 0, "B acquires the slot the closed delivery released");
  const ready = second.recipient("B");
  assert.equal(ready.status, "ready");
  if (ready.status === "ready") await ready.deliver({ source: "alarm", agenda: "x" }, () => {});
  assert.deepEqual(delivered, ["B"]);
});
