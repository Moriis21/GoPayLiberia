// Receipt verification (extra, off unless RECEIPT_VERIFY_ENABLED=true).
// A QR code on every receipt opens the public page /verify/<receipt number>, which says whether GoPay issued that
// receipt. It shows only the agency, service, amount, date, reference and a short transfer ID: no names or numbers.
const path = require('path');
const express = require('express');
const QRCode = require('qrcode');
const db = require('../db');
const { HttpError } = require('../errors');

const enabled = () => String(process.env.RECEIPT_VERIFY_ENABLED || '').trim().toLowerCase() === 'true';
const RECEIPT_NO = /^R[CA]-\d{8}-[0-9A-F]{6}$/;

// At most 30 checks a minute from one address.
const LIMIT = 30, WINDOW_MS = 60 * 1000;
const seen = new Map();
function limited(req, res, next) {
  const k = req.ip || 'unknown';
  const now = Date.now();
  const list = (seen.get(k) || []).filter(t => now - t < WINDOW_MS);
  if (list.length >= LIMIT) { res.set('Retry-After', '60'); return next(new HttpError(429, 'Too many checks. Try again in a minute.')); }
  list.push(now); seen.set(k, list);
  if (seen.size > 10000) seen.clear();
  next();
}
const off = (_req, _res, next) => (enabled() ? next() : next(new HttpError(404, 'Not found')));
// The address a phone will open: PUBLIC_BASE_URL when set, otherwise the address this request came in on.
const base = req => process.env.PUBLIC_BASE_URL || `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`;

const api = express.Router();
api.get('/config', (_req, res) => res.json({ enabled: enabled() }));
api.get('/:no/qr.png', off, limited, async (req, res, next) => {
  try {
    const no = String(req.params.no).toUpperCase();
    if (!RECEIPT_NO.test(no)) throw new HttpError(404, 'Not found');
    const png = await QRCode.toBuffer(`${base(req)}/verify/${no}`, { type: 'png', margin: 1, width: 240, errorCorrectionLevel: 'M' });
    res.type('png').set('Cache-Control', 'public, max-age=86400').send(png);
  } catch (e) { next(e); }
});
api.get('/:no', off, limited, async (req, res, next) => {
  try {
    const no = String(req.params.no).trim().toUpperCase();
    res.set('Cache-Control', 'no-store');
    if (!RECEIPT_NO.test(no)) return res.status(404).json({ valid: false, receiptNo: no.slice(0, 40) });
    const { rows: [r] } = await db.query(
      `SELECT r.receipt_no, r.party, r.reference, r.transfer_id, r.service_name, r.amount, r.currency, r.issued_at, a.name AS agency_name
         FROM receipt r JOIN payment_obligation o ON o.reference=r.reference JOIN agency a ON a.id=o.agency_id WHERE r.receipt_no=$1`, [no]);
    if (!r) return res.status(404).json({ valid: false, receiptNo: no });
    res.json({ valid: true, receiptNo: r.receipt_no, kind: r.party === 'AGENCY' ? 'Agency receipt' : 'Payment receipt', agency: r.agency_name,
      service: r.service_name, amount: r.amount, currency: r.currency, date: r.issued_at, reference: r.reference,
      transferId: `${String(r.transfer_id).slice(0, 8)}...` });
  } catch (e) { next(e); }
});

// The public page itself.
const page = express.Router();
page.get('/verify/:no', off, (_req, res) => res.sendFile(path.join(__dirname, '..', '..', 'public', 'verify.html')));

module.exports = { api, page, enabled };
