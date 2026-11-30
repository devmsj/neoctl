import assert from 'node:assert/strict';
import test from 'node:test';
import { applyImageRetention } from '../../src/core/query.js';
import { historicalImagePlaceholder } from '../../src/core/historical-images.js';
import { HISTORICAL_USER_PREFIX, HISTORICAL_USER_SUFFIX } from '../../src/context/compaction.js';
import type { Message, MessageBlock } from '../../src/types/messages.js';

const image = (alias: string | undefined, label: string, imageId = `image_${alias ?? 'x'}`): MessageBlock => ({
  type: 'image', imageId, ...(alias ? { imageAlias: alias } : {}), label, mimeType: 'image/jpeg', data: '',
  storage: { path: `C:/missing/${imageId}.base64.txt`, format: 'base64', contentHash: 'h', storedBytes: 4 },
});
const user = (id: string, blocks: MessageBlock[], metadata: Record<string, unknown> = {}): Message => ({
  id, role: 'user', createdAt: '2026-11-30T00:00:00.000Z', blocks, metadata: { imageRetention: 'pinned', ...metadata },
});

test('historical user images become in-place placeholders with unique references; pending and live images keep pixels', () => {
  const historical = user('h1', [
    { type: 'text', text: HISTORICAL_USER_PREFIX }, { type: 'text', text: 'scrollbar style differs' },
    image('img_7', '[img#1]'), { type: 'text', text: HISTORICAL_USER_SUFFIX },
  ], { compactPreservedUser: true, compactUserHistory: true, compactPendingUser: false });
  const other = user('h2', [
    { type: 'text', text: HISTORICAL_USER_PREFIX }, image('img_1', '[img#1]'), image('img_2', '[img#2]'), { type: 'text', text: HISTORICAL_USER_SUFFIX },
  ], { compactPreservedUser: true, compactUserHistory: true, compactPendingUser: false });
  const pending = user('p', [{ type: 'text', text: 'look at this' }, image('img_9', '[img#1]')], { compactPreservedUser: true, compactUserHistory: false, compactPendingUser: true });
  const live = user('l', [image('img_10', '[img#1]')]);

  const [h1, h2, p, l] = applyImageRetention([historical, other, pending, live]);
  assert.deepEqual(h1!.blocks.map(block => block.type), ['text', 'text', 'text', 'text'], 'order and position are preserved');
  const placeholder = (h1!.blocks[2] as { text: string }).text;
  assert.match(placeholder, /^\[Image img_7 \(shown as \[img#1\] in this message, image\/jpeg\)/);
  assert.match(placeholder, /image_inspect with imageRefs \["img_7"\]/);
  // The same display label in another message maps to different unique references.
  assert.match((h2!.blocks[1] as { text: string }).text, /Image img_1 \(shown as \[img#1\]/);
  assert.match((h2!.blocks[2] as { text: string }).text, /Image img_2 \(shown as \[img#2\]/);
  assert.equal(h1!.metadata?.historicalImagePixelsOmitted, true);
  assert.equal(p!.blocks[1]!.type, 'image', 'the pending latest request keeps its pixels');
  assert.equal(l!.blocks[0]!.type, 'image', 'pinned images after the boundary keep their pixels');
});

test('placeholder falls back to the immutable image id and never invents a reference', () => {
  assert.match(historicalImagePlaceholder(image(undefined, '[img#3]', 'image_abc') as never), /Image image_abc \(shown as \[img#3\] in this message, image\/jpeg\)/);
  const noRef = historicalImagePlaceholder({ type: 'image', data: '', mimeType: 'image/png', label: '[img#1]' } as never);
  assert.doesNotMatch(noRef, /image_inspect/);
  assert.match(noRef, /no stored reference/);
});
