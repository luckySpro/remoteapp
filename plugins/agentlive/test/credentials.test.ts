import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { systemCredentials } from '../server/credentials.js'
import { TranslatorSettings } from '../server/translator.js'

const slot = crypto.randomUUID()
const example = {
  translator: {
    url: 'https://example.invalid/翻译/v1',
    model: 'test-model',
    key: "example-only:'$!*/+|",
  },
}
const value = JSON.stringify(example)

test('a pending store write cannot race a second edit or removal', { timeout: 3000 }, async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let complete!: () => void
  const writing = new Promise<void>((resolve) => { complete = resolve })
  const settings = new TranslatorSettings(db, {
    read: async () => assert.fail('unexpected read'),
    write: async () => writing,
    remove: async () => assert.fail('unexpected removal'),
  })
  const saved = settings.save(example)
  assert.equal(settings.current, undefined)
  await assert.rejects(settings.save(example), { statusCode: 409 })
  await assert.rejects(settings.save({ translator: null }), { statusCode: 409 })
  complete()
  await saved
  assert.deepEqual(settings.current, example.translator)
})

for (const platform of ['darwin', 'win32', 'linux'] as const) {
  test(platform + ': only the app slot is touched; no credential data goes into argv', async () => {
    const calls: string[] = []
    const framed = Buffer.from(value).toString('base64')
    // No native credential utility, system account or actual keychain is accessed.
    const store = systemCredentials(platform, async (file, args, input) => {
      const argv = [file, ...args].join(' ')
      calls.push(argv)
      assert.ok(!argv.includes(framed) && !argv.includes('example-only'))
      assert.ok((argv + input).includes('AgentLive.Translation') && (argv + input).includes(slot))
      if (calls.length === 1) {
        assert.ok(input.includes(framed))
        assert.ok(!input.includes('example-only'))
        if (platform === 'darwin') {
          assert.deepEqual(args, ['-q', '-i'])
          assert.equal(input, 'add-generic-password -U -s AgentLive.Translation -a ' + slot + ' -w ' + framed + '\n')
        }
      } else {
        assert.equal(input, '')
      }
      return calls.length === 2 ? framed : ''
    })
    await store.write(slot, value)
    assert.equal(await store.read(slot), value)
    await store.remove(slot)
    assert.equal(calls.length, 3)
    await assert.rejects(store.write('bad\nslot', value))
    if (platform !== 'linux') await assert.rejects(store.write(slot, 'x'.repeat(4100)), /过长/)
    assert.equal(calls.length, 3)
  })
}
