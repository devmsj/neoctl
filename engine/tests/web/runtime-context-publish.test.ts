import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ServerResponse } from "node:http";
import test, { type TestContext } from "node:test";
import { WebRepl, type WebRuntime } from "../../src/web/index.js";

const configHome = fs.mkdtempSync(path.join(os.tmpdir(), "neo-runtime-context-"));
const previousConfigHome = process.env.NEO_MODEL_CONFIG_DIR;
process.env.NEO_MODEL_CONFIG_DIR = configHome;
test.after(() => {
  if (previousConfigHome === undefined) delete process.env.NEO_MODEL_CONFIG_DIR;
  else process.env.NEO_MODEL_CONFIG_DIR = previousConfigHome;
  fs.rmSync(configHome, { recursive: true, force: true });
});

type Frame = { event: string; data: { revision?: number; sessionId?: string; prompt?: { systemPrompt: string } } };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function fixture(t: TestContext) {
  const state = { sessionId: "session-A", builds: 0, prompt: "v1" };
  const runtime = {
    engine: {
      getDisplayEntries: () => [],
      snapshot: () => ({ session: { sessionId: state.sessionId } }),
      isFastMode: () => false,
      getAppPrompt: () => ({ hasActivePrompt: false }),
      onSessionTitleChange: () => () => undefined,
      refreshModelConfigurationIfIdle: () => undefined,
      // A slow build (like promptExportSnapshot in a large workspace), counted.
      promptExportSnapshot: async () => { state.builds++; const prompt = state.prompt; await wait(40); return { systemPrompt: prompt, promptSections: [], toolDefinitions: [] }; },
    },
    taskStore: { subscribe: () => () => undefined, list: () => [] },
    execProcessManager: { subscribe: () => () => undefined, subscribeOutput: () => () => undefined, list: () => [] },
  } as unknown as WebRuntime;
  const repl = new WebRepl(runtime);
  const internal = repl as unknown as { publishRuntimeContext(): void; pendingDeltaTimer?: NodeJS.Timeout; terminalOutputTimer?: NodeJS.Timeout };
  const responses: EventEmitter[] = [];
  t.after(() => {
    clearTimeout(internal.pendingDeltaTimer);
    clearTimeout(internal.terminalOutputTimer);
    for (const response of responses) response.emit("close");
  });
  const connect = () => {
    const frames: Frame[] = [];
    const response = Object.assign(new EventEmitter(), {
      destroyed: false, writeHead() {},
      write(frame: string) {
        const event = /^event: (.+)$/m.exec(frame)?.[1], data = /^data: (.+)$/m.exec(frame)?.[1];
        if (event && data) frames.push({ event, data: JSON.parse(data) });
        return true;
      },
    });
    responses.push(response);
    void repl.subscribe(response as unknown as ServerResponse);
    return { frames, contexts: () => frames.filter((frame) => frame.event === "runtime.context").map((frame) => frame.data) };
  };
  const idle = () => (repl as unknown as { runtimeContextIdle(): Promise<void> }).runtimeContextIdle();
  return { repl, state, internal, connect, idle };
}

test("changes during a build collapse into one rebuild; everyone ends on the latest revision", async (t) => {
  const f = fixture(t);
  const a = f.connect();
  await f.idle();
  const before = f.state.builds;
  f.state.prompt = "v2";
  for (let i = 0; i < 20; i++) f.internal.publishRuntimeContext();
  await f.idle();
  // One build was running when the burst started at most; the rest collapsed into a single rebuild.
  assert.ok(f.state.builds - before <= 2, `builds for 20 changes: ${f.state.builds - before}`);
  const last = a.contexts().at(-1)!;
  assert.equal(last.prompt?.systemPrompt, "v2");
});

test("a new viewer gets the cached context at once, without waiting for or causing a build", async (t) => {
  const f = fixture(t);
  f.connect();
  await f.idle();
  const builds = f.state.builds;
  const b = f.connect();
  assert.equal(b.contexts().length, 1, "sent synchronously during subscribe");
  assert.equal(f.state.builds, builds, "no build for a new viewer when the cache is current");
});

test("a viewer joining while a rebuild is pending gets the cached copy now and the newer revision after", async (t) => {
  const f = fixture(t);
  f.connect();
  await f.idle();
  f.state.prompt = "v3";
  f.internal.publishRuntimeContext();
  const b = f.connect();
  assert.equal(b.contexts().length, 1);
  const first = b.contexts()[0]!;
  await f.idle();
  const latest = b.contexts().at(-1)!;
  assert.equal(latest.prompt?.systemPrompt, "v3");
  assert.ok(latest.revision! > first.revision!);
});

test("the cache never crosses sessions; GET returns a current build shared by concurrent callers", async (t) => {
  const f = fixture(t);
  f.connect();
  await f.idle();
  f.state.sessionId = "session-B";
  f.state.prompt = "B";
  const b = f.connect();
  assert.equal(b.contexts().length, 0, "the previous session's context is not sent");
  await f.idle();
  assert.equal(b.contexts().at(-1)?.sessionId, "session-B");
  const builds = f.state.builds;
  const [x, y, z] = await Promise.all([f.repl.runtimeContext(), f.repl.runtimeContext(), f.repl.runtimeContext()]);
  assert.equal(x.prompt.systemPrompt, "B");
  assert.ok(f.state.builds - builds <= 2, `concurrent GETs share builds: ${f.state.builds - builds}`);
  assert.equal(x.revision, y.revision); assert.equal(y.revision, z.revision);
});
