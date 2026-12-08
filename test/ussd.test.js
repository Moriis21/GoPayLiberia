// USSD feature-phone payments (extra). Needs an empty throwaway PostgreSQL database in TEST_DATABASE_URL.
// The session in public/ussd-core.js is driven exactly as the phone page drives it, against the real app.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('ussd skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
const PIN = String(crypto.randomInt(1000, 10000));   // made up for this run only
Object.assign(process.env, { DATABASE_URL: DB, JWT_SECRET: 'ussd-secret', DEMO_PASSWORD: 'ussd-password-1', MOJALOOP_MODE: 'mock',
  SYNC_EXECUTION: 'true', MOCK_LATENCY_MS: '0', USSD_ENABLED: 'true', USSD_DEMO_PIN: PIN });
delete process.env.SMTP_HOST;
delete process.env.USSD_SHORT_CODE;

const request = require('supertest');
const { Pool } = require('pg');
const { Session } = require('../public/ussd-core');
const ROOT = path.join(__dirname, '..');
let app, db, notify, rev;
const WALLET = '231555000001';
const WRONG_PIN = PIN === '1111' ? '2222' : '1111';

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  notify = require('../src/notify/service');
  app = require('../src/app').buildApp();
  rev = request.agent(app);
  assert.equal((await rev.post('/api/auth/login').send({ username: 'lra.revenue', password: 'ussd-password-1' })).status, 200);
});
test.after(async () => { await db.pool.end(); });

const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };
async function issue(body = {}) {
  const svc = ok(await rev.get('/api/p2g/services')).find(s => s.code === 'BIZ-REG');
  return ok(await rev.post('/api/p2g/obligations').send({ serviceId: svc.id, taxpayerName: 'Ussd Test', amountDue: '25.00', ...body }), 201);
}
const status = async ref => (await db.query('SELECT status FROM payment_obligation WHERE reference=$1', [ref])).rows[0].status;
// The phone page's api(): every call is recorded so the tests can see which endpoints were used.
function phone({ onLookup } = {}) {
  const calls = [];
  const receipts = new Map();
  const api = async (method, url, body) => {
    calls.push({ method, url, body });
    const r = await request(app)[method.toLowerCase()](url).send(body);
    const out = { status: r.status, body: r.body };
    if (onLookup && url === '/api/citizen/lookup' && r.status === 200) onLookup(out.body);
    return out;
  };
  const store = { get: m => receipts.get(m) || null, set: (m, t) => receipts.set(m, t) };
  const open = () => Session({ api, msisdn: WALLET, shortCode: '*227#', demoPin: false, store });
  return { calls, open, urls: () => calls.map(c => c.url) };
}
async function run(s, keys) { let scr; for (const k of keys) scr = await s.input(k); return scr; }

test('USSD pays through the same citizen endpoints as Sapo Wallet; payment received SMS follows; last receipt', async () => {
  const o = await issue({ citizenMsisdn: '231555004321' });
  const p = phone();
  const s = p.open();
  let scr = await s.input('*227#');
  assert.match(scr.text, /^GoPay Liberia\n1\. Pay government\n2\. Check a bill\n3\. My last receipt\n0\. Exit$/);
  scr = await run(s, ['1', '1']);
  assert.equal(scr.text, 'Enter payment reference');
  scr = await s.input(o.reference.toLowerCase());
  assert.match(scr.text, /Liberia Revenue Authority\nBusiness registration fee\nUssd Test\nUSD 25\.00\nFee: 0\.00\n1\. Confirm\n2\. Cancel/);
  scr = await s.input('1');
  assert.ok(scr.mask && /4-digit wallet PIN/.test(scr.text));
  scr = await s.input(WRONG_PIN);
  assert.match(scr.text, /Wrong PIN\. 2 tries left/);
  assert.equal(await status(o.reference), 'UNPAID');
  scr = await s.input(PIN);
  assert.ok(scr.done);
  assert.match(scr.text, /^Payment successful\. Receipt RC-\d{8}-[0-9A-F]{6}, USD 25\.00\. An SMS confirmation follows\.$/);
  assert.equal(await status(o.reference), 'PAID');
  // Only existing citizen endpoints, plus the demo PIN check.
  assert.deepEqual([...new Set(p.urls())], ['/api/citizen/billers', '/api/citizen/lookup', '/api/ussd/pin', '/api/citizen/pay']);
  // The normal "payment received" notification goes out.
  await notify.processEvents();
  const { rows } = await db.query("SELECT body FROM message WHERE item_id=$1 AND type='PAYMENT_RECEIVED' AND channel='SMS'", [o.reference]);
  assert.equal(rows.length, 1);
  // 3. My last receipt, for this phone number.
  const s2 = p.open();
  scr = await run(s2, ['*227#', '3', PIN]);
  assert.match(scr.text, new RegExp(`^Last receipt\\nRC-\\d{8}-[0-9A-F]{6}\\nLiberia Revenue Authority\\nRef ${o.reference}\\nUSD 25\\.00\\n\\d{4}-\\d{2}-\\d{2}$`));
  // Paying the same reference again is refused with the usual message.
  const s3 = p.open();
  scr = await run(s3, ['*227#', '1', '1', o.reference]);
  assert.ok(scr.done && /already been paid/i.test(scr.text) && /Nothing was charged/.test(scr.text), scr.text);
});

test('a wrong reference shows the plain error and pays nothing', async () => {
  const p = phone();
  const s = p.open();
  const scr = await run(s, ['*227#', '1', '1', 'LRA-D-NOPE00']);
  assert.ok(scr.done);
  assert.ok(scr.text.split('\n')[0].length <= 110);
  assert.match(scr.text, /reference/i);
  assert.match(scr.text, /Nothing was charged\.$/);
  assert.ok(!p.urls().includes('/api/citizen/pay'));
  // An unknown code and an invalid menu choice.
  assert.equal((await p.open().input('*123#')).text, 'Unknown USSD code.');
  const s2 = p.open();
  await s2.input('*227#');
  assert.match((await s2.input('7')).text, /^Invalid choice\./);
  assert.ok((await s2.input('0')).done);
});

test('Cancel, End and the 180 s timeout release the held transfer like Sapo Wallet; nothing is paid', async () => {
  const o = await issue();
  let n = 0;
  // In pivotal mode the lookup holds the citizen's transfer; here a hold ID is added to check it is released.
  const p = phone({ onLookup: b => { b.holdId = `HOLD-${++n}`; } });
  const s = p.open();
  let scr = await run(s, ['*227#', '1', '1', o.reference]);
  assert.match(scr.text, /1\. Confirm/);
  scr = await s.input('2');
  assert.equal(scr.text, 'Payment cancelled. Nothing was charged.');
  const rel = p.calls.filter(c => c.url === '/api/citizen/release');
  assert.deepEqual(rel.map(c => c.body), [{ holdId: 'HOLD-1', msisdn: WALLET }]);

  const t = p.open();
  await run(t, ['*227#', '1', '1', o.reference, '1']);   // waiting for the PIN
  scr = await t.timeout();
  assert.equal(scr.text, 'Session timed out. Nothing was charged.');
  assert.equal((await t.input(PIN)).text, 'Session ended.');

  const e = p.open();
  await run(e, ['*227#', '1', '1', o.reference]);
  assert.equal((await e.hangup()).text, 'Session ended. Nothing was charged.');

  assert.deepEqual(p.calls.filter(c => c.url === '/api/citizen/release').map(c => c.body.holdId), ['HOLD-1', 'HOLD-2', 'HOLD-3']);
  assert.ok(!p.urls().includes('/api/citizen/pay'));
  assert.equal(await status(o.reference), 'UNPAID');
  // Three wrong PINs end the session and release the hold.
  const w = p.open();
  await run(w, ['*227#', '1', '1', o.reference, '1', WRONG_PIN, WRONG_PIN]);
  scr = await w.input(WRONG_PIN);
  assert.ok(scr.done && /Wrong PIN/.test(scr.text) && /Nothing was charged/.test(scr.text), scr.text);
  assert.equal(p.calls.filter(c => c.url === '/api/citizen/release').length, 4);
  assert.equal(await status(o.reference), 'UNPAID');
});

test('Check a bill shows the amount and status without paying', async () => {
  const o = await issue();
  const p = phone({ onLookup: b => { b.holdId = 'HOLD-CHECK'; } });
  let scr = await run(p.open(), ['*227#', '2', '1', o.reference]);
  assert.equal(scr.text, `Liberia Revenue Authority\nBusiness registration fee\nRef ${o.reference}\nAmount: USD 25.00\nStatus: UNPAID`);
  assert.ok(!p.urls().includes('/api/citizen/pay'));
  assert.deepEqual(p.calls.filter(c => c.url === '/api/citizen/release').map(c => c.body.holdId), ['HOLD-CHECK']);
  assert.equal(await status(o.reference), 'UNPAID');
  // A paid reference shows PAID.
  ok(await request(app).post('/api/citizen/pay').send({ msisdn: WALLET, alias: 'LRA-DOM', reference: o.reference, amount: '25.00', currency: 'USD' }));
  scr = await run(p.open(), ['*227#', '2', '1', o.reference]);
  assert.equal(scr.text, `Ref ${o.reference}\nStatus: PAID\nNothing to pay.`);
});

test('bill and reminder messages carry the USSD steps; the agency can switch them off', async () => {
  const o = await issue({ citizenMsisdn: '231555002227', citizenEmail: 'ussd@example.org', dueDate: new Date().toISOString().slice(0, 10) });
  await notify.processEvents();
  const q = async ref => (await db.query('SELECT channel, type, body FROM message WHERE item_id=$1 ORDER BY id', [ref])).rows;
  let m = await q(o.reference);
  const bill = m.find(x => x.type === 'BILL_ISSUED' && x.channel === 'SMS');
  const how = m.find(x => x.type === 'USSD_HOW_TO');
  const email = m.find(x => x.channel === 'EMAIL');
  assert.ok(bill.body.length <= 160 && how.body.length <= 160);
  assert.equal(how.body, `LRA: No smartphone? Dial *227#, choose 1 Pay government, enter ref ${o.reference}, confirm with your wallet PIN.`);
  assert.match(email.body, /Ways to pay:\n1\. Any bank or mobile wallet app/);
  assert.match(email.body, /2\. Scan the QR code on the attached payment notice/);
  assert.match(email.body, new RegExp(`3\\. Any phone, no internet needed: dial \\*227#, choose 1 Pay government, then 1 Domestic fee, enter reference ${o.reference}`));
  // Reminders carry the USSD line too (due today).
  const sent = await notify.runReminders(new Date());
  assert.ok(sent.some(x => x.item_id === o.reference && x.type === 'USSD_HOW_TO'));
  // Setting off: no USSD SMS, email back to the plain line.
  ok(await rev.put('/api/notify/settings').send({ smsOn: true, emailOn: true, reminderDays: 2, senderName: 'LRA', ussdOn: false }));
  assert.equal(ok(await rev.get('/api/notify/settings')).ussd_on, false);
  const b = await issue({ citizenMsisdn: '231555002228', citizenEmail: 'off@example.org' });
  await notify.processEvents();
  m = await q(b.reference);
  assert.deepEqual(m.map(x => x.type).sort(), ['BILL_ISSUED', 'BILL_ISSUED']);
  assert.ok(!/Ways to pay/.test(m.find(x => x.channel === 'EMAIL').body));
  // A save without ussdOn keeps the current value.
  ok(await rev.put('/api/notify/settings').send({ smsOn: true, emailOn: true, reminderDays: 2, senderName: 'LRA' }));
  assert.equal(ok(await rev.get('/api/notify/settings')).ussd_on, false);
  ok(await rev.put('/api/notify/settings').send({ smsOn: true, emailOn: true, reminderDays: 2, senderName: 'LRA', ussdOn: true }));
});

test('USSD_ENABLED off: page reports it, PIN check is closed, no USSD steps in messages', async () => {
  const c = ok(await request(app).get('/api/ussd/config'));
  assert.deepEqual(c, { enabled: true, shortCode: '*227#', sessionSeconds: 180, demoPin: false, officialReceipt: true });   // officialReceipt: OFFICIAL_RECEIPTS_ENABLED (on by default)
  process.env.USSD_ENABLED = 'false';
  try {
    assert.equal(ok(await request(app).get('/api/ussd/config')).enabled, false);
    assert.equal((await request(app).post('/api/ussd/pin').send({ pin: PIN, msisdn: WALLET })).status, 404);
    const o = await issue({ citizenMsisdn: '231555002229' });
    await notify.processEvents();
    const { rows } = await db.query('SELECT type FROM message WHERE item_id=$1', [o.reference]);
    assert.deepEqual(rows.map(x => x.type), ['BILL_ISSUED']);
  } finally { process.env.USSD_ENABLED = 'true'; }
  // Without USSD_DEMO_PIN any 4 digits are accepted and the page says "demo PIN".
  delete process.env.USSD_DEMO_PIN;
  try {
    assert.equal(ok(await request(app).get('/api/ussd/config')).demoPin, true);
    ok(await request(app).post('/api/ussd/pin').send({ pin: '0000', msisdn: WALLET }));
    assert.equal((await request(app).post('/api/ussd/pin').send({ pin: '12a4', msisdn: WALLET })).status, 400);
  } finally { process.env.USSD_DEMO_PIN = PIN; }
  // At most 5 wrong PINs per number in 5 minutes.
  for (let i = 0; i < 5; i++) assert.equal((await request(app).post('/api/ussd/pin').send({ pin: WRONG_PIN, msisdn: '231555009999' })).status, 401);
  assert.equal((await request(app).post('/api/ussd/pin').send({ pin: PIN, msisdn: '231555009999' })).status, 429);
});
