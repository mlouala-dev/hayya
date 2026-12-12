const CACHE = 'hayya-0.1.0-canvas';
const FILES = [
  './', './index.html', './app.js', './sim.js', './environment.js', './terrain-effects.js',
  './wallpaper.js', './settings.js', './settings-layout.js', './settings-ui.js', './settings-preview.js',
  './factions.js', './theme.js', './mods.js', './mod-ui.js', './mod-renderer.js',
  './vendor/fflate-0.8.2.js', './vendor/fflate-LICENSE.txt', './history.js', './renderer.js',
  './quality.js', './playback.js', './benchmark.js', './styles.css', './manifest.webmanifest',
  './assets/logo.svg', './assets/icon-192.png', './assets/icon-512.png',
];
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('hayya-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || /\.hymod$/i.test(url.pathname) || /^\/(?:api|editor)\//.test(url.pathname)) return;
  event.respondWith(fetch(event.request).then(response => {
    if (response.ok && !/\bno-store\b/i.test(response.headers.get('Cache-Control') || '')) {
      const copy = response.clone();
      event.waitUntil(caches.open(CACHE).then(cache => cache.put(event.request, copy)));
    }
    return response;
  }).catch(() => caches.match(event.request, {ignoreSearch: true})));
});
