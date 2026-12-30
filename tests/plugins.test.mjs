import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkEntry, communityEntries } from '../scripts/check-plugin.mjs';
import { findPlugins, pluginLink, pluginPorts, readOffer, readPlugin, stopPlugin, worksOn } from '../web/plugins.js';

const card = { remoteappPlugin: 1, id: 'dev', name: { zh: '开发', en: 'Develop' }, open: '/#/computer', help: '/#help', os: ['macos', 'linux'] };
const origin = 'http://127.0.0.1:4177';

test('only a complete card with a path of its own counts as a plugin', () => {
  assert.equal(readPlugin(card, origin).zh, '开发');
  for (const change of [{ remoteappPlugin: 2 }, { id: 1 }, { name: {} }, { help: undefined }, { open: 'https://example.com' }, { open: '//example.com' }, { open: '@example.com' }]) assert.equal(readPlugin({ ...card, ...change }, origin), null);
  assert.equal(readPlugin(null, origin), null);
});

test('a plugin is offered where it works and gets the name and host only', () => {
  const plugin = readPlugin(card, origin);
  assert.ok(worksOn(plugin, 'macOS') && worksOn(plugin, 'darwin') && worksOn(plugin, ''));
  assert.ok(!worksOn(plugin, 'windows'));
  assert.equal(pluginLink(plugin, { name: 'Mac mini', url: 'https://mini.tail1.ts.net:7543' }), origin + '/#/computer?name=Mac+mini&host=mini.tail1.ts.net');
  assert.equal(pluginLink(plugin, { name: 'PC', url: 'https://10.0.0.2:7543', os: 'Windows' }), origin + '/#/computer?name=PC&host=10.0.0.2&os=windows');
});

test('a listed plugin has instructions, and only the build for this computer counts', () => {
  const item = { id: 'dev', name: { zh: '开发', en: 'Develop' }, about: { zh: '一', en: 'One' }, help: 'https://example.com/help', platforms: { 'linux-x64': { version: '1.2.0', size: 5 } } };
  assert.equal(readOffer(item, 'linux-x64').version, '1.2.0');
  assert.equal(readOffer(item, 'windows-x64').version, '');
  for (const change of [{ id: '../dev' }, { help: undefined }, { help: 'javascript:alert(1)' }, { name: { zh: '开发' } }]) assert.equal(readOffer({ ...item, ...change }, 'linux-x64'), null);
});

test('a busy plugin is not stopped without asking', async () => {
  const asked = [];
  const before = globalThis.fetch;
  globalThis.fetch = async (url) => { asked.push(url); return Response.json(url.endsWith('?force') ? { stopping: true } : { busy: true }); };
  try {
    assert.equal(await stopPlugin({ origin }), true);
    assert.equal(await stopPlugin({ origin }, true), false);
    globalThis.fetch = async () => new Response('Not found', { status: 404 });
    await assert.rejects(stopPlugin({ origin }), /by hand/);
  } finally { globalThis.fetch = before; }
  assert.deepEqual(asked, [origin + '/remoteapp-plugin/stop', origin + '/remoteapp-plugin/stop?force']);
});

test('the list is signed and names only released packages', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugins-list-'));
  try {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    writeFileSync(join(dir, 'key.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }));
    mkdirSync(join(dir, 'mount-v0.1.0'));
    writeFileSync(join(dir, 'mount-v0.1.0/RemoteAppMount-Linux-x64.tar.gz'), 'package');
    execFileSync(process.execPath, ['scripts/generate-plugins-json.mjs', dir, join(dir, 'key.pem')], { cwd: new URL('..', import.meta.url) });
    const { signed, signature } = JSON.parse(readFileSync(join(dir, 'plugins.json'), 'utf8'));
    assert.ok(verify('sha256', Buffer.from(signed), publicKey, Buffer.from(signature, 'base64')));
    const { plugins } = JSON.parse(signed);
    assert.deepEqual(plugins.map(({ id, platforms }) => [id, Object.keys(platforms)]), [['mount', ['linux-x64']]]);
    assert.equal(plugins[0].platforms['linux-x64'].url, 'https://github.com/luckySpro/remoteapp/releases/download/mount-v0.1.0/RemoteAppMount-Linux-x64.tar.gz');
    assert.ok(readOffer(plugins[0], 'linux-x64'));
  } finally { rmSync(dir, { recursive: true }); }
});

const run = ['ping/ping', '--port', '4180'];
const entry = {
  id: 'ping', version: '1.0.0', port: 4180, name: { zh: '测速', en: 'Latency' }, about: { zh: '一', en: 'One' }, help: 'https://example.com/help',
  author: 'Ann', source: 'https://example.com/source', license: 'MIT', access: ['ssh'],
  platforms: { 'linux-x64': { url: 'https://example.com/ping-linux-x64.tar.gz', sha256: 'a'.repeat(64), size: 5, run } },
};
const community = { name: entry.name, about: entry.about, help: entry.help, author: 'Ann', source: entry.source, license: 'MIT', access: ['ssh'], port: 4180 };

test('a plugin by someone else is shown with its author, and RemoteApp 0.3.10 leaves it out', () => {
  const item = { id: 'ping', community, platforms: { 'linux-x64': { version: '1.0.0', size: 5 } } };
  const offer = readOffer(item, 'linux-x64');
  assert.deepEqual([offer.author, offer.port, offer.access], ['Ann', 4180, ['ssh']]);
  assert.equal(item.name, undefined); // 0.3.10 needs name, about and help here.
  for (const change of [{ author: '' }, { source: 'javascript:alert(1)' }, { access: undefined }, { port: '80' }, { help: undefined }]) assert.equal(readOffer({ ...item, community: { ...community, ...change } }, 'linux-x64'), null);
  const catalog = { plugins: [item] };
  assert.deepEqual(pluginPorts({ catalog, platform: 'linux-x64', installed: { ping: '1.0.0' } }), [{ id: 'ping', port: 4180 }]);
  assert.deepEqual(pluginPorts({ catalog, platform: 'linux-x64', installed: {} }), []);
});

test('a plugin counts only at the port of its own, and once', async () => {
  const before = globalThis.fetch;
  const at = { 4178: 'other', 4179: 'ping', 4180: 'ping', 4181: 'other' };
  globalThis.fetch = async (url) => (at[new URL(url).port] ? Response.json({ ...card, id: at[new URL(url).port] }) : new Response('', { status: 404 }));
  try {
    const found = await findPlugins([{ id: 'ping', port: 4180 }, { id: 'pong', port: 4181 }]);
    assert.deepEqual(found.map((plugin) => [plugin.id, plugin.origin]), [['ping', 'http://127.0.0.1:4179']]);
  } finally { globalThis.fetch = before; }
});

test('a submitted plugin is complete, honest about its name and has a port of its own', () => {
  assert.deepEqual(checkEntry('ping.json', entry), []);
  const wrong = [
    { id: 'mount' }, { id: 'mount-pro' }, { id: '../ping' }, { version: '1.0' }, { port: 4177 }, { port: 80 }, { name: { zh: '测速' } }, { name: { zh: 'RemoteApp 官方', en: 'X' } },
    { help: 'http://example.com' }, { source: undefined }, { author: 'Ann\u202e' }, { license: '' }, { access: ['root'] }, { access: undefined }, { platforms: {} }, { extra: 1 },
    ...[{ url: 'http://example.com/a.tar.gz' }, { url: 'https://example.com/a.zip' }, { sha256: 'A'.repeat(64) }, { size: 0 }, { run: ['../ping'] }, { run: ['/bin/sh'] }, { run: ['sh'] }, { run: [] }]
      .map((change) => ({ platforms: { 'linux-x64': { ...entry.platforms['linux-x64'], ...change } } })),
  ];
  for (const change of wrong) assert.notDeepEqual(checkEntry(`${change.id || 'ping'}.json`, { ...entry, ...change }), [], JSON.stringify(change));
  assert.match(checkEntry('ping.json', entry, [{ id: 'pong', port: 4180 }]).join(), /belongs to pong/);
});

test('every submitted plugin is in order', () => {
  const all = communityEntries();
  for (const { file, entry: item } of all) assert.deepEqual(checkEntry(file, item, all.map((other) => other.entry)), [], file);
});

test('the list offers the reviewed package of a plugin by someone else from our own release, or nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugins-community-'));
  try {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    writeFileSync(join(dir, 'key.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const folder = join(dir, 'ping-v1.0.0');
    const file = join(folder, 'ping-linux-x64.tar.gz');
    mkdirSync(join(folder, 'ping'), { recursive: true });
    writeFileSync(join(folder, 'ping/ping'), 'program');
    execFileSync('tar', ['-C', folder, '-czf', file, 'ping']);
    const data = readFileSync(file);
    const build = { ...entry.platforms['linux-x64'], sha256: createHash('sha256').update(data).digest('hex'), size: data.length };
    mkdirSync(join(dir, 'community'));
    writeFileSync(join(dir, 'community/ping.json'), JSON.stringify({ ...entry, platforms: { 'linux-x64': build } }));
    const generate = () => execFileSync(process.execPath, ['scripts/generate-plugins-json.mjs', dir, join(dir, 'key.pem'), 'https://github.com/luckySpro/remoteapp/releases/download', join(dir, 'community')], { cwd: new URL('..', import.meta.url), stdio: 'pipe' });
    generate();
    const { plugins } = JSON.parse(JSON.parse(readFileSync(join(dir, 'plugins.json'), 'utf8')).signed);
    assert.deepEqual(plugins, [{ id: 'ping', community, platforms: { 'linux-x64': { version: '1.0.0', url: 'https://github.com/luckySpro/remoteapp/releases/download/ping-v1.0.0/ping-linux-x64.tar.gz', sha256: build.sha256, size: build.size, run } } }]);
    writeFileSync(file, 'something else');
    assert.throws(generate, /linux-x64: size is/);
  } finally { rmSync(dir, { recursive: true }); }
});
