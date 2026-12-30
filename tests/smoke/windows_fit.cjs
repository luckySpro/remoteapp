// Fits the desktop of a real Windows session to a browser window: the virtual display has to become the primary one,
// with the open windows on it, and the real display has to get everything back afterwards.
// Usage, on a computer made for tests: node windows_fit.cjs <build-output-dir>. It installs the virtual display driver.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const target = process.argv[2];
const OUT = path.resolve('smoke-out');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const fail = (message) => { throw new Error(message); };
fs.mkdirSync(OUT, { recursive: true });

/** The screens as Windows reports them, and the screen each test program is on. */
function desktop() {
  const run = spawnSync('powershell', ['-NoProfile', '-Command', `
    Add-Type -AssemblyName System.Windows.Forms
    $screens = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object { @{ name = $_.DeviceName; primary = $_.Primary; bounds = "$($_.Bounds)" } })
    $windows = @{}
    foreach ($process in Get-Process notepad, mspaint -ErrorAction SilentlyContinue) {
      if ($process.MainWindowHandle -ne 0) { $windows[$process.ProcessName] = [System.Windows.Forms.Screen]::FromHandle($process.MainWindowHandle).DeviceName }
    }
    @{ screens = $screens; windows = $windows } | ConvertTo-Json -Depth 4 -Compress`], { encoding: 'utf8', timeout: 60000 });
  const state = JSON.parse(run.stdout);
  return { ...state, primary: state.screens.find((item) => item.primary)?.name };
}

/** A photo of the whole desktop, which also shows a system prompt that waits for an answer. */
function photo(name) {
  spawnSync('powershell', ['-NoProfile', '-Command', `
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $area = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bitmap = New-Object System.Drawing.Bitmap $area.Width, $area.Height
    [System.Drawing.Graphics]::FromImage($bitmap).CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
    $bitmap.Save('${path.join(OUT, name)}')`], { timeout: 30000 });
}

let host;
let browser;
let page;
(async () => {
  const run = spawnSync(path.join(target, 'remoteapp.com'), ['direct', 'on', '--port', '17600'], { encoding: 'utf8', timeout: 60000 });
  const text = `${run.stdout}${run.stderr}`;
  const [href, origin, token] = text.match(/(https?:\/\/[^/\s]+)\/(?:t\/|\?token=)(\w+)/) || fail('No direct URL: ' + text);
  const log = fs.openSync(path.join(OUT, 'fit-host.log'), 'w');
  host = spawn(path.join(target, 'RemoteApp.exe'), ['--tray'], { stdio: ['ignore', log, log] });
  const displays = async () => (await (await fetch(origin + '/api/status', { headers: { Cookie: 'ra_direct=' + token, Origin: origin } })).json())
    .displays.map(({ id, isVirtual, primary, pixelWidth, pixelHeight }) => ({ id, isVirtual, primary, pixelWidth, pixelHeight }));
  let before;
  for (let i = 0; i < 60 && !before; i += 1) { await sleep(1000); before = await displays().catch(() => null); }
  console.log('before', JSON.stringify(before), JSON.stringify(desktop()));
  const real = before.find((item) => item.primary);
  const realName = desktop().primary;
  // Installing the driver takes long, so it happens before the clock of the page runs.
  const started = Date.now();
  const send = (method, route, body) => fetch(origin + route, { method, body: body && JSON.stringify(body),
    headers: { Cookie: 'ra_direct=' + token, Origin: origin, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(90000) });
  const added = await send('POST', '/api/displays', { width: 1280, height: 720 });
  console.log('driver', added.status, (await added.text()).slice(0, 400), Date.now() - started, 'ms');
  if (!added.ok) fail('The virtual display could not be added');
  console.log('removed', (await send('DELETE', '/api/displays/virtual')).status, JSON.stringify(await displays()));
  spawn('notepad.exe', [], { detached: true, stdio: 'ignore' }).unref();
  await sleep(3000);

  browser = await chromium.launch({ channel: 'chrome' });
  const open = async () => {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 855 }, locale: 'zh-CN' })).newPage();
    page.on('pageerror', (error) => console.log('page error:', error.message));
    page.on('requestfinished', async (request) => {
      if (!/\/api\/(displays|sessions\/[^/]+\/display|offer)/.test(request.url()) || request.method() === 'GET') return;
      const answer = await request.response().catch(() => null);
      console.log('request', request.method(), new URL(request.url()).pathname, request.postData()?.slice(0, 120), answer?.status(), Math.round(request.timing().responseEnd), 'ms');
    });
    await page.goto(href, { waitUntil: 'domcontentloaded' });
    await page.goto(origin + '/display/' + encodeURIComponent(real.id));
    await page.waitForFunction(() => document.getElementById('screen')?.videoWidth > 0, null, { timeout: 30000 });
    await sleep(2000);
    return page;
  };
  const press = async (page) => {
    await page.click('#raFit');
    await sleep(500);
    await page.screenshot({ path: path.join(OUT, 'fit-moving.png') });
    await page.waitForFunction(() => !document.getElementById('raFit').disabled, null, { timeout: 90000 });
    await sleep(4000);
    console.log('message', await page.evaluate(() => document.getElementById('raToast').textContent));
  };
  const fitted = async (page, name) => {
    const state = desktop();
    const list = await displays();
    const room = await page.evaluate(() => {
      const { width, height } = document.getElementById('stage').getBoundingClientRect();
      const screen = document.getElementById('screen');
      return { width: Math.round(width) & ~1, height: Math.round(height) & ~1, video: [screen.videoWidth, screen.videoHeight] };
    });
    console.log(name, JSON.stringify({ list, state, room }));
    await page.screenshot({ path: path.join(OUT, name + '.png') });
    const virtual = list.find((item) => item.isVirtual) || fail('No virtual display');
    if (!virtual.primary || state.primary === realName) fail('The virtual display is not the primary one');
    if (virtual.pixelWidth !== room.width || virtual.pixelHeight !== room.height) fail('The virtual display does not fill the picture area');
    for (const [program, screen] of Object.entries(state.windows)) if (screen !== state.primary) fail(program + ' is not in the picture');
    if (Math.abs(room.video[0] / room.video[1] - room.width / room.height) > 0.02) fail('The picture still has the old shape');
    if (!state.windows.notepad) fail('Notepad has no window');
    return state;
  };
  const returned = (name) => {
    const state = desktop();
    console.log(name, JSON.stringify(state));
    if (state.primary !== realName) return 'The real display is not the primary one again';
    return Object.values(state.windows).every((screen) => screen === realName) ? '' : 'A window did not come back';
  };

  page = await open();
  await press(page);
  await fitted(page, 'fit-on');
  spawn('mspaint.exe', [], { detached: true, stdio: 'ignore' }).unref();
  await sleep(5000);
  if (!(await fitted(page, 'fit-program')).windows.mspaint) console.log('Paint is not on this computer');
  await page.setViewportSize({ width: 1300, height: 760 });
  await sleep(14000);
  await fitted(page, 'fit-resized');
  await press(page);
  await page.screenshot({ path: path.join(OUT, 'fit-off.png') });
  let problem = returned('undone');
  if (problem) fail(problem);

  await press(page);
  await fitted(page, 'fit-again');
  await page.close();
  for (let i = 0; i < 15; i += 1) {
    await sleep(3000);
    problem = returned('disconnected');
    if (!problem) break;
  }
  if (problem) fail(problem + ' after the viewer left');
})().then(() => console.log('PASS'), async (error) => {
  console.error('FAIL', error.message);
  process.exitCode = 1;
  console.log('state', JSON.stringify(desktop()));
  photo('fit-desktop.png');
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(OUT, 'fit-failure.png') }).catch(() => {});
}).finally(async () => {
  // Small copies in the log, for reviewers who cannot download the artifacts.
  browser ||= await chromium.launch({ channel: 'chrome' }).catch(() => null);
  if (browser) {
    const page = await browser.newPage({ viewport: { width: 960, height: 684 } });
    for (const name of ['fit-moving.png', 'fit-on.png', 'fit-program.png', 'fit-off.png', 'fit-failure.png', 'fit-desktop.png']) {
      const file = path.join(OUT, name);
      if (!fs.existsSync(file)) continue;
      await page.setContent(`<body style="margin:0"><img width="960" src="data:image/png;base64,${fs.readFileSync(file).toString('base64')}">`);
      console.log(`PICTURE ${name} ${(await page.screenshot({ type: 'jpeg', quality: 55 })).toString('base64')}`);
    }
  }
  await browser?.close();
  host?.kill();
  process.exit();
});
