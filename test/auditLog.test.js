// Full audit log (AUDIT_LOG_UI_ENABLED) and page dashboards (PAGE_DASHBOARDS_ENABLED). Needs an empty throwaway PostgreSQL
// database in TEST_DATABASE_URL.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('audit log skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
const SECRET = 'audit-jwt-secret-value';
const PASSWORD = 'audit-password-1';
Object.assign(process.env, { MOBILE_DEVICE_MODE: 'false', DATABASE_URL: DB, JWT_SECRET: SECRET, DEMO_PASSWORD: PASSWORD, MOJALOOP_MODE: 'mock',
  SYNC_EXECUTION: 'true', MOCK_LATENCY_MS: '0', APP_TIMEZONE: 'Africa/Monrovia' });
const FLAGS = ['PAGE_DASHBOARDS_ENABLED', 'AUDIT_LOG_UI_ENABLED', 'DASHBOARDS_ENABLED', 'REPORTS_ENABLED', 'MANUAL_BATCH_ENABLED'];
for (const k of FLAGS) delete process.env[k];

const request = require('supertest');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..');
let app, db, log;
const U = {};
const TOKENS = [];
const on = () => Object.assign(process.env, { PAGE_DASHBOARDS_ENABLED: 'true', AUDIT_LOG_UI_ENABLED: 'true', REPORTS_ENABLED: 'true', MANUAL_BATCH_ENABLED: 'true' });
const off = () => { for (const k of FLAGS) delete process.env[k]; };
const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };
const signIn = async u => {
  const a = request.agent(app);
  const r = ok(await a.post('/api/auth/login').send({ username: u, password: PASSWORD }));
  TOKENS.push(r.token);
  return a;
};
const rows = async (where = 'TRUE', p = []) => { await log.flush(); return (await db.query(`SELECT * FROM activity_log WHERE ${where} ORDER BY id`, p)).rows; };
async function issueBill(amount) {
  const s = (await db.query("SELECT id FROM service WHERE code = 'BIZ-REG' AND currency = 'USD'")).rows[0];
  return ok(await U['lra.revenue'].post('/api/p2g/obligations').send({ serviceId: s.id, taxpayerName: 'Log Test', amountDue: amount, citizenMsisdn: '231555000001' }), 201).reference;
}
const pay = (ref, amount, referer) => request(app).post('/api/citizen/pay').set('Referer', referer || 'http://localhost/citizen.html')
  .send({ msisdn: '231555000001', alias: 'LRA-DOM', reference: ref, amount, currency: 'USD' });

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  log = require('../src/activity/log');
  app = require('../src/app').buildApp();
});
test.after(async () => { await db.pool.end(); });

test('settings off: no audit log page, no page dashboards, nothing new recorded', async () => {
  off();
  U['lra.revenue'] = await signIn('lra.revenue');
  await request(app).post('/api/auth/login').send({ username: 'lra.revenue', password: 'wrong-one' });
  assert.deepEqual(ok(await U['lra.revenue'].get('/api/features')), { manualBatch: false, dashboards: false, reports: false });
  assert.equal((await U['lra.revenue'].get('/api/audit-log')).status, 404);
  assert.equal((await U['lra.revenue'].get('/api/page-dashboards/references')).status, 404);
  const ref = await issueBill('3.00');
  ok(await pay(ref, '3.00'));
  assert.equal((await rows()).length, 0);
  // The old pages answer as before.
  ok(await U['lra.revenue'].get('/api/p2g/obligations'));
});

test('every sign-in type is recorded, with the reason for a failure', async () => {
  on();
  for (const u of ['admin', 'mof.maker', 'mof.checker', 'lra.revenue']) U[u] = await signIn(u);
  await request(app).post('/api/auth/login').send({ username: 'mof.maker', password: 'not-the-password' });
  await request(app).post('/api/auth/login').send({ username: 'nobody.here', password: 'whatever-it-is' });
  const empty = await request(app).post('/api/auth/login').send({ username: 'mof.checker' });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.error, 'Enter your password');
  assert.equal((await request(app).post('/api/auth/login').send({ username: 'mof.checker', password: '' })).status, 400);
  assert.equal((await request(app).post('/api/auth/login').send({ password: 'x' })).body.error, 'Enter your username');
  const out = await signIn('mof.checker');
  ok(await out.post('/api/auth/logout'));
  await U['mof.maker'].post('/api/auth/password').send({ currentPassword: 'wrong-current-1', newPassword: 'another-new-pass-9' });
  const expired = jwt.sign({ id: 2, username: 'mof.maker', role: 'MAKER', agencyId: 1, exp: Math.floor(Date.now() / 1000) - 60 }, SECRET);
  TOKENS.push(expired);
  assert.equal((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${expired}`)).status, 401);
  await request(app).get('/api/auth/me').set('Authorization', `Bearer ${expired}`);   // the same session is recorded once
  const r = await rows("category = 'login'");
  const by = a => r.filter(x => x.action === a);
  assert.ok(by('LOGIN_SUCCESS').length >= 5);
  assert.deepEqual(by('LOGIN_SUCCESS').find(x => x.actor === 'mof.maker') && ['MAKER', 1], [by('LOGIN_SUCCESS').find(x => x.actor === 'mof.maker').role, by('LOGIN_SUCCESS').find(x => x.actor === 'mof.maker').agency_id]);
  const failed = Object.fromEntries(by('LOGIN_FAILED').map(x => [x.actor, x.reason]));
  assert.equal(failed['mof.maker'], 'Wrong password');
  assert.equal(failed['nobody.here'], 'Unknown username');
  assert.equal(failed['mof.checker'], 'No password entered');
  assert.ok(by('LOGIN_FAILED').every(x => x.result === 'failed' && x.ip));
  assert.equal(by('LOGOUT').length, 1);
  assert.equal(by('PASSWORD_CHANGE_FAILED')[0].reason, 'Your current password is not correct');
  assert.equal(by('SESSION_EXPIRED').length, 1);
  assert.equal(by('SESSION_EXPIRED')[0].actor, 'mof.maker');
});

test('a payment shows its whole story in order; a failed payment is recorded with its reason', async () => {
  on();
  const ref = await issueBill('2.50');
  // Bill issued is timed by the database clock, the citizen's steps by the app clock (about 1 ms apart here). A citizen looks
  // a bill up seconds or days later; a short pause keeps the two clocks from meeting in the same millisecond.
  await new Promise(r => setTimeout(r, 25));
  ok(await request(app).post('/api/citizen/lookup').set('Referer', 'http://localhost/ussd.html').send({ alias: 'LRA-DOM', reference: ref, msisdn: '231555000001' }));
  const p = ok(await pay(ref, '2.50', 'http://localhost/ussd.html'));
  const t = ok(await U.admin.get(`/api/audit-log/timeline/bill/${ref}`));
  const titles = t.items.map(i => i.title);
  const at = s => titles.indexOf(s);
  for (const s of ['Bill issued', 'Find my bill (lookup)', 'Amount checked', 'Citizen confirms', 'Transfer started', 'Bill credited and split recorded', 'Payment COMMITTED', 'Receipt issued'])
    assert.ok(at(s) >= 0, `${s} missing from ${titles.join(', ')}`);
  assert.ok(at('Bill issued') < at('Find my bill (lookup)') && at('Find my bill (lookup)') < at('Amount checked') && at('Amount checked') < at('Citizen confirms')
    && at('Citizen confirms') < at('Transfer started') && at('Transfer started') < at('Payment COMMITTED'), `order: ${titles.join(' | ')}`);
  const steps = await rows('entity_id = $1', [ref]);
  assert.ok(steps.every(x => x.channel === 'USSD'));
  assert.equal(steps.find(x => x.action === 'PAYMENT_COMMITTED').details.transferId, p.transferId);
  assert.equal(steps.find(x => x.action === 'CITIZEN_CONFIRMED').details.payer, '****0001');
  // Paying the same bill again fails: the result and the reason are recorded.
  const again = await pay(ref, '2.50');
  assert.notEqual(again.status, 200);
  const f = (await rows("entity_id = $1 AND action = 'PAYMENT_FAILED'", [ref]))[0];
  assert.equal(f.result, 'failed');
  assert.ok(f.reason);
});

test('a failed log write never stops a payment', async () => {
  on();
  const ref = await issueBill('1.75');
  log.test.failWrites = true;
  try {
    ok(await request(app).post('/api/citizen/lookup').send({ alias: 'LRA-DOM', reference: ref, msisdn: '231555000001' }));
    const p = ok(await pay(ref, '1.75'));
    assert.ok(p.ok && p.transferId);
  } finally { log.test.failWrites = false; }
  assert.equal((await db.query('SELECT status FROM payment_obligation WHERE reference = $1', [ref])).rows[0].status, 'PAID');
  assert.equal((await rows('entity_id = $1', [ref])).length, 0);
});

test('the log is insert-only', async () => {
  await rows();
  await assert.rejects(db.query("UPDATE activity_log SET actor = 'someone' WHERE id = (SELECT min(id) FROM activity_log)"), /insert-only/);
  await assert.rejects(db.query('DELETE FROM activity_log'), /insert-only/);
});

test('no password, PIN, token or secret is ever in a log row; phone numbers and emails are masked', async () => {
  on();
  const all = JSON.stringify((await rows()).concat((await db.query('SELECT * FROM audit_log')).rows));
  for (const s of [PASSWORD, 'not-the-password', 'wrong-current-1', 'another-new-pass-9', 'whatever-it-is', SECRET, ...TOKENS]) assert.ok(!all.includes(s), `found ${s.slice(0, 12)}`);
  assert.ok(!/231555000001/.test(JSON.stringify(await rows())));
  const list = ok(await U.admin.get('/api/audit-log?period=today'));
  assert.ok(!JSON.stringify(list).includes('231555000001'));
  assert.equal(log.clean({ password: 'x', pin: '1234', token: 'abc', email: 'someone@example.org', msisdn: '231770000011', note: 'call 231770000011' }).note, 'call ****0011');
  assert.deepEqual(Object.keys(log.clean({ password: 'x', pin: '1', token: 'a', apiKey: 'k', email: 'a@b.org' })), ['email']);
});

test('each role sees only its own agency, in the log and in the page dashboards', async () => {
  on();
  const ref = (await db.query("SELECT reference FROM payment_obligation WHERE taxpayer_name = 'Log Test' AND status = 'PAID' ORDER BY created_at LIMIT 1")).rows[0].reference;
  const maker = ok(await U['mof.maker'].get('/api/audit-log?period=today'));
  assert.ok(maker.rows.length > 0);
  assert.ok(!maker.rows.some(r => r.entityId === ref || r.actor === 'lra.revenue' || r.actor === 'citizen'));
  const lra = ok(await U['lra.revenue'].get('/api/audit-log?period=today'));
  assert.ok(lra.rows.some(r => r.entityId === ref) && !lra.rows.some(r => r.actor === 'mof.maker'));
  const admin = ok(await U.admin.get('/api/audit-log?period=today'));
  assert.ok(admin.rows.some(r => r.actor === 'mof.maker') && admin.rows.some(r => r.actor === 'lra.revenue'));
  assert.equal((await U['mof.maker'].get(`/api/audit-log/timeline/bill/${ref}`)).status, 404);
  const lraEntry = lra.rows[0].id;
  assert.equal((await U['mof.maker'].get(`/api/audit-log/entry/${lraEntry}`)).status, 404);
  ok(await U['lra.revenue'].get(`/api/audit-log/entry/${lraEntry}`));
  // Filters.
  const failed = ok(await U.admin.get('/api/audit-log?period=today&category=login&result=failed'));
  assert.ok(failed.rows.length >= 3 && failed.rows.every(r => r.result === 'failed' && r.category === 'login'));
  assert.ok(ok(await U.admin.get(`/api/audit-log?period=today&ref=${ref}`)).rows.every(r => r.entityId === ref));
  // Page dashboards.
  const matrix = { admin: ['users', 'disbursements', 'references', 'reports', 'logs'], 'mof.maker': ['maker-batches', 'logs'], 'mof.checker': ['checker-batches', 'logs'],
    'lra.revenue': ['references', 'reports', 'logs'] };
  const all = ['users', 'disbursements', 'references', 'reports', 'maker-batches', 'checker-batches', 'logs'];
  for (const [u, pages] of Object.entries(matrix)) for (const pg of all) {
    const r = await U[u].get(`/api/page-dashboards/${pg}?period=today`);
    assert.equal(r.status, pages.includes(pg) ? 200 : 403, `${u} ${pg}`);
    if (r.status === 200) assert.ok(Array.isArray(r.body.tiles) && r.body.tiles.length && r.body.charts.length);
  }
  const lraLogs = ok(await U['lra.revenue'].get('/api/page-dashboards/logs?period=today'));
  const adminLogs = ok(await U.admin.get('/api/page-dashboards/logs?period=today'));
  assert.ok(lraLogs.tiles.find(t => t.key === 'actions').value < adminLogs.tiles.find(t => t.key === 'actions').value);
  const users = ok(await U.admin.get('/api/page-dashboards/users?period=today'));
  assert.ok(users.tiles.find(t => t.key === 'logins').value >= 5);
  assert.ok(users.tiles.find(t => t.key === 'failed').value >= 3);
  const refs = ok(await U['lra.revenue'].get('/api/page-dashboards/references?period=today&currency=USD'));
  assert.ok(refs.tiles.find(t => t.key === 'paid').value >= 2);
  assert.equal(ok(await U['lra.revenue'].get('/api/page-dashboards/references?period=custom&from=2019-01-01&to=2019-01-31')).empty, true);
});

test('the filtered log downloads as CSV, PDF and Excel, and the download is itself logged', async () => {
  on();
  const csv = (await U.admin.get('/api/audit-log/export.csv?period=today&category=login')).text;
  assert.match(csv.split('\n')[0], /^Time,Who,Role,Agency,What,Object,Result,Reason,Channel,IP address/);
  assert.match(csv, /Sign-in failed/);
  assert.ok(!csv.includes(PASSWORD) && !csv.includes(SECRET));
  const bin = path => U.admin.get(path).buffer(true).parse((res, cb) => { const c = []; res.on('data', d => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
  assert.equal((await bin('/api/audit-log/export.pdf?period=today')).body.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await bin('/api/audit-log/export.xlsx?period=today')).body.subarray(0, 2).toString(), 'PK');
  const d = (await db.query("SELECT details FROM audit_log WHERE action = 'REPORT_DOWNLOADED' AND entity_id = 'audit-log' ORDER BY id")).rows;
  assert.equal(d.length, 3);
  assert.equal(d[0].details.filters.category, 'login');
  // A refused report download is recorded as refused.
  assert.equal((await U['mof.maker'].get('/api/reports/outstanding.csv?period=today')).status, 403);
  assert.equal((await rows("action = 'REPORT_DOWNLOAD_REFUSED' AND actor = 'mof.maker'")).length, 1);
});
