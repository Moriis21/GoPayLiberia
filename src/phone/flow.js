// "How it works" on the citizen phone simulator (HOW_IT_WORKS_ENABLED, on by default with PHONE_SIMULATOR_ENABLED).
// Shows how the CURRENT payment of a demo SIM moves through Mojaloop, from the app's own records only:
//   - the wallet's Find my bill and Confirm and pay calls, observed as they pass (nothing in them is changed),
//   - the audit log (QUOTE_RESERVED at calculate_fee, PAID_AND_SPLIT at credit_amount),
//   - the transfer record (mock_transfer or pivotal_transfer), the split record, the receipts and the messages.
// A step that has not happened has no time; a refused step carries the plain reason and the Mojaloop code.
// Read-only, demo SIMs only, no tokens or keys.
const express = require('express');
const db = require('../db');
const ml = require('../mojaloop');
const { HttpError } = require('../errors');
const phone = require('./routes');

const enabled = () => phone.enabled() && String(process.env.HOW_IT_WORKS_ENABLED ?? 'true').trim().toLowerCase() !== 'false';

// The current payment of each demo SIM, in memory (a restart forgets it, the records stay).
const flows = new Map();
const now = () => new Date().toISOString();

// Watches POST /api/citizen/lookup and /pay (Sapo Wallet and USSD use both). Only reads the request and the reply.
function watch(req, res, next) {
  if (req.method !== 'POST' || !['/lookup', '/pay'].includes(req.path) || !enabled()) return next();
  const msisdn = String((req.body && req.body.msisdn) || '').replace(/[\s-]/g, '');
  const reference = String((req.body && req.body.reference) || '').trim().toUpperCase();
  if (!msisdn || !reference) return next();
  const step = req.path.slice(1);
  const asked = now();
  const json = res.json.bind(res);
  res.json = body => {
    try { record(msisdn, reference, step, asked, res.statusCode, body); } catch { /* never in the way of the payment */ }
    return json(body);
  };
  if (step === 'pay') { try { record(msisdn, reference, 'confirm', asked); } catch { /* ignore */ } }
  next();
}
// Kept in memory in the order it happens; only demo SIMs can read it back (GET /api/phone/flow).
function record(msisdn, reference, step, at, status, body) {
  let f = flows.get(msisdn);
  const fresh = !f || f.reference !== reference || (step === 'lookup' && f.pay) || (step === 'confirm' && f.pay);
  if (fresh) { f = { reference, startedAt: at }; flows.delete(msisdn); flows.set(msisdn, f); }
  if (step === 'confirm') f.confirmAt = at;
  else f[step] = { at: now(), ok: status < 300 && !!body && body.ok !== false, body: pick(body) };
  if (flows.size > 200) flows.delete(flows.keys().next().value);
}
// Only what the phone already shows: no account details beyond the bill.
const pick = b => (b ? { taxpayerName: b.taxpayerName, payeeFsp: b.payeeFsp, amountDue: b.amountDue, currency: b.currency, holdId: b.holdId,
  transferId: b.transferId, message: b.message, errorCode: b.errorCode, appCode: b.appCode,
  receiptNo: b.receipt && b.receipt.receipt_no } : {});

const STEPS = [
  ['discovery', 'Discovery', 'GET /parties'],
  ['agreement', 'Agreement', 'POST /quotes · calculate_fee'],
  ['confirm', 'Citizen confirms', 'PIN or Confirm and pay'],
  ['transfer', 'Transfer', 'POST /transfers'],
  ['credit', 'GoPay credits the bill', 'credit_amount'],
  ['commit', 'Hub', 'COMMITTED'],
  ['split', 'Revenue split recorded', 'split engine'],
  ['notify', 'Receipts and messages', 'receipt · SMS · email'],
];
const money = (c, v) => `${c} ${Number(v).toFixed(2)}`;

async function build(msisdn) {
  const f = flows.get(msisdn);
  if (!f) return { active: false, steps: STEPS.map(([key, title, call]) => ({ key, title, call, state: 'wait' })) };
  const s = {};
  const ref = f.reference;
  const L = f.lookup, Pay = f.pay;
  // 1. Discovery
  if (L) s.discovery = L.ok ? { at: L.at, detail: `Payee found: ${L.body.taxpayerName || 'the bill'} at ${L.body.payeeFsp || 'the agency DFSP'}` }
    : { at: L.at, fail: true, detail: L.body.message || 'The bill was not found', code: L.body.errorCode || L.body.appCode };
  const transferId = (Pay && Pay.body.transferId) || (L && L.body.holdId) || null;
  // The transfer record of this payment.
  let t = null;
  if (transferId) {
    if (ml.mode === 'mock') ({ rows: [t] } = await db.query('SELECT state, error_code, created_at FROM mock_transfer WHERE transfer_id=$1', [transferId]));
    else ({ rows: [t] } = await db.query('SELECT state, created_at FROM pivotal_transfer WHERE transfer_id::text=$1 OR pivotal_id=$1 ORDER BY created_at LIMIT 1', [transferId]));
  }
  // 2. Agreement: calculate_fee leaves QUOTE_RESERVED; the simulated hub quotes inside the transfer.
  const { rows: [q] } = await db.query(
    "SELECT at, details FROM audit_log WHERE action='QUOTE_RESERVED' AND entity_id=$1 AND at >= $2 ORDER BY id LIMIT 1", [ref, f.startedAt]);
  if (q) s.agreement = { at: q.at, detail: `GoPay checked the amount ${money(L ? L.body.currency || '' : '', q.details.amount)} and the fee (calculate_fee): fee 0.00` };
  else if (ml.mode === 'mock' && t) s.agreement = { at: t.created_at, detail: 'The simulated hub quoted the payment: fee 0.00' };
  // 3. Citizen confirms
  if (f.confirmAt) s.confirm = { at: f.confirmAt, detail: 'The citizen confirmed the payment' };
  // 4. Transfer
  if (Pay && !Pay.ok) s.transfer = { at: Pay.at, fail: true, detail: Pay.body.message || 'The payment did not go through', code: Pay.body.errorCode || Pay.body.appCode };
  else if (t && f.confirmAt) s.transfer = { at: t.created_at, detail: ml.mode === 'mock' ? 'Transfer sent to the hub' : 'Held transfer started at Find my bill, accepted when the citizen confirmed' };
  // 5. Credit
  if (transferId) {
    const { rows: [c] } = await db.query("SELECT at FROM audit_log WHERE action='PAID_AND_SPLIT' AND entity_id=$1 AND details->>'transferId'=$2 ORDER BY id LIMIT 1", [ref, transferId]);
    if (c) s.credit = { at: c.at, detail: `Bill ${ref} marked PAID` };
  }
  // 6. Hub COMMITTED: the moment the app got the hub's answer.
  if (Pay && Pay.ok) s.commit = { at: Pay.at, detail: `COMMITTED · transfer ${transferId}` };
  // 7. Split
  if (transferId) {
    const { rows: [sp] } = await db.query('SELECT * FROM split_record WHERE transfer_id::text=$1', [transferId]);
    if (sp) {
      const c = sp.currency;
      s.split = { at: sp.created_at, detail: `A ${money(c, sp.agency_share)} · B ${money(c, sp.partner_share)} · C ${money(c, sp.net_government)} · hub ${money(c, sp.hub_fee)} · DFSP ${money(c, sp.dfsp_fee)} · N ${money(c, sp.treasury_share)}`,
        split: { A: sp.agency_share, B: sp.partner_share, C: sp.net_government, hub: sp.hub_fee, dfsp: sp.dfsp_fee, N: sp.treasury_share, currency: c } };
    }
    const { rows: rc } = await db.query('SELECT receipt_no, party, issued_at FROM receipt WHERE transfer_id::text=$1 ORDER BY party', [transferId]);
    const { rows: ms } = await db.query("SELECT channel, created_at FROM message WHERE item_id=$1 AND type='PAYMENT_RECEIVED' AND recipient=$2 ORDER BY id", [ref, msisdn]);
    if (rc.length && ms.length) {
      const at = [...rc.map(r => r.issued_at), ...ms.map(m => m.created_at)].map(d => new Date(d)).sort((a, b) => b - a)[0];
      s.notify = { at, detail: `Receipts ${rc.map(r => r.receipt_no).join(', ')} · SMS sent to the citizen` };
    }
  }
  const steps = STEPS.map(([key, title, call]) => {
    const x = s[key];
    return { key, title, call, state: x ? (x.fail ? 'fail' : 'done') : 'wait', at: x ? new Date(x.at).toISOString() : null, detail: x ? x.detail : null,
      code: x && x.code ? String(x.code) : null, ...(x && x.split ? { split: x.split } : {}) };
  });
  // Show the steps that happened in the order of their real times; the ones still waiting follow in the usual order.
  const happened = steps.filter(x => x.at).sort((a, b) => new Date(a.at) - new Date(b.at));
  steps.splice(0, steps.length, ...happened, ...steps.filter(x => !x.at));
  const failed = steps.some(x => x.state === 'fail');
  const complete = steps.every(x => x.state === 'done');
  return { active: !failed && !complete && (!f.lookup || f.lookup.ok), reference: ref, mode: ml.mode, transferId, failed, complete, steps };
}

const api = express.Router();
const off = (_req, _res, next) => (enabled() ? next() : next(new HttpError(404, 'Not found')));
// Up to 90 calls a minute from one address (the panel polls every 1.5 seconds during a payment).
const hits = new Map();
function limited(req, _res, next) {
  const k = req.ip || 'unknown', t = Date.now();
  const list = (hits.get(k) || []).filter(x => t - x < 60000);
  if (list.length >= 90) return next(new HttpError(429, 'Too many requests. Try again in a minute.'));
  list.push(t); hits.set(k, list); if (hits.size > 10000) hits.clear();
  next();
}
api.get('/flow', off, limited, (req, res, next) => (async () => {
  const msisdn = String(req.query.msisdn || '').replace(/[\s-]/g, '');
  if (!(await phone.demoSims()).includes(msisdn)) throw new HttpError(403, 'Only the demo SIM numbers can be used on the phone simulator');
  res.set('Cache-Control', 'no-store').json(await build(msisdn));
})().catch(next));

module.exports = { api, watch, enabled, _flows: flows };
