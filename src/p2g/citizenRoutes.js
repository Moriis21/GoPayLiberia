// Payer DFSP simulator API behind the citizen app (P2G-04 .. P2G-08).
// It plays the citizen's own bank or wallet: it looks up the reference through the switch,
// shows the bill, and sends the payment as a Mojaloop transfer to the agency's alias.
const express = require('express');
const db = require('../db');
const ml = require('../mojaloop');
const { expectPayer, forgetExpectedPayer, refusalSince } = require('./payeeBackend');
const config = require('../config');
const { HttpError, plainMessage } = require('../errors');
const { audit } = require('../audit');
const { isValidAmount, fmt } = require('../money');

const r = express.Router();
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// "APP-REF-PAID: ..." in a Mojaloop error description carries the application reason.
// Through Pivotal it arrives inside the payee's error text, so it is searched for anywhere.
const appCode = e => (/(APP-[A-Z-]+):/.exec(e?.errorDescription || '') || [])[1] || e?.appCode || null;
// When the switch only reports a timeout or gives no reason, use the reason our agency connector gave for this
// reference during this request (it refused before any transfer, so no money moved).
const withPayeeReason = (e, alias, ref, since) => {
  if (appCode(e) || e.errorCode === '3204') return e;
  const r = refusalSince(String(alias) + String(ref), since);
  return r ? { ...e, errorCode: r.errorCode, errorDescription: r.errorDescription } : e;
};
const explain = (e, lookup) => {
  const code = appCode(e) || (lookup && e.errorCode === '3204' ? 'APP-REF-UNKNOWN' : e.errorCode);
  return { errorCode: e.errorCode, appCode: appCode(e), message: plainMessage(code, e.errorDescription) };
};

async function citizenAccount(msisdn) {
  if (ml.mode === 'mock') {
    const { rows: [p] } = await db.query("SELECT * FROM mock_party WHERE id_type='MSISDN' AND id_value=$1 AND balance IS NOT NULL", [msisdn]);
    if (!p) throw new HttpError(404, 'Wallet not found at this DFSP');
    return { msisdn, fspId: p.fsp_id, name: p.name, balance: p.balance };
  }
  if (!process.env.CITIZEN_DFSP_ID) throw new HttpError(500, 'CITIZEN_DFSP_ID is not configured');
  return { msisdn, fspId: process.env.CITIZEN_DFSP_ID };
}

r.get('/accounts', wrap(async (_req, res) => {
  if (ml.mode !== 'mock') return res.json((process.env.CITIZEN_DEMO_MSISDNS || '').split(',').filter(Boolean).map(m => ({ msisdn: m.trim() })));
  const { rows } = await db.query("SELECT id_value AS msisdn, name, fsp_id, balance FROM mock_party WHERE id_type='MSISDN' AND balance IS NOT NULL ORDER BY id_value");
  res.json(rows);
}));

r.get('/billers', wrap(async (_req, res) => {
  const { rows } = await db.query(
    `SELECT al.alias, al.payment_type, a.name AS agency_name FROM agency_alias al JOIN agency a ON a.id=al.agency_id
      WHERE a.status='ACTIVE' ORDER BY a.name, al.payment_type`);
  res.json(rows);
}));

// Step 4: validate the reference through discovery (GET /parties/BUSINESS/{alias}/{reference}).
r.post('/lookup', wrap(async (req, res) => {
  const { alias, reference, msisdn } = req.body;
  if (!alias || !reference) throw new HttpError(400, 'Choose the payment type and enter the reference');
  const ref = String(reference).trim().toUpperCase();
  const since = Date.now();
  // With the paying wallet known, the Pivotal connector holds the citizen's own transfer for "Confirm and pay".
  const p = await ml.lookupParty({ idType: 'BUSINESS', idValue: alias, subIdValue: ref, payerMsisdn: msisdn ? String(msisdn) : undefined },
    config.sdk.citizenOutboundUrl);
  if (!p.ok) return res.status(422).json({ ok: false, ...explain(withPayeeReason(p, alias, ref, since), true) });
  res.json({ ok: true, alias, reference: ref, taxpayerName: p.name, payeeFsp: p.fspId, ...p.extensions, ...(p.holdId ? { holdId: p.holdId } : {}) });
}));

// "Cancel", "Back" or leaving the bill screen: decline the transfer held by "Find my bill" (nothing moves).
r.post('/release', wrap(async (req, res) => {
  const { holdId, msisdn } = req.body || {};
  if (!holdId || typeof ml.releaseHold !== 'function') return res.json({ released: false });
  res.json(await ml.releaseHold(holdId, msisdn));
}));

// Step 5: confirm and pay (POST /quotes, POST /transfers through the switch).
r.post('/pay', wrap(async (req, res) => {
  const { msisdn, alias, reference, amount, currency, paymentType, holdId } = req.body;
  if (!msisdn || !alias || !reference || !currency) throw new HttpError(400, 'Missing payment details');
  if (!isValidAmount(String(amount))) throw new HttpError(400, 'Enter a valid amount');
  const acct = await citizenAccount(msisdn);
  const ref = String(reference).trim().toUpperCase();
  expectPayer(ref, acct.fspId);
  const since = Date.now();   // so the payee side can record the payer DFSP even if the connector does not pass it
  const t = await ml.transfer({ payerFsp: acct.fspId, payer: { idType: 'MSISDN', idValue: msisdn },
    payee: { idType: 'BUSINESS', idValue: alias, idSubValue: ref }, amount: fmt(amount), currency,
    note: `Government payment ${ref}`, extensions: { paymentReference: ref, paymentType: paymentType || '' }, holdId: holdId || undefined });
  if (t.status !== 'COMMITTED') {
    forgetExpectedPayer(ref);
    // Keep the switch's own answer: the screen shows a plain message, support needs the original (CR-03).
    await audit('citizen', 'CITIZEN_PAYMENT_FAILED', 'payment', ref, {
      alias, amount: fmt(amount), currency, payerFsp: acct.fspId, payer: `****${String(msisdn).slice(-4)}`,
      transferId: t.transferId || null, pivotalId: t.pivotalId || null, errorCode: t.errorCode || null,
      errorDescription: t.errorDescription || null, switchAnswer: t.switchAnswer || null }).catch(() => {});
  }
  if (t.status !== 'COMMITTED') return res.status(422).json({ ok: false, transferId: t.transferId, ...explain(withPayeeReason(t, alias, ref, since), false) });
  // In sdk mode the payee's commit notification may arrive a moment later: wait briefly for the receipt.
  let receipt;
  for (let i = 0; i < 20 && !receipt; i++) {
    ({ rows: [receipt] } = await db.query(
      `SELECT r.*, o.taxpayer_name, o.payment_type, a.name AS agency_name FROM receipt r JOIN payment_obligation o ON o.reference=r.reference
         JOIN agency a ON a.id=o.agency_id WHERE r.transfer_id=$1 AND r.party='CITIZEN'`, [t.transferId]));
    if (!receipt) await new Promise(x => setTimeout(x, 250));
  }
  res.json({ ok: true, transferId: t.transferId, receipt: receipt || null });
}));

r.get('/receipts/:transferId', wrap(async (req, res) => {
  const { rows: [receipt] } = await db.query(
    `SELECT r.*, o.taxpayer_name, o.payment_type, a.name AS agency_name FROM receipt r JOIN payment_obligation o ON o.reference=r.reference
       JOIN agency a ON a.id=o.agency_id WHERE r.transfer_id=$1 AND r.party='CITIZEN'`, [req.params.transferId]);
  if (!receipt) throw new HttpError(404, 'Receipt not found');
  res.json(receipt);
}));

module.exports = r;
