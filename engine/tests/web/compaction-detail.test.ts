import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SessionStore } from '../../src/session/session-store.js';
import { createTextMessage, type Message, type MessageBlock } from '../../src/types/messages.js';
import { HISTORICAL_USER_NOTICE, HISTORICAL_USER_OPEN, HISTORICAL_USER_PREFIX, HISTORICAL_USER_SUFFIX } from '../../src/context/compaction.js';
import { buildCompactionDetail, readCompactCheckpointAt } from '../../src/web/compaction-detail.js';

const image = (alias: string, label: string): MessageBlock => ({ type: 'image', imageId: `image_${alias}`, imageAlias: alias, label, mimeType: 'image/png', data: '', storage: { path: `/x/${alias}`, format: 'base64', contentHash: 'h', storedBytes: 4 } });
const historical = (id: string, blocks: MessageBlock[], marker?: string): Message => ({
  id, role: 'user', createdAt: '2026-11-30T00:00:00.000Z', isMeta: true,
  blocks: [{ type: 'text', text: HISTORICAL_USER_PREFIX }, ...blocks, ...(marker ? [{ type: 'text' as const, text: marker }] : []), { type: 'text', text: HISTORICAL_USER_SUFFIX }],
  metadata: { compactPreservedUser: true, compactUserHistory: true, compactPendingUser: false, ...(marker ? { compactUserTruncationMarker: marker } : {}) },
});

test('compaction detail reads one validated record and pages the model-visible window from the newest', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-compaction-detail-'));
  try {
    const store = await SessionStore.open({ rootDir: root, agentId: 'main', sessionId: 's', lazyDisplay: true });
    store.recordMessage(createTextMessage('user', 'before compaction'));
    const users = Array.from({ length: 45 }, (_, i) => historical(`u${i}`, i === 44 ? [{ type: 'text', text: 'see' }, image('img_3', '[img#1]')] : [{ type: 'text', text: `request ${i}` }], i === 43 ? '[User message excerpt truncated]' : undefined));
    const pending: Message = { id: 'p', role: 'user', createdAt: '2026-11-30T00:00:01.000Z', blocks: [{ type: 'text', text: 'latest' }, image('img_4', '[img#1]')], metadata: { compactPreservedUser: true, compactUserHistory: false, compactPendingUser: true } };
    const boundary: Message = { ...createTextMessage('system', 'Internal continuation state\n<compact_state>\ncheckpoint\n</compact_state>'), isMeta: true, metadata: { compactBoundary: true } };
    store.recordCompactCheckpoint([...users, pending, boundary], 'autocompact');
    const offset = store.getLastCompactOffset();
    store.recordMessage(createTextMessage('user', 'after'));

    assert.equal(await readCompactCheckpointAt(store.transcriptPath, offset + 1, 'main', 's'), undefined, 'misaligned offsets are rejected');
    assert.equal(await readCompactCheckpointAt(store.transcriptPath, 0, 'main', 's'), undefined, 'non-compact records are rejected');
    assert.equal(await readCompactCheckpointAt(store.transcriptPath, offset, 'other-agent', 's'), undefined, 'other agents are rejected');
    const checkpoint = await readCompactCheckpointAt(store.transcriptPath, offset, 'main', 's');
    assert.ok(checkpoint);

    const first = buildCompactionDetail(checkpoint, { limit: 20 });
    assert.deepEqual({ start: first.users.start, end: first.users.end, total: first.users.total }, { start: 26, end: 46, total: 46 });
    assert.equal(first.window.historicalUserMessages, 45);
    assert.equal(first.window.pendingUserMessages, 1);
    assert.equal(first.window.placeholderImages, 1);
    assert.match(first.checkpoint!.text, /checkpoint/);
    const last = first.users.items.at(-1)!;
    assert.equal(last.status, 'pending');
    assert.equal((last.blocks[1] as { delivery: string }).delivery, 'pixels');
    const withImage = first.users.items.at(-2)!;
    assert.equal(withImage.status, 'historical');
    assert.deepEqual(withImage.blocks.map(block => block.type), ['text', 'image'], 'wrapper blocks are not shown as user text');
    const img = withImage.blocks[1] as { ref: string; label: string; delivery: string; modelText: string; src: string };
    assert.deepEqual([img.ref, img.label, img.delivery, img.src], ['img_3', '[img#1]', 'placeholder', '/api/images/by-id/image_img_3']);
    assert.match(withImage.modelText, /<historical_user_message>[\s\S]*see\n\[Image img_3 \(shown as \[img#1\][\s\S]*<\/historical_user_message>/, 'raw view is exactly what the model receives');
    assert.equal(first.users.items.at(-3)!.truncated, true);

    const earlier = buildCompactionDetail(checkpoint, { before: first.users.start, limit: 20 });
    assert.deepEqual([earlier.users.start, earlier.users.end, earlier.checkpoint, earlier.historicalNotice], [6, 26, undefined, undefined]);
    assert.equal(first.historicalNotice?.repeats, 45, 'legacy windows repeat the notice in every historical message');
    assert.ok(!first.historicalNotice!.text.includes('<historical_user_message>'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('current windows state the notice once; it is reported separately and never shown as user text', () => {
  const wrap = (id: string, body: string, notice: boolean): Message => ({
    id, role: 'user', createdAt: '2026-11-30T00:00:00.000Z', isMeta: true,
    blocks: [...(notice ? [{ type: 'text' as const, text: HISTORICAL_USER_NOTICE }] : []), { type: 'text', text: HISTORICAL_USER_OPEN }, { type: 'text', text: body }, { type: 'text', text: HISTORICAL_USER_SUFFIX }],
    metadata: { compactPreservedUser: true, compactUserHistory: true, compactPendingUser: false },
  });
  const boundary: Message = { ...createTextMessage('system', 'state'), isMeta: true, metadata: { compactBoundary: true } };
  // A user may legitimately type the tag text; only our positional wrapper blocks are hidden.
  const detail = buildCompactionDetail({ messages: [wrap('a', 'first', true), wrap('b', HISTORICAL_USER_OPEN, false), boundary] });
  assert.deepEqual(detail.historicalNotice, { text: HISTORICAL_USER_NOTICE, repeats: 1 });
  assert.deepEqual(detail.users.items.map(item => item.blocks), [[{ type: 'text', text: 'first' }], [{ type: 'text', text: HISTORICAL_USER_OPEN }]]);
  assert.ok(detail.users.items[0]!.modelText.startsWith(HISTORICAL_USER_NOTICE), 'raw view keeps the notice the model receives');
});
