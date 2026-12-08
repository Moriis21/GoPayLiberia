// USSD feature-phone payments (extra, off unless USSD_ENABLED=true).
// The USSD page (public/ussd.html) pays through the same citizen endpoints as Sapo Wallet (/api/citizen/billers,
// /lookup, /pay, /release, /receipts). This router adds only what a basic phone needs on top: the page settings and
// a demo wallet PIN check. In production the short code is assigned by the mobile network operator or a USSD
// aggregator, and the PIN is checked by the citizen's own DFSP.
const crypto = require('crypto');
const express = require('express');
const { ussdEnabled, ussdCode } = require('../notify/service');
const { HttpError } = require('../errors');

const r = express.Router();
const SESSION_SECONDS = 180;
const demoPin = () => String(process.env.USSD_DEMO_PIN || '').trim();

r.get('/config', (_req, res) => {
  res.json({ enabled: ussdEnabled(), shortCode: ussdCode(), sessionSeconds: SESSION_SECONDS, demoPin: !demoPin(),
    ...(require('../p2g/payCode').enabled() ? { payCodes: true } : {}),
    ...(require('../p2g/officialReceipt').enabled() ? { officialReceipt: true } : {}) });   // final screen points to the receipt SMS   // direct dial *227*<pay code>#, only when pay codes are on
});

// Basic phone realism (BASIC_PHONE_REALISM_ENABLED, on by default): text modes on the keypad and a network status bar.
// Each demo SIM has its own operator (PHONE_NETWORKS, plain names only); the basic phone shows 2G or 3G, the smartphone 4G.
const DEFAULT_NETWORKS = '89898989=Lonestar Cell MTN,181818118=Orange Liberia,28282828=Lonestar Cell MTN';
const realism = () => String(process.env.BASIC_PHONE_REALISM_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
function networks() {
  const out = {};
  for (const pair of String(process.env.PHONE_NETWORKS || DEFAULT_NETWORKS).split(',')) {
    const [num, ...name] = pair.split('=');
    const n = String(num || '').replace(/\D/g, ''), op = name.join('=').replace(/[^A-Za-z0-9 .&'-]/g, '').trim().slice(0, 24);
    if (n && op) out[n] = op;
  }
  return out;
}
r.get('/networks', (_req, res) => {
  if (!realism()) return res.json({ enabled: false });
  const basic = String(process.env.PHONE_BASIC_NETWORK_TYPE || '3G').trim().toUpperCase() === '2G' ? '2G' : '3G';
  res.set('Cache-Control', 'no-cache').json({ enabled: true, networks: networks(), fallback: 'GoPay Demo', basic, smart: '4G' });
});

// At most 5 wrong PINs per phone number in 5 minutes.
const misses = new Map();
const WINDOW_MS = 5 * 60 * 1000;
function tooMany(key) {
  const now = Date.now();
  const list = (misses.get(key) || []).filter(t => now - t < WINDOW_MS);
  misses.set(key, list);
  return list.length >= 5;
}

r.post('/pin', (req, res) => {
  if (!ussdEnabled()) throw new HttpError(404, 'USSD is switched off');
  const pin = String(req.body?.pin || '');
  const msisdn = String(req.body?.msisdn || '').replace(/\D/g, '');
  if (!/^\d{4}$/.test(pin)) throw new HttpError(400, 'Enter 4 digits');
  if (!msisdn) throw new HttpError(400, 'No phone number');
  if (tooMany(msisdn)) throw new HttpError(429, 'Too many wrong PINs. Try again later.');
  const want = demoPin();
  // No USSD_DEMO_PIN set: any 4 digits are accepted and the page says "demo PIN".
  const good = !want || (want.length === pin.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(pin)));
  if (!good) { misses.get(msisdn).push(Date.now()); throw new HttpError(401, 'Wrong PIN'); }
  misses.delete(msisdn);
  res.json({ ok: true });
});

module.exports = r;
