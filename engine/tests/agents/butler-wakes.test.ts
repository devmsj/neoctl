import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WakeScheduler, type WakeRecipient, type SystemWake } from "../../src/agents/wake-scheduler.js";

function fixture(t: import("node:test").TestContext) {
  const root = mkdtempSync(join(tmpdir(), "wake-"));
  let time = Date.UTC(2026, 0, 1), pending = false;
  const agendas: SystemWake[] = [];
  const recipient = (): WakeRecipient => pending ? { status: "pending", reason: "Session is busy." } : { status: "ready", deliver: async (wake, accept) => { accept(); agendas.push(wake); } };
  let store = new WakeScheduler(root, { recipient }, () => time);
  t.after(() => { store.dispose(); rmSync(root, { force: true, recursive: true }); });
  return { get store() { return store; }, get time() { return time; }, agendas,
    advance(n: number) { time += n; }, busy(p: boolean) { pending = p; },
    restart() { store.dispose(); store = new WakeScheduler(root, { recipient }, () => time); },
    async tick() { store.tick(); await Promise.resolve(); await Promise.resolve(); store.dispose(); } };
}

test("restart proactively coalesces overdue alarms, acknowledges once and records actual time", async t => {
  const f = fixture(t);
  const first = f.store.schedule("s", f.time + 10, "Review build evidence.");
  const second = f.store.schedule("s", f.time + 20, "Review test evidence.");
  f.advance(70); f.restart(); await f.tick();
  assert.equal(f.agendas.length, 1); const text = f.agendas[0]!.agenda;
  for (const value of [first.dueAt, second.dueAt, "late by 60 ms", "late by 50 ms", new Date(f.time).toISOString(), "after a restart", first.note, second.note]) assert.ok(text.includes(value));
  assert.deepEqual(f.store.events("s").map(e => e.status), ["fired", "fired"]);
  f.restart(); await f.tick(); assert.equal(f.agendas.length, 1);
});

test("busy is queryable pending; Stop persists across restart and only future alarms re-arm on user input", async t => {
  const f = fixture(t); const r = f.store.schedule("s", f.time + 10, "Check outcome.");
  assert.throws(() => f.store.cancel("another", r.id), /in this session/);
  f.busy(true); f.advance(10); await f.tick();
  assert.equal(f.store.list("s")[0]?.reason, "Session is busy."); assert.equal(f.agendas.length, 0);
  f.store.suppress("s"); f.restart(); f.busy(false); await f.tick();
  assert.equal(f.store.list("s")[0]?.status, "missed");
  f.store.userInput("s"); f.store.schedule("s", f.time + 1, "New agenda."); f.advance(2); f.busy(true); await f.tick(); f.busy(false); await f.tick();
  assert.equal(f.agendas.length, 1);
});

test("worker and alarm turns remain eligible indefinitely without user input", async t => {
  const f = fixture(t);
  for (let i = 0; i < 35; i++) {
    f.store.observeWorkers("s", false, new Map([["worker:" + i, "Review failed worker."]]));
    await f.tick();
    f.store.schedule("s", f.time + 1, "Review status."); f.advance(2); await f.tick();
  }
  assert.equal(f.agendas.length, 70);
});

test("failed wake backoff is durable and a pending alarm survives until retry", async t => {
  const f = fixture(t); f.store.result("s", true); f.store.result("s", true);
  f.store.schedule("s", f.time + 100, "Review partial state."); f.advance(59_999); f.restart(); await f.tick();
  assert.equal(f.agendas.length, 0); assert.match(f.store.list("s")[0]!.reason!, /interrupted/);
  f.advance(2); await f.tick(); assert.equal(f.agendas.length, 1);
});

test("attention shows a pause or sustained repeated wake failures, never transient backoff", async t => {
  const f = fixture(t), id = 's';
  f.store.result(id, true, 'model_error'); f.advance(30 * 60_000); assert.deepEqual(f.store.overview(id).attention, []);
  f.store.result(id, false); f.store.result(id, true, 'model_error'); f.store.result(id, true, 'unexpected_termination');
  f.advance(30 * 60_000 - 1); assert.deepEqual(f.store.overview(id).attention, []);
  f.restart(); let changes = 0; f.store.subscribe(() => changes++, id); f.advance(1); await f.tick();
  assert.equal(changes, 1); assert.equal(f.store.overview(id).attention[0]?.reason, 'unexpected_termination');
  f.store.result(id, false); assert.deepEqual(f.store.overview(id).attention, []);
  f.store.suppress(id); assert.equal(f.store.overview(id).attention[0]?.kind, 'user_paused');
  f.store.userInput(id); assert.deepEqual(f.store.overview(id).attention, []);
});
