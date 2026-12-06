import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { QueryEngine } from '../../src/core/query-engine.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { WebRepl, WebRuntimeRouter, type WebRuntime } from '../../src/web/index.js';

function engineFor(root: string, sessionId?: string) {
  return new QueryEngine({ modelGateway: { async *stream() { throw Error('must not call model'); } }, tools: new ToolRegistry(),
    contextManager: { async build() { return { systemPrompt: 'test', promptSections: [], userContext: { currentDate: '2026-12-06' }, systemContext: { cwd: root, platform: process.platform } }; } },
    compactor: { async compact(messages) { return { messages: [...messages], changed: false }; } }, cwd: root, session: { rootDir: root, sessionId, resume: !!sessionId } });
}

function replFor(engine: QueryEngine, t: any) {
  const runtime = { engine, initialMetrics: {}, usage: { reset() {} }, taskStore: { subscribe() {}, list: () => [], bindSession() {} }, execProcessManager: { subscribe() {}, subscribeOutput() {}, list: () => [] } } as unknown as WebRuntime;
  const repl = new WebRepl(runtime); const internals = repl as any;
  internals.publishRuntimeContext = () => {};
  const syncs: string[] = [];
  internals.broadcastSync = () => syncs.push(engine.snapshot().session?.title ?? '');
  t.after(() => { clearTimeout(internals.pendingDeltaTimer); clearTimeout(internals.terminalOutputTimer); });
  return { repl, runtime, syncs };
}

async function fixture(t: any) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'neo-web-rename-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = engineFor(root); await first.initialize();
  const session = first.snapshot().session!;
  (first as any).sessionStore.recordTitle('Automatic', 'initial');
  // A second window shows the same session through its own runtime.
  const second = engineFor(root, session.sessionId); await second.initialize();
  const other = engineFor(root); await other.initialize();
  const a = replFor(first, t), b = replFor(second, t), c = replFor(other, t);
  const router = new WebRuntimeRouter();
  const repls = (router as any).repls as Map<string, Promise<WebRepl>>;
  repls.set('tab:a', Promise.resolve(a.repl)); repls.set('tab:b', Promise.resolve(b.repl)); repls.set('tab:c', Promise.resolve(c.repl));
  return { root, session, first, second, other, a, b, c, router };
}

test('renaming shows the title in every runtime showing the session and syncs their views', async t => {
  const f = await fixture(t);
  const result = await f.router.renameSession({ tabId: 'a' }, f.session.sessionId, '  Release  plan ');
  assert.deepEqual(result, { ok: true, sessionId: f.session.sessionId, customTitle: 'Release plan' });
  assert.equal(f.first.snapshot().session?.title, 'Release plan');
  assert.equal(f.second.snapshot().session?.title, 'Release plan', 'another window of the same session follows at once');
  assert.equal(f.second.snapshot().session?.customTitle, 'Release plan');
  assert.deepEqual(f.a.syncs.slice(-1), ['Release plan']);
  assert.deepEqual(f.b.syncs.slice(-1), ['Release plan']);
  assert.deepEqual(f.c.syncs, [], 'runtimes showing other sessions are not disturbed');
  assert.notEqual(f.other.snapshot().session?.title, 'Release plan');
  const listed = await f.c.repl.listSessions();
  assert.equal(listed.sessions.find(item => item.sessionId === f.session.sessionId)?.title, 'Release plan');
  // Renaming from a runtime that shows another session works the same way.
  assert.equal((await f.router.renameSession({ tabId: 'c' }, f.session.sessionId, null)).ok, true);
  assert.equal(f.first.snapshot().session?.title, 'Automatic');
  assert.equal(f.second.snapshot().session?.title, 'Automatic');
  assert.equal(f.second.snapshot().session?.customTitle, undefined);
});

test('rename failures are reported and change nothing', async t => {
  const f = await fixture(t);
  const tooLong = await f.router.renameSession({ tabId: 'a' }, f.session.sessionId, 'x'.repeat(81));
  assert.equal(tooLong.ok, false); if (!tooLong.ok) assert.equal(tooLong.errorCode, 'TITLE_TOO_LONG');
  const wrongType = await f.router.renameSession({ tabId: 'a' }, f.session.sessionId, 7);
  assert.equal(wrongType.ok, false); if (!wrongType.ok) assert.equal(wrongType.errorCode, 'INVALID_REQUEST');
  const missing = await f.router.renameSession({ tabId: 'a' }, 'missing-session', 'x');
  assert.equal(missing.ok, false); if (!missing.ok) assert.equal(missing.errorCode, 'SESSION_NOT_FOUND');
  const empty = await f.router.renameSession({ tabId: 'a' }, '', 'x');
  assert.equal(empty.ok, false);
  assert.equal(f.first.snapshot().session?.title, 'Automatic');
  assert.deepEqual([...f.a.syncs, ...f.b.syncs], []);
  await assert.rejects(readFile(path.join(f.root, '.neo-session-titles.json')));
});

test('a background run of the renamed session takes the new title', async t => {
  const f = await fixture(t);
  const internals = f.c.repl as any;
  const background = engineFor(f.root, f.session.sessionId); await background.initialize();
  internals.backgroundSessionRuns.set(f.session.sessionId, { sessionId: f.session.sessionId, title: 'Automatic', reason: 'test', startedAt: Date.now(), engine: background, abortController: new AbortController(), promise: Promise.resolve() });
  await f.router.renameSession({ tabId: 'a' }, f.session.sessionId, 'Background name');
  assert.equal(background.snapshot().session?.title, 'Background name');
  assert.equal(internals.backgroundSessionRuns.get(f.session.sessionId).title, 'Background name');
  assert.equal(f.c.syncs.length, 1);
});
