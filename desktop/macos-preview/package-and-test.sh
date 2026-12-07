#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
base=$PWD
test "$(uname -sm)" = 'Darwin arm64'
work=$(mktemp -d "${RUNNER_TEMP:?}/neo-mac-package.XXXXXXXX")
mount=$work/mounted
attached=false
cleanup() {
  if [[ $attached == true ]]; then hdiutil detach "$mount" || hdiutil detach -force "$mount"; fi
  rm -rf "$work"
}
trap cleanup EXIT
out=$RUNNER_TEMP/neo-mac-preview-output
mkdir "$out" "$mount" "$work/volume"
name='Neo Mac Preview'
target=${CARGO_TARGET_DIR:-$base/shell/src-tauri/target}
app=$target/aarch64-apple-darwin/release/bundle/macos/$name.app
test -d "$app/Contents/Resources/payload"
# Tauri resource copying may dereference .bin symlinks. Re-stage the exact npm
# tree with ditto rather than shipping broken or absolute JS wrapper paths.
rm -rf "$app/Contents/Resources/payload"
ditto "$base/shell/src-tauri/payload" "$app/Contents/Resources/payload"
python3 "$base/seal-app.py" "$app" "$out/build-info.json"
ditto "$app" "$work/volume/$name.app"
ln -s /Applications "$work/volume/Applications"
dmg=$out/Neo-Mac-Preview-arm64.dmg
hdiutil create -volname "$name" -srcfolder "$work/volume" -fs HFS+ -format UDZO "$dmg"
hdiutil verify "$dmg"
hdiutil attach -mountpoint "$mount" -readonly -nobrowse "$dmg"
attached=true
mounted_app=$mount/$name.app
codesign --verify --deep --strict --verbose=2 "$mounted_app"
python3 "$base/smoke-mounted.py" "$mounted_app" "$out/webview-smoke.json"
# Archive the tested app *from* the image, including .bin links and file modes.
ditto -c -k --sequesterRsrc --keepParent "$mounted_app" "$out/Neo-Mac-Preview-arm64.app.zip"
hdiutil detach "$mount"
attached=false
cd "$out"
shasum -a 256 *.dmg *.app.zip *.json > SHA256SUMS.txt
shasum -a 256 --check SHA256SUMS.txt
