import test from 'node:test';
import assert from 'node:assert/strict';

import { iconKey, iconsReady, isDue, knownIcon, outdated } from '../web/icon-store.js';

const DAY = 86400000;

test('a window without an installed application is kept by its name, not by its handle', () => {
  assert.equal(iconKey('app:com.apple.Safari', 'Safari'), 'app:com.apple.Safari');
  assert.equal(iconKey('win:1234', 'Tool'), iconKey('win:99', 'Tool'));
});

test('icons are checked once a day, and those kept by name on every visit', () => {
  assert.equal(isDue('app:a', 10 * DAY, 10.5 * DAY), false);
  assert.equal(isDue('app:a', 10 * DAY, 11 * DAY), true);
  assert.equal(isDue('app:a', 12 * DAY, 11 * DAY), true, 'the clock was set back');
  assert.equal(isDue('name:a', 10 * DAY, 10 * DAY), true);
});

test('old icons go, and the oldest ones above the size limit', () => {
  const entry = (key, size, checkedAt) => ({ key, picture: 'x'.repeat(size), checkedAt });
  const now = 100 * DAY;
  const entries = [entry('old', 10, 30 * DAY), entry('third', 5e6, 97 * DAY), entry('first', 5e6, 99 * DAY), entry('second', 5e6, 98 * DAY)];
  assert.deepEqual(outdated(entries, now).map((item) => item.key).sort(), ['old', 'third']);
});

test('without IndexedDB nothing is known and nothing fails', async () => {
  await iconsReady;
  assert.deepEqual(knownIcon('app:a', 'A'), { picture: null, due: true });
});
