// INDRANOTE service worker: network first for the app files, cache as fallback (works offline).
const C = 'indranote-v49';
const FILES = ['./', 'index.html', 'tasks.js?v=49', 'tags.js?v=49', 'search.js?v=49', 'memo.js?v=49', 'status.js?v=49', 'cards.js?v=49', 'app.js?v=49', 'canvas.js?v=49', 'pins.js?v=49', 'sheet.js?v=49', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // Google API calls are not cached
  e.respondWith(fetch(e.request, { cache: 'no-store' }).then(r => { const cp = r.clone(); caches.open(C).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
});
