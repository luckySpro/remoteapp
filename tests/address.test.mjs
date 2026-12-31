import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nameFromAddress, parseDeviceAddress, readDevices } from '../web/address.js';

test('an address needs no scheme and no port', () => {
  assert.equal(parseDeviceAddress('office.tail1.ts.net'), 'https://office.tail1.ts.net:7543');
  assert.equal(parseDeviceAddress(' https://office.tail1.ts.net/#skin=glass '), 'https://office.tail1.ts.net:7543');
  assert.equal(parseDeviceAddress('192.168.1.20'), 'http://192.168.1.20:7544');
  assert.equal(parseDeviceAddress('http://192.168.1.20:8000/x'), 'http://192.168.1.20:8000');
  assert.equal(parseDeviceAddress('10.126.126.2：7544'), 'http://10.126.126.2:7544', 'a Chinese keyboard');
  assert.equal(parseDeviceAddress('１０。0．0。2：'), 'http://10.0.0.2:7544');
  for (const bad of ['10.126.126.2：:', '', 'ftp://office', 'javascript:alert(1)', 'http://']) assert.equal(parseDeviceAddress(bad), null);
});

test('a list keeps private computers only', () => {
  const list = [{ name: 'Office', os: 'macOS', url: 'https://office.tail1.ts.net:7543' }, { name: 'Site', url: 'https://example.com' }, { url: '10.0.0.2' }, null];
  assert.deepEqual(readDevices(JSON.stringify(list)), [list[0]]);
  assert.deepEqual(readDevices('broken'), []);
});

test('a computer added by address gets a short name', () => {
  assert.equal(nameFromAddress('https://office.tail1.ts.net:7543'), 'office');
  assert.equal(nameFromAddress('http://192.168.1.20:7544'), '192.168.1.20');
});
