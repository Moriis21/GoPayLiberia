// Connector for the hackathon environment: the Pivotal Connector API (MOJALOOP_MODE=pivotal).
//
// Outbound (this app pays):   POST /secured/sendmoney, then PUT /secured/sendmoney/{id} to accept the
//                             party and the quote, then GET /secured/transferStatus/{id} if the transfer
//                             is still PENDING. Every call is signed with the payer DFSP's private key.
// Inbound (citizens pay us):  the Pivotal ThitsaWallet connector calls our backend; see
//                             src/p2g/pivotalBackendRoutes.js.
//
// Same interface as mockHub.js and sdkClient.js:
//   lookupParty, getLiquidity, disburse, transfer, settlementWindows, hubTransfers, settlementReport
//
// Rules from the Pivotal API v1.0.3 specification that shape this file:
//   * Authorization carries a raw RS256 JWT (no "Bearer"). For POST and PUT the JWT payload is the request
//     body itself. For GET transferStatus the payload is {} and the protected header binds uri, method,
//     date and a fresh nonce.
//   * fspiop-source must equal from.fspId.
//   * idValue allows letters and digits only (4 to 125). A P2G payee is the agency alias followed by the reference:
//     alias LRA-CUS with reference LRA-C-0001 travels as LRACUSLRAC0001.
//   * Amounts are canonical strings with no trailing zeros (2500.00 is sent as 2500).
//   * Transfer IDs are 26 character ULIDs. The database stores UUIDs, so each ULID is converted to the
//     UUID with the same 128 bits and back again. The conversion is exact and reversible.
const { pivotalLog } = require('./pivotalLog');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const config = require('../config');
const db = require('../db');
const { D, fmt } = require('../money');

const P = config.pivotal;
const VIRTUAL_WINDOW = 'PIVOTAL';

// ---------- Identifiers ----------
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ulidToUuid(ulid) {
  let n = 0n;
  for (const ch of String(ulid).toUpperCase()) n = n * 32n + BigInt(B32.indexOf(ch));
  const h = n.toString(16).padStart(32, '0');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function uuidToUlid(uuid) {
  let n = BigInt('0x' + String(uuid).replace(/-/g, ''));
  let s = '';
  for (let i = 0; i < 26; i++) { s = B32[Number(n % 32n)] + s; n /= 32n; }
  return s;
}

// Any switch transfer ID (ULID or UUID) in the form the database stores.
function toInternalId(id) {
  if (!id) return null;
  const v = String(id).trim();
  if (UUID_RE.test(v)) return v.toLowerCase();
  if (ULID_RE.test(v.toUpperCase())) return ulidToUuid(v);
  return null;
}

// Pivotal accepts letters and digits only in idValue.
const wireId = v => String(v ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
// P2G payee ID = agency alias + reference (LRA-CUS + LRA-C-0001 travels as LRACUSLRAC0001). The connector drops
// idSubValue, so the alias rides in idValue; the backend uses it to enforce the payment type (P2G-04).
const p2gWireId = (alias, reference) => wireId(alias) + wireId(reference);
// Canonical FSPIOP amount: no trailing zeros, no exponent.
const wireAmount = v => D(v).toDecimalPlaces(2).toFixed();

// ---------- Signing ----------
const keyCache = new Map();

function keyPath(fspId) {
  if (P.signingKeys[fspId]) return P.signingKeys[fspId];
  if (!P.keyDir) return null;
  for (const name of [`${fspId}-privatekey.pem`, `${fspId}-private-key.pem`, `${fspId}.pem`]) {
    const f = path.join(P.keyDir, name);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

const hasKey = fspId => !!fspId && (keyCache.has(fspId) || !!keyPath(fspId));

function signingKey(fspId) {
  if (keyCache.has(fspId)) return keyCache.get(fspId);
  const f = keyPath(fspId);
  if (!f) throw new Error(`No Pivotal signing key for DFSP "${fspId}". Set PIVOTAL_SIGNING_KEYS or PIVOTAL_KEY_DIR (see .env.example).`);
  const key = crypto.createPrivateKey(fs.readFileSync(f));
  keyCache.set(fspId, key);
  return key;
}

const signBody = (fspId, body) => jwt.sign(body, signingKey(fspId), { algorithm: 'RS256', noTimestamp: true });

function signGet(fspId, uri, date) {
  return jwt.sign({}, signingKey(fspId), { algorithm: 'RS256', noTimestamp: true,
    header: { alg: 'RS256', typ: 'JWT', uri, method: 'GET', date, nonce: crypto.randomUUID() } });
}

// ---------- HTTP ----------
async function call(method, uri, { fspId, body }) {
  if (!P.url) throw new Error('PIVOTAL_URL is not configured (see .env.example)');
  const headers = { accept: 'application/json', 'fspiop-source': fspId };
  if (method === 'GET') {
    const date = new Date().toUTCString();
    headers.date = date;
    headers.authorization = signGet(fspId, uri, date);
  } else {
    headers['content-type'] = 'application/json';
    headers.date = new Date().toISOString();  // sent on every call, as in the organisers' reference collection
    headers.authorization = signBody(fspId, body);
  }
  let res;
  try {
    res = await fetch(P.url + uri, { method, headers, body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(P.timeoutMs) });
  } catch (e) {
    // No answer: the transfer may or may not have happened, so it is never reported as failed.
    return { status: 0, timeout: true, body: { message: e.message } };
  }
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : {}; } catch { json = { message: text }; }
  // Pivotal's own answer is kept in the server log for support (error bodies carry no keys or passwords).
  if (res.status >= 300) pivotalLog(`${method} ${uri} as ${fspId}: HTTP ${res.status} ${text.slice(0, 800)}`);
  return { status: res.status, body: json };
}

// Pivotal's answer to a failed call, kept whole (up to 4,000 characters) for the audit log. Error bodies carry no keys.
function switchAnswer(call, r) {
  const text = JSON.stringify(r.body ?? null);
  return { call, httpStatus: r.status, body: text.length > 4000 ? { truncated: text.slice(0, 4000) } : (r.body ?? null) };
}

// Pivotal errors are { statusCode, message, localeMessage, detailedDescription }.
function pivotalError(b, fallback = '2001') {
  const e = b?.errorInformation || b?.lastError?.mojaloopError?.errorInformation || b || {};
  const code = String(e.statusCode || e.errorCode || fallback);
  const text = [e.message || e.errorDescription, e.detailedDescription].filter(Boolean).join(' | ');
  return { errorCode: code, errorDescription: text || 'Error from Pivotal' };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- Journal of switch transfers (for reconciliation) ----------
async function journal(t) {
  const id = toInternalId(t.pivotalId);
  if (!id) return;
  await db.query(
    `INSERT INTO pivotal_transfer (transfer_id, pivotal_id, direction, purpose, payer_fsp, payee_fsp, payee_id, reference, amount, currency, state)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (transfer_id) DO UPDATE SET state = EXCLUDED.state,
       payer_fsp = COALESCE(pivotal_transfer.payer_fsp, EXCLUDED.payer_fsp), payee_fsp = COALESCE(pivotal_transfer.payee_fsp, EXCLUDED.payee_fsp)`,
    [id, String(t.pivotalId), t.direction, t.purpose, t.payerFsp || null, t.payeeFsp || null, t.payeeId || null,
      t.reference || null, fmt(t.amount), t.currency, t.state]);
}

// ---------- Transfer status ----------
async function transferStatus(pivotalId, fspId) {
  const r = await call('GET', `/secured/transferStatus/${pivotalId}`, { fspId });
  if (r.timeout || r.status >= 300) return { state: 'UNKNOWN', ...pivotalError(r.body) };
  return { state: r.body.currentState, amount: r.body.amount, currency: r.body.currency,
    ...(r.body.errorInformation ? pivotalError(r.body.errorInformation) : {}) };
}

// Read only: Pivotal's whole answer to GET transferStatus (support and evidence; no keys in it).
async function transferStatusRaw(pivotalId, fspId) {
  const r = await call('GET', `/secured/transferStatus/${encodeURIComponent(pivotalId)}`, { fspId });
  return { httpStatus: r.status, timeout: !!r.timeout, body: r.body };
}

async function waitForFinalState(pivotalId, fspId) {
  for (let i = 0; i < P.pollAttempts; i++) {
    const s = await transferStatus(pivotalId, fspId);
    if (s.state === 'COMPLETED' || s.state === 'ABORTED') return s;
    await sleep(P.pollIntervalMs);
  }
  return { state: 'UNKNOWN' };
}

// ---------- Send money ----------
// checkParty(party) may return { errorCode, errorDescription } to decline the payee after discovery.
// Result status: COMMITTED, FAILED, or UNKNOWN (no final answer yet: never pay it again blindly).
// holdAtParty: stop at party confirmation without answering and return { status: 'HELD', held }, so the same
// transfer can be resumed later with resumeSendMoney (accept) or declineHeld (decline).
async function sendMoney({ fspId, from, to, amount, currency, note, subScenario, transactionType, homeTransactionId,
  purpose, reference, checkParty, holdAtParty }) {
  const body = {
    homeTransactionId: homeTransactionId || crypto.randomUUID(),
    from: { type: P.partyType, ...from, fspId },
    to: { type: P.partyType, ...to },
    amountType: P.amountType,
    currency,
    amount: wireAmount(amount),
    transactionType,
    subScenario,
    ...(note ? { note: String(note).slice(0, 128) } : {}),
  };
  let r = await call('POST', '/secured/sendmoney', { fspId, body });
  if (r.timeout) return { status: 'UNKNOWN', errorCode: '2004', errorDescription: 'No answer from Pivotal' };
  if (r.status >= 300) return { status: 'FAILED', ...pivotalError(r.body), switchAnswer: switchAnswer('POST /secured/sendmoney', r) };

  const b = r.body;
  const held = { fspId, pivotalId: b.transferId, b, party: b.to || {}, amount,
    entry: { pivotalId: b.transferId, direction: 'OUTBOUND', purpose, payerFsp: fspId, payeeFsp: (b.to || {}).fspId || to.fspId,
      payeeId: to.idValue, reference, amount, currency, state: 'PENDING' } };
  if (holdAtParty && b.currentState === 'WAITING_FOR_PARTY_ACCEPTANCE') {
    return { status: 'HELD', held, transferId: toInternalId(held.pivotalId), pivotalId: held.pivotalId, party: held.party };
  }
  return resumeSendMoney(held, { checkParty });
}

// Continues a transfer from the state Pivotal last reported. With partyStepFailed, a failure at party
// confirmation is reported as { partyStepFailed: true } (nothing was quoted or moved, so a fresh transfer is safe).
async function resumeSendMoney(held, { checkParty } = {}) {
  const { fspId, pivotalId, amount, entry } = held;
  let { b, party } = held;
  let r;
  const result = extra => ({ transferId: toInternalId(pivotalId), pivotalId, party, ...extra });

  for (let step = 0; step < 3; step++) {
    if (b.currentState === 'WAITING_FOR_PARTY_ACCEPTANCE') {
      party = b.to || party;
      const veto = checkParty ? checkParty(party) : null;
      r = await call('PUT', `/secured/sendmoney/${pivotalId}`, { fspId, body: { acceptParty: !veto, amount: wireAmount(amount) } });
      if (veto) return result({ status: 'FAILED', ...veto });
    } else if (b.currentState === 'WAITING_FOR_QUOTE_ACCEPTANCE') {
      entry.payeeFsp = party.fspId || entry.payeeFsp;
      await journal(entry);
      r = await call('PUT', `/secured/sendmoney/${pivotalId}`, { fspId, body: { acceptQuote: true } });
    } else break;
    const atParty = b.currentState === 'WAITING_FOR_PARTY_ACCEPTANCE';
    if (r.timeout && atParty && held.fromHold) return result({ status: 'FAILED', partyStepFailed: true, errorCode: '2004', errorDescription: 'No answer from Pivotal' });
    if (r.timeout) { await journal({ ...entry, state: 'UNKNOWN' }); return result({ status: 'UNKNOWN', errorCode: '2004', errorDescription: 'No answer from Pivotal' }); }
    if (r.status >= 300) {
      const e = pivotalError(r.body);
      if (atParty) return result({ status: 'FAILED', partyStepFailed: true, ...e, switchAnswer: switchAnswer(`PUT /secured/sendmoney/${pivotalId}`, r) });
      // A failure after the quote was accepted is confirmed with the switch before it is reported.
      if (b.currentState === 'WAITING_FOR_QUOTE_ACCEPTANCE') {
        const s = await waitForFinalState(pivotalId, fspId);
        if (s.state === 'COMPLETED') { b = { ...b, currentState: 'COMPLETED' }; break; }
        await journal({ ...entry, state: s.state === 'ABORTED' ? 'ABORTED' : 'UNKNOWN' });
        if (s.state !== 'ABORTED') return result({ status: 'UNKNOWN', ...e });
      }
      return result({ status: 'FAILED', ...e, switchAnswer: switchAnswer(`PUT /secured/sendmoney/${pivotalId}`, r) });
    }
    b = { ...b, ...r.body };
    if (r.body.to) party = r.body.to;
  }

  let state = b.currentState;
  let err = {};
  if (state === 'PENDING' || !state) {
    const s = await waitForFinalState(pivotalId, fspId);
    state = s.state;
    if (s.errorCode) err = { errorCode: s.errorCode, errorDescription: s.errorDescription };
  }
  entry.payeeFsp = party.fspId || entry.payeeFsp;
  if (state === 'COMPLETED') {
    await journal({ ...entry, state: 'COMPLETED' });
    return result({ status: 'COMMITTED', completedAt: new Date().toISOString() });
  }
  if (state === 'ABORTED') {
    await journal({ ...entry, state: 'ABORTED' });
    const why = b.lastError || b.errorInformation || (err.errorCode ? err : null);
    // No reason code from the switch: do not guess who refused it (it was not necessarily the payee).
    if (!why) {
      pivotalLog(`transfer ${pivotalId} as ${fspId}: ABORTED with no reason code ${JSON.stringify({ currentState: b.currentState, lastError: b.lastError ?? null }).slice(0, 400)}`);
      return result({ status: 'FAILED', errorCode: 'APP-HUB-ABORTED', errorDescription: 'APP-HUB-ABORTED: the switch stopped the transfer without a reason code',
        switchAnswer: switchAnswer('transfer state', { status: 200, body: b }) });
    }
    return result({ status: 'FAILED', ...pivotalError(why, '5000'), switchAnswer: switchAnswer('transfer state', { status: 200, body: b }) });
  }
  await journal({ ...entry, state: 'UNKNOWN' });
  return result({ status: 'UNKNOWN', errorCode: '2004', errorDescription: 'The switch has not confirmed this transfer yet' });
}

const partyName = p => p?.displayName || [p?.firstName, p?.middleName, p?.lastName].filter(Boolean).join(' ') || null;

// ---------- P2G helpers ----------
// The agency alias picks the collection DFSP, so the lookup goes straight to it (no account lookup service entry).
async function collectionTarget(alias) {
  const { rows: [a] } = await db.query(
    `SELECT a.collection_dfsp_id, a.name FROM agency_alias al JOIN agency a ON a.id=al.agency_id WHERE al.alias=$1`, [alias]);
  return a || null;
}

// The citizen's payment notice: what the agency told the citizen to pay. Shown next to the name the switch returns.
async function paymentNotice(alias, reference) {
  const { rows: [o] } = await db.query(
    `SELECT o.reference, o.amount_due, o.currency, o.payment_type, s.code AS service_code, s.name AS service_name, s.fee_mode,
            a.name AS agency_name
       FROM payment_obligation o JOIN service s ON s.id=o.service_id JOIN agency a ON a.id=o.agency_id
       JOIN agency_alias al ON al.agency_id=a.id AND al.payment_type=o.payment_type
      WHERE al.alias=$1 AND o.reference=$2`, [alias, String(reference).trim().toUpperCase()]);
  return o || null;
}

// ---------- Held P2G transfers (P2G_SINGLE_TRANSFER) ----------
// "Find my bill" starts the citizen's own transfer and stops at party confirmation. The transfer waits here,
// keyed by its Pivotal ID, until "Confirm and pay" accepts it, the citizen cancels, or it is not used in time.
// Kept in memory: after a restart a held transfer is not found and the payment starts a fresh transfer.
const holds = new Map();

async function declineHeld(h, why) {
  clearTimeout(h.timer);
  holds.delete(h.held.pivotalId);
  const r = await call('PUT', `/secured/sendmoney/${h.held.pivotalId}`, { fspId: h.held.fspId,
    body: { acceptParty: false, amount: wireAmount(h.held.amount) } });
  pivotalLog(`held transfer ${h.held.pivotalId} for ${h.reference} declined (${why}): ${r.timeout ? 'no answer' : `HTTP ${r.status}`}`);
}

function keepHeld(held, { payerMsisdn, alias, reference, currency }) {
  // One held transfer per wallet and reference: a newer "Find my bill" replaces the older one.
  for (const h of holds.values()) {
    if (h.payerMsisdn === payerMsisdn && h.reference === reference) declineHeld(h, 'replaced by a newer lookup').catch(() => {});
  }
  const h = { held: { ...held, fromHold: true }, payerMsisdn, alias, reference, currency, amount: fmt(held.amount) };
  h.timer = setTimeout(() => declineHeld(h, 'not confirmed in time').catch(() => {}), P.holdSeconds * 1000);
  h.timer.unref?.();
  holds.set(held.pivotalId, h);
  pivotalLog(`P2G ${reference}: transfer ${held.pivotalId} started at "Find my bill", held at party confirmation`);
}

// The citizen cancelled or left the screen: decline the held transfer (nothing was quoted or moved).
async function releaseHold(holdId, payerMsisdn) {
  const h = holds.get(String(holdId || ''));
  if (!h || (payerMsisdn && h.payerMsisdn !== String(payerMsisdn))) return { released: false };
  await declineHeld(h, 'cancelled by the citizen');
  return { released: true };
}

// ---------- Discovery ----------
// Pivotal has no lookup only call: the lookup is a sendmoney stopped at party acceptance, so nothing is quoted,
// reserved or moved. For a P2G bill with P2G_SINGLE_TRANSFER and the paying wallet known, that transfer is the
// citizen's payment itself: it is held for "Confirm and pay" (holdId). Otherwise it is declined at once.
async function lookupParty({ idType, idValue, subIdValue, payerMsisdn }) {
  const citizenFsp = process.env.CITIZEN_DFSP_ID;
  if (idType === 'BUSINESS' && subIdValue) {
    const target = await collectionTarget(idValue);
    if (!target) return { ok: false, errorCode: '3204', errorDescription: 'APP-REF-UNKNOWN: Unknown agency alias' };
    const notice = await paymentNotice(idValue, subIdValue);
    const hold = P.singleTransfer && !!payerMsisdn && !!notice;
    const reference = String(subIdValue).trim().toUpperCase();
    const r = await sendMoney({
      fspId: citizenFsp, from: { idType: 'MSISDN', idValue: wireId(hold ? payerMsisdn : P.lookupMsisdn) },
      to: { idType: P.referenceIdType, idValue: p2gWireId(idValue, subIdValue), fspId: target.collection_dfsp_id },
      amount: notice?.amount_due || '1', currency: notice?.currency || 'USD',
      subScenario: P.p2gSubScenario, transactionType: P.p2gTransactionType, purpose: 'P2G', reference,
      ...(hold ? { note: `Government payment ${reference}`, holdAtParty: true } : {}),
      checkParty: () => ({ errorCode: 'LOOKUP_ONLY', errorDescription: 'Lookup only' }),
    });
    let holdId = null;
    if (r.status === 'HELD') {
      keepHeld(r.held, { payerMsisdn: String(payerMsisdn), alias: idValue, reference, currency: notice.currency });
      holdId = r.pivotalId;
    } else if (r.errorCode !== 'LOOKUP_ONLY') return { ok: false, errorCode: r.errorCode || '3204', errorDescription: r.errorDescription };
    return { ok: true, fspId: r.party.fspId || target.collection_dfsp_id, name: partyName(r.party), holdId,
      extensions: notice ? { agencyName: notice.agency_name, serviceCode: notice.service_code, serviceName: notice.service_name,
        paymentType: notice.payment_type, amountDue: fmt(notice.amount_due), currency: notice.currency,
        feeMode: notice.fee_mode, reference: notice.reference } : {} };
  }
  const r = await sendMoney({ fspId: citizenFsp, from: { idType: 'MSISDN', idValue: wireId(P.lookupMsisdn) },
    to: { idType, idValue: wireId(idValue) }, amount: '1', currency: 'USD', subScenario: 'PERSON_TO_PERSON',
    transactionType: 'TRANSFER', purpose: 'LOOKUP',
    checkParty: () => ({ errorCode: 'LOOKUP_ONLY', errorDescription: 'Lookup only' }) });
  if (r.errorCode !== 'LOOKUP_ONLY') return { ok: false, errorCode: r.errorCode || '3204', errorDescription: r.errorDescription };
  return { ok: true, fspId: r.party.fspId, name: partyName(r.party), extensions: {} };
}

// ---------- Liquidity (G2P-09) ----------
// With the hub admin API the real net debit cap and position are used. Otherwise the cap is the
// configured PIVOTAL_FUNDS_<CURRENCY> and the position is what this app has already sent or has in flight.
async function getLiquidity(fspId, currency) {
  if (config.sdk.centralLedgerAdminUrl) return require('./sdkClient').getLiquidity(fspId, currency);
  const set = P.funds[currency] !== undefined && P.funds[currency] !== '';
  const ndc = set ? P.funds[currency] : '0';
  const since = P.fundsAt && !isNaN(Date.parse(P.fundsAt)) ? new Date(P.fundsAt) : null;
  const { rows: [p] } = await db.query(
    `SELECT COALESCE(SUM(r.amount),0) AS used FROM batch_record r JOIN batch b ON b.id=r.batch_id JOIN agency a ON a.id=b.agency_id
      WHERE a.payer_dfsp_id=$1 AND r.currency=$2
        AND (r.status='IN_PROGRESS' OR (r.status='COMPLETED' AND ($3::timestamptz IS NULL OR r.completed_at >= $3)))`, [fspId, currency, since]);
  const source = set
    ? `PIVOTAL_FUNDS_${currency} setting (${fmt(ndc)}, copied from the hub Operation Portal: net debit cap minus current position${since ? `, read ${since.toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''}), minus ${fmt(p.used)} GoPay has sent ${since ? 'since then' : 'from this app'}. No hub API gives this figure to the app`
    : `PIVOTAL_FUNDS_${currency} is not set, so no funds are available. Set it from the hub Operation Portal (see README)`;
  return { ndc: fmt(ndc), position: fmt(p.used), available: fmt(D(ndc).minus(p.used)), source, live: true };
}

// ---------- G2P disbursement ----------
// One sendmoney per record (Pivotal has no bulk call), with bounded concurrency.
// The party returned by discovery is checked against the DFSP in the file before the quote is accepted.
async function disburse({ payerFsp, payerName, payer, records }, onResult) {
  const from = { idType: payer.idType, idValue: wireId(payer.idValue) };
  const windowId = reportingDelegated() ? null : VIRTUAL_WINDOW;
  let i = 0;
  const worker = async () => {
    while (i < records.length) {
      const rec = records[i++];
      const t = await sendMoney({
        fspId: payerFsp, from,
        // Directed lookup (default): the payee DFSP from the payment file is sent, as in the organisers' reference
        // collection. Set PIVOTAL_G2P_LOOKUP=undirected to let the hub's oracle find the DFSP instead.
        to: { idType: rec.idType, idValue: wireId(rec.idValue), ...(P.g2pLookup !== 'undirected' && rec.expectedDfsp ? { fspId: rec.expectedDfsp } : {}) },
        amount: rec.amount, currency: rec.currency, note: rec.note, homeTransactionId: rec.transferId,
        subScenario: P.g2pSubScenario, transactionType: P.g2pTransactionType, purpose: 'G2P',
        checkParty: party => (rec.expectedDfsp && party.fspId && party.fspId !== rec.expectedDfsp
          ? { errorCode: 'APP-DFSP-MISMATCH', errorDescription: `Party is held at ${party.fspId}` } : null),
      });
      const base = { transferId: t.transferId || rec.transferId, resolvedDfsp: t.party?.fspId || null, resolvedName: partyName(t.party) };
      if (t.status === 'COMMITTED') {
        // G2P-13: the switch confirmed the credit, so the beneficiary's SMS is logged (simulated SMS, as the brief allows).
        await db.query('INSERT INTO notification (transfer_id, dfsp_id, recipient, message) VALUES ($1,$2,$3,$4)',
          [t.transferId, t.party?.fspId || rec.expectedDfsp || 'unknown', rec.idValue,
            `You have received ${rec.currency} ${fmt(rec.amount)} from ${payerName || 'the Government of Liberia'}. ${rec.note || ''}`.trim()]);
        await onResult(rec.recordId, { ...base, status: 'COMPLETED', completedAt: t.completedAt, settlementWindowId: windowId });
      }
      else if (t.status === 'FAILED') await onResult(rec.recordId, { ...base, status: 'FAILED', errorCode: t.errorCode, errorDescription: t.errorDescription });
      else await onResult(rec.recordId, { ...base, status: 'IN_PROGRESS' });
    }
  };
  await Promise.all(Array.from({ length: Math.min(config.g2pConcurrency, records.length) }, worker));
}

// ---------- P2G citizen payment and RS-B1 distribution ----------
async function transfer({ payerFsp, payer, payee, amount, currency, note, holdId }) {
  let to, subScenario, transactionType, purpose, reference;
  if (payee.idType === 'BUSINESS' && payee.idSubValue) {
    const target = await collectionTarget(payee.idValue);
    if (!target) return { status: 'FAILED', errorCode: '3204', errorDescription: 'APP-REF-UNKNOWN: Unknown agency alias' };
    to = { idType: P.referenceIdType, idValue: p2gWireId(payee.idValue, payee.idSubValue), fspId: target.collection_dfsp_id };
    subScenario = P.p2gSubScenario; transactionType = P.p2gTransactionType; purpose = 'P2G';
    reference = String(payee.idSubValue).trim().toUpperCase();
  } else {
    to = { idType: payee.idType, idValue: wireId(payee.idValue), ...(payee.fspId ? { fspId: payee.fspId } : {}) };
    subScenario = P.distributionSubScenario; transactionType = 'TRANSFER'; purpose = 'DISTRIBUTION';
  }
  let t = null;
  // One transfer per payment: accept the transfer held by "Find my bill" when it is the same payment.
  const h = purpose === 'P2G' && holdId ? holds.get(String(holdId)) : null;
  if (h) {
    clearTimeout(h.timer);
    holds.delete(h.held.pivotalId);
    const same = h.held.fspId === payerFsp && h.payerMsisdn === String(payer.idValue) && h.reference === reference
      && wireId(h.alias) === wireId(payee.idValue) && h.currency === currency && h.amount === fmt(amount);
    if (same) {
      t = await resumeSendMoney(h.held);
      pivotalLog(`P2G ${reference}: held transfer ${h.held.pivotalId} accepted at "Confirm and pay": ${t.status}${t.errorCode ? ` (${t.errorCode})` : ''}`);
      // The agency's own refusal (APP-...: already paid, wrong amount, wrong type) is final: a fresh transfer would
      // only be refused again. Anything else at party confirmation (expired, no answer) gets one fresh transfer.
      if (t.partyStepFailed && !/APP-[A-Z-]+:/.test(t.errorDescription || '')) {
        // Expired or refused at party confirmation: nothing was quoted or moved. One fresh transfer, no other retry.
        pivotalLog(`held transfer ${h.held.pivotalId} for ${reference} not accepted (${t.errorCode}): starting one fresh transfer`);
        t = null;
      }
    } else {
      await declineHeld(h, 'payment details differ from the bill');
    }
  } else if (purpose === 'P2G' && holdId) {
    pivotalLog(`held transfer ${holdId} for ${reference} not found (expired or app restarted): starting one fresh transfer`);
  }
  if (!t) t = await sendMoney({ fspId: payerFsp, from: { idType: payer.idType, idValue: wireId(payer.idValue) }, to,
    amount, currency, note, subScenario, transactionType, purpose, reference });
  if (t.status === 'COMMITTED') return { status: 'COMMITTED', transferId: t.transferId, payeeFsp: t.party?.fspId || to.fspId, completedAt: t.completedAt };
  return { status: 'FAILED', transferId: t.transferId, pivotalId: t.pivotalId, errorCode: t.errorCode, switchAnswer: t.switchAnswer,
    errorDescription: t.status === 'UNKNOWN' ? `${t.errorDescription}. Check it before paying again.` : t.errorDescription };
}

// ---------- Settlement and reconciliation ----------
// With the hub reporting and settlement APIs configured, those are used. Otherwise every transfer in the
// journal is confirmed with the switch through GET /secured/transferStatus, signed as the payer or the payee.
const reportingDelegated = () => !!(config.sdk.reportingUrl && config.sdk.centralSettlementUrl);

async function settlementWindows() {
  if (reportingDelegated()) return require('./sdkClient').settlementWindows();
  return [{ id: VIRTUAL_WINDOW, state: 'OPEN', openedAt: null, closedAt: null }];
}

async function confirmWithSwitch(row) {
  if (row.confirmed_at) return row;
  const signer = hasKey(row.payer_fsp) ? row.payer_fsp : hasKey(row.payee_fsp) ? row.payee_fsp : null;
  if (!signer || !ULID_RE.test(String(row.pivotal_id).toUpperCase())) return row;
  const s = await transferStatus(row.pivotal_id, signer);
  if (s.state !== 'COMPLETED' && s.state !== 'ABORTED') return row;
  const { rows: [u] } = await db.query(
    `UPDATE pivotal_transfer SET state=$1, switch_amount=$2, switch_currency=$3, confirmed_at=now() WHERE transfer_id=$4 RETURNING *`,
    [s.state, s.amount != null ? fmt(s.amount) : null, s.currency || null, row.transfer_id]);
  return u;
}

async function hubTransfers({ windowId, payeeFsp, from, to } = {}) {
  if (reportingDelegated()) return require('./sdkClient').hubTransfers({ windowId, payeeFsp, from, to });
  if (windowId && windowId !== VIRTUAL_WINDOW) return [];
  const p = [];
  const cond = [];
  if (payeeFsp) { p.push(payeeFsp); cond.push(`payee_fsp = $${p.length}`); }
  if (from) { p.push(from); cond.push(`created_at >= $${p.length}`); }
  if (to) { p.push(to); cond.push(`created_at < $${p.length}`); }
  const { rows } = await db.query(
    `SELECT * FROM pivotal_transfer WHERE purpose <> 'LOOKUP' ${cond.length ? 'AND ' + cond.join(' AND ') : ''} ORDER BY created_at`, p);
  const out = [];
  for (let k = 0; k < rows.length; k += 8) {
    const batch = await Promise.all(rows.slice(k, k + 8).map(confirmWithSwitch));
    for (const t of batch) {
      if (t.state !== 'COMPLETED' || !t.confirmed_at) continue;
      out.push({ transferId: t.transfer_id, payerFsp: t.payer_fsp, payeeFsp: t.payee_fsp,
        amount: fmt(t.switch_amount ?? t.amount), currency: t.switch_currency || t.currency, state: 'COMMITTED',
        windowId: VIRTUAL_WINDOW, payeeId: t.reference || t.payee_id,
        extensions: t.reference ? { paymentReference: t.reference } : {}, completedAt: t.confirmed_at });
    }
  }
  return out;
}

async function settlementReport(windowId) {
  if (reportingDelegated()) return require('./sdkClient').settlementReport(windowId);
  const list = await hubTransfers({ windowId });
  const acc = {};
  const add = (fsp, cur, k, v) => {
    const a = (acc[`${fsp}|${cur}`] ||= { fspId: fsp, currency: cur, sentCount: 0, sentValue: D(0), receivedCount: 0, receivedValue: D(0) });
    a[k + 'Count']++; a[k + 'Value'] = a[k + 'Value'].plus(v);
  };
  for (const t of list) {
    if (t.payerFsp) add(t.payerFsp, t.currency, 'sent', t.amount);
    if (t.payeeFsp) add(t.payeeFsp, t.currency, 'received', t.amount);
  }
  return Object.values(acc).map(a => ({ ...a, sentValue: fmt(a.sentValue), receivedValue: fmt(a.receivedValue),
    net: fmt(a.receivedValue.minus(a.sentValue)) }));
}

module.exports = { mode: 'pivotal', lookupParty, getLiquidity, disburse, transfer, settlementWindows, hubTransfers, settlementReport, releaseHold,
  // used by the inbound backend and the tests
  journal, toInternalId, ulidToUuid, uuidToUlid, wireId, p2gWireId, wireAmount, VIRTUAL_WINDOW, transferStatusRaw };
