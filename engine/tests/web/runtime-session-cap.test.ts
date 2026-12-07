import assert from 'node:assert/strict';
import test from 'node:test';
import { WebRuntimeRouter, type WebRepl, type WebRuntime } from '../../src/web/index.js';

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('the session hub cap evicts least recently used idle hubs only', async t => {
  const viewed = new Set<string>(), loads: string[] = [];
  const router = new WebRuntimeRouter({
    maxSessions: 2,
    createRuntime: async options => { loads.push(options!.sessionId!); return { sessionId: options!.sessionId } as unknown as WebRuntime; },
    createRepl: runtime => {
      const id = (runtime as unknown as { sessionId: string }).sessionId;
      return { currentSessionId: () => id, hasViewers: () => viewed.has(id), runningSessionIds: () => [], backgroundTaskCount: 0, hasPendingWake: () => false, isProcessing: () => false } as unknown as WebRepl;
    },
  });
  t.after(() => router.closeAlarmDelivery());
  viewed.add('a');
  for (const id of ['a', 'b', 'c']) { await router.get({ sessionId: id }); await settle(); }
  assert.deepEqual(router.activeScopes().sort(), ['session:a', 'session:c'], 'the idle LRU hub is evicted; the viewed one stays');
  viewed.delete('a');
  await router.get({ sessionId: 'c' }); await router.get({ sessionId: 'd' }); await settle();
  assert.deepEqual(router.activeScopes().sort(), ['session:c', 'session:d']);
  await router.get({ sessionId: 'b' }); await settle();
  assert.deepEqual(loads, ['a', 'b', 'c', 'd', 'b'], 'an evicted hub is restored on demand');
});

test('the cap defaults to NEO_RUNTIME_MAX_SESSIONS', async t => {
  const old = process.env.NEO_RUNTIME_MAX_SESSIONS; process.env.NEO_RUNTIME_MAX_SESSIONS = '1';
  t.after(() => { if (old === undefined) delete process.env.NEO_RUNTIME_MAX_SESSIONS; else process.env.NEO_RUNTIME_MAX_SESSIONS = old; });
  const router = new WebRuntimeRouter({
    createRuntime: async options => ({ sessionId: options!.sessionId }) as unknown as WebRuntime,
    createRepl: runtime => ({ currentSessionId: () => (runtime as unknown as { sessionId: string }).sessionId, hasViewers: () => false }) as unknown as WebRepl,
  });
  t.after(() => router.closeAlarmDelivery());
  await router.get({ sessionId: 'a' }); await router.get({ sessionId: 'b' }); await settle();
  assert.deepEqual(router.activeScopes(), ['session:b']);
});
