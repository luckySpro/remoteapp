// Runs before the page of a computer does. mobile/remote.js follows when that page has loaded.
(() => {
  const { shell, paste } = window.webkit.messageHandlers;
  const post = (message) => shell.postMessage(JSON.stringify(message));
  window.RemoteAppShell = { post: (json) => shell.postMessage(json), paste: () => paste.postMessage(null) };

  // iPhones have no full screen for pages. The page already fills the app, so the app only hides the rest and turns.
  let full = null;
  const change = async (next) => {
    if (full === next) return;
    full = next;
    post({ type: 'full', on: Boolean(next) });
    document.dispatchEvent(new Event('fullscreenchange'));
  };
  Object.defineProperties(Document.prototype, {
    fullscreenEnabled: { configurable: true, get: () => true },
    fullscreenElement: { configurable: true, get: () => full },
    exitFullscreen: { configurable: true, value: () => change(null) },
  });
  Object.defineProperty(Element.prototype, 'requestFullscreen', { configurable: true, value() { return change(this); } });

  // The size of the picture may become known, or change, only in full screen. Then the app asks again if it is wide.
  document.addEventListener('resize', (event) => {
    if (full && event.target instanceof HTMLVideoElement) post({ type: 'full', on: true });
  }, true);

  // Holding a finger on a picture must not offer to save it.
  const style = new CSSStyleSheet();
  style.replaceSync('*{-webkit-touch-callout:none}');
  document.adoptedStyleSheets = [style];
})();
