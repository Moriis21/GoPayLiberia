// Mobile device mode (MOBILE_DEVICE_MODE, on unless false): the switch and what it turns on, the demo phone wallets, live
// updates (server-sent events) for phones and the portal, connected phones and the test message, install files, and
// MOBILE_DEVICE_MODE=false = the earlier behaviour. Needs TEST_DATABASE_URL (a throwaway database).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('mobile skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
for (const k of ['MOBILE_DEVICE_MODE', 'DEVICE_MODE_ENABLED', 'PWA_ENABLED', 'DEMO_DEVICES_ENABLED', 'SMTP_HOST', 'SMS_PROVIDER', 'EMAIL_PROVIDER', 'USSD_PROVIDER']) delete process.env[k];
Object.assign(process.env, { DATABASE_URL: DB, JWT_SECRET: 'mobile-secret', DEMO_PASSWORD: 'mobile-password-1', MOJALOOP_MODE: 'mock', SYNC_EXECUTION: 'true',
  MOCK_LATENCY_MS: '0', USSD_ENABLED: 'true', PAY_CODES_ENABLED: 'true', PHONE_SIMULATOR_ENABLED: 'true', PUBLIC_BASE_URL: 'https://pay.example.gov.lr' });

const request = require('supertest');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..');
const PHONE = '89898989';
let app, db, notify, mobile, server, base, rev, admin;

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  notify = require('../src/notify/service');
  mobile = require('../src/mobile');
  app = require('../src/app').buildApp();
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  rev = request.agent(app);
  assert.equal((await rev.post('/api/auth/login').send({ username: 'lra.revenue', password: 'mobile-password-1' })).status, 200);
  admin = request.agent(app);
  assert.equal((await admin.post('/api/auth/login').send({ username: 'admin', password: 'mobile-password-1' })).status, 200);
});
test.after(async () => { server.closeAllConnections(); server.close(); await db.pool.end(); });
test.beforeEach(() => { delete process.env.MOBILE_DEVICE_MODE; });

const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };
async function issue(msisdn = PHONE, amount = '6.00') {
  const svc = ok(await rev.get('/api/p2g/services')).find(s => s.code === 'BIZ-REG');
  return ok(await rev.post('/api/p2g/obligations').send({ serviceId: svc.id, taxpayerName: 'Mobile Test', amountDue: amount, citizenMsisdn: msisdn }), 201);
}
// Opens a server-sent events stream and collects its events.
async function listen(url, headers = {}) {
  const c = new AbortController();
  const res = await fetch(`${base}${url}`, { headers, signal: c.signal });
  const events = [];
  const done = (async () => {
    if (res.status !== 200) return;
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { value, done: end } = await reader.read();
        if (end) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(block), data = /^data: (.+)$/m.exec(block);
          if (ev) events.push({ event: ev[1], data: data ? JSON.parse(data[1]) : {}, at: Date.now() });
        }
      }
    } catch { /* closed */ }
  })();
  return { status: res.status, type: res.headers.get('content-type'), events, close: () => { c.abort(); return done; } };
}
const waitFor = async (fn, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { const x = fn(); if (x) return x; await new Promise(r => setTimeout(r, 20)); } return null; };
const cookieOf = async user => {
  const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: user, password: 'mobile-password-1' }) });
  return r.headers.get('set-cookie').split(';')[0];
};

// ---------- The switch ----------
test('MOBILE_DEVICE_MODE=false: no live routes or fields, inbox limit 40, nothing turned on, no demo phone wallets', async () => {
  process.env.MOBILE_DEVICE_MODE = 'false';
  assert.equal(mobile.on(), false);
  const before = { ...process.env };
  assert.deepEqual(mobile.applyDefaults(), []);
  assert.deepEqual({ ...process.env }, before);
  assert.equal(await mobile.seedDemoPhones(db, 'mock'), 0);
  for (const u of ['/api/live/phone?msisdn=231555000001', '/api/live/devices']) assert.equal((await admin.get(u)).status, 404, u);
  assert.equal((await admin.post('/api/live/test-message').send({ msisdn: '231555000001' })).status, 404);
  assert.equal(ok(await admin.get('/api/features')).live, undefined);
  assert.equal(ok(await request(app).get('/api/device/config')).live, undefined);
  let last = 0;
  for (let i = 0; i < 41; i++) last = (await request(app).get('/api/phone/inbox').query({ msisdn: '231555000001' })).status;
  assert.equal(last, 429, 'the 41st call in a minute is refused, as before');
});

test('on (the default): it turns on the phone pages unless .env says otherwise, and adds the three demo phone wallets once (mock only)', async () => {
  assert.equal(mobile.on(), true);
  const keep = {};
  for (const k of ['PHONE_SIMULATOR_ENABLED', 'DEVICE_MODE_ENABLED', 'PWA_ENABLED', 'DEMO_DEVICES_ENABLED']) { keep[k] = process.env[k]; delete process.env[k]; }
  process.env.PWA_ENABLED = 'false';   // written in .env: wins
  try {
    assert.deepEqual(mobile.applyDefaults().sort(), ['DEMO_DEVICES_ENABLED', 'DEVICE_MODE_ENABLED', 'PHONE_SIMULATOR_ENABLED']);
    assert.equal(process.env.PWA_ENABLED, 'false');
    assert.equal(process.env.DEVICE_MODE_ENABLED, 'true');
  } finally { for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  assert.equal(await mobile.seedDemoPhones(db, 'pivotal'), 0, 'never on the live hub');
  assert.equal(await mobile.seedDemoPhones(db, 'mock'), 3);
  assert.equal(await mobile.seedDemoPhones(db, 'mock'), 0, 'only once');
  const accounts = ok(await request(app).get('/api/citizen/accounts')).map(a => a.msisdn);
  for (const m of ['89898989', '181818118', '28282828']) assert.ok(accounts.includes(m), m);
  assert.equal(ok(await admin.get('/api/features')).live, true);
  assert.equal(ok(await request(app).get('/api/device/config')).live, true);
});

// ---------- Live updates ----------
test('live phone: a new bill tells the right phone at once (inbox event); another phone hears nothing about its SMS', async () => {
  const mine = await listen(`/api/live/phone?msisdn=${PHONE}&kind=smart`);
  const other = await listen('/api/live/phone?msisdn=181818118&kind=basic');
  assert.equal(mine.status, 200);
  assert.match(mine.type, /^text\/event-stream/);
  assert.ok(await waitFor(() => mine.events.find(e => e.event === 'hello')));
  const t0 = Date.now();
  const bill = await issue();
  await notify.processEvents();   // src/server.js runs this the moment the bill is recorded
  const ev = await waitFor(() => mine.events.find(e => e.event === 'inbox'));
  assert.ok(ev, 'inbox event');
  assert.ok(ev.at - t0 < 2000, `${ev.at - t0} ms`);
  const inbox = ok(await request(app).get('/api/phone/inbox').query({ msisdn: PHONE }));
  assert.ok(inbox.some(m => m.id === ev.data.id && m.reference === bill.reference));
  await new Promise(r => setTimeout(r, 200));
  assert.ok(!other.events.some(e => e.event === 'inbox'), 'an SMS for 89898989 is not announced to 181818118');
  // The events carry no message text, number or reference.
  assert.ok(!JSON.stringify(mine.events).includes(bill.reference));
  await mine.close(); await other.close();
});

test('live phone: only demo numbers; a payment step sends "flow" for How it works', async () => {
  assert.equal((await listen('/api/live/phone?msisdn=231770000001')).status, 403);
  const s = await listen(`/api/live/phone?msisdn=${PHONE}&kind=smart`);
  await issue(PHONE, '2.00');
  assert.ok(await waitFor(() => s.events.find(e => e.event === 'flow')), 'flow event after OBLIGATION_CREATED');
  await s.close();
});

test('live portal: signed-in only; a new bill or payment sends "change" with no personal data', async () => {
  assert.equal((await listen('/api/live/portal')).status, 401);
  const s = await listen('/api/live/portal', { cookie: await cookieOf('lra.revenue') });
  assert.equal(s.status, 200);
  const bill = await issue('28282828', '3.00');
  const ev = await waitFor(() => s.events.find(e => e.event === 'change'));
  assert.ok(ev);
  assert.deepEqual(Object.keys(ev.data).sort(), ['action', 'entity']);
  assert.ok(!JSON.stringify(s.events).includes(bill.reference));
  await s.close();
});

test('Demo devices: connected phones (green dot) and "Send test message" to one demo phone', async () => {
  const s = await listen(`/api/live/phone?msisdn=${PHONE}&kind=basic`);
  await waitFor(() => s.events.length);
  const d = ok(await admin.get('/api/live/devices'));
  assert.ok(d.phones.some(p => p.msisdn === PHONE && p.kind === 'basic' && p.count === 1));
  assert.equal((await rev.get('/api/live/devices')).status, 403, 'administrators only');
  const t = ok(await admin.post('/api/live/test-message').send({ msisdn: PHONE }), 201);
  assert.equal(t.connected, true);
  assert.ok(await waitFor(() => s.events.find(e => e.event === 'inbox' && e.data.id === t.id)));
  const msg = ok(await request(app).get('/api/phone/inbox').query({ msisdn: PHONE })).find(m => m.id === t.id);
  assert.match(msg.body, /^GoPay test message sent at \d\d:\d\d:\d\d\. This phone is connected/);
  assert.equal(msg.sender, 'GoPay');
  assert.equal((await admin.post('/api/live/test-message').send({ msisdn: '231770000001' })).status, 400, 'demo numbers only');
  await s.close();
  const gone = await (async () => { for (let i = 0; i < 50; i++) { const x = (await admin.get('/api/live/devices')).body; if (!x.phones.some(p => p.msisdn === PHONE)) return true; await new Promise(r => setTimeout(r, 40)); } return false; })();
  assert.ok(gone, 'a closed phone is no longer listed');
});

test('Demo devices links: a large code per demo number for the smartphone and basic phone, and one for USSD', async () => {
  process.env.DEMO_DEVICES_ENABLED = 'true';
  try {
    const d = ok(await admin.get('/api/device/demo-links'));
    assert.deepEqual(d.phones.numbers.map(n => n.msisdn), ['89898989', '181818118', '28282828']);
    for (const n of d.phones.numbers) {
      assert.equal(n.smart.url, `https://pay.example.gov.lr/phone.html?msisdn=${n.msisdn}&email=citizen.demo%40example.org&mode=smart`);
      assert.equal(n.basic.url, `https://pay.example.gov.lr/phone.html?msisdn=${n.msisdn}&email=citizen.demo%40example.org&mode=basic`);
      assert.match(n.smart.qr, /^data:image\/png;base64,/);
    }
    assert.equal(d.phones.ussd.url, 'https://pay.example.gov.lr/ussd.html');
    process.env.MOBILE_DEVICE_MODE = 'false';
    assert.equal(ok(await admin.get('/api/device/demo-links')).phones, undefined, 'off: the earlier page');
  } finally { delete process.env.DEMO_DEVICES_ENABLED; }
});

// ---------- Install files ----------
test('install files: every icon size, the iPhone icon, the manifest, the cached shell and the worker never storing data', async () => {
  process.env.PWA_ENABLED = 'true';
  try {
    for (const app of ['sapo', 'phone', 'ussd']) {
      for (const n of [48, 72, 96, 128, 144, 152, 192, 256, 384, 512]) {
        const b = fs.readFileSync(path.join(ROOT, 'public', 'pwa', `${app}-${n}.png`));
        assert.deepEqual([b.readUInt32BE(16), b.readUInt32BE(20)], [n, n], `${app}-${n}`);
      }
      for (const [f, n] of [[`${app}-maskable-192.png`, 192], [`${app}-maskable-512.png`, 512], [`${app}-apple-180.png`, 180]]) {
        const b = fs.readFileSync(path.join(ROOT, 'public', 'pwa', f));
        assert.deepEqual([b.readUInt32BE(16), b.readUInt32BE(20)], [n, n], f);
      }
    }
    const m = ok(await request(app).get('/pwa/phone.webmanifest?msisdn=89898989&mode=basic'));
    assert.equal(m.display, 'standalone');
    assert.equal(m.orientation, 'portrait');
    assert.ok(m.background_color && m.theme_color);
    assert.equal(m.icons.length, 12);
    for (const i of m.icons) assert.equal((await request(app).get(i.src)).status, 200, i.src);
    const page = (await request(app).get('/phone.html')).text;
    assert.match(page, /<link rel="apple-touch-icon" sizes="180x180" href="\/pwa\/phone-apple-180.png">/);
    assert.match(page, /apple-mobile-web-app-status-bar-style/);
    assert.match(page, /<script src="\/live-client.js"><\/script>/);
    const sw = (await request(app).get('/sw.js')).text;
    assert.match(sw, /gopay-phones-v2/);
    assert.match(sw, /'\/live-client.js'/);
    assert.match(sw, /PAGE_WAIT_MS = 3000/);
    assert.match(sw, /NEVER = \/\^\\\/\(api\|r\|p\|verify/);
  } finally { delete process.env.PWA_ENABLED; }
});
