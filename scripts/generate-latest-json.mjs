#!/usr/bin/env node
// Writes latest.json, which installed apps read to find updates.
// usage: generate-latest-json.mjs <version> <folder with packages> <signing key PEM> [download base URL]
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [version, dir, keyFile, base] = process.argv.slice(2);
const url = base || `https://github.com/luckySpro/remoteapp/releases/download/v${version}`;
const names = {
  'macos-arm64': 'macos-arm64.zip',
  'windows-x64-setup': 'windows-x64-setup.exe',
  'windows-x64': 'windows-x64-portable.zip',
  'linux-deb-amd64': 'linux-amd64.deb',
  'linux-deb-arm64': 'linux-arm64.deb',
};
const platforms = {};
for (const [platform, suffix] of Object.entries(names)) {
  const name = `RemoteApp-${version}-${suffix}`;
  if (!existsSync(join(dir, name))) {
    if (base) continue; // Local tests package one platform.
    throw new Error(`Missing ${name}`);
  }
  const sha256 = createHash('sha256').update(readFileSync(join(dir, name))).digest('hex');
  platforms[platform] = { version, urls: [`${url}/${name}`], sha256 };
}
const notesFile = `docs/releases/v${version}.md`;
const changes = existsSync(notesFile) ? readFileSync(notesFile, 'utf8').split(/^## /m)[1] ?? '' : '';
const notes = changes.split('\n').slice(1).join('\n').replace(/[*`]/g, '').trim();
const signed = JSON.stringify({ version, notes, platforms });
const signature = sign('sha256', Buffer.from(signed), createPrivateKey(readFileSync(keyFile))).toString('base64');
// v0.2.0 reads the plain fields; later versions only trust the signed text.
writeFileSync(join(dir, 'latest.json'), JSON.stringify({ version, notes, platforms, signed, signature }, null, 2) + '\n');
