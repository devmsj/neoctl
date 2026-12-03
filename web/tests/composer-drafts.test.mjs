import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createComposerDrafts, composerDraftKey, labelAttachments, PENDING_NEW_SESSION } from '../src/composer-drafts.mjs'

const A = composerDraftKey('a'), B = composerDraftKey('b')
const draft = (text, attachments = []) => ({ text, attachments })

test('drafts follow their session across switches', () => {
  const drafts = createComposerDrafts()
  drafts.adopt(A)
  assert.equal(drafts.owner, A)
  assert.deepEqual(drafts.switchTo(B, draft('typed in A', [{ label: '[img#1]' }])), draft(''))
  assert.deepEqual(drafts.switchTo(A, draft('typed in B')), draft('typed in A', [{ label: '[img#1]' }]))
  assert.deepEqual(drafts.switchTo(B, draft('A again')), draft('typed in B'))
  assert.equal(drafts.switchTo(B, draft('ignored')), null, 'already shown: nothing to swap')
  assert.deepEqual(drafts.switchTo(A, draft('')), draft('A again'))
  assert.equal(drafts.has(B), false, 'empty drafts are not kept')
})

test('a new session keeps its live text when it receives an id, including in-flight work', () => {
  const drafts = createComposerDrafts()
  drafts.adopt(A)
  assert.deepEqual(drafts.switchTo(PENDING_NEW_SESSION, draft('A text')), draft(''))
  const uploadOwner = drafts.owner
  drafts.adopt(composerDraftKey('')) // id-less new session
  drafts.adopt(composerDraftKey('n')) // id assigned: rename only, no swap
  assert.equal(drafts.owner, composerDraftKey('n'))
  assert.equal(drafts.isLive(uploadOwner), true)
  assert.equal(drafts.appendAttachments(uploadOwner, [{ kind: 'file', name: 'a.txt' }]), false, 'still live: caller appends to the composer')
  drafts.adopt(B) // unrelated id changes never steal ownership
  assert.equal(drafts.owner, composerDraftKey('n'))
  assert.deepEqual(drafts.switchTo(A, draft('new text')), draft('A text'))
  assert.equal(drafts.appendAttachments(uploadOwner, [{ kind: 'file', name: 'b.txt' }]), true)
  assert.deepEqual(drafts.switchTo(composerDraftKey('n'), draft('')), draft('new text', [{ kind: 'file', name: 'b.txt', label: '[file#1]' }]))
})

test('a fresh new session does not reuse a stale rename', () => {
  const drafts = createComposerDrafts()
  drafts.adopt(A)
  drafts.switchTo(PENDING_NEW_SESSION, draft(''))
  drafts.adopt(composerDraftKey('n1'))
  drafts.switchTo(PENDING_NEW_SESSION, draft(''))
  const owner = drafts.owner
  drafts.switchTo(A, draft('second new'))
  assert.equal(drafts.appendAttachments(owner, [{ kind: 'image', name: 'x.png' }]), true)
  assert.deepEqual(drafts.switchTo(PENDING_NEW_SESSION, draft('')), draft('second new', [{ kind: 'image', name: 'x.png', label: '[img#1]' }]))
  assert.equal(drafts.has(composerDraftKey('n1')), false)
})

test('failed sends restore into their own session without overwriting newer text', () => {
  const drafts = createComposerDrafts()
  drafts.adopt(A)
  drafts.switchTo(B, draft(''))
  assert.equal(drafts.stashIfEmpty(A, draft('failed send')), true)
  assert.equal(drafts.stashIfEmpty(A, draft('older')), false)
  assert.equal(drafts.stashIfEmpty(B, draft('live')), false, 'live session is handled by the caller')
  assert.deepEqual(drafts.switchTo(A, draft('')), draft('failed send'))
})

test('deleting a session drops its draft and frees the live composer', () => {
  const drafts = createComposerDrafts()
  drafts.adopt(A)
  drafts.switchTo(B, draft('A text'))
  assert.equal(drafts.release(A), false)
  assert.equal(drafts.has(A), false)
  assert.equal(drafts.release(B), true)
  assert.equal(drafts.owner, PENDING_NEW_SESSION)
  // The caller clears the live composer after release(); the replacement session then loads.
  assert.deepEqual(drafts.switchTo(A, draft('')), draft(''))
  assert.equal(drafts.size, 0, 'nothing stored for a released session')
})

test('new attachments are labeled after the composer they join, including restored drafts', () => {
  const restored = [{ kind: 'image', label: '[img#3]' }, { kind: 'file', label: '[file#5]' }]
  const added = labelAttachments(restored, [{ kind: 'image', name: '' }, { kind: 'file', name: 'n.txt' }])
  assert.deepEqual(added.map(item => item.label), ['[img#6]', '[file#7]'])
  assert.equal(added[0].name, '[img#6]', 'unnamed items fall back to their label')
  assert.equal(added[1].name, 'n.txt')
  assert.deepEqual(labelAttachments([], [{ kind: 'image' }]).map(item => item.label), ['[img#1]'])

  const drafts = createComposerDrafts()
  drafts.adopt(A)
  drafts.switchTo(B, draft('', [{ kind: 'image', label: '[img#3]' }]))
  drafts.appendAttachments(A, [{ kind: 'image' }])
  const labels = drafts.switchTo(A, draft('')).attachments.map(item => item.label)
  assert.deepEqual(labels, ['[img#3]', '[img#4]'])
})

test('admin views are keyed by owner', () => {
  assert.notEqual(composerDraftKey('s', 'alice'), composerDraftKey('s', 'bob'))
  assert.equal(composerDraftKey('s'), ':s')
})

test('a closing panel hands its drafts over; the newer draft wins and empty ones change nothing', () => {
  const leaving = createComposerDrafts(), staying = createComposerDrafts()
  leaving.adopt(A); leaving.switchTo(B, draft('stashed for A', [{ label: '[img#1]' }]))
  staying.adopt(composerDraftKey('c'))
  staying.switchTo(A, draft('c text')); staying.switchTo(composerDraftKey('c'), draft('old A'))
  const handed = leaving.entries()
  assert.deepEqual(handed, [[A, draft('stashed for A', [{ label: '[img#1]' }])]])
  handed[0][1].attachments.push({ label: 'x' })
  assert.equal(leaving.entries()[0][1].attachments.length, 1, 'entries are copies')
  for (const [key, value] of leaving.entries()) staying.put(key, value)
  assert.equal(staying.put(B, draft('')), false, 'empty drafts change nothing')
  assert.equal(staying.put(composerDraftKey('c'), draft('live')), false, 'the live composer is not a stash')
  assert.deepEqual(staying.switchTo(A, draft('c again')), draft('stashed for A', [{ label: '[img#1]' }]), 'the handed draft replaces the older stash')
})
