/** The computers saved on this phone, and the links that lead to them. No page elements here, so tests can load it. */
import { isPrivateHost, nameFromAddress, parseDeviceAddress, readDevices } from './address.js';

/**
 * What a scanned code says: { origin, path }. `path` signs this phone in and is never saved. Null for any other code.
 * A code must lead to the local network or a VPN. A link that somebody types may also be a public name.
 */
export function readCode(text, typed = false) {
  let url;
  try {
    url = new URL(String(text || '').trim());
  } catch {
    return null;
  }
  const origin = parseDeviceAddress(url.href);
  if (!origin || (!typed && !isPrivateHost(url.hostname))) return null;
  const token = /^\/t\/\w+$/i.test(url.pathname) || url.searchParams.has('token');
  if (!token && url.pathname !== '/') return null;
  return { origin, path: token ? url.pathname + url.search : '/' };
}

/** Unlike `readDevices`, an address typed by hand may be a public name: some people have their own domain in a VPN. */
export function readComputers(text) {
  try {
    const list = JSON.parse(text || '[]');
    return (Array.isArray(list) ? list : []).flatMap((item) => {
      const url = parseDeviceAddress(item?.url);
      return url ? [{ url, name: String(item.name || '').slice(0, 80) || nameFromAddress(url), os: String(item.os || ''), named: item.named === true }] : [];
    });
  } catch {
    return [];
  }
}

/** Adds a computer, or fills in what is newly known. A name given on this phone stays. */
export function withComputer(list, { url, name = '', os = '' }) {
  const known = list.find((item) => item.url === url);
  if (!known) return [...list, { url, name: name || nameFromAddress(url), os, named: false }];
  const next = { ...known, name: (!known.named && name) || known.name, os: os || known.os };
  return list.map((item) => (item === known ? next : item));
}

/** The page of a computer reads the look and the other computers from the address, see readSkin in web/launcher.js. */
export function linkTo(origin, { path = '/', skin = '', computers = [] } = {}) {
  const devices = computers.map(({ name, os, url }) => ({ name, os, url }));
  return origin + path + '#' + new URLSearchParams({ skin, devices: JSON.stringify(devices) });
}

/** A computer's page names the others it knows when it switches to one of them. */
export function computersIn(link) {
  const { hash } = new URL(link);
  return hash.startsWith('#skin=') ? readDevices(new URLSearchParams(hash.slice(1)).get('devices')) : [];
}
