// Role dashboards (DASHBOARDS_ENABLED): read-only summary queries over the existing tables. Nothing here changes data.
// Periods are calendar periods in APP_TIMEZONE; every figure is compared with the period before.
const db = require('../db');
const { tz } = require('../util/time');
const { D, fmt } = require('../money');
const { HttpError } = require('../errors');

const CURRENCIES = ['LRD', 'USD'];
const UNITS = { today: 'day', week: 'week', month: 'month', year: 'year' };

// ---------- period ----------
async function period(q = {}) {
  const zone = tz();
  const kind = q.period === 'custom' ? 'custom' : UNITS[q.period] ? q.period : 'month';
  let row;
  if (kind === 'custom') {
    const ok = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
    if (!ok(q.from) || !ok(q.to)) throw new HttpError(400, 'Choose a start and end date (YYYY-MM-DD)');
    if (q.to < q.from) throw new HttpError(400, 'The end date is before the start date');
    ({ rows: [row] } = await db.query(
      `WITH p AS (SELECT ($1::date)::timestamp AT TIME ZONE $3 AS f, (($2::date) + 1)::timestamp AT TIME ZONE $3 AS t)
       SELECT f, t, f - (t - f) AS pf, f AS pt, EXTRACT(day FROM (t - f))::int AS days FROM p`, [q.from, q.to, zone]));
    if (row.days > 3660) throw new HttpError(400, 'Choose at most ten years');
  } else {
    const u = UNITS[kind];
    ({ rows: [row] } = await db.query(
      `WITH b AS (SELECT date_trunc($1, now() AT TIME ZONE $2) AS s)
       SELECT s AT TIME ZONE $2 AS f, (s + ('1 ' || $1)::interval) AT TIME ZONE $2 AS t,
              (s - ('1 ' || $1)::interval) AT TIME ZONE $2 AS pf, s AT TIME ZONE $2 AS pt,
              EXTRACT(day FROM ((s + ('1 ' || $1)::interval) - s))::int AS days FROM b`, [u, zone]));
  }
  const bucket = kind === 'today' ? 'hour' : kind === 'year' || (kind === 'custom' && row.days > 62) ? 'month' : 'day';
  return { kind, tz: zone, from: row.f, to: row.t, prevFrom: row.pf, prevTo: row.pt, bucket,
    label: { today: 'Today', week: 'This week', month: 'This month', year: 'This year', custom: 'Custom range' }[kind] };
}

// The local time buckets of the period (hours, days or months), as text keys "2026-12-08" / "2026-12-08 14" / "2026-12".
async function buckets(P) {
  const { rows } = await db.query(
    `SELECT to_char(g, $4) AS k FROM generate_series(date_trunc($3, $1::timestamptz AT TIME ZONE $5),
            ($2::timestamptz AT TIME ZONE $5) - interval '1 second', ('1 ' || $3)::interval) g`,
    [P.from, P.to, P.bucket, keyFmt(P.bucket), P.tz]);
  return rows.map(r => r.k);
}
const keyFmt = b => (b === 'hour' ? 'YYYY-MM-DD HH24' : b === 'month' ? 'YYYY-MM' : 'YYYY-MM-DD');
const bucketSql = (col, P, i) => `to_char(date_trunc('${P.bucket}', ${col} AT TIME ZONE $${i}), '${keyFmt(P.bucket)}')`;

// ---------- small helpers ----------
const scopeOf = user => (user.role === 'ADMIN' ? null : Number(user.agencyId));
function where(col, agency, params) {
  if (agency == null) return 'TRUE';
  params.push(agency);
  return `${col} = $${params.length}`;
}
const n = v => Number(v || 0);
const money = v => fmt(v || 0);
const pct = (a, b) => (n(b) ? Math.round((n(a) / n(b)) * 1000) / 10 : null);
const tile = (key, label, value, prev, kind, better = 'up', extra = {}) => ({ key, label, value, prev, kind, better, ...extra });
const fill = (keys, rows, fields) => {
  const by = new Map(rows.map(r => [r.k, r]));
  return keys.map(k => Object.fromEntries([['k', k], ...fields.map(f => [f, n(by.get(k)?.[f])])]));
};
async function pickCurrency(q, sql, params) {
  if (CURRENCIES.includes(String(q.currency || '').toUpperCase())) return String(q.currency).toUpperCase();
  const { rows } = await db.query(sql, params);
  return rows[0]?.currency && CURRENCIES.includes(rows[0].currency) ? rows[0].currency : 'USD';
}

// ---------- G2P (maker, checker, admin) ----------
async function g2pKpis(agency, f, t, cur, user) {
  const p = [f, t, cur];
  const w = where('b.agency_id', agency, p);
  const { rows: [r] } = await db.query(
    `SELECT
       (SELECT COUNT(*) FROM batch b WHERE ${w} AND b.created_at >= $1 AND b.created_at < $2)::int AS batches,
       (SELECT COUNT(*) FROM batch_record r JOIN batch b ON b.id = r.batch_id
         WHERE ${w} AND b.created_at >= $1 AND b.created_at < $2 AND r.status <> 'REJECTED_AT_VALIDATION')::int AS records,
       (SELECT COALESCE(SUM(r.amount), 0) FROM batch_record r JOIN batch b ON b.id = r.batch_id
         WHERE ${w} AND r.status = 'COMPLETED' AND r.currency = $3 AND r.completed_at >= $1 AND r.completed_at < $2) AS sent,
       (SELECT COUNT(*) FROM batch_record r JOIN batch b ON b.id = r.batch_id
         WHERE ${w} AND r.status = 'COMPLETED' AND r.completed_at >= $1 AND r.completed_at < $2)::int AS ok,
       (SELECT COUNT(*) FROM batch_record r JOIN batch b ON b.id = r.batch_id
         WHERE ${w} AND r.status = 'FAILED' AND COALESCE(r.completed_at, b.execution_finished_at, r.created_at) >= $1
           AND COALESCE(r.completed_at, b.execution_finished_at, r.created_at) < $2)::int AS failed,
       (SELECT COUNT(*) FROM batch_record r JOIN batch b ON b.id = r.batch_id
         WHERE ${w} AND r.status = 'FAILED' AND COALESCE(r.completed_at, b.execution_finished_at, r.created_at) >= $1
           AND COALESCE(r.completed_at, b.execution_finished_at, r.created_at) < $2
           AND NOT EXISTS (SELECT 1 FROM batch_record x JOIN batch xb ON xb.id = x.batch_id
                            WHERE x.source_record_id = r.id AND xb.status <> 'REJECTED' AND x.status <> 'REJECTED_AT_VALIDATION'))::int AS to_fix`, p);
  return r;
}

async function g2pCharts(agency, P, cur) {
  const keys = await buckets(P);
  const p = [P.from, P.to, cur, P.tz];
  const w = where('b.agency_id', agency, p);
  const doneAt = 'COALESCE(r.completed_at, b.execution_finished_at, r.created_at)';
  const { rows: s } = await db.query(
    `SELECT ${bucketSql(doneAt, P, 4)} AS k,
            SUM(CASE WHEN r.status = 'COMPLETED' AND r.currency = $3 THEN r.amount ELSE 0 END) AS paid,
            COUNT(*) FILTER (WHERE r.status = 'COMPLETED')::int AS ok, COUNT(*) FILTER (WHERE r.status = 'FAILED')::int AS failed
       FROM batch_record r JOIN batch b ON b.id = r.batch_id
      WHERE ${w} AND r.status IN ('COMPLETED', 'FAILED') AND ${doneAt} >= $1 AND ${doneAt} < $2 GROUP BY 1`, p);
  const p2 = [P.from, P.to, cur];
  const w2 = where('b.agency_id', agency, p2);
  const { rows: dfsp } = await db.query(
    `SELECT COALESCE(r.resolved_dfsp_id, r.payee_dfsp_id) AS label, COUNT(*)::int AS count, SUM(r.amount) AS value
       FROM batch_record r JOIN batch b ON b.id = r.batch_id
      WHERE ${w2} AND r.status = 'COMPLETED' AND r.currency = $3 AND r.completed_at >= $1 AND r.completed_at < $2
      GROUP BY 1 ORDER BY 3 DESC`, p2);
  const p3 = [P.from, P.to];
  const w3 = where('b.agency_id', agency, p3);
  const { rows: codes } = await db.query(
    `SELECT COALESCE(r.error_code, 'none') AS code, MAX(r.error_reason) AS reason, COUNT(*)::int AS count
       FROM batch_record r JOIN batch b ON b.id = r.batch_id
      WHERE ${w3} AND r.status = 'FAILED' AND ${doneAt} >= $1 AND ${doneAt} < $2 GROUP BY 1 ORDER BY 3 DESC`, p3);
  return { daily: fill(keys, s, ['paid', 'ok', 'failed']).map(x => ({ ...x, paid: money(x.paid) })),
    byDfsp: dfsp.map(d => ({ label: d.label, count: d.count, value: money(d.value) })), failuresByCode: codes };
}

async function makerDashboard(user, P, q) {
  const agency = scopeOf(user);
  const p0 = [P.from, P.to]; const w0 = where('b.agency_id', agency, p0);
  const cur = await pickCurrency(q, `SELECT r.currency, COUNT(*) FROM batch_record r JOIN batch b ON b.id = r.batch_id
    WHERE ${w0} AND r.created_at >= $1 AND r.created_at < $2 AND r.currency IN ('LRD','USD') GROUP BY 1 ORDER BY 2 DESC`, p0);
  const [a, b] = [await g2pKpis(agency, P.from, P.to, cur, user), await g2pKpis(agency, P.prevFrom, P.prevTo, cur, user)];
  const dp = []; const dc = [];
  if (agency != null) { dp.push(agency); dc.push(`agency_id = $${dp.length}`); }
  if (user.role === 'MAKER') { dp.push(user.username); dc.push(`created_by = $${dp.length}`); }
  const { rows: [dr] } = await db.query(`SELECT COUNT(*)::int AS n FROM batch_draft WHERE ${dc.join(' AND ') || 'TRUE'}`, dp);
  return {
    currency: cur,
    tiles: [
      tile('batches', 'Batches created', a.batches, b.batches, 'count'),
      tile('records', 'Records', a.records, b.records, 'count'),
      tile('sent', 'Amount sent', money(a.sent), money(b.sent), 'money'),
      tile('success', 'Success rate', pct(a.ok, a.ok + a.failed), pct(b.ok, b.ok + b.failed), 'pct', 'up', { sub: `${a.ok} paid, ${a.failed} failed` }),
      tile('toFix', 'Failed records to fix', a.to_fix, b.to_fix, 'count', 'down'),
      tile('drafts', 'Drafts waiting', dr.n, null, 'count', 'none', { sub: 'right now' }),
    ],
    charts: await g2pCharts(agency, P, cur),
  };
}

async function checkerKpis(agency, f, t, me) {
  const p = [f, t];
  const w = where('b.agency_id', agency, p);
  const { rows: [r] } = await db.query(
    `SELECT
       (SELECT COUNT(*) FROM batch b WHERE ${w} AND b.decided_at >= $1 AND b.decided_at < $2 AND b.status <> 'REJECTED')::int AS approved,
       (SELECT COUNT(*) FROM batch b WHERE ${w} AND b.decided_at >= $1 AND b.decided_at < $2 AND b.status = 'REJECTED')::int AS rejected,
       (SELECT AVG(EXTRACT(EPOCH FROM (b.decided_at - b.submitted_at)) / 3600) FROM batch b
         WHERE ${w} AND b.decided_at >= $1 AND b.decided_at < $2 AND b.submitted_at IS NOT NULL) AS hours,
       (SELECT COUNT(*) FROM integrity_name_check c JOIN batch b ON b.id = c.batch_id
         WHERE ${w} AND c.checked_at >= $1 AND c.checked_at < $2 AND c.verdict <> 'MATCH')::int AS flags`, p);
  return r;
}

async function checkerDashboard(user, P) {
  const agency = scopeOf(user);
  const [a, b] = [await checkerKpis(agency, P.from, P.to), await checkerKpis(agency, P.prevFrom, P.prevTo)];
  const wp = [user.username]; const ww = where('agency_id', agency, wp);
  const { rows: [wait] } = await db.query(
    `SELECT COUNT(*)::int AS n FROM batch WHERE ${ww} AND status = 'PENDING_APPROVAL' AND created_by <> $1 AND COALESCE(submitted_by, '') <> $1`, wp);
  const keys = await buckets(P);
  const p = [P.from, P.to, P.tz]; const w = where('b.agency_id', agency, p);
  const { rows: s } = await db.query(
    `SELECT ${bucketSql('b.decided_at', P, 3)} AS k, COUNT(*) FILTER (WHERE b.status <> 'REJECTED')::int AS approved,
            COUNT(*) FILTER (WHERE b.status = 'REJECTED')::int AS rejected
       FROM batch b WHERE ${w} AND b.decided_at >= $1 AND b.decided_at < $2 GROUP BY 1`, p);
  const p2 = [P.from, P.to]; const w2 = where('b.agency_id', agency, p2);
  const { rows: st } = await db.query(
    `SELECT b.status AS label, COUNT(*)::int AS value FROM batch b WHERE ${w2} AND b.created_at >= $1 AND b.created_at < $2 GROUP BY 1 ORDER BY 2 DESC`, p2);
  const { rows: fl } = await db.query(
    `SELECT c.verdict AS label, COUNT(*)::int AS value FROM integrity_name_check c JOIN batch b ON b.id = c.batch_id
      WHERE ${w2} AND c.checked_at >= $1 AND c.checked_at < $2 AND c.verdict <> 'MATCH' GROUP BY 1 ORDER BY 2 DESC`, p2);
  const h1 = a.hours == null ? null : Math.round(n(a.hours) * 10) / 10;
  const h0 = b.hours == null ? null : Math.round(n(b.hours) * 10) / 10;
  return {
    tiles: [
      tile('waiting', 'Waiting for my approval', wait.n, null, 'count', 'none', { sub: 'right now' }),
      tile('approved', 'Approved', a.approved, b.approved, 'count'),
      tile('rejected', 'Rejected', a.rejected, b.rejected, 'count', 'down'),
      tile('flags', 'Ghost-worker flags', a.flags, b.flags, 'count', 'down', { sub: 'names that did not match' }),
      tile('avgApproval', 'Average approval time', h1, h0, 'hours', 'down'),
    ],
    charts: { decisions: fill(keys, s, ['approved', 'rejected']), status: st, flags: fl },
  };
}

// ---------- P2G (LRA / agency, treasury, admin) ----------
async function p2gKpis(agency, f, t, cur) {
  const p = [f, t, cur];
  const w = where('o.agency_id', agency, p);
  const { rows: [r] } = await db.query(
    `SELECT
       COUNT(*) FILTER (WHERE o.created_at >= $1 AND o.created_at < $2 AND o.status <> 'CANCELLED')::int AS issued_n,
       COALESCE(SUM(o.amount_due) FILTER (WHERE o.created_at >= $1 AND o.created_at < $2 AND o.status <> 'CANCELLED'), 0) AS issued,
       COUNT(*) FILTER (WHERE o.status = 'PAID' AND o.paid_at >= $1 AND o.paid_at < $2)::int AS collected_n,
       COALESCE(SUM(o.amount_due) FILTER (WHERE o.status = 'PAID' AND o.paid_at >= $1 AND o.paid_at < $2), 0) AS collected,
       COUNT(*) FILTER (WHERE o.created_at >= $1 AND o.created_at < $2 AND o.status = 'UNPAID')::int AS outstanding_n,
       COALESCE(SUM(o.amount_due) FILTER (WHERE o.created_at >= $1 AND o.created_at < $2 AND o.status = 'UNPAID'), 0) AS outstanding,
       COUNT(*) FILTER (WHERE o.created_at >= $1 AND o.created_at < $2 AND o.status = 'PAID')::int AS issued_paid_n,
       COUNT(*) FILTER (WHERE o.status = 'PAID' AND o.paid_at >= $1 AND o.paid_at < $2 AND o.due_date IS NOT NULL)::int AS due_n,
       COUNT(*) FILTER (WHERE o.status = 'PAID' AND o.paid_at >= $1 AND o.paid_at < $2 AND o.due_date IS NOT NULL
                          AND (o.paid_at AT TIME ZONE $${p.length + 1})::date <= o.due_date)::int AS on_time_n,
       AVG((o.paid_at AT TIME ZONE $${p.length + 1})::date - o.due_date) FILTER (WHERE o.status = 'PAID' AND o.paid_at >= $1
           AND o.paid_at < $2 AND o.due_date IS NOT NULL AND (o.paid_at AT TIME ZONE $${p.length + 1})::date > o.due_date) AS days_late
     FROM payment_obligation o WHERE ${w} AND o.currency = $3`, [...p, tz()]);
  return r;
}

async function splitTotals(agency, f, t, cur) {
  const p = [f, t, cur];
  const w = where('s.agency_id', agency, p);
  const { rows: [r] } = await db.query(
    `SELECT COUNT(*)::int AS n, COALESCE(SUM(gross),0) g, COALESCE(SUM(agency_share),0) a, COALESCE(SUM(partner_share),0) b,
            COALESCE(SUM(net_government),0) c, COALESCE(SUM(treasury_share),0) nn, COALESCE(SUM(hub_fee),0) hub, COALESCE(SUM(dfsp_fee),0) dfsp
       FROM split_record s WHERE ${w} AND s.currency = $3 AND s.committed_at >= $1 AND s.committed_at < $2`, p);
  return { payments: r.n, gross: money(r.g), agency: money(r.a), partner: money(r.b), netGovernment: money(r.c), treasury: money(r.nn),
    hubFee: money(r.hub), dfspFee: money(r.dfsp), balanced: D(r.a).plus(r.b).plus(r.nn).plus(r.hub).plus(r.dfsp).eq(r.g) };
}

const RISK = (o, today) => {
  if (o.status === 'PAID') return { level: 'none', text: 'Paid' };
  if (o.status === 'CANCELLED') return { level: 'none', text: 'Cancelled' };
  if (!o.due_date) return { level: 'low', text: 'No due date' };
  const late = Math.round((Date.parse(today) - Date.parse(o.due_date)) / 86400000);
  if (late > 30) return { level: 'high', text: `${late} days overdue` };
  if (late > 0) return { level: 'medium', text: `${late} day${late === 1 ? '' : 's'} overdue` };
  return { level: 'low', text: late === 0 ? 'Due today' : `Due in ${-late} day${late === -1 ? '' : 's'}` };
};

async function p2gCharts(agency, P, cur) {
  const keys = await buckets(P);
  const p = [P.from, P.to, cur, P.tz];
  const w = where('o.agency_id', agency, p);
  const { rows: iss } = await db.query(
    `SELECT ${bucketSql('o.created_at', P, 4)} AS k, SUM(o.amount_due) AS issued,
            SUM(o.amount_due) FILTER (WHERE o.status = 'UNPAID') AS outstanding
       FROM payment_obligation o WHERE ${w} AND o.currency = $3 AND o.status <> 'CANCELLED' AND o.created_at >= $1 AND o.created_at < $2 GROUP BY 1`, p);
  const { rows: col } = await db.query(
    `SELECT ${bucketSql('o.paid_at', P, 4)} AS k, SUM(o.amount_due) AS collected, COUNT(*)::int AS payments
       FROM payment_obligation o WHERE ${w} AND o.currency = $3 AND o.status = 'PAID' AND o.paid_at >= $1 AND o.paid_at < $2 GROUP BY 1`, p);
  const byK = new Map(col.map(r => [r.k, r]));
  const series = fill(keys, iss, ['issued', 'outstanding']).map(x => ({ k: x.k, issued: money(x.issued), collected: money(byK.get(x.k)?.collected),
    outstanding: money(x.outstanding), payments: n(byK.get(x.k)?.payments) }));
  const p2 = [P.from, P.to, cur];
  const w2 = where('o.agency_id', agency, p2);
  const { rows: svc } = await db.query(
    `SELECT sv.code, sv.name, COUNT(*)::int AS issued_n, SUM(o.amount_due) AS issued,
            COUNT(*) FILTER (WHERE o.status = 'PAID')::int AS paid_n, COALESCE(SUM(o.amount_due) FILTER (WHERE o.status = 'PAID'), 0) AS paid,
            COUNT(*) FILTER (WHERE o.status = 'UNPAID')::int AS unpaid_n, COALESCE(SUM(o.amount_due) FILTER (WHERE o.status = 'UNPAID'), 0) AS unpaid
       FROM payment_obligation o JOIN service sv ON sv.id = o.service_id
      WHERE ${w2} AND o.currency = $3 AND o.status <> 'CANCELLED' AND o.created_at >= $1 AND o.created_at < $2
      GROUP BY sv.code, sv.name ORDER BY unpaid DESC, sv.code`, p2);
  const { rows: status } = await db.query(
    `SELECT CASE WHEN o.status = 'UNPAID' AND o.due_date < (now() AT TIME ZONE $${p2.length + 1})::date THEN 'OVERDUE' ELSE o.status END AS label,
            COUNT(*)::int AS value
       FROM payment_obligation o WHERE ${w2} AND o.currency = $3 AND o.created_at >= $1 AND o.created_at < $2 GROUP BY 1 ORDER BY 2 DESC`, [...p2, P.tz]);
  const { rows: list } = await db.query(
    `SELECT o.reference, o.taxpayer_name, sv.code AS service, o.amount_due, o.currency, o.due_date::text AS due_date, o.status, o.paid_at, o.created_at
       FROM payment_obligation o JOIN service sv ON sv.id = o.service_id
      WHERE ${w2} AND o.currency = $3 AND o.created_at >= $1 AND o.created_at < $2 ORDER BY o.created_at DESC LIMIT 500`, p2);
  const pd = [cur]; const wd = where('o.agency_id', agency, pd);
  const { rows: debtors } = await db.query(
    `SELECT o.taxpayer_name AS label, COUNT(*)::int AS bills, SUM(o.amount_due) AS value FROM payment_obligation o
      WHERE ${wd} AND o.currency = $1 AND o.status = 'UNPAID' GROUP BY 1 ORDER BY 3 DESC, 1 LIMIT 10`, pd);
  const { rows: [{ today }] } = await db.query('SELECT (now() AT TIME ZONE $1)::date::text AS today', [P.tz]);
  return {
    series,
    byService: svc.map(s => ({ code: s.code, name: s.name, issued: money(s.issued), issuedCount: s.issued_n, paid: money(s.paid), paidCount: s.paid_n,
      outstanding: money(s.unpaid), unpaidCount: s.unpaid_n, partCount: 0, rate: pct(s.paid_n, s.issued_n) })),
    status,
    ledger: list.map(o => ({ reference: o.reference, taxpayer: o.taxpayer_name, service: o.service, amount: money(o.amount_due), currency: o.currency,
      dueDate: o.due_date, status: o.status, paidAt: o.paid_at, issuedAt: o.created_at, risk: RISK(o, today) })),
    debtors: debtors.map(d => ({ label: d.label, bills: d.bills, value: money(d.value) })),
  };
}

async function lraDashboard(user, P, q) {
  const agency = scopeOf(user);
  const p0 = [P.from, P.to]; const w0 = where('agency_id', agency, p0);
  const cur = await pickCurrency(q, `SELECT currency, COUNT(*) FROM payment_obligation WHERE ${w0}
    AND ((created_at >= $1 AND created_at < $2) OR (paid_at >= $1 AND paid_at < $2)) AND currency IN ('LRD','USD') GROUP BY 1 ORDER BY 2 DESC`, p0);
  const [a, b] = [await p2gKpis(agency, P.from, P.to, cur), await p2gKpis(agency, P.prevFrom, P.prevTo, cur)];
  const late = v => (v == null ? null : Math.round(n(v) * 10) / 10);
  return {
    currency: cur,
    tiles: [
      tile('issued', 'Bills issued', money(a.issued), money(b.issued), 'money', 'up', { sub: `${a.issued_n} bills` }),
      tile('collected', 'Collected', money(a.collected), money(b.collected), 'money', 'up', { sub: `${a.collected_n} payments` }),
      tile('outstanding', 'Outstanding', money(a.outstanding), money(b.outstanding), 'money', 'down', { sub: `${a.outstanding_n} bills issued in the period, unpaid` }),
      tile('rate', 'Collection rate', pct(a.issued_paid_n, a.issued_n), pct(b.issued_paid_n, b.issued_n), 'pct', 'up', { sub: 'bills issued in the period that are paid' }),
      tile('onTime', 'Paid on time', pct(a.on_time_n, a.due_n), pct(b.on_time_n, b.due_n), 'pct', 'up', { sub: a.due_n ? `${a.on_time_n} of ${a.due_n} with a due date` : 'no paid bills with a due date' }),
      tile('daysLate', 'Average days late', late(a.days_late), late(b.days_late), 'days', 'down', { sub: 'late payments only' }),
    ],
    split: await splitTotals(agency, P.from, P.to, cur),
    splitPrev: await splitTotals(agency, P.prevFrom, P.prevTo, cur),
    charts: await p2gCharts(agency, P, cur),
  };
}

// Treasury: what arrived under each split rule, the split totals, and the reconciliation gaps (each collecting agency, read-only).
const recCache = new Map();
async function treasury(P, cur) {
  const p = [P.from, P.to, cur];
  const { rows: byRule } = await db.query(
    `SELECT a.code AS agency, sv.code AS service, s.rule_version, COUNT(*)::int AS payments, SUM(s.gross) AS gross, SUM(s.treasury_share) AS treasury,
            SUM(s.agency_share) AS agency_share, SUM(s.partner_share) AS partner_share
       FROM split_record s JOIN service sv ON sv.id = s.service_id JOIN agency a ON a.id = s.agency_id
      WHERE s.currency = $3 AND s.committed_at >= $1 AND s.committed_at < $2
      GROUP BY 1, 2, 3 ORDER BY 5 DESC`, p);
  const rep = require('../p2g/reports');
  const { rows: agencies } = await db.query('SELECT * FROM agency WHERE collection_dfsp_id IS NOT NULL ORDER BY id');
  const gaps = [];
  const q = { from: new Date(P.from).toISOString(), to: new Date(P.to).toISOString() };
  for (const ag of agencies) {
    const key = `${ag.id}|${q.from}|${q.to}`;
    let r = recCache.get(key);
    if (!r || Date.now() - r.at > 60000) {
      try { r = { at: Date.now(), v: await rep.reconcile(q, ag) }; } catch (e) { r = { at: Date.now(), error: e.message }; }
      recCache.set(key, r);
    }
    if (r.error) { gaps.push({ agency: ag.code, issue: 'Reconciliation could not run', detail: r.error.slice(0, 200) }); continue; }
    for (const d of r.v.differences) if (!d.currency || d.currency === cur) gaps.push({ agency: ag.code, currency: d.currency || null, issue: d.issue, reference: d.reference, transferId: d.transferId,
      portalAmount: d.portalAmount || null, hubAmount: d.hubAmount || null,
      kind: /not recorded by the collection service/.test(d.issue) ? 'MISSING_CREDIT' : /no committed transfer/.test(d.issue) ? 'NO_SWITCH_TRANSFER' : 'AMOUNT_DIFFERS' });
  }
  return {
    byRule: byRule.map(r => ({ agency: r.agency, service: r.service, ruleVersion: r.rule_version, payments: r.payments, gross: money(r.gross),
      treasury: money(r.treasury), agencyShare: money(r.agency_share), partnerShare: money(r.partner_share) })),
    split: await splitTotals(null, P.from, P.to, cur),
    gaps,
    missingCredits: gaps.filter(g => g.kind === 'MISSING_CREDIT').length,
  };
}

async function adminExtras(P) {
  const p = [P.from, P.to];
  const { rows: channels } = await db.query(
    `SELECT COALESCE(c.channel, 'Not recorded') AS label, COUNT(*)::int AS value
       FROM payment_obligation o LEFT JOIN payment_channel c ON c.transfer_id = o.transfer_id::text
      WHERE o.status = 'PAID' AND o.paid_at >= $1 AND o.paid_at < $2 GROUP BY 1 ORDER BY 2 DESC`, p);
  const { rows: notes } = await db.query(
    `SELECT channel, status, COUNT(*)::int AS value FROM message WHERE created_at >= $1 AND created_at < $2 GROUP BY 1, 2 ORDER BY 1, 2`, p);
  const { rows: fails } = await db.query(
    `SELECT COALESCE(r.error_code, 'none') AS code, MAX(r.error_reason) AS reason, COUNT(*)::int AS count, 'G2P' AS flow
       FROM batch_record r JOIN batch b ON b.id = r.batch_id
      WHERE r.status = 'FAILED' AND COALESCE(r.completed_at, b.execution_finished_at, r.created_at) >= $1
        AND COALESCE(r.completed_at, b.execution_finished_at, r.created_at) < $2 GROUP BY 1 ORDER BY 3 DESC`, p);
  return { channels, notifications: notes, failuresByCode: fails };
}

async function forUser(user, q) {
  const P = await period(q);
  const out = { role: user.role, period: { kind: P.kind, label: P.label, from: P.from, to: P.to, prevFrom: P.prevFrom, prevTo: P.prevTo, tz: P.tz, bucket: P.bucket } };
  if (user.role === 'MAKER') out.maker = await makerDashboard(user, P, q);
  else if (user.role === 'CHECKER') out.checker = await checkerDashboard(user, P);
  else if (user.role === 'REVENUE_ADMIN') out.lra = await lraDashboard(user, P, q);
  else if (user.role === 'ADMIN') {
    const section = q.section || 'overview';
    if (section === 'overview' || section === 'g2p') { out.maker = await makerDashboard(user, P, q); out.checker = await checkerDashboard(user, P); }
    if (section === 'overview' || section === 'p2g') out.lra = await lraDashboard(user, P, q);
    if (section === 'overview' || section === 'treasury') out.treasury = await treasury(P, out.lra?.currency || (CURRENCIES.includes(q.currency) ? q.currency : 'USD'));
    if (section === 'overview' || section === 'audit') out.audit = await adminExtras(P);
  } else throw new HttpError(403, 'No dashboard for this role');
  out.empty = isEmpty(out);
  return out;
}

function isEmpty(o) {
  const t = [o.maker, o.checker, o.lra].filter(Boolean).flatMap(x => x.tiles).filter(t => t.key !== 'drafts' && t.key !== 'waiting');
  const any = t.some(x => x.value != null && Number(x.value) !== 0);
  return !any && !(o.treasury?.byRule.length) && !(o.audit?.channels.length);
}

module.exports = { period, forUser, CURRENCIES, splitTotals, p2gKpis, g2pKpis,
  buckets, bucketSql, fill, tile, where, scopeOf, money, pct, n, pickCurrency, g2pCharts, checkerDashboard, makerDashboard };
