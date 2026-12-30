import { existsSync, lstatSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { MAX_BYTES, type Attachment } from '../shared.js'
import { PublicError } from './provider.js'
import { safeName } from './remote.js'

export const inside = (root: string, path: string) => {
  const rel = relative(root, path)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}
export function attachment(name: string, size: number): Attachment {
  if (!safeName(name) || Buffer.byteLength(name) > 220)
    throw new PublicError('附件名不安全或过长，请重命名。')
  if (size > MAX_BYTES) throw new PublicError('附件超过 25 MB。', 413)
  return { id: crypto.randomUUID(), name, size, image: /\.(?:png|gif|jpe?g|webp)$/i.test(name) }
}
export function folders(data: string, id: string) {
  const root = join(data, 'sessions', id)
  return {
    id,
    root,
    input: join(root, 'in'),
    archive: join(root, 'downloads'),
  }
}
export type Folders = ReturnType<typeof folders>

// Check the entire existing parent chain before mkdir can follow a junction or symlink.
export function ensureDirectory(root: string, path: string) {
  if (!safePath(root, path)) throw new PublicError('存储目录包含不安全的路径。')
  mkdirSync(path, { recursive: true, mode: 0o700 })
}

// Require canonical paths, including parents of files that don't yet exist.
export function safePath(root: string, path: string) {
  if (!inside(root, path)) return false
  let current = root
  if (realpathSync(root) !== root) return false
  if (path === root) return true
  for (const part of relative(root, path).split(sep)) {
    if (!safeName(part)) return false
    current = join(current, part)
    const info = lstatSync(current, { throwIfNoEntry: false })
    if (
      info &&
      (info.isSymbolicLink() ||
        !(info.isFile() || info.isDirectory()) ||
        (info.isFile() && info.nlink !== 1) ||
        realpathSync(current) !== current)
    )
      return false
  }
  return true
}

export function publish(dirs: Folders, name: string, bytes: Buffer) {
  const file = attachment(name, bytes.length)
  ensureDirectory(dirs.root, dirs.archive)
  writeFileSync(join(dirs.archive, file.id), bytes, { flag: 'wx', mode: 0o600 })
  return file
}

export function storedPath(dirs: Folders, file: Attachment, upload: boolean) {
  const root = upload ? dirs.input : dirs.archive
  const path = upload ? join(root, file.id, file.name) : join(root, file.id)
  if (!existsSync(path) || !safePath(root, path) || !statSync(path).isFile())
    throw new PublicError('附件已不可用。', 404)
  return path
}
