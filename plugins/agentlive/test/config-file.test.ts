import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Info } from '../shared.js'
import { exportConfig, previewExport, readConfig } from '../src/configFile.js'
import { Projects } from '../src/Projects.js'
import { ExportConfig } from '../src/Setup.js'

const sampleInfo: Info = {
  local: true, platform: 'macOS',
  hosts: [{
    id: 'host-id', etag: 'rev', name: '开发机', address: 'dev@100.80.10.20', port: 2222, terminal: true,
    projects: [
      { id: 'p1', name: '项目', path: '/work/web', running: 1, approvals: 1 },
      { id: 'p2', name: 'extra', path: '/work/other', running: 0, approvals: 0 },
    ],
  }, {
    id: 'other-host', etag: 'other-rev', name: 'other', address: 'another@100.80.10.21', port: 22,
    projects: [{ id: 'p3', name: 'docs', path: '/work/docs', running: 0, approvals: 0 }],
  }],
  translator: { url: 'https://example.invalid/v1', model: 'trans' },
}

test('share only the selected host and project fields, optionally including the translator endpoint', () => {
  const selected = new Set(['p1'])
  const config = exportConfig(sampleInfo, selected, false)
  assert.deepEqual(config, { hosts: [{
    name: '开发机', address: 'dev@100.80.10.20', port: 2222, terminal: true,
    projects: [{ name: '项目', path: '/work/web' }],
  }] })
  const info = { ...sampleInfo, translator: { ...sampleInfo.translator!, key: 'not-for-export' } }
  const both = exportConfig(info, new Set([...selected, 'p3']), true)
  assert.equal(both.hosts.length, 2)
  assert.deepEqual(both.translator, sampleInfo.translator)
  assert.deepEqual(readConfig(JSON.stringify(both)), both)
  assert.throws(() => exportConfig({ ...sampleInfo, local: false }, selected, true), /控制端本机/)
})

test('the downloaded JSON is the reviewed snapshot, not a new read of the active configuration', async () => {
  const info = structuredClone(sampleInfo)
  const selected = new Set(['p1', 'p3'])
  const reviewed = previewExport(info, selected, false)
  assert.equal(reviewed.tooLarge, false)
  assert.equal(reviewed.file.type, 'application/json')
  assert.equal(reviewed.text, JSON.stringify(exportConfig(info, selected, false), null, 2) + '\n')
  selected.add('p2')
  info.hosts[0].name = 'changed'
  assert.equal(await reviewed.file.text(), reviewed.text)
  assert.deepEqual(readConfig(reviewed.text), reviewed.config)
  assert.doesNotMatch(reviewed.text, /changed|extra|translator|host-id|etag|running|approvals/)
  const onlyTranslator = previewExport(info, new Set(), true)
  assert.deepEqual(readConfig(await onlyTranslator.file.text()), { hosts: [], translator: info.translator })
  assert.throws(() => previewExport(info, new Set(['removed']), false), /重新选择/)
  assert.throws(() => previewExport({ ...info, local: false }, selected, true), /控制端本机/)
  const many = { ...info, hosts: Array.from({ length: 33 }, () => info.hosts[0]) }
  assert.equal(previewExport(many, selected, false).tooLarge, true)
})

test('switcher keeps task status and links while management and config controls stay local', () => {
  const render = (initial: 'projects' | 'settings', info: Info) => renderToStaticMarkup(createElement(Projects, {
    initial, info, current: 'p1', loginCheck: 'login-check', choose: assert.fail, close: assert.fail,
  }))
  const picker = render('projects', sampleInfo)
  assert.match(picker, /切换项目/)
  assert.match(picker, /管理主机与项目/)
  assert.match(picker, /待审批/)
  assert.match(picker, /复制项目链接/)
  assert.equal(picker.match(/aria-current="true"/g)?.length, 1)
  assert.doesNotMatch(picker, /添加主机|编辑主机|扫描项目|扫描全部会话|连接检查|login-check|导入配置|导出配置|配置预览|翻译供应商/)
  const settings = render('settings', sampleInfo)
  for (const label of ['添加主机', '编辑主机', '添加或扫描项目', '配置预览', '导入配置', '导出配置'])
    assert.ok(settings.includes(label))
  assert.equal(settings.match(/aria-label="[^"]+ 扫描全部会话"/g)?.length, sampleInfo.hosts.length)
  assert.match(settings, /<details[^>]*>.*连接检查.*login-check.*<\/details>/)
  const remote = render('settings', { ...sampleInfo, local: false })
  assert.match(remote, /切换项目/)
  assert.doesNotMatch(remote, /主机与项目|配置|编辑主机|扫描全部会话|连接检查|login-check|dev@/)
})

test('saved preview shows all portable fields, while sharing starts scoped to the current project', () => {
  const info = { ...sampleInfo, translator: { ...sampleInfo.translator!, key: 'not-for-export' } }
  const render = (viewAll: boolean) => renderToStaticMarkup(createElement(ExportConfig, {
    info, current: 'p1', viewAll, back: assert.fail, close: assert.fail,
  }))
  const preview = render(true)
  for (const value of ['配置预览', '/work/web', '/work/docs', '/work/other', info.translator.url, '复制 JSON'])
    assert.ok(preview.includes(value))
  assert.doesNotMatch(preview, /not-for-export|host-id|etag|running|approvals|导出 JSON/)
  const sharing = render(false)
  assert.match(sharing, /预览 JSON/)
  assert.doesNotMatch(sharing, /导出 JSON|<pre[ >]/)
  assert.equal(sharing.match(/checked=""/g)?.length, 1)
})

test('invalid config and unknown fields are rejected before upload without reflecting contents', () => {
  for (const text of [
    '{"translator":{"key":"private-example"}}',
    '{"hosts":[{"password":"private-example"}]}',
    '{"hosts":[{"projects":[{"privateKey":"private-example"}]}]}',
    '{"__proto__":{"private-example":true}}',
    'private-example',
  ]) assert.throws(() => readConfig(text), (e: Error) => !e.message.includes('private-example'))
  const sample = readFileSync('public/agentlive.example.json', 'utf8')
  assert.deepEqual(readConfig(sample), JSON.parse(sample))
})
