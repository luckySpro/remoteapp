export type Target = { project: string; id: string }
export const home: Target = { project: '', id: '' }

// These are controller IDs. Neither the remote path nor Claude's resume ID belongs in a link.
export function targetHash(project: string, id = '') {
  return project ? '#/p/' + project + (id ? '/s/' + id : '') : ''
}

export type Computer = { name: string; host: string; windows?: boolean }
// RemoteApp opens #/computer?name=…&host=…&os=… . It only prefills the form: nothing is saved or contacted.
export function readComputer(hash: string): Computer | null {
  if (!hash.startsWith('#/computer?')) return null
  const params = new URLSearchParams(hash.slice(11))
  const given = params.get('host') ?? ''
  if (!given) return null
  // SSH targets are IPv4 or MagicDNS names. For an IPv6 address the form opens with the address left empty.
  const host = /^\[[\da-f:.]+\]$/i.test(given) ? '' : given
  if (host !== '' && !/^[a-z\d][a-z\d.-]{0,200}$/i.test(host)) return null
  const name = (params.get('name') ?? '').replace(/[\x00-\x1f]/g, '').trim().slice(0, 64)
  return { host: host.toLowerCase(), name, ...(params.get('os') === 'windows' && { windows: true }) }
}
// Without a usable address the name RemoteApp gave is all there is to recognize a saved host by.
export const isComputer = (saved: { name: string; address?: string }, { name, host }: Computer) =>
  host ? saved.address?.split('@')[1]?.toLowerCase() === host : !!name && saved.name === name
export const isShortcut = (hash: string) => hash === '#translator' || hash === '#help' || readComputer(hash) !== null

export function readTarget(hash: string): Target | null {
  if (!hash || isShortcut(hash)) return home
  const match = /^#\/p\/([0-9a-f]{24})(?:\/s\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}))?$/.exec(hash)
  return match ? { project: match[1], id: match[2] ?? '' } : null
}
