import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WakeScheduler, type ProbeResult, type SystemWake, type WakeProbe } from "../../src/agents/wake-scheduler.js";

const MIN = 60_000;
function fixture(t: import("node:test").TestContext) {
  const root = mkdtempSync(join(tmpdir(), "probe-"));
  let time = Date.UTC(2026, 0, 1);
  const agendas: SystemWake[] = [], runs: WakeProbe[] = [];
  let result: ProbeResult = { ok: true, output: "idle" };
  const store = new WakeScheduler(root, { recipient: () => ({ status: "ready", deliver: async (wake, accept) => { accept(); agendas.push(wake); } }) },
    () => time, async probe => { runs.push(structuredClone(probe)); return result; });
  t.after(() => { store.dispose(); rmSync(root, { force: true, recursive: true }); });
  return { store, agendas, runs, get time() { return time; },
    advance(ms: number) { time += ms; }, output(o: string, ok = true) { result = { ok, output: o }; },
    // A probe settles over a few microtasks and then re-arms the timer; the second tick stands in for that timer.
    async tick() { for (const _ of [0, 1]) { store.tick(); for (let i = 0; i < 8; i++) await Promise.resolve(); } store.dispose(); } };
}
const live = (store: WakeScheduler) => store.list("s").filter(r => r.status === "scheduled" || r.status === "pending");

test("repeat floors and windows are enforced with actionable errors", t => {
  const f = fixture(t), due = f.time + 1000;
  assert.throws(() => f.store.schedule("s", due, "n", undefined, { every: 60 }), /at most every 300 s/);
  assert.throws(() => f.store.schedule("s", due, "n", undefined, { every: 600 }), /needs a window/);
  assert.throws(() => f.store.schedule("s", due, "n", undefined, { every: 600, until: due }), /after the first run/);
  assert.throws(() => f.store.schedule("s", due, "n", undefined, { until: due + 1 }), /only applies to a repeat/);
  assert.throws(() => f.store.schedule("s", due, "n", undefined, { probe: { cmd: "x", when: "changed" } }), /needs `every`/);
  assert.throws(() => f.store.schedule("s", due, "n", undefined, { every: 10, probe: { cmd: "x", when: "changed" } }), /at most every 15 s/);
  assert.throws(() => f.store.schedule("s", due, "n", undefined, { every: 30, probe: { cmd: "x", when: "changed" } }), /needs a window/);
  assert.throws(() => f.store.schedule("s", due, "n", undefined, { every: 60, probe: { cmd: "x", when: { match: "(" } } }), /valid regular expression/);
  const ok = f.store.schedule("s", due, "n", undefined, { every: 900 });
  assert.equal(ok.every, 900); assert.equal(f.store.overview("s").upcoming[0]?.every, 900);
});

test("a plain repeat rolls forward after each wake and the window end delivers one last wake", async t => {
  const f = fixture(t), start = f.time + MIN;
  const r = f.store.schedule("s", start, "Check the queue.", undefined, { every: 300, until: start + 11 * MIN });
  f.advance(MIN); await f.tick();
  assert.equal(f.agendas.length, 1); assert.match(f.agendas[0]!.agenda, /Repeats every 300 s until/);
  assert.deepEqual(live(f.store).map(x => [x.id, x.dueAt]), [[r.id, new Date(start + 5 * MIN).toISOString()]]);
  f.advance(5 * MIN); await f.tick(); assert.equal(f.agendas.length, 2);
  f.advance(5 * MIN); await f.tick(); assert.equal(f.agendas.length, 3);
  assert.match(f.agendas[2]!.agenda, /last run of this repeat \(window ended/);
  assert.deepEqual(live(f.store), []); assert.equal(f.store.list("s")[0]!.status, "fired");
  assert.equal(f.store.events("s").filter(e => e.status === "fired").length, 3);
});

test("a missed repeat skips to the next slot instead of catching up; cancel ends it", async t => {
  const f = fixture(t), start = f.time + MIN;
  const r = f.store.schedule("s", start, "Rotate logs.", undefined, { every: 300, until: start + 60 * MIN });
  f.store.suppress("s"); f.advance(12 * MIN); await f.tick();
  assert.equal(f.agendas.length, 0);
  // Slots at +1, +6, +11 min were missed; the next is +16.
  assert.equal(live(f.store)[0]!.dueAt, new Date(start + 15 * MIN).toISOString());
  f.store.userInput("s"); f.advance(4 * MIN); await f.tick(); assert.equal(f.agendas.length, 1);
  f.store.cancel("s", r.id); assert.deepEqual(live(f.store), []);
});

test("a changed-probe wakes only when output differs; the first run is the baseline", async t => {
  const f = fixture(t), start = f.time + 1000;
  f.store.schedule("s", start, "Watch the deploy.", undefined, { every: 15, until: start + 10 * MIN, probe: { cmd: "git status --short", cwd: "C:/repo", when: "changed" } });
  f.advance(1000); await f.tick();
  assert.equal(f.runs.length, 1); assert.equal(f.runs[0]!.cwd, "C:/repo"); assert.equal(f.agendas.length, 0);
  f.advance(15_000); await f.tick(); assert.equal(f.runs.length, 2); assert.equal(f.agendas.length, 0);
  f.output("M src/app.ts"); f.advance(15_000); await f.tick();
  assert.equal(f.agendas.length, 1);
  const text = f.agendas[0]!.agenda;
  assert.match(text, /output changed since the previous run/); assert.match(text, /M src\/app\.ts/); assert.match(text, /wake when changed/);
  // Unchanged after the wake: quiet again, on its own grid.
  f.advance(15_000); await f.tick(); assert.equal(f.runs.length, 4); assert.equal(f.agendas.length, 1);
  const budget = f.store.overview("s"); assert.deepEqual(budget.attention, []);
});

test("changed reports initial failure and recovery even with identical output, not every failed slot", async t => {
  const f = fixture(t);
  f.store.schedule("s", f.time + MIN, "Check service.", undefined, { every: 60, probe: { cmd: "check", when: "changed" } });
  for (const [ok, count] of [[false, 1], [false, 1], [true, 2], [true, 2], [false, 3], [false, 3]] as const) {
    f.output("same output", ok);
    f.advance(MIN); await f.tick();
    assert.equal(f.agendas.length, count);
    assert.equal(live(f.store)[0]?.probe?.last?.ok, ok);
  }
  assert.match(f.agendas[0]!.agenda, /Triggered: the command failed/);
  assert.match(f.agendas[1]!.agenda, /Triggered: the command recovered/);
  assert.match(f.agendas[2]!.agenda, /Triggered: the command failed/);
  f.output("a different error", false); f.advance(MIN); await f.tick();
  assert.equal(f.agendas.length, 4);
  assert.match(f.agendas[3]!.agenda, /output changed since the previous run/);
});

test("an accepted long turn does not disarm the next probe or allow concurrent wakes", async t => {
  const root = mkdtempSync(join(tmpdir(), "probe-busy-"));
  let now = Date.UTC(2026, 0, 1), runs = 0, deliveries = 0;
  let release!: () => void;
  const busy = new Promise<void>(resolve => { release = resolve; });
  const store = new WakeScheduler(root, { recipient: () => ({ status: "ready", deliver: async (_, accept) => {
    deliveries++; accept();
    if (deliveries === 1) await busy;
  } }) }, () => now, async () => ({ ok: ++runs !== 1, output: "same" }));
  t.after(() => { store.close(); release(); rmSync(root, { force: true, recursive: true }); });
  store.schedule("s", now + 1, "Watch.", undefined, { every: 60, probe: { cmd: "check", when: "changed" } });
  now++; store.tick();
  await new Promise<void>(resolve => setImmediate(resolve));
  // Arm the real timer 10 ms before the next scheduled slot. No further tick from the test.
  now += MIN - 10; store.tick();
  assert.equal(deliveries, 1);
  now += 10;
  const waitUntil = async (condition: () => boolean) => {
    for (let i = 0; i < 100 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(condition());
  };
  await waitUntil(() => runs === 2);
  assert.equal(deliveries, 1);
  assert.equal(live(store)[0]?.probe?.trigger, "the command recovered");
  release();
  await waitUntil(() => deliveries === 2);
  assert.equal(runs, 2);
});

test("failed and match conditions trigger on exit status or pattern", async t => {
  const f = fixture(t), start = f.time + 1000;
  f.store.schedule("s", start, "Health.", undefined, { every: 15, until: start + 10 * MIN, probe: { cmd: "curl -f http://x", when: "failed" } });
  f.store.schedule("s", start, "Build.", undefined, { every: 15, until: start + 10 * MIN, probe: { cmd: "type build.log", when: { match: "BUILD (SUCCEEDED|FAILED)" } } });
  f.advance(1000); await f.tick(); assert.equal(f.agendas.length, 0);
  f.output("connection refused", false); f.advance(15_000); await f.tick();
  assert.equal(f.agendas.length, 1); assert.match(f.agendas[0]!.agenda, /the command failed/); assert.doesNotMatch(f.agendas[0]!.agenda, /Build\./);
  f.output("... BUILD SUCCEEDED in 42s"); f.advance(15_000); await f.tick();
  assert.equal(f.agendas.length, 2); assert.match(f.agendas[1]!.agenda, /output matched \/BUILD/); assert.doesNotMatch(f.agendas[1]!.agenda, /Health\./);
});

test("a probe that never triggers wakes once when its window ends, then stops", async t => {
  const f = fixture(t), start = f.time + 1000;
  f.store.schedule("s", start, "Quiet watch.", undefined, { every: 60, until: start + 2 * MIN, probe: { cmd: "echo same", when: "changed" } });
  f.advance(1000); await f.tick(); f.advance(MIN); await f.tick(); assert.equal(f.agendas.length, 0);
  f.advance(MIN); await f.tick();
  assert.equal(f.runs.length, 3); assert.equal(f.agendas.length, 1);
  assert.match(f.agendas[0]!.agenda, /Triggered: window ended/); assert.match(f.agendas[0]!.agenda, /last run of this repeat/);
  assert.deepEqual(live(f.store), []);
});

test("a stopped session runs no probes; they resume on the next slot after user input", async t => {
  const f = fixture(t), start = f.time + 1000;
  f.store.schedule("s", start, "Watch.", undefined, { every: 60, until: start + 30 * MIN, probe: { cmd: "x", when: "changed" } });
  f.store.suppress("s"); f.advance(1000 + 5 * MIN); await f.tick();
  assert.equal(f.runs.length, 0); assert.equal(f.agendas.length, 0);
  f.store.userInput("s"); await f.tick(); assert.equal(f.runs.length, 0);
  f.advance(MIN); await f.tick(); assert.equal(f.runs.length, 1);
});

test("a deleted session is forgotten: its alarms are cancelled and nothing of it wakes again", async t => {
  const f = fixture(t), start = f.time + MIN;
  f.store.schedule("s", start, "Daily.", undefined, { every: 900 });
  f.store.schedule("s", start, "Watch.", undefined, { every: 60, until: start + 10 * MIN, probe: { cmd: "x", when: "changed" } });
  f.store.schedule("other", start, "Keep.");
  f.store.forgetSession("s");
  assert.deepEqual(live(f.store), []); assert.deepEqual(f.store.overview("s").attention, []);
  f.advance(2 * MIN); await f.tick();
  assert.equal(f.runs.length, 0); assert.equal(f.agendas.length, 1); assert.match(f.agendas[0]!.agenda, /Keep\./);
  assert.ok(f.store.events("s").every(e => e.status === "cancelled"));
});

test("the hourly budget holds alarms but not worker results, and shows in attention", async t => {
  const f = fixture(t);
  for (let i = 0; i < 12; i++) { f.store.schedule("s", f.time + 1, `Alarm ${i}.`); f.advance(1); await f.tick(); }
  assert.equal(f.agendas.length, 12); assert.match(f.agendas[11]!.agenda, /Alarm wakes in the last hour: 12 of 12/);
  f.store.schedule("s", f.time + 1, "Held alarm."); f.advance(1); await f.tick();
  assert.equal(f.agendas.length, 12); assert.match(live(f.store)[0]!.reason!, /budget exhausted/);
  assert.deepEqual(f.store.overview("s").attention.map(a => a.kind), ["wake_budget"]);
  f.store.observeWorkers("s", false, new Map([["worker:1", "Worker finished."]])); await f.tick();
  assert.equal(f.agendas.length, 13); assert.equal(f.agendas[12]!.source, "worker"); assert.doesNotMatch(f.agendas[12]!.agenda, /Held alarm/);
  f.advance(60 * MIN); await f.tick();
  assert.equal(f.agendas.length, 14); assert.match(f.agendas[13]!.agenda, /Held alarm/); assert.deepEqual(f.store.overview("s").attention, []);
});
