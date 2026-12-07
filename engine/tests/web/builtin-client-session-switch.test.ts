import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { WEB_HTML } from '../../src/web/html.js';

/** Any DOM object: remembers assigned values; every other property is a callable stub. */
function stub(initial: Record<string, unknown> = {}): any {
  const store = new Map<PropertyKey, unknown>(Object.entries(initial));
  return new Proxy(function () {}, {
    get(_target, key) {
      if (store.has(key)) return store.get(key);
      if (key === 'then' || key === Symbol.iterator) return undefined;
      if (key === Symbol.toPrimitive) return () => '';
      const value = stub(); store.set(key, value); return value;
    },
    set(_target, key, value) { store.set(key, value); return true; },
    apply() { return stub(); },
  });
}

function loadClient(responses: Record<string, unknown>) {
  const sources: Array<{ url: string; closed: boolean; listeners: Map<string, Function> }> = [];
  const posts: string[] = [];
  class FakeEventSource {
    url: string; closed = false; listeners = new Map<string, Function>();
    constructor(url: string) { this.url = url; sources.push(this); }
    addEventListener(name: string, handler: Function) { this.listeners.set(name, handler); }
    close() { this.closed = true; }
  }
  const elements = new Map<string, any>();
  const document = stub({ getElementById: (id: string) => { if (!elements.has(id)) elements.set(id, stub(id === 'input' ? { value: '', selectionStart: 0, selectionEnd: 0 } : {})); return elements.get(id); } });
  const context = vm.createContext({
    document, EventSource: FakeEventSource, console, URL, Date, Math, JSON, Promise, Set, Map, Object, Array, String, Number, setTimeout, clearTimeout,
    location: { pathname: '/', href: 'http://localhost/', reload() {} }, history: { replaceState() {} }, requestAnimationFrame: () => 0, confirm: () => true,
    fetch: async (url: string) => { posts.push(url); const body = responses[url] ?? { ok: true }; return { ok: true, json: async () => body }; },
  });
  context.window = context;
  const script = /<script type="module">([\s\S]*?)<\/script>/.exec(WEB_HTML)![1]!.replace(/^import \{ marked \}.*$/m, 'const marked = { setOptions() {}, parse: (text) => text };');
  vm.runInContext(script, context);
  return { context: context as any, sources, posts, input: elements.get('input') };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

test('the built-in client reopens its event stream on the session it switched to', async () => {
  const c = loadClient({ '/api/sessions/new': { ok: true, sessionId: 'B' }, '/api/sessions/resume': { ok: true, sessionId: 'C' } });
  assert.equal(c.sources.length, 1); assert.equal(c.sources[0]!.url, '/events');
  for (const name of ['open', 'error', 'sync', 'delta']) assert.ok(c.sources[0]!.listeners.has(name), name);
  await c.context.createAndEnterSession();
  assert.equal(c.sources.length, 2); assert.equal(c.sources[0]!.closed, true, 'the old hub stream is closed');
  assert.ok(c.sources[1]!.listeners.has('sync'), 'the new stream renders the new hub');
  await c.context.enterSession('C');
  assert.equal(c.sources.length, 3); assert.equal(c.sources[1]!.closed, true);
  c.input.value = '/new'; await c.context.submit(); await flush();
  assert.equal(c.sources.length, 4, '/new typed in the composer follows the new session too');
});

test('a server-routed /NEW follows the switch; failures and ordinary sends keep the stream', async () => {
  const c = loadClient({ '/api/sessions/resume': { ok: false, errorCode: 'SESSION_NOT_FOUND' } });
  await c.context.enterSession('missing');
  c.input.value = 'hello'; await c.context.submit();
  assert.equal(c.sources.length, 1, 'no reconnect without a switch');
  const d = loadClient({ '/api/submit': { ok: true, sessionId: 'D' } });
  d.input.value = '/NEW'; await d.context.submit();
  assert.equal(d.sources.length, 2); assert.equal(d.sources[0]!.closed, true);
});
