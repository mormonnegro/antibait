// IndexedDB mínimo. Dos almacenes:
//  - examples: tweets que marcaste (ragebait u OK), con su embedding y respuestas de Jev.
//  - tweets:   caché de todo tweet analizado (para no pagar dos veces y como negativos implícitos).

const DB_NAME = 'antibait';
const VERSION = 1;
const MAX_TWEETS = 6000; // ~9 MB con embeddings
const TWEET_TTL_MS = 30 * 24 * 3600 * 1000; // el panel muestra hasta 30 días

let dbPromise;

function open() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('examples')) db.createObjectStore('examples', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('tweets')) {
        db.createObjectStore('tweets', { keyPath: 'id' }).createIndex('ts', 'ts');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

const wrap = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function store(name, mode = 'readonly') {
  return (await open()).transaction(name, mode).objectStore(name);
}

export const get = async (name, key) => wrap((await store(name)).get(key));
export const getAll = async (name) => wrap((await store(name)).getAll());
export const put = async (name, value) => wrap((await store(name, 'readwrite')).put(value));
export const del = async (name, key) => wrap((await store(name, 'readwrite')).delete(key));
export const clear = async (name) => wrap((await store(name, 'readwrite')).clear());
export const count = async (name) => wrap((await store(name)).count());

// Los N tweets más recientes (por fecha de análisis).
export async function recentTweets(limit) {
  const idx = (await store('tweets')).index('ts');
  return new Promise((resolve, reject) => {
    const out = [];
    const req = idx.openCursor(null, 'prev');
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur || out.length >= limit) return resolve(out);
      out.push(cur.value);
      cur.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

// Borra tweets viejos y mantiene el caché acotado.
export async function pruneTweets() {
  const total = await count('tweets');
  const cutoff = Date.now() - TWEET_TTL_MS;
  const s = await store('tweets', 'readwrite');
  let toDrop = Math.max(0, total - MAX_TWEETS);
  return new Promise((resolve, reject) => {
    const req = s.index('ts').openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return resolve();
      if (toDrop > 0 || cur.value.ts < cutoff) {
        cur.delete();
        toDrop--;
        cur.continue();
      } else resolve();
    };
    req.onerror = () => reject(req.error);
  });
}
