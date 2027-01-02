// Vircle Halo service worker — network-first for API, cache-first for static assets.
const CACHE = 'halo-static-v1';
const STATIC_EXT = ['.js', '.css', '.png', '.jpg', '.jpeg', '.webp', '.svg', '.ico', '.woff', '.woff2'];

const isApi = (url) => new URL(url).pathname.startsWith('/api/');
const isStatic = (url) => STATIC_EXT.some((e) => new URL(url).pathname.endsWith(e));

async function networkFirst(req) {
  try { return await fetch(req); }
  catch { return (await caches.match(req)) || Response.error(); }
}

async function cacheFirst(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok) (await caches.open(CACHE)).put(req, res.clone());
    return res;
  } catch { return Response.error(); }
}

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) =>
    Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
  ));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  // Video/audio seeking: let the browser handle partial requests itself.
  if (e.request.headers.has('range')) return;
  const url = e.request.url;
  if (!url.startsWith('http')) return;
  if (isApi(url)) e.respondWith(networkFirst(e.request));
  else if (isStatic(url)) e.respondWith(cacheFirst(e.request));
  // Navigation requests pass through unintercepted.
});

self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data?.json() ?? {}; } catch {}
  const title = data.title ?? 'New Sembang message';
  const options = {
    body: data.body ?? '',
    icon: '/brand/mascot-icon.png',
    badge: '/brand/mascot-icon.png',
    tag: data.messageId ?? 'sembang-message',
    renotify: true,
    data: { url: data.url ?? '/sembang', channelId: data.channelId },
  };
  e.waitUntil((async () => {
    // No alert for the channel the person is looking at right now.
    if (data.channelId && await isBeingRead(data.channelId)) return;
    await self.registration.showNotification(title, options);
  })());
});

// Asks each focused Halo window whether it has this channel open. No answer means no.
async function isBeingRead(channelId) {
  const windows = await clients.matchAll({ type: 'window', includeUncontrolled: true });
  const answers = await Promise.all(windows.filter((w) => w.focused).map((w) => new Promise((done) => {
    const pipe = new MessageChannel();
    const timer = setTimeout(() => done(false), 800);
    pipe.port1.onmessage = (ev) => { clearTimeout(timer); done(ev.data === true); };
    w.postMessage({ type: 'sembang:viewing?', channelId }, [pipe.port2]);
  })));
  return answers.includes(true);
}

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url ?? '/sembang';
  const channelId = e.notification.data?.channelId;
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windowClients) => {
      const path = (c) => new URL(c.url).pathname;
      // Phones use their own screens under /m.
      const phone = !!channelId && (windowClients.some((c) => path(c).startsWith('/m/')) || /Mobi/.test(self.navigator.userAgent));
      const target = phone ? `/m/sembang/${channelId}` : url;
      // A desktop window already on Sembang switches channel without reloading.
      const sembang = !phone && channelId && windowClients.find((c) => path(c) === '/sembang');
      if (sembang) {
        sembang.postMessage({ type: 'sembang:open', channelId });
        return sembang.focus();
      }
      const same = windowClients.find((c) => c.url.endsWith(target));
      if (same) return same.focus();
      if (clients.openWindow) return clients.openWindow(target);
    })
  );
});
