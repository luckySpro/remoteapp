import { api, readStorage, writeStorage } from './api.js';
import { onLanguageChange } from './i18n.js';
import { ICON } from './launcher-icons.js';
import { tr } from './launcher-text.js';

const OS_ICONS = { macos: 'laptop_mac', windows: 'desktop_windows' };
const OS_NAMES = { macos: 'macOS', windows: 'Windows', linux: 'Linux' };
const COLORS = { blue: '#4a78d6', green: '#3d8b5f', coral: '#cf6552', violet: '#8565c4', teal: '#2f8a96' };
// Radius ripples: how many, and how deep. Each computer keeps one shape, so it is recognisable without reading.
const SHAPES = { cookie: [9, 0.055], clover: [4, 0.13], burst: [12, 0.075], pebble: [3, 0.07], soft: [6, 0.07] };
const CODE_LENGTH = 6;
const LIST_REFRESH_MS = 10000;
const THEME_KEY = 'remoteapp.theme';
const LOOKS_KEY = 'remoteapp.looks';
const DEVICES_KEY = 'remoteapp.devices';
const MAX_SHOTS = 24;

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const ico = (name) => {
  const node = el('i');
  node.innerHTML = '<svg viewBox="0 -960 960 960" aria-hidden="true"><path d="' + ICON[name] + '"/></svg>';
  return node;
};
const osKey = (os) => String(os || '').toLowerCase();
const osIcon = (os) => ico(OS_ICONS[osKey(os)] || 'dns');
const outline = ([ripples, depth]) => {
  let d = '';
  for (let i = 0; i < 120; i += 1) {
    const angle = (i / 60) * Math.PI;
    const r = (46 * (1 + depth * Math.cos(ripples * angle))) / (1 + depth);
    d += (i ? 'L' : 'M') + (50 + r * Math.sin(angle)).toFixed(1) + ' ' + (50 - r * Math.cos(angle)).toFixed(1);
  }
  return d + 'Z';
};
const hashOf = (text) => {
  let hash = 0;
  for (const ch of text) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return hash;
};

/** Chosen colors by computer name. Every computer serves its own page, so links between them carry this along. */
function readLooks() {
  const valid = (value) => Object.fromEntries(Object.entries(value && typeof value === 'object' ? value : {})
    .filter(([name, color]) => name.length <= 100 && Object.hasOwn(COLORS, color)).slice(0, 100));
  const parse = (text) => {
    try {
      return valid(JSON.parse(text));
    } catch {
      return {};
    }
  };
  let looks = parse(readStorage('localStorage', LOOKS_KEY) || '{}');
  if (location.hash.startsWith('#looks=')) {
    let sent = '';
    try {
      sent = decodeURIComponent(location.hash.slice(7));
    } catch {}
    looks = { ...looks, ...parse(sent) };
    writeStorage('localStorage', LOOKS_KEY, JSON.stringify(looks));
    history.replaceState(history.state, '', location.pathname + location.search);
  }
  return looks;
}

const letterTile = (name) => el('span', 'tile', [...name.trim()][0]?.toUpperCase() || '?');

/**
 * Pictures load a few at a time. A browser opens only six connections to a computer, and dozens of icons
 * would keep the request that starts the video waiting.
 */
const PICTURES_AT_ONCE = 3;
const waiting = [];
const loaded = new Set();
let loading = 0;
let iconsAllowed = false;
const onScreen = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    onScreen.unobserve(target);
    waiting.push(target);
  }
  loadPictures();
});
function loadPictures() {
  while (loading < PICTURES_AT_ONCE) {
    const next = waiting.findIndex((img) => iconsAllowed || !img.later);
    if (next < 0) return;
    const [img] = waiting.splice(next, 1);
    if (!img.isConnected) continue;
    loading += 1;
    const done = () => {
      loading -= 1;
      loadPictures();
    };
    img.addEventListener('load', () => {
      loaded.add(img.wanted);
      done();
    }, { once: true });
    img.addEventListener('error', done, { once: true });
    img.src = img.wanted;
  }
}
/** `later` pictures also wait until the connection is up. */
function setPicture(img, src, later = false) {
  if (loaded.has(src) || !src.startsWith('/')) {
    img.src = src;
    return;
  }
  img.wanted = src;
  img.later = later;
  onScreen.observe(img);
}
function allowIcons() {
  if (iconsAllowed) return;
  iconsAllowed = true;
  loadPictures();
}

function appIcon(appId, name, later) {
  const img = el('img');
  img.alt = '';
  img.onerror = () => img.replaceWith(letterTile(name));
  setPicture(img, '/api/apps/icon?id=' + encodeURIComponent(appId), later);
  return img;
}

/** Accept "host", "host:port" or an http(s) URL. Only http(s) origins come back. */
export function parseDeviceAddress(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : 'http://' + text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function installLauncher({ openView, goHome, reload, getStats, setDataSaver, getDataSaver, revealTools, showKeyboard }) {
  const root = $('ra');
  const video = $('screen');
  const poster = $('raPoster');
  let status = null;
  let list = { supported: false, windows: [], apps: [] };
  let peers = [];
  let peer = null; // an offline device picked in the sidebar
  let mode = 'loading'; // loading | apps | local | pair | error
  let errorKind = 'unreachable';
  let addDisplay = false;
  let selected = null;
  let tabs = [];
  let active = null;
  let latency = null;
  let lastBytes = null;
  const shots = new Map();

  const theme = () => readStorage('localStorage', THEME_KEY) || 'system';
  const darkQuery = matchMedia('(prefers-color-scheme: dark)');
  const applyTheme = () => {
    const dark = theme() === 'dark' || (theme() === 'system' && darkQuery.matches);
    document.documentElement.dataset.raTheme = dark ? 'dark' : 'light';
  };
  darkQuery.addEventListener?.('change', applyTheme);
  applyTheme();

  const looks = readLooks();
  const colorOf = (name) => looks[name] || Object.keys(COLORS)[hashOf(name) % 5];
  function shape(name, os, on) {
    const node = el('span', 'sh');
    const form = Object.values(SHAPES)[Math.floor(hashOf(name) / 5) % 5];
    node.innerHTML = '<svg viewBox="0 0 100 100" aria-hidden="true"><path d="' + outline(form) + '"/></svg>';
    node.append(on ? osIcon(os) : ico('power_settings_new'));
    if (on) node.dataset.raColor = colorOf(name);
    node.style.setProperty('--sc', on ? 'var(--m-primary)' : 'var(--m-outline-variant)');
    node.style.setProperty('--so', on ? 'var(--m-on-primary)' : 'var(--m-on-surface-variant)');
    return node;
  }
  const hostName = () => status?.name || location.hostname;
  const visit = (origin) => location.assign(origin + (Object.keys(looks).length ? '/#looks=' + encodeURIComponent(JSON.stringify(looks)) : ''));

  const isHome = () => document.body.classList.contains('ra-home');
  const savedDevices = () => {
    try {
      const saved = JSON.parse(readStorage('localStorage', DEVICES_KEY) || '[]');
      return Array.isArray(saved) ? saved.map(parseDeviceAddress).filter(Boolean) : [];
    } catch {
      return [];
    }
  };

  function toast(text) {
    const node = $('raToast');
    node.textContent = text;
    node.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => node.classList.remove('show'), 2600);
  }

  /* ---------- device list ---------- */
  function device(name, sub, os, on, current, onclick) {
    const node = el('button', 'dev' + (on ? '' : ' off'));
    node.append(shape(name, os, on), el('b', '', name), el('small', '', sub));
    node.setAttribute('aria-current', String(current));
    node.setAttribute('aria-label', name);
    node.onclick = onclick;
    return node;
  }

  function renderDevices() {
    const nodes = [];
    const delay = (ms) => (ms > 0 ? tr('ms', { ms: Math.round(ms) }) : tr('online'));
    if (status || mode === 'pair') {
      const sub = mode === 'pair' ? tr('needCode') : status.sameDevice ? tr('local') : delay(latency);
      nodes.push(device(hostName(), sub, status?.platform, true, !peer, () => {
        peer = null;
        render();
      }));
    }
    for (const item of peers) {
      nodes.push(device(item.name, item.available ? delay(item.latencyMs) : tr('offline'), item.os, item.available, peer === item, () => {
        const target = parseDeviceAddress(item.url);
        if (item.available && target) visit(target);
        else {
          peer = item;
          render();
        }
      }));
    }
    for (const origin of savedDevices()) {
      if (origin === location.origin || peers.some((item) => parseDeviceAddress(item.url) === origin)) continue;
      nodes.push(device(new URL(origin).host, tr('lan'), '', true, false, () => visit(origin)));
    }
    $('raDevices').replaceChildren(...nodes);
  }

  /** Open the TLS connection early, so switching computers costs one round trip instead of four. */
  function preconnectPeers() {
    for (const item of peers) {
      const origin = item.available && parseDeviceAddress(item.url);
      if (!origin || document.head.querySelector('link[data-ra="' + CSS.escape(origin) + '"]')) continue;
      const link = el('link');
      link.rel = 'preconnect';
      link.href = origin;
      link.dataset.ra = origin;
      document.head.append(link);
    }
  }

  /* ---------- app list ---------- */
  function wire(node, key, open) {
    node.dataset.key = key;
    node.setAttribute('aria-selected', String(selected === key));
    node.onclick = (event) => {
      if (event.detail === 0 || matchMedia('(pointer: coarse)').matches) return open();
      selected = key;
      for (const other of root.querySelectorAll('[data-key]')) other.setAttribute('aria-selected', String(other.dataset.key === key));
    };
    node.ondblclick = () => {
      if (!matchMedia('(pointer: coarse)').matches) open();
    };
    node.raOpen = open;
  }

  function preview(item) {
    const frame = el('div', 'shot');
    const fallback = () => {
      if (!item.windowId) return osIcon(status?.platform);
      const icon = appIcon(item.appId, item.app);
      icon.classList.add('big');
      return icon;
    };
    const cached = shots.get(item.key);
    const src = cached || (list.thumbnails && '/api/apps/thumb?id=' + encodeURIComponent(item.windowId || item.displayId || ''));
    if (!src) {
      frame.append(fallback());
      return frame;
    }
    const img = el('img');
    img.alt = '';
    img.onerror = () => img.replaceWith(fallback());
    setPicture(img, src);
    frame.append(img);
    return frame;
  }

  function card(item) {
    const node = el('button', item.windowId ? 'win' : 'win desk');
    const cap = el('div', 'cap');
    cap.append(item.windowId ? appIcon(item.appId, item.app) : osIcon(status?.platform), el('b', '', item.title), el('small', '', item.windowId ? item.app : tr('remoteDesktop')));
    node.append(preview(item), cap);
    wire(node, item.key, () => open(item, node.querySelector('.shot img:not(.big)')));
    return node;
  }

  const desktopItem = () => ({
    key: 'desktop',
    windowId: null,
    displayId: status?.displays?.find((d) => d.primary)?.id || status?.displays?.[0]?.id,
    title: tr('desktop'),
  });
  const windowItem = (win) => ({ key: win.id, windowId: win.id, appId: win.appId, app: win.app || win.title, title: win.title || win.app });

  function message(title, sub, action, onclick) {
    const node = el('div', 'empty');
    node.append(el('h2', '', title), el('p', '', sub));
    if (action) {
      const button = el('button', 'btn main', action);
      button.onclick = onclick;
      node.append(button);
    }
    return node;
  }

  function renderApps(body) {
    const query = $('raQ').value.trim().toLowerCase();
    const hit = (text) => !query || text.toLowerCase().includes(query);
    const running = el('div', 'runs');
    if (hit(tr('desktop') + ' ' + tr('remoteDesktop'))) running.append(card(desktopItem()));
    for (const win of list.windows) if (hit(win.app + ' ' + win.title)) running.append(card(windowItem(win)));
    if (running.children.length) body.append(el('h2', '', tr('running')), running);
    const open = new Set(list.windows.map((win) => win.appId));
    const others = list.apps.filter((app) => !open.has(app.id) && hit(app.name));
    if (others.length) {
      const grid = el('div', 'apps');
      for (const app of others) {
        const node = el('button', 'app');
        node.append(appIcon(app.id, app.name, true), el('span', '', app.name));
        wire(node, app.id, () => launch(app));
        grid.append(node);
      }
      body.append(el('h2', '', tr('others')), grid);
    }
    if (!running.children.length && !others.length) body.append(message(tr('none', { q: $('raQ').value }), tr('noneSub')));
    else if (!list.supported && list.loaded) body.append(el('p', '', tr('noApps')));
  }

  function renderPair(body) {
    const node = message(tr('pair'), tr('pairSub'));
    const box = el('div', 'code');
    const input = el('input');
    input.autocomplete = 'one-time-code';
    input.autocapitalize = 'characters';
    input.spellcheck = false;
    input.setAttribute('aria-label', tr('pair'));
    const cells = Array.from({ length: CODE_LENGTH }, () => el('span'));
    const note = el('p');
    note.setAttribute('role', 'status');
    const show = () => cells.forEach((cell, i) => {
      cell.textContent = input.value[i] || '';
      cell.classList.toggle('on', i < input.value.length);
      cell.classList.toggle('cur', i === input.value.length);
    });
    input.addEventListener('compositionend', () => input.oninput());
    input.oninput = async (event) => {
      if (input.disabled) return;
      if (event?.isComposing) return show();
      const raw = input.value.trim();
      // A long access token from an older installation is sent exactly as pasted.
      const long = raw.length > CODE_LENGTH && /^[a-f0-9]{16,}$/i.test(raw);
      input.value = raw.replace(/[^0-9a-z]/gi, '').toUpperCase().slice(0, CODE_LENGTH);
      show();
      if (input.value.length < CODE_LENGTH) return;
      const token = long ? raw : input.value;
      input.disabled = true;
      note.className = '';
      note.textContent = tr('pairing');
      try {
        await api('/api/auth', 'POST', { token });
        reload();
      } catch (error) {
        input.disabled = false;
        input.value = '';
        show();
        note.className = 'err';
        note.textContent = error.status === 401 ? tr('pairBad') : error.message;
        input.focus();
      }
    };
    box.append(...cells, input);
    node.append(box, note);
    body.append(node);
    show();
    input.focus();
  }

  function renderPeer(body) {
    const target = peer;
    const canWake = Boolean(target.canWake || target.mac);
    body.append(message(tr('wakeTitle'), tr('wakeSub'), canWake ? tr('wake') : null, async () => {
      try {
        await api('/api/wake', 'POST', { mac: target.mac, broadcast: target.broadcast, subnet: target.subnet });
        toast(tr('woke'));
      } catch {
        toast(tr('wakeFail'));
      }
    }));
  }

  const chip = (icon, text, good) => {
    const node = el('span', 'chip' + (good ? ' good' : ''));
    node.append(ico(icon), text);
    return node;
  };

  function renderMeta() {
    const os = OS_NAMES[osKey(peer ? peer.os : status?.platform)];
    const chips = [];
    if (peer) chips.push(chip('schedule', tr('offline')));
    else if (mode === 'pair') chips.push(chip('lock', tr('needCode')));
    else if (mode === 'apps') {
      const tailnet = location.hostname.endsWith('.ts.net') || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(location.hostname);
      chips.push(chip('check', tr(tailnet ? 'viaTailnet' : 'viaCode'), true), chip('bolt', latency != null ? tr('ms', { ms: latency }) : tr('joining')));
    }
    if (os) chips.push(chip(OS_ICONS[osKey(peer ? peer.os : status?.platform)] || 'dns', os));
    $('raMeta').replaceChildren(...chips);
  }

  function render() {
    document.body.dataset.raColor = colorOf(peer?.name || hostName());
    renderDevices();
    $('raName').textContent = peer?.name || hostName();
    $('raShape').replaceChildren(shape($('raName').textContent, peer ? peer.os : status?.platform, !peer));
    renderMeta();
    $('raSearch').hidden = Boolean(peer) || mode !== 'apps';
    const body = $('raBody');
    if (mode === 'pair' && !peer && body.querySelector('.code')) return; // keep what is being typed
    const next = el('div');
    if (peer) renderPeer(next);
    else if (mode === 'apps') renderApps(next);
    else if (mode === 'pair') renderPair(next);
    else if (mode === 'local') {
      next.append(message(tr('local'), tr('localSub')));
      if (/^https?:/.test(status?.url || '')) next.firstChild.append(el('b', '', status.url));
    } else if (mode === 'error') {
      next.append(addDisplay
        ? message(tr(errorKind), tr(errorKind + 'Sub'), tr('addDisplay'), () => open(desktopItem()))
        : message(tr(errorKind), tr(errorKind + 'Sub'), tr('retry'), reload));
    }
    body.replaceChildren(...next.childNodes);
    if (mode === 'pair') body.querySelector('input')?.focus();
  }

  let signature = '';
  async function refreshList(force = false) {
    if (mode !== 'apps') return;
    try {
      const prefetch = window.__raAppsFetch;
      window.__raAppsFetch = null;
      const early = prefetch && (await prefetch.then((r) => (r.ok ? r.json() : null)).catch(() => null));
      const next = early || (await api('/api/apps'));
      list = { windows: [], apps: [], ...next, loaded: true };
      // Hosts list windows front to back; a fixed order keeps cards from moving under the pointer.
      list.windows.sort((a, b) => (a.app || '').localeCompare(b.app || '') || a.id.length - b.id.length || (a.id < b.id ? -1 : 1));
    } catch {
      list = { ...list, loaded: true };
    }
    const now = JSON.stringify([list.windows.map((w) => [w.id, w.title]), list.apps.length]);
    if (force || now !== signature) {
      signature = now;
      if (isHome()) render();
    }
    for (const tab of tabs) {
      const win = list.windows.find((w) => w.id === tab.windowId);
      if (win?.title) tab.title = win.title;
    }
    renderTabs();
  }

  async function launch(app) {
    toast(tr('opening', { name: app.name }));
    try {
      const { windowId } = await api('/api/apps/launch', 'POST', { id: app.id });
      if (isHome()) open({ key: windowId, windowId, appId: app.id, app: app.name, title: app.name });
      refreshList(true);
    } catch {
      toast(tr('launchFail', { name: app.name }));
    }
  }

  /* ---------- remote window ---------- */
  function remember(item) {
    if (!item || !poster.hidden || !video.videoWidth || video.readyState < 2) return;
    try {
      const scale = Math.min(1, 720 / video.videoWidth);
      const canvas = el('canvas');
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      shots.delete(item.key);
      shots.set(item.key, canvas.toDataURL('image/jpeg', 0.8));
      if (shots.size > MAX_SHOTS) shots.delete(shots.keys().next().value);
    } catch {}
  }

  function fly(from, src) {
    if (!from || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const a = from.getBoundingClientRect();
    const stage = $('stage').getBoundingClientRect();
    const ratio = (from.naturalWidth || 16) / (from.naturalHeight || 10);
    const width = Math.min(stage.width, stage.height * ratio);
    const height = width / ratio;
    const img = el('img', 'fly');
    img.src = src;
    Object.assign(img.style, { left: a.left + 'px', top: a.top + 'px', width: a.width + 'px', height: a.height + 'px' });
    root.append(img);
    poster.style.visibility = 'hidden';
    img.getBoundingClientRect();
    Object.assign(img.style, {
      left: stage.left + (stage.width - width) / 2 + 'px', top: stage.top + (stage.height - height) / 2 + 'px',
      width: width + 'px', height: height + 'px',
    });
    setTimeout(() => {
      img.remove();
      poster.style.visibility = '';
    }, 240);
  }

  let reveal = 0;
  /** Show the last known picture until the first frame of the new window is on screen. */
  function hold(item, src) {
    const generation = ++reveal;
    if (src) poster.src = src;
    else poster.removeAttribute('src');
    poster.hidden = false;
    document.body.classList.add('ra-wait');
    $('raStat').textContent = '';
    return {
      release() {
        if (generation !== reveal) return;
        poster.hidden = true;
        document.body.classList.remove('ra-wait');
        performance.mark('ra-live');
        if (latency != null) $('raStat').textContent = tr('stat', { ms: latency, kb: 0 });
        pollStats();
        if (!item.windowId) return;
        setTimeout(() => {
          if (active === item) remember(item);
        }, 1500);
      },
    };
  }

  function open(item, from, push = true) {
    remember(active);
    const existing = tabs.find((tab) => tab.key === item.key);
    const tab = existing || { ...item };
    if (!existing) tabs.push(tab);
    const wasHome = isHome();
    active = tab;
    performance.mark('ra-open');
    document.body.classList.remove('ra-home');
    document.body.classList.add('ra-open');
    $('raHome').hidden = true;
    $('raBar').hidden = false;
    renderTabs();
    const src = from?.currentSrc || shots.get(item.key);
    const held = hold(tab, src);
    if (wasHome) {
      fly(from, src);
      if (push) history.pushState({ ra: 'open' }, '', '/');
    }
    $('stage').focus({ preventScroll: true });
    openView(tab, held.release);
  }

  function showHome({ silent = false } = {}) {
    remember(active);
    ++reveal;
    active = null;
    lastBytes = null;
    poster.hidden = true;
    document.body.classList.remove('ra-open', 'ra-wait');
    document.body.classList.add('ra-home');
    $('raHome').hidden = false;
    $('raBar').hidden = true;
    render();
    if (!silent) goHome();
    refreshList();
  }

  const leave = () => (history.state?.ra === 'open' ? history.back() : showHome());

  function closeTab(tab) {
    tabs = tabs.filter((other) => other !== tab);
    if (tab !== active) return renderTabs();
    active = null;
    if (tabs.length) open(tabs.at(-1));
    else leave();
  }

  function renderTabs() {
    $('raTabs').replaceChildren(...tabs.map((tab) => {
      const node = el('div', 'tab');
      node.setAttribute('role', 'tab');
      node.tabIndex = 0;
      node.setAttribute('aria-selected', String(tab === active));
      node.append(tab.windowId ? appIcon(tab.appId, tab.app) : osIcon(status?.platform));
      const label = tab.windowId ? tab.title : tr('desktopOf', { name: status?.name || '' });
      const close = el('button');
      close.append(ico('close'));
      close.setAttribute('aria-label', tr('close'));
      close.onclick = (event) => {
        event.stopPropagation();
        closeTab(tab);
      };
      node.append(el('span', '', label), close);
      node.onclick = () => tab !== active && open(tab);
      node.onkeydown = (event) => event.key === 'Enter' && event.target === node && node.onclick();
      return node;
    }));
    $('raTabs').querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  async function pollStats() {
    if (document.visibilityState !== 'visible') return;
    const stats = await getStats();
    if (!stats) {
      latency = null;
      lastBytes = null;
      if (isHome()) renderMeta();
      else if (poster.hidden) $('raStat').textContent = tr('lost');
      return;
    }
    allowIcons();
    const first = latency == null;
    if (stats.rtt != null) latency = stats.rtt;
    const now = performance.now();
    if (isHome()) {
      renderMeta();
      if (first) renderDevices();
    } else if (lastBytes && poster.hidden && latency != null) {
      const kb = Math.max(0, Math.round((stats.bytes - lastBytes.bytes) / 1.024 / (now - lastBytes.at)));
      $('raStat').textContent = tr('stat', { ms: latency, kb });
      $('raStat').classList.toggle('bad', latency > 500);
    }
    lastBytes = { bytes: stats.bytes, at: now };
  }

  /* ---------- dialogs ---------- */
  const dialog = $('raDialog');
  dialog.onclick = (event) => event.target === dialog && dialog.close();

  function actions(...buttons) {
    const node = el('div', 'acts');
    node.append(...buttons.map(([text, main, onclick]) => {
      const button = el('button', main ? 'btn main' : 'btn', text);
      button.type = 'button';
      button.onclick = onclick;
      return button;
    }));
    return node;
  }

  function addDevice() {
    const label = el('label', 'field', tr('addr'));
    const input = el('input');
    input.type = 'text';
    input.placeholder = tr('addrHint');
    const error = el('p', 'err');
    const submit = () => {
      const origin = parseDeviceAddress(input.value);
      if (!origin) {
        error.textContent = tr('addBad');
        input.focus();
        return;
      }
      writeStorage('localStorage', DEVICES_KEY, JSON.stringify([...new Set([...savedDevices(), origin])]));
      dialog.close();
      renderDevices();
    };
    input.onkeydown = (event) => event.key === 'Enter' && submit();
    label.append(input);
    dialog.replaceChildren(el('h2', '', tr('add')), el('p', '', tr('addSub')), label, error,
      actions([tr('cancel'), false, () => dialog.close()], [tr('addOk'), true, submit]));
    dialog.showModal();
  }

  function settings() {
    const row = (title, sub, control) => {
      const node = el('div', 'row');
      control.classList.add('ctl');
      node.append(el('span', '', title));
      if (sub) node.append(el('small', '', sub));
      node.append(control);
      return node;
    };
    const segment = (options, value, change) => {
      const node = el('div', options[0][2] ? 'pal' : 'seg');
      for (const [key, name, color] of options) {
        const button = el('button', '', color ? '' : name);
        if (color) {
          button.style.setProperty('--c', color);
          button.setAttribute('aria-label', name);
        }
        button.type = 'button';
        button.setAttribute('aria-pressed', String(key === value));
        button.onclick = (event) => {
          event.preventDefault();
          for (const other of node.children) other.setAttribute('aria-pressed', String(other === button));
          change(key);
        };
        node.append(button);
      }
      return node;
    };
    const rows = [];
    if (!status?.sameDevice) {
      rows.push(row(tr('data'), tr('dataSub'), segment([['auto', tr('auto')], ['saver', tr('saver')]],
        getDataSaver() ? 'saver' : 'auto', (key) => setDataSaver(key === 'saver'))));
    }
    rows.push(row(tr('look'), '', segment([['system', tr('system')], ['light', tr('light')], ['dark', tr('dark')]], theme(), (key) => {
      writeStorage('localStorage', THEME_KEY, key);
      applyTheme();
    })));
    const name = $('raName').textContent;
    rows.push(row(tr('colorOf', { name }), tr('colorSub'), segment(Object.entries(COLORS).map(([key, color]) => [key, tr(key), color]), colorOf(name), (key) => {
      looks[name] = key;
      writeStorage('localStorage', LOOKS_KEY, JSON.stringify(looks));
      render();
    })));
    const group = el('div', 'rows');
    group.append(...rows);
    dialog.replaceChildren(el('h2', '', tr('settings')), group, actions([tr('done'), true, () => dialog.close()]));
    if (!dialog.open) dialog.showModal();
  }

  /* ---------- wiring ---------- */
  function labels() {
    $('raAdd').replaceChildren(ico('add'), el('span', '', tr('add')));
    $('raAdd').setAttribute('aria-label', tr('add'));
    $('raSet').replaceChildren(ico('settings'), el('span', '', tr('settings')));
    $('raSet').setAttribute('aria-label', tr('settings'));
    $('raLoadText').textContent = tr('joining');
    $('raQ').placeholder = tr('search');
    $('raQ').setAttribute('aria-label', tr('search'));
    $('raSide').setAttribute('aria-label', tr('devices'));
    for (const [id, key] of [['raBack', 'back'], ['raKeys', 'keys'], ['raTools', 'tools'], ['raFull', 'full']]) {
      $(id).title = tr(key);
      $(id).setAttribute('aria-label', tr(key));
    }
  }
  for (const [id, name] of [['raBack', 'arrow_back'], ['raKeys', 'keyboard'], ['raTools', 'build'], ['raFull', 'fullscreen']]) $(id).append(ico(name));
  $('raSearch').prepend(ico('search'));
  $('raKeys').hidden = !matchMedia('(pointer: coarse)').matches;
  $('raKeys').onclick = showKeyboard;
  const forms = [...Object.values(SHAPES), SHAPES.cookie].map(outline).join(';');
  $('raMorph').innerHTML = '<path><animate attributeName="d" values="' + forms + '" dur="2.4s" repeatCount="indefinite"/></path>';
  labels();
  onLanguageChange(() => {
    labels();
    render();
    renderTabs();
  });
  $('raAdd').onclick = addDevice;
  $('raSet').onclick = settings;
  $('raBack').onclick = leave;
  $('raTools').onclick = revealTools;
  $('raFull').onclick = () => {
    const done = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
    done?.catch?.(() => {});
    $('stage').focus({ preventScroll: true });
  };
  $('raFull').hidden = !document.fullscreenEnabled;
  $('raQ').oninput = render;

  // Keys typed in the launcher must never reach the remote computer.
  for (const type of ['keydown', 'keyup', 'paste']) {
    root.addEventListener(type, (event) => event.stopPropagation());
    window.addEventListener(type, (event) => {
      if (!isHome() || root.contains(event.target)) return;
      if (type === 'keydown' && event.key === '/') {
        event.preventDefault();
        $('raQ').focus();
      }
      event.stopImmediatePropagation();
    }, true);
  }
  root.addEventListener('keydown', (event) => {
    if (!isHome() || dialog.open) return;
    if (event.key === '/' && event.target.tagName !== 'INPUT') {
      event.preventDefault();
      $('raQ').focus();
    } else if (event.key === 'Enter' && event.target === $('raQ')) root.querySelector('[data-key]')?.raOpen();
  });

  setInterval(pollStats, 2000);
  setTimeout(allowIcons, 8000); // without a video connection the list still gets its icons
  setInterval(() => {
    if (isHome() && document.visibilityState === 'visible' && !dialog.open) refreshList();
  }, LIST_REFRESH_MS);

  return {
    isHome,
    toast,
    /** Host answered: show its windows. */
    setStatus(next) {
      status = next;
      mode = next.sameDevice ? 'local' : 'apps';
      render();
      refreshList(true);
      api('/api/peers').then((found) => {
        peers = Array.isArray(found) ? found.filter((item) => item?.name) : [];
        renderDevices();
        preconnectPeers();
      }).catch(() => {});
    },
    pair() {
      mode = 'pair';
      latency = null;
      showHome({ silent: true });
    },
    fail(kind, canAddDisplay = false) {
      mode = 'error';
      errorKind = kind;
      addDisplay = canAddDisplay;
      if (isHome()) render();
    },
    showHome,
    /** The address already names a display, so it stays the way back. */
    openDesktop: () => open(desktopItem(), null, false),
    windowClosed(id) {
      const tab = tabs.find((item) => item.windowId === id);
      if (!tab) return;
      shots.delete(tab.key);
      toast(tr('closed', { name: tab.title }));
      closeTab(tab);
    },
    pollStats,
  };
}
