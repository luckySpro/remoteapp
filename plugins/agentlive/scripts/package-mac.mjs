import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { copyTo, nodeVersion, packageController, publishZip, releaseDir, run, verifiedArchive } from './portable.mjs'

if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('需要 Apple Silicon Mac。')
const name = 'AgentLive.app'
const target = join(releaseDir, name)
if (existsSync(target)) throw new Error(target + ' 已存在。请指定新的输出目录，避免覆盖正在使用的程序。')
const nodeDir = 'node-v' + nodeVersion + '-darwin-arm64'
// https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
const archive = verifiedArchive(nodeDir + '.tar.xz', 'b44dda7ea8b483f634fc68905757ce3f75f20a52467d748a12dfc364eb605960')
const staging = mkdtempSync(join(tmpdir(), 'agentlive-mac-'))
const contents = join(staging, name, 'Contents')
const resources = join(contents, 'Resources')
const node = join(contents, 'MacOS/node')
const output = 'AgentLive-macOS-arm64.zip'
const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const cache = ['-module-cache-path', join(staging, 'swift-cache')]
const verify = (file) => run('/usr/bin/codesign', ['--verify', '--strict', '--deep', file])

run('/usr/bin/tar', ['-xf', archive, nodeDir + '/bin/node', nodeDir + '/LICENSE'], staging)
copyTo(contents, join(staging, nodeDir, 'bin/node'), 'MacOS/node')
copyTo(resources, join(staging, nodeDir, 'LICENSE'), 'Node-LICENSE.txt')
verify(node)
packageController(staging, join(resources, 'controller'), 'darwin', 'arm64')
writeFileSync(join(contents, 'Info.plist'), readFileSync('macos/Info.plist', 'utf8').replace('APP_VERSION', version))
run('/usr/bin/plutil', ['-lint', join(contents, 'Info.plist')])
const icons = join(staging, 'AgentLive.iconset')
mkdirSync(icons)
run('/usr/bin/xcrun', ['swift', ...cache, 'macos/Icon.swift', 'public/agent.svg', icons])
run('/usr/bin/iconutil', ['-c', 'icns', icons, '-o', join(resources, 'AgentLive.icns')])
run('/usr/bin/xcrun', ['swiftc', '-O', '-swift-version', '6', '-target', 'arm64-apple-macos13.5', ...cache,
  'macos/main.swift', 'macos/AgentLive.swift', 'macos/DesktopWindow.swift', '-o', join(contents, 'MacOS/AgentLive')])
// Sign the main executable and its bundle, not the already signed Node executable.
run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', name], staging)
verify(join(staging, name))
run('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--keepParent', name, output], staging)
const unpacked = join(staging, '解压 验证')
run('/usr/bin/ditto', ['-x', '-k', output, unpacked], staging)
const app = join(unpacked, name)
verify(app)
run('/usr/bin/cmp', ['-s', join(staging, nodeDir, 'bin/node'), join(app, 'Contents/MacOS/node')])
run(join(app, 'Contents/MacOS/node'), [resolve('scripts/verify-mac.mjs'), app], unpacked)
publishZip(staging, output)
run('/usr/bin/ditto', [app, target])
verify(target)
console.log(target)
