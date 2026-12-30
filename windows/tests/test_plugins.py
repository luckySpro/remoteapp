import functools
import hashlib
import http.server
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import zipfile


def main():
    with tempfile.TemporaryDirectory(prefix='remoteapp-plugins-', ignore_cleanup_errors=True) as directory:
        root = Path(directory)
        web = root / 'www'
        web.mkdir()
        handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(web))
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}/'
        cmd = Path(os.environ['SystemRoot']) / 'System32' / 'cmd.exe'
        for name, version in (('1', '1.0.0'), ('bad', '1.0.1'), ('2', '1.1.0')):
            file = web / f'{name}.zip'
            with zipfile.ZipFile(file, 'w', zipfile.ZIP_DEFLATED) as package:
                package.write(cmd, 'pkg/cmd.exe')
                package.writestr('pkg/run.cmd', '@>"%OUT%" echo %1 %2\r\n')
            digest = '0' * 64 if name == 'bad' else hashlib.sha256(file.read_bytes()).hexdigest()
            entry = {'version': version, 'url': base + file.name, 'sha256': digest, 'size': file.stat().st_size,
                     'run': ['pkg/cmd.exe', '/d', '/c', 'pkg\\run.cmd', version, 'a b']}
            (web / f'{name}.json').write_text(json.dumps({'plugins': [{'id': 'demo', 'platforms': {'windows-x64': entry}}]},
                                                         separators=(',', ':')))
        out = root / 'out.txt'
        env = {**os.environ, 'OUT': str(out), 'REMOTEAPP_PLUGINS_DIR': str(root / 'installed')}
        return subprocess.run([sys.argv[1], base, str(out)], env=env, timeout=120).returncode


if __name__ == '__main__':
    sys.exit(main())
