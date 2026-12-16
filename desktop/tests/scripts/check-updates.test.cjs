const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../../src-tauri/src/check-updates.cjs'), 'utf8');
const registry = require('../../src-tauri/src/registry-sources.cjs');
const semver = require('../../resources/node/node_modules/npm/node_modules/semver');
async function run({ webLatest = '1.0.0', requirement = '^2.0.0', coreVersions = ['2.0.0'], currentWeb = '0.9.0', currentCore = '1.9.0' } = {}) {
  const result = { out: '', err: '' };
  let reads = 0;
  const context = {
    require(name) {
      if (name === 'node:fs') return { readFileSync(file) { if (String(file).endsWith('current.json')) throw Error('no version pointer'); if (!currentWeb) throw Error('missing'); reads += 1; return JSON.stringify({ version: reads === 1 ? currentWeb : currentCore }); } };
      if (name === 'node:path') return path;
      if (name === './registry-sources.cjs') return { ...registry, transport: () => context.fetch };
      return semver;
    },
    process: { execPath: 'C:/private/node.exe', argv: ['node', 'C:/private'], exitCode: 0 },
    AbortSignal,
    fetch: async (url) => ({ ok: true, json: async () => {
      const pkg = (name, version) => ({ name, version, dist: { integrity: 'sha512-test', tarball: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz` } });
      return url.endsWith('/latest') ? { ...pkg('neoctl-web', webLatest), dependencies: { neoctl: requirement } } : /^.*\/neoctl\/[^/]+$/.test(url) ? pkg('neoctl', requirement) : { versions: Object.fromEntries(coreVersions.map(version => [version, pkg('neoctl', version)])) };
    } }),
    console: { log: value => { result.out = value; }, error: value => { result.err = value; } },
  };
  vm.runInNewContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  return result;
}
const json = async options => { const { out, err } = await run(options); assert.equal(err, ''); return JSON.parse(out); };
test('semantic version comparison and compatible Core selection', async () => {
  assert.deepEqual(await json({ webLatest: '0.2.10', requirement: '^3.1.0', coreVersions: ['3.1.0', '3.4.2', '4.0.0'], currentWeb: '0.2.9', currentCore: '3.0.0' }), {
    web: { current: '0.2.9', latest: '0.2.10', available: true },
    core: { current: '3.0.0', latest: '3.4.2', available: true },
  });
  assert.deepEqual(await json({ webLatest: '0.2.9', requirement: '^3.0.0', coreVersions: ['3.0.0'], currentWeb: '0.2.9', currentCore: '3.0.0' }), {
    web: { current: '0.2.9', latest: '0.2.9', available: false },
    core: { current: '3.0.0', latest: '3.0.0', available: false },
  });
});
test('output is data only, never an instruction sentence', async () => {
  const { out } = await run();
  assert.doesNotMatch(out, /请返回启动页更新|有更新|仅检查版本|软件源：/);
});
test('missing or unknown local versions are offered the latest one', async () => {
  const missing = await json({ currentWeb: null });
  assert.deepEqual(missing.web, { current: null, latest: '1.0.0', available: true });
  assert.deepEqual(missing.core, { current: null, latest: '2.0.0', available: true });
  assert.deepEqual((await json({ currentWeb: 'local-build', webLatest: '1.0.0' })).web, { current: 'local-build', latest: '1.0.0', available: true });
});
test('malformed registry metadata fails with a short message', async () => {
  for (const options of [{ webLatest: 'garbage' }, { requirement: 'not-a-range' }]) {
    const { out, err } = await run(options);
    assert.equal(out, ''); assert.match(err, /^检查失败：/);
  }
  assert.match((await run({ requirement: '^9.0.0', coreVersions: ['1.0.0'] })).err, /没有满足/);
});
