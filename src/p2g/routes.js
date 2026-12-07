// Revenue administrator API: aliases, services, split rules, obligations, reports, distribution.
const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const ml = require('../mojaloop');
const { requireRole, assertAgency } = require('../auth');
const { audit } = require('../audit');
const { HttpError } = require('../errors');
const { D, fmt, isValidAmount } = require('../money');
const { validateRule, computeSplit } = require('./splitEngine');
const rep = require('./reports');
const { toCsv } = require('../util/csv');
const { parse } = require('csv-parse/sync');
const QRCode = require('qrcode');
const notify = require('../notify/service');
const payCode = require('./payCode');

const r = express.Router();
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const rev = requireRole('REVENUE_ADMIN', 'ADMIN');

// Agency in scope: revenue admins act on their own agency; admins pass ?agencyId= or body.agencyId.
function agencyIdOf(req) {
  const id = req.user.role === 'ADMIN' ? Number(req.query.agencyId || req.body?.agencyId) : Number(req.user.agencyId);
  if (!id) throw new HttpError(400, 'Choose an agency');
  assertAgency(req.user, id);
  return id;
}
async function agencyOf(req) {
  const { rows: [a] } = await db.query('SELECT * FROM agency WHERE id=$1', [agencyIdOf(req)]);
  if (!a) throw new HttpError(404, 'Agency not found');
  return a;
}

// ---------- Aliases (P2G-01) ----------
r.get('/aliases', rev, wrap(async (req, res) => {
  const { rows } = await db.query('SELECT * FROM agency_alias WHERE agency_id=$1 ORDER BY alias', [agencyIdOf(req)]);
  res.json(rows);
}));
r.post('/aliases', rev, wrap(async (req, res) => {
  const agencyId = agencyIdOf(req);
  const alias = String(req.body.alias || '').trim().toUpperCase();
  const paymentType = String(req.body.paymentType || '').toUpperCase();
  if (!/^[A-Z0-9-]{3,32}$/.test(alias)) throw new HttpError(400, 'Alias must be 3 to 32 letters, digits or dashes');
  if (!['DOMESTIC', 'CUSTOMS'].includes(paymentType)) throw new HttpError(400, 'Payment type must be DOMESTIC or CUSTOMS');
  const { rows: [a] } = await db.query('SELECT collection_dfsp_id FROM agency WHERE id=$1', [agencyId]);
  if (!a.collection_dfsp_id) throw new HttpError(400, 'Set the agency’s collection DFSP before registering an alias');
  try {
    await db.query('INSERT INTO agency_alias (alias, agency_id, payment_type) VALUES ($1,$2,$3)', [alias, agencyId, paymentType]);
  } catch (e) { if (e.code === '23505') throw new HttpError(409, 'Alias already registered, or this agency already has an alias for that payment type'); throw e; }
  await audit(req.user.username, 'ALIAS_REGISTERED', 'agency', agencyId, { alias, paymentType });
  res.status(201).json({ alias, agency_id: agencyId, payment_type: paymentType,
    note: ml.mode === 'sdk' ? 'Also register this alias in the hub’s account lookup (BUSINESS party type) against the collection DFSP' : undefined });
}));

// ---------- Services (P2G-02) ----------
r.get('/services', rev, wrap(async (req, res) => {
  const { rows } = await db.query(
    `SELECT s.*, (SELECT row_to_json(x) FROM (SELECT * FROM split_rule WHERE service_id=s.id ORDER BY version DESC LIMIT 1) x) AS current_rule
       FROM service s WHERE agency_id=$1 ORDER BY s.id`, [agencyIdOf(req)]);
  res.json(rows);
}));
r.post('/services', rev, wrap(async (req, res) => {
  const agencyId = agencyIdOf(req);
  const b = req.body;
  const feeMode = String(b.feeMode || '').toUpperCase(), paymentType = String(b.paymentType || '').toUpperCase(), currency = String(b.currency || '').toUpperCase();
  if (!b.code || !b.name) throw new HttpError(400, 'Service code and name are required');
  if (!['DOMESTIC', 'CUSTOMS'].includes(paymentType)) throw new HttpError(400, 'Payment type must be DOMESTIC or CUSTOMS');
  if (!['USD', 'LRD'].includes(currency)) throw new HttpError(400, 'Currency must be USD or LRD');
  if (!['FIXED', 'VARIABLE'].includes(feeMode)) throw new HttpError(400, 'Fee mode must be FIXED or VARIABLE');
  if (feeMode === 'FIXED' && !isValidAmount(b.fixedAmount)) throw new HttpError(400, 'A fixed-fee service needs its fee amount');
  try {
    const { rows: [s] } = await db.query(
      `INSERT INTO service (agency_id, code, name, payment_type, currency, fee_mode, fixed_amount, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [agencyId, b.code.toUpperCase(), b.name, paymentType, currency, feeMode, feeMode === 'FIXED' ? fmt(b.fixedAmount) : null, req.user.username]);
    await audit(req.user.username, 'SERVICE_CREATED', 'service', s.id, s);
    res.status(201).json(s);
  } catch (e) { if (e.code === '23505') throw new HttpError(409, 'Service code already used'); throw e; }
}));

async function serviceFor(req, id) {
  const { rows: [s] } = await db.query('SELECT * FROM service WHERE id=$1', [id]);
  if (!s) throw new HttpError(404, 'Service not found');
  assertAgency(req.user, s.agency_id);
  return s;
}

// ---------- Split rules (RS-01, RS-02, RS-03, RS-07) ----------
r.get('/services/:id/rules', rev, wrap(async (req, res) => {
  await serviceFor(req, req.params.id);
  const { rows } = await db.query('SELECT * FROM split_rule WHERE service_id=$1 ORDER BY version DESC', [req.params.id]);
  res.json(rows);
}));

function normaliseRule(b) {
  const amt = x => ({ type: String(x?.type || '').toUpperCase(), value: String(x?.value ?? '').trim() });
  return {
    parties: (b.parties || []).map(p => ({ party: String(p.party || '').toUpperCase(), ...amt(p), account: String(p.account || '').trim(),
      dfsp: String(p.dfsp || '').trim(), priority: Number(p.priority) })),
    hub_fee: amt(b.hubFee), dfsp_fee: amt(b.dfspFee),
    treasury_account: String(b.treasuryAccount || '').trim(), treasury_dfsp: String(b.treasuryDfsp || '').trim(),
  };
}

r.post('/services/:id/rules/check', rev, wrap(async (req, res) => {
  const s = await serviceFor(req, req.params.id);
  const rule = normaliseRule(req.body);
  const errors = validateRule(rule, s);
  res.json({ errors, preview: !errors.length && s.fee_mode === 'FIXED' ? computeSplit(s.fixed_amount, rule) : null });
}));

r.post('/services/:id/rules', rev, wrap(async (req, res) => {
  const s = await serviceFor(req, req.params.id);
  const rule = normaliseRule(req.body);
  const errors = validateRule(rule, s);
  if (errors.length) throw new HttpError(400, `Rule not saved: ${errors.join('; ')}`, 'RULE_INVALID', { errors });
  const effectiveFrom = req.body.effectiveFrom ? new Date(req.body.effectiveFrom) : new Date();
  if (isNaN(effectiveFrom)) throw new HttpError(400, 'Effective date is not valid');
  const saved = await db.tx(async c => {
    await c.query('SELECT id FROM service WHERE id=$1 FOR UPDATE', [s.id]);
    const { rows: [{ v }] } = await c.query('SELECT COALESCE(MAX(version),0)+1 AS v FROM split_rule WHERE service_id=$1', [s.id]);
    const { rows: [x] } = await c.query(
      `INSERT INTO split_rule (service_id, version, effective_from, parties, hub_fee, dfsp_fee, treasury_account, treasury_dfsp, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [s.id, v, effectiveFrom, JSON.stringify(rule.parties), JSON.stringify(rule.hub_fee), JSON.stringify(rule.dfsp_fee),
        rule.treasury_account, rule.treasury_dfsp, req.user.username]);
    await audit(req.user.username, 'SPLIT_RULE_VERSION_CREATED', 'service', s.id, { version: v, effectiveFrom, rule }, c);
    return x;
  });
  res.status(201).json(saved);
}));

// ---------- Payment obligations (P2G-03) ----------
r.get('/obligations', rev, wrap(async (req, res) => {
  const p = [agencyIdOf(req)]; let extra = '';
  if (req.query.status) { p.push(req.query.status); extra = ` AND o.status=$${p.length}`; }
  const { rows } = await db.query(
    `SELECT o.*, s.code AS service_code, s.name AS service_name FROM payment_obligation o JOIN service s ON s.id=o.service_id
      WHERE o.agency_id=$1${extra} ORDER BY o.created_at DESC LIMIT 500`, p);
  res.json(rows);
}));
r.post('/obligations', rev, wrap(async (req, res) => {
  const agency = await agencyOf(req);
  const s = await serviceFor(req, req.body.serviceId);
  if (s.agency_id !== agency.id) throw new HttpError(400, 'Service belongs to another agency');
  if (!req.body.taxpayerName) throw new HttpError(400, 'Taxpayer name is required');
  const amount = s.fee_mode === 'FIXED' ? s.fixed_amount : req.body.amountDue;
  if (!isValidAmount(String(amount))) throw new HttpError(400, 'Amount due must be greater than zero with at most two decimals');
  let reference = String(req.body.reference || '').trim().toUpperCase();
  if (reference && !/^[A-Z0-9-]{4,32}$/.test(reference)) throw new HttpError(400, 'Reference must be 4 to 32 letters, digits or dashes');
  if (!reference) reference = `${agency.code}-${s.payment_type === 'CUSTOMS' ? 'C' : 'D'}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  // Optional citizen contact (to send the bill, reminders and the payment confirmation) and due date.
  const phone = req.body.citizenMsisdn ? notify.cleanPhone(req.body.citizenMsisdn) : null;
  const email = req.body.citizenEmail ? String(req.body.citizenEmail).trim() : null;
  const due = req.body.dueDate ? String(req.body.dueDate).slice(0, 10) : null;
  if (phone && !notify.validPhone(phone)) throw new HttpError(400, 'Citizen phone must be 7 to 15 digits');
  if (email && !notify.validEmail(email)) throw new HttpError(400, 'Citizen email is not valid');
  if (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due)))) throw new HttpError(400, 'Due date is not valid');
  try {
    const { rows: [o] } = await db.query(
      `INSERT INTO payment_obligation (reference, agency_id, service_id, payment_type, taxpayer_name, amount_due, currency, created_by,
                                       citizen_msisdn, citizen_email, due_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [reference, agency.id, s.id, s.payment_type, req.body.taxpayerName, fmt(amount), s.currency, req.user.username, phone, email, due]);
    await audit(req.user.username, 'OBLIGATION_CREATED', 'payment', reference, { serviceId: s.id, amount: fmt(amount) });
    // With pay codes on, the reply also carries the bill's pay code (the same one the SMS and email will show).
    res.status(201).json(payCode.enabled() ? { ...o, pay_code: await payCode.codeFor(reference) } : o);
  } catch (e) { if (e.code === '23505') throw new HttpError(409, 'Reference already exists'); throw e; }
}));
// ---------- Payment notice with QR code (RS-B2) ----------
// The QR holds "GOPAY:<agency alias>:<reference>", for example GOPAY:LRA-CUS:LRA-C-0001. Sapo Wallet reads it to fill in
// the agency, the payment type (from the alias) and the reference.
const qrText = (alias, reference) => `GOPAY:${alias}:${reference}`;
async function noticeData(req) {
  const { rows: [o] } = await db.query(
    `SELECT o.*, s.code AS service_code, s.name AS service_name, a.name AS agency_name,
            (SELECT al.alias FROM agency_alias al WHERE al.agency_id=o.agency_id AND al.payment_type=o.payment_type ORDER BY al.alias LIMIT 1) AS alias
       FROM payment_obligation o JOIN service s ON s.id=o.service_id JOIN agency a ON a.id=o.agency_id WHERE o.reference=$1`, [req.params.ref]);
  if (!o) throw new HttpError(404, 'Not found');
  assertAgency(req.user, o.agency_id);
  if (!o.alias) throw new HttpError(409, 'Register an alias for this payment type first (P2G-01)');
  return { o, text: qrText(o.alias, o.reference) };
}
r.get('/obligations/:ref/qr.svg', rev, wrap(async (req, res) => {
  const { text } = await noticeData(req);
  res.type('image/svg+xml').set('Cache-Control', 'no-store').send(await QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#001346', light: '#ffffff' } }));
}));
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
r.get('/obligations/:ref/notice', rev, wrap(async (req, res) => {
  const { o, text } = await noticeData(req);
  const svg = await QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#001346', light: '#ffffff' } });
  const amount = Number(o.amount_due).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const typeName = o.payment_type === 'CUSTOMS' ? 'Customs' : 'Domestic';
  res.type('html').set('Cache-Control', 'no-store').send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Payment notice ${esc(o.reference)}</title>
<link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="/notice.css"></head><body>
<main class="notice">
  <header><img src="/logo.png" alt="GoPay Liberia" width="150"><div><b>${esc(o.agency_name)}</b><span>Payment notice</span></div></header>
  <h1>${esc(o.service_name)}</h1>
  <div class="grid">
    <dl>
      <dt>Taxpayer</dt><dd>${esc(o.taxpayer_name)}</dd>
      <dt>Payment type</dt><dd>${typeName}</dd>
      <dt>Service</dt><dd>${esc(o.service_code)} · ${esc(o.service_name)}</dd>
      <dt>Reference</dt><dd class="mono">${esc(o.reference)}</dd>
      <dt>Agency alias</dt><dd class="mono">${esc(o.alias)}</dd>
      <dt>Amount due</dt><dd class="amt">${esc(o.currency)} ${amount}</dd>
      ${o.due_date ? `<dt>Due date</dt><dd>${esc(require('../util/time').dayLabel(o.due_date))}</dd>` : ''}
      <dt>Status</dt><dd>${esc(o.status)}</dd>
    </dl>
    <figure>${svg}<figcaption>Scan with your wallet: Pay government, then Scan QR</figcaption></figure>
  </div>
  <section class="how"><h2>How to pay</h2><ol>
    <li>Open your mobile money or bank app and choose <b>Pay government</b>.</li>
    <li>Tap <b>Scan QR</b> and point the camera at this code, or choose ${esc(o.agency_name)}, ${typeName.toLowerCase()} and type the reference <b class="mono">${esc(o.reference)}</b>.</li>
    <li>Check the name and amount, then confirm. Keep your receipt.</li></ol></section>
  <p class="foot">Issued ${require('../util/time').dayLabel(o.created_at)} · GoPay Liberia on the national payment switch (Mojaloop)</p>
  <p class="print"><button onclick="window.print()">Print notice</button></p>
</main></body></html>`);
}));

// Cancel an unpaid reference so it can no longer be paid (for example a test reference). It stays in the records.
r.post('/obligations/:ref/cancel', rev, wrap(async (req, res) => {
  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 3) throw new HttpError(400, 'Give a reason for cancelling');
  const out = await db.tx(async c => {
    const { rows: [o] } = await c.query('SELECT * FROM payment_obligation WHERE reference=$1 FOR UPDATE', [req.params.ref]);
    if (!o) throw new HttpError(404, 'Not found');
    assertAgency(req.user, o.agency_id);
    const busy = o.status === 'RESERVED' && o.reserved_until && new Date(o.reserved_until) > new Date();
    if (o.status !== 'UNPAID' && !(o.status === 'RESERVED' && !busy)) throw new HttpError(409, o.status === 'PAID' ? 'A paid reference cannot be cancelled' : o.status === 'CANCELLED' ? 'This reference is already cancelled' : 'A payment for this reference is in progress');
    const { rows: [u] } = await c.query(`UPDATE payment_obligation SET status='CANCELLED', reserved_transfer_id=NULL, reserved_until=NULL,
      cancelled_at=now(), cancelled_by=$2, cancel_reason=$3 WHERE reference=$1 RETURNING *`, [o.reference, req.user.username, reason]);
    await audit(req.user.username, 'OBLIGATION_CANCELLED', 'payment', o.reference, { reason }, c);
    return u;
  });
  res.json(out);
}));
r.get('/obligations/:ref/receipts', rev, wrap(async (req, res) => {
  const { rows: [o] } = await db.query('SELECT agency_id FROM payment_obligation WHERE reference=$1', [req.params.ref]);
  if (!o) throw new HttpError(404, 'Not found');
  assertAgency(req.user, o.agency_id);
  const { rows } = await db.query('SELECT * FROM receipt WHERE reference=$1 ORDER BY party', [req.params.ref]);
  res.json(rows);
}));

// ---------- Reports ----------
r.get('/splits', rev, wrap(async (req, res) => res.json(await rep.splitRecords(req.query, agencyIdOf(req)))));
r.get('/splits.csv', rev, wrap(async (req, res) => {
  const { rows } = await rep.splitRecords(req.query, agencyIdOf(req));
  res.type('text/csv').attachment('split-report.csv').send(toCsv(rows, rep.SPLIT_COLS));
}));
r.get('/distribution', rev, wrap(async (req, res) => res.json(await rep.distribution(req.query, agencyIdOf(req)))));
r.get('/distribution.csv', rev, wrap(async (req, res) => {
  const d = await rep.distribution(req.query, agencyIdOf(req));
  const rows = [];
  for (const c of d.byCurrency) {
    for (const p of c.parties) rows.push({ currency: c.currency, item: p.party, amount: p.amount });
    rows.push({ currency: c.currency, item: 'Hub fees (total)', amount: c.hubFees });
    rows.push({ currency: c.currency, item: 'DFSP fee commission (total)', amount: c.dfspFees });
    rows.push({ currency: c.currency, item: 'Gross collected (G)', amount: c.gross });
  }
  for (const f of d.dfspFees) rows.push({ currency: f.currency, item: `DFSP fee commission: ${f.payerDfsp}`, amount: f.amount });
  res.type('text/csv').attachment('distribution-report.csv').send(toCsv(rows, [['currency', 'Currency'], ['item', 'Item'], ['amount', 'Amount']]));
}));
// RS-04: run a test set of payments through the split engine without moving money or storing anything.
// Each row gives an amount and either a service code (its rule in force is used) or the rule itself.
// Optional expected_* columns are compared line by line, so a judge's official test set shows match or mismatch.
const TEST_COLS = { id: ['id', 'test_id', 'case', 'no', 'row'], amount: ['amount', 'gross', 'g'], service: ['service', 'service_code'],
  at: ['agency_type', 'a_type'], av: ['agency_value', 'a_value', 'agency_share', 'a'], bt: ['partner_type', 'b_type'], bv: ['partner_value', 'b_value', 'partner_share', 'b'],
  ht: ['hub_type', 'hub_fee_type'], hv: ['hub_value', 'hub_fee_value', 'hub_fee'], dt: ['dfsp_type', 'dfsp_fee_type'], dv: ['dfsp_value', 'dfsp_fee_value', 'dfsp_fee'],
  ea: ['expected_a'], eb: ['expected_b'], ec: ['expected_c'], eh: ['expected_hub', 'expected_hub_fee'], ed: ['expected_dfsp', 'expected_dfsp_fee'], en: ['expected_n'] };
const normType = t => (/^(%|pct|percent|percentage)$/i.test(String(t || '').trim()) ? 'PERCENT' : /^(flat|fixed|amount)$/i.test(String(t || '').trim()) ? 'FLAT' : null);
r.post('/split-test', rev, wrap(async (req, res) => {
  const agencyId = agencyIdOf(req);
  let records;
  try { records = parse(String(req.body?.csv || ''), { columns: h => h.map(x => String(x).trim().toLowerCase().replace(/[\s-]+/g, '_')), skip_empty_lines: true, bom: true, trim: true }); }
  catch (e) { throw new HttpError(400, `The file could not be read as CSV: ${e.message}`); }
  if (!records.length) throw new HttpError(400, 'The file has no rows');
  const pick = (row, key) => { for (const k of TEST_COLS[key]) if (row[k] !== undefined && row[k] !== '') return row[k]; return undefined; };
  const { rows: services } = await db.query(
    `SELECT s.code, s.fee_mode, s.fixed_amount, (SELECT row_to_json(x) FROM (SELECT * FROM split_rule WHERE service_id=s.id AND effective_from <= now()
       ORDER BY effective_from DESC, version DESC LIMIT 1) x) AS rule FROM service s WHERE s.agency_id=$1`, [agencyId]);
  const byCode = Object.fromEntries(services.map(x => [x.code.toUpperCase(), x]));
  const out = records.map((row, i) => {
    const line = { id: pick(row, 'id') || String(i + 1), amount: pick(row, 'amount') };
    if (!isValidAmount(String(line.amount || ''))) return { ...line, error: 'Amount must be greater than zero with at most two decimals' };
    let rule;
    const code = pick(row, 'service');
    if (code) {
      const sv = byCode[String(code).toUpperCase()];
      if (!sv || !sv.rule) return { ...line, error: `No split rule for service ${code}` };
      rule = sv.rule; line.rule = `${sv.code} v${sv.rule.version}`;
    } else {
      const part = (party, tk, vk, priority) => ({ party, type: normType(pick(row, tk)), value: String(pick(row, vk) ?? ''), priority });
      rule = { parties: [part('AGENCY', 'at', 'av', 1), part('PARTNER', 'bt', 'bv', 2)],
        hub_fee: { type: normType(pick(row, 'ht')), value: String(pick(row, 'hv') ?? '') }, dfsp_fee: { type: normType(pick(row, 'dt')), value: String(pick(row, 'dv') ?? '') } };
      const bad = [...rule.parties, rule.hub_fee, rule.dfsp_fee].find(x => !x.type || !/^\d+(\.\d+)?$/.test(x.value));
      if (bad) return { ...line, error: 'Give a service code, or every share and fee as a type (percent or flat) and a value' };
      line.rule = 'inline';
    }
    const sp = computeSplit(line.amount, rule);
    const got = { a: sp.agencyShare, b: sp.partnerShare, c: sp.netGovernment, hub: sp.hubFee, dfsp: sp.dfspFee, n: sp.treasuryShare };
    const exp = { a: pick(row, 'ea'), b: pick(row, 'eb'), c: pick(row, 'ec'), hub: pick(row, 'eh'), dfsp: pick(row, 'ed'), n: pick(row, 'en') };
    const compared = Object.entries(exp).filter(([, v]) => v !== undefined);
    const mismatches = compared.filter(([k, v]) => !D(String(v).replace(/,/g, '')).eq(got[k])).map(([k]) => k.toUpperCase());
    return { ...line, g: sp.gross, ...got, check: fmt(D(got.a).plus(got.b).plus(got.hub).plus(got.dfsp).plus(got.n)),
      balanced: D(got.a).plus(got.b).plus(got.hub).plus(got.dfsp).plus(got.n).eq(sp.gross), reviewFlag: sp.reviewFlag,
      result: !compared.length ? 'Computed' : mismatches.length ? `Mismatch: ${mismatches.join(', ')}` : 'Match' };
  });
  const csv = toCsv(out, [['id', 'Test'], ['rule', 'Rule'], ['g', 'G'], ['a', 'A agency'], ['b', 'B partner'], ['c', 'C net to government'],
    ['hub', 'Hub fee'], ['dfsp', 'DFSP fee'], ['n', 'N treasury'], ['check', 'Check A+B+fees+N'], ['result', 'Result'], ['error', 'Error']]);
  await audit(req.user.username, 'SPLIT_TEST_SET_RUN', 'agency', agencyId, { rows: out.length });
  res.json({ rows: out, summary: { total: out.length, matched: out.filter(x => x.result === 'Match').length,
    mismatched: out.filter(x => String(x.result || '').startsWith('Mismatch')).length, errors: out.filter(x => x.error).length,
    unbalanced: out.filter(x => x.balanced === false).length }, csv });
}));

r.get('/dashboard', rev, wrap(async (req, res) => res.json(await rep.dashboard(agencyIdOf(req), req.query))));
r.get('/reconciliation', rev, wrap(async (req, res) => {
  const agency = await agencyOf(req);
  const out = await rep.reconcile(req.query, agency);
  await notify.flagMissingCredits(agency.id, out.differences).catch(e => console.error('notify', e.message));
  res.json(out);
}));

// RS-B1: pay each party's period total from the collection account through the switch.
r.post('/distribution/execute', rev, wrap(async (req, res) => {
  const agency = await agencyOf(req);
  const { from, to, currency } = req.body;
  if (!from || !to || !currency) throw new HttpError(400, 'Period (from, to) and currency are required');
  const overlap = await db.query(
    `SELECT 1 FROM distribution WHERE agency_id=$1 AND currency=$2 AND status IN ('COMPLETED','IN_PROGRESS') AND period_from < $4 AND period_to > $3`,
    [agency.id, currency, from, to]);
  if (overlap.rowCount) throw new HttpError(409, 'Part of this period has already been distributed');
  // Destination per party taken from the rule version used by each split.
  const { rows } = await db.query(
    `SELECT r.parties, r.treasury_account, r.treasury_dfsp, s.agency_share, s.partner_share, s.treasury_share
       FROM split_record s JOIN split_rule r ON r.id=s.rule_id
      WHERE s.agency_id=$1 AND s.currency=$2 AND s.committed_at >= $3 AND s.committed_at < $4 AND NOT s.review_flag`,
    [agency.id, currency, from, to]);
  const pay = {};
  const add = (party, account, dfsp, amt) => { const k = `${party}|${account}|${dfsp}`; pay[k] = D(pay[k] || 0).plus(amt); };
  for (const x of rows) {
    const a = x.parties.find(p => p.party === 'AGENCY'), b = x.parties.find(p => p.party === 'PARTNER');
    add('AGENCY', a.account, a.dfsp, x.agency_share); add('PARTNER', b.account, b.dfsp, x.partner_share);
    add('TREASURY', x.treasury_account, x.treasury_dfsp, x.treasury_share);
  }
  const results = [];
  for (const [k, amt] of Object.entries(pay)) {
    if (amt.lte(0)) continue;
    const [party, account, dfsp] = k.split('|');
    const t = await ml.transfer({ payerFsp: agency.collection_dfsp_id, payer: { idType: 'BUSINESS', idValue: agency.funding_account },
      payee: { idType: 'ACCOUNT_ID', idValue: account, fspId: dfsp }, amount: fmt(amt), currency,
      note: `P2G distribution ${from.slice(0, 10)} to ${to.slice(0, 10)}`, extensions: { distribution: 'true' } });
    const status = t.status === 'COMMITTED' ? 'COMPLETED' : 'FAILED';
    await db.query(
      `INSERT INTO distribution (agency_id, currency, period_from, period_to, party, account, dfsp_id, amount, status, transfer_id, error_code, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [agency.id, currency, from, to, party, account, dfsp, fmt(amt), status, t.transferId || null, t.errorCode || null, req.user.username]);
    results.push({ party, account, dfsp, amount: fmt(amt), status, transferId: t.transferId, errorCode: t.errorCode });
  }
  await audit(req.user.username, 'DISTRIBUTION_EXECUTED', 'agency', agency.id, { from, to, currency, results });
  res.json({ results });
}));
r.get('/distributions', rev, wrap(async (req, res) => {
  const { rows } = await db.query('SELECT * FROM distribution WHERE agency_id=$1 ORDER BY id DESC', [agencyIdOf(req)]);
  res.json(rows);
}));

// Mock only: seed a committed transfer the collection service never saw, to show RS-B3 flags it.
r.post('/mock/seed-mismatch', rev, wrap(async (req, res) => {
  if (ml.mode !== 'mock') throw new HttpError(404, 'Only available with the mock hub');
  const agency = await agencyOf(req);
  const out = await ml.seedMismatch({ payeeFsp: agency.collection_dfsp_id, currency: req.body.currency || 'USD',
    amount: fmt(req.body.amount || '12.34'), reference: `${agency.code}-SEEDED-${crypto.randomBytes(2).toString('hex').toUpperCase()}` });
  await audit(req.user.username, 'MOCK_MISMATCH_SEEDED', 'agency', agency.id, out);
  res.json(out);
}));

module.exports = r;
