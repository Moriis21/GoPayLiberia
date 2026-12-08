// Role dashboards (DASHBOARDS_ENABLED) and downloadable reports (REPORTS_ENABLED). Each is off unless set to true.
const express = require('express');
const { requireRole } = require('../auth');
const { audit } = require('../audit');
const { HttpError } = require('../errors');
const svc = require('./service');
const rep = require('./reports');

const flag = k => String(process.env[k] ?? 'false').trim().toLowerCase() === 'true';
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const gate = k => (_req, _res, next) => next(flag(k) ? undefined : new HttpError(404, 'Not found'));
const signedIn = requireRole();

const dashboards = express.Router();
dashboards.get('/', gate('DASHBOARDS_ENABLED'), signedIn, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await svc.forUser(req.user, req.query));
}));

const reports = express.Router();
reports.use(gate('REPORTS_ENABLED'), signedIn);
reports.get('/', (req, res) => res.json(rep.reportsFor(req.user.role)));
const TYPES = { csv: 'text/csv', pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
reports.get('/:key.:format', wrap(async (req, res) => {
  const { key, format } = req.params;
  if (!TYPES[format]) throw new HttpError(404, 'Unknown format');
  const r = await rep.build(key, req.user, req.query);
  const body = format === 'csv' ? rep.csv(r) : format === 'xlsx' ? Buffer.from(await rep.xlsx(r)) : await rep.pdf(r);
  const filters = Object.fromEntries(Object.entries(req.query).filter(([k]) => ['period', 'from', 'to', 'currency', 'status', 'serviceId', 'batchId', 'agencyId'].includes(k))
    .map(([k, v]) => [k, String(v).slice(0, 40)]));
  await audit(req.user.username, 'REPORT_DOWNLOADED', 'report', key, { format, filters, rows: r.rows.length });
  const day = new Date().toISOString().slice(0, 10);
  res.set('Cache-Control', 'no-store').type(TYPES[format]).attachment(`GoPay ${r.title} ${day}.${format}`).send(body);
}));

module.exports = { dashboards, reports };
