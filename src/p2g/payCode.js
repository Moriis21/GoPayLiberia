// Pay codes and the Pay now link (extra, off unless PAY_CODES_ENABLED=true).
// Every bill gets a 6-digit pay code, easier to type than the reference on any phone. The code only points to the
// reference: paying still goes through the same lookup, quote and transfer as typing the reference.
//   GET /api/paycode/:code  -> the bill the code points to (no taxpayer name, phone or email)
//   GET /p/:code            -> the Pay now page linked from the SMS and email
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const { HttpError } = require('../errors');

const enabled = () => String(process.env.PAY_CODES_ENABLED || '').trim().toLowerCase() === 'true';
const CODE = /^\d{6}$/;

// The bill's code, created the first time it is needed. Codes are random, so they cannot be guessed from a reference.
async function codeFor(reference, client = db) {
  const { rows: [have] } = await client.query('SELECT code FROM pay_code WHERE reference=$1', [reference]);
  if (have) return have.code;
  for (let i = 0; i < 20; i++) {
    const code = String(crypto.randomInt(100000, 1000000));
    const { rows: [r] } = await client.query(
      `INSERT INTO pay_code (code, reference) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING code`, [code, reference]);
    if (r) return r.code;
    const { rows: [again] } = await client.query('SELECT code FROM pay_code WHERE reference=$1', [reference]);
    if (again) return again.code;   // created at the same moment by another message
  }
  throw new Error('No free pay code');
}

async function resolve(code) {
  if (!CODE.test(String(code || ''))) return null;
  const { rows: [r] } = await db.query(
    `SELECT o.reference, o.status, o.amount_due, o.currency, o.due_date::text AS due_date, o.payment_type, s.name AS service_name, a.name AS agency_name,
            (SELECT al.alias FROM agency_alias al WHERE al.agency_id=o.agency_id AND al.payment_type=o.payment_type ORDER BY al.alias LIMIT 1) AS alias
       FROM pay_code p JOIN payment_obligation o ON o.reference=p.reference JOIN service s ON s.id=o.service_id JOIN agency a ON a.id=o.agency_id
      WHERE p.code=$1`, [code]);
  return r || null;
}

const base = () => (process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');
const payLink = code => `${base()}/p/${code}`;
const ussdShort = () => (process.env.USSD_SHORT_CODE || '*227#').trim();
const directDial = code => `${ussdShort().replace(/#$/, '')}*${code}#`;

// At most 30 lookups a minute from one address, so codes cannot be tried one after another.
const LIMIT = 30, WINDOW_MS = 60 * 1000;
const seen = new Map();
function limited(req, _res, next) {
  const k = req.ip || 'unknown', now = Date.now();
  const list = (seen.get(k) || []).filter(t => now - t < WINDOW_MS);
  if (list.length >= LIMIT) return next(new HttpError(429, 'Too many tries. Try again in a minute.'));
  list.push(now); seen.set(k, list);
  if (seen.size > 10000) seen.clear();
  next();
}
const off = (_req, _res, next) => (enabled() ? next() : next(new HttpError(404, 'Not found')));

const api = express.Router();
api.get('/:code', off, limited, async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const r = await resolve(String(req.params.code).trim());
    if (!r) throw new HttpError(404, 'Unknown pay code');
    const ussd = String(process.env.USSD_ENABLED || '').trim().toLowerCase() === 'true';
    res.json({ code: req.params.code, reference: r.reference, alias: r.alias, paymentType: r.payment_type, status: r.status, agency: r.agency_name,
      service: r.service_name, amount: r.amount_due, currency: r.currency, dueDate: r.due_date, ussd: ussd ? directDial(req.params.code) : null });
  } catch (e) { next(e); }
});

const page = express.Router();
page.get('/p/:code', off, (_req, res) => res.sendFile(path.join(__dirname, '..', '..', 'public', 'paynow.html')));

module.exports = { enabled, codeFor, resolve, payLink, directDial, api, page };
