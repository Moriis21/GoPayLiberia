// Official branded receipt (OFFICIAL_RECEIPTS_ENABLED, on by default): one PDF for every channel (Sapo Wallet, Pay now,
// USSD by SMS link, email attachment, the phone simulator and the portal). The citizen copy and the agency copy are the
// same receipt; the agency copy is marked so.
//   GET /r/<token>  -> the receipt PDF. The token is random (not the receipt number) and rate-limited.
// The receipt shows the taxpayer name and amount, like the paper receipt an office would hand over; the payer's number is
// masked and no keys, tokens or account details are printed. /verify/<receipt no> stays minimal.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const db = require('../db');
const { HttpError } = require('../errors');
const { dateTime } = require('../util/time');

const enabled = () => String(process.env.OFFICIAL_RECEIPTS_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
const base = () => (process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');
const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
const NAVY = '#001346', BLUE = '#035AE8', INK = '#1E2A3A', MUTED = '#5E6B78', LINE = '#D9E1EA';
const LOGO = path.join(__dirname, '..', '..', 'docs', 'brand', 'GoPay Logo Small.png');

// The receipt's link, created the first time it is needed (22 random characters).
async function tokenFor(receiptNo) {
  const { rows: [have] } = await db.query('SELECT token FROM receipt_link WHERE receipt_no=$1', [receiptNo]);
  if (have) return have.token;
  const token = crypto.randomBytes(16).toString('base64url');
  const { rows: [r] } = await db.query(
    'INSERT INTO receipt_link (token, receipt_no) VALUES ($1,$2) ON CONFLICT (receipt_no) DO NOTHING RETURNING token', [token, receiptNo]);
  if (r) return r.token;
  return (await db.query('SELECT token FROM receipt_link WHERE receipt_no=$1', [receiptNo])).rows[0].token;
}
const linkFor = async receiptNo => `${base()}/r/${await tokenFor(receiptNo)}`;
const pathFor = async receiptNo => `/r/${await tokenFor(receiptNo)}`;

// How the citizen paid, noted as the wallet's pay call returns (the call itself is not changed).
const channelOf = req => {
  const from = String(req.get('referer') || '');
  if (/\/(ussd|phone)(\.html)?(\?|$|#)/.test(from)) return 'USSD';
  if (/[?&]code=\d{6}/.test(from)) return 'Pay now';
  return 'Wallet app';
};
function observePay(req, res, next) {
  if (req.method !== 'POST' || req.path !== '/pay') return next();
  const msisdn = String((req.body && req.body.msisdn) || '').replace(/\D/g, '');
  const channel = channelOf(req);
  const json = res.json.bind(res);
  res.json = body => {
    try {
      if (body && body.ok && body.transferId) {
        db.query(`INSERT INTO payment_channel (transfer_id, payer_masked, channel) VALUES ($1,$2,$3) ON CONFLICT (transfer_id) DO NOTHING`,
          [String(body.transferId), msisdn ? `****${msisdn.slice(-4)}` : null, channel]).catch(() => {});
      }
    } catch { /* never in the way of the payment */ }
    return json(body);
  };
  next();
}

async function data(receiptNo) {
  const { rows: [r] } = await db.query(
    `SELECT r.receipt_no, r.reference, r.transfer_id, r.party, r.service_name, r.amount, r.currency, r.issued_at,
            o.taxpayer_name, o.payment_type, o.paid_at, a.name AS agency_name,
            (SELECT code FROM pay_code p WHERE p.reference=r.reference) AS pay_code,
            (SELECT payer_dfsp_id FROM split_record s WHERE s.transfer_id::text=r.transfer_id::text) AS payer_dfsp,
            (SELECT payer_masked FROM payment_channel c WHERE c.transfer_id=r.transfer_id::text) AS payer_masked,
            (SELECT channel FROM payment_channel c WHERE c.transfer_id=r.transfer_id::text) AS channel
       FROM receipt r JOIN payment_obligation o ON o.reference=r.reference JOIN agency a ON a.id=o.agency_id
      WHERE r.receipt_no=$1`, [receiptNo]);
  if (!r) return null;
  const tid = String(r.transfer_id || '');
  return {
    receiptNo: r.receipt_no, agencyCopy: r.party === 'AGENCY', agency: r.agency_name, reference: r.reference, payCode: r.pay_code || null,
    service: r.service_name, paymentType: r.payment_type === 'CUSTOMS' ? 'Customs' : 'Domestic', taxpayer: r.taxpayer_name,
    amount: Number(r.amount).toFixed(2), currency: r.currency, fee: '0.00', paidAt: dateTime(r.paid_at || r.issued_at),
    paidFrom: [r.payer_dfsp, r.payer_masked].filter(Boolean).join(' ') || 'Not recorded', channel: r.channel || 'Not recorded',
    transferShort: tid.length > 13 ? `${tid.slice(0, 13)}...` : tid, verifyUrl: `${base()}/verify/${encodeURIComponent(r.receipt_no)}`,
  };
}

// A5 portrait, GoPay colours, standard fonts (no emoji, no em dashes).
async function pdf(receiptNo) {
  const d = await data(receiptNo);
  if (!d) return null;
  const qr = await QRCode.toBuffer(d.verifyUrl, { margin: 1, width: 300, color: { dark: NAVY } });
  const doc = new PDFDocument({ size: 'A5', margins: { top: 34, bottom: 30, left: 34, right: 34 },
    info: { Title: `Official receipt ${d.receiptNo}`, Author: 'GoPay Liberia', Subject: `${d.agency} receipt` } });
  const chunks = []; doc.on('data', c => chunks.push(c));
  const done = new Promise(r => doc.on('end', () => r(Buffer.concat(chunks))));
  const W = doc.page.width, L = 34, R = W - 34;
  if (fs.existsSync(LOGO)) doc.image(LOGO, L, 30, { height: 40 });
  doc.font('Helvetica-Bold').fontSize(11).fillColor(NAVY).text(d.agency, L + 120, 32, { width: R - L - 120, align: 'right' });
  doc.font('Helvetica-Bold').fontSize(16).fillColor(BLUE).text('Official receipt', L + 120, 48, { width: R - L - 120, align: 'right' });
  if (d.agencyCopy) {
    doc.roundedRect(R - 84, 70, 84, 16, 3).fill(NAVY);
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#FFFFFF').text('AGENCY COPY', R - 84, 74.5, { width: 84, align: 'center' });
  }
  doc.moveTo(L, 94).lineTo(R, 94).lineWidth(2).strokeColor(NAVY).stroke();
  // Amount paid
  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('Amount paid', L, 106);
  doc.font('Helvetica-Bold').fontSize(24).fillColor(NAVY).text(`${d.currency} ${d.amount}`, L, 118);
  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('Receipt number', L + 210, 106, { width: R - L - 210, align: 'right' });
  doc.font('Helvetica-Bold').fontSize(12).fillColor(INK).text(d.receiptNo, L + 150, 120, { width: R - L - 150, align: 'right' });
  // Details
  const rows = [['Reference', d.reference], ['Pay code', d.payCode || 'None'], ['Service', d.service], ['Payment type', d.paymentType],
    ['Taxpayer', d.taxpayer], ['Amount', `${d.currency} ${d.amount}`], ['Fee', `${d.currency} ${d.fee}`], ['Date and time', d.paidAt],
    ['Paid from', d.paidFrom], ['Payment channel', d.channel], ['Mojaloop transfer', d.transferShort]];
  let y = 158;
  for (const [k, v] of rows) {
    doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text(k, L, y, { width: 120 });
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text(String(v), L + 120, y, { width: R - L - 120, align: 'right' });
    y += 19;
    doc.moveTo(L, y - 5).lineTo(R, y - 5).lineWidth(0.5).strokeColor(LINE).stroke();
  }
  // Verification
  y += 8;
  doc.image(qr, L, y, { width: 86 });
  doc.font('Helvetica-Bold').fontSize(10).fillColor(NAVY).text('Verify this receipt', L + 100, y + 8);
  doc.font('Helvetica').fontSize(8.5).fillColor(INK).text(`Verify this receipt at ${d.verifyUrl}`, L + 100, y + 24, { width: R - L - 100, link: d.verifyUrl });
  doc.font('Helvetica').fontSize(8).fillColor(MUTED).text('Scan the code or open the address to check that this receipt is genuine.', L + 100, y + 52, { width: R - L - 100 });
  // Footer
  doc.page.margins.bottom = 0;   // the footer sits in the bottom margin, on the same page
  const fy = doc.page.height - 52;
  doc.moveTo(L, fy).lineTo(R, fy).lineWidth(0.5).strokeColor(LINE).stroke();
  doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(
    `Issued by GoPay Liberia for ${d.agency}. Paid through the national Mojaloop switch. Keep this receipt as proof of payment.`, L, fy + 8, { width: R - L, align: 'center' });
  doc.rect(0, doc.page.height - 8, W, 8).fill(BLUE);
  doc.end();
  return { buffer: await done, data: d };
}

// GET /r/<token>: at most 30 a minute from one address.
const hits = new Map();
function limited(req, _res, next) {
  const k = req.ip || 'unknown', t = Date.now();
  const list = (hits.get(k) || []).filter(x => t - x < 60000);
  if (list.length >= 30) return next(new HttpError(429, 'Too many requests. Try again in a minute.'));
  list.push(t); hits.set(k, list); if (hits.size > 10000) hits.clear();
  next();
}
const page = express.Router();
page.get('/r/:token', limited, (req, res, next) => (async () => {
  if (!enabled() || !TOKEN.test(req.params.token)) throw new HttpError(404, 'Not found');
  const { rows: [l] } = await db.query('SELECT receipt_no FROM receipt_link WHERE token=$1', [req.params.token]);
  const out = l && await pdf(l.receipt_no);
  if (!out) throw new HttpError(404, 'Not found');
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="receipt-${out.data.receiptNo}.pdf"`,
    'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' }).send(out.buffer);
})().catch(next));

module.exports = { enabled, tokenFor, linkFor, pathFor, data, pdf, page, observePay };

// Links for the screens: Sapo Wallet (by its own transfer ID, as GET /api/citizen/receipts/:transferId already is)
// and the portal (a revenue officer, for a PAID reference of the agency).
const { requireRole } = require('../auth');
const citizenApi = express.Router();
citizenApi.get('/receipts/:transferId/official', (req, res, next) => (async () => {
  if (!enabled()) throw new HttpError(404, 'Not found');
  const { rows: [r] } = await db.query("SELECT receipt_no FROM receipt WHERE transfer_id::text=$1 AND party='CITIZEN'", [req.params.transferId]);
  if (!r) throw new HttpError(404, 'Not found');
  res.json({ receiptNo: r.receipt_no, url: await pathFor(r.receipt_no) });
})().catch(next));
const portalApi = express.Router();
portalApi.get('/obligations/:ref/official-receipt', requireRole('REVENUE_ADMIN', 'ADMIN'), (req, res, next) => (async () => {
  if (!enabled()) throw new HttpError(404, 'Not found');
  const { rows: [r] } = await db.query(
    `SELECT r.receipt_no, o.agency_id FROM receipt r JOIN payment_obligation o ON o.reference=r.reference
      WHERE r.reference=$1 AND r.party='CITIZEN' AND o.status='PAID' ORDER BY r.issued_at DESC LIMIT 1`, [req.params.ref]);
  if (!r) throw new HttpError(404, 'No receipt for this reference');
  if (req.user.role !== 'ADMIN' && req.user.agencyId !== r.agency_id) throw new HttpError(404, 'No receipt for this reference');
  res.json({ receiptNo: r.receipt_no, url: await pathFor(r.receipt_no) });
})().catch(next));
module.exports.citizenApi = citizenApi;
module.exports.portalApi = portalApi;
