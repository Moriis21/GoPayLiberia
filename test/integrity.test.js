// Payroll integrity check (ghost workers, extra). Needs an empty throwaway PostgreSQL database in TEST_DATABASE_URL.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
const { similarity, verdict } = require('../src/g2p/nameMatch');

// The name matcher needs no database.
test('name matcher: exact, reordered, initials, misspelling, different person', () => {
  const v = (a, b) => verdict(similarity(a, b));
  assert.equal(similarity('Amara Kollie', 'Amara Kollie'), 100);
  assert.equal(similarity('Amara Kollie', 'KOLLIE, Amara'), 100);            // order, case and punctuation
  assert.equal(v('Mr. Varney  Johnson', 'Johnson Varney'), 'MATCH');           // title and spaces
  assert.equal(v('John Paul Doe', 'John Doe'), 'MATCH');                       // missing middle name
  assert.equal(v('A. Kamara', 'Amara Kamara'), 'POSSIBLE_MATCH');              // initials
  assert.equal(v('Ester Flomo', 'Esther Flomo'), 'MATCH');                     // misspelling
  assert.equal(v('Musu Kamarah', 'Musu Kamara'), 'MATCH');
  assert.equal(v('Fatu Kamara', 'Musu Kamara'), 'MISMATCH');                   // different person, same surname
  assert.equal(v('Prince Johnson', 'Joseph Weah'), 'MISMATCH');
  assert.equal(similarity('', 'Joseph Weah'), 0);
  assert.equal(verdict(90), 'MATCH'); assert.equal(verdict(89), 'POSSIBLE_MATCH'); assert.equal(verdict(75), 'POSSIBLE_MATCH'); assert.equal(verdict(74), 'MISMATCH');
});

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('integrity skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
Object.assign(process.env, { DATABASE_URL: DB, JWT_SECRET: 'integrity-secret', DEMO_PASSWORD: 'integrity-password-1', MOJALOOP_MODE: 'mock',
  SYNC_EXECUTION: 'true', MOCK_LATENCY_MS: '0' });

const request = require('supertest');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..');
let app, db, ml;
const U = {};
const S = {};

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  ml = require('../src/mojaloop');
  app = require('../src/app').buildApp();
  for (const u of ['mof.maker', 'mof.checker', 'admin', 'lra.revenue']) {
    U[u] = request.agent(app);
    assert.equal((await U[u].post('/api/auth/login').send({ username: u, password: 'integrity-password-1' })).status, 200);
  }
});
test.after(async () => { await db.pool.end(); });

const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };
const dfsp = phone => (phone.startsWith('23188') ? 'bank-b' : 'wallet-a');
async function upload(programme, period, rows) {
  const csv = ['row_no,beneficiary_name,beneficiary_id,id_type,id_value,payee_dfsp_id,amount,currency,description',
    ...rows.map(([name, id, phone, amount], i) => `${i + 1},${name},${id},MSISDN,${phone},${dfsp(phone)},${amount},USD,${programme}`)].join('\n');
  const total = rows.reduce((s, r) => s + Number(r[3]), 0).toFixed(2);
  const b = ok(await U['mof.maker'].post('/api/g2p/batches').field('programme', programme).field('period', period)
    .field('controlCount', String(rows.length)).field('controlTotalUSD', total).attach('file', Buffer.from(csv), 'payroll.csv'), 201);
  assert.equal(ok(await U['mof.maker'].post(`/api/g2p/batches/${b.id}/validate`)).status, 'VALIDATED');
  ok(await U['mof.maker'].post(`/api/g2p/batches/${b.id}/submit`));
  return b.id;
}
const approve = async id => ok(await U['mof.checker'].post(`/api/g2p/batches/${id}/approve`));
const report = async (id, who = 'mof.checker') => ok(await U[who].get(`/api/g2p/batches/${id}/integrity`));
const rulesOf = (rep, row) => rep.flags.filter(f => f.rowNo === row).map(f => f.rule).sort();

test('setup: history of paid batches', async () => {
  await approve(await upload('Teachers Payroll', '2026-10', [['Amara Kollie', 'EMP-1', '231770000001', '100.00'],
    ['Joseph Togba', 'EMP-2', '231880000002', '120.00'], ['Fatu Sirleaf', 'EMP-3', '231770000003', '50.00']]));
  await approve(await upload('Teachers Payroll', '2026-11', [['Amara Kollie', 'EMP-1', '231770000001', '100.00'],
    ['Joseph Togba', 'EMP-2', '231880000002', '120.00'], ['Fatu Sirleaf', 'EMP-3', '231770000003', '50.00']]));
  S.paidDec = await upload('Teachers Payroll', '2026-12', [['Musu Kamara', 'EMP-4', '231880000004', '90.00']]);
  await approve(S.paidDec);
  S.batch = await upload('Teachers Payroll', '2026-12', [
    ['Ruth Tarr', 'EMP-9', '231770000021', '100.00'],          // 1 clean (switch name Ruth Tarr)
    ['Prince Johnson', 'EMP-10', '231770000001', '100.00'],    // 2 Amara Kollie's phone
    ['Joseph Togba', 'EMP-2', '231880000022', '120.00'],       // 3 same ID, new phone
    ['Musu Kamara', 'EMP-4', '231880000004', '90.00'],         // 4 already paid for 2026-12
    ['Fatu Sirleaf', 'EMP-3', '231770000003', '400.00'],       // 5 eight times her usual 50.00
    ['Sam Ghost', 'EMP-11', '231771234567', '75.00'],          // 6 not registered at any DFSP
    ['A. Kamara', 'EMP-12', '231880000021', '80.00'],          // 7 initials (switch name Amara Kamara)
    ['Ester Flomo', 'EMP-13', '231770000023', '85.00']]);      // 8 misspelling (switch name Esther Flomo)
});

test('Layer 1: each rule flags its row with the reason and the earlier batch', async () => {
  const rep = await report(S.batch);
  assert.equal(rep.checked, 8);
  assert.ok(rep.layer1 && rep.layer2);
  assert.deepEqual(rulesOf(rep, 1), []);
  assert.deepEqual(rulesOf(rep, 2), ['PHONE_SHARED']);
  const shared = rep.flags.find(f => f.rowNo === 2);
  assert.match(shared.reason, /^Phone 231770000001 is also used by Amara Kollie \(batch #\d+ row 1\)\.$/);
  assert.ok(shared.matchBatchId && shared.matchBatchId !== S.batch);
  assert.deepEqual(rulesOf(rep, 3), ['ID_PHONE_CHANGED']);
  assert.match(rep.flags.find(f => f.rowNo === 3).reason, /^ID EMP-2 was paid on 231880000002 before \(batch #\d+ row 2\); this batch uses 231880000022\.$/);
  assert.deepEqual(rulesOf(rep, 4), ['DOUBLE_PAYMENT']);
  const dbl = rep.flags.find(f => f.rowNo === 4);
  assert.equal(dbl.matchBatchId, S.paidDec);
  assert.match(dbl.reason, /Already paid USD 90\.00 to Musu Kamara in batch #\d+ row 1 \(Teachers Payroll, 2026-12\)/);
  assert.deepEqual(rulesOf(rep, 5), ['AMOUNT_SPIKE']);
  assert.equal(rep.flags.find(f => f.rowNo === 5).reason, 'USD 400.00 is 8.0 times the usual USD 50.00 (2 earlier payments).');
  for (const r of [6, 7, 8]) assert.deepEqual(rulesOf(rep, r), []);
  assert.equal(rep.flaggedRows, 4);
  // Pending list for the checker.
  const p = ok(await U['mof.checker'].get('/api/g2p/integrity/pending'));
  assert.deepEqual(p.find(x => x.batchId === S.batch), { batchId: S.batch, layer1: true, flags: 4, flaggedRows: 4, nameIssues: 0, checked: 8 });
  // The maker of the agency can read the flags; a revenue officer of another agency cannot.
  assert.equal((await U['mof.maker'].get(`/api/g2p/batches/${S.batch}/integrity`)).status, 200);
  assert.equal((await U['lra.revenue'].get(`/api/g2p/batches/${S.batch}/integrity`)).status, 403);
});

test('Layer 2: names verified on the switch, saved with the batch and audited; checker only', async () => {
  assert.equal((await U['mof.maker'].post(`/api/g2p/batches/${S.batch}/integrity/verify-names`)).status, 403);
  // On a live switch the checker must confirm first.
  const mode = ml.mode;
  ml.mode = 'pivotal';
  try {
    const r = await U['mof.checker'].post(`/api/g2p/batches/${S.batch}/integrity/verify-names`).send({});
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'CONFIRM_NEEDED');
    assert.match(r.body.error, /Each lookup is visible on the switch dashboard/);
  } finally { ml.mode = mode; }
  const rep = ok(await U['mof.checker'].post(`/api/g2p/batches/${S.batch}/integrity/verify-names`).send({}));
  const recs = ok(await U['mof.checker'].get(`/api/g2p/batches/${S.batch}/records`));
  const byRow = Object.fromEntries(rep.names.map(n => [recs.find(r => r.id === n.recordId).row_no, n]));
  assert.equal(rep.names.length, 8);
  assert.equal(byRow[1].verdict, 'MATCH'); assert.equal(byRow[1].switchName, 'Ruth Tarr'); assert.equal(byRow[1].score, 100);
  assert.equal(byRow[2].verdict, 'MISMATCH'); assert.equal(byRow[2].switchName, 'Joseph Weah');
  assert.equal(byRow[6].verdict, 'NOT_REGISTERED'); assert.equal(byRow[6].errorCode, '3204'); assert.equal(byRow[6].switchName, null);
  assert.equal(byRow[7].verdict, 'POSSIBLE_MATCH'); assert.equal(byRow[7].switchName, 'Amara Kamara');
  assert.equal(byRow[8].verdict, 'MATCH'); assert.equal(byRow[8].switchName, 'Esther Flomo');
  assert.ok(rep.nameIssues >= 3);
  // Saved: a fresh read returns them.
  assert.equal((await report(S.batch)).names.length, 8);
  const audit = ok(await U['mof.checker'].get(`/api/g2p/batches/${S.batch}/audit`));
  const a = audit.find(x => x.action === 'INTEGRITY_NAMES_VERIFIED');
  assert.equal(a.actor, 'mof.checker');
  assert.equal(a.details.checked, 8);
  assert.equal(a.details.notRegistered, 1);
});

test('send back: ticked rows go back to the maker through the existing Reject; audited', async () => {
  const id = await upload('Teachers Payroll', '2026-12', [['Musu Kamara', 'EMP-4', '231880000004', '90.00'], ['Ruth Tarr', 'EMP-9', '231770000021', '100.00']]);
  const rep = await report(id);
  const flagged = rep.flags.find(f => f.rule === 'DOUBLE_PAYMENT');
  assert.equal((await U['mof.maker'].post(`/api/g2p/batches/${id}/integrity/send-back`).send({ recordIds: [flagged.recordId] })).status, 403);
  assert.equal((await U['mof.checker'].post(`/api/g2p/batches/${id}/integrity/send-back`).send({ recordIds: [] })).status, 400);
  assert.equal((await U['mof.checker'].post(`/api/g2p/batches/${id}/integrity/send-back`).send({ recordIds: [999999] })).status, 400);
  const b = ok(await U['mof.checker'].post(`/api/g2p/batches/${id}/integrity/send-back`).send({ recordIds: [flagged.recordId], note: 'Paid last week.' }));
  assert.equal(b.status, 'REJECTED');
  assert.equal(b.reject_reason, 'Payroll integrity check: remove row 1 and resubmit. Paid last week.');
  const audit = ok(await U['mof.checker'].get(`/api/g2p/batches/${id}/audit`));
  const x = audit.find(e => e.action === 'INTEGRITY_EXCLUDE_REQUESTED');
  assert.deepEqual(x.details.rows, [{ row: 1, name: 'Musu Kamara', reasons: ['DOUBLE_PAYMENT'] }]);
  assert.ok(audit.some(e => e.action === 'REJECTED'));
  // Nothing was paid and the records were not changed.
  const recs = ok(await U['mof.checker'].get(`/api/g2p/batches/${id}/records`));
  assert.ok(recs.every(r => r.status === 'VALIDATED' && !r.transfer_id));
  assert.equal((await U['mof.checker'].post(`/api/g2p/batches/${id}/integrity/send-back`).send({ recordIds: [flagged.recordId] })).status, 409);
});

test('settings off: no flags, no name check, approve unchanged', async () => {
  const mof = (await db.query("SELECT id FROM agency WHERE code='MOF'")).rows[0].id;
  ok(await U.admin.put(`/api/notify/settings?agencyId=${mof}`).send({ agencyId: mof, integrityL1On: false, integrityL2On: false }));
  try {
    const rep = await report(S.batch);
    assert.equal(rep.layer1, false); assert.equal(rep.layer2, false);
    assert.deepEqual(rep.flags, []); assert.deepEqual(rep.names, []);
    assert.equal((await U['mof.checker'].post(`/api/g2p/batches/${S.batch}/integrity/verify-names`).send({})).status, 409);
    assert.equal(ok(await U['mof.checker'].get('/api/g2p/integrity/pending')).find(x => x.batchId === S.batch).layer1, false);
    const audit = ok(await U.admin.get(`/api/g2p/batches/${S.batch}/audit`));
    assert.ok(!audit.some(e => e.action === 'INTEGRITY_EXCLUDE_REQUESTED'));
  } finally {
    ok(await U.admin.put(`/api/notify/settings?agencyId=${mof}`).send({ agencyId: mof, integrityL1On: true, integrityL2On: true }));
  }
  const s = ok(await U.admin.get(`/api/notify/settings?agencyId=${mof}`));
  assert.equal(s.integrity_l1_on, true); assert.equal(s.integrity_l2_on, true);
});

test('approve still works with flags present; afterwards the switch name is kept next to the payroll name', async () => {
  assert.ok((await report(S.batch)).flags.length > 0);
  const out = await approve(S.batch);
  assert.equal(out.status, 'PARTIALLY_COMPLETED');   // row 6 is not registered and fails at the switch, as before
  const recs = ok(await U['mof.checker'].get(`/api/g2p/batches/${S.batch}/records`));
  assert.equal(recs.filter(r => r.status === 'COMPLETED').length, 7);
  assert.equal(recs.find(r => r.row_no === 2).resolved_name, 'Joseph Weah');
  // Flags are for the review before approval only.
  assert.deepEqual((await report(S.batch)).flags, []);
});
