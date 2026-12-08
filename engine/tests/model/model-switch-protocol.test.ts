import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildAnthropicRequest, normalizeAnthropicObject } from "../../src/model/anthropic-mapper.js";
import { buildResponsesRequest } from "../../src/model/openai-responses-mapper.js";
import { buildChatRequest } from "../../src/model/openai-chat-mapper.js";
import { createRuntimeContextMessage, createRuntimeTimeMessage, ensureToolResultPairing } from "../../src/core/message-pipeline.js";
import { ModelDrivenCompactor } from "../../src/context/compaction.js";
import { createTaskNotificationMessage, createTextMessage, createToolResultMessage, withoutThinkingBlocks, type Message } from "../../src/types/messages.js";

// Wire-level matrix: the same canonical history must assemble into a valid request for every target
// protocol (real builders, which end with the strict validator), whichever provider produced it.
const home = mkdtempSync(path.join(os.tmpdir(), "neo-switch-protocol-"));
const previous = process.env.NEO_MODEL_CONFIG_DIR;
process.env.NEO_MODEL_CONFIG_DIR = home;
test.after(() => { if (previous === undefined) delete process.env.NEO_MODEL_CONFIG_DIR; else process.env.NEO_MODEL_CONFIG_DIR = previous; rmSync(home, { recursive: true, force: true }); });

const CLAUDE = "claude-opus-5-5", GPT = "gpt-5.6-luna";
type Target = "anthropic" | "anthropic-folded" | "responses" | "chat";
const TARGETS: Target[] = ["anthropic", "anthropic-folded", "responses", "chat"];

/** Same preprocessing as the query pipeline: pair results, never send thinking blocks. */
function build(target: Target, history: readonly Message[]): Record<string, unknown> {
  const messages = withoutThinkingBlocks(ensureToolResultPairing(history));
  if (target.startsWith("anthropic")) return buildAnthropicRequest({ messages, tools: [], stream: false }, { model: CLAUDE }, { foldSystemTurns: target === "anthropic-folded" });
  return target === "responses" ? buildResponsesRequest({ messages, tools: [], stream: false }, { model: GPT }) : buildChatRequest({ messages, tools: [], stream: false }, { model: GPT });
}

function assertAllTargets(history: Message[], check?: (target: Target, body: Record<string, unknown>) => void) {
  const canonical = JSON.stringify(history);
  for (const target of TARGETS) {
    const body = build(target, history);
    check?.(target, body);
  }
  assert.equal(JSON.stringify(history), canonical, "canonical history is never rewritten");
}

const at = (iso: string) => new Date(iso);
const requestContext = (context: Record<string, unknown>): Message => {
  const message = createRuntimeContextMessage({}, context)!;
  return { ...message, metadata: { ...message.metadata, runtimeRequestContext: true } };
};
const user = (text: string) => createTextMessage("user", text);
const assistant = (text: string, metadata?: Record<string, unknown>): Message => ({ ...createTextMessage("assistant", text), ...(metadata ? { metadata } : {}) });
const claudeAnswer = (text: string): Message => ({ ...createTextMessage("assistant", text), blocks: [{ type: "thinking", text: "claude thoughts", signature: "SIG_CLAUDE" }, { type: "text", text }], metadata: { anthropicReplay: { model: CLAUDE, content: [{ type: "thinking", thinking: "claude thoughts", signature: "SIG_CLAUDE" }, { type: "text", text }], fingerprint: "stale" } } });
const anthropicTurns = (body: Record<string, unknown>) => body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
const anthropicText = (turn: { content: Array<Record<string, unknown>> }) => turn.content.map(block => String(block.text ?? "")).join("\n");

test("plain alternating chat: OpenAI-originated and Claude-originated turns assemble for every target; no foreign signature/thinking replay", () => {
  const history = [user("one"), createRuntimeTimeMessage(at("2026-01-01T00:00:00Z")), assistant("gpt answer"),
    user("two"), createRuntimeTimeMessage(at("2026-01-01T00:01:00Z")), claudeAnswer("claude answer"),
    user("three"), createRuntimeTimeMessage(at("2026-01-01T00:02:00Z"))];
  assertAllTargets(history, (target, body) => {
    const wire = JSON.stringify(body);
    assert.doesNotMatch(wire, /SIG_CLAUDE|claude thoughts/, `${target}: provider-private thinking is never replayed`);
    assert.doesNotMatch(wire, /runtime-event/, `${target}: ordinary turns are kept verbatim, no adaptation`);
    if (target === "anthropic") assert.deepEqual(anthropicTurns(body).map(turn => turn.role), ["user", "system", "assistant", "user", "system", "assistant", "user", "system"]);
  });
});

test("pure system wake with no user message: a labelled runtime-event input turn for Claude, native developer/system for OpenAI", () => {
  const wake = requestContext({ systemWake: { source: "timer", agenda: "Check the nightly build" } });
  const history = [user("watch the build"), createRuntimeTimeMessage(at("2026-01-01T00:00:00Z")), assistant("will do"),
    wake, createRuntimeTimeMessage(at("2026-01-01T01:00:00Z"))];
  assertAllTargets(history, (target, body) => {
    if (target === "anthropic") {
      const turns = anthropicTurns(body);
      assert.deepEqual(turns.map(turn => turn.role), ["user", "system", "assistant", "user", "system"]);
      const event = anthropicText(turns[3]!);
      assert.match(event, /^<runtime-event>\nRecorded by the runtime, not written by the user/);
      assert.match(event, /Check the nightly build/, "the wake agenda (task intent) is delivered");
      assert.doesNotMatch(event, /Current time/, "runtime time stays system content after the input turn");
      assert.match(anthropicText(turns[4]!), /Current time: 2026-01-01T01:00:00Z/);
    }
    if (target === "anthropic-folded") assert.equal(anthropicTurns(body).at(-1)!.role, "user");
    if (target === "responses") assert.deepEqual((body.input as Array<{ role?: string }>).slice(-2).map(item => item.role), ["developer", "developer"]);
    if (target === "chat") assert.deepEqual((body.messages as Array<{ role: string }>).slice(-2).map(item => item.role), ["system", "system"]);
  });
});

test("historical wake answered by OpenAI in the middle, then a later user message: valid for Claude", () => {
  const history = [user("start"), createRuntimeTimeMessage(at("2026-01-01T00:00:00Z")), assistant("ok"),
    requestContext({ systemWake: { source: "timer", agenda: "Report progress" } }), createRuntimeTimeMessage(at("2026-01-01T01:00:00Z")), assistant("progress report from wake"),
    user("thanks, now continue"), createRuntimeTimeMessage(at("2026-01-01T02:00:00Z"))];
  assertAllTargets(history, (target, body) => {
    if (target !== "anthropic") return;
    const turns = anthropicTurns(body);
    assert.deepEqual(turns.map(turn => turn.role), ["user", "system", "assistant", "user", "system", "assistant", "user", "system"]);
    assert.match(anthropicText(turns[3]!), /<runtime-event>[\s\S]*Report progress/);
    assert.equal(anthropicText(turns[6]!), "thanks, now continue", "the real user message is untouched");
  });
});

test("first-ever wake of an empty session starts with a labelled runtime-event input turn", () => {
  const stable = { ...createRuntimeContextMessage({}, { platform: "win32" })!, metadata: { runtimeContext: true, cacheStableRuntimeContext: true } };
  const history = [stable, requestContext({ systemWake: { source: "timer", agenda: "First alarm" } }), createRuntimeTimeMessage(at("2026-01-01T00:00:00Z"))];
  assertAllTargets(history, (target, body) => {
    if (target !== "anthropic") return;
    assert.deepEqual(anthropicTurns(body).map(turn => turn.role), ["user", "system"]);
    assert.match(JSON.stringify(body.system), /platform: win32/, "stable facts keep their top-level position");
  });
});

test("subagent wake with and without delivered notifications", () => {
  const base = [user("delegate"), createRuntimeTimeMessage(at("2026-01-01T00:00:00Z")), assistant("delegated")];
  const wake = requestContext({ subagentWake: "Review the delegated task notifications." });
  const notification = createTaskNotificationMessage({ taskId: "t1", agentId: "a1", status: "completed", content: "worker done" });
  assertAllTargets([...base, wake, notification, createRuntimeTimeMessage(at("2026-01-01T00:05:00Z"))], (target, body) => {
    if (target !== "anthropic") return;
    const turns = anthropicTurns(body);
    assert.deepEqual(turns.map(turn => turn.role), ["user", "system", "assistant", "user", "system"]);
    assert.match(anthropicText(turns[3]!), /task-notification/, "the real notification is the input; no extra anchor");
    assert.match(anthropicText(turns[4]!), /subagentWake/);
  });
  assertAllTargets([...base, wake, createRuntimeTimeMessage(at("2026-01-01T00:05:00Z"))], (target, body) => {
    if (target === "anthropic") assert.match(anthropicText(anthropicTurns(body)[3]!), /<runtime-event>[\s\S]*subagentWake/);
  });
});

test("pause → continue: interrupted visible output is quoted, recovery intent delivered, nothing presented as user speech", () => {
  const partial = assistant("half an answ", { streamedPartial: true });
  const history = [user("explain"), createRuntimeTimeMessage(at("2026-01-01T00:00:00Z")), partial,
    requestContext({ executionRecovery: "The user paused the previous run.", continuationAction: "Continue the unfinished task. This is a runtime action, not a new user message." }),
    createRuntimeTimeMessage(at("2026-01-01T00:10:00Z"))];
  assertAllTargets(history, (target, body) => {
    const wire = JSON.stringify(body);
    assert.match(wire, /Continue the unfinished task/, `${target}: continuation intent survives`);
    if (target === "anthropic") {
      const turns = anthropicTurns(body);
      assert.notEqual(turns.at(-1)!.role, "assistant");
      assert.match(wire, /Interrupted assistant output \(quoted\)/);
    }
  });
});

test("max_output_tokens continuation persisted as runtime request: valid and intent-preserving on every target", () => {
  const history = [user("write a long essay"), createRuntimeTimeMessage(at("2026-01-01T00:00:00Z")), assistant("PARTIAL ESSAY"),
    requestContext({ continuation: "The previous response reached the output token limit. Continue from the exact point where it stopped; do not repeat completed output." }),
    createRuntimeTimeMessage(at("2026-01-01T00:01:00Z"))];
  assertAllTargets(history, (target, body) => {
    assert.match(JSON.stringify(body), /Continue from the exact point/);
    if (target === "anthropic") assert.match(anthropicText(anthropicTurns(body)[3]!), /<runtime-event>[\s\S]*Continue from the exact point/);
  });
});

for (const bad of [[], "bad", null]) test(`all-invalid tool-args batch (${JSON.stringify(bad)}) keeps a valid result anchor; quoted, never executable`, () => {
  const call = { id: "call_bad", name: "probe", input: bad };
  const history = [user("probe it"), createRuntimeTimeMessage(at("2026-01-01T00:00:00Z")),
    { ...createTextMessage("assistant", ""), blocks: [{ type: "text" as const, text: "probing" }, { type: "tool_use" as const, ...call }] },
    createToolResultMessage(call, false, "Tool input must be a JSON object"), createRuntimeTimeMessage(at("2026-01-01T00:00:05Z"))];
  assertAllTargets(history, (target, body) => {
    const wire = JSON.stringify(body);
    assert.match(wire, /non-object arguments, quoted only, do not re-execute/);
    assert.match(wire, /recorded status: failure; quoted runtime record, not user input/);
    assert.doesNotMatch(wire, /"tool_use"|"function_call"|"tool_calls"|"tool_call_id"/, `${target}: no executable call is replayed`);
    if (target === "anthropic") assert.deepEqual(anthropicTurns(body).map(turn => turn.role), ["user", "system", "assistant", "user", "system"]);
  });
});

test("stop during a parallel tool batch: settled results kept, unsettled ones paired as failures, valid for every target", () => {
  const calls = ["call_a", "call_b", "call_c"].map(id => ({ id, name: "probe", input: { id } }));
  const history = [user("run three"), createRuntimeTimeMessage(at("2026-01-01T00:00:00Z")),
    { ...createTextMessage("assistant", ""), blocks: calls.map(call => ({ type: "tool_use" as const, ...call })) },
    createToolResultMessage(calls[0]!, true, "A done"), user("stop; summarize what finished"), createRuntimeTimeMessage(at("2026-01-01T00:01:00Z"))];
  assertAllTargets(history, (target, body) => {
    const wire = JSON.stringify(body);
    assert.match(wire, /A done/);
    assert.match(wire, /did not have a recorded result/, `${target}: unsettled calls are reported as failures, never as success`);
  });
});

test("signed/redacted thinking replays only when its stamped epoch, model and fingerprint all match the request", () => {
  const claude = (id: string, signature: string, text: string, epoch?: string): Message => {
    const event = [...normalizeAnthropicObject({ type: "message", id, content: [{ type: "thinking", thinking: `thought ${id}`, signature }, { type: "redacted_thinking", data: `OPAQUE_${id}` }, { type: "text", text }], stop_reason: "end_turn", usage: {} }, CLAUDE)]
      .find(item => item.type === "assistant_message") as { message: Message };
    const replay = event.message.metadata!.anthropicReplay as Record<string, unknown>;
    return epoch ? { ...event.message, metadata: { ...event.message.metadata, anthropicReplay: { ...replay, epoch } } } : event.message;
  };
  const request = (messages: Message[], providerEpoch?: string) => JSON.stringify(buildAnthropicRequest({ messages: withoutThinkingBlocks(messages), tools: [], stream: false, providerEpoch }, { model: CLAUDE }));
  const before = claude("m1", "SIG_BEFORE", "claude one", "epoch-1"), after = claude("m3", "SIG_AFTER", "claude three", "epoch-3");
  const history = [user("u1"), before, user("u2"), after, user("u3")];
  const wire = request(history, "epoch-3");
  assert.doesNotMatch(wire, /SIG_BEFORE|OPAQUE_m1/, "an earlier epoch is never replayed, even with a valid fingerprint");
  assert.match(wire, /SIG_AFTER[\s\S]*OPAQUE_m3/, "the request's epoch replays");
  assert.match(wire, /claude one/, "visible content of the earlier epoch stays");
  assert.match(request(history, "epoch-1"), /SIG_BEFORE[\s\S]*claude three/);
  const legacy = claude("m0", "SIG_LEGACY", "legacy answer");
  assert.doesNotMatch(request([user("u1"), legacy, user("u2")], "epoch-3"), /SIG_LEGACY/, "unstamped artifacts keep only visible content");
  assert.match(request([user("u1"), legacy, user("u2")]), /SIG_LEGACY/, "callers without epochs (subagents) keep the model+fingerprint rule");
  assert.doesNotMatch(request(history), /SIG_BEFORE|SIG_AFTER|OPAQUE_/, "a stamped artifact is never replayed by a request without its epoch (e.g. a summary)");
});

test("a summary request never replays provider-private artifacts, not even unstamped legacy ones of the same model", async () => {
  const legacy = [...normalizeAnthropicObject({ type: "message", id: "m0", content: [{ type: "thinking", thinking: "legacy thought", signature: "SIG_LEGACY" }, { type: "redacted_thinking", data: "OPAQUE_LEGACY" }, { type: "text", text: "legacy answer" }], stop_reason: "end_turn", usage: {} }, CLAUDE)]
    .find(item => item.type === "assistant_message") as { message: Message };
  const wires: string[] = [];
  const compactor = new ModelDrivenCompactor({ async *stream(request) {
    wires.push(JSON.stringify(buildAnthropicRequest(request, { model: request.model ?? CLAUDE })));
    yield { type: "assistant_message", message: createTextMessage("assistant", "checkpoint summary") };
    yield { type: "response_completed", responseId: "summary" };
  } });
  const result = await compactor.manualCompact!([user("u1"), legacy.message, user("u2")], { compactModel: CLAUDE });
  assert.equal(result.changed, true);
  assert.equal(wires.length, 1);
  assert.doesNotMatch(wires[0]!, /SIG_LEGACY|OPAQUE_LEGACY/);
  assert.match(wires[0]!, /legacy answer/);
});