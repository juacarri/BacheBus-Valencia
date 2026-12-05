// SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
// Service worker: la app funciona sin conexión una vez cargada (modelo y librerías en caché).
const V = 'bachebus-v2';  // súbelo (v2, v3…) al cambiar el modelo o los ficheros de la app
const CORE = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/settings.js', 'js/db.js', 'js/geo.js', 'js/detector.js', 'js/detector-worker.js', 'js/report.js', 'js/geofence.js', 'js/filters.js', 'data/valencia-municipio.geojson', 'config.json',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'vendor/fflate/fflate.min.js', 'model/model.json', 'manifest.webmanifest', 'icons/icon-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(CORE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const store = res => { if (res.ok) { const cl = res.clone(); caches.open(V).then(c => c.put(e.request, cl)); } return res; };
  // Modelo y librerías pesadas: primero caché. El resto: primero red, para recibir actualizaciones.
  if (/\/(vendor|model)\//.test(u.pathname) && !u.pathname.endsWith('model.json')) {
    e.respondWith(caches.match(e.request).then(r => r || fetch(e.request).then(store)));
  } else {
    e.respondWith(fetch(e.request).then(store).catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
  }
});
