/**
 * Application icons, kept in this browser so that they are there as soon as the page opens. IndexedDB also works on
 * plain-http addresses, where Cache Storage does not. Every computer serves its own page, so each has its own store.
 */
const DAY_MS = 86400000;
const KEEP_MS = 60 * DAY_MS;
const MAX_TOTAL = 12e6; // characters of all pictures together
const MAX_ONE = 6e5;
const OPEN_TIMEOUT_MS = 1000;

/** Windows names a window without an installed application by its handle, which changes. Its name stays the same. */
export const iconKey = (appId, name) => (appId.startsWith('win:') ? 'name:' + name : appId);

/** Two programs can share a name, so those pictures are asked for again on every visit. */
export const isDue = (key, checkedAt, now) => key.startsWith('name:') || !(now - checkedAt >= 0 && now - checkedAt < DAY_MS);

/** The entries to drop: not seen for a long time, or the oldest ones above the size limit. */
export function outdated(entries, now) {
  let total = 0;
  return [...entries].sort((a, b) => b.checkedAt - a.checkedAt).filter(({ picture, checkedAt }) => {
    total += picture.length;
    return total > MAX_TOTAL || now - checkedAt > KEEP_MS;
  });
}

const pictures = new Map(); // key -> { picture, checkedAt } as found in the store
const seen = new Map(); // address and name -> the picture this page got from the computer
const asking = new Map();
let db = null;

function openStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('remoteapp.icons', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('icons', { keyPath: 'key' });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      db = request.result;
      db.onversionchange = () => db.close();
      const store = db.transaction('icons', 'readwrite').objectStore('icons');
      const all = store.getAll();
      all.onerror = () => reject(all.error);
      all.onsuccess = () => {
        const drop = new Set(outdated(all.result, Date.now()));
        for (const entry of all.result) {
          if (drop.has(entry)) store.delete(entry.key);
          else if (!pictures.has(entry.key)) pictures.set(entry.key, entry);
        }
        resolve();
      };
    };
  });
}

/** Never fails and never takes long: without a store the icons come from the computer, as on a first visit. */
export const iconsReady = typeof indexedDB === 'undefined' ? Promise.resolve() : Promise.race([
  new Promise((resolve) => setTimeout(resolve, OPEN_TIMEOUT_MS)),
  Promise.resolve().then(openStore).catch(() => {}),
]);

function save(entry) {
  pictures.set(entry.key, entry);
  if (entry.picture.length > MAX_ONE) return;
  try {
    db?.transaction('icons', 'readwrite').objectStore('icons').put(entry);
  } catch {}
}

const address = (appId) => '/api/apps/icon?id=' + encodeURIComponent(appId);
const seenKey = (appId, name) => appId + '\n' + name;

/** The picture to show right now, if there is one, and whether the computer should be asked for it. */
export function knownIcon(appId, name) {
  const fetched = seen.get(seenKey(appId, name));
  if (fetched) return { picture: fetched, due: false };
  const key = iconKey(appId, name);
  const entry = pictures.get(key);
  return entry ? { picture: entry.picture, due: isDue(key, entry.checkedAt, Date.now()) } : { picture: null, due: true };
}

/** A data address and not a blob: an SVG opened by itself must not run scripts on this origin. */
const asDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** Ask the computer. A check for changes skips the browser's own copy, which may be just as old. */
export function fetchIcon(appId, name) {
  const id = seenKey(appId, name);
  if (seen.has(id)) return Promise.resolve(seen.get(id));
  if (!asking.has(id)) {
    asking.set(id, (async () => {
      const cache = pictures.has(iconKey(appId, name)) ? 'no-cache' : 'default';
      const response = await fetch(address(appId), { cache, signal: AbortSignal.timeout(20000) });
      const blob = response.ok ? await response.blob() : null;
      if (!blob?.size || !blob.type.startsWith('image/')) throw new Error('No icon');
      const picture = await asDataUrl(blob);
      seen.set(id, picture);
      save({ key: iconKey(appId, name), picture, checkedAt: Date.now() });
      return picture;
    })().finally(() => asking.delete(id)));
  }
  return asking.get(id);
}
