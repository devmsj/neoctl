import assert from 'node:assert/strict';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleWebRequest, WebRuntimeRouter, type WebRepl, type WebRuntime } from '../../src/web/index.js';

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

async function get(router: WebRuntimeRouter, url: string) {
  const req = { method: 'GET', url, headers: {} } as unknown as IncomingMessage;
  let text = '';
  const res = { setHeader() {}, writeHead() { return this; }, end(chunk?: string) { text = chunk ?? ''; } } as unknown as ServerResponse;
  await handleWebRequest(req, res, router);
  return JSON.parse(text);
}

test('/api/sessions/running lists loaded session hubs without loading any', async t => {
  const loads: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const router = new WebRuntimeRouter({
    maxSessions: 1,
    createRuntime: async options => { loads.push(options!.sessionId!); if (options!.sessionId === 'a') await gate; return { sessionId: options!.sessionId } as unknown as WebRuntime; },
    createRepl: runtime => {
      const id = (runtime as unknown as { sessionId: string }).sessionId;
      return { currentSessionId: () => id, hasViewers: () => false, runningSessionIds: () => [], backgroundTaskCount: 0, hasPendingWake: () => false, isProcessing: () => false } as unknown as WebRepl;
    },
  });
  t.after(() => router.closeAlarmDelivery());
  const opening = router.get({ sessionId: 'a' });
  assert.deepEqual(router.liveSessionIds(), [], 'a hub still loading is not live');
  release(); await opening;
  assert.deepEqual(await get(router, '/api/sessions/running'), { runningSessionIds: [], liveSessionIds: ['a'] });
  await router.get({ sessionId: 'b' }); await settle();
  assert.deepEqual(router.liveSessionIds(), ['b'], 'an evicted hub is no longer live');
  assert.deepEqual(loads, ['a', 'b'], 'reading live sessions never loads one');
});
