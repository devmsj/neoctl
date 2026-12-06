import test from 'node:test'
import assert from 'node:assert/strict'
import { SESSION_TITLE_MAX_LENGTH, autoTitleOf, createRenameChannel, createSessionTitleSync, editableTitleOf, normalizeTitleInput, renameIntent, renamePlaceholder, titleFieldsWith } from '../src/session-rename.mjs'
import { sessionTitleOf } from '../src/session-title.mjs'

test('input is one trimmed line of at most the core limit', () => {
  assert.equal(normalizeTitleInput('  a \n b\t\tc  '), 'a b c')
  assert.equal(normalizeTitleInput(null), '')
  assert.equal([...normalizeTitleInput('名'.repeat(SESSION_TITLE_MAX_LENGTH + 5))].length, SESSION_TITLE_MAX_LENGTH)
  // Characters, not UTF-16 units: emoji count once.
  assert.equal(normalizeTitleInput('😀'.repeat(SESSION_TITLE_MAX_LENGTH)), '😀'.repeat(SESSION_TITLE_MAX_LENGTH))
})

test('shown titles: custom titles are kept exactly, automatic ones are cleaned', () => {
  assert.equal(sessionTitleOf({ title: '设计评审', customTitle: '设计评审' }), '设计评审')
  assert.equal(sessionTitleOf({ title: '设计评审' }), '评审')
  assert.equal(sessionTitleOf({ title: 'neo' }), '')
  assert.equal(sessionTitleOf(null), '')
  assert.equal(autoTitleOf({ title: 'Mine', customTitle: 'Mine', autoTitle: 'Auto' }), 'Auto')
  assert.equal(autoTitleOf({ title: 'Auto' }), 'Auto')
  assert.equal(editableTitleOf({ title: 'Mine', customTitle: 'Mine', autoTitle: 'Auto' }), 'Mine')
  assert.equal(editableTitleOf({ title: 'Auto' }), 'Auto')
  assert.equal(renamePlaceholder({ title: 'Mine', customTitle: 'Mine', autoTitle: 'Auto' }), '留空恢复为“Auto”')
  assert.equal(renamePlaceholder({}), '留空恢复自动标题')
  assert.deepEqual(titleFieldsWith({ title: 'Auto' }, 'Mine'), { title: 'Mine', customTitle: 'Mine', autoTitle: 'Auto' })
  assert.deepEqual(titleFieldsWith({ title: 'Mine', customTitle: 'Mine', autoTitle: 'Auto' }, null), { title: 'Auto', customTitle: undefined, autoTitle: undefined })
  assert.deepEqual(titleFieldsWith({ title: 'Mine', customTitle: 'Mine' }, 'Other'), { title: 'Other', customTitle: 'Other', autoTitle: undefined })
  assert.deepEqual(titleFieldsWith(null, null), { title: '', customTitle: undefined, autoTitle: undefined })
})

test('finishing an edit: unchanged is nothing, empty restores the automatic title, text renames', () => {
  const auto = { sessionId: 's', title: 'Auto' }
  const named = { sessionId: 's', title: 'Mine', customTitle: 'Mine', autoTitle: 'Auto' }
  assert.deepEqual(renameIntent(auto, 'Auto'), { action: 'none' }, 'an untouched automatic title is not pinned')
  assert.deepEqual(renameIntent(auto, ' Auto '), { action: 'none' })
  assert.deepEqual(renameIntent(auto, ''), { action: 'none' }, 'nothing to restore')
  assert.deepEqual(renameIntent(auto, 'New'), { action: 'rename', title: 'New' })
  assert.deepEqual(renameIntent(named, 'Mine'), { action: 'none' })
  assert.deepEqual(renameIntent(named, '   '), { action: 'rename', title: null })
  assert.deepEqual(renameIntent(named, 'Auto'), { action: 'rename', title: 'Auto' }, 'typing the automatic text pins it')
  assert.deepEqual(renameIntent({ sessionId: 's' }, 'First'), { action: 'rename', title: 'First' })
})

test('a rename shows at once, survives stale list pages and yields to newer ones', async () => {
  const titles = {}, writes = []
  let release, clock = 100
  const sync = createSessionTitleSync({ titles, now: () => clock, write: (id, title) => { writes.push([id, title]); return new Promise(resolve => { release = () => resolve({ ok: true, sessionId: id, customTitle: title }) }) } })
  const row = { sessionId: 's', title: 'Auto' }
  const pending = sync.rename('s', 'Mine')
  assert.equal(sync.busy('s'), true)
  assert.deepEqual(sync.apply(row), { sessionId: 's', title: 'Mine', customTitle: 'Mine', autoTitle: 'Auto' })
  sync.receive('s', 999) // a page arriving while the write is in flight never wins
  assert.equal(sync.apply(row).title, 'Mine')
  release(); assert.equal(await pending, 'Mine')
  assert.deepEqual(writes, [['s', 'Mine']])
  sync.receive('s', 50) // requested before the rename was confirmed: stale
  assert.equal(sync.apply(row).title, 'Mine')
  sync.receive('s', 150) // requested afterwards: the server's row is the truth
  assert.equal(sync.apply(row), row)
  // Clearing shows the automatic title again, from either shape of row.
  clock = 200
  const clearing = sync.rename('s', null); release(); await clearing
  assert.deepEqual(sync.apply({ sessionId: 's', title: 'Mine', customTitle: 'Mine', autoTitle: 'Auto' }), { sessionId: 's', title: 'Auto', customTitle: undefined, autoTitle: undefined })
  assert.equal(sync.apply({ sessionId: 's', title: 'Auto' }).title, 'Auto')
  assert.equal(sync.apply(null), null)
})

test('a failed rename restores what was shown and reports the error', async () => {
  const titles = {}, errors = []
  const sync = createSessionTitleSync({ titles, onError: error => errors.push(error.message), write: async () => { throw new Error('denied') } })
  await assert.rejects(sync.rename('s', 'Mine'), /denied/)
  assert.deepEqual(titles, {})
  assert.deepEqual(errors, ['denied'])
  assert.equal(sync.busy('s'), false)
  await assert.rejects(sync.rename('', 'x'), /sessionId/)
})

test('other windows hear of renames through a broadcast channel when there is one', () => {
  const sent = []
  class FakeChannel { constructor(name) { this.name = name; FakeChannel.last = this } postMessage(data) { sent.push([this.name, data]) } close() { this.closed = true } }
  const heard = []
  const channel = createRenameChannel(data => heard.push(data), FakeChannel)
  channel.post('s', 'Mine'); channel.post('t', undefined)
  assert.deepEqual(sent, [['neo-session-titles', { sessionId: 's', customTitle: 'Mine' }], ['neo-session-titles', { sessionId: 't', customTitle: null }]])
  FakeChannel.last.onmessage({ data: { sessionId: 's', customTitle: 'Mine' } })
  FakeChannel.last.onmessage({ data: 'garbage' })
  assert.deepEqual(heard, [{ sessionId: 's', customTitle: 'Mine' }])
  channel.close(); assert.equal(FakeChannel.last.closed, true)
  const none = createRenameChannel(() => {}, null)
  none.post('s', 'x'); none.close()
})
