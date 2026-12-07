// Portal administration (G2P-01, G2P-02) and hub views.
const express = require('express');
const db = require('../db');
const ml = require('../mojaloop');
const { requireRole, hashPassword } = require('../auth');
const { audit } = require('../audit');
const { HttpError } = require('../errors');
const { fmt } = require('../money');
const { validEmail } = require('../notify/service');

const r = express.Router();
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const admin = requireRole('ADMIN');

r.get('/agencies', requireRole(), wrap(async (req, res) => {
  const p = []; let cond = '';
  if (req.user.role !== 'ADMIN') { p.push(req.user.agencyId); cond = 'WHERE id=$1'; }
  const { rows } = await db.query(`SELECT * FROM agency ${cond} ORDER BY id`, p);
  res.json(rows);
}));

r.post('/agencies', admin, wrap(async (req, res) => {
  const b = req.body;
  const currencies = (Array.isArray(b.currencies) ? b.currencies : String(b.currencies || '').split(','))
    .map(c => c.trim().toUpperCase()).filter(Boolean);
  const missing = ['name', 'code', 'contactPerson', 'payerDfspId', 'fundingAccount'].filter(k => !b[k]);
  if (missing.length) throw new HttpError(400, `Missing: ${missing.join(', ')}`);
  if (!currencies.length || currencies.some(c => !['USD', 'LRD'].includes(c))) throw new HttpError(400, 'Funding currency must be USD and/or LRD');
  try {
    const { rows: [a] } = await db.query(
      `INSERT INTO agency (name, code, contact_person, contact_email, currencies, payer_dfsp_id, funding_account, collection_dfsp_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [b.name, b.code.toUpperCase(), b.contactPerson, b.contactEmail || null, currencies, b.payerDfspId, b.fundingAccount,
        b.collectionDfspId || null, req.user.username]);
    await audit(req.user.username, 'AGENCY_REGISTERED', 'agency', a.id, { code: a.code });
    res.status(201).json(a);
  } catch (e) {
    if (e.code === '23505') throw new HttpError(409, 'An agency with this code already exists');
    throw e;
  }
}));

r.get('/users', admin, wrap(async (_req, res) => {
  const { rows } = await db.query(
    `SELECT u.id, u.username, u.full_name, u.email, u.role, u.agency_id, a.code AS agency_code, u.active, u.created_at
       FROM app_user u LEFT JOIN agency a ON a.id=u.agency_id ORDER BY u.id`);
  res.json(rows);
}));

r.post('/users', admin, wrap(async (req, res) => {
  const { username, fullName, password, role, agencyId } = req.body;
  const email = req.body.email ? String(req.body.email).trim() : null;
  if (email && !validEmail(email)) throw new HttpError(400, 'Email is not valid');
  if (!username || !fullName || !password || !role) throw new HttpError(400, 'Username, full name, password and role are required');
  if (password.length < 10) throw new HttpError(400, 'Password must be at least 10 characters');
  if (!['ADMIN', 'MAKER', 'CHECKER', 'REVENUE_ADMIN'].includes(role)) throw new HttpError(400, 'Unknown role');
  if (role !== 'ADMIN' && !agencyId) throw new HttpError(400, 'Agency users need an agency');
  try {
    const { rows: [u] } = await db.query(
      `INSERT INTO app_user (agency_id, username, full_name, password_hash, role, created_by, email) VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING id, username, full_name, role, agency_id, email`,
      [role === 'ADMIN' ? null : agencyId, username, fullName, await hashPassword(password), role, req.user.username, email]);
    await audit(req.user.username, 'USER_CREATED', 'user', u.id, { username, role, agencyId });
    res.status(201).json(u);
  } catch (e) {
    if (e.code === '23505') throw new HttpError(409, 'Username already taken');
    throw e;
  }
}));

// Admin sets or clears a user's email, so staff also get email copies of their in-app tasks.
r.put('/users/:id/email', admin, wrap(async (req, res) => {
  const email = req.body?.email ? String(req.body.email).trim() : null;
  if (email && !validEmail(email)) throw new HttpError(400, 'Email is not valid');
  const { rows: [u] } = await db.query('UPDATE app_user SET email=$2 WHERE id=$1 RETURNING id, username, email', [Number(req.params.id) || 0, email]);
  if (!u) throw new HttpError(404, 'User not found');
  await audit(req.user.username, 'USER_EMAIL_SET', 'user', u.id, { email: email ? 'set' : 'cleared' });
  res.json(u);
}));

// ---------- Hub views ----------
r.get('/hub/info', requireRole(), (_req, res) => res.json({ mode: ml.mode }));
r.get('/hub/windows', requireRole(), wrap(async (_req, res) => res.json(await ml.settlementWindows())));
r.get('/hub/windows/:id/report', requireRole('ADMIN'), wrap(async (req, res) => res.json(await ml.settlementReport(req.params.id))));
r.get('/hub/liquidity', requireRole(), wrap(async (req, res) => {
  let fsps = req.query.fsp ? [req.query.fsp] : [];
  if (req.user.role !== 'ADMIN') {
    const { rows } = await db.query('SELECT payer_dfsp_id FROM agency WHERE id=$1', [req.user.agencyId]);
    fsps = [rows[0].payer_dfsp_id];
  } else if (!fsps.length) {
    const { rows } = await db.query('SELECT DISTINCT payer_dfsp_id AS f FROM agency');
    fsps = rows.map(x => x.f);
  }
  const out = [];
  for (const f of fsps) for (const c of ['USD', 'LRD']) out.push({ fspId: f, currency: c, ...(await ml.getLiquidity(f, c)) });
  res.json(out);
}));

// Mock-only controls for the demo environment.
const mockOnly = (req, _res, next) => (ml.mode === 'mock' ? next() : next(new HttpError(404, 'Only available with the mock hub')));
r.post('/hub/windows/close', admin, mockOnly, wrap(async (req, res) => {
  const w = await ml.closeWindow(); await audit(req.user.username, 'WINDOW_CLOSED', 'settlement_window', w.id); res.json(w);
}));
r.post('/hub/windows/:id/settle', admin, mockOnly, wrap(async (req, res) => {
  const w = await ml.settleWindow(req.params.id); await audit(req.user.username, 'WINDOW_SETTLED', 'settlement_window', w.id); res.json(w);
}));
r.post('/hub/ndc', admin, mockOnly, wrap(async (req, res) => {
  const { fspId, currency, ndc } = req.body;
  await db.query(`INSERT INTO mock_position (fsp_id,currency,ndc) VALUES ($1,$2,$3)
                  ON CONFLICT (fsp_id,currency) DO UPDATE SET ndc=EXCLUDED.ndc`, [fspId, currency, fmt(ndc)]);
  await audit(req.user.username, 'NDC_SET', 'participant', fspId, { currency, ndc });
  res.json(await ml.getLiquidity(fspId, currency));
}));
r.get('/hub/parties', requireRole(), mockOnly, wrap(async (_req, res) => {
  const { rows } = await db.query('SELECT id_type, id_value, fsp_id, name, balance, behaviour FROM mock_party ORDER BY fsp_id, id_value');
  res.json(rows);
}));
r.get('/hub/notifications', admin, wrap(async (req, res) => {
  const { rows } = await db.query('SELECT * FROM notification ORDER BY id DESC LIMIT 200');
  res.json(rows);
}));

module.exports = r;
