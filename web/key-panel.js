import { readStorage, writeStorage } from './api.js';
import {
  MODIFIERS, hotkeyLabel, isSecurityKeys, keyLabel, orderKeys, parseHotkeys, presets, serializeHotkeys, systemOf,
} from './hotkeys.js';
import { ICON } from './launcher-icons.js';
import { tr } from './launcher-text.js';

const MODE_KEY = 'remoteapp.keyboard';
const HOTKEYS_KEY = 'remoteapp.hotkeys';
const WIDE_PX = 560;
const REPEAT_DELAY_MS = 420;
const REPEAT_MS = 65;
const LOCK_MS = 350;
const letters = (text) => [...text].map((letter) => 'Key' + letter);
const digits = [...'1234567890'].map((digit) => 'Digit' + digit);
const [CTRL, META, ALT, SHIFT] = MODIFIERS;

// A number after the code is the width of the key. Both layouts have rows of equal width.
const WIDE = [
  ['Escape', ...digits, 'Minus', 'Equal', 'Backspace'],
  ['Tab', ...letters('QWERTYUIOP'), 'BracketLeft', 'BracketRight', 'Backslash'],
  [['CapsLock', 1.25], ...letters('ASDFGHJKL'), 'Semicolon', 'Quote', ['Enter', 1.75]],
  [[SHIFT, 1], ...letters('ZXCVBNM'), 'Comma', 'Period', 'Slash', 'Delete', 'ArrowUp', 'Backquote'],
  ['Fn', [CTRL, 1.25], [META, 1.25], [ALT, 1.25], ['Space', 6.25], 'ArrowLeft', 'ArrowDown', 'ArrowRight'],
];
const NARROW = [
  ['Escape', 'Tab', 'Fn', CTRL, META, ALT, SHIFT],
  digits,
  letters('QWERTYUIOP'),
  [...letters('ASDFGHJKL'), 'Backspace'],
  [...letters('ZXCVBNM'), 'Comma', 'Period', 'Enter'],
  ['Slash', 'Minus', ['Space', 4], 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight'],
];
const functionKeys = Object.fromEntries(digits.map((code, index) => [code, 'F' + (index + 1)]));
const WIDE_FN = {
  ...functionKeys, Minus: 'F11', Equal: 'F12', ArrowLeft: 'Home', ArrowRight: 'End', ArrowUp: 'PageUp', ArrowDown: 'PageDown',
  Delete: 'Insert', Backslash: 'PrintScreen',
};
const NARROW_FN = {
  ...functionKeys, KeyQ: 'F11', KeyW: 'F12', KeyE: 'Insert', KeyR: 'Delete', KeyT: 'Home', KeyY: 'End', KeyU: 'PageUp', KeyI: 'PageDown',
  KeyO: 'PrintScreen', KeyP: 'CapsLock', KeyA: 'Backquote', KeyS: 'BracketLeft', KeyD: 'BracketRight', KeyF: 'Backslash',
  KeyG: 'Semicolon', KeyH: 'Quote', KeyJ: 'Equal',
};
const REPEATS = /^(Arrow|Backspace|Delete|Space|Page)/;

function el(tag, css, text) {
  const node = document.createElement(tag);
  if (css) node.className = css;
  if (text != null) node.textContent = text;
  if (tag === 'button') node.type = 'button';
  return node;
}

/** The keyboard for a phone: keys above the phone's own keyboard, a full computer keyboard, or hotkeys. */
export function createKeyPanel({ root, input, getPlatform, onMode, onClose, onResize }) {
  let mode = readStorage('localStorage', MODE_KEY);
  if (!['ime', 'pc', 'hot'].includes(mode)) mode = 'ime';
  let fn = false;
  let editing = false;
  let draft = null; // the hotkey being recorded
  let hotkeys = [];
  let platform = '';
  let wide = false;
  let stopRepeat = () => {};

  const storageKey = () => HOTKEYS_KEY + '.' + systemOf(platform);
  const saveHotkeys = () => writeStorage('localStorage', storageKey(), serializeHotkeys(hotkeys));
  const nameOf = (item) => item.name || (item.name === undefined ? tr('hot_' + item.id) : hotkeyLabel(item.keys, platform));

  /** Pressing a key must not take the focus from the text field, or the phone's keyboard would close. */
  function keepFocus(node) {
    node.addEventListener('pointerdown', (event) => event.preventDefault());
    node.addEventListener('mousedown', (event) => event.preventDefault());
    return node;
  }

  function button(css, label, onclick) {
    const node = keepFocus(el('button', css, label));
    node.onclick = onclick;
    return node;
  }

  function send(item) {
    if (isSecurityKeys(item.keys, platform)) input.sendSas();
    else input.keyCombo(item.keys.slice(0, -1), item.keys.at(-1));
  }

  /* ---------- modifiers ---------- */
  function paintModifiers() {
    for (const node of root.querySelectorAll('[data-mod]')) {
      const state = draft ? Number(draft.modifiers.has(node.dataset.mod)) : input.modifierState(node.dataset.mod);
      node.setAttribute('aria-pressed', String(state > 0));
      node.classList.toggle('locked', state === 2);
    }
    const shift = draft ? false : input.hasModifier(SHIFT);
    for (const node of root.querySelectorAll('.kbRows [data-code]:not([data-mod])')) node.textContent = keyLabel(actual(node.dataset.code), platform, shift);
  }

  /** One tap counts for the next key, two quick taps lock it, and holding it works like on a real keyboard. */
  function modifierKey(code) {
    const node = el('button', 'kbMod', keyLabel(code, platform));
    node.dataset.mod = code;
    let lastTap = -Infinity;
    let before = 0;
    let used = null;
    node.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      if (draft) return;
      try { node.setPointerCapture(event.pointerId); } catch {}
      before = input.modifierState(code);
      used = input.keyCount();
      input.setModifier(code, 2);
    });
    const up = (event) => {
      if (used === null) return;
      const held = input.keyCount() !== used;
      used = null;
      const quick = event.timeStamp - lastTap < LOCK_MS;
      lastTap = held ? -Infinity : event.timeStamp;
      let next = before ? 0 : 1;
      if (before === 1 && quick) next = 2;
      if (held || event.type === 'pointercancel') next = 0;
      input.setModifier(code, next);
    };
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', up);
    node.addEventListener('mousedown', (event) => event.preventDefault());
    node.onclick = (event) => {
      if (draft) {
        if (!draft.modifiers.delete(code)) draft.modifiers.add(code);
        paintDraft();
      } else if (event.detail === 0) input.setModifier(code, input.modifierState(code) ? 0 : 1);
    };
    return node;
  }

  /** In a row that scrolls a tap only counts when the finger did not move, so these use the click. */
  function rowModifier(code) {
    const node = button('kbMod', keyLabel(code, platform), (event) => {
      const state = input.modifierState(code);
      input.setModifier(code, state === 0 ? 1 : state === 1 && event.timeStamp - lastTap < LOCK_MS ? 2 : 0);
      lastTap = event.timeStamp;
    });
    let lastTap = -Infinity;
    node.dataset.mod = code;
    return node;
  }

  /* ---------- computer keyboard ---------- */
  const actual = (code) => (fn && (wide ? WIDE_FN : NARROW_FN)[code]) || code;

  function press(code) {
    if (!draft) {
      input.typeKey(code);
      return;
    }
    draft.key = code;
    paintDraft();
  }

  function plainKey(code) {
    const node = el('button', /^(Key|Digit)/.test(code) ? '' : 'kbSide');
    node.dataset.code = code;
    let pressed = false;
    const stop = () => {
      node.classList.remove('down');
      stopRepeat();
    };
    node.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      pressed = true;
      stopRepeat();
      node.classList.add('down');
      const sent = actual(code);
      press(sent);
      if (draft || !REPEATS.test(sent)) return;
      let timer = setTimeout(function again() {
        if (!node.isConnected) return;
        press(sent);
        timer = setTimeout(again, REPEAT_MS);
      }, REPEAT_DELAY_MS);
      stopRepeat = () => clearTimeout(timer);
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) node.addEventListener(type, stop);
    node.addEventListener('mousedown', (event) => event.preventDefault());
    node.onclick = () => { // a screen reader clicks without pressing
      if (!pressed) press(actual(code));
      pressed = false;
    };
    return node;
  }

  function buildKeys() {
    const rows = el('div', 'kbRows');
    for (const row of wide ? WIDE : NARROW) {
      const line = el('div', 'kbRow');
      for (const item of row) {
        const [code, size] = [].concat(item);
        let node;
        if (MODIFIERS.includes(code)) node = modifierKey(code);
        else if (code === 'Fn') {
          node = button('kbSide', 'Fn', () => {
            fn = !fn;
            node.setAttribute('aria-pressed', String(fn));
            paintModifiers();
          });
          node.setAttribute('aria-pressed', String(fn));
        } else node = plainKey(code);
        if (size) node.style.flexGrow = size;
        line.append(node);
      }
      rows.append(line);
    }
    return rows;
  }

  /* ---------- hotkeys ---------- */
  function chip(item, onclick) {
    const node = button('kbChip', '', onclick);
    node.dataset.hotkey = item.id;
    node.append(el('b', '', nameOf(item)));
    const keys = hotkeyLabel(item.keys, platform);
    if (nameOf(item) !== keys) node.append(el('small', '', keys));
    return node;
  }

  function buildHotkeys() {
    const box = el('div', 'kbHot');
    const grid = el('div', 'kbGrid');
    for (const item of hotkeys) {
      const node = chip(item, () => (editing ? startDraft(item) : send(item)));
      node.classList.toggle('edit', editing);
      grid.append(node);
    }
    const bar = el('div', 'kbHotBar');
    bar.append(button('', tr('hotAdd'), () => startDraft(null)));
    bar.append(button('', tr(editing ? 'done' : 'hotEdit'), () => {
      editing = !editing;
      render();
    }));
    if (editing) {
      bar.append(button('', tr('hotReset'), () => {
        const own = hotkeys.filter((item) => item.name !== undefined);
        hotkeys = [...presets(platform), ...own]; // a person's own hotkeys stay
        saveHotkeys();
        render();
      }));
    }
    box.append(bar, grid);
    return box;
  }

  function startDraft(item) {
    draft = {
      item,
      modifiers: new Set(item ? item.keys.slice(0, -1) : []),
      key: item ? item.keys.at(-1) : null,
      name: item ? nameOf(item) : '',
    };
    input.clearModifiers();
    render();
  }

  function endDraft() {
    draft = null;
    root.classList.remove('naming');
    render();
  }

  function buildDraft() {
    const box = el('div', 'kbDraft');
    const keys = el('output', 'kbDraftKeys');
    const name = el('input');
    name.maxLength = 20;
    name.value = draft.name;
    name.placeholder = tr('hotName');
    name.setAttribute('aria-label', tr('hotName'));
    name.enterKeyHint = 'done';
    name.oninput = () => { draft.name = name.value; };
    name.onkeydown = (event) => { if (event.key === 'Enter') name.blur(); }; // returning false would block the delete key
    // The phone's keyboard needs the room of the keys while the name is typed.
    name.onfocus = () => {
      root.classList.add('naming');
      onResize();
    };
    name.onblur = () => {
      root.classList.remove('naming');
      onResize();
    };
    const save = button('main', tr('hotSave'), () => {
      const { item } = draft;
      const text = draft.name.trim();
      const combo = orderKeys(draft.modifiers, draft.key);
      const same = item && item.name === undefined && text === nameOf(item) && combo.join() === item.keys.join();
      if (!same) {
        const next = { id: 'own-' + Date.now().toString(36), name: text, keys: combo };
        hotkeys = item ? hotkeys.map((other) => (other === item ? next : other)) : [next, ...hotkeys];
        saveHotkeys();
      }
      endDraft();
    });
    save.dataset.save = '';
    box.append(keys, name);
    if (draft.item) {
      box.append(button('bad', tr('hotDelete'), () => {
        hotkeys = hotkeys.filter((other) => other !== draft.item);
        saveHotkeys();
        endDraft();
      }));
    }
    box.append(button('', tr('cancel'), endDraft), save);
    return box;
  }

  function paintDraft() {
    const combo = orderKeys(draft.modifiers, draft.key);
    const keys = root.querySelector('.kbDraftKeys');
    keys.textContent = combo.length ? hotkeyLabel(combo, platform) : tr('hotPress');
    keys.classList.toggle('empty', !combo.length);
    root.querySelector('[data-save]').disabled = !combo.length;
    paintModifiers();
  }

  /* ---------- the keys above the phone's own keyboard ---------- */
  function buildStrips() {
    const tap = (code) => button('', keyLabel(code, platform), () => input.keyTap(code));
    const strip = (...nodes) => {
      const row = el('div', 'kbStrip');
      row.append(...nodes);
      return row;
    };
    const first = [tap('Escape'), tap('Tab'), ...MODIFIERS.map(rowModifier)];
    const rest = ['ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight', 'Delete'].map(tap);
    rest.push(...hotkeys.map((item) => {
      const node = chip(item, () => send(item));
      node.querySelector('small')?.remove();
      return node;
    }));
    return wide ? [strip(...first, ...rest)] : [strip(...first), strip(...rest)];
  }

  function render() {
    stopRepeat();
    root.dataset.mode = draft ? 'draft' : mode;
    root.classList.toggle('wide', wide);
    const parts = [];
    if (draft) parts.push(buildDraft(), buildKeys());
    else {
      const tabs = el('div', 'kbTabs');
      tabs.setAttribute('role', 'tablist');
      for (const [id, key] of [['ime', 'kbIme'], ['pc', 'kbPc'], ['hot', 'kbHot']]) {
        const tab = button('', tr(key), () => setMode(id));
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-selected', String(id === mode));
        tab.dataset.tab = id;
        tabs.append(tab);
      }
      const close = button('kbClose', '', onClose);
      close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICON.hide + '</svg>';
      close.setAttribute('aria-label', tr('kbClose'));
      tabs.append(close);
      parts.push(tabs, ...(mode === 'ime' ? buildStrips() : [mode === 'pc' ? buildKeys() : buildHotkeys()]));
    }
    root.replaceChildren(...parts);
    if (draft) paintDraft();
    else paintModifiers();
    onResize();
  }

  function setMode(next) {
    if (next === mode) return;
    mode = next;
    editing = false;
    writeStorage('localStorage', MODE_KEY, mode);
    onMode(mode); // opens or closes the phone's keyboard, still within the tap as iPhones ask for
    render();
  }

  input.onModifiersChange = () => {
    if (!root.hidden) paintModifiers();
  };
  // What is typed into the name of a hotkey must not reach the remote computer.
  for (const type of ['keydown', 'keyup', 'paste']) {
    root.addEventListener(type, (event) => event.target.tagName === 'INPUT' && event.stopPropagation());
  }

  return {
    get mode() {
      return mode;
    },
    open() {
      platform = getPlatform() || '';
      hotkeys = parseHotkeys(readStorage('localStorage', storageKey()), platform);
      wide = window.innerWidth >= WIDE_PX;
      fn = false;
      editing = false;
      draft = null;
      root.hidden = false;
      render();
    },
    close() {
      stopRepeat();
      draft = null;
      root.classList.remove('naming');
      root.hidden = true;
      input.clearModifiers();
    },
    /** The phone was turned. */
    fitWidth() {
      const next = window.innerWidth >= WIDE_PX;
      if (root.hidden || next === wide) return;
      wide = next;
      if (!root.classList.contains('naming')) render();
    },
  };
}
