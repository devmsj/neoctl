import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DutyStore, DUTY_LIMITS, type Duty } from "../../src/agents/duty-store.js";
import { wakeHost, closeWakeHost, alarmAgenda } from "../../src/agents/wake-scheduler.js";
import { butlerTools } from "../../src/tools/builtins/butler-tools.js";
import { resolveAgentTools } from "../../src/core/run-agent.js";
import { BUTLER_EXECUTOR } from "../../src/agents/agent-definition.js";
import { ToolRegistry } from "../../src/tools/registry.js";
import type { ToolUseContext } from "../../src/tools/tool.js";

function fixture(t: import("node:test").TestContext) {
  const root = mkdtempSync(join(tmpdir(), "duties-"));
  for (const id of ["a", "b"]) mkdirSync(join(root, id));
  t.after(() => { closeWakeHost(root); rmSync(root, { force: true, recursive: true }); });
  const tools = butlerTools(new ToolRegistry());
  const context = (id: string, mode: string | undefined = "butler", isSubagent = false) => ({ agentId: "main", isSubagent, session: { sessionId: id, sessionDir: join(root, id), mode } }) as ToolUseContext;
  const call = (name: string, args: object, ctx = context("a")) => tools.get(name)!.call!(args, ctx, {});
  return { root, tools, context, call, get scheduler() { return wakeHost(root).scheduler; }, duties: (id = "a") => new DutyStore(join(root, id)) };
}

test("duty_set preserves supplied text and unapplied fields; only result patches append timestamped history", t => {
  const f = fixture(t), store = f.duties();
  const row = store.set({ id: "backup", title: "  备份检查  ", cadence: "每日", status: "active" });
  assert.equal(row.title, "  备份检查  "); assert.equal(row.result, null); assert.deepEqual(row.history, []);
  for (let i = 1; i <= 12; i++) {
    const r = store.set({ id: row.id, result: `备份 ${i}` });
    assert.equal(r.result!.at, r.updatedAt); assert.ok(Number.isFinite(Date.parse(r.updatedAt)));
  }
  const after = store.set({ id: row.id, status: "needs_user" });
  assert.equal(after.cadence, row.cadence); assert.equal(after.title, row.title); assert.equal(after.result!.text, "备份 12");
  assert.deepEqual(after.history.map(r => r.text), Array.from({ length: 10 }, (_, i) => `备份 ${12 - i}`));
  assert.deepEqual(f.duties().list(), [after]); // fresh reader, no memory cache
  for (const args of [{ updatedAt: row.updatedAt }, { result: { text: "modified", at: row.updatedAt } }, { history: [] }, { status: "failed" }, { title: "" }, { cadence: 12 }, { result: "x".repeat(1001) }]) {
    assert.throws(() => store.set({ id: row.id, ...args }));
  }
  assert.deepEqual(store.list(), [after]);
  for (let i = 1; i < DUTY_LIMITS.count; i++) store.set({ id: `item-${i}`, title: "check", status: "paused" });
  assert.throws(() => store.set({ id: "overflow", title: "extra", status: "active" }), /32 duties/);
  const dir = join(f.root, "a"); assert.deepEqual(readdirSync(dir), ["duties.json"]);
  writeFileSync(join(dir, "duties.json"), "bad data"); assert.throws(() => store.set({ id: "x", title: "X", status: "active" }), /Cannot read/);
  assert.equal(readFileSync(join(dir, "duties.json"), "utf8"), "bad data");
});

test("all duty tools bind scope at execution; an executor cannot inherit them", async t => {
  const f = fixture(t), args = { id: "one-time", title: "Review results", status: "active" };
  for (const name of ["duty_set", "duty_list", "duty_remove"]) {
    for (const ctx of [f.context("a", "normal"), f.context("a", "butler", true)]) assert.equal((await f.call(name, args, ctx)).ok, false);
    assert.ok(!resolveAgentTools(f.tools, BUTLER_EXECUTOR).get(name));
  }
  assert.ok((await f.call("duty_set", args)).ok); const other = f.context("b");
  assert.deepEqual((await f.call("duty_list", {}, other)).output, []);
  assert.equal((await f.call("duty_remove", { id: args.id }, other)).ok, false);
  assert.equal((await f.call("duty_set", { ...args, sessionId: "a" }, other)).ok, false);
  assert.equal((await f.call("wake_me", { after: 3600, note: "Verify results.", duty: args.id }, other)).ok, false);
  assert.equal((await f.call("duty_remove", { id: args.id, updatedAt: "today" })).ok, false);
  const list = (await f.call("duty_list", {})).output as Duty[]; assert.equal(list.length, 1); assert.equal(list[0]!.title, args.title);
});

test("linked alarms survive worker updates, completion, removal and restart; attention never changes a duty", async t => {
  const f = fixture(t); let changes = 0; f.scheduler.subscribe(() => changes++, "a");
  const id = "restore"; // Also a reserved key for a legacy worker recovery intent. These are different sources.
  assert.ok((await f.call("duty_set", { id, title: "Restore check", status: "active" })).ok); assert.equal(changes, 1);
  for (let i = 1; i <= 4; i++) await f.call("duty_set", { id, result: `Outcome ${i}` });
  const alarm = { after: 60, note: "Verify current state." };
  const linked = (await f.call("wake_me", { ...alarm, duty: id })).output as { wakeId: string; taskKey: string };
  const other = (await f.call("wake_me", alarm)).output as { wakeId: string };
  assert.equal(linked.taskKey, id); f.scheduler.observeWorkers("a", false, new Map());
  // The agenda carries the duty as last recorded (title, status, first line of the latest result) and names it for the turn-end check.
  const wake = alarmAgenda(f.scheduler.list("a").filter(r => r.id === linked.wakeId), Date.now(), false, f.duties().list());
  assert.match(wake.agenda, /Duty restore \("Restore check", status active; last result at [^:]+:\d\d:\d\d[^:]*: "Outcome 4"\)\. Scheduled for/);
  assert.deepEqual(wake.duties, [id]);
  assert.match(alarmAgenda(f.scheduler.list("a").filter(r => r.id === linked.wakeId), Date.now()).agenda, /Duty restore \(no longer exists\)\. Scheduled for/);
  assert.equal(alarmAgenda(f.scheduler.list("a").filter(r => r.id === other.wakeId), Date.now()).duties, undefined);
  closeWakeHost(f.root); const restored = f.scheduler; const stored = f.duties().list();
  const overview = restored.overview("a", stored);
  assert.deepEqual(overview.duties[0]!.alarms.map(a => a.wakeId), [linked.wakeId]);
  assert.deepEqual(overview.upcoming.map(a => a.wakeId), [other.wakeId]);
  assert.deepEqual(overview.duties[0]!.history.map(r => r.text), ["Outcome 4", "Outcome 3", "Outcome 2", "Outcome 1"]);
  assert.equal(overview.duties[0]!.working, false); assert.equal(overview.duties[0]!.stale, undefined); assert.equal(overview.duties[0]!.unscheduled, undefined);
  restored.suppress("a"); restored.result("a", true); assert.deepEqual(f.duties().list(), stored);
  for (const [name, args] of [["duty_set", { id, status: "done" }], ["duty_remove", { id }]] as const) {
    const result = await f.call(name, args); assert.ok(result.ok);
    const receipt = result.output as { warning: string; alarms: Array<{ wakeId: string }> };
    assert.match(receipt.warning, /remain active/); assert.deepEqual(receipt.alarms.map(a => a.wakeId), [linked.wakeId]);
  }
  assert.deepEqual(f.duties().list(), []); assert.equal(restored.overview("a", []).upcoming.length, 2);
  assert.ok((await f.call("cancel_wake", { wakeId: linked.wakeId })).ok);
  assert.equal((await f.call("wake_me", { ...alarm, duty: id })).ok, false);
});

test("the overview states runtime facts per duty (worker on it, left unrecorded, nothing scheduled) without touching the record", async t => {
  const f = fixture(t);
  assert.ok((await f.call("duty_set", { id: "deps", title: "依赖巡检", cadence: "每天 08:00", status: "active" })).ok);
  assert.ok((await f.call("duty_set", { id: "once", title: "一次性迁移", status: "active" })).ok);
  const stored = () => f.duties().list();
  // Active with a cadence but nothing to come back to it: unscheduled. No cadence: nothing to say.
  let view = f.scheduler.overview("a", stored());
  assert.equal(view.duties[0]!.unscheduled, true); assert.equal(view.duties[1]!.unscheduled, undefined);
  // A worker on the duty: working, and no longer "unscheduled" (someone is on it).
  f.scheduler.observeWorkers("a", true, new Map(), ["deps"]);
  view = f.scheduler.overview("a", stored());
  assert.equal(view.duties[0]!.working, true); assert.equal(view.duties[0]!.unscheduled, undefined); assert.equal(view.duties[1]!.working, false);
  // Workers gone: back to plain facts. A linked alarm also clears "unscheduled".
  f.scheduler.observeWorkers("a", false, new Map(), []);
  assert.equal(f.scheduler.overview("a", stored()).duties[0]!.working, false);
  await f.call("wake_me", { after: 60, note: "巡检", duty: "deps" });
  assert.equal(f.scheduler.overview("a", stored()).duties[0]!.unscheduled, undefined);
  // A turn about the duty ended without a record: stale until the butler writes to it. Unknown IDs are ignored.
  const before = JSON.stringify(stored());
  f.scheduler.markStaleDuties("a", ["deps", "ghost"], "The butler ended a turn about this duty without recording an outcome.");
  view = f.scheduler.overview("a", stored());
  assert.match(view.duties[0]!.stale!.reason, /without recording/); assert.ok(Number.isFinite(Date.parse(view.duties[0]!.stale!.since)));
  assert.equal(view.duties[1]!.stale, undefined); assert.equal(JSON.stringify(stored()), before);
  assert.ok((await f.call("duty_set", { id: "deps", result: "全部通过\n细节略" })).ok);
  assert.equal(f.scheduler.overview("a", stored()).duties[0]!.stale, undefined);
  // Restart: no worker survives, so no duty is "working" until the task store reports again.
  f.scheduler.observeWorkers("a", true, new Map(), ["deps"]);
  closeWakeHost(f.root);
  assert.equal(f.scheduler.overview("a", stored()).duties[0]!.working, false);
});
