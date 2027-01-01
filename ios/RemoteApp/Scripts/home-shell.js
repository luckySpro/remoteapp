// Runs before the start page does.
(() => {
  const shell = window.webkit.messageHandlers.shell;
  window.RemoteAppShell = { post: (json) => shell.postMessage(json) };

  // WebKit may clear what a page saves, so the app keeps the list of computers as well.
  const saved = SAVED;
  for (const [key, value] of Object.entries(saved)) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  const { setItem } = Storage.prototype;
  Storage.prototype.setItem = function keep(key, value) {
    setItem.call(this, key, value);
    if (this === localStorage) shell.postMessage(JSON.stringify({ type: 'keep', key, value: String(value) }));
  };
})();
