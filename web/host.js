// The RemoteApp window on the computer itself, shown by a thin native shell on every system.
// The shell opens /host.html#k=<local key>&shell=<mac|win>&can=<comma list>, or #t=<ticket> on Linux.
import { measure, nameFromAddress, parseDeviceAddress, readDevices } from './address.js';
import { ICON } from './launcher-icons.js';
import { findPlugins, PLUGIN_ACCESS, pluginLink, pluginPorts, readOffer, stopPlugin, worksOn } from './plugins.js';
import { qrSvg } from './qr.js';

const SKINS = [['glass', '液态玻璃', 'Liquid glass'], ['obsidian', '暗夜微光', 'Night glow'], ['swiss', '瑞士极简', 'Swiss'], ['bento', '柔和便当盒', 'Soft bento'], ['terminal', '极客面板', 'Terminal']];
const BUSY = ['downloading', 'verifying', 'installing'];

const root = document.documentElement;
const $ = (id) => document.getElementById(id);
const read = (area, key) => { try { return window[area].getItem(key) || ''; } catch { return ''; } };
const write = (area, key, value) => { try { window[area].setItem(key, value); } catch { /* private storage */ } };

const boot = new URLSearchParams(location.hash.slice(1));
if (boot.has('k')) {
  write('sessionStorage', 'remoteapp.host', location.hash.slice(1));
  history.replaceState(null, '', location.pathname);
}
if (boot.has('t')) {
  // On Linux a browser shows this page: trade the single-use ticket for the key.
  history.replaceState(null, '', location.pathname);
  const reply = await fetch('/api/ticket', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: boot.get('t') }) }).then((r) => r.json()).catch(() => ({}));
  if (reply.key) write('sessionStorage', 'remoteapp.host', new URLSearchParams({ k: reply.key, shell: 'linux' }));
}
const session = boot.has('k') ? boot : new URLSearchParams(read('sessionStorage', 'remoteapp.host'));
const KEY = session.get('k') || '';
const SHELL = session.get('shell') || 'linux';
const CAN = new Set((session.get('can') || '').split(','));
const MAC = SHELL === 'mac';
document.body.classList.add(SHELL);

const ui = { page: 'main', net: read('localStorage', 'remoteapp.net') || 'ts', pick: '', edit: false, copied: false, address: '', etAddress: '', chosen: false, message: '', gone: '', busy: new Set(), checking: false, add: false, bad: false, plugin: '', confirm: null };
let host = null;
let peers = null;
let plugins = [];
/** What can be installed and what is, as the program around this page knows it. */
let store = null;
/**
 * The computers this one controls, exactly as saved: showing them asks nobody. The list stays here and travels
 * only in the links this window opens. `id`, `type`, `network`, `wake` and `ip` are kept from the search that found the computer.
 */
let devices = [];
try {
  const extra = JSON.parse(read('localStorage', 'remoteapp.controls') || '[]');
  devices = readDevices(JSON.stringify(extra)).map((item) => {
    const { id = '', type = '', network = '', wake = false, ip = '' } = extra.find((saved) => saved.url === item.url) || {};
    return { ...item, id, type, network, wake, ip };
  });
} catch { /* start empty */ }
/** Round trip to each one, or false when it does not answer, and how Tailscale reaches it. */
const reachable = new Map();
let paths = [];
const linkTo = (saved) => saved.url + '/#' + new URLSearchParams({ skin: skin + ',' + night, devices: JSON.stringify(devices.map(({ name, os, url }) => ({ name, os, url }))) });
/** The menu of the Mac shows the same list. */
const shareDevices = () => MAC && native('devices', devices.map((saved) => ({ id: saved.id, name: saved.name, url: linkTo(saved) })));
const saveDevices = () => { write('localStorage', 'remoteapp.controls', JSON.stringify(devices)); shareDevices(); };
const found = (url) => peers?.find((item) => parseDeviceAddress(item.url) === url);
const fromPeer = (peer) => ({ name: peer.name, os: peer.os || '', url: parseDeviceAddress(peer.url), id: peer.id, type: peer.deviceType || '', network: peer.network || '', wake: Boolean(peer.canWake), ip: '' });
const suggestions = () => (peers || []).filter((item) => item.available);
const isAdded = (peer) => devices.some((saved) => saved.url === parseDeviceAddress(peer.url));
let [skin, night] = (read('localStorage', 'remoteapp.skin') || 'glass,same').split(',');
let language = read('localStorage', 'remoteapp.language');

const zh = () => (language || navigator.language || '').toLowerCase().startsWith('zh');
const T = (cn, en) => (zh() ? cn : en);
const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
const ic = (name, size = 18) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;

/* ---------- shell and API ---------- */

function native(action, value) {
  const message = { action, value: value ?? null };
  if (window.webkit?.messageHandlers?.remoteapp) window.webkit.messageHandlers.remoteapp.postMessage(message);
  else if (window.chrome?.webview) window.chrome.webview.postMessage(message);
  else return false;
  return true;
}

async function api(path, body) {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-RemoteApp-Local': KEY, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || 'HTTP ' + response.status), { status: response.status });
  if (response.headers.get('X-Discovery-Complete') === '0') data.partial = true;
  return data;
}

let toastTimer = 0;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2600);
}

/* ---------- pieces ---------- */

const button = (act, label, cls = 'btn', value = '', extra = '') => `<button class="${cls}" data-act="${act}" data-v="${esc(value)}" ${extra}>${label}</button>`;
const sw = (act, on, label, extra = '') => `<button class="sw" role="switch" aria-checked="${Boolean(on)}" data-act="${act}" aria-label="${esc(label)}" ${extra}><span></span></button>`;
const seg = (act, options, now, label, cls = 'seg') => `<div class="${cls}" role="group" aria-label="${esc(label)}">${options.map(([v, name]) => `<button data-act="${act}" data-v="${v}" aria-pressed="${v === now}">${name}</button>`).join('')}</div>`;
const row = (title, sub, control = '') => `<div class="row"><div><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</div>${control}</div>`;
const section = (title, side = '') => `<div class="sec"><h2>${title}</h2>${side ? `<span>${side}</span>` : ''}</div>`;
const note = (icon, title, text, control = '', cls = 'card note') => `<div class="${cls}"><span class="hi">${ic(icon, 20)}</span><div><b>${title}</b><small>${text}</small></div>${control}</div>`;
const thisComputer = () => (MAC ? T('这台 Mac', 'this Mac') : T('这台电脑', 'this computer'));
const missing = () => [
  ['screen', 'screen', T('屏幕录制', 'Screen recording'), T('让其他设备看到窗口画面', 'Lets your other devices see windows'), host.screenRecording],
  ['control', 'cursor', T('辅助功能', 'Accessibility'), T('让其他设备操作鼠标和键盘', 'Lets your other devices use the mouse and keyboard'), host.accessibility],
];
const blocked = () => MAC && missing().some((item) => !item[4]);
const direct = () => host?.direct || {};
const easytier = () => host?.easytier || {};
const easytierAddresses = () => {
  const fromEt = easytier().addresses || [];
  if (fromEt.length) return fromEt;
  return (direct().addresses || []).filter((item) => item.kind === 'easytier');
};
const hasEasyTier = () => Boolean(easytier().running || easytierAddresses().length);
const activeNet = () => (ui.net === 'et' && !hasEasyTier() ? 'ts' : ui.net);
const firstRun = () => !ui.chosen && direct().chosen === false;

function passwordField() {
  return `<div class="pw"><label for="pw">${T('连接密码', 'Connection password')}</label><div class="inp"><input id="pw" type="password" autocomplete="new-password" maxlength="128" placeholder="${T('至少 8 个字符', 'At least 8 characters')}"><button data-act="eye" aria-label="${T('显示或隐藏密码', 'Show or hide the password')}">${ic('eye')}</button></div><small${ui.message ? ' class="err" role="alert"' : ''}>${esc(ui.message) || T('在其他设备上连接时使用。', 'You type it on your other devices.')}</small></div>`;
}

/* ---------- pages ---------- */

function titleBar(page) {
  const status = host && page === 'main'
    ? (blocked() ? `<span class="pill warn"><i></i>${T('需要授权', 'Needs permission')}</span>` : `<span class="pill"><i></i>${host.connections ? T(`${host.connections} 个连接`, `${host.connections} connected`) : T('就绪', 'Ready')}</span>`)
    : '';
  const middle = page === 'main'
    ? seg('net', hasEasyTier() ? [['ts', 'Tailscale'], ['et', 'EasyTier'], ['lan', T('局域网 / VPN', 'LAN / VPN')]] : [['ts', 'Tailscale'], ['lan', T('局域网 / VPN', 'LAN / VPN')]], activeNet(), T('连接方式', 'Connection'), 'seg dots')
    : `<b class="wt">${page === 'settings' ? T('设置', 'Settings') : page === 'plugins' ? T('插件', 'Plugins') : 'RemoteApp'}</b>`;
  const left = page === 'settings' || page === 'plugins' ? button('back', ic('back', 16) + T('返回', 'Back'), 'ghost') : '';
  return `<div class="tbar"><div class="tl">${left}</div>${middle}<div class="tr">${status}</div></div>`;
}

function firstPage() {
  const option = (value, icon, title, text) => `<button data-act="pick" data-v="${value}" aria-pressed="${ui.pick === value}"><span class="hi">${ic(icon, 20)}</span><b>${title}</b><small>${text}</small></button>`;
  const label = ui.pick === 'free' ? T('允许无密码直连', 'Allow without a password') : ui.pick ? T('保存密码并开始', 'Save password and start') : T('请选择一种方式', 'Choose one');
  return `<div class="welcome"><img src="/icon.svg" alt="" width="56" height="56"><h1>${T(`怎样连接${thisComputer()}？`, `How do you want to connect to ${thisComputer()}?`)}</h1><p>${T('选一种方式。以后可以在设置里更改。', 'Choose one. You can change it later in Settings.')}</p></div>
  <div class="choices" role="group" aria-label="${T('连接方式', 'Connection')}">${option('password', 'lock', T('设置密码', 'Set a password'), T('Tailscale、EasyTier、局域网和 VPN 都能连接。每台设备输入一次密码，之后自动连接。', 'Works over Tailscale, EasyTier, LAN and VPN. Type it once on each device.'))}${option('free', 'shield', T('无密码直连', 'No password'), T('只有你自己 Tailscale 里的设备能连接，打开即用。局域网设备不能连接。', 'Only devices in your own Tailscale network can connect. LAN devices cannot.'))}</div>
  ${ui.pick === 'password' ? passwordField() : ''}${button('start', label, 'btn big', '', ui.pick && !ui.busy.has('direct') ? '' : 'disabled')}`;
}

function updateNotice() {
  const update = host.update || {};
  const wrap = (icon, title, body, control = '') => `<div class="notice"><span class="hi">${ic(icon)}</span><div><b>${title}</b>${body}</div>${control}</div>`;
  if (BUSY.includes(update.state)) {
    const percent = update.state === 'downloading' ? Math.round((update.progress || 0) * 100) : 100;
    const title = update.state === 'downloading' ? T(`正在下载 ${percent}%`, `Downloading ${percent}%`) : T('正在安装，窗口会自动重新打开', 'Installing. This window will reopen');
    return wrap('down', title, `<div class="prog"><i style="width:${percent}%"></i></div>`);
  }
  if (update.launching) return wrap('down', T('请在终端里完成更新', 'Finish the update in the terminal'), '');
  if (!update.available) return '';
  if (update.state === 'error') return wrap('down', T('更新没有完成', 'The update did not finish'), `<small>${esc(update.error)}</small>`, button('update', T('重试', 'Try again')));
  return wrap('down', T(`可以更新到 ${esc(update.available)}`, `Version ${esc(update.available)} is available`), `<small>${T('更新后自动重新打开，正在进行的远程会断开几秒。', 'RemoteApp reopens by itself. Remote sessions pause for a few seconds.')}</small>`, button('update', T('更新', 'Update'), 'btn', '', ui.busy.has('update') ? 'disabled' : ''));
}

function links() {
  const net = activeNet();
  if (net === 'ts') {
    if (!host.url) return null;
    const url = host.url.replace(/\/$/, '');
    // Scanning signs a phone in, so the password is not needed there. The copied link never carries it.
    return { copy: url, qr: direct().tailnetOpen || !direct().token ? url : url + '/t/' + direct().token };
  }
  if (net === 'et') {
    const list = easytierAddresses();
    const now = list.find((item) => item.url === ui.etAddress) || list[0];
    return now ? { copy: now.url, qr: now.qrUrl || now.shareUrl || now.url, list, now, selectId: 'etAddress' } : null;
  }
  const list = direct().addresses || [];
  const now = list.find((item) => item.url === ui.address) || list[0];
  return now ? { copy: now.url, qr: now.qrUrl || now.shareUrl || now.url, list, now, selectId: 'address' } : null;
}

function shareCard() {
  const net = activeNet();
  const isEt = net === 'et';
  const isDirectNet = net === 'lan' || isEt;
  if (isDirectNet && !direct().passwordSet) {
    return note(
      'lock',
      isEt ? T('EasyTier 连接需要密码', 'EasyTier connections need a password') : T('局域网连接需要密码', 'LAN connections need a password'),
      T('你选择了无密码直连，目前只有 Tailscale 里的设备能连接。设置密码后即可同时支持 EasyTier 和局域网。', 'You chose no password, so only devices in your Tailscale network can connect. Set a password to also use EasyTier and LAN.'),
      button('topw', T('设置密码', 'Set password')),
    );
  }
  if (isDirectNet && !direct().enabled) {
    return note(
      'devices',
      isEt ? T('EasyTier / 直连监听已关闭', 'EasyTier / Direct connections are off') : T('局域网 / VPN 连接已关闭', 'LAN / VPN connections are off'),
      T('打开后，EasyTier、局域网或 VPN 里的设备可用密码连接，不影响 Tailscale 同时使用。', 'Turn this on to let devices on EasyTier, LAN or VPN connect with the password alongside Tailscale.'),
      button('lanon', T('打开', 'Turn on')),
    );
  }
  if (isDirectNet && direct().error) {
    return note('devices', isEt ? T('EasyTier / 直连监听没有打开', 'EasyTier / Direct connections could not start') : T('局域网 / VPN 连接没有打开', 'LAN / VPN connections could not start'), esc(direct().error), button('settings', T('设置', 'Settings')));
  }
  const link = links();
  if (!link) {
    if (isEt) {
      return note('devices', T('EasyTier 没有连接', 'EasyTier is not connected'), T('启动并加入 EasyTier 网络后会自动显示地址。', 'Start EasyTier and join a network to see its address here.'));
    }
    return isDirectNet
      ? note('devices', T('没有找到可用的网络', 'No network found'), T('连接 Wi-Fi、网线或 VPN 后会自动显示。', 'Connect to Wi-Fi, Ethernet or a VPN.'))
      : note('devices', T('Tailscale 没有连接', 'Tailscale is not connected'), esc(host.networkError) || T('打开并登录 Tailscale 后会自动显示。', 'Open Tailscale and sign in.'), button('open', T('获取 Tailscale', 'Get Tailscale'), 'act', 'https://tailscale.com/download'));
  }
  const several = link.list?.length > 1 ? `<select id="${link.selectId || 'address'}" aria-label="${T('网络地址', 'Network address')}">${link.list.map((item) => `<option value="${esc(item.url)}" ${item === link.now ? 'selected' : ''}>${esc(item.label)}</option>`).join('')}</select>` : '';
  const open = !isDirectNet && direct().tailnetOpen;
  return `<div class="card hero"><div class="hl"><div class="who"><span class="hi">${ic(host.deviceType === 'laptop' || MAC ? 'laptop' : 'pc', 22)}</span><div><b>${esc(host.name)}</b><small>${T('用手机扫码，或复制链接', 'Scan with a phone, or copy the link')}</small>${several}</div></div>
   ${button('copy', ui.copied ? ic('check', 15) + T('已复制', 'Copied') : ic('link', 15) + T('复制链接', 'Copy link'), ui.copied ? 'btn ok' : 'btn', link.copy)}</div><div class="qr">${qrSvg(link.qr, T('连接二维码', 'Connection QR code'))}</div></div>
   <button class="access" data-act="settings">${ic(open ? 'shield' : 'lock', 16)}<span>${open ? T('你的 Tailscale 设备无需密码', 'Your Tailscale devices need no password') : T('新设备需要输入密码，扫码则不用', 'New devices need the password. Scanning does not')}</span><em>${T('更改', 'Change')}</em></button>`;
}

const osName = (os) => ({ macos: 'macOS', darwin: 'macOS', windows: 'Windows', linux: 'Linux' }[String(os || '').toLowerCase()] || os || '');
const deviceIcon = (type, os) => (/server|linux/i.test(type || os) ? 'server' : type === 'laptop' ? 'laptop' : 'pc');
/** What Tailscale on this computer knows of a saved one. */
const known = (saved) => paths.find((item) => (saved.id && item.id === saved.id) || parseDeviceAddress(item.url) === saved.url);

/** Found on EasyTier, or typed with an address next to the one this computer has there. */
const onEasyTier = (saved) => saved.network === 'easytier' || Boolean(easytier().ipv4) && new URL(saved.url).hostname.replace(/\.\d+$/, '') === easytier().ipv4.replace(/\.\d+$/, '');

/** "直接连接", "经 Tailscale 中继 tok" or "局域网或 VPN". Empty while Tailscale has not said. */
function route(saved) {
  if (onEasyTier(saved)) {
    const path = found(saved.url)?.networkPath;
    return path === 'direct' ? T('EasyTier 直连', 'Direct over EasyTier') : path === 'relay' ? T('经 EasyTier 中继', 'Through an EasyTier relay') : 'EasyTier';
  }
  if (!/\.ts\.net$/i.test(new URL(saved.url).hostname)) return T('局域网或 VPN', 'LAN or VPN');
  const path = known(saved)?.networkPath || '';
  if (path === 'direct') return T('直接连接', 'Direct');
  if (path === 'peer-relay') return T('经自己的中继', 'Through your own relay');
  return path.startsWith('relay:') ? T('经 Tailscale 中继 ', 'Through Tailscale relay ') + path.slice(6) : '';
}

/** The Tailscale address, or the one typed for a computer on a local network. */
const ipOf = (saved) => { const { hostname } = new URL(saved.url); return /\.ts\.net$/i.test(hostname) ? saved.ip : /^[\d.]+$|^\[/.test(hostname) && hostname !== saved.name ? hostname : ''; };

/** "3 天前在线". Empty when it is online or Tailscale has never seen it. */
function lastSeen(saved) {
  const node = known(saved);
  const minutes = (Date.now() - Date.parse(node?.lastSeen)) / 60000;
  if (!node || node.online || !(minutes >= 0 && minutes < 5e6)) return '';
  const [count, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 1440 ? [minutes / 60, 'hour'] : [minutes / 1440, 'day'];
  const ago = new Intl.RelativeTimeFormat(zh() ? 'zh-CN' : 'en').format(-Math.max(1, Math.floor(count)), unit);
  return T(ago.replace(/\d+/, '$& ') + '在线', 'online ' + ago);
}

/** Keeps the system and address with the list, so that they are there at once next time. */
function learn() {
  let changed = false;
  for (const saved of devices) {
    const { os = '', ip = '' } = known(saved) || {};
    if ((os && os !== saved.os) || (ip && ip !== saved.ip)) { saved.os = os || saved.os; saved.ip = ip || saved.ip; changed = true; }
  }
  if (changed) saveDevices();
}

function deviceRow(saved) {
  const ms = reachable.get(saved.url);
  const off = ms === false;
  const state = off ? [T('现在连不上', 'Not reachable now'), lastSeen(saved)]
    : ms === undefined ? [T('正在测量延迟', 'Measuring the delay')]
      : [ms && T(`${ms} 毫秒`, `${ms} ms`), route(saved)];
  const sub = [osName(saved.os), ...state, ipOf(saved)].filter(Boolean).join(T('，', ', '));
  const action = off && saved.wake
    ? button('wake', ui.busy.has(saved.id) ? T('正在唤醒', 'Waking') : T('唤醒', 'Wake'), 'act sub', saved.id, ui.busy.has(saved.id) ? 'disabled' : '')
    : button('peer', T('连接', 'Connect'), 'act', saved.url);
  const extra = plugins.filter((plugin) => worksOn(plugin, saved.os)).map((plugin) => button('plugin', esc(T(plugin.zh, plugin.en)), 'act sub', plugin.id + ' ' + saved.url)).join('');
  return `<div class="dev"><span class="hi">${ic(deviceIcon(saved.type, saved.os))}</span><div title="${esc(sub + '\n' + new URL(saved.url).host)}"><b>${esc(saved.name)}</b><small>${esc(sub)}</small></div>${extra}${action}${button('remove', ic('close', 15), 'ib rm', saved.url, `aria-label="${esc(T('移除 ', 'Remove ') + saved.name)}" title="${T('从列表移除', 'Remove from the list')}"`)}</div>`;
}

/** Opened by the plus, and stays open so that several can be added. Computers are searched for only while it is open. */
function addSheet() {
  const near = suggestions();
  const plus = (peer) => isAdded(peer) ? `<span class="done">${ic('check', 16)}${T('已添加', 'Added')}</span>` : button('addfound', ic('plus', 16), 'plus', peer.id, `aria-label="${esc(T('添加 ', 'Add ') + peer.name)}" title="${T('添加', 'Add')}"`);
  const row = (peer) => {
    const ip = peer.network === 'easytier' && peer.dns !== peer.name ? peer.dns : '';
    const sub = [osName(peer.os), peer.latencyMs && T(`${peer.latencyMs} 毫秒`, `${peer.latencyMs} ms`), ip].filter(Boolean).join(T('，', ', '));
    return `<div class="dev"><span class="hi">${ic(deviceIcon(peer.deviceType, peer.os))}</span><div><b>${esc(peer.name)}</b><small>${esc(sub)}</small></div>${plus(peer)}</div>`;
  };
  const group = (title, list) => list.length ? `<h3>${title}</h3>${list.map(row).join('')}` : '';
  const inEasyTier = near.filter((peer) => peer.network === 'easytier');
  const results = !peers
    ? `<h3>${hasEasyTier() ? T('正在 Tailscale 和 EasyTier 里查找', 'Looking on Tailscale and EasyTier') : T('正在你的 Tailscale 里查找', 'Looking in your Tailscale network')}<i class="spin"></i></h3>`
    : group(T('在你的 Tailscale 里找到', 'Found in your Tailscale network'), near.filter((peer) => peer.network !== 'easytier'))
      + group(T('在你的 EasyTier 里找到', 'Found in your EasyTier network'), inEasyTier)
      + (hasEasyTier() && !inEasyTier.length ? `<h3>${T('EasyTier 里没有找到电脑', 'No computer found on EasyTier')}</h3><small>${T('在那台电脑上设置连接密码，并打开“局域网和 VPN 连接”，才能找到它。', 'It can be found once it has a connection password and “LAN and VPN connections” is on.')}</small>` : '');
  return `<div class="veil" data-act="add"></div><div class="card sheet" role="dialog" aria-modal="true" aria-labelledby="addtitle"><div class="sheethead"><h2 id="addtitle">${T('添加电脑', 'Add a computer')}</h2>${button('add', T('完成', 'Done'), 'act')}</div>
   ${results}
   <label for="newurl">${near.length ? T('或者输入网址', 'Or enter its address') : T('输入网址', 'Enter its address')}</label>
   <div class="inp"><input id="newurl" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${hasEasyTier() ? 'office.tail1234.ts.net / 10.144.144.2' : 'office.tail1234.ts.net'}">${button('adddev', ic('plus', 16), 'plus', '', `aria-label="${T('添加', 'Add')}" title="${T('添加', 'Add')}"`)}</div>
   <small${ui.bad ? ' class="err" role="alert"' : ''}>${ui.bad ? T('这个网址不对。只能添加 Tailscale、EasyTier、局域网或 VPN 里的电脑。', 'That address does not work. Only computers on Tailscale, EasyTier, your local network or a VPN can be added.') : T('在那台电脑的 RemoteApp 窗口里点“复制链接”就能得到。', 'Click “Copy link” in the RemoteApp window of that computer to get it.')}</small></div>`;
}

function mainPage() {
  let out = updateNotice();
  if (blocked()) {
    out += section(T(`还差 ${missing().filter((item) => !item[4]).length} 项授权`, 'Permissions needed'));
    out += `<div class="list">${missing().map(([key, icon, title, text, done]) => `<div class="dev"><span class="hi">${ic(icon)}</span><div><b>${title}</b><small>${text}</small></div>${done ? `<span class="done">${ic('check', 16)}${T('已允许', 'Allowed')}</span>` : button('permission', T('打开系统设置', 'Open settings'), 'act', key)}</div>`).join('')}</div>`;
  } else if (host.desktopSessionUnavailable) {
    out += note('screen', T('没有找到桌面', 'No desktop found'), T('在已登录的桌面里启动 RemoteApp，才能共享画面。', 'Start RemoteApp inside a signed-in desktop to share it.'));
  }
  out += section(T(`共享${thisComputer()}`, `Share ${thisComputer()}`)) + shareCard();
  out += section(T('我控制的电脑', 'Computers I control'), button('add', ic('plus', 16), 'plus', '', `aria-label="${T('添加电脑', 'Add a computer')}" title="${T('添加电脑', 'Add a computer')}"`));
  out += devices.length
    ? `<div class="list">${devices.map(deviceRow).join('')}</div>`
    : note('devices', T('还没有添加电脑', 'No computers yet'), T('点右上方的加号，添加你要控制的电脑。', 'Click the plus above to add a computer you want to control.'), '', 'card note');
  return out;
}

const PLUGIN_ERRORS = {
  'The download was interrupted.': '下载中断了。请检查网络后重试。',
  'The download is damaged.': '下载的文件不完整，没有安装。请重试。',
  'The package cannot be unpacked.': '安装包解压失败。请检查磁盘空间后重试。',
  'The plugin folder cannot be written.': '插件文件夹写不进去。请检查磁盘空间，并确认插件已经停止。',
  'The plugin folder cannot be removed.': '插件文件夹删不掉。请确认插件已经停止。',
  'The plugin is still running.': '插件还在运行。请先停止它。',
  'This version of the plugin has to be closed by hand.': '这个旧版本不能从这里停止。请先手动退出它，再安装新版。',
  'The plugin did not start.': '插件没有启动。请更新或重新安装它。',
  'This plugin is not available for this computer.': '这个插件不支持这台电脑的系统。',
  'Another plugin is being installed.': '正在安装另一个插件，请稍等。',
  'The plugin list is not signed by RemoteApp.': '插件列表的签名不对，没有使用它。',
};
const pluginError = (text) => T(PLUGIN_ERRORS[text] || text, text);
const megabytes = (size) => `${size < 1e7 ? (size / 1e6).toFixed(1) : Math.round(size / 1e6)} MB`;

/** Plugins are listed with their size before anything is downloaded. Every one says how to use it, installed or not. */
function pluginList() {
  const { catalog, platform = '', installed = {}, loading, error, job, failed } = store || {};
  const offers = (catalog?.plugins || []).map((item) => readOffer(item, platform)).filter(Boolean);
  // One that is running or installed is shown even when the list cannot be read.
  for (const id of new Set([...Object.keys(installed), ...plugins.map((item) => item.id)])) {
    const live = plugins.find((item) => item.id === id);
    if (!offers.some((item) => item.id === id)) offers.push({ id, name: live || { zh: id, en: id }, about: { zh: '', en: '' }, help: '', version: '', size: 0 });
  }
  const working = Boolean(job || ui.plugin);
  const cards = offers.map(({ id, name, about, help, version, size, author, source, access = [] }) => {
    const live = plugins.find((item) => item.id === id);
    const own = installed[id];
    const newer = own && version && version !== own;
    const installing = job?.id === id;
    const state = installing ? (job.state === 'downloading' ? T(`正在下载 ${Math.round(job.progress * 100)}%`, `Downloading ${Math.round(job.progress * 100)}%`) : T('正在安装', 'Installing'))
      : ui.plugin === id ? T('请稍等', 'One moment')
        : live ? T('正在运行', 'Running') : own ? T('已停止', 'Stopped') : version ? T('未安装', 'Not installed') : T('不支持这台电脑的系统', 'Not available for this computer');
    const facts = [state, own && T('版本 ', 'Version ') + own, (!own || newer) && size && (installing ? T('共 ', 'of ') : T('下载 ', 'Download ')) + megabytes(size)].filter(Boolean).join(T('，', ', '));
    const act = (name, label, cls = 'act sub') => button(name, label, cls, id, working ? 'disabled' : '');
    const guide = live ? live.origin + live.help : help;
    const problem = failed?.id === id ? failed.error : '';
    return `<div class="row full plug"><div class="ph"><span class="hi">${ic(id === 'mount' ? 'folder' : 'code')}</span><div><b>${esc(T(name.zh, name.en))}</b><small>${esc(facts)}</small></div>${live ? '<i class="on"></i>' : ''}</div>
     ${about.zh ? `<small>${esc(T(about.zh, about.en))}</small>` : ''}
     ${author ? `<small>${esc(T(`第三方插件，作者：${author}`, `By someone else: ${author}`))}</small>` : ''}
     ${installing ? `<div class="prog"><i style="width:${job.state === 'downloading' ? Math.round(job.progress * 100) : 100}%"></i></div>` : ''}
     ${problem ? `<small class="err" role="alert">${esc(pluginError(problem))}</small>` : ''}
     ${ui.confirm?.id === id && ui.confirm.what === 'add' ? `<div class="ask" role="alert"><small>${T('这个插件不是 RemoteApp 开发的。它会以你的身份运行，能做你在这台电脑上能做的事。', 'RemoteApp did not make this plugin. It runs as you and can do what you can do on this computer.')}</small>
     <small>${T('作者说明它会：', 'The author says it will: ')}${esc(access.map((key) => (PLUGIN_ACCESS[key] ? T(...PLUGIN_ACCESS[key]) : key)).join(T('；', '; ')) || T('只提供自己的页面', 'only show its own page'))}${T('。RemoteApp 不能限制它。', '. RemoteApp cannot restrict it.')}</small>
     <div class="acts">${button('open', T('查看源代码', 'Source code'), 'act sub', source)}${button('plugno', T('取消', 'Cancel'), 'act sub')}${button('plugyes', T('信任并安装', 'Trust and install'), 'act')}</div></div>`
    : ui.confirm?.id === id ? `<div class="ask" role="alert"><small>${ui.confirm.what === 'remove' ? T('确定卸载？它的设置会保留。', 'Uninstall it? Its settings are kept.') : T('它正在工作。现在停止会中断正在做的事。', 'It is working on something. Stopping interrupts that.')}</small><div class="acts">${button('plugno', T('取消', 'Cancel'), 'act sub')}${button('plugyes', ui.confirm.what === 'remove' ? T('卸载', 'Uninstall') : T('仍然停止', 'Stop anyway'), 'act')}</div></div>`
    : `<div class="acts">${guide ? button('open', T('使用说明', 'How to use'), 'act sub', guide) : ''}${!own ? '' : act('plugremove', T('卸载', 'Uninstall'))}${live ? act('plugstop', T('停止', 'Stop')) + button('open', T('打开', 'Open'), 'act sub', live.origin) : own ? act('plugstart', T('启动', 'Start'), newer ? 'act sub' : 'act') : ''}${newer && !installing ? act('pluginstall', T(`更新到 ${esc(version)}`, `Update to ${esc(version)}`), 'act') : !own && !live && version && !installing ? act('pluginstall', problem ? T('重试', 'Try again') : T('下载并安装', 'Download and install'), 'act') : ''}</div>`}</div>`;
  });
  if (cards.length) return cards;
  if (!managed()) return [row(T('现在不能管理插件', 'Plugins cannot be managed here'), T('请在 RemoteApp 自己的窗口里打开这一页。', 'Open this page in the window of RemoteApp itself.'))];
  if (!store || loading) return [row(T('正在读取插件列表', 'Reading the list of plugins'), '', '<i class="spin"></i>')];
  return [row(T('没有读到插件列表', 'The list of plugins could not be read'), error && error !== 'offline' ? esc(pluginError(error)) : T('需要能打开 github.com。请检查网络后重试。', 'github.com has to be reachable. Check the network and try again.'), button('plugrefresh', T('重试', 'Try again'), 'act'))];
}

function pluginsPage() {
  return `<p class="lead">${T('插件是单独下载的程序，装在你面前的这台电脑上。不装插件，RemoteApp 的大小和功能都不变。', 'Plugins are separate downloads for the computer you sit at. Without them RemoteApp stays as it is.')}</p>`
    + `<div class="list rows">${pluginList().join('')}</div>`
    + `<p class="lead">${T('插件运行时，“我控制的电脑”里每台电脑旁边会多出它的按钮。', 'While a plugin runs, its button appears next to each computer under “Computers I control”.')}</p>`;
}

function settingsPage() {
  const access = direct();
  const update = host.update || {};
  const has = (name) => CAN.has(name);
  const rows = (...items) => `<div class="list rows">${items.filter(Boolean).join('')}</div>`;
  const lan = access.passwordSet && row(T('局域网和 VPN 连接', 'LAN and VPN connections'), access.error ? `<span class="err">${esc(access.error)}</span>` : T('端口', 'Port') + ' ' + access.port, `<div class="ctl">${access.enabled ? `<input class="port" id="port" inputmode="numeric" maxlength="5" value="${access.port}" aria-label="${T('端口', 'Port')}">` : ''}${sw('lan', access.enabled, T('局域网和 VPN 连接', 'LAN and VPN connections'))}</div>`);
  return section(T('连接', 'Connection')) + rows(
    row(T('Tailscale 设备无密码直连', 'Tailscale devices without a password'), access.passwordSet ? T('只对你自己 Tailscale 里的设备有效', 'Only for devices in your own Tailscale network') : T('设置密码后才能关闭', 'Set a password before turning this off'), sw('free', access.tailnetOpen, T('Tailscale 设备无密码直连', 'Tailscale devices without a password'), access.passwordSet ? '' : 'disabled')),
    row(T('连接密码', 'Connection password'), access.passwordSet ? T('已设置。更改后，所有设备要重新输入', 'Set. Changing it signs every device out') : T('未设置，局域网和 VPN 设备不能连接', 'Not set, so LAN and VPN devices cannot connect'), ui.edit ? '' : button('topw', access.passwordSet ? T('更改密码', 'Change password') : T('设置密码', 'Set password'), 'act')),
    ui.edit && `<div class="row full">${passwordField()}<div class="acts">${button('cancelpw', T('取消', 'Cancel'), 'btn sec2')}${button('savepw', T('保存密码', 'Save password'), 'btn', '', ui.busy.has('direct') ? 'disabled' : '')}</div></div>`,
    lan,
    has('unlock') && row(T('远程解锁', 'Remote unlock'), unlockOn() || !host.remoteUnlock ? T('锁屏后也能从其他设备解锁', 'Unlock from your other devices when the screen is locked') : T('重新打开一次，以后升级不会失效', 'Turn it on once more so that updates cannot break it'), sw('unlock', unlockOn(), T('远程解锁', 'Remote unlock'), ui.busy.has('unlock') ? 'disabled' : '')),
    has('vdd') && !host.virtualDisplayDriverInstalled && row(T('虚拟显示器', 'Virtual display'), T('没有接显示器时也能打开桌面', 'Open the desktop without a monitor attached'), button('vdd', T('安装', 'Install'), 'act')),
  ) + section(T('皮肤', 'Skin')) + rows(
    `<div class="row full"><div class="skinpick" role="group" aria-label="${T('皮肤', 'Skin')}">${SKINS.map(([key, cn, en]) => `<button data-act="skin" data-v="${key}" aria-pressed="${key === skin}"><span class="mini" data-skin="${key}"><i></i><b></b><em></em></span>${T(cn, en)}</button>`).join('')}</div></div>`,
    row(T('系统变深色时', 'When the system is dark'), '', seg('night', [['same', T('不变', 'Same')], ['obsidian', T('暗夜微光', 'Night glow')], ['terminal', T('极客面板', 'Terminal')]], night, T('系统变深色时', 'When the system is dark'))),
  ) + section(T('通用', 'General')) + rows(
    row(T('登录时启动', 'Start at login'), '', sw('login', host.launchAtLogin, T('登录时启动', 'Start at login'), ui.busy.has('launchAtLogin') ? 'disabled' : '')),
    host.autoUpdate != null && row(T('自动更新', 'Automatic updates'), host.autoUpdateAsks ? T('安装前 Windows 会请你确认，打开远程解锁后不用确认', 'Windows asks you first, unless remote unlock is on') : T('没有人连接、电脑空闲几分钟后自动安装', 'Installed when nobody is connected and the computer has been idle for a few minutes'), sw('auto', host.autoUpdate, T('自动更新', 'Automatic updates'))),
    row(T('语言', 'Language'), '', seg('lang', [['', T('跟随系统', 'System')], ['zh-Hans', '中文'], ['en', 'English']], language, T('语言', 'Language'))),
  ) + (['on', 'off'].includes(host.privacyScreen) ? section(T('隐私屏', 'Privacy screen')) + rows(
    `<div class="row full"><div class="privacy"><div><b>${T('这台电脑屏幕上显示的画面', 'What the screens of this computer show')}</b><small>${ui.picture ? T('你选的图片。打开隐私屏时会铺满屏幕，并写明正在远程使用', 'Your picture. It fills the screens while the privacy screen is on, with a note that the computer is in use')
    : T('随机生成的几何图形，每分钟换一张。也可以换成自己的图片', 'Shapes drawn at random, new ones every minute. You can also use a picture of your own')}</small></div>${ui.picture ? `<img src="${ui.picture}" alt="">` : ''}</div>
     <div class="acts">${ui.picture ? button('nopicture', T('恢复默认', 'Use the default'), 'act sub', '', ui.busy.has('picture') ? 'disabled' : '') : ''}${button('picture', ui.picture ? T('换一张', 'Change') : T('选择图片', 'Choose a picture'), 'act', '', ui.busy.has('picture') ? 'disabled' : '')}</div></div>`,
  ) : '') + section(T('插件', 'Plugins')) + rows(
    row(T('插件管理', 'Manage plugins'), plugins.length ? T('正在运行：', 'Running: ') + esc(plugins.map((item) => T(item.zh, item.en)).join(T('、', ', '))) : T('远程开发、挂载其他电脑的文件夹，按需下载', 'Remote development, folders of other computers and more, as separate downloads'), button('plugins', T('打开', 'Open'), 'act')),
  ) + section(T('关于', 'About')) + rows(
    row('RemoteApp ' + esc(update.current), T('开源软件，AGPL-3.0 许可，基于 TailRemote 修改', 'Open source, AGPL-3.0, based on TailRemote'), update.available ? button('update', T(`更新到 ${esc(update.available)}`, `Update to ${esc(update.available)}`), 'act') : button('check', ui.checking ? T('正在检查', 'Checking') : T('检查更新', 'Check for updates'), 'act', '', ui.checking ? 'disabled' : '')),
    row(T('源代码', 'Source code'), 'github.com/luckySpro/remoteapp', button('open', T('打开', 'Open'), 'act', 'https://github.com/luckySpro/remoteapp')),
  );
}

function footer() {
  const unlock = CAN.has('unlock') ? `<label>${sw('unlock', unlockOn(), T('远程解锁', 'Remote unlock'), ui.busy.has('unlock') ? 'disabled' : '')}${T('远程解锁', 'Remote unlock')}</label>` : '';
  return `<div class="foot"><span class="ver">v${esc(host.update?.current)}</span><div>${unlock}<label>${sw('login', host.launchAtLogin, T('登录时启动', 'Start at login'), ui.busy.has('launchAtLogin') ? 'disabled' : '')}${T('登录时启动', 'Start at login')}</label>${button('settings', ic('gear'), 'ib', '', `aria-label="${T('设置', 'Settings')}"`)}</div></div>`;
}

/** An update closes this window. The program around it waits while something here would be lost. */
let unsaved;
function tellUnsaved() {
  const next = ui.busy.size > 0 || Boolean(ui.plugin) || (ui.page === 'plugins' && Boolean(store?.job))
    || [...document.querySelectorAll('#host input')].some((input) => input.value !== input.defaultValue);
  if (next !== unsaved) native('unsaved', next);
  unsaved = next;
}

/* ---------- drawing ---------- */

let drawn = '';
let drawnPage = '';
function render() {
  root.lang = zh() ? 'zh-Hans' : 'en';
  let page = 'wait';
  let html;
  if (ui.gone) {
    html = titleBar('wait') + `<div class="wbody">${note('devices', ui.gone === 'key' ? T('请重新打开 RemoteApp', 'Open RemoteApp again') : T('RemoteApp 没有运行', 'RemoteApp is not running'), ui.gone === 'key' ? T('这个窗口已经过期。从菜单栏或系统托盘重新打开。', 'This window has expired. Open it again from the menu bar or tray.') : T('正在重新连接。', 'Reconnecting.'))}</div>`;
  } else if (!host) {
    html = titleBar('wait') + '<div class="wbody"></div>';
  } else {
    page = firstRun() ? 'first' : ui.page;
    const body = page === 'first' ? firstPage() : page === 'settings' ? settingsPage() : page === 'plugins' ? pluginsPage() : mainPage();
    html = titleBar(page) + `<div class="wbody">${body}</div>` + (page === 'main' ? footer() + (ui.add ? addSheet() : '') : '');
  }
  if (html === drawn) { tellUnsaved(); return; }
  const keepScroll = page === drawnPage ? document.querySelector('.wbody')?.scrollTop || 0 : 0;
  const focus = document.activeElement;
  const mark = focus?.id ? '#' + focus.id : focus?.dataset?.act ? `[data-act="${focus.dataset.act}"][data-v="${CSS.escape(focus.dataset.v || '')}"]` : '';
  const typed = [...document.querySelectorAll('#host input')].map((input) => [input.id, input.value, input.type, input.selectionStart, input.defaultValue]);
  $('host').innerHTML = html;
  drawn = html;
  drawnPage = page;
  document.querySelector('.wbody').scrollTop = keepScroll;
  for (const [id, value, type, caret, initial] of typed) {
    const input = $(id);
    if (!input || value === initial) continue;
    input.value = value;
    input.type = type;
    if (mark === '#' + id) requestAnimationFrame(() => input.setSelectionRange?.(caret, caret));
  }
  if (mark) document.querySelector('#host ' + mark)?.focus({ preventScroll: true });
  tellUnsaved();
  fit();
}

let height = 0;
function fit() {
  const body = document.querySelector('.wbody');
  const extra = [...document.querySelectorAll('.tbar,.foot')].reduce((sum, node) => sum + node.offsetHeight, 0);
  const last = body.lastElementChild;
  const sheet = document.querySelector('.sheet');
  const want = Math.max(Math.ceil(extra + (last ? last.offsetTop + last.offsetHeight - body.offsetTop + 16 : 200)), sheet ? sheet.scrollHeight + 100 : 0);
  if (Math.abs(want - height) < 2) return;
  height = want;
  if (!native('height', want) && matchMedia('(display-mode: standalone)').matches) {
    window.resizeTo(540 + outerWidth - innerWidth, Math.min(want + outerHeight - innerHeight, screen.availHeight));
  }
}

const dark = matchMedia('(prefers-color-scheme: dark)');
function applySkin() {
  root.dataset.skin = dark.matches && night !== 'same' && night ? night : skin;
  const style = getComputedStyle(root);
  native('skin', { bar: style.getPropertyValue('--bar').trim(), color: style.getPropertyValue('--solid').trim(), dark: style.getPropertyValue('--scheme').trim() === 'dark' });
}
dark.addEventListener('change', applySkin);

/* ---------- live data ---------- */

let polling = false;
async function refresh() {
  if (polling) return;
  polling = true;
  try {
    host = await api('/api/status');
    if (!host.direct || host.localSettings === false) throw Object.assign(new Error('key'), { status: 403 });
    ui.gone = '';
  } catch (error) {
    ui.gone = error.status === 401 || error.status === 403 ? 'key' : 'off';
    if (ui.gone === 'key' && SHELL === 'win') native('reload');
  } finally {
    polling = false;
  }
  render();
}

let searching = false;
async function findPeers(force) {
  if (searching || document.hidden || !ui.add) return;
  searching = true;
  try {
    const list = await api('/api/peers' + (force ? '?refresh=1' : ''));
    // The first search on Linux answers before it is done. Keep looking instead of saying that nothing was found.
    if (list.partial) setTimeout(findPeers, 1000);
    if (!list.partial || list.length) peers = list.sort((a, b) => Number(b.available) - Number(a.available) || String(a.name).localeCompare(b.name));
  } catch {
    peers ||= [];
  } finally {
    searching = false;
  }
  if (host) render();
}

function addDevice(item) {
  if (!devices.some((saved) => saved.url === item.url)) devices.push(item);
  saveDevices();
  toast(T('已添加 ', 'Added ') + item.name);
  checkDevices(true, [item]);
}

/** Asks only the saved ones, twice a minute while the window is in view. What is shown stays until the answer is in. */
let checkedAt = 0;
function checkDevices(now = false, which = devices) {
  if (document.hidden || !devices.length || (!now && Date.now() - checkedAt < 25000)) return;
  if (which === devices) checkedAt = Date.now();
  Promise.all(which.map(({ url }) => measure(url).then((answer) => { reachable.set(url, answer); render(); })))
    .then(() => api('/api/peers?paths=1')).then((list) => { paths = list; learn(); render(); }).catch(() => {});
}

/** Ports of the installed plugins by others, as the list gave them. */
let ports = [];
try {
  ports = JSON.parse(read('localStorage', 'remoteapp.pluginPorts') || '[]').filter((item) => Number.isInteger(item?.port) && typeof item.id === 'string');
} catch { /* start empty */ }
function learnPorts() {
  if (!store?.catalog) return;
  ports = pluginPorts(store);
  write('localStorage', 'remoteapp.pluginPorts', JSON.stringify(ports));
}

let pluginsKey = '[]';
async function checkPlugins(always = false) {
  if (document.hidden && !always) return;
  const next = await findPlugins(ports);
  if (JSON.stringify(next) === pluginsKey) return;
  pluginsKey = JSON.stringify(next);
  plugins = next;
  render();
}

/* On Windows the host can be a service, so there the window itself installs and starts plugins. */
const inWindow = CAN.has('plugins') && Boolean(window.chrome?.webview);
const managed = () => inWindow || SHELL !== 'win';
let answers = [];
if (inWindow) {
  window.chrome.webview.addEventListener('message', ({ data }) => {
    if (data?.plugins) answers.shift()?.(data);
  });
}
/** Asks one thing after the other, so that an answer cannot be taken for another one. */
let asking = Promise.resolve();
function askPlugins(action = '', id = '') {
  const next = asking.catch(() => {}).then(async () => {
    if (!inWindow) { store = await api('/api/plugins', action ? { action, id } : undefined); learnPorts(); return; }
    const answer = await new Promise((resolve, reject) => {
      answers = [resolve];
      setTimeout(reject, 60000, new Error(T('没有回应，请重试。', 'No answer. Try again.')));
      native('plugins', { action, id });
    });
    store = answer.plugins;
    learnPorts();
    if (answer.reply?.error) throw new Error(answer.reply.error);
  });
  asking = next;
  return next;
}

/** The list is read only while its page is open, and more often while something is being installed. */
let pluginTimer = 0;
async function watchPlugins() {
  clearTimeout(pluginTimer);
  if (ui.page !== 'plugins' || !managed()) return;
  try { if (!document.hidden) await askPlugins(); } catch { /* the next one may work */ }
  await checkPlugins();
  render();
  clearTimeout(pluginTimer);
  pluginTimer = setTimeout(watchPlugins, store?.job || store?.loading ? 500 : 4000);
}

async function pluginWork(id, work) {
  ui.plugin = id;
  ui.confirm = null;
  render();
  try {
    await work();
  } catch (error) {
    toast(pluginError(error.message));
  } finally {
    ui.plugin = '';
    watchPlugins();
  }
}

/** A plugin that is busy is stopped only after asking. Returns whether it has ended. */
async function endPlugin(id, what, force = false) {
  const live = plugins.find((item) => item.id === id);
  if (!live) return true;
  if (await stopPlugin(live, force)) { ui.confirm = { id, what }; return false; }
  for (let i = 0; i < 40 && plugins.some((item) => item.id === id); i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    await checkPlugins(true);
  }
  if (plugins.some((item) => item.id === id)) throw new Error('The plugin is still running.');
  return true;
}
const PLUGIN_WORK = {
  install: async (id, force) => { if (await endPlugin(id, 'install', force)) await askPlugins('install', id); },
  stop: async (id, force) => { if (await endPlugin(id, 'stop', force)) await askPlugins('stopped', id); },
  remove: async (id, force) => { if (await endPlugin(id, 'removenow', force)) await askPlugins('remove', id); },
};

async function during(name, work) {
  ui.busy.add(name);
  render();
  try {
    await work();
    return true;
  } catch (error) {
    toast(error.message);
    return false;
  } finally {
    ui.busy.delete(name);
    await refresh();
  }
}
const setDirect = (change) => during('direct', () => api('/api/direct', change));
/** On a Mac only the helper that survives updates counts as on. */
const unlockOn = () => host.remoteUnlockHelper ?? host.remoteUnlock;
const setOption = (name, value) => during(name, () => api('/api/settings', { [name]: value }));

/** The picture that covers the screens of this computer while someone uses the privacy screen. */
const PICTURE = '/api/privacy/picture';
const PICTURE_SIDE = 3840;
async function pictureCall(method, body) {
  const response = await fetch(PICTURE, { method, body, headers: { 'X-RemoteApp-Local': KEY, ...(body ? { 'Content-Type': 'image/jpeg' } : {}) }, cache: 'no-store' });
  if (!response.ok && response.status !== 404) throw new Error((await response.json().catch(() => ({}))).error || 'HTTP ' + response.status);
  return response;
}
async function loadPicture() {
  const response = await pictureCall('GET');
  if (ui.picture) URL.revokeObjectURL(ui.picture);
  ui.picture = response.ok ? URL.createObjectURL(await response.blob()) : '';
}
/** Any picture the browser can read becomes a JPEG no larger than a 4K screen. */
async function toJpeg(file) {
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
  } catch {
    throw new Error(T('读不了这张图片，请换一张。', 'This picture cannot be read. Choose another one.'));
  } finally {
    URL.revokeObjectURL(image.src);
  }
  const scale = Math.min(1, PICTURE_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const paint = canvas.getContext('2d');
  paint.fillStyle = '#12183a';
  paint.fillRect(0, 0, canvas.width, canvas.height);
  paint.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
}
const pictureField = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*', hidden: true });
pictureField.onchange = () => {
  const [file] = pictureField.files;
  pictureField.value = '';
  if (file) during('picture', async () => { await pictureCall('POST', await toJpeg(file)); await loadPicture(); });
};
document.body.append(pictureField);

async function savePassword() {
  const password = $('pw').value;
  const size = new TextEncoder().encode(password).length;
  if (password.length < 8 || size > 128) {
    ui.message = password.length < 8 ? T('密码至少要 8 个字符。', 'The password needs at least 8 characters.') : T('密码太长了。', 'The password is too long.');
    render();
    $('pw').focus();
    return false;
  }
  ui.message = '';
  return setDirect({ password, enabled: true, ...(firstRun() ? { tailnetOpen: false } : {}) });
}

const open = (url) => { if (!native('open', url)) window.open(url, '_blank', 'noopener'); };
let copyTimer = 0;
const ACT = {
  net: (value) => { ui.net = value; write('localStorage', 'remoteapp.net', value); },
  settings: () => { ui.page = 'settings'; loadPicture().then(render, () => {}); },
  picture: () => pictureField.click(),
  nopicture: () => during('picture', async () => { await pictureCall('DELETE'); await loadPicture(); }),
  plugins: () => { ui.page = 'plugins'; ui.confirm = null; watchPlugins(); },
  plugrefresh: async () => { await askPlugins('refresh'); watchPlugins(); },
  pluginstall: (id) => {
    const item = store?.catalog?.plugins.find((entry) => entry.id === id);
    if (item?.community) { ui.confirm = { id, what: 'add' }; return undefined; }
    return pluginWork(id, () => PLUGIN_WORK.install(id));
  },
  plugstart: (id) => pluginWork(id, async () => {
    await askPlugins('start', id);
    for (let i = 0; i < 40 && !plugins.some((item) => item.id === id); i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      await checkPlugins(true);
    }
  }),
  plugstop: (id) => pluginWork(id, () => PLUGIN_WORK.stop(id)),
  plugremove: (id) => { ui.confirm = { id, what: 'remove' }; },
  plugno: () => { ui.confirm = null; },
  plugyes: () => {
    const { id, what } = ui.confirm;
    if (what === 'add') return pluginWork(id, () => PLUGIN_WORK.install(id));
    return pluginWork(id, () => (what === 'remove' ? PLUGIN_WORK.remove(id) : PLUGIN_WORK[what === 'removenow' ? 'remove' : what](id, true)));
  },
  back: () => { ui.page = ui.page === 'plugins' ? 'settings' : 'main'; ui.edit = false; ui.message = ''; },
  pick: (value) => { ui.pick = value; ui.message = ''; render(); $('pw')?.focus(); },
  start: async () => {
    const free = ui.pick === 'free';
    if (!(free ? await setDirect({ tailnetOpen: true, enabled: false }) : await savePassword())) return;
    ui.chosen = true;
    ui.page = 'main';
    toast(free ? T('你的 Tailscale 设备可以直接连接了', 'Your Tailscale devices can connect now') : T('密码已保存', 'Password saved'));
  },
  topw: () => { ui.page = 'settings'; ui.edit = true; render(); $('pw').focus(); },
  cancelpw: () => { ui.edit = false; ui.message = ''; },
  savepw: async () => { if (await savePassword()) { ui.edit = false; toast(T('密码已保存', 'Password saved')); } },
  eye: () => { $('pw').type = $('pw').type === 'password' ? 'text' : 'password'; },
  free: () => setDirect({ tailnetOpen: !direct().tailnetOpen }),
  lan: () => setDirect({ enabled: !direct().enabled }),
  lanon: () => setDirect({ enabled: true }),
  login: () => setOption('launchAtLogin', !host.launchAtLogin),
  auto: () => setOption('autoUpdate', !host.autoUpdate),
  unlock: () => (MAC ? setOption('remoteUnlock', !unlockOn()) : native('unlock', !host.remoteUnlock)),
  vdd: () => native('vdd'),
  permission: (value) => native('permission', value),
  skin: (value) => { skin = value; write('localStorage', 'remoteapp.skin', skin + ',' + night); applySkin(); },
  night: (value) => { night = value; write('localStorage', 'remoteapp.skin', skin + ',' + night); applySkin(); },
  lang: (value) => { language = value; write('localStorage', 'remoteapp.language', value); native('language', value); },
  open,
  add: () => { ui.add = !ui.add; ui.bad = false; render(); if (ui.add) { $('newurl')?.focus(); findPeers(true); } },
  adddev: () => {
    const url = parseDeviceAddress($('newurl').value);
    const [item] = url ? readDevices(JSON.stringify([{ url, name: nameFromAddress(url) }])) : [];
    ui.bad = !item;
    if (!item) { render(); $('newurl').focus(); return; }
    $('newurl').value = '';
    addDevice(found(url) ? fromPeer(found(url)) : { ...item, id: '', type: '', network: '', wake: false, ip: '' });
  },
  addfound: (id) => addDevice(fromPeer(peers.find((item) => item.id === id))),
  remove: (url) => { devices = devices.filter((item) => item.url !== url); saveDevices(); toast(T('已从列表移除', 'Removed from the list')); },
  peer: (url) => {
    const saved = devices.find((item) => item.url === url);
    const link = linkTo(saved);
    if (!native('peer', { id: saved.id, name: saved.name, url: link })) window.open(link, '_blank', 'noopener');
  },
  plugin: (value) => {
    const [id, url] = value.split(' ');
    const plugin = plugins.find((item) => item.id === id);
    if (plugin) open(pluginLink(plugin, devices.find((item) => item.url === url)));
  },
  wake: (id) => during(id, async () => {
    await api('/api/wake', { peer: id });
    toast(T('已发送唤醒信号，稍等片刻', 'Wake signal sent. Give it a moment'));
    setTimeout(() => checkDevices(true), 20000);
  }),
  copy: async (value) => {
    if (!native('copy', value)) await navigator.clipboard.writeText(value);
    ui.copied = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { ui.copied = false; render(); }, 1600);
  },
  check: async () => {
    ui.checking = true;
    render();
    try {
      const result = await api('/api/update/check', { manual: true });
      if (result.ok === false) throw new Error(result.error);
      await refresh();
      if (!host.update?.available) toast(T('已是最新版本', 'You have the latest version'));
    } catch (error) {
      toast(T('现在不能检查更新：', 'Could not check for updates: ') + error.message);
    }
    ui.checking = false;
  },
  update: () => { ui.page = 'main'; return during('update', () => api('/api/update/install', { manual: true, relaunchPanel: true, panelPid: Number(session.get('pid')) || 0 })); },
};

document.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-act]');
  if (!target || target.disabled) return;
  try {
    await ACT[target.dataset.act](target.dataset.v);
  } catch (error) {
    toast(error.message);
  }
  render();
});
document.addEventListener('change', async (event) => {
  if (event.target.id === 'address') ui.address = event.target.value;
  if (event.target.id === 'etAddress') ui.etAddress = event.target.value;
  if (event.target.id === 'port') {
    const port = Number(event.target.value);
    if (port !== direct().port && !(await setDirect({ port }))) $('port').value = direct().port;
  }
  render();
});
document.addEventListener('input', tellUnsaved);
document.addEventListener('keydown', (event) => {
  if (event.isComposing) return;
  if (event.key === 'Enter' && event.target.id === 'pw') document.querySelector('[data-act=start],[data-act=savepw]')?.click();
  if (event.key === 'Enter' && event.target.id === 'newurl') document.querySelector('[data-act=adddev]').click();
  if (event.key === 'Enter' && event.target.id === 'port') event.target.blur();
  if (event.key === 'Escape' && ui.add) { ACT.add(); render(); return; }
  if (event.key === 'Escape' && ui.page === 'plugins') { ACT.back(); render(); return; }
  if (event.key === 'Escape' && ui.page === 'settings') { ACT[ui.edit ? 'cancelpw' : 'back'](); render(); }
});
document.addEventListener('mousedown', (event) => {
  if (MAC && event.button === 0 && event.target.closest('.tbar') && !event.target.closest('button')) native(event.detail > 1 ? 'zoom' : 'drag');
});
document.addEventListener('contextmenu', (event) => { if (event.target.tagName !== 'INPUT') event.preventDefault(); });
const awake = () => { if (!document.hidden) { refresh(); checkDevices(); checkPlugins(); findPeers(true); } };
document.addEventListener('visibilitychange', awake);
window.addEventListener('focus', awake);
window.addEventListener('resize', () => { height = 0; });

applySkin();
native('language', language);
render();
refresh().then(() => { if (boot.has('check')) { ACT.check(); render(); } });
if (boot.get('page') === 'settings') { ACT.settings(); render(); }
shareDevices();
checkDevices();
checkPlugins();
findPeers(true);
setInterval(() => { if (!document.hidden) refresh(); }, 1500);
setInterval(() => findPeers(false), 8000);
setInterval(checkDevices, 30000);
setInterval(checkPlugins, 30000);
