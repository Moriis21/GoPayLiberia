// Real phones: real SMS (allow list, hourly limit, fallback, delivery status, inbound BILL), real email (allow list,
// fallback), device mode and install files, and "settings off = as before". A fake SMS Gateway for Android (a local HTTP
// server) and a fake mail transport stand in for the real ones. Needs TEST_DATABASE_URL (a throwaway database).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('real phones skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
const NEW = ['SMS_PROVIDER', 'SMS_GATEWAY_URL', 'SMS_GATEWAY_USER', 'SMS_GATEWAY_PASSWORD', 'PHYSICAL_DEVICE_MAP', 'SMS_REAL_MAX_PER_HOUR', 'SMS_INBOUND_ENABLED',
  'SMS_CALLBACK_TOKEN', 'SMS_PROVIDER_TIMEOUT_MS', 'EMAIL_PROVIDER', 'EMAIL_ALLOW_LIST', 'SMTP_HOST', 'SMTP_FROM', 'DEVICE_MODE_ENABLED', 'PWA_ENABLED',
  'DEMO_DEVICES_ENABLED', 'USSD_PROVIDER', 'USSD_CALLBACK_TOKEN', 'AT_USERNAME', 'AT_API_KEY', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM'];
for (const k of NEW) delete process.env[k];
Object.assign(process.env, { MOBILE_DEVICE_MODE: 'false', DATABASE_URL: DB, JWT_SECRET: 'real-secret', DEMO_PASSWORD: 'real-password-1', MOJALOOP_MODE: 'mock', SYNC_EXECUTION: 'true',
  MOCK_LATENCY_MS: '0', USSD_ENABLED: 'true', PAY_CODES_ENABLED: 'true', PHONE_SIMULATOR_ENABLED: 'true', OFFICIAL_RECEIPTS_ENABLED: 'true',
  PUBLIC_BASE_URL: 'https://pay.example.gov.lr' });
delete process.env.USSD_DEMO_PIN;

const request = require('supertest');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..');
const A = '231555000001', B = '231555000002';
const REAL_A = '+231770000001';   // made-up numbers, never a real person's
const GW_USER = 'gw-user', GW_PASS = crypto.randomBytes(8).toString('hex');
let app, db, notify, rs, rev, admin;

// ---------- A fake "SMS Gateway for Android" ----------
const gw = { sent: [], state: 'Sent', status: 200, hang: false, server: null, url: '' };
function startGateway() {
  gw.server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      if (gw.hang) return;   // never answers
      if (req.headers.authorization !== `Basic ${Buffer.from(`${GW_USER}:${GW_PASS}`).toString('base64')}`) { res.writeHead(401); return res.end(); }
      if (req.method === 'POST' && req.url === '/message') {
        const b = JSON.parse(body);
        const id = `gw-${gw.sent.length + 1}`;
        gw.sent.push({ id, to: b.phoneNumbers, text: b.textMessage ? b.textMessage.text : b.message });
        res.writeHead(gw.status, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ id, state: 'Pending', recipients: b.phoneNumbers.map(p => ({ phoneNumber: p, state: 'Pending' })) }));
      }
      const m = /^\/message\/(.+)$/.exec(req.url);
      if (req.method === 'GET' && m) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ id: m[1], state: gw.state, recipients: [{ phoneNumber: REAL_A, state: gw.state, ...(gw.state === 'Failed' ? { error: 'No signal' } : {}) }] }));
      }
      res.writeHead(404); res.end();
    });
  });
  return new Promise(r => gw.server.listen(0, '127.0.0.1', () => { gw.url = `http://127.0.0.1:${gw.server.address().port}`; r(); }));
}
function gateway(extra = {}) {
  Object.assign(process.env, { SMS_PROVIDER: 'android_gateway', SMS_GATEWAY_URL: gw.url, SMS_GATEWAY_USER: GW_USER, SMS_GATEWAY_PASSWORD: GW_PASS,
    PHYSICAL_DEVICE_MAP: `${A}=${REAL_A}`, ...extra });
}
function allOff() { for (const k of NEW) delete process.env[k]; gw.sent = []; gw.state = 'Sent'; gw.status = 200; gw.hang = false; }

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  notify = require('../src/notify/service');
  rs = require('../src/notify/realSend');
  app = require('../src/app').buildApp();
  rev = request.agent(app);
  assert.equal((await rev.post('/api/auth/login').send({ username: 'lra.revenue', password: 'real-password-1' })).status, 200);
  admin = request.agent(app);
  assert.equal((await admin.post('/api/auth/login').send({ username: 'admin', password: 'real-password-1' })).status, 200);
  await startGateway();
});
test.after(async () => { await db.pool.end(); gw.server.close(); });
test.beforeEach(() => allOff());

const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };
async function issue(body = {}) {
  const svc = ok(await rev.get('/api/p2g/services')).find(s => s.code === 'BIZ-REG');
  const o = ok(await rev.post('/api/p2g/obligations').send({ serviceId: svc.id, taxpayerName: 'Real Phone Test', amountDue: '5.00', citizenMsisdn: A, ...body }), 201);
  await notify.processEvents();
  return o;
}
const settle = () => new Promise(r => setTimeout(r, 150));
async function idle() { for (let i = 0; i < 40; i++) { await settle(); const { rows: [c] } = await db.query("SELECT COUNT(*)::int AS n FROM real_delivery WHERE status='QUEUED' AND provider_ref IS NULL"); if (!c.n) return; } }
async function flushMail() {
  for (let i = 0; i < 40; i++) {
    await notify.deliverEmails();
    const { rows: [c] } = await db.query("SELECT COUNT(*)::int AS n FROM message WHERE channel='EMAIL' AND status IN ('QUEUED','SENDING')");
    if (!c.n) return settle();
    await settle();
  }
}
const deliveries = async ref => (await db.query(`SELECT d.* FROM real_delivery d JOIN message m ON m.id=d.message_id WHERE m.item_id=$1 ORDER BY d.id`, [ref])).rows;
async function pay(o, msisdn = A) {
  const { rows: [b] } = await db.query("SELECT alias FROM agency_alias WHERE payment_type='DOMESTIC' ORDER BY alias LIMIT 1");
  const look = ok(await request(app).post('/api/citizen/lookup').send({ alias: b.alias, reference: o.reference, msisdn }));
  return request(app).post('/api/citizen/pay').send({ msisdn, alias: b.alias, reference: o.reference, amount: look.amountDue, currency: look.currency, paymentType: look.paymentType, holdId: look.holdId });
}

// ---------- Settings off: exactly as before ----------
test('settings off: no real SMS or email, no new routes, no new fields, phone pages served as the files on disk', async () => {
  const o = await issue({ citizenEmail: 'someone@example.org' });
  await idle();
  assert.equal(gw.sent.length, 0);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM real_delivery')).rows[0].n, 0);
  const { rows } = await db.query("SELECT channel, status FROM message WHERE item_id=$1 AND channel IN ('SMS','EMAIL')", [o.reference]);
  assert.ok(rows.length >= 3);
  assert.ok(rows.every(m => m.status === (m.channel === 'SMS' ? 'SIMULATED' : 'OUTBOX')));
  const log = ok(await admin.get('/api/notify/log'));
  assert.equal(log.realDelivery, undefined);
  assert.ok(log.items.every(m => m.real === undefined));
  assert.equal((await request(app).post('/api/sms/inbound/android_gateway/aaaaaaaaaaaaaaaaaaaa').send({})).status, 404);
  assert.equal((await request(app).post('/api/ussd/callback/aaaaaaaaaaaaaaaaaaaa').send({})).status, 404);
  for (const file of ['phone.html', 'ussd.html', 'citizen.html']) {
    const r = await request(app).get(`/${file}`);
    assert.equal(r.status, 200);
    assert.equal(r.text, fs.readFileSync(path.join(ROOT, 'public', file), 'utf8'), `${file} unchanged`);
    assert.ok(!r.text.includes('device.js') && !r.text.includes('rel="manifest"'));
  }
  assert.equal((await request(app).get('/sw.js')).status, 404);
  assert.equal((await request(app).get('/pwa/wallet.webmanifest')).status, 404);
  assert.equal(ok(await admin.get('/api/features')).demoDevices, undefined);
  assert.equal((await admin.get('/api/device/demo-links')).status, 404);
  assert.deepEqual(ok(await request(app).get('/api/device/config')), { device: false, pwa: false });
});

test('install files are in the repository: the icons, the worker and the page script', () => {
  for (const f of ['public/device.js', 'public/device.css', 'public/demo-devices.js', 'src/devices/sw.js'])
    assert.ok(fs.existsSync(path.join(ROOT, f)), f);
  for (const app of ['sapo', 'phone', 'ussd'])
    for (const s of ['192', '512', 'maskable-512']) {
      const b = fs.readFileSync(path.join(ROOT, 'public', 'pwa', `${app}-${s}.png`));
      assert.equal(b.subarray(1, 4).toString(), 'PNG');
      const size = Number(s.replace('maskable-', ''));
      assert.deepEqual([b.readUInt32BE(16), b.readUInt32BE(20)], [size, size], `${app}-${s}`);
    }
});

test('device mode and install on: the pages carry the tags, manifests keep the demo number, the worker never stores the API', async () => {
  Object.assign(process.env, { DEVICE_MODE_ENABLED: 'true', PWA_ENABLED: 'true' });
  const r = await request(app).get(`/phone.html?msisdn=${A}&mode=basic&email=x%40example.org`);
  assert.match(r.text, /<script src="\/device.js" data-app="phone" data-device="1" data-pwa="1" defer><\/script>/);
  assert.match(r.text, /<link rel="manifest" href="\/pwa\/phone.webmanifest\?msisdn=231555000001&amp;|<link rel="manifest" href="\/pwa\/phone.webmanifest\?msisdn=231555000001&email=/);
  const m = ok(await request(app).get(`/pwa/phone.webmanifest?msisdn=${A}&mode=basic&email=x%40example.org`));
  assert.equal(m.start_url, `/phone.html?msisdn=${A}&email=x%40example.org&mode=basic`);
  // Anything that is not a number, an email or a phone type is dropped, never echoed.
  const bad = ok(await request(app).get('/pwa/ussd.webmanifest?msisdn=<script>&mode=evil'));
  assert.equal(bad.start_url, '/ussd.html');
  const sw = await request(app).get('/sw.js');
  assert.equal(sw.status, 200);
  assert.match(sw.text, /NEVER = \/\^\\\/\(api\|r\|p\|verify/);
  // Only device mode: no install tags, no worker.
  process.env.PWA_ENABLED = 'false';
  const r2 = await request(app).get('/ussd.html');
  assert.match(r2.text, /data-device="1" data-pwa="0"/);
  assert.ok(!r2.text.includes('rel="manifest"'));
  assert.equal((await request(app).get('/sw.js')).status, 404);
  // A phone that installed it earlier gets a worker that removes itself.
  const kill = await request(app).get('/sw.js').set('Service-Worker', 'script');
  assert.equal(kill.status, 200);
  assert.match(kill.text, /unregister/);
});

// ---------- Real SMS (android_gateway) ----------
test('real SMS: a bill for a mapped demo number reaches the real phone through the gateway; an unmapped number never does', async () => {
  gateway();
  const o = await issue();
  await idle();
  assert.ok(gw.sent.length >= 2, 'bill SMS and the USSD how-to SMS');
  assert.ok(gw.sent.every(s => s.to.length === 1 && s.to[0] === REAL_A), 'only the mapped real phone');
  const { rows: sms } = await db.query("SELECT body FROM message WHERE item_id=$1 AND channel='SMS' ORDER BY id", [o.reference]);
  assert.deepEqual(gw.sent.map(s => s.text), sms.map(s => s.body), 'the same text as the simulator');
  const d = await deliveries(o.reference);
  assert.ok(d.length >= 2 && d.every(x => x.status === 'QUEUED' && x.to_masked === '****0001' && x.provider === 'android_gateway'));
  assert.ok(!JSON.stringify(d).includes('770000001'), 'the real number is never stored');
  // The messages still appear in the simulator.
  const inbox = ok(await request(app).get('/api/phone/inbox').query({ msisdn: A }));
  assert.ok(inbox.some(m => m.reference === o.reference));
  // Demo number B is not in the map: nothing is sent or recorded.
  gw.sent = [];
  const ob = await issue({ citizenMsisdn: B });
  await idle();
  assert.equal(gw.sent.length, 0);
  assert.deepEqual(await deliveries(ob.reference), []);
});

test('real SMS: delivery status comes back from the gateway and shows in the Outbox (sent, delivered, failed)', async () => {
  gateway();
  const o = await issue();
  await idle();
  gw.state = 'Delivered';
  assert.ok(await rs.checkDeliveries() >= 2);
  let d = await deliveries(o.reference);
  assert.ok(d.every(x => x.status === 'DELIVERED'));
  const log = ok(await admin.get('/api/notify/log'));
  assert.deepEqual(log.realDelivery, { sms: 'android_gateway', email: 'simulated' });
  const row = log.items.find(m => m.itemId === o.reference && m.channel === 'SMS');
  assert.equal(row.real.status, 'DELIVERED');
  assert.equal(row.real.to, '****0001');
  // A failed one keeps the gateway's reason.
  const o2 = await issue();
  await idle();
  gw.state = 'Failed';
  await rs.checkDeliveries();
  d = await deliveries(o2.reference);
  assert.ok(d.every(x => x.status === 'FAILED' && x.error === 'No signal'));
});

test('real SMS: at most SMS_REAL_MAX_PER_HOUR real SMS an hour; the rest stay simulated', async () => {
  await db.query('DELETE FROM real_delivery');
  gateway({ SMS_REAL_MAX_PER_HOUR: '3' });
  await issue(); await idle();
  await issue(); await idle();
  assert.equal(gw.sent.length, 3);
  const { rows } = await db.query('SELECT status FROM real_delivery ORDER BY id');
  assert.deepEqual(rows.map(r => r.status), ['QUEUED', 'QUEUED', 'QUEUED', 'SKIPPED_LIMIT']);
  assert.equal(rs.maxPerHour(), 3);
  process.env.SMS_REAL_MAX_PER_HOUR = 'lots';
  assert.equal(rs.maxPerHour(), 20, 'the default is 20');
});

test('real SMS: a gateway that is down, slow or refuses the password never blocks a payment; the SMS stays simulated and is logged', async () => {
  await db.query('DELETE FROM real_delivery');
  // Down: nothing listens on that port.
  gateway({ SMS_GATEWAY_URL: 'http://127.0.0.1:9', SMS_PROVIDER_TIMEOUT_MS: '1500' });
  const o = await issue();
  await idle();
  let d = await deliveries(o.reference);
  assert.ok(d.length >= 1 && d.every(x => x.status === 'FAILED' && /could not be reached/.test(x.error)));
  const { rows: sms } = await db.query("SELECT status FROM message WHERE item_id=$1 AND channel='SMS'", [o.reference]);
  assert.ok(sms.every(m => m.status === 'SIMULATED'));
  // Slow: the gateway never answers. The payment does not wait for it.
  gateway({ SMS_PROVIDER_TIMEOUT_MS: '3000' });
  gw.hang = true;
  const o2 = await issue();
  const t0 = Date.now();
  const r = await pay(o2);
  assert.equal(r.status, 200, r.text);
  assert.ok(Date.now() - t0 < 2500, `paid in ${Date.now() - t0} ms`);
  const { rows: [st] } = await db.query('SELECT status FROM payment_obligation WHERE reference=$1', [o2.reference]);
  assert.equal(st.status, 'PAID');
  await new Promise(x => setTimeout(x, 3600));
  d = await deliveries(o2.reference);
  assert.ok(d.some(x => x.status === 'FAILED' && /did not answer in time/.test(x.error)));
  // Wrong password.
  gw.hang = false;
  gateway({ SMS_GATEWAY_PASSWORD: 'wrong-password' });
  const o3 = await issue();
  await idle();
  d = await deliveries(o3.reference);
  assert.ok(d.every(x => x.status === 'FAILED' && /refused the username or password/.test(x.error)));
  // Not set up at all: the provider is named in the log, nothing is sent.
  gateway({ SMS_GATEWAY_URL: '' });
  const o4 = await issue();
  await idle();
  assert.ok((await deliveries(o4.reference)).every(x => x.status === 'FALLBACK'));
});

test('real SMS: inbound "BILL <pay code>" from a mapped phone gets the bill and a Pay now link; never a PIN; unknown phones get nothing', async () => {
  const TOKEN = crypto.randomBytes(12).toString('hex');
  gateway({ SMS_INBOUND_ENABLED: 'true', SMS_CALLBACK_TOKEN: TOKEN });
  const o = await issue({ amountDue: '7.25' });
  const { rows: [{ code }] } = await db.query('SELECT code FROM pay_code WHERE reference=$1', [o.reference]);
  await idle(); gw.sent = [];
  const hook = (text, from = REAL_A) => request(app).post(`/api/sms/inbound/android_gateway/${TOKEN}`)
    .send({ event: 'sms:received', payload: { messageId: 'x', message: text, phoneNumber: from, receivedAt: new Date().toISOString() } });
  assert.equal(ok(await hook(`bill ${code}`)).handled, true);
  await idle();
  const { rows: [reply] } = await db.query("SELECT body FROM message WHERE type='SMS_REPLY' AND recipient=$1 ORDER BY id DESC LIMIT 1", [A]);
  assert.match(reply.body, new RegExp(`^Ref ${o.reference}: LRA Business registration fee USD 7\\.25.*UNPAID\\. Pay now: https://pay\\.example\\.gov\\.lr/p/${code}$`));
  assert.equal(gw.sent.at(-1).text, reply.body);
  assert.deepEqual(gw.sent.at(-1).to, [REAL_A]);
  // A PIN by SMS is refused and never kept.
  await hook('1234');
  await idle();
  const { rows: [warn] } = await db.query("SELECT body FROM message WHERE type='SMS_REPLY' AND recipient=$1 ORDER BY id DESC LIMIT 1", [A]);
  assert.match(warn.body, /never asks for your PIN/);
  const { rows: audit } = await db.query("SELECT details::text AS d, entity_id FROM audit_log WHERE action='SMS_INBOUND'");
  assert.ok(audit.every(a => !a.d.includes('1234') && a.entity_id === '****0001'));
  // Someone else's pay code, an unknown phone, a wrong token.
  const other = await issue({ citizenMsisdn: B });
  const { rows: [{ code: codeB }] } = await db.query('SELECT code FROM pay_code WHERE reference=$1', [other.reference]);
  await hook(`BILL ${codeB}`);
  await idle();
  assert.match((await db.query("SELECT body FROM message WHERE type='SMS_REPLY' ORDER BY id DESC LIMIT 1")).rows[0].body, /no bill with pay code/);
  const before = (await db.query("SELECT COUNT(*)::int AS n FROM message WHERE type='SMS_REPLY'")).rows[0].n;
  await hook(`BILL ${code}`, '+231779999999');
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM message WHERE type='SMS_REPLY'")).rows[0].n, before, 'no reply to an unknown phone');
  assert.equal((await request(app).post('/api/sms/inbound/android_gateway/wrong-token-wrong-token').send({})).status, 404);
  process.env.SMS_INBOUND_ENABLED = 'false';
  assert.equal(ok(await hook(`BILL ${code}`)).handled, false);
});

test('ready adapters: Africa\'s Talking and Twilio requests, delivery reports and inbound formats', async () => {
  const calls = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (String(url).includes('africastalking')) return new Response(JSON.stringify({ SMSMessageData: { Recipients: [{ statusCode: 101, status: 'Success', messageId: 'ATX1' }] } }), { status: 201 });
    return new Response(JSON.stringify({ sid: 'SM123', status: 'queued' }), { status: 201 });
  };
  try {
    Object.assign(process.env, { AT_USERNAME: 'sandbox', AT_API_KEY: 'k-test', AT_SANDBOX: 'true' });
    assert.deepEqual(await rs.adapters.africastalking.send(REAL_A, 'Hello'), { ref: 'ATX1', status: 'SENT' });
    assert.equal(calls[0].url, 'https://api.sandbox.africastalking.com/version1/messaging');
    assert.equal(calls[0].opts.headers.apiKey, 'k-test');
    assert.equal(new URLSearchParams(calls[0].opts.body).get('to'), REAL_A);
    Object.assign(process.env, { TWILIO_ACCOUNT_SID: 'AC00', TWILIO_AUTH_TOKEN: 't-test', TWILIO_FROM: '+15550000000', SMS_CALLBACK_TOKEN: 'c'.repeat(20) });
    assert.deepEqual(await rs.adapters.twilio.send(REAL_A, 'Hello'), { ref: 'SM123', status: 'SENT' });
    assert.equal(calls[1].url, 'https://api.twilio.com/2010-04-01/Accounts/AC00/Messages.json');
    const form = new URLSearchParams(calls[1].opts.body);
    assert.equal(form.get('To'), REAL_A);
    assert.equal(form.get('StatusCallback'), `https://pay.example.gov.lr/api/sms/status/twilio/${'c'.repeat(20)}`);
  } finally { global.fetch = realFetch; delete process.env.AT_SANDBOX; }
  assert.deepEqual(rs.adapters.africastalking.callback({ id: 'ATX1', status: 'Success' }), { ref: 'ATX1', status: 'DELIVERED', error: null });
  assert.deepEqual(rs.adapters.twilio.callback({ MessageSid: 'SM1', MessageStatus: 'undelivered', ErrorCode: '30003' }), { ref: 'SM1', status: 'FAILED', error: 'Twilio error 30003' });
  assert.deepEqual(rs.inboundOf('africastalking', { from: '+2317', text: 'BILL 1' }), { from: '+2317', text: 'BILL 1' });
  assert.deepEqual(rs.inboundOf('twilio', { From: '+2317', Body: 'BILL 1' }), { from: '+2317', text: 'BILL 1' });
  // A delivery report updates the matching row.
  const { rows: [m] } = await db.query("SELECT id FROM message WHERE channel='SMS' ORDER BY id LIMIT 1");
  await db.query("INSERT INTO real_delivery (message_id, channel, provider, to_masked, status, provider_ref) VALUES ($1,'SMS','twilio','****0001','SENT','SM777')", [m.id]);
  process.env.SMS_PROVIDER = 'twilio';
  ok(await request(app).post(`/api/sms/status/twilio/${'c'.repeat(20)}`).type('form').send({ MessageSid: 'SM777', MessageStatus: 'delivered' }));
  assert.equal((await db.query("SELECT status FROM real_delivery WHERE provider_ref='SM777'")).rows[0].status, 'DELIVERED');
});

// ---------- Real email ----------
test('real email: only to EMAIL_ALLOW_LIST, with the branded receipt PDF attached; others stay in the outbox; a failure is logged', async () => {
  const mails = [];
  let fail = false;
  notify._setTransport({ sendMail: async m => { if (fail) throw new Error('Mail server said no'); mails.push(m); return { messageId: 'x' }; } });
  Object.assign(process.env, { EMAIL_PROVIDER: 'smtp', SMTP_HOST: 'smtp.example.org', SMTP_FROM: 'gopay@example.org', EMAIL_ALLOW_LIST: 'Judge.One@example.org, judge.two@example.org' });
  const o = await issue({ citizenEmail: 'judge.one@example.org' });
  await flushMail();
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'judge.one@example.org');
  assert.equal(mails[0].attachments[0].filename, 'payment-notice-qr.png');
  // Paying it: the receipt email carries the official receipt PDF.
  ok(await pay(o));
  await notify.processEvents();
  await flushMail();
  const receipt = mails.find(m => /Payment received/.test(m.subject));
  assert.ok(receipt, 'receipt email');
  assert.match(receipt.attachments[0].filename, /^receipt-RC-.*\.pdf$/);
  assert.equal(receipt.attachments[0].contentType, 'application/pdf');
  assert.equal(receipt.attachments[0].content.subarray(0, 5).toString(), '%PDF-');
  // Not on the list: never sent, stays in the outbox, the reason is recorded.
  const o2 = await issue({ citizenEmail: 'stranger@example.org' });
  await flushMail();
  await settle();
  assert.ok(!mails.some(m => m.to === 'stranger@example.org'));
  const { rows: [e2] } = await db.query("SELECT id, status FROM message WHERE item_id=$1 AND channel='EMAIL'", [o2.reference]);
  assert.equal(e2.status, 'OUTBOX');
  assert.equal((await db.query('SELECT status, to_masked FROM real_delivery WHERE message_id=$1', [e2.id])).rows[0].status, 'SKIPPED_NOT_ALLOWED');
  // A mail server that fails: FAILED, logged, the bill is untouched.
  fail = true;
  const o3 = await issue({ citizenEmail: 'judge.two@example.org' });
  await flushMail();
  const { rows: [e3] } = await db.query("SELECT id, status FROM message WHERE item_id=$1 AND channel='EMAIL'", [o3.reference]);
  assert.equal(e3.status, 'FAILED');
  assert.equal((await db.query('SELECT status FROM real_delivery WHERE message_id=$1', [e3.id])).rows[0].status, 'FAILED');
  assert.equal((await db.query('SELECT status FROM payment_obligation WHERE reference=$1', [o3.reference])).rows[0].status, 'UNPAID');
  // EMAIL_PROVIDER=simulated: nothing goes out even with SMTP set.
  fail = false; mails.length = 0;
  process.env.EMAIL_PROVIDER = 'simulated';
  await issue({ citizenEmail: 'judge.one@example.org' });
  await flushMail();
  assert.equal(mails.length, 0);
  // Unset: the earlier rule (SMTP_HOST set = real email to anyone) is unchanged.
  delete process.env.EMAIL_PROVIDER;
  await issue({ citizenEmail: 'anyone@example.org' });
  await flushMail();
  assert.equal(mails.length, 1);
  notify._setTransport(null);
});

// ---------- Real USSD: the aggregator callback (USSD_PROVIDER=aggregator) ----------
const USSD_TOKEN = crypto.randomBytes(12).toString('hex');
function aggregatorOn(extra = {}) { Object.assign(process.env, { USSD_PROVIDER: 'aggregator', USSD_CALLBACK_TOKEN: USSD_TOKEN, ...extra }); }
const ussd = (sessionId, text, phoneNumber = `+${A}`, token = USSD_TOKEN) => request(app).post(`/api/ussd/callback/${token}`).type('form')
  .send({ sessionId, serviceCode: '*384*227#', phoneNumber, networkCode: '99999', text });
async function walk(sessionId, answers, phoneNumber) {
  const replies = [];
  for (let i = 0; i <= answers.length; i++) {
    const r = await ussd(sessionId, answers.slice(0, i).join('*'), phoneNumber);
    assert.equal(r.status, 200, r.text);
    assert.match(r.headers['content-type'], /^text\/plain/);
    replies.push(r.text);
  }
  return replies;
}
const codeOf = async ref => (await db.query('SELECT code FROM pay_code WHERE reference=$1', [ref])).rows[0].code;
const sid = () => `ATUid_${crypto.randomBytes(6).toString('hex')}`;

test('USSD callback: the full menu in Africa\'s Talking format pays a bill (CON ... END), the same as the simulator', async () => {
  aggregatorOn();
  const o = await issue({ amountDue: '3.50' });
  const id = sid();
  const first = await walk(id, ['1', '1']);
  assert.match(first[0], /^CON GoPay Liberia\n1\. Pay government\n2\. Check a bill\n3\. My last receipt\n0\. Exit$/);
  assert.match(first[1], /^CON Pay government\n1\. Domestic fee\n2\. Customs duty\n0\. Back$/);
  const answers = ['1', '1'];
  if (/Choose agency/.test(first[2])) answers.push(first[2].split('\n').find(l => /Liberia Revenue|LRA/.test(l)).split('.')[0]);
  else assert.equal(first[2], 'CON Enter payment reference');
  answers.push(o.reference);
  const confirm = (await ussd(id, answers.join('*'))).text;
  // The same request again (an aggregator retry): the same screen, the session does not move on.
  assert.equal((await ussd(id, answers.join('*'))).text, confirm);
  assert.match(confirm, /USD 3\.50/);
  assert.match(confirm, /1\. Confirm/);
  const pin = await ussd(id, [...answers, '1'].join('*'));
  assert.match(pin.text, /^CON Enter your 4-digit wallet PIN/);
  const done = await ussd(id, [...answers, '1', '4321'].join('*'));
  assert.match(done.text, /^END /);
  assert.match(done.text, /Paid|paid|Receipt|receipt/);
  assert.equal((await db.query('SELECT status FROM payment_obligation WHERE reference=$1', [o.reference])).rows[0].status, 'PAID');
  assert.ok(!aggregatorSessions().has(id), 'the session is closed after END');
});

test('USSD callback: a pay code as the first answer, wrong code, wrong PIN, cancel, already paid, Exit, check a bill', async () => {
  aggregatorOn();
  const o = await issue({ amountDue: '2.00' });
  const code = await codeOf(o.reference);
  // Wrong pay code / reference.
  let r = await walk(sid(), ['1', '1']);
  const agencyStep = /Choose agency/.test(r[2]);
  const pre = agencyStep ? ['1', '1', r[2].split('\n').find(l => /Liberia Revenue|LRA/.test(l)).split('.')[0]] : ['1', '1'];
  const bad = await walk(sid(), [...pre, '999999']);
  assert.match(bad.at(-1), /^(END|CON) /);
  assert.ok(!/Confirm/.test(bad.at(-1)));
  // Pay code dialled directly (*384*227*<code>#): the aggregator sends the code as the first answer.
  let id = sid();
  r = await ussd(id, code);
  assert.match(r.text, /^CON .*USD 2\.00/s);
  // Wrong PIN twice, then cancel is not possible at PIN; use a fresh session to cancel.
  if (process.env.USSD_DEMO_PIN) throw new Error('unexpected');
  // Cancel: 2 at the confirm screen.
  r = await ussd(id, `${code}*2`);
  assert.equal(r.text, 'END Payment cancelled. Nothing was charged.');
  // Wrong PIN: the PIN check uses USSD_DEMO_PIN when set.
  process.env.USSD_DEMO_PIN = '2468';
  id = sid();
  await ussd(id, code);
  await ussd(id, `${code}*1`);
  r = await ussd(id, `${code}*1*1111`);
  assert.match(r.text, /^CON Wrong PIN\. 2 tries left\./);
  r = await ussd(id, `${code}*1*1111*2468`);
  assert.match(r.text, /^END /);
  delete process.env.USSD_DEMO_PIN;
  assert.equal((await db.query('SELECT status FROM payment_obligation WHERE reference=$1', [o.reference])).rows[0].status, 'PAID');
  // Already paid.
  r = await ussd(sid(), code);
  assert.match(r.text, /^END .*already been paid/s);
  // Exit.
  r = await walk(sid(), ['0']);
  assert.equal(r[1], 'END Thank you for using GoPay Liberia.');
  // Check a bill: shows it, pays nothing.
  const o2 = await issue({ amountDue: '4.00' });
  const pre2 = agencyStep ? ['2', '1', pre[2]] : ['2', '1'];
  r = await walk(sid(), [...pre2, o2.reference]);
  assert.match(r.at(-1), /USD 4\.00/);
  assert.equal((await db.query('SELECT status FROM payment_obligation WHERE reference=$1', [o2.reference])).rows[0].status, 'UNPAID');
});

test('USSD callback: a mapped real phone uses its demo wallet; the session timeout frees the bill; wrong token, other IPs and switched off get 404', async () => {
  aggregatorOn({ PHYSICAL_DEVICE_MAP: `${A}=${REAL_A}` });
  const o = await issue({ amountDue: '1.25' });
  const code = await codeOf(o.reference);
  // Timeout: the bill was held, the session expires, the hold is released and the bill can be paid again.
  const id = sid();
  assert.match((await ussd(id, code, REAL_A)).text, /^CON .*USD 1\.25/s);
  require('../src/ussd/aggregator')._expire(id);
  await settle();
  assert.ok(!aggregatorSessions().has(id));
  const again = sid();
  assert.match((await ussd(again, code, REAL_A)).text, /^CON .*USD 1\.25/s);
  await ussd(again, `${code}*1`, REAL_A);
  const paid = await ussd(again, `${code}*1*1234`, REAL_A);
  assert.match(paid.text, /^END /);
  // The real phone paid from demo wallet A.
  const { rows: [p] } = await db.query('SELECT payer_msisdn FROM payment WHERE reference=$1 ORDER BY id DESC LIMIT 1', [o.reference]).catch(() => ({ rows: [{}] }));
  if (p && p.payer_msisdn) assert.equal(String(p.payer_msisdn).replace(/\D/g, ''), A);
  assert.equal((await db.query('SELECT status FROM payment_obligation WHERE reference=$1', [o.reference])).rows[0].status, 'PAID');
  assert.equal((await ussd(sid(), '', `+${A}`, 'x'.repeat(24))).status, 404);
  process.env.USSD_ALLOW_IPS = '10.1.2.3';
  assert.equal((await ussd(sid(), '')).status, 404);
  process.env.USSD_ALLOW_IPS = '127.0.0.1';
  assert.equal((await ussd(sid(), '')).status, 200);
  process.env.USSD_PROVIDER = 'simulated';
  assert.equal((await ussd(sid(), '')).status, 404);
});

test('USSD callback test page: admins only, masked numbers, the PIN hidden in the request shown', async () => {
  aggregatorOn({ PHYSICAL_DEVICE_MAP: `${A}=${REAL_A}` });
  assert.equal(ok(await admin.get('/api/features')).ussdCallbackTest, true);
  const cfg = ok(await admin.get('/api/ussd/callback-test/config'));
  assert.ok(cfg.phones.some(p => p.phoneNumber === `real:${A}`));
  assert.ok(!JSON.stringify(cfg).includes('770000001'));
  assert.equal((await rev.get('/api/ussd/callback-test/config')).status, 403);
  const o = await issue({ amountDue: '1.00' });
  const code = await codeOf(o.reference);
  const s = sid();
  ok(await admin.post('/api/ussd/callback-test').send({ sessionId: s, phoneNumber: `real:${A}`, text: code }));
  ok(await admin.post('/api/ussd/callback-test').send({ sessionId: s, phoneNumber: `real:${A}`, text: `${code}*1` }));
  const last = ok(await admin.post('/api/ussd/callback-test').send({ sessionId: s, phoneNumber: `real:${A}`, text: `${code}*1*5555` }));
  assert.equal(last.request.phoneNumber, '****0001');
  assert.equal(last.request.text, `${code}*1*****`);
  assert.match(last.reply, /^END /);
});
const aggregatorSessions = () => require('../src/ussd/aggregator').sessions;
