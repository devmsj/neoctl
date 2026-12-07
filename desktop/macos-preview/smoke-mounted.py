"""Run the actual bundle executable in a fresh home, without a system Node on PATH."""
import errno
import json
import os
import plistlib
import socket
import subprocess
import sys
import tempfile
from pathlib import Path


def closed(port):
    with socket.socket() as probe:
        probe.settimeout(1)
        if probe.connect_ex(('127.0.0.1', port)) != errno.ECONNREFUSED:
            raise RuntimeError(f'loopback port {port} is not closed after app exit')


def main(app, destination):
    info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
    exe = app / 'Contents/MacOS' / info['CFBundleExecutable']
    with tempfile.TemporaryDirectory(prefix='neo-mac-test-') as tmp:
        home = Path(tmp).resolve()
        scratch = home / 'tmp'
        scratch.mkdir(mode=0o700)
        result = home / 'result.json'
        # Preserve GUI launch services context but no developer runtime, config or tokens.
        env = {k: os.environ[k] for k in ('USER', 'LOGNAME', '__CF_USER_TEXT_ENCODING') if k in os.environ}
        env.update(HOME=str(home), CFFIXED_USER_HOME=str(home), TMPDIR=str(scratch), LANG='en_US.UTF-8',
                   PATH='/usr/bin:/bin:/usr/sbin:/sbin', NEO_MAC_SMOKE_RESULT=str(result))
        proc = subprocess.run([exe], env=env, cwd=home, timeout=150)
        if result.exists():
            print(result.read_text(), flush=True)
        proc.check_returncode()
        evidence = json.loads(result.read_text())
        ports = [evidence['webPort'], evidence['runtimePort']]
        if any(type(p) is not int or not 0 < p < 65536 for p in ports) or ports[0] == ports[1]:
            raise RuntimeError(f'invalid reported ports: {ports}')
        dom = evidence['dom']
        if not (evidence['mounted'] is True and dom['origin'] == f'http://127.0.0.1:{ports[0]}' and
                dom['vueRoot'] is True and dom['workspace'] is True and dom['sidebar'] is True and
                dom['module'].startswith('/assets/')):
            raise RuntimeError('WKWebView did not mount the published UI')
        for port in ports:
            closed(port)
        evidence.update(portsClosed=True, launchedFromReadOnlyDmg=True)
        destination.write_text(json.dumps(evidence, indent=2) + '\n')


if __name__ == '__main__':
    main(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]))
