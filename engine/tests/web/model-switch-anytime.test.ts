import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { ModelSettingsStore } from "../../src/model/settings-store.js";
import { createWebRuntime, WebRepl } from "../../src/web/index.js";

// Web acceptance over the real HTTP adapters (OpenAI Responses + Anthropic Messages) against a local fake
// server that records every request: selector and `/model` take the same session-switch path.
const GPT = "gpt-6.1-sol", CLAUDE = "claude-fable-5-1";
interface Recorded { url: string; body: any }
type Reply = (request: Recorded, res: ServerResponse) => Promise<void> | void;

const sse = (res: ServerResponse, events: Array<Record<string, unknown>>, named = false) => {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(events.map(e => `${named ? `event: ${e.type}\n` : ""}data: ${JSON.stringify(e)}\n\n`).join(""));
};
const openaiText = (res: ServerResponse, text: string) => sse(res, [
  { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "m", role: "assistant", content: [] } },
  { type: "response.output_text.delta", item_id: "m", output_index: 0, content_index: 0, delta: text },
  { type: "response.output_item.done", output_index: 0, item: { type: "message", id: "m", role: "assistant", content: [{ type: "output_text", text }] } },
  { type: "response.completed", response: { id: `resp_${text.length}`, status: "completed", output: [] } },
]);
const openaiTool = (res: ServerResponse, args: string) => {
  const tool = { type: "function_call", id: "fc", call_id: "call_1", name: "file_list", arguments: args, status: "completed" };
  sse(res, [
    { type: "response.output_item.added", output_index: 0, item: { ...tool, arguments: "" } },
    { type: "response.output_item.done", output_index: 0, item: tool },
    { type: "response.completed", response: { id: "resp_tool", status: "completed", output: [tool] } },
  ]);
};
const claudeText = (res: ServerResponse, text: string) => sse(res, [
  { type: "message_start", message: { id: "msg", type: "message", role: "assistant", model: CLAUDE, content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
], true);

async function fixture(reply: Reply, options: { sessions?: boolean; envOnly?: boolean } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), "neo-switch-web-")), env = { ...process.env };
  process.env.NEO_MODEL_CONFIG_DIR = home; process.env.NEO_ENV_FILE = path.join(home, "empty.env"); writeFileSync(process.env.NEO_ENV_FILE, "");
  process.env.MODEL_PROVIDER = "openai"; process.env.OPENAI_API_KEY = "test"; process.env.OPENAI_MODEL = GPT;
  process.env.AGENT_SESSION_TRANSCRIPT = options.sessions ? "1" : "0";
  const requests: Recorded[] = [];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let raw = ""; for await (const chunk of req) raw += chunk;
    if (req.url?.endsWith("/count_tokens")) { res.writeHead(404); res.end("{}"); return; }
    const request = { url: req.url!, body: JSON.parse(raw) };
    requests.push(request);
    await reply(request, res);
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  if (!options.envOnly) {
    const store = new ModelSettingsStore(); let state = store.initialize(process.env);
    // One connection serving both protocols; each model's own metadata selects its wire protocol.
    state = store.saveConnection(state.revision, { ...state.connections[0]!, key: "", protocols: ["openai", "anthropic"], models: [...(state.connections[0]!.models ?? []), CLAUDE] });
    store.apply(state.revision, state.composition);
  }
  const runtime = await createWebRuntime({ cwd: home, sessionRootDir: path.join(home, "sessions"), resume: false });
  const repl = new WebRepl(runtime);
  return {
    home, runtime, repl, requests,
    wire: () => requests.map(r => [r.url.endsWith("/messages") ? "anthropic" : "responses", r.body.model]),
    async dispose() {
      await runtime.engine.settleSessionWrites().catch(() => undefined);
      server.closeAllConnections(); await new Promise<void>(r => server.close(() => r()));
      for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key]; Object.assign(process.env, env);
      rmSync(home, { recursive: true, force: true });
    },
  };
}
async function until(condition: () => boolean) {
  for (let i = 0; !condition(); i += 1) { if (i > 600) throw new Error("timeout"); await new Promise(r => setTimeout(r, 10)); }
}
const idle = (repl: WebRepl) => until(() => !repl.snapshot().busy && repl.snapshot().runControl.state !== "running");
const errors = (repl: WebRepl) => repl.snapshot().lines.filter((line: { kind: string }) => line.kind === "error").map((line: { text: string }) => line.text);

test("selector and /model take the same path: idle switch immediate, busy switch pending (not queued input) until the next model call", async () => {
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  const f = await fixture(async (request, res) => {
    if (request.url.endsWith("/messages")) return claudeText(res, "claude here");
    if (f.requests.filter(r => r.url.endsWith("/responses")).length === 2) { await gate; return openaiTool(res, JSON.stringify({ path: f.home, maxEntries: 1, description: "List" })); }
    return openaiText(res, "gpt here");
  });
  try {
    // Idle: /model is a session switch, effective at once, nothing written to the env file.
    await f.repl.submit(`/model ${CLAUDE}`); await idle(f.repl);
    assert.equal(f.repl.snapshot().modelSettings.model, CLAUDE);
    assert.deepEqual(f.repl.snapshot().pendingSessionSettings, {});
    assert.equal(process.env.OPENAI_MODEL, GPT, "/model does not change the persistent default");
    const viaSelector = await f.repl.setSessionModel(GPT, "high");
    assert.equal(viaSelector.ok && viaSelector.deferred, false);
    assert.equal(f.repl.snapshot().modelSettings.model, GPT);
    await f.repl.submit("hello"); await idle(f.repl);
    // Busy: accepted now, visible as pending with its checkpoint, applied at the next model call.
    await f.repl.submit("list files"); await until(() => f.requests.length === 2);
    await f.repl.submit(`/model ${CLAUDE}`);
    let snapshot = f.repl.snapshot();
    assert.equal(snapshot.queuedInput, undefined, "/model is never queued as chat input");
    assert.equal(snapshot.pendingSessionSettings.model, CLAUDE);
    assert.equal(snapshot.settingsCheckpoint, "next_model_call");
    assert.equal(snapshot.modelSettings.model, GPT, "the in-flight request keeps its model");
    // Submit-now of /model is the same settings action: it never interrupts the run.
    const now = await f.repl.submitImmediately(`/model ${CLAUDE}`);
    assert.ok(now.ok && !now.interrupted);
    assert.equal(f.repl.snapshot().busy, true);
    release(); await idle(f.repl);
    snapshot = f.repl.snapshot();
    assert.equal(snapshot.modelSettings.model, CLAUDE);
    assert.deepEqual(snapshot.pendingSessionSettings, {});
    assert.equal(snapshot.settingsCheckpoint, undefined);
    assert.deepEqual(f.wire(), [["responses", GPT], ["responses", GPT], ["anthropic", CLAUDE]]);
    assert.ok(f.requests[2]!.body.messages.some((m: any) => m.content.some((b: any) => b.type === "tool_result")), "tool batch from the old model is continued");
    assert.deepEqual(errors(f.repl), []);
  } finally { release(); await f.dispose(); }
});

test("stop during streaming → switch while the stop settles shows the stop checkpoint, applies at settle; next send uses Claude", async () => {
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  const f = await fixture(async (request, res) => {
    if (request.url.endsWith("/messages")) return claudeText(res, "claude after stop");
    await gate; return openaiText(res, "late");
  });
  try {
    await f.repl.submit("long answer"); await until(() => f.requests.length === 1);
    const stopping = f.repl.interrupt();
    const switched = await f.repl.setSessionModel(CLAUDE, "high");
    assert.ok(switched.ok && switched.deferred, "the engine still owns the stopping run");
    assert.equal(f.repl.snapshot().settingsCheckpoint, "stop_settled");
    assert.equal(f.repl.snapshot().pendingSessionSettings.model, CLAUDE);
    await stopping; await idle(f.repl);
    assert.equal(f.repl.snapshot().modelSettings.model, CLAUDE);
    assert.deepEqual(f.repl.snapshot().pendingSessionSettings, {});
    await f.repl.submit("next"); await idle(f.repl);
    assert.deepEqual(f.wire(), [["responses", GPT], ["anthropic", CLAUDE]]);
    assert.deepEqual(errors(f.repl), []);
  } finally { release(); await f.dispose(); }
});

test("submit-now (interrupt message) + switch: the interjection is sent to the new model", async () => {
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  const f = await fixture(async (request, res) => {
    if (request.url.endsWith("/messages")) return claudeText(res, "handled interjection");
    await gate; return openaiText(res, "late");
  });
  try {
    await f.repl.submit("first task"); await until(() => f.requests.length === 1);
    const switched = await f.repl.setSessionModel(CLAUDE, "high");
    assert.ok(switched.ok && switched.deferred);
    const result = await f.repl.submitImmediately("actually do this instead");
    assert.ok(result.ok);
    await until(() => f.requests.length === 2); await idle(f.repl);
    assert.deepEqual(f.wire(), [["responses", GPT], ["anthropic", CLAUDE]]);
    const last = JSON.stringify(f.requests[1]!.body.messages);
    assert.match(last, /actually do this instead/);
    assert.deepEqual(errors(f.repl), []);
  } finally { release(); await f.dispose(); }
});

test("pause → switch → continue: continuation runs on Claude with the recovery intent, no user text invented", async () => {
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  const f = await fixture(async (request, res) => {
    if (request.url.endsWith("/messages")) return claudeText(res, "continued");
    await gate; return openaiText(res, "late");
  });
  try {
    await f.repl.submit("big job"); await until(() => f.requests.length === 1);
    assert.ok(f.repl.pauseRun().ok);
    const switched = await f.repl.setSessionModel(CLAUDE, "high");
    assert.ok(switched.ok);
    await until(() => f.repl.snapshot().runControl.canResume === true && f.repl.snapshot().modelSettings.model === CLAUDE);
    assert.deepEqual(f.repl.snapshot().pendingSessionSettings, {});
    assert.ok(f.repl.continueRun().ok);
    await until(() => f.requests.length === 2); await idle(f.repl);
    assert.deepEqual(f.wire(), [["responses", GPT], ["anthropic", CLAUDE]]);
    const messages = f.requests[1]!.body.messages;
    assert.match(JSON.stringify(messages), /The user paused the previous run[\s\S]*Continue the unfinished task/);
    assert.equal(messages.filter((m: any) => m.role === "user" && m.content.some((b: any) => b.text === "big job")).length, 1);
    assert.deepEqual(errors(f.repl), []);
  } finally { release(); await f.dispose(); }
});

test("session reload after a switch: the resumed session keeps its effective model and history", async () => {
  const f = await fixture((request, res) => request.url.endsWith("/messages") ? claudeText(res, "claude") : openaiText(res, "gpt"), { sessions: true });
  try {
    await f.repl.submit("in session A"); await idle(f.repl);
    const sessionA = f.repl.snapshot().session!.sessionId;
    assert.ok((await f.repl.setSessionModel(CLAUDE, "high")).ok);
    assert.ok((await f.repl.newSession()).ok);
    assert.equal(f.repl.snapshot().modelSettings.model, GPT, "a new session starts on the persistent default");
    assert.ok((await f.repl.resumeSession(sessionA)).ok);
    assert.equal(f.repl.snapshot().modelSettings.model, CLAUDE, "resumed session restores its own model");
    await f.repl.submit("back in A"); await idle(f.repl);
    assert.deepEqual(f.wire().at(-1), ["anthropic", CLAUDE]);
    assert.match(JSON.stringify(f.requests.at(-1)!.body.messages), /in session A[\s\S]*back in A/);
    assert.deepEqual(errors(f.repl), []);
    // Process restart: a fresh runtime resuming session A binds the applied settings and keeps Claude.
    await f.runtime.engine.settleSessionWrites();
    const restarted = await createWebRuntime({ cwd: f.home, sessionRootDir: path.join(f.home, "sessions"), sessionId: sessionA, resume: true });
    const repl = new WebRepl(restarted);
    assert.equal(repl.snapshot().modelSettings.model, CLAUDE);
    await repl.submit("after restart"); await idle(repl);
    assert.deepEqual(f.wire().at(-1), ["anthropic", CLAUDE]);
    assert.deepEqual(errors(repl), []);
    await restarted.engine.settleSessionWrites();
  } finally { await f.dispose(); }
});

test("env-only host: new sessions use the env default, a restored model the env provider cannot serve falls back, cross-protocol switch explains the fix", async () => {
  const f = await fixture((_request, res) => openaiText(res, "gpt"), { sessions: true, envOnly: true });
  try {
    const refused = await f.repl.setSessionModel(CLAUDE, "high");
    assert.ok(!refused.ok && /模型页配置并应用/.test(refused.error));
    assert.ok((await f.repl.setSessionModel("gpt-5.6-luna", "high")).ok);
    assert.equal(f.repl.snapshot().modelSettings.model, "gpt-5.6-luna");
    assert.ok((await f.repl.newSession()).ok);
    assert.equal(f.repl.snapshot().modelSettings.model, GPT, "a new session does not inherit the previous session's switch");
    // A transcript whose selection no longer fits the env provider (e.g. written before a provider change).
    const sessionB = f.repl.snapshot().session!.sessionId;
    await f.runtime.engine.updateSessionSettings({ model: CLAUDE });
    await f.runtime.engine.settleSessionWrites();
    const restarted = await createWebRuntime({ cwd: f.home, sessionRootDir: path.join(f.home, "sessions"), sessionId: sessionB, resume: true });
    assert.equal(new WebRepl(restarted).snapshot().modelSettings.model, GPT);
    await restarted.engine.settleSessionWrites();
  } finally { await f.dispose(); }
});
