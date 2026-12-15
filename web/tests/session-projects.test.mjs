import assert from 'node:assert/strict'
import { test } from 'node:test'
import { authState } from '../src/auth-state.mjs'
import { PROJECT_NONE, loadOpenProjects, projectBaseName, projectDropTarget, saveOpenProjects } from '../src/session-projects.mjs'
import { pickDirectory } from '../src/directory-picker.mjs'
import { createProjectApi } from '../src/project-api.mjs'

function memoryStorage() {
  const values = new Map()
  return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) }
}

test('a project is named after its folder by default', () => {
  assert.equal(projectBaseName('C:\\work\\neoctl\\'), 'neoctl')
  assert.equal(projectBaseName('/srv/app/'), 'app')
  assert.equal(projectBaseName('/'), '/')
  assert.equal(projectBaseName(''), '')
})

test('open folders are kept per user', () => {
  const storage = memoryStorage()
  const saved = { isolation: authState.isolation, user: authState.user }
  try {
    saveOpenProjects(['C:\\a', 'C:\\a', 'D:\\b'], storage)
    assert.deepEqual(loadOpenProjects(storage), ['C:\\a', 'D:\\b'])
    Object.assign(authState, { isolation: true, user: { username: 'alice' } })
    assert.deepEqual(loadOpenProjects(storage), [], 'another user does not inherit them')
    saveOpenProjects(['E:\\c'], storage)
    assert.deepEqual(loadOpenProjects(storage), ['E:\\c'])
    saveOpenProjects([], storage)
    assert.deepEqual(loadOpenProjects(storage), [])
    Object.assign(authState, saved)
    assert.deepEqual(loadOpenProjects(storage), ['C:\\a', 'D:\\b'])
    storage.setItem([...storage.values.keys()][0], '{nonsense')
    assert.deepEqual(loadOpenProjects(storage), [])
    assert.deepEqual(loadOpenProjects({ getItem() { throw new Error('denied') } }), [])
  } finally { Object.assign(authState, saved) }
})

test('a dragged session lands on another folder, or in the ungrouped area when it is in a project', () => {
  const at = (attributes) => ({ closest: selector => {
    if (selector === '[data-drop-project]' && attributes.project) return { dataset: { dropProject: attributes.project } }
    if (selector === '[data-drop-loose]' && attributes.loose) return {}
    return null
  } })
  assert.equal(projectDropTarget(at({ project: 'C:\\a' }), null), 'C:\\a')
  assert.equal(projectDropTarget(at({ project: 'C:\\a' }), 'D:\\b'), 'C:\\a')
  assert.equal(projectDropTarget(at({ project: 'C:\\a' }), 'C:\\a'), '', 'not its own folder')
  assert.equal(projectDropTarget(at({ loose: true }), 'C:\\a'), PROJECT_NONE)
  assert.equal(projectDropTarget(at({ loose: true }), null), '', 'already ungrouped')
  assert.equal(projectDropTarget(at({}), 'C:\\a'), '')
  assert.equal(projectDropTarget(null, 'C:\\a'), '')
})

test('the project client speaks the runtime API and normalizes what it returns', async () => {
  const calls = []
  const api = createProjectApi({
    get: async path => { calls.push(['GET', path]); return { projects: [{ path: 'D:\\a', name: 'A', sessionCount: '2' }, { name: 'no path' }], ungroupedCount: 3 } },
    post: async (path, body) => {
      calls.push(['POST', path, body])
      if (path === '/api/sessions/move') return { ok: true, sessionId: 'moved', project: body.project }
      return { ok: true, project: { path: body.path, name: body.name || 'b', sessionCount: 0 } }
    },
  })
  assert.deepEqual(await api.list(), { projects: [{ path: 'D:\\a', name: 'A', sessionCount: 2, updatedAt: null }], ungroupedCount: 3 })
  assert.equal((await api.create({ path: 'D:\\b', name: '  ' })).name, 'b')
  assert.deepEqual(calls.at(-1), ['POST', '/api/projects', { path: 'D:\\b' }], 'a blank name is left to the server')
  await api.create({ path: 'D:\\b', name: ' 乙 ' })
  assert.deepEqual(calls.at(-1)[2], { path: 'D:\\b', name: '乙' })
  assert.equal((await api.rename('D:\\a', '甲')).name, '甲')
  assert.deepEqual(calls.at(-1), ['POST', '/api/projects/rename', { path: 'D:\\a', name: '甲' }])
  assert.equal(await api.remove('D:\\a'), true)
  assert.deepEqual(calls.at(-1), ['POST', '/api/projects/remove', { path: 'D:\\a' }])
  assert.deepEqual(await api.move('s1', 'D:\\a'), { sessionId: 'moved', project: 'D:\\a' })
  assert.deepEqual(calls.at(-1), ['POST', '/api/sessions/move', { sessionId: 's1', project: 'D:\\a' }])
  assert.deepEqual(await api.move('s1', null), { sessionId: 'moved', project: null })
  assert.deepEqual(calls.at(-1)[2], { sessionId: 's1', project: null })
  const old = createProjectApi({ get: async () => ({}), post: async () => { throw new Error('运行中的会话不能移动') } })
  assert.equal(await old.list(), null, 'a runtime without projects')
  await assert.rejects(old.move('s1', 'D:\\a'), /运行中的会话不能移动/)
})

test('folders come from the desktop dialog in the shell and from the fallback on the web', async () => {
  const calls = []
  const desktop = { __TAURI__: { core: { invoke: async (command, args) => { calls.push([command, args]); return calls.length === 1 ? 'D:\\work\\app' : null } } } }
  let fallbacks = 0
  const fallback = async () => { fallbacks++; return ' /srv/web ' }
  assert.equal(await pickDirectory({ title: '选择', defaultPath: 'D:\\work', fallback, scope: desktop }), 'D:\\work\\app')
  assert.deepEqual(calls[0], ['plugin:local-resources|pick_directory', { title: '选择', defaultPath: 'D:\\work' }])
  assert.equal(await pickDirectory({ fallback, scope: desktop }), null, 'cancelled')
  assert.deepEqual(calls[1][1], { title: null, defaultPath: null })
  assert.equal(fallbacks, 0, 'the desktop never opens the web picker')
  assert.equal(await pickDirectory({ fallback, scope: {} }), '/srv/web')
  assert.equal(await pickDirectory({ fallback: () => null, scope: {} }), null)
  assert.equal(await pickDirectory({ scope: {} }), null)
  await assert.rejects(pickDirectory({ scope: { __TAURI__: { core: { invoke: async () => { throw new Error('denied') } } } } }), /denied/)
})

test('an older desktop shell without pick_directory falls back to the in-app picker', async () => {
  const acl = 'Command plugin:local-resources|pick_directory not allowed by ACL'
  const old = { __TAURI__: { core: { invoke: async () => { throw acl } } } }
  assert.equal(await pickDirectory({ fallback: () => 'D:\\work', scope: old }), 'D:\\work')
  await assert.rejects(pickDirectory({ scope: old }), /not allowed by ACL/, 'no fallback: the error still surfaces')
  const broken = { __TAURI__: { core: { invoke: async () => { throw new Error('dialog failed') } } } }
  await assert.rejects(pickDirectory({ fallback: () => 'D:\\work', scope: broken }), /dialog failed/, 'other failures are not hidden')
})
