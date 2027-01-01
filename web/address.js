/** Computers a person added, and the addresses they type. Used by the RemoteApp window and by the remote page. */

/** Chinese keyboards write ：and 。where an address has : and . */
export const plainAddress = (raw) => String(raw || '').normalize('NFKC').replaceAll('。', '.').trim();

/** Accept "host", "host:port" or an http(s) URL. Only http(s) origins come back. A Tailscale name needs no port. */
export function parseDeviceAddress(raw) {
  const text = plainAddress(raw);
  if (!text) return null;
  try {
    const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
    const tailscale = /\.ts\.net$/i.test(new URL(full ? text : 'http://' + text).hostname);
    const url = new URL(full ? text : (tailscale ? 'https://' : 'http://') + text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const bare = !/:\d+$/.test(text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0]);
    if (bare && tailscale) url.port = 7543;
    else if (bare && !full) url.port = 7544;
    return url.origin;
  } catch {
    return null;
  }
}

/** Tailscale names and addresses, and addresses of local networks. */
export function isPrivateHost(host) {
  if (/\.(ts\.net|local|lan)$|^[^.:[\]]+$/i.test(host)) return true;
  if (/^\[f[cd]|^\[fe[89ab]/i.test(host)) return true;
  const ip = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/)?.slice(1).map(Number);
  return Boolean(ip) && (ip[0] === 10 || ip[0] === 127 || (ip[0] === 192 && ip[1] === 168) || (ip[0] === 169 && ip[1] === 254)
    || (ip[0] === 172 && ip[1] >= 16 && ip[1] < 32) || (ip[0] === 100 && ip[1] >= 64 && ip[1] < 128));
}

/** Only names and addresses of private networks: a link must not be able to add a public website to the list. */
export function readDevices(text) {
  try {
    const list = JSON.parse(text || '[]');
    return (Array.isArray(list) ? list : []).slice(0, 64).flatMap((item) => {
      const origin = parseDeviceAddress(item?.url);
      const name = String(item?.name || '').slice(0, 80);
      return origin && name && isPrivateHost(new URL(origin).hostname) ? [{ name, os: String(item.os || ''), url: origin }] : [];
    });
  } catch {
    return [];
  }
}

/** What to call a computer until it says its own name: "office" for office.tail1234.ts.net, else the address. */
export function nameFromAddress(origin) {
  const { hostname } = new URL(origin);
  return /\.(ts\.net|local|lan)$/i.test(hostname) ? hostname.split('.')[0] : hostname;
}

/**
 * Round trip in milliseconds, or false without an answer. Any answer will do. The first request sets the connection up,
 * so only the next two are timed. A secure page may not ask a plain-http address, so that one counts as unknown: null.
 */
export async function measure(origin) {
  if (location.protocol === 'https:' && origin.startsWith('http:')) return null;
  const ask = () => fetch(origin + '/icon.svg', { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(6000) });
  try {
    await ask();
    const times = [];
    for (let i = 0; i < 2; i += 1) {
      const start = performance.now();
      await ask();
      times.push(performance.now() - start);
    }
    return Math.max(1, Math.round(Math.min(...times)));
  } catch {
    return false;
  }
}
