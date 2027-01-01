import test from 'node:test';
import assert from 'node:assert/strict';

import { around, hotkeyLabel, isSecurityKeys, orderKeys, parseHotkeys, presets, serializeHotkeys } from '../web/hotkeys.js';

test('the same keys give the same hotkey, whatever was pressed first', () => {
  assert.deepEqual(orderKeys(new Set(['ShiftLeft', 'ControlLeft']), 'KeyT'), ['ControlLeft', 'ShiftLeft', 'KeyT']);
  assert.deepEqual(orderKeys(new Set(['MetaLeft']), null), ['MetaLeft']);
});

test('labels follow the remote system', () => {
  assert.equal(hotkeyLabel(['MetaLeft', 'ShiftLeft', 'KeyS'], 'windows'), 'Win+Shift+S');
  assert.equal(hotkeyLabel(['MetaLeft', 'KeyC'], 'macos'), '⌘ C');
  assert.equal(hotkeyLabel(['MetaLeft', 'KeyD'], 'linux'), 'Super+D');
});

test('saved hotkeys come back in their order, and deleted presets stay away', () => {
  const own = { id: 'own-1', name: '', keys: ['ControlLeft', 'KeyT'] };
  const list = [own, ...presets('windows').slice(1)];
  assert.deepEqual(parseHotkeys(serializeHotkeys(list), 'windows'), list);
  assert.deepEqual(parseHotkeys('[]', 'windows'), []);
});

test('missing or damaged storage gives the presets, unknown entries are left out', () => {
  for (const text of [null, '', '{', '{"a":1}', '7']) assert.deepEqual(parseHotkeys(text, 'macos'), presets('macos'));
  const text = JSON.stringify(['copy', 'copy', 'nonsense', null, { id: 'x', keys: [] }, { id: 'y', keys: ['KeyA', 'KeyB'] },
    { id: 'z', name: 'n'.repeat(99), keys: ['AltLeft', 'F4'] }]);
  const list = parseHotkeys(text, 'linux');
  assert.deepEqual(list.map(({ id }) => id), ['copy', 'z']);
  assert.equal(list[1].name.length, 20);
});

test('only Windows gets Ctrl+Alt+Del in its own way', () => {
  const keys = ['ControlLeft', 'AltLeft', 'Delete'];
  assert.equal(isSecurityKeys(keys, 'windows'), true);
  assert.equal(isSecurityKeys(keys, 'linux'), false);
  assert.equal(isSecurityKeys([...keys.slice(0, 2), 'KeyA'], 'windows'), false);
});

test('the actions on a phone are the hotkeys for the whole computer', () => {
  const names = (platform) => around(platform).map(({ id }) => id);
  assert.deepEqual(names('windows'), ['switchApp', 'showDesktop', 'allWindows', 'screenshot', 'taskManager', 'security']);
  assert.ok(names('macos').includes('missionControl'));
  assert.ok(!names('linux').includes('copy'));
});
