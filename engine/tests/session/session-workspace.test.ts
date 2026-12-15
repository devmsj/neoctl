import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { SessionStore } from "../../src/session/session-store.js";
import { flushTranscriptSummaryIndex } from "../../src/session/session-summary.js";
import { createTextMessage } from "../../src/types/messages.js";

async function fixture(run: (root: string) => Promise<void>) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "neo-session-workspace-"));
  try { await run(root); } finally { await fsp.rm(root, { recursive: true, force: true }); }
}
const records = (file: string) => fs.readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line));
const engineRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("a workspace waits for the session's first write; opening writes nothing; every change is a new record", () => fixture(async (root) => {
  const rootDir = path.join(root, "sessions");
  let materialized = 0;
  const store = await SessionStore.open({ rootDir, sessionId: "s", agentId: "main", onMaterialize: () => { materialized++; } });
  store.recordWorkspace({ cwd: "/p/a", paths: ["/p/a"] }, { defer: true });
  store.recordWorkspace({ cwd: "/p/b", paths: ["/p/b", "/p/x"] });
  assert.equal(fs.existsSync(path.join(rootDir, "s")), false, "a session nothing was written to stays off disk");
  assert.deepEqual(store.getWorkspace(), { cwd: "/p/b", paths: ["/p/b", "/p/x"] });
  assert.equal(store.isWritten(), false);
  store.recordMessage(createTextMessage("user", "hello"));
  assert.equal(materialized, 1);
  assert.deepEqual(records(store.transcriptPath).map(entry => entry.type), ["workspace", "message"]);
  let [summary] = await SessionStore.list({ rootDir, agentId: "main" });
  assert.equal(summary!.workspace, "/p/b");

  // Reopened with another directory: nothing is written until something else is.
  const size = fs.statSync(store.transcriptPath).size;
  const reopened = await SessionStore.open({ rootDir, sessionId: "s", agentId: "main", resume: true });
  assert.deepEqual(reopened.getWorkspace(), { cwd: "/p/b", paths: ["/p/b", "/p/x"] });
  reopened.recordWorkspace({ cwd: "/p/b", paths: ["/p/b", "/p/x"] });
  reopened.recordWorkspace({ cwd: "/p/c", paths: ["/p/c"] }, { defer: true });
  assert.equal(fs.statSync(reopened.transcriptPath).size, size, "unchanged or deferred: no write");
  reopened.recordWorkspace({ cwd: "/p/c", paths: ["/p/c"] });
  reopened.recordWorkspace({ cwd: "/p/a", paths: ["/p/a"] });
  reopened.reset();
  const all = records(reopened.transcriptPath);
  assert.deepEqual(all.filter(entry => entry.type === "workspace").map(entry => entry.cwd), ["/p/b", "/p/c", "/p/a"], "earlier records are never rewritten");
  [summary] = await SessionStore.list({ rootDir });
  assert.equal(summary!.workspace, "/p/a", "the latest record wins and a reset keeps it");
  assert.equal(materialized, 1);
}));

test("a butler's creation record stays first; a pending workspace follows it", () => fixture(async (root) => {
  const rootDir = path.join(root, "sessions");
  const store = await SessionStore.open({ rootDir, sessionId: "b", agentId: "main", mode: "butler" });
  store.recordWorkspace({ cwd: "/w", paths: ["/w"] });
  store.recordMessage(createTextMessage("user", "hi"));
  assert.deepEqual(records(store.transcriptPath).map(entry => entry.type), ["session-created", "workspace", "message"]);
}));

test("a list index from before workspaces were tracked is rescanned, not trusted", () => fixture(async (root) => {
  const rootDir = path.join(root, "sessions");
  for (const id of ["a", "b"]) {
    const store = await SessionStore.open({ rootDir, sessionId: id, agentId: "main" });
    store.recordWorkspace({ cwd: `/projects/${id}`, paths: [`/projects/${id}`] });
    store.recordMessage(createTextMessage("user", `hello ${id}`));
  }
  await SessionStore.list({ rootDir, agentId: "main" });
  await flushTranscriptSummaryIndex();
  const indexFile = path.join(rootDir, ".neo-list-summary.json");
  const saved = JSON.parse(await fsp.readFile(indexFile, "utf8"));
  assert.equal(saved.version, 2);
  // What an older build saved: version 1, summaries without the field.
  for (const entry of Object.values(saved.entries) as Array<{ state: { workspace?: string }; summary?: { workspace?: string } }>) { delete entry.state.workspace; delete entry.summary?.workspace; }
  await fsp.writeFile(indexFile, JSON.stringify({ ...saved, version: 1 }));
  const script = path.join(root, "list.mts");
  await fsp.writeFile(script, `import fsp from "node:fs/promises";
const open = fsp.open; let opens = 0;
fsp.open = (async (file, ...rest) => { if (String(file).endsWith("transcript.jsonl")) opens++; return open.call(fsp, file, ...rest); });
const { SessionStore } = await import(${JSON.stringify(new URL("../../src/session/session-store.ts", import.meta.url).href)});
const sessions = await SessionStore.list({ rootDir: ${JSON.stringify(rootDir)}, agentId: "main" });
console.log(JSON.stringify({ opens, workspaces: sessions.map(s => s.workspace).sort() }));
`);
  const result = await new Promise<{ opens: number; workspaces: string[] }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", script], { cwd: engineRoot });
    let out = "", err = "";
    child.stdout.on("data", (d) => out += d); child.stderr.on("data", (d) => err += d);
    child.on("exit", (code) => code === 0 ? resolve(JSON.parse(out.trim().split("\n").at(-1)!)) : reject(new Error(err || out)));
  });
  assert.equal(result.opens, 2, "old entries are rescanned");
  assert.deepEqual(result.workspaces, ["/projects/a", "/projects/b"]);
}));

test("renaming a session before its first write keeps the title beside the folders; it lists only once written", () => fixture(async (root) => {
  const { QueryEngine } = await import("../../src/core/query-engine.js");
  const { ToolRegistry } = await import("../../src/tools/registry.js");
  const rootDir = path.join(root, "sessions");
  const open = (sessionId: string) => new QueryEngine({ tools: new ToolRegistry(), cwd: root, modelGateway: { async *stream() { throw new Error("no model"); } }, session: { rootDir, sessionId, resume: false } });
  const fresh = open("fresh"); await fresh.initialize();
  assert.equal(fs.existsSync(path.join(rootDir, "fresh")), false, "opening writes nothing");
  assert.equal(await fresh.renameSession("fresh", "My title"), "My title");
  assert.equal(fresh.snapshot().session?.title, "My title");
  assert.equal(fs.existsSync(path.join(rootDir, "fresh")), false, "still no session folder");
  assert.deepEqual(await fresh.listSessions(), [], "a custom title alone does not list it");
  // Another session's rename prunes stale titles, never this one.
  const other = open("other"); await other.initialize(); await other.recordDisplayMessage(createTextMessage("assistant", "note"));
  await other.renameSession("other", "Other");
  // Other engines cannot rename a session they do not hold.
  await assert.rejects(other.renameSession("fresh", "x"), /session not found/);
  // Its first message: now it lists, with the title given before.
  (fresh as unknown as { sessionStore: SessionStore }).sessionStore.recordMessage(createTextMessage("user", "hello"));
  const listed = await fresh.listSessions();
  assert.equal(listed.find(session => session.sessionId === "fresh")?.title, "My title");
}));
