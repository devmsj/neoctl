import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WakeScheduler, type WakeRecipient, type SystemWake } from "../../src/agents/wake-scheduler.js";

function fixture(t: import("node:test").TestContext) {
  const root = mkdtempSync(join(tmpdir(), "wake-"));
  let time = Date.UTC(2026, 0, 1), pending = false, failure: string | undefined;
  const agendas: SystemWake[] = [];
  // Like the Web recipient: an accepted turn reports its outcome while the batch is still in flight.
  const recipient = (id: string): WakeRecipient => pending ? { status: "pending", reason: "Session is busy." } : { status: "ready", deliver: async (wake, accept) => {
    accept(); agendas.push(wake); store.result(id, failure !== undefined, failure);
  } };
  let store = new WakeScheduler(root, { recipient }, () => time);
  t.after(() => { store.dispose(); rmSync(root, { force: true, recursive: true }); });
  return { get store() { return store; }, get time() { return time; }, agendas,
    advance(n: number) { time += n; }, busy(p: boolean) { pending = p; }, fail(reason?: string) { failure = reason; },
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
    f.advance(6 * 60_000); // Stay under the hourly alarm cap, which is tested separately.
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

const retries = (store: WakeScheduler) => store.list("s").filter(r => r.kind === "retry" && (r.status === "scheduled" || r.status === "pending"));

test("an accepted wake whose turn fails is re-delivered once after the backoff with its original agenda", async t => {
  const f = fixture(t); const alarm = f.store.schedule("s", f.time + 10, "Renew the certificate.");
  f.advance(10); f.fail("model_error"); await f.tick();
  const [retry] = retries(f.store); assert.equal(retries(f.store).length, 1);
  assert.equal(retry!.dueAt, new Date(f.time + 30_000).toISOString());
  assert.match(f.store.overview("s").upcoming[0]!.note, /^Retry after failed wake: .*Renew the certificate/);
  f.fail(); f.advance(29_999); await f.tick(); assert.equal(f.agendas.length, 1);
  f.restart(); f.advance(1); await f.tick(); assert.equal(f.agendas.length, 2);
  for (const text of [`failed at ${new Date(f.time - 30_000).toISOString()}: model_error`, alarm.dueAt, alarm.note]) assert.ok(f.agendas[1]!.agenda.includes(text), f.agendas[1]!.agenda);
  assert.deepEqual(retries(f.store), []); assert.deepEqual(f.store.overview("s").upcoming, []);
  f.advance(3_600_000); await f.tick(); assert.equal(f.agendas.length, 2);
});

test("repeated failures back off with one coalesced retry and surface persistent errors", async t => {
  const f = fixture(t); f.store.schedule("s", f.time + 10, "Check backups.");
  f.advance(10); f.fail("model_error"); await f.tick();
  for (const wait of [60_000, 120_000, 240_000, 480_000, 600_000, 600_000]) {
    f.advance(Date.parse(retries(f.store)[0]!.dueAt) - f.time); await f.tick();
    const agenda = f.agendas.at(-1)!.agenda;
    assert.equal(agenda.split("Check backups.").length, 2, agenda); assert.equal(agenda.split("failed at").length, 2, agenda);
    assert.equal(retries(f.store).length, 1); assert.equal(Date.parse(retries(f.store)[0]!.dueAt) - f.time, wait);
  }
  // 25.5 minutes after the first failure; the incident needs 30.
  assert.equal(f.agendas.length, 7); assert.deepEqual(f.store.overview("s").attention, []);
  f.advance(600_000); await f.tick(); assert.equal(f.agendas.length, 8);
  assert.deepEqual(f.store.overview("s").attention.map(a => [a.kind, a.reason]), [["persistent_error", "model_error"]]);
  f.fail(); f.advance(600_000); await f.tick();
  assert.equal(f.agendas.length, 9); assert.deepEqual(retries(f.store), []); assert.deepEqual(f.store.overview("s").attention, []);
});

test("a stopped or paused session does not deliver a pending retry", async t => {
  const f = fixture(t); f.store.schedule("s", f.time + 10, "Rotate keys.");
  f.advance(10); f.fail("model_error"); await f.tick(); assert.equal(retries(f.store).length, 1);
  f.fail(); f.store.suppress("s"); f.advance(30_000); await f.tick();
  assert.deepEqual(retries(f.store), []); assert.equal(f.store.list("s").at(-1)!.status, "missed");
  f.store.userInput("s"); f.advance(600_000); await f.tick(); assert.equal(f.agendas.length, 1);
});

test("a wake that fails before acceptance stays live and is retried without a retry copy", async t => {
  const root = mkdtempSync(join(tmpdir(), "wake-")); let time = Date.UTC(2026, 0, 1), accept = false, deliveries = 0;
  const store: WakeScheduler = new WakeScheduler(root, { recipient: id => ({ status: "ready", deliver: async (_wake, ack) => {
    deliveries++; if (accept) ack(); store.result(id, !accept, "Wake turn ended before its first model request.");
  } }) }, () => time);
  t.after(() => { store.dispose(); rmSync(root, { force: true, recursive: true }); });
  const tick = async () => { store.tick(); await Promise.resolve(); await Promise.resolve(); store.dispose(); };
  const alarm = store.schedule("s", time + 10, "Sync calendar."); time += 10; await tick();
  assert.equal(deliveries, 1); assert.deepEqual(store.list("s").map(r => [r.id, r.status]), [[alarm.id, "scheduled"]]);
  accept = true; time += 29_999; await tick(); assert.equal(deliveries, 1);
  time += 1; await tick(); assert.equal(deliveries, 2); assert.deepEqual(store.list("s").map(r => [r.id, r.status]), [[alarm.id, "fired"]]);
});

test("a table change before any butler wrote anything creates the butlers root instead of failing", t => {
  const parent = mkdtempSync(join(tmpdir(), "wake-root-")), root = join(parent, "butlers");
  const store = new WakeScheduler(root, { recipient: () => ({ status: "pending", reason: "Session is busy." }) }, () => Date.UTC(2026, 0, 1));
  t.after(() => { store.dispose(); rmSync(parent, { force: true, recursive: true }); });
  assert.equal(existsSync(root), false);
  // Deleting a butler nothing was sent to: its counter is dropped although no directory exists yet.
  store.suppress("fresh");
  assert.equal(existsSync(join(root, ".butler-wakes.json")), true);
  assert.doesNotThrow(() => store.forgetSession("fresh"));
});
