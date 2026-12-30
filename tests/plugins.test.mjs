import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pluginLink, readOffer, readPlugin, stopPlugin, worksOn } from '../web/plugins.js';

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
