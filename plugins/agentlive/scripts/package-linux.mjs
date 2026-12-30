// Run on Linux after building: one archive for each processor.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copyTo, nodeVersion, packageController, publish, run, verifiedArchive } from './portable.mjs'

const arch = /linux-(x64|arm64)\.tar\.xz$/.exec(process.argv[2] ?? '')?.[1]
if (!arch) throw new Error('usage: package-linux.mjs node-v…-linux-<x64|arm64>.tar.xz [output folder]')
// https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
const checksum = {
  x64: 'e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17',
  arm64: '1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31',
}[arch]
const nodeDir = 'node-v' + nodeVersion + '-linux-' + arch
const archive = verifiedArchive(nodeDir + '.tar.xz', checksum)
const staging = mkdtempSync(join(tmpdir(), 'agentlive-pack-'))
const root = join(staging, 'AgentLive')
const output = 'AgentLive-Linux-' + arch + '.tar.gz'
run('tar', ['-xf', archive, nodeDir + '/bin/node', nodeDir + '/LICENSE'], staging)
copyTo(root, join(staging, nodeDir, 'bin/node'), 'runtime/node')
copyTo(root, join(staging, nodeDir, 'LICENSE'), 'runtime/LICENSE')
copyTo(root, 'linux/agentlive', 'agentlive')
copyTo(root, 'public/agentlive.example.json', 'agentlive.example.json')
packageController(staging, root, 'linux', arch)
run('chmod', ['755', 'AgentLive/runtime/node', 'AgentLive/agentlive'], staging)
run('tar', ['--owner=0', '--group=0', '-czf', output, 'AgentLive'], staging)
publish(staging, output)
