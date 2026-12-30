import { parseArgs } from 'node:util'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { createApp } from './server/app.js'
import { systemCredentials } from './server/credentials.js'

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '4177' },
    open: { type: 'boolean' },
    desktop: { type: 'boolean' },
    'tail-host': { type: 'string' },
    'tail-user': { type: 'string' },
  },
})
const tailHost = values['tail-host'],
  tailUser = values['tail-user']
if (values.desktop && (values.open || tailHost || tailUser)) throw new Error('桌面版仅支持本机窗口。')
if (!!tailHost !== !!tailUser || (tailHost && !/^[a-z\d-]+\.[a-z\d.-]+\.ts\.net$/.test(tailHost)))
  throw new Error('请同时指定 --tail-host 主机名.ts.net 和 --tail-user 登录邮箱。')
const app = createApp({
  data: join(homedir(), '.agentlive'),
  credentials: systemCredentials(),
  tailHost,
  tailUser,
  // Next to build/, whatever directory the program is started from.
  staticDir: join(import.meta.dirname, basename(import.meta.dirname) === 'build' ? '../dist' : 'dist'),
  stop: () => close(),
})
let pendingWrites = 0
if (values.desktop) {
  app.addHook('onRequest', async (req, reply) => {
    if (req.method !== 'POST') return
    pendingWrites++
    reply.raw.once('close', () => pendingWrites--)
  })
}
let address: string
try {
  address = await app.listen({ host: '127.0.0.1', port: Number(values.port) })
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
  await app.close()
  if (values.desktop) process.exit(48)
  console.error(`端口 ${values.port} 已被占用。若 AgentLive 已在运行，请保留原终端窗口，不必重复启动。`)
  process.exit(1)
}
let closing = false
function close() {
  if (closing) return
  closing = true
  if (values.desktop) process.stdin.destroy()
  void app.close()
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, close)
if (values.desktop) {
  // Only the parent holds this pipe. EOF also closes the server if the app crashes.
  const host = createInterface({ input: process.stdin })
  host.once('close', close)
  host.on('line', (request) => {
    if (request !== 'quit') return
    if (pendingWrites || app.hasRunningTasks()) console.log('busy')
    else close()
  })
}
console.log(`AgentLive → ${address}`)
if (values.open && (process.platform === 'win32' || process.platform === 'darwin')) {
  // Never open an existing listener if our own bind failed.
  const opener = process.platform === 'darwin' ? '/usr/bin/open' : join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe')
  const browser = spawn(opener, [address], { stdio: 'ignore', windowsHide: true })
  browser.on('error', () => console.warn(`请手动打开 ${address}`))
  browser.on('exit', (code) => {
    if (process.platform === 'darwin' && code !== 0) console.warn(`请手动打开 ${address}`)
  })
  browser.unref()
}
