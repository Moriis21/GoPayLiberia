// Receipt verification (extra). Needs an empty throwaway PostgreSQL database in TEST_DATABASE_URL.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('verify skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
Object.assign(process.env, { DATABASE_URL: DB, JWT_SECRET: 'verify-secret', DEMO_PASSWORD: 'verify-password-1', MOJALOOP_MODE: 'mock',
  SYNC_EXECUTION: 'true', MOCK_LATENCY_MS: '0', RECEIPT_VERIFY_ENABLED: 'true' });
delete process.env.PUBLIC_BASE_URL;

const request = require('supertest');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..');
let app, db;
const S = {};

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  app = require('../src/app').buildApp();
  const rev = request.agent(app);
  assert.equal((await rev.post('/api/auth/login').send({ username: 'lra.revenue', password: 'verify-password-1' })).status, 200);
  const svc = (await rev.get('/api/p2g/services')).body.find(s => s.code === 'BIZ-REG');
  const o = (await rev.post('/api/p2g/obligations').send({ serviceId: svc.id, taxpayerName: 'Private Person', amountDue: '48.75',
    citizenMsisdn: '231555004444', citizenEmail: 'private@example.org' })).body;
  const pay = await request(app).post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-DOM', reference: o.reference, amount: '48.75', currency: 'USD' });
  assert.equal(pay.status, 200, pay.text);
  Object.assign(S, { ref: o.reference, rc: pay.body.receipt.receipt_no, tid: pay.body.transferId });
  S.ra = (await db.query("SELECT receipt_no FROM receipt WHERE reference=$1 AND party='AGENCY'", [o.reference])).rows[0].receipt_no;
});
test.after(async () => { await db.pool.end(); });

test('a real receipt is Valid, with no personal data', async () => {
  const r = await request(app).get(`/api/verify/${S.rc}`);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body).sort(), ['agency', 'amount', 'currency', 'date', 'kind', 'receiptNo', 'reference', 'service', 'transferId', 'valid']);
  assert.equal(r.body.valid, true);
  assert.equal(r.body.receiptNo, S.rc);
  assert.equal(r.body.kind, 'Payment receipt');
  assert.equal(r.body.agency, 'Liberia Revenue Authority (Demo)');
  assert.equal(r.body.service, 'Business registration fee');
  assert.equal(r.body.amount, '48.75'); assert.equal(r.body.currency, 'USD');
  assert.equal(r.body.reference, S.ref);
  assert.equal(r.body.transferId, `${S.tid.slice(0, 8)}...`);
  for (const secret of ['Private Person', '231555004444', 'private@example.org', '231555000001', S.tid]) assert.ok(!r.text.includes(secret), secret);
  assert.equal(r.headers['cache-control'], 'no-store');
  // Lower case works too; the agency's own receipt verifies as well.
  assert.equal((await request(app).get(`/api/verify/${S.rc.toLowerCase()}`)).body.valid, true);
  assert.equal((await request(app).get(`/api/verify/${S.ra}`)).body.kind, 'Agency receipt');
});

test('an unknown or malformed number is Not found', async () => {
  const r = await request(app).get('/api/verify/RC-20990101-ABCDEF');
  assert.equal(r.status, 404);
  assert.deepEqual(r.body, { valid: false, receiptNo: 'RC-20990101-ABCDEF' });
  const bad = await request(app).get(`/api/verify/${encodeURIComponent('<script>alert(1)</script>')}`);
  assert.equal(bad.status, 404);
  assert.equal(bad.body.valid, false);
  assert.equal((await request(app).get('/api/verify/x/qr.png')).status, 404);
});

test('the public page and the QR code on the receipt', async () => {
  const page = await request(app).get(`/verify/${S.rc}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>Verify a GoPay receipt<\/title>/);
  assert.match(page.text, /No personal details are shown/);
  const qr = await request(app).get(`/api/verify/${S.rc}/qr.png`).buffer(true).parse((res, cb) => { const d = []; res.on('data', c => d.push(c)); res.on('end', () => cb(null, Buffer.concat(d))); });
  assert.equal(qr.status, 200);
  assert.equal(qr.headers['content-type'], 'image/png');
  assert.deepEqual([...qr.body.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.deepEqual((await request(app).get('/api/verify/config')).body, { enabled: true });
});

test('switched off: no page, no answers, no QR', async () => {
  process.env.RECEIPT_VERIFY_ENABLED = 'false';
  try {
    assert.deepEqual((await request(app).get('/api/verify/config')).body, { enabled: false });
    assert.equal((await request(app).get(`/api/verify/${S.rc}`)).status, 404);
    assert.equal((await request(app).get(`/api/verify/${S.rc}/qr.png`)).status, 404);
    const p = await request(app).get(`/verify/${S.rc}`);
    assert.notEqual(p.status, 200);
  } finally { process.env.RECEIPT_VERIFY_ENABLED = 'true'; }
});

test('rate-limited: at most 30 checks a minute from one address', async () => {
  let status = 200, n = 0;
  while (status !== 429 && n < 40) { status = (await request(app).get(`/api/verify/${S.rc}`)).status; n++; }
  assert.equal(status, 429);
  assert.ok(n <= 31, `limited after ${n} checks`);
});
