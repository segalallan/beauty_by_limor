// Service worker: keeps the app's own files available offline.
// Network first (so updates show up right away), cache as a fallback.
// Data from Google (the API) is never cached here.
const CACHE = 'beauty-shell-v36';
const SHELL = [
  './', './index.html', './styles.css', './app.js', './config.js', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png', './icons/logo-mark.svg', './icons/logo-full.svg',
  // the Assistant font (Hebrew + English), so it also shows offline
  ...[400, 600, 700, 800].flatMap((w) => ['./fonts/assistant-hebrew-' + w + '-normal.woff2', './fonts/assistant-latin-' + w + '-normal.woff2'])
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'no-cache' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    // cache: 'no-cache' = always ask GitHub if the file changed (unchanged files aren't downloaded again),
    // so a new upload shows up the next time the app is opened
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match('./index.html')))
  );
});
