// Path of Titans Dinodex: keeps the site usable on a weak signal or offline.
// Pages and data always come from the network first, so updates show straight away; the saved copy is only a fallback.
// Only this site's own files are saved (not Potservers images or the /api functions).
const CACHE = 'dinodex-v15';
const CORE = ['/', '/data/index.json', '/data/version.json', '/manifest.webmanifest', '/favicon-192.png', '/icon-512.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('dinodex-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  const nav = req.mode === 'navigate';
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') cache.put(nav ? '/' : req, res.clone()).catch(() => {});
      return res;
    } catch (err) {
      const hit = await cache.match(nav ? '/' : req, { ignoreSearch: nav });
      if (hit) return hit;
      throw err;
    }
  })());
});
