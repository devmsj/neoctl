import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';

process.env.NEO_CORE_SOURCE = 'local';
process.env.NEO_WEB_PLUGINS = 'none';
process.env.NEO_EXECUTION_BACKEND = 'local';
const { createWorkspaceRuntimeManager } = await import('../runtime-workspaces.mjs');
const { createWebRuntime, WebRuntimeRouter, handleWebRequest } = await import('../core-runtime.mjs');
const { hashPassword } = await import('../isolation-auth.mjs');
const { createIsolationMode } = await import('../isolation.mjs');

const exists = file => fs.stat(file).then(() => true, () => false);
const tick = () => new Promise(resolve => setTimeout(resolve, 30));
async function eventually(check, message) {
  for (let i = 0; i < 200; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 25)); }
  assert.fail(message);
}
const userMessage = text => ({ id: `m-${Math.random().toString(36).slice(2)}`, role: 'user', blocks: [{ type: 'text', text }], createdAt: new Date().toISOString() });
const workspaceRecords = async file => (await fs.readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line)).filter(entry => entry.type === 'workspace');

async function tempRoot(t, prefix) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const previous = process.env.NEO_MODEL_CONFIG_DIR;
  process.env.NEO_MODEL_CONFIG_DIR = path.join(root, 'model-config');
  t.after(async () => {
    if (previous === undefined) delete process.env.NEO_MODEL_CONFIG_DIR; else process.env.NEO_MODEL_CONFIG_DIR = previous;
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  return root;
}

async function serve(t, handler) {
  const server = http.createServer((req, res) => void handler(req, res));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return async (url, body, cookie = '') => {
    const response = await fetch(base + url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
}

/** One data root (no isolation): the same router + workspace manager wiring as web/server.mjs. */
async function fixture(t, prepare) {
  const root = await tempRoot(t, 'neo-projects-');
  const dirs = { sessions: path.join(root, 'sessions'), workspace: path.join(root, 'workspace'), data: path.join(root, 'data') };
  for (const name of ['p', 'q', 'e', 'r']) { dirs[name] = path.join(root, 'dirs', name); await fs.mkdir(dirs[name], { recursive: true }); }
  await prepare?.(dirs);
  const manager = createWorkspaceRuntimeManager({
    projectRoot: root, workspaceRoot: dirs.workspace, registryFile: path.join(dirs.data, 'session-workspaces.json'),
    projectsFile: path.join(dirs.data, 'projects.json'),
    createRuntime: options => createWebRuntime({ ...options, sessionRootDir: dirs.sessions }),
  });
  const router = new WebRuntimeRouter({ createRuntime: manager.createRuntime, createRepl: manager.createRepl });
  t.after(() => router.closeAlarmDelivery());
  const request = await serve(t, (req, res) => handleWebRequest(req, res, router));
  /** What sending a message leaves behind, without a model: the session's first transcript record. */
  const write = async (sessionId, text = 'hello') => {
    const repl = await router.get({ sessionId });
    repl.runtime.engine.sessionStore.recordMessage(userMessage(text));
    await tick();
  };
  return { root, dirs, router, request, write, registryFile: path.join(dirs.data, 'session-workspaces.json') };
}

async function legacySession(dirs, id, registry, cwd) {
  const folder = path.join(dirs.sessions, id);
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'transcript.jsonl'), JSON.stringify({ type: 'message', sessionId: id, agentId: 'main', message: userMessage(`legacy ${id}`) }) + '\n');
  registry[id] = { cwd, workspacePaths: [cwd], materialized: true, cwdHistory: [cwd] };
}

test('a new session nobody sends anything to leaves nothing on disk; a project session uses the project directory', async t => {
  const f = await fixture(t);
  const created = await f.request('/api/sessions/new?tabId=t1', {});
  assert.equal(created.body.ok, true);
  const state = (await f.request(`/api/state?sessionId=${created.body.sessionId}`)).body;
  assert.equal(path.dirname(state.cwd), f.dirs.workspace, 'a scratch directory is reserved');
  assert.equal(await exists(state.cwd), false, '...but not created');
  // In a project: the unstarted session works elsewhere, so a new one is created in the project itself.
  const inProject = await f.request('/api/sessions/new?tabId=t1', { project: f.dirs.p });
  assert.equal(inProject.body.ok, true);
  assert.notEqual(inProject.body.sessionId, created.body.sessionId);
  const projectState = (await f.request(`/api/state?sessionId=${inProject.body.sessionId}`)).body;
  assert.equal(projectState.cwd, f.dirs.p);
  assert.deepEqual(projectState.workspacePaths, [f.dirs.p]);
  // The unstarted project session is reused for the same project (and by a plain new session, as before).
  assert.equal((await f.request('/api/sessions/new?tabId=t1', { project: f.dirs.p })).body.sessionId, inProject.body.sessionId);
  assert.equal((await f.request('/api/sessions/new?tabId=t1', {})).body.sessionId, inProject.body.sessionId);
  assert.equal((await f.request('/api/sessions/new?tabId=t1', { project: path.join(f.root, 'missing') })).body.errorCode, 'PROJECT_INVALID');
  assert.equal((await f.request('/api/sessions/new?tabId=t1', { project: 'relative/dir' })).body.ok, false);
  await tick();
  assert.deepEqual((await fs.readdir(f.dirs.sessions).catch(() => [])).filter(name => !name.startsWith('.')), [], 'no session folder');
  assert.deepEqual((await f.request('/api/sessions?tabId=t1')).body.sessions, [], 'nothing listed');
  assert.equal(await exists(f.registryFile), false, 'no registry write for unwritten sessions');
  assert.deepEqual((await fs.readdir(f.dirs.workspace).catch(() => [])), [], 'no scratch directory');
  assert.equal(await exists(path.join(f.dirs.data, 'projects.json')), false);
  // The first write records the workspace in the transcript and the registry.
  await f.write(inProject.body.sessionId);
  const records = await workspaceRecords(path.join(f.dirs.sessions, inProject.body.sessionId, 'transcript.jsonl'));
  assert.deepEqual(records.map(entry => [entry.cwd, entry.paths]), [[f.dirs.p, [f.dirs.p]]]);
  const registry = JSON.parse(await fs.readFile(f.registryFile, 'utf8'));
  assert.equal(registry[inProject.body.sessionId].cwd, f.dirs.p);
  assert.deepEqual(await fs.readdir(f.dirs.workspace).catch(() => []), []);
  // Sending a message writes all of it: session folder, transcript, registry entry and the scratch directory.
  assert.equal((await f.request(`/api/submit?sessionId=${created.body.sessionId}`, { text: 'hello' })).body.ok, true);
  const transcript = path.join(f.dirs.sessions, created.body.sessionId, 'transcript.jsonl');
  await eventually(async () => await exists(transcript) && JSON.parse(await fs.readFile(f.registryFile, 'utf8'))[created.body.sessionId], 'the first message writes the session');
  assert.equal(await exists(state.cwd), true, 'the scratch directory exists once used');
  assert.equal(JSON.parse(await fs.readFile(f.registryFile, 'utf8'))[created.body.sessionId].cwd, state.cwd);
  assert.deepEqual((await workspaceRecords(transcript)).map(entry => entry.cwd), [state.cwd]);
});

test('lists group by primary directory with registry fallback, hidden projects and the __none__ filter; projects CRUD', async t => {
  const f = await fixture(t, async dirs => {
    const registry = {};
    await legacySession(dirs, 'legacy-q', registry, dirs.q);
    await legacySession(dirs, 'legacy-scratch', registry, path.join(dirs.workspace, '261201120000'));
    await fs.mkdir(dirs.data, { recursive: true });
    await fs.writeFile(path.join(dirs.data, 'session-workspaces.json'), JSON.stringify(registry));
  });
  const inP = (await f.request('/api/sessions/new?tabId=a', { project: f.dirs.p })).body.sessionId;
  await f.write(inP);
  const scratch = (await f.request('/api/sessions/new?tabId=b', {})).body.sessionId;
  await f.write(scratch);
  // Another session that starts in r and gets an extra path: additional paths never affect grouping.
  const inR = (await f.request('/api/sessions/new?tabId=c', { project: f.dirs.r })).body.sessionId;
  await f.write(inR);
  assert.equal((await f.request(`/api/cwd/add?sessionId=${inR}`, { path: f.dirs.p })).body.ok, true);

  const all = (await f.request('/api/sessions?tabId=a')).body.sessions;
  const byId = Object.fromEntries(all.map(session => [session.sessionId, session]));
  assert.equal(byId[inP].project, f.dirs.p); assert.equal(byId[inP].workspace, f.dirs.p);
  assert.equal(byId[inR].project, f.dirs.r);
  assert.equal(byId['legacy-q'].project, f.dirs.q, 'old sessions fall back to the registry');
  assert.equal(byId['legacy-scratch'].project, null); assert.equal(byId['legacy-scratch'].workspace, path.join(f.dirs.workspace, '261201120000'));
  assert.equal(byId[scratch].project, null);
  assert.equal(path.dirname(byId[scratch].workspace), f.dirs.workspace);

  const ids = async query => (await f.request(`/api/sessions?tabId=a&page=1&pageSize=50&${query}`)).body.sessions.map(session => session.sessionId).sort();
  assert.deepEqual(await ids(`project=${encodeURIComponent(f.dirs.p)}`), [inP]);
  assert.deepEqual(await ids(`project=${encodeURIComponent(f.dirs.q)}`), ['legacy-q']);
  assert.deepEqual(await ids('project=__none__'), ['legacy-scratch', scratch].sort());
  const paged = (await f.request(`/api/sessions?tabId=a&page=1&pageSize=1&project=__none__`)).body;
  assert.equal(paged.total, 2, 'the project filter applies before pagination');
  assert.equal(paged.sessions.length, 1);

  let projects = (await f.request('/api/projects?tabId=a')).body;
  assert.deepEqual(projects.projects.map(project => project.path).sort(), [f.dirs.p, f.dirs.q, f.dirs.r].sort());
  assert.equal(projects.ungroupedCount, 2);
  assert.deepEqual(projects.projects.find(project => project.path === f.dirs.p), { path: f.dirs.p, name: 'p', sessionCount: 1, updatedAt: byId[inP].updatedAt });
  for (let index = 1; index < projects.projects.length; index++) assert.ok(projects.projects[index - 1].updatedAt >= projects.projects[index].updatedAt, 'latest activity first');

  // Hiding: excluded, its sessions count as ungrouped and match __none__ with project null. Files stay.
  assert.deepEqual((await f.request('/api/projects/remove?tabId=a', { path: f.dirs.q })).body, { ok: true });
  projects = (await f.request('/api/projects?tabId=a')).body;
  assert.equal(projects.projects.some(project => project.path === f.dirs.q), false);
  assert.equal(projects.ungroupedCount, 3);
  assert.deepEqual(await ids('project=__none__'), ['legacy-q', 'legacy-scratch', scratch].sort());
  assert.equal((await f.request('/api/sessions?tabId=a')).body.sessions.find(session => session.sessionId === 'legacy-q').project, null);
  assert.equal(await exists(f.dirs.q), true);
  // Saving shows it again; an empty saved project appears with its saved time; names can be set and cleared.
  assert.equal((await f.request('/api/projects?tabId=a', { path: f.dirs.q })).body.project.sessionCount, 1);
  const empty = (await f.request('/api/projects?tabId=a', { path: f.dirs.e, name: '  Empty  ' })).body;
  assert.equal(empty.ok, true);
  assert.equal(empty.project.name, 'Empty'); assert.equal(empty.project.sessionCount, 0); assert.ok(empty.project.updatedAt);
  projects = (await f.request('/api/projects?tabId=a')).body;
  assert.equal(projects.projects[0].path, f.dirs.e, 'just saved: the newest');
  assert.equal((await f.request('/api/projects/rename?tabId=a', { path: f.dirs.p, name: 'Renamed' })).body.project.name, 'Renamed');
  assert.equal((await f.request('/api/projects?tabId=a')).body.projects.find(project => project.path === f.dirs.p).name, 'Renamed');
  assert.equal((await f.request('/api/projects/rename?tabId=a', { path: f.dirs.p, name: '' })).body.project.name, 'p');
  const invalid = (await f.request('/api/projects?tabId=a', { path: path.join(f.root, 'nowhere') })).body;
  assert.equal(invalid.ok, false); assert.equal(invalid.errorCode, 'PROJECT_INVALID'); assert.ok(invalid.error);
  assert.equal((await f.request('/api/projects?tabId=a', { path: 'relative' })).body.ok, false);
  const saved = JSON.parse(await fs.readFile(path.join(f.dirs.data, 'projects.json'), 'utf8'));
  assert.equal(saved.version, 1);
  // Remove (hide) then re-add ("undo"): the saved name comes back and so do the project's sessions.
  assert.equal((await f.request('/api/projects/rename?tabId=a', { path: f.dirs.p, name: 'Named' })).body.ok, true);
  assert.deepEqual((await f.request('/api/projects/remove?tabId=a', { path: f.dirs.p })).body, { ok: true });
  assert.equal((await f.request('/api/projects?tabId=a')).body.projects.some(project => project.path === f.dirs.p), false, 'sessions in it do not bring it back');
  assert.ok((await ids('project=__none__')).includes(inP));
  const state = (await f.request(`/api/state?sessionId=${inP}`)).body;
  assert.equal(state.cwd, f.dirs.p, 'hiding never changes the sessions');
  const readded = (await f.request('/api/projects?tabId=a', { path: f.dirs.p })).body;
  assert.equal(readded.project.name, 'Named');
  assert.equal(readded.project.sessionCount, 1);
  assert.deepEqual(await ids(`project=${encodeURIComponent(f.dirs.p)}`), [inP]);
  assert.equal((await f.request('/api/projects?tabId=a', { path: f.dirs.p, name: 'New name' })).body.project.name, 'New name', 'a given name wins');
  // Butler lists stay as they were (no project fields).
  assert.deepEqual((await f.request('/api/sessions?tabId=a&mode=butler')).body.sessions, []);
});

test('moving sessions: loaded or not, into projects and out of them; a running session switches once idle', async t => {
  const f = await fixture(t, async dirs => {
    const registry = {};
    await legacySession(dirs, 'cold', registry, dirs.q);
    await fs.mkdir(dirs.data, { recursive: true });
    await fs.writeFile(path.join(dirs.data, 'session-workspaces.json'), JSON.stringify(registry));
  });
  const live = (await f.request('/api/sessions/new?tabId=a', { project: f.dirs.p })).body.sessionId;
  await f.write(live);
  assert.equal((await f.request(`/api/cwd/add?sessionId=${live}`, { path: f.dirs.r })).body.ok, true);
  const transcript = id => path.join(f.dirs.sessions, id, 'transcript.jsonl');
  const projectOf = async id => (await f.request('/api/sessions?tabId=a')).body.sessions.find(session => session.sessionId === id).project;

  const moved = (await f.request('/api/sessions/move?tabId=a', { sessionId: live, project: f.dirs.e })).body;
  assert.deepEqual(moved, { ok: true, sessionId: live, project: f.dirs.e });
  let state = (await f.request(`/api/state?sessionId=${live}`)).body;
  assert.equal(state.cwd, f.dirs.e);
  assert.deepEqual(state.workspacePaths, [f.dirs.e, f.dirs.r], 'other paths stay; the old primary is replaced');
  assert.equal(await projectOf(live), f.dirs.e);

  // A session nobody has open is loaded for the move.
  assert.deepEqual((await f.request('/api/sessions/move?tabId=a', { sessionId: 'cold', project: f.dirs.p })).body, { ok: true, sessionId: 'cold', project: f.dirs.p });
  assert.equal(await projectOf('cold'), f.dirs.p);
  assert.deepEqual((await workspaceRecords(transcript('cold'))).map(entry => entry.cwd), [f.dirs.p]);
  assert.equal(JSON.parse(await fs.readFile(f.registryFile, 'utf8')).cold.cwd, f.dirs.p);

  // Out of the project: a fresh scratch directory, reserved but created only when needed.
  const out = (await f.request('/api/sessions/move?tabId=a', { sessionId: live, project: null })).body;
  assert.deepEqual(out, { ok: true, sessionId: live, project: null });
  state = (await f.request(`/api/state?sessionId=${live}`)).body;
  assert.equal(path.dirname(state.cwd), f.dirs.workspace);
  assert.match(path.basename(state.cwd), /^\d{12}$/);
  assert.deepEqual(state.workspacePaths, [state.cwd, f.dirs.r]);
  assert.equal(await exists(state.cwd), false);
  assert.equal(await projectOf(live), null);
  assert.equal(JSON.parse(await fs.readFile(f.registryFile, 'utf8'))[live].materialized, false);
  assert.deepEqual((await workspaceRecords(transcript(live))).map(entry => entry.cwd), [f.dirs.p, f.dirs.p, f.dirs.e, state.cwd], 'every change is a new record');
  // Back in: the same session can move again and again.
  assert.equal((await f.request('/api/sessions/move?tabId=a', { sessionId: live, project: f.dirs.p })).body.ok, true);
  assert.equal(await projectOf(live), f.dirs.p);

  // Never refused while running: the move is recorded and listed at once; the running turn keeps its directory and
  // the switch happens when the session is idle. The latest recorded move wins.
  const repl = await f.router.get({ sessionId: live });
  const pendingOf = async () => JSON.parse(await fs.readFile(f.registryFile, 'utf8'))[live].pendingMove;
  const settle = async expected => { for (let i = 0; i < 100 && (repl.snapshot().cwd !== expected || await pendingOf()); i++) { repl.broadcastSync(); await new Promise(resolve => setTimeout(resolve, 20)); } };
  repl.busy = true;
  assert.deepEqual((await f.request('/api/sessions/move?tabId=a', { sessionId: live, project: f.dirs.q })).body, { ok: true, sessionId: live, project: f.dirs.q });
  assert.equal(await projectOf(live), f.dirs.q, 'listed in the new project before the switch');
  assert.equal(repl.snapshot().cwd, f.dirs.p, 'the running turn keeps its directory');
  repl.broadcastSync(); await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(repl.snapshot().cwd, f.dirs.p, 'nothing switches while it runs');
  repl.busy = false;
  await settle(f.dirs.q);
  assert.equal(repl.snapshot().cwd, f.dirs.q, 'idle: the recorded move is applied');
  assert.equal(await pendingOf(), undefined);
  repl.busy = true;
  assert.equal((await f.request('/api/sessions/move?tabId=a', { sessionId: live, project: null })).body.ok, true);
  assert.equal(await projectOf(live), null);
  assert.equal((await f.request('/api/sessions/move?tabId=a', { sessionId: live, project: f.dirs.p })).body.ok, true);
  repl.busy = false;
  await settle(f.dirs.p);
  assert.equal(repl.snapshot().cwd, f.dirs.p);
  assert.equal(await projectOf(live), f.dirs.p);
  // Unknown sessions and bad input are refused.
  assert.equal((await f.request('/api/sessions/move?tabId=a', { sessionId: 'no-such-session', project: f.dirs.q })).body.errorCode, 'SESSION_NOT_FOUND');
  assert.equal((await f.request('/api/sessions/move?tabId=a', { sessionId: live })).body.errorCode, 'INVALID_REQUEST');
  assert.equal((await f.request('/api/sessions/move?tabId=a', { sessionId: live, project: path.join(f.root, 'missing') })).body.errorCode, 'PROJECT_INVALID');
});

test('a move recorded before a restart is listed at once and applied before the first turn after it', async t => {
  const f = await fixture(t, async dirs => {
    const registry = {};
    await legacySession(dirs, 'r1', registry, dirs.p);
    registry.r1.pendingMove = { project: dirs.q };
    await fs.mkdir(dirs.data, { recursive: true });
    await fs.writeFile(path.join(dirs.data, 'session-workspaces.json'), JSON.stringify(registry));
  });
  const listed = (await f.request('/api/sessions?tabId=a')).body.sessions.find(session => session.sessionId === 'r1');
  assert.equal(listed.project, f.dirs.q, 'listed in the recorded project before the session loads');
  const repl = await f.router.get({ sessionId: 'r1' });
  assert.equal(repl.snapshot().cwd, f.dirs.p, 'loaded where it was');
  // What submit runs before starting a turn, even when no sync has happened yet.
  await repl.applyPendingMoveBeforeTurn();
  assert.equal(repl.snapshot().cwd, f.dirs.q);
  assert.equal(JSON.parse(await fs.readFile(f.registryFile, 'utf8')).r1.pendingMove, undefined);
  assert.deepEqual((await workspaceRecords(path.join(f.dirs.sessions, 'r1', 'transcript.jsonl'))).map(entry => entry.cwd).at(-1), f.dirs.q);
});

test('isolation: projects belong to one user; project paths follow the workspace rules; moves stay owned', async t => {
  const root = await tempRoot(t, 'neo-projects-iso-');
  const configFile = path.join(root, 'isolation.json');
  const passwordHash = await hashPassword('TestPasswordOnly');
  await fs.writeFile(configFile, JSON.stringify({ enabled: true, users: [{ username: 'Alice', passwordHash }, { username: 'Bob', passwordHash }, { username: 'Admin', passwordHash, role: 'admin' }] }));
  const mode = await createIsolationMode({ dataRoot: root, workspaceRoot: path.join(root, 'work'), pluginDir: path.join(root, 'no-plugins'), configFile, memoryState: () => ({ current: null, history: [] }) });
  t.after(() => mode.close());
  const request = await serve(t, async (req, res) => { if (!await mode.route(req, res, new URL(req.url, 'http://localhost'))) { res.writeHead(204); res.end(); } });
  const cookie = {};
  for (const username of ['Alice', 'Bob', 'Admin']) {
    const result = await request('/api/auth/login', { username, password: 'TestPasswordOnly' });
    assert.equal(result.status, 200);
    cookie[username] = result.cookie;
  }
  const aliceWork = path.join(root, 'work', 'users', 'Alice');
  const aliceSessions = path.join(root, 'isolated-users', 'Alice', 'sessions');
  const aliceRegistry = path.join(root, 'isolated-users', 'Alice', 'workspaces.json');
  // A new tab's session that receives nothing leaves nothing: no session folder, transcript, registry or scratch dir.
  const opened = (await request('/api/state?tabId=fresh', undefined, cookie.Alice)).body;
  const freshId = opened.session.sessionId;
  assert.equal(await exists(path.join(aliceSessions, freshId)), false);
  assert.equal(await exists(aliceRegistry), false);
  assert.equal(await exists(opened.cwd), false);
  assert.equal((await request('/api/sessions/rename?tabId=fresh', { sessionId: freshId, title: 'Named early' }, cookie.Alice)).body.ok, true, 'a new session can be renamed');
  assert.equal(await exists(path.join(aliceSessions, freshId)), false);
  assert.deepEqual((await request('/api/sessions?tabId=fresh', undefined, cookie.Alice)).body.sessions, [], 'a title alone does not list it');
  assert.equal((await request('/api/submit?tabId=fresh', { text: 'hello' }, cookie.Alice)).body.ok, true);
  await eventually(async () => await exists(path.join(aliceSessions, freshId, 'transcript.jsonl')) && await exists(aliceRegistry), 'the first message writes the session');
  assert.equal(await exists(opened.cwd), true);
  assert.equal(JSON.parse(await fs.readFile(aliceRegistry, 'utf8'))[freshId].cwd, opened.cwd);
  await eventually(async () => (await request('/api/sessions?tabId=fresh', undefined, cookie.Alice)).body.sessions.some(session => session.sessionId === freshId && session.title === 'Named early'), 'listed with its title once written');
  // Pins belong to their owner: another user cannot pin it, an administrator's view of Alice is read-only.
  assert.equal((await request('/api/sessions/pin?tabId=b', { sessionId: freshId, pinned: true }, cookie.Bob)).status, 404);
  assert.equal((await request('/api/sessions/pin?tabId=x&ownerUsername=Alice', { sessionId: freshId, pinned: true }, cookie.Admin)).status, 403);
  assert.deepEqual((await request('/api/sessions/pin?tabId=fresh', { sessionId: freshId, pinned: true }, cookie.Alice)).body, { ok: true, sessionId: freshId, pinned: true });
  assert.equal((await request('/api/sessions?tabId=fresh', undefined, cookie.Alice)).body.sessions.find(session => session.sessionId === freshId).pinned, true);
  assert.equal((await request(`/api/sessions?tabId=x&ownerUsername=Alice`, undefined, cookie.Admin)).body.sessions.find(session => session.sessionId === freshId).pinned, true, 'an administrator sees it read-only');
  assert.equal(await exists(path.join(aliceSessions, '.neo-session-pins.json')), true);
  assert.equal(await exists(path.join(root, 'isolated-users', 'Bob', 'sessions', '.neo-session-pins.json')), false);
  const [one, two] = [path.join(aliceWork, 'one'), path.join(aliceWork, 'two')];
  await fs.mkdir(one, { recursive: true }); await fs.mkdir(two, { recursive: true });
  const outside = path.join(root, 'outside'); await fs.mkdir(outside);

  // Alice's projects: saved beside her data, never visible to Bob.
  const saved = await request('/api/projects?tabId=a', { path: one, name: 'One' }, cookie.Alice);
  assert.equal(saved.body.ok, true);
  assert.deepEqual((await request('/api/projects?tabId=a', undefined, cookie.Alice)).body.projects.map(project => project.name), ['One']);
  assert.deepEqual((await request('/api/projects?tabId=b', undefined, cookie.Bob)).body, { projects: [], ungroupedCount: 0 });
  assert.equal(await exists(path.join(root, 'isolated-users', 'Alice', 'projects.json')), true);
  assert.equal(await exists(path.join(root, 'isolated-users', 'Bob', 'projects.json')), false);
  // Paths outside the user's workspace are refused like the workspace picker refuses them.
  assert.equal((await request('/api/projects?tabId=b', { path: one }, cookie.Bob)).status, 403);
  assert.equal((await request('/api/projects?tabId=a', { path: outside }, cookie.Alice)).status, 403);
  assert.equal((await request('/api/sessions/new?tabId=a', { project: outside }, cookie.Alice)).status, 403);
  // An administrator's view of Alice is read-only for her projects.
  assert.equal((await request('/api/projects/rename?tabId=x&ownerUsername=Alice', { path: one, name: 'Mine' }, cookie.Admin)).status, 403);

  // New in a project, move between projects (a live, unwritten session is owned), move out, never by another user.
  const created = (await request('/api/sessions/new?tabId=a', { project: one }, cookie.Alice)).body;
  assert.equal(created.ok, true);
  assert.equal((await request(`/api/state?tabId=a`, undefined, cookie.Alice)).body.cwd, one);
  const moved = (await request('/api/sessions/move?tabId=a', { sessionId: created.sessionId, project: two }, cookie.Alice)).body;
  assert.deepEqual(moved, { ok: true, sessionId: created.sessionId, project: two });
  assert.equal((await request('/api/sessions/move?tabId=a', { sessionId: created.sessionId, project: outside }, cookie.Alice)).status, 403);
  assert.equal((await request('/api/sessions/move?tabId=b', { sessionId: created.sessionId, project: null }, cookie.Bob)).status, 404);
  const out = (await request('/api/sessions/move?tabId=a', { sessionId: created.sessionId, project: null }, cookie.Alice)).body;
  assert.deepEqual(out, { ok: true, sessionId: created.sessionId, project: null });
  const state = (await request(`/api/state?tabId=a`, undefined, cookie.Alice)).body;
  assert.equal(path.dirname(state.cwd), aliceWork, "the scratch directory is in Alice's workspace");
  assert.equal(await exists(state.cwd), false);
  // Nothing was sent: no session folder and no registry entry.
  assert.equal(JSON.parse(await fs.readFile(aliceRegistry, 'utf8'))[created.sessionId], undefined);
  assert.equal(await exists(path.join(aliceSessions, created.sessionId)), false);
});

test('pinned sessions come first before pagination, in every list; pins never touch transcripts and go with deletion', async t => {
  const f = await fixture(t);
  const ids = [];
  for (const [index, project] of [f.dirs.p, f.dirs.p, null, null].entries()) {
    const created = (await f.request(`/api/sessions/new?tabId=pin${index}`, project ? { project } : {})).body.sessionId;
    await f.write(created, `message ${index}`);
    // Oldest first: session 0 is the least recently active.
    const time = new Date(Date.now() - (10 - index) * 86_400_000);
    await fs.utimes(path.join(f.dirs.sessions, created, 'transcript.jsonl'), time, time);
    ids.push(created);
  }
  const transcript = id => path.join(f.dirs.sessions, id, 'transcript.jsonl');
  const before = await fs.stat(transcript(ids[0]));
  assert.deepEqual((await f.request('/api/sessions/pin?tabId=pin0', { sessionId: ids[0], pinned: true })).body, { ok: true, sessionId: ids[0], pinned: true });
  assert.deepEqual((await f.request('/api/sessions/pin?tabId=pin0', { sessionId: ids[2], pinned: true })).body, { ok: true, sessionId: ids[2], pinned: true });
  const after = await fs.stat(transcript(ids[0]));
  assert.equal(after.mtimeMs, before.mtimeMs); assert.equal(after.size, before.size, 'no transcript write');
  const saved = JSON.parse(await fs.readFile(path.join(f.dirs.sessions, '.neo-session-pins.json'), 'utf8'));
  assert.ok(!Number.isNaN(Date.parse(saved.pins[ids[0]])), 'pinnedAt is stored');

  const page = async query => (await f.request(`/api/sessions?tabId=pin0&${query}`)).body;
  const first = await page('page=1&pageSize=2');
  assert.deepEqual(first.sessions.map(s => s.sessionId), [ids[2], ids[0]], 'pinned rows lead page 1 even when old');
  assert.deepEqual(first.sessions.map(s => s.pinned), [true, true]);
  assert.deepEqual((await page('page=2&pageSize=2')).sessions.map(s => s.sessionId), [ids[3], ids[1]]);
  assert.equal((await page('page=2&pageSize=2')).sessions.some(s => 'pinned' in s), false);
  assert.deepEqual((await page('')).sessions.map(s => s.sessionId), [ids[2], ids[0], ids[3], ids[1]], 'the unpaged list has the same order');
  assert.deepEqual((await page(`page=1&pageSize=1&project=${encodeURIComponent(f.dirs.p)}`)).sessions.map(s => s.sessionId), [ids[0]], 'inside a project pinned first');
  assert.deepEqual((await page('page=1&pageSize=10&project=__none__')).sessions.map(s => s.sessionId), [ids[2], ids[3]]);
  assert.deepEqual((await page(`page=1&pageSize=10&q=${ids[1]}`)).sessions.map(s => s.sessionId), [ids[1]], 'search still filters');
  assert.equal((await f.request('/api/sessions/flag?tabId=pin0', { sessionId: ids[3], flag: 'red' })).body.ok, true);
  assert.deepEqual((await page('page=1&pageSize=10&flag=any')).sessions.map(s => s.sessionId), [ids[3]], 'flag filters still apply');

  assert.deepEqual((await f.request('/api/sessions/pin?tabId=pin0', { sessionId: ids[2], pinned: false })).body, { ok: true, sessionId: ids[2], pinned: false });
  assert.deepEqual((await page('page=1&pageSize=2')).sessions.map(s => s.sessionId), [ids[0], ids[3]]);
  assert.equal((await f.request('/api/sessions/pin?tabId=pin0', { sessionId: 'no-such-session', pinned: true })).body.errorCode, 'SESSION_NOT_FOUND');
  assert.equal((await f.request('/api/sessions/pin?tabId=pin0', { sessionId: ids[1], pinned: 'yes' })).body.errorCode, 'INVALID_REQUEST');
  // Deleting a pinned session drops its pin.
  assert.equal((await f.request('/api/sessions/delete?tabId=pin3', { sessionId: ids[0] })).body.ok, true);
  assert.equal(Object.hasOwn(JSON.parse(await fs.readFile(path.join(f.dirs.sessions, '.neo-session-pins.json'), 'utf8')).pins, ids[0]), false);
});
