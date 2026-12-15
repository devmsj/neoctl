import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SessionStore } from "../../src/session/session-store.js";
import { forgetTranscriptSummary, readTranscriptSummary } from "../../src/session/session-summary.js";
import { createTextMessage } from "../../src/types/messages.js";

async function fixture(run: (root: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "neo-list-sync-"));
  try { await run(root); } finally { await fs.rm(root, { recursive: true, force: true }); }
}
const fresh = async (file: string) => { forgetTranscriptSummary(file); return readTranscriptSummary(file, await fs.lstat(file), "main"); };

test("a late writer (e.g. title work of a switched-away engine) never resurrects a deleted session", () => fixture(async rootDir => {
  const stale = await SessionStore.open({ rootDir, agentId: "main", sessionId: "gone" });
  stale.recordMessage(createTextMessage("user", "hello"));
  assert.equal(await SessionStore.delete({ rootDir, sessionId: "gone" }), true);
  assert.throws(() => stale.recordTitle("late title"), /Session was deleted/);
  await assert.rejects(fs.stat(path.join(rootDir, "gone")), { code: "ENOENT" });
  assert.deepEqual((await SessionStore.list({ rootDir, agentId: "main" })).map(s => s.sessionId), []);
  // A brand-new session still creates its transcript on first write.
  const created = await SessionStore.open({ rootDir, agentId: "main", sessionId: "new" });
  created.recordTitle("ok");
  assert.equal((await SessionStore.list({ rootDir, agentId: "main" }))[0]?.title, "ok");
}));

test("opening a new session or butler writes nothing until its first record", () => fixture(async rootDir => {
  const normal = await SessionStore.open({ rootDir, agentId: "main", sessionId: "n" });
  const butler = await SessionStore.open({ rootDir, agentId: "main", sessionId: "b", mode: "butler" });
  const resumedUnknown = await SessionStore.open({ rootDir, agentId: "main", sessionId: "u", resume: true });
  for (const store of [normal, butler, resumedUnknown]) await assert.rejects(fs.stat(store.sessionDir), { code: "ENOENT" });
  assert.ok(normal.snapshot().createdAt);
  butler.recordMessage(createTextMessage("user", "hi"));
  const lines = (await fs.readFile(butler.transcriptPath, "utf8")).trim().split("\n").map(line => JSON.parse(line).type);
  assert.deepEqual(lines, ["session-created", "message"], "a butler's mode is still its first record");
  assert.equal((await SessionStore.list({ rootDir, agentId: "main", mode: "butler" }))[0]?.mode, "butler");
  // A butler id written by someone else in the meantime is never adopted.
  const twin = await SessionStore.open({ rootDir, agentId: "main", sessionId: "t", mode: "butler" });
  const first = await SessionStore.open({ rootDir, agentId: "main", sessionId: "t", mode: "butler" });
  first.recordTitle("first");
  assert.throws(() => twin.recordTitle("second"), /already exists/);
}));

test("a session nothing was sent in holds no place in agent lists, butlers included", () => fixture(async rootDir => {
  const empty = await SessionStore.open({ rootDir, agentId: "main", sessionId: "empty" });
  empty.recordSessionModel({ model: "m" }); empty.recordProviderEpoch({ id: "e", key: "k" });
  const butler = await SessionStore.open({ rootDir, agentId: "main", sessionId: "butler", mode: "butler" });
  assert.deepEqual(await SessionStore.list({ rootDir, agentId: "main" }), []);
  assert.deepEqual(await SessionStore.list({ rootDir, agentId: "main", mode: "butler" }), []);
  empty.recordMessage(createTextMessage("user", "hi")); butler.recordMessage(createTextMessage("user", "hi"));
  assert.deepEqual((await SessionStore.list({ rootDir, agentId: "main" })).map(s => s.sessionId), ["empty"]);
  assert.deepEqual((await SessionStore.list({ rootDir, agentId: "main", mode: "butler" })).map(s => s.sessionId), ["butler"]);
}));

test("incremental list summaries equal a full rescan across appends, partial tails, resets and replacement", () => fixture(async rootDir => {
  const store = await SessionStore.open({ rootDir, agentId: "main", sessionId: "s" });
  const other = await SessionStore.open({ rootDir, agentId: "other", sessionId: "s", resume: true });
  const file = store.transcriptPath;
  const incremental = async () => readTranscriptSummary(file, await fs.lstat(file), "main");
  store.recordTitle("first"); store.recordMessage(createTextMessage("user", "a"));
  assert.deepEqual(await incremental(), await fresh(file));
  other.recordMessage(createTextMessage("user", "other agent"));
  store.recordContentReplacements([{ kind: "tool-result", toolUseId: "t", replacement: "r" }]);
  assert.deepEqual(await incremental(), await fresh(file));
  // An unterminated complete record is counted, a partial one is ignored, and neither is consumed.
  await fs.appendFile(file, JSON.stringify({ type: "title", sessionId: "s", agentId: "main", title: "tail", createdAt: new Date().toISOString() }));
  assert.equal((await incremental()).title, "tail");
  assert.deepEqual(await incremental(), await fresh(file));
  await fs.appendFile(file, "\n{\"type\":\"message\",");
  assert.deepEqual(await incremental(), await fresh(file));
  await fs.appendFile(file, "\"sessionId\":\"s\",\"agentId\":\"main\",\"message\":{\"id\":\"m\",\"role\":\"user\",\"blocks\":[]}}\n");
  assert.deepEqual(await incremental(), await fresh(file));
  store.reset(); store.recordTitle("after reset");
  assert.deepEqual(await incremental(), await fresh(file));
  // A replaced transcript (new identity) is rescanned, never continued from the old prefix.
  // Appends fsync in the background through their own handle; Windows refuses to replace an open file.
  await store.flushDurable(); await other.flushDurable();
  const text = await fs.readFile(file, "utf8");
  await fs.writeFile(`${file}.new`, text.replace("after reset", "replaced!!!")); await fs.rename(`${file}.new`, file);
  assert.equal((await incremental()).title, "replaced!!!");
  await assert.rejects(readTranscriptSummary(path.join(rootDir, "missing", "transcript.jsonl"), await fs.lstat(file), "main"), { code: "ENOENT" });
}));
