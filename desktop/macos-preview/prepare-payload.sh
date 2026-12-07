#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
base=$PWD
root=$(cd ../.. && pwd)
test "$(uname -sm)" = 'Darwin arm64'
work=$(mktemp -d "${TMPDIR:-/tmp}/neo-mac-payload.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
cd "$work"

node_dist=node-v22.12.0-darwin-arm64
origin=https://nodejs.org/dist/v22.12.0
for file in SHASUMS256.txt "$node_dist.tar.gz"; do
  curl --proto '=https' -fsSL --retry 3 "$origin/$file" -o "$file"
done
# Check both the official manifest's exact entry and our independently pinned digest.
pin=293dcc6c2408da21562d135b0412525e381bb6fe150d688edb58fe850d0f3e13
grep -Fx "$pin  $node_dist.tar.gz" SHASUMS256.txt | shasum -a 256 --check
tar -xzf "$node_dist.tar.gz" "$node_dist/bin/node" "$node_dist/LICENSE"
node="$work/$node_dist/bin/node"
test "$("$node" -p 'process.version + " " + process.arch')" = 'v22.12.0 arm64'

# Install the production dependency graph exactly as locked in web/, including
# Darwin-specific optional packages. Never copy a developer's node_modules.
mkdir locked
cp "$root/web/package.json" "$root/web/package-lock.json" locked/
web_version=$("$node" -p "require('./locked/package.json').version")
[[ $web_version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
registry=https://registry.npmjs.org
npm ci --prefix locked --omit=dev --include=optional --ignore-scripts --no-audit --no-fund --registry="$registry"
# npm verifies dist.integrity when fetching this exact published version.
npm pack "neoctl-web@$web_version" --registry="$registry" --ignore-scripts --silent
modules=$work/locked/node_modules
mkdir "$modules/neoctl-web"
tar -xzf "neoctl-web-$web_version.tgz" -C "$modules/neoctl-web" --strip-components 1
"$node" - "$root" <<'JS'
const assert = require('node:assert/strict');
const p = require('./locked/node_modules/neoctl-web/package.json');
const web = require('./locked/package.json');
const engine = require(process.argv[2] + '/engine/package.json');
assert.equal(p.name, 'neoctl-web');
assert.equal(p.version, web.version);
assert.deepEqual(p.dependencies, web.dependencies);
assert.equal(p.dependencies.neoctl, engine.version);
assert.equal(require('./locked/node_modules/neoctl/package.json').version, engine.version);
JS
test -s "$modules/neoctl-web/dist/index.html"
chmod 755 "$modules/neoctl-web/bin/neow.mjs"
ln -s ../neoctl-web/bin/neow.mjs "$modules/.bin/neow"
rgroot=$modules/neoctl/vendor/ripgrep
for dir in "$rgroot"/*/; do
  if [[ $(basename "$dir") != darwin-arm64 ]]; then rm -rf "$dir"; fi
done
chmod 755 "$rgroot/darwin-arm64/rg"
"$rgroot/darwin-arm64/rg" --version
# Require the actual native binding, not just node-pty's JS loader.
pty=$modules/@lydell/node-pty-darwin-arm64/prebuilds/darwin-arm64
test -x "$pty/spawn-helper"
"$node" -e 'require(process.argv[1])' "$pty/pty.node"
rm -f "$modules/.package-lock.json"
payload=$base/shell/src-tauri/payload
rm -rf "$payload"
mkdir -p "$payload/bin" "$payload/app"
mv "$node" "$payload/bin/node"
mv "$node_dist/LICENSE" "$payload/bin/NODE-LICENSE"
mv "$modules" "$payload/app/node_modules"
