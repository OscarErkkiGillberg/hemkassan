// Offline support: cache the app shell; bump VERSION whenever a file changes.
const VERSION = 'hemkassan-1.13.0';
const FILES = ['./', 'index.html', 'config.js', 'core.js', 'sync.js', 'import.js', 'app.js', 'vendor/supabase.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Network first (so updates arrive when online), cache when offline.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  // Always revalidate with the server (never reuse a stale HTTP-cached copy), so the page
  // and its scripts can't come from different versions.
  const fresh = new Request(e.request.url, {cache: 'no-cache', credentials: 'same-origin'});
  e.respondWith(fetch(fresh)
    .then(r => { if (r.ok) { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); } return r; })
    .catch(() => caches.match(e.request, {ignoreSearch: true}).then(r => r || caches.match('index.html'))));
});
