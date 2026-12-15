import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { QueryEngine } from '../../src/core/query-engine.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { WebRepl, WebRuntimeRouter, type WebRuntime } from '../../src/web/index.js';

const DAY = 86_400_000;

async function writeSession(root: string, sessionId: string, title: string, ageDays: number) {
  const dir = path.join(root, sessionId);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'transcript.jsonl');
  await writeFile(file, JSON.stringify({ type: 'title', agentId: 'main', sessionId, title }) + '\n');
  const time = new Date(Date.now() - ageDays * DAY);
  await utimes(file, time, time);
  return dir;
}

async function fixture(t: any) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'neo-batch-delete-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const engine = new QueryEngine({ modelGateway: { async *stream() { throw Error('must not call model'); } }, tools: new ToolRegistry(),
    contextManager: { async build() { return { systemPrompt: 'test', promptSections: [], userContext: { currentDate: '2026-12-04' }, systemContext: { cwd: root, platform: process.platform } }; } },
    compactor: { async compact(messages) { return { messages: [...messages], changed: false }; } }, cwd: root, session: { rootDir: root, resume: false } });
  await engine.initialize();
  const current = engine.snapshot().session!;
  const runtime = { engine, initialMetrics: {}, usage: { reset() {} }, taskStore: { subscribe() {}, list: () => [], bindSession() {} }, execProcessManager: { subscribe() {}, subscribeOutput() {}, list: () => [] } } as unknown as WebRuntime;
  const repl = new WebRepl(runtime); const internals = repl as any;
  internals.publishRuntimeContext = () => {}; internals.broadcastSync = () => {};
  internals.subscribers.add({});
  const router = new WebRuntimeRouter(); (router as any).repls.set(`session:${current.sessionId}`, Promise.resolve(repl));
  t.after(() => { clearTimeout(internals.pendingDeltaTimer); clearTimeout(internals.terminalOutputTimer); });
  const dirs: Record<string, string> = {};
  for (const [id, title, age] of [['old-a', 'Alpha', 40], ['old-b', 'Beta', 35], ['old-run', 'Running', 50], ['old-open', 'Open', 45], ['recent', 'Recent', 1]] as const) dirs[id] = await writeSession(root, id, title, age);
  return { root, engine, current, repl, internals, router, dirs, scope: { sessionId: current.sessionId } };
}

const exists = (dir: string) => stat(dir).then(() => true, () => false);

test('time range counts matches first, then deletes them and skips running, open and current sessions', async t => {
  const f = await fixture(t);
  // The current session is on disk only once something is written to it.
  await f.engine.recordDisplayMessage({ id: 'note', role: 'assistant', blocks: [{ type: 'text', text: 'note' }], createdAt: new Date().toISOString() });
  f.internals.backgroundSessionRuns.set('old-run', {});
  const before = new Date(Date.now() - 30 * DAY).toISOString();
  const preview = await f.router.deleteSessions(f.scope, { before, protectSessionIds: ['old-open'], dryRun: true });
  assert.equal(preview.ok, true); if (!preview.ok) return;
  assert.deepEqual({ ...preview }, { ok: true, dryRun: true, matched: 4, deletable: 2, deleted: 0, skippedRunning: 1, skippedOpen: 1, failed: 0 });
  for (const dir of Object.values(f.dirs)) assert.equal(await exists(dir), true, 'a preview deletes nothing');
  const result = await f.router.deleteSessions(f.scope, { before, protectSessionIds: ['old-open'] });
  assert.equal(result.ok, true); if (!result.ok) return;
  assert.equal(result.deleted, 2); assert.equal(result.skippedRunning, 1); assert.equal(result.skippedOpen, 1); assert.equal(result.failed, 0);
  assert.deepEqual(Object.fromEntries(result.results!.map(item => [item.sessionId, item.status])), { 'old-a': 'deleted', 'old-b': 'deleted', 'old-run': 'skipped-running', 'old-open': 'skipped-open' });
  assert.equal(await exists(f.dirs['old-a']!), false); assert.equal(await exists(f.dirs['old-b']!), false);
  for (const id of ['old-run', 'old-open', 'recent']) assert.equal(await exists(f.dirs[id]!), true);
  assert.equal(await exists(f.current.sessionDir), true, 'the open current session survives');
  assert.throws(() => f.router.get({ sessionId: 'old-a' }), /已删除/);
});

test('time range honours the list search and explicit ids report per-session results', async t => {
  const f = await fixture(t);
  const searched = await f.router.deleteSessions(f.scope, { before: Date.now() - 30 * DAY, q: 'alp' });
  assert.equal(searched.ok, true); if (!searched.ok) return;
  assert.equal(searched.matched, 1); assert.equal(await exists(f.dirs['old-a']!), false); assert.equal(await exists(f.dirs['old-b']!), true);
  const explicit = await f.router.deleteSessions(f.scope, { sessionIds: ['old-b', 'missing', 'old-b', f.current.sessionId] });
  assert.equal(explicit.ok, true); if (!explicit.ok) return;
  assert.equal(explicit.matched, 3);
  assert.deepEqual(explicit.results!.map(item => [item.sessionId, item.status]), [['old-b', 'deleted'], ['missing', 'failed'], [f.current.sessionId, 'skipped-open']]);
  assert.equal(explicit.results![1]!.errorCode, 'SESSION_NOT_FOUND');
  assert.equal(await exists(f.dirs['old-b']!), false);
});

test('a session a connected view shows is skipped; an idle hub is retired like a single delete', async t => {
  const f = await fixture(t);
  const other = new WebRepl({ ...(f.repl as any).runtime, engine: f.engine.forkForSession('old-a', true) } as WebRuntime);
  const otherInternals = other as any; otherInternals.publishRuntimeContext = () => {}; otherInternals.broadcastSync = () => {};
  t.after(() => { clearTimeout(otherInternals.pendingDeltaTimer); clearTimeout(otherInternals.terminalOutputTimer); });
  await otherInternals.runtime.engine.initialize();
  (f.router as any).repls.set('session:old-a', Promise.resolve(other));
  otherInternals.subscribers.add({});
  let result = await f.router.deleteSessions(f.scope, { sessionIds: ['old-a'] });
  assert.equal(result.ok && result.results![0]!.status, 'skipped-open'); assert.equal(await exists(f.dirs['old-a']!), true);
  otherInternals.subscribers.clear();
  result = await f.router.deleteSessions(f.scope, { sessionIds: ['old-a'] });
  assert.equal(result.ok && result.results![0]!.status, 'deleted'); assert.equal(await exists(f.dirs['old-a']!), false);
  assert.equal((f.router as any).repls.has('session:old-a'), false, 'the deleted runtime alias is retired');
});

test('new session requests while the tab shows a session nothing was sent in reuse it and write nothing', async t => {
  const f = await fixture(t);
  const hubs = (f.router as any).repls.size;
  for (let i = 0; i < 3; i++) assert.deepEqual(await f.router.selectSession(f.scope), { ok: true, sessionId: f.current.sessionId });
  assert.equal((f.router as any).repls.size, hubs, 'no new hub');
  await assert.rejects(stat(path.join(f.current.sessionDir, 'transcript.jsonl')), { code: 'ENOENT' });
  // A normal session is never reused as a butler, and a running one is never reused.
  assert.deepEqual(f.repl.unstartedSession(), { sessionId: f.current.sessionId, mode: undefined });
  f.internals.busy = true; assert.equal(f.repl.unstartedSession(), undefined); f.internals.busy = false;
});

test('ownership checks wrapped around the runtime apply to every session and invalid requests are rejected', async t => {
  const f = await fixture(t);
  const remove = f.repl.deleteSession.bind(f.repl);
  f.repl.deleteSession = async id => { if (id === 'old-b') { const error = Object.assign(new Error('会话不存在'), { status: 404 }); throw error; } return remove(id); };
  const result = await f.router.deleteSessions(f.scope, { sessionIds: ['old-a', 'old-b'] });
  assert.equal(result.ok, true); if (!result.ok) return;
  assert.deepEqual(result.results!.map(item => item.status), ['deleted', 'failed']);
  assert.equal(result.results![1]!.error, '会话不存在'); assert.equal(await exists(f.dirs['old-b']!), true);
  for (const request of [{}, { sessionIds: [] }, { sessionIds: 'old-a' }, { sessionIds: [1] }, { sessionIds: ['old-a'], before: Date.now() }, { before: 'not a date' }, { sessionIds: Array.from({ length: 1001 }, (_, i) => `s${i}`) }, { before: Date.now(), protectSessionIds: 'x' }]) {
    const invalid = await f.router.deleteSessions(f.scope, request);
    assert.equal(invalid.ok, false); assert.equal(!invalid.ok && invalid.errorCode, 'INVALID_REQUEST');
  }
});
