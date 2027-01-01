/**
 * Hotkeys of the phone keyboard: ready-made ones for each system and the ones a person records.
 * A hotkey is { id, keys } or { id, name, keys }; keys holds the modifiers first and the pressed key last.
 */
const C = 'ControlLeft';
const A = 'AltLeft';
const S = 'ShiftLeft';
const M = 'MetaLeft';
export const MODIFIERS = [C, M, A, S];
const MAX_HOTKEYS = 40;
const MAX_NAME = 20;

const pcPresets = [
  ['copy', C, 'KeyC'], ['paste', C, 'KeyV'], ['cut', C, 'KeyX'], ['undo', C, 'KeyZ'], ['selectAll', C, 'KeyA'],
  ['save', C, 'KeyS'], ['find', C, 'KeyF'], ['switchApp', A, 'Tab'], ['closeWindow', A, 'F4'],
];
const PRESETS = {
  windows: [
    ...pcPresets,
    ['showDesktop', M, 'KeyD'], ['allWindows', M, 'Tab'], ['ime', M, 'Space'], ['screenshot', M, S, 'KeyS'], ['taskManager', C, S, 'Escape'],
    ['security', C, A, 'Delete'],
  ],
  linux: pcPresets,
  macos: [
    ['copy', M, 'KeyC'], ['paste', M, 'KeyV'], ['cut', M, 'KeyX'], ['undo', M, 'KeyZ'], ['selectAll', M, 'KeyA'],
    ['save', M, 'KeyS'], ['find', M, 'KeyF'], ['switchApp', M, 'Tab'], ['closeWindow', M, 'KeyW'],
    ['missionControl', C, 'ArrowUp'], ['spotlight', M, 'Space'], ['ime', C, 'Space'], ['screenshot', S, M, 'Digit4'],
    ['forceQuit', A, M, 'Escape'],
  ],
};

export const systemOf = (platform) => (platform === 'windows' || platform === 'linux' ? platform : 'macos');
export const presets = (platform) => PRESETS[systemOf(platform)].map(([id, ...keys]) => ({ id, keys }));

/** Hotkeys that lead around the whole computer. The actions on a phone offer them as buttons. */
const AROUND = ['showDesktop', 'allWindows', 'missionControl', 'switchApp', 'spotlight', 'screenshot', 'taskManager', 'forceQuit', 'security'];
export const around = (platform) => presets(platform).filter(({ id }) => AROUND.includes(id));

const LABELS = {
  Escape: 'Esc', Tab: 'Tab', Backspace: '⌫', Enter: '↵', Space: 'Space', Delete: 'Del', Insert: 'Ins', Home: 'Home', End: 'End',
  PageUp: 'PgUp', PageDown: 'PgDn', PrintScreen: 'PrtSc', CapsLock: 'Caps', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Backquote: '`',
  Comma: ',', Period: '.', Slash: '/',
};
const SHIFTED = {
  Digit1: '!', Digit2: '@', Digit3: '#', Digit4: '$', Digit5: '%', Digit6: '^', Digit7: '&', Digit8: '*', Digit9: '(', Digit0: ')',
  Minus: '_', Equal: '+', BracketLeft: '{', BracketRight: '}', Backslash: '|', Semicolon: ':', Quote: '"', Backquote: '~',
  Comma: '<', Period: '>', Slash: '?',
};
const MODIFIER_LABELS = {
  windows: { [C]: 'Ctrl', [M]: 'Win', [A]: 'Alt', [S]: 'Shift' },
  linux: { [C]: 'Ctrl', [M]: 'Super', [A]: 'Alt', [S]: 'Shift' },
  macos: { [C]: '⌃', [M]: '⌘', [A]: '⌥', [S]: '⇧' },
};

export function keyLabel(code, platform, shift = false) {
  const modifier = MODIFIER_LABELS[systemOf(platform)][code];
  if (modifier) return modifier;
  if (shift && SHIFTED[code]) return SHIFTED[code];
  return LABELS[code] || code.replace(/^(Key|Digit)/, '');
}

export const hotkeyLabel = (keys, platform) =>
  keys.map((code) => keyLabel(code, platform)).join(systemOf(platform) === 'macos' ? ' ' : '+');

/** Modifiers in one fixed order, so that the same keys always make the same hotkey. */
export const orderKeys = (modifiers, key) => [...MODIFIERS.filter((code) => modifiers.has(code)), ...(key ? [key] : [])];

export const isSecurityKeys = (keys, platform) =>
  platform === 'windows' && keys.length === 3 && keys.includes(C) && keys.includes(A) && keys[2] === 'Delete';

const isKey = (code) => typeof code === 'string' && (code in LABELS || /^(Key[A-Z]|Digit\d|F([1-9]|1[0-2]))$/.test(code));

/** What was saved may come from an older version, so anything unknown is left out. */
export function parseHotkeys(text, platform) {
  const defaults = presets(platform);
  let saved;
  try {
    saved = JSON.parse(text);
  } catch {}
  if (!Array.isArray(saved)) return defaults;
  const seen = new Set();
  const list = [];
  for (const item of saved) {
    const preset = typeof item === 'string' && defaults.find(({ id }) => id === item);
    let next = preset;
    if (!preset && item && Array.isArray(item.keys) && typeof item.id === 'string') {
      const key = item.keys.at(-1);
      const modifiers = item.keys.slice(0, -1);
      const whole = modifiers.every((code) => MODIFIERS.includes(code)) && (isKey(key) || MODIFIERS.includes(key));
      if (whole) next = { id: item.id, name: String(item.name || '').slice(0, MAX_NAME), keys: item.keys };
    }
    if (!next || seen.has(next.id) || list.length >= MAX_HOTKEYS) continue;
    seen.add(next.id);
    list.push(next);
  }
  return list;
}

export const serializeHotkeys = (list) => JSON.stringify(list.map((item) => (item.name === undefined ? item.id : item)));
