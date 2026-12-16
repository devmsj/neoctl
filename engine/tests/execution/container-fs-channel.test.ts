import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { executionFs } from "../../src/execution/filesystem.js";
import { readProjectMemoryDocuments, readProjectMemoryDocumentsAsync } from "../../src/context/context-manager.js";

// A stand-in `docker` that runs the requested command on this host and counts its starts.
async function fakeDocker() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "neo-fake-docker-"));
  const counter = path.join(dir, "starts");
  // docker exec -i --user 0 --workdir <dir> <container> <command...>
  await fs.writeFile(path.join(dir, "docker"), `#!/bin/sh\necho x >> "${counter}"\nshift 7\nexec "$@"\n`, { mode: 0o755 });
  return { dir, starts: async () => (await fs.readFile(counter, "utf8").catch(() => "")).split("\n").filter(Boolean).length };
}

test("container file operations share one worker process and keep error codes", { skip: process.platform === "win32" }, async () => {
  const docker = await fakeDocker();
  const work = await fs.mkdtemp(path.join(os.tmpdir(), "neo-channel-"));
  const saved = { PATH: process.env.PATH, backend: process.env.NEO_EXECUTION_BACKEND, container: process.env.NEO_EXECUTION_CONTAINER };
  process.env.PATH = `${docker.dir}:${process.env.PATH}`;
  process.env.NEO_EXECUTION_BACKEND = "docker";
  process.env.NEO_EXECUTION_CONTAINER = "neo-test";
  try {
    await executionFs.mkdir(path.join(work, "a/b"), { recursive: true });
    await executionFs.writeFile(path.join(work, "a/b/AGENTS.md"), Buffer.from("rules\n"));
    const results = await Promise.all(Array.from({ length: 20 }, () => executionFs.readFile(path.join(work, "a/b/AGENTS.md"), "utf8")));
    assert.deepEqual(new Set(results), new Set(["rules\n"]));
    assert.equal((await executionFs.stat(path.join(work, "a"))).isDirectory(), true);
    const entries = await executionFs.readdir(path.join(work, "a"), { withFileTypes: true });
    assert.equal(entries[0]!.isDirectory(), true);
    await assert.rejects(executionFs.stat(path.join(work, "missing")), (error: { code?: string }) => error.code === "ENOENT");
    const documents = await readProjectMemoryDocumentsAsync(path.join(work, "a/b"));
    assert.deepEqual(documents.map(document => [document.name, document.content]), [["AGENTS.md", "rules"]]);
    assert.deepEqual(await readProjectMemoryDocumentsAsync(path.join(work, "not-created")), []);
    assert.equal(await docker.starts(), 1, "one docker exec served every operation");
  } finally {
    Object.assign(process.env, { PATH: saved.PATH });
    if (saved.backend === undefined) delete process.env.NEO_EXECUTION_BACKEND; else process.env.NEO_EXECUTION_BACKEND = saved.backend;
    if (saved.container === undefined) delete process.env.NEO_EXECUTION_CONTAINER; else process.env.NEO_EXECUTION_CONTAINER = saved.container;
    await fs.rm(work, { recursive: true, force: true });
    await fs.rm(docker.dir, { recursive: true, force: true });
  }
});

test("asynchronous project memory reads match the synchronous reader", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "neo-memory-"));
  try {
    await fs.writeFile(path.join(dir, "CLAUDE.md"), "  claude  ");
    await fs.writeFile(path.join(dir, "AGENTS.md"), "agents");
    await fs.writeFile(path.join(dir, "GEMINI.md"), "   ");
    await fs.mkdir(path.join(dir, ".github"));
    await fs.writeFile(path.join(dir, ".github", "copilot-instructions.md"), "copilot");
    assert.deepEqual(await readProjectMemoryDocumentsAsync(dir), readProjectMemoryDocuments(dir));
    assert.deepEqual((await readProjectMemoryDocumentsAsync(dir)).map(document => document.name), ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md"]);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
