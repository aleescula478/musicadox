const CACHE_NAME = 'musicadox-v1.0.0';
const STATIC_ASSETS = [
  './',
  './index.html',
  './manifest.json',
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
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.allSettled(
        STATIC_ASSETS.map((url) => cache.add(url).catch(() => null))
      );
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // No cachear APIs externas ni streams de audio dinámicos aquí (van a IndexedDB)
  if (url.origin !== self.location.origin) return;

  // Estrategia Network-First para actualizar siempre el código cuando haya red
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
