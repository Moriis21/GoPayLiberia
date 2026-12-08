// Downloadable reports (REPORTS_ENABLED): CSV, branded PDF and XLSX for the same rows. Read-only queries over the existing
// tables; each role gets only its own reports and its own agency (an administrator sees every agency).
const path = require('path');
const fs = require('fs');
const db = require('../db');
const { D, fmt } = require('../money');
const { HttpError } = require('../errors');
const { toCsv } = require('../util/csv');
const { dateTime, dayLabel, tz } = require('../util/time');
const { period } = require('./service');

const ROLES = {
  'g2p-batches': ['MAKER', 'CHECKER', 'ADMIN'],
  'g2p-records': ['MAKER', 'CHECKER', 'ADMIN'],
  approvals: ['MAKER', 'CHECKER', 'ADMIN'],
  'p2g-collections': ['REVENUE_ADMIN', 'ADMIN'],
  outstanding: ['REVENUE_ADMIN', 'ADMIN'],
  'split-by-rule': ['REVENUE_ADMIN', 'ADMIN'],
  reconciliation: ['REVENUE_ADMIN', 'ADMIN'],
  users: ['ADMIN'],
  'report-downloads': ['REVENUE_ADMIN', 'ADMIN'],
};
// Reports that belong to the page dashboards: offered only when PAGE_DASHBOARDS_ENABLED is true.
const PAGE_ONLY = new Set(['users', 'report-downloads']);
const pageOn = () => String(process.env.PAGE_DASHBOARDS_ENABLED ?? 'false').trim().toLowerCase() === 'true';
const offered = k => !PAGE_ONLY.has(k) || pageOn();
const TITLES = {
  'g2p-batches': 'G2P batch summary', 'g2p-records': 'G2P record detail', approvals: 'Approvals log',
  'p2g-collections': 'P2G collections', outstanding: 'Outstanding bills', 'split-by-rule': 'Revenue split by rule', reconciliation: 'Reconciliation',
  users: 'Users and sign-ins', 'report-downloads': 'Report downloads',
};
const reportsFor = role => Object.keys(ROLES).filter(k => offered(k) && ROLES[k].includes(role)).map(k => ({ key: k, title: TITLES[k] }));

// Columns: [key, header, kind]; kind money columns are totalled per currency.
const COLS = {
  'g2p-batches': [['id', 'Batch', 'int'], ['agency', 'Agency'], ['programme', 'Programme'], ['period', 'Period'], ['source', 'Source'], ['status', 'Status'],
    ['records', 'Records', 'int'], ['currency', 'Currency'], ['total', 'Total', 'money'], ['paid_count', 'Paid', 'int'], ['paid', 'Paid amount', 'money'],
    ['failed_count', 'Failed', 'int'], ['created_by', 'Created by'], ['created_at', 'Created', 'time'], ['decided_by', 'Decided by']],
  'g2p-records': [['batch_id', 'Batch', 'int'], ['row_no', 'Row', 'int'], ['beneficiary_name', 'Beneficiary'], ['beneficiary_id', 'Beneficiary ID'],
    ['id_value', 'Identifier'], ['payee_dfsp_id', 'Payee DFSP'], ['currency', 'Currency'], ['amount', 'Amount', 'money'], ['status', 'Status'],
    ['error_code', 'Error code'], ['error_reason', 'Reason'], ['transfer_id', 'Transfer ID'], ['completed_at', 'Completed', 'time']],
  approvals: [['at', 'Time', 'time'], ['action', 'Action'], ['actor', 'By'], ['batch_id', 'Batch', 'int'], ['agency', 'Agency'], ['programme', 'Programme'],
    ['source', 'Source'], ['detail', 'Reason or detail']],
  'p2g-collections': [['paid_at', 'Paid', 'time'], ['reference', 'Reference'], ['taxpayer', 'Taxpayer'], ['service', 'Service'], ['currency', 'Currency'],
    ['amount', 'Amount', 'money'], ['channel', 'Channel'], ['receipt_no', 'Receipt'], ['transfer_id', 'Transfer ID']],
  outstanding: [['reference', 'Reference'], ['taxpayer', 'Taxpayer'], ['service', 'Service'], ['currency', 'Currency'], ['amount', 'Amount due', 'money'],
    ['issued', 'Issued', 'time'], ['due_date', 'Due date', 'date'], ['days_overdue', 'Days overdue', 'int'], ['risk', 'Risk']],
  'split-by-rule': [['service', 'Service'], ['rule_version', 'Rule version', 'int'], ['currency', 'Currency'], ['payments', 'Payments', 'int'],
    ['gross', 'G gross', 'money'], ['agency_share', 'A agency', 'money'], ['partner_share', 'B partner', 'money'], ['net_government', 'C net to government', 'money'],
    ['hub_fee', 'Hub fee', 'money'], ['dfsp_fee', 'DFSP fee', 'money'], ['treasury_share', 'N treasury', 'money']],
  reconciliation: [['agency', 'Agency'], ['kind', 'Line'], ['currency', 'Currency'], ['reference', 'Reference'], ['issue', 'Issue or check'],
    ['portal', 'GoPay', 'money'], ['hub', 'Switch', 'money'], ['difference', 'Difference', 'money'], ['transfer_id', 'Transfer ID']],
  users: [['username', 'Username'], ['full_name', 'Name'], ['role', 'Role'], ['agency', 'Agency'], ['status', 'Status'], ['created_at', 'Created', 'time'],
    ['logins', 'Sign-ins in period', 'int'], ['failed_logins', 'Failed sign-ins in period', 'int'], ['last_login', 'Last sign-in', 'time']],
  'report-downloads': [['at', 'Time', 'time'], ['actor', 'By'], ['agency', 'Agency'], ['report', 'Report'], ['format', 'Format'], ['rows', 'Rows', 'int'], ['filters', 'Filters']],
};

const scope = (user, q) => (user.role === 'ADMIN' ? (q.agencyId ? Number(q.agencyId) : null) : Number(user.agencyId));
function where(col, agency, p) { if (agency == null) return 'TRUE'; p.push(agency); return `${col} = $${p.length}`; }
const cur = q => (['LRD', 'USD'].includes(String(q.currency || '').toUpperCase()) ? String(q.currency).toUpperCase() : null);
function curWhere(col, q, p) { const c = cur(q); if (!c) return 'TRUE'; p.push(c); return `${col} = $${p.length}`; }

async function rowsFor(key, user, q, P) {
  const ag = scope(user, q);
  const p = [P.from, P.to];
  if (key === 'g2p-batches') {
    const w = where('b.agency_id', ag, p);
    const st = q.status ? (p.push(String(q.status)), `b.status = $${p.length}`) : 'TRUE';
    const { rows } = await db.query(
      `SELECT b.id, a.code AS agency, b.programme, b.period, b.source, b.status, b.created_by, b.created_at, b.decided_by, r.currency,
              COUNT(r.id) FILTER (WHERE r.status <> 'REJECTED_AT_VALIDATION')::int AS records,
              COALESCE(SUM(r.amount) FILTER (WHERE r.status <> 'REJECTED_AT_VALIDATION'), 0) AS total,
              COUNT(r.id) FILTER (WHERE r.status = 'COMPLETED')::int AS paid_count,
              COALESCE(SUM(r.amount) FILTER (WHERE r.status = 'COMPLETED'), 0) AS paid,
              COUNT(r.id) FILTER (WHERE r.status = 'FAILED')::int AS failed_count
         FROM batch b JOIN agency a ON a.id = b.agency_id LEFT JOIN batch_record r ON r.batch_id = b.id AND r.currency IN ('LRD','USD')
        WHERE ${w} AND ${st} AND b.created_at >= $1 AND b.created_at < $2
        GROUP BY b.id, a.code, r.currency ORDER BY b.id DESC, r.currency`, p);
    return rows;
  }
  if (key === 'g2p-records') {
    const w = where('b.agency_id', ag, p);
    const bt = q.batchId ? (p.push(Number(q.batchId)), `b.id = $${p.length}`) : 'b.created_at >= $1 AND b.created_at < $2';
    const st = q.status ? (p.push(String(q.status)), `r.status = $${p.length}`) : 'TRUE';
    const c = curWhere('r.currency', q, p);
    const { rows } = await db.query(
      `SELECT r.batch_id, r.row_no, r.beneficiary_name, r.beneficiary_id, r.id_value, r.payee_dfsp_id, r.currency, r.amount, r.status,
              r.error_code, r.error_reason, r.transfer_id, r.completed_at
         FROM batch_record r JOIN batch b ON b.id = r.batch_id
        WHERE ${w} AND ${bt} AND ${st} AND ${c} AND ($1::timestamptz IS NOT NULL) AND ($2::timestamptz IS NOT NULL)
        ORDER BY r.batch_id DESC, r.row_no LIMIT 20000`, p);
    return rows;
  }
  if (key === 'approvals') {
    const w = where('b.agency_id', ag, p);
    const { rows } = await db.query(
      `SELECT l.at, l.action, l.actor, b.id AS batch_id, a.code AS agency, b.programme, b.source,
              COALESCE(l.details->>'reason', CASE WHEN l.action = 'REJECTED' THEN b.reject_reason END, '') AS detail
         FROM audit_log l JOIN batch b ON l.entity = 'batch' AND l.entity_id = b.id::text JOIN agency a ON a.id = b.agency_id
        WHERE ${w} AND l.action IN ('UPLOADED', 'CREATED_IN_PORTAL', 'SUBMITTED', 'APPROVED', 'REJECTED') AND l.at >= $1 AND l.at < $2
        ORDER BY l.at DESC LIMIT 20000`, p);
    return rows;
  }
  if (key === 'p2g-collections') {
    const w = where('o.agency_id', ag, p);
    const c = curWhere('o.currency', q, p);
    const sv = q.serviceId ? (p.push(Number(q.serviceId)), `o.service_id = $${p.length}`) : 'TRUE';
    const { rows } = await db.query(
      `SELECT o.paid_at, o.reference, o.taxpayer_name AS taxpayer, s.code AS service, o.currency, o.amount_due AS amount,
              COALESCE(pc.channel, 'Not recorded') AS channel, rc.receipt_no, o.transfer_id
         FROM payment_obligation o JOIN service s ON s.id = o.service_id
         LEFT JOIN payment_channel pc ON pc.transfer_id = o.transfer_id::text
         LEFT JOIN receipt rc ON rc.reference = o.reference AND rc.party = 'CITIZEN'
        WHERE ${w} AND ${c} AND ${sv} AND o.status = 'PAID' AND o.paid_at >= $1 AND o.paid_at < $2 ORDER BY o.paid_at DESC LIMIT 20000`, p);
    return rows;
  }
  if (key === 'outstanding') {
    const w = where('o.agency_id', ag, p);
    const c = curWhere('o.currency', q, p);
    const sv = q.serviceId ? (p.push(Number(q.serviceId)), `o.service_id = $${p.length}`) : 'TRUE';
    p.push(tz());
    const { rows } = await db.query(
      `SELECT o.reference, o.taxpayer_name AS taxpayer, s.code AS service, o.currency, o.amount_due AS amount, o.created_at AS issued,
              o.due_date::text AS due_date, GREATEST((now() AT TIME ZONE $${p.length})::date - o.due_date, 0) AS days_overdue
         FROM payment_obligation o JOIN service s ON s.id = o.service_id
        WHERE ${w} AND ${c} AND ${sv} AND o.status = 'UNPAID' AND o.created_at >= $1 AND o.created_at < $2
        ORDER BY o.due_date NULLS LAST, o.created_at LIMIT 20000`, p);
    return rows.map(r => ({ ...r, days_overdue: r.due_date ? Number(r.days_overdue) : '',
      risk: !r.due_date ? 'No due date' : r.days_overdue > 30 ? 'High' : r.days_overdue > 0 ? 'Medium' : 'Low' }));
  }
  if (key === 'split-by-rule') {
    const w = where('s.agency_id', ag, p);
    const c = curWhere('s.currency', q, p);
    const { rows } = await db.query(
      `SELECT sv.code AS service, s.rule_version, s.currency, COUNT(*)::int AS payments, SUM(s.gross) AS gross, SUM(s.agency_share) AS agency_share,
              SUM(s.partner_share) AS partner_share, SUM(s.net_government) AS net_government, SUM(s.hub_fee) AS hub_fee, SUM(s.dfsp_fee) AS dfsp_fee,
              SUM(s.treasury_share) AS treasury_share
         FROM split_record s JOIN service sv ON sv.id = s.service_id
        WHERE ${w} AND ${c} AND s.committed_at >= $1 AND s.committed_at < $2 GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`, p);
    return rows;
  }
  if (key === 'reconciliation') {
    const rep = require('../p2g/reports');
    const pa = []; const w = where('id', ag, pa);
    const { rows: agencies } = await db.query(`SELECT * FROM agency WHERE collection_dfsp_id IS NOT NULL AND ${w} ORDER BY id`, pa);
    const out = [];
    for (const a of agencies) {
      const r = await rep.reconcile({ from: new Date(P.from).toISOString(), to: new Date(P.to).toISOString() }, a);
      for (const l of r.lines) {
        if (cur(q) && l.currency !== cur(q)) continue;
        out.push({ agency: a.code, kind: 'Totals', currency: l.currency, issue: 'Total G against committed transfers at the switch', portal: l.totalG,
          hub: l.hubCommitted, difference: l.differenceVsHub });
        out.push({ agency: a.code, kind: 'Totals', currency: l.currency, issue: 'Distributions plus fees against G', portal: l.distributionsPlusFees,
          hub: l.totalG, difference: l.differenceVsG });
      }
      for (const d of r.differences) if (!cur(q) || !d.currency || d.currency === cur(q)) out.push({ agency: a.code, kind: 'Difference', currency: d.currency || '', reference: d.reference, issue: d.issue,
        portal: d.portalAmount ?? '', hub: d.hubAmount ?? '', difference: '', transfer_id: d.transferId });
      if (!r.lines.length && !r.differences.length) out.push({ agency: a.code, kind: 'Totals', issue: 'No collections in this period' });
    }
    return out;
  }
  if (key === 'users') {
    const { rows } = await db.query(
      `SELECT u.username, u.full_name, u.role, COALESCE(a.code, 'Hub operator') AS agency, CASE WHEN u.active THEN 'Active' ELSE 'Disabled' END AS status, u.created_at,
              COUNT(l.id) FILTER (WHERE l.action = 'LOGIN_SUCCESS' AND l.at >= $1 AND l.at < $2)::int AS logins,
              COUNT(l.id) FILTER (WHERE l.action = 'LOGIN_FAILED' AND l.at >= $1 AND l.at < $2)::int AS failed_logins,
              MAX(l.at) FILTER (WHERE l.action = 'LOGIN_SUCCESS') AS last_login
         FROM app_user u LEFT JOIN agency a ON a.id = u.agency_id LEFT JOIN activity_log l ON l.actor = u.username AND l.category = 'login'
        GROUP BY u.id, a.code ORDER BY u.username`, p);
    return rows;
  }
  if (key === 'report-downloads') {
    const w = where('u.agency_id', ag, p);
    const { rows } = await db.query(
      `SELECT a.at, a.actor, COALESCE(ag.code, '') AS agency, a.entity_id AS report, upper(a.details->>'format') AS format, (a.details->>'rows')::int AS rows,
              COALESCE((SELECT string_agg(key || '=' || value, ' ') FROM jsonb_each_text(a.details->'filters')), '') AS filters
         FROM audit_log a LEFT JOIN app_user u ON u.username = a.actor LEFT JOIN agency ag ON ag.id = u.agency_id
        WHERE a.action = 'REPORT_DOWNLOADED' AND ${w} AND a.at >= $1 AND a.at < $2 ORDER BY a.at DESC LIMIT 20000`, p);
    return rows.map(r => ({ ...r, report: TITLES[r.report] || (r.report === 'audit-log' ? 'Audit log' : r.report) }));
  }
  throw new HttpError(404, 'Unknown report');
}

// Totals of the money columns per currency (rows without a currency are not totalled).
function totals(key, rows) {
  const money = COLS[key].filter(c => c[2] === 'money').map(c => c[0]);
  if (!money.length || key === 'reconciliation') return [];
  const by = {};
  for (const r of rows) {
    if (!r.currency) continue;
    const t = (by[r.currency] ||= { count: 0, ...Object.fromEntries(money.map(m => [m, D(0)])) });
    t.count++;
    for (const m of money) if (r[m] !== null && r[m] !== undefined && r[m] !== '') t[m] = t[m].plus(r[m]);
  }
  return Object.entries(by).sort().map(([c, t]) => ({ currency: c, count: t.count, ...Object.fromEntries(money.map(m => [m, fmt(t[m])])) }));
}

function display(v, kind) {
  if (v === null || v === undefined || v === '') return '';
  if (kind === 'money') return Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (kind === 'time') return dateTime(v);
  if (kind === 'date') return dayLabel(v);
  return String(v);
}

async function build(key, user, q) {
  if (!ROLES[key] || !offered(key)) throw new HttpError(404, 'Unknown report');
  if (!ROLES[key].includes(user.role)) throw new HttpError(403, 'This report is not available for your role');
  const P = await period(q);
  const rows = await rowsFor(key, user, q, P);
  const ag = scope(user, q);
  let agencyName = 'All agencies';
  if (ag != null) agencyName = (await db.query('SELECT name FROM agency WHERE id=$1', [ag])).rows[0]?.name || 'Agency';
  return { key, title: TITLES[key], cols: COLS[key], rows, totals: totals(key, rows), agency: agencyName,
    period: { label: P.label, from: P.from, to: P.to, text: `${dayLabel(P.from)} to ${dayLabel(new Date(new Date(P.to).getTime() - 1000))} (${P.tz})` },
    generatedBy: user.fullName ? `${user.fullName}, ${user.username}` : user.username, generatedAt: new Date() };
}

function csv(r) {
  const cols = r.cols.map(([k, h, kind]) => [k, h, kind]);
  const rows = r.rows.map(x => Object.fromEntries(cols.map(([k, , kind]) => [k, kind === 'money' && x[k] !== '' && x[k] != null ? fmt(x[k])
    : kind === 'time' && x[k] ? new Date(x[k]).toISOString() : x[k]])));
  for (const t of r.totals) rows.push({ [cols[0][0]]: `Total ${t.currency}`, currency: t.currency, ...Object.fromEntries(cols.filter(c => c[2] === 'money').map(c => [c[0], t[c[0]]])) });
  return toCsv(rows, cols);
}

async function xlsx(r) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'GoPay Liberia'; wb.created = r.generatedAt;
  const ws = wb.addWorksheet(r.title.slice(0, 31));
  ws.addRow([`GoPay Liberia: ${r.title}`]).font = { bold: true, size: 14, color: { argb: 'FF001346' } };
  ws.addRow([r.agency]);
  ws.addRow([`Period: ${r.period.label}, ${r.period.text}`]);
  ws.addRow([`Generated by ${r.generatedBy} on ${dateTime(r.generatedAt)}`]);
  ws.addRow([]);
  const head = ws.addRow(r.cols.map(c => c[1]));
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF035AE8' } }; });
  const val = (v, kind) => (v === null || v === undefined || v === '' ? null : kind === 'money' ? Number(v) : kind === 'int' ? Number(v)
    : kind === 'time' ? dateTime(v) : kind === 'date' ? dayLabel(v) : String(v));
  for (const x of r.rows) ws.addRow(r.cols.map(([k, , kind]) => val(x[k], kind)));
  for (const t of r.totals) {
    const row = ws.addRow(r.cols.map(([k, , kind], i) => (i === 0 ? `Total ${t.currency}` : k === 'currency' ? t.currency : kind === 'money' ? Number(t[k]) : null)));
    row.font = { bold: true };
  }
  r.cols.forEach(([, h, kind], i) => {
    const col = ws.getColumn(i + 1);
    col.width = Math.min(40, Math.max(10, h.length + 2, ...r.rows.slice(0, 200).map(x => String(display(x[r.cols[i][0]], kind)).length + 2)));
    if (kind === 'money') col.numFmt = '#,##0.00';
  });
  ws.views = [{ state: 'frozen', ySplit: 6 }];
  return wb.xlsx.writeBuffer();
}

const NAVY = '#001346', BLUE = '#035AE8', MUTED = '#5B6B80', LINE = '#E3E8EF';
function fonts(doc) {
  const dir = path.join(__dirname, '..', '..', 'node_modules', '@fontsource', 'figtree', 'files');
  try {
    doc.registerFont('Body', path.join(dir, 'figtree-latin-400-normal.woff'));
    doc.registerFont('Bold', path.join(dir, 'figtree-latin-700-normal.woff'));
    doc.font('Body');
  } catch { doc.registerFont('Body', 'Helvetica'); doc.registerFont('Bold', 'Helvetica-Bold'); }
}

function pdf(r) {
  const PDFDocument = require('pdfkit');
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, bufferPages: true, info: { Title: `GoPay Liberia ${r.title}`, Author: 'GoPay Liberia' } });
  fonts(doc);
  const chunks = [];
  doc.on('data', c => chunks.push(c));
  const done = new Promise(res => doc.on('end', () => res(Buffer.concat(chunks))));
  const L = 36, R = doc.page.width - 36, W = R - L;
  const logo = path.join(__dirname, '..', '..', 'docs', 'brand', 'GoPay Logo Small.png');
  const header = first => {
    if (fs.existsSync(logo)) doc.image(logo, L, 26, { height: first ? 34 : 22 });
    doc.font('Bold').fontSize(first ? 16 : 11).fillColor(BLUE).text(r.title, L + 140, first ? 26 : 28, { width: W - 140, align: 'right' });
    doc.font('Body').fontSize(9).fillColor(NAVY).text(r.agency, L + 140, first ? 46 : 42, { width: W - 140, align: 'right' });
    if (first) {
      doc.fontSize(8.5).fillColor(MUTED)
        .text(`Period: ${r.period.label}, ${r.period.text}`, L, 72)
        .text(`Generated by ${r.generatedBy} on ${dateTime(r.generatedAt)}`, L, 84);
    }
    doc.moveTo(L, first ? 100 : 58).lineTo(R, first ? 100 : 58).lineWidth(1).strokeColor(NAVY).stroke();
    return first ? 108 : 64;
  };
  // Column widths in proportion to the content, within the page.
  const sample = r.rows.slice(0, 300);
  const want = r.cols.map(([k, h, kind]) => Math.min(kind === 'money' ? 70 : 150, Math.max(30, h.length * 5.2,
    ...sample.map(x => String(display(x[k], kind)).length * 4.6))));
  const scale = W / want.reduce((a, b) => a + b, 0);
  const widths = want.map(w => w * scale);
  const xs = widths.reduce((a, w, i) => (a.push(i ? a[i - 1] + widths[i - 1] : L), a), []);
  const rowH = 15;
  let y = header(true);
  const thead = () => {
    doc.rect(L, y, W, rowH + 2).fill(BLUE);
    doc.font('Bold').fontSize(7.5).fillColor('#FFFFFF');
    r.cols.forEach(([, h, kind], i) => doc.text(h, xs[i] + 3, y + 4.5, { width: widths[i] - 6, align: kind === 'money' || kind === 'int' ? 'right' : 'left', lineBreak: false, ellipsis: true }));
    y += rowH + 2;
  };
  thead();
  const bottom = doc.page.height - 50;
  const line = (cells, bold, shade) => {
    if (y + rowH > bottom) { doc.addPage(); y = header(false); thead(); }
    if (shade) doc.rect(L, y, W, rowH).fill('#F4F6FA');
    doc.font(bold ? 'Bold' : 'Body').fontSize(7.5).fillColor(NAVY);
    r.cols.forEach(([, , kind], i) => doc.text(cells[i], xs[i] + 3, y + 4, { width: widths[i] - 6, align: kind === 'money' || kind === 'int' ? 'right' : 'left', lineBreak: false, ellipsis: true }));
    y += rowH;
    doc.moveTo(L, y).lineTo(R, y).lineWidth(0.4).strokeColor(LINE).stroke();
  };
  if (!r.rows.length) {
    doc.font('Body').fontSize(10).fillColor(MUTED).text('No activity in this period.', L, y + 14);
  }
  r.rows.forEach((x, i) => line(r.cols.map(([k, , kind]) => display(x[k], kind)), false, i % 2 === 1));
  for (const t of r.totals) line(r.cols.map(([k, , kind], i) => (i === 0 ? `Total ${t.currency} (${t.count} rows)` : k === 'currency' ? t.currency : kind === 'money' ? display(t[k], 'money') : '')), true, false);
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.font('Body').fontSize(7.5).fillColor(MUTED)
      .text(`GoPay Liberia · ${r.title} · ${r.agency}`, L, doc.page.height - 30, { width: W / 2, lineBreak: false })
      .text(`Page ${i - range.start + 1} of ${range.count}`, L + W / 2, doc.page.height - 30, { width: W / 2, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}

module.exports = { ROLES, TITLES, COLS, reportsFor, build, csv, xlsx, pdf, rowsFor };
