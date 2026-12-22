// Keeps the monitor usable without internet, for example on location.
const NAME = 'a7s-monitor-5';
self.addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(['./', 'app.css', 'core.js', 'qr.js', 'gl.js', 'host.js', 'audio.js', 'app.js', 'icon.png', 'manifest.json'])).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== NAME).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin || /\.zip$/.test(u.pathname)) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); e.waitUntil(caches.open(NAME).then(x => x.put(u.pathname, c))); } return r; }).catch(() => caches.match(u.pathname).then(r => r || Response.error())));
});
