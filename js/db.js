// IndexedDB storage. Everything lives on the device.
const DB_NAME = 'sitewalk';
const DB_VERSION = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('projects', { keyPath: 'id' });
      for (const name of ['drawings', 'marks', 'items', 'photos']) {
        const s = db.createObjectStore(name, { keyPath: 'id' });
        s.createIndex('projectId', 'projectId');
      }
      db.createObjectStore('settings', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(store, mode = 'readonly') {
  const db = await open();
  return db.transaction(store, mode).objectStore(store);
}

export const uid = () =>
  (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export async function put(store, value) { return wrap((await tx(store, 'readwrite')).put(value)); }
export async function get(store, id) { return wrap((await tx(store)).get(id)); }
export async function del(store, id) { return wrap((await tx(store, 'readwrite')).delete(id)); }
export async function all(store) { return wrap((await tx(store)).getAll()); }
export async function byProject(store, projectId) {
  return wrap((await tx(store)).index('projectId').getAll(projectId));
}

export async function deleteProject(projectId) {
  const db = await open();
  const stores = ['drawings', 'marks', 'items', 'photos'];
  const t = db.transaction([...stores, 'projects'], 'readwrite');
  for (const s of stores) {
    const idx = t.objectStore(s).index('projectId');
    const keys = await wrap(idx.getAllKeys(projectId));
    for (const k of keys) t.objectStore(s).delete(k);
  }
  t.objectStore('projects').delete(projectId);
  return new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
}

export async function getSetting(key, fallback) {
  const r = await get('settings', key);
  return r ? r.value : fallback;
}
export async function setSetting(key, value) { return put('settings', { key, value }); }

export async function requestPersistence() {
  try { if (navigator.storage?.persist) return await navigator.storage.persist(); } catch {}
  return false;
}
