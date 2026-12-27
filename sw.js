// Service worker: keeps the app's own files on the phone so the app opens instantly.
// Phone copy first (no waiting for the internet); each file is re-checked with GitHub in the
// background and the copy updated, so a new upload shows up the next time the app is opened
// (the app reloads itself into it as soon as nothing is open or being saved).
// Data from Google (the API) is never cached here.
const CACHE = 'beauty-shell-v47';
const SHELL = [
  './', './index.html', './styles.css', './config.js', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png', './icons/logo-mark.svg', './icons/logo-full.svg',
  // the app, one file per screen (same list as index.html)
  './js/core.js', './js/data.js', './js/celebrate.js', './js/saving.js', './js/login.js', './js/cards.js', './js/visit-sheet.js',
  './js/today.js', './js/clients.js', './js/unpaid.js', './js/swipe.js', './js/settings.js', './js/payment-methods.js', './js/menu.js',
  './js/report.js', './js/prices.js', './js/visit-form.js', './js/notifications.js', './js/start.js',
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
  // pages (the app's address) are looked up as index.html, whatever ?query they carry
  const key = req.mode === 'navigate' ? './index.html' : req;
  const fresh = fetch(req, { cache: 'no-cache' })
    .then((res) => {
      if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(key, copy)); }
      return res;
    });
  e.respondWith(
    caches.open(CACHE)
      .then((c) => c.match(key, { ignoreSearch: req.mode === 'navigate' }))
      .then((hit) => {
        if (hit) { e.waitUntil(fresh.catch(() => {})); return hit; } // instant; refresh the copy in the background
        return fresh.catch(() => caches.match('./index.html'));
      })
  );
});
