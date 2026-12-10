import assert from "node:assert/strict";
import test from "node:test";
import { DutyTurnCheck } from "../../src/agents/duty-check.js";
import { createTaskNotificationMessage, createTextMessage, type Message } from "../../src/types/messages.js";

const toolUse = (id: string, name: string, input: unknown): Message => ({ ...createTextMessage("assistant", ""), blocks: [{ type: "tool_use", id, name, input }] });
const toolResult = (toolUseId: string, name: string, ok: boolean): Message => ({ ...createTextMessage("tool_result", ""), blocks: [{ type: "tool_result", toolUseId, name, ok, output: {} }] });

test("a run is about the duties its alarm and ended workers name; a successful duty_set/duty_remove records them", () => {
  const check = new DutyTurnCheck({ duties: ["deps"] });
  assert.deepEqual(check.missing(), ["deps"]);
  // Progress drafts of a running worker are not an outcome; a finished worker is.
  check.observe(createTaskNotificationMessage({ taskId: "t1", agentId: "w1", status: "running", type: "progress", content: "report: half done", duty: "cert" }));
  assert.deepEqual(check.missing(), ["deps"]);
  check.observe(createTaskNotificationMessage({ taskId: "t2", agentId: "w2", status: "completed", type: "agent", content: "done", duty: "cert" }));
  check.observe(createTaskNotificationMessage({ taskId: "t3", agentId: "w3", status: "failed", type: "agent", content: "boom" })); // no duty: nothing to record
  assert.deepEqual(check.missing(), ["deps", "cert"]);
  // A failed write does not count; the matching ok result does.
  check.observe(toolUse("u1", "duty_set", { id: "deps", result: "ok" }));
  check.observe(toolResult("u1", "duty_set", false));
  assert.deepEqual(check.missing(), ["deps", "cert"]);
  check.observe(toolUse("u2", "duty_set", { id: "deps", result: "ok" }));
  check.observe(toolResult("u2", "duty_set", true));
  check.observe(toolUse("u3", "duty_remove", { id: "cert" }));
  check.observe(toolResult("u3", "duty_remove", true));
  assert.deepEqual(check.missing(), []);
  assert.equal(check.reminder(), undefined); assert.equal(check.wasReminded(), false);
});

test("the reminder is a one-time runtime notice naming each unrecorded duty and why the run concerned it", () => {
  const check = new DutyTurnCheck({ duties: ["deps"] });
  check.observe(createTaskNotificationMessage({ taskId: "t2", agentId: "w2", status: "completed", type: "agent", content: "done", duty: "cert" }));
  const notice = check.reminder()!;
  assert.equal(notice.isMeta, true); assert.equal(notice.metadata?.agentMessageKind, "duty_update_required");
  const text = (notice.blocks[0] as { text: string }).text;
  assert.match(text, /^<system-notice>/); assert.match(text, /- deps: its alarm woke you/); assert.match(text, /- cert: a subagent working on it ended \(completed\)/);
  assert.match(text, /duty_set/); assert.match(text, /not schedule another alarm/);
  // Only once per run; what is still missing afterwards is the caller's to report.
  assert.equal(check.reminder(), undefined); assert.equal(check.wasReminded(), true);
  assert.deepEqual(check.missing(), ["deps", "cert"]);
});

test("a run about nothing never reminds", () => {
  const check = new DutyTurnCheck(undefined);
  check.observe(toolUse("u1", "file_read", { path: "x" }));
  check.observe(toolResult("u1", "file_read", true));
  assert.equal(check.reminder(), undefined); assert.deepEqual(check.missing(), []);
});
