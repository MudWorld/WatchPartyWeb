/* WatchParty PWA Service Worker – Safari iOS safe:
 * - Caches static shell assets only (/web/assets/*, /web/icons/*).
 * - Network-first for HTML navigations so updates take effect cleanly without stale white screens.
 * - NEVER intercepts API calls, WebSockets, or /v1/web/s/ video streams (Safari Range requests break if intercepted).
 */
const CACHE = 'watchparty-shell-v1';
const SHELL = ['/web/', '/web/index.html', '/web/manifest.webmanifest', '/web/icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never touch API, auth, sync, realtime, or video stream proxy paths
  if (!url.pathname.startsWith('/web')) return;

  // Navigation requests: network-first, fallback to cached index.html
  if (req.mode === 'navigate' || url.pathname === '/web' || url.pathname === '/web/' || url.pathname.endsWith('.html')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put('/web/index.html', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/web/index.html')),
    );
    return;
  }

  // Immutable hashed assets & icons: cache-first
  if (url.pathname.startsWith('/web/assets/') || url.pathname.startsWith('/web/icons/')) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        });
      }),
    );
  }
});
