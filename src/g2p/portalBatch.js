// Create a payment batch in the portal (MANUAL_BATCH_ENABLED, makers only).
// The maker types or pastes rows; drafts are kept here until submitted. On submit the rows become exactly the records a
// CSV upload produces (the template columns) and go through the SAME functions as an upload: createBatch, validateUploaded
// and submit. From there the batch is like any uploaded batch: ghost-worker check, checker approval, funds check,
// execution, notifications and audit log. Only the batch's source is marked "Portal".
const express = require('express');
const db = require('../db');
const svc = require('./service');
const fileio = require('./fileio');
const { validateBatch } = require('./validate');
const { requireRole } = require('../auth');
const { audit } = require('../audit');
const { HttpError } = require('../errors');
const { D, fmt, isValidAmount } = require('../money');

const enabled = () => String(process.env.MANUAL_BATCH_ENABLED ?? 'false').trim().toLowerCase() === 'true';
const MAX_ROWS = 2000;
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const clip = (v, n) => String(v ?? '').trim().slice(0, n);

async function dfspChoices(payer) {
  const list = (await svc.knownDfsps()) || [];
  const set = [...new Set(list.filter(Boolean))];
  return { list: set, default: set.includes('team5') ? 'team5' : set.find(d => d !== payer) || set[0] || 'team5' };
}

// The rows of the form, as the template records a CSV upload produces (row_no, beneficiary_name, beneficiary_id, id_type,
// id_value, payee_dfsp_id, amount, currency, description). The beneficiary ID defaults to the mobile number.
function toRecords(rows, currency, purpose) {
  return (rows || []).slice(0, MAX_ROWS).map((r, i) => {
    const msisdn = clip(r.msisdn, 20).replace(/[\s()-]/g, '');
    return {
      row_no: String(i + 1),
      beneficiary_name: clip(r.name, 120),
      beneficiary_id: clip(r.beneficiaryId, 40) || (msisdn ? `MSISDN-${msisdn.replace(/^\+/, '')}` : ''),
      id_type: 'MSISDN',
      id_value: msisdn,
      payee_dfsp_id: clip(r.dfsp, 40),
      amount: clip(r.amount, 20).replace(/,/g, ''),
      currency: clip(currency, 3).toUpperCase(),
      description: clip(r.note, 128) || clip(purpose, 128),
    };
  });
}
const totalsOf = recs => {
  const t = {};
  for (const r of recs) if (isValidAmount(r.amount)) t[r.currency] = D(t[r.currency] || 0).plus(r.amount);
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, fmt(v)]));
};

// The same checks as the CSV import (validateBatch), with the control count and totals taken from the rows themselves.
async function check(user, body) {
  const agency = await svc.getAgency(user.agencyId);
  const recs = toRecords(body.rows, body.currency, body.purpose);
  const errors = [];
  if (!clip(body.name, 120)) errors.push('Batch name is required');
  if (!/^(USD|LRD)$/.test(String(body.currency || '').toUpperCase())) errors.push('Choose the currency: LRD or USD');
  else if (!agency.currencies.includes(String(body.currency).toUpperCase())) errors.push(`${String(body.currency).toUpperCase()} is not a funding currency of this agency`);
  const totals = totalsOf(recs);
  const v = validateBatch(recs, { count: recs.length, totals }, agency, { knownDfsps: await svc.knownDfsps() });
  return {
    headerErrors: errors, fileErrors: v.fileErrors.filter(e => !/control/.test(e)),
    rows: v.rows.map(r => ({ row: Number(r.row_no), errors: r.errors })),
    count: recs.length, totals, errorCount: v.errorCount, validCount: v.validCount,
  };
}

async function ownDraft(user, id) {
  const { rows: [d] } = await db.query('SELECT * FROM batch_draft WHERE id=$1', [Number(id) || 0]);
  if (!d || d.agency_id !== Number(user.agencyId) || d.created_by !== user.username) throw new HttpError(404, 'Draft not found');
  return d;
}
const draftFields = b => [clip(b.name, 120), clip(b.period, 20) || null, clip(b.purpose, 128) || null, clip(b.currency, 3).toUpperCase() || 'USD',
  JSON.stringify((b.rows || []).slice(0, MAX_ROWS).map(r => ({ name: clip(r.name, 120), msisdn: clip(r.msisdn, 20), dfsp: clip(r.dfsp, 40),
    amount: clip(r.amount, 20), note: clip(r.note, 128), beneficiaryId: clip(r.beneficiaryId, 40) })))];

// Submit: the rows become a batch through the upload functions, then it is validated and, if clean, sent to the checker.
async function submitRows(user, b, draftId) {
  const chk = await check(user, b);
  if (chk.headerErrors.length) throw new HttpError(400, chk.headerErrors.join('. '));
  if (!chk.count) throw new HttpError(400, 'Add at least one row');
  const recs = toRecords(b.rows, b.currency, b.purpose);
  const parsed = { headers: fileio.KEYS, rows: recs.map(r => Object.fromEntries(fileio.KEYS.map(k => [k, r[k]]))) };
  const period = clip(b.period, 20) || new Date().toISOString().slice(0, 7);
  const batch = await svc.createBatch(user, { programme: clip(b.name, 120), period, controlCount: recs.length, controlTotals: totalsOf(recs),
    parsed, fileName: 'portal' });
  await db.query("UPDATE batch SET source='Portal' WHERE id=$1", [batch.id]);
  await audit(user.username, 'CREATED_IN_PORTAL', 'batch', batch.id, { rows: recs.length, draftId: draftId || null, purpose: clip(b.purpose, 128) || null });
  const status = await svc.validateUploaded(user, batch.id);
  if (status === 'VALIDATED') await svc.submit(user, batch.id);
  if (draftId) await db.query('DELETE FROM batch_draft WHERE id=$1', [draftId]);
  return svc.getBatch(batch.id);
}

const r = express.Router();
const maker = requireRole('MAKER');
r.use((req, _res, next) => next(enabled() ? undefined : new HttpError(404, 'Not found')));

r.get('/setup', maker, wrap(async (req, res) => {
  const agency = await svc.getAgency(req.user.agencyId);
  const d = await dfspChoices(agency.payer_dfsp_id);
  res.json({ dfsps: d.list, defaultDfsp: d.default, currencies: agency.currencies, fundingAccount: agency.payer_dfsp_id, agency: agency.name });
}));
r.post('/check', maker, wrap(async (req, res) => res.json(await check(req.user, req.body || {}))));

r.get('/drafts', maker, wrap(async (req, res) => {
  const { rows } = await db.query(
    `SELECT id, name, period, purpose, currency, jsonb_array_length(rows)::int AS row_count, rows, updated_at FROM batch_draft
      WHERE agency_id=$1 AND created_by=$2 ORDER BY updated_at DESC`, [req.user.agencyId, req.user.username]);
  res.json(rows.map(d => ({ ...d, total: totalsOf(toRecords(d.rows, d.currency))[d.currency] || '0.00', rows: undefined })));
}));
r.get('/drafts/:id', maker, wrap(async (req, res) => res.json(await ownDraft(req.user, req.params.id))));
r.post('/drafts', maker, wrap(async (req, res) => {
  const b = req.body || {};
  if (!clip(b.name, 120)) throw new HttpError(400, 'Batch name is required');
  const { rows: [d] } = await db.query(
    'INSERT INTO batch_draft (agency_id, created_by, name, period, purpose, currency, rows) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
    [req.user.agencyId, req.user.username, ...draftFields(b)]);
  await audit(req.user.username, 'DRAFT_SAVED', 'batch_draft', d.id, { rows: (b.rows || []).length });
  res.status(201).json(await ownDraft(req.user, d.id));
}));
r.put('/drafts/:id', maker, wrap(async (req, res) => {
  const d = await ownDraft(req.user, req.params.id);
  const b = req.body || {};
  if (!clip(b.name, 120)) throw new HttpError(400, 'Batch name is required');
  await db.query('UPDATE batch_draft SET name=$1, period=$2, purpose=$3, currency=$4, rows=$5, updated_at=now() WHERE id=$6', [...draftFields(b), d.id]);
  await audit(req.user.username, 'DRAFT_SAVED', 'batch_draft', d.id, { rows: (b.rows || []).length });
  res.json(await ownDraft(req.user, d.id));
}));
r.delete('/drafts/:id', maker, wrap(async (req, res) => {
  const d = await ownDraft(req.user, req.params.id);
  await db.query('DELETE FROM batch_draft WHERE id=$1', [d.id]);
  await audit(req.user.username, 'DRAFT_DELETED', 'batch_draft', d.id, { name: d.name });
  res.json({ ok: true });
}));
r.post('/drafts/:id/submit', maker, wrap(async (req, res) => {
  const d = await ownDraft(req.user, req.params.id);
  res.status(201).json(await submitRows(req.user, { name: d.name, period: d.period, purpose: d.purpose, currency: d.currency, rows: d.rows }, d.id));
}));
// Submit straight from the form (no draft kept).
r.post('/submit', maker, wrap(async (req, res) => res.status(201).json(await submitRows(req.user, req.body || {}))));
// "Copy a previous batch": the rows of one of the agency's batches, as form rows.
r.get('/copy/:batchId', maker, wrap(async (req, res) => {
  const b = await svc.getBatch(req.params.batchId, req.user);
  const { rows } = await db.query(
    `SELECT beneficiary_name, beneficiary_id, id_value, payee_dfsp_id, amount, currency, description FROM batch_record
      WHERE batch_id=$1 AND id_type='MSISDN' ORDER BY row_no`, [b.id]);
  const src = rows.length ? rows : (b.validation_summary?.upload?.rows || []).filter(x => String(x.id_type || '').toUpperCase() === 'MSISDN');
  res.json({ name: `${b.programme} (copy)`, purpose: src[0]?.description || '', currency: (src[0]?.currency || 'USD').toUpperCase(),
    rows: src.map(x => ({ name: x.beneficiary_name, msisdn: x.id_value, dfsp: x.payee_dfsp_id, amount: x.amount == null ? '' : String(x.amount),
      note: x.description || '', beneficiaryId: x.beneficiary_id })) });
}));

module.exports = { router: r, enabled, toRecords, check, submitRows };
