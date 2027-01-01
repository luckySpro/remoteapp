// Opens the start page and a computer's page the way the phone app does, with a stand-in for the app.
// node mobile/test/home.cjs [folder for pictures]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium, devices } = require('playwright');

const root = path.join(__dirname, '..', '..');
const out = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const STATUS = { name: 'Studio', platform: 'macos', screenRecording: true, accessibility: true, sameDevice: false, displays: [{ id: '1', name: 'Display', primary: true, width: 1920, height: 1080 }], language: 'zh-Hans', update: null };
const APPS = { supported: true, thumbnails: false, windows: [{ id: 'w1', appId: 'app:x', app: 'Notes', title: 'Plan' }], apps: [] };

const serve = (folders, api = {}) => new Promise((resolve) => {
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://x');
    if (api[pathname]) return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(api[pathname]));
    const name = pathname === '/' ? 'index.html' : pathname.slice(1);
    const file = folders.map((folder) => path.join(root, folder, name)).find((item) => fs.existsSync(item));
    if (!file) return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(fs.readFileSync(file));
  });
  server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => server.close() }));
});

const shell = (paste) => {
  window.sent = [];
  window.RemoteAppShell = {
    post(json) {
      const message = JSON.parse(json);
      window.sent.push(message);
      if (message.type === 'network') setTimeout(() => window.raShell.network(true), window.slow);
    },
    ...(paste && { paste: () => 'from the phone' }),
  };
};
const sent = (page, type) => page.evaluate((type) => window.sent.filter((message) => message.type === type), type);

(async () => {
  const app = await serve(['mobile', 'web']);
  const pc = await serve(['web'], { '/api/status': { ...STATUS }, '/api/apps': APPS });
  const link = `http://127.0.0.1:${pc.port}/t/ab12cd`;

  // The camera shows the code that the window on the computer draws.
  const drawing = await chromium.launch();
  const paper = await drawing.newPage({ viewport: { width: 1280, height: 720 } });
  await paper.goto(`http://127.0.0.1:${app.port}/`);
  await paper.evaluate(async (text) => {
    const { qrSvg } = await import('/qr.js');
    document.body.innerHTML = '<div style="background:#fff;padding:60px;width:440px;margin:80px auto;transform:rotate(7deg)">' + qrSvg(text) + '</div>';
    document.body.style.cssText = 'display:block;background:#777';
    document.querySelector('svg').style.cssText = 'display:block;width:100%';
  }, link);
  const video = path.join(out, 'camera.mjpeg');
  fs.writeFileSync(video, await paper.screenshot({ type: 'jpeg' }));
  await drawing.close();

  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-video-capture=' + video] });
  const context = await browser.newContext({ ...devices['Pixel 7'], locale: 'zh-CN' });
  await context.addInitScript(shell, true);
  context.setDefaultTimeout(10000);
  const errors = [];
  const watch = (page) => page.on('pageerror', (error) => errors.push(error.message));

  const home = await context.newPage();
  watch(home);
  await home.goto(`http://127.0.0.1:${app.port}/`);
  await home.screenshot({ path: path.join(out, '1-empty.png') });
  await home.click('#scan');
  await home.waitForFunction(() => window.sent.some((message) => message.type === 'open'), null, { timeout: 15000 });
  const [{ url }] = await sent(home, 'open');
  assert.ok(url.startsWith(link + '#skin='), url);
  assert.equal(await home.isHidden('#camera'), true);
  assert.equal(await home.evaluate(() => localStorage.getItem('remoteapp.computers').includes('ab12cd')), false, 'the password must not be saved');
  await home.evaluate(() => window.raShell.opened());

  const remote = await context.newPage();
  watch(remote);
  await remote.goto(url.replace('/t/ab12cd', '/'));
  await remote.click('#raSet');
  const sheet = await remote.locator('#raDialog').boundingBox();
  const { width } = remote.viewportSize();
  assert.ok(Math.abs(sheet.x * 2 + sheet.width - width) < 2 && sheet.x > 0, 'the settings must be in the middle: ' + JSON.stringify(sheet));
  await remote.screenshot({ path: path.join(out, '5-settings.png') });
  await remote.keyboard.press('Escape');
  await remote.addScriptTag({ path: path.join(root, 'mobile/remote.js') });
  await remote.waitForFunction(() => window.sent.some((message) => message.type === 'page' && message.name === 'Studio')).catch(async (error) => {
    console.log(await remote.evaluate(() => [window.sent, document.getElementById('raMeta').outerHTML]), errors);
    await remote.screenshot({ path: path.join(out, 'failure.png') });
    throw error;
  });
  const told = (await sent(remote, 'page')).at(-1);
  assert.deepEqual([told.os, told.open], ['macOS', false]);
  assert.match(told.color, /^rgb/);
  assert.equal(await remote.evaluate(() => navigator.clipboard.readText()), 'from the phone');
  assert.equal(await remote.evaluate(() => window.raShell.back()), false);
  await remote.screenshot({ path: path.join(out, '4-computer.png') });
  await remote.click('#raAdd');
  await remote.click('#raShellHome');
  assert.deepEqual([(await sent(remote, 'add')).length, (await sent(remote, 'home')).length], [1, 1]);
  await remote.click('.win');
  await remote.waitForFunction(() => window.sent.at(-1).open === true);
  assert.equal(await remote.evaluate(() => window.raShell.back()), true);
  await remote.waitForFunction(() => window.sent.at(-1).open === false);

  await home.bringToFront();
  await home.evaluate((info) => {
    window.raShell.info(info);
    window.raShell.visited('http://10.0.0.9:7544/#skin=glass&devices=' + encodeURIComponent(JSON.stringify([{ name: 'Office', os: 'Windows', url: 'http://10.0.0.9:7544' }])));
    window.raShell.shown();
  }, told);
  await home.waitForSelector('.pc.on');
  assert.deepEqual(await home.locator('.pc b').allTextContents(), ['Studio', 'Office']);
  await home.screenshot({ path: path.join(out, '2-list.png') });

  await home.evaluate(() => window.raShell.failed({ url: 'http://10.0.0.9:7544', reason: 'timeout' }));
  await home.screenshot({ path: path.join(out, '3-failed.png') });
  assert.equal(await home.evaluate(() => window.raShell.back()), true);

  await home.click('#type');
  await home.fill('#sheet input', '不 对');
  await home.click('#sheet .btn:not(.quiet)');
  assert.notEqual(await home.textContent('.err'), '');
  await home.fill('#sheet input', '192.168.1.20：:');
  await home.press('#sheet input', 'Backspace');
  await home.click('#sheet .btn:not(.quiet)');
  assert.equal(await home.locator('.pc').count(), 3);
  assert.equal(await home.evaluate(() => window.raShell.back()), true, 'back stops connecting');
  assert.equal(await home.evaluate(() => window.raShell.back()), false);

  await home.locator('.more').nth(1).click();
  await home.fill('#sheet input', '公司电脑');
  await home.press('#sheet input', 'Backspace'); // Chinese keyboards delete with a key, unlike the text they add
  await home.press('#sheet input', 'Backspace');
  assert.equal(await home.inputValue('#sheet input'), '公司');
  await home.click('#sheet .btn:not(.bad)');
  await home.reload();
  assert.deepEqual(await home.locator('.pc b').allTextContents(), ['Studio', '公司', '192.168.1.20']);
  await home.locator('.more').nth(2).click();
  await home.click('#sheet .bad');
  assert.equal(await home.locator('.pc').count(), 2);

  // The page looks for its computers again while the phone still asks about the local network.
  await home.evaluate(() => localStorage.clear());
  await home.reload();
  await home.evaluate(() => { window.slow = 300; });
  await home.click('#type');
  await home.fill('#sheet input', '192.168.1.20');
  await home.click('#sheet .btn:not(.quiet)');
  await home.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await home.waitForFunction(() => window.sent.some((message) => message.type === 'open'));
  assert.equal((await sent(home, 'network')).length, 1, 'the phone must ask only once at a time');

  // Somebody who said no is asked again only when they open a computer.
  await home.evaluate(() => { window.raShell.network = ((answer) => () => answer(false))(window.raShell.network); });
  await home.evaluate(() => window.raShell.failed({ url: 'http://192.168.1.20:7544', reason: 'timeout' }));
  await home.evaluate(() => window.raShell.back());
  await home.evaluate(() => document.querySelector('.pc .go').click());
  await home.waitForFunction(() => window.sent.filter((message) => message.type === 'open').length === 2);
  await home.evaluate(() => { const { now } = Date; Date.now = () => now() + 60000; window.raShell.shown(); });
  assert.equal((await sent(home, 'network')).length, 2);

  assert.deepEqual(errors, []);
  await browser.close();
  app.close();
  pc.close();
  console.log('ok, pictures are in', out);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
