import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { hashPassword, loadIsolationConfig, validUsername } from '../isolation-auth.mjs';
import { createIsolationMode, sanitizeIsolatedSnapshot } from '../isolation.mjs';

process.env.NEO_CORE_SOURCE = 'local';
process.env.NEO_WEB_PLUGINS = 'none';
process.env.NEO_EXECUTION_BACKEND = 'local';

/** What a butler's first message leaves on disk (a new butler is written only then). */
async function writeButlerMessage(root, owner, sessionId) {
  const folder = path.join(root, 'isolated-users', owner, 'butlers', sessionId);
  await fs.mkdir(folder, { recursive: true });
  const line = entry => JSON.stringify({ sessionId, agentId: 'main', ...entry }) + '\n';
  await fs.writeFile(path.join(folder, 'transcript.jsonl'), line({ type: 'session-created', mode: 'butler' }) + line({ type: 'message', message: { id: 'm1', role: 'user', blocks: [{ type: 'text', text: 'hi' }] } }));
}

async function fixture(t, enabled = true, configOverrides = {}, plugins = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-isolation-'));
  const previousModelDir = process.env.NEO_MODEL_CONFIG_DIR;
  process.env.NEO_MODEL_CONFIG_DIR = path.join(root, 'model-config');
  t.after(() => {
    if (previousModelDir === undefined) delete process.env.NEO_MODEL_CONFIG_DIR;
    else process.env.NEO_MODEL_CONFIG_DIR = previousModelDir;
  });
  const configFile = path.join(root, 'isolation.json');
  const passwordHash = await hashPassword('TestPasswordOnly');
  await fs.writeFile(configFile, JSON.stringify({ enabled, users: [{ username: 'Alice', passwordHash }, { username: 'Bob', passwordHash }, { username: 'Admin', passwordHash, role: 'admin' }], ...configOverrides }));
  let mode;
  let cpaConfig = { url: '', password: '' };
  const cpaQuotaMonitor = {
    getPublicState: () => ({ config: { url: cpaConfig.url, hasPassword: !!cpaConfig.password }, quotas: cpaConfig.url && cpaConfig.password ? [{ account: 'shared', remainingPercent: 75 }] : [] }),
    async updateConfig(next) { cpaConfig = { url: next.url || '', password: next.password === undefined ? cpaConfig.password : next.password }; return this.getPublicState(); },
  };
  const start = async () => {
    mode = await createIsolationMode({ dataRoot: root, workspaceRoot: path.join(root, 'work'), pluginDir: plugins ? fileURLToPath(new URL('../plugins', import.meta.url)) : path.join(root, 'no-plugins'), configFile, cpaQuotaMonitor, memoryState: () => ({ current: { rss: 123456, heapUsed: 1234 }, history: [{ rss: 123456, heapUsed: 1234 }] }) });
    return mode;
  };
  await start();
  const server = http.createServer((req, res) => {
    void mode.route(req, res, new URL(req.url, 'http://localhost')).then(handled => { if (!handled) { res.writeHead(204); res.end(); } });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (url, cookie = '', body, extra = {}) => fetch(base + url, {
    method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...extra.headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}), ...extra,
  });
  const login = async username => {
    const result = await request('/api/auth/login', '', { username, password: 'TestPasswordOnly' });
    assert.equal(result.status, 200);
    assert.match(result.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
    return result.headers.get('set-cookie').split(';')[0];
  };
  t.after(async () => { mode.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await fs.rm(root, { recursive: true, force: true }); });
  return { root, request, login, restart: async () => { mode.close(); await start(); } };
}

test('appearance is personal, survives restart and ignores administrator owner selection without creating runtimes', async t => {
  const f = await fixture(t), alice = await f.login('Alice'), bob = await f.login('Bob'), admin = await f.login('Admin');
  assert.equal((await f.request('/api/appearance')).status, 401);
  const initial = await (await f.request('/api/appearance', alice)).json();
  initial.config.dark.accent = '#55aacc';
  const put = (cookie, body, query = '') => f.request('/api/appearance' + query, cookie, body, { method: 'PUT' });
  assert.equal((await put(alice, initial)).status, 200);
  assert.equal((await put(alice, initial)).status, 409);
  assert.deepEqual((await (await f.request('/api/appearance', bob)).json()).config.dark, {});
  const own = await (await f.request('/api/appearance?ownerUsername=Alice', admin)).json();
  assert.deepEqual(own.config.dark, {});
  own.config.light.accent = '#773355'; assert.equal((await put(admin, own, '?ownerUsername=Alice')).status, 200);
  const font = Buffer.alloc(32); font.writeUInt32BE(0x00010000); font.writeUInt16BE(1, 4); font.writeUInt32BE(28, 20); font.writeUInt32BE(4, 24);
  const upload = await f.request('/api/appearance/assets?kind=font', alice, undefined, { method: 'POST', headers: { cookie: alice, 'Content-Type': 'application/octet-stream' }, body: font });
  assert.equal(upload.status, 201);
  const resource = '/api/appearance/assets/' + (await upload.json()).id;
  assert.equal((await f.request(resource)).status, 401);
  assert.equal((await f.request(resource, alice)).status, 200);
  assert.equal((await f.request(resource, bob)).status, 404);
  assert.equal((await f.request(resource + '?ownerUsername=Alice', admin)).status, 404);
  await f.restart();
  assert.equal((await (await f.request('/api/appearance', await f.login('Alice'))).json()).config.dark.accent, '#55aacc');
  await assert.rejects(fs.stat(path.join(f.root, 'isolated-users', 'Alice', 'sessions')), e => e.code === 'ENOENT');
});

test('disabled defaults preserve unauthenticated legacy routes; invalid configs fail closed', async t => {
  const f = await fixture(t, false);
  assert.deepEqual(await (await f.request('/api/auth/status')).json(), { isolation: false, user: null });
  assert.equal((await f.request('/api/state')).status, 204);
  await fs.writeFile(path.join(f.root, 'bad.json'), '{');
  await assert.rejects(loadIsolationConfig(f.root, path.join(f.root, 'bad.json')));
  await assert.rejects(loadIsolationConfig(f.root, path.join(f.root, 'missing.json')));
  assert.deepEqual(await loadIsolationConfig(path.join(f.root, 'missing-default')), { enabled: false });
});

test('sessions paginate and search on the server without crossing user boundaries', async t => {
  const f = await fixture(t), admin = await f.login('Admin'), alice = await f.login('Alice');
  for (const owner of ['Alice', 'Bob']) {
    for (let i = 0; i < 13; i++) {
      const sessionId = `${owner}-page-${i}`;
      const folder = path.join(f.root, 'isolated-users', owner, 'sessions', sessionId);
      await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(path.join(folder, 'transcript.jsonl'), JSON.stringify({ type: 'title', sessionId, agentId: 'main', title: `${owner} title ${i}`, createdAt: new Date().toISOString() }) + '\n');
    }
  }
  const first = await (await f.request('/api/sessions?page=1&pageSize=10', alice)).json();
  const second = await (await f.request('/api/sessions?page=2&pageSize=10', alice)).json();
  assert.equal(first.total, 13); assert.equal(first.sessions.length, 10); assert.equal(second.sessions.length, 3);
  assert.equal(new Set([...first.sessions, ...second.sessions].map(s => s.sessionId)).size, 13);
  assert.ok([...first.sessions, ...second.sessions].every(s => s.sessionId.startsWith('Alice-')));
  const hidden = await (await f.request('/api/sessions?page=1&pageSize=10&q=Bob', alice)).json();
  assert.equal(hidden.total, 0);
  const combined = await (await f.request('/api/admin/sessions?page=2&pageSize=10', admin)).json();
  assert.equal(combined.total, 26); assert.equal(combined.sessions.length, 10); assert.equal(combined.groups, undefined);
  assert.ok(combined.sessions.every(s => s.ownerUsername === 'Alice' || s.ownerUsername === 'Bob'));
  const search = await (await f.request('/api/admin/sessions?page=99&pageSize=10&q=Bob', admin)).json();
  assert.equal(search.total, 13); assert.equal(search.page, 2); assert.equal(search.sessions.length, 3);
  assert.ok(search.sessions.every(s => s.ownerUsername === 'Bob'));
});

test('there is no framework feedback tool or endpoint', async t => {
  const f = await fixture(t), admin = await f.login('Admin');
  const tools = await (await f.request('/api/tools', admin)).json();
  assert.ok(Array.isArray(tools.items) && tools.items.length > 0);
  assert.equal(tools.items.some(x => x.name === 'framework_feedback'), false);
  assert.notEqual((await f.request('/api/framework-feedback', admin)).status, 200);
});

test('username is the only account identifier and is safe as a data directory', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-isolation-config-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const passwordHash = await hashPassword('TestPasswordOnly');
  const configFile = path.join(root, 'isolation.json');
  await fs.writeFile(configFile, JSON.stringify({ enabled: true, users: [{ username: '中文 用户', passwordHash }] }));
  const config = await loadIsolationConfig(root, configFile);
  assert.deepEqual(config.users.map(({ username, role }) => ({ username, role })), [{ username: '中文 用户', role: undefined }]);
  assert.equal(config.users[0].id, undefined);
  assert.equal(validUsername('name.'), false);
  assert.equal(validUsername('../name'), false);
  await fs.writeFile(configFile, JSON.stringify({ enabled: true, users: [{ username: 'Alice', passwordHash }, { username: 'alice', passwordHash }] }));
  await assert.rejects(loadIsolationConfig(root, configFile), /重复/);
  await fs.writeFile(configFile, JSON.stringify({ enabled: true, users: [{ id: 'old', username: 'Alice', passwordHash }] }));
  await assert.rejects(loadIsolationConfig(root, configFile), /迁移/);
});

test('admin manages regular accounts and reads all owners without an extra write restriction', async t => {
  const f = await fixture(t), admin = await f.login('Admin'), alice = await f.login('Alice'), bob = await f.login('Bob');
  assert.equal((await (await f.request('/api/auth/status', admin)).json()).user.role, 'admin');
  assert.equal((await (await f.request('/api/auth/status', alice)).json()).user.role, 'user');
  for (const route of ['/api/admin/users', '/api/admin/sessions']) assert.equal((await f.request(route, alice)).status, 403);
  assert.equal((await f.request('/api/admin/users', alice, { username: 'Evil', password: 'TestPasswordOnly' })).status, 403);
  assert.equal((await f.request('/api/admin/users/delete', alice, { username: 'Bob' })).status, 403);
  const ids = {};
  for (const [username, cookie] of [['Alice', alice], ['Bob', bob]]) {
    const state = await (await f.request('/api/state?tabId=shared', cookie)).json();
    ids[username] = state.session.sessionId;
    // A session's folder appears with its first record (opening one writes nothing).
    await fs.mkdir(path.join(f.root, 'isolated-users', username, 'sessions', ids[username]), { recursive: true });
    await fs.appendFile(path.join(f.root, 'isolated-users', username, 'sessions', ids[username], 'transcript.jsonl'), JSON.stringify({ type: 'title', sessionId: ids[username], agentId: 'main', title: username, createdAt: new Date().toISOString() }) + '\n');
  }
  const listing = await (await f.request('/api/admin/sessions', admin)).json();
  for (const username of ['Alice', 'Bob']) assert.ok(listing.groups.find(group => group.user.username === username).sessions.some(session => session.sessionId === ids[username]));
  const viewed = await (await f.request(`/api/state?ownerUsername=Bob&sessionId=${ids.Bob}`, admin)).json();
  assert.equal(viewed.session.sessionId, ids.Bob);
  assert.equal((await f.request(`/api/fast-mode?ownerUsername=Bob&sessionId=${ids.Bob}`, admin, { enabled: true })).status, 200);
  assert.equal((await f.request(`/api/state?ownerUsername=Bob&sessionId=${ids.Bob}`, alice)).status, 403);
  assert.equal((await f.request(`/api/state?ownerUsername=Alice&sessionId=${ids.Bob}`, admin)).status, 404);
  assert.equal((await f.request('/api/state?ownerUsername=Bob&ownerUsername=Alice', admin)).status, 400);
  assert.equal((await f.request('/api/admin/users', admin, { username: 'New', role: 'admin' })).status, 400);
  const created = await f.request('/api/admin/users', admin, { username: 'New' });
  assert.equal(created.status, 201);
  assert.deepEqual((await created.json()).user, { username: 'New', role: 'user' });
  const newCookie = await f.login('New');
  assert.equal((await f.request('/api/admin/users/delete', admin, { username: 'Admin' })).status, 403);
  const duplicate = { username: 'Race' };
  assert.deepEqual((await Promise.all([f.request('/api/admin/users', admin, duplicate), f.request('/api/admin/users', admin, duplicate)])).map(r => r.status).sort(), [201, 409]);
  assert.equal((await f.request('/api/admin/users/delete', admin, { username: 'New' })).status, 200);
  assert.equal((await f.request('/api/state', newCookie)).status, 401);
  assert.equal((await f.request('/api/admin/users', admin, { username: 'new' })).status, 409);
  assert.equal((await f.request('/api/admin/users/delete', admin, { username: 'Bob' })).status, 200);
  assert.equal((await f.request(`/api/state?ownerUsername=Bob&sessionId=${ids.Bob}`, admin)).status, 200);
  const disk = await fs.readFile(path.join(f.root, 'isolation.json'), 'utf8');
  assert.ok(!disk.includes('TestPasswordOnly'));
  assert.ok(!JSON.stringify(await (await f.request('/api/admin/users', admin)).json()).includes('passwordHash'));
  await f.restart();
  const nextAdmin = await f.login('Admin');
  assert.equal((await f.request(`/api/state?ownerUsername=Bob&sessionId=${ids.Bob}`, nextAdmin)).status, 200);
  assert.equal((await f.request('/api/auth/login', '', { username: 'New', password: 'TestPasswordOnly' })).status, 401);
});

test('first login claims a preallocated username once and persists across restarts', async t => {
  const f = await fixture(t), admin = await f.login('Admin');
  const readUsers = async () => JSON.parse(await fs.readFile(path.join(f.root, 'isolation.json'), 'utf8')).users;
  assert.equal((await f.request('/api/admin/users', admin, { username: 'First', password: 'a' })).status, 400);
  assert.equal((await f.request('/api/admin/users', admin, { username: 'First', passwordHash: 'anything' })).status, 400);
  assert.equal((await f.request('/api/admin/users', admin, { username: 'First' })).status, 201);
  assert.equal((await readUsers()).find(u => u.username === 'First').passwordHash, undefined);
  for (const password of ['', 'a b', 'a!', 'a_', '中文', 'a\n']) {
    assert.equal((await f.request('/api/auth/login', '', { username: 'First', password })).status, 400);
    assert.equal((await readUsers()).find(u => u.username === 'First').passwordHash, undefined);
  }
  assert.equal((await f.request('/api/auth/login', '', { username: 'Unknown', password: 'a' })).status, 401);
  assert.equal((await f.request('/api/auth/login', '', { username: 'first', password: 'a' })).status, 401);
  const first = await f.request('/api/auth/login', '', { username: 'First', password: 'a' });
  assert.equal(first.status, 200);
  const hash = (await readUsers()).find(u => u.username === 'First').passwordHash;
  assert.match(hash, /^scrypt\$/);
  assert.equal((await f.request('/api/auth/login', '', { username: 'First', password: 'b' })).status, 401);
  await f.restart();
  assert.equal((await f.request('/api/auth/login', '', { username: 'First', password: 'a' })).status, 200);
  assert.equal((await readUsers()).find(u => u.username === 'First').passwordHash, hash);
});

test('concurrent first logins cannot replace the winning password', async t => {
  const f = await fixture(t), admin = await f.login('Admin');
  await f.request('/api/admin/users', admin, { username: 'ClaimRace' });
  const responses = await Promise.all(['a', 'b'].map(password => f.request('/api/auth/login', '', { username: 'ClaimRace', password })));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 401]);
  const winner = responses[0].status === 200 ? 'a' : 'b';
  await f.restart();
  assert.equal((await f.request('/api/auth/login', '', { username: 'ClaimRace', password: winner })).status, 200);
  assert.equal((await f.request('/api/auth/login', '', { username: 'ClaimRace', password: winner === 'a' ? 'b' : 'a' })).status, 401);
});

test('long alphanumeric passwords are not truncated and failed writes never claim accounts', async t => {
  const f = await fixture(t), admin = await f.login('Admin');
  await f.request('/api/admin/users', admin, { username: 'Long' });
  const password = 'aB9'.repeat(2000);
  assert.equal((await f.request('/api/auth/login', '', { username: 'Long', password })).status, 200);
  assert.equal((await f.request('/api/auth/login', '', { username: 'Long', password: password + 'X' })).status, 401);
  await f.request('/api/admin/users', admin, { username: 'DiskFailure' });
  const file = path.join(f.root, 'isolation.json');
  await fs.rename(file, file + '.saved');
  await fs.mkdir(file);
  const failed = await f.request('/api/auth/login', '', { username: 'DiskFailure', password: 'a' });
  assert.equal(failed.status, 500);
  assert.equal(failed.headers.get('set-cookie'), null);
  await fs.rmdir(file);
  await fs.rename(file + '.saved', file);
  assert.equal((await f.request('/api/auth/login', '', { username: 'DiskFailure', password: 'b' })).status, 200);
  await f.restart();
  assert.equal((await f.request('/api/auth/login', '', { username: 'Long', password })).status, 200);
});

test('login, bad password, forged identity, CSRF and logout', async t => {
  const f = await fixture(t);
  for (const route of ['/api/state', '/events', '/api/sessions', '/api/uploads/test', '/api/downloads/test']) assert.equal((await f.request(route)).status, 401);
  assert.equal((await f.request('/api/auth/login', '', { username: 'Alice', password: 'wrong' })).status, 401);
  assert.equal((await f.request('/api/auth/login', '', { username: 'missing', password: 'wrong' })).status, 401);
  assert.equal((await f.request('/api/auth/login', '', { username: 'Alice', password: 'TestPasswordOnly' }, { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await f.request('/api/state', 'neo_isolation=' + 'a'.repeat(64), undefined, { headers: { 'x-user-id': 'alice' } })).status, 401);
  const cookie = await f.login('Alice');
  assert.deepEqual((await (await f.request('/api/auth/status', cookie)).json()).user, { username: 'Alice', role: 'user' });
  assert.equal((await f.request('/api/auth/logout', cookie, {})).status, 200);
  assert.equal((await f.request('/api/state', cookie)).status, 401);
});

test('users cannot list, resume, delete or subscribe to another user session, even using identical tab IDs', async t => {
  const f = await fixture(t), a = await f.login('Alice'), b = await f.login('Bob');
  const stateA = await (await f.request('/api/state?tabId=shared', a)).json();
  const stateB = await (await f.request('/api/state?tabId=shared', b)).json();
  assert.ok(stateA.session?.sessionId, JSON.stringify(stateA));
  assert.ok(stateB.session?.sessionId, JSON.stringify(stateB));
  const idA = stateA.session.sessionId, idB = stateB.session.sessionId;
  assert.notEqual(idA, idB);
  // Empty sessions are intentionally absent from the existing core history list.
  for (const [user, id] of [['Alice', idA], ['Bob', idB]]) {
    await fs.mkdir(path.join(f.root, 'isolated-users', user, 'sessions', id), { recursive: true });
    await fs.writeFile(path.join(f.root, 'isolated-users', user, 'sessions', id, 'transcript.jsonl'), JSON.stringify({ type: 'title', sessionId: id, agentId: 'main', title: user, createdAt: new Date().toISOString() }) + '\n');
  }
  const listA = await (await f.request('/api/sessions?tabId=shared', a)).json();
  const listB = await (await f.request('/api/sessions?tabId=shared', b)).json();
  assert.deepEqual(listA.sessions.map(s => s.sessionId), [idA]);
  assert.deepEqual(listB.sessions.map(s => s.sessionId), [idB]);
  for (const route of ['/api/state', '/api/runtime-context', '/events', '/api/tool-call-detail', '/api/terminal-output', '/api/images/by-id/anything']) {
    assert.equal((await f.request(`${route}?sessionId=${idA}&tabId=shared`, b)).status, 404, route);
  }
  for (const route of ['/api/sessions/resume', '/api/sessions/delete']) assert.equal((await f.request(route + '?tabId=shared', b, { sessionId: idA })).status, 404);
  // Batch deletion: another user's id fails per session, a time range only sees the caller's own sessions,
  // and the caller's open session is never deleted.
  const foreign = await (await f.request('/api/sessions/delete-batch?tabId=shared', b, { sessionIds: [idA] })).json();
  assert.equal(foreign.ok, true, JSON.stringify(foreign));
  assert.deepEqual(foreign.results.map(item => [item.sessionId, item.status, item.error]), [[idA, 'failed', '会话不存在']]);
  const range = await (await f.request('/api/sessions/delete-batch?tabId=shared', b, { before: new Date(Date.now() + 60_000).toISOString() })).json();
  assert.deepEqual([range.matched, range.deleted, range.skippedOpen], [1, 0, 1], JSON.stringify(range));
  await fs.access(path.join(f.root, 'isolated-users', 'Alice', 'sessions', idA, 'transcript.jsonl'));
  await fs.access(path.join(f.root, 'isolated-users', 'Bob', 'sessions', idB, 'transcript.jsonl'));
  for (const body of [{ sessionIds: ['../Alice'] }, { sessionIds: 'x' }, { before: Date.now(), protectSessionIds: [1] }]) assert.equal((await f.request('/api/sessions/delete-batch?tabId=shared', b, body)).status, 400);
  assert.equal((await f.request('/api/state?sessionId=latest', b)).status, 404);
  assert.equal((await f.request(`/api/state?sessionId=${idB}&sessionId=${idA}`, b)).status, 400);
  assert.equal((await f.request('/api/state?sessionId=..%2F..%2Fother', b)).status, 400);
  assert.equal(stateA.interactive.login, undefined);
  for (const route of ['/api/prompt-library', '/api/prompt-config', '/api/session-prompt', '/api/app-prompt', '/api/login', '/api/unknown']) assert.equal((await f.request(route, a)).status, 403, route);
  // Slash text is now literal; attachment boundaries still apply before submission.
  for (const text of ['/secret get key', '/env', '/log /tmp', '/export /tmp/leak', '/model different']) {
    const response = await f.request('/api/submit?tabId=shared', a, { text, attachments: [{ kind: 'file', absolutePath: path.join(f.root, 'outside.txt') }] });
    assert.equal(response.status, 403);
    assert.doesNotMatch((await response.json()).error, /不支持此命令/);
  }
  await f.restart();
  assert.equal((await f.request('/api/state', a)).status, 401);
  const a2 = await f.login('Alice');
  const resumed = await (await f.request(`/api/state?sessionId=${idA}`, a2)).json();
  assert.equal(resumed.session.sessionId, idA);
  assert.equal((await f.request(`/api/state?sessionId=${idB}`, a2)).status, 404);
});

test('memory is authenticated and admin model settings reach existing, new and restored runtimes', async t => {
  const previousEnv = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in previousEnv)) delete process.env[key];
    Object.assign(process.env, previousEnv);
  });
  const f = await fixture(t);
  process.env.NEO_ENV_FILE = path.join(f.root, 'model.env');
  await fs.writeFile(process.env.NEO_ENV_FILE, 'MODEL_PROVIDER=openai\nOPENAI_API_KEY=test-key-only\nOPENAI_MODEL=model-before\n');
  const admin = await f.login('Admin'), alice = await f.login('Alice'), bob = await f.login('Bob');
  for (const route of ['/api/memory', '/api/login', '/api/model-settings']) assert.equal((await f.request(route)).status, 401);
  assert.equal((await f.request('/api/model-settings', alice)).status, 403);
  assert.equal((await f.request('/api/model-settings/apply', alice, {})).status, 403);
  for (const route of ['/api/model-settings/metadata', '/api/model-settings/metadata/usage', '/api/model-settings/metadata/delete', '/api/model-settings/connection', '/api/model-settings/connection/usage', '/api/model-settings/connection/delete', '/api/model-settings/test']) assert.equal((await f.request(route, alice, {})).status, 403);
  const modelSettings = await f.request('/api/model-settings', admin);
  assert.equal(modelSettings.status, 200);
  const archived = await modelSettings.json();
  assert.ok(Array.isArray(archived.connections));
  assert.ok(archived.connections.every(connection => !Object.hasOwn(connection, 'key')));
  for (const cookie of [alice, admin]) assert.equal((await (await f.request('/api/memory', cookie)).json()).current.rss, 123456);
  assert.equal((await f.request('/api/login', alice)).status, 403);
  assert.equal((await f.request('/api/login', alice, { provider: 'openai', values: {} })).status, 403);
  for (const route of ['/api/prompt-config', '/api/cpa-config', '/api/tools/global', '/api/plugins/global']) assert.equal((await f.request(route, alice, {})).status, 403);
  const before = await (await f.request('/api/state?tabId=existing', alice)).json();
  await f.request('/api/state?tabId=existing', bob);
  const form = await (await f.request('/api/login?ownerUsername=missing&sessionId=missing', admin)).json();
  assert.equal(form.envPath, undefined);
  assert.equal(form.values.model, 'model-before');
  const save = model => f.request('/api/login?ownerUsername=missing', admin, { provider: form.provider, values: { ...form.values, model } });
  assert.equal((await (await save('model-after')).json()).ok, true);
  for (const cookie of [alice, bob]) {
    for (const tab of ['existing', 'new']) {
      const state = await (await f.request('/api/state?tabId=' + tab, cookie)).json();
      assert.equal(state.modelSettings.model, 'model-after');
      assert.ok(!JSON.stringify(state).includes('test-key-only'));
    }
  }
  const concurrent = await Promise.all([save('model-second'), save('model-final'), f.request('/api/state?tabId=racing', bob)]);
  assert.ok(concurrent.every(response => response.status === 200));
  assert.equal((await (await f.request('/api/state?tabId=racing', bob)).json()).modelSettings.model, 'model-final');
  await f.restart();
  const nextAlice = await f.login('Alice');
  assert.equal((await (await f.request(`/api/state?sessionId=${before.session.sessionId}`, nextAlice)).json()).modelSettings.model, 'model-final');
  assert.match(await fs.readFile(process.env.NEO_ENV_FILE, 'utf8'), /OPENAI_MODEL=model-final/);
});

test('admin full settings are global; regular users only read shared quota', async t => {
  const previousEnv = { ...process.env };
  t.after(() => { for (const key of Object.keys(process.env)) if (!(key in previousEnv)) delete process.env[key]; Object.assign(process.env, previousEnv); });
  delete process.env.NEO_WEB_PLUGINS;
  const f = await fixture(t, true, {}, true);
  process.env.NEO_SYSTEM_PROMPT_PATH = path.join(f.root, 'system.md');
  const admin = await f.login('Admin'), alice = await f.login('Alice'), bob = await f.login('Bob');
  const globalQuery = '?ownerUsername=missing&sessionId=missing';
  assert.equal((await f.request('/api/cpa-quota')).status, 401);
  assert.deepEqual((await (await f.request('/api/cpa-quota', alice)).json()).quotas, []);
  assert.equal((await (await f.request('/api/cpa-config' + globalQuery, admin, { url: 'http://cpa.test', password: 'test-cpa-secret' })).json()).ok, true);
  await f.request('/api/cpa-config', admin, { url: 'http://cpa.test', preservePassword: true });
  for (const cookie of [alice, bob, admin]) {
    const quota = await (await f.request('/api/cpa-quota' + (cookie === admin ? globalQuery : ''), cookie)).json();
    assert.equal(quota.quotas[0].remainingPercent, 75);
    assert.ok(!JSON.stringify(quota).includes('test-cpa-secret'));
    if (cookie !== admin) assert.equal(quota.config, undefined);
  }
  const prompt = await (await f.request('/api/prompt-config' + globalQuery, admin)).json();
  assert.equal((await (await f.request('/api/prompt-config', admin, { content: 'shared test prompt', revision: prompt.revision })).json()).ok, true);
  assert.equal((await (await f.request('/api/prompt-config', admin)).json()).content, 'shared test prompt');
  await f.request('/api/state?tabId=existing', alice);
  await f.request('/api/state?tabId=existing', bob);
  const tools = await (await f.request('/api/tools' + globalQuery, admin)).json();
  const tool = tools.items.find(item => item.source === 'builtin').name;
  assert.equal((await (await f.request('/api/tools/global' + globalQuery, admin, { overrides: { [tool]: false } })).json()).ok, true);
  for (const cookie of [alice, bob]) for (const tab of ['existing', 'new']) {
    const state = await (await f.request('/api/session-tools?tabId=' + tab, cookie)).json();
    assert.equal(state.items.find(item => item.name === tool).globallyEnabled, false);
  }
  const plugins = await (await f.request('/api/plugins' + globalQuery, admin)).json();
  assert.equal(plugins.locked, false);
  assert.ok(plugins.items.length > 0);
  assert.equal((await (await f.request('/api/plugins/global' + globalQuery, admin, { enabledIds: [] })).json()).restartRequired, false);
  for (const cookie of [admin, alice, bob]) {
    assert.ok((await (await f.request('/api/plugins', cookie)).json()).items.every(item => !item.enabled));
    assert.ok((await (await f.request('/api/session-plugins?tabId=existing', cookie)).json()).items.every(item => !item.globallyEnabled));
  }
  await f.restart();
  const nextAdmin = await f.login('Admin'), nextAlice = await f.login('Alice');
  assert.ok((await (await f.request('/api/plugins', nextAdmin)).json()).items.every(item => !item.enabled));
  const restoredTools = await (await f.request('/api/session-tools', nextAlice)).json();
  assert.equal(restoredTools.items.find(item => item.name === tool).globallyEnabled, false);
});

test('uploads and unfinished chunks are private to their user', async t => {
  const f = await fixture(t), a = await f.login('Alice'), b = await f.login('Bob');
  const uploaded = await (await f.request('/api/uploads?tabId=upload', a, { name: 'private.txt', data: Buffer.from('private file').toString('base64') })).json();
  assert.ok(uploaded.file, JSON.stringify(uploaded));
  assert.equal(await (await f.request(uploaded.file.url, a)).text(), 'private file');
  assert.equal((await f.request(uploaded.file.url, b)).status, 404);
  const chunk = await (await f.request('/api/uploads/chunks', a, { name: 'empty.txt', size: 0 })).json();
  assert.equal((await f.request('/api/uploads/chunks/' + chunk.uploadId, b)).status, 404);
  const completed = await (await f.request('/api/uploads/chunks/' + chunk.uploadId + '/complete', a, {})).json();
  assert.ok(completed.file);
  assert.equal((await f.request('/api/submit?tabId=upload', b, { text: 'test', attachments: [{ kind: 'file', absolutePath: uploaded.file.absolutePath }] })).status, 403);
  assert.equal((await f.request('/api/cwd?path=' + encodeURIComponent(f.root), a)).status, 403);
  for (const endpoint of ['/api/cwd/add', '/api/cwd/remove']) {
    assert.equal((await f.request(endpoint, a, {path:f.root})).status, 403);
  }
  const scope = await (await f.request('/api/cwd/scope', a)).json();
  assert.equal(scope.ok, true); assert.ok(scope.paths.every(item => item.startsWith(f.root)));
});

test('SSE is authenticated and closes on logout', async t => {
  const f = await fixture(t), a = await f.login('Alice');
  const response = await f.request('/events?tabId=events', a);
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.match(Buffer.from(first.value).toString(), /event: sync/);
  await f.request('/api/auth/logout', a, {});
  let ended = false;
  for (let i = 0; i < 10; i++) { const next = await reader.read(); if (next.done) { ended = true; break; } }
  assert.equal(ended, true);
});

test('login attempts are rate limited; secure subpath cookies are configurable', async t => {
  const f = await fixture(t, true, { secureCookie: true, cookiePath: '/neo/' });
  const success = await f.request('/api/auth/login', '', { username: 'Alice', password: 'TestPasswordOnly' });
  assert.match(success.headers.get('set-cookie'), /Path=\/neo\//);
  assert.match(success.headers.get('set-cookie'), /; Secure/);
  for (let i = 0; i < 10; i++) assert.equal((await f.request('/api/auth/login', '', { username: 'missing-' + i, password: 'wrong' })).status, 401);
  assert.equal((await f.request('/api/auth/login', '', { username: 'Alice', password: 'TestPasswordOnly' })).status, 429);
});

test('built-in download mappings use user-owned storage, not globally configured paths', async t => {
  process.env.NEO_WEB_PLUGINS = 'all';
  t.after(() => { process.env.NEO_WEB_PLUGINS = 'none'; delete process.env.NEO_DOWNLOADS_DIR; });
  const f = await fixture(t, true, {}, true);
  process.env.NEO_DOWNLOADS_DIR = path.join(f.root, 'forbidden-shared-downloads');
  const a = await f.login('Alice'), b = await f.login('Bob');
  const source = path.join(f.root, 'download.txt');
  await fs.writeFile(source, 'private download');
  const { DownloadRegistry } = await import('../plugins/downloads/downloads.mjs');
  const registry = new DownloadRegistry({ storageDir: path.join(f.root, 'isolated-users', 'Alice', 'downloads') });
  const entry = await registry.add({ absolutePath: source });
  const download = await f.request('/api/downloads/' + entry.id, a);
  assert.match(download.headers.get('cache-control'), /no-store/);
  assert.equal(download.headers.get('vary'), 'Cookie');
  assert.equal(await download.text(), 'private download');
  assert.equal((await f.request('/api/downloads/' + entry.id, b)).status, 404);
});

test('snapshot filtering never mutates original normal-mode data', () => {
  const original = { interactive: { login: { values: { secret: 'private' } } }, catalog: { envPath: '/secret', commands: [{ name: '/env' }, { name: '/new' }] } };
  const result = sanitizeIsolatedSnapshot(original);
  assert.equal(result.interactive.login, undefined);
  assert.deepEqual(result.catalog.commands, []);
  assert.equal(original.catalog.commands.length, 2);
  assert.equal(original.interactive.login.values.secret, 'private');
});

test('running status and queued image routes retain account authentication and ownership',async t=>{
 const f=await fixture(t), alice=await f.login('Alice'), bob=await f.login('Bob')
 const a=await (await f.request('/api/state?tabId=queue-a',alice)).json()
 const route='/api/queue/images/image_11111111-1111-4111-a111-111111111111'
 assert.equal((await f.request('/api/sessions/running')).status,401)
 assert.equal((await f.request(route)).status,401)
 assert.deepEqual(await (await f.request('/api/sessions/running',alice)).json(),{runningSessionIds:[],liveSessionIds:[a.session.sessionId]})
 assert.deepEqual(await (await f.request('/api/sessions/running',bob)).json(),{runningSessionIds:[],liveSessionIds:[]})
 assert.equal((await f.request(route+'?sessionId='+a.session.sessionId,alice)).status,404)
 assert.equal((await f.request(route+'?sessionId='+a.session.sessionId,bob)).status,404)
})

test('a view bound to a missing session keeps working: list, new and running go to its tab; its own routes say why', async t => {
  const f = await fixture(t), alice = await f.login('Alice'), bob = await f.login('Bob')
  const own = (await (await f.request('/api/state?tabId=owner', bob)).json()).session.sessionId
  for (const missing of ['gone-session-0001', own]) { // never existed, or belongs to someone else
    const q = `tabId=stale-tab&sessionId=${missing}`
    for (const path of ['/api/state', '/api/runtime-context', '/api/session-tools']) {
      const res = await f.request(`${path}?${q}`, alice)
      assert.equal(res.status, 404, path)
      assert.deepEqual(await res.json(), { errorCode: 'SESSION_NOT_FOUND', error: '会话不存在或已被删除' })
    }
    assert.equal((await f.request(`/api/sessions?page=1&pageSize=5&${q}`, alice)).status, 200)
    assert.equal((await f.request(`/api/sessions/running?${q}`, alice)).status, 200)
    const created = await f.request(`/api/sessions/new?${q}`, alice, {})
    assert.equal(created.status, 200)
    assert.notEqual((await created.json()).sessionId, missing)
  }
  // Another user's session is still invisible through the list: the fallback never crosses accounts.
  const list = await (await f.request(`/api/sessions?page=1&pageSize=50&tabId=stale-tab&sessionId=${own}`, alice)).json()
  assert.ok(!list.sessions.some(session => session.sessionId === own))
})


test('history paging uses the authenticated session ownership boundary', async t => {
  const f = await fixture(t), alice = await f.login('Alice'), bob = await f.login('Bob');
  const snapshot = await (await f.request('/api/state?tabId=paging', alice)).json();
  const id = snapshot.session.sessionId;
  const query = new URLSearchParams({ tabId: 'paging', sessionId: id, before: String(snapshot.history.before), epoch: snapshot.history.epoch });
  assert.equal((await f.request('/api/history?' + query)).status, 401);
  assert.equal((await f.request('/api/history?' + query, bob)).status, 404);
  const response = await f.request('/api/history?' + query, alice);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).sessionId, id);
});

test('users rename only their own sessions; an administrator viewing another owner cannot rename', async t => {
  const f = await fixture(t), alice = await f.login('Alice'), bob = await f.login('Bob'), admin = await f.login('Admin');
  const ids = {};
  for (const [username, cookie] of [['Alice', alice], ['Bob', bob]]) {
    ids[username] = (await (await f.request('/api/state?tabId=rename', cookie)).json()).session.sessionId;
    await fs.mkdir(path.join(f.root, 'isolated-users', username, 'sessions', ids[username]), { recursive: true });
    await fs.writeFile(path.join(f.root, 'isolated-users', username, 'sessions', ids[username], 'transcript.jsonl'), JSON.stringify({ type: 'title', sessionId: ids[username], agentId: 'main', title: `${username} auto`, createdAt: new Date().toISOString() }) + '\n');
  }
  const renamed = await f.request('/api/sessions/rename?tabId=rename', alice, { sessionId: ids.Alice, title: ' Alice  named ' });
  assert.equal(renamed.status, 200);
  assert.deepEqual(await renamed.json(), { ok: true, sessionId: ids.Alice, customTitle: 'Alice named' });
  const listed = (await (await f.request('/api/sessions?tabId=rename', alice)).json()).sessions.find(s => s.sessionId === ids.Alice);
  assert.equal(listed.title, 'Alice named');
  assert.equal(listed.customTitle, 'Alice named');
  assert.equal(listed.autoTitle, 'Alice auto');
  assert.equal((await (await f.request('/api/state?tabId=rename', alice)).json()).session.title, 'Alice named', 'the open view shows it at once');
  // Another user cannot rename (or probe) it; read-only administrator viewing cannot either.
  assert.equal((await f.request('/api/sessions/rename?tabId=rename', bob, { sessionId: ids.Alice, title: 'Hijacked' })).status, 404);
  assert.equal((await f.request(`/api/sessions/rename?ownerUsername=Alice&sessionId=${ids.Alice}`, admin, { sessionId: ids.Alice, title: 'Admin edit' })).status, 403);
  assert.equal((await f.request('/api/sessions/rename?ownerUsername=Bob', admin, { sessionId: ids.Bob, title: 'Admin edit' })).status, 403);
  for (const body of [{ sessionId: '../Alice', title: 'x' }, { sessionId: 'latest', title: 'x' }]) assert.equal((await f.request('/api/sessions/rename?tabId=rename', alice, body)).status, 404);
  const admins = (await (await f.request('/api/admin/sessions', admin)).json()).groups;
  assert.equal(admins.find(group => group.user.username === 'Alice').sessions.find(s => s.sessionId === ids.Alice).title, 'Alice named', 'administrators see the name');
  assert.equal(admins.find(group => group.user.username === 'Bob').sessions.find(s => s.sessionId === ids.Bob).title, 'Bob auto');
  // Clearing restores the automatic title.
  assert.equal((await (await f.request('/api/sessions/rename?tabId=rename', alice, { sessionId: ids.Alice, title: '' })).json()).customTitle, null);
  assert.equal((await (await f.request('/api/sessions?tabId=rename', alice)).json()).sessions.find(s => s.sessionId === ids.Alice).title, 'Alice auto');
});

test('a second panel opens a cold butler by id, receives its duty changes and manages it from the owning root', async t => {
  const f = await fixture(t), cookie = await f.login('Alice');
  const { sessionId } = await (await f.request('/api/sessions/new', cookie, { mode: 'butler' })).json();
  await writeButlerMessage(f.root, 'Alice', sessionId); // Only a butler something was sent to outlives a restart.
  await f.restart();
  const alice = await f.login('Alice'), bob = await f.login('Bob');
  const query = `?tabId=beside&sessionId=${sessionId}`;
  const state = await (await f.request('/api/state' + query, alice)).json();
  assert.equal(state.session.mode, 'butler'); assert.equal(state.session.sessionId, sessionId);
  assert.equal(state.supportsButlerEvents, true);
  assert.equal((await f.request('/api/state' + query, bob)).status, 404);
  const controller = new AbortController(); t.after(() => controller.abort());
  const stream = await f.request('/events' + query + '&butlerEvents=1', alice, undefined, { signal: controller.signal });
  const reader = stream.body.getReader();
  async function nextNotice() {
    let received = '';
    while (!received.includes('event: butler.changed')) {
      const { value, done } = await reader.read(); assert.ok(!done);
      received += new TextDecoder().decode(value);
    }
  }
  const deadline = setTimeout(() => controller.abort(), 5000);
  try {
    await nextNotice(); // Initial refresh on (re)connect.
    const { wakeHost } = await import('../../engine/dist/agents/wake-scheduler.js');
    const scheduler = wakeHost(path.join(f.root, 'isolated-users', 'Alice', 'butlers')).scheduler;
    const alarm = scheduler.schedule(sessionId, Date.now() + 60_000, 'Check schedule.');
    await nextNotice();
    scheduler.cancelOwned(alarm.id);
  } finally { clearTimeout(deadline); controller.abort(); }
  assert.equal((await (await f.request('/api/sessions/rename', alice, { sessionId, title: 'Watch' })).json()).ok, true);
  assert.equal((await (await f.request('/api/sessions/flag', alice, { sessionId, flag: 'red' })).json()).ok, true);
  const list = async mode => (await (await f.request(`/api/sessions?mode=${mode}&flag=red&q=Watch`, alice)).json()).sessions;
  assert.deepEqual((await list('butler')).map(item => item.sessionId), [sessionId]);
  assert.deepEqual(await list('normal'), []);
  const preview = async mode => (await (await f.request('/api/sessions/delete-batch', alice, { mode, q: 'Watch', before: Date.now() + 1000, dryRun: true })).json()).matched;
  assert.equal(await preview('butler'), 1); assert.equal(await preview('normal'), 0);
  assert.equal((await (await f.request('/api/sessions/delete', alice, { sessionId })).json()).ok, true);
  assert.deepEqual(await list('butler'), []);
});

test('butler creation, filtered lists and alarm inspection stay inside the owning user router', async t => {
  const f = await fixture(t), alice = await f.login('Alice'), bob = await f.login('Bob');
  const before = (await (await f.request('/api/state?tabId=main', alice)).json()).session.sessionId;
  const result = await f.request('/api/sessions/new?tabId=main', alice, { mode: 'butler' });
  assert.equal(result.status, 200); const { sessionId, mode } = await result.json(); assert.equal(mode, 'butler'); assert.ok(sessionId);
  assert.equal((await (await f.request('/api/state?tabId=main', alice)).json()).session.sessionId, before);
  // Nothing sent yet: the butler holds no place in the list; its first message lists it.
  assert.deepEqual((await (await f.request('/api/sessions?mode=butler', alice)).json()).sessions, []);
  await writeButlerMessage(f.root, 'Alice', sessionId);
  const listed = await (await f.request('/api/sessions?mode=butler', alice)).json(); assert.deepEqual(listed.sessions.map(s => s.sessionId), [sessionId]);
  assert.deepEqual((await (await f.request('/api/sessions?mode=butler', bob)).json()).sessions, []);
  const alarms = '/api/session-wakes?sessionId=' + sessionId;
  assert.deepEqual(await (await f.request(alarms, alice)).json(), { wakes: [], events: [] });
  assert.equal((await f.request(alarms, bob)).status, 404);
  const { wakeHost } = await import('../../engine/dist/agents/wake-scheduler.js');
  const host = wakeHost(path.join(f.root, 'isolated-users', 'Alice', 'butlers'));
  const controller = new AbortController(); t.after(() => controller.abort());
  const stream = await f.request('/api/butler/events?sessionId=' + sessionId, alice, undefined, { signal: controller.signal });
  assert.equal(stream.status, 200); const reader = stream.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /butler.changed/);
  const other = await (await f.request('/api/sessions/new', alice, { mode: 'butler' })).json();
  host.scheduler.schedule(other.sessionId, Date.now() + 90_000, 'Check another session.');
  const change = reader.read();
  assert.equal(await Promise.race([change.then(() => true), new Promise(r => setTimeout(() => r(false), 50))]), false);
  const { butlerTools } = await import('../../engine/dist/tools/builtins/butler-tools.js');
  const { ToolRegistry } = await import('../../engine/dist/tools/registry.js');
  const tools = butlerTools(new ToolRegistry()), ctx = { session: { mode: 'butler', sessionId, sessionDir: path.join(f.root, 'isolated-users', 'Alice', 'butlers', sessionId) } };
  const duty = await tools.get('duty_set').call({ id: 'report', title: 'Report review', status: 'active', cadence: 'Daily', result: 'Ready for review.' }, ctx, {});
  assert.equal(duty.ok, true);
  assert.match(new TextDecoder().decode((await change).value), /butler.changed/);
  const alarm = host.scheduler.schedule(sessionId, Date.now() + 60_000, 'Check the report.');
  const linked = host.scheduler.schedule(sessionId, Date.now() + 120_000, 'Review the report.', 'report');
  const overview = async cookie => (await f.request('/api/butler/overview?sessionId=' + sessionId, cookie)).json();
  const info = await overview(alice); assert.deepEqual(Object.keys(info).sort(), ['attention', 'duties', 'upcoming']); assert.equal(info.upcoming[0].wakeId, alarm.id);
  const item = info.duties[0]; assert.deepEqual(Object.keys(item).sort(), ['alarms', 'cadence', 'history', 'id', 'result', 'status', 'title', 'updatedAt']);
  assert.deepEqual(item.alarms.map(a => a.wakeId), [linked.id]); assert.deepEqual(item.result, { at: item.updatedAt, text: 'Ready for review.' });
  assert.deepEqual(item.history, [item.result]);
  assert.equal(info.upcoming[0].note, alarm.note); assert.equal(info.upcoming.length, 1); assert.deepEqual(info.attention, []);
  assert.equal((await f.request('/api/butler/overview?sessionId=' + sessionId, bob)).status, 404);
  assert.equal((await f.request('/api/butler/cancel', bob, { wakeId: alarm.id })).status, 404);
  const admin = await f.login('Admin'); assert.equal((await f.request('/api/butler/overview?ownerUsername=Alice', admin)).status, 403);
  assert.equal((await f.request('/api/butler/cancel', alice, { wakeId: alarm.id })).status, 200);
  const after = await overview(alice); assert.equal(after.upcoming.length, 0); assert.equal((await (await f.request(alarms, alice)).json()).events.at(-1).status, 'cancelled');
  controller.abort();
});
