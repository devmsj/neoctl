import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { SessionStore } from "../../src/session/session-store.js";
import { createTextMessage } from "../../src/types/messages.js";

async function fixture(run: (root: string) => Promise<void>) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "neo-list-index-"));
  try { await run(root); } finally { await fsp.rm(root, { recursive: true, force: true }); }
}
const engineRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Lists `rootDir` in a fresh process (empty in-memory caches) and reports how many transcripts it opened. */
async function listInFreshProcess(rootDir: string, dir: string): Promise<{ opens: number; titles: string[] }> {
  const script = path.join(dir, "list.mts");
  const storeUrl = new URL("../../src/session/session-store.ts", import.meta.url).href;
  const summaryUrl = new URL("../../src/session/session-summary.ts", import.meta.url).href;
  await fsp.writeFile(script, `import fsp from "node:fs/promises";
const open = fsp.open; let opens = 0;
fsp.open = (async (file, ...rest) => { if (String(file).endsWith("transcript.jsonl")) opens++; return open.call(fsp, file, ...rest); });
const { SessionStore } = await import(${JSON.stringify(storeUrl)});
const { flushTranscriptSummaryIndex } = await import(${JSON.stringify(summaryUrl)});
const sessions = await SessionStore.list({ rootDir: ${JSON.stringify(rootDir)}, agentId: "main" });
await flushTranscriptSummaryIndex(); // a short-lived process would exit before the debounced save
console.log(JSON.stringify({ opens, titles: sessions.map(s => s.title) }));
`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", script], { cwd: engineRoot });
    let out = "", err = "";
    child.stdout.on("data", (d) => out += d); child.stderr.on("data", (d) => err += d);
    child.on("exit", (code) => code === 0 ? resolve(JSON.parse(out.trim().split("\n").at(-1)!)) : reject(new Error(err || out)));
  });
}

test("after a restart, unchanged transcripts are listed from the persisted summary without being opened", () => fixture(async (root) => {
  const rootDir = path.join(root, "sessions");
  for (const id of ["a", "b", "c"]) {
    const store = await SessionStore.open({ rootDir, sessionId: id, agentId: "main" });
    store.recordTitle(`title ${id}`); store.recordMessage(createTextMessage("user", `hello ${id}`));
  }
  // The first fresh process scans every transcript and persists stamp + summary in the list index.
  const first = await listInFreshProcess(rootDir, root);
  assert.equal(first.opens, 3, "a first list after the upgrade scans every transcript");
  const saved = await fsp.readFile(path.join(rootDir, ".neo-list-summary.json"), "utf8");
  assert.equal((saved.match(/"stamp"/g) ?? []).length, 3);
  const second = await listInFreshProcess(rootDir, root);
  assert.equal(second.opens, 0, "unchanged transcripts need only an lstat");
  assert.deepEqual(second.titles.sort(), ["title a", "title b", "title c"]);
  // A changed transcript is rescanned; the others still are not.
  const store = await SessionStore.open({ rootDir, sessionId: "b", agentId: "main", resume: true });
  store.recordTitle("renamed b");
  const third = await listInFreshProcess(rootDir, root);
  assert.equal(third.opens, 1);
  assert.ok(third.titles.includes("renamed b"));
}));

test("concurrent lists share one scan; a write after a scan started is never missed", () => fixture(async (rootDir) => {
  const store = await SessionStore.open({ rootDir, sessionId: "s", agentId: "main" });
  store.recordTitle("first");
  const [a, b] = await Promise.all([SessionStore.list({ rootDir, agentId: "main" }), SessionStore.list({ rootDir, agentId: "main" })]);
  assert.deepEqual(a, b);
  assert.notEqual(a[0], b[0], "each caller gets its own copy");
  const pending = SessionStore.list({ rootDir, agentId: "main" });
  store.recordTitle("second");
  const after = await SessionStore.list({ rootDir, agentId: "main" });
  assert.equal(after[0]?.title, "second", "a list requested after the write sees it");
  await pending;
}));
