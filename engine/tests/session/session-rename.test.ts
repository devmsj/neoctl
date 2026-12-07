import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SessionStore } from "../../src/session/session-store.js";
import { SESSION_CUSTOM_TITLE_MAX_LENGTH, normalizeSessionCustomTitle } from "../../src/session/session-custom-titles.js";
import { createTextMessage } from "../../src/types/messages.js";

async function fixture(run: (rootDir: string) => Promise<void>) {
  const rootDir = await fsp.mkdtemp(path.join(os.tmpdir(), "neo-session-rename-"));
  try { await run(rootDir); } finally { await fsp.rm(rootDir, { recursive: true, force: true }); }
}

async function titled(rootDir: string, sessionId: string, title?: string): Promise<SessionStore> {
  const store = await SessionStore.open({ rootDir, sessionId, agentId: "main" });
  store.recordMessage(createTextMessage("user", `hello ${sessionId}`));
  if (title) store.recordTitle(title, "initial");
  return store;
}

const listed = async (rootDir: string, sessionId: string) => (await SessionStore.list({ rootDir, agentId: "main" })).find(item => item.sessionId === sessionId);

test("a custom title is listed and shown instead of the automatic one, without touching the transcript", () => fixture(async (rootDir) => {
  const store = await titled(rootDir, "s1", "Automatic name");
  await store.flushDurable();
  const before = await fsp.stat(store.transcriptPath);
  const bytes = await fsp.readFile(store.transcriptPath, "utf8");
  assert.equal(await SessionStore.rename({ rootDir, sessionId: "s1", title: "  My\nown   name " }), "My own name");
  const after = await fsp.stat(store.transcriptPath);
  assert.equal(after.mtimeMs, before.mtimeMs, "renaming never changes the update time (the list order)");
  assert.equal(await fsp.readFile(store.transcriptPath, "utf8"), bytes, "the transcript (and so the model context) is untouched");
  const row = await listed(rootDir, "s1");
  assert.equal(row?.title, "My own name");
  assert.equal(row?.customTitle, "My own name");
  assert.equal(row?.autoTitle, "Automatic name");
  assert.equal(row?.updatedAt, before.mtime.toISOString());
  // A store opened afterwards shows it; automatic naming keeps working on its own title.
  const reopened = await SessionStore.open({ rootDir, sessionId: "s1", agentId: "main", resume: true });
  assert.equal(reopened.snapshot().title, "My own name");
  assert.equal(reopened.snapshot().customTitle, "My own name");
  assert.equal(reopened.getTitleState().title, "Automatic name", "refinement still starts from the automatic title");
}));

test("automatic naming never replaces a custom title; clearing it restores the latest automatic title", () => fixture(async (rootDir) => {
  const store = await titled(rootDir, "s2");
  await SessionStore.rename({ rootDir, sessionId: "s2", title: "Pinned" });
  store.applyCustomTitle("Pinned");
  store.recordTitle("Generated later", "initial");
  store.recordTitle("Generated refinement", "refinement");
  assert.equal(store.snapshot().title, "Pinned");
  assert.equal(store.snapshot().autoTitle, "Generated refinement");
  let row = await listed(rootDir, "s2");
  assert.equal(row?.title, "Pinned");
  assert.equal(row?.autoTitle, "Generated refinement");
  for (const blank of ["", "   ", null, undefined]) {
    await SessionStore.rename({ rootDir, sessionId: "s2", title: "Pinned" });
    assert.equal(await SessionStore.rename({ rootDir, sessionId: "s2", title: blank }), undefined);
    row = await listed(rootDir, "s2");
    assert.equal(row?.title, "Generated refinement");
    assert.equal(row?.customTitle, undefined);
    assert.equal(row?.autoTitle, undefined);
  }
  assert.equal(store.applyCustomTitle(undefined), true);
  assert.equal(store.snapshot().title, "Generated refinement");
  assert.equal(store.snapshot().customTitle, undefined);
  assert.equal(store.applyCustomTitle(undefined), false, "an unchanged title reports no change");
}));

test("a session without any automatic title can be named and unnamed", () => fixture(async (rootDir) => {
  await titled(rootDir, "s3");
  await SessionStore.rename({ rootDir, sessionId: "s3", title: "设计评审 neo" });
  assert.equal((await listed(rootDir, "s3"))?.title, "设计评审 neo", "user titles are kept exactly (no model-title cleaning)");
  await SessionStore.rename({ rootDir, sessionId: "s3", title: "" });
  const row = await listed(rootDir, "s3");
  assert.equal(row?.title, undefined);
  assert.equal(row?.customTitle, undefined);
}));

test("titles are validated: length, type, session id and existence", () => fixture(async (rootDir) => {
  await titled(rootDir, "s4", "Auto");
  const longest = "名".repeat(SESSION_CUSTOM_TITLE_MAX_LENGTH);
  assert.equal(await SessionStore.rename({ rootDir, sessionId: "s4", title: longest }), longest);
  await assert.rejects(SessionStore.rename({ rootDir, sessionId: "s4", title: `${longest}x` }), (error: { code?: string }) => error.code === "TITLE_TOO_LONG");
  await assert.rejects(SessionStore.rename({ rootDir, sessionId: "s4", title: 42 as unknown as string }), (error: { code?: string }) => error.code === "INVALID_TITLE");
  await assert.rejects(SessionStore.rename({ rootDir, sessionId: "missing", title: "x" }), (error: { code?: string }) => error.code === "SESSION_NOT_FOUND");
  await assert.rejects(SessionStore.rename({ rootDir, sessionId: "../s4", title: "x" }), /invalid session id/);
  await assert.rejects(SessionStore.rename({ rootDir, sessionId: "latest", title: "x" }), /concrete session id/);
  assert.equal((await listed(rootDir, "s4"))?.title, longest, "a rejected rename leaves the previous title");
  assert.equal(normalizeSessionCustomTitle("a\u0000b\tc\u2028d"), "a b c d");
}));

test("concurrent renames of different sessions all persist; deleted sessions are pruned from the file", () => fixture(async (rootDir) => {
  for (const id of ["a", "b", "c", "d"]) await titled(rootDir, id, `auto ${id}`);
  await Promise.all(["a", "b", "c", "d"].map(id => SessionStore.rename({ rootDir, sessionId: id, title: `custom ${id}` })));
  const rows = await SessionStore.list({ rootDir, agentId: "main" });
  assert.deepEqual(rows.map(row => row.title).sort(), ["custom a", "custom b", "custom c", "custom d"]);
  await SessionStore.delete({ rootDir, sessionId: "d" });
  await SessionStore.rename({ rootDir, sessionId: "a", title: "custom a2" });
  const saved = JSON.parse(await fsp.readFile(path.join(rootDir, ".neo-session-titles.json"), "utf8"));
  assert.deepEqual(saved, { version: 1, titles: { a: "custom a2", b: "custom b", c: "custom c" } });
}));

test("a rename never wipes other titles: a corrupt file is kept and only missing folders are pruned", (t) => fixture(async (rootDir) => {
  for (const id of ["a", "b"]) await titled(rootDir, id, `auto ${id}`);
  const file = path.join(rootDir, ".neo-session-titles.json");
  await fsp.writeFile(file, "{ \"version\": 1, \"titles\": { \"b\": \"kept", "utf8");
  await assert.rejects(SessionStore.rename({ rootDir, sessionId: "a", title: "new a" }), /corrupt/);
  assert.equal(await fsp.readFile(file, "utf8"), "{ \"version\": 1, \"titles\": { \"b\": \"kept", "a corrupt titles file is not overwritten");
  assert.equal((await listed(rootDir, "b"))?.title, "auto b", "listing still works with automatic titles");
  await fsp.writeFile(file, JSON.stringify({ version: 1, titles: { b: "custom b" } }), "utf8");
  const stat = fsp.stat;
  t.mock.method(fsp, "stat", async (target: string, ...rest: unknown[]) => {
    if (path.basename(String(target)) === "b") throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    return (stat as (...args: unknown[]) => Promise<unknown>)(target, ...rest);
  });
  await SessionStore.rename({ rootDir, sessionId: "a", title: "custom a" });
  t.mock.restoreAll();
  assert.deepEqual(JSON.parse(await fsp.readFile(file, "utf8")).titles, { a: "custom a", b: "custom b" }, "a stat failure is not a deletion");
}));

test("a list requested after a rename sees it even while an older scan is in flight", () => fixture(async (rootDir) => {
  await titled(rootDir, "s5", "Auto");
  const pending = SessionStore.list({ rootDir, agentId: "main" });
  await SessionStore.rename({ rootDir, sessionId: "s5", title: "Renamed" });
  assert.equal((await listed(rootDir, "s5"))?.title, "Renamed");
  await pending;
}));
