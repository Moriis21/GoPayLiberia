// Payroll integrity check (ghost workers): flags for the checker, before approval. See integrity.js.
const express = require('express');
const ig = require('./integrity');
const { requireRole } = require('../auth');

const r = express.Router();
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

r.get('/integrity/pending', requireRole('CHECKER', 'ADMIN'), wrap(async (req, res) => res.json(await ig.pending(req.user))));
r.get('/batches/:id/integrity', requireRole('MAKER', 'CHECKER', 'ADMIN'), wrap(async (req, res) => res.json(await ig.report(req.params.id, req.user))));
r.post('/batches/:id/integrity/verify-names', requireRole('CHECKER'), wrap(async (req, res) =>
  res.json(await ig.verifyNames(req.params.id, req.user, { confirm: req.body?.confirm === true }))));
r.post('/batches/:id/integrity/send-back', requireRole('CHECKER'), wrap(async (req, res) =>
  res.json(await ig.sendBack(req.params.id, req.user, { recordIds: req.body?.recordIds, note: req.body?.note }))));

module.exports = r;
