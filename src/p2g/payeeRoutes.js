// HTTP backend for the SDK scheme adapters (MOJALOOP_MODE=sdk).
// Point the agency payee DFSP adapter's BACKEND_ENDPOINT at  <this server>/sdk-backend
// and the government payer DFSP adapter's BACKEND_ENDPOINT at the same base for bulk callbacks.
// Protect this path at the network level (only the adapters may reach it) or set SDK_BACKEND_TOKEN.
const express = require('express');
const pb = require('./payeeBackend');
const ml = require('../mojaloop');

const r = express.Router();
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

r.use((req, res, next) => {
  const token = process.env.SDK_BACKEND_TOKEN;
  if (token && req.headers.authorization !== `Bearer ${token}`) return res.status(401).json({ statusCode: '3000', message: 'Unauthorised' });
  next();
});

const sendErr = (res, e) => res.status(e.errorCode?.startsWith('3') ? 404 : 400).json({ statusCode: e.errorCode, message: e.errorDescription });
const kv = obj => Object.entries(obj || {}).map(([key, value]) => ({ key, value: String(value) }));

r.get('/parties/:idType/:idValue/:idSubValue', wrap(async (req, res) => {
  const out = await pb.getParty(req.params.idValue, req.params.idSubValue);
  if (!out.ok) return sendErr(res, out);
  res.json({ idType: req.params.idType, idValue: req.params.idValue, idSubValue: req.params.idSubValue,
    displayName: out.name, firstName: out.name, lastName: '', extensionList: kv(out.extensions) });
}));
// A bare alias lookup (no reference) resolves to the agency itself.
r.get('/parties/:idType/:idValue', wrap(async (req, res) => {
  res.status(404).json({ statusCode: '3204', message: 'APP-REF-UNKNOWN: A payment reference is required' });
}));

r.post('/quoterequests', wrap(async (req, res) => {
  const b = req.body;
  const out = await pb.quoteRequest({ transferId: b.transactionId, to: b.to, amount: b.amount, currency: b.currency });
  if (!out.ok) return sendErr(res, out);
  res.json({ quoteId: b.quoteId, transactionId: b.transactionId, transferAmount: b.amount, transferAmountCurrency: b.currency,
    payeeReceiveAmount: b.amount, payeeReceiveAmountCurrency: b.currency, payeeFspFeeAmount: out.payeeFspFee,
    payeeFspFeeAmountCurrency: b.currency, payeeFspCommissionAmount: out.payeeFspCommission,
    payeeFspCommissionAmountCurrency: b.currency, expiration: out.expiration });
}));

r.post('/transfers', wrap(async (req, res) => {
  const b = req.body;
  const to = b.to || b.quoteRequest?.body?.payee?.partyIdInfo && {
    idType: b.quoteRequest.body.payee.partyIdInfo.partyIdType, idValue: b.quoteRequest.body.payee.partyIdInfo.partyIdentifier,
    idSubValue: b.quoteRequest.body.payee.partyIdInfo.partySubIdOrType };
  const out = await pb.prepareTransfer({ transferId: b.transferId, to, amount: b.amount, currency: b.currency,
    payerFsp: b.from?.fspId || b.quote?.payer?.partyIdInfo?.fspId, quoteTransactionId: b.quote?.transactionId || b.quoteRequest?.body?.transactionId });
  if (!out.ok) return sendErr(res, out);
  res.json({ homeTransactionId: b.transferId, transferId: b.transferId });
}));

// Transfer state notification from the adapter (after PATCH from the switch).
r.put('/transfers/:transferId', wrap(async (req, res) => {
  const b = req.body || {};
  const state = b.currentState || b.finalNotification?.transferState || b.transferState;
  if (['COMPLETED', 'COMMITTED'].includes(state)) {
    await pb.transferCommitted({ transferId: req.params.transferId, completedAt: b.finalNotification?.completedTimestamp || b.completedTimestamp,
      payerFsp: b.from?.fspId });
  } else if (['ABORTED', 'ERROR_OCCURRED', 'EXPIRED'].includes(state)) {
    await pb.transferAborted({ transferId: req.params.transferId });
  }
  res.status(200).json({});
}));

// G2P bulk results from the government payer DFSP adapter.
r.put('/bulkTransactions/:bulkTransactionId', wrap(async (req, res) => {
  if (ml.handleBulkCallback) await ml.handleBulkCallback(req.params.bulkTransactionId, req.body || {});
  res.status(200).json({});
}));

module.exports = r;
