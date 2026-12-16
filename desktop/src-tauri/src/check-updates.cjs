// Read-only version checks: no npm command, install, lifecycle scripts or host configuration.
// Prints one JSON line: { web: { current, latest, available }, core: { current, latest, available } }.
const fs = require('node:fs');
const path = require('node:path');
const semver = require(path.join(path.dirname(process.execPath), 'node_modules/npm/node_modules/semver'));
const root = process.argv[1];
const pointer = root ? read(path.join(root, '.neo-updater/current.json')) : null;
const release = pointer?.schema === 1 && /^r-[a-zA-Z0-9-]+$/.test(pointer.release) ? path.join('releases', pointer.release) : 'runtime';
const webPath = root ? path.join(root, release, 'node_modules/neoctl-web/package.json') : '';
function read(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
const sources = typeof neoRegistrySources !== 'undefined' ? neoRegistrySources : require('./registry-sources.cjs');
// A missing or unreadable local version always offers the latest one.
function status(current, latest) {
  const installed = typeof current === 'string' && current ? current : null;
  return { current: installed, latest, available: !installed || !semver.valid(installed) || semver.gt(latest, installed) };
}
async function check() {
  const web = read(webPath);
  // Same lookup as read_runtime_versions in lib.rs: Core nested under Web, else beside it.
  const core = root ? read(path.join(path.dirname(webPath), 'node_modules/neoctl/package.json')) || read(path.join(root, release, 'node_modules/neoctl/package.json')) : null;
  const npm = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  const { web: latestWeb, core: latestCore } = await sources.latestPair(sources.transport(npm), semver);
  return JSON.stringify({ web: status(web?.version, latestWeb.version), core: status(core?.version, latestCore.version) });
}
check().then(console.log).catch(error => { console.error(`检查失败：${error.message}`); process.exitCode = 1; });
