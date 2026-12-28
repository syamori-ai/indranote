// INDRANOTE service worker: network first for the app files, cache as fallback (works offline).
const C = 'indranote-v37';
const FILES = ['./', 'index.html', 'tasks.js?v=37', 'search.js?v=37', 'memo.js?v=37', 'status.js?v=37', 'cards.js?v=37', 'app.js?v=37', 'canvas.js?v=37', 'pins.js?v=37', 'sheet.js?v=37', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // Google API calls are not cached
  e.respondWith(fetch(e.request, { cache: 'no-store' }).then(r => { const cp = r.clone(); caches.open(C).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
});
