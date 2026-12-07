// Payroll integrity check (ghost workers), shown to the checker before approval. It FLAGS only: it never blocks,
// edits or pays anything, and Approve and Reject work exactly as before.
//   Layer 1 (always on unless switched off, no switch calls): GoPay's own records of this agency, last 90 days.
//   Layer 2 ("Verify names on the switch"): the existing party lookup per record; the account holder name it returns
//           is compared with the payroll name and saved with the batch.
const db = require('../db');
const ml = require('../mojaloop');
const { audit } = require('../audit');
const { HttpError } = require('../errors');
const { fmt, D } = require('../money');
const { settings } = require('../notify/service');
const { similarity, verdict } = require('./nameMatch');
const svc = require('./service');

const HISTORY_DAYS = 90;
const SPIKE_TIMES = 3;
const SAME_PERSON = 90;   // name similarity at or above this is the same person
const key = r => `${r.id_type || 'MSISDN'}:${String(r.id_value || '').trim()}`;
const norm = t => String(t || '').trim().toLowerCase().replace(/\s+/g, ' ');
const where = (r, batchId) => (r.batch_id === Number(batchId) ? `row ${r.row_no} of this batch` : `batch #${r.batch_id} row ${r.row_no}`);
const money = (cur, v) => `${cur} ${fmt(v)}`;

async function agencySettings(agencyId) {
  const s = await settings(agencyId);
  return { layer1: s.integrity_l1_on !== false, layer2: s.integrity_l2_on !== false };
}

// Records of this batch that would be paid.
async function current(batchId) {
  const { rows } = await db.query(
    `SELECT r.*, b.programme, b.period FROM batch_record r JOIN batch b ON b.id=r.batch_id
      WHERE r.batch_id=$1 AND r.status NOT IN ('REJECTED_AT_VALIDATION','EXCLUDED') ORDER BY r.row_no, r.id`, [batchId]);
  return rows;
}
// The agency's other batches from the last 90 days.
async function history(b) {
  const { rows } = await db.query(
    `SELECT r.id, r.batch_id, r.row_no, r.beneficiary_name, r.beneficiary_id, r.id_type, r.id_value, r.amount, r.currency, r.status,
            b.programme, b.period
       FROM batch_record r JOIN batch b ON b.id=r.batch_id
      WHERE b.agency_id=$1 AND b.id<>$2 AND b.created_at >= now() - ($3 || ' days')::interval
        AND r.status NOT IN ('REJECTED_AT_VALIDATION','EXCLUDED') ORDER BY b.id, r.row_no`, [b.agency_id, b.id, String(HISTORY_DAYS)]);
  return rows;
}

// Layer 1: one entry per flag, each with the row, the reason in plain words and the earlier record it matches.
function layer1(b, recs, hist) {
  const flags = [];
  const add = (r, rule, reason, m) => flags.push({ recordId: r.id, rowNo: r.row_no, name: r.beneficiary_name, rule, reason,
    matchBatchId: m ? m.batch_id : null, matchRowNo: m ? m.row_no : null });
  const all = [...hist, ...recs];
  const byPhone = new Map(), byId = new Map();
  for (const x of all) {
    if (x.id_value) (byPhone.get(key(x)) || byPhone.set(key(x), []).get(key(x))).push(x);
    if (x.beneficiary_id) (byId.get(norm(x.beneficiary_id)) || byId.set(norm(x.beneficiary_id), []).get(norm(x.beneficiary_id))).push(x);
  }
  for (const r of recs) {
    // 1. The same phone number used by a different beneficiary name.
    const other = (byPhone.get(key(r)) || []).find(x => x.id !== r.id && similarity(x.beneficiary_name, r.beneficiary_name) < SAME_PERSON);
    if (other) add(r, 'PHONE_SHARED', `Phone ${r.id_value} is also used by ${other.beneficiary_name} (${where(other, b.id)}).`, other);
    // 2. The same beneficiary ID with a different phone number than before.
    if (r.beneficiary_id) {
      const moved = (byId.get(norm(r.beneficiary_id)) || []).find(x => x.id !== r.id && x.id_value && key(x) !== key(r));
      if (moved) add(r, 'ID_PHONE_CHANGED', `ID ${r.beneficiary_id} was paid on ${moved.id_value} before (${where(moved, b.id)}); this batch uses ${r.id_value}.`, moved);
    }
    // 3. Already paid in the same programme and period in another batch.
    const same = x => x.batch_id !== r.batch_id && ['COMPLETED', 'IN_PROGRESS'].includes(x.status)
      && norm(x.programme) === norm(r.programme) && norm(x.period) === norm(r.period)
      && ((r.beneficiary_id && norm(x.beneficiary_id) === norm(r.beneficiary_id)) || (r.id_value && key(x) === key(r)));
    const paid = hist.find(same);
    if (paid) add(r, 'DOUBLE_PAYMENT', `Already paid ${money(paid.currency, paid.amount)} to ${paid.beneficiary_name} in ${where(paid, b.id)} (${paid.programme}, ${paid.period}). Possible double payment.`, paid);
    // 4. Amount far above this beneficiary's usual amount.
    if (r.amount && r.currency) {
      const before = hist.filter(x => x.status === 'COMPLETED' && x.currency === r.currency && x.amount
        && (r.beneficiary_id ? norm(x.beneficiary_id) === norm(r.beneficiary_id) : key(x) === key(r)));
      if (before.length) {
        const avg = before.reduce((s, x) => s.plus(x.amount), D(0)).div(before.length);
        if (D(r.amount).gt(avg.times(SPIKE_TIMES))) {
          add(r, 'AMOUNT_SPIKE', `${money(r.currency, r.amount)} is ${D(r.amount).div(avg).toFixed(1)} times the usual ${money(r.currency, avg)} (${before.length} earlier payment${before.length > 1 ? 's' : ''}).`, before[before.length - 1]);
        }
      }
    }
  }
  return flags;
}

async function nameChecks(batchId) {
  const { rows } = await db.query('SELECT * FROM integrity_name_check WHERE batch_id=$1', [batchId]);
  return rows;
}

// The panel: settings, summary, Layer 1 flags and saved Layer 2 results.
async function report(id, user) {
  const b = await svc.getBatch(id, user);
  const on = await agencySettings(b.agency_id);
  const recs = await current(b.id);
  const flags = on.layer1 && b.status === svc.BATCH.PENDING ? layer1(b, recs, await history(b)) : [];
  const names = on.layer2 ? await nameChecks(b.id) : [];
  const nameIssues = names.filter(n => n.verdict !== 'MATCH').length;
  return { batchId: b.id, status: b.status, mode: ml.mode, ...on, checked: recs.length, flags, flaggedRows: new Set(flags.map(f => f.recordId)).size,
    names: names.map(n => ({ recordId: n.record_id, switchName: n.switch_name, switchFsp: n.switch_fsp, score: n.score, verdict: n.verdict,
      errorCode: n.error_code, errorReason: n.error_reason, checkedAt: n.checked_at, checkedBy: n.checked_by })),
    nameIssues, historyDays: HISTORY_DAYS };
}

// Layer 2: look up every record's number through the existing party lookup and compare the names.
async function verifyNames(id, user, { confirm } = {}) {
  const b = await svc.getBatch(id, user);
  if (user.role !== 'CHECKER') throw new HttpError(403, 'Only a checker can verify names');
  if (b.status !== svc.BATCH.PENDING) throw new HttpError(409, 'Names are verified while the batch waits for approval');
  if (!(await agencySettings(b.agency_id)).layer2) throw new HttpError(409, 'Name verification is switched off for this agency');
  if (ml.mode !== 'mock' && confirm !== true) throw new HttpError(409, 'Each lookup is visible on the switch dashboard. Confirm to run it.', 'CONFIRM_NEEDED');
  const recs = await current(b.id);
  const queue = [...recs];
  const counts = { MATCH: 0, POSSIBLE_MATCH: 0, MISMATCH: 0, NOT_REGISTERED: 0 };
  const worker = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      let p;
      try { p = await ml.lookupParty({ idType: r.id_type || 'MSISDN', idValue: r.id_value }); } catch (e) { p = { ok: false, errorCode: '1000', errorDescription: e.message }; }
      const score = p.ok && p.name ? similarity(r.beneficiary_name, p.name) : null;
      const v = p.ok ? (p.name ? verdict(score) : 'MISMATCH') : 'NOT_REGISTERED';
      counts[v]++;
      await db.query(
        `INSERT INTO integrity_name_check (record_id, batch_id, switch_name, switch_fsp, score, verdict, error_code, error_reason, checked_at, checked_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now(),$9) ON CONFLICT (record_id) DO UPDATE SET switch_name=$3, switch_fsp=$4, score=$5, verdict=$6,
           error_code=$7, error_reason=$8, checked_at=now(), checked_by=$9`,
        [r.id, b.id, p.ok ? p.name || null : null, p.ok ? p.fspId || null : null, score, v, p.ok ? null : p.errorCode || null,
          p.ok ? null : (p.errorDescription || 'Not found'), user.username]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, recs.length) }, worker));
  await audit(user.username, 'INTEGRITY_NAMES_VERIFIED', 'batch', b.id, { checked: recs.length, match: counts.MATCH, possibleMatch: counts.POSSIBLE_MATCH,
    mismatch: counts.MISMATCH, notRegistered: counts.NOT_REGISTERED, mode: ml.mode });
  return report(b.id, user);
}

// "Exclude selected and send back to maker". GoPay has no checker exclusion, so the decision is recorded in the audit
// trail and the batch goes back through the existing Reject, with the rows and reasons in the reason text.
async function sendBack(id, user, { recordIds, note } = {}) {
  const b = await svc.getBatch(id, user);
  if (user.role !== 'CHECKER') throw new HttpError(403, 'Only a checker can send a batch back');
  if (b.status !== svc.BATCH.PENDING) throw new HttpError(409, 'This batch is not waiting for approval');
  const ids = [...new Set((recordIds || []).map(Number).filter(Number.isInteger))];
  if (!ids.length) throw new HttpError(400, 'Tick the records to exclude');
  const recs = (await current(b.id)).filter(r => ids.includes(r.id));
  if (recs.length !== ids.length) throw new HttpError(400, 'Some ticked records are not in this batch');
  const rep = await report(b.id, user);
  const why = r => [...rep.flags.filter(f => f.recordId === r.id).map(f => f.rule),
    ...rep.names.filter(n => n.recordId === r.id && n.verdict !== 'MATCH').map(n => n.verdict)];
  const rows = recs.map(r => ({ row: r.row_no, name: r.beneficiary_name, reasons: why(r) }));
  const extra = String(note || '').trim().slice(0, 300);
  const reason = `Payroll integrity check: remove row${rows.length > 1 ? 's' : ''} ${rows.map(x => x.row).join(', ')} and resubmit.${extra ? ` ${extra}` : ''}`;
  if (user.username === b.submitted_by || user.username === b.created_by) throw new HttpError(403, 'You cannot approve or reject a batch you prepared or submitted');
  await audit(user.username, 'INTEGRITY_EXCLUDE_REQUESTED', 'batch', b.id, { rows, note: extra || null });
  await svc.decide(user, b.id, false, reason);
  return svc.getBatch(b.id, user);
}

// Batches waiting for approval with their flag counts, for the checker's list.
async function pending(user) {
  const p = [];
  let cond = '';
  if (user.role !== 'ADMIN') { p.push(user.agencyId); cond = 'AND b.agency_id=$1'; }
  const { rows } = await db.query(`SELECT b.id FROM batch b WHERE b.status='PENDING_APPROVAL' ${cond} ORDER BY b.id DESC LIMIT 50`, p);
  const out = [];
  for (const { id } of rows) {
    const r = await report(id, user);
    out.push({ batchId: id, layer1: r.layer1, flags: r.flags.length, flaggedRows: r.flaggedRows, nameIssues: r.nameIssues, checked: r.checked });
  }
  return out;
}

module.exports = { report, verifyNames, sendBack, pending, layer1, HISTORY_DAYS };
