// Real phones (each part off unless its setting is true; with all three off every page is served exactly as before):
//   DEVICE_MODE_ENABLED  - /phone.html, /ussd.html and Sapo Wallet opened on a real phone drop the drawn frame and use the
//                          whole screen; real vibration and the phone's own keyboard where the browser allows.
//   PWA_ENABLED          - Sapo Wallet, the citizen phone and the USSD phone can be installed ("Add to Home screen") and
//                          open full screen. Browsers allow this only on https (for example the ngrok address).
//   DEMO_DEVICES_ENABLED - the administrator's "Demo devices" page: a QR code per phone page, with the demo number filled in.
// Nothing here takes part in a payment: the pages pay through the same citizen endpoints as before.
const fs = require('fs');
const path = require('path');
const express = require('express');
const QRCode = require('qrcode');
const { requireRole } = require('../auth');
const { HttpError } = require('../errors');

const flag = k => String(process.env[k] ?? 'false').trim().toLowerCase() === 'true';
const deviceMode = () => flag('DEVICE_MODE_ENABLED');
const pwa = () => flag('PWA_ENABLED');
const demoDevices = () => flag('DEMO_DEVICES_ENABLED');
const PUBLIC = path.join(__dirname, '..', '..', 'public');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// The installable apps. start_url keeps the demo number (and phone type) the page was opened with.
const APPS = {
  wallet: { file: 'citizen.html', name: 'Sapo Wallet', short: 'Sapo Wallet', color: '#0F6B4F', bg: '#F4F6F8', icon: 'sapo' },
  phone: { file: 'phone.html', name: 'GoPay citizen phone', short: 'GoPay Phone', color: '#0B3A2C', bg: '#0B3A2C', icon: 'phone' },
  ussd: { file: 'ussd.html', name: 'GoPay USSD phone', short: 'GoPay USSD', color: '#1C1F23', bg: '#1C1F23', icon: 'ussd' },
};
const PAGES = { '/citizen.html': 'wallet', '/citizen': 'wallet', '/phone.html': 'phone', '/phone': 'phone', '/ussd.html': 'ussd', '/ussd': 'ussd' };
const msisdnOf = v => (/^\+?\d{6,15}$/.test(String(v || '').trim()) ? String(v).trim() : null);
const modeOf = v => (['smart', 'basic'].includes(v) ? v : null);
const emailOf = v => (/^[^\s@<>"'&]{1,64}@[^\s@<>"'&]{1,190}\.[A-Za-z]{2,}$/.test(String(v || '').trim()) ? String(v).trim().toLowerCase() : null);
function startUrl(app, q) {
  const p = new URLSearchParams();
  if (msisdnOf(q.msisdn)) p.set('msisdn', msisdnOf(q.msisdn));
  if (app === 'phone' && emailOf(q.email)) p.set('email', emailOf(q.email));
  if (app === 'phone' && modeOf(q.mode)) p.set('mode', modeOf(q.mode));
  const s = p.toString();
  return `/${APPS[app].file}${s ? `?${s}` : ''}`;
}

// ---------- The three phone pages, with the device and install tags added when a setting is on ----------
const cache = new Map();
function pageHtml(file) {
  if (!cache.has(file) || process.env.NODE_ENV !== 'production') cache.set(file, fs.readFileSync(path.join(PUBLIC, file), 'utf8'));
  return cache.get(file);
}
function addTags(html, app, q) {
  const a = APPS[app];
  const qs = new URLSearchParams(Object.entries({ msisdn: msisdnOf(q.msisdn), email: app === 'phone' ? emailOf(q.email) : null, mode: app === 'phone' ? modeOf(q.mode) : null })
    .filter(([, v]) => v)).toString();
  const tags = [
    `<link rel="stylesheet" href="/device.css">`,
    pwa() ? `<link rel="manifest" href="/pwa/${app}.webmanifest${qs ? `?${qs}` : ''}">` : '',
    pwa() ? `<meta name="theme-color" content="${a.color}">` : '',
    pwa() ? `<link rel="apple-touch-icon" sizes="180x180" href="/pwa/${a.icon}-apple-180.png">` : '',
    pwa() ? `<link rel="icon" type="image/png" sizes="192x192" href="/pwa/${a.icon}-192.png">` : '',
    pwa() ? '<meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes">' : '',
    pwa() ? '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">' : '',
    pwa() ? `<meta name="apple-mobile-web-app-title" content="${a.short}">` : '',
    `<script src="/device.js" data-app="${app}" data-device="${deviceMode() ? 1 : 0}" data-pwa="${pwa() ? 1 : 0}" defer></script>`,
  ].filter(Boolean).join('\n  ');
  return html.replace('</head>', `  ${tags}\n</head>`);
}
const pages = express.Router();
pages.get(Object.keys(PAGES), (req, res, next) => {
  if (!deviceMode() && !pwa()) return next();   // settings off: the static page, unchanged
  const app = PAGES[req.path];
  res.set('Cache-Control', 'no-cache').type('html').send(addTags(pageHtml(APPS[app].file), app, req.query));
});

// ---------- Install files (PWA_ENABLED) ----------
const pwaFiles = express.Router();
pwaFiles.get('/pwa/:app.webmanifest', (req, res, next) => {
  const a = APPS[req.params.app];
  if (!pwa() || !a) return next();
  res.type('application/manifest+json').set('Cache-Control', 'no-cache').send(JSON.stringify({
    id: `/${a.file}`, name: a.name, short_name: a.short, description: 'GoPay Liberia demo: pay government bills from a phone',
    start_url: startUrl(req.params.app, req.query), scope: '/', display: 'standalone', orientation: 'portrait',
    background_color: a.bg, theme_color: a.color,
    // Every size the phones ask for; Android builds its splash screen from the name, background colour and the 512 icon.
    icons: [...[48, 72, 96, 128, 144, 152, 192, 256, 384, 512].map(n => ({ src: `/pwa/${a.icon}-${n}.png`, sizes: `${n}x${n}`, type: 'image/png', purpose: 'any' })),
      { src: `/pwa/${a.icon}-maskable-192.png`, sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: `/pwa/${a.icon}-maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' }],
  }, null, 2));
});
// The service worker: keeps the phone pages' look (scripts, styles, icons) for a weak network. Pages are fetched fresh
// first; GoPay's API, receipts and pay links are never stored. With PWA_ENABLED off it removes itself.
pwaFiles.get('/sw.js', (req, res, next) => {
  if (!pwa()) {
    // Switched off after a phone installed it: the browser's own update check gets a worker that removes itself and its
    // cache. Anyone else (no Service-Worker header) gets the usual 404.
    if (req.get('Service-Worker') !== 'script') return next();
    return res.type('js').set('Cache-Control', 'no-cache').send("self.addEventListener('install',()=>self.skipWaiting());"
      + "self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith('gopay-phones')).map(x=>caches.delete(x)))).then(()=>self.registration.unregister())));");
  }
  res.type('js').set('Cache-Control', 'no-cache').set('Service-Worker-Allowed', '/').send(fs.readFileSync(path.join(__dirname, 'sw.js'), 'utf8'));
});

// ---------- Settings the pages read ----------
const api = express.Router();
api.get('/config', (_req, res) => res.set('Cache-Control', 'no-cache').json({ device: deviceMode(), pwa: pwa(), ...(require('../mobile').on() ? { live: true } : {}) }));

// ---------- Demo devices (DEMO_DEVICES_ENABLED, administrators) ----------
// A QR code per phone page, with the demo number and email filled in, on the public address (PUBLIC_BASE_URL).
api.get('/demo-links', requireRole('ADMIN'), wrap(async (req, res) => {
  if (!demoDevices()) throw new HttpError(404, 'Not found');
  const phone = require('../phone/routes');
  const sims = await phone.demoSims();
  const real = new Set(Object.keys(require('../notify/realSend').deviceMap()));
  const msisdn = sims.includes(String(req.query.msisdn || '')) ? String(req.query.msisdn) : sims[0] || '';
  const email = emailOf(req.query.email) || 'citizen.demo@example.org';
  const base = String(process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '') || `${req.protocol}://${req.get('host')}`;
  const local = /^https?:\/\/(localhost|127\.|\[::1\])/i.test(base);
  const q = x => new URLSearchParams(x).toString();
  const links = [
    { kind: 'smartphone', title: 'Smartphone', note: 'Messages, Email, Sapo Wallet and the Phone dialler', url: `${base}/phone.html?${q({ msisdn, email, mode: 'smart' })}` },
    { kind: 'basic', title: 'Basic phone', note: 'Keypad phone: SMS inbox and USSD', url: `${base}/phone.html?${q({ msisdn, email, mode: 'basic' })}` },
    { kind: 'ussd', title: 'USSD phone', note: `Dial ${require('../notify/service').ussdCode()} and pay with the wallet PIN`, url: `${base}/ussd.html?${q({ msisdn })}` },
    { kind: 'wallet', title: 'Sapo Wallet', note: 'The citizen wallet on its own', url: `${base}/citizen.html?${q({ msisdn })}` },
  ];
  for (const l of links) l.qr = await QRCode.toDataURL(l.url, { margin: 1, width: 360, errorCorrectionLevel: 'M' });
  // MOBILE_DEVICE_MODE: a large code per demo phone number, for the smartphone and the basic phone, and one for USSD
  // (the USSD phone asks for its number once and remembers it).
  let phones = null;
  const mobile = require('../mobile');
  if (mobile.on()) {
    const qr = url => QRCode.toDataURL(url, { margin: 1, width: 520, errorCorrectionLevel: 'M' });
    phones = { numbers: [], ussd: null };
    // Mock mode: the three demo numbers. On the hackathon hub: the hub's own citizen numbers (CITIZEN_DEMO_MSISDNS).
    const named = mobile.DEMO_PHONES.filter(x => sims.includes(x.msisdn));
    for (const p of named.length ? named : sims.slice(0, 6).map(m => ({ msisdn: m, name: 'Citizen on the hub' }))) {
      const smart = `${base}/phone.html?${q({ msisdn: p.msisdn, email, mode: 'smart' })}`;
      const basicUrl = `${base}/phone.html?${q({ msisdn: p.msisdn, email, mode: 'basic' })}`;
      phones.numbers.push({ msisdn: p.msisdn, name: p.name, smart: { url: smart, qr: await qr(smart) }, basic: { url: basicUrl, qr: await qr(basicUrl) } });
    }
    const ussdUrl = `${base}/ussd.html`;
    phones.ussd = { url: ussdUrl, qr: await qr(ussdUrl) };
  }
  res.set('Cache-Control', 'no-store').json({ base, local, https: /^https:/i.test(base), msisdn, email,
    sims: sims.map(s => ({ msisdn: s, realPhone: real.has(s) })), deviceMode: deviceMode(), pwa: pwa(), links, ...(phones ? { phones } : {}) });
}));

module.exports = { pages, pwaFiles, api, deviceMode, pwa, demoDevices, APPS, startUrl };
