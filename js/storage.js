// Saves manuscripts (with their notes) in IndexedDB on this device.
// Falls back to localStorage if IndexedDB is unavailable (e.g. some private-browsing modes).

const DB_NAME = 'manureader';
const STORE = 'manuscripts';
const LS_KEY = 'manureader.library';

let dbPromise = null;

function openDB() {
  if (!('indexedDB' in globalThis)) return Promise.reject(new Error('no indexedDB'));
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('blocked'));
    });
  }
  return dbPromise;
}

function tx(mode, fn) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    let result;
    Promise.resolve(fn(store)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

const reqP = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

// ---- localStorage fallback ----
function lsRead() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch { return []; }
}
function lsWrite(list) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(list)); } catch (e) { console.warn('Could not save', e); throw e; }
}

let useFallback = false;

export async function loadAll() {
  try {
    const all = await tx('readonly', (s) => reqP(s.getAll()));
    return (all || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch {
    useFallback = true;
    return lsRead();
  }
}

export async function saveManuscript(m) {
  if (useFallback) {
    const list = lsRead().filter((x) => x.id !== m.id);
    list.unshift(m);
    lsWrite(list);
    return;
  }
  await tx('readwrite', (s) => reqP(s.put(m)));
}

export async function deleteManuscript(id) {
  if (useFallback) { lsWrite(lsRead().filter((x) => x.id !== id)); return; }
  await tx('readwrite', (s) => reqP(s.delete(id)));
}

/** Asks the browser not to evict our data under storage pressure. */
export async function requestPersistence() {
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch { /* ignore */ }
}

// ---- small settings store ----
const SETTINGS_KEY = 'manureader.settings';
export const DEFAULT_SETTINGS = {
  rate: 1,
  voiceURI: '',
  fontSize: 20,
  autoAdvance: true,
  speakConfirmations: true,
  requireWakeWord: false,
};

export function loadSettings() {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; } catch { return { ...DEFAULT_SETTINGS }; }
}
export function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* ignore */ }
}
