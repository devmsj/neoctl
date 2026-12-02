import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SessionStore, SessionTranscriptView } from "../../src/session/session-store.js";
import type { TimingRecord } from "../../src/core/query-timing.js";
import { createTextMessage, type Message } from "../../src/types/messages.js";

async function fixture(run: (root: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "neo-async-reads-"));
  try { await run(root); } finally { await fs.rm(root, { recursive: true, force: true }); }
}

// Valid records: a query record's id is its runId; a tool record names its tool use.
const timing = (id: string, runId: string, kind: TimingRecord["kind"], status: TimingRecord["status"] = "finished"): TimingRecord => ({
  version: 1, id: kind === "query" ? runId : id, runId, kind, status, startedAt: "2026-01-01T00:00:00.000Z",
  ...(kind === "tool" ? { toolUseId: `use-${id}` } : {}),
  ...(status === "finished" ? { finishedAt: "2026-01-01T00:00:01.000Z", durationMs: 1000 } : {}),
} as TimingRecord);

async function fill(store: SessionStore, messages: number): Promise<void> {
  for (let i = 0; i < messages; i++) {
    store.recordMessage(createTextMessage(i % 2 ? "assistant" : "user", `message ${i} ${"x".repeat(i % 7 * 900)}`));
    if (i % 5 === 0) store.recordTiming(timing(`t${i}`, `run${Math.floor(i / 10)}`, i % 10 === 0 ? "query" : "tool"));
  }
}

test("async pages equal sync pages at every cursor", () => fixture(async (rootDir) => {
  const store = await SessionStore.open({ rootDir, sessionId: "s", agentId: "main", lazyDisplay: true });
  await fill(store, 260);
  let sync = store.getDisplayPage(undefined, 40), asyncPage = await store.getDisplayPageAsync(undefined, 40);
  for (;;) {
    assert.deepEqual(asyncPage, sync);
    if (!sync.hasMore) break;
    sync = store.getDisplayPage(sync.before, 40);
    asyncPage = await store.getDisplayPageAsync(asyncPage.before, 40);
  }
  const view = new SessionTranscriptView(store.sessionDir, "main");
  assert.deepEqual(await view.getDisplayPageAsync(undefined, 30), view.getDisplayPage(undefined, 30));
}));

test("reverse lookup finds the newest match and stops there", () => fixture(async (rootDir) => {
  const store = await SessionStore.open({ rootDir, sessionId: "s", agentId: "main", lazyDisplay: true });
  await fill(store, 50);
  const last = createTextMessage("user", "needle");
  store.recordMessage(last);
  store.recordMessage(createTextMessage("assistant", "after"));
  assert.equal((await store.findDisplayMessageAsync((m: Message) => m.role === "user"))?.id, last.id);
  assert.equal(await store.findDisplayMessageAsync((m: Message) => m.id === "missing"), undefined);
  const view = new SessionTranscriptView(store.sessionDir, "main");
  assert.equal((await view.findDisplayMessageAsync((m: Message) => m.role === "user"))?.id, last.id);
}));

test("the first page read on open is served once, and never after an append", () => fixture(async (rootDir) => {
  const writer = await SessionStore.open({ rootDir, sessionId: "s", agentId: "main", lazyDisplay: true });
  await fill(writer, 30);
  const reopened = await SessionStore.open({ rootDir, sessionId: "s", agentId: "main", lazyDisplay: true, resume: true });
  const expected = new SessionTranscriptView(writer.sessionDir, "main").getDisplayPage();
  assert.deepEqual(reopened.getDisplayPage(), expected);
  assert.deepEqual(reopened.getDisplayPage(), expected, "later reads still return the same page");
  const another = await SessionStore.open({ rootDir, sessionId: "s", agentId: "main", lazyDisplay: true, resume: true });
  another.recordMessage(createTextMessage("user", "appended after open"));
  assert.ok(another.getDisplayPage().entries.some((entry) => entry.type === "message" && JSON.stringify(entry.message).includes("appended after open")));
}));

test("latest-run timings kept in memory equal a fresh scan, across runs, updates and resets", () => fixture(async (rootDir) => {
  const store = await SessionStore.open({ rootDir, sessionId: "s", agentId: "main", lazyDisplay: true });
  const fresh = async () => (await SessionStore.open({ rootDir, sessionId: "s", agentId: "main", lazyDisplay: true, resume: true })).getLatestRunTimings();
  store.recordTiming(timing("r1", "r1", "query", "running"));
  store.recordTiming(timing("a1", "r1", "tool"));
  store.recordMessage(createTextMessage("user", "between"));
  assert.deepEqual(store.getLatestRunTimings(), await fresh());
  store.recordTiming(timing("r1", "r1", "query")); // the same record updated: moves to its latest position
  assert.deepEqual(store.getLatestRunTimings().map((r) => r.id), ["a1", "r1"]);
  assert.deepEqual(store.getLatestRunTimings(), await fresh());
  store.recordTiming(timing("b2", "r2", "tool")); // written before its run's query record
  store.recordTiming(timing("r2", "r2", "query", "running"));
  assert.deepEqual(store.getLatestRunTimings().map((r) => r.id), ["b2", "r2"]);
  assert.deepEqual(store.getLatestRunTimings(), await fresh());
  assert.equal(store.getLatestRunTimings().find((r) => r.id === "r2")?.status, "interrupted", "restored like the file scan");
  store.reset();
  assert.deepEqual(store.getLatestRunTimings(), []);
  store.recordTiming(timing("r3", "r3", "query"));
  assert.deepEqual(store.getLatestRunTimings(), await fresh());
}));

test("another writer's appended timings are picked up (fallback rescan)", () => fixture(async (rootDir) => {
  const first = await SessionStore.open({ rootDir, sessionId: "s", agentId: "main", lazyDisplay: true });
  first.recordTiming(timing("r1", "r1", "query"));
  assert.deepEqual(first.getLatestRunTimings().map((r) => r.id), ["r1"]);
  const second = await SessionStore.open({ rootDir, sessionId: "s", agentId: "main", lazyDisplay: true, resume: true });
  second.recordTiming(timing("r2", "r2", "query"));
  assert.deepEqual(first.getLatestRunTimings().map((r) => r.id), ["r2"]);
}));

test("appends are visible at once; fsync completes in the background; delete waits out a pending sync", () => fixture(async (rootDir) => {
  const store = await SessionStore.open({ rootDir, sessionId: "s", agentId: "main", lazyDisplay: true });
  for (let i = 0; i < 20; i++) store.recordMessage(createTextMessage("user", `m${i}`));
  const text = await fs.readFile(store.transcriptPath, "utf8");
  assert.equal(text.trim().split("\n").length, 20, "every append is in the file when recordMessage returns");
  await store.flushDurable();
  store.recordMessage(createTextMessage("user", "last"));
  assert.equal(await SessionStore.delete({ rootDir, sessionId: "s" }), true);
  await store.flushDurable();
  assert.throws(() => store.recordMessage(createTextMessage("user", "late")), /Session was deleted/);
}));

test("messages since the last compaction are read back only to that point", () => fixture(async (rootDir) => {
  const store = await SessionStore.open({ rootDir, sessionId: "s", agentId: "main", lazyDisplay: true });
  store.recordMessage(createTextMessage("user", "before"));
  store.recordCompactBoundary();
  const kept = [createTextMessage("user", "after 1"), createTextMessage("assistant", "after 2")];
  for (const message of kept) store.recordMessage(message);
  const view = new SessionTranscriptView(store.sessionDir, "main");
  assert.deepEqual((await view.messagesSinceLastCompactAsync()).map((m) => m.id), kept.map((m) => m.id));
  assert.equal(await view.getLastCompactOffsetAsync(), view.getLastCompactOffset());
}));

test("a resume-cache write sweeps temps abandoned by killed processes, never fresh or own ones", () => fixture(async (rootDir) => {
  const { writeResumeCacheText } = await import("../../src/session/transcript-reader.js");
  const dir = path.join(rootDir, "s"); await fs.mkdir(dir, { recursive: true });
  const transcript = path.join(dir, "transcript.jsonl"); await fs.writeFile(transcript, "{}\n");
  const prefix = "resume-cache-0123456789abcdef.json";
  const old = path.join(dir, `${prefix}.999999.abc123.tmp`), fresh = path.join(dir, `${prefix}.999998.def456.tmp`);
  const own = path.join(dir, `${prefix}.${process.pid}.ghi789.tmp`), unrelated = path.join(dir, "notes.999999.tmp");
  for (const file of [old, fresh, own, unrelated]) await fs.writeFile(file, "partial");
  const past = new Date(Date.now() - 10 * 60_000);
  for (const file of [old, own, unrelated]) await fs.utimes(file, past, past);
  await writeResumeCacheText(transcript, "main", "{}");
  const left = new Set(await fs.readdir(dir));
  assert.equal(left.has(path.basename(old)), false);
  for (const file of [fresh, own, unrelated]) assert.equal(left.has(path.basename(file)), true, file);
}));
