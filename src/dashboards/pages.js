// Dashboard strip at the top of each main page (PAGE_DASHBOARDS_ENABLED, off unless true): a few tiles compared with the
// previous period and one or two small charts, from real data only. Each role sees only its own agency (an administrator sees all).
const express = require('express');
const db = require('../db');
const { requireRole } = require('../auth');
const { HttpError } = require('../errors');
const S = require('./service');

const { period, buckets, bucketSql, fill, tile, where, scopeOf, money, pct, n, pickCurrency } = S;
const flag = k => String(process.env[k] ?? 'false').trim().toLowerCase() === 'true';
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const PAGES = {
  users: ['ADMIN'],
  disbursements: ['ADMIN'],
  references: ['ADMIN', 'REVENUE_ADMIN'],
  reports: ['ADMIN', 'REVENUE_ADMIN'],
  'maker-batches': ['MAKER'],
  'checker-batches': ['CHECKER'],
  logs: ['ADMIN', 'MAKER', 'CHECKER', 'REVENUE_ADMIN'],
};

// ---------- Admin > Users ----------
async function users(user, P) {
  const { rows: [u] } = await db.query(
    `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE active)::int AS active, COUNT(*) FILTER (WHERE NOT active)::int AS disabled,
            COUNT(*) FILTER (WHERE created_at >= $1 AND created_at < $2)::int AS new_n, COUNT(*) FILTER (WHERE created_at >= $3 AND created_at < $1)::int AS new_prev
       FROM app_user`, [P.from, P.to, P.prevFrom]);
  const logins = async (f, t) => (await db.query(
    `SELECT COUNT(*) FILTER (WHERE action = 'LOGIN_SUCCESS')::int AS ok, COUNT(*) FILTER (WHERE action = 'LOGIN_FAILED')::int AS failed,
            COUNT(DISTINCT actor) FILTER (WHERE action = 'LOGIN_SUCCESS')::int AS people
       FROM activity_log WHERE category = 'login' AND at >= $1 AND at < $2`, [f, t])).rows[0];
  const [a, b] = [await logins(P.from, P.to), await logins(P.prevFrom, P.prevTo)];
  const { rows: byRole } = await db.query(`SELECT role AS label, COUNT(*)::int AS value FROM app_user WHERE active GROUP BY 1 ORDER BY 2 DESC`);
  const { rows: byAgency } = await db.query(`SELECT COALESCE(a.code, 'Hub operator') AS label, COUNT(*)::int AS value FROM app_user u
    LEFT JOIN agency a ON a.id = u.agency_id WHERE u.active GROUP BY 1 ORDER BY 2 DESC`);
  const keys = await buckets(P);
  const { rows: s } = await db.query(
    `SELECT ${bucketSql('at', P, 3)} AS k, COUNT(*) FILTER (WHERE action = 'LOGIN_SUCCESS')::int AS ok, COUNT(*) FILTER (WHERE action = 'LOGIN_FAILED')::int AS failed
       FROM activity_log WHERE category = 'login' AND at >= $1 AND at < $2 GROUP BY 1`, [P.from, P.to, P.tz]);
  const recorded = flag('AUDIT_LOG_UI_ENABLED') ? undefined : 'sign-ins are recorded when the audit log is on';
  return {
    tiles: [
      tile('total', 'Users', u.total, null, 'count', 'none', { sub: `${u.active} active, ${u.disabled} disabled` }),
      tile('byRole', 'By role', byRole.length, null, 'count', 'none', { sub: byRole.map(r => `${r.value} ${r.label.toLowerCase().replace('_', ' ')}`).join(', ') }),
      tile('byAgency', 'By agency', byAgency.length, null, 'count', 'none', { sub: byAgency.map(r => `${r.label} ${r.value}`).join(', ') }),
      tile('new', 'New users', u.new_n, u.new_prev, 'count', 'up'),
      tile('logins', 'Sign-ins', a.ok, b.ok, 'count', 'up', { sub: recorded || `${a.people} people` }),
      tile('failed', 'Failed sign-ins', a.failed, b.failed, 'count', 'down', recorded ? { sub: recorded } : {}),
    ],
    charts: [
      { type: 'donut', title: 'Active users by role', data: byRole },
      { type: 'bars', title: 'Sign-ins per {bucket}', data: fill(keys, s, ['ok', 'failed']), series: [['ok', 'Signed in', 'green'], ['failed', 'Failed', 'red']], stacked: true },
    ],
    note: 'GoPay does not lock accounts automatically; an administrator disables a user instead.',
    reports: ['users'],
  };
}

// ---------- Admin > Disbursements ----------
async function batchStatus(agency, P, createdBy = null) {
  const p = [P.from, P.to]; const w = where('b.agency_id', agency, p);
  const by = createdBy ? (p.push(createdBy), `AND b.created_by = $${p.length}`) : '';
  const { rows } = await db.query(`SELECT b.status AS label, COUNT(*)::int AS value FROM batch b WHERE ${w} AND b.created_at >= $1 AND b.created_at < $2 ${by}
    GROUP BY 1 ORDER BY 2 DESC`, p);
  return rows;
}
async function disbursements(user, P, q) {
  const agency = scopeOf(user);
  const p0 = [P.from, P.to]; const w0 = where('b.agency_id', agency, p0);
  const cur = await pickCurrency(q, `SELECT r.currency, COUNT(*) FROM batch_record r JOIN batch b ON b.id = r.batch_id
    WHERE ${w0} AND r.created_at >= $1 AND r.created_at < $2 AND r.currency IN ('LRD','USD') GROUP BY 1 ORDER BY 2 DESC`, p0);
  const [a, b] = [await S.g2pKpis(agency, P.from, P.to, cur), await S.g2pKpis(agency, P.prevFrom, P.prevTo, cur)];
  const ch = await S.g2pCharts(agency, P, cur);
  return {
    currency: cur,
    tiles: [
      tile('batches', 'Batches', a.batches, b.batches, 'count'),
      tile('records', 'Records', a.records, b.records, 'count'),
      tile('sent', 'Amount sent', money(a.sent), money(b.sent), 'money'),
      tile('success', 'Success rate', pct(a.ok, a.ok + a.failed), pct(b.ok, b.ok + b.failed), 'pct', 'up', { sub: `${a.ok} paid, ${a.failed} failed` }),
      tile('failed', 'Failed records', a.failed, b.failed, 'count', 'down', { sub: `${a.to_fix} still to fix` }),
      tile('dfsps', 'Receiving DFSPs', ch.byDfsp.length, null, 'count', 'none', { sub: ch.byDfsp.slice(0, 3).map(d => `${d.label} ${cur} ${d.value}`).join(', ') || 'none paid' }),
    ],
    charts: [
      { type: 'bars', title: `Amount paid per {bucket} (${cur})`, data: ch.daily, series: [['paid', `Paid ${cur}`, 'blue']], money: true },
      { type: 'donut', title: 'Batches by status', data: await batchStatus(agency, P) },
    ],
    reports: ['g2p-batches', 'g2p-records', 'approvals'],
  };
}

// ---------- Admin and LRA > Payment references ----------
async function references(user, P, q) {
  const agency = scopeOf(user);
  const p0 = [P.from, P.to]; const w0 = where('agency_id', agency, p0);
  const cur = await pickCurrency(q, `SELECT currency, COUNT(*) FROM payment_obligation WHERE ${w0}
    AND ((created_at >= $1 AND created_at < $2) OR (paid_at >= $1 AND paid_at < $2)) AND currency IN ('LRD','USD') GROUP BY 1 ORDER BY 2 DESC`, p0);
  const k = async (f, t) => {
    const p = [f, t, cur, P.tz]; const w = where('o.agency_id', agency, p);
    return (await db.query(
      `SELECT COUNT(*) FILTER (WHERE o.status <> 'CANCELLED')::int AS issued_n, COALESCE(SUM(o.amount_due) FILTER (WHERE o.status <> 'CANCELLED'), 0) AS issued,
              COUNT(*) FILTER (WHERE o.status = 'PAID')::int AS paid_n,
              COUNT(*) FILTER (WHERE o.status = 'UNPAID')::int AS unpaid_n,
              COUNT(*) FILTER (WHERE o.status = 'UNPAID' AND o.due_date < (now() AT TIME ZONE $4)::date)::int AS overdue_n
         FROM payment_obligation o WHERE ${w} AND o.currency = $3 AND o.created_at >= $1 AND o.created_at < $2`, p)).rows[0];
  };
  const [a, b] = [await k(P.from, P.to), await k(P.prevFrom, P.prevTo)];
  const [ca, cb] = [await S.p2gKpis(agency, P.from, P.to, cur), await S.p2gKpis(agency, P.prevFrom, P.prevTo, cur)];
  const keys = await buckets(P);
  const p = [P.from, P.to, cur, P.tz]; const w = where('o.agency_id', agency, p);
  const { rows: iss } = await db.query(`SELECT ${bucketSql('o.created_at', P, 4)} AS k, COUNT(*)::int AS issued FROM payment_obligation o
    WHERE ${w} AND o.currency = $3 AND o.status <> 'CANCELLED' AND o.created_at >= $1 AND o.created_at < $2 GROUP BY 1`, p);
  const { rows: paid } = await db.query(`SELECT ${bucketSql('o.paid_at', P, 4)} AS k, COUNT(*)::int AS paid FROM payment_obligation o
    WHERE ${w} AND o.currency = $3 AND o.status = 'PAID' AND o.paid_at >= $1 AND o.paid_at < $2 GROUP BY 1`, p);
  const pk = new Map(paid.map(r => [r.k, r.paid]));
  const p2 = [P.from, P.to, cur, P.tz]; const w2 = where('o.agency_id', agency, p2);
  const { rows: status } = await db.query(
    `SELECT CASE WHEN o.status = 'UNPAID' AND o.due_date < (now() AT TIME ZONE $4)::date THEN 'OVERDUE' ELSE o.status END AS label, COUNT(*)::int AS value
       FROM payment_obligation o WHERE ${w2} AND o.currency = $3 AND o.created_at >= $1 AND o.created_at < $2 GROUP BY 1 ORDER BY 2 DESC`, p2);
  const p3 = [P.from, P.to, cur]; const w3 = where('o.agency_id', agency, p3);
  const { rows: svc } = await db.query(`SELECT sv.code AS label, COUNT(*)::int AS value FROM payment_obligation o JOIN service sv ON sv.id = o.service_id
    WHERE ${w3} AND o.currency = $3 AND o.status <> 'CANCELLED' AND o.created_at >= $1 AND o.created_at < $2 GROUP BY 1 ORDER BY 2 DESC`, p3);
  const { rows: chans } = await db.query(`SELECT COALESCE(c.channel, 'Not recorded') AS label, COUNT(*)::int AS value
      FROM payment_obligation o LEFT JOIN payment_channel c ON c.transfer_id = o.transfer_id::text
     WHERE ${w3} AND o.currency = $3 AND o.status = 'PAID' AND o.paid_at >= $1 AND o.paid_at < $2 GROUP BY 1 ORDER BY 2 DESC`, p3);
  return {
    currency: cur,
    tiles: [
      tile('issued', 'References issued', a.issued_n, b.issued_n, 'count', 'up', { sub: `${cur} ${Number(a.issued).toLocaleString('en-US', { minimumFractionDigits: 2 })}` }),
      tile('paid', 'Paid', a.paid_n, b.paid_n, 'count', 'up', { sub: 'of those issued in the period' }),
      tile('unpaid', 'Unpaid', a.unpaid_n, b.unpaid_n, 'count', 'down'),
      tile('overdue', 'Overdue', a.overdue_n, b.overdue_n, 'count', 'down', { sub: 'unpaid and past the due date' }),
      tile('rate', 'Collection rate', pct(a.paid_n, a.issued_n), pct(b.paid_n, b.issued_n), 'pct'),
      tile('collected', 'Issued against collected', money(ca.collected), money(cb.collected), 'money', 'up', { sub: `collected, against ${cur} ${money(ca.issued)} issued` }),
      tile('services', 'By service', svc.length, null, 'count', 'none', { sub: svc.map(s => `${s.label} ${s.value}`).join(', ') || 'none' }),
      tile('channels', 'By channel', chans.reduce((t, c) => t + c.value, 0), null, 'count', 'none', { sub: chans.map(c => `${c.label} ${c.value}`).join(', ') || 'no payments' }),
    ],
    charts: [
      { type: 'bars', title: 'References issued and paid per {bucket}', data: keys.map(x => ({ k: x, issued: n((iss.find(r => r.k === x) || {}).issued), paid: n(pk.get(x)) })),
        series: [['issued', 'Issued', 'navy'], ['paid', 'Paid', 'green']] },
      { type: 'donut', title: 'References by status', data: status },
    ],
    reports: ['p2g-collections', 'outstanding'],
  };
}

// ---------- Admin and LRA > Reports ----------
async function reportsPage(user, P) {
  const agency = scopeOf(user);
  const q = async (f, t) => {
    const p = [f, t]; const w = where('u.agency_id', agency, p);
    return (await db.query(`SELECT COUNT(*)::int AS n, COUNT(DISTINCT a.actor)::int AS people FROM audit_log a LEFT JOIN app_user u ON u.username = a.actor
      WHERE a.action = 'REPORT_DOWNLOADED' AND a.at >= $1 AND a.at < $2 AND ${w}`, p)).rows[0];
  };
  const [a, b] = [await q(P.from, P.to), await q(P.prevFrom, P.prevTo)];
  const p = [P.from, P.to]; const w = where('u.agency_id', agency, p);
  const base = `FROM audit_log a LEFT JOIN app_user u ON u.username = a.actor WHERE a.action = 'REPORT_DOWNLOADED' AND a.at >= $1 AND a.at < $2 AND ${w}`;
  const { rows: byType } = await db.query(`SELECT a.entity_id AS label, COUNT(*)::int AS value ${base} GROUP BY 1 ORDER BY 2 DESC`, p);
  const { rows: byUser } = await db.query(`SELECT a.actor AS label, COUNT(*)::int AS value ${base} GROUP BY 1 ORDER BY 2 DESC LIMIT 8`, p);
  const { rows: byFmt } = await db.query(`SELECT upper(a.details->>'format') AS label, COUNT(*)::int AS value ${base} GROUP BY 1 ORDER BY 2 DESC`, p);
  const keys = await buckets(P);
  const p2 = [P.from, P.to, P.tz]; const w2 = where('u.agency_id', agency, p2);
  const { rows: s } = await db.query(`SELECT ${bucketSql('a.at', P, 3)} AS k, COUNT(*)::int AS downloads FROM audit_log a LEFT JOIN app_user u ON u.username = a.actor
    WHERE a.action = 'REPORT_DOWNLOADED' AND a.at >= $1 AND a.at < $2 AND ${w2} GROUP BY 1`, p2);
  const TITLES = require('./reports').TITLES;
  const name = k => TITLES[k] || (k === 'audit-log' ? 'Audit log' : k);
  return {
    tiles: [
      tile('downloads', 'Reports downloaded', a.n, b.n, 'count', 'up', { sub: `by ${a.people} ${a.people === 1 ? 'person' : 'people'}` }),
      tile('byType', 'By report', byType.length, null, 'count', 'none', { sub: byType.slice(0, 3).map(r => `${name(r.label)} ${r.value}`).join(', ') || 'none' }),
      tile('byUser', 'By user', byUser.length, null, 'count', 'none', { sub: byUser.slice(0, 3).map(r => `${r.label} ${r.value}`).join(', ') || 'none' }),
      tile('byFormat', 'By format', byFmt.length, null, 'count', 'none', { sub: byFmt.map(r => `${r.label} ${r.value}`).join(', ') || 'none' }),
    ],
    charts: [
      { type: 'bars', title: 'Downloads per {bucket}', data: fill(keys, s, ['downloads']), series: [['downloads', 'Downloads', 'blue']] },
      { type: 'hbars', title: 'Downloads by report', data: byType.map(r => ({ label: name(r.label), value: r.value, text: String(r.value) })) },
    ],
    reports: ['report-downloads'],
  };
}

// ---------- Maker > Batches (my own batches) ----------
async function makerBatches(user, P, q) {
  const agency = Number(user.agencyId);
  const me = user.username;
  const p0 = [P.from, P.to, agency, me];
  const cur = await pickCurrency(q, `SELECT r.currency, COUNT(*) FROM batch_record r JOIN batch b ON b.id = r.batch_id
    WHERE b.agency_id = $3 AND b.created_by = $4 AND r.created_at >= $1 AND r.created_at < $2 AND r.currency IN ('LRD','USD') GROUP BY 1 ORDER BY 2 DESC`, p0);
  const k = async (f, t) => (await db.query(
    `SELECT COUNT(DISTINCT b.id)::int AS batches,
            COUNT(r.id) FILTER (WHERE r.status <> 'REJECTED_AT_VALIDATION')::int AS records,
            COALESCE(SUM(r.amount) FILTER (WHERE r.status <> 'REJECTED_AT_VALIDATION' AND r.currency = $5), 0) AS amount,
            COUNT(r.id) FILTER (WHERE r.status = 'COMPLETED')::int AS ok, COUNT(r.id) FILTER (WHERE r.status = 'FAILED')::int AS failed,
            COUNT(r.id) FILTER (WHERE r.status = 'FAILED' AND NOT EXISTS (SELECT 1 FROM batch_record x JOIN batch xb ON xb.id = x.batch_id
              WHERE x.source_record_id = r.id AND xb.status <> 'REJECTED' AND x.status <> 'REJECTED_AT_VALIDATION'))::int AS to_fix,
            COUNT(DISTINCT b.id) FILTER (WHERE b.source = 'Portal')::int AS portal, COUNT(DISTINCT b.id) FILTER (WHERE b.source <> 'Portal')::int AS file
       FROM batch b LEFT JOIN batch_record r ON r.batch_id = b.id
      WHERE b.agency_id = $3 AND b.created_by = $4 AND b.created_at >= $1 AND b.created_at < $2`, [f, t, agency, me, cur])).rows[0];
  const [a, b] = [await k(P.from, P.to), await k(P.prevFrom, P.prevTo)];
  const { rows: [d] } = await db.query('SELECT COUNT(*)::int AS n FROM batch_draft WHERE agency_id = $1 AND created_by = $2', [agency, me]);
  const status = await batchStatus(agency, P, me);
  const group = { PENDING_APPROVAL: 'Waiting approval', APPROVED: 'Approved', SCHEDULED: 'Approved', EXECUTING: 'Running', COMPLETED: 'Completed',
    PARTIALLY_COMPLETED: 'Completed with failures', FAILED: 'Failed', REJECTED: 'Rejected', HELD_INSUFFICIENT_FUNDS: 'Held for funds', VALIDATION_ERRORS: 'Needs fixing',
    VALIDATED: 'Not yet submitted', UPLOADED: 'Not yet submitted' };
  const by = {};
  for (const s of status) by[group[s.label] || s.label] = (by[group[s.label] || s.label] || 0) + s.value;
  const donut = [{ label: 'Drafts', value: d.n }, ...Object.entries(by).map(([label, value]) => ({ label, value }))].filter(x => x.value);
  const keys = await buckets(P);
  const { rows: s } = await db.query(`SELECT ${bucketSql('b.created_at', P, 5)} AS k, COUNT(*) FILTER (WHERE b.source = 'Portal')::int AS portal,
      COUNT(*) FILTER (WHERE b.source <> 'Portal')::int AS file FROM batch b
     WHERE b.agency_id = $3 AND b.created_by = $4 AND b.created_at >= $1 AND b.created_at < $2 GROUP BY 1`, [P.from, P.to, agency, me, P.tz]);
  return {
    currency: cur,
    tiles: [
      tile('batches', 'My batches', a.batches, b.batches, 'count', 'up', { sub: Object.entries(by).map(([l, v]) => `${v} ${l.toLowerCase()}`).join(', ') || 'none' }),
      tile('drafts', 'Drafts', d.n, null, 'count', 'none', { sub: 'right now' }),
      tile('records', 'Records', a.records, b.records, 'count'),
      tile('amount', 'Amount', money(a.amount), money(b.amount), 'money'),
      tile('success', 'Success rate', pct(a.ok, a.ok + a.failed), pct(b.ok, b.ok + b.failed), 'pct', 'up', { sub: `${a.ok} paid, ${a.failed} failed` }),
      tile('toFix', 'Failed records to fix', a.to_fix, b.to_fix, 'count', 'down'),
      tile('source', 'Portal and file', a.portal + a.file, null, 'count', 'none', { sub: `${a.portal} created in the portal, ${a.file} uploaded` }),
    ],
    charts: [
      { type: 'bars', title: 'My batches per {bucket}', data: fill(keys, s, ['portal', 'file']), series: [['portal', 'Portal', 'blue'], ['file', 'File', 'navy']], stacked: true },
      { type: 'donut', title: 'My batches by status', data: donut },
    ],
    reports: ['g2p-batches', 'g2p-records'],
  };
}

// ---------- Checker > Batches ----------
async function checkerBatches(user, P) {
  const c = await S.checkerDashboard(user, P);
  const agency = Number(user.agencyId);
  const amt = async (f, t) => (await db.query(`SELECT r.currency, COALESCE(SUM(r.amount), 0) AS v FROM batch b JOIN batch_record r ON r.batch_id = b.id
    WHERE b.agency_id = $3 AND b.decided_at >= $1 AND b.decided_at < $2 AND b.status <> 'REJECTED' AND r.status <> 'REJECTED_AT_VALIDATION'
      AND r.currency IN ('LRD','USD') GROUP BY 1 ORDER BY 1`, [f, t, agency])).rows;
  const [a, b] = [await amt(P.from, P.to), await amt(P.prevFrom, P.prevTo)];
  const appr = c.charts.decisions.reduce((t, x) => ({ approved: t.approved + x.approved, rejected: t.rejected + x.rejected }), { approved: 0, rejected: 0 });
  return {
    tiles: [...c.tiles,
      tile('amountApproved', 'Amount approved', a.length === 1 ? money(a[0].v) : null,
        a.length === 1 && b.length === 1 && b[0].currency === a[0].currency ? money(b[0].v) : a.length === 1 && !b.length ? '0.00' : null, 'money', 'up',
        { currency: a.length === 1 ? a[0].currency : undefined, sub: a.length === 1 ? 'in batches approved in the period' : a.map(r => `${r.currency} ${money(r.v)}`).join(', ') || 'nothing approved in the period' })],
    charts: [
      { type: 'bars', title: 'Approvals per {bucket}', data: c.charts.decisions, series: [['approved', 'Approved', 'green'], ['rejected', 'Rejected', 'red']], stacked: true },
      { type: 'donut', title: 'Approved and rejected', data: [{ label: 'APPROVED', value: appr.approved }, { label: 'REJECTED', value: appr.rejected }].filter(x => x.value) },
    ],
    reports: ['approvals', 'g2p-batches'],
  };
}

// ---------- Logs page ----------
async function logs(user, P) {
  const { UNIFIED } = require('../activity/routes');
  const agency = scopeOf(user);
  const k = async (f, t) => {
    const p = [f, t]; const w = where('x.agency_id', agency, p);
    return (await db.query(`SELECT COUNT(*)::int AS actions, COUNT(*) FILTER (WHERE x.action = 'LOGIN_SUCCESS')::int AS logins,
        COUNT(*) FILTER (WHERE x.action = 'LOGIN_FAILED')::int AS failed_logins, COUNT(*) FILTER (WHERE x.category = 'payment')::int AS payments,
        COUNT(*) FILTER (WHERE x.result = 'failed')::int AS errors FROM (${UNIFIED}) x WHERE ${w}`, p)).rows[0];
  };
  const [a, b] = [await k(P.from, P.to), await k(P.prevFrom, P.prevTo)];
  const p = [P.from, P.to]; const w = where('x.agency_id', agency, p);
  const { rows: top } = await db.query(`SELECT x.actor AS label, COUNT(*)::int AS value FROM (${UNIFIED}) x WHERE ${w} GROUP BY 1 ORDER BY 2 DESC LIMIT 5`, p);
  const keys = await buckets(P);
  const p2 = [P.from, P.to, P.tz]; const w2 = where('x.agency_id', agency, p2);
  const { rows: s } = await db.query(`SELECT ${bucketSql('x.at', P, 3)} AS k,
      COUNT(*) FILTER (WHERE x.category = 'login')::int AS login, COUNT(*) FILTER (WHERE x.category = 'payment')::int AS payment,
      COUNT(*) FILTER (WHERE x.category IN ('batch', 'bill'))::int AS work, COUNT(*) FILTER (WHERE x.category NOT IN ('login', 'payment', 'batch', 'bill'))::int AS other,
      COUNT(*) FILTER (WHERE x.action = 'LOGIN_FAILED')::int AS failed_logins
     FROM (${UNIFIED}) x WHERE ${w2} GROUP BY 1`, p2);
  const data = fill(keys, s, ['login', 'payment', 'work', 'other', 'failed_logins']);
  return {
    tiles: [
      tile('actions', 'Actions', a.actions, b.actions, 'count', 'none'),
      tile('logins', 'Sign-ins', a.logins, b.logins, 'count', 'none'),
      tile('failedLogins', 'Failed sign-ins', a.failed_logins, b.failed_logins, 'count', 'down'),
      tile('payments', 'Payment steps', a.payments, b.payments, 'count', 'none'),
      tile('errors', 'Failed or refused', a.errors, b.errors, 'count', 'down'),
      tile('top', 'Top users', top.length, null, 'count', 'none', { sub: top.map(t => `${t.label} ${t.value}`).join(', ') || 'none' }),
    ],
    charts: [
      { type: 'bars', title: 'Actions per {bucket} by type', data, stacked: true,
        series: [['login', 'Sign-in', 'navy'], ['work', 'Batches and bills', 'blue'], ['payment', 'Payment steps', 'green'], ['other', 'Other', 'grey']] },
      { type: 'bars', title: 'Failed sign-ins per {bucket}', data, series: [['failed_logins', 'Failed sign-ins', 'red']] },
    ],
    reports: [],
  };
}

const BUILD = { users, disbursements, references, reports: reportsPage, 'maker-batches': makerBatches, 'checker-batches': checkerBatches, logs };

const router = express.Router();
router.use((_req, _res, next) => next(flag('PAGE_DASHBOARDS_ENABLED') ? undefined : new HttpError(404, 'Not found')), requireRole());
router.get('/:page', wrap(async (req, res) => {
  const page = req.params.page;
  if (!PAGES[page]) throw new HttpError(404, 'Not found');
  if (!PAGES[page].includes(req.user.role)) throw new HttpError(403, 'This page summary is not available for your role');
  const P = await period(req.query);
  const d = await BUILD[page](req.user, P, req.query);
  const empty = !d.tiles.some(t => t.better !== 'none' && t.value != null && Number(t.value) !== 0)
    && !d.charts.some(c => (c.data || []).some(x => Object.entries(x).some(([key, v]) => key !== 'k' && key !== 'label' && Number(v) > 0)));
  res.set('Cache-Control', 'no-store').json({ page, ...d, empty,
    period: { kind: P.kind, label: P.label, from: P.from, to: P.to, prevFrom: P.prevFrom, prevTo: P.prevTo, tz: P.tz, bucket: P.bucket } });
}));

module.exports = { router, PAGES, BUILD };
