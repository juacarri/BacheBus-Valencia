// SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
// Envoltorio mínimo de IndexedDB: rutas, baches, imágenes, registro de avisos y recortes para reentrenar.
const NAME = 'bachebus', VERSION = 2;
const STORES = ['routes', 'potholes', 'blobs', 'reported', 'dataset', 'feedback'];
let dbp = null;

function open() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(NAME, VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const s of STORES) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}

function run(store, mode, fn) {
  return open().then(d => new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req instanceof IDBRequest ? req.result : req);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  }));
}

export const put = (store, obj) => run(store, 'readwrite', s => s.put(obj));
export const get = (store, id) => run(store, 'readonly', s => s.get(id));
export const del = (store, id) => run(store, 'readwrite', s => s.delete(id));
export const all = (store) => run(store, 'readonly', s => s.getAll());

export async function putMany(store, arr) {
  if (!arr.length) return;
  return run(store, 'readwrite', s => { for (const o of arr) s.put(o); return null; });
}

export async function byRoute(store, routeId) {
  return (await all(store)).filter(o => o.routeId === routeId);
}

export async function putBlob(id, blob, routeId) { return put('blobs', { id, blob, routeId }); }
export async function getBlob(id) { const r = await get('blobs', id); return r ? r.blob : null; }

export async function deleteRoute(routeId) {
  for (const s of ['potholes', 'blobs', 'dataset', 'feedback']) {
    const items = await byRoute(s, routeId);
    if (items.length) await run(s, 'readwrite', st => { for (const o of items) st.delete(o.id); return null; });
  }
  await del('routes', routeId);
}
