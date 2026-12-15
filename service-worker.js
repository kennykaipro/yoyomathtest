const CACHE_NAME = 'mathbank-v5';
const APP_SHELL = [
  './',
  './index.html',
  './css/style.css',
  './js/textbook-questions.js',
  './js/calc-questions.js',
  './js/data.js',
  './js/app.js',
  './assets/cheer/star.svg',
  './assets/cheer/rainbow.svg',
  './assets/cheer/hug.svg',
  './assets/cheer/trophy.svg',
  './assets/cheer/crown.svg',
  './assets/cheer/mountain.svg',
  './assets/cheer/sunflower.svg',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    caches.match(req).then(cached => {
      const network = fetch(req).then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, copy));
        }
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
});
