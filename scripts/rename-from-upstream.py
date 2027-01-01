#!/usr/bin/env python3
"""Turn a TailRemote source tree into RemoteApp: names, identifiers, data folders and default ports.

Run it on a fresh upstream checkout before comparing or merging: both programs can then be installed side by
side, and a diff shows only real changes. Attribution files are left alone.
"""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else '.').resolve()
KEEP = {'LICENSE', 'THIRD_PARTY_LICENSES.md', 'CHANGELOG.md', 'README.md', 'README.en.md', 'scripts/rename-from-upstream.py'}
KEEP_DIRS = ('docs/', '.git/')
REPO = 'https://github.com/luckySpro/remoteapp'
PORTS = {'7442': '7542', '7443': '7543', '7444': '7544', '7445': '7545', '7446': '7546', '7455': '7555',
         '17581': '17591', '17582': '17592'}
# The driver mirror and upstream's repository keep their real addresses.
PROTECT = re.compile(r'(?:https?://)?dl\.tailremote\.com|LewisOrton/tailremote[\w-]*', re.I)
ADDRESSES = [
    ('https://tailremote.com/SKILL.md', 'https://raw.githubusercontent.com/luckySpro/remoteapp/HEAD/SKILL.md'),
    ('https://tailremote.com/privacy', REPO + '#readme'),
    ('https://tailremote.com', REPO),
]
NAMES = [
    ('com.reddawn.tailremote', 'com.mjgroup.remoteapp'),
    ('TailRemote', 'RemoteApp'), ('tailRemote', 'remoteApp'), ('tailremote', 'remoteapp'), ('TAILREMOTE', 'REMOTEAPP'),
    ('tr_auth', 'ra_auth'), ('"tr_direct', '"ra_direct'), ('tr_direct=', 'ra_direct='), ("'tr_direct'", "'ra_direct'"),
]
PORT = re.compile(r'(?<![\w.])(' + '|'.join(PORTS) + r')(?![\w])')


def names(text):
    for old, new in NAMES:
        text = text.replace(old, new)
    return text


def convert(text):
    kept = []

    def hold(match):
        kept.append(match.group())
        return f'\0{len(kept) - 1}\0'

    for old, new in ADDRESSES:
        text = text.replace(old, new)
    text = PORT.sub(lambda m: PORTS[m.group()], names(PROTECT.sub(hold, text)))
    return re.sub('\0(\\d+)\0', lambda m: kept[int(m.group(1))], text)


files = subprocess.check_output(['git', '-C', ROOT, 'ls-files', '-z'], text=True).split('\0')
for name in filter(None, files):
    if name in KEEP or name.startswith(KEEP_DIRS):
        continue
    path = ROOT / name
    if path.is_symlink():
        continue
    raw = path.read_bytes()
    try:
        text = raw.decode('utf-8')
    except UnicodeDecodeError:
        text = None
    if text is not None and '\0' not in text:
        new = convert(text)
        if new != text:
            path.write_bytes(new.encode('utf-8'))
    moved = names(name)
    if moved != name:
        (ROOT / moved).parent.mkdir(parents=True, exist_ok=True)
        subprocess.check_call(['git', '-C', ROOT, 'mv', name, moved])
