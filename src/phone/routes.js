// Citizen phone simulator (extra, off unless PHONE_SIMULATOR_ENABLED=true). Read-only: it shows the SMS and emails GoPay
// already sent, and only for the demo SIM numbers (the same list Sapo Wallet offers). An email is shown only when it was
// sent about a bill whose citizen phone is the chosen demo SIM, so typing someone else's email address shows nothing.
// Paying from the phone uses the existing pages and endpoints (Sapo Wallet, USSD); nothing here touches a payment.
const express = require('express');
const QRCode = require('qrcode');
const db = require('../db');
const ml = require('../mojaloop');
const { HttpError } = require('../errors');
const notify = require('../notify/service');

const enabled = () => String(process.env.PHONE_SIMULATOR_ENABLED || '').trim().toLowerCase() === 'true';

// The same demo wallets as GET /api/citizen/accounts.
async function demoSims() {
  if (ml.mode !== 'mock') return (process.env.CITIZEN_DEMO_MSISDNS || '').split(',').map(m => m.trim()).filter(Boolean);
  const { rows } = await db.query("SELECT id_value AS msisdn FROM mock_party WHERE id_type='MSISDN' AND balance IS NOT NULL ORDER BY id_value");
  return rows.map(r => r.msisdn);
}

// At most 40 inbox calls a minute from one address (the phone polls every 5 seconds).
// MOBILE_DEVICE_MODE: 120, as several real phones can reach the app through one tunnel address.
const WINDOW_MS = 60 * 1000;
const limitNow = () => (require('../mobile').on() ? 120 : 40);
const seen = new Map();
function limited(req, _res, next) {
  const k = req.ip || 'unknown', now = Date.now();
  const list = (seen.get(k) || []).filter(t => now - t < WINDOW_MS);
  if (list.length >= limitNow()) return next(new HttpError(429, 'Too many requests. Try again in a minute.'));
  list.push(now); seen.set(k, list);
  if (seen.size > 10000) seen.clear();
  next();
}
const off = (_req, _res, next) => (enabled() ? next() : next(new HttpError(404, 'Not found')));
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

async function who(q) {
  const msisdn = String(q.msisdn || '').replace(/[\s-]/g, '');
  if (!(await demoSims()).includes(msisdn)) throw new HttpError(403, 'Only the demo SIM numbers can be used on the phone simulator');
  const email = String(q.email || '').trim().toLowerCase();
  return { msisdn, email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null };
}

// An email's official receipt attachment: its number and link (the PDF opens inside the phone).
async function receiptOf(receiptNo) {
  const official = require('../p2g/officialReceipt');
  return official.enabled() ? { receiptNo, receiptPath: await official.pathFor(receiptNo) } : {};
}

// SMS to the SIM, and emails to the typed address about this SIM's bills.
async function inbox({ msisdn, email }, sinceId = 0, id = null) {
  const { rows } = await db.query(
    `SELECT m.id, m.channel, m.type, m.agency_id, m.subject, m.body, m.item_id, m.attachment, m.created_at, a.name AS agency_name
       FROM message m LEFT JOIN agency a ON a.id=m.agency_id
      WHERE m.id > $3 AND ($4::bigint IS NULL OR m.id = $4)
        AND ((m.channel='SMS' AND m.recipient=$1)
          OR (m.channel='EMAIL' AND $2::text IS NOT NULL AND lower(m.recipient)=$2 AND m.item_type='reference'
              AND EXISTS (SELECT 1 FROM payment_obligation o WHERE o.reference=m.item_id AND o.citizen_msisdn=$1)))
      ORDER BY m.id DESC LIMIT 100`, [msisdn, email, sinceId, id]);
  const senders = new Map();
  const sender = async agencyId => {
    if (!senders.has(agencyId)) senders.set(agencyId, (await notify.settings(agencyId)).sender);
    return senders.get(agencyId);
  };
  const out = [];
  for (const r of rows) {
    out.push({ id: Number(r.id), channel: r.channel, type: r.type, sender: r.channel === 'SMS' ? (await sender(r.agency_id)) || 'GoPay' : (r.agency_name || 'GoPay'),
      subject: r.subject, body: r.body, reference: r.item_id, attachment: r.attachment && r.attachment.startsWith('RECEIPT:') ? 'receipt' : !!(r.attachment && r.attachment.startsWith('QR:')),
      ...(r.attachment && r.attachment.startsWith('RECEIPT:') ? await receiptOf(r.attachment.slice(8)) : {}), createdAt: r.created_at });
  }
  return out;
}

const api = express.Router();
// When on, the portal also gets the demo SIMs and the demo email, to fill the Issue reference form in one click.
const DEMO_EMAIL = 'citizen.demo@example.org';
const howItWorks = () => String(process.env.HOW_IT_WORKS_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
api.get('/config', wrap(async (_req, res) => res.json(enabled() ? { enabled: true, sims: await demoSims(), demoEmail: DEMO_EMAIL, howItWorks: howItWorks() } : { enabled: false })));
// Phone realism (PHONE_SOUNDS_ENABLED, on unless set to false): sounds, power button, Home and Back on the citizen phone and
// /ussd.html. Look and sound only; the page itself makes the sounds.
const sounds = () => String(process.env.PHONE_SOUNDS_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
api.get('/realism', (_req, res) => res.set('Cache-Control', 'no-cache').json({ sounds: sounds() }));
api.get('/inbox', off, limited, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await inbox(await who(req.query), Number(req.query.since) || 0));
}));
// The QR payment notice attached to an email, as a picture.
api.get('/attachment/:id.png', off, limited, wrap(async (req, res) => {
  const [m] = await inbox(await who(req.query), 0, Number(req.params.id) || 0);
  if (!m || m.channel !== 'EMAIL' || !m.attachment) throw new HttpError(404, 'Not found');
  const { rows: [r] } = await db.query('SELECT attachment FROM message WHERE id=$1', [m.id]);
  const png = await QRCode.toBuffer(r.attachment.slice(3), { margin: 2, width: 480 });
  res.type('png').set('Cache-Control', 'no-store').send(png);
}));

module.exports = { api, enabled, demoSims, sounds };
