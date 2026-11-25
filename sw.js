const RELEASE = '1.0.1';
const CACHE_PREFIX = 'quiet-beams-';
const CACHE_NAME = `${CACHE_PREFIX}${RELEASE}`;
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './manifest.webmanifest',
  './icon.svg',
  './js/app.js',
  './js/engine.js',
  './js/presets.js',
  './js/settings.js',
  './js/render.js',
  './js/audio.js',
  './js/ratelimit.js',
  './js/testhook.js',
];

const cacheKeyFor = (request) => {
  const url = new URL(request.url);
  return `${url.origin}${url.pathname}`;
};

async function fetchFreshThenFallBack(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request, { cache: 'no-cache' });
    if (response.ok) await cache.put(cacheKeyFor(request), response.clone());
    return response;
  } catch (error) {
    const cached = await cache.match(cacheKeyFor(request));
    if (cached) return cached;
    throw error;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS.map((asset) => new Request(asset, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME).map((name) => caches.delete(name))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  if (new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(fetchFreshThenFallBack(event.request));
});
