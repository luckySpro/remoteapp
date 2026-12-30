/**
 * Plugins are separate programs on the computer you sit at. Each serves a small card at a fixed local port:
 * { remoteappPlugin: 1, id, name: { zh, en }, open: '/path', help: '/path', os: ['macos', …] }.
 * RemoteApp adds a button to every computer the plugin can work on, and opens `open`?name=…&host=…&os=… for it.
 * The rules for authors are in docs/PLUGINS.md.
 */
/** Plugins by others get a port in the list. 4179 is for a plugin that is being written: it needs no entry there. */
export const PLUGIN_PORTS = [{ port: 4177, id: 'agentlive' }, { port: 4178, id: 'mount' }, { port: 4179 }];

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
/** What a plugin by someone else says it uses. RemoteApp shows this before installing and cannot enforce it. */
export const PLUGIN_ACCESS = {
  ssh: ['用你的 SSH 登录访问其他电脑', 'Reach other computers with your SSH login'],
  files: ['读写这台电脑上你的文件', 'Read and change your files on this computer'],
  run: ['在这台电脑上运行其他程序', 'Run other programs on this computer'],
  internet: ['连接互联网上的服务', 'Connect to services on the internet'],
};

/**
 * One entry of the signed list for this kind of computer, or null when it is not complete.
 * The words of a plugin by someone else are under `community`, so RemoteApp 0.3.10, which cannot ask first, leaves it out.
 */
export function readOffer(item, platform) {
  const { id, platforms, community } = item || {};
  const { name, about, help } = community || item || {};
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id) || !words(name) || !words(about) || !/^https:\/\//.test(help)) return null;
  const build = platforms?.[platform];
  const offer = { id, name, about, help, version: String(build?.version || ''), size: Number(build?.size) || 0 };
  if (!community) return offer;
  const { author, source, access, port } = community;
  if (typeof author !== 'string' || !author.trim() || !/^https:\/\//.test(source) || !Array.isArray(access) || !Number.isInteger(port)) return null;
  return { ...offer, author, source, access: access.map(String), port };
}

/** Where installed plugins by others answer. The window keeps this, because it reads the list only on the plugin page. */
export const pluginPorts = ({ catalog, platform, installed } = {}) => (catalog?.plugins || [])
  .map((item) => readOffer(item, platform)).filter((offer) => offer?.port && installed?.[offer.id]).map(({ id, port }) => ({ id, port }));

/** Only this computer is asked. A port nobody listens on simply gives no plugin. */
export async function findPlugins(more = []) {
  const found = await Promise.all([...PLUGIN_PORTS, ...more].map(async ({ port, id }) => {
    const origin = 'http://127.0.0.1:' + port;
    try {
      const reply = await fetch(origin + '/remoteapp-plugin.json', { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(1500) });
      const plugin = reply.ok ? readPlugin(await reply.json(), origin) : null;
      return !id || plugin?.id === id ? plugin : null;
    } catch {
      return null;
    }
  }));
  return found.filter((plugin, i) => plugin && found.findIndex((other) => other?.id === plugin.id) === i);
}

const systemName = (os) => String(os).toLowerCase().replace('darwin', 'macos');

/** A computer whose system is not known yet is offered too: the plugin says what is wrong. */
export const worksOn = (plugin, os) => !os || !plugin.os.length || plugin.os.includes(systemName(os));

export const pluginLink = (plugin, { name, url, os }) => plugin.origin + plugin.open + '?' + new URLSearchParams({ name, host: new URL(url).hostname, ...(os && { os: systemName(os) }) });
