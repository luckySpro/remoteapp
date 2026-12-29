// Usage: node mac_unlock.cjs <RemoteApp.app>, with the password of this user in UNLOCK_PASSWORD. See mac_unlock.sh.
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
  const status = async () => (await fetch(origin + '/api/status', { headers: { Cookie: 'ra_direct=' + token } })).json();
  let now;
  for (let i = 0; i < 60 && !now?.displays; i += 1) { await sleep(1000); now = await status().catch(() => null); }
  if (!now?.remoteUnlockHelper) throw new Error('The helper does not accept the updated app');
  console.log('helper accepts the updated app');

  browser = await chromium.launch({ channel: 'chrome' });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' })).newPage();
  page.on('pageerror', (error) => console.log('page error:', error.message));
  const shot = async (name) => { pictures.push(name); await page.screenshot({ path: path.join(OUT, name + '.png') }); };
  await page.goto(href, { waitUntil: 'domcontentloaded' });
  const card = page.locator('.win:not(.desk)').first();
  await card.waitFor({ timeout: 20000 });
  await sleep(3000);
  await card.dblclick();
  await page.waitForFunction(() => performance.getEntriesByName('ra-live').length, null, { timeout: 30000 });
  await sleep(1500);
  const tab = () => page.evaluate(() => document.querySelector('.tab[aria-selected="true"]')?.textContent);
  const before = await tab();

  const locked = lock();
  if (locked.status) throw new Error('Could not lock: ' + locked.stderr);
  await page.waitForSelector('#raLock:not([hidden])', { timeout: 15000 });
  await shot('lock-prompt');
  await page.click('#raLock .btn');
  await sleep(6000);
  await shot('lock-screen');
  await page.keyboard.type(process.env.UNLOCK_PASSWORD, { delay: 80 });
  await sleep(1000);
  await shot('lock-typed');
  await page.keyboard.press('Enter');
  for (let i = 0; i < 20 && (await status()).screenLocked; i += 1) await sleep(1000);
  await sleep(4000);
  await shot('unlocked');
  if ((await status()).screenLocked) throw new Error('The Mac is still locked');
  const after = await tab();
  console.log('tab', before, '->', after);
  if (after !== before) throw new Error('It did not return to the window');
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
