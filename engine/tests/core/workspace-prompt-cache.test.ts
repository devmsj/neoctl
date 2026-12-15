import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { QueryEngine, type QueryEngineOptions } from "../../src/core/query-engine.js";
import { DefaultContextManager } from "../../src/context/context-manager.js";
import { buildAnthropicRequest } from "../../src/model/anthropic-mapper.js";
import { ToolRegistry } from "../../src/tools/registry.js";
import { createExecTool } from "../../src/tools/builtins/exec-tool.js";
import { listDirectoryTool, readFileTool } from "../../src/tools/builtins/filesystem-tools.js";
import { ExecProcessManager } from "../../src/tools/builtins/exec-process-manager.js";
import { createTextMessage, type Message } from "../../src/types/messages.js";
import type { ModelRequest } from "../../src/model/model-gateway.js";

const model = "claude-haiku-5-5";
const text = (message: Message) => message.blocks.flatMap(b => b.type === "text" ? [b.text] : []).join("\n");
const drain = async (events: AsyncIterable<unknown>) => { for await (const event of events as AsyncIterable<{ type: string; error?: unknown }>) if (event.type === "error") throw event.error; };
const compactor = { async compact(messages: readonly Message[]) { return { messages: [...messages], changed: false }; } };

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), "neo-workspace-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [a, b, c] = ["261215093012", "project-b", "project-c"].map(name => path.join(root, name));
  for (const dir of [a, b, c]) await mkdir(dir);
  // Project documents are user context in the dynamic bucket; one here proves a move swaps them without touching the prefix.
  await writeFile(path.join(b, "AGENTS.md"), "B PROJECT NOTES");
  const requests: ModelRequest[] = [];
  const tools = new ToolRegistry();
  for (const tool of [readFileTool, listDirectoryTool, createExecTool({ processManager: new ExecProcessManager() })]) tools.register(tool);
  let now = Date.parse("2026-12-15T08:00:00Z");
  const base: QueryEngineOptions = {
    model, tools, compactor, runtimeNow: () => new Date(now += 1000),
    contextManagerFactory: cwd => new DefaultContextManager({ cwd }),
    // The host knows which primary directories are scratch directories (here: the timestamp one).
    isScratchDirectory: dir => /^\d{12}$/.test(path.basename(dir)),
    session: { rootDir: path.join(root, "sessions"), sessionId: "s", resume: true },
    modelGateway: { async *stream(request: ModelRequest) { requests.push(request); yield { type: "assistant_message" as const, message: createTextMessage("assistant", "done") }; } },
  };
  /** A web move: the session's engine is replaced by one with the new primary dir, which records it at once. */
  const open = async (cwd: string, extra: string[] = []) => {
    const engine = new QueryEngine({ ...base, cwd, workspacePaths: [cwd, ...extra] });
    await engine.initialize();
    engine.persistWorkspace();
    return engine;
  };
  return { root, a, b, c, requests, open, transcript: path.join(root, "sessions", "s", "transcript.jsonl") };
}

const wire = (request: ModelRequest) => buildAnthropicRequest(request, { model });

/** `next` sends `previous` unchanged as its prefix (system, tools and every earlier message). */
function assertPrefix(previous: ModelRequest, next: ModelRequest) {
  const a = wire(previous), b = wire(next);
  assert.deepEqual(b.system, a.system);
  assert.deepEqual(b.tools, a.tools);
  const prefix = a.messages as unknown[];
  assert.deepEqual((b.messages as unknown[]).slice(0, prefix.length), prefix);
  // The leading stable context message is rebuilt per request (same content, new id); history messages are replayed.
  assert.deepEqual(next.messages.slice(1, previous.messages.length).map(m => m.id), previous.messages.slice(1).map(m => m.id));
}

/** The messages `next` appends after `previous`; returns the system context updates among them. */
function appendedSystemUpdates(previous: ModelRequest, next: ModelRequest) {
  return next.messages.slice(previous.messages.length).filter(m => m.metadata?.runtimeContextUpdate === "system");
}

test("turns and repeated moves (A→B→C→A) keep every earlier request as the exact prefix; each move appends one update", async t => {
  const { a, b, c, requests, open, transcript } = await fixture(t);
  let engine = await open(a);
  await drain(engine.sendUserText("one"));
  await drain(engine.sendUserText("two"));
  assert.equal(requests.length, 2);
  assertPrefix(requests[0]!, requests[1]!);
  assert.equal(appendedSystemUpdates(requests[0]!, requests[1]!).length, 0, "an unchanged workspace adds no update");
  const first = requests[0]!.messages.find(m => m.metadata?.runtimeContextUpdate === "system")!;
  assert.equal(first.role, "system");
  assert.equal(text(first), `System context:\ncwd: ${a}\nWorkspace paths: ${JSON.stringify([a])}\nScratch directory: ${a}`);
  // The scratch fact is dynamic only: never in the system prompt, the stable leading context or tool descriptions.
  for (const request of requests) {
    const body = wire(request);
    assert.doesNotMatch(JSON.stringify([body.system, body.tools, request.messages[0]]), /Scratch directory|Workspace paths/);
  }

  const history = engine.getHistoryMessages();
  for (const [index, [target, extra]] of ([[b, [c]], [c, []], [a, []]] as const).entries()) {
    engine = await open(target, [...extra]);
    // A move while idle never changes earlier messages: the reopened history is exactly the previous one.
    if (index === 0) assert.deepEqual(engine.getHistoryMessages(), history);
    const previous = requests.at(-1)!;
    await drain(engine.sendUserText(`after move ${index}`));
    const next = requests.at(-1)!;
    assertPrefix(previous, next);
    const updates = appendedSystemUpdates(previous, next);
    assert.equal(updates.length, 1, "exactly one appended system context update per move");
    const expected = `System context:\ncwd: ${target}\nWorkspace paths: ${JSON.stringify([target, ...extra])}${target === a ? `\nScratch directory: ${a}` : ""}`;
    assert.equal(text(updates[0]!), expected);
    assert.ok(next.messages.indexOf(updates[0]!) > next.messages.findIndex(m => text(m) === `after move ${index}`), "the update follows the history, at the end");
    // A second turn without a move sends the previous request as its prefix and no new update.
    const before = requests.at(-1)!;
    await drain(engine.sendUserText(`again ${index}`));
    assertPrefix(before, requests.at(-1)!);
    assert.equal(appendedSystemUpdates(before, requests.at(-1)!).length, 0);
  }
  // Project documents moved with the primary dir as user context: dynamic, appended, never in the prefix.
  assert.match(JSON.stringify(requests[2]!.messages.slice(requests[1]!.messages.length)), /B PROJECT NOTES/);
  // Every move is a new transcript record; earlier ones stay.
  const records = (await readFile(transcript, "utf8")).trim().split("\n").map(line => JSON.parse(line)).filter(entry => entry.type === "workspace");
  assert.deepEqual(records.map(entry => entry.cwd), [a, b, c, a]);
  assert.deepEqual(records[1].paths, [b, c]);
});

test("moves while idle (A→B→A, A→B→C) reach the model once, as the latest state, after the previous updates", async t => {
  const { a, b, c, requests, open } = await fixture(t);
  let engine = await open(a);
  await drain(engine.sendUserText("one"));
  engine = await open(b); engine = await open(a);
  await drain(engine.sendUserText("two"));
  assertPrefix(requests[0]!, requests[1]!);
  assert.equal(appendedSystemUpdates(requests[0]!, requests[1]!).length, 0, "back where the model last saw it: nothing to update");
  engine = await open(b); engine = await open(c);
  await drain(engine.sendUserText("three"));
  assertPrefix(requests[1]!, requests[2]!);
  const updates = appendedSystemUpdates(requests[1]!, requests[2]!);
  assert.equal(updates.length, 1);
  assert.match(text(updates[0]!), new RegExp(`^System context:\\ncwd: ${c.replace(/\\/g, "\\\\")}\\n`));
  // Earlier updates are kept and replayed unchanged.
  assert.equal(requests[2]!.messages.filter(m => m.metadata?.runtimeContextUpdate === "system").length, 2);
});

test("an existing session recorded with the old context key gets exactly one appended update", async t => {
  const { a, requests, open, transcript } = await fixture(t);
  const engine = await open(a);
  await drain(engine.sendUserText("one"));
  // Rewrite the session as an older version persisted it (key "Workspace scope changed").
  await writeFile(transcript, (await readFile(transcript, "utf8")).replaceAll("Workspace paths", "Workspace scope changed"));
  const legacy: ModelRequest = JSON.parse(JSON.stringify(requests[0]).replaceAll("Workspace paths", "Workspace scope changed"));
  const upgraded = await open(a);
  await drain(upgraded.sendUserText("two"));
  assertPrefix(legacy, requests[1]!);
  const updates = appendedSystemUpdates(legacy, requests[1]!);
  assert.equal(updates.length, 1);
  assert.match(text(updates[0]!), /Workspace paths/);
});

test("moving out of a project to a fresh scratch directory appends one update naming it; the prefix stays", async t => {
  const { root, b, requests, open, transcript } = await fixture(t);
  let engine = await open(b, [path.join(root, "project-c")]);
  await drain(engine.sendUserText("in the project"));
  // The web layer reserves a new timestamp directory and creates it only when needed: it may not exist yet.
  const scratch = path.join(root, "261215093999");
  engine = await open(scratch, [path.join(root, "project-c")]);
  await drain(engine.sendUserText("out of the project"));
  assertPrefix(requests[0]!, requests[1]!);
  const updates = appendedSystemUpdates(requests[0]!, requests[1]!);
  assert.equal(updates.length, 1);
  assert.equal(text(updates[0]!), `System context:\ncwd: ${scratch}\nWorkspace paths: ${JSON.stringify([scratch, path.join(root, "project-c")])}\nScratch directory: ${scratch}`);
  const records = (await readFile(transcript, "utf8")).trim().split("\n").map(line => JSON.parse(line)).filter(entry => entry.type === "workspace");
  assert.deepEqual(records.map(entry => entry.cwd), [b, scratch]);
});