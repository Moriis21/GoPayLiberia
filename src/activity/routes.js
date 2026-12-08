// "Audit log" page API (AUDIT_LOG_UI_ENABLED). Read-only: the existing audit_log (older events included) and the new
// activity_log, side by side. An administrator sees everything; every other user sees only their own agency.
const express = require('express');
const db = require('../db');
const { requireRole } = require('../auth');
const { audit } = require('../audit');
const { HttpError } = require('../errors');
const { period } = require('../dashboards/service');
const { dayLabel } = require('../util/time');
const log = require('./log');

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const gate = (_req, _res, next) => next(log.enabled() ? undefined : new HttpError(404, 'Not found'));

// Plain words for each action (anything else is shown from its code).
const LABELS = {
  LOGIN_SUCCESS: 'Signed in', LOGIN_FAILED: 'Sign-in failed', LOGOUT: 'Signed out', SESSION_EXPIRED: 'Session expired', PASSWORD_CHANGED: 'Password changed',
  PASSWORD_CHANGE_FAILED: 'Password change failed', USER_CREATED: 'User created', USER_EDITED: 'User edited', USER_EMAIL_SET: 'User email set',
  AGENCY_REGISTERED: 'Agency registered', NOTIFICATION_SETTINGS_CHANGED: 'Notification settings changed', SPLIT_RULE_VERSION_CREATED: 'Split rule changed (new version)',
  SERVICE_CREATED: 'Service created', ALIAS_REGISTERED: 'Collection alias registered', UPLOADED: 'Batch records imported', CREATED_IN_PORTAL: 'Batch created in the portal',
  DRAFT_SAVED: 'Draft saved', DRAFT_DELETED: 'Draft deleted', VALIDATED: 'Batch validated', SUBMITTED: 'Submitted for approval', APPROVED: 'Approved', REJECTED: 'Rejected',
  EXCLUDED_INVALID_ROWS: 'Invalid rows excluded', FUNDS_RECHECK_REQUESTED: 'Funds re-check requested', HELD_INSUFFICIENT_FUNDS: 'Held: not enough funds',
  EXECUTION_STARTED: 'Payments started', EXECUTION_FINISHED: 'Payments finished', EXECUTION_ERROR: 'Payment run error',
  INTEGRITY_NAMES_VERIFIED: 'Ghost-worker check: names verified', INTEGRITY_EXCLUDE_REQUESTED: 'Ghost-worker flag: rows excluded',
  OBLIGATION_CREATED: 'Bill issued', OBLIGATION_CANCELLED: 'Bill cancelled', REMINDER_SENT: 'Reminder sent', RECEIPT_VIEWED: 'Receipt opened',
  REPORT_DOWNLOADED: 'Report downloaded', REPORT_DOWNLOAD_REFUSED: 'Report download refused', ACTION_REFUSED: 'Action refused',
  BILL_LOOKUP: 'Find my bill (lookup)', AMOUNT_CHECKED: 'Amount checked', CITIZEN_CONFIRMED: 'Citizen confirms', TRANSFER_STARTED: 'Transfer started',
  QUOTE_RESERVED: 'Agreement: quote accepted for the bill', PAYMENT_COMMITTED: 'Payment COMMITTED', PAYMENT_FAILED: 'Payment failed',
  CITIZEN_PAYMENT_FAILED: 'Payment failed (switch answer)', PAID_AND_SPLIT: 'Bill credited and split recorded', SPLIT_SKIPPED_NO_RULE: 'Split skipped: no rule',
  CREDIT_UNMATCHED: 'Credit with no matching bill', CREDIT_ALREADY_PAID_REFUND_NEEDED: 'Credit for a bill already paid', CREDIT_AMOUNT_MISMATCH: 'Credit amount differs',
  TICKET_OPENED: 'Issue opened', TICKET_REPLY: 'Issue reply', TICKET_STATUS: 'Issue status changed', TEST_EMAIL_SENT: 'Test email sent',
  WINDOW_CLOSED: 'Settlement window closed', WINDOW_SETTLED: 'Settlement window settled', NDC_SET: 'Net debit cap set', DISTRIBUTION_EXECUTED: 'Distribution executed',
  SPLIT_TEST_SET_RUN: 'Split test set run', MOCK_MISMATCH_SEEDED: 'Practice mismatch seeded',
};
const label = a => LABELS[a] || String(a).replace(/_/g, ' ').toLowerCase().replace(/^./, c => c.toUpperCase());
const CATEGORIES = { login: 'Sign-in', admin: 'Admin and settings', batch: 'Batches', bill: 'Bills and receipts', payment: 'Payment steps', report: 'Reports', support: 'Support', other: 'Other' };

const FAILED_RE = '(FAILED|ERROR|MISMATCH|UNMATCHED|REFUND_NEEDED|SKIPPED|^HELD_)';
// Both logs as one list; who and which agency are filled in from the user, batch or bill when the older entries lack them.
const UNIFIED = `
  WITH u AS (
    SELECT 'A' || a.id AS uid, a.id AS n, a.at, a.actor, NULL::text AS role0, NULL::int AS agency0, a.action,
           CASE WHEN a.action = 'PASSWORD_CHANGED' THEN 'login' WHEN a.entity IN ('batch', 'batch_draft') THEN 'batch'
                WHEN a.action = 'REPORT_DOWNLOADED' THEN 'report' WHEN a.action IN ('OBLIGATION_CREATED', 'OBLIGATION_CANCELLED', 'REMINDER_SENT') THEN 'bill'
                WHEN a.entity = 'payment' THEN 'payment' WHEN a.entity = 'ticket' THEN 'support' ELSE 'admin' END AS category,
           a.entity, a.entity_id, CASE WHEN a.action ~ '${FAILED_RE}' THEN 'failed' ELSE 'success' END AS result,
           NULL::text AS reason, NULL::text AS channel, NULL::text AS ip, a.details, 'audit' AS src
      FROM audit_log a WHERE a.at >= $1 AND a.at < $2
    UNION ALL
    SELECT 'L' || l.id, l.id, l.at, l.actor, l.role, l.agency_id, l.action, l.category, l.entity, l.entity_id, l.result, l.reason, l.channel, l.ip, l.details, 'log'
      FROM activity_log l WHERE l.at >= $1 AND l.at < $2)
  SELECT u.uid, u.n, u.at, u.actor, u.action, u.category, u.entity, u.entity_id, u.result, u.reason, u.channel, u.ip, u.details, u.src,
         COALESCE(u.role0, us.role, CASE WHEN u.actor IN ('citizen', 'system') THEN upper(u.actor) END) AS role,
         COALESCE(u.agency0, us.agency_id,
           CASE WHEN u.entity = 'batch' THEN (SELECT agency_id FROM batch WHERE id::text = u.entity_id)
                WHEN u.entity = 'batch_draft' THEN (SELECT agency_id FROM batch_draft WHERE id::text = u.entity_id)
                WHEN u.entity = 'payment' THEN (SELECT agency_id FROM payment_obligation WHERE reference = u.entity_id)
                WHEN u.entity = 'service' THEN (SELECT agency_id FROM service WHERE id::text = u.entity_id)
                WHEN u.entity = 'ticket' THEN (SELECT agency_id FROM ticket WHERE id::text = u.entity_id)
                WHEN u.entity = 'agency' AND u.entity_id ~ '^[0-9]+$' THEN u.entity_id::int END) AS agency_id
    FROM u LEFT JOIN app_user us ON us.username = u.actor`;

const scopeOf = user => (user.role === 'ADMIN' ? null : Number(user.agencyId));
async function search(user, q, { limit = 200, offset = 0 } = {}) {
  const P = await period(q.period ? q : { ...q, period: 'month' });
  const p = [P.from, P.to];
  const w = [];
  const add = (sql, v) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
  const ag = scopeOf(user);
  if (ag != null) add('x.agency_id = ?', ag);
  else if (q.agencyId) add('x.agency_id = ?', Number(q.agencyId));
  if (q.user) add('x.actor ILIKE ?', `%${String(q.user).slice(0, 60)}%`);
  if (q.role) add('x.role = ?', String(q.role).toUpperCase());
  if (q.category && CATEGORIES[q.category]) add('x.category = ?', q.category);
  if (q.action) add('x.action = ?', String(q.action).toUpperCase());
  if (q.result === 'success' || q.result === 'failed') add('x.result = ?', q.result);
  if (q.ref) add('x.entity_id = ?', String(q.ref).trim().toUpperCase().replace(/^#/, ''));
  if (q.q) add('(x.actor || \' \' || x.action || \' \' || COALESCE(x.entity_id, \'\') || \' \' || COALESCE(x.reason, \'\') || \' \' || COALESCE(x.details::text, \'\')) ILIKE ?', `%${String(q.q).slice(0, 80)}%`);
  const { rows } = await db.query(`SELECT * FROM (${UNIFIED}) x WHERE ${w.join(' AND ') || 'TRUE'} ORDER BY x.at DESC, x.src DESC, x.n DESC LIMIT ${Number(limit)} OFFSET ${Number(offset)}`, p);
  const { rows: [c] } = await db.query(`SELECT COUNT(*)::int AS n FROM (${UNIFIED}) x WHERE ${w.join(' AND ') || 'TRUE'}`, p);
  return { P, total: c.n, rows: rows.map(view) };
}
// What the page shows: masked, with plain words.
function view(r) {
  return { id: r.uid, at: r.at, actor: r.actor === 'citizen' ? 'citizen' : r.actor, role: r.role, agencyId: r.agency_id, action: r.action, label: label(r.action),
    category: r.category, categoryLabel: CATEGORIES[r.category] || 'Other', entity: r.entity, entityId: log.maskText(r.entity_id || '', 'id'), result: r.result,
    reason: r.reason, channel: r.channel, ip: r.ip, details: log.clean(r.details || null), source: r.src === 'audit' ? 'Audit trail' : 'Activity log' };
}

const api = express.Router();
api.use(gate, requireRole());
api.get('/meta', (req, res) => res.json({ categories: CATEGORIES, actions: Object.entries(LABELS).map(([k, v]) => ({ key: k, label: v })),
  roles: ['ADMIN', 'MAKER', 'CHECKER', 'REVENUE_ADMIN', 'CITIZEN', 'SYSTEM'], scope: req.user.role === 'ADMIN' ? 'all' : 'agency' }));
api.get('/', wrap(async (req, res) => {
  const page = Math.max(0, Number(req.query.page) || 0);
  const r = await search(req.user, req.query, { limit: 100, offset: page * 100 });
  res.set('Cache-Control', 'no-store').json({ total: r.total, page, pageSize: 100, rows: r.rows,
    period: { label: r.P.label, from: r.P.from, to: r.P.to, tz: r.P.tz } });
}));

// One entry in full.
api.get('/entry/:id', wrap(async (req, res) => {
  const m = /^([AL])(\d+)$/.exec(req.params.id);
  if (!m) throw new HttpError(404, 'Not found');
  const { rows: [r] } = await db.query(`SELECT * FROM (${UNIFIED}) x WHERE x.src = $3 AND x.n = $4`,
    ['1970-01-01', '9999-01-01', m[1] === 'A' ? 'audit' : 'log', Number(m[2])]);
  if (!r) throw new HttpError(404, 'Not found');
  if (scopeOf(req.user) != null && Number(r.agency_id) !== scopeOf(req.user)) throw new HttpError(404, 'Not found');
  res.json(view(r));
}));

// The whole story of one bill or batch, from the first action to the payment result, in the order it happened.
async function timeline(user, kind, id) {
  const ag = scopeOf(user);
  const items = [];
  const push = (at, title, detail, result = 'success', source = 'Record', extra = {}) => items.push({ at, title, detail, result, source, ...extra });
  if (kind === 'bill') {
    const ref = String(id).trim().toUpperCase();
    const { rows: [o] } = await db.query(`SELECT o.*, s.code AS service_code, a.code AS agency_code FROM payment_obligation o JOIN service s ON s.id = o.service_id
      JOIN agency a ON a.id = o.agency_id WHERE o.reference = $1`, [ref]);
    if (!o || (ag != null && o.agency_id !== ag)) throw new HttpError(404, 'No bill with this reference');
    const { rows } = await db.query(`SELECT * FROM (${UNIFIED}) x WHERE x.entity = 'payment' AND x.entity_id = $3`, ['1970-01-01', '9999-01-01', ref]);
    rows.forEach(r => push(r.at, label(r.action), summary(r), r.result, r.src === 'audit' ? 'Audit trail' : 'Activity log', { id: r.uid, actor: r.actor, channel: r.channel }));
    const { rows: tr } = await db.query(`SELECT transfer_id, state, amount, currency, payer_fsp, payee_fsp, created_at, confirmed_at FROM pivotal_transfer WHERE reference = $1`, [ref]);
    tr.forEach(t => { if (t.confirmed_at) push(t.confirmed_at, `Hub: ${t.state}`, `Transfer ${t.transfer_id}, ${t.amount} ${t.currency}, ${t.payer_fsp} to ${t.payee_fsp}`, /COMMITTED|COMPLETED/.test(t.state) ? 'success' : 'failed', 'Switch record'); });
    const { rows: rc } = await db.query('SELECT receipt_no, party, issued_at FROM receipt WHERE reference = $1', [ref]);
    rc.forEach(r => push(r.issued_at, 'Receipt issued', `${r.receipt_no} (${r.party === 'CITIZEN' ? 'citizen' : 'agency'} copy)`, 'success', 'Receipt record'));
    const { rows: ms } = await db.query(`SELECT channel, type, status, recipient, created_at FROM message WHERE item_id::text = $1 OR body LIKE '%' || $1 || '%' ORDER BY id LIMIT 40`, [ref]);
    ms.forEach(x => push(x.created_at, `${x.channel === 'IN_APP' ? 'Portal notice' : x.channel} ${String(x.type || '').toLowerCase().replace(/_/g, ' ')}`.trim(),
      `${x.status}${x.recipient ? `, to ${log.maskText(x.recipient)}` : ''}`, /FAIL/i.test(x.status) ? 'failed' : 'success', 'Message record'));
    return { kind, id: ref, title: `Bill ${ref}`, subtitle: `${o.agency_code} ${o.service_code}, ${o.amount_due} ${o.currency}, ${o.status}`, items: order(items) };
  }
  const bid = Number(id);
  const { rows: [b] } = await db.query('SELECT b.*, a.code AS agency_code FROM batch b JOIN agency a ON a.id = b.agency_id WHERE b.id = $1', [bid]);
  if (!b || (ag != null && b.agency_id !== ag)) throw new HttpError(404, 'No batch with this number');
  const { rows } = await db.query(`SELECT * FROM (${UNIFIED}) x WHERE x.entity = 'batch' AND x.entity_id = $3`, ['1970-01-01', '9999-01-01', String(bid)]);
  rows.forEach(r => push(r.at, label(r.action), summary(r), r.result, r.src === 'audit' ? 'Audit trail' : 'Activity log', { id: r.uid, actor: r.actor }));
  const { rows: recs } = await db.query(`SELECT row_no, beneficiary_name, amount, currency, status, transfer_id, error_code, error_reason, completed_at,
      COALESCE(resolved_dfsp_id, payee_dfsp_id) AS dfsp FROM batch_record WHERE batch_id = $1 AND status IN ('COMPLETED', 'FAILED') ORDER BY row_no LIMIT 200`, [bid]);
  recs.forEach(r => push(r.completed_at || b.execution_finished_at, `Row ${r.row_no}: ${r.status === 'COMPLETED' ? 'COMMITTED' : 'failed'}`,
    `${r.beneficiary_name}, ${r.amount} ${r.currency} to ${r.dfsp}${r.transfer_id ? `, transfer ${r.transfer_id}` : ''}${r.error_code ? `, ${r.error_code} ${r.error_reason || ''}` : ''}`,
    r.status === 'COMPLETED' ? 'success' : 'failed', 'Payment record'));
  return { kind, id: String(bid), title: `Batch #${bid}`, subtitle: `${b.agency_code} ${b.programme || ''} ${b.period || ''}, ${b.source || 'File'}, ${b.status}`.replace(/\s+/g, ' '), items: order(items) };
}
const order = items => items.filter(i => i.at).sort((a, b) => new Date(a.at) - new Date(b.at)).map((i, k) => ({ ...i, n: k + 1 }));
function summary(r) {
  const d = log.clean(r.details || {}) || {};
  const bits = [];
  if (r.reason) bits.push(r.reason);
  for (const k of ['step', 'amount', 'currency', 'transferId', 'receiptNo', 'payer', 'reason', 'status', 'validCount', 'errorCount', 'rows', 'completed', 'failed', 'ruleVersion', 'until', 'channels', 'fileName', 'format'])
    if (d[k] !== undefined && d[k] !== null && d[k] !== '') bits.push(`${k === 'step' ? '' : `${k}: `}${Array.isArray(d[k]) ? d[k].join(', ') : d[k]}`);
  if (r.channel) bits.push(`via ${r.channel}`);
  return `${r.actor}${bits.length ? ' · ' + bits.join(' · ') : ''}`;
}
api.get('/timeline/:kind/:id', wrap(async (req, res) => {
  if (!['bill', 'batch'].includes(req.params.kind)) throw new HttpError(404, 'Not found');
  await log.flush();
  res.set('Cache-Control', 'no-store').json(await timeline(req.user, req.params.kind, req.params.id));
}));

// Download the filtered log (CSV, branded PDF, Excel). The download itself goes into the audit trail.
const COLS = [['at', 'Time', 'time'], ['actor', 'Who'], ['role', 'Role'], ['agency', 'Agency'], ['label', 'What'], ['object', 'Object'], ['result', 'Result'],
  ['reason', 'Reason'], ['channel', 'Channel'], ['ip', 'IP address']];
const TYPES = { csv: 'text/csv', pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
api.get('/export.:format', wrap(async (req, res) => {
  const { format } = req.params;
  if (!TYPES[format]) throw new HttpError(404, 'Unknown format');
  const r = await search(req.user, req.query, { limit: 5000 });
  const { rows: ags } = await db.query('SELECT id, code FROM agency');
  const code = Object.fromEntries(ags.map(a => [a.id, a.code]));
  const rows = r.rows.map(x => ({ ...x, agency: code[x.agencyId] || '', object: [x.entity, x.entityId].filter(Boolean).join(' '), result: x.result === 'failed' ? 'Failed' : 'Success' }));
  const rep = require('../dashboards/reports');
  const ag = scopeOf(req.user);
  const doc = { key: 'audit-log', title: 'Audit log', cols: COLS, rows, totals: [],
    agency: ag == null ? 'All agencies' : (await db.query('SELECT name FROM agency WHERE id=$1', [ag])).rows[0]?.name || 'Agency',
    period: { label: r.P.label, from: r.P.from, to: r.P.to, text: `${dayLabel(r.P.from)} to ${dayLabel(new Date(new Date(r.P.to).getTime() - 1000))} (${r.P.tz})` },
    generatedBy: req.user.fullName ? `${req.user.fullName}, ${req.user.username}` : req.user.username, generatedAt: new Date() };
  const body = format === 'csv' ? rep.csv(doc) : format === 'xlsx' ? Buffer.from(await rep.xlsx(doc)) : await rep.pdf(doc);
  const filters = Object.fromEntries(Object.entries(req.query).filter(([k]) => ['period', 'from', 'to', 'user', 'role', 'category', 'action', 'result', 'ref', 'q'].includes(k))
    .map(([k, v]) => [k, String(v).slice(0, 40)]));
  await audit(req.user.username, 'REPORT_DOWNLOADED', 'report', 'audit-log', { format, filters, rows: rows.length });
  res.set('Cache-Control', 'no-store').type(TYPES[format]).attachment(`GoPay Audit log ${new Date().toISOString().slice(0, 10)}.${format}`).send(body);
}));

module.exports = { api, search, timeline, LABELS, label, UNIFIED };
