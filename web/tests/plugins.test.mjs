import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { loadNeoPlugins } from '../../engine/dist/index.js';
import { createWebPluginHost } from '../plugins.mjs';

const plugins = [
  { id: 'beta', name: 'Beta', version: '1.0.0', defaultEnabled: false, tools: [{ name: 'beta_tool' }] },
  { id: 'alpha', name: 'Alpha', version: '1.0.0', defaultEnabled: true, tools: [{ name: 'alpha_tool' }], promptSections: [{ name: 'Alpha', content: 'alpha', cacheStable: true }] },
];

test('plugin host uses deterministic ordering and default switches', () => {
  const host = createWebPluginHost({ plugins });
  assert.deepEqual(host.ids, ['alpha']);
  assert.deepEqual(host.tools.map((tool) => tool.name), ['alpha_tool']);
  assert.deepEqual(host.promptSections.map((section) => section.name), ['Alpha']);
});

test('plugin host supports all, none, and explicit allow lists', () => {
  assert.deepEqual(createWebPluginHost({ plugins, enabled: 'all' }).ids, ['alpha', 'beta']);
  assert.deepEqual(createWebPluginHost({ plugins, enabled: 'none' }).ids, []);
  assert.deepEqual(createWebPluginHost({ plugins, enabled: 'beta' }).ids, ['beta']);
  assert.throws(() => createWebPluginHost({ plugins, enabled: 'missing' }), /unknown web plugin/);
});

test('plugin host rejects tool name conflicts', () => {
  assert.throws(() => createWebPluginHost({
    plugins: [
      { id: 'one', name: 'One', version: '1.0.0', tools: [{ name: 'same' }] },
      { id: 'two', name: 'Two', version: '1.0.0', tools: [{ name: 'same' }] },
    ],
    enabled: 'all',
  }), /duplicate tool name/);
});

test('core loader discovers the plugin resource directory', async () => {
  const catalog = await loadNeoPlugins({
    directories: path.resolve('plugins'),
    appDataDir: path.resolve('.neoctl-web', 'test-plugin-data'),
    env: {},
  });
  assert.deepEqual(catalog.map((plugin) => plugin.id), ['downloads', 'video-share']);
  assert.deepEqual(catalog.flatMap((plugin) => plugin.tools.map((tool) => tool.name)), [
    'expose_downloads',
    'expose_videos',
    'revoke_videos',
  ]);
  const host = createWebPluginHost({ plugins: catalog });
  assert.deepEqual(host.ids, ['downloads', 'video-share']);
});

test('a plugin marked defaultEnabled false stays off until explicitly enabled', async () => {
  const catalog = await loadNeoPlugins({ directories: path.resolve('plugins'), appDataDir: path.resolve('.neoctl-web', 'test-plugin-data'), env: {} });
  // An opt-in copy of a shipped plugin, with its own id and tool names.
  const source = catalog.find((plugin) => plugin.id === 'video-share');
  const optIn = { ...source, id: 'opt-in', name: 'Opt-in', defaultEnabled: false, tools: source.tools.map((tool) => ({ ...tool, name: `opt_in_${tool.name}` })) };
  const plugins = [...catalog, optIn];
  const host = createWebPluginHost({ plugins });
  assert.deepEqual(host.ids, ['downloads', 'video-share']);
  assert.ok(!host.tools.some((tool) => tool.name.startsWith('opt_in_')));
  assert.equal(host.runtimePlugins('session-1').externalPlugins.find((plugin) => plugin.id === 'opt-in').globallyEnabled, false);
  assert.deepEqual(host.promptSections, catalog.flatMap((plugin) => plugin.promptSections || []));
  const enabledHost = createWebPluginHost({ plugins, enabled: 'opt-in' });
  assert.deepEqual(enabledHost.ids, ['opt-in']);
  assert.ok(enabledHost.tools.every((tool) => tool.name.startsWith('opt_in_')));
});
