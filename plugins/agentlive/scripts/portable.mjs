// Package only the compiled controller, its UI and the runtime dependencies pinned in the lockfile.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'

export const nodeVersion = '24.24.0'
// Stage updates away from an active desktop bundle until verification and an idle quit.
export const releaseDir = process.argv[3] ?? 'release'
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
export function verifiedArchive(file, checksum) {
  const archive = resolve(process.argv[2] ?? file)
  if (basename(archive) !== file || digest(archive) !== checksum)
    throw new Error('Node archive does not match the pinned official distribution: ' + file)
  return archive
}

export function run(cmd, args, cwd) {
  execFileSync(cmd, args, { cwd, timeout: 120000, stdio: 'inherit' })
}

export function copyTo(root, src, dest = src) {
  const file = join(root, dest)
  mkdirSync(dirname(file), { recursive: true })
  copyFileSync(src, file)
}

export function packageController(staging, root, platform, arch) {
  const copy = (src, dest) => copyTo(root, src, dest)
  const web = 'build/portable'
  for (const name of ['index.html', 'agent.svg', 'manifest.webmanifest', 'agentlive.example.json'])
    copy(web + '/' + name, 'dist/' + name)
  for (const name of readdirSync(web + '/assets'))
    if (/^index-[\w-]+\.(js|css)$/.test(name)) copy(web + '/assets/' + name, 'dist/assets/' + name)
  for (const name of ['server', 'shared']) copy('build/' + name + '.js')
  for (const name of readdirSync('server')) if (/^\w+\.ts$/.test(name)) copy('build/server/' + name.replace(/\.ts$/, '.js'))

  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: pkg.name, version: pkg.version, type: 'module', private: true }))
  const prod = new Set(['@anthropic-ai/claude-agent-sdk', '@fastify/multipart', '@fastify/static', 'fastify', 'ws', 'zod'])
  for (const data of [pkg, lock.packages['']]) {
    for (const name of Object.keys(data.dependencies)) {
      if (prod.has(name)) continue
      data.devDependencies[name] = data.dependencies[name]
      delete data.dependencies[name]
    }
  }
  // The SSH transport uses the JS SDK core. No platform CLI, compiler or native add-on is required.
  writeFileSync(join(staging, 'package.json'), JSON.stringify(pkg))
  writeFileSync(join(staging, 'package-lock.json'), JSON.stringify(lock))
  run('npm', ['ci', '--omit=dev', '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund',
    '--no-bin-links', '--os=' + platform, '--cpu=' + arch, '--fetch-retries=0', '--prefer-offline'], staging)
  const modules = join(staging, 'node_modules')
  cpSync(modules, join(root, 'node_modules'), {
    recursive: true,
    filter: (source) => {
      const file = relative(modules, source)
      if (!file) return true
      if (/(^|\/)(\.|tests?$|examples?$|fixtures?$|benchmarks?$|docs?$|__tests__$)/i.test(file)) return false
      const entry = lstatSync(source)
      if (entry.isDirectory()) return true
      return entry.isFile() && (/\.(js|mjs|cjs|json)$/i.test(file) || /^(license|notice|copying)\b/i.test(basename(file)))
    },
  })
  const notices = []
  for (const [folder, item] of Object.entries(lock.packages)) {
    if (!folder || item.dev || item.optional) continue
    const license = readdirSync(folder).filter((n) => /^(licen[cs]e|notice|copying)(\.(txt|md))?$/i.test(n))
    if (item.license === 'SEE LICENSE IN README.md') license.push('README.md')
    notices.push(folder + ' ' + item.version + ' · ' + (item.license ?? ''),
      ...license.map((file) => readFileSync(join(folder, file), 'utf8')))
  }
  writeFileSync(join(root, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n\n'))
}

export function publishZip(staging, output) {
  run('unzip', ['-tq', output], staging)
  publish(staging, output)
}

export function publish(staging, output) {
  mkdirSync(releaseDir, { recursive: true })
  const file = join(releaseDir, output)
  copyFileSync(join(staging, output), file)
  const hash = digest(file)
  writeFileSync(file + '.sha256', hash + '  ' + output + '\n')
  console.log(file, hash)
}
