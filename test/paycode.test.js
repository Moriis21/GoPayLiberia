// Pay codes, Pay now link, reference first, QR optional, USSD direct dial (extra). Needs an empty throwaway PostgreSQL
// database in TEST_DATABASE_URL.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('pay codes skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
const PIN = String(crypto.randomInt(1000, 10000));   // made up for this run only
Object.assign(process.env, { DATABASE_URL: DB, JWT_SECRET: 'paycode-secret', DEMO_PASSWORD: 'paycode-password-1', MOJALOOP_MODE: 'mock',
  SYNC_EXECUTION: 'true', MOCK_LATENCY_MS: '0', USSD_ENABLED: 'true', USSD_DEMO_PIN: PIN, PAY_CODES_ENABLED: 'true',
  PUBLIC_BASE_URL: 'https://pay.example.gov.lr' });
delete process.env.SMTP_HOST;
delete process.env.USSD_SHORT_CODE;

const request = require('supertest');
const { Pool } = require('pg');
const { Session } = require('../public/ussd-core');
const ROOT = path.join(__dirname, '..');
let app, db, notify, rev;
const WALLET = '231555000001';

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  notify = require('../src/notify/service');
  app = require('../src/app').buildApp();
  rev = request.agent(app);
  assert.equal((await rev.post('/api/auth/login').send({ username: 'lra.revenue', password: 'paycode-password-1' })).status, 200);
});
test.after(async () => { await db.pool.end(); });

const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };
async function issue(body = {}) {
  const svc = ok(await rev.get('/api/p2g/services')).find(s => s.code === 'BIZ-REG');
  return ok(await rev.post('/api/p2g/obligations').send({ serviceId: svc.id, taxpayerName: 'Code Test Person', amountDue: '25.00', ...body }), 201);
}
const msgs = async ref => (await db.query('SELECT channel, type, subject, body, attachment FROM message WHERE item_id=$1 ORDER BY id', [ref])).rows;
const codeOf = async ref => (await db.query('SELECT code FROM pay_code WHERE reference=$1', [ref])).rows[0]?.code;
function phone(payCodes = true) {
  const api = async (method, url, body) => { const r = await request(app)[method.toLowerCase()](url).send(body); return { status: r.status, body: r.body }; };
  return Session({ api, msisdn: WALLET, shortCode: '*227#', demoPin: false, payCodes, store: { get: () => null, set: () => {} } });
}
async function run(s, keys) { let scr; for (const k of keys) scr = await s.input(k); return scr; }

test('bill messages: reference first, 6-digit pay code, Pay now link, direct dial; the same code for reminders', async () => {
  const o = await issue({ citizenMsisdn: '231555003001', citizenEmail: 'code@example.org', dueDate: new Date().toISOString().slice(0, 10) });
  await notify.processEvents();
  const code = await codeOf(o.reference);
  assert.match(code, /^\d{6}$/);
  const m = await msgs(o.reference);
  const sms = m.find(x => x.type === 'BILL_ISSUED' && x.channel === 'SMS');
  const how = m.find(x => x.type === 'USSD_HOW_TO');
  const email = m.find(x => x.channel === 'EMAIL');
  assert.ok(sms.body.startsWith(`Ref ${o.reference}: LRA Business registration fee USD 25.00 due `), sms.body);
  assert.ok(sms.body.endsWith(`. Pay code ${code}. Pay now: https://pay.example.gov.lr/p/${code}`), sms.body);
  assert.ok(sms.body.length <= 160);
  assert.equal(how.body, `Ref ${o.reference}: No smartphone? Dial *227*${code}# and confirm with your wallet PIN.`);
  assert.ok(email.subject.startsWith(`${o.reference}: Payment notice, `));
  assert.ok(email.body.startsWith(`Reference: ${o.reference}\nPay code: ${code}\n\nDear Code Test Person,`));
  assert.match(email.body, new RegExp(`Ways to pay:\\n1\\. Pay now: https://pay\\.example\\.gov\\.lr/p/${code}\\n2\\. Any bank or mobile wallet app`));
  assert.match(email.body, /3\. Scan the QR code on the attached payment notice/);
  assert.match(email.body, new RegExp(`4\\. Any phone, no internet needed: dial \\*227\\*${code}#`));
  assert.equal(email.attachment, `QR:GOPAY:LRA-DOM:${o.reference}`);
  // A reminder carries the same code.
  await notify.runReminders(new Date());
  const r = (await msgs(o.reference)).filter(x => x.type === 'REMINDER_DUE' && x.channel === 'SMS');
  assert.equal(r.length, 1);
  assert.ok(r[0].body.startsWith(`Ref ${o.reference}: LRA Reminder, due today: `) && r[0].body.includes(`Pay code ${code}.`));
  assert.equal(await codeOf(o.reference), code);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM pay_code WHERE reference=$1', [o.reference])).rows[0].n, 1);
});

test('a long text is shortened at the start: the code and the link stay whole', () => {
  const out = notify.fit(`Ref LRA-D-000001: LRA ${'Very long service name '.repeat(8)}USD 25.00.`, ' Pay code 123456. Pay now: https://pay.example.gov.lr/p/123456');
  assert.equal(out.length, 160);
  assert.ok(out.startsWith('Ref LRA-D-000001: LRA Very long'));
  assert.ok(out.endsWith('... Pay code 123456. Pay now: https://pay.example.gov.lr/p/123456'));
});

test('QR optional: with the QR switched off the email has no QR and no attachment', async () => {
  ok(await rev.put('/api/notify/settings').send({ smsOn: true, emailOn: true, reminderDays: 2, senderName: 'LRA', qrOn: false }));
  try {
    assert.equal(ok(await rev.get('/api/notify/settings')).qr_on, false);
    const o = await issue({ citizenEmail: 'noqr@example.org' });
    await notify.processEvents();
    const email = (await msgs(o.reference)).find(x => x.channel === 'EMAIL');
    assert.equal(email.attachment, null);
    assert.ok(!/QR/.test(email.body));
    assert.match(email.body, /2\. Any bank or mobile wallet app[^\n]*\n3\. Any phone, no internet needed: dial \*227\*\d{6}#/);
    // A save that does not send qrOn keeps it off.
    ok(await rev.put('/api/notify/settings').send({ smsOn: true, emailOn: true, reminderDays: 2, senderName: 'LRA' }));
    assert.equal(ok(await rev.get('/api/notify/settings')).qr_on, false);
  } finally {
    ok(await rev.put('/api/notify/settings').send({ smsOn: true, emailOn: true, reminderDays: 2, senderName: 'LRA', qrOn: true }));
  }
});

test('payment received starts with the reference', async () => {
  const o = await issue({ citizenMsisdn: '231555003002' });
  ok(await request(app).post('/api/citizen/pay').send({ msisdn: WALLET, alias: 'LRA-DOM', reference: o.reference, amount: '25.00', currency: 'USD' }));
  await notify.processEvents();
  const sms = (await msgs(o.reference)).find(x => x.type === 'PAYMENT_RECEIVED' && x.channel === 'SMS');
  assert.match(sms.body, new RegExp(`^Ref ${o.reference}: LRA payment received, USD 25\\.00 on .+\\. Receipt RC-\\d{8}-[0-9A-F]{6}\\. Thank you\\.$`));
});

test('the pay code and the Pay now page: the bill without personal data; unknown codes are not found', async () => {
  const o = await issue({ citizenMsisdn: '231555003003', citizenEmail: 'page@example.org' });
  await notify.processEvents();
  const code = await codeOf(o.reference);
  const r = await request(app).get(`/api/paycode/${code}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { code, reference: o.reference, alias: 'LRA-DOM', paymentType: 'DOMESTIC', status: 'UNPAID', agency: 'Liberia Revenue Authority (Demo)',
    service: 'Business registration fee', amount: '25.00', currency: 'USD', dueDate: null, ussd: `*227*${code}#` });
  for (const secret of ['Code Test Person', '231555003003', 'page@example.org']) assert.ok(!r.text.includes(secret));
  assert.equal((await request(app).get('/api/paycode/000000')).status, code === '000000' ? 200 : 404);
  assert.equal((await request(app).get('/api/paycode/12ab56')).status, 404);
  const page = await request(app).get(`/p/${code}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>Pay a government bill<\/title>/);
});

test('USSD: *227*<code># goes straight to the bill; a code also works at the reference prompt; same payment path', async () => {
  const o = await issue({ citizenMsisdn: '231555003004' });
  await notify.processEvents();
  const code = await codeOf(o.reference);
  let s = phone();
  let scr = await s.input(`*227*${code}#`);
  assert.equal(s.step, 'confirm');
  assert.match(scr.text, /Business registration fee\nCode Test Person\nUSD 25\.00\nFee: 0\.00\n1\. Confirm\n2\. Cancel/);
  scr = await run(s, ['1', PIN]);
  assert.match(scr.text, /^Payment successful\. Receipt RC-/);
  assert.equal((await db.query('SELECT status FROM payment_obligation WHERE reference=$1', [o.reference])).rows[0].status, 'PAID');
  // Paid already: the direct dial says so and charges nothing.
  s = phone();
  scr = await s.input(`*227*${code}#`);
  assert.ok(scr.done);
  assert.match(scr.text, /paid/i);
  // The code typed at the reference prompt.
  const b = await issue({ citizenMsisdn: '231555003005' });
  await notify.processEvents();
  s = phone();
  scr = await run(s, ['*227#', '1', '1', await codeOf(b.reference)]);
  assert.equal(s.step, 'confirm');
  assert.ok(scr.text.includes('USD 25.00'));
  scr = await s.input('2');
  assert.ok(scr.done);
  // Unknown code.
  s = phone();
  scr = await s.input('*227*999999#');
  assert.ok(scr.done);
  assert.match(scr.text, (await codeOf(b.reference)) === '999999' ? /./ : /Unknown pay code/);
});

test('switched off: old messages, no code, no page, no direct dial', async () => {
  process.env.PAY_CODES_ENABLED = 'false';
  try {
    const o = await issue({ citizenMsisdn: '231555003006', citizenEmail: 'off@example.org' });
    await notify.processEvents();
    assert.equal(await codeOf(o.reference), undefined);
    const m = await msgs(o.reference);
    assert.equal(m.find(x => x.type === 'BILL_ISSUED' && x.channel === 'SMS').body,
      `LRA: Business registration fee USD 25.00. Pay from any bank or mobile wallet with reference ${o.reference}.`);
    assert.equal(m.find(x => x.type === 'USSD_HOW_TO').body,
      `LRA: No smartphone? Dial *227#, choose 1 Pay government, enter ref ${o.reference}, confirm with your wallet PIN.`);
    assert.equal((await request(app).get('/api/paycode/123456')).status, 404);
    assert.equal((await request(app).get('/p/123456')).status === 200, false);
    assert.equal(ok(await request(app).get('/api/ussd/config')).payCodes, undefined);
    const s = phone(false);
    assert.equal((await s.input('*227*123456#')).text, 'Unknown USSD code.');
  } finally { process.env.PAY_CODES_ENABLED = 'true'; }
});

test('rate-limited: at most 30 code lookups a minute from one address', async () => {
  let status = 200, n = 0;
  while (status !== 429 && n < 40) { status = (await request(app).get('/api/paycode/111111')).status; n++; }
  assert.equal(status, 429);
});
