"""Validate and ad-hoc sign the *final* staged app, from the inside out."""
import json
import os
import plistlib
import re
import subprocess as sp
import sys
from pathlib import Path


def output(*args):
    return sp.check_output(args, text=True).strip()


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def main(app, report):
    contents = app / 'Contents'
    info = plistlib.loads((contents / 'Info.plist').read_bytes())
    require(info['LSMinimumSystemVersion'] in ('11.0', '11.0.0'), 'unexpected LSMinimumSystemVersion')
    exe = contents / 'MacOS' / info['CFBundleExecutable']
    payload = contents / 'Resources/payload'
    modules = payload / 'app/node_modules'
    require((modules / '.bin/neow').is_symlink(), 'lost npm bin symlinks')
    rg = modules / 'neoctl/vendor/ripgrep/darwin-arm64/rg'
    pty = modules / '@lydell/node-pty-darwin-arm64/prebuilds/darwin-arm64'
    required = {exe, payload / 'bin/node', rg, pty / 'pty.node', pty / 'spawn-helper'}
    for binary in required - {pty / 'pty.node'}:
        require(os.access(binary, os.X_OK), f'not executable: {binary}')
    # Include fat Mach-O and either byte order; do not trust filename extensions
    # or +x (native npm addons are shared libraries, often mode 0644).
    magic = {bytes.fromhex(s) for s in ('feedface', 'feedfacf', 'cafebabe', 'cafebabf')}
    magic.update([b[::-1] for b in magic])
    native = {}
    for leaf in sorted(app.rglob('*')):
        if leaf.is_symlink():
            rel = os.readlink(leaf)
            require(not os.path.isabs(rel) and app in leaf.resolve(strict=True).parents,
                    f'non-relocatable symlink: {leaf} -> {rel}')
            continue
        if not leaf.is_file():
            continue
        with leaf.open('rb') as file:
            header = file.read(4)
        if header not in magic:
            continue
        arch = output('lipo', '-archs', leaf)
        require(arch == 'arm64', f'not a thin arm64 Mach-O: {leaf}: {arch}')
        cmds = output('xcrun', 'vtool', '-show-build', leaf)
        version = re.search(r'^\s*minos\s+(\d+(?:\.\d+){0,2})\s*$', cmds, re.M)
        require(version and re.search(r'^\s*platform\s+MACOS\s*$', cmds, re.M), f'{leaf}: {cmds}')
        parts = [int(n) for n in version[1].split('.')]
        require((parts + [0, 0])[:3] <= [11, 0, 0], f'{leaf} needs macOS {version[1]}')
        native[leaf] = {'path': str(leaf.relative_to(app)), 'arch': arch, 'minOS': version[1]}
        if leaf != exe:
            sp.run(['codesign', '--force', '--sign', '-', leaf], check=True)
    require(required <= native.keys(), f'missing expected Mach-O: {required - native.keys()}')
    sp.run(['codesign', '--force', '--sign', '-', app], check=True)
    for leaf in native.keys() - {exe}:
        sp.run(['codesign', '--verify', '--strict', leaf], check=True)
    sp.run(['codesign', '--verify', '--deep', '--strict', app], check=True)
    manifest = {'runner': output('sw_vers', '-productVersion'), 'minimumSystemVersion': info['LSMinimumSystemVersion'],
                'source': os.environ.get('GITHUB_SHA'), 'machO': list(native.values())}
    report.write_text(json.dumps(manifest, indent=2) + '\n')
    print(report.read_text())


if __name__ == '__main__':
    main(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]))
