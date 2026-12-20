// Create batch in the portal (MANUAL_BATCH_ENABLED). Needs an empty throwaway PostgreSQL database in TEST_DATABASE_URL.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('portal batch skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
Object.assign(process.env, { MOBILE_DEVICE_MODE: 'false', DATABASE_URL: DB, JWT_SECRET: 'portal-secret', DEMO_PASSWORD: 'portal-password-1', MOJALOOP_MODE: 'mock',
  SYNC_EXECUTION: 'true', MOCK_LATENCY_MS: '0', MANUAL_BATCH_ENABLED: 'false' });

const request = require('supertest');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..');
let app, db;
const U = {};
const on = () => { process.env.MANUAL_BATCH_ENABLED = 'true'; };
const off = () => { process.env.MANUAL_BATCH_ENABLED = 'false'; };

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  app = require('../src/app').buildApp();
  for (const u of ['mof.maker', 'mof.checker', 'admin', 'lra.revenue']) {
    U[u] = request.agent(app);
    assert.equal((await U[u].post('/api/auth/login').send({ username: u, password: 'portal-password-1' })).status, 200);
  }
});
test.after(async () => { await db.pool.end(); });

const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };
const ROWS = [
  { name: 'Fatu Kamara', msisdn: '231555000101', dfsp: 'wallet-a', amount: '25.50', note: 'December stipend' },
  { name: 'Musu Kollie', msisdn: '231555000102', dfsp: 'wallet-a', amount: '40', note: '' },
  { name: 'Joseph Weah', msisdn: '231886000103', dfsp: 'bank-b', amount: '12.25', note: 'Teacher' },
];
const csvOf = (rows, purpose) => ['row_no,beneficiary_name,beneficiary_id,id_type,id_value,payee_dfsp_id,amount,currency,description',
  ...rows.map((r, i) => `${i + 1},${r.name},MSISDN-${r.msisdn},MSISDN,${r.msisdn},${r.dfsp},${r.amount},USD,${r.note || purpose}`)].join('\n');
const records = async id => (await db.query(
  `SELECT row_no, beneficiary_name, beneficiary_id, id_type, id_value, payee_dfsp_id, amount::text, currency, description, status, validation_errors
     FROM batch_record WHERE batch_id=$1 ORDER BY row_no`, [id])).rows;

test('all settings off: no portal batch routes, features off, batches marked File', async () => {
  off();
  for (const k of ['MANUAL_BATCH_ENABLED', 'DASHBOARDS_ENABLED', 'REPORTS_ENABLED']) delete process.env[k];
  assert.deepEqual(ok(await U['mof.maker'].get('/api/features')), { manualBatch: false, dashboards: false, reports: false });
  assert.equal((await U['mof.maker'].get('/api/g2p/portal-batches/setup')).status, 404);
  assert.equal((await U['mof.maker'].post('/api/g2p/portal-batches/submit').send({ name: 'x', currency: 'USD', rows: ROWS })).status, 404);
  const b = ok(await U['mof.maker'].post('/api/g2p/batches').field('programme', 'Old path').field('period', '2026-12').field('controlCount', '3')
    .field('controlTotalUSD', '77.75').attach('file', Buffer.from(csvOf(ROWS, 'Stipend')), 'stipend.csv'), 201);
  const list = ok(await U['mof.maker'].get('/api/g2p/batches'));
  assert.equal(list.find(x => x.id === b.id).source, 'File');
  assert.equal(b.status, 'UPLOADED');   // the upload page is unchanged: validate is a separate step
  process.env.MANUAL_BATCH_ENABLED = 'false';
});

test('a portal batch is identical to the same rows uploaded as a CSV file', async () => {
  on();
  // CSV path
  const up = ok(await U['mof.maker'].post('/api/g2p/batches').field('programme', 'Stipend').field('period', '2026-12').field('controlCount', '3')
    .field('controlTotalUSD', '77.75').attach('file', Buffer.from(csvOf(ROWS, 'Stipend')), 'stipend.csv'), 201);
  assert.equal(ok(await U['mof.maker'].post(`/api/g2p/batches/${up.id}/validate`)).status, 'VALIDATED');
  ok(await U['mof.maker'].post(`/api/g2p/batches/${up.id}/submit`));
  // Portal path
  const pb = ok(await U['mof.maker'].post('/api/g2p/portal-batches/submit').send({ name: 'Stipend', period: '2026-12', purpose: 'Stipend', currency: 'USD', rows: ROWS }), 201);
  assert.equal(pb.status, 'PENDING_APPROVAL');
  const [a, b] = [await records(up.id), await records(pb.id)];
  assert.equal(b.length, 3);
  assert.deepEqual(b, a);
  const [ba, bb] = [(await db.query('SELECT * FROM batch WHERE id=$1', [up.id])).rows[0], (await db.query('SELECT * FROM batch WHERE id=$1', [pb.id])).rows[0]];
  for (const k of ['programme', 'period', 'control_count', 'control_totals', 'status', 'agency_id', 'created_by', 'submitted_by']) assert.deepEqual(bb[k], ba[k], k);
  assert.equal(ba.source, 'File'); assert.equal(bb.source, 'Portal'); assert.equal(bb.file_name, 'portal');
  const list = ok(await U['mof.maker'].get('/api/g2p/batches'));
  assert.equal(list.find(x => x.id === pb.id).source, 'Portal');
  const acts = (await db.query("SELECT action FROM audit_log WHERE entity='batch' AND entity_id=$1 ORDER BY id", [String(pb.id)])).rows.map(r => r.action);
  assert.deepEqual(acts, ['UPLOADED', 'CREATED_IN_PORTAL', 'VALIDATED', 'SUBMITTED']);
});

test('the live check gives the same errors as the CSV import', async () => {
  on();
  const bad = [
    { name: '', msisdn: '231555000201', dfsp: 'wallet-a', amount: '10', note: 'x' },
    { name: 'Bad Phone', msisdn: '12ab', dfsp: 'wallet-a', amount: '10', note: 'x' },
    { name: 'Bad Amount', msisdn: '231555000203', dfsp: 'wallet-a', amount: '-3', note: 'x' },
    { name: 'Bad Dfsp', msisdn: '231555000204', dfsp: 'nowhere', amount: '10', note: 'x' },
    { name: 'Too Many Decimals', msisdn: '231555000205', dfsp: 'wallet-a', amount: '1.234', note: 'x' },
    { name: 'Duplicate', msisdn: '231555000206', dfsp: 'wallet-a', amount: '5', note: 'x' },
    { name: 'Duplicate', msisdn: '231555000206', dfsp: 'wallet-a', amount: '5', note: 'x' },
  ];
  const chk = ok(await U['mof.maker'].post('/api/g2p/portal-batches/check').send({ name: 'Bad', currency: 'USD', rows: bad }));
  const valid = bad.filter((r, i) => !chk.rows[i].errors.length);
  const total = valid.reduce((s, r) => s + Number(r.amount), 0).toFixed(2);
  const up = ok(await U['mof.maker'].post('/api/g2p/batches').field('programme', 'Bad').field('period', '2026-12').field('controlCount', String(bad.length))
    .field('controlTotalUSD', total).attach('file', Buffer.from(csvOf(bad, 'x')), 'bad.csv'), 201);
  assert.equal(ok(await U['mof.maker'].post(`/api/g2p/batches/${up.id}/validate`)).status, 'VALIDATION_ERRORS');
  const fromCsv = (await records(up.id)).map(r => r.validation_errors || []);
  assert.deepEqual(chk.rows.map(r => r.errors), fromCsv);
  assert.equal(chk.errorCount, fromCsv.filter(e => e.length).length);
  assert.ok(chk.errorCount >= 6);
  // A portal batch with errors is created like an upload with errors (nothing goes to the checker).
  const pb = ok(await U['mof.maker'].post('/api/g2p/portal-batches/submit').send({ name: 'Bad', currency: 'USD', rows: bad }), 201);
  assert.equal(pb.status, 'VALIDATION_ERRORS');
  // Header checks.
  const h = ok(await U['mof.maker'].post('/api/g2p/portal-batches/check').send({ name: '', currency: 'EUR', rows: ROWS }));
  assert.deepEqual(h.headerErrors, ['Batch name is required', 'Choose the currency: LRD or USD']);
});

test('drafts: several per maker, edit, delete, submit, copy a previous batch; other users cannot see them', async () => {
  on();
  const m = U['mof.maker'];
  const d1 = ok(await m.post('/api/g2p/portal-batches/drafts').send({ name: 'Draft one', currency: 'USD', rows: ROWS.slice(0, 1) }), 201);
  const d2 = ok(await m.post('/api/g2p/portal-batches/drafts').send({ name: 'Draft two', currency: 'LRD', rows: [] }), 201);
  let list = ok(await m.get('/api/g2p/portal-batches/drafts'));
  assert.deepEqual(list.map(d => d.name).sort(), ['Draft one', 'Draft two']);
  assert.equal(list.find(d => d.id === d1.id).total, '25.50');
  ok(await m.put(`/api/g2p/portal-batches/drafts/${d1.id}`).send({ name: 'Draft one', purpose: 'Stipend', currency: 'USD', rows: ROWS }));
  assert.equal(ok(await m.get(`/api/g2p/portal-batches/drafts/${d1.id}`)).rows.length, 3);
  ok(await m.delete(`/api/g2p/portal-batches/drafts/${d2.id}`));
  assert.equal((await m.get(`/api/g2p/portal-batches/drafts/${d2.id}`)).status, 404);
  // Another maker's draft is invisible.
  const { rows: [other] } = await db.query("INSERT INTO batch_draft (agency_id, created_by, name, currency) VALUES (1,'someone.else','Theirs','USD') RETURNING id");
  assert.equal((await m.get(`/api/g2p/portal-batches/drafts/${other.id}`)).status, 404);
  assert.equal((await m.delete(`/api/g2p/portal-batches/drafts/${other.id}`)).status, 404);
  assert.ok(!ok(await m.get('/api/g2p/portal-batches/drafts')).some(d => d.id === other.id));
  // Only makers.
  for (const u of ['mof.checker', 'admin', 'lra.revenue']) {
    assert.equal((await U[u].get('/api/g2p/portal-batches/drafts')).status, 403, u);
    assert.equal((await U[u].post('/api/g2p/portal-batches/submit').send({ name: 'x', currency: 'USD', rows: ROWS })).status, 403, u);
  }
  // Submit the draft: it becomes a batch and the draft is gone.
  const b = ok(await m.post(`/api/g2p/portal-batches/drafts/${d1.id}/submit`), 201);
  assert.equal(b.status, 'PENDING_APPROVAL');
  assert.equal((await m.get(`/api/g2p/portal-batches/drafts/${d1.id}`)).status, 404);
  // Copy it back as form rows.
  const c = ok(await m.get(`/api/g2p/portal-batches/copy/${b.id}`));
  assert.equal(c.name, 'Draft one (copy)');
  assert.deepEqual(c.rows.map(r => [r.name, r.msisdn, r.dfsp, r.amount]), ROWS.map(r => [r.name, r.msisdn, r.dfsp, Number(r.amount).toFixed(2)]));
});

test('a 3-row portal batch goes through checker approval and pays out in mock mode', async () => {
  on();
  const live = [{ name: 'Wallet Holder One', msisdn: '231770000011', dfsp: 'wallet-a', amount: '10.00' },
    { name: 'Wallet Holder Two', msisdn: '231770000012', dfsp: 'wallet-a', amount: '20.00' },
    { name: 'Bank Customer', msisdn: '231880000013', dfsp: 'bank-b', amount: '30.00' }];   // parties the mock switch knows
  const b = ok(await U['mof.maker'].post('/api/g2p/portal-batches/submit').send({ name: 'End to end', period: '2026-12', currency: 'USD', rows: live }), 201);
  assert.equal((await U['mof.maker'].post(`/api/g2p/batches/${b.id}/approve`)).status, 403);   // maker-checker unchanged
  ok(await U['mof.checker'].post(`/api/g2p/batches/${b.id}/approve`).send({}));
  let st;
  for (let i = 0; i < 50; i++) {
    st = (await db.query('SELECT status FROM batch WHERE id=$1', [b.id])).rows[0].status;
    if (['COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED'].includes(st)) break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.equal(st, 'COMPLETED');
  const recs = await records(b.id);
  assert.deepEqual(recs.map(r => r.status), ['COMPLETED', 'COMPLETED', 'COMPLETED']);
  off();
});

test('pasted rows: tab or comma separated, header skipped', () => {
  const vm = require('vm');
  const fs = require('fs');
  const ctx = { window: { PortalExtras: { view() {}, navItem() {} } }, sessionStorage: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/batch-create.js'), 'utf8'), ctx);
  const parse = ctx.window.PortalBatchParse;
  const rows = parse('Name,Mobile,DFSP,Amount,Note\nFatu Kamara,231555000101,wallet-a,25.50,Dec\nMusu Kollie\t231555000102\t40\tstipend\nJoe,231886000103,12',
    ['wallet-a', 'bank-b'], 'wallet-a');
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [
    { name: 'Fatu Kamara', msisdn: '231555000101', dfsp: 'wallet-a', amount: '25.50', note: 'Dec' },
    { name: 'Musu Kollie', msisdn: '231555000102', dfsp: 'wallet-a', amount: '40', note: 'stipend' },
    { name: 'Joe', msisdn: '231886000103', dfsp: 'wallet-a', amount: '12', note: '' }]);
});
