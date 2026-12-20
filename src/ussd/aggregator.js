// Real USSD through an aggregator or operator (USSD_PROVIDER=aggregator; default simulated, and then none of this answers).
// The standard callback that Africa's Talking and most aggregators use: for every step of a session they POST
//   sessionId, serviceCode, phoneNumber, text   (text = every answer so far, joined by "*", "" on the first request)
// and show our reply: "CON <screen>" waits for the next answer, "END <screen>" closes the session.
// The menus are the SAME USSD session the simulator runs (public/ussd-core.js), and it pays through the SAME citizen
// endpoints as Sapo Wallet (/api/citizen/lookup, /pay, /release), called inside this server. No payment logic here.
//   POST /api/ussd/callback/<USSD_CALLBACK_TOKEN>   the address to give the aggregator (form or JSON)
//   USSD_ALLOW_IPS = the aggregator's addresses (optional, comma separated): any other caller gets 404.
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const { Session } = require('../../public/ussd-core');
const { ussdEnabled } = require('../notify/service');
const { requireRole } = require('../auth');
const { HttpError } = require('../errors');

const env = k => String(process.env[k] ?? '').trim();
const on = () => env('USSD_PROVIDER').toLowerCase() === 'aggregator' && ussdEnabled();
const SESSION_MS = 180 * 1000;   // a USSD session lives at most 180 seconds, like the simulator's
const CANON = '*227#';           // the menus' own code; the aggregator's service code can be anything
const MAX_SESSIONS = 5000;

// ---------- Calling GoPay's own citizen endpoints, inside this server ----------
const loops = new WeakMap();
function loopback(app) {
  if (!loops.has(app)) {
    loops.set(app, new Promise((resolve, reject) => {
      const s = http.createServer(app);
      s.listen(0, '127.0.0.1', () => { s.unref(); resolve(`http://127.0.0.1:${s.address().port}`); });
      s.on('error', reject);
    }));
  }
  return loops.get(app);
}
function apiFor(app) {
  return async (method, url, body) => {
    try {
      const r = await fetch(`${await loopback(app)}${url}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), referer: 'http://localhost/ussd.html' },
        body: body ? JSON.stringify(body) : undefined });
      let b = null; try { b = await r.json(); } catch { /* empty */ }
      return { status: r.status, body: b };
    } catch { return { status: 0, body: { message: 'Service not available. Try again later.' } }; }
  };
}

// ---------- The phone: a demo number for a mapped real phone, otherwise the caller's own number ----------
function walletNumber(phoneNumber) {
  const demo = require('../notify/realSend').demoFor(phoneNumber);
  return demo || String(phoneNumber || '').replace(/\D/g, '');
}

// ---------- Sessions ----------
const sessions = new Map();
const lastReceipt = new Map();   // "3. My last receipt", per wallet number
const store = { get: m => lastReceipt.get(m) || null, set: (m, t) => lastReceipt.set(m, t) };
function forget(id) {
  const s = sessions.get(id);
  if (!s) return;
  clearTimeout(s.timer);
  sessions.delete(id);
}
function expire(id) {
  const s = sessions.get(id);
  if (!s) return;
  forget(id);
  s.session.timeout().catch(() => {});   // frees a bill held at the switch: nothing is charged
}
function cfgFor() {
  return { demoPin: !env('USSD_DEMO_PIN'), payCodes: require('../p2g/payCode').enabled(), officialReceipt: require('../p2g/officialReceipt').enabled() };
}

// One aggregator request in, one reply ("CON ..." or "END ...") out.
async function handle(app, { sessionId, serviceCode, phoneNumber, text }) {
  const id = String(sessionId || '').slice(0, 100);
  if (!id || !phoneNumber) return 'END Request not understood.';
  const parts = String(text ?? '') === '' ? [] : String(text).split('*');
  let s = sessions.get(id);
  let screen;
  if (!s) {
    if (sessions.size >= MAX_SESSIONS) return 'END Service busy. Try again shortly.';
    const msisdn = walletNumber(phoneNumber);
    const cfg = cfgFor();
    const session = Session({ api: apiFor(app), msisdn, shortCode: CANON, demoPin: cfg.demoPin, payCodes: cfg.payCodes, officialReceipt: cfg.officialReceipt, store });
    s = { session, used: 0, timer: null, msisdn };
    sessions.set(id, s);
    s.timer = setTimeout(() => expire(id), SESSION_MS); s.timer.unref();
    // Dialled with a pay code (for example *384*227*123456#): the aggregator sends the code as the first answer.
    if (parts.length && /^\d{6}$/.test(parts[0]) && cfg.payCodes) { s.used = 1; screen = await session.input(`*227*${parts[0]}#`); }
    else screen = await session.input(CANON);
  }
  // Every answer the phone sent that this session has not seen yet, in order.
  while (!s.session.ended && s.used < parts.length) {
    screen = await s.session.input(parts[s.used]);
    s.used++;
  }
  // Nothing new (the aggregator sent the same request again): the same screen again.
  if (!screen) screen = s.last || { text: 'Session ended.', done: true };
  s.last = screen;
  if (screen.done || s.session.ended) forget(id);
  return `${screen.done ? 'END' : 'CON'} ${screen.text}`;
}

// ---------- Routes ----------
const tokenOk = t => {
  const want = env('USSD_CALLBACK_TOKEN');
  if (want.length < 16 || typeof t !== 'string' || t.length !== want.length) return false;
  return crypto.timingSafeEqual(Buffer.from(t), Buffer.from(want));
};
const ipOk = req => {
  const allow = env('USSD_ALLOW_IPS').split(',').map(x => x.trim()).filter(Boolean);
  if (!allow.length) return true;
  const ip = String(req.ip || '').replace(/^::ffff:/, '');
  return allow.includes(ip);
};
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const r = express.Router();
r.use('/callback', express.urlencoded({ extended: false, limit: '16kb' }));
r.post('/callback/:token', wrap(async (req, res) => {
  if (!on() || !tokenOk(req.params.token) || !ipOk(req)) return res.status(404).type('text/plain').send('Not found');
  const b = req.body || {};
  // The reply is plain text. The PIN is part of "text" (that is how USSD works): it is never logged or stored here.
  res.type('text/plain').set('Cache-Control', 'no-store').send(await handle(req.app, { sessionId: b.sessionId, serviceCode: b.serviceCode, phoneNumber: b.phoneNumber, text: b.text }));
}));
// Administrators: the "USSD callback test" page sends made-up aggregator requests through the same handler.
r.get('/callback-test/config', requireRole('ADMIN'), wrap(async (_req, res) => {
  if (!on()) throw new HttpError(404, 'Not found');
  const sims = await require('../phone/routes').demoSims();
  const map = require('../notify/realSend').deviceMap();
  res.json({ serviceCode: env('USSD_SERVICE_CODE') || '*384*227#', phones: [...sims.map(m => ({ phoneNumber: `+${m}`, label: `+${m} (demo wallet)` })),
    ...Object.entries(map).map(([demo]) => ({ phoneNumber: `real:${demo}`, label: `Mapped real phone for ${demo}` }))],
    callbackPath: '/api/ussd/callback/<USSD_CALLBACK_TOKEN>', tokenSet: env('USSD_CALLBACK_TOKEN').length >= 16, ipList: !!env('USSD_ALLOW_IPS') });
}));
r.post('/callback-test', requireRole('ADMIN'), wrap(async (req, res) => {
  if (!on()) throw new HttpError(404, 'Not found');
  const b = req.body || {};
  // "real:<demo>" stands for the mapped real phone without showing its number on the page.
  const phoneNumber = String(b.phoneNumber || '').startsWith('real:') ? require('../notify/realSend').realNumberFor(String(b.phoneNumber).slice(5)) : String(b.phoneNumber || '');
  if (!phoneNumber) throw new HttpError(400, 'Choose a phone');
  const request = { sessionId: String(b.sessionId || ''), serviceCode: String(b.serviceCode || '*384*227#'), phoneNumber, text: String(b.text ?? '') };
  const reply = await handle(req.app, request);
  res.json({ request: { ...request, phoneNumber: require('../notify/realSend').maskNo(phoneNumber), text: request.text.replace(/(^|\*)(\d{4})$/, '$1****') }, reply });
}));

module.exports = { router: r, handle, on, sessions, _expire: expire };
