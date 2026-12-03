import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isSessionFlag, readSessionFlags, setSessionFlag } from '../../src/session/session-flags.js';

async function sessionRoot(...ids: string[]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-session-flags-'));
  for (const id of ids) await fs.mkdir(path.join(root, id));
  return root;
}

test('flags are stored beside the session folders without touching transcripts', async () => {
  const root = await sessionRoot('a', 'b');
  try {
    const transcript = path.join(root, 'a', 'transcript.jsonl');
    await fs.writeFile(transcript, '{}\n');
    const before = (await fs.stat(transcript)).mtimeMs;
    await setSessionFlag(root, 'a', 'red');
    await setSessionFlag(root, 'b', 'blue');
    assert.deepEqual(await readSessionFlags(root), { a: 'red', b: 'blue' });
    await setSessionFlag(root, 'a', 'green');
    await setSessionFlag(root, 'b', null);
    assert.deepEqual(await readSessionFlags(root), { a: 'green' });
    assert.equal((await fs.stat(transcript)).mtimeMs, before);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('flags reject unknown colors, unsafe ids and missing sessions; stale entries are pruned', async () => {
  const root = await sessionRoot('keep', 'gone');
  try {
    assert.equal(isSessionFlag('purple'), true);
    assert.equal(isSessionFlag('pink'), false);
    await assert.rejects(setSessionFlag(root, 'keep', 'pink' as never), /invalid session flag/);
    await assert.rejects(setSessionFlag(root, '../escape', 'red'), /invalid session id/);
    await assert.rejects(setSessionFlag(root, 'missing', 'red'), /session not found/);
    await setSessionFlag(root, 'gone', 'orange');
    await fs.rm(path.join(root, 'gone'), { recursive: true });
    await setSessionFlag(root, 'keep', 'gray');
    assert.deepEqual(await readSessionFlags(root), { keep: 'gray' });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('concurrent flag writes are serialized and a damaged file reads as empty', async () => {
  const root = await sessionRoot('a', 'b', 'c');
  try {
    await Promise.all([setSessionFlag(root, 'a', 'red'), setSessionFlag(root, 'b', 'orange'), setSessionFlag(root, 'c', 'purple')]);
    assert.deepEqual(await readSessionFlags(root), { a: 'red', b: 'orange', c: 'purple' });
    await fs.writeFile(path.join(root, '.neo-session-flags.json'), '{broken');
    assert.deepEqual(await readSessionFlags(root), {});
    await setSessionFlag(root, 'a', 'blue');
    assert.deepEqual(await readSessionFlags(root), { a: 'blue' });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
