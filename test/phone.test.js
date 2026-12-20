// Citizen phone simulator (extra). Needs an empty throwaway PostgreSQL database in TEST_DATABASE_URL.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const P = require('../public/phone-core');
const { Session, MENU } = require('../public/ussd-core');

test('phone helpers: tappable Pay now links and USSD codes, wallet address, new-message alert, Messages in the basic menu', () => {
  const sms = 'Ref LRA-D-000123: LRA Business registration fee USD 1.00. Pay code 123456. Pay now: https://pay.example.gov.lr/p/123456';
  assert.deepEqual(P.segments(sms).map(x => x.kind), ['text', 'pay']);
  assert.equal(P.payCodeOf(sms), '123456');
  assert.deepEqual(P.segments('No smartphone? Dial *227*123456# and confirm.').map(x => [x.kind, x.text]),
    [['text', 'No smartphone? Dial '], ['ussd', '*227*123456#'], ['text', ' and confirm.']]);
  assert.equal(P.walletUrl('89898989', '123456'), '/citizen.html?msisdn=89898989&code=123456');
  assert.equal(P.walletUrl('89898989'), '/citizen.html?msisdn=89898989');
  assert.equal(P.idleAlert(0), ''); assert.equal(P.idleAlert(1), '1 new message'); assert.equal(P.idleAlert(3), '3 new messages');
  assert.deepEqual(P.unread([{ id: 5 }, { id: 3 }], 4), [{ id: 5 }]);
  assert.match(P.withMessages(MENU, MENU), /\n3\. My last receipt\n4\. Messages\n0\. Exit$/);
  assert.equal(P.withMessages('Enter payment reference', MENU), 'Enter payment reference');
  assert.equal(P.clock('2026-12-14T09:05:00Z', 'Africa/Monrovia'), '09:05');
  // Quick answers in the USSD pop-up come from the numbered choices in the screen text.
  assert.deepEqual(P.options('Liberia Revenue Authority\nUSD 3.00\n1. Confirm\n2. Cancel'), [{ key: '1', label: 'Confirm' }, { key: '2', label: 'Cancel' }]);
  assert.deepEqual(P.options(MENU).map(o => o.key), ['1', '2', '3', '0']);
  assert.deepEqual(P.options('Enter your 4-digit wallet PIN'), []);
});

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('phone skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
const PIN = String(crypto.randomInt(1000, 10000));   // made up for this run only
Object.assign(process.env, { MOBILE_DEVICE_MODE: 'false', DATABASE_URL: DB, JWT_SECRET: 'phone-secret', DEMO_PASSWORD: 'phone-password-1', MOJALOOP_MODE: 'mock',
  SYNC_EXECUTION: 'true', MOCK_LATENCY_MS: '0', USSD_ENABLED: 'true', USSD_DEMO_PIN: PIN, PAY_CODES_ENABLED: 'true', PHONE_SIMULATOR_ENABLED: 'true',
  PUBLIC_BASE_URL: 'https://pay.example.gov.lr' });
delete process.env.SMTP_HOST;
delete process.env.USSD_SHORT_CODE;

const request = require('supertest');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..');
let app, db, notify, rev;
const A = '231555000001', B = '231555000002';

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  notify = require('../src/notify/service');
  app = require('../src/app').buildApp();
  rev = request.agent(app);
  assert.equal((await rev.post('/api/auth/login').send({ username: 'lra.revenue', password: 'phone-password-1' })).status, 200);
});
test.after(async () => { await db.pool.end(); });
const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };
async function issue(body) {
  const svc = ok(await rev.get('/api/p2g/services')).find(s => s.code === 'BIZ-REG');
  const o = ok(await rev.post('/api/p2g/obligations').send({ serviceId: svc.id, taxpayerName: 'Phone Test', amountDue: '15.00', ...body }), 201);
  await notify.processEvents();
  return o;
}
const inbox = async (msisdn, email) => ok(await request(app).get('/api/phone/inbox').query({ msisdn, ...(email ? { email } : {}) }));
const S = {};

test('inbox shows only the chosen number\'s messages, and email only for that number\'s bills', async () => {
  S.a = await issue({ citizenMsisdn: A, citizenEmail: 'a.citizen@example.org' });
  S.b = await issue({ citizenMsisdn: B, citizenEmail: 'b.citizen@example.org' });
  const a = await inbox(A, 'a.citizen@example.org');
  assert.ok(a.length >= 3);
  assert.ok(a.every(m => m.reference === S.a.reference), 'only A\'s bill');
  assert.deepEqual([...new Set(a.map(m => m.channel))].sort(), ['EMAIL', 'SMS']);
  const sms = a.find(m => m.type === 'BILL_ISSUED' && m.channel === 'SMS');
  assert.equal(sms.sender, 'LRA');
  assert.ok(sms.body.startsWith(`Ref ${S.a.reference}:`));
  assert.equal(a.find(m => m.channel === 'EMAIL').attachment, true);
  // B's email typed on A's phone: nothing, because that bill was not sent to A's SIM.
  assert.ok((await inbox(A, 'b.citizen@example.org')).every(m => m.channel === 'SMS' && m.reference === S.a.reference));
  // No email typed: SMS only.
  assert.ok((await inbox(A)).every(m => m.channel === 'SMS'));
  // A number that is not a demo SIM.
  assert.equal((await request(app).get('/api/phone/inbox').query({ msisdn: '231555004444' })).status, 403);
  // The QR attachment opens for the right phone only.
  const mail = a.find(m => m.channel === 'EMAIL');
  const png = await request(app).get(`/api/phone/attachment/${mail.id}.png`).query({ msisdn: A, email: 'a.citizen@example.org' });
  assert.equal(png.status, 200); assert.equal(png.headers['content-type'], 'image/png');
  assert.equal((await request(app).get(`/api/phone/attachment/${mail.id}.png`).query({ msisdn: B, email: 'a.citizen@example.org' })).status, 404);
  // The page and the inbox are closed when the simulator is off.
  process.env.PHONE_SIMULATOR_ENABLED = 'false';
  try {
    assert.equal((await request(app).get('/api/phone/inbox').query({ msisdn: A })).status, 404);
    assert.equal((await request(app).get('/phone.html')).status, 404);
    assert.deepEqual(ok(await request(app).get('/api/phone/config')), { enabled: false });
    assert.equal((await request(app).get('/citizen.html')).headers['x-frame-options'], 'DENY');
  } finally { process.env.PHONE_SIMULATOR_ENABLED = 'true'; }
  // Sapo Wallet may be framed by the phone page on the same site only; other pages never.
  const w = await request(app).get('/citizen.html');
  assert.equal(w.headers['x-frame-options'], 'SAMEORIGIN');
  assert.equal(w.headers['content-security-policy'], "frame-ancestors 'self'");
  assert.equal((await request(app).get('/index.html')).headers['x-frame-options'], 'DENY');
  assert.equal((await request(app).get('/phone.html')).status, 200);
});

test('the Pay now link in the SMS opens the wallet with the right bill; paying uses the same pay endpoint', async () => {
  const sms = (await inbox(A)).find(m => m.type === 'BILL_ISSUED');
  const code = P.payCodeOf(sms.body);
  assert.match(code, /^\d{6}$/);
  const url = P.walletUrl(A, code);
  assert.equal(url, `/citizen.html?msisdn=${A}&code=${code}`);
  assert.equal((await request(app).get(url)).status, 200);
  // What the wallet does with ?code=: the bill it fills in.
  const bill = ok(await request(app).get(`/api/paycode/${code}`));
  assert.equal(bill.reference, S.a.reference);
  assert.equal(bill.alias, 'LRA-DOM');
  // The citizen checks and pays in the wallet: the existing lookup and pay endpoints.
  const look = ok(await request(app).post('/api/citizen/lookup').send({ alias: bill.alias, reference: bill.reference, msisdn: A }));
  ok(await request(app).post('/api/citizen/pay').send({ msisdn: A, alias: bill.alias, reference: bill.reference, amount: look.amountDue, currency: look.currency, holdId: look.holdId }));
  await notify.processEvents();
  const after = await inbox(A, 'a.citizen@example.org');
  assert.ok(after.some(m => m.type === 'PAYMENT_RECEIVED' && m.channel === 'SMS' && m.reference === S.a.reference));
  assert.ok(after.some(m => m.type === 'PAYMENT_RECEIVED' && m.channel === 'EMAIL'));
});

test('the dialler: *227*<code># from the SMS opens the right bill and pays through the same endpoint', async () => {
  const o = await issue({ citizenMsisdn: A });
  const how = (await inbox(A)).find(m => m.type === 'USSD_HOW_TO' && m.reference === o.reference);
  const dial = P.segments(how.body).find(x => x.kind === 'ussd').text;
  const calls = [];
  const api = async (method, url, body) => { calls.push(url); const r = await request(app)[method.toLowerCase()](url).send(body); return { status: r.status, body: r.body }; };
  const s = Session({ api, msisdn: A, shortCode: '*227#', demoPin: false, payCodes: true, store: { get: () => null, set: () => {} } });
  const conf = await s.input(dial);
  assert.equal(s.step, 'confirm');
  assert.match(conf.text, /Business registration fee\nPhone Test\nUSD 15\.00/);
  await s.input('1');
  assert.match((await s.input(PIN)).text, /^Payment successful/);
  assert.ok(calls.includes('/api/citizen/pay'));
  assert.equal((await db.query('SELECT status FROM payment_obligation WHERE reference=$1', [o.reference])).rows[0].status, 'PAID');
});

test('basic phone: new-message alert on the idle screen, and Messages in the menu', async () => {
  await notify.processEvents();
  const before = await inbox(A);
  const lastSeen = before[0].id;
  const o = await issue({ citizenMsisdn: A });
  const now = await inbox(A);
  const fresh = P.unread(now, lastSeen);
  assert.deepEqual(fresh.map(m => m.type).sort(), ['BILL_ISSUED', 'USSD_HOW_TO']);
  assert.ok(fresh.every(m => m.reference === o.reference));
  assert.equal(P.idleAlert(fresh.length), '2 new messages');
  const api = async (method, url, body) => { const r = await request(app)[method.toLowerCase()](url).send(body); return { status: r.status, body: r.body }; };
  const s = Session({ api, msisdn: A, shortCode: '*227#', demoPin: false, store: { get: () => null, set: () => {} } });
  const menu = await s.input('*227#');
  assert.ok(P.withMessages(menu.text, MENU).includes('\n4. Messages\n0. Exit'));
  await s.hangup();
});

test('rate-limited inbox: at most 40 calls a minute from one address', async () => {
  let status = 200, n = 0;
  while (status !== 429 && n < 50) { status = (await request(app).get('/api/phone/inbox').query({ msisdn: B })).status; n++; }
  assert.equal(status, 429);
});

test('portal: the phone settings carry the demo SIMs and email; issuing returns the pay code the SMS shows', async () => {
  const cfg = ok(await request(app).get('/api/phone/config'));
  assert.equal(cfg.enabled, true);
  assert.ok(cfg.sims.includes(A) && cfg.sims.includes(B));
  assert.deepEqual(cfg.sims, ok(await request(app).get('/api/citizen/accounts')).map(a => a.msisdn).filter(m => cfg.sims.includes(m)));
  assert.equal(cfg.demoEmail, 'citizen.demo@example.org');
  const o = await issue({ citizenMsisdn: A, citizenEmail: cfg.demoEmail });
  assert.match(o.pay_code, /^\d{6}$/);
  const { rows: [sms] } = await db.query("SELECT body FROM message WHERE item_id=$1 AND channel='SMS' AND type='BILL_ISSUED'", [o.reference]);
  assert.equal(P.payCodeOf(sms.body), o.pay_code);
  // Without pay codes the reply is unchanged.
  process.env.PAY_CODES_ENABLED = 'false';
  try { assert.equal('pay_code' in (await issue({})), false); } finally { process.env.PAY_CODES_ENABLED = 'true'; }
});

test('how it works: the steps of a real payment light up in the order they happen, from the app\'s records', async () => {
  const flow = async () => ok(await request(app).get('/api/phone/flow').query({ msisdn: A }));
  const o = await issue({ citizenMsisdn: A });
  const look = ok(await request(app).post('/api/citizen/lookup').send({ alias: 'LRA-DOM', reference: o.reference, msisdn: A }));
  let f = await flow();
  assert.equal(f.reference, o.reference);
  assert.equal(f.active, true);
  assert.deepEqual(f.steps.map(s => s.state), ['done', 'wait', 'wait', 'wait', 'wait', 'wait', 'wait', 'wait'], 'only discovery before the citizen confirms');
  assert.match(f.steps[0].detail, /Payee found: Phone Test at /);
  ok(await request(app).post('/api/citizen/pay').send({ msisdn: A, alias: 'LRA-DOM', reference: o.reference, amount: look.amountDue, currency: look.currency, holdId: look.holdId }));
  await notify.processEvents();
  f = await flow();
  assert.equal(f.complete, true); assert.equal(f.failed, false); assert.equal(f.active, false);
  const at = Object.fromEntries(f.steps.map(s => [s.key, Date.parse(s.at)]));
  assert.ok(f.steps.every(s => s.state === 'done' && s.at), JSON.stringify(f.steps));
  // Real order: lookup, then the citizen confirms, then the transfer is credited, committed, split and notified.
  for (const [a, b] of [['discovery', 'confirm'], ['confirm', 'transfer'], ['transfer', 'credit'], ['credit', 'commit'], ['credit', 'split'], ['split', 'notify']])
    assert.ok(at[a] <= at[b], `${a} before ${b}`);
  const { rows: [sp] } = await db.query('SELECT * FROM split_record WHERE transfer_id::text=$1', [f.transferId]);
  assert.equal(f.steps.find(s => s.key === 'split').split.N, sp.treasury_share);
  assert.match(f.steps.find(s => s.key === 'commit').detail, new RegExp(`COMMITTED · transfer ${f.transferId}`));
  assert.match(f.steps.find(s => s.key === 'notify').detail, /Receipts RA-\d{8}-\w+, RC-\d{8}-\w+/);
});

test('how it works: a refused reference shows the failed step in red with the code; only demo SIMs; off switch', async () => {
  const r = await request(app).post('/api/citizen/lookup').send({ alias: 'LRA-DOM', reference: 'LRA-D-NOSUCH', msisdn: B });
  assert.equal(r.status, 422);
  const f = ok(await request(app).get('/api/phone/flow').query({ msisdn: B }));
  assert.equal(f.steps[0].state, 'fail');
  assert.equal(f.steps[0].code, '3204');
  assert.match(f.steps[0].detail, /not found/i);
  assert.ok(f.steps.slice(1).every(s => s.state === 'wait'));
  assert.equal(f.failed, true); assert.equal(f.active, false);
  // Not a demo SIM: refused, nothing returned. A demo SIM with no payment yet: all steps waiting.
  const x = await request(app).get('/api/phone/flow').query({ msisdn: '231880000098' });
  assert.equal(x.status, 403); assert.equal(x.body.steps, undefined);
  assert.ok(ok(await request(app).get('/api/phone/flow').query({ msisdn: '231555000004' })).steps.every(s => s.state === 'wait'));
  process.env.HOW_IT_WORKS_ENABLED = 'false';
  try {
    assert.equal((await request(app).get('/api/phone/flow').query({ msisdn: A })).status, 404);
    assert.equal(ok(await request(app).get('/api/phone/config')).howItWorks, false);
  } finally { delete process.env.HOW_IT_WORKS_ENABLED; }
});
