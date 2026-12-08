// G2P batch workflow: upload -> validate -> submit -> approve -> funds check -> execute -> report.
const crypto = require('crypto');
const db = require('../db');
const ml = require('../mojaloop');
const config = require('../config');
const { audit } = require('../audit');
const { D, fmt } = require('../money');
const { HttpError, plainMessage } = require('../errors');
const { validateBatch } = require('./validate');
const { applyMapping } = require('./fileio');

// Plain reason for the agency, plus the switch's own words in live mode so support can see the exact cause.
function failReason(res) {
  const plain = plainMessage(res.errorCode, res.errorDescription);
  const detail = ml.mode === 'pivotal' && res.errorDescription && res.errorDescription !== plain ? ` Switch says: ${String(res.errorDescription).slice(0, 240)}` : '';
  return plain + detail;
}

const BATCH = {
  UPLOADED: 'UPLOADED', VALIDATED: 'VALIDATED', VALIDATION_ERRORS: 'VALIDATION_ERRORS', PENDING: 'PENDING_APPROVAL', REJECTED: 'REJECTED',
  APPROVED: 'APPROVED', SCHEDULED: 'SCHEDULED', HELD: 'HELD_INSUFFICIENT_FUNDS', EXECUTING: 'EXECUTING',
  COMPLETED: 'COMPLETED', PARTIAL: 'PARTIALLY_COMPLETED', FAILED: 'FAILED',
};

async function knownDfsps() {
  if (process.env.KNOWN_DFSPS) return process.env.KNOWN_DFSPS.split(',').map(s => s.trim());
  if (ml.mode !== 'mock') return undefined;
  const { rows } = await db.query('SELECT DISTINCT fsp_id FROM mock_position');
  return rows.map(r => r.fsp_id);
}

async function getAgency(id) {
  const { rows } = await db.query('SELECT * FROM agency WHERE id=$1', [id]);
  if (!rows[0]) throw new HttpError(404, 'Agency not found');
  return rows[0];
}

async function getBatch(id, user) {
  const { rows } = await db.query(
    `SELECT b.*, a.name AS agency_name, a.code AS agency_code, a.payer_dfsp_id FROM batch b JOIN agency a ON a.id=b.agency_id WHERE b.id=$1`, [id]);
  const b = rows[0];
  if (!b || (user && user.role !== 'ADMIN' && Number(user.agencyId) !== b.agency_id)) throw new HttpError(404, 'Batch not found');
  return b;
}

async function parentContext(parentBatchId, agencyId) {
  const parent = await getBatch(parentBatchId);
  if (parent.agency_id !== agencyId) throw new HttpError(400, 'The original batch belongs to another agency');
  const recs = await db.query('SELECT id, beneficiary_id, id_value, status FROM batch_record WHERE batch_id=$1', [parentBatchId]);
  // Failed records already carried into another live resubmission batch are not available again.
  const used = await db.query(
    `SELECT r.source_record_id FROM batch_record r JOIN batch b ON b.id=r.batch_id
      WHERE r.source_record_id IS NOT NULL AND b.status NOT IN ('REJECTED') AND r.status <> 'REJECTED_AT_VALIDATION'
        AND r.source_record_id IN (SELECT id FROM batch_record WHERE batch_id=$1)`, [parentBatchId]);
  return { batchId: parentBatchId, records: recs.rows, alreadyResubmitted: new Set(used.rows.map(r => r.source_record_id)) };
}

// G2P-05: the batch is created with status UPLOADED (the file is stored, nothing is checked yet).
async function createBatch(user, { programme, period, controlCount, controlTotals, parsed, fileName, mapping, parentBatchId, scheduledAt }) {
  if (!programme || !period) throw new HttpError(400, 'Programme name and payment period are required');
  if (controlCount === undefined || controlCount === '' || isNaN(Number(controlCount))) throw new HttpError(400, 'Control count is required');
  const totals = {};
  for (const [c, v] of Object.entries(controlTotals || {})) if (v !== '' && v !== undefined && v !== null) totals[c.toUpperCase()] = fmt(v);
  if (!Object.keys(totals).length) throw new HttpError(400, 'Enter the control total for at least one currency');

  const agency = await getAgency(user.agencyId);
  const mapped = applyMapping(parsed, mapping);
  if (mapped.missing.length) throw new HttpError(400, `The file is missing columns: ${mapped.missing.join(', ')}. Use the template or map the columns.`, 'MAPPING', { headers: parsed.headers, missing: mapped.missing });
  if (parentBatchId) await parentContext(Number(parentBatchId), agency.id);   // refuse a wrong original batch at upload

  return db.tx(async c => {
    const summary = { stage: 'UPLOADED', rowCount: mapped.rows.length, mapping: mapped.mapping, upload: { rows: mapped.rows } };
    const { rows: [b] } = await c.query(
      `INSERT INTO batch (agency_id, parent_batch_id, programme, period, control_count, control_totals, file_name, status,
                          validation_summary, scheduled_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [agency.id, parentBatchId || null, programme, period, Number(controlCount), JSON.stringify(totals), fileName, BATCH.UPLOADED,
        JSON.stringify(summary), scheduledAt || null, user.username]);
    await audit(user.username, 'UPLOADED', 'batch', b.id, { fileName, rows: mapped.rows.length, parentBatchId }, c);
    return b;
  });
}

// G2P-05 / G2P-06: validate every row of an UPLOADED batch. The batch moves to VALIDATED, or to
// VALIDATION_ERRORS with each error against its row.
async function validateUploaded(user, id) {
  const b = await getBatch(id, user);
  if (b.status !== BATCH.UPLOADED) throw new HttpError(409, 'Only an uploaded batch can be validated');
  const rowsIn = b.validation_summary?.upload?.rows || [];
  const agency = await getAgency(b.agency_id);
  const parent = b.parent_batch_id ? await parentContext(b.parent_batch_id, agency.id) : undefined;
  const v = validateBatch(rowsIn, { count: b.control_count, totals: b.control_totals }, agency, { knownDfsps: await knownDfsps(), parent });
  return db.tx(async c => {
    const lock = await c.query('SELECT id FROM batch WHERE id=$1 AND status=$2 FOR UPDATE', [id, BATCH.UPLOADED]);
    if (!lock.rowCount) throw new HttpError(409, 'This batch was already validated');
    const status = v.fileErrors.length || v.errorCount ? BATCH.VALIDATION_ERRORS : BATCH.VALIDATED;
    const summary = { fileErrors: v.fileErrors, fileTotals: v.fileTotals, validCount: v.validCount, errorCount: v.errorCount,
      excluded: false, mapping: b.validation_summary?.mapping };
    for (const r of v.rows) {
      const ok = !r.errors.length;
      await c.query(
        `INSERT INTO batch_record (batch_id,row_no,beneficiary_name,beneficiary_id,id_type,id_value,payee_dfsp_id,amount,currency,
                                   description,raw,status,validation_errors,source_record_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [b.id, Number(r.row_no) || 0, r.beneficiary_name, r.beneficiary_id, r.id_type, r.id_value, r.payee_dfsp_id,
          ok ? r.amount : null, r.currency || null, r.description, JSON.stringify(r._source), ok ? 'VALIDATED' : 'REJECTED_AT_VALIDATION',
          ok ? null : JSON.stringify(r.errors), r.sourceRecordId]);
    }
    await c.query('UPDATE batch SET status=$1, validation_summary=$2 WHERE id=$3', [status, JSON.stringify(summary), id]);
    await audit(user.username, 'VALIDATED', 'batch', b.id, { status, validCount: v.validCount, errorCount: v.errorCount, fileErrors: v.fileErrors }, c);
    return status;
  });
}

// Maker explicitly excludes the rows that failed validation (G2P-06).
async function excludeInvalid(user, id) {
  const b = await getBatch(id, user);
  if (b.status !== BATCH.VALIDATION_ERRORS) throw new HttpError(409, 'Only a batch with validation errors can exclude rows');
  if (b.validation_summary.fileErrors.length) throw new HttpError(409, 'Control totals do not match the file. Correct the file or the control totals and upload again.');
  if (!b.validation_summary.validCount) throw new HttpError(409, 'No valid rows would remain');
  const summary = { ...b.validation_summary, excluded: true };
  await db.query('UPDATE batch SET status=$1, validation_summary=$2 WHERE id=$3', [BATCH.VALIDATED, JSON.stringify(summary), id]);
  await audit(user.username, 'EXCLUDED_INVALID_ROWS', 'batch', id, { excluded: b.validation_summary.errorCount });
}

async function submit(user, id) {
  const b = await getBatch(id, user);
  if (user.role !== 'MAKER') throw new HttpError(403, 'Only a maker can submit');
  if (b.status !== BATCH.VALIDATED) throw new HttpError(409, 'Fix or exclude validation errors before submitting');
  await db.query('UPDATE batch SET status=$1, submitted_by=$2, submitted_at=now() WHERE id=$3', [BATCH.PENDING, user.username, id]);
  await audit(user.username, 'SUBMITTED', 'batch', id);
}

// G2P-07: checker decides; the person who uploaded or submitted cannot approve.
async function decide(user, id, approve, reason) {
  const b = await getBatch(id, user);
  if (user.role !== 'CHECKER') throw new HttpError(403, 'Only a checker can approve or reject');
  if (b.status !== BATCH.PENDING) throw new HttpError(409, 'This batch is not waiting for approval');
  if (b.submitted_by === user.username || b.created_by === user.username) throw new HttpError(403, 'You cannot approve or reject a batch you prepared or submitted');
  if (!approve) {
    if (!reason || !reason.trim()) throw new HttpError(400, 'Give a reason for rejecting');
    await db.query('UPDATE batch SET status=$1, decided_by=$2, decided_at=now(), reject_reason=$3 WHERE id=$4', [BATCH.REJECTED, user.username, reason.trim(), id]);
    await audit(user.username, 'REJECTED', 'batch', id, { reason: reason.trim() });
    return { status: BATCH.REJECTED };
  }
  await db.query(`UPDATE batch_record SET transfer_id = gen_random_uuid() WHERE batch_id=$1 AND status='VALIDATED' AND transfer_id IS NULL`, [id]);
  const scheduled = b.scheduled_at && new Date(b.scheduled_at) > new Date();
  await db.query('UPDATE batch SET status=$1, decided_by=$2, decided_at=now() WHERE id=$3', [scheduled ? BATCH.SCHEDULED : BATCH.APPROVED, user.username, id]);
  await audit(user.username, 'APPROVED', 'batch', id, scheduled ? { scheduledAt: b.scheduled_at } : undefined);
  if (scheduled) return { status: BATCH.SCHEDULED };
  return startExecution(id, user.username);
}

// G2P-09: required total per currency vs available position at the hub.
async function fundsCheck(id) {
  const b = await getBatch(id);
  const { rows } = await db.query(`SELECT currency, SUM(amount) AS total FROM batch_record WHERE batch_id=$1 AND status='VALIDATED' GROUP BY currency`, [id]);
  const lines = [];
  for (const r of rows) {
    const liq = await ml.getLiquidity(b.payer_dfsp_id, r.currency);
    lines.push({ currency: r.currency, required: fmt(r.total), available: liq.available, ndc: liq.ndc, position: liq.position,
      source: liq.source || '', payerDfsp: b.payer_dfsp_id,
      shortfall: D(r.total).gt(liq.available) ? fmt(D(r.total).minus(liq.available)) : '0.00' });
  }
  return { ok: lines.every(l => l.shortfall === '0.00'), lines };
}

async function startExecution(id, actor) {
  const fc = await fundsCheck(id);
  if (!fc.ok) {
    const msg = fc.lines.filter(l => l.shortfall !== '0.00')
      .map(l => `${l.currency}: needs ${l.required}, available ${l.available}, short by ${l.shortfall}`).join('; ');
    await db.query('UPDATE batch SET status=$1, status_message=$2 WHERE id=$3', [BATCH.HELD, `Held: not enough funds. ${msg}`, id]);
    await audit('system', 'HELD_INSUFFICIENT_FUNDS', 'batch', id, fc);
    return { status: BATCH.HELD, funds: fc };
  }
  // Claim the batch atomically so it can only run once.
  const claim = await db.query(`UPDATE batch SET status=$1, status_message=NULL, execution_started_at=now()
                                 WHERE id=$2 AND status IN ('APPROVED','SCHEDULED','HELD_INSUFFICIENT_FUNDS') RETURNING id`, [BATCH.EXECUTING, id]);
  if (!claim.rowCount) throw new HttpError(409, 'Batch is not ready to execute');
  await audit(actor, 'EXECUTION_STARTED', 'batch', id, fc);
  const run = execute(id).catch(async e => {
    console.error('Batch execution error', id, e);
    await db.query('UPDATE batch SET status_message=$1 WHERE id=$2', [`Execution error: ${e.message}`, id]);
    await audit('system', 'EXECUTION_ERROR', 'batch', id, { error: e.message });
  });
  if (process.env.SYNC_EXECUTION === 'true') await run;
  return { status: BATCH.EXECUTING, funds: fc };
}

// Checker (or maker) can retry a held batch once funds are available.
async function retryHeld(user, id) {
  const b = await getBatch(id, user);
  if (b.status !== BATCH.HELD) throw new HttpError(409, 'Only a held batch can be retried');
  await audit(user.username, 'FUNDS_RECHECK_REQUESTED', 'batch', id);
  return startExecution(id, user.username);
}

async function execute(id) {
  const b = await getBatch(id);
  const agency = await getAgency(b.agency_id);
  const { rows } = await db.query(`SELECT * FROM batch_record WHERE batch_id=$1 AND status='VALIDATED' ORDER BY row_no`, [id]);
  await db.query(`UPDATE batch_record SET status='IN_PROGRESS' WHERE batch_id=$1 AND status='VALIDATED'`, [id]);
  const records = rows.map(r => ({ recordId: r.id, transferId: r.transfer_id, idType: r.id_type, idValue: r.id_value,
    expectedDfsp: r.payee_dfsp_id, amount: r.amount, currency: r.currency, note: r.description || b.programme }));

  await ml.disburse({ payerFsp: agency.payer_dfsp_id, payerName: agency.name,
    payer: { idType: config.govPayerIdType, idValue: agency.funding_account }, records },
  async (recordId, res) => {
    await db.query(
      `UPDATE batch_record SET status=$1, transfer_id=COALESCE($2, transfer_id), resolved_dfsp_id=$3, resolved_name=$4,
              error_code=$5, error_reason=$6, settlement_window_id=$7, completed_at=$8 WHERE id=$9`,
      [res.status, res.transferId || null, res.resolvedDfsp || null, res.resolvedName || null, res.errorCode || null,
        res.status === 'FAILED' ? failReason(res) : null, res.settlementWindowId || null,
        res.status === 'COMPLETED' ? (res.completedAt || new Date()) : null, recordId]);
  });
  await finalize(id);
}

async function finalize(id) {
  const { rows: [s] } = await db.query(
    `SELECT COUNT(*) FILTER (WHERE status='COMPLETED')::int AS done, COUNT(*) FILTER (WHERE status='FAILED')::int AS failed,
            COUNT(*) FILTER (WHERE status='IN_PROGRESS')::int AS pending FROM batch_record WHERE batch_id=$1`, [id]);
  if (s.pending) {
    await db.query('UPDATE batch SET status_message=$1 WHERE id=$2', [`${s.pending} payment(s) are still waiting for a result from the switch`, id]);
    return;
  }
  const status = s.failed === 0 ? BATCH.COMPLETED : s.done === 0 ? BATCH.FAILED : BATCH.PARTIAL;
  await db.query('UPDATE batch SET status=$1, execution_finished_at=now() WHERE id=$2', [status, id]);
  await audit('system', 'EXECUTION_FINISHED', 'batch', id, { status, completed: s.done, failed: s.failed });
}

// G2P-B2: run scheduled batches when their time comes.
function startScheduler() {
  const tick = async () => {
    try {
      const { rows } = await db.query(`SELECT id FROM batch WHERE status='SCHEDULED' AND scheduled_at <= now()`);
      for (const r of rows) await startExecution(r.id, 'scheduler').catch(e => console.error('scheduled run', r.id, e.message));
    } catch (e) { console.error('scheduler', e.message); }
  };
  return setInterval(tick, 15000).unref();
}

module.exports = { BATCH, getBatch, createBatch, validateUploaded, excludeInvalid, submit, decide, fundsCheck, startExecution, retryHeld,
  execute, finalize, startScheduler, knownDfsps, getAgency };
