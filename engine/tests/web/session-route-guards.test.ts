import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { QueryEngine } from '../../src/core/query-engine.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { handleWebRequest, WebRepl, WebRuntimeRouter, type WebRuntime } from '../../src/web/index.js';

async function post(router: WebRuntimeRouter, url: string, body: unknown) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', url, headers: {} }) as unknown as IncomingMessage;
  let status = 0, text = '';
  const res = { setHeader() {}, writeHead(code: number) { status = code; return this; }, end(chunk?: string) { text = chunk ?? ''; } } as unknown as ServerResponse;
  await handleWebRequest(req, res, router);
  return { status, body: text ? JSON.parse(text) : undefined };
}

test('an observer view cannot rename a session; the titles file is untouched', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'neo-route-rename-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const engine = new QueryEngine({ modelGateway: { async *stream() { throw Error('must not call model'); } }, tools: new ToolRegistry(),
    contextManager: { async build() { return { systemPrompt: 'test', promptSections: [], userContext: { currentDate: '2026-12-07' }, systemContext: { cwd: root, platform: process.platform } }; } },
    compactor: { async compact(messages) { return { messages: [...messages], changed: false }; } }, cwd: root, session: { rootDir: root } });
  await engine.initialize();
  const runtime = { engine, initialMetrics: {}, usage: { reset() {} }, taskStore: { subscribe() {}, list: () => [], bindSession() {} }, execProcessManager: { subscribe() {}, subscribeOutput() {}, list: () => [] } } as unknown as WebRuntime;
  const repl = new WebRepl(runtime); const internals = repl as any;
  internals.publishRuntimeContext = () => {}; internals.broadcastSync = () => {};
  t.after(() => { clearTimeout(internals.pendingDeltaTimer); clearTimeout(internals.terminalOutputTimer); });
  const router = new WebRuntimeRouter(); t.after(() => router.closeAlarmDelivery());
  (router as any).repls.set('tab:a', Promise.resolve(repl));
  const sessionId = engine.snapshot().session!.sessionId;
  const rejected = await post(router, '/api/sessions/rename?tabId=a&observe=task_1', { sessionId, title: 'From observer' });
  assert.equal(rejected.status, 409);
  await assert.rejects(readFile(path.join(root, '.neo-session-titles.json')), 'no title was stored');
  assert.notEqual(engine.snapshot().session?.title, 'From observer');
  const allowed = await post(router, '/api/sessions/rename?tabId=a', { sessionId, title: 'Owner title' });
  assert.equal(allowed.body.ok, true);
});

test('/new in any case and through submit-now opens a new hub instead of swapping the routed engine', async t => {
  const calls: string[] = [];
  const repl = {
    replCommandsEnabled: true,
    submit: async () => { calls.push('submit'); return { ok: true }; },
    submitImmediately: async () => { calls.push('submit-now'); return { ok: true, interrupted: false }; },
    newSession: async () => { calls.push('newSession'); return { ok: true }; },
  };
  const router = new WebRuntimeRouter(); t.after(() => router.closeAlarmDelivery());
  (router as any).repls.set('tab:a', Promise.resolve(repl));
  router.selectSession = async () => { calls.push('select'); return { ok: true, sessionId: 'fresh' }; };
  for (const [route, text] of [['/api/submit', '/NEW'], ['/api/submit', '/new  '], ['/api/submit-now', '/new'], ['/api/submit-now', '/New']] as const) {
    const result = await post(router, `${route}?tabId=a`, { text });
    assert.deepEqual(result.body, { ok: true, sessionId: 'fresh' }, `${route} ${JSON.stringify(text)}`);
  }
  assert.deepEqual(calls, ['select', 'select', 'select', 'select']);
  await post(router, '/api/submit?tabId=a', { text: '/new idea for the plan' });
  await post(router, '/api/submit-now?tabId=a', { text: 'hello' });
  assert.deepEqual(calls.slice(4), ['submit', 'submit-now'], 'other text is still submitted to the hub');
});
