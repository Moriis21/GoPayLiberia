// GoPay phone pages service worker (PWA_ENABLED). Network first, always: the cache is only a fallback for the pages' look
// (scripts, styles, fonts, icons) on a weak network. GoPay's API, receipts, pay links and the portal are never stored or
// answered from here. When PWA_ENABLED is switched off, the worker removes itself and its cache.
const CACHE = 'gopay-phones-v1';
const PAGES = ['/phone.html', '/phone', '/ussd.html', '/ussd', '/citizen.html', '/citizen'];
const SHELL = ['/fonts.css', '/phone.css', '/phone-realism.css', '/ussd.css', '/citizen.css', '/device.css', '/device.js', '/app-tz.js', '/ui.js', '/icons.js',
  '/keypad-core.js', '/ussd-core.js', '/phone-core.js', '/phone-realism-core.js', '/phone-realism.js', '/phone.js', '/phone-flow.js', '/ussd.js', '/citizen.js',
  '/logo.png', '/wallet.svg', '/pwa/sapo-192.png', '/pwa/phone-192.png', '/pwa/ussd-192.png'];
const NEVER = /^\/(api|r|p|verify|sdk-backend|pivotal-backend|sw\.js)(\/|$)/;
const STATIC = /\.(css|js|png|svg|ico|woff2?|webmanifest)$/;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => null)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    try {
      const cfg = await (await fetch('/api/device/config', { cache: 'no-store' })).json();
      if (!cfg.pwa) { await caches.delete(CACHE); await self.registration.unregister(); return; }
    } catch { /* offline: keep going */ }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || NEVER.test(url.pathname)) return;
  const page = req.mode === 'navigate' && PAGES.includes(url.pathname);
  if (!page && !STATIC.test(url.pathname)) return;   // everything else (the portal, data) goes to the network as usual
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req);
      if (res.ok) cache.put(page ? url.pathname : req, res.clone()).catch(() => null);
      return res;
    } catch {
      const hit = await cache.match(page ? url.pathname : req);
      if (hit) return hit;
      if (page) return new Response('<!DOCTYPE html><meta name="viewport" content="width=device-width"><title>Offline</title><body style="font-family:sans-serif;padding:24px">'
        + '<h1>No network</h1><p>GoPay needs a network connection to show bills and to pay. Check your data or Wi-Fi and try again.</p></body>', { headers: { 'content-type': 'text/html' } });
      throw new Error('offline');
    }
  })());
});
