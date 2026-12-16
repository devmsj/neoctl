import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { containerChannelLimits, executionFs } from "../../src/execution/filesystem.js";

// A stand-in `docker` (a Node script) that runs `docker exec ... <container> node -e <program>` on this host.
// It records starts and the worker pid, refuses to start while a `down` file exists (a stopped container),
// and preloads a hook that makes marked paths slow (#slow<ms>), hang (#hang) or freeze the worker (#freeze).
const FAKE_DOCKER = String.raw`
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const state = name => path.join(__dirname, name);
const args = process.argv.slice(2);
if (args[0] === 'exec') args.shift();
let i = 0;
while (i < args.length && args[i].startsWith('-')) i += args[i] === '-i' || args[i] === '-t' ? 1 : 2;
const container = args[i];
const command = args.slice(i + 1);
if (fs.existsSync(state('down'))) { process.stderr.write('Error response from daemon: container ' + container + ' is not running\n'); process.exit(1); }
if (command[0] === 'kill') { try { process.kill(Number(command[2]), 'SIGKILL'); } catch {} process.exit(0); }
fs.appendFileSync(state('starts'), container + '\n');
const child = spawn(process.execPath, ['--require', state('hook.js'), ...command.slice(1)], { stdio: 'inherit' });
fs.writeFileSync(state('pid'), String(child.pid));
child.on('exit', code => process.exit(code ?? 137));
`;
const HOOK = String.raw`
const fs = require('node:fs/promises');
const { existsSync, unlinkSync } = require('node:fs');
const path = require('node:path');
for (const op of ['readFile', 'appendFile']) {
  const original = fs[op];
  fs[op] = async (...args) => {
    const file = String(args[0]);
    const slow = /#slow(\d+)/.exec(file);
    if (slow) await new Promise(resolve => setTimeout(resolve, Number(slow[1])));
    if (file.includes('#hang')) await new Promise(() => {});
    if (file.includes('#freeze') && existsSync(path.join(__dirname, 'freeze'))) {
      unlinkSync(path.join(__dirname, 'freeze'));
      const end = Date.now() + 5000; while (Date.now() < end);
    }
    return original.apply(fs, args);
  };
}
`;

const defaults = { ...containerChannelLimits };
const saved = { PATH: process.env.PATH, backend: process.env.NEO_EXECUTION_BACKEND, container: process.env.NEO_EXECUTION_CONTAINER, cwd: process.cwd() };
let dockerDir = "";
let work = "";
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const starts = async () => (await fs.readFile(path.join(dockerDir, "starts"), "utf8").catch(() => "")).split("\n").filter(Boolean).length;
const killWorker = async () => process.kill(Number(await fs.readFile(path.join(dockerDir, "pid"), "utf8")), "SIGKILL");
const file = (name: string) => path.join(work, name);

before(async () => {
  dockerDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "neo-fake-docker-")));
  work = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "neo-channel-")));
  await fs.writeFile(path.join(dockerDir, "exec.js"), FAKE_DOCKER);
  await fs.writeFile(path.join(dockerDir, "hook.js"), HOOK);
  if (process.platform === "win32") {
    // spawn("docker") cannot run a .cmd shim, so `docker.exe` is Node itself: run from this directory,
    // `docker exec ...` makes it load ./exec.js with the remaining arguments.
    await fs.link(process.execPath, path.join(dockerDir, "docker.exe")).catch(() => fs.copyFile(process.execPath, path.join(dockerDir, "docker.exe")));
    process.chdir(dockerDir);
  } else {
    await fs.writeFile(path.join(dockerDir, "docker"), `#!/bin/sh\nexec "${process.execPath}" "${path.join(dockerDir, "exec.js")}" "$@"\n`, { mode: 0o755 });
  }
  process.env.PATH = `${dockerDir}${path.delimiter}${process.env.PATH}`;
  process.env.NEO_EXECUTION_BACKEND = "docker";
  process.env.NEO_EXECUTION_CONTAINER = "neo-test";
});

after(async () => {
  await killWorker().catch(() => {});
  process.chdir(saved.cwd);
  process.env.PATH = saved.PATH;
  if (saved.backend === undefined) delete process.env.NEO_EXECUTION_BACKEND; else process.env.NEO_EXECUTION_BACKEND = saved.backend;
  if (saved.container === undefined) delete process.env.NEO_EXECUTION_CONTAINER; else process.env.NEO_EXECUTION_CONTAINER = saved.container;
  Object.assign(containerChannelLimits, defaults);
  await sleep(200);
  await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  await fs.rm(dockerDir, { recursive: true, force: true }).catch(() => {});
});

test("container file operations share one worker process and keep error codes", async () => {
  await executionFs.mkdir(file("a/b"), { recursive: true });
  await executionFs.writeFile(file("a/b/AGENTS.md"), Buffer.from("rules\n"));
  const results = await Promise.all(Array.from({ length: 20 }, () => executionFs.readFile(file("a/b/AGENTS.md"), "utf8")));
  assert.deepEqual(new Set(results), new Set(["rules\n"]));
  assert.deepEqual(await executionFs.readFile(file("a/b/AGENTS.md")), Buffer.from("rules\n"));
  assert.equal((await executionFs.stat(file("a"))).isDirectory(), true);
  const entries = await executionFs.readdir(file("a"), { withFileTypes: true });
  assert.equal(entries[0]!.isDirectory(), true);
  await assert.rejects(executionFs.stat(file("missing")), (error: { code?: string }) => error.code === "ENOENT");
  await assert.rejects(executionFs.readFile(file("missing")), (error: { code?: string }) => error.code === "ENOENT");
  assert.equal(await starts(), 1, "one docker exec served every operation");
});

test("a killed worker: in-flight reads are retried, in-flight writes fail as uncertain, queued writes reach the replacement", async () => {
  const before = await starts();
  await fs.writeFile(file("r#slow800.txt"), "read me");
  const read = executionFs.readFile(file("r#slow800.txt"), "utf8");
  const write = executionFs.appendFile(file("w#slow800.txt"), "once");
  await sleep(300);
  await killWorker();
  await assert.rejects(write, (error: Error & { uncertain?: boolean }) => /appendFile may or may not have been applied/.test(error.message) && error.uncertain === true);
  assert.equal(await read, "read me");
  assert.equal(await starts(), before + 1, "the read was retried on a replacement worker");
  await sleep(1000);
  await assert.rejects(fs.stat(file("w#slow800.txt")), "the uncertain write was not retried");

  // The container is down: requests wait (unsent) while the channel retries with backoff.
  await fs.writeFile(path.join(dockerDir, "down"), "");
  await killWorker();
  await sleep(100);
  const queued = executionFs.appendFile(file("queued.txt"), "queued");
  const queuedRead = executionFs.readFile(file("r#slow800.txt"), "utf8");
  await sleep(700);
  await fs.rm(path.join(dockerDir, "down"));
  await queued;
  assert.equal(await queuedRead, "read me");
  assert.equal(await fs.readFile(file("queued.txt"), "utf8"), "queued", "the unsent write was sent exactly once");
});

test("a slow request times out alone; the worker keeps serving and is retired only once it is clogged", async () => {
  await executionFs.stat(work);
  const before = await starts();
  containerChannelLimits.requestTimeoutMs = 400;
  try {
    await fs.writeFile(file("h#hang.txt"), "never");
    const hung = executionFs.readFile(file("h#hang.txt"));
    const others = await Promise.all(Array.from({ length: 10 }, () => executionFs.readFile(file("a/b/AGENTS.md"), "utf8")));
    assert.deepEqual(new Set(others), new Set(["rules\n"]));
    await assert.rejects(hung, (error: Error & { code?: string }) => error.code === "ETIMEDOUT" && /did not finish within 0.4 s/.test(error.message));
    assert.equal(await executionFs.readFile(file("a/b/AGENTS.md"), "utf8"), "rules\n");
    assert.equal(await starts(), before, "the worker was not replaced for one slow request");

    const write = executionFs.appendFile(file("x#hang.txt"), "late");
    await assert.rejects(write, /appendFile may or may not have been applied: it did not finish within 0.4 s and may still complete/);
    // Two abandoned requests clog the worker's I/O: new requests go to a fresh one.
    assert.equal(await executionFs.readFile(file("a/b/AGENTS.md"), "utf8"), "rules\n");
    assert.equal(await starts(), before + 1);
  } finally { containerChannelLimits.requestTimeoutMs = defaults.requestTimeoutMs; }
});

test("an oversized reply fails only that request with EFBIG; oversized requests are not sent", async () => {
  containerChannelLimits.maxMessageBytes = 64 * 1024;
  process.env.NEO_EXECUTION_CONTAINER = "neo-test-limit"; // a new worker picks up the limit
  try {
    await fs.writeFile(file("big.bin"), Buffer.alloc(60 * 1024, 1));
    await fs.writeFile(file("wide.txt"), "é".repeat(40 * 1024)); // 40k characters, 80 KiB
    const before = await starts();
    const big = executionFs.readFile(file("big.bin"));
    const wide = executionFs.readFile(file("wide.txt"), "utf8");
    const small = Promise.all(Array.from({ length: 5 }, () => executionFs.readFile(file("a/b/AGENTS.md"), "utf8")));
    await assert.rejects(big, (error: Error & { code?: string }) => error.code === "EFBIG");
    await assert.rejects(wide, (error: Error & { code?: string }) => error.code === "EFBIG");
    assert.deepEqual(new Set(await small), new Set(["rules\n"]));
    // A small file whose JSON encoding outgrows the limit (control characters are escaped to six bytes).
    await fs.writeFile(file("escaped.txt"), "\u0001".repeat(20 * 1024));
    await assert.rejects(executionFs.readFile(file("escaped.txt"), "utf8"), (error: Error & { code?: string }) => error.code === "EFBIG");
    await fs.writeFile(file("fits.bin"), Buffer.alloc(40 * 1024, 2));
    assert.equal((await executionFs.readFile(file("fits.bin"))).length, 40 * 1024);
    // Requests are measured in bytes: 30k three-byte characters are ~90 KiB.
    await assert.rejects(executionFs.writeFile(file("w.txt"), "中".repeat(30 * 1024)), (error: Error & { code?: string }) => error.code === "EFBIG");
    await assert.rejects(fs.stat(file("w.txt")));
    assert.equal(await starts(), before + 1, "only the switch to the new container started a worker");
  } finally {
    containerChannelLimits.maxMessageBytes = defaults.maxMessageBytes;
    process.env.NEO_EXECUTION_CONTAINER = "neo-test";
  }
});

test("a retired worker finishes its in-flight operations after its stdin ends", async () => {
  await executionFs.stat(work);
  const pid = Number(await fs.readFile(path.join(dockerDir, "pid"), "utf8"));
  const write = executionFs.appendFile(file("late#slow800.txt"), "finished");
  await sleep(200);
  process.env.NEO_EXECUTION_CONTAINER = "neo-test-next";
  try {
    await executionFs.stat(work); // retires the first worker: its stdin ends while the append is running
    await write;
    assert.equal(await fs.readFile(file("late#slow800.txt"), "utf8"), "finished");
    await sleep(500);
    assert.throws(() => process.kill(pid, 0), "the retired worker exited on its own");
  } finally { process.env.NEO_EXECUTION_CONTAINER = "neo-test"; }
});

test("an unresponsive worker is replaced after an unanswered ping and its reads are retried", async () => {
  await executionFs.stat(work);
  const before = await starts();
  Object.assign(containerChannelLimits, { heartbeatMs: 200, pingTimeoutMs: 400 });
  try {
    await fs.writeFile(file("z#freeze.txt"), "thawed");
    await fs.writeFile(path.join(dockerDir, "freeze"), "");
    const started = Date.now();
    assert.equal(await executionFs.readFile(file("z#freeze.txt"), "utf8"), "thawed");
    assert.ok(Date.now() - started < 4000, "replaced before the 5 s freeze ended");
    assert.equal(await starts(), before + 1);
  } finally { Object.assign(containerChannelLimits, { heartbeatMs: defaults.heartbeatMs, pingTimeoutMs: defaults.pingTimeoutMs }); }
});
