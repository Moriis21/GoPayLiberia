const express = require('express');
const multer = require('multer');
const db = require('../db');
const svc = require('./service');
const rep = require('./reports');
const fileio = require('./fileio');
const { requireRole } = require('../auth');
const { HttpError } = require('../errors');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
const r = express.Router();
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const agencyUser = requireRole('MAKER', 'CHECKER', 'ADMIN');

r.get('/template.csv', agencyUser, (_req, res) => {
  res.type('text/csv').attachment('payment-template.csv').send(fileio.templateCsv());
});
r.get('/template.xlsx', agencyUser, wrap(async (_req, res) => {
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').attachment('payment-template.xlsx')
    .send(Buffer.from(await fileio.templateXlsx()));
}));

// G2P-B1: preview headers of a non-template file so the maker can map columns.
r.post('/batches/preview', requireRole('MAKER'), upload.single('file'), wrap(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'Choose a file');
  const parsed = await fileio.parseUpload(req.file.buffer, req.file.originalname);
  const m = fileio.applyMapping(parsed);
  res.json({ headers: parsed.headers, sample: parsed.rows.slice(0, 3), suggested: m.mapping, missing: m.missing, fields: fileio.COLUMNS });
}));

const totalsFrom = body => ({ USD: body.controlTotalUSD, LRD: body.controlTotalLRD, ...(body.controlTotals || {}) });

r.post('/batches', requireRole('MAKER'), upload.single('file'), wrap(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'Choose a file');
  const parsed = await fileio.parseUpload(req.file.buffer, req.file.originalname);
  const b = await svc.createBatch(req.user, {
    programme: req.body.programme, period: req.body.period, controlCount: req.body.controlCount,
    controlTotals: totalsFrom(req.body), parsed, fileName: req.file.originalname,
    mapping: req.body.mapping ? JSON.parse(req.body.mapping) : undefined,
    parentBatchId: req.body.parentBatchId || undefined, scheduledAt: req.body.scheduledAt || undefined,
  });
  res.status(201).json(await svc.getBatch(b.id));
}));

// G2P-B4: same flow for API-capable agencies. Body: { programme, period, controlCount, controlTotals, records: [...] }
r.post('/api/batches', requireRole('MAKER'), wrap(async (req, res) => {
  const recs = req.body.records || [];
  const headers = fileio.KEYS;
  const parsed = { headers, rows: recs.map(x => Object.fromEntries(headers.map(h => [h, String(x[h] ?? '').trim()]))) };
  // Same two steps as the portal (Uploaded, then validated), run one after the other for API clients.
  const b = await svc.createBatch(req.user, { ...req.body, controlTotals: req.body.controlTotals, parsed, fileName: 'api' });
  await svc.validateUploaded(req.user, b.id);
  res.status(201).json(await svc.getBatch(b.id));
}));

r.get('/batches', agencyUser, wrap(async (req, res) => {
  const p = []; let cond = '';
  if (req.user.role !== 'ADMIN') { p.push(req.user.agencyId); cond = 'WHERE b.agency_id=$1'; }
  const { rows } = await db.query(
    `SELECT b.id, b.agency_id, a.code AS agency_code, b.parent_batch_id, b.programme, b.period, b.status, b.status_message,
            b.control_count, b.control_totals, b.created_by, b.created_at, b.submitted_by, b.decided_by, b.scheduled_at, b.source,
            (SELECT COUNT(*)::int FROM batch_record r WHERE r.batch_id=b.id AND r.status='COMPLETED') AS completed,
            (SELECT COUNT(*)::int FROM batch_record r WHERE r.batch_id=b.id AND r.status='FAILED') AS failed
       FROM batch b JOIN agency a ON a.id=b.agency_id ${cond} ORDER BY b.id DESC LIMIT 200`, p);
  res.json(rows);
}));

r.get('/batches/:id', agencyUser, wrap(async (req, res) => {
  const b = await svc.getBatch(req.params.id, req.user);
  res.json({ ...b, dashboard: await rep.dashboard(b.id) });
}));
r.get('/batches/:id/records', agencyUser, wrap(async (req, res) => {
  await svc.getBatch(req.params.id, req.user);
  res.json(await rep.records(req.params.id));
}));
// G2P-05: validate an uploaded batch (moves it to Validated, or Validation errors with each row's reason).
r.post('/batches/:id/validate', requireRole('MAKER'), wrap(async (req, res) => {
  await svc.validateUploaded(req.user, req.params.id); res.json(await svc.getBatch(req.params.id));
}));
r.post('/batches/:id/exclude-invalid', requireRole('MAKER'), wrap(async (req, res) => {
  await svc.excludeInvalid(req.user, req.params.id); res.json(await svc.getBatch(req.params.id));
}));
r.post('/batches/:id/submit', requireRole('MAKER'), wrap(async (req, res) => {
  await svc.submit(req.user, req.params.id); res.json(await svc.getBatch(req.params.id));
}));
r.post('/batches/:id/approve', requireRole('CHECKER'), wrap(async (req, res) => {
  const out = await svc.decide(req.user, req.params.id, true); res.json({ ...(await svc.getBatch(req.params.id)), result: out });
}));
r.post('/batches/:id/reject', requireRole('CHECKER'), wrap(async (req, res) => {
  await svc.decide(req.user, req.params.id, false, req.body.reason); res.json(await svc.getBatch(req.params.id));
}));
r.post('/batches/:id/retry-funds', requireRole('MAKER', 'CHECKER'), wrap(async (req, res) => {
  const out = await svc.retryHeld(req.user, req.params.id); res.json({ ...(await svc.getBatch(req.params.id)), result: out });
}));
r.get('/batches/:id/funds', agencyUser, wrap(async (req, res) => {
  await svc.getBatch(req.params.id, req.user); res.json(await svc.fundsCheck(req.params.id));
}));

r.get('/batches/:id/report.csv', agencyUser, wrap(async (req, res) => {
  const b = await svc.getBatch(req.params.id, req.user);
  res.type('text/csv').attachment(`disbursement-batch-${b.id}.csv`).send(await rep.disbursementCsv(b.id));
}));
r.get('/batches/:id/report.pdf', agencyUser, wrap(async (req, res) => {
  const b = await svc.getBatch(req.params.id, req.user);
  res.type('application/pdf').attachment(`disbursement-batch-${b.id}.pdf`);
  await rep.disbursementPdf(b, res);
}));
r.get('/batches/:id/failed.csv', agencyUser, wrap(async (req, res) => {
  const b = await svc.getBatch(req.params.id, req.user);
  res.type('text/csv').attachment(`failed-records-batch-${b.id}.csv`).send(await rep.failedCsv(b.id));
}));
r.get('/batches/:id/reconciliation', agencyUser, wrap(async (req, res) => {
  await svc.getBatch(req.params.id, req.user); res.json(await rep.reconcile(req.params.id));
}));
r.get('/batches/:id/audit', agencyUser, wrap(async (req, res) => {
  await svc.getBatch(req.params.id, req.user); res.json(await rep.auditTrail('batch', req.params.id));
}));
r.get('/batches/:id/notifications', agencyUser, wrap(async (req, res) => {
  await svc.getBatch(req.params.id, req.user); res.json(await rep.notifications(req.params.id));
}));

r.get('/settlement-summary', agencyUser, wrap(async (req, res) => {
  let payerFsp = req.query.payerFsp;
  let agencyId;
  if (req.user.role !== 'ADMIN') {
    const { rows } = await db.query('SELECT payer_dfsp_id FROM agency WHERE id=$1', [req.user.agencyId]);
    payerFsp = rows[0].payer_dfsp_id; agencyId = req.user.agencyId;
  }
  if (!req.query.windowId || !payerFsp) throw new HttpError(400, 'windowId and payerFsp are required');
  res.json(await rep.settlementSummary({ windowId: req.query.windowId, payerFsp, agencyId }));
}));

module.exports = r;
