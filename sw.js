const CACHE_NAME = 'canzoniere-sosp-v4';
const STATIC_ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './logo.png',
  './manifest.json',
  './canti/index.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Ignora richieste POST o chiamate API Firebase
  if (event.request.method !== 'GET' || url.hostname.includes('firestore.googleapis.com')) {
    return;
  }

  // File locali e canti JSON: normalizza la chiave di cache rimuovendo ?t=...
  if (url.origin === self.location.origin) {
    const cleanUrl = new URL(url.origin + url.pathname);
    const cacheKeyRequest = new Request(cleanUrl.toString());

    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(cacheKeyRequest, clone));
          }
          return response;
        })
        .catch(() => caches.match(cacheKeyRequest, { ignoreSearch: true }))
    );
    return;
  }

  // Risorse esterne (Tailwind CDN, Google Fonts): Cache-First
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => new Response('', { status: 408 }));
    })
  );
});