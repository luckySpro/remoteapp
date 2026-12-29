import { api, readStorage, writeStorage } from './api.js';
import { onLanguageChange } from './i18n.js';
import { tr } from './launcher-text.js';

const OS_ICONS = {
  macos: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4"/>',
  windows: '<path d="M4 6l7-1v6.5H4zM13 4.7L20 4v7.5h-7zM4 13.5h7V20l-7-1zM13 13.5h7V21l-7-1z"/>',
  linux: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M12.5 15H17"/>',
};
const TILE_COLORS = ['#2E5D4A', '#806332', '#1661AB', '#8E354A', '#2A475F', '#9E2F2F', '#1A3E72', '#4D4030'];
const CODE_LENGTH = 6;
const LIST_REFRESH_MS = 10000;
const THEME_KEY = 'remoteapp.theme';
const DEVICES_KEY = 'remoteapp.devices';
const MAX_SHOTS = 24;

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const svg = (inner) => {
  const node = el('span', 'os');
  node.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + inner + '</svg>';
  return node;
};
const osIcon = (os) => svg(OS_ICONS[String(os || '').toLowerCase()] || OS_ICONS.linux);

function letterTile(name) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  const tile = el('span', 'tile', [...name.trim()][0]?.toUpperCase() || '?');
  tile.style.background = TILE_COLORS[hash % TILE_COLORS.length];
  return tile;
}

function appIcon(appId, name) {
  const img = el('img');
  img.alt = '';
  img.src = '/api/apps/icon?id=' + encodeURIComponent(appId);
  img.onerror = () => img.replaceWith(letterTile(name));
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

export function installLauncher({ openView, goHome, reload, getStats, setDataSaver, getDataSaver, revealTools }) {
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
    const node = el('button', 'dev ' + (on ? 'on' : 'off'));
    node.append(osIcon(os).firstChild, el('b', '', name), el('small', '', sub), el('i'));
    node.setAttribute('aria-current', String(current));
    node.onclick = onclick;
    return node;
  }

  function renderDevices() {
    const nodes = [];
    if (status) {
      const sub = latency != null ? tr('stat', { ms: latency, kb: 0 }).split(/[,，]/)[0] : tr('online');
      nodes.push(device(status.name, status.sameDevice ? tr('local') : sub, status.platform, true, !peer, () => {
        peer = null;
        render();
      }));
    }
    for (const item of peers) {
      const sub = !item.available ? tr('offline') : item.latencyMs > 0 ? tr('stat', { ms: Math.round(item.latencyMs), kb: 0 }).split(/[,，]/)[0] : tr('online');
      nodes.push(device(item.name, sub, item.os, item.available, peer === item, () => {
        const target = parseDeviceAddress(item.url);
        if (item.available && target) location.assign(target);
        else {
          peer = item;
          render();
        }
      }));
    }
    for (const origin of savedDevices()) {
      if (origin === location.origin || peers.some((item) => parseDeviceAddress(item.url) === origin)) continue;
      nodes.push(device(new URL(origin).host, '', 'linux', true, false, () => location.assign(origin)));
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
    img.src = src;
    frame.append(img);
    return frame;
  }

  function card(item) {
    const node = el('button', 'win');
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
        node.append(appIcon(app.id, app.name), el('span', '', app.name));
        for (const img of node.querySelectorAll('img')) img.loading = 'lazy';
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
    input.maxLength = CODE_LENGTH + 2;
    input.autocomplete = 'one-time-code';
    input.autocapitalize = 'characters';
    input.spellcheck = false;
    input.setAttribute('aria-label', tr('pair'));
    const cells = Array.from({ length: CODE_LENGTH }, () => el('span'));
    const note = el('p');
    note.setAttribute('role', 'status');
    const show = () => cells.forEach((cell, i) => {
      cell.textContent = input.value[i] || '';
      cell.classList.toggle('cur', i === Math.min(input.value.length, CODE_LENGTH - 1));
    });
    input.oninput = async () => {
      input.value = input.value.replace(/[^0-9a-z]/gi, '').slice(0, CODE_LENGTH);
      show();
      if (input.value.length < CODE_LENGTH) return;
      input.disabled = true;
      note.className = '';
      note.textContent = tr('pairing');
      try {
        await api('/api/auth', 'POST', { token: input.value });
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

  function renderMeta() {
    let text = '';
    if (peer) text = tr('offline');
    else if (mode === 'apps') text = latency != null ? tr('latency', { ms: latency }) : tr('joining');
    $('raMeta').textContent = text;
  }

  function render() {
    renderDevices();
    $('raName').textContent = peer?.name || status?.name || location.hostname;
    renderMeta();
    $('raQ').hidden = Boolean(peer) || mode !== 'apps';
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
    $('raStat').textContent = tr('joining');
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

  function open(item, from) {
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
      history.pushState({ ra: 'open' }, '', '/');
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
      if (tab.windowId) node.append(appIcon(tab.appId, tab.app));
      const label = tab.windowId ? tab.title : tr('desktopOf', { name: status?.name || '' });
      const close = el('button', '', '×');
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
    const label = el('label', '', tr('addr'));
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
      const node = el('label', 'row');
      control.classList.add('ctl');
      node.append(el('span', '', title), el('small', '', sub), control);
      return node;
    };
    const segment = (options, value, change) => {
      const node = el('div', 'seg');
      for (const [key, name] of options) {
        const button = el('button', '', name);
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
    dialog.replaceChildren(el('h2', '', tr('settings')), ...rows, actions([tr('done'), true, () => dialog.close()]));
    if (!dialog.open) dialog.showModal();
  }

  /* ---------- wiring ---------- */
  function labels() {
    $('raAdd').textContent = tr('add');
    $('raSetName').textContent = tr('settings');
    $('raSetSub').textContent = tr('settingsSub');
    $('raQ').placeholder = tr('search');
    $('raQ').setAttribute('aria-label', tr('search'));
    $('raSide').setAttribute('aria-label', tr('devices'));
    for (const [id, key] of [['raBack', 'back'], ['raTools', 'tools'], ['raFull', 'full']]) {
      $(id).title = tr(key);
      $(id).setAttribute('aria-label', tr(key));
    }
  }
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
      showHome({ silent: true });
    },
    fail(kind, canAddDisplay = false) {
      mode = 'error';
      errorKind = kind;
      addDisplay = canAddDisplay;
      if (isHome()) render();
    },
    showHome,
    openDesktop: () => open(desktopItem()),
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
