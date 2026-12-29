// Measures how long the viewer takes to show a window over a slow link.
// The delay is added by small TCP and UDP relays, so no root or netem is needed.
// Usage: node bench.cjs <host-port> <code> [rtt-ms] [screenshot-dir]
const net = require('net');
const dgram = require('dgram');
const { chromium } = require('playwright');

const [port, code, rttArg = '300', shots] = process.argv.slice(2);
const RTT = Number(rttArg);
const half = RTT / 2;
const udp = { down: 0, up: 0 };

// The real link would spend one round trip on the TCP handshake before any data flows.
function tcpRelay() {
  return new Promise((resolve) => {
    const server = net.createServer({ noDelay: true }, (client) => {
      const upstream = net.connect({ port: Number(port), host: '127.0.0.1', noDelay: true });
      const openAt = Date.now() + RTT;
      const pipe = (from, to) => {
        from.on('data', (data) => setTimeout(() => to.writable && to.write(data), Math.max(openAt - Date.now(), 0) + half));
        from.on('end', () => setTimeout(() => to.end(), Math.max(openAt - Date.now(), 0) + half));
        from.on('error', () => to.destroy());
      };
      pipe(client, upstream);
      pipe(upstream, client);
    });
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function udpRelay(ip, target) {
  return new Promise((resolve) => {
    const front = dgram.createSocket('udp4');
    const back = dgram.createSocket('udp4');
    let browser;
    front.on('message', (data, from) => {
      browser = from;
      udp.up += data.length;
      setTimeout(() => back.send(data, target, ip), half);
    });
    back.on('message', (data) => {
      udp.down += data.length;
      setTimeout(() => browser && front.send(data, browser.port, browser.address), half);
    });
    front.bind(0, '127.0.0.1', () => resolve(front.address().port));
  });
}

let report = () => {};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

(async () => {
  const base = 'http://127.0.0.1:' + (await tcpRelay());
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN', deviceScaleFactor: shots ? 2 : 1 });
  await context.exposeFunction('__udpRelay', udpRelay);
  await context.addInitScript(() => {
    const original = RTCPeerConnection.prototype.setRemoteDescription;
    RTCPeerConnection.prototype.setRemoteDescription = async function (description) {
      let { sdp } = description;
      const lines = [];
      for (const line of sdp.split('\r\n')) {
        const m = line.match(/^(a=candidate:\S+ \d+ udp \d+ )([\d.]+) (\d+)( .*)$/i);
        if (!m) { lines.push(line); continue; }
        window.__relays ??= {};
        const relay = (window.__relays[m[3]] ??= window.__udpRelay(m[2], Number(m[3])));
        lines.push(m[1] + '127.0.0.1 ' + (await relay) + m[4]);
      }
      return original.call(this, { type: description.type, sdp: lines.join('\r\n') });
    };
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => { console.error('page error:', error.message); process.exitCode = 1; });
  const shot = (name) => shots && page.screenshot({ path: `${shots}/${name}.png` });
  const live = async (action) => {
    await page.evaluate(() => { performance.clearMarks(); });
    await action();
    await page.waitForFunction(() => performance.getEntriesByName('ra-live').length, null, { timeout: 10000, polling: 20 });
    return page.evaluate(() => {
      const at = (name) => performance.getEntriesByName(name).at(-1).startTime;
      return Math.round(at('ra-live') - at('ra-open'));
    });
  };
  report = () => console.log(JSON.stringify(result, null, 2));
  const result = { rttMs: RTT };

  await page.goto(base);
  await page.waitForSelector('.code input');
  await shot('pair');
  await page.keyboard.type(code);
  await page.waitForSelector('.win:nth-child(3)');

  let start = Date.now();
  await page.goto(base);
  await page.waitForSelector('.win:nth-child(3)', { timeout: 10000 });
  result.listMs = Date.now() - start;
  await page.waitForFunction(() => /\d/.test(document.getElementById('raMeta').textContent), null, { timeout: 10000 });
  result.warmMs = Date.now() - start;
  let before = udp.down;
  await sleep(4000);
  result.idleListKBs = +((udp.down - before) / 4096).toFixed(2);

  result.openWindowMs = await live(() => page.locator('.win').nth(1).dblclick());
  await sleep(2500);
  result.videoSize = await page.evaluate(() => [document.getElementById('screen').videoWidth, document.getElementById('screen').videoHeight]);
  await shot('window');
  before = udp.down;
  await sleep(4000);
  result.stillWindowKBs = +((udp.down - before) / 4096).toFixed(2);
  before = udp.down;
  await page.keyboard.type('echo remoteapp typing test', { delay: 80 });
  await sleep(1000);
  result.typingKB = +((udp.down - before) / 1024).toFixed(1);
  await shot('typed');

  await page.locator('#raBack').click();
  await sleep(1200);
  await shot('home');
  result.openSecondWindowMs = await live(() => page.locator('.win').nth(2).dblclick());
  await sleep(1500);
  result.switchTabMs = await live(() => page.locator('.tab').first().click());
  await sleep(1000);
  await page.locator('#raBack').click();
  await sleep(1000);
  result.openDesktopMs = await live(() => page.locator('.win').nth(0).dblclick());
  await sleep(1000);
  await shot('desktop');

  // The way a plain remote desktop opens: a new connection first, then the picture.
  start = Date.now();
  await page.goto(base + '/display/direct', { waitUntil: 'commit' });
  await page.waitForFunction(() => document.getElementById('screen')?.videoWidth > 0, null, { timeout: 10000, polling: 20 });
  result.coldConnectMs = Date.now() - start;
  report();
  await browser.close();
  process.exit();
})().catch((error) => { report(); console.error(error.message); process.exit(1); });
