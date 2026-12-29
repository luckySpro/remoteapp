// Runs the built host on a real desktop session and opens one application window in a browser.
// Usage: node single_window.cjs macos <RemoteApp.app> | windows <build-output-dir>
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const [platform, target] = process.argv.slice(2);
const mac = platform === 'macos';
const OUT = path.resolve('smoke-out');
const PORT = 17600;
const APP = mac ? /^TextEdit$/ : /^(Notepad|Paint|WordPad)$/i;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const evidence = { platform };
const note = (key, value) => { evidence[key] = value; console.log(key, JSON.stringify(value)); };
const fail = (message) => { throw new Error(message); };
fs.mkdirSync(OUT, { recursive: true });

function direct() {
  const cli = mac ? path.join(target, 'Contents/MacOS/RemoteApp') : path.join(target, 'remoteapp.com');
  const run = spawnSync(cli, ['direct', 'on', '--port', String(PORT)], { encoding: 'utf8', timeout: 60000 });
  const text = `${run.stdout || ''}${run.stderr || ''}`;
  const found = text.match(/(https?:\/\/[^/\s]+)\/(?:t\/|\?token=)(\w+)/) || fail('No direct URL: ' + text);
  return { origin: found[1], href: found[0], token: found[2] };
}

let host;
let browser;
(async () => {
  const url = direct();
  const { token } = url;
  const log = fs.openSync(path.join(OUT, 'host.log'), 'w');
  host = mac
    ? spawn(path.join(target, 'Contents/MacOS/RemoteApp'), ['--headless'], { stdio: ['ignore', log, log] })
    : spawn(path.join(target, 'RemoteApp.exe'), ['--tray'], { stdio: ['ignore', log, log] });
  const api = (route, options = {}) => fetch(url.origin + route, {
    ...options, headers: { Cookie: 'ra_direct=' + token, Origin: url.origin, 'Content-Type': 'application/json' },
  });
  let list;
  for (let i = 0; i < 60 && !list; i += 1) {
    await sleep(1000);
    const answer = await api('/api/apps').catch(() => null);
    if (answer?.ok) list = await answer.json();
    else if (answer) console.log('/api/apps', answer.status, (await answer.text()).slice(0, 200));
  }
  if (!list) fail('The host did not answer /api/apps');
  note('apps', list.apps.map((app) => app.name).slice(0, 60));
  note('windowsBefore', list.windows);
  const app = list.apps.find((item) => APP.test(item.name)) || fail('Test application not listed');

  const launched = await api('/api/apps/launch', { method: 'POST', body: JSON.stringify({ id: app.id }) });
  const { windowId } = await launched.json();
  note('launch', { status: launched.status, app: app.name, windowId });
  if (!windowId) fail('Launch gave no window');
  const icon = await api('/api/apps/icon?id=' + encodeURIComponent(app.id));
  note('icon', { status: icon.status, type: icon.headers.get('content-type'), bytes: (await icon.arrayBuffer()).byteLength });
  const thumb = await api('/api/apps/thumb?id=' + encodeURIComponent(windowId));
  const picture = Buffer.from(await thumb.arrayBuffer());
  note('thumb', { status: thumb.status, bytes: picture.length });
  if (thumb.ok) fs.writeFileSync(path.join(OUT, 'thumb.jpg'), picture);
  const unknown = await api('/api/apps/launch', { method: 'POST', body: '{"id":"app:no-such-app"}' });
  note('unknownAppStatus', unknown.status);

  browser = await chromium.launch({ channel: 'chrome' });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' });
  const page = await context.newPage();
  page.on('pageerror', (error) => console.log('page error:', error.message));
  const waiting = new Map();
  page.on('request', (request) => waiting.set(request, Date.now()));
  for (const event of ['requestfinished', 'requestfailed']) page.on(event, (request) => waiting.delete(request));
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  const card = page.locator(`.win[data-key="${windowId}"]`);
  await card.waitFor({ timeout: 20000 }).catch(async (error) => {
    note('unanswered', [...waiting].map(([request, at]) => [request.url().replace(token, '…'), Date.now() - at]));
    await page.screenshot({ path: path.join(OUT, 'failure.png') });
    throw error;
  });
  await sleep(4000);
  note('unanswered', [...waiting].map(([request, at]) => [request.url().replace(token, '…'), Date.now() - at]));
  await page.screenshot({ path: path.join(OUT, 'home.png') });
  await card.dblclick();
  await page.waitForFunction(() => performance.getEntriesByName('ra-live').length, null, { timeout: 30000 });
  note('openMs', await page.evaluate(() => {
    const at = (name) => performance.getEntriesByName(name).at(-1).startTime;
    return Math.round(at('ra-live') - at('ra-open'));
  }));
  await sleep(2000);
  const now = (await (await api('/api/apps')).json()).windows.find((item) => item.id === windowId);
  const video = await page.evaluate(() => {
    const screen = document.getElementById('screen');
    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 64;
    const context = canvas.getContext('2d');
    context.drawImage(screen, 0, 0, 64, 64);
    const { data } = context.getImageData(0, 0, 64, 64);
    let low = 255; let high = 0;
    for (let i = 0; i < data.length; i += 4) { low = Math.min(low, data[i + 1]); high = Math.max(high, data[i + 1]); }
    return { width: screen.videoWidth, height: screen.videoHeight, low, high };
  });
  note('video', video);
  note('window', now);
  const box = await page.locator('#screen').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); // the stage above the video takes the input
  await page.keyboard.type('remoteapp smoke', { delay: 60 });
  await sleep(2000);
  await page.screenshot({ path: path.join(OUT, 'window.png') });
  const typed = await page.evaluate(() => {
    const { videoWidth: width, videoHeight: height } = document.getElementById('screen');
    return { width, height };
  });
  const after = (await (await api('/api/apps')).json()).windows.find((item) => item.id === windowId);
  note('afterTyping', { ...typed, title: after?.title });
  // Notepad marks an edited document in its title, so this shows that the keys arrived.
  if (process.platform === 'win32' && after?.title === now.title) fail('The typed text did not reach the window');
  // Open it again with everything already loaded, to tell a slow first time from a slow path.
  await page.click('#raBack');
  await sleep(6000);
  await page.evaluate(() => { performance.clearMarks(); performance.clearResourceTimings(); });
  await card.dblclick();
  await page.waitForFunction(() => performance.getEntriesByName('ra-live').length, null, { timeout: 30000 });
  note('openAgain', await page.evaluate(() => {
    const start = performance.getEntriesByName('ra-open').at(-1).startTime;
    const requests = performance.getEntriesByType('resource').filter((entry) => entry.name.includes('/api/sessions/'));
    return {
      ms: Math.round(performance.getEntriesByName('ra-live').at(-1).startTime - start),
      requests: requests.map((entry) => [entry.name.split('/').at(-1), Math.round(entry.startTime - start), Math.round(entry.duration)]),
    };
  }));
  // The window on the computer itself, photographed through a remote session of the whole desktop.
  const cli = mac ? path.join(target, 'Contents/MacOS/RemoteApp') : path.join(target, 'RemoteApp.exe');
  spawnSync(cli, [], { timeout: 20000 });
  await sleep(6000);
  const status = await (await api('/api/status')).json();
  const desktop = status.displays.find((item) => item.primary) || status.displays[0];
  await page.goto(url.origin + '/display/' + encodeURIComponent(desktop.id));
  await page.waitForFunction(() => document.getElementById('screen')?.videoWidth > 0, null, { timeout: 30000 });
  await page.waitForFunction(() => !document.body.classList.contains('ra-wait'), null, { timeout: 20000 });
  await sleep(4000);
  await page.screenshot({ path: path.join(OUT, 'host.png') });
  if (video.high - video.low < 20) fail('The picture is blank');
  const shape = video.width / video.height / (now.width / now.height);
  if (shape < 0.9 || shape > 1.1) fail('The picture does not have the shape of the window');
})().then(() => console.log('PASS'), (error) => { console.error('FAIL', error.message); process.exitCode = 1; }).finally(async () => {
  fs.writeFileSync(path.join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2));
  // Small copies in the log, for reviewers who cannot download the artifacts.
  if (browser) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    for (const name of ['home.png', 'window.png', 'host.png', 'failure.png']) {
      const file = path.join(OUT, name);
      if (!fs.existsSync(file)) continue;
      await page.setContent(`<body style="margin:0"><img width="1280" src="data:image/png;base64,${fs.readFileSync(file).toString('base64')}">`);
      const copy = await page.screenshot({ type: 'jpeg', quality: 60 });
      console.log(`PICTURE ${name} ${copy.toString('base64')}`);
    }
  }
  await browser?.close();
  host?.kill();
  process.exit();
});
