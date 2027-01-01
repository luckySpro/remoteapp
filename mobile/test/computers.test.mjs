import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { rmSync } from 'node:fs';

// The app packs mobile/ and some files of web/ into one folder, so the tests do the same.
const root = new URL('../..', import.meta.url).pathname;
const folder = mkdtempSync(join(tmpdir(), 'mobile-'));
after(() => rmSync(folder, { recursive: true }));
writeFileSync(join(folder, 'package.json'), '{"type":"module"}');
for (const file of ['mobile/computers.js', 'web/address.js']) cpSync(join(root, file), join(folder, file.split('/')[1]));
const { computersIn, linkTo, readCode, readComputers, withComputer } = await import(join(folder, 'computers.js'));

test('a code gives the address and the sign-in path apart', () => {
  assert.deepEqual(readCode('http://192.168.1.20:7544/t/ab12'), { origin: 'http://192.168.1.20:7544', path: '/t/ab12' });
  assert.deepEqual(readCode('HTTP://192.168.1.20:7544/T/AB12'), { origin: 'http://192.168.1.20:7544', path: '/T/AB12' });
  assert.deepEqual(readCode('http://10.0.0.2:7544/?token=ab12'), { origin: 'http://10.0.0.2:7544', path: '/?token=ab12' });
  assert.deepEqual(readCode('https://office.tail1.ts.net:7543'), { origin: 'https://office.tail1.ts.net:7543', path: '/' });
});

test('other codes are not computers', () => {
  for (const text of ['', 'hello', 'https://example.com/t/ab12', 'http://192.168.1.1/admin/login', 'WIFI:S:home;;', 'javascript:alert(1)']) assert.equal(readCode(text), null, text);
  assert.deepEqual(readCode('https://example.com/t/ab12', true), { origin: 'https://example.com', path: '/t/ab12' });
});

test('a name given on the phone stays, a guessed one is replaced', () => {
  const url = 'http://192.168.1.20:7544';
  let list = withComputer([], { url });
  assert.deepEqual(list, [{ url, name: '192.168.1.20', os: '', named: false }]);
  list = withComputer(list, { url, name: 'Office', os: 'macOS' });
  assert.equal(list[0].name, 'Office');
  list = withComputer([{ ...list[0], name: 'Mine', named: true }], { url, name: 'Office' });
  assert.deepEqual(list, [{ url, name: 'Mine', os: 'macOS', named: true }]);
  assert.deepEqual(readComputers(JSON.stringify(list)), list);
  assert.deepEqual(readComputers('broken'), []);
});

test('a link carries the look and the computers, and gives them back', () => {
  const list = withComputer([], { url: 'http://192.168.1.20:7544', name: 'Büro', os: 'Linux' });
  const link = linkTo('http://10.0.0.2:7544', { path: '/t/ab12', skin: 'swiss,same', computers: list });
  assert.ok(link.startsWith('http://10.0.0.2:7544/t/ab12#skin='));
  assert.deepEqual(computersIn(link), [{ name: 'Büro', os: 'Linux', url: 'http://192.168.1.20:7544' }]);
  assert.deepEqual(computersIn('http://10.0.0.2:7544/'), []);
});
