/* MyGWA service worker
 * ------------------------------------------------------------------
 * RELEASE CHECKLIST: when you publish a new MyGWA version, change the
 * same number in three places:
 *   1. VERSION below (this file)
 *   2. CURRENT_BUILD_VERSION in index.html
 *   3. "version" in version.json
 * Changing this file makes browsers install the new worker, and the new
 * VERSION creates fresh caches while the old ones are deleted.
 *
 * Strategy
 *  - The page (index.html) is NETWORK-FIRST, so users always get the newest
 *    HTML/CSS/JS when online. The cached copy is only an offline fallback.
 *  - Icons / manifest: stale-while-revalidate.
 *  - Public library files (Tailwind CDN, Firebase SDK files, Google Fonts):
 *    stale-while-revalidate, so the app can start offline.
 *  - Everything else (Firebase Realtime Database, Auth, Google Sign-In,
 *    Analytics, version.json, any POST/PUT) is NOT touched by this worker,
 *    so no private or authenticated data is ever cached.
 * All paths are relative to the worker's own location, so this works from
 * any GitHub Pages sub-path (https://USER.github.io/REPO/) or a custom domain.
 */
const VERSION = '1.3.0';
const APP_CACHE = 'mygwa-app-v' + VERSION;
const LIB_CACHE = 'mygwa-lib-v' + VERSION;

const SCOPE = self.registration.scope;                     // e.g. https://user.github.io/repo/
const INDEX_URL = new URL('index.html', SCOPE).href;
const ROOT_URL = new URL('./', SCOPE).href;
const PRECACHE = [
  ROOT_URL, INDEX_URL,
  'manifest.json',
  'icons/icon-192.png', 'icons/icon-512.png',
  'icons/icon-maskable-192.png', 'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png'
].map(u => new URL(u, SCOPE).href);

const LIB_HOSTS = ['cdn.tailwindcss.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const isLib = (url) =>
  LIB_HOSTS.includes(url.hostname) ||
  (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/'));

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    // allSettled: one missing file must never block installation
    await Promise.allSettled(PRECACHE.map(async (u) => {
      const res = await fetch(new Request(u, { cache: 'reload' }));
      if (res.ok) await cache.put(u, res);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = [APP_CACHE, LIB_CACHE];
    const names = await caches.keys();
    await Promise.all(names.filter(n => n.startsWith('mygwa-') && !keep.includes(n)).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

const withTimeout = (p, ms) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('timeout')), ms);
  p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
});

// Page loads: network first, cached copy only when offline or very slow.
async function handleNavigation(event) {
  const cache = await caches.open(APP_CACHE);
  // Built from the URL (not the navigate request) so the browser's HTTP cache is revalidated
  const network = fetch(new Request(event.request.url, { cache: 'no-cache', credentials: 'same-origin' })).then(async (res) => {
    if (res && res.ok && res.type === 'basic' && !res.redirected) {
      // One canonical copy, whatever ?query (like ?mygwa_build=...) was used
      cache.put(INDEX_URL, res.clone()).catch(() => {});
    }
    return res;
  });
  try {
    return await withTimeout(network, 4000);
  } catch (err) {
    const cached = (await cache.match(INDEX_URL)) || (await cache.match(ROOT_URL));
    if (cached) { network.catch(() => {}); return cached; }
    return network;   // nothing cached yet: let the browser show its normal error
  }
}

async function staleWhileRevalidate(request, cacheName, { corsRefetch = false } = {}) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const refresh = (async () => {
    let res;
    try {
      // Re-request library files with CORS so the cached copy is readable and small
      res = corsRefetch ? await fetch(request.url, { mode: 'cors', credentials: 'omit' }) : await fetch(request);
    } catch (e) {
      res = corsRefetch ? await fetch(request) : null;
    }
    if (res && (res.ok || res.type === 'opaque')) cache.put(request, res.clone()).catch(() => {});
    return res;
  })();
  if (cached) { refresh.catch(() => {}); return cached; }
  return refresh;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;                      // never touch writes
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    if (!url.href.startsWith(SCOPE)) return;
    const file = url.pathname.split('/').pop();
    if (file === 'sw.js' || file === 'version.json') return;   // always straight from the network
    if (req.mode === 'navigate') { event.respondWith(handleNavigation(event)); return; }
    event.respondWith(staleWhileRevalidate(req, APP_CACHE));
    return;
  }

  if (isLib(url)) {
    event.respondWith(staleWhileRevalidate(req, LIB_CACHE, { corsRefetch: req.destination === 'script' && url.hostname === 'cdn.tailwindcss.com' }));
  }
  // anything else (Firebase, Google Auth, Analytics...) is left alone
});

// Tapping a notification opens / focuses the app
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.tab) || 'chat';
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (w.url.startsWith(SCOPE)) { await w.focus(); w.postMessage({ type: 'mygwa-open-tab', tab: target }); return; }
    }
    await self.clients.openWindow(ROOT_URL);
  })());
});
