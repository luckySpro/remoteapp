import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pluginLink, readPlugin, worksOn } from '../web/plugins.js';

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
