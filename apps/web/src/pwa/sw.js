// Deir's service worker (served at /sw.js; the build fills in VERSION and PRECACHE). It keeps the app shell
// only: the built files under /assets/ and the page itself, so the dashboard opens quickly and installs as an
// app. It never touches the API, the event stream, other sites, or any request that carries a token, a query
// string or credentials headers: those always go to the network, untouched. It also shows push notifications
// and opens the page a notification names.
const VERSION = '__VERSION__';
const PRECACHE = __PRECACHE__;
const SHELL = `deir-shell-${VERSION}`;
/** The cache key of the page: every page route answers with the same index.html. */
const PAGE_KEY = '/';

/** What the worker does with a request: keep a built file, serve the page, or leave it alone. */
function ruleFor(request) {
  if (request.method !== 'GET') return 'none';
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return 'none';
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return 'none';
  if (url.search || url.username || url.password) return 'none';
  if (request.headers.has('authorization') || request.headers.has('x-deir-token')) return 'none';
  if (request.mode === 'navigate') return 'page';
  if (url.pathname.startsWith('/assets/')) return 'asset';
  return 'none';
}

const cacheable = (res) => res && res.ok && res.type === 'basic' && !res.redirected;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => cache.addAll(PRECACHE))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('deir-') && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const rule = ruleFor(event.request);
  if (rule === 'asset') {
    event.respondWith(
      caches.open(SHELL).then((cache) =>
        cache.match(event.request).then(
          (hit) =>
            hit ||
            fetch(event.request).then((res) => {
              if (cacheable(res)) cache.put(event.request, res.clone());
              return res;
            }),
        ),
      ),
    );
  } else if (rule === 'page') {
    // The network first (sign-in redirects and a new build show at once); the kept page only when offline.
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (cacheable(res) && (res.headers.get('content-type') || '').startsWith('text/html')) {
            const copy = res.clone();
            caches.open(SHELL).then((cache) => cache.put(PAGE_KEY, copy));
          }
          return res;
        })
        .catch(() => caches.open(SHELL).then((cache) => cache.match(PAGE_KEY)).then((hit) => hit || Response.error())),
    );
  }
});

/** A path on this site to open, or the home page. */
function samePath(url) {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') ? url : '/';
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Deir';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : '',
      tag: typeof data.tag === 'string' ? data.tag : undefined,
      icon: '/assets/icons/deir-192.png',
      badge: '/assets/icons/deir-192.png',
      data: { url: samePath(data.url) },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = samePath(event.notification.data && event.notification.data.url);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) return open.navigate(url).catch(() => open).then((w) => (w || open).focus());
      return self.clients.openWindow(url);
    }),
  );
});
