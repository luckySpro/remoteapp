// Turns on the privacy screen from a browser on a real desktop: the picture there stays as it was, the computer's own
// screens are covered, its own input is blocked, and everything comes back when the viewer leaves.
// Usage: node privacy_screen.cjs macos <RemoteApp.app> | windows <build-output-dir>
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');

const [platform, target] = process.argv.slice(2);
const mac = platform === 'macos';
const OUT = path.resolve('smoke-out');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const fail = (message) => { throw new Error(message); };
// Test computers are hard to get, so one run finds as much as it can.
const problems = [];
const report = (message) => { problems.push(message); console.error('PROBLEM', message); };
fs.mkdirSync(OUT, { recursive: true });
const pictures = [];
const file = (name) => { pictures.push(name); return path.join(OUT, name); };

/** Moves the mouse like something other than RemoteApp, lists the covers, and says where the mouse ended up. */
const MAC_TOOL = `import AppKit
let from = CGEvent(source: nil)!.location
let to = CGPoint(x: from.x < 400 ? 600 : 100, y: from.y < 300 ? 400 : 200)
var arrived: [String] = []
if CommandLine.arguments.contains("move") {
  // Whatever gets here would reach the applications.
  let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .listenOnly, eventsOfInterest: ~0, callback: { _, type, event, _ in
    if event.getIntegerValueField(.eventSourceUnixProcessID) == Int64(getpid()) {
      arrived.append("\\(type.rawValue) of user \\(event.getIntegerValueField(.eventSourceUserID))")
    }
    return Unmanaged.passUnretained(event)
  }, userInfo: nil)
  if let tap { CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes) } else { arrived.append("no tap") }
  let source = CGEventSource(stateID: .combinedSessionState)
  CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: to, mouseButton: .left)!.post(tap: .cghidEventTap)
  for down in [true, false] { CGEvent(keyboardEventSource: source, virtualKey: 0x71, keyDown: down)!.post(tap: .cghidEventTap) }
  CFRunLoopRunInMode(.defaultMode, 0.6, false)
}
let now = CGEvent(source: nil)!.location
// The move above goes at least 200 points. The lock puts the arrow back on a whole point, less than one away.
let moved = hypot(now.x - from.x, now.y - from.y) > 2
let pointerShown = unsafeBitCast(dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGCursorIsVisible"), to: (@convention(c) () -> UInt32).self)() != 0
let level = Int(CGShieldingWindowLevel())
let list = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as! [[String: Any]]
let covers = list.filter { $0["kCGWindowLayer"] as? Int == level && $0["kCGWindowOwnerName"] as? String == "RemoteApp" && ($0["kCGWindowAlpha"] as? Double ?? 0) == 1 }
let high = list.filter { ($0["kCGWindowLayer"] as? Int ?? 0) > 100 }.map { "\\($0["kCGWindowOwnerName"] ?? "") \\($0["kCGWindowLayer"] ?? "")" }
let answer: [String: Any] = ["pointer": pointerShown, "from": "\\(from)", "now": "\\(now)", "high": high, "moved": moved, "arrived": arrived, "covers": covers.count, "screens": NSScreen.screens.count]
print(String(data: try! JSONSerialization.data(withJSONObject: answer), encoding: .utf8)!)`;
const WINDOWS_TOOL = `param([switch]$move)
Add-Type -ReferencedAssemblies System.Drawing, System.Windows.Forms -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class T {
  [DllImport("user32", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string n);
  [DllImport("user32")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")] public static extern bool SetProcessDPIAware();
  [DllImport("user32")] public static extern bool GetWindowRect(IntPtr h, int[] r);
  [DllImport("user32")] public static extern void mouse_event(uint f, int x, int y, uint d, IntPtr e);
}
'@
[void][T]::SetProcessDPIAware()
Add-Type -AssemblyName System.Windows.Forms
$from = [System.Windows.Forms.Cursor]::Position
if ($move) { $step = if ($from.X -lt 400) { 120 } else { -120 }; [T]::mouse_event(1, $step, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 400 }
$now = [System.Windows.Forms.Cursor]::Position
$window = [T]::FindWindow('RemoteApp.PrivacyScreen', [NullString]::Value)
$covered = 0
$screens = [System.Windows.Forms.Screen]::AllScreens
if ($window -ne [IntPtr]::Zero -and [T]::IsWindowVisible($window)) {
  $r = New-Object 'int[]' 4; [void][T]::GetWindowRect($window, $r)
  foreach ($s in $screens) { if ($r[0] -le $s.Bounds.Left -and $r[1] -le $s.Bounds.Top -and $r[2] -ge $s.Bounds.Right -and $r[3] -ge $s.Bounds.Bottom) { $covered++ } }
}
@{ moved = ($from -ne $now); covers = $covered; screens = $screens.Count } | ConvertTo-Json -Compress`;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-'));
let ask;
if (mac) {
  fs.writeFileSync(path.join(work, 'tool.swift'), MAC_TOOL);
  const built = spawnSync('swiftc', ['tool.swift', '-o', 'tool'], { cwd: work, encoding: 'utf8' });
  if (built.status) { console.error(built.stderr); process.exit(1); }
  ask = (move) => spawnSync(path.join(work, 'tool'), move ? ['move'] : [], { encoding: 'utf8', timeout: 20000 });
} else {
  fs.writeFileSync(path.join(work, 'tool.ps1'), WINDOWS_TOOL);
  ask = (move) => spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(work, 'tool.ps1'), ...(move ? ['-move'] : [])], { encoding: 'utf8', timeout: 60000 });
}
function local(move = false) {
  const run = ask(move);
  try {
    const state = JSON.parse(run.stdout);
    // The system adds an empty event of its own.
    if (state.arrived) state.arrived = state.arrived.filter((item) => !item.startsWith('0 '));
    return state;
  } catch { return fail('The local check failed: ' + run.stdout + run.stderr); }
}

let host;
let browser;
let page;
(async () => {
  const cli = mac ? path.join(target, 'Contents/MacOS/RemoteApp') : path.join(target, 'remoteapp.com');
  const run = spawnSync(cli, ['direct', 'on', '--port', '17600'], { encoding: 'utf8', timeout: 60000 });
  const text = `${run.stdout}${run.stderr}`;
  const [href, origin, token] = text.match(/(https?:\/\/[^/\s]+)\/(?:t\/|\?token=)(\w+)/) || fail('No direct URL: ' + text);
  const log = fs.openSync(path.join(OUT, 'privacy-host.log'), 'w');
  host = mac ? spawn(cli, ['--headless'], { stdio: ['ignore', log, log] })
    : spawn(path.join(target, 'RemoteApp.exe'), ['--tray'], { stdio: ['ignore', log, log] });
  const headers = { Cookie: 'ra_direct=' + token, Origin: origin, 'Content-Type': 'application/json' };
  const status = async () => (await fetch(origin + '/api/status', { headers })).json();
  let first;
  for (let i = 0; i < 60 && !first?.displays?.length; i += 1) { await sleep(1000); first = await status().catch(() => null); }
  const real = first.displays.find((item) => item.primary) || first.displays[0];
  console.log('status', first.privacyScreen, JSON.stringify(real));
  if (first.privacyScreen !== 'off') fail('The host does not offer the privacy screen');
  const remote = await fetch(origin + '/api/privacy/picture', { headers });
  if (remote.status !== 403) fail('The picture can be read from another computer: ' + remote.status);

  browser = await chromium.launch({ channel: 'chrome' });
  const open = async () => {
    const next = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' })).newPage();
    next.on('pageerror', (error) => console.log('page error:', error.message));
    await next.goto(href, { waitUntil: 'domcontentloaded' });
    await next.goto(origin + '/display/' + encodeURIComponent(real.id));
    await next.waitForFunction(() => document.getElementById('screen')?.videoWidth > 0, null, { timeout: 30000 });
    await next.waitForFunction(() => !document.body.classList.contains('ra-wait'), null, { timeout: 20000 });
    await sleep(4000);
    return next;
  };
  const sample = () => page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 40 });
    const paint = canvas.getContext('2d');
    paint.drawImage(document.getElementById('screen'), 0, 0, 64, 40);
    return [...paint.getImageData(0, 0, 64, 40).data];
  });
  const apart = (a, b) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
  const press = async (on) => {
    await page.click('#raPrivacy');
    await page.waitForFunction((want) => document.getElementById('raPrivacy').getAttribute('aria-pressed') === String(want)
      && !document.getElementById('raPrivacy').disabled, on, { timeout: 20000 }).catch(() => {});
    console.log('message', await page.evaluate(() => document.getElementById('raToast').textContent));
    if ((await status()).privacyScreen !== (on ? 'on' : 'off')) fail('The privacy screen did not turn ' + (on ? 'on' : 'off'));
  };
  const covered = (name, move = true) => {
    const state = local(move);
    console.log(name, JSON.stringify(state));
    if (state.covers !== state.screens) report(name + ': not every screen is covered');
    if (state.pointer) report(name + ': the pointer can be seen');
    if (move && (state.moved || state.arrived?.length)) report(name + ': the input beside the computer still works');
  };
  const free = (name) => {
    const state = local(true);
    console.log(name, JSON.stringify(state));
    return state.covers ? name + ': still covered' : mac && !state.pointer ? name + ': the pointer is still hidden' : state.moved && (!mac || state.arrived.length >= 3) ? '' : name + ': the input beside the computer does not work';
  };

  page = await open();
  let problem = free('before');
  if (problem) report(problem);
  const plain = await sample();
  await page.screenshot({ path: file('privacy-viewer-off.png') });
  if (mac) {
    // Someone may have hidden RemoteApp, or it starts hidden with the computer.
    fs.writeFileSync(path.join(work, 'hide.swift'), `import AppKit
for app in NSWorkspace.shared.runningApplications where app.executableURL?.lastPathComponent == "RemoteApp" { print("hide", app.processIdentifier, app.hide()) }
RunLoop.main.run(until: Date(timeIntervalSinceNow: 1))
for app in NSWorkspace.shared.runningApplications where app.executableURL?.lastPathComponent == "RemoteApp" { print("hidden", app.processIdentifier, app.isHidden) }`);
    spawnSync('swiftc', ['hide.swift', '-o', 'hide'], { cwd: work });
    console.log(spawnSync(path.join(work, 'hide'), [], { encoding: 'utf8' }).stdout.trim());
  }
  await press(true);
  await page.screenshot({ path: file('privacy-viewer-on.png') });
  await sleep(2500);
  if (mac) spawnSync('screencapture', ['-x', '-D', '1', file('privacy-local.png')], { timeout: 20000 });
  covered('on');
  const seen = apart(plain, await sample());
  console.log('the remote picture changed by', seen.toFixed(2));
  if (seen > 12) report('The remote picture shows the cover');

  // The viewer still works the computer.
  const at = () => (mac ? spawnSync(path.join(work, 'tool'), [], { encoding: 'utf8' }) : null);
  at();
  const box = await page.locator('#stage').boundingBox();
  await page.mouse.move(box.x + 200, box.y + 200);
  await sleep(500);
  if (!mac) {
    const where = () => spawnSync('powershell', ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.Windows.Forms; "$([System.Windows.Forms.Cursor]::Position)"'], { encoding: 'utf8' }).stdout.trim();
    const from = where();
    await page.mouse.move(box.x + 500, box.y + 400, { steps: 5 });
    await sleep(500);
    const to = where();
    console.log('viewer mouse', from, to);
    if (from === to) report('The mouse of the viewer does not work');
  } else {
    fs.writeFileSync(path.join(work, 'where.swift'), 'import CoreGraphics\nlet p = CGEvent(source: nil)!.location\nprint(Int(p.x), Int(p.y))');
    spawnSync('swiftc', ['where.swift', '-o', 'where'], { cwd: work });
    const where = () => spawnSync(path.join(work, 'where'), [], { encoding: 'utf8' }).stdout.trim();
    const from = where();
    await page.mouse.move(box.x + 500, box.y + 400, { steps: 5 });
    await sleep(500);
    const to = where();
    console.log('viewer mouse', from, to);
    if (from === to) report('The mouse of the viewer does not work');
  }

  // Two quick presses of Esc leave full screen and nothing else. Headless Chrome on a Mac has no full screen.
  if (!mac) {
    const full = () => page.evaluate(() => Boolean(document.fullscreenElement));
    await page.click('#raFull');
    await sleep(1500);
    if (!(await full())) fail('No full screen');
    await page.keyboard.press('Escape');
    await sleep(150);
    await page.keyboard.press('Escape');
    await sleep(1500);
    if (await full()) fail('Esc twice did not leave full screen');
    covered('after full screen');
  }

  // Together with a virtual display.
  await page.click('#raFit');
  await page.waitForFunction(() => !document.getElementById('raFit').disabled, null, { timeout: 90000 });
  await sleep(4000);
  const list = (await status()).displays;
  console.log('fitted', JSON.stringify(list.map(({ id, isVirtual, primary }) => ({ id, isVirtual, primary }))));
  if (!list.some((item) => item.isVirtual)) fail('No virtual display');
  covered('with a virtual display');
  await page.screenshot({ path: file('privacy-fitted.png') });
  if (mac) spawnSync('screencapture', ['-x', file('privacy-local-fitted.png')], { timeout: 20000 });
  await page.click('#raFit');
  await page.waitForFunction(() => !document.getElementById('raFit').disabled, null, { timeout: 90000 });
  await sleep(4000);
  covered('without it again');
  if (mac) {
    // An application that comes to the front brings the pointer back.
    spawnSync('open', ['-a', 'Calculator']);
    await sleep(3000);
    covered('with another application in front');
    spawnSync('pkill', ['-x', 'Calculator']);
  }

  await press(false);
  await sleep(500);
  problem = free('off');
  if (problem) report(problem);

  // The viewer leaves without a word.
  await press(true);
  await sleep(1000);
  covered('on again', false);
  await page.context().close();
  const left = Date.now();
  do { await sleep(1000); problem = free('viewer left'); } while (problem && Date.now() - left < 60000);
  if (problem) report(problem);
  console.log('free again after', Math.round((Date.now() - left) / 1000), 's');

  // One application instead of the whole desktop.
  if (mac) {
    const { windows } = await (await fetch(origin + '/api/apps', { headers })).json();
    const target = windows[0] || fail('No window to open');
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' })).newPage();
    await page.goto(href, { waitUntil: 'domcontentloaded' });
    const card = page.locator(`.win[data-key="${target.id}"]`);
    await card.waitFor({ timeout: 20000 });
    await sleep(4000);
    await card.dblclick();
    await page.waitForFunction(() => performance.getEntriesByName('ra-live').length, null, { timeout: 30000 });
    await sleep(3000);
    const alone = await sample();
    await press(true);
    await sleep(2500);
    covered('with one application');
    const changed = apart(alone, await sample());
    console.log('the picture of the application changed by', changed.toFixed(2));
    await page.screenshot({ path: file('privacy-application.png') });
    if (changed > 12) report('The picture of one application shows the cover');
    await press(false);
    await page.context().close();
    await sleep(1000);
  }

  // The host dies.
  page = await open();
  await press(true);
  covered('before the end of the host', false);
  if (mac) host.kill('SIGKILL');
  else spawnSync('taskkill', ['/F', '/IM', 'RemoteApp.exe']);
  await sleep(1500);
  problem = free('host killed');
  if (problem) report(problem);
  if (problems.length) fail(problems.join('; '));
})().then(() => console.log('PASS'), async (error) => {
  console.error('FAIL', error.message);
  process.exitCode = 1;
  if (page && !page.isClosed()) await page.screenshot({ path: file('privacy-failure.png') }).catch(() => {});
}).finally(async () => {
  // Small copies in the log, for reviewers who cannot download the artifacts.
  if (browser) {
    const copy = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const all = [...pictures, ...(mac ? [] : fs.readdirSync(OUT).filter((name) => /^privacy-.*\.bmp$/.test(name)))];
    for (const name of all) {
      if (!fs.existsSync(path.join(OUT, name))) continue;
      const image = fs.readFileSync(path.join(OUT, name)).toString('base64');
      await copy.setContent(`<body style="margin:0"><img width="1280" src="data:image/${name.endsWith('bmp') ? 'bmp' : 'png'};base64,${image}">`);
      console.log(`PICTURE ${name.replace(/\W\w+$/, '.jpg')} ${(await copy.screenshot({ type: 'jpeg', quality: 60, fullPage: true })).toString('base64')}`);
    }
  }
  const hostLog = path.join(OUT, 'privacy-host.log');
  if (fs.existsSync(hostLog)) for (const line of fs.readFileSync(hostLog, 'utf8').split('\n')) if (/privacy/i.test(line)) console.log('HOST', line.slice(0, 300));
  fs.rmSync(work, { recursive: true, force: true });
  await browser?.close();
  host?.kill();
  process.exit();
});
