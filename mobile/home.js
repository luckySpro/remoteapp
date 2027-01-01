import { measure, parseDeviceAddress, plainAddress } from './address.js';
import { computersIn, linkTo, readCode, readComputers, withComputer } from './computers.js';
import jsQR from './jsqr.js';
import { ICON } from './launcher-icons.js';

/**
 * The start page of the phone app. It is the same for every system: the app around it only opens computers,
 * asks for permissions and keeps the screen on. Page to app: RemoteAppShell.post(json). App to page: window.raShell.
 */
const zh = /^zh/i.test(navigator.language);
const T = (cn, en) => (zh ? cn : en);
const $ = (id) => document.getElementById(id);
const post = (type, more) => window.RemoteAppShell?.post(JSON.stringify({ type, ...more }));
const QR = '<path d="M4 8V5.500A1.500 1.500 0 0 1 5.500 4H8M16 4h2.500A1.500 1.500 0 0 1 20 5.500V8M20 16v2.500a1.500 1.500 0 0 1-1.500 1.500H16M8 20H5.500A1.500 1.500 0 0 1 4 18.500V16M8.500 8.500h2.500v2.500H8.500zM14 8.500h1.500M8.500 14v1.500M13.500 13.500h2v2"/>';
const MORE = '<path d="M12 5.500h.01M12 12h.01M12 18.500h.01" stroke-width="2.600"/>';
const SYSTEMS = { macos: ['laptop', 'macOS'], darwin: ['laptop', 'macOS'], windows: ['pc', 'Windows'], linux: ['server', 'Linux'] };
const SOURCE = 'https://github.com/luckySpro/remoteapp';

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const ico = (shape) => {
  const node = el('i');
  node.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + shape + '</svg>';
  return node;
};
const button = (cls, text, onclick) => {
  const node = el('button', cls, text);
  node.type = 'button';
  node.onclick = onclick;
  return node;
};

let computers = readComputers(localStorage.getItem('remoteapp.computers'));
let skin = localStorage.getItem('remoteapp.skin') || '';
let opening = '';
let allowed = true; // whether the phone lets the app reach the local network
const answers = new Map();

function save(next) {
  computers = next;
  localStorage.setItem('remoteapp.computers', JSON.stringify(computers));
  render();
}

function applySkin() {
  const [day, night] = skin.split(',');
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.skin = dark && night && night !== 'same' ? night : day || 'glass';
  const probe = el('span');
  probe.style.color = 'var(--solid)';
  document.body.append(probe);
  post('theme', { color: getComputedStyle(probe).color });
  probe.remove();
}

function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => $('toast').classList.remove('show'), 2600);
}

/* ---------- list ---------- */
function state({ url }) {
  if (url === opening) return T('正在连接…', 'Connecting…');
  const answer = answers.get(url);
  if (answer > 0) return T(`${answer} 毫秒`, `${answer} ms`);
  if (answer === false) return T('没有回应', 'No answer');
  return new URL(url).host;
}

function row(item) {
  const [icon, system] = SYSTEMS[item.os.toLowerCase()] || ['screen', ''];
  const answer = answers.get(item.url);
  const node = el('div', 'pc' + (answer === false ? ' off' : answer ? ' on' : ''));
  node.setAttribute('aria-busy', String(item.url === opening));
  const go = button('go', null, () => (item.url === opening ? cancel() : open(item.url)));
  const badge = el('span', 'hi');
  badge.append(ico(ICON[icon]));
  go.append(badge, el('b', '', item.name), el('small', '', [system, state(item)].filter(Boolean).join(' · ')));
  const more = button('more', null, () => edit(item));
  more.setAttribute('aria-label', T(`${item.name}的选项`, `Options for ${item.name}`));
  more.append(ico(MORE));
  node.append(go, more);
  return node;
}

function render() {
  if (computers.length) return $('list').replaceChildren(...computers.map(row));
  const none = el('div', 'none');
  none.append(ico(ICON.devices), el('h2', '', T('还没有电脑', 'No computers yet')),
    el('p', '', T('在要控制的电脑上打开 RemoteApp，扫描窗口里的二维码。扫码后不用再输入密码。', 'Open RemoteApp on the computer you want to control and scan the code in its window. You then need no password.')));
  $('list').replaceChildren(none);
}

/* ---------- connecting ---------- */
let answerNetwork = () => {};
let asking;
/** The phone asks once. Later calls get the saved answer, and calls during the question wait for the same answer. */
const network = () => asking ??= new Promise((resolve) => {
  if (!window.RemoteAppShell) return resolve(true);
  answerNetwork = resolve;
  post('network');
}).then((answer) => {
  allowed = answer;
  asking = null;
});

let checkedAt = 0;
async function check(now = false) {
  if (document.hidden || !computers.length || (!now && Date.now() - checkedAt < 20000)) return;
  checkedAt = Date.now();
  // Whoever said no is asked again only when they open a computer.
  if (allowed) await network();
  for (const { url } of computers) {
    measure(url).then((answer) => {
      if (answers.get(url) === answer) return;
      answers.set(url, answer);
      render();
    });
  }
}

let way = {}; // the sign-in path of a scanned code, for another try
async function open(url, path = way.url === url ? way.path : undefined) {
  way = { url, path };
  opening = url;
  render();
  await network();
  if (opening !== url) return;
  post('open', { url: linkTo(url, { path, skin, computers }) });
}

function cancel() {
  if (!opening) return false;
  opening = '';
  post('cancel');
  render();
  return true;
}

function add(origin, path) {
  save(withComputer(computers, { url: origin }));
  open(origin, path);
}

/* ---------- dialogs ---------- */
const sheet = $('sheet');
const close = () => sheet.close();
// A handler that returns false stops what the key or the tap does, so these return nothing.
sheet.onclick = (event) => { if (event.target === sheet) close(); };

function show(...nodes) {
  sheet.replaceChildren(...nodes);
  if (!sheet.open) sheet.showModal();
}
function acts(...buttons) {
  const node = el('div', 'acts');
  node.append(...buttons);
  return node;
}
function field(text, value, hint) {
  const label = el('label', '', text);
  const input = el('input');
  Object.assign(input, { type: 'text', value, placeholder: hint, autocomplete: 'off', spellcheck: false });
  input.autocapitalize = 'off';
  label.append(input);
  return { label, input };
}

function typeAddress() {
  const { label, input } = field(T('地址', 'Address'), '', '192.168.1.20');
  input.inputMode = 'url';
  const error = el('p', 'err');
  const submit = () => {
    const text = plainAddress(input.value);
    const code = readCode(text, true);
    const origin = code?.origin || (/\s/.test(text) ? null : parseDeviceAddress(text)); // Chrome accepts a space in a name
    if (!origin) {
      error.textContent = T('这不是有效的地址。', 'This is not a valid address.');
      return input.focus();
    }
    close();
    add(origin, code?.path);
  };
  input.onkeydown = (event) => { if (event.key === 'Enter') submit(); };
  show(el('h2', '', T('输入地址', 'Enter an address')),
    el('p', '', T('地址显示在那台电脑的 RemoteApp 窗口里。可以填 IP、电脑名，或粘贴复制的链接。', 'The RemoteApp window on that computer shows it. Enter an IP address or a computer name, or paste the copied link.')),
    label, error, acts(button('btn quiet', T('取消', 'Cancel'), close), button('btn', T('连接', 'Connect'), submit)));
  input.focus();
}

function edit(item) {
  const { label, input } = field(T('名称', 'Name'), item.name, '');
  input.maxLength = 80;
  const done = () => {
    const name = input.value.trim();
    close();
    if (name && name !== item.name) save(computers.map((other) => (other.url === item.url ? { ...other, name, named: true } : other)));
  };
  input.onkeydown = (event) => { if (event.key === 'Enter') done(); };
  show(el('h2', '', item.name), el('p', '', new URL(item.url).host), label,
    acts(button('btn bad', T('从列表移除', 'Remove'), () => {
      close();
      answers.delete(item.url);
      if (item.url === opening) cancel();
      save(computers.filter((other) => other.url !== item.url));
      toast(T(`已移除“${item.name}”`, `“${item.name}” was removed`));
    }), button('btn', T('完成', 'Done'), done)));
  document.activeElement?.blur(); // renaming is rare, so the keyboard waits for a tap
}

function failed({ url, reason }) {
  opening = '';
  const item = computers.find((other) => other.url === url);
  answers.set(url, false);
  render();
  const tips = el('ul');
  const lines = reason === 'certificate'
    ? [T('那台电脑的安全证书无效。请检查手机的日期和时间，以及那台电脑上的 Tailscale。', 'The certificate of that computer is not valid. Check the date and time of the phone, and Tailscale on that computer.')]
    : [
      T('电脑开着，而且 RemoteApp 正在运行。', 'The computer is on and RemoteApp is running.'),
      new URL(url).protocol === 'https:' ? T('手机上的 Tailscale 已连接。', 'Tailscale is connected on this phone.')
        : T('手机和电脑在同一个局域网或 VPN 里。', 'The phone and the computer are in the same local network or VPN.'),
    ];
  if (!allowed) lines.unshift(T('手机没有允许 RemoteApp 访问本地网络，请到设置里打开。', 'The phone does not let RemoteApp use the local network. Turn it on in the settings.'));
  tips.append(...lines.map((line) => el('li', '', line)));
  show(el('h2', '', T(`连不上“${item?.name || new URL(url).host}”`, `Can’t reach “${item?.name || new URL(url).host}”`)), el('p', '', T('请检查：', 'Please check:')), tips,
    acts(allowed ? button('btn quiet', T('关闭', 'Close'), close) : button('btn quiet', T('打开设置', 'Open settings'), () => post('settings')),
      button('btn', T('重试', 'Try again'), () => {
        close();
        open(url);
      })));
}

/* ---------- camera ---------- */
let stream = null;
let looking = 0;
async function scan() {
  const run = ++looking;
  let camera;
  try {
    camera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
  } catch (error) {
    if (run !== looking) return;
    const denied = error.name === 'NotAllowedError';
    show(el('h2', '', T('打不开相机', 'Can’t open the camera')),
      el('p', '', denied ? T('请在设置里允许 RemoteApp 使用相机，或者改为输入地址。', 'Allow the camera for RemoteApp in the settings, or enter the address.') : T('相机不可用，请改为输入地址。', 'The camera is not available. Enter the address instead.')),
      acts(denied ? button('btn quiet', T('打开设置', 'Open settings'), () => { close(); post('settings'); }) : button('btn quiet', T('关闭', 'Close'), close),
        button('btn', T('输入地址', 'Enter address'), typeAddress)));
    return;
  }
  if (run !== looking) return camera.getTracks().forEach((track) => track.stop());
  stream = camera;
  const video = $('view');
  video.srcObject = stream;
  $('cameraText').textContent = T('对准电脑上 RemoteApp 窗口里的二维码', 'Point at the code in the RemoteApp window on the computer');
  $('camera').hidden = false;
  $('cameraClose').focus({ preventScroll: true });
  await video.play().catch(() => {});
  const canvas = el('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  while (run === looking) {
    if (video.videoWidth) {
      const scale = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
      const found = jsQR(data, width, height)?.data;
      const code = found && readCode(found);
      if (code) {
        stopCamera();
        return add(code.origin, code.path);
      }
      if (found) $('cameraText').textContent = T('这不是 RemoteApp 的二维码', 'This is not a RemoteApp code');
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
}
function stopCamera() {
  looking += 1;
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  $('view').srcObject = null;
  $('camera').hidden = true;
}

/* ---------- calls from the app ---------- */
window.raShell = {
  /** True when the page used the step back itself. */
  back() {
    if (!$('camera').hidden) stopCamera();
    else if (sheet.open) close();
    else return cancel();
    return true;
  },
  network: (answer) => answerNetwork(answer),
  failed,
  /** The page of a computer is on the screen. */
  opened() {
    way = {};
    opening = '';
    render();
  },
  /** A computer's page switched to another computer. */
  visited(link) {
    save(computersIn(link).reduce(withComputer, computers));
  },
  /** What the open page says about its computer. */
  info({ url, name, os, look }) {
    if (look && look !== skin) {
      skin = look;
      localStorage.setItem('remoteapp.skin', skin);
      applySkin();
    }
    if (name) save(withComputer(computers, { url, name, os }));
  },
  shown() {
    opening = '';
    applySkin();
    render();
    check();
  },
  add: () => typeAddress(),
};

$('title').textContent = T('我的电脑', 'My computers');
document.documentElement.lang = zh ? 'zh-Hans' : 'en';
$('scan').append(ico(QR), el('span', '', T('扫码添加', 'Scan code')));
$('type').append(ico(ICON.keyboard), el('span', '', T('输入地址', 'Enter address')));
$('scan').onclick = scan;
$('type').onclick = typeAddress;
$('cameraClose').append(ico(ICON.close));
$('cameraClose').setAttribute('aria-label', T('关闭相机', 'Close the camera'));
$('cameraClose').onclick = stopCamera;
const source = button('', null, () => post('browse', { url: SOURCE }));
source.setAttribute('aria-label', T('关于 RemoteApp：源代码和新版本', 'About RemoteApp: source code and new versions'));
source.append(document.querySelector('header img'));
document.querySelector('header').prepend(source);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applySkin);
document.addEventListener('visibilitychange', () => {
  // The question about the camera may hide the page before there is a picture.
  if (document.hidden && stream) stopCamera();
  else if (!document.hidden) check();
});
setInterval(check, 30000);
applySkin();
render();
check();
