// Backend for the agency's payee DFSP (P2G). In sdk mode these functions sit behind the SDK scheme
// adapter's Inbound/Backend API (routes in payeeRoutes.js); in mock mode the mock hub calls them directly.
//
//  getParty          <- GET  /parties/BUSINESS/{alias}/{reference}   (discovery: bill presentment)
//  quoteRequest      <- POST /quoterequests                           (agreement: amount check + reserve)
//  prepareTransfer   <- POST /transfers                               (transfer prepare: final check)
//  transferCommitted <- PUT  /transfers/{id} (COMPLETED notification)  (mark Paid, receipts, split)
//  transferAborted   <- PUT  /transfers/{id} (ABORTED) / reservation expiry
const crypto = require('crypto');
const db = require('../db');
const { D, fmt } = require('../money');
const { audit } = require('../audit');
const { computeSplit } = require('./splitEngine');

const RESERVE_MINUTES = Number(process.env.P2G_RESERVATION_MINUTES || 5);
// Which DFSP a payment came from. The Pivotal connector's credit_amount call may not say; when our own citizen
// app started the payment it notes the payer DFSP here first, keyed by reference, so the record is still complete.
const SAFE_FSP = /^[A-Za-z0-9._-]{1,64}$/;
const cleanFsp = v => (typeof v === 'string' && SAFE_FSP.test(v.trim()) ? v.trim() : null);
const expectedPayers = new Map();
function expectPayer(reference, fspId) {
  const fsp = cleanFsp(fspId); if (!reference || !fsp) return;
  expectedPayers.set(String(reference).toUpperCase(), { fsp, until: Date.now() + 15 * 60000 });
}
function forgetExpectedPayer(reference) { expectedPayers.delete(String(reference || '').toUpperCase()); }
function takeExpectedPayer(reference) {
  const key = String(reference || '').toUpperCase(), e = expectedPayers.get(key);
  expectedPayers.delete(key);
  return e && e.until > Date.now() ? e.fsp : null;
}

// The hub does not always pass the payee's refusal back to the payer: through Pivotal the payer may only see a
// timeout. In this demo our app is both the citizen's wallet and the agency's connector, so the connector notes
// each refusal (before any transfer: discovery or quote) and the wallet can show the real reason.
const wireKey = w => String(w || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const refusals = new Map();
function noteRefusal(wire, out) {
  if (!out || out.ok || !/APP-[A-Z-]+:/.test(out.errorDescription || '')) return;
  refusals.set(wireKey(wire), { at: Date.now(), errorCode: out.errorCode, errorDescription: out.errorDescription });
  if (refusals.size > 500) refusals.delete(refusals.keys().next().value);
}
function refusalSince(wire, sinceMs) {
  const r = refusals.get(wireKey(wire));
  return r && r.at >= sinceMs && Date.now() - r.at < 10 * 60000 ? r : null;
}

const fail = (errorCode, appCode, text) => ({ ok: false, errorCode, appCode, errorDescription: `${appCode}: ${text}` });

async function findObligation(alias, reference, client = db) {
  const { rows: [al] } = await client.query(
    'SELECT al.*, a.name AS agency_name FROM agency_alias al JOIN agency a ON a.id=al.agency_id WHERE al.alias=$1', [alias]);
  if (!al) return { error: fail('3204', 'APP-REF-UNKNOWN', 'Unknown agency alias') };
  const { rows: [o] } = await client.query(
    `SELECT o.*, s.code AS service_code, s.name AS service_name, s.fee_mode FROM payment_obligation o
       JOIN service s ON s.id=o.service_id WHERE o.reference=$1 AND o.agency_id=$2`, [String(reference || '').trim().toUpperCase(), al.agency_id]);
  if (!o) return { error: fail('3204', 'APP-REF-UNKNOWN', 'Reference not found') };
  if (o.payment_type !== al.payment_type) return { error: fail('3204', 'APP-REF-TYPE', `Reference is a ${o.payment_type.toLowerCase()} payment`) };
  return { al, o };
}

const reservationLive = o => o.status === 'RESERVED' && o.reserved_until && new Date(o.reserved_until) > new Date();

function payable(o, transferId) {
  if (o.status === 'CANCELLED') return fail('3204', 'APP-REF-CANCELLED', 'Reference was cancelled by the agency');
  if (o.status === 'PAID') return fail('5104', 'APP-REF-PAID', `Reference already paid on ${new Date(o.paid_at).toISOString().slice(0, 10)}`);
  if (reservationLive(o) && o.reserved_transfer_id !== transferId) return fail('5104', 'APP-REF-BUSY', 'A payment for this reference is in progress');
  return null;
}

async function getParty(alias, reference) {
  const f = await findObligation(alias, reference);
  if (f.error) return f.error;
  const busy = payable(f.o, null);
  if (busy) return { ...busy, errorCode: '3204' };
  return { ok: true, name: f.o.taxpayer_name, extensions: {
    agencyName: f.al.agency_name, serviceCode: f.o.service_code, serviceName: f.o.service_name, paymentType: f.o.payment_type,
    amountDue: fmt(f.o.amount_due), currency: f.o.currency, feeMode: f.o.fee_mode, reference: f.o.reference } };
}

// Agreement: the amount must equal the amount due (P2G-06) and the reference is reserved for this transfer (P2G-07).
async function quoteRequest({ transferId, to, amount, currency }) {
  return db.tx(async c => {
    const f = await findObligation(to.idValue, to.idSubValue, c);
    if (f.error) return f.error;
    const { rows: [o] } = await c.query('SELECT * FROM payment_obligation WHERE reference=$1 FOR UPDATE', [f.o.reference]);
    const p = payable(o, transferId);
    if (p) return p;
    if (currency !== o.currency) return fail('5101', 'APP-CURRENCY-MISMATCH', `Currency must be ${o.currency}`);
    if (!D(amount).eq(o.amount_due)) return fail('5101', 'APP-AMOUNT-MISMATCH', `Amount must be ${fmt(o.amount_due)} ${o.currency}`);
    await c.query(`UPDATE payment_obligation SET status='RESERVED', reserved_transfer_id=$1, reserved_until=now() + ($2 || ' minutes')::interval
                   WHERE reference=$3`, [transferId, String(RESERVE_MINUTES), o.reference]);
    return { ok: true, payeeFspFee: '0.00', payeeFspCommission: '0.00', expiration: new Date(Date.now() + RESERVE_MINUTES * 60000).toISOString() };
  });
}

async function prepareTransfer({ transferId, to, amount, currency, payerFsp, quoteTransactionId }) {
  return db.tx(async c => {
    const f = await findObligation(to.idValue, to.idSubValue, c);
    if (f.error) return f.error;
    const { rows: [o] } = await c.query('SELECT * FROM payment_obligation WHERE reference=$1 FOR UPDATE', [f.o.reference]);
    if (o.status === 'PAID') return payable(o, transferId);
    // The reservation was keyed by the quote's transactionId; adopt the transfer ID if it differs.
    if (quoteTransactionId && o.reserved_transfer_id === quoteTransactionId) o.reserved_transfer_id = transferId;
    if (o.reserved_transfer_id !== transferId || !reservationLive(o)) {
      const p = payable(o, transferId); if (p) return p;
    }
    if (currency !== o.currency || !D(amount).eq(o.amount_due)) return fail('5105', 'APP-AMOUNT-MISMATCH', `Amount must be ${fmt(o.amount_due)} ${o.currency}`);
    await c.query(`UPDATE payment_obligation SET status='RESERVED', reserved_transfer_id=$1, reserved_until=now() + ($2 || ' minutes')::interval,
                   payer_dfsp_id=$3 WHERE reference=$4`, [transferId, String(RESERVE_MINUTES), payerFsp || o.payer_dfsp_id, o.reference]);
    return { ok: true };
  });
}

const receiptNo = prefix => `${prefix}-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

// COMMITTED: mark Paid, issue receipts, split once (RS-04, RS-05, RS-06). Idempotent on transfer ID.
async function transferCommitted({ transferId, completedAt, payerFsp }) {
  return db.tx(async c => {
    const { rows: [o] } = await c.query(
      `SELECT o.*, s.name AS service_name FROM payment_obligation o JOIN service s ON s.id=o.service_id
        WHERE o.reserved_transfer_id=$1 OR o.transfer_id=$1 FOR UPDATE OF o`, [transferId]);
    if (!o) { console.warn('Commit notification for unknown transfer', transferId); return { ok: false }; }
    if (o.status === 'PAID') return { ok: true, duplicate: true };
    const at = completedAt ? new Date(completedAt) : new Date();
    const known = v => (v && v !== 'unknown' ? v : null);
    const fsp = cleanFsp(payerFsp) || known(o.payer_dfsp_id) || takeExpectedPayer(o.reference) || 'unknown';
    await c.query(`UPDATE payment_obligation SET status='PAID', transfer_id=$1, paid_at=$2, payer_dfsp_id=$3, reserved_until=NULL WHERE reference=$4`,
      [transferId, at, fsp, o.reference]);
    for (const party of ['CITIZEN', 'AGENCY']) {
      await c.query(`INSERT INTO receipt (receipt_no, reference, transfer_id, party, service_name, amount, currency, issued_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [receiptNo(party === 'CITIZEN' ? 'RC' : 'RA'), o.reference, transferId, party, o.service_name, o.amount_due, o.currency, at]);
    }
    // RS-07: the rule version in force when the payment was committed.
    const { rows: [rule] } = await c.query(
      `SELECT * FROM split_rule WHERE service_id=$1 AND effective_from <= $2 ORDER BY effective_from DESC, version DESC LIMIT 1`, [o.service_id, at]);
    if (!rule) {
      await audit('system', 'SPLIT_SKIPPED_NO_RULE', 'payment', o.reference, { transferId }, c);
      return { ok: true, split: null };
    }
    const s = computeSplit(o.amount_due, rule);
    await c.query(
      `INSERT INTO split_record (transfer_id, reference, agency_id, payment_type, service_id, rule_id, rule_version, currency, gross,
         agency_share, partner_share, net_government, hub_fee, dfsp_fee, treasury_share, payer_dfsp_id, review_flag, review_reason, committed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) ON CONFLICT (transfer_id) DO NOTHING`,
      [transferId, o.reference, o.agency_id, o.payment_type, o.service_id, rule.id, rule.version, o.currency, s.gross, s.agencyShare,
        s.partnerShare, s.netGovernment, s.hubFee, s.dfspFee, s.treasuryShare, fsp, s.reviewFlag, s.reviewReason, at]);
    await audit('system', 'PAID_AND_SPLIT', 'payment', o.reference, { transferId, ruleVersion: rule.version, ...s }, c);
    return { ok: true, split: s };
  });
}

async function transferAborted({ transferId }) {
  await db.query(`UPDATE payment_obligation SET status='UNPAID', reserved_transfer_id=NULL, reserved_until=NULL
                   WHERE reserved_transfer_id=$1 AND status='RESERVED'`, [transferId]);
}

// Reservations that were never committed go back to Unpaid (P2G-E4).
function startReservationSweeper() {
  return setInterval(() => db.query(`UPDATE payment_obligation SET status='UNPAID', reserved_transfer_id=NULL, reserved_until=NULL
                                      WHERE status='RESERVED' AND reserved_until < now()`).catch(() => {}), 30000).unref();
}

// ---------- Pivotal mode (src/p2g/pivotalBackendRoutes.js) ----------
// The Pivotal ThitsaWallet connector sends only the payee identifier (the reference, letters and digits only)
// and the amount: find_user_quote at discovery, calculate_fee at the quote, and credit_amount after the
// switch has committed the transfer. The reservation therefore starts at the quote and is adopted by the
// committed transfer ID at credit.
const WIRE_REF = `regexp_replace(upper(o.reference), '[^A-Z0-9]', '', 'g')`;

// The payee ID is the agency alias followed by the reference (LRACUSLRAC0001). The alias fixes the agency and the
// payment type, so a domestic reference entered under the customs alias is refused (P2G-04). A bare reference
// with no alias prefix is still accepted and matched across the agency's references.
async function findByWireReference(wire, collectionDfsp, client = db) {
  const id = String(wire || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const ap = [];
  let acond = '';
  if (collectionDfsp) { ap.push(collectionDfsp); acond = 'WHERE a.collection_dfsp_id = $1'; }
  const { rows: aliases } = await client.query(
    `SELECT al.alias, al.payment_type, al.agency_id FROM agency_alias al JOIN agency a ON a.id=al.agency_id ${acond}`, ap);
  const al = aliases.map(x => ({ ...x, wire: x.alias.replace(/[^A-Za-z0-9]/g, '').toUpperCase() }))
    .filter(x => id.length > x.wire.length && id.startsWith(x.wire)).sort((x, y) => y.wire.length - x.wire.length)[0];
  const ref = al ? id.slice(al.wire.length) : id;
  const p = [ref];
  let cond = '';
  if (al) { p.push(al.agency_id); cond = `AND o.agency_id = $${p.length}`; }
  else if (collectionDfsp) { p.push(collectionDfsp); cond = `AND a.collection_dfsp_id = $${p.length}`; }
  const { rows } = await client.query(
    `SELECT o.*, s.code AS service_code, s.name AS service_name, s.fee_mode, a.name AS agency_name, a.collection_dfsp_id
       FROM payment_obligation o JOIN service s ON s.id=o.service_id JOIN agency a ON a.id=o.agency_id
      WHERE ${WIRE_REF} = $1 ${cond}`, p);
  if (!rows.length) return { error: fail('3204', 'APP-REF-UNKNOWN', 'Reference not found') };
  if (rows.length > 1) return { error: fail('3204', 'APP-REF-AMBIGUOUS', 'Reference matches more than one obligation') };
  if (al && rows[0].payment_type !== al.payment_type)
    return { error: fail('3204', 'APP-REF-TYPE', `Reference is a ${rows[0].payment_type.toLowerCase()} payment`) };
  return { o: rows[0] };
}

async function pivotalLookup(wire, collectionDfsp) {
  const f = await findByWireReference(wire, collectionDfsp);
  if (f.error) return f.error;
  const busy = payable(f.o, null);
  if (busy) return { ...busy, errorCode: '3204' };
  return { ok: true, obligation: f.o };
}

async function pivotalQuote(wire, amount, collectionDfsp) {
  return db.tx(async c => {
    const f = await findByWireReference(wire, collectionDfsp, c);
    if (f.error) return f.error;
    const { rows: [o] } = await c.query('SELECT * FROM payment_obligation WHERE reference=$1 FOR UPDATE', [f.o.reference]);
    const p = payable(o, null);
    if (p) return p;
    if (!D(amount || 0).eq(o.amount_due)) return fail('5101', 'APP-AMOUNT-MISMATCH', `Amount must be ${fmt(o.amount_due)} ${o.currency}`);
    const hold = crypto.randomUUID();
    await c.query(`UPDATE payment_obligation SET status='RESERVED', reserved_transfer_id=$1, reserved_until=now() + ($2 || ' minutes')::interval
                   WHERE reference=$3`, [hold, String(RESERVE_MINUTES), o.reference]);
    await audit('system', 'QUOTE_RESERVED', 'payment', o.reference, { amount: fmt(amount), until: RESERVE_MINUTES + ' minutes' }, c);
    return { ok: true, fee: '0', obligation: o };
  });
}

// Called after the switch committed the transfer: the money has moved, so anything unexpected is recorded
// for follow up (and shows in reconciliation) instead of being silently dropped.
async function pivotalCredit(wire, amount, transferId, collectionDfsp, payerFsp = null) {
  const adopted = await db.tx(async c => {
    const f = await findByWireReference(wire, collectionDfsp, c);
    if (f.error) {
      await audit('system', 'CREDIT_UNMATCHED', 'payment', String(wire), { transferId, amount: fmt(amount || 0) }, c);
      return f.error;
    }
    const { rows: [o] } = await c.query('SELECT * FROM payment_obligation WHERE reference=$1 FOR UPDATE', [f.o.reference]);
    if (o.status === 'PAID') {
      if (o.transfer_id === transferId) return { ok: true, duplicate: true, obligation: o };
      await audit('system', 'CREDIT_ALREADY_PAID_REFUND_NEEDED', 'payment', o.reference, { transferId, amount: fmt(amount || 0) }, c);
      return fail('5104', 'APP-REF-PAID', 'Reference was already paid; this credit needs a refund');
    }
    if (!D(amount || 0).eq(o.amount_due)) {
      await audit('system', 'CREDIT_AMOUNT_MISMATCH', 'payment', o.reference, { transferId, amount: fmt(amount || 0), due: fmt(o.amount_due) }, c);
      return fail('5105', 'APP-AMOUNT-MISMATCH', `Amount must be ${fmt(o.amount_due)} ${o.currency}`);
    }
    await c.query(`UPDATE payment_obligation SET status='RESERVED', reserved_transfer_id=$1 WHERE reference=$2`, [transferId, o.reference]);
    return { ok: true, obligation: { ...f.o, ...o } };
  });
  if (!adopted.ok || adopted.duplicate) return adopted;
  const done = await transferCommitted({ transferId, completedAt: new Date().toISOString(), payerFsp });
  return { ...done, ok: done.ok !== false, obligation: adopted.obligation };
}

module.exports = { getParty, quoteRequest, prepareTransfer, transferCommitted, transferAborted, startReservationSweeper,
  pivotalLookup, pivotalQuote, pivotalCredit, expectPayer, forgetExpectedPayer, cleanFsp, noteRefusal, refusalSince };
