"""Direct Network access code checks in headless Chrome."""

import base64
import json
import os
import threading
import time
from pathlib import Path

from .cdp import CDPClient
from .web_harness import Diagnostics, SmokeHTTPHandler


class AuthSmokeHTTPHandler(SmokeHTTPHandler):
    auth_active = False
    auth_accepted = False
    auth_requests = []
    auth_gate = threading.Event()
    auth_seen = threading.Event()

    def do_GET(self):
        if self.path == '/api/status' and self.auth_active and not self.auth_accepted:
            self._send_json({'authRequired': True}, 401)
            return
        super().do_GET()

    def do_POST(self):
        if self.path == '/api/auth':
            body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            token = body['token']
            self.auth_requests.append(token)
            self.auth_seen.set()
            self.auth_gate.wait(10)
            type(self).auth_accepted = token != 'xxxxxx'
            self._send_json({} if self.auth_accepted else {'error': 'Invalid access token'},
                            200 if self.auth_accepted else 401)
            return
        super().do_POST()


def run_auth_checks(ws_url, url, handler):
    handler.auth_active = True
    handler.auth_gate.clear()
    handler.auth_seen.clear()
    cdp = CDPClient(ws_url, timeout=15, handshake_timeout=15)
    target = cdp.call('Target.createTarget', {'url': 'about:blank'})['targetId']
    session = cdp.call('Target.attachToTarget', {'targetId': target, 'flatten': True})['sessionId']
    cdp.call('Page.enable', session_id=session)
    diag = Diagnostics()
    cdp.on_event(diag.handle_event)
    cdp.call('Runtime.enable', session_id=session)
    cdp.call('Network.enable', session_id=session)

    def js(expression):
        return cdp.evaluate(expression, session)

    def wait(expression):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if js(expression):
                return
            time.sleep(.03)
        raise AssertionError(f'Password page timeout: {expression}')

    def type_text(text):
        for char in text:
            cdp.call('Input.insertText', {'text': char}, session_id=session)

    def auth_design():
        assert js("""(() => {
          const input = document.querySelector('.ra .pw input');
          const titles = [...document.querySelectorAll('.ra h2')].filter(e => e.checkVisibility() && e.textContent);
          return Boolean(input.getAttribute('aria-label')) && titles.length === 1 && !document.getElementById('connection').checkVisibility({visibilityProperty: true});
        })()"""), 'Password title, accessible label, or an overlay above it'

    def screen(name, width=1280, height=800):
        cdp.call('Emulation.setDeviceMetricsOverride', {
            'width': width, 'height': height, 'deviceScaleFactor': 1, 'mobile': width < 500,
        }, session_id=session)
        cdp.call('Emulation.setEmulatedMedia', {'features': [
            {'name': 'prefers-color-scheme', 'value': 'dark'},
            {'name': 'prefers-reduced-motion', 'value': 'reduce'},
        ]}, session_id=session)
        js('document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))')
        assert js("""(() => {
          const box = (query) => document.querySelector(query).getBoundingClientRect();
          const card = box('.ra .mid');
          return card.x >= 0 && card.right <= innerWidth && card.bottom <= innerHeight &&
            ['.ra .pw .inp', '.ra .pw .btn'].map(box).every(c => c.x >= card.x && c.right <= card.right && c.height >= 40);
        })()"""), name
        auth_design()
        folder = os.environ.get('WEB_SMOKE_SCREEN_DIR')
        if folder and name in ('desktop-dark', 'desktop-dark-error', 'mobile-dark'):
            path = Path(folder)
            path.mkdir(parents=True, exist_ok=True)
            data = cdp.call('Page.captureScreenshot', {'format': 'png'}, session_id=session)['data']
            (path / (name + '.png')).write_bytes(base64.b64decode(data))

    accepted = "!document.querySelector('.ra .pw')"
    rejected = "Boolean(document.querySelector('.ra .pw .err')?.textContent)"
    value = "document.querySelector('.ra .pw input').value"
    disabled = "document.querySelector('.ra .pw input').disabled"
    focused = "document.activeElement === document.querySelector('.ra .pw input')"

    def enter():
        for kind in ('keyDown', 'keyUp'):
            cdp.call('Input.dispatchKeyEvent', {
                'type': kind, 'key': 'Enter', 'code': 'Enter', 'windowsVirtualKeyCode': 13, 'text': '\r' if kind == 'keyDown' else '',
            }, session_id=session)

    def open_auth():
        handler.auth_accepted = False
        cdp.call('Page.navigate', {'url': 'about:blank'}, session_id=session)
        cdp.call('Page.navigate', {'url': url}, session_id=session)
        wait("Boolean(document.querySelector('.ra .pw input')) && " + focused)

    def put(text):  # a paste into a text field arrives as one insertion
        cdp.call('Input.insertText', {'text': text}, session_id=session)

    try:
        open_auth()
        screen('desktop-dark-empty')
        enter()  # nothing typed: nothing is sent
        type_text('abcdef')
        assert js("document.querySelector('.ra .pw input').type") == 'password'
        js("document.querySelector('.ra .pw .inp button').click()")
        assert js("document.querySelector('.ra .pw input').type") == 'text' and js(focused)
        js("document.querySelector('.ra .pw .inp button').click()")
        assert handler.auth_requests == [], handler.auth_requests
        enter()
        assert handler.auth_seen.wait(5), 'Missing auth request'
        wait(disabled)
        screen('desktop-dark-full')
        enter()
        assert handler.auth_requests == ['abcdef'], handler.auth_requests
        handler.auth_gate.set()
        wait(accepted)
        # Spaces belong to a password, so everything is sent exactly as typed.
        for text in (' two words ', '密码也可以是中文', 'abcdef0123456789' * 4):
            open_auth()
            before = len(handler.auth_requests)
            put(text)
            enter()
            wait(accepted)
            assert handler.auth_requests[before:] == [text]
        open_auth()
        before = len(handler.auth_requests)
        put('xxxxxx')
        enter()
        wait(rejected)
        assert js(value) == 'xxxxxx' and js(focused) and not js(disabled)
        screen('desktop-dark-error')
        type_text('abcdef')  # the rejected text is selected, so typing replaces it
        assert js(value) == 'abcdef'
        enter()
        wait(accepted)
        assert handler.auth_requests[before:] == ['xxxxxx', 'abcdef'], handler.auth_requests[before:]
        open_auth()
        type_text('abc')
        screen('desktop-dark')
        screen('mobile-dark', 390, 844)
        with diag.lock:
            unexpected = [error for error in diag.http_errors
                          if error not in (f'HTTP 401 {url}api/status', f'HTTP 401 {url}api/auth')]
            assert not (diag.console_errors or diag.page_errors or unexpected), (
                diag.console_errors, diag.page_errors, unexpected)
        print('web_smoke.py: password typing, reveal, submit, rejection, retry, design, layout PASS')
    finally:
        handler.auth_active = False
        handler.auth_gate.set()
        cdp.call('Target.closeTarget', {'targetId': target})
        cdp.close()
