// RS-08 split report, RS-09 distribution, RS-10 dashboard, RS-B3 reconciliation.
const db = require('../db');
const ml = require('../mojaloop');
const { D, fmt } = require('../money');

function filters(q, agencyId) {
  const p = [agencyId]; const cond = ['s.agency_id=$1'];
  const add = (sql, v) => { p.push(v); cond.push(sql.replace('?', `$${p.length}`)); };
  if (q.from) add('s.committed_at >= ?', q.from);
  if (q.to) add('s.committed_at < ?', q.to);
  if (q.paymentType) add('s.payment_type = ?', q.paymentType);
  if (q.serviceId) add('s.service_id = ?', Number(q.serviceId));
  if (q.currency) add('s.currency = ?', q.currency);
  return { where: cond.join(' AND '), p };
}

async function splitRecords(q, agencyId) {
  const { where, p } = filters(q, agencyId);
  const { rows } = await db.query(
    `SELECT s.*, sv.code AS service_code, sv.name AS service_name FROM split_record s JOIN service sv ON sv.id=s.service_id
      WHERE ${where} ORDER BY s.committed_at`, p);
  const totals = {};
  for (const r of rows) {
    const t = (totals[r.currency] ||= { count: 0, gross: D(0), agencyShare: D(0), partnerShare: D(0), netGovernment: D(0), hubFee: D(0), dfspFee: D(0), treasuryShare: D(0) });
    t.count++;
    for (const [k, col] of [['gross', 'gross'], ['agencyShare', 'agency_share'], ['partnerShare', 'partner_share'], ['netGovernment', 'net_government'],
      ['hubFee', 'hub_fee'], ['dfspFee', 'dfsp_fee'], ['treasuryShare', 'treasury_share']]) t[k] = t[k].plus(r[col]);
  }
  for (const t of Object.values(totals)) for (const k of Object.keys(t)) if (k !== 'count') t[k] = fmt(t[k]);
  for (const r of rows) r.payer_dfsp_id = payerLabel(r.payer_dfsp_id);
  return { rows, totals };
}

// Shown where the payer DFSP was not passed on by the switch connector.
const payerLabel = v => (!v || v === 'unknown' ? 'Via Mojaloop hub' : v);

const SPLIT_COLS = [['committed_at', 'Committed at'], ['transfer_id', 'Transfer ID'], ['reference', 'Reference'], ['payment_type', 'Payment type'],
  ['service_code', 'Service'], ['currency', 'Currency'], ['gross', 'G'], ['agency_share', 'A agency'], ['partner_share', 'B partner'],
  ['net_government', 'C net to government'], ['hub_fee', 'Hub fee'], ['dfsp_fee', 'DFSP fee'], ['payer_dfsp_id', 'Payer DFSP'],
  ['treasury_share', 'N treasury'], ['rule_version', 'Rule version'], ['review_flag', 'Review']];

// RS-09: totals owed to each party, plus hub fees and DFSP fee commission per payer DFSP.
async function distribution(q, agencyId) {
  const { where, p } = filters(q, agencyId);
  const { rows } = await db.query(
    `SELECT s.currency, SUM(s.gross) g, SUM(s.agency_share) a, SUM(s.partner_share) b, SUM(s.treasury_share) n, SUM(s.hub_fee) hub,
            SUM(s.dfsp_fee) dfsp, COUNT(*)::int n_pay
       FROM split_record s WHERE ${where} AND NOT s.review_flag GROUP BY s.currency ORDER BY 1`, p);
  const perDfsp = await db.query(
    `SELECT s.currency, s.payer_dfsp_id, SUM(s.dfsp_fee) v, COUNT(*)::int n FROM split_record s
      WHERE ${where} AND NOT s.review_flag GROUP BY 1,2 ORDER BY 1,2`, p);
  const review = await db.query(`SELECT COUNT(*)::int n FROM split_record s WHERE ${where} AND s.review_flag`, p);
  // Destination accounts from the latest rule of each service (for display and RS-B1 execution).
  return {
    byCurrency: rows.map(r => ({ currency: r.currency, payments: r.n_pay, gross: fmt(r.g),
      parties: [{ party: 'Collecting agency (A)', amount: fmt(r.a) }, { party: 'Service partner (B)', amount: fmt(r.b) },
        { party: 'Government treasury (N)', amount: fmt(r.n) }],
      hubFees: fmt(r.hub), dfspFees: fmt(r.dfsp),
      check: fmt(D(r.a).plus(r.b).plus(r.n).plus(r.hub).plus(r.dfsp)), balanced: D(r.a).plus(r.b).plus(r.n).plus(r.hub).plus(r.dfsp).eq(r.g) })),
    dfspFees: perDfsp.rows.map(r => ({ currency: r.currency, payerDfsp: payerLabel(r.payer_dfsp_id), payments: r.n, amount: fmt(r.v) })),
    flaggedForReview: review.rows[0].n,
  };
}

async function dashboard(agencyId, q = {}) {
  const now = new Date();
  const from = q.from || new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const to = q.to || new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
  const dist = await distribution({ from, to }, agencyId);
  const { rows: ob } = await db.query(
    `SELECT status, COUNT(*)::int n, SUM(amount_due) v, currency FROM payment_obligation WHERE agency_id=$1 GROUP BY status, currency`, [agencyId]);
  return { period: { from, to }, collected: dist.byCurrency, dfspFees: dist.dfspFees, obligations: ob.map(o => ({ ...o, v: fmt(o.v) })),
    flaggedForReview: dist.flaggedForReview };
}

// RS-B3: total G vs the hub's committed transfers into the collection account; distributions + fees vs G.
async function reconcile(q, agency) {
  const { rows: splits } = await splitRecords(q, agency.id).then(x => ({ rows: x.rows }));
  const hubAll = await ml.hubTransfers({ payeeFsp: agency.collection_dfsp_id, from: q.from, to: q.to });
  const { rows: refs } = await db.query('SELECT reference FROM payment_obligation WHERE agency_id=$1', [agency.id]);
  const known = new Set(refs.map(r => r.reference));
  const hub = hubAll.filter(t => {
    const ref = t.extensions?.paymentReference || t.payeeId;
    return t.extensions?.paymentReference || known.has(ref);
  });
  const byId = Object.fromEntries(hub.map(t => [t.transferId, t]));
  const splitIds = new Set(splits.map(s => s.transfer_id));
  const differences = [];
  for (const s of splits) {
    const h = byId[s.transfer_id];
    if (!h) differences.push({ transferId: s.transfer_id, reference: s.reference, issue: 'Split recorded but no committed transfer at the switch', portalAmount: fmt(s.gross), currency: s.currency });
    else if (!D(h.amount).eq(s.gross)) differences.push({ transferId: s.transfer_id, reference: s.reference, issue: 'Amount differs', portalAmount: fmt(s.gross), hubAmount: h.amount, currency: s.currency });
  }
  for (const h of hub) if (!splitIds.has(h.transferId))
    differences.push({ transferId: h.transferId, reference: h.extensions?.paymentReference || h.payeeId, issue: 'Committed at the switch but not recorded by the collection service', hubAmount: h.amount, currency: h.currency });

  const cur = {};
  const acc = (c, k, v) => { (cur[c] ||= { gross: D(0), hub: D(0), distributed: D(0) })[k] = cur[c][k].plus(v); };
  for (const s of splits) {
    acc(s.currency, 'gross', s.gross);
    acc(s.currency, 'distributed', D(s.agency_share).plus(s.partner_share).plus(s.treasury_share).plus(s.hub_fee).plus(s.dfsp_fee));
  }
  for (const h of hub) acc(h.currency, 'hub', h.amount);
  const lines = Object.entries(cur).map(([c, v]) => ({ currency: c, totalG: fmt(v.gross), hubCommitted: fmt(v.hub),
    differenceVsHub: fmt(v.gross.minus(v.hub)), distributionsPlusFees: fmt(v.distributed), differenceVsG: fmt(v.gross.minus(v.distributed)) }));
  return { period: { from: q.from || null, to: q.to || null }, lines, differences,
    matched: !differences.length && lines.every(l => l.differenceVsHub === '0.00' && l.differenceVsG === '0.00') };
}

module.exports = { payerLabel, splitRecords, SPLIT_COLS, distribution, dashboard, reconcile };
