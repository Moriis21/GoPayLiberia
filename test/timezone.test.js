// Dates in APP_TIMEZONE (default Africa/Monrovia), whatever the computer's clock. Needs an empty throwaway PostgreSQL
// database in TEST_DATABASE_URL. The clock of this process is set one hour ahead of Monrovia (UTC+1), the case where
// a due date of 14 Dec used to show as 13 Dec.
process.env.TZ = 'Africa/Lagos';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const time = require('../src/util/time');

test('time helper: calendar days stay the same day; moments are shown in APP_TIMEZONE', () => {
  delete process.env.APP_TIMEZONE;
  assert.equal(time.tz(), 'Africa/Monrovia');
  assert.equal(time.dayLabel('2026-12-14'), '14 Dec 2026');
  assert.equal(time.dateTime('2026-12-14T23:30:00Z'), '14 Dec 2026, 23:30');      // Monrovia is UTC+0
  assert.equal(time.calendarDay('2026-12-14T23:30:00Z'), '2026-12-14');
  process.env.APP_TIMEZONE = 'Africa/Lagos';
  try {
    assert.equal(time.dateTime('2026-12-14T23:30:00Z'), '15 Dec 2026, 00:30');
    assert.equal(time.dayLabel('2026-12-14'), '14 Dec 2026');                       // a due date never moves
  } finally { delete process.env.APP_TIMEZONE; }
  process.env.APP_TIMEZONE = 'Not/A_Zone';
  try { assert.equal(time.tz(), 'Africa/Monrovia'); } finally { delete process.env.APP_TIMEZONE; }
});

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('time zone skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
const PIN = String(crypto.randomInt(1000, 10000));   // made up for this run only
Object.assign(process.env, { DATABASE_URL: DB, JWT_SECRET: 'tz-secret', DEMO_PASSWORD: 'tz-password-1', MOJALOOP_MODE: 'mock',
  SYNC_EXECUTION: 'true', MOCK_LATENCY_MS: '0', USSD_ENABLED: 'true', USSD_DEMO_PIN: PIN, PAY_CODES_ENABLED: 'true',
  PUBLIC_BASE_URL: 'https://pay.example.gov.lr' });
delete process.env.SMTP_HOST;
delete process.env.USSD_SHORT_CODE;
delete process.env.APP_TIMEZONE;

const request = require('supertest');
const { Pool } = require('pg');
const { Session } = require('../public/ussd-core');
const ROOT = path.join(__dirname, '..');
let app, db, notify, rev;

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  notify = require('../src/notify/service');
  app = require('../src/app').buildApp();
  rev = request.agent(app);
  assert.equal((await rev.post('/api/auth/login').send({ username: 'lra.revenue', password: 'tz-password-1' })).status, 200);
});
test.after(async () => { await db.pool.end(); });
const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };

test('a due date of 14 Dec shows as 14 Dec in every message and screen', async () => {
  assert.equal(new Date(2026, 11, 14).getTimezoneOffset(), -60, 'this test runs with the clock at UTC+1');
  const svc = ok(await rev.get('/api/p2g/services')).find(s => s.code === 'BIZ-REG');
  const o = ok(await rev.post('/api/p2g/obligations').send({ serviceId: svc.id, taxpayerName: 'Date Test', amountDue: '10.00', dueDate: '2026-12-14',
    citizenMsisdn: '231555004001', citizenEmail: 'date@example.org' }), 201);
  await notify.processEvents();
  await notify.runReminders(new Date('2026-12-12T12:00:00Z'));
  await notify.runReminders(new Date('2026-12-14T12:00:00Z'));
  const m = (await db.query('SELECT channel, type, body FROM message WHERE item_id=$1 ORDER BY id', [o.reference])).rows;
  const bodies = m.filter(x => ['BILL_ISSUED', 'REMINDER', 'REMINDER_DUE'].includes(x.type));
  assert.equal(bodies.length, 6);   // bill, reminder 2 days before, reminder on the day: SMS and email each
  for (const x of bodies) {
    assert.ok(!/13 Dec/.test(x.body), `${x.type} ${x.channel}: ${x.body}`);
    assert.match(x.body, x.channel === 'SMS' ? /due 14 Dec 2026\./ : /Due date: 14 Dec 2026/, `${x.type} ${x.channel}`);
  }
  // Portal: the reference list and panel get the calendar day itself.
  const list = ok(await rev.get('/api/p2g/obligations'));
  assert.equal(list.find(x => x.reference === o.reference).due_date, '2026-12-14');
  // The payment notice.
  const notice = await rev.get(`/api/p2g/obligations/${o.reference}/notice`);
  assert.match(notice.text, /<dt>Due date<\/dt><dd>14 Dec 2026<\/dd>/);
  // The Pay now page's data.
  const code = (await db.query('SELECT code FROM pay_code WHERE reference=$1', [o.reference])).rows[0].code;
  assert.equal(ok(await request(app).get(`/api/paycode/${code}`)).dueDate, '2026-12-14');
  // Every page is told the app's time zone.
  const tz = await request(app).get('/app-tz.js');
  assert.equal(tz.text, 'window.APP_TZ="Africa/Monrovia";');
  // USSD: pay with the code, then "last receipt" shows the day in Monrovia time.
  const receipts = new Map();
  const api = async (method, url, body) => { const r = await request(app)[method.toLowerCase()](url).send(body); return { status: r.status, body: r.body }; };
  const s = Session({ api, msisdn: '231555000001', shortCode: '*227#', demoPin: false, payCodes: true,
    store: { get: k => receipts.get(k) || null, set: (k, v) => receipts.set(k, v) } });
  await s.input(`*227*${code}#`); await s.input('1');
  assert.match((await s.input(PIN)).text, /^Payment successful/);
  const { rows: [rc] } = await db.query(`SELECT issued_at FROM receipt WHERE reference=$1 AND party='CITIZEN'`, [o.reference]);
  const s2 = Session({ api, msisdn: '231555000001', shortCode: '*227#', demoPin: false, store: { get: () => receipts.get('231555000001'), set: () => {} } });
  await s2.input('*227#'); await s2.input('3');
  const last = await s2.input(PIN);
  assert.ok(last.text.endsWith(`\n${time.calendarDay(rc.issued_at)}`), last.text);
  // Payment received SMS: the payment day in Monrovia time.
  await notify.processEvents();
  const paid = (await db.query(`SELECT body FROM message WHERE item_id=$1 AND type='PAYMENT_RECEIVED' AND channel='SMS'`, [o.reference])).rows[0];
  const { rows: [po] } = await db.query('SELECT paid_at FROM payment_obligation WHERE reference=$1', [o.reference]);
  assert.ok(paid.body.includes(` on ${time.dayLabel(po.paid_at)}.`), paid.body);
});
