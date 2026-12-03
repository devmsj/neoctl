import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/SessionView.vue', import.meta.url), 'utf8');
const start = source.indexOf('function handleComposerDragOver(');
const end = source.indexOf('\n}', source.indexOf('function filesFromDataTransfer(')) + 2;
assert.ok(start >= 0 && end > start);
function fixture(desktop = false) {
  const uploaded = [];
  let focused = 0;
  const context = vm.createContext({
    state: { composerDropActive: false },
    composer: { value: { focus() { focused++; } } },
    isDesktop: () => desktop,
    uploadFiles: async files => uploaded.push(...files), notify: () => {},
  });
  vm.runInContext(source.slice(start, end), context);
  return { context, uploaded, focused: () => focused };
}
function event(dataTransfer) {
  return { dataTransfer, prevented: false, preventDefault() { this.prevented = true; } };
}

test('file drag shows copy feedback and drop uploads the same files once', async () => {
  const f = fixture();
  const files = [{ name: '中文.txt' }, { name: 'photo.png' }];
  const e = event({ types: ['Files'], files });
  f.context.handleComposerDragOver(e);
  assert.equal(e.prevented, true);
  assert.equal(e.dataTransfer.dropEffect, 'copy');
  assert.equal(f.context.state.composerDropActive, true);
  await f.context.handleComposerDrop(e);
  assert.deepEqual(f.uploaded, files);
  assert.equal(f.context.state.composerDropActive, false);
  assert.equal(f.focused(), 1);
});

test('DataTransfer.items fallback accepts files without turning text or directories into uploads', async () => {
  const f = fixture(), file = { name: 'report.pdf' };
  const e = event({ types: [], files: [], items: [
    { kind: 'file', getAsFile: () => file },
    { kind: 'file', getAsFile: () => null },
    { kind: 'string', getAsFile: () => assert.fail('not a file') },
  ] });
  f.context.handleComposerDragOver(e);
  await f.context.handleComposerDrop(e);
  assert.deepEqual(f.uploaded, [file]);
});

test('desktop HTML5 file drops never fall back to uploading, including images', async () => {
  const f = fixture(true);
  const e = event({ types: ['Files'], files: [{ name: 'photo.png' }, { name: 'report.txt' }] });
  await f.context.handleComposerDrop(e);
  assert.equal(e.prevented, true);
  assert.equal(f.uploaded.length, 0);
  assert.equal(f.context.state.composerDropActive, false);
});

test('non-file drags (text, legacy prompt ids) are neither accepted nor swallowed', async () => {
  const f = fixture();
  for (const types of [['text/plain'], ['application/x-neoctl-prompt-id']]) {
    const e = event({ types, getData: () => 'value' });
    f.context.handleComposerDragOver(e);
    await f.context.handleComposerDrop(e);
    assert.equal(e.prevented, false);
    assert.equal(f.context.state.composerDropActive, false);
  }
  assert.deepEqual(f.uploaded, []);
});
