/**
 * Runs inside the page of a computer, which that computer serves itself. It works with computers that know nothing
 * of the app, so it only reads the page and presses its buttons. The start page's file home.js lists the messages.
 */
(() => {
  if (window.raShell || !document.getElementById('ra')) return;
  const zh = /^zh/i.test(navigator.language);
  const $ = (id) => document.getElementById(id);
  const post = (type, more) => window.RemoteAppShell?.post(JSON.stringify({ type, ...more }));
  const SYSTEMS = ['macOS', 'Windows', 'Linux'];

  // The list of computers belongs to the app. Its button stands in front of the computers the page shows.
  const home = document.createElement('button');
  home.type = 'button';
  home.className = 'nav';
  home.id = 'raShellHome';
  const label = zh ? '我的电脑' : 'My computers';
  home.setAttribute('aria-label', label);
  home.innerHTML = '<i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12H4.500M11 5l-7 7 7 7"/></svg></i><span></span>';
  home.lastChild.textContent = label;
  home.onclick = () => post('home');
  $('raDevices')?.before(home);
  $('raAdd')?.addEventListener('click', (event) => {
    event.stopImmediatePropagation();
    post('add');
  }, true);

  // A page without HTTPS gets no clipboard from the browser, so copying between phone and computer goes through the app.
  if (window.RemoteAppShell?.paste) {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      readText: async () => window.RemoteAppShell.paste(),
      writeText: async (text) => post('copy', { text: String(text) }),
    } });
  }

  // Computers up to version 0.3.14 draw their dialogs half outside a phone.
  document.head.append(Object.assign(document.createElement('style'), { textContent: '.ra dialog{transform:none}' }));

  // Their field for the name of a hotkey refuses every key but Enter, so nothing could be deleted.
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.target.matches?.('.kbDraft input')) event.stopImmediatePropagation();
  }, true);

  // Without a touch screen in front, one click only selects there. In the app one press opens, with a finger or a mouse.
  for (const type of ['click', 'dblclick']) window.addEventListener(type, (event) => {
    const item = event.target.closest?.('[data-key]');
    if (!item?.raOpen) return;
    event.stopPropagation();
    if (type === 'click' && event.detail < 2) item.raOpen(); // who still double-clicks must not start an app twice
  }, true);

  // The size of the picture may become known, or change, only in full screen. Then the app asks wide() again.
  document.addEventListener('resize', (event) => {
    if (document.fullscreenElement && event.target === $('screen')) post('turn');
  }, true);

  let told = '';
  function tell() {
    const probe = document.createElement('span');
    probe.style.color = 'var(--solid)';
    document.body.append(probe);
    const { color } = getComputedStyle(probe);
    probe.remove();
    // The page names a system only after the computer has let this phone in.
    const words = [...($('raMeta')?.children || [])].map((node) => node.textContent);
    const signedIn = $('raMeta')?.querySelector('em') && !$('raBody')?.querySelector('.pw');
    const os = (signedIn && SYSTEMS.find((name) => words.includes(name))) || '';
    let look = '';
    try {
      look = localStorage.getItem('remoteapp.skin') || '';
    } catch {}
    const now = { open: document.body.classList.contains('ra-open'), color, look, url: location.origin, name: os && $('raName').textContent, os };
    if (JSON.stringify(now) === told) return;
    told = JSON.stringify(now);
    post('page', now);
  }
  let queued = false;
  const later = () => {
    if (queued) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      tell();
    }, 150);
  };
  const watch = (node, options) => node && new MutationObserver((records) => records.some((record) => record.target !== document.body || record.type === 'attributes') && later()).observe(node, options);
  watch(document.body, { attributes: true, attributeFilter: ['class'] });
  watch(document.documentElement, { attributes: true, attributeFilter: ['data-skin'] });
  watch($('raMeta'), { childList: true });
  tell();

  window.raShell = {
    /** True when the page used the step back itself. */
    back() {
      const dialog = [...document.querySelectorAll('dialog[open]')].pop();
      if (dialog) {
        if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
        return true;
      }
      if (document.fullscreenElement) {
        // A swipe from the edge is the step back of the phone. The first one brings the hidden bar, the next one leaves full screen.
        const handle = $('revealBar');
        if (!handle?.classList.contains('visible')) return false;
        handle.click();
        return true;
      }
      if (!document.body.classList.contains('ra-open')) return false;
      $('raBack').click();
      return true;
    },
    /** A picture that is wider than it is high wants the phone on its side in full screen. */
    wide() {
      const video = $('screen');
      return Boolean(video && video.videoWidth > video.videoHeight);
    },
  };
})();
