// G2P dashboard, disbursement report, reconciliation, settlement summary, audit (G2P-12, 14-17).
const PDFDocument = require('pdfkit');
const db = require('../db');
const ml = require('../mojaloop');
const { D, fmt } = require('../money');
const { toCsv } = require('../util/csv');

async function records(batchId) {
  const { rows } = await db.query('SELECT * FROM batch_record WHERE batch_id=$1 ORDER BY row_no, id', [batchId]);
  return rows;
}

// G2P-12: counts and values by status and by payee DFSP; totals derived from the record table.
async function dashboard(batchId) {
  const rs = await records(batchId);
  const byStatus = {}, byDfsp = {};
  let total = { count: 0, value: {} };
  for (const r of rs) {
    const amt = r.amount || '0';
    const s = (byStatus[r.status] ||= { count: 0, value: {} });
    s.count++;
    if (r.currency && r.amount) s.value[r.currency] = fmt(D(s.value[r.currency] || 0).plus(amt));
    const dfsp = r.resolved_dfsp_id || r.payee_dfsp_id || '(none)';
    const d = (byDfsp[dfsp] ||= { count: 0, completed: 0, failed: 0, value: {}, completedValue: {} });
    d.count++;
    if (r.status === 'COMPLETED') { d.completed++; d.completedValue[r.currency] = fmt(D(d.completedValue[r.currency] || 0).plus(amt)); }
    if (r.status === 'FAILED') d.failed++;
    if (r.currency && r.amount) d.value[r.currency] = fmt(D(d.value[r.currency] || 0).plus(amt));
    total.count++;
    if (r.currency && r.amount) total.value[r.currency] = fmt(D(total.value[r.currency] || 0).plus(amt));
  }
  const done = rs.filter(r => ['COMPLETED', 'FAILED', 'REJECTED_AT_VALIDATION'].includes(r.status)).length;
  return { total, byStatus, byDfsp, progressPct: rs.length ? Math.round((done / rs.length) * 100) : 0 };
}

const REPORT_COLS = [
  ['row_no', 'Row'], ['beneficiary_name', 'Beneficiary'], ['beneficiary_id', 'Beneficiary ID'], ['id_type', 'ID type'],
  ['id_value', 'Identifier'], ['payee_dfsp', 'Payee DFSP'], ['amount', 'Amount'], ['currency', 'Currency'],
  ['transfer_id', 'Transfer ID'], ['status', 'Status'], ['error_code', 'Error code'], ['error_reason', 'Error reason'],
  ['completed_at', 'Completed at'],
];

function reportRows(rs) {
  return rs.map(r => ({
    ...r, payee_dfsp: r.resolved_dfsp_id || r.payee_dfsp_id,
    amount: r.amount ?? r.raw?.amount ?? '',
    error_reason: r.status === 'REJECTED_AT_VALIDATION' ? (r.validation_errors || []).join('; ') : r.error_reason,
    completed_at: r.completed_at ? new Date(r.completed_at).toISOString() : '',
  }));
}

async function disbursementCsv(batchId) {
  return toCsv(reportRows(await records(batchId)), REPORT_COLS);
}

async function disbursementPdf(batch, res) {
  const rs = reportRows(await records(batch.id));
  const dash = await dashboard(batch.id);
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30 });
  doc.pipe(res);
  doc.fontSize(16).text(`Disbursement report: batch ${batch.id}`, { continued: false });
  doc.fontSize(10).fillColor('#444')
    .text(`${batch.agency_name} (${batch.agency_code}) | ${batch.programme} | ${batch.period} | status ${batch.status}`)
    .text(`Generated ${new Date().toISOString()}`).moveDown(0.5).fillColor('black');
  const st = Object.entries(dash.byStatus).map(([k, v]) => `${k}: ${v.count} (${Object.entries(v.value).map(([c, a]) => `${c} ${a}`).join(', ') || '-'})`).join('   ');
  doc.text(st).moveDown(0.5);
  const cols = [['row_no', 30], ['beneficiary_name', 110], ['id_value', 85], ['payee_dfsp', 65], ['amount', 60], ['currency', 40],
    ['transfer_id', 165], ['status', 95], ['error_reason', 130]];
  const heads = { row_no: 'Row', beneficiary_name: 'Beneficiary', id_value: 'Identifier', payee_dfsp: 'DFSP', amount: 'Amount',
    currency: 'Cur', transfer_id: 'Transfer ID', status: 'Status', error_reason: 'Reason' };
  const drawRow = (vals, bold) => {
    const y = doc.y; let x = 30;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(7);
    let h = 0;
    for (const [k, w] of cols) { const t = String(vals[k] ?? ''); h = Math.max(h, doc.heightOfString(t, { width: w - 4 })); doc.text(t, x, y, { width: w - 4 }); x += w; }
    doc.y = y + h + 3; doc.x = 30;
    if (doc.y > 540) doc.addPage();
  };
  drawRow(heads, true);
  rs.forEach(r => drawRow(r));
  doc.end();
}

// G2P-10: failed records exported in template format for correction.
async function failedCsv(batchId) {
  const rs = (await records(batchId)).filter(r => r.status === 'FAILED');
  return toCsv(rs.map(r => ({ ...r, amount: r.amount, payee_dfsp_id: r.payee_dfsp_id, failure_reason: `${r.error_code}: ${r.error_reason}` })),
    [['row_no', 'row_no'], ['beneficiary_name', 'beneficiary_name'], ['beneficiary_id', 'beneficiary_id'], ['id_type', 'id_type'],
      ['id_value', 'id_value'], ['payee_dfsp_id', 'payee_dfsp_id'], ['amount', 'amount'], ['currency', 'currency'],
      ['description', 'description'], ['failure_reason', 'failure_reason']]);
}

// G2P-15: submitted = completed + failed + rejected at validation (+ in progress), and completed value = switch committed value.
async function reconcile(batchId) {
  const rs = await records(batchId);
  const count = s => rs.filter(r => r.status === s).length;
  const counts = { submitted: rs.length, completed: count('COMPLETED'), failed: count('FAILED'),
    rejectedAtValidation: count('REJECTED_AT_VALIDATION'), inProgress: count('IN_PROGRESS') + count('VALIDATED') };
  const countsBalance = counts.submitted === counts.completed + counts.failed + counts.rejectedAtValidation + counts.inProgress;

  const windows = [...new Set(rs.map(r => r.settlement_window_id).filter(Boolean))];
  const hub = {};
  for (const w of windows) for (const t of await ml.hubTransfers({ windowId: w })) hub[t.transferId] = t;
  // Transfers with no window on our side (e.g. failed per portal) may still exist at the hub: look in open/recent windows too.
  const recent = (await ml.settlementWindows()).slice(0, 3).map(w => w.id).filter(w => !windows.includes(w));
  for (const w of recent) for (const t of await ml.hubTransfers({ windowId: w })) hub[t.transferId] ||= t;

  const differences = [];
  const portalCompleted = {}, hubCommitted = {};
  for (const r of rs) {
    const h = r.transfer_id && hub[r.transfer_id];
    if (r.status === 'COMPLETED') {
      portalCompleted[r.currency] = D(portalCompleted[r.currency] || 0).plus(r.amount);
      if (!h) differences.push({ row: r.row_no, transferId: r.transfer_id, issue: 'Completed in portal but not committed at the switch', portalAmount: fmt(r.amount) });
      else if (!D(h.amount).eq(r.amount)) differences.push({ row: r.row_no, transferId: r.transfer_id, issue: 'Amount differs', portalAmount: fmt(r.amount), hubAmount: h.amount });
    } else if (h) {
      differences.push({ row: r.row_no, transferId: r.transfer_id, issue: `Committed at the switch but ${r.status} in portal`, hubAmount: h.amount });
    }
    if (h) hubCommitted[h.currency] = D(hubCommitted[h.currency] || 0).plus(h.amount);
  }
  const values = [...new Set([...Object.keys(portalCompleted), ...Object.keys(hubCommitted)])].map(c => ({
    currency: c, portalCompleted: fmt(portalCompleted[c] || 0), hubCommitted: fmt(hubCommitted[c] || 0),
    difference: fmt(D(portalCompleted[c] || 0).minus(hubCommitted[c] || 0)) }));
  return { counts, countsBalance, values, differences, matched: countsBalance && !differences.length && values.every(v => v.difference === '0.00') };
}

// G2P-16: per payee DFSP for a settlement window, portal figures vs the hub's committed transfers from the payer DFSP.
async function settlementSummary({ windowId, payerFsp, agencyId }) {
  const p = [windowId, payerFsp];
  let agencyCond = '';
  if (agencyId) { p.push(agencyId); agencyCond = `AND b.agency_id = $${p.length}`; }
  const { rows } = await db.query(
    `SELECT r.resolved_dfsp_id AS dfsp, r.currency, COUNT(*)::int AS n, SUM(r.amount) AS v, array_agg(r.transfer_id) AS ids
       FROM batch_record r JOIN batch b ON b.id=r.batch_id JOIN agency a ON a.id=b.agency_id
      WHERE r.status='COMPLETED' AND r.settlement_window_id=$1 AND a.payer_dfsp_id=$2 ${agencyCond}
      GROUP BY r.resolved_dfsp_id, r.currency ORDER BY 1,2`, p);
  const portalIds = new Set(rows.flatMap(r => r.ids));
  let hubList = (await ml.hubTransfers({ windowId })).filter(t => t.payerFsp === payerFsp);
  if (agencyId) hubList = hubList.filter(t => portalIds.has(t.transferId)); // agency users only see their own transfers
  const hub = {};
  for (const t of hubList) {
    const k = `${t.payeeFsp}|${t.currency}`;
    const h = (hub[k] ||= { n: 0, v: D(0) }); h.n++; h.v = h.v.plus(t.amount);
  }
  const keys = new Set([...rows.map(r => `${r.dfsp}|${r.currency}`), ...Object.keys(hub)]);
  const lines = [...keys].sort().map(k => {
    const [dfsp, currency] = k.split('|');
    const pr = rows.find(r => r.dfsp === dfsp && r.currency === currency);
    const h = hub[k];
    const line = { payeeDfsp: dfsp, currency, portalCount: pr?.n || 0, portalValue: fmt(pr?.v || 0), hubCount: h?.n || 0, hubValue: fmt(h?.v || 0) };
    line.matches = line.portalCount === line.hubCount && line.portalValue === line.hubValue;
    return line;
  });
  const hubReport = await ml.settlementReport(windowId);
  return { windowId, payerFsp, lines, matched: lines.every(l => l.matches), hubReport };
}

async function auditTrail(entity, id) {
  const { rows } = await db.query('SELECT actor, action, details, at FROM audit_log WHERE entity=$1 AND entity_id=$2 ORDER BY id', [entity, String(id)]);
  return rows;
}

async function notifications(batchId) {
  const { rows } = await db.query(
    `SELECT n.* FROM notification n JOIN batch_record r ON r.transfer_id = n.transfer_id WHERE r.batch_id=$1 ORDER BY n.id`, [batchId]);
  return rows;
}

module.exports = { dashboard, records, disbursementCsv, disbursementPdf, failedCsv, reconcile, settlementSummary, auditTrail, notifications };
