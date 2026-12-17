import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, link, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { runShellProbe } from "../../src/agents/wake-scheduler.js";

const run = (cmd: string, cwd?: string) => runShellProbe({ cmd, cwd, when: "changed" });

test("local probes use the recorded working directory and return stable, bounded errors", async t => {
  const dir = await mkdtemp(join(tmpdir(), "neo-probe-local-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "marker"), "expected");
  const node = (source: string) => `"${process.execPath}" -e "${source}"`;
  assert.deepEqual(await run(node("console.log(require('fs').readFileSync('marker','utf8'))"), dir), { ok: true, output: "expected" });
  assert.deepEqual(await run(node("process.exit(7)"), dir), { ok: false, output: "Probe failed (7)" });
  const missing = await run("echo must-not-run", join(dir, "missing"));
  assert.equal(missing.ok, false);
  assert.match(missing.output, /ENOENT/);
  assert.doesNotMatch(missing.output, /must-not-run/);
});

// No daemon needed: record exactly what was passed to the Docker client. Never run the supplied command.
const fakeDocker = String.raw`
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'exec') args.shift();
if (args.at(-1) === 'SIGKILL') fs.writeFileSync('killed', args.at(-2));
else if (args.at(-1) === 'overflow') {
  fs.writeFileSync('pid-marker', args.at(-7));
  process.stdout.write('x'.repeat(300000));
} else if (args.at(-1) === 'down') { process.exitCode = 1; }
else {
  fs.writeFileSync('argv.json', JSON.stringify({args, secret: process.env.NEO_HOST_CANARY}));
  process.stdin.resume();
  process.stdin.on('end', () => console.log('probe in container'));
}
`;

test("Docker probe uses only the terminal backend, even for a container-only cwd and a stopped container", async t => {
  const dir = await mkdtemp(join(tmpdir(), "neo-probe-docker-"));
  const saved = { cwd: process.cwd(), env: process.env };
  t.after(async () => {
    process.chdir(saved.cwd);
    process.env = saved.env;
    await rm(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  await writeFile(join(dir, "exec.js"), fakeDocker);
  if (process.platform === "win32") {
    // Node invoked as docker.exe loads ./exec.js for the docker exec subcommand.
    const exe = join(dir, "docker.exe");
    await link(process.execPath, exe).catch(() => copyFile(process.execPath, exe));
  } else {
    await writeFile(join(dir, "docker"), `#!/bin/sh\nexec "${process.execPath}" ./exec.js "$@"\n`, { mode: 0o755 });
  }
  process.chdir(dir);
  process.env = { ...process.env, PATH: dir + delimiter + process.env.PATH, NEO_EXECUTION_BACKEND: "docker",
    NEO_EXECUTION_CONTAINER: "neo-probes", NEO_HOST_CANARY: "not for the container" };
  const cmd = 'cat ".ops/relative file" | sha256sum';
  assert.deepEqual(await run(cmd, "/workspace/absent on host"), { ok: true, output: "probe in container" });
  const trace = async () => JSON.parse(await readFile(join(dir, "argv.json"), "utf8"));
  const { args, secret } = await trace();
  assert.equal(secret, undefined);
  assert.deepEqual(args.slice(0, 8), ["-i", "--user", "0", "--workdir", "/workspace/absent on host", "neo-probes", "python3", "-c"]);
  assert.deepEqual(args.slice(-5), ["bash", "-o", "pipefail", "-lc", cmd]);
  await run("echo test");
  assert.equal((await trace()).args[4], "/workspace");
  assert.deepEqual(await run("down"), { ok: false, output: "Probe failed (1)" });
  assert.deepEqual(await run("overflow"), { ok: false, output: "Probe output exceeded 256 KiB" });
  const marker = await readFile("pid-marker", "utf8");
  assert.match(marker, /^\/tmp\/neo-exec-.*\.pid$/);
  for (let i = 0; i < 100 && !await readFile("killed", "utf8").catch(() => ""); i++) await new Promise(r => setTimeout(r, 30));
  assert.equal(await readFile("killed", "utf8"), marker);
  process.env.NEO_EXECUTION_BACKEND = "invalid";
  await assert.rejects(run("echo should-not-run"), /Unknown execution backend/);
});
