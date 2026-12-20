// Role dashboards (DASHBOARDS_ENABLED) and report downloads (REPORTS_ENABLED). Needs an empty throwaway PostgreSQL database
// in TEST_DATABASE_URL.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('dashboards skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
Object.assign(process.env, { MOBILE_DEVICE_MODE: 'false', DATABASE_URL: DB, JWT_SECRET: 'dash-secret-value', DEMO_PASSWORD: 'dash-password-1', MOJALOOP_MODE: 'mock',
  SYNC_EXECUTION: 'true', MOCK_LATENCY_MS: '0', APP_TIMEZONE: 'Africa/Monrovia' });
for (const k of ['DASHBOARDS_ENABLED', 'REPORTS_ENABLED', 'MANUAL_BATCH_ENABLED']) delete process.env[k];

const request = require('supertest');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..');
let app, db;
const U = {};
const on = () => Object.assign(process.env, { DASHBOARDS_ENABLED: 'true', REPORTS_ENABLED: 'true', MANUAL_BATCH_ENABLED: 'true' });

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  app = require('../src/app').buildApp();
  for (const u of ['mof.maker', 'mof.checker', 'admin', 'lra.revenue']) {
    U[u] = request.agent(app);
    assert.equal((await U[u].post('/api/auth/login').send({ username: u, password: 'dash-password-1' })).status, 200);
  }
  // Known bills in January 2020 (and one in December 2019), written straight into the test database.
  const { rows: [s] } = await db.query("SELECT s.id, s.agency_id, s.payment_type FROM service s WHERE s.currency = 'USD' AND s.code = 'BIZ-REG'");
  const bill = (ref, amount, status, created, due, paid) => db.query(
    `INSERT INTO payment_obligation (reference, agency_id, service_id, payment_type, taxpayer_name, amount_due, currency, status, created_at, due_date, paid_at, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,'USD',$7,$8,$9,$10,'test')`, [ref, s.agency_id, s.id, s.payment_type, `Taxpayer ${ref}`, amount, status, created, due, paid]);
  await bill('T-A', '10.00', 'PAID', '2020-01-05T12:00:00Z', '2020-01-20', '2020-01-15T12:00:00Z');   // issued and paid in January, on time
  await bill('T-B', '20.00', 'PAID', '2020-01-10T12:00:00Z', '2020-01-20', '2020-02-05T12:00:00Z');   // issued in January, paid late in February
  await bill('T-C', '30.00', 'UNPAID', '2020-01-12T12:00:00Z', '2020-01-25', null);                   // outstanding
  await bill('T-D', '40.00', 'PAID', '2019-12-20T12:00:00Z', '2019-12-30', '2020-01-10T12:00:00Z');   // issued in December, paid 11 days late in January
  await bill('T-E', '50.00', 'CANCELLED', '2020-01-20T12:00:00Z', '2020-02-20', null);                // cancelled: never counted
});
test.after(async () => { await db.pool.end(); });

const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };
const tile = (d, key) => d.tiles.find(t => t.key === key);
const JAN = '/api/dashboards?period=custom&from=2020-01-01&to=2020-01-31&currency=USD';

test('all settings off: no dashboards, no reports, nothing added', async () => {
  for (const k of ['DASHBOARDS_ENABLED', 'REPORTS_ENABLED', 'MANUAL_BATCH_ENABLED']) delete process.env[k];
  assert.deepEqual(ok(await U.admin.get('/api/features')), { manualBatch: false, dashboards: false, reports: false });
  assert.equal((await U.admin.get('/api/dashboards')).status, 404);
  assert.equal((await U['lra.revenue'].get('/api/reports')).status, 404);
  assert.equal((await U['lra.revenue'].get('/api/reports/outstanding.csv')).status, 404);
  // The pages that were there before still answer as before.
  ok(await U['lra.revenue'].get('/api/p2g/dashboard'));
  ok(await U['mof.maker'].get('/api/g2p/batches'));
  assert.equal((await request(app).get('/api/dashboards')).status, 404);
});

test('collections dashboard: period totals, rates and days late for a known month', async () => {
  on();
  const d = ok(await U['lra.revenue'].get(JAN)).lra;
  assert.equal(d.currency, 'USD');
  assert.equal(tile(d, 'issued').value, '60.00');          // A, B, C (E is cancelled, D was issued in December)
  assert.equal(tile(d, 'issued').prev, '40.00');           // December 2019: D
  assert.equal(tile(d, 'collected').value, '50.00');       // A and D were paid in January
  assert.equal(tile(d, 'collected').prev, '0.00');
  assert.equal(tile(d, 'outstanding').value, '30.00');     // C
  assert.equal(tile(d, 'rate').value, 66.7);               // A and B of A, B, C are paid
  assert.equal(tile(d, 'onTime').value, 50);               // A on time, D late
  assert.equal(tile(d, 'daysLate').value, 11);
  const feb = ok(await U['lra.revenue'].get('/api/dashboards?period=custom&from=2020-02-01&to=2020-02-29&currency=USD')).lra;
  assert.equal(tile(feb, 'collected').value, '20.00');
  assert.equal(tile(feb, 'daysLate').value, 16);
  assert.equal(tile(feb, 'collected').prev, '50.00');      // the previous period is January
  // Charts follow the same rows.
  const days = d.charts.series;
  assert.equal(days.length, 31);
  assert.equal(days.find(x => x.k === '2020-01-15').collected, '10.00');
  assert.equal(days.find(x => x.k === '2020-01-10').collected, '40.00');
  assert.equal(days.find(x => x.k === '2020-01-12').outstanding, '30.00');
  const statuses = Object.fromEntries(d.charts.status.map(s => [s.label, s.value]));
  assert.deepEqual(statuses, { PAID: 2, OVERDUE: 1, CANCELLED: 1 });
  const c = d.charts.ledger.find(x => x.reference === 'T-C');
  assert.equal(c.risk.level, 'high');
  // An empty period says so.
  const empty = ok(await U['lra.revenue'].get('/api/dashboards?period=custom&from=2019-06-01&to=2019-06-30&currency=USD'));
  assert.equal(empty.empty, true);
  assert.equal((await U['lra.revenue'].get('/api/dashboards?period=custom&from=2020-02-01&to=2020-01-01')).status, 400);
});

test('each role gets its own dashboard and only its own agency', async () => {
  on();
  const m = ok(await U['mof.maker'].get('/api/dashboards?period=month'));
  assert.ok(m.maker && !m.lra && !m.checker && !m.treasury);
  const c = ok(await U['mof.checker'].get('/api/dashboards?period=month'));
  assert.ok(c.checker && !c.maker && !c.lra);
  const l = ok(await U['lra.revenue'].get('/api/dashboards?period=month'));
  assert.ok(l.lra && !l.maker && !l.treasury && !l.audit);
  // The maker's agency (Ministry of Finance) collects nothing: a maker never sees LRA figures, even in the reports.
  assert.equal((await U['mof.maker'].get('/api/reports/p2g-collections.csv?period=month')).status, 403);
  assert.equal((await U['lra.revenue'].get('/api/reports/g2p-batches.csv?period=month')).status, 403);
  assert.deepEqual(ok(await U['mof.maker'].get('/api/reports')).map(r => r.key), ['g2p-batches', 'g2p-records', 'approvals']);
  assert.deepEqual(ok(await U['lra.revenue'].get('/api/reports')).map(r => r.key), ['p2g-collections', 'outstanding', 'split-by-rule', 'reconciliation']);
  assert.equal(ok(await U.admin.get('/api/reports')).length, 7);
  // Administrator sections.
  for (const section of ['g2p', 'p2g', 'treasury', 'audit']) ok(await U.admin.get(`/api/dashboards?period=month&section=${section}`));
  const a = ok(await U.admin.get(`${JAN}&section=p2g`)).lra;
  assert.equal(tile(a, 'collected').value, '50.00');
  const t = ok(await U.admin.get('/api/dashboards?period=year&section=treasury')).treasury;
  assert.ok(Array.isArray(t.gaps) && typeof t.missingCredits === 'number');
  const au = ok(await U.admin.get('/api/dashboards?period=year&section=audit')).audit;
  assert.ok(Array.isArray(au.channels) && Array.isArray(au.notifications));
});

test('maker dashboard counts a new portal batch and its payments in the current period', async () => {
  on();
  const before = ok(await U['mof.maker'].get('/api/dashboards?period=today&currency=USD')).maker;
  const rows = [{ name: 'Wallet One', msisdn: '231770000031', dfsp: 'wallet-a', amount: '11.00' },
    { name: 'Wallet Two', msisdn: '231770000032', dfsp: 'wallet-a', amount: '22.00' }];
  const b = ok(await U['mof.maker'].post('/api/g2p/portal-batches/submit').send({ name: 'Dash test', currency: 'USD', rows }), 201);
  const mid = ok(await U['mof.checker'].get('/api/dashboards?period=today')).checker;
  assert.ok(tile(mid, 'waiting').value >= 1);
  ok(await U['mof.checker'].post(`/api/g2p/batches/${b.id}/approve`).send({}));
  for (let i = 0; i < 50; i++) {
    if ((await db.query('SELECT status FROM batch WHERE id=$1', [b.id])).rows[0].status === 'COMPLETED') break;
    await new Promise(r => setTimeout(r, 100));
  }
  const after = ok(await U['mof.maker'].get('/api/dashboards?period=today&currency=USD')).maker;
  assert.equal(tile(after, 'batches').value, tile(before, 'batches').value + 1);
  assert.equal(tile(after, 'records').value, tile(before, 'records').value + 2);
  assert.equal(Number(tile(after, 'sent').value), Number(tile(before, 'sent').value) + 33);
  const c = ok(await U['mof.checker'].get('/api/dashboards?period=today')).checker;
  assert.ok(tile(c, 'approved').value >= 1);
});

test('reports: CSV, PDF and XLSX follow the period, match the dashboard, and every download is logged', async () => {
  on();
  const csv = (await U['lra.revenue'].get('/api/reports/p2g-collections.csv?period=custom&from=2020-01-01&to=2020-01-31&currency=USD')).text;
  const lines = csv.trim().split('\n');
  assert.equal(lines[0], 'Paid,Reference,Taxpayer,Service,Currency,Amount,Channel,Receipt,Transfer ID');
  assert.deepEqual(lines.slice(1, -1).map(l => l.split(',')[1]).sort(), ['T-A', 'T-D']);
  assert.equal(lines.at(-1), 'Total USD,,,,USD,50.00,,,');          // the same 50.00 as the dashboard tile
  const out = (await U['lra.revenue'].get('/api/reports/outstanding.csv?period=custom&from=2020-01-01&to=2020-01-31')).text;
  assert.match(out, /^T-C,Taxpayer T-C,BIZ-REG,USD,30\.00,.*,2020-01-25,\d+,High$/m);
  const pdf = await U['lra.revenue'].get('/api/reports/outstanding.pdf?period=custom&from=2020-01-01&to=2020-01-31').buffer(true)
    .parse((res, cb) => { const c = []; res.on('data', d => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
  const x = await U.admin.get('/api/reports/split-by-rule.xlsx?period=year').buffer(true)
    .parse((res, cb) => { const c = []; res.on('data', d => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
  assert.equal(x.status, 200);
  assert.equal(x.body.subarray(0, 2).toString(), 'PK');
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(x.body);
  assert.match(String(wb.worksheets[0].getCell('A1').value), /Revenue split by rule/);
  for (const k of ['g2p-batches', 'g2p-records', 'approvals']) assert.equal((await U['mof.maker'].get(`/api/reports/${k}.csv?period=year`)).status, 200, k);
  assert.equal((await U['mof.maker'].get('/api/reports/nothing.csv')).status, 404);
  assert.equal((await U['mof.maker'].get('/api/reports/g2p-batches.exe')).status, 404);
  const { rows } = await db.query("SELECT actor, entity_id, details FROM audit_log WHERE action = 'REPORT_DOWNLOADED' ORDER BY id");
  assert.ok(rows.length >= 7);
  assert.ok(rows.some(r => r.actor === 'lra.revenue' && r.entity_id === 'p2g-collections' && r.details.format === 'csv' && r.details.rows === 2));
  // Refused downloads are not logged as downloads.
  assert.ok(!rows.some(r => r.actor === 'mof.maker' && r.entity_id === 'p2g-collections'));
  // No secrets in a report.
  for (const body of [csv, out, pdf.body.toString('latin1')]) {
    assert.ok(!body.includes('dash-secret-value') && !body.includes('dash-password-1'));
  }
});
