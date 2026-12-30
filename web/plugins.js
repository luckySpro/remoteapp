/**
 * Plugins are separate programs on the computer you sit at. Each serves a small card at a fixed local port:
 * { remoteappPlugin: 1, id, name: { zh, en }, open: '/path', help: '/path', os: ['macos', …] }.
 * RemoteApp adds a button to every computer the plugin can work on, and opens `open`?name=…&host=…&os=… for it.
 */
export const PLUGIN_PORTS = [4177, 4178];

const isPath = (path) => typeof path === 'string' && /^\/(?!\/)/.test(path);

/** A plugin without instructions is not shown. */
export function readPlugin(card, origin) {
  const { remoteappPlugin, id, name, open, help, os } = card || {};
  if (remoteappPlugin !== 1 || typeof id !== 'string' || !isPath(open) || !isPath(help)) return null;
  const label = (key) => String(name?.[key] || '').trim().slice(0, 12);
  if (!label('zh') || !label('en')) return null;
  return { id, origin, open, help, zh: label('zh'), en: label('en'), os: Array.isArray(os) ? os.map(String) : [] };
}

/** Asks a running plugin to end. `true` when it is working on something and `force` was not given. */
export async function stopPlugin(plugin, force = false) {
  const reply = await fetch(plugin.origin + '/remoteapp-plugin/stop' + (force ? '?force' : ''), { method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(20000) });
  const answer = await reply.json().catch(() => ({ error: 'This version of the plugin has to be closed by hand.' }));
  if (answer.busy) return true;
  if (!reply.ok || !answer.stopping) throw new Error(answer.error || 'HTTP ' + reply.status);
  return false;
}

const words = (value) => (typeof value?.zh === 'string' && typeof value?.en === 'string' ? value : null);
/** One entry of the signed list for this kind of computer, or null when it is not complete. */
export function readOffer(item, platform) {
  const { id, name, about, help, platforms } = item || {};
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id) || !words(name) || !words(about) || !/^https:\/\//.test(help)) return null;
  const build = platforms?.[platform];
  return { id, name, about, help, version: String(build?.version || ''), size: Number(build?.size) || 0 };
}

/** Only this computer is asked. A port nobody listens on simply gives no plugin. */
export async function findPlugins(ports = PLUGIN_PORTS) {
  const found = await Promise.all(ports.map(async (port) => {
    const origin = 'http://127.0.0.1:' + port;
    try {
      const reply = await fetch(origin + '/remoteapp-plugin.json', { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(1500) });
      return reply.ok ? readPlugin(await reply.json(), origin) : null;
    } catch {
      return null;
    }
  }));
  return found.filter(Boolean);
}

const systemName = (os) => String(os).toLowerCase().replace('darwin', 'macos');

/** A computer whose system is not known yet is offered too: the plugin says what is wrong. */
export const worksOn = (plugin, os) => !os || !plugin.os.length || plugin.os.includes(systemName(os));

export const pluginLink = (plugin, { name, url, os }) => plugin.origin + plugin.open + '?' + new URLSearchParams({ name, host: new URL(url).hostname, ...(os && { os: systemName(os) }) });
