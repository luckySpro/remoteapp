// Usage: node mac_unlock.cjs <RemoteApp.app>. See mac_unlock.sh.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const cli = path.join(process.argv[2], 'Contents/MacOS/RemoteApp');
const OUT = path.resolve('smoke-out');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
fs.mkdirSync(OUT, { recursive: true });
const python = (code) => spawnSync('/usr/bin/python3', ['-c', code], { encoding: 'utf8' });
const lock = () => python('import ctypes; ctypes.CDLL("/System/Library/PrivateFrameworks/login.framework/login").SACLockScreenImmediate()');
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
  const status = () => api('/api/status');
  let now;
  for (let i = 0; i < 60 && !now?.displays; i += 1) { await sleep(1000); now = await status().catch(() => null); }
  if (!now?.remoteUnlockHelper) throw new Error('The helper does not accept the updated app');
  console.log('helper accepts the updated app');
  const { apps } = await api('/api/apps');
  const { windowId } = await api('/api/apps/launch', { id: apps.find((app) => app.name === 'TextEdit').id });

  browser = await chromium.launch({ channel: 'chrome' });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' })).newPage();
  page.on('pageerror', (error) => console.log('page error:', error.message));
  const shot = async (name) => { pictures.push(name); await page.screenshot({ path: path.join(OUT, name + '.png') }); };
  await page.goto(href, { waitUntil: 'domcontentloaded' });
  const card = page.locator(`.win[data-key="${windowId}"]`);
  await card.waitFor({ timeout: 20000 });
  await sleep(3000);
  await card.dblclick();
  await page.waitForFunction(() => performance.getEntriesByName('ra-live').length, null, { timeout: 30000 });
  await sleep(1500);
  const locked = lock();
  if (locked.status) throw new Error('Could not lock: ' + locked.stderr);
  await page.waitForSelector('#raLock:not([hidden])', { timeout: 15000 });
  await shot('lock-prompt');
  await page.click('#raLock .btn');
  await page.waitForFunction(() => !document.body.classList.contains('ra-wait'), null, { timeout: 30000 });
  await sleep(4000);
  // The part of the lock screen that holds the password field.
  const field = () => page.evaluate(() => {
    const screen = document.getElementById('screen');
    const canvas = Object.assign(document.createElement('canvas'), { width: 400, height: 300 });
    const context = canvas.getContext('2d');
    const { videoWidth: width, videoHeight: height } = screen;
    context.drawImage(screen, width * 0.35, height * 0.6, width * 0.3, height * 0.38, 0, 0, 400, 300);
    return [...context.getImageData(0, 0, 400, 300).data].filter((_, index) => index % 4 === 1);
  });
  await page.keyboard.press('Shift');
  await sleep(3000);
  await shot('lock-screen');
  const empty = await field();
  await page.keyboard.type('remoteapp', { delay: 120 });
  await sleep(1500);
  await shot('lock-typed');
  const typed = await field();
  const changed = typed.filter((value, index) => Math.abs(value - empty[index]) > 24).length;
  console.log('changed pixels in the password field', changed);
  if (!(await status()).screenLocked) throw new Error('The Mac is not locked');
  if (changed < 100) throw new Error('The typed characters did not reach the lock screen');
})().then(() => console.log('PASS'), (error) => { console.error('FAIL', error.message); process.exitCode = 1; }).finally(async () => {
  // Small copies in the log, for reviewers who cannot download the artifacts.
  if (browser) {
    const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
    for (const name of pictures) {
      const image = fs.readFileSync(path.join(OUT, name + '.png')).toString('base64');
      await page.setContent(`<body style="margin:0"><img width="960" src="data:image/png;base64,${image}">`);
      console.log(`PICTURE ${name}.png ${(await page.screenshot({ type: 'jpeg', quality: 55 })).toString('base64')}`);
    }
  }
  await browser?.close();
  host?.kill();
  process.exit();
});
