import { api, readStorage, writeStorage } from './api.js';
import { setAudioOffer } from './codec.js';
import { getDisplayModeVersion, resolveOfferMaxSize, sameOfferMaxSize, viewerMatchTarget } from './display-mode.js';
import { installDisplaySwitcher } from './display-switcher.js';
import { initLanguage, onLanguageChange, t } from './i18n.js';
import { createZoom, createDesktopView } from './zoom.js';
import { installInput } from './input.js';
import { installTransfer } from './transfer.js';
import { installMobileUI } from './mobile-ui.js';
import { installPanels } from './panels.js';
import { $, initOverlay } from './overlay.js';
import { initSession } from './session.js';
import { installLauncher } from './launcher.js';
import { tr } from './launcher-text.js';
import { createWindowMap } from './window-map.js';
import { isSecurityKeys } from './hotkeys.js';
import { createMorph } from './morph.js';

function measureViewerHz() {
  return new Promise((resolve) => {
    let done = false;
    let rafId = 0;
    const finish = (hz) => {
      if (done) return;
      done = true;
      clearTimeout(fallback);
      if (rafId) cancelAnimationFrame(rafId);
      resolve(hz);
    };
    const fallback = setTimeout(() => finish(60), 400);
    const deltas = [];
    let last = null;
    let skipped = 0;
    const step = (now) => {
      rafId = 0;
      if (done) return;
      if (last !== null) {
        const dt = now - last;
        if (dt > 0) {
          if (skipped < 2) skipped++;
          else deltas.push(dt);
        }
      }
      last = now;
      if (deltas.length < 14) {
        rafId = requestAnimationFrame(step);
        return;
      }
      deltas.sort((a, b) => a - b);
      const median = deltas[Math.floor(deltas.length / 2)];
      const hz = median > 0 ? 1000 / median : 60;
      finish(hz >= 110 ? 120 : hz >= 82 ? 90 : 60);
    };
    rafId = requestAnimationFrame(step);
  });
}

const DEFAULTS = {
  dataSaver: false,
  audio: true,
  touch: 'mouse',
  view: 'fit',
  hud: false,
};

startViewer();

function startViewer() {
  initLanguage();
  const codecQuery = new URLSearchParams(location.search).get('codec')?.toLowerCase();
  const debugCodec = codecQuery === 'h264' ? 'H264' : codecQuery === 'h265' ? 'H265' : 'auto';
  document.body.classList.add('view-mode');
  const video = $('screen');
  const touchViewer =
    matchMedia('(pointer: coarse)').matches ||
    (navigator.maxTouchPoints > 0 && matchMedia('(max-width: 1024px)').matches && !matchMedia('(pointer: fine)').matches);
  const phoneViewer = touchViewer && Math.min(screen.width, screen.height) < 600;
  document.body.classList.toggle('touch-mode', touchViewer);
  $('viewer').hidden = false;
  $('viewer').classList.remove('booting');
  const stage = $('stage');
  const toolbar = $('toolbar');
  const panel = $('panel');
  let host, display, prefs, input, panels, transfer, displaySwitcher, session, overlay;
  let hideTimer;
  let viewerHz = 60;
  let probeInFlight = false;
  let reprobeQueued = false;
  let selectionGeneration = 0;
  let launcher;
  let view = null; // { id, release } while one application window is on screen
  const windowMap = createWindowMap();
  const morph = createMorph({ video, stage, viewer: $('viewer') });

  const getHost = () => host;
  const getDisplay = () => display;
  const syncCursorBaked = () => {
    stage.classList.toggle('cursor-baked', !touchViewer && Boolean(display?.cursorBaked));
  };
  const setDisplay = (next) => {
    display = next;
    syncCursorBaked();
    displaySwitcher?.refresh();
    launcher?.refreshBar();
  };
  const getPrefs = () => prefs;
  let swapCtrlCmd = readStorage('localStorage', 'remoteapp.swapCtrlCmd') === '1';
  const getSwapCtrlCmd = () => swapCtrlCmd;
  const setSwapCtrlCmd = (enabled) => {
    swapCtrlCmd = Boolean(enabled);
    writeStorage('localStorage', 'remoteapp.swapCtrlCmd', swapCtrlCmd ? '1' : '0');
    input?.releaseAll?.();
  };
  const getCurrent = () => session?.current;
  const beginSelection = () => ++selectionGeneration;
  const getSelectionGeneration = () => selectionGeneration;
  const isSelectionCurrent = (generation) => generation === selectionGeneration;

  function hostRefreshTier() {
    const rawHost = Number(display?.refreshRate) || 60;
    return rawHost >= 110 ? 120 : rawHost >= 82 ? 90 : 60;
  }
  function streamMode(p = prefs) {
    const dataSaver = Boolean(p?.dataSaver);
    return {
      fps: dataSaver ? 30 : Math.min(hostRefreshTier(), viewerHz),
      ...(host?.supportsQualityMode ? { dataSaver } : { updateBitrate: true, maxBitrateMbps: dataSaver ? 3 : null }),
    };
  }

  let streamQueue = Promise.resolve();

  function enqueueStreamUpdate(cur, run) {
    const next = streamQueue.then(async () => {
      if (getCurrent() !== cur) return;
      await run();
    });
    streamQueue = next.catch(() => {});
    return streamQueue;
  }

  function applyViewerFps() {
    const cur = getCurrent();
    if (!cur?.id || !prefs || cur.switching) return;
    const mode = streamMode(prefs);
    if (cur.fps === mode.fps || cur.pendingFps === mode.fps) return;
    const targetFps = mode.fps;
    cur.pendingFps = targetFps;
    enqueueStreamUpdate(cur, async () => {
      let sentFps = targetFps;
      try {
        if (!cur.id || !prefs || cur.switching) return;
        const latest = streamMode(prefs);
        if (cur.fps === latest.fps) return;
        sentFps = latest.fps;
        cur.pendingFps = sentFps;
        await api('/api/sessions/' + encodeURIComponent(cur.id) + '/stream', 'POST', {
          ...latest,
        });
        if (getCurrent() === cur && prefs && streamMode(prefs).fps === sentFps) cur.fps = sentFps;
      } catch {} finally {
        if (cur.pendingFps === sentFps || cur.pendingFps === targetFps) cur.pendingFps = null;
      }
    });
  }

  function canReprobeViewerHz() {
    return (
      document.visibilityState === 'visible' &&
      Boolean(display && prefs) &&
      !prefs.dataSaver &&
      viewerHz < hostRefreshTier()
    );
  }

  function applyMeasuredHz(hz) {
    if (hz <= viewerHz) return;
    viewerHz = hz;
    if (!display || !prefs) return;
    const prevFps = prefs.fps;
    const nextFps = streamMode(prefs).fps;
    prefs.fps = nextFps;
    refreshBadges();
    if (nextFps !== prevFps) {
      save();
      applyViewerFps();
    }
  }

  function probeViewerHz(startup = false) {
    if (!startup && !canReprobeViewerHz()) return;
    if (probeInFlight) {
      if (!startup) reprobeQueued = true;
      return;
    }
    probeInFlight = true;
    measureViewerHz()
      .then(applyMeasuredHz)
      .finally(() => {
        probeInFlight = false;
        if (reprobeQueued) {
          reprobeQueued = false;
          probeViewerHz();
        }
      });
  }

  function syncViewerRefresh() {
    applyViewerFps();
    probeViewerHz();
  }

  probeViewerHz(true);

  const prefKey = () => 'remoteapp.display.' + display.id;
  function save() {
    if (!display || !prefs) return;
    writeStorage('localStorage', prefKey(), JSON.stringify(Object.fromEntries(Object.entries(prefs).filter(([key]) => key !== 'codec'))));
  }
  const setLabel = (id, text) => {
    const el = $(id);
    const label = el.querySelector('.btnLabel');
    if (label) label.textContent = text;
    else el.textContent = text;
  };

  function refreshBadges() {
    if (!display || !prefs) return;
    const isWin = host?.platform === 'windows';
    const target = viewerMatchTarget(host?.platform, { virtual: isWin && Boolean(display.isVirtual) });
    const curW = isWin ? (display.pixelWidth || display.width) : display.width;
    const curH = isWin ? (display.pixelHeight || display.height) : display.height;
    const mismatch = !phoneViewer && (curW !== target.width || curH !== target.height);
    $('displayMismatchDot').hidden = !mismatch;
    setLabel('qualityButton', prefs.dataSaver ? t('panel.dataSaver') : t('panel.auto'));
    $('qualityButton').title = t('toolbar.streamTitle');
  }

  function restoreStageFocus(expectedEl) {
    if (panel.open || !$('connection').hidden) return;
    const active = document.activeElement;
    if (
      !active ||
      active === document.body ||
      active === document.documentElement ||
      (expectedEl && (active === expectedEl || expectedEl.contains?.(active)))
    ) {
      stage.focus({ preventScroll: true });
    }
  }

  function refreshSound() {
    if (!prefs) return;
    const active = prefs.audio && !video.muted;
    setLabel('sound', t('toolbar.sound'));
    $('sound').setAttribute('aria-pressed', String(active));
    $('sound').title = active ? t('toolbar.mute') : t('toolbar.unmute');
  }

  $('sound').onclick = async () => {
    const activeSession = getCurrent();
    if (!prefs || !activeSession?.id) return;
    const enable = !(prefs.audio && !video.muted);
    prefs.audio = enable;
    save();
    video.muted = !enable;
    refreshSound();
    if (!enable) {
      restoreStageFocus($('sound'));
      return;
    }
    const sound = $('sound');
    sound.title = t('toolbar.sound');
    const playing = video.play().then(() => null, (error) => error);
    try {
      if (!activeSession.audio) {
        sound.disabled = true;
        activeSession.pc.addTransceiver('audio', { direction: 'recvonly' });
        await setAudioOffer(activeSession.pc);
        const answer = await api('/api/sessions/' + encodeURIComponent(activeSession.id) + '/audio', 'POST', {
          sdp: activeSession.pc.localDescription.sdp,
        });
        if (getCurrent() !== activeSession) return;
        await activeSession.pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
        activeSession.audio = true;
      }
      const playbackError = await playing;
      if (playbackError) throw playbackError;
    } catch (error) {
      if (getCurrent() !== activeSession) return;
      video.muted = true;
      prefs.audio = false;
      save();
      refreshSound();
      sound.title = t('toolbar.unmute');
    } finally {
      if (getCurrent() === activeSession) sound.disabled = false;
      restoreStageFocus(sound);
    }
  };

  // Hide the toolbar fullscreen toggle in macOS standalone --app= windows; keep it on Windows.
  const isMacClient = /Mac/i.test(navigator.platform || navigator.userAgent) && !/iPhone|iPad|iPod/i.test(navigator.userAgent);
  const isMacStandalone = () =>
    isMacClient &&
    window.matchMedia('(display-mode: standalone), (display-mode: minimal-ui), (display-mode: window-controls-overlay)').matches;
  const isOsFullscreen = () =>
    !document.fullscreenElement &&
    (window.matchMedia('(display-mode: fullscreen)').matches ||
      (window.innerWidth >= screen.width - 2 && window.innerHeight >= screen.availHeight - 2));
  const syncFullscreenButton = () => {
    const active = Boolean(document.fullscreenElement);
    const hideFull = !document.fullscreenEnabled || isMacStandalone() || (!active && isOsFullscreen());
    setLabel('full', active ? t('toolbar.exitFullscreen') : t('toolbar.fullscreen'));
    $('full').dataset.fullscreen = String(active);
    $('full').hidden = hideFull;
    const prev = $('full').previousElementSibling;
    if (prev?.classList.contains('divider')) prev.hidden = hideFull;
  };
  document.addEventListener('fullscreenchange', () => {
    const active = Boolean(document.fullscreenElement);
    syncFullscreenButton();
    // A computer's picture is wide, so full screen turns it even while the phone keeps its own rotation locked. iPhones cannot.
    if (active && phoneViewer && video.videoWidth > video.videoHeight) screen.orientation?.lock?.('landscape').catch(() => {});
    refreshBadges();
    if (active) navigator.keyboard?.lock?.()?.catch?.(() => {});
    else {
      navigator.keyboard?.unlock?.();
      input?.releaseAll?.();
    }
  });
  const onViewportChange = () => {
    syncFullscreenButton();
    refreshBadges();
  };
  window.addEventListener('resize', onViewportChange);
  screen?.orientation?.addEventListener?.('change', onViewportChange);
  syncFullscreenButton();
  $('full').onclick = async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (!isMacStandalone() && !isOsFullscreen()) await document.documentElement.requestFullscreen(); // the tab bar is outside the viewer
    stage.focus({ preventScroll: true });
  };

  let hasPlayedFirstFrame = false;
  let initialHideUntil = 0;
  let toolbarPinned = readStorage('localStorage', 'remoteapp.pinBar') === '1';
  // Only full screen has a pin. Elsewhere the bar always stays, and on a phone the tools must fold away again.
  const staysOpen = () => toolbarPinned && document.body.classList.contains('ra-full');
  function refreshPin() {
    const btn = $('pinBarButton');
    btn.setAttribute('aria-pressed', String(toolbarPinned));
    btn.title = toolbarPinned ? t('toolbar.unpinTitle') : t('toolbar.pinTitle');
    if (staysOpen()) {
      clearTimeout(hideTimer);
      toolbar.classList.remove('collapsed');
      $('revealBar').classList.remove('visible');
    } else {
      scheduleHide();
    }
  }
  $('pinBarButton').onclick = () => {
    toolbarPinned = !toolbarPinned;
    writeStorage('localStorage', 'remoteapp.pinBar', toolbarPinned ? '1' : '0');
    refreshPin();
    restoreStageFocus($('pinBarButton'));
  };
  function reveal(delay = 2400) {
    toolbar.classList.remove('collapsed');
    $('revealBar').classList.remove('visible');
    scheduleHide(delay);
  }
  function canCollapse() {
    return hasPlayedFirstFrame && !staysOpen() && !panel.open && $('connection').hidden &&
      !$('viewer').classList.contains('bar-dragging');
  }
  function collapse() {
    clearTimeout(hideTimer);
    if (!canCollapse()) return;
    toolbar.classList.add('collapsed');
    $('revealBar').classList.add('visible');
  }
  function scheduleHide(delay = 2400) {
    clearTimeout(hideTimer);
    if (!canCollapse()) return;
    const baseMs = typeof delay === 'number' ? delay : 2400;
    const waitMs = Math.max(baseMs, initialHideUntil - performance.now());
    hideTimer = setTimeout(() => {
      if (staysOpen() || toolbar.matches(':focus-within') || panel.open) return;
      collapse();
    }, waitMs);
  }
  refreshPin();

  function showNoDisplay(status) {
    const message = status.desktopSessionUnavailable
      ? t(status.runningAsRoot ? 'conn.desktopRoot' : 'conn.desktopUnavailable')
      : t('conn.noDisplay');
    overlay.showConnection(message, true);
    $('addVirtualButton').hidden = status.virtualDisplays === false;
  }

  async function load() {
    const generation = beginSelection();
    panels?.closePanel();
    session.stopSession();
    display = null;
    syncCursorBaked();
    displaySwitcher?.refresh();
    prefs = null;
    session.setSuppressAutoReconnect(true);
    try {
      const status = await api('/api/status');
      if (!isSelectionCurrent(generation)) return;
      host = status;
      if (overlay.completedUpdateVersion && status.update?.current !== overlay.completedUpdateVersion) {
        overlay.clearCompletedUpdateVersion();
      }
      overlay.receiveHostUpdate(host.update);
      if (overlay.hostUpdating) return;
      if (host.sessionLocked) { overlay.showLocked(); return; }
      if (host.sameDevice) {
        launcher.setStatus(host);
        return;
      }
      // Someone who comes back, also from another device, finds it as it was.
      if (!privacyWanted) privacyWanted = privacyShown = host.privacyScreen === 'on';
      launcher.setStatus(host);
      const routeID =
        location.pathname.split('/')[1] === 'display'
          ? decodeURIComponent(location.pathname.split('/')[2] || '')
          : null;
      const id = routeID ?? readStorage('localStorage', 'remoteapp.lastDisplay');
      let next = host.displays.find((d) => d.id === id);
      const fellBackFromRoute = Boolean(routeID && !next);
      next ??= host.displays.find((d) => d.primary) || host.displays[0];
      if (!host.screenRecording && host.platform === 'macos') {
        launcher.fail('noScreen');
        throw new Error(t('conn.needScreenPerm'));
      }
      if (!next) {
        if (routeID === null) launcher.fail('noScreen', host.virtualDisplays !== false);
        else launcher.openDesktop();
        showNoDisplay(host);
        return;
      }
      if (fellBackFromRoute) {
        history.replaceState(null, '', '/display/' + encodeURIComponent(next.id));
      }
      if (routeID) launcher.openDesktop();
      await selectDisplay(next, false, generation);
    } catch (error) {
      if (!isSelectionCurrent(generation)) return;
      if (error.status === 401 || error.authRequired) {
        launcher.pair();
        return;
      }
      if (!host) launcher.fail('unreachable');
      const isPrereq = error.message === t('conn.needScreenPerm') || error.message === t('conn.displayGone');
      if (isPrereq) overlay.showConnection(error.message, true);
      else overlay.showConnection(t('conn.failed'), true, { context: 'Web Viewer status', error: error.detail || error.message || String(error) });
    }
  }

  /** Every change of the desktop display passes here, so this is where the picture changes over softly. */
  async function selectDisplay(next, ...rest) {
    const live = display && getCurrent()?.id && !launcher.isHome() && !view;
    if (live && (next.id !== display.id || !sameSize(next, display))) morph.start();
    try {
      await switchToDisplay(next, ...rest);
    } finally {
      morph.finish(display);
    }
  }

  async function switchToDisplay(next, push, generation = beginSelection(), matchViewer = true) {
    if (!isSelectionCurrent(generation)) return;
    const isWin = host.platform === 'windows';
    // By role: the id of a virtual display changes when its driver loads a new size.
    const modeOf = (body) => api('/api/displays/virtual/mode', 'POST', { ...body, sessionID: getCurrent()?.id });
    if (matchViewer && isWin) {
      // A follow request on its way would otherwise give the virtual display its role back after this.
      const following = followingRoom;
      await following;
      if (!isSelectionCurrent(generation)) return;
      const virtual = host.displays.find((item) => item.isVirtual);
      try {
        if (!next.isVirtual) {
          // The icons and new windows belong on the display in view, so the virtual one hands its role back.
          if (virtual && (virtual.primary || following)) await modeOf({ primary: false });
        } else if (!launcher.isHome()) { // on the app list the room is not known yet; followRoom() matches it later
          const target = phoneViewer ? {} : viewerMatchTarget('windows', { virtual: true });
          if (!phoneViewer) roomTarget = target;
          if (!next.primary || (!phoneViewer && !sameSize(next, target))) next = await modeOf({ ...target, primary: true });
        }
      } catch {
        // Keep the current mode if the host cannot apply this one, and try again at the next size.
        if (next.isVirtual) roomTarget = sizeOf(next);
      }
    } else if (next.isVirtual && matchViewer && !phoneViewer) {
      const target = viewerMatchTarget(host.platform, { virtual: true });
      const curHiDPI = (next.pixelWidth || next.width) > next.width;
      if (next.width !== target.width || next.height !== target.height || curHiDPI !== target.hiDPI) {
        try {
          next = await api('/api/displays/' + encodeURIComponent(next.id) + '/mode', 'POST', target);
        } catch {
          // Keep current virtual mode if the host cannot apply this geometry.
        }
      }
    }
    if (!isSelectionCurrent(generation)) return;
    const prevSession = getCurrent();
    const prevCodec = prefs?.codec;
    display = next;
    syncCursorBaked();
    let saved = {};
    try {
      const parsed = JSON.parse(readStorage('localStorage', prefKey()) || '{}');
      if (parsed && typeof parsed === 'object') saved = parsed;
    } catch {}
    prefs = Object.fromEntries(Object.entries(DEFAULTS).map(([key, value]) => [key, saved[key] ?? value]));
    if (saved.dataSaver === undefined) {
      const oldBitrate = String(saved.maxBitrate ?? '');
      prefs.dataSaver = oldBitrate === '1' || oldBitrate === '6' || (typeof saved.fps === 'number' && saved.fps <= 30);
    } else {
      prefs.dataSaver = Boolean(prefs.dataSaver);
    }
    prefs.codec = debugCodec;
    prefs.fps = streamMode(prefs).fps;
    const hostCodecs = Array.isArray(host.codecs) ? host.codecs : [];
    if (prefs.codec !== 'auto' && !hostCodecs.includes(prefs.codec)) prefs.codec = 'auto';
    save();
    writeStorage('localStorage', 'remoteapp.lastDisplay', display.id);
    const path = '/display/' + encodeURIComponent(display.id) + location.search;
    if (launcher.isHome() || view) { /* the address stays on the launcher */ }
    else if (push) history.pushState(null, '', path);
    else if (location.pathname !== path) history.replaceState(null, '', path);
    document.title =
      host.displays.length > 1
        ? host.name + ' · ' + display.name + ' · RemoteApp'
        : host.name + ' · RemoteApp';
    if (!touchViewer) zoom.setViewMode(prefs.view);
    setLabel('displayButton', display.name);
    $('displayButton').title = t('toolbar.displayTitle');
    displaySwitcher?.refresh();
    refreshBadges();
    refreshTouchMode();
    refreshSound();
    overlay.resetWeakNetworkDetector();
    overlay.refreshHud();
    const canSeamlessSwitch = () =>
      prevSession?.id &&
      getCurrent() === prevSession &&
      prevSession.pc?.connectionState === 'connected' &&
      !overlay.hostUpdating &&
      prevCodec === prefs.codec &&
      !session.hdrChanged() &&
      !(prefs.audio && !prevSession.audio) &&
      sameOfferMaxSize(prevSession.offerMaxSize, resolveOfferMaxSize(touchViewer, display, Boolean(prefs.dataSaver)));
    if (canSeamlessSwitch()) {
      try {
        while (prevSession.switching) {
          await prevSession.switching;
          if (!isSelectionCurrent(generation) || getCurrent() !== prevSession) return;
        }
        await streamQueue;
        if (!isSelectionCurrent(generation) || getCurrent() !== prevSession) return;
        if (canSeamlessSwitch()) {
          const mode = streamMode(prefs);
          const switchReq = api('/api/sessions/' + encodeURIComponent(prevSession.id) + '/display', 'POST', {
            displayId: display.id,
            ...mode,
            showCursor: touchViewer && prefs.touch === 'touch',
          });
          prevSession.switching = switchReq.catch(() => {});
          try {
            await switchReq;
          } finally {
            if (prevSession.switching) prevSession.switching = null;
          }
          if (!isSelectionCurrent(generation) || getCurrent() !== prevSession) return;
          prevSession.fps = mode.fps;
          applyViewerFps();
          overlay.refreshHud();
          session.claimTab(display.id);
          if (overlay.clearPlaybackResume?.() || prevSession.isPlaybackBlocked?.()) {
            overlay.showConnection(host?.name ? t('conn.connectingTo', { name: host.name }) : t('conn.connecting'), false);
            overlay.startSlowConnectDiag(prevSession);
          }
          prevSession.applyAudio?.();
          prevSession.sendRaw?.('request-keyframe');
          return;
        }
      } catch {
        if (!isSelectionCurrent(generation)) return;
      }
    }
    session.stopSession();
    await session.connect();
  }

  function createDisplayConfigHandler(activeSession) {
    return async () => {
      if (getCurrent() !== activeSession) return;
      const gen = selectionGeneration;
      try {
        const status = await api('/api/status');
        if (getCurrent() !== activeSession || !isSelectionCurrent(gen)) return;
        host = status;
        if (launcher.isHome() || view) {
          if (view) await showView();
          return;
        }
        const next = display ? status.displays.find((d) => d.id === display.id) : null;
        if (next) {
          await selectDisplay(next, false, beginSelection(), false);
        } else {
          const fallback = status.displays.find((d) => d.primary) || status.displays[0];
          if (fallback) {
            history.replaceState(null, '', '/display/' + encodeURIComponent(fallback.id));
            await selectDisplay(fallback, false, beginSelection(), false);
          } else {
            panels?.closePanel();
            session.stopSession();
            display = null;
            syncCursorBaked();
            displaySwitcher?.refresh();
            prefs = null;
            session.setSuppressAutoReconnect(true);
            showNoDisplay(status);
          }
        }
      } catch (err) {
        if (getCurrent() === activeSession && isSelectionCurrent(gen)) {
          overlay.showConnection(t('conn.failed'), true, { context: 'Display refresh', error: err.detail || err.message || String(err) });
        }
      }
    };
  }

  const sessionPath = (cur, sub) => '/api/sessions/' + encodeURIComponent(cur.id) + sub;

  /** Point the running session at `view`, or at the whole desktop when it is null. One round trip. */
  async function showView() {
    const cur = getCurrent();
    const wanted = view;
    if (!cur?.id || !display || !prefs) return;
    while (cur.switching) await cur.switching;
    if (cur !== getCurrent() || wanted !== view || launcher.isHome()) return;
    const mode = streamMode(prefs);
    const target = wanted?.id || display.id;
    const request = api(sessionPath(cur, '/display'), 'POST', {
      displayId: target,
      fps: mode.fps,
      maxBitrateMbps: mode.maxBitrateMbps,
      updateBitrate: true,
      showCursor: touchViewer && prefs.touch === 'touch',
    });
    const settled = request.catch(() => {});
    cur.switching = settled;
    // Paused hosts send nothing, so the next frame that reaches the screen is the new window.
    let answered = false;
    const onFrame = () => {
      if (view !== wanted || getCurrent() !== cur || launcher.isHome()) return;
      if (cur.wasPaused || answered) return finish();
      video.requestVideoFrameCallback?.(onFrame);
    };
    const finish = () => {
      wanted?.release?.();
      desktopRelease?.();
      desktopRelease = null;
    };
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(onFrame);
    try {
      const rect = await request;
      if (view !== wanted || getCurrent() !== cur) return;
      // The new picture may have overtaken this answer; on a still window no other would follow.
      if (!cur.wasPaused) cur.sendRaw?.('request-keyframe');
      cur.wasPaused = false;
      answered = true;
      windowMap.set(wanted ? rect : null);
      const actual = wanted && host.displays.find((d) => d.id === rect.displayId);
      if (actual) setDisplay(actual);
      if (!video.requestVideoFrameCallback) setTimeout(finish, 400);
      cur.armFirstFrameWatchdog?.();
      cur.applyAudio?.();
    } catch (error) {
      if (view !== wanted || getCurrent() !== cur) return;
      if (error.code === 'window-closed') launcher.windowClosed(target);
      else session.connect();
    } finally {
      if (cur.switching === settled) cur.switching = null;
    }
  }

  /**
   * A virtual display on the host with the resolution and sharpness of this screen. A desktop view moves to it;
   * a single window is placed on it, which is what makes small text sharp when the real display is not.
   */
  async function fitScreen() {
    const wanted = view;
    host = await api('/api/status');
    const target = viewerMatchTarget(host.platform, { virtual: true });
    let next = host.displays.find((item) => item.isVirtual);
    if (!wanted) {
      next ??= await api('/api/displays', 'POST', target);
      await selectDisplay(next, false);
    } else {
      if (next) await api('/api/displays/' + encodeURIComponent(next.id) + '/mode', 'POST', target);
      else next = await api('/api/displays', 'POST', target);
      const room = stage.getBoundingClientRect();
      await api('/api/apps/place', 'POST', { id: wanted.id, displayId: next.id, width: Math.round(room.width), height: Math.round(room.height) });
    }
    await settle(wanted);
  }

  let roomTarget = null; // the size last asked for; another one was chosen by hand and is left alone
  let roomTimer;
  let followingRoom = null; // the request that is on its way
  let modeBusy = false; // the person changes the resolution in the panel
  const sizeOf = (item) => ({ width: item.pixelWidth, height: item.pixelHeight });
  const sameSize = (item, size) => item.pixelWidth === size.width && item.pixelHeight === size.height;

  /**
   * Keep a fitted Windows desktop at the size of the picture area, also after the window changes its size, and as the
   * primary display: that is where Windows puts the icons and new windows. The host takes the role back between sessions.
   */
  function followRoomSoon() {
    clearTimeout(roomTimer);
    roomTimer = setTimeout(followRoom, 600);
  }

  function followRoom() {
    if (followingRoom || modeBusy || $('raFit').disabled) return followRoomSoon();
    followingRoom = matchRoom().finally(() => { followingRoom = null; });
  }

  async function matchRoom() {
    const wanted = () => host?.platform === 'windows' && !launcher.isHome() && !view && display?.isVirtual && prefs;
    if (!wanted()) return;
    let before;
    const version = getDisplayModeVersion();
    const generation = selectionGeneration;
    const stale = () => !isSelectionCurrent(generation) || !wanted();
    try {
      const status = await api('/api/status');
      const now = status.displays.find((item) => item.isVirtual);
      if (stale() || !now) return;
      if (modeBusy || version !== getDisplayModeVersion()) return followRoomSoon();
      const target = viewerMatchTarget('windows', { virtual: true });
      const follows = !touchViewer && (!roomTarget || sameSize(now, roomTarget) || sameSize(now, target));
      if (follows) {
        before = sizeOf(now);
        roomTarget = target;
      }
      if (now.primary && (!follows || sameSize(now, target))) return;
      if (follows && !sameSize(now, target)) morph.start();
      const updated = await api('/api/displays/virtual/mode', 'POST',
        { ...(follows ? target : {}), primary: true, sessionID: getCurrent()?.id });
      if (stale()) return;
      host = { ...status, displays: status.displays.map((item) => (item.isVirtual ? updated : { ...item, primary: item.primary && !updated.primary })) };
      setDisplay(updated);
      refreshBadges();
      if (!touchViewer) zoom.setViewMode(prefs.view);
      const state = getCurrent()?.pc?.connectionState;
      if (updated.reconnectRequired || !getCurrent()?.id || ['failed', 'disconnected', 'closed'].includes(state)) await session.connect();
    } catch {
      // The picture stays usable as it is, and the next size gets another try.
      if (before) roomTarget = before;
    } finally {
      morph.finish(display);
    }
  }

  async function softly(change) {
    morph.start();
    let shown;
    try {
      await change();
      shown = view ? stage.getBoundingClientRect() : display;
    } finally {
      morph.finish(shown);
    }
  }

  /** Back to the real display. Without the virtual one the system returns its windows by itself. */
  async function unfitScreen() {
    const wanted = view;
    host = await api('/api/status');
    const main = host.displays.find((item) => !item.isVirtual);
    const virtual = host.displays.find((item) => item.isVirtual);
    if (!main || !virtual) return;
    if (wanted) await api('/api/apps/place', 'POST', { id: wanted.id, displayId: main.id });
    else await selectDisplay(main, false);
    await settle(wanted);
    await api('/api/displays/' + encodeURIComponent(virtual.id), 'DELETE');
    await settle(wanted);
  }

  async function settle(wanted) {
    host = await api('/api/status');
    if (view !== wanted) return;
    if (wanted) await showView();
    else {
      const fresh = host.displays.find((item) => item.id === display?.id);
      if (fresh) setDisplay(fresh);
    }
    displaySwitcher?.refresh();
  }

  let desktopRelease = null;
  function openView(item, release) {
    view = item.windowId ? { id: item.windowId, release } : null;
    desktopRelease = view ? null : release;
    windowMap.set(null);
    session.setSuppressAutoReconnect(false);
    const cur = getCurrent();
    if (cur?.id) showView();
    else if (!cur && display) session.connect();
    if (!view) followRoomSoon();
  }

  function pauseView() {
    closeKeyboard();
    view = null;
    desktopRelease = null;
    windowMap.set(null);
    input?.releaseAll?.();
    const cur = getCurrent();
    if (!cur?.id) return;
    cur.wasPaused = true;
    api(sessionPath(cur, '/stream'), 'POST', { paused: true }).catch(() => {});
  }

  /**
   * The cover over the screens of the host. The host ends it together with the connection, so a new connection of
   * this page asks for it again.
   */
  let privacyWanted = false;
  let privacyShown = false;
  const PRIVACY_ERRORS = { 'screen-locked': 'privacyLocked', 'privacy-unsupported': 'privacyUnsupported', 'privacy-permission': 'privacyPermission' };
  function showPrivacy(on) {
    privacyShown = on;
    launcher.refreshBar();
  }
  async function setPrivacy(on, again = false) {
    const cur = getCurrent();
    if (!cur?.id) return;
    privacyWanted = on;
    try {
      const { partial } = await api(sessionPath(cur, '/privacy'), 'POST', { on });
      showPrivacy(on);
      if (!again) launcher.toast(tr(!on ? 'privacyOff' : partial ? 'privacyPartial' : 'privacyOn'));
    } catch (error) {
      if (cur !== getCurrent()) return; // the next connection asks again
      if (on) privacyWanted = false;
      if (on) showPrivacy(false);
      launcher.toast(again ? tr('privacyEnded') : PRIVACY_ERRORS[error.code] ? tr(PRIVACY_ERRORS[error.code]) : on ? [tr('privacyFail'), error.detail || error.message].filter(Boolean).join(': ') : error.message);
    }
  }

  function leaveWindow(then) {
    view = null;
    windowMap.set(null);
    return then();
  }

  session = initSession({
    getOfferFps: hostRefreshTier,
    touchViewer,
    getHost,
    getDisplay,
    getPrefs,
    refreshSound,
    scheduleHide,
    onFirstFrame: () => {
      if (!view) { // a desktop opened by its address starts live, without a switch
        desktopRelease?.();
        desktopRelease = null;
      }
      if (!hasPlayedFirstFrame) {
        hasPlayedFirstFrame = true;
        initialHideUntil = performance.now() + 2800;
        collapse(); // the launcher bar opens the tools on demand
      } else {
        scheduleHide();
      }
    },
    onVideoPlaying: syncViewerRefresh,
    onDisplayChange: createDisplayConfigHandler,
    onSessionReady: () => {
      if (privacyWanted) setPrivacy(true, true);
      applyViewerFps();
      if (!launcher.isHome() && (view || getCurrent()?.offeredPaused)) showView();
      followRoomSoon();
    },
    startPaused: () => launcher.isHome() || Boolean(view),
    isIdle: () => launcher.isHome(),
    onHostText: (text) => {
      if (text.startsWith('window-rect:')) {
        const rect = JSON.parse(text.slice(12));
        if (view?.id === rect.id) {
          windowMap.set(rect);
          const actual = host.displays.find((item) => item.id === rect.displayId);
          if (actual && actual !== display) setDisplay(actual);
        }
        return true;
      }
      if (text === 'screen-locked' || text === 'screen-unlocked') {
        launcher.screenLocked(text === 'screen-locked');
        return true;
      }
      if (text === 'privacy-off') {
        privacyWanted = false;
        showPrivacy(false);
        launcher.toast(tr('privacyEnded'));
        return true;
      }
      if (text.startsWith('window-closed:')) {
        launcher.windowClosed(text.slice(14));
        return true;
      }
      return false;
    },
    getInput: () => input,
    getTransfer: () => transfer,
    getOverlay: () => overlay,
  });
  overlay = initOverlay({
    showAuth: () => launcher.pair(),
    getHost,
    getPrefs,
    getPanels: () => panels,
    getTransfer: () => transfer,
    session,
    reveal,
    load,
  });

  $('revealBar').onclick = (e) => {
    reveal(touchViewer ? 6000 : undefined);
    if (e?.detail > 0) restoreStageFocus($('revealBar'));
  };
  $('switchDirection').onclick = () => session.connect(true);
  $('keepDirection').onclick = () => overlay.showConnection(t('conn.kept'), true);
  $('reconnect').onclick = load;
  $('dataSaverButton').onclick = () => {
    if (overlay.hostUpdating || !display || !prefs) return;
    session.resetStartupRecovery();
    prefs.dataSaver = true;
    prefs.fps = streamMode(prefs).fps;
    save();
    refreshBadges();
    session.connect();
  };
  $('fallbackH264Button').onclick = () => {
    if (overlay.hostUpdating || !display || !prefs) return;
    session.resetStartupRecovery();
    session.resetHevcAutoFallback();
    prefs.codec = 'H264';
    save();
    refreshBadges();
    session.connect();
  };
  $('addVirtualButton').onclick = async () => {
    const button = $('addVirtualButton');
    button.disabled = true;
    const generation = beginSelection();
    try {
      const created = await api('/api/displays', 'POST', viewerMatchTarget(host?.platform, { virtual: true }));
      await selectDisplay(created, true, generation);
    } catch (error) {
      if (!isSelectionCurrent(generation)) return;
      if (error.code === 'vdd-not-installed') overlay.showConnection(error.message, true);
      else overlay.showConnection(t('conn.failed'), true, { context: 'Add virtual display', error: error.detail || error.message || String(error) });
      button.hidden = false;
    } finally {
      button.disabled = false;
    }
  };
  // In full screen the bar with the tabs and the tools comes and goes, from the handle at the top.
  let hoverTimer;
  $('revealBar').onpointerenter = (event) => {
    if (event.pointerType !== 'mouse' || event.buttons) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(reveal, 140);
  };
  $('revealBar').onpointerleave = () => clearTimeout(hoverTimer);
  $('raBar').onpointerenter = () => clearTimeout(hideTimer);
  $('raBar').onpointerleave = (event) => scheduleHide(event.pointerType === 'mouse' ? 900 : 4000);
  toolbar.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    if (panel.open) panels.closePanel(); // the launcher keeps its keys, so the page does not see this one
    else {
      stage.focus({ preventScroll: true });
      collapse();
    }
  });
  stage.addEventListener('pointerdown', () => {
    if (!toolbar.classList.contains('collapsed') && !panel.open) collapse();
  });

  launcher = installLauncher({
    openView,
    goHome: pauseView,
    reload: () => load(),
    getDataSaver: () => Boolean(prefs?.dataSaver),
    setDataSaver: (on) => {
      if (!prefs || prefs.dataSaver === on) return;
      prefs.dataSaver = on;
      prefs.fps = streamMode(prefs).fps;
      save();
      refreshBadges();
      session.connect();
    },
    revealTools: () => {
      if (toolbar.classList.contains('collapsed')) reveal(6000);
      else collapse();
    },
    setPrivacy,
    isPrivate: () => privacyShown,
    fitScreen: () => softly(fitScreen),
    unfitScreen: () => softly(unfitScreen),
    isFitted: () => Boolean(display?.isVirtual),
    onFullScreen: () => {
      reveal(3000);
      // The room for the picture is only known now, so a virtual display is matched again.
      // followRoom() does this for a Windows desktop.
      if (display?.isVirtual && (view || host?.platform !== 'windows')) setTimeout(() => softly(fitScreen).catch(() => {}), 500);
    },
    onLeaveFullScreen: collapse,
    showKeyboard: () => {
      collapse(); // the tools would cover the keys
      $('dockKeyboard').click();
    },
    sendHotkey: ({ keys }) => {
      if (isSecurityKeys(keys, host?.platform)) input.sendSas();
      else input.keyCombo(keys.slice(0, -1), keys.at(-1));
    },
    getTouch: () => (prefs?.touch === 'direct' ? 'direct' : 'mouse'),
    setTouch: (way) => way !== (prefs?.touch === 'direct' ? 'direct' : 'mouse') && $('mouseButton').click(),
    getStats: async () => {
      const pc = getCurrent()?.pc;
      if (pc?.connectionState !== 'connected') return null;
      const stats = { rtt: null, bytes: 0 };
      for (const item of (await pc.getStats()).values()) {
        if (item.type === 'candidate-pair' && item.nominated && item.currentRoundTripTime != null) stats.rtt = Math.round(item.currentRoundTripTime * 1000);
        if (item.type === 'transport') stats.bytes += item.bytesReceived || 0;
      }
      return stats;
    },
  });
  const zoom = touchViewer ? createZoom(stage, video) : createDesktopView(stage, video, $('desktopExtent'), () => (
    display && display.width > 0 ? display.pixelWidth / display.width : 1
  ));
  new ResizeObserver(followRoomSoon).observe(stage);
  transfer = installTransfer({
    stage,
    zoom,
    getCurrent,
    getDisplay,
    mapPoint: windowMap.point,
    getHostName: () => host?.name || 'host',
    restoreStageFocus,
  });
  input = installInput({
    zoom,
    touchViewer,
    stage,
    touchCursor: $('touchCursor'),
    softKeyboard: $('softKeyboard'),
    mode: () => (prefs?.touch === 'direct' ? 'direct' : 'mouse'),
    getHost,
    getSwapCtrlCmd,
    send: (data) => (launcher.isHome() ? false : getCurrent()?.sendInput(windowMap.event(data)) ?? false),
    cancelPending: () => getCurrent()?.sendInput.cancelPending?.(),
    onBeforePaste: transfer.syncClipboardBeforePaste,
    onRemoteClipboardAction: transfer.noteRemoteClipboardAction,
  });
  panels = installPanels({
    panel,
    toolbar,
    zoom,
    touchViewer,
    input,
    getHost,
    setHost: (next) => {
      host = next;
      displaySwitcher?.refresh();
    },
    getDisplay,
    setDisplay,
    getPrefs,
    getSwapCtrlCmd,
    setSwapCtrlCmd,
    getCurrent,
    save,
    streamMode,
    enqueueStreamUpdate,
    selectDisplay,
    beginSelection,
    getSelectionGeneration,
    isSelectionCurrent,
    connect: session.connect,
    onModeBusy: (busy) => {
      modeBusy = busy;
      if (busy) morph.start();
      else morph.finish(display);
    },
    hdrChanged: session.hdrChanged,
    onHdrChange: session.onHdrChange,
    load,
    refreshBadges,
    refreshHud: overlay.refreshHud,
    onDataSaverDisabled: syncViewerRefresh,
    subscribeRtcStats: overlay.subscribeRtcStats,
    copyQuality: overlay.copyQuality,
    getLatestRtcStats: overlay.getLatestRtcStats,
    scheduleHide,
    clearHideTimer: () => clearTimeout(hideTimer),
    onHostUpdate: overlay.receiveHostUpdate,
    showToast: (msg, ms) => transfer.showToast(msg, ms),
    restoreStageFocus,
  });
  displaySwitcher = installDisplaySwitcher({
    toolbar,
    container: $('displaySwitcher'),
    items: $('displaySwitcherItems'),
    moreButton: $('displayMoreButton'),
    getHost,
    getDisplay,
    phoneViewer,
    onSelectDisplay: (nextDisplay) => leaveWindow(() => selectDisplay(nextDisplay, true)),
    onOpenPanel: (trigger) => panels.openDisplayPanel(trigger),
    onClosePanel: () => panels.closePanel(),
    restoreStageFocus,
    getMoreLabel: () => t('toolbar.displayTitle'),
  });
  const { refreshTouchMode, closeKeyboard } = installMobileUI({
    touchViewer,
    zoom,
    input,
    getHost,
    getPrefs,
    save,
    closePanel: panels.closePanel,
    restoreStageFocus,
  });

  window.addEventListener('popstate', () => {
    // Display addresses have their own history entries; every other step back leads to the app list.
    if (launcher.isHome() || location.pathname.startsWith('/display/')) load();
    else launcher.showHome();
  });
  window.addEventListener('pagehide', () => {
    beginSelection();
    session.retireOnPageHide();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) load();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncViewerRefresh();
  });
  onLanguageChange(() => {
    if (display) {
      setLabel('displayButton', display.name);
      $('displayButton').title = t('toolbar.displayTitle');
    }
    displaySwitcher?.refresh();
    refreshBadges();
    if (prefs) refreshSound();
    refreshPin();
    const activeFS = Boolean(document.fullscreenElement);
    setLabel('full', activeFS ? t('toolbar.exitFullscreen') : t('toolbar.fullscreen'));
    if (panel.open) panels.closePanel();
  });
  load();
}
