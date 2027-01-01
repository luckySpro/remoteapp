import { measure, nameFromAddress, parseDeviceAddress, readDevices } from './address.js';
import { api, readStorage, writeStorage } from './api.js';
import { around } from './hotkeys.js';
import { onLanguageChange, setLocale } from './i18n.js';
import { fetchIcon, iconsReady, knownIcon } from './icon-store.js';
import { ICON } from './launcher-icons.js';
import { tr } from './launcher-text.js';

const OS_ICONS = { macos: 'laptop', windows: 'pc' };
const OS_NAMES = { macos: 'macOS', windows: 'Windows', linux: 'Linux' };
export const SKINS = ['glass', 'obsidian', 'swiss', 'bento', 'terminal'];
const NIGHTS = ['same', 'obsidian', 'terminal'];
const LIST_REFRESH_MS = 10000;
const ESCAPE_TWICE_MS = 400;
const SKIN_KEY = 'remoteapp.skin';
const LANGUAGE_KEY = 'remoteapp.language';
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
  node.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICON[name] + '</svg>';
  return node;
};
const osKey = (os) => String(os || '').toLowerCase();
const osIcon = (os) => ico(OS_ICONS[osKey(os)] || 'server');

const ACTION_ICONS = {
  showDesktop: 'screen', allWindows: 'windows', missionControl: 'windows', switchApp: 'swap', spotlight: 'search', screenshot: 'fit',
  taskManager: 'gauge', forceQuit: 'power', security: 'lock',
};

const KNOWN_KEY = 'remoteapp.known';
/** Skin and night skin. Every computer serves its own page, so links between them carry the choice along. */
function readSkin() {
  const parse = (text) => {
    const [skin, night] = String(text || '').split(',');
    return SKINS.includes(skin) ? { skin, night: NIGHTS.includes(night) ? night : 'same' } : null;
  };
  let choice = parse(readStorage('localStorage', SKIN_KEY));
  if (location.hash.startsWith('#skin=')) {
    const params = new URLSearchParams(location.hash.slice(1));
    choice = parse(params.get('skin')) || choice;
    // The computer that opened this page names the others it knows; this one may not be able to find them.
    if (params.has('devices')) writeStorage('localStorage', KNOWN_KEY, JSON.stringify(readDevices(params.get('devices'))));
    if (choice) writeStorage('localStorage', SKIN_KEY, choice.skin + ',' + choice.night);
    history.replaceState(history.state, '', location.pathname + location.search);
  }
  return choice || { skin: 'glass', night: 'same' };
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
let iconsRead = false;
iconsReady.then(() => { iconsRead = true; });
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
    img.fetchPicture().catch(() => {}).then(() => {
      loading -= 1;
      loadPictures();
    });
  }
}
/** `later` pictures also wait until the connection is up. */
function queuePicture(img, fetchPicture, later) {
  img.fetchPicture = fetchPicture;
  img.later = later;
  onScreen.observe(img);
}
function setPicture(img, src) {
  if (loaded.has(src) || !src.startsWith('/')) {
    img.src = src;
    return;
  }
  queuePicture(img, () => new Promise((resolve) => {
    img.addEventListener('load', () => {
      loaded.add(src);
      resolve();
    }, { once: true });
    img.addEventListener('error', resolve, { once: true });
    img.src = src;
  }), false);
}
function allowIcons() {
  if (iconsAllowed) return;
  iconsAllowed = true;
  loadPictures();
}

/** An icon kept from an earlier visit shows at once. Checking it for changes waits until the connection is up. */
function appIcon(appId, name, later) {
  const img = el('img');
  img.alt = '';
  const failed = () => img.replaceWith(letterTile(name));
  img.onerror = failed;
  const show = () => {
    const { picture, due } = knownIcon(appId, name);
    if (picture) img.src = picture;
    if (!due) return;
    queuePicture(img, () => fetchIcon(appId, name).then((next) => {
      if (img.src !== next) img.src = next;
    }, () => picture || failed()), later || Boolean(picture));
  };
  if (iconsRead) show();
  else iconsReady.then(show);
  return img;
}

export function installLauncher({ setPrivacy, isPrivate, fitScreen, unfitScreen, isFitted, onFullScreen, onLeaveFullScreen, openView, goHome, reload, getStats, setDataSaver, getDataSaver, revealTools, showKeyboard, sendHotkey, getTouch, setTouch }) {
  const root = $('ra');
  const video = $('screen');
  const poster = $('raPoster');
  const posterPicture = poster.querySelector('img');
  posterPicture.onload = () => (posterPicture.hidden = false);
  let status = null;
  let list = { supported: false, windows: [], apps: [] };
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

  const look = readSkin();
  const darkQuery = matchMedia('(prefers-color-scheme: dark)');
  const applySkin = () => {
    document.documentElement.dataset.skin = look.night !== 'same' && darkQuery.matches ? look.night : look.skin;
  };
  darkQuery.addEventListener?.('change', applySkin);
  applySkin();
  const language = readStorage('localStorage', LANGUAGE_KEY) || '';
  if (language) setLocale(language);

  /** Rounded square with a line icon; a dot marks a computer that is online. */
  function badge(icon, online) {
    const node = el('span', 'hi');
    node.append(icon);
    if (online) node.append(el('em'));
    return node;
  }
  const hostName = () => status?.name || location.hostname;
  const visit = (origin) => {
    const here = { name: hostName(), os: status?.platform || '', url: location.origin };
    const devices = [here, ...otherDevices()].map(({ name, os, url }) => ({ name, os, url }));
    location.assign(origin + '/#' + new URLSearchParams({ skin: look.skin + ',' + look.night, devices: JSON.stringify(devices) }));
  };

  const isHome = () => document.body.classList.contains('ra-home');
  const savedDevices = () => {
    try {
      const saved = JSON.parse(readStorage('localStorage', DEVICES_KEY) || '[]');
      return Array.isArray(saved) ? saved.map(parseDeviceAddress).filter(Boolean) : [];
    } catch {
      return [];
    }
  };

  /**
   * The list belongs to the person looking, not to the computer that serves this page: what the page before
   * brought along, then what was added here. This computer never names others by itself.
   */
  const reachable = new Map();
  function otherDevices() {
    const byOrigin = new Map();
    const added = savedDevices().map((url) => ({ name: nameFromAddress(url), os: '', url }));
    for (const item of [...readDevices(readStorage('localStorage', KNOWN_KEY)), ...added]) {
      if (item.url === location.origin || byOrigin.has(item.url)) continue;
      byOrigin.set(item.url, { ...item, available: reachable.get(item.url) !== false, latencyMs: reachable.get(item.url) || null });
    }
    return [...byOrigin.values()];
  }

  /** The saved list is shown at once. The viewer then asks whether each one answers, at most once a minute. */
  let checkedAt = 0;
  function checkDevices(now = false) {
    if (document.hidden || (!now && Date.now() - checkedAt < 60000)) return;
    checkedAt = Date.now();
    for (const { url } of otherDevices()) {
      measure(url).then((answer) => {
        if (reachable.get(url) === answer) return;
        reachable.set(url, answer);
        renderDevices();
        preconnectPeers();
      });
    }
  }

  document.addEventListener('visibilitychange', () => status && checkDevices());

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
    node.append(badge(on ? osIcon(os) : ico('power'), on), el('b', '', name), el('small', '', sub));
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
    const others = otherDevices();
    for (const item of others) {
      nodes.push(device(item.name, item.available ? delay(item.latencyMs) : tr('offline'), item.os, item.available, Boolean(peer) && peer.url === item.url && peer.name === item.name, () => {
        const target = parseDeviceAddress(item.url);
        if (item.available && target) visit(target);
        else {
          peer = item;
          render();
        }
      }));
    }
    $('raDevices').replaceChildren(...nodes);
  }

  /** Open the TLS connection early, so switching computers costs one round trip instead of four. */
  function preconnectPeers() {
    for (const item of otherDevices()) {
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
  // Asked per press: a phone or tablet with a mouse has a fine pointer, and fingers still open with one tap.
  let finger = false;
  root.addEventListener('pointerdown', (event) => {
    finger = event.pointerType !== 'mouse';
  }, true);
  const oneTapOpens = () => finger || matchMedia('(pointer: coarse)').matches;
  function wire(node, key, open) {
    node.dataset.key = key;
    node.setAttribute('aria-selected', String(selected === key));
    node.onclick = (event) => {
      if (event.detail === 0 || oneTapOpens()) return open();
      selected = key;
      for (const other of root.querySelectorAll('[data-key]')) other.setAttribute('aria-selected', String(other.dataset.key === key));
    };
    node.ondblclick = () => {
      if (!oneTapOpens()) open();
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
    cap.append(item.windowId ? appIcon(item.appId, item.app) : badge(osIcon(status?.platform)), el('b', '', item.title), el('small', '', item.windowId ? item.app : tr('remoteDesktop')));
    node.append(preview(item), cap);
    wire(node, item.key, () => open(item, node.querySelector('.shot img:not(.big)')));
    if (!canQuit(item)) return node;
    const box = el('div', 'winbox');
    const quit = el('button', 'quit');
    quit.type = 'button';
    quit.append(ico('power'));
    quit.title = tr('quit', { name: item.app });
    quit.setAttribute('aria-label', quit.title);
    quit.onclick = () => askQuit(item);
    box.append(node, quit);
    return box;
  }

  const desktopItem = () => ({
    key: 'desktop',
    windowId: null,
    displayId: status?.displays?.find((d) => d.primary)?.id || status?.displays?.[0]?.id,
    title: tr('desktop'),
  });
  const windowItem = (win) => ({ key: win.id, windowId: win.id, appId: win.appId, app: win.app || win.title, title: win.title || win.app });

  function message(icon, title, sub, action, onclick) {
    const node = el('div', 'card mid');
    node.append(badge(ico(icon)), el('h2', '', title), el('p', '', sub));
    if (action) {
      const button = el('button', 'btn', action);
      button.onclick = onclick;
      node.append(button);
    }
    return node;
  }

  const section = (title, count, hint) => {
    const node = el('div', 'sec');
    const heading = el('h2', '', title);
    heading.append(el('small', '', String(count)));
    node.append(heading, el('span', '', hint));
    return node;
  };
  const appGrid = (apps) => {
    const grid = el('div', 'card apps');
    for (const app of apps) {
      const node = el('button', 'app');
      node.append(appIcon(app.id, app.name, true), el('span', '', app.name));
      wire(node, app.id, () => launch(app));
      grid.append(node);
    }
    return grid;
  };

  let showIdle = false;
  function renderApps(body) {
    const query = $('raQ').value.trim().toLowerCase();
    const hit = (text) => !query || text.toLowerCase().includes(query);
    const cards = list.windows.filter((win) => hit(win.app + ' ' + win.title)).map((win) => card(windowItem(win)));
    if (hit(tr('desktop') + ' ' + tr('remoteDesktop'))) cards.push(card(desktopItem()));
    const open = new Set(list.windows.map((win) => win.appId));
    const rest = list.apps.filter((app) => !open.has(app.id) && hit(app.name));
    // Running without a window on screen: closed, hidden or minimised.
    const windowless = rest.filter((app) => app.running);
    const idle = rest.filter((app) => !app.running);
    if (cards.length || windowless.length) body.append(section(tr('running'), cards.length + windowless.length, tr('openHint')));
    if (cards.length) {
      const grid = el('div', 'runs');
      grid.append(...cards);
      body.append(grid);
    }
    if (windowless.length) body.append(appGrid(windowless));
    if (idle.length) {
      const group = el('details', 'idle');
      const head = el('summary');
      head.append(ico('chevron'), section(tr('notRunning'), idle.length, tr('startHint')));
      group.append(head);
      // Icons are only requested once the group is open.
      const fill = () => group.open && group.children.length === 1 && group.append(appGrid(idle));
      group.open = showIdle || Boolean(query);
      fill();
      group.ontoggle = () => {
        if (!query) showIdle = group.open;
        fill();
      };
      body.append(group);
    }
    if (!cards.length && !rest.length) body.append(message('search', tr('none', { q: $('raQ').value }), tr('noneSub')));
    else if (!list.supported && list.loaded) body.append(el('p', '', tr('noApps')));
  }

  function passwordField(label) {
    const box = el('div', 'inp');
    const input = el('input');
    input.type = 'password';
    input.autocomplete = 'current-password';
    input.autocapitalize = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', label);
    const eye = el('button');
    eye.type = 'button';
    eye.append(ico('eye'));
    eye.setAttribute('aria-label', tr('reveal'));
    eye.onclick = () => {
      input.type = input.type === 'password' ? 'text' : 'password';
      input.focus();
    };
    box.append(input, eye);
    return [box, input];
  }

  function renderPair(body) {
    const node = message('lock', tr('pair'), tr('pairSub'));
    const form = el('form', 'pw');
    const [box, input] = passwordField(tr('password'));
    const note = el('small');
    note.setAttribute('role', 'status');
    const submit = el('button', 'btn big', tr('connect'));
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (!input.value) return input.focus();
      input.disabled = submit.disabled = true;
      note.className = '';
      note.textContent = tr('pairing');
      try {
        await api('/api/auth', 'POST', { token: input.value });
        reload();
      } catch (error) {
        input.disabled = submit.disabled = false;
        note.className = 'err';
        note.textContent = error.status === 401 ? tr('pairBad') : error.message;
        input.select();
      }
    };
    form.append(box, note, submit);
    node.append(form);
    body.append(node);
  }

  function renderPeer(body) {
    const target = peer;
    const canWake = Boolean(target.canWake || target.mac);
    body.append(message('power', tr('wakeTitle'), tr('wakeSub'), canWake ? tr('wake') : null, async () => {
      try {
        await api('/api/wake', 'POST', { mac: target.mac, broadcast: target.broadcast, subnet: target.subnet });
        toast(tr('woke'));
      } catch {
        toast(tr('wakeFail'));
      }
    }));
  }

  function renderMeta() {
    const os = OS_NAMES[osKey(peer ? peer.os : status?.platform)];
    const parts = [];
    if (peer) parts.push(el('span', '', tr('offline')));
    else if (mode === 'pair') parts.push(el('em'), el('span', '', tr('needCode')));
    else if (mode === 'apps') {
      const tailnet = location.hostname.endsWith('.ts.net') || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(location.hostname);
      parts.push(el('em'), el('span', '', tailnet ? 'Tailscale' : tr('direct')));
    }
    if (os) parts.push(el('span', '', os));
    if (mode === 'apps' && !peer) parts.push(el('span', 'mono', latency != null ? tr('ms', { ms: latency }) : tr('joining')));
    $('raMeta').replaceChildren(...parts);
  }

  function render() {
    renderDevices();
    $('raName').textContent = peer?.name || hostName();
    renderMeta();
    $('raSearch').hidden = Boolean(peer) || mode !== 'apps';
    const body = $('raBody');
    if (mode === 'pair' && !peer && body.querySelector('.pw')) return; // keep what is being typed
    const next = el('div');
    if (peer) renderPeer(next);
    else if (mode === 'apps') renderApps(next);
    else if (mode === 'pair') renderPair(next);
    else if (mode === 'local') {
      next.append(message(OS_ICONS[osKey(status?.platform)] || 'server', tr('local'), tr('localSub')));
      if (/^https?:/.test(status?.url || '')) next.firstChild.append(el('b', '', status.url));
    } else if (mode === 'error') {
      next.append(addDisplay
        ? message('power', tr(errorKind), tr(errorKind + 'Sub'), tr('addDisplay'), () => open(desktopItem()))
        : message('power', tr(errorKind), tr(errorKind + 'Sub'), tr('retry'), reload));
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
    const now = JSON.stringify([list.windows.map((w) => [w.id, w.title]), list.apps.map((a) => [a.id, a.running])]);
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

  /** The picture of a card as it is on screen. Its address may not answer a second time. */
  function copyPicture(img) {
    if (!img?.complete || !img.naturalWidth) return null;
    if (img.currentSrc.startsWith('data:')) return img.currentSrc;
    try {
      const canvas = el('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0);
      return canvas.toDataURL('image/jpeg', 0.9);
    } catch {
      return null;
    }
  }

  function fly(from, src) {
    if (!from || !src || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const a = from.getBoundingClientRect();
    const stage = $('stage').getBoundingClientRect();
    const ratio = (from.naturalWidth || 16) / (from.naturalHeight || 10);
    const width = Math.min(stage.width, stage.height * ratio);
    const height = width / ratio;
    const img = el('img', 'fly');
    img.src = src;
    Object.assign(img.style, { left: a.left + 'px', top: a.top + 'px', width: a.width + 'px', height: a.height + 'px' });
    root.append(img);
    posterPicture.style.visibility = 'hidden';
    img.getBoundingClientRect();
    Object.assign(img.style, {
      left: stage.left + (stage.width - width) / 2 + 'px', top: stage.top + (stage.height - height) / 2 + 'px',
      width: width + 'px', height: height + 'px',
    });
    setTimeout(() => {
      img.remove();
      posterPicture.style.visibility = '';
    }, 240);
  }

  let reveal = 0;
  /** Show the last known picture until the first frame of the new window is on screen. */
  function hold(item, src) {
    const generation = ++reveal;
    posterPicture.hidden = true; // until it is loaded: a missing picture leaves the plain cover, not a broken image
    posterPicture.removeAttribute('src'); // so that the same picture loads again everywhere
    if (src) posterPicture.src = src;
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
    const src = copyPicture(from) || shots.get(item.key);
    const held = hold(tab, src);
    if (wasHome) {
      fly(from, src);
      if (push) history.pushState({ ra: 'open' }, '', '/');
    }
    $('stage').focus({ preventScroll: true });
    renderLock();
    openView(tab, held.release);
  }

  /* ---------- locked computer ---------- */
  let locked = false;
  let returnTo = null; // the window to come back to after unlocking, and whether the desktop tab is only for that

  /** A window cannot be used while the computer is locked: keys would go to the lock screen unseen. */
  function renderLock() {
    const show = locked && Boolean(active?.windowId);
    const box = $('raLock');
    document.body.classList.toggle('ra-locked', show);
    if (show === !box.hidden) return;
    box.hidden = !show;
    if (!show) return;
    const canUnlock = status?.platform === 'linux' || status?.remoteUnlock !== false;
    const node = message('lock', tr('locked'), tr(canUnlock ? 'lockedSub' : 'lockedOff', { name: active.title }), tr(canUnlock ? 'unlock' : 'seeDesktop'), () => {
      returnTo = { tab: active, own: !tabs.some((tab) => !tab.windowId) };
      open(desktopItem());
    });
    node.querySelector('h2').id = 'raLockTitle';
    box.replaceChildren(node);
    node.querySelector('button').focus({ preventScroll: true });
  }

  function setLocked(next) {
    if (locked === next) return;
    locked = next;
    if (locked) {
      renderLock();
      return;
    }
    const back = returnTo;
    returnTo = null;
    if (back && active && !active.windowId && tabs.includes(back.tab)) {
      if (back.own) tabs = tabs.filter((tab) => tab !== active);
      open(back.tab);
    } else if (active?.windowId) open(active); // the host may have let go of it
    else renderLock();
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
    returnTo = null;
    renderLock();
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
      node.onkeydown = (event) => { if (event.key === 'Enter' && event.target === node) node.onclick(); };
      return node;
    }));
    $('raQuit').hidden = !canQuit(active);
    if (active?.windowId) $('raQuit').title = tr('quit', { name: active.app });
    $('raQuit').setAttribute('aria-label', $('raQuit').title);
    const fits = !active?.windowId || osKey(status?.platform) === 'macos';
    $('raFit').lastChild.textContent = tr(isFitted() ? 'unfit' : 'fit');
    $('raFit').title = tr(isFitted() ? 'unfitSub' : status?.platform === 'windows' ? 'fitSubRoom' : 'fitSub');
    $('raPrivacy').hidden = !active || !status?.privacyScreen;
    $('raPrivacy').setAttribute('aria-pressed', String(isPrivate()));
    $('raPrivacy').title = tr(isPrivate() ? 'privacyUndo' : 'privacySub');
    $('raFit').hidden = !active || !fits || status?.virtualDisplays === false || matchMedia('(pointer: coarse)').matches;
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
  dialog.onclick = (event) => { if (event.target === dialog) dialog.close(); };

  function actions(...buttons) {
    const node = el('div', 'acts');
    node.append(...buttons.map(([text, main, onclick]) => {
      const button = el('button', main ? 'btn' : 'btn quiet', text);
      button.type = 'button';
      button.onclick = onclick;
      return button;
    }));
    return node;
  }

  function addDevice() {
    const label = el('label', 'fl', tr('addr'));
    const box = el('div', 'inp');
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
      checkDevices(true);
    };
    input.onkeydown = (event) => { if (event.key === 'Enter') submit(); }; // returning false would block the delete key
    box.append(input);
    label.append(box);
    dialog.replaceChildren(el('h2', '', tr('add')), el('p', '', tr('addSub')), label, error,
      actions([tr('cancel'), false, () => dialog.close()], [tr('addOk'), true, submit]));
    dialog.showModal();
  }

  /** On a phone one button leads to everything the bar has no room for. */
  function showActions() {
    const tile = (icon, text, onclick, pressed) => {
      const node = el('button', 'act');
      node.type = 'button';
      if (pressed != null) node.setAttribute('aria-pressed', String(pressed));
      node.append(ico(icon), el('span', '', text));
      node.onclick = () => {
        dialog.close();
        onclick();
        if (!$('panel').open) $('stage').focus({ preventScroll: true });
      };
      return node;
    };
    /** The buttons of the bar keep their own state, so the tiles only press them. */
    const press = (id, icon, text, pressed) => {
      if ($(id).hidden) return null;
      const node = tile(icon, text, () => $(id).click(), pressed);
      const sync = () => { node.disabled = $(id).disabled; };
      const watch = new MutationObserver(sync);
      watch.observe($(id), { attributes: true, attributeFilter: ['disabled'] });
      dialog.addEventListener('close', () => watch.disconnect(), { once: true });
      sync();
      return node;
    };
    const group = (...tiles) => {
      const node = el('div', 'actions');
      node.append(...tiles.filter(Boolean));
      return node;
    };
    const nodes = [el('h2', '', tr('act'))];
    // Such keys act on the whole computer, which the picture of one window does not show.
    const keys = active?.windowId ? [tile('screen', tr('desktop'), () => open(desktopItem()))]
      : around(status?.platform).map((item) => tile(ACTION_ICONS[item.id], tr('hot_' + item.id), () => sendHotkey(item)));
    if (keys.length) nodes.push(group(...keys));
    const touch = el('div', 'card touchway');
    const how = el('p');
    const ways = segment([['mouse', tr('actMouse')], ['direct', tr('actDirect')]], getTouch(), (key) => {
      setTouch(key);
      how.textContent = tr(key === 'direct' ? 'actDirectHow' : 'actMouseHow');
    });
    how.textContent = tr(getTouch() === 'direct' ? 'actDirectHow' : 'actMouseHow');
    touch.append(el('b', '', tr('actTouch')), ways, how);
    nodes.push(touch, group(
      press('qualityButton', 'gauge', tr('actPicture')),
      press('displayButton', 'pc', tr('actDisplay')),
      press('sound', 'sound', tr('actSound'), $('sound').getAttribute('aria-pressed') === 'true'),
      press('raPrivacy', 'hidden', tr('privacy'), isPrivate()),
      press('raFull', full() ? 'unfull' : 'full', tr(full() ? 'unfull' : 'full')),
      press('updateButton', 'down', tr('actUpdate')),
    ));
    dialog.replaceChildren(...nodes);
    dialog.classList.add('actSheet');
    dialog.addEventListener('close', () => dialog.classList.remove('actSheet'), { once: true });
    dialog.showModal();
  }

  function segment(options, value, change) {
    const node = el('div', 'seg');
    for (const [key, name] of options) {
      const button = el('button', '', name);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(key === value));
      button.onclick = () => {
        for (const other of node.children) other.setAttribute('aria-pressed', String(other === button));
        change(key);
      };
      node.append(button);
    }
    return node;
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
    const saveLook = () => {
      writeStorage('localStorage', SKIN_KEY, look.skin + ',' + look.night);
      applySkin();
    };
    const rows = [];
    if (!status?.sameDevice) {
      rows.push(row(tr('data'), tr('dataSub'), segment([['auto', tr('auto')], ['saver', tr('saver')]],
        getDataSaver() ? 'saver' : 'auto', (key) => setDataSaver(key === 'saver'))));
    }
    const picker = segment(SKINS.map((key) => [key, tr(key)]), look.skin, (key) => {
      look.skin = key;
      saveLook();
    });
    picker.className = 'skins';
    [...picker.children].forEach((button, i) => {
      const mini = el('span', 'mini');
      mini.dataset.skin = SKINS[i];
      mini.append(el('i'), el('b'), el('em'));
      button.prepend(mini);
    });
    const skinRow = row(tr('skin'), '', picker);
    skinRow.classList.add('full');
    rows.unshift(skinRow, row(tr('night'), '', segment([['same', tr('same')], ['obsidian', tr('obsidian')], ['terminal', tr('terminal')]], look.night, (key) => {
      look.night = key;
      saveLook();
    })));
    rows.push(row(tr('language'), '', segment([['', tr('system')], ['zh-Hans', '中文'], ['en', 'English']], readStorage('localStorage', LANGUAGE_KEY) || '', (key) => {
      writeStorage('localStorage', LANGUAGE_KEY, key);
      setLocale(key);
      settings();
    })));
    const group = el('div', 'card rows');
    group.append(...rows);
    dialog.replaceChildren(el('h2', '', tr('settings')), group, actions([tr('done'), true, () => dialog.close()]));
    if (!dialog.open) dialog.showModal();
  }

  /* ---------- close a program on the remote computer ---------- */
  /** Finder always runs on a Mac. */
  const canQuit = (item) => Boolean(item?.windowId) && item.appId !== 'app:com.apple.finder';

  function askQuit(item) {
    const name = item.app || item.title;
    // On a Mac programs outlive their windows, so the whole program quits; elsewhere its window closes.
    const count = osKey(status?.platform) === 'macos' ? list.windows.filter((win) => win.appId === item.appId).length : 1;
    const go = actions([tr('cancel'), false, () => dialog.close()], [tr('quitOk'), true, () => {
      dialog.close();
      quitApp(item, name);
    }]);
    dialog.replaceChildren(el('h2', '', tr('quitAsk', { name })), el('p', '', tr(count > 1 ? 'quitMany' : 'quitSub', { n: count })), go);
    dialog.showModal();
    go.lastChild.focus();
  }

  async function quitApp(item, name) {
    try {
      const { closed } = await api('/api/apps/close', 'POST', { id: item.windowId });
      if (!closed) {
        toast(tr('quitWaits', { name }));
        if (isHome()) open(item);
        return;
      }
      const gone = tabs.filter((tab) => tab.windowId === item.windowId);
      for (const tab of gone) closeTab(tab);
      toast(tr('closed', { name }));
      refreshList(true);
    } catch {
      toast(tr('quitFail', { name }));
    }
  }

  /* ---------- wiring ---------- */
  function labels() {
    $('raAdd').replaceChildren(ico('plus'), el('span', '', tr('add')));
    $('raAdd').setAttribute('aria-label', tr('add'));
    $('raSet').replaceChildren(ico('gear'), el('span', '', tr('settings')));
    $('raSet').setAttribute('aria-label', tr('settings'));
    $('raLoadText').textContent = tr('joining');
    $('raQ').placeholder = tr('search');
    $('raQ').setAttribute('aria-label', tr('search'));
    $('raSide').setAttribute('aria-label', tr('devices'));
    $('raPrivacy').replaceChildren(ico('hidden'), el('span', '', tr('privacy')));
    $('raPrivacy').setAttribute('aria-label', tr('privacy'));
    $('raFit').replaceChildren(ico('fit'), el('span', '', tr('fit')));
    $('raFit').title = tr('fitSub');
    for (const [id, key] of [['raBack', 'back'], ['raKeys', 'keys'], ['raTools', matchMedia('(pointer: coarse)').matches ? 'act' : 'tools'], ['raFull', full() ? 'unfull' : 'full']]) {
      $(id).title = tr(key);
      $(id).setAttribute('aria-label', tr(key));
    }
  }
  for (const [id, name] of [['raBack', 'back'], ['raKeys', 'keyboard'], ['raTools', 'more'], ['raFull', 'full'], ['raQuit', 'power']]) $(id).append(ico(name));
  $('raSearch').prepend(ico('search'));
  $('raKeys').hidden = !matchMedia('(pointer: coarse)').matches;
  $('raKeys').onclick = showKeyboard;
  onLanguageChange(() => {
    labels();
    render();
    renderTabs();
  });
  $('raAdd').onclick = addDevice;
  $('raSet').onclick = settings;
  $('raBack').onclick = leave;
  $('raTools').onclick = () => (matchMedia('(pointer: coarse)').matches ? showActions() : revealTools());
  $('raQuit').onclick = () => active && askQuit(active);
  $('raPrivacy').onclick = async () => {
    $('raPrivacy').disabled = true;
    await setPrivacy(!isPrivate());
    $('raPrivacy').disabled = false;
    $('stage').focus({ preventScroll: true });
  };
  $('raFit').onclick = async () => {
    const undo = isFitted();
    $('raFit').disabled = true;
    toast(tr(undo ? 'unfitting' : 'fitting'));
    try {
      await (undo ? unfitScreen() : fitScreen());
    } catch (error) {
      toast(error.message || tr('fitFail'));
    } finally {
      $('raFit').disabled = false;
      renderTabs();
    }
  };
  $('raFull').onclick = () => {
    const done = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
    done?.catch?.(() => {});
    $('stage').focus({ preventScroll: true });
  };
  /** Also true for the green button of a Mac window, which the page cannot leave by itself. */
  const systemFull = matchMedia('(display-mode: fullscreen)');
  function full() {
    return Boolean(document.fullscreenElement) || systemFull.matches;
  }
  const syncFull = () => {
    document.body.classList.toggle('ra-full', full());
    $('raFull').hidden = !document.fullscreenEnabled || (full() && !document.fullscreenElement);
    $('raFull').replaceChildren(ico(full() ? 'unfull' : 'full'));
    labels();
    if (!full()) onLeaveFullScreen();
    else if (!isHome()) onFullScreen();
  };
  document.addEventListener('fullscreenchange', syncFull);
  systemFull.addEventListener?.('change', syncFull);
  syncFull();
  $('raQ').oninput = render;

  // Full screen keeps Esc for the remote computer, so the browser only leaves on a long press. Two quick presses leave too.
  let lastEscape = -Infinity;
  let escapeTaken = false;
  window.addEventListener('keydown', (event) => {
    const plain = event.code === 'Escape' && !(event.shiftKey || event.ctrlKey || event.altKey || event.metaKey);
    if (event.repeat && plain && escapeTaken) event.stopImmediatePropagation();
    if (event.repeat) return;
    escapeTaken = false;
    if (!plain || !document.fullscreenElement || dialog.open || $('panel').open) {
      lastEscape = -Infinity;
      return;
    }
    if (event.timeStamp - lastEscape > ESCAPE_TWICE_MS) {
      lastEscape = event.timeStamp;
      return;
    }
    lastEscape = -Infinity;
    escapeTaken = true;
    event.preventDefault();
    event.stopImmediatePropagation();
    document.exitFullscreen().catch(() => {});
  }, true);
  window.addEventListener('keyup', (event) => {
    if (event.code !== 'Escape' || !escapeTaken) return;
    escapeTaken = false;
    event.stopImmediatePropagation();
  }, true);
  document.addEventListener('fullscreenchange', () => {
    // Without a keyboard lock one press already leaves, and the browser says so itself.
    if (document.fullscreenElement && navigator.keyboard?.lock) toast(tr('escHint'));
  });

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
    refreshBar: renderTabs,
    /** Host answered: show its windows. */
    setStatus(next) {
      status = next;
      setLocked(Boolean(next.screenLocked));
      mode = next.sameDevice ? 'local' : 'apps';
      render();
      refreshList(true);
      renderDevices();
      preconnectPeers();
      checkDevices();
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
    /** The host tells when its screen is locked or unlocked. */
    screenLocked(next) {
      setLocked(next);
      if (next) api('/api/status').then((found) => { status = found; }).catch(() => {});
    },
    windowClosed(id) {
      if (locked) return; // windows are only hidden behind the lock screen
      const tab = tabs.find((item) => item.windowId === id);
      if (!tab) return;
      shots.delete(tab.key);
      toast(tr('closed', { name: tab.title }));
      closeTab(tab);
    },
    pollStats,
  };
}
