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
