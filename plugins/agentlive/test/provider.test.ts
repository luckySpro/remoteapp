import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { remoteSchema } from '../server/remote.js'
import { translatorSchema, translate } from '../server/provider.js'
import type { TokenUsage } from '../shared.js'

const remote = { address: 'dev@100.70.80.90', port: 22, project: '/home/dev/my project' }

test('only private network endpoints and explicit absolute project paths are accepted', () => {
  const schema = remoteSchema
  assert.deepEqual(schema.parse(remote), remote)
  assert.ok(schema.safeParse({ ...remote, address: 'dev@build.example.ts.net' }).success)
  for (const host of ['10.144.144.2', '172.16.0.3', '192.168.1.20'])
    assert.ok(schema.safeParse({ ...remote, address: 'dev@' + host }).success, host)
  for (const address of [
    'user@8.8.8.8',
    'user@172.32.0.1',
    'user@100.63.0.1',
    'user@100.128.0.1',
    'me@127.0.0.1',
    'user@100.64.1.999',
    '-oProxyCommand=x@100.70.80.90',
    'a b@100.70.80.90',
    'dev@build.ts.net.attacker.com',
    'a@b@100.70.80.90',
  ])
    assert.ok(!schema.safeParse({ ...remote, address }).success, address)
  for (const project of [
    '/',
    '~/work',
    '/home/dev/../work',
    '/work/dir\nls',
    '/project/.hidden',
    'C:\\work',
    './demo',
  ])
    assert.ok(!schema.safeParse({ ...remote, project }).success, project)
  for (const port of [0, -1, 65536, 22.2]) assert.ok(!schema.safeParse({ ...remote, port }).success)
  assert.ok(!schema.safeParse({ ...remote, command: 'example' }).success)
  assert.ok(!schema.safeParse({ ...remote, claude: {} }).success)
})

test('only translation accepts a key; reusing it requires the same configured URL', () => {
  const translator = { url: 'https://example.invalid/api', model: 'a', key: 'dummy' }
  const edit = { ...translator, model: 'b', key: '' }
  const schema = translatorSchema(translator)
  assert.ok(!translatorSchema().safeParse({ translator: edit }).success)
  assert.deepEqual(schema.parse({ translator: { ...edit, url: translator.url + '/' } }), {
    translator: { ...translator, model: 'b' },
  })
  for (const url of [
    'https://other.invalid',
    'https://example.invalid/v1',
    'http://example.invalid',
    'https://user@example.invalid',
    'https://example.invalid/?a=b',
    'https://example.invalid/#foo',
  ]) {
    assert.ok(!schema.safeParse({ translator: { ...edit, url } }).success)
    if (!url.startsWith('https://other.invalid') && !url.endsWith('/v1'))
      assert.ok(!schema.safeParse({ translator: { ...translator, url } }).success)
  }
})

test(
  'every instruction goes through the configured translator with protected literals and checked output',
  { timeout: 5000 },
  async (t) => {
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      const { model, messages } = JSON.parse(body)
      const input = messages[1].content
      if (
        req.url !== '/v1/chat/completions' ||
        req.headers.authorization !== 'Bearer translator-dummy' ||
        /src|release|example\.invalid|苹果|文档|npm|D:\\work/.test(input)
      ) {
        res.writeHead(400).end()
        return
      }
      const outputs: Record<string, string> = {
        drop: 'See file',
        duplicate: input + input,
        echo: input,
        partial: input.replace('看看', 'Review'),
        extra: 'Run ' + input,
        disguised: 'Review `没有翻译`',
        blank: '  ',
        symbols: '...',
        placeholders: input.replace('看看', '').trim(),
      }
      const content = outputs[model] ?? input.replace('看看', 'Review').replace(' 和 ', ' and ')
      res.end(
        JSON.stringify({
          model: 'returned-model',
          usage: model === 'ok' ? undefined : { prompt_tokens: 12, completion_tokens: 5 },
          choices: [{ finish_reason: model === 'cut' ? 'length' : 'stop', message: { content } }],
        }),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => {
      server.closeAllConnections()
      server.close()
    })
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const text = '看看 src/main.ts 和 `release()` https://example.invalid/a\n```\ngit checkout release\n```'
    const reports: TokenUsage[] = []
    const call = (model: string, input = text) =>
      translate(
        input,
        'English',
        { url: `http://127.0.0.1:${address.port}/v1`, model, key: 'translator-dummy' },
        t.signal,
        (report) => reports.push(report),
      )
    assert.equal(await call('ok'), text.replace('看看', 'Review').replace(' 和 ', ' and '))
    assert.deepEqual(reports[0], { reportedModel: 'returned-model' })
    for (const input of [
      'Explain this',
      'Please review `文档.md`',
      '```ts\nconst name = "苹果"\n```',
      '`release()`',
      'npm run build',
    ]) {
      const count = reports.length
      assert.equal(await call('ok', input), input)
      assert.equal(reports.length, count + 1)
    }
    for (const input of ['src/main.ts怎么改？', 'npm run test 帮我检查', 'D:\\work\\code.js有问题', '看 `src/main.ts`', 'Привет'])
      await assert.rejects(call('echo', input), /英文译文/)
    await assert.rejects(call('partial'), /英文译文/)
    await assert.rejects(call('placeholders', '看看 `release()`'), /英文译文/)
    await assert.rejects(call('extra', '`release()`'), /代码或路径/)
    for (const model of ['disguised', 'blank', 'symbols'])
      await assert.rejects(call(model, '解释一下'), /英文译文|为空/)
    const count = reports.length
    for (const model of ['drop', 'duplicate', 'cut']) await assert.rejects(call(model), /代码或路径|截断/)
    assert.equal(reports.length, count + 3)
    assert.deepEqual(reports.at(-1), { reportedModel: 'returned-model', input: 12, output: 5, total: 17 })
  },
)
