// INDRANOTE service worker: network first for the app files, cache as fallback (works offline).
const C = 'indranote-v45';
const FILES = ['./', 'index.html', 'tasks.js?v=45', 'tags.js?v=45', 'search.js?v=45', 'memo.js?v=45', 'status.js?v=45', 'cards.js?v=45', 'app.js?v=45', 'canvas.js?v=45', 'pins.js?v=45', 'sheet.js?v=45', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // Google API calls are not cached
  e.respondWith(fetch(e.request, { cache: 'no-store' }).then(r => { const cp = r.clone(); caches.open(C).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
});
