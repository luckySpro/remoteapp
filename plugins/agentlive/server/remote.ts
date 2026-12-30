import { isIPv4 } from 'node:net'
import { posix } from 'node:path'
import { z } from 'zod'
import { isWindowsPath, trimPath } from '../shared.js'

const reserved = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i
const sensitive =
  /(?:^\.|^id_(?:rsa|dsa|ed25519|ecdsa)|(?:^|[._-])(?:credentials?|secrets?|tokens?|private[-_]?key|api[-_]?key|passwords?)(?:[._-]|$)|\.(?:key|pem|pfx|p12|crt|cer|env|kdbx|jks|p7b|p8|ppk)$)/i
export function safeName(name: string) {
  return (
    name.length > 0 &&
    !/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name) &&
    !reserved.test(name) &&
    !sensitive.test(name)
  )
}

export function tailIP(host: string) {
  if (!isIPv4(host)) return false
  const [first, second] = host.split('.').map(Number)
  return first === 100 && second >= 64 && second <= 127
}

// EasyTier, a local network or another VPN. Host keys are checked as strictly as on Tailscale.
export function privateIP(host: string) {
  if (!isIPv4(host)) return false
  const [first, second] = host.split('.').map(Number)
  return tailIP(host) || first === 10 || (first === 172 && second >= 16 && second < 32) || (first === 192 && second === 168)
}

const dnsLabel = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
const magicDNS = new RegExp('^' + dnsLabel + '\\.' + dnsLabel + '\\.ts\\.net$')

// Windows computers are reached through Git Bash. There C:\work is /c/work, and every check below uses that form.
export const unixPath = (path: string) =>
  isWindowsPath(path) ? '/' + path[0].toLowerCase() + path.slice(2).replaceAll('\\', '/') : path
export const windowsPath = (path: string) =>
  path.replace(/^\/([a-z])(?=\/|$)/, (_, drive: string) => drive.toUpperCase() + ':').replaceAll('/', '\\')
// CREDEN~1.JSO is another name for credentials.json.
const shortName = /~\d/

export const remoteSchema = z
  .object({
    address: z
      .string()
      .trim()
      .max(240)
      .refine((address) => {
        const [user, host, extra] = address.split('@')
        return (
          /^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/.test(user) &&
          !!host &&
          extra === undefined &&
          (privateIP(host) || magicDNS.test(host))
        )
      }),
    port: z.number().int().min(1).max(65535),
    project: z
      .string()
      .trim()
      .max(1024)
      .transform((s) => (isWindowsPath(s) ? windowsPath(unixPath(trimPath(s))) : trimPath(s)))
      .refine((s) => {
        const path = unixPath(s)
        if (isWindowsPath(s) && (path.length < 4 || shortName.test(path))) return false
        return path.startsWith('/') && path.split('/').slice(1).every(safeName)
      }),
  })
  .strict()

export type Transfer = { input: string; output: string }

export function within(root: string, path: string) {
  return path.startsWith(root + '/') && path.slice(root.length + 1).split('/').every(safeName)
}

// Claude Code on Windows reports C:\work\a.ts. A path without a drive would mean another place there than in Git Bash.
export function reportedPath(path: unknown) {
  if (typeof path !== 'string' || shortName.test(path)) return
  if (isWindowsPath(path)) return unixPath(path)
  if (!/^[\\/]|:/.test(path)) return path.replaceAll('\\', '/')
}

// Remote paths are POSIX even on a Windows controller. Never resolve one against the local disk.
export function toolPath(
  project: string,
  dirs: Transfer,
  tool: string,
  input: Record<string, unknown>,
  cwd = project,
) {
  const glob = tool === 'Glob'
  if (
    glob &&
    (typeof input.pattern !== 'string' || /(?:^|\/)\.|^[/~!]|[:\\\x00-\x1f]|\.\./.test(input.pattern))
  )
    return
  const raw = glob ? (input.path ?? cwd) : input.file_path
  if (
    typeof raw !== 'string' ||
    !raw ||
    raw.length > 4096 ||
    /^~|^\/\/|\\|(?:^|\/)\.\.(?:\/|$)/.test(raw) ||
    !['Glob', 'Read', 'Write', 'Edit'].includes(tool)
  )
    return
  // A previous Bash call can move Claude's working directory.
  if (!posix.isAbsolute(cwd)) return
  const path = posix.resolve(cwd, raw)
  if ((glob && path === project) || within(project, path)) return path
  if (tool === 'Read' && within(dirs.input, path)) return path
  if (!glob && posix.dirname(path) === dirs.output && within(dirs.output, path)) return path
}
