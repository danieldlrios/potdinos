// Path of Titans Dinodex: keeps the site usable on a weak signal or offline.
// Pages and data always come from the network first, so updates show straight away; the saved copy is only a fallback.
// Only this site's own files are saved (not Potservers images or the /api functions).
// (v34) It also shows potdinos.com notifications for people who turned them on (Notify me on Game updates).
const CACHE = 'dinodex-v16';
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

// (v34) a notification from potdinos.com: { t: title, b: text, u: a page on this site, tag }
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = {}; }
  const u = typeof d.u === 'string' && /^\/(?!\/)/.test(d.u) ? d.u : '/updates';
  e.waitUntil(self.registration.showNotification(String(d.t || 'Path of Titans Dinodex').slice(0, 120), {
    body: String(d.b || '').slice(0, 300), icon: '/favicon-192.png', tag: String(d.tag || 'dinodex').slice(0, 60), data: { u } }));
});
// tapping it opens that page here, in an open potdinos.com window if there is one
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const u = new URL((e.notification.data && e.notification.data.u) || '/updates', self.location.origin);
  if (u.origin !== self.location.origin) return;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const w = list.find(c => new URL(c.url).origin === u.origin && 'navigate' in c);
    if (w) return w.navigate(u.href).then(c => (c || w).focus()).catch(() => self.clients.openWindow(u.href));
    return self.clients.openWindow(u.href);
  }));
});
