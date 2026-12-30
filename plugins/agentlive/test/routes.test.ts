import assert from 'node:assert/strict'
import test from 'node:test'
import { home, readComputer, readTarget, targetHash } from '../src/routes.js'

test('project and session deep links use only the two controller IDs', () => {
  const project = '013456789abcdef012345678'
  const id = crypto.randomUUID()
  assert.equal(targetHash(''), '')
  assert.deepEqual(readTarget('#translator'), home)
  assert.deepEqual(readTarget(''), home)
  assert.deepEqual(readTarget(targetHash(project)), { project, id: '' })
  assert.deepEqual(readTarget(targetHash(project, id)), { project, id })
  for (const hash of [
    '#/p/', '#/p/not-a-project', '#/s/' + id, '#/p/' + project + '/s/invalid',
    targetHash(project, id) + '?mode=auto', targetHash(project, id) + '/..', '#translator?url=other',
  ]) assert.equal(readTarget(hash), null)
})

test('a computer from RemoteApp only prefills a name and a host', () => {
  assert.deepEqual(readComputer('#/computer?name=Mac+mini&host=Mini.tail1.ts.net'), { name: 'Mac mini', host: 'mini.tail1.ts.net' })
  assert.deepEqual(readComputer('#/computer?host=10.144.144.2'), { name: '', host: '10.144.144.2' })
  assert.deepEqual(readTarget('#/computer?host=10.144.144.2'), home)
  assert.deepEqual(readComputer('#/computer?name=PC&host=%5Bfd00%3A%3A2%5D'), { name: 'PC', host: '' })
  for (const bad of ['#/computer', '#/computer?host=', '#/computer?host=-oProxyCommand', '#/computer?host=a@b', '#/computer?host=a%20b'])
    assert.equal(readComputer(bad), null)
})
