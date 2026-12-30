#!/usr/bin/env node
// Writes plugins.json, the signed list of plugins that RemoteApp can install. See plugins/catalog.json, and
// plugins/community for plugins by others: their packages are offered from our own releases, unchanged.
// usage: generate-plugins-json.mjs <folder with <id>-v<version>/<packages>> <signing key PEM> [download base URL] [folder with plugins by others]
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkEntry, checkPackage, communityEntries, packageName } from './check-plugin.mjs';

const [dir, keyFile, base = 'https://github.com/luckySpro/remoteapp/releases/download', community] = process.argv.slice(2);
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
const others = communityEntries(community);
for (const { file, entry } of others) {
  const tag = `${entry.id}-v${entry.version}`;
  const wrong = checkEntry(file, entry, others.map((item) => item.entry));
  if (wrong.length) throw new Error(`${file}: ${wrong.join('; ')}`);
  const builds = {};
  for (const [platform, build] of Object.entries(entry.platforms)) {
    const name = packageName(build.url);
    wrong.push(...checkPackage(join(dir, tag, name), platform, build));
    builds[platform] = { version: entry.version, url: `${base}/${tag}/${name}`, sha256: build.sha256, size: build.size, run: build.run };
  }
  if (wrong.length) throw new Error(`${file}: ${wrong.join('; ')}`);
  const { id, name, about, help, author, source, license, access, port } = entry;
  plugins.push({ id, community: { name, about, help, author, source, license, access, port }, platforms: builds });
}
if (!plugins.length) throw new Error('No plugin found');
const signed = JSON.stringify({ plugins });
const signature = sign('sha256', Buffer.from(signed), createPrivateKey(readFileSync(keyFile))).toString('base64');
const list = JSON.stringify({ plugins, signed, signature }) + '\n';
// RemoteApp on Linux reads no more than 256 KiB. A longer list would hide every plugin there.
if (Buffer.byteLength(list) > 250 * 1024) throw new Error('The list is too long for RemoteApp on Linux');
writeFileSync(join(dir, 'plugins.json'), list);
