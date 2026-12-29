// Usage: node mac_fit.cjs <RemoteApp.app>. Started by mac_unlock.sh, which grants the permissions.
// Puts one window on a sharp virtual display, uses it in full screen, and quits its application.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const cli = path.join(process.argv[2], 'Contents/MacOS/RemoteApp');
const OUT = path.resolve('smoke-out');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
fs.mkdirSync(OUT, { recursive: true });
const pictures = [];
let host;
let browser;
(async () => {
  const run = spawnSync(cli, ['direct', 'on', '--port', '17600'], { encoding: 'utf8', timeout: 60000 });
  const found = `${run.stdout}${run.stderr}`.match(/(https?:\/\/[^/\s]+)\/(?:t\/|\?token=)(\w+)/);
  if (!found) throw new Error('No direct URL: ' + run.stdout + run.stderr);
  const [href, origin, token] = found;
  host = spawn(cli, ['--headless'], { stdio: 'inherit' });
  const api = async (route, body) => (await fetch(origin + route, {
    method: body ? 'POST' : 'GET',
    body: body && JSON.stringify(body),
    headers: { Cookie: 'ra_direct=' + token, Origin: origin, 'Content-Type': 'application/json' },
  })).json();
  const displays = async () => (await api('/api/status')).displays.map(({ id, isVirtual, primary, width, height, pixelWidth, pixelHeight }) => ({ id, isVirtual, primary, width, height, pixelWidth, pixelHeight }));
  let before;
  for (let i = 0; i < 60 && !before; i += 1) { await sleep(1000); before = await displays().catch(() => null); }
  console.log('displays before', JSON.stringify(before));
  const { apps } = await api('/api/apps');
  const { windowId } = await api('/api/apps/launch', { id: apps.find((app) => app.name === 'Terminal').id });

  browser = await chromium.launch({ channel: 'chrome' });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, locale: 'zh-CN' })).newPage();
  page.on('pageerror', (error) => console.log('page error:', error.message));
  const shot = async (name) => { pictures.push(name); await page.screenshot({ path: path.join(OUT, name + '.png') }); };
  const state = async (name) => {
    const video = await page.evaluate(() => {
      const { videoWidth: width, videoHeight: height } = document.getElementById('screen');
      return { width, height, toast: document.getElementById('raToast').textContent, fit: document.getElementById('raFit').textContent };
    });
    const window = (await api('/api/apps')).windows.find((item) => item.id === windowId);
    console.log(name, JSON.stringify({ video, window: window && [window.width, window.height], displays: await displays() }));
    return { video, window };
  };
  await page.goto(href, { waitUntil: 'domcontentloaded' });
  const card = page.locator(`.win[data-key="${windowId}"]`);
  await card.waitFor({ timeout: 20000 });
  await sleep(3000);
  await card.dblclick();
  await page.waitForFunction(() => performance.getEntriesByName('ra-live').length, null, { timeout: 30000 });
  await sleep(1500);
  await state('own display');
  await shot('fit-before');

  await page.click('#raFit');
  await page.waitForFunction(() => !document.getElementById('raFit').disabled, null, { timeout: 30000 });
  await sleep(4000);
  await page.click('#stage', { position: { x: 400, y: 400 } });
  await page.keyboard.type('echo remoteapp sharp text', { delay: 60 });
  await sleep(2500);
  const fitted = await state('virtual display');
  await shot('fit-after');
  if (!(await displays()).some((item) => item.isVirtual && item.pixelWidth === item.width * 2)) throw new Error('No sharp virtual display');
  if (fitted.video.width < fitted.window.width * 1.8) throw new Error('The picture does not have twice the pixels of the window');

  // Headless Chrome on a Mac has no full screen, so the page is only told that it is in it.
  const full = (on) => page.evaluate((value) => {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => (value ? document.documentElement : null) });
    document.dispatchEvent(new Event('fullscreenchange'));
  }, on);
  await full(true);
  await sleep(9000);
  await shot('fit-full');
  const large = await state('full screen');
  if (large.window.height <= fitted.window.height) throw new Error('The window did not grow in full screen');
  await page.mouse.move(640, 8);
  await sleep(1000);
  await shot('fit-full-bar');
  await full(false);
  await sleep(1500);

  await page.click('#raFit');
  await page.waitForFunction(() => !document.getElementById('raFit').disabled, null, { timeout: 30000 });
  await sleep(4000);
  const back = await state('own display again');
  await shot('fit-undone');
  if ((await displays()).some((item) => item.isVirtual)) throw new Error('The virtual display is still there');
  if (!back.window) throw new Error('The window did not come back');

  await page.click('#raQuit');
  await page.click('#raDialog .btn:not(.quiet)');
  await sleep(5000);
  await shot('fit-quit');
  const left = (await api('/api/apps')).windows.filter((item) => item.appId === 'app:com.apple.Terminal');
  console.log('after closing', left.length, await page.evaluate(() => document.getElementById('raToast').textContent));
  if (left.length) throw new Error('Terminal is still open');
})().then(() => console.log('PASS'), (error) => { console.error('FAIL', error.message); process.exitCode = 1; }).finally(async () => {
  // Small copies in the log, for reviewers who cannot download the artifacts.
  if (browser) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    for (const name of pictures) {
      const image = fs.readFileSync(path.join(OUT, name + '.png')).toString('base64');
      await page.setContent(`<body style="margin:0"><img width="1280" src="data:image/png;base64,${image}">`);
      console.log(`PICTURE ${name}.png ${(await page.screenshot({ type: 'jpeg', quality: 60 })).toString('base64')}`);
    }
  }
  await browser?.close();
  host?.kill();
  process.exit();
});
