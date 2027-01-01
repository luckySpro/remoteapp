// Uses the app on a connected phone or emulator: adds a computer, opens a window, full screen, back, restart, download.
// node android/test/phone.mjs <link of the code> [folder for pictures]. Needs adb and Node.js 22.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [link, out = '.'] = process.argv.slice(2);
const APP = 'com.mjgroup.remoteapp.debug';
const KEYBOARD = `${APP}.test/com.mjgroup.remoteapp.Keyboard`;
const PORT = 9333;
const { origin } = new URL(link);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const adb = (...args) => execFileSync('adb', args, { maxBuffer: 1 << 26, timeout: 30000 });
const text = (...args) => adb(...args).toString().trim();
const step = (name) => console.log(new Date().toISOString().slice(11, 19), name);
let count = 0;
const sdk = Number(text('shell', 'getprop', 'ro.build.version.sdk'));
/** The emulator of Android 17 crashes when it takes a picture without a graphics card. */
const picture = (name) => sdk < 37 && writeFileSync(join(out, `${++count}-${name}.png`), adb('exec-out', 'screencap', '-p'));
const back = () => adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');

async function until(what, check, seconds = 30) {
  step(what);
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    await sleep(500);
  }
  picture('failure');
  console.log('The start page says:', await home('document.body.innerText').catch((error) => error.message));
  throw new Error(`Waited ${seconds} s for: ${what}. Last answer: ${JSON.stringify(last)}`);
}

/** Runs code in one of the two pages. `start` is how the address of the page begins. */
async function run(start, code) {
  const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = pages.find((item) => item.url.startsWith(start));
  if (!page) throw new Error('Open pages: ' + pages.map((item) => item.url));
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No answer from the page')), 10000);
      socket.onerror = () => reject(new Error('The page closed'));
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: code, awaitPromise: true, returnByValue: true, userGesture: true } }));
      socket.onmessage = ({ data }) => {
        const { id, result, error } = JSON.parse(data);
        if (id !== 1) return;
        clearTimeout(timer);
        if (error) resolve(undefined); // the page went away, which some clicks are for
        else if (result.exceptionDetails) reject(new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text));
        else resolve(result.result.value);
      };
    });
  } finally {
    socket.close();
  }
}
/** Presses the button of a question that the system asks, a file in its list, or a field of the page. */
async function answer(button, by = 'resource-id') {
  const found = await until('the question of the system', () => {
    adb('shell', 'uiautomator', 'dump', '/sdcard/window.xml');
    const node = text('shell', 'cat', '/sdcard/window.xml').match(new RegExp(`${by}="[^"]*${button}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`));
    return node?.slice(1).map(Number);
  });
  picture('question');
  adb('shell', 'input', 'tap', String((found[0] + found[2]) / 2), String((found[1] + found[3]) / 2));
}
/** Types and deletes with a real input method, which takes other ways than the keys of a computer. See Keyboard.java. */
const keyboard = (...order) => adb('shell', 'am', 'broadcast', '-a', 'remoteapp.keyboard', ...order);
async function deletes(page, field) {
  const value = () => page(`document.querySelector('${field}').value`);
  await page(`document.querySelector('${field}').focus()`);
  await until('the keyboard to type', async () => {
    keyboard('--es', 'text', '10.0.0.2：:');
    await sleep(500);
    return (await value()).endsWith('10.0.0.2：:');
  });
  await sleep(1000);
  const typed = (await value()).length;
  keyboard('--ez', 'key', 'true');
  await sleep(1000);
  const left = (await value()).length;
  keyboard('--ez', 'key', 'false');
  await sleep(1000);
  return { byKey: typed - left, byText: left - (await value()).length };
}
const HOME = 'http://app.localhost';
const home = (code) => run(HOME, code);
const remote = (code) => run(origin, code);

async function start() {
  adb('shell', 'am', 'start', '-W', '-n', `${APP}/com.mjgroup.remoteapp.MainActivity`);
  const pid = await until('the app to start', () => text('shell', 'pidof', APP));
  adb('forward', `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`);
  await until('the start page', () => home('Boolean(window.raShell)'));
}
const shown = (id) => `getComputedStyle(document.getElementById('${id}')).display !== 'none' && !document.hidden`;
const landscape = () => /mCurrentRotation=ROTATION_(90|270)|mRotation=(1|3|ROTATION_90|ROTATION_270)\b/.test(text('shell', 'dumpsys', 'window', 'displays'));

async function watch() {
  await until('the video', async () => {
    const now = await remote(`(() => { const v = document.getElementById('screen'); const q = v.getVideoPlaybackQuality();
      return { width: v.videoWidth, ready: v.readyState, frames: q.totalVideoFrames, dropped: q.droppedVideoFrames, waiting: !document.getElementById('raPoster').hidden, note: document.getElementById('connectionTitle').textContent, stat: document.getElementById('raStat').textContent }; })()`);
    if (now.width && !now.waiting) return true;
    throw new Error(JSON.stringify(now));
  }, 60);
  const before = await remote("document.getElementById('screen').currentTime");
  await sleep(2000);
  assert.ok(await remote("document.getElementById('screen').currentTime") > before, 'the video must move');
  picture('window');
  assert.match(text('shell', 'dumpsys', 'window'), /KEEP_SCREEN_ON/, 'the screen must stay on');

  for (let round = 0; round < 3; round++) {
    // In the last round the size of the picture becomes known only in full screen.
    const late = round === 2;
    if (late) await remote("window.wideNow = window.raShell.wide; window.raShell.wide = () => false; 0");
    await remote("document.getElementById('raFull').click()");
    await until('full screen', () => remote('Boolean(document.fullscreenElement)'));
    if (late) {
      await sleep(3000);
      assert.ok(!landscape(), 'without a size the phone stays upright');
      await remote("window.raShell.wide = window.wideNow; document.getElementById('screen').dispatchEvent(new Event('resize'))");
    }
    await until('the phone to turn', landscape);
    await sleep(2000);
    if (!round) picture('full-screen');
    await until('the bar to hide', () => remote("document.getElementById('revealBar').classList.contains('visible')"));
    if (round) back();
    else adb('shell', 'input', 'swipe', '5', '500', '900', '500', '150'); // the way people do it
    await until('back to bring the bar', () => remote("Boolean(document.fullscreenElement) && !document.getElementById('revealBar').classList.contains('visible')"));
    if (!round) picture('bar');
    back();
    await until('back to leave full screen', () => remote('!document.fullscreenElement'));
    await until('the phone to turn back', () => !landscape());
    await sleep(1000);
  }
}

const asksForNetwork = sdk >= 37;
adb('shell', 'pm', 'revoke', APP, 'android.permission.CAMERA');
if (asksForNetwork) adb('shell', 'pm', 'revoke', APP, 'android.permission.ACCESS_LOCAL_NETWORK');
await start();
console.log('WebView:', await home('navigator.userAgent'));
await until('the camera to be allowed on this page', () => home('isSecureContext && Boolean(navigator.mediaDevices)'));
picture('empty');

if (sdk < 37) { // the Android 17 image for tests has no camera
  await home("document.getElementById('scan').click()");
  await answer('permission_allow_foreground_only_button');
  await until('the camera picture', () => home("document.getElementById('view').videoWidth > 0"), 20);
  picture('scan');
  back();
  await until('back to close the camera', () => home("document.getElementById('camera').hidden"));
}

const usual = text('shell', 'settings', 'get', 'secure', 'default_input_method');
adb('shell', 'ime', 'enable', KEYBOARD);
adb('shell', 'ime', 'set', KEYBOARD);
await home("document.getElementById('type').click()");
await answer('android.widget.EditText', 'class'); // only a real tap gives the page the keyboard
const address = await deletes(home, '#sheet input');
// The fault this looks for: a handler that returns false for every key but Enter. Shows that the test can see it.
await home("document.querySelector('#sheet input').onkeydown = (event) => event.key === 'Enter' && 0");
console.log('Deleted in the address:', address, 'with the old handler:', await deletes(home, '#sheet input'));
assert.deepEqual(address, { byKey: 1, byText: 1 });
await home("document.querySelector('#sheet .btn.quiet').click()");

await home(`document.getElementById('type').click(); document.querySelector('#sheet input').value = ${JSON.stringify(link)}; document.querySelector('#sheet .btn:not(.quiet)').click()`);
if (asksForNetwork) await answer('permission_allow_button');
await until('the windows of the computer', () => remote("document.querySelectorAll('.win').length > 1 && " + shown('raHome')));
await until('the button of the app', () => remote("Boolean(document.getElementById('raShellHome'))"));
await remote(`document.body.insertAdjacentHTML('beforeend', '<div class="kbDraft" style="position:fixed;top:0;z-index:99"><input></div>');
  document.querySelector('.kbDraft input').onkeydown = (event) => event.key === 'Enter' && 0;`);
assert.deepEqual(await deletes(remote, '.kbDraft input'), { byKey: 1, byText: 1 }, 'the name of a hotkey on a computer up to version 0.3.14');
await remote("document.querySelector('.kbDraft').remove()");
if (usual.includes('/')) adb('shell', 'ime', 'set', usual);
await sleep(5000); // the emulator draws slowly
picture('computer');

await remote(`window.RTCPeerConnection = class extends RTCPeerConnection {
  constructor(...args) {
    super(...args);
    this.addEventListener('connectionstatechange', () => { window.connected ||= this.connectionState === 'connected'; });
  }
}; 0`);
await remote("[...document.querySelectorAll('.win')].find((node) => node.textContent.includes('Clock')).click()");
await until('the way for the video', () => remote('Boolean(window.connected)'));
// The Android 17 image for tests cannot decode H.264, the only video this computer sends.
if (sdk < 37) await watch();
back();
await until('back to lead to the windows', () => remote("document.body.classList.contains('ra-home')"));

await remote("Object.assign(document.createElement('a'), { href: '/icon.svg', download: 'remoteapp-test.svg' }).click()");
await until('the file in Downloads', () => /\.svg/.test(text('shell', 'ls', '/sdcard/Download')));
if (sdk < 37) { // the Android 17 image for tests has no app for choosing files
  await remote("(() => { const input = Object.assign(document.createElement('input'), { type: 'file' }); input.onchange = async () => { window.chosen = await input.files[0].text(); }; input.click(); })()");
  await answer('window.xml', 'text'); // the file that answer() itself writes
  await until('the chosen file', () => remote("window.chosen?.includes('<hierarchy')"));
}
await remote("navigator.clipboard.writeText('from the computer')");
await until('the clipboard', async () => (await remote('navigator.clipboard.readText()')) === 'from the computer');

back();
await until('back to lead to the list', () => home("!document.hidden && document.querySelectorAll('.pc').length === 1"));
const saved = JSON.parse(await home("localStorage.getItem('remoteapp.computers')"));
assert.deepEqual([saved[0].url, saved[0].os], [origin, 'Linux']);
await until('the computer to answer', () => home("Boolean(document.querySelector('.pc.on'))"));
picture('list');

await sleep(1000); // the sign-in is written when the app is left
adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
await sleep(1500);
adb('shell', 'am', 'force-stop', APP);
await start();
await home("document.querySelector('.pc .go').click()");
await until('to get in again without a password', () => remote("document.querySelectorAll('.win').length > 1 && !document.querySelector('.pw')"));
await remote("document.getElementById('raShellHome').click()");
await until('the list', () => home('!document.hidden'));

await home("document.getElementById('type').click(); document.querySelector('#sheet input').value = '10.255.255.1'; document.querySelector('#sheet .btn:not(.quiet)').click()");
await until('a word about a computer that is off', () => home("document.getElementById('sheet').open && document.querySelectorAll('#sheet li').length > 1"), 40);
picture('unreachable');
console.log('ok');
process.exit(0);
