import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "@lydell/node-pty";
import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import stripAnsi from "strip-ansi";
import { ModelSettingsStore } from "../../src/model/settings-store.js";

// The real Ink CLI (source via tsx) in a pseudo terminal against a local fake Responses endpoint.
const A = "gpt-6.1-sol", B = "gpt-5.6-luna", C = "gpt-5.6-sol";
const tsx = fileURLToPath(import.meta.resolve("tsx/cli"));
const entry = path.resolve("src/repl/index.ts");
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(condition: () => boolean, what: string) {
  for (let i = 0; i < 300 && !condition(); i += 1) await sleep(100);
  assert.ok(condition(), `timeout: ${what}`);
}
function reply(res: ServerResponse) {
  const text = "FAKEANSWER", id = "msg1";
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end([
    { type: "response.output_item.added", output_index: 0, item: { type: "message", id, role: "assistant", content: [] } },
    { type: "response.output_text.delta", item_id: id, output_index: 0, content_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item: { type: "message", id, role: "assistant", content: [{ type: "output_text", text }] } },
    { type: "response.completed", response: { id: "resp1", status: "completed", output: [] } },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(""));
}

async function cli(options: { transcript: "0" | "1"; applied: boolean; hold?: Promise<void> }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "neo-ink-switch-")), home = path.join(dir, "profile");
  const requests: Array<{ model: string; input: string }> = [];
  const server = createServer(async (req, res) => {
    let raw = ""; for await (const chunk of req) raw += chunk;
    if (!req.url?.endsWith("/responses")) { res.writeHead(404); res.end("{}"); return; }
    const body = JSON.parse(raw);
    requests.push({ model: body.model, input: JSON.stringify(body.input) });
    if (requests.length === 1 && options.hold) await options.hold;
    reply(res);
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const env: Record<string, string> = { ...process.env as Record<string, string>, USERPROFILE: home, HOME: home, NEO_MODEL_CONFIG_DIR: path.join(home, "models"), NEO_ENV_FILE: path.join(dir, "local.env"),
    AGENT_SESSION_TRANSCRIPT: options.transcript, AGENT_SESSION_DIR: path.join(dir, "sessions"), AGENT_SESSION_TITLE_DELAY_MS: "999999", FORCE_COLOR: "0",
    MODEL_PROVIDER: "openai", OPENAI_API_KEY: "fake", OPENAI_MODEL: A, OPENAI_BASE_URL: baseUrl };
  writeFileSync(env.NEO_ENV_FILE!, `MODEL_PROVIDER=openai\nOPENAI_MODEL=${A}\nOPENAI_API_KEY=fake\nOPENAI_BASE_URL=${baseUrl}\n`);
  if (options.applied) {
    const previous = process.env.NEO_MODEL_CONFIG_DIR;
    process.env.NEO_MODEL_CONFIG_DIR = env.NEO_MODEL_CONFIG_DIR;
    try {
      const store = new ModelSettingsStore(); let state = store.initialize(env);
      state = store.saveConnection(state.revision, { ...state.connections[0]!, key: "", models: [...new Set([...(state.connections[0]!.models ?? []), A, B, C])] });
      store.apply(state.revision, state.composition);
    } finally { if (previous === undefined) delete process.env.NEO_MODEL_CONFIG_DIR; else process.env.NEO_MODEL_CONFIG_DIR = previous; }
  }
  const terminal = spawn(process.execPath, [tsx, entry], { cwd: dir, env, cols: 160, rows: 40 });
  let output = "";
  terminal.onData(data => { output += data; });
  const text = () => stripAnsi(output);
  const line = async (value: string) => { terminal.write(value); await sleep(200); terminal.write("\r"); await sleep(500); };
  await until(() => text().includes("ready"), "CLI ready");
  await sleep(300);
  return {
    requests, text, line,
    async close() { terminal.kill(); server.closeAllConnections(); server.close(); await sleep(300); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); },
  };
}

for (const transcript of ["0", "1"] as const) {
  test(`Ink: first /model B in a fresh process with applied settings (transcript ${transcript}) is used by the next chat request`, { timeout: 90000 }, async () => {
    const run = await cli({ transcript, applied: true });
    try {
      await run.line(`/model ${B}`);
      await until(() => run.text().includes("Model settings:"), "model settings shown");
      await run.line("firsttask");
      await until(() => run.requests.length === 1, "first request");
      assert.equal(run.requests[0]!.model, B);
    } finally { await run.close(); }
  });
}

test("Ink: a connection change applied on disk during a request is not the request's identity; the rebound endpoint never gets the old endpoint's signed thinking", { timeout: 90000 }, async () => {
  const CLAUDE = "claude-opus-5-5", SIG = "stamp_from_X", OPAQUE = "cipher_X_only";
  let entered!: () => void, release!: () => void;
  const countEntered = new Promise<void>(resolve => { entered = resolve; }), hold = new Promise<void>(resolve => { release = resolve; });
  const endpoint = async (tag: "X" | "Y") => {
    const records: Array<{ path: string; leaked: boolean }> = [];
    const server = createServer(async (req, res) => {
      let raw = ""; for await (const chunk of req) raw += chunk;
      records.push({ path: req.url!, leaked: raw.includes(SIG) || raw.includes(OPAQUE) });
      if (req.url!.endsWith("count_tokens")) {
        if (tag === "X" && records.length === 1) { entered(); await hold; }
        res.writeHead(200, { "Content-Type": "application/json" }); res.end("{\"input_tokens\":200}"); return;
      }
      const blocks = tag === "X" ? [{ type: "thinking", thinking: "thinking", signature: SIG }, { type: "redacted_thinking", data: OPAQUE }, { type: "text", text: "X answered" }] : [{ type: "text", text: "Y answered" }];
      const events = [{ type: "message_start", message: { id: `msg_${records.length}`, type: "message", role: "assistant", model: CLAUDE, content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
        ...blocks.flatMap((block, index) => [{ type: "content_block_start", index, content_block: block }, { type: "content_block_stop", index }]),
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }, { type: "message_stop" }];
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
    });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    return { records, url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close() { server.closeAllConnections(); server.close(); } };
  };
  const X = await endpoint("X"), Y = await endpoint("Y");
  const dir = mkdtempSync(path.join(os.tmpdir(), "neo-ink-identity-")), home = path.join(dir, "profile");
  const env: Record<string, string> = { ...process.env as Record<string, string>, USERPROFILE: home, HOME: home, NEO_MODEL_CONFIG_DIR: path.join(home, "models"), NEO_ENV_FILE: path.join(dir, "local.env"),
    AGENT_SESSION_TRANSCRIPT: "1", AGENT_SESSION_DIR: path.join(dir, "sessions"), AGENT_SESSION_TITLE_DELAY_MS: "999999", FORCE_COLOR: "0",
    MODEL_PROVIDER: "anthropic", ANTHROPIC_MODEL: CLAUDE, ANTHROPIC_API_KEY: "fake", ANTHROPIC_BASE_URL: X.url };
  writeFileSync(env.NEO_ENV_FILE!, `MODEL_PROVIDER=anthropic\nANTHROPIC_MODEL=${CLAUDE}\nANTHROPIC_API_KEY=fake\nANTHROPIC_BASE_URL=${X.url}\n`);
  const store = new ModelSettingsStore(env.NEO_MODEL_CONFIG_DIR);
  let state = store.initialize(env);
  state = store.apply(state.revision, state.composition);
  const terminal = spawn(process.execPath, [tsx, entry], { cwd: dir, env, cols: 160, rows: 40 });
  let output = "";
  terminal.onData(data => { output += data; });
  const line = async (value: string) => { terminal.write(value); await sleep(200); terminal.write("\r"); await sleep(500); };
  try {
    await until(() => stripAnsi(output).includes("ready"), "CLI ready");
    await sleep(300);
    await line("first request");
    await countEntered;
    // The connection now points to Y on disk; the request in flight is still served by X.
    const main = state.connections.find(connection => connection.id === state.composition.main.api)!;
    state = store.saveConnection(state.revision, { ...main, baseUrl: Y.url });
    store.apply(state.revision, state.composition);
    release();
    await until(() => X.records.some(record => record.path === "/v1/messages"), "X answered");
    await sleep(800);
    await line("second request");
    await until(() => Y.records.some(record => record.path === "/v1/messages"), "Y request");
    assert.ok(Y.records.length >= 1);
    assert.deepEqual(Y.records.filter(record => record.leaked), [], "no request to Y carries X's signed/redacted thinking");
  } finally { release(); terminal.kill(); X.close(); Y.close(); await sleep(300); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});

test("Ink: with a queued message, /model C can still be entered; the queued text is kept and sent to C", { timeout: 90000 }, async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const run = await cli({ transcript: "1", applied: false, hold });
  try {
    await run.line("firsttask");
    await until(() => run.requests.length === 1, "first request");
    await run.line(`/model ${B}`);
    await until(() => run.text().includes(`Pending: ${B}`), "pending B shown first");
    await run.line("queuedtask");
    const before = run.text().length;
    await run.line(`/model ${C}`);
    await until(() => run.text().slice(before).includes(`Pending: ${C}`), "pending C accepted while a message is queued");
    release();
    await until(() => run.requests.length === 2, "queued request");
    assert.equal(run.requests[0]!.model, A, "the in-flight request keeps its model");
    assert.equal(run.requests[1]!.model, C);
    assert.match(run.requests[1]!.input, /queuedtask/);
    assert.doesNotMatch(run.requests[1]!.input, /\/model/);
  } finally { release(); await run.close(); }
});
