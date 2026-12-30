#!/usr/bin/env node
// Writes plugins.json, the signed list of plugins that RemoteApp can install. See plugins/catalog.json.
// usage: generate-plugins-json.mjs <folder with <id>-v<version>/<packages>> <signing key PEM> [download base URL]
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, keyFile, base = 'https://github.com/luckySpro/remoteapp/releases/download'] = process.argv.slice(2);
const catalog = JSON.parse(readFileSync(new URL('../plugins/catalog.json', import.meta.url), 'utf8'));
const plugins = [];
for (const { platforms, ...plugin } of catalog) {
  const releases = readdirSync(dir).filter((name) => name.startsWith(plugin.id + '-v'));
  if (!releases.length) continue; // Not released yet.
  if (releases.length > 1) throw new Error(`More than one release of ${plugin.id}`);
  const [tag] = releases;
  const version = tag.slice(plugin.id.length + 2);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Unexpected version ${tag}`);
  const builds = {};
  for (const [platform, { file, run }] of Object.entries(platforms)) {
    if (!existsSync(join(dir, tag, file))) continue; // This release has no package for it.
    const data = readFileSync(join(dir, tag, file));
    builds[platform] = { version, url: `${base}/${tag}/${file}`, sha256: createHash('sha256').update(data).digest('hex'), size: data.length, run };
  }
  if (!Object.keys(builds).length) throw new Error(`${tag} has no package`);
  plugins.push({ ...plugin, platforms: builds });
}
if (!plugins.length) throw new Error('No plugin found');
const signed = JSON.stringify({ plugins });
const signature = sign('sha256', Buffer.from(signed), createPrivateKey(readFileSync(keyFile))).toString('base64');
writeFileSync(join(dir, 'plugins.json'), JSON.stringify({ plugins, signed, signature }, null, 2) + '\n');
