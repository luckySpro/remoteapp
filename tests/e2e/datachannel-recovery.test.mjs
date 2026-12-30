import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { accessSync, constants } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
function findChrome() {
  if (process.env.WEB_E2E_CHROME) return process.env.WEB_E2E_CHROME;
  for (const name of ['google-chrome', 'chromium', 'chromium-browser']) {
    for (const directory of (process.env.PATH || '').split(path.delimiter)) {
      const candidate = path.join(directory, name);
      try { accessSync(candidate, constants.X_OK); return candidate; } catch {}
    }
  }
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  try { accessSync(macChrome, constants.X_OK); return macChrome; } catch {}
  throw new Error('Chromium not found; set WEB_E2E_CHROME');
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function installPeer() {
  const originalFetch = window.fetch.bind(window);
  window.peers = [];
  window.inputPackets = [];
  window.fetch = async (url, init) => {
    if (url !== '/api/offer') return originalFetch(url, init);
    const previous = window.peers.at(-1);
    if (previous) {
      clearInterval(previous.timer);
      previous.pc.close();
      previous.stream.getTracks().forEach((track) => track.stop());
    }
    const pc = new RTCPeerConnection({ iceServers: [] });
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    const context = canvas.getContext('2d');
    let frame = 0;
    const timer = setInterval(() => {
      if (window.remoteSize && canvas.width !== window.remoteSize.width) Object.assign(canvas, window.remoteSize);
      context.fillStyle = `hsl(${frame++ % 360} 70% 50%)`;
      context.fillRect(0, 0, canvas.width, canvas.height);
    }, 33);
    const stream = canvas.captureStream(30);
    const peer = { pc, timer, stream, channels: {} };
    window.peers.push(peer);
    pc.ondatachannel = ({ channel }) => {
      peer.channels[channel.label] = channel;
      channel.binaryType = 'arraybuffer';
      channel.onmessage = ({ data }) => {
        if (data instanceof ArrayBuffer) window.inputPackets.push(Array.from(new Uint8Array(data)));
      };
    };
    await pc.setRemoteDescription({ type: 'offer', sdp: JSON.parse(init.body).sdp });
    pc.addTrack(stream.getVideoTracks()[0], stream);
    await pc.setLocalDescription(await pc.createAnswer());
    if (pc.iceGatheringState !== 'complete') {
      await new Promise((resolve) => {
        pc.addEventListener('icegatheringstatechange', () => {
          if (pc.iceGatheringState === 'complete') resolve();
        });
      });
    }
    return new Response(JSON.stringify({ sessionID: `peer-${window.peers.length}`, sdp: pc.localDescription.sdp }), {
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

async function startServer(hostApi) {
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (hostApi && pathname.startsWith('/api/')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(hostApi(req.method, pathname, body ? JSON.parse(body) : null)));
      return;
    }
    if (pathname.startsWith('/api/')) {
      const body = pathname === '/api/status' ? {
        name: 'DataChannel test', platform: 'macos', screenRecording: true, sameDevice: false,
        virtualDisplays: false, codecs: ['H264'], update: null,
        displays: [{ id: 'display-1', name: 'Display', primary: true, width: 640, height: 360,
          pixelWidth: 640, pixelHeight: 360, refreshRate: 60, isVirtual: false, cursorBaked: false }],
      } : { ok: true };
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(body));
      return;
    }
    const file = pathname === '/' || pathname.startsWith('/display/') ? 'index.html' : pathname.slice(1);
    try {
      const content = await readFile(path.join(root, 'web', file));
      res.setHeader('Content-Type', ({ '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css',
        '.svg': 'image/svg+xml' })[path.extname(file)] || 'application/octet-stream');
      res.end(content);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function connectCdp(proc) {
  const address = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error('Chrome startup timeout')), 15000);
    proc.once('error', reject);
    proc.stderr.on('data', (data) => {
      stderr += data;
      const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  const browserPort = new URL(address).port;
  const targets = await (await fetch(`http://127.0.0.1:${browserPort}/json/list`)).json();
  const ws = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await once(ws, 'open');
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id;
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
    pending.set(requestId, { resolve, reject, timer });
    ws.send(JSON.stringify({ id: requestId, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const wait = async (expression, timeout = 12000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const result = await evaluate(expression);
      if (result) return result;
      await delay(25);
    }
    throw new Error(`Timed out: ${expression}`);
  };
  return { ws, send, evaluate, wait };
}

const ready = `(() => {
  const peer = window.peers?.at(-1);
  const video = document.getElementById('screen');
  return peer?.pc.connectionState === 'connected' && peer.channels.input?.readyState === 'open' &&
    peer.channels.mouse?.readyState === 'open' && video?.videoWidth > 0 && !video.paused &&
    document.getElementById('connection').hidden;
})()`;

test('real DataChannel loss recovers input while RTP stays connected', { timeout: 45000 }, async (t) => {
  const chrome = findChrome();
  const server = await startServer();
  const profile = await mkdtemp(path.join(tmpdir(), 'remoteapp-dc-'));
  const proc = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run',
    '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let cdp;
  try {
    cdp = await connectCdp(proc);
    await cdp.send('Page.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installPeer.toString()})()` });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/display/smoke` });
    await cdp.wait(ready);

    await t.test('remote input close starts a new session and restores key delivery', async () => {
      const before = await cdp.evaluate(`(() => {
        const peer = window.peers.at(-1);
        window.closedPeer = peer;
        const frames = document.getElementById('screen').getVideoPlaybackQuality().totalVideoFrames;
        peer.channels.input.close();
        return { offers: window.peers.length, frames };
      })()`);
      await cdp.wait(`window.closedPeer.channels.input.readyState === 'closed'`);
      assert.equal(await cdp.evaluate(`window.closedPeer.pc.connectionState`), 'connected');
      const frames = await cdp.wait(`(() => {
        const frames = document.getElementById('screen').getVideoPlaybackQuality().totalVideoFrames;
        return window.peers.length === ${before.offers} && frames > ${before.frames} ? frames : false;
      })()`, 2000);
      assert.ok(frames > before.frames);
      await cdp.wait(`window.peers.length === ${before.offers + 1} && (${ready})`, 4000);
      await cdp.evaluate(`document.getElementById('stage').focus(); window.inputPackets.length = 0`);
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
      await cdp.wait(`window.inputPackets.some(p => p[0] === 5) && window.inputPackets.some(p => p[0] === 6)`);
      await delay(600);
      assert.equal(await cdp.evaluate('window.peers.length'), before.offers + 1);
      t.diagnostic(JSON.stringify({ before, framesAfterClose: frames, offersAfterRecovery: before.offers + 1 }));
    });

    await t.test('keypress resumes paused video and preserves input recovery', async () => {
      const offers = await cdp.evaluate(`(() => {
        const video = document.getElementById('screen');
        video.pause();
        document.getElementById('stage').focus();
        window.videoResumed = false;
        video.addEventListener('playing', () => { window.videoResumed = true; }, { once: true });
        window.closedPeer = window.peers.at(-1);
        window.closedPeer.channels.input.close();
        return window.peers.length;
      })()`);
      await cdp.wait(`window.closedPeer.channels.input.readyState === 'closed' &&
        !document.getElementById('connection').hidden`);
      assert.equal(await cdp.evaluate(`window.closedPeer.pc.connectionState`), 'connected');
      assert.equal(await cdp.evaluate(`document.getElementById('screen').paused`), true);
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
      await cdp.wait(`window.videoResumed && !document.getElementById('screen').paused &&
        window.peers.length === ${offers}`, 2000);
      await cdp.wait(`window.peers.length === ${offers + 1} && (${ready})`, 4000);
      await cdp.evaluate(`document.getElementById('stage').focus(); window.inputPackets.length = 0`);
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66 });
      await cdp.wait(`window.inputPackets.some(p => p[0] === 5) && window.inputPackets.some(p => p[0] === 6)`);
    });

    await t.test('intentional reconnect retires old channels without extra offers', async () => {
      const offers = await cdp.evaluate('window.peers.length');
      await cdp.evaluate(`document.getElementById('reconnect').click()`);
      await cdp.wait(`window.peers.length === ${offers + 1} && (${ready})`);
      await delay(800);
      assert.equal(await cdp.evaluate('window.peers.length'), offers + 1);
    });

    await t.test('mouse close keeps reliable input available', async () => {
      const offers = await cdp.evaluate('window.peers.length');
      await cdp.evaluate(`window.peers.at(-1).channels.mouse.close()`);
      await cdp.wait(`window.peers.at(-1).channels.mouse.readyState === 'closed'`);
      await delay(600);
      assert.equal(await cdp.evaluate('window.peers.length'), offers);
      assert.equal(await cdp.evaluate(`window.peers.at(-1).channels.input.readyState`), 'open');
    });

    await t.test('empty-code Right Shift delivers ShiftRight and resets cleanly on DataChannel close', async () => {
      await cdp.evaluate(`(() => {
        const stage = document.getElementById('stage');
        stage.focus();
        window.inputPackets.length = 0;
        const fire = (type, key, code, extra = {}) => stage.dispatchEvent(new KeyboardEvent(type, {
          key, code, bubbles: true, cancelable: true, ...extra,
        }));
        fire('keydown', 'Shift', '', { location: 2, shiftKey: true });
        fire('keydown', 'A', 'KeyA', { shiftKey: true });
        fire('keyup', 'A', 'KeyA', { shiftKey: true });
        fire('keyup', 'Shift', '', { location: 2, shiftKey: false });
      })()`);
      await cdp.wait(`window.inputPackets.filter(p => p[0] === 5 || p[0] === 6).length >= 4`);
      const decoded = await cdp.evaluate(`(() => {
        const dec = new TextDecoder();
        return window.inputPackets
          .filter(p => p[0] === 5 || p[0] === 6)
          .map(p => ({ op: p[0], mods: p[1], code: dec.decode(new Uint8Array(p.slice(4, 4 + p[3]))) }));
      })()`);
      assert.deepEqual(decoded, [
        { op: 5, mods: 1, code: 'ShiftRight' },
        { op: 5, mods: 1, code: 'KeyA' },
        { op: 6, mods: 1, code: 'KeyA' },
        { op: 6, mods: 0, code: 'ShiftRight' },
      ]);

      // Hold empty-code Right Shift, close reliable DataChannel, recover, then verify clean location-0 Shift state.
      const offers = await cdp.evaluate(`(() => {
        const stage = document.getElementById('stage');
        stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', code: '', location: 2, shiftKey: true, bubbles: true, cancelable: true }));
        window.closedPeer = window.peers.at(-1);
        window.closedPeer.channels.input.close();
        return window.peers.length;
      })()`);
      await cdp.wait(`window.peers.length === ${offers + 1} && (${ready})`, 5000);
      await cdp.evaluate(`(() => {
        const stage = document.getElementById('stage');
        stage.focus();
        window.inputPackets.length = 0;
        stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', code: '', location: 0, shiftKey: true, bubbles: true, cancelable: true }));
        stage.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', code: '', location: 0, shiftKey: false, bubbles: true, cancelable: true }));
      })()`);
      await cdp.wait(`window.inputPackets.filter(p => p[0] === 5 || p[0] === 6).length >= 2`);
      const afterRecovery = await cdp.evaluate(`(() => {
        const dec = new TextDecoder();
        return window.inputPackets
          .filter(p => p[0] === 5 || p[0] === 6)
          .map(p => ({ op: p[0], mods: p[1], code: dec.decode(new Uint8Array(p.slice(4, 4 + p[3]))) }));
      })()`);
      assert.deepEqual(afterRecovery, [
        { op: 5, mods: 1, code: 'ShiftLeft' },
        { op: 6, mods: 0, code: 'ShiftLeft' },
      ]);
    });
  } finally {
    cdp?.ws.close();
    const exited = once(proc, 'exit');
    proc.kill('SIGTERM');
    await exited;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    // Other processes of the browser may still be writing here for a moment.
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('a fitted Windows desktop fills the picture area and follows its size', { timeout: 60000 }, async () => {
  const screenDisplay = { id: 'display-1', name: 'Display', primary: true, width: 1920, height: 1080,
    pixelWidth: 1920, pixelHeight: 1080, refreshRate: 60, isVirtual: false, cursorBaked: false };
  let virtual = null;
  const asked = [];
  const server = await startServer((method, pathname, body) => {
    if (pathname === '/api/status') {
      return { name: 'WIN11', platform: 'windows', screenRecording: true, sameDevice: false, virtualDisplays: true,
        codecs: ['H264'], update: null, displays: virtual ? [screenDisplay, virtual] : [screenDisplay] };
    }
    if (method === 'POST' && (pathname === '/api/displays' || pathname === '/api/displays/virtual/mode')) {
      asked.push(body);
      virtual = { ...screenDisplay, ...virtual, id: 'virtual-1', name: 'Virtual Display', isVirtual: true,
        primary: body.primary ?? Boolean(virtual?.primary) };
      if (body.width) Object.assign(virtual, { width: body.width, height: body.height, pixelWidth: body.width, pixelHeight: body.height });
      screenDisplay.primary = !virtual.primary;
      return virtual;
    }
    if (method === 'DELETE') virtual = null;
    return { ok: true };
  });
  const profile = await mkdtemp(path.join(tmpdir(), 'remoteapp-fit-'));
  const proc = spawn(findChrome(), ['--headless=new', '--disable-gpu', '--no-first-run',
    '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let cdp;
  const resize = (width, height) => cdp.send('Emulation.setDeviceMetricsOverride',
    { width, height, deviceScaleFactor: 2, mobile: false, screenWidth: 1512, screenHeight: 982 });
  const room = () => cdp.evaluate(`(() => {
    const rect = document.getElementById('stage').getBoundingClientRect();
    return { width: Math.round(rect.width * 2) & ~1, height: Math.round(rect.height * 2) & ~1 };
  })()`);
  const fills = async () => {
    const size = await room();
    const end = Date.now() + 8000;
    while (Date.now() < end && !(virtual?.pixelWidth === size.width && virtual?.pixelHeight === size.height)) await delay(50);
    assert.deepEqual([virtual?.pixelWidth, virtual?.pixelHeight], [size.width, size.height]);
    // A quarter of the size: the software encoder shrinks larger pictures by itself, and only the shape matters here.
    await cdp.evaluate(`window.remoteSize = ${JSON.stringify({ width: Math.round(size.width / 4), height: Math.round(size.height / 4) })}`);
    await cdp.wait(`(() => {
      const video = document.getElementById('screen');
      const picture = video.getBoundingClientRect();
      const area = document.getElementById('stage').getBoundingClientRect();
      return video.videoWidth > 0 && Math.abs(picture.width - area.width) <= 6 && Math.abs(picture.height - area.height) <= 6;
    })()`);
  };
  try {
    cdp = await connectCdp(proc);
    await cdp.send('Page.enable');
    await resize(1200, 855);
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installPeer.toString()})()` });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/display/display-1` });
    await cdp.wait(ready);
    // A soft cover hides the jump to the new size, and is gone once the new picture is there.
    await cdp.evaluate(`new MutationObserver((records) => {
      for (const { addedNodes } of records) for (const node of addedNodes) if (node.id === 'morph') window.covers = (window.covers || 0) + 1;
    }).observe(document.getElementById('viewer'), { childList: true })`);
    await cdp.evaluate("document.getElementById('raFit').click()");
    await fills();
    await cdp.wait("window.covers === 1 && !document.getElementById('morph')");
    await cdp.wait("!document.getElementById('raFit').disabled");
    assert.equal(virtual.primary, true, 'icons and new windows stay on the other display');
    await resize(1400, 700);
    await fills();
    await cdp.wait("window.covers === 2 && !document.getElementById('morph')");
    await delay(1500);
    assert.equal(asked.length, 3, 'one request to add it, one for its role and one for the new size');

    // A resolution chosen by hand stays, whatever the window does.
    virtual = { ...virtual, width: 1280, height: 720, pixelWidth: 1280, pixelHeight: 720 };
    await resize(1100, 800);
    await delay(2000);
    assert.equal(asked.length, 3, 'a size chosen by hand was replaced');

    await cdp.evaluate("document.getElementById('raFit').click()");
    await cdp.wait("!document.getElementById('raFit').disabled");
    assert.equal(asked.at(-1).primary, false, 'the real display is the primary one again');
    assert.equal(screenDisplay.primary, true);
    assert.equal(virtual, null);
  } finally {
    cdp?.ws.close();
    proc.kill();
    await once(proc, 'exit').catch(() => {});
    server.close();
    server.closeAllConnections();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('tabs and picture tools share one bar, and a new host version can be installed from it', { timeout: 60000 }, async () => {
  const update = { current: '1.0.0', available: '1.1.0', state: 'available' };
  let installs = 0;
  const server = await startServer((method, pathname) => {
    if (pathname === '/api/update/install') {
      installs += 1;
      return { ok: true, update: { ...update, state: 'downloading', progress: 0.42 } };
    }
    if (pathname !== '/api/status') return { ok: true };
    return { name: 'One bar test', platform: 'macos', screenRecording: true, sameDevice: false, virtualDisplays: false, codecs: ['H264'], update,
      displays: [{ id: 'display-1', name: 'Display', primary: true, width: 640, height: 360,
        pixelWidth: 640, pixelHeight: 360, refreshRate: 60, isVirtual: false, cursorBaked: false }] };
  });
  const profile = await mkdtemp(path.join(tmpdir(), 'remoteapp-bar-'));
  const proc = spawn(findChrome(), ['--headless=new', '--disable-gpu', '--no-first-run',
    '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', '--lang=en', '--window-size=1280,800',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let cdp;
  try {
    cdp = await connectCdp(proc);
    await cdp.send('Page.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installPeer.toString()})()` });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/display/display-1` });
    await cdp.wait("document.getElementById('raBar')?.hidden === false && document.getElementById('updateButton')?.hidden === false && document.getElementById('screen').videoWidth > 0");
    // Also once the tools would have hidden themselves over the picture.
    await cdp.evaluate("document.getElementById('toolbar').classList.add('collapsed')");
    for (const width of [1440, 1000, 800]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
      const bad = await cdp.evaluate(`(() => {
        const bar = document.getElementById('raBar').getBoundingClientRect();
        return ['displayButton', 'qualityButton', 'sound', 'updateButton', 'raFull'].filter((id) => {
          const node = document.getElementById(id);
          const box = node.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return !box.width || box.top < bar.top || box.bottom > bar.bottom || box.right > bar.right || !node.contains(hit);
        });
      })()`);
      assert.deepEqual(bad, [], `outside the bar or covered at ${width} px`);
    }
    await cdp.evaluate("document.getElementById('updateButton').click()");
    const gap = await cdp.evaluate("document.getElementById('panel').getBoundingClientRect().top - document.getElementById('raBar').getBoundingClientRect().bottom");
    assert.ok(gap >= 0, 'the panel is under the bar');
    await cdp.evaluate("document.querySelector('.updatePrimary').click()");
    await cdp.wait("document.querySelector('#updateButton .btnLabel').textContent === '42%'");
    assert.equal(installs, 1);

    // One Esc is for the remote computer, two quick ones leave full screen.
    await cdp.evaluate("document.getElementById('panel').close()");
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    const spot = await cdp.evaluate(`(() => {
      const box = document.getElementById('raFull').getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, ...spot, button: 'left', clickCount: 1 });
    await cdp.wait("Boolean(document.fullscreenElement) && document.getElementById('raToast').classList.contains('show')");
    await cdp.evaluate(`document.getElementById('stage').focus(); window.escapes = 0;
      document.getElementById('stage').addEventListener('keydown', (event) => { if (event.code === 'Escape') window.escapes += 1; })`);
    const escape = async () => {
      for (const type of ['rawKeyDown', 'keyUp']) {
        await cdp.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      }
    };
    await escape();
    await delay(700);
    await escape();
    await delay(700);
    assert.deepEqual(await cdp.evaluate('[Boolean(document.fullscreenElement), window.escapes]'), [true, 2], 'single presses stay with the remote computer');
    await escape();
    await escape();
    await cdp.wait('!document.fullscreenElement');
    assert.equal(await cdp.evaluate('window.escapes'), 3, 'the second press of the pair is not sent');
  } finally {
    cdp?.ws.close();
    proc.kill();
    await once(proc, 'exit').catch(() => {});
    server.close();
    server.closeAllConnections();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
