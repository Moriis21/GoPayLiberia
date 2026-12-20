// Official branded receipt (extra, OFFICIAL_RECEIPTS_ENABLED). Needs an empty throwaway PostgreSQL database in TEST_DATABASE_URL.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { Session } = require('../public/ussd-core');
const P = require('../public/phone-core');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('official receipt skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
const PIN = String(crypto.randomInt(2200, 10000));   // made up for this run only (never a year that a receipt prints)
Object.assign(process.env, { DATABASE_URL: DB, JWT_SECRET: 'receipt-secret-value', DEMO_PASSWORD: 'receipt-password-1', MOJALOOP_MODE: 'mock',
  SYNC_EXECUTION: 'true', MOCK_LATENCY_MS: '0', USSD_ENABLED: 'true', USSD_DEMO_PIN: PIN, PAY_CODES_ENABLED: 'true', PHONE_SIMULATOR_ENABLED: 'true',
  PUBLIC_BASE_URL: 'https://pay.example.gov.lr' });
delete process.env.SMTP_HOST;
delete process.env.OFFICIAL_RECEIPTS_ENABLED;

const request = require('supertest');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..');
let app, db, notify, rev;
const A = '231555000001';

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  notify = require('../src/notify/service');
  app = require('../src/app').buildApp();
  rev = request.agent(app);
  assert.equal((await rev.post('/api/auth/login').send({ username: 'lra.revenue', password: 'receipt-password-1' })).status, 200);
});
test.after(async () => { notify._setTransport(undefined); await db.pool.end(); });
const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };
async function issue(body) {
  const svc = ok(await rev.get('/api/p2g/services')).find(s => s.code === 'BIZ-REG');
  const o = ok(await rev.post('/api/p2g/obligations').send({ serviceId: svc.id, taxpayerName: 'Receipt Test', amountDue: '12.50', citizenMsisdn: A, ...body }), 201);
  await notify.processEvents();
  return o;
}
// The words on a PDF page: pdfkit writes the text as hex strings inside compressed streams.
function pdfText(buf) {
  const out = [];
  const s = buf.toString('latin1');
  for (const m of s.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let body; try { body = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1'); } catch { continue; }
    for (const t of body.matchAll(/\[([^\]]*)\]\s*TJ/g)) out.push([...t[1].matchAll(/<([0-9a-fA-F]*)>/g)].map(x => Buffer.from(x[1], 'hex').toString('latin1')).join(''));
  }
  return out.join('\n');
}
// A USSD payment, as the phone page and ussd.html drive it (with the config the server gives them).
async function payByUssd(o) {
  const cfg = ok(await request(app).get('/api/ussd/config'));
  assert.equal(cfg.officialReceipt, true);
  const api = async (method, url, body) => { const r = await request(app)[method.toLowerCase()](url).set('Referer', 'https://pay.example.gov.lr/ussd.html').send(body); return { status: r.status, body: r.body }; };
  const s = Session({ api, msisdn: A, shortCode: '*227#', demoPin: false, payCodes: true, officialReceipt: cfg.officialReceipt, store: { get: () => null, set: () => {} } });
  await s.input(`*227*${o.pay_code}#`);
  await s.input('1');
  const end = await s.input(PIN);
  await notify.processEvents();
  return end.text;
}

test('USSD: final screen points to the SMS; the receipt SMS carries the /r/ link; the link opens the official PDF', async () => {
  const o = await issue({ citizenEmail: 'receipt.citizen@example.org' });
  const text = await payByUssd(o);
  const { rows: [rc] } = await db.query("SELECT receipt_no FROM receipt WHERE reference=$1 AND party='CITIZEN'", [o.reference]);
  assert.equal(text, `Paid. Receipt ${rc.receipt_no}. Official receipt sent by SMS.`);
  const { rows: sms } = await db.query("SELECT type, body FROM message WHERE item_id=$1 AND channel='SMS' AND type LIKE 'PAYMENT%' ORDER BY id", [o.reference]);
  assert.deepEqual(sms.map(m => m.type), ['PAYMENT_RECEIVED', 'PAYMENT_RECEIPT_LINK']);
  assert.match(sms[0].body, new RegExp(`Receipt ${rc.receipt_no}\\. Thank you\\.$`), 'the first SMS is unchanged');
  const link = sms[1].body;
  assert.ok(link.length <= 160, link);
  const m = link.match(new RegExp(`^LRA official receipt ${rc.receipt_no}: https://pay\\.example\\.gov\\.lr(/r/([A-Za-z0-9_-]+))$`));
  assert.ok(m, link);
  assert.ok(m[2].length >= 16 && !m[2].includes(rc.receipt_no.replace(/\W/g, '')), 'random token, not the receipt number');
  // The phone simulator makes the link tappable.
  assert.deepEqual(P.segments(link).map(x => x.kind), ['text', 'receipt']);
  const pdf = await request(app).get(m[1]).buffer(true).parse((res, cb) => { const c = []; res.on('data', d => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.match(pdf.headers['cache-control'], /no-store/);
  const words = pdfText(pdf.body);
  for (const w of ['Liberia Revenue Authority', 'Official receipt', rc.receipt_no, o.reference, o.pay_code, 'Business registration fee', 'Domestic',
    'Receipt Test', 'USD 12.50', 'USD 0.00', 'USSD', '****0001', `Verify this receipt at https://pay.example.gov.lr/verify/${rc.receipt_no}`])
    assert.ok(words.replace(/\n/g, '').includes(w), `PDF has ${w}`);
  assert.ok(!words.includes('AGENCY COPY'));
  // No secrets and no full phone number.
  for (const secret of ['receipt-secret-value', 'receipt-password-1', A, m[2]]) assert.ok(!words.includes(secret) && !pdf.body.toString('latin1').includes(secret), 'no secrets');
  // The 4-digit PIN: as a word in the receipt's text. (4 random digits can turn up by chance inside compressed PDF bytes.)
  assert.ok(!new RegExp(`(^|\\D)${PIN}(\\D|$)`).test(words), 'no PIN');
  assert.ok(!/[—–]/.test(words), 'no em dashes');
  // A wrong or malformed token: 404, nothing shown.
  assert.equal((await request(app).get('/r/AAAAAAAAAAAAAAAAAAAAAA')).status, 404);
  assert.equal((await request(app).get(`/r/${rc.receipt_no}`)).status, 404);
  // The agency copy is the same receipt, marked so.
  const { rows: [ag] } = await db.query("SELECT receipt_no FROM receipt WHERE reference=$1 AND party='AGENCY'", [o.reference]);
  assert.ok(pdfText((await require('../src/p2g/officialReceipt').pdf(ag.receipt_no)).buffer).includes('AGENCY COPY'));
  // The verify page stays minimal: no taxpayer name.
  const v = await request(app).get(`/api/verify/${rc.receipt_no}`);
  assert.ok(!JSON.stringify(v.body).includes('Receipt Test'));
});

test('payment-received email: the PDF is attached and the link is in the text (fake mail transport)', async () => {
  const o = await issue({ citizenEmail: 'mail.citizen@example.org' });
  const sent = [];
  notify._setTransport({ sendMail: async m => { sent.push(m); return { messageId: 'test' }; } });
  process.env.SMTP_HOST = 'smtp.test.invalid';
  try {
    await payByUssd(o);
    await notify.deliverEmails();
  } finally { delete process.env.SMTP_HOST; }
  const mail = sent.find(m => m.to === 'mail.citizen@example.org' && /Payment received/.test(m.subject));
  assert.ok(mail, 'payment email sent');
  const { rows: [rc] } = await db.query("SELECT receipt_no FROM receipt WHERE reference=$1 AND party='CITIZEN'", [o.reference]);
  assert.equal(mail.attachments.length, 1);
  assert.equal(mail.attachments[0].filename, `receipt-${rc.receipt_no}.pdf`);
  assert.equal(mail.attachments[0].contentType, 'application/pdf');
  assert.equal(mail.attachments[0].content.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdfText(mail.attachments[0].content).includes(rc.receipt_no));
  assert.match(mail.text, /Open it online: https:\/\/pay\.example\.gov\.lr\/r\/[A-Za-z0-9_-]{16,}/);
  // In the phone simulator the attachment opens inside the phone.
  const inbox = ok(await request(app).get('/api/phone/inbox').query({ msisdn: A, email: 'mail.citizen@example.org' }));
  const e = inbox.find(m => m.channel === 'EMAIL' && m.type === 'PAYMENT_RECEIVED');
  assert.equal(e.attachment, 'receipt'); assert.equal(e.receiptNo, rc.receipt_no); assert.match(e.receiptPath, /^\/r\/[A-Za-z0-9_-]{16,}$/);
});

test('Sapo Wallet and the portal open the same official PDF; off switch', async () => {
  const o = await issue({});
  const look = ok(await request(app).post('/api/citizen/lookup').send({ alias: 'LRA-DOM', reference: o.reference, msisdn: A }));
  const pay = ok(await request(app).post('/api/citizen/pay').set('Referer', 'https://pay.example.gov.lr/citizen.html')
    .send({ msisdn: A, alias: 'LRA-DOM', reference: o.reference, amount: look.amountDue, currency: look.currency, holdId: look.holdId }));
  const w = ok(await request(app).get(`/api/citizen/receipts/${pay.transferId}/official`));
  const p = ok(await rev.get(`/api/p2g/obligations/${o.reference}/official-receipt`));
  assert.equal(w.url, p.url);
  const words = pdfText((await require('../src/p2g/officialReceipt').pdf(w.receiptNo)).buffer);
  assert.ok(words.includes('Wallet app'));
  // Not paid: no receipt. Not logged in: refused.
  const unpaid = await issue({});
  assert.equal((await rev.get(`/api/p2g/obligations/${unpaid.reference}/official-receipt`)).status, 404);
  assert.equal((await request(app).get(`/api/p2g/obligations/${o.reference}/official-receipt`)).status, 401);
  process.env.OFFICIAL_RECEIPTS_ENABLED = 'false';
  try {
    assert.equal((await request(app).get(w.url)).status, 404);
    assert.equal(ok(await request(app).get('/api/ussd/config')).officialReceipt, undefined);
  } finally { delete process.env.OFFICIAL_RECEIPTS_ENABLED; }
});
