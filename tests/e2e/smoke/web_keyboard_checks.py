"""The phone keyboard: computer keys, modifiers, hotkeys and turning the phone, with real touches in Chrome."""

from __future__ import annotations

import time
from typing import Any

from .web_checks import _desktop_status
from .web_desktop_checks import DIRECT_TOUCH_INIT_SCRIPT
from .web_harness import close_cdp_target, open_cdp_target

KEY_DOWN, KEY_UP, TEXT = 5, 6, 7
AGENTS = {
    'iPhone': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    'Android': 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
}


def _read_frames(frames: list[Any]) -> list[str]:
    out = []
    for frame in frames:
        if isinstance(frame, str):
            out.append(frame)
        elif frame[0] in (KEY_DOWN, KEY_UP):
            repeat = '*' if frame[2] else ''
            out.append(('+' if frame[0] == KEY_DOWN else '-') + bytes(frame[4:4 + frame[3]]).decode() + repeat)
        elif frame[0] == TEXT:
            out.append('text:' + bytes(frame[3:]).decode())
    return out


def run_phone_keyboard_check(cdp: Any, base_url: str, status_state: dict[str, Any], wait_until: Any) -> None:
    previous = dict(status_state)
    try:
        for agent in AGENTS:
            status_state.clear()
            status_state.update(_desktop_status('phone-keyboard'), platform='windows')
            _check(cdp, base_url, wait_until, agent)
    finally:
        status_state.clear()
        status_state.update(previous)


def _check(cdp: Any, base_url: str, wait_until: Any, agent: str) -> None:
    target, sid = open_cdp_target(cdp)

    def js(expression: str) -> Any:
        return cdp.evaluate(expression, sid)

    def size(width: int, height: int) -> None:
        cdp.call('Emulation.setDeviceMetricsOverride', {
            'width': width, 'height': height, 'deviceScaleFactor': 2, 'mobile': True,
        }, session_id=sid)

    def spot(selector: str, finger: int = 1) -> dict[str, float]:
        point = js("""(() => {
          const node = document.querySelector(%r);
          if (!node) return null;
          node.scrollIntoView({block: 'nearest', inline: 'nearest'});
          const box = node.getBoundingClientRect();
          const point = {x: box.x + box.width / 2, y: box.y + box.height / 2};
          return node.contains(document.elementFromPoint(point.x, point.y)) ? point : null;
        })()""" % selector)
        if not point:
            raise RuntimeError(f'{agent}: nothing to touch at {selector}')
        return {**point, 'id': finger}

    def touch(kind: str, points: list[dict[str, float]]) -> None:
        cdp.call('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': points}, session_id=sid)

    def tap(selector: str) -> None:
        touch('touchStart', [spot(selector)])
        touch('touchEnd', [])

    def key(code: str) -> str:
        return f'#keyBar [data-code={code}]'

    def mod(code: str) -> str:
        return f'#keyBar [data-mod={code}Left]'

    def sent() -> list[str]:
        return _read_frames(js('window.__inputFrames || []'))

    def expect(what: str, wanted: list[str]) -> None:
        wait_until(lambda: sent() == wanted, lambda: f'{agent}, {what}: wanted {wanted}, sent {sent()}', timeout=1.5)
        time.sleep(0.03)
        if sent() != wanted:
            raise RuntimeError(f'{agent}, {what}: something more was sent: {sent()}')
        js('window.__inputFrames = []')

    def fits(what: str) -> None:
        problem = js("""(() => {
          const bar = document.getElementById('keyBar').getBoundingClientRect();
          if (bar.bottom > innerHeight + 1 || bar.top < 60) return 'panel ' + JSON.stringify(bar);
          for (const node of document.querySelectorAll('#keyBar .kbRow button, #keyBar .kbTabs button')) {
            const box = node.getBoundingClientRect();
            if (box.width < 24 || box.height < 28 || box.left < bar.left || box.right > bar.right + 0.5 || node.scrollWidth > node.clientWidth + 1) {
              return node.textContent + ' ' + JSON.stringify(box);
            }
          }
          return document.documentElement.scrollWidth > innerWidth ? 'page is too wide' : '';
        })()""")
        if problem:
            raise RuntimeError(f'{agent}, {what} does not fit: {problem}')

    def load() -> None:
        cdp.call('Page.navigate', {'url': f'{base_url}/display/phone-keyboard'}, session_id=sid)
        wait_until(lambda: js("window.__directInputOpen === true && document.readyState === 'complete'"), 'Input did not open')
        js("""(async () => {
          document.getElementById('connection').hidden = true;
          const canvas = document.createElement('canvas');
          canvas.width = 1920; canvas.height = 1080;
          canvas.getContext('2d').fillRect(0, 0, 1920, 1080);
          const video = document.getElementById('screen');
          video.srcObject = canvas.captureStream(5); await video.play();
          video.dispatchEvent(new Event('resize'));
          document.getElementById('toolbar').classList.add('collapsed');
          window.__inputFrames = [];
        })()""")

    try:
        cdp.call('Emulation.setTouchEmulationEnabled', {'enabled': True, 'maxTouchPoints': 5}, session_id=sid)
        cdp.call('Emulation.setUserAgentOverride', {'userAgent': AGENTS[agent]}, session_id=sid)
        cdp.call('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-reduced-motion', 'value': 'reduce'}]}, session_id=sid)
        cdp.call('Page.addScriptToEvaluateOnNewDocument', {'source': DIRECT_TOUCH_INIT_SCRIPT}, session_id=sid)
        size(844, 390)
        load()
        js('localStorage.clear()')
        load()

        # Typing mode: Chinese goes over as text, and a tapped modifier makes a shortcut of the next letter.
        tap('#raKeys')
        wait_until(lambda: js("document.activeElement.id === 'softKeyboard' && !document.getElementById('keyBar').hidden"), f'{agent}: typing did not start')
        js('window.__inputFrames = []')
        cdp.call('Input.insertText', {'text': '你好'}, session_id=sid)
        expect('Chinese text', ['text:你好'])
        tap(mod('Control'))
        cdp.call('Input.insertText', {'text': 'a'}, session_id=sid)
        expect('Ctrl+A from the phone keyboard', ['+ControlLeft', '+KeyA', '-KeyA', '-ControlLeft'])

        tap('#keyBar [data-tab=pc]')
        time.sleep(0.05)
        if js("document.getElementById('keyBar').hidden || (document.activeElement.id === 'softKeyboard' && document.activeElement.inputMode !== 'none')"):
            raise RuntimeError(f'{agent}: the computer keyboard did not replace the phone keyboard')
        js('window.__inputFrames = []')
        fits('computer keyboard lying down')
        tap(mod('Control'))
        tap(key('KeyA'))
        tap(key('KeyB'))
        expect('one modifier for one key', ['+ControlLeft', '+KeyA', '-KeyA', '-ControlLeft', '+KeyB', '-KeyB'])
        time.sleep(0.4)
        tap(mod('Control'))
        tap(mod('Control'))
        tap(key('KeyA'))
        tap(key('KeyB'))
        time.sleep(0.4)
        tap(mod('Control'))
        expect('locked modifier', ['+ControlLeft', '+KeyA', '-KeyA', '+KeyB', '-KeyB', '-ControlLeft'])
        shift = spot(mod('Shift'), 1)
        touch('touchStart', [shift])
        touch('touchStart', [shift, spot(key('KeyQ'), 2)])
        touch('touchEnd', [shift])
        touch('touchEnd', [])
        expect('held modifier', ['+ShiftLeft', '+KeyQ', '-KeyQ', '-ShiftLeft'])
        tap('#keyBar .kbRow button[aria-pressed]:not([data-mod])')
        tap(key('Digit5'))
        tap(key('ArrowUp'))
        expect('Fn', ['+F5', '-F5', '+PageUp', '-PageUp'])
        tap('#keyBar .kbRow button[aria-pressed]:not([data-mod])')
        touch('touchStart', [spot(key('Backspace'))])
        time.sleep(0.75)
        touch('touchEnd', [])
        time.sleep(0.1)
        count = sent().count('+Backspace')
        time.sleep(0.2)
        if not 3 <= count <= 9 or sent().count('+Backspace') != count:
            raise RuntimeError(f'{agent}: holding Backspace sent {count}, then {sent().count("+Backspace")}')
        js('window.__inputFrames = []')

        # A hotkey of one's own is recorded without sending it, and stays after a reload.
        tap('#keyBar [data-tab=hot]')
        tap('#keyBar .kbHotBar button')
        tap(mod('Shift'))
        tap(mod('Control'))
        tap(key('KeyT'))
        if js("document.querySelector('.kbDraftKeys').textContent") != 'Ctrl+Shift+T':
            raise RuntimeError(f'{agent}: recorded {js("document.querySelector(\'.kbDraftKeys\').textContent")}')
        tap('#keyBar .kbDraft input')
        cdp.call('Input.insertText', {'text': 'Reopen <b>'}, session_id=sid)
        js('document.activeElement.blur()')
        tap('#keyBar [data-save]')
        expect('recording sends nothing', [])
        load()
        tap('#raKeys')
        if js("document.querySelector('.kbGrid button b').textContent") != 'Reopen <b>':
            raise RuntimeError(f'{agent}: the hotkey was not kept')
        js('window.__inputFrames = []')
        tap('#keyBar .kbGrid button')
        expect('own hotkey', ['+ControlLeft', '+ShiftLeft', '+KeyT', '-KeyT', '-ShiftLeft', '-ControlLeft'])
        tap('#keyBar [data-hotkey=security]')
        expect('Ctrl+Alt+Del', ['sas'])
        tap('#keyBar .kbHotBar button:nth-child(2)')
        tap('#keyBar .kbGrid button')
        tap('#keyBar .kbDraft .bad')
        if js("document.querySelector('.kbGrid button').dataset.hotkey") != 'copy':
            raise RuntimeError(f'{agent}: the hotkey was not deleted')

        # Turning the phone keeps the keyboard open with the other layout; closing it lets go of every key.
        tap('#keyBar [data-tab=pc]')
        js('window.__inputFrames = []')
        size(390, 720)
        wait_until(lambda: js("!document.getElementById('keyBar').hidden && document.querySelectorAll('.kbRow').length === 6"), f'{agent}: no upright layout')
        fits('computer keyboard upright')
        wait_until(lambda: js("""(() => {
          const picture = document.getElementById('screen').getBoundingClientRect();
          return picture.bottom <= document.getElementById('keyBar').getBoundingClientRect().top + 1 && picture.top >= 0;
        })()"""), f'{agent}: the keyboard covers the picture')
        tap(mod('Alt'))
        tap(mod('Alt'))
        tap('#keyBar .kbClose')
        expect('closing', ['+AltLeft', '-AltLeft'])
        if not js("document.getElementById('keyBar').hidden && !document.getElementById('mouseDock').classList.contains('dock-hidden')"):
            raise RuntimeError(f'{agent}: the keyboard did not close')
        tap('#raKeys')
        js("document.getElementById('raBack').click()")
        wait_until(lambda: js("document.body.classList.contains('ra-home') && document.getElementById('keyBar').hidden"), f'{agent}: the keyboard stayed open on the list')
    finally:
        close_cdp_target(cdp, target, sid)
