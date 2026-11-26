const RELEASE = '1.1.0';
const SERVER_ERROR_STATUS = 500;
const CACHE_PREFIX = 'quiet-beams-';
const CACHE_NAME = `${CACHE_PREFIX}${RELEASE}`;
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './manifest.webmanifest',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png',
  './js/app.js',
  './js/engine.js',
  './js/crossings.js',
  './js/presets.js',
  './js/settings.js',
  './js/render.js',
  './js/audio.js',
  './js/ratelimit.js',
  './js/audiocontext.js',
  './js/audioinput.js',
  './js/analysis.js',
  './js/automode.js',
  './js/media.js',
  './js/styles.js',
  './js/renderer.js',
  './js/fields.js',
  './js/timers.js',
  './js/recorder.js',
  './js/recordui.js',
  './fonts/ibm-plex-sans-latin-400-normal.woff2',
  './fonts/ibm-plex-sans-latin-500-normal.woff2',
  './fonts/ibm-plex-sans-latin-600-normal.woff2',
  './fonts/ibm-plex-mono-latin-400-normal.woff2',
  './fonts/ibm-plex-mono-latin-500-normal.woff2',
];

const cacheKeyFor = (request) => {
  const url = new URL(request.url);
  return `${url.origin}${url.pathname}`;
};

async function fetchFreshThenFallBack(request) {
  const cache = await caches.open(CACHE_NAME);
  const key = cacheKeyFor(request);
  let response;
  try {
    response = await fetch(request, { cache: 'no-cache' });
  } catch (error) {
    const cached = await cache.match(key);
    if (cached) return cached;
    throw error;
  }
  if (response.ok) {
    await cache.put(key, response.clone()).catch((error) => console.warn('Could not keep a copy for offline use', error));
    return response;
  }
  if (response.status >= SERVER_ERROR_STATUS) {
    const cached = await cache.match(key);
    if (cached) return cached;
  }
  return response;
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
