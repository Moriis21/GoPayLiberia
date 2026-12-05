// Backend for the Pivotal ThitsaWallet connector of the agency's collection DFSP (MOJALOOP_MODE=pivotal).
//
// Set the connector's BACKEND_ENDPOINT to   <this server>/pivotal-backend/<collection DFSP id>/
// (or <this server>/pivotal-backend/ when only one collection DFSP exists), with IS_CALCULATE_FEE=false.
// The connector then calls, in this order:
//   POST find_user_quote?mobile=<reference>                       discovery: who is being paid (P2G-04)
//   POST calculate_fee      { mobile, amount }                    quote: exact amount check and reservation (P2G-06, P2G-07)
//   POST credit_amount      { mobile, amount, mojaloopTransferId } after the switch commits: mark Paid, receipts, split
// "mobile" carries the agency alias followed by the reference, letters and digits only: alias LRA-CUS with
// reference LRA-C-0001 arrives as LRACUSLRAC0001. The alias decides the payment type (P2G-04).
//
// Errors use the connector's format { statusCode, message, localeMessage, detailedDescription }.
// The connector maps 3204 to "party not found" and any other code to a generic payee error; the message,
// which starts with an APP- code, reaches the payer in the error description.
//
// Only the connector should reach this path: restrict it at the network level, set PIVOTAL_BACKEND_ALLOW_IPS, or
// (behind a tunnel, where every caller looks local) set PIVOTAL_BACKEND_TOKEN. With a token the only accepted path is
//   <this server>/pivotal-backend/<collection DFSP id>/<token>/   and every other path answers 404.
const crypto = require('crypto');
const express = require('express');
const config = require('../config');
const pb = require('./payeeBackend');
const { fmt } = require('../money');
const { journal, toInternalId } = require('../mojaloop/pivotalClient');

const r = express.Router({ mergeParams: true });
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

r.use((req, res, next) => {
  const allow = config.pivotal.backendAllowIps;
  const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (allow.length && !allow.includes(ip)) return res.status(403).json(errorBody({ errorCode: '3000', errorDescription: 'Not allowed' }));
  next();
});

function errorBody(e) {
  return { statusCode: String(e.errorCode || '5000'), message: e.errorDescription || 'Payment not accepted',
    localeMessage: e.errorDescription || 'Payment not accepted', detailedDescription: e.errorDescription || '' };
}
const sendErr = (res, e) => res.status(String(e.errorCode).startsWith('3') ? 404 : 400).json(errorBody(e));

// Java long for the connector's transactionId, stable for a given transfer (safe integer range).
const numericId = transferId => parseInt(String(transferId).replace(/-/g, '').slice(0, 12), 16);

const handlers = express.Router({ mergeParams: true });

handlers.post('/find_user_quote', wrap(async (req, res) => {
  const out = await pb.pivotalLookup(req.query.mobile, req.params.dfsp);
  if (!out.ok) { pb.noteRefusal(req.query.mobile, out); return sendErr(res, out); }
  const o = out.obligation;
  res.json({ userId: o.reference, nric: '', firstName: o.taxpayer_name, lastName: '', displayName: o.taxpayer_name,
    mobile: String(req.query.mobile), address: o.agency_name, payerDfspId: '', amount: Number(fmt(o.amount_due)) });
}));

handlers.post('/calculate_fee', wrap(async (req, res) => {
  const out = await pb.pivotalQuote(req.body?.mobile, req.body?.amount, req.params.dfsp);
  if (!out.ok) { pb.noteRefusal(req.body?.mobile, out); return sendErr(res, out); }
  res.json({ fee: 0 });
}));

handlers.post('/credit_amount', wrap(async (req, res) => {
  const b = req.body || {};
  const transferId = toInternalId(b.mojaloopTransferId);
  if (!transferId) return sendErr(res, { errorCode: '3100', errorDescription: 'APP-BAD-TRANSFER-ID: mojaloopTransferId is missing or not a ULID or UUID' });
  // The payer DFSP, if the connector passes it on: in the body, or in the FSPIOP source header.
  const payerFsp = [b.payerFspId, b.payerFsp, b.payerDfspId, b.payerDfsp, b.fspId, b.from?.fspId, b.payer?.fspId, req.get('fspiop-source')]
    .map(pb.cleanFsp).find(Boolean) || null;
  const out = await pb.pivotalCredit(b.mobile, b.amount, transferId, req.params.dfsp, payerFsp);
  // Record the incoming transfer for reconciliation whatever the outcome: the switch has committed it.
  await journal({ pivotalId: b.mojaloopTransferId, direction: 'INBOUND', purpose: 'P2G',
    payeeFsp: out.obligation?.collection_dfsp_id || req.params.dfsp || null, payeeId: b.mobile,
    reference: out.obligation?.reference || null, amount: b.amount || 0, currency: out.obligation?.currency || 'USD', state: 'COMPLETED' });
  if (!out.ok) return sendErr(res, out);
  const amount = Number(fmt(b.amount));
  res.json({ transactionId: numericId(transferId), ledgerId: 0, walletId: 0, amount, transactionType: 'CREDIT',
    actionType: 'GOVERNMENT_COLLECTION', balanceBefore: 0, balanceAfter: amount });
}));

const TOKEN = config.pivotal.backendToken;
const sameToken = t => {
  const a = Buffer.from(String(t || '')), b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
if (TOKEN) {
  r.use('/:dfsp/:token', (req, res, next) => (sameToken(req.params.token) ? next()
    : res.status(404).json(errorBody({ errorCode: '3000', errorDescription: 'Not found' }))), handlers);
  r.use((req, res) => res.status(404).json(errorBody({ errorCode: '3000', errorDescription: 'Not found' })));
} else {
  r.use('/:dfsp', handlers);
  r.use('/', handlers);
}

module.exports = r;
