// Run on macOS/Linux after building.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copyTo, nodeVersion, packageController, publishZip, run, verifiedArchive } from './portable.mjs'

const nodeDir = 'node-v' + nodeVersion + '-win-x64'
// https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
const checksum = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
const archive = verifiedArchive(nodeDir + '.zip', checksum)
const staging = mkdtempSync(join(tmpdir(), 'agentlive-pack-'))
const root = join(staging, 'AgentLive')
const output = 'AgentLive-Win11-x64.zip'
const copy = (src, dest) => copyTo(root, src, dest)
run('unzip', ['-q', archive, nodeDir + '/node.exe', nodeDir + '/LICENSE'], staging)
for (const name of ['node.exe', 'LICENSE']) copy(join(staging, nodeDir, name), 'runtime/' + name)
for (const name of ['AgentLive.cmd', 'README-Windows.txt']) {
  const text = readFileSync('windows/' + name, 'utf8').replace(/\r?\n/g, '\r\n')
  writeFileSync(join(root, name), text)
}
copy('public/agentlive.example.json', 'agentlive.example.json')
packageController(staging, root, 'win32', 'x64')
run('zip', ['-q', '-X', '-r', output, 'AgentLive'], staging)
publishZip(staging, output)
