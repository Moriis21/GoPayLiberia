// In-process simulation of the IIPS (Pay Na-Na) hub, its ALS, and simulator DFSPs.
// Used when MOJALOOP_MODE=mock so the whole solution can run and be tested without
// a Mojaloop environment. It follows the same phases as the real hub:
// discovery (party lookup) -> agreement (quote) -> transfer (prepare/commit), and
// records committed transfers in settlement windows with participant positions.
//
// Behaviours for exception demos (configured on mock parties):
//   REJECT  - payee DFSP rejects the quote (error 5101)
//   TIMEOUT - transfer is not fulfilled in time and expires (error 3303)
const crypto = require('crypto');
const db = require('../db');
const { D, fmt } = require('../money');

const latency = Number(process.env.MOCK_LATENCY_MS || 5);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const payee = () => require('../p2g/payeeBackend'); // lazy: avoids a require cycle

async function currentWindow(client = db) {
  let { rows } = await client.query("SELECT * FROM mock_window WHERE state='OPEN' ORDER BY id DESC LIMIT 1");
  if (!rows[0]) ({ rows } = await client.query("INSERT INTO mock_window (state) VALUES ('OPEN') RETURNING *"));
  return rows[0];
}

async function aliasInfo(alias) {
  const { rows } = await db.query(
    `SELECT al.alias, al.payment_type, a.id AS agency_id, a.collection_dfsp_id
       FROM agency_alias al JOIN agency a ON a.id = al.agency_id WHERE al.alias = $1`, [alias]);
  return rows[0];
}

// ---------- Discovery ----------
async function lookupParty({ idType, idValue, subIdValue }) {
  await sleep(latency);
  if (idType === 'BUSINESS') {
    const al = await aliasInfo(idValue);
    if (al) {
      // The switch routes by alias to the agency's payee DFSP, whose backend resolves the reference.
      const r = await payee().getParty(idValue, subIdValue);
      if (!r.ok) return r;
      return { ok: true, fspId: al.collection_dfsp_id, name: r.name, extensions: r.extensions };
    }
  }
  const { rows } = await db.query('SELECT * FROM mock_party WHERE id_type=$1 AND id_value=$2', [idType, idValue]);
  if (!rows[0]) return { ok: false, errorCode: '3204', errorDescription: 'Party not found' };
  return { ok: true, fspId: rows[0].fsp_id, name: rows[0].name, extensions: {} };
}

// ---------- Liquidity ----------
async function getLiquidity(fspId, currency) {
  const { rows } = await db.query('SELECT * FROM mock_position WHERE fsp_id=$1 AND currency=$2', [fspId, currency]);
  const source = 'Simulated switch: net debit cap minus current position';
  if (!rows[0]) return { ndc: '0.00', position: '0.00', available: '0.00', source };
  const { ndc, position } = rows[0];
  return { ndc: fmt(ndc), position: fmt(position), available: fmt(D(ndc).minus(position)), source };
}

// Prepare + commit one transfer at the switch: checks payer NDC, moves positions, records it in the open window.
async function commitAtSwitch({ transferId, payerFsp, payeeFsp, payeeId, amount, currency, note, extensions }) {
  return db.tx(async c => {
    const pos = await c.query('SELECT * FROM mock_position WHERE fsp_id=$1 AND currency=$2 FOR UPDATE', [payerFsp, currency]);
    const p = pos.rows[0];
    if (!p || D(p.ndc).minus(p.position).lt(amount)) {
      await c.query(`INSERT INTO mock_transfer (transfer_id,payer_fsp,payee_fsp,payee_id,amount,currency,state,error_code,note,extensions)
                     VALUES ($1,$2,$3,$4,$5,$6,'ABORTED','4001',$7,$8)`,
        [transferId, payerFsp, payeeFsp, payeeId, amount, currency, note, extensions ? JSON.stringify(extensions) : null]);
      return { ok: false, errorCode: '4001', errorDescription: 'Payer FSP insufficient liquidity' };
    }
    const w = await currentWindow(c);
    await c.query('UPDATE mock_position SET position = position + $1 WHERE fsp_id=$2 AND currency=$3', [amount, payerFsp, currency]);
    await c.query(`INSERT INTO mock_position (fsp_id,currency,ndc,position) VALUES ($1,$2,0,0) ON CONFLICT DO NOTHING`, [payeeFsp, currency]);
    await c.query('UPDATE mock_position SET position = position - $1 WHERE fsp_id=$2 AND currency=$3', [amount, payeeFsp, currency]);
    await c.query(`INSERT INTO mock_transfer (transfer_id,payer_fsp,payee_fsp,payee_id,amount,currency,state,window_id,note,extensions)
                   VALUES ($1,$2,$3,$4,$5,$6,'COMMITTED',$7,$8,$9)`,
      [transferId, payerFsp, payeeFsp, payeeId, amount, currency, w.id, note, extensions ? JSON.stringify(extensions) : null]);
    return { ok: true, windowId: String(w.id), completedAt: new Date().toISOString() };
  });
}

async function recordAborted({ transferId, payerFsp, payeeFsp, payeeId, amount, currency, note, errorCode }) {
  await db.query(`INSERT INTO mock_transfer (transfer_id,payer_fsp,payee_fsp,payee_id,amount,currency,state,error_code,note)
                  VALUES ($1,$2,$3,$4,$5,$6,'ABORTED',$7,$8) ON CONFLICT DO NOTHING`,
    [transferId, payerFsp, payeeFsp, payeeId, amount, currency, errorCode, note]);
}

// ---------- G2P bulk disbursement ----------
// Mirrors the SDK bulk flow: lookup each record, bulk quote per payee DFSP, bulk transfer per payee DFSP.
async function disburse({ payerFsp, payerName, records }, onResult) {
  const found = [];
  for (const r of records) {
    const p = await lookupParty({ idType: r.idType, idValue: r.idValue });
    if (!p.ok) { await onResult(r.recordId, { status: 'FAILED', transferId: r.transferId, errorCode: p.errorCode, errorDescription: p.errorDescription }); continue; }
    if (r.expectedDfsp && p.fspId !== r.expectedDfsp) {
      await onResult(r.recordId, { status: 'FAILED', transferId: r.transferId, resolvedDfsp: p.fspId, resolvedName: p.name,
        errorCode: 'APP-DFSP-MISMATCH', errorDescription: `Party is held at ${p.fspId}, not ${r.expectedDfsp}` });
      continue;
    }
    found.push({ ...r, fspId: p.fspId, name: p.name });
  }
  const groups = {};
  for (const r of found) (groups[r.fspId] ||= []).push(r);

  for (const [fspId, group] of Object.entries(groups)) {
    await sleep(latency); // POST /bulkQuotes to this payee DFSP
    const behaviours = await db.query('SELECT id_value, behaviour FROM mock_party WHERE id_value = ANY($1)', [group.map(g => g.idValue)]);
    const beh = Object.fromEntries(behaviours.rows.map(b => [b.id_value, b.behaviour]));
    await sleep(latency); // POST /bulkTransfers
    for (const r of group) {
      const base = { transferId: r.transferId, resolvedDfsp: fspId, resolvedName: r.name };
      if (beh[r.idValue] === 'REJECT') {
        await recordAborted({ ...r, payerFsp, payeeFsp: fspId, payeeId: r.idValue, errorCode: '5101' });
        await onResult(r.recordId, { ...base, status: 'FAILED', errorCode: '5101', errorDescription: 'Payee rejected quote' });
        continue;
      }
      if (beh[r.idValue] === 'TIMEOUT') {
        await recordAborted({ ...r, payerFsp, payeeFsp: fspId, payeeId: r.idValue, errorCode: '3303' });
        await onResult(r.recordId, { ...base, status: 'FAILED', errorCode: '3303', errorDescription: 'Transfer expired' });
        continue;
      }
      const c = await commitAtSwitch({ transferId: r.transferId, payerFsp, payeeFsp: fspId, payeeId: r.idValue,
        amount: r.amount, currency: r.currency, note: r.note });
      if (!c.ok) { await onResult(r.recordId, { ...base, status: 'FAILED', errorCode: c.errorCode, errorDescription: c.errorDescription }); continue; }
      // Payee DFSP credits the wallet and sends the SMS (G2P-13).
      await db.query('INSERT INTO notification (transfer_id, dfsp_id, recipient, message) VALUES ($1,$2,$3,$4)',
        [r.transferId, fspId, r.idValue, `You have received ${r.currency} ${fmt(r.amount)} from ${payerName}. ${r.note || ''}`.trim()]);
      await onResult(r.recordId, { ...base, status: 'COMPLETED', settlementWindowId: c.windowId, completedAt: c.completedAt });
    }
  }
}

// ---------- Single payer-initiated transfer (P2G citizen payment, RS-B1 distribution) ----------
async function transfer({ payerFsp, payer, payee: to, amount, currency, note, extensions }) {
  const transferId = crypto.randomUUID();
  // Payer DFSP checks the customer's own balance before sending anything to the switch.
  if (payer?.idType === 'MSISDN') {
    const { rows } = await db.query("SELECT * FROM mock_party WHERE id_type='MSISDN' AND id_value=$1", [payer.idValue]);
    const bal = rows[0]?.balance?.[currency];
    if (bal !== undefined && D(bal).lt(amount)) {
      return { status: 'FAILED', transferId, errorCode: 'APP-INSUFFICIENT-BALANCE', errorDescription: 'Payer account balance too low' };
    }
  }
  const party = await lookupParty({ idType: to.idType, idValue: to.idValue, subIdValue: to.idSubValue });
  if (!party.ok) return { status: 'FAILED', transferId, ...party };

  const isAgency = to.idType === 'BUSINESS' && (await aliasInfo(to.idValue));
  if (isAgency) {
    const q = await payee().quoteRequest({ transferId, to, amount, currency, extensions });
    if (!q.ok) return { status: 'FAILED', transferId, errorCode: q.errorCode, errorDescription: q.errorDescription };
    const prep = await payee().prepareTransfer({ transferId, to, amount, currency, payerFsp, extensions });
    if (!prep.ok) return { status: 'FAILED', transferId, errorCode: prep.errorCode, errorDescription: prep.errorDescription };
  }
  const { rows: pb } = payer?.idType === 'MSISDN'
    ? await db.query("SELECT behaviour FROM mock_party WHERE id_type='MSISDN' AND id_value=$1", [payer.idValue])
    : { rows: [] };
  // Practice only: a wallet the simulated switch stops with no reason code, like Pivotal's ABORTED with no error.
  if (pb[0]?.behaviour === 'HUB_ABORT') {
    await recordAborted({ transferId, payerFsp, payeeFsp: party.fspId, payeeId: to.idSubValue || to.idValue, amount, currency, note, errorCode: 'APP-HUB-ABORTED' });
    if (isAgency) await payee().transferAborted({ transferId });
    return { status: 'FAILED', transferId, errorCode: 'APP-HUB-ABORTED', errorDescription: 'APP-HUB-ABORTED: the switch stopped the transfer without a reason code' };
  }
  if (pb[0]?.behaviour === 'TIMEOUT') {
    await recordAborted({ transferId, payerFsp, payeeFsp: party.fspId, payeeId: to.idSubValue || to.idValue, amount, currency, note, errorCode: '3303' });
    if (isAgency) await payee().transferAborted({ transferId });
    return { status: 'FAILED', transferId, errorCode: '3303', errorDescription: 'Transfer expired' };
  }
  const c = await commitAtSwitch({ transferId, payerFsp, payeeFsp: party.fspId, payeeId: to.idSubValue || to.idValue,
    amount, currency, note, extensions });
  if (!c.ok) {
    if (isAgency) await payee().transferAborted({ transferId });
    return { status: 'FAILED', transferId, errorCode: c.errorCode, errorDescription: c.errorDescription };
  }
  if (payer?.idType === 'MSISDN') {
    await db.query(`UPDATE mock_party SET balance = jsonb_set(balance, ARRAY[$3::text], to_jsonb((COALESCE((balance->>$3)::numeric,0) - $4)::text))
                    WHERE id_type=$1 AND id_value=$2`, ['MSISDN', payer.idValue, currency, amount]);
  }
  // PATCH /transfers/{id} COMMITTED notification to the payee DFSP -> its backend.
  if (isAgency) await payee().transferCommitted({ transferId, completedAt: c.completedAt, payerFsp });
  return { status: 'COMMITTED', transferId, payeeFsp: party.fspId, settlementWindowId: c.windowId, completedAt: c.completedAt };
}

// ---------- Settlement and reporting ----------
async function settlementWindows() {
  const { rows } = await db.query('SELECT * FROM mock_window ORDER BY id DESC');
  if (!rows.length) return [await currentWindow()].map(mapWindow);
  return rows.map(mapWindow);
}
const mapWindow = w => ({ id: String(w.id), state: w.state, openedAt: w.opened_at, closedAt: w.closed_at });

async function hubTransfers({ windowId, payeeFsp, from, to } = {}) {
  const cond = ["state='COMMITTED'"]; const p = [];
  if (windowId) { p.push(windowId); cond.push(`window_id=$${p.length}`); }
  if (payeeFsp) { p.push(payeeFsp); cond.push(`payee_fsp=$${p.length}`); }
  if (from) { p.push(from); cond.push(`created_at >= $${p.length}`); }
  if (to) { p.push(to); cond.push(`created_at < $${p.length}`); }
  const { rows } = await db.query(`SELECT * FROM mock_transfer WHERE ${cond.join(' AND ')} ORDER BY created_at`, p);
  return rows.map(t => ({ transferId: t.transfer_id, payerFsp: t.payer_fsp, payeeFsp: t.payee_fsp, payeeId: t.payee_id,
    amount: fmt(t.amount), currency: t.currency, state: t.state, windowId: String(t.window_id), note: t.note,
    extensions: t.extensions, completedAt: t.created_at }));
}

// Hub settlement report for a window: per participant and currency, sent/received counts and values.
async function settlementReport(windowId) {
  const { rows } = await db.query(
    `SELECT fsp, currency, SUM(sent_n)::int AS sent_count, SUM(sent_v) AS sent_value,
            SUM(recv_n)::int AS received_count, SUM(recv_v) AS received_value
       FROM (SELECT payer_fsp AS fsp, currency, 1 AS sent_n, amount AS sent_v, 0 AS recv_n, 0 AS recv_v
               FROM mock_transfer WHERE state='COMMITTED' AND window_id=$1
             UNION ALL
             SELECT payee_fsp, currency, 0, 0, 1, amount FROM mock_transfer WHERE state='COMMITTED' AND window_id=$1) x
      GROUP BY fsp, currency ORDER BY fsp, currency`, [windowId]);
  return rows.map(r => ({ fspId: r.fsp, currency: r.currency, sentCount: r.sent_count, sentValue: fmt(r.sent_value),
    receivedCount: r.received_count, receivedValue: fmt(r.received_value), net: fmt(D(r.received_value).minus(r.sent_value)) }));
}

async function closeWindow() {
  const w = await currentWindow();
  await db.query("UPDATE mock_window SET state='CLOSED', closed_at=now() WHERE id=$1", [w.id]);
  await db.query("INSERT INTO mock_window (state) VALUES ('OPEN')");
  return mapWindow({ ...w, state: 'CLOSED', closed_at: new Date() });
}

// Settling a closed window releases the net positions it created.
async function settleWindow(windowId) {
  return db.tx(async c => {
    const { rows } = await c.query("SELECT * FROM mock_window WHERE id=$1 FOR UPDATE", [windowId]);
    if (!rows[0] || rows[0].state !== 'CLOSED') throw new Error('Only a CLOSED window can be settled');
    const nets = await c.query(
      `SELECT fsp, currency, SUM(v) AS v FROM (
         SELECT payer_fsp AS fsp, currency, amount AS v FROM mock_transfer WHERE state='COMMITTED' AND window_id=$1
         UNION ALL SELECT payee_fsp, currency, -amount FROM mock_transfer WHERE state='COMMITTED' AND window_id=$1) x
       GROUP BY fsp, currency`, [windowId]);
    for (const n of nets.rows) await c.query('UPDATE mock_position SET position = position - $1 WHERE fsp_id=$2 AND currency=$3', [n.v, n.fsp, n.currency]);
    await c.query("UPDATE mock_window SET state='SETTLED' WHERE id=$1", [windowId]);
    return { id: String(windowId), state: 'SETTLED' };
  });
}

// Demo helper for RS-B3: a committed transfer to the agency that the collection service never saw.
async function seedMismatch({ payeeFsp, currency, amount, reference }) {
  const transferId = crypto.randomUUID();
  const w = await currentWindow();
  await db.query(`INSERT INTO mock_transfer (transfer_id,payer_fsp,payee_fsp,payee_id,amount,currency,state,window_id,note,extensions)
                  VALUES ($1,'citizen-dfsp',$2,$3,$4,$5,'COMMITTED',$6,'Seeded mismatch',$7)`,
    [transferId, payeeFsp, reference, amount, currency, w.id, JSON.stringify({ paymentReference: reference })]);
  return { transferId };
}

module.exports = { mode: 'mock', lookupParty, getLiquidity, disburse, transfer, settlementWindows, hubTransfers,
  settlementReport, closeWindow, settleWindow, seedMismatch };
