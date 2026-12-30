const CACHE_NAME = 'musicadox-v1.0.5';
const STATIC_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './css/01-variables.css',
  './css/02-layout.css',
  './css/03-components.css',
  './css/04-player.css',
  './css/05-overlays.css',
  './js/01-eventBus.js',
  './js/02-state.js',
  './js/03-storage.js',
  './js/04-audioEngine.js',
  './js/05-searchApi.js',
  './js/06-downloadManager.js',
  './js/07-importer.js',
  './js/08-coverManager.js',
  './js/09-lyricsManager.js',
  './js/10-visualizer.js',
  './js/11-ui.js',
  './js/12-app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.allSettled(
        STATIC_ASSETS.map((url) => cache.add(url).catch(() => null))
      );
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((oldKey) => caches.delete(oldKey))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  if (
    url.origin !== self.location.origin ||
    url.pathname.includes('/api/') ||
    req.headers.has('range')
  ) {
    return;
  }

  event.respondWith(
    caches.match(req).then((cachedResponse) => {
      const networkFetch = fetch(req)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || networkFetch;
    })
  );
});
