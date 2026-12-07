// Notifications and issue reporting, on the mock hub. Needs TEST_DATABASE_URL pointing at a throwaway database (it is wiped).
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const test = require('node:test');
const assert = require('node:assert/strict');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('notify skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
Object.assign(process.env, { DATABASE_URL: DB, JWT_SECRET: 'notify-secret', DEMO_PASSWORD: 'notify-password-1', MOJALOOP_MODE: 'mock',
  SYNC_EXECUTION: 'true', MOCK_LATENCY_MS: '0' });
delete process.env.SMTP_HOST;   // email goes to the outbox in tests

const request = require('supertest');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..');
let app, db, notify;

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  notify = require('../src/notify/service');
  app = require('../src/app').buildApp();
});
test.after(async () => { await db.pool.end(); });

async function login(username) {
  const agent = request.agent(app);
  const r = await agent.post('/api/auth/login').send({ username, password: 'notify-password-1' });
  assert.equal(r.status, 200, r.text);
  return agent;
}
const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };
const S = {};
const inDays = n => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const messages = async (agent, type, id) => ok(await agent.get(`/api/notify/item/${type}/${encodeURIComponent(id)}`));
const mine = async agent => ok(await agent.get('/api/notify/mine'));
const NO_DASH = /[–—]/;

async function issue(agent, body) {
  const svc = ok(await agent.get('/api/p2g/services')).find(s => s.code === (body.code || 'BIZ-REG'));
  return ok(await agent.post('/api/p2g/obligations').send({ serviceId: svc.id, taxpayerName: 'Notify Test', amountDue: '25.00', ...body }), 201);
}

test('setup: logins', async () => {
  S.admin = await login('admin'); S.maker = await login('mof.maker'); S.checker = await login('mof.checker'); S.rev = await login('lra.revenue');
  ok(await S.rev.put('/api/notify/settings').send({ smsOn: true, emailOn: true, reminderDays: 2, supportPhone: '0886000000', supportEmail: 'help@lra.example', senderName: 'LRA' }));
});

test('bill issued sends SMS and email with the QR notice; recipients are masked', async () => {
  const o = await issue(S.rev, { citizenMsisdn: '231555008989', citizenEmail: 'musu@example.org', dueDate: inDays(10) });
  assert.equal(o.citizen_msisdn, '231555008989');
  await notify.processEvents();
  const m = await messages(S.rev, 'reference', o.reference);
  const sms = m.find(x => x.channel === 'SMS'), email = m.find(x => x.channel === 'EMAIL');
  assert.ok(sms && email, JSON.stringify(m));
  assert.equal(sms.type, 'BILL_ISSUED');
  assert.ok(sms.body.length <= 160, sms.body);
  assert.match(sms.body, new RegExp(`^LRA: Business registration fee USD 25\\.00 due \\d+ [A-Z][a-z]{2} \\d{4}\\. Pay from any bank or mobile wallet with reference ${o.reference}\\.$`));
  assert.equal(sms.recipient, '****8989');
  assert.equal(email.recipient, 'm***@example.org');
  assert.equal(email.status, 'OUTBOX');
  assert.equal(email.attachment, 'Payment notice with QR code');
  assert.match(email.body, /Questions\? Call 0886000000 or email help@lra.example/);
  assert.ok(!m.some(x => NO_DASH.test(x.body)));
  // Processing again never sends twice.
  await notify.processEvents();
  assert.equal((await messages(S.rev, 'reference', o.reference)).length, 2);
  // A reference without contact details sends nothing.
  const quiet = await issue(S.rev, {});
  await notify.processEvents();
  assert.equal((await messages(S.rev, 'reference', quiet.reference)).length, 0);
  // Another agency cannot read the messages.
  assert.equal((await S.maker.get(`/api/notify/item/reference/${o.reference}`)).status, 404);
});

test('payment received notifies the citizen and the agency', async () => {
  const o = await issue(S.rev, { citizenMsisdn: '231555001234', dueDate: inDays(2) });
  S.paidRef = o.reference;
  const cit = request(app);
  const pay = ok(await cit.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-DOM', reference: o.reference, amount: '25.00', currency: 'USD' }));
  await notify.processEvents();
  const m = await messages(S.rev, 'reference', o.reference);
  const conf = m.find(x => x.type === 'PAYMENT_RECEIVED' && x.channel === 'SMS');
  assert.ok(conf, JSON.stringify(m));
  assert.ok(conf.body.includes(pay.receipt.receipt_no) && conf.body.includes('USD 25.00') && conf.body.includes(o.reference), conf.body);
  assert.ok(conf.body.length <= 160);
  const agency = m.find(x => x.type === 'PAYMENT_RECEIVED_AGENCY');
  assert.equal(agency.body, `Payment received: ${o.reference}, USD 25.00, receipt ${pay.receipt.receipt_no}`);
  const bell = await mine(S.rev);
  assert.ok(bell.unread >= 1);
  const item = bell.items.find(x => x.type === 'PAYMENT_RECEIVED_AGENCY');
  assert.equal(item.link, `#/p2g/reference/${o.reference}`);
  ok(await S.rev.post(`/api/notify/${item.id}/read`));
  assert.ok((await mine(S.rev)).items.find(x => x.id === item.id).readAt);
});

test('reminders: manual and automatic, never for a paid or cancelled reference', async () => {
  const open = await issue(S.rev, { citizenMsisdn: '231555005555', dueDate: inDays(2) });
  const cancelled = await issue(S.rev, { citizenMsisdn: '231555006666', dueDate: inDays(2) });
  ok(await S.rev.post(`/api/p2g/obligations/${cancelled.reference}/cancel`).send({ reason: 'Issued in error' }));
  const dueToday = await issue(S.rev, { citizenEmail: 'due@example.org', dueDate: inDays(0) });
  await notify.processEvents();
  const sent = await notify.runReminders(new Date());
  const refs = sent.map(x => x.item_id);
  assert.ok(refs.includes(open.reference), 'reminder X days before the due date');
  assert.ok(refs.includes(dueToday.reference), 'reminder on the due date');
  assert.ok(!refs.includes(S.paidRef), 'paid reference is not reminded');
  assert.ok(!refs.includes(cancelled.reference), 'cancelled reference is not reminded');
  assert.match(sent.find(x => x.item_id === open.reference).body, /^LRA: Reminder: /);
  assert.match(sent.find(x => x.item_id === dueToday.reference).subject, /Payment reminder/);
  assert.match(sent.find(x => x.item_id === dueToday.reference).body, /due today/);
  // Once only per reference and step.
  assert.equal((await notify.runReminders(new Date())).length, 0);
  // Manual "Send reminder".
  const r = ok(await S.rev.post(`/api/notify/remind/${open.reference}`));
  assert.equal(r.sent[0].type, 'REMINDER');
  assert.equal((await S.rev.post(`/api/notify/remind/${S.paidRef}`)).status, 409);
  assert.equal((await S.rev.post(`/api/notify/remind/${cancelled.reference}`)).status, 409);
  assert.equal((await S.maker.post(`/api/notify/remind/${open.reference}`)).status, 403);
});

test('batch submitted notifies the checkers (in-app and email copy)', async () => {
  const chk = ok(await S.admin.get('/api/admin/users')).find(u => u.username === 'mof.checker');
  ok(await S.admin.put(`/api/admin/users/${chk.id}/email`).send({ email: 'checker@mof.example' }));
  assert.equal((await S.admin.put(`/api/admin/users/${chk.id}/email`).send({ email: 'not-an-email' })).status, 400);
  const file = fs.readFileSync(path.join(ROOT, 'data', 'payroll-nov-2026-corrected.csv'));
  const up = ok(await S.maker.post('/api/g2p/batches').attach('file', file, 'payroll.csv').field('programme', 'Teachers')
    .field('period', '2026-11').field('controlCount', '16').field('controlTotalUSD', '2390.50'), 201);
  ok(await S.maker.post(`/api/g2p/batches/${up.id}/validate`));
  ok(await S.maker.post(`/api/g2p/batches/${up.id}/submit`));
  S.batch = up.id;
  await notify.processEvents();
  const task = (await mine(S.checker)).items.find(x => x.type === 'BATCH_SUBMITTED' && x.itemId === String(up.id));
  assert.equal(task.body, `Batch #${up.id} Teachers waiting for your approval: 16 payments, USD 2,390.50`);
  assert.equal(task.link, `#/batch/${up.id}`);
  const m = await messages(S.maker, 'batch', up.id);
  assert.ok(m.some(x => x.channel === 'EMAIL' && x.recipient === 'c***@mof.example' && x.type === 'BATCH_SUBMITTED'));
  assert.ok(!m.some(x => x.channel === 'EMAIL' && x.recipient.startsWith('m***')), 'the maker has no email, so no email copy');
});

test('batch outcome notifies the maker: approved, finished, failed records, rejected, held', async () => {
  ok(await S.checker.post(`/api/g2p/batches/${S.batch}/approve`));
  await notify.processEvents();
  const mk = (await mine(S.maker)).items.filter(x => x.itemId === String(S.batch));
  const types = mk.map(x => x.type);
  assert.ok(types.includes('BATCH_APPROVED'), types.join());
  const fin = mk.find(x => x.type === 'BATCH_FINISHED');
  assert.match(fin.body, new RegExp(`^Batch #${S.batch} Teachers partially completed: \\d+ paid, \\d+ failed\\.$`));
  assert.match(mk.find(x => x.type === 'FAILED_RECORDS_READY').body, /failed record\(s\) are ready to fix and resubmit/);
  // Rejected, with the reason.
  const file = fs.readFileSync(path.join(ROOT, 'data', 'payroll-nov-2026-corrected.csv'));
  const b2 = ok(await S.maker.post('/api/g2p/batches').attach('file', file, 'p.csv').field('programme', 'Teachers B').field('period', '2026-11')
    .field('controlCount', '16').field('controlTotalUSD', '2390.50'), 201);
  ok(await S.maker.post(`/api/g2p/batches/${b2.id}/validate`)); ok(await S.maker.post(`/api/g2p/batches/${b2.id}/submit`));
  ok(await S.checker.post(`/api/g2p/batches/${b2.id}/reject`).send({ reason: 'Wrong period' }));
  // Held for insufficient funds.
  const big = fs.readFileSync(path.join(ROOT, 'data', 'pension-arrears-OVER-LIMIT.csv'));
  const b3 = ok(await S.maker.post('/api/g2p/batches').attach('file', big, 'big.csv').field('programme', 'Arrears').field('period', '2026-11')
    .field('controlCount', '10').field('controlTotalUSD', '25000.00'), 201);
  ok(await S.maker.post(`/api/g2p/batches/${b3.id}/validate`)); ok(await S.maker.post(`/api/g2p/batches/${b3.id}/submit`));
  ok(await S.checker.post(`/api/g2p/batches/${b3.id}/approve`));
  await notify.processEvents();
  const all = (await mine(S.maker)).items;
  assert.equal(all.find(x => x.type === 'BATCH_REJECTED' && x.itemId === String(b2.id)).body, `Batch #${b2.id} Teachers B was rejected by mof.checker. Reason: Wrong period`);
  assert.match(all.find(x => x.type === 'BATCH_HELD' && x.itemId === String(b3.id)).body, /is held: not enough funds/);
});

test('ticket created and replied notify the other side; each agency sees only its own', async () => {
  const recs = ok(await S.maker.get(`/api/g2p/batches/${S.batch}/records`));
  const failed = recs.find(r => r.status === 'FAILED');
  const t = ok(await S.maker.post('/api/issues').send({ itemType: 'batch_record', itemRef: `${S.batch}:${failed.row_no}`, message: 'The beneficiary says the number is right. Please check.' }), 201);
  assert.match(t.number, /^T-\d{5}$/);
  assert.equal(t.transfer_id, failed.transfer_id);
  assert.match(t.subject, /failed payment/);
  assert.ok((await mine(S.admin)).items.some(x => x.type === 'ISSUE_NEW' && x.itemId === String(t.id)));
  // Agency scope: LRA cannot see MOF's ticket; admin sees all.
  assert.equal((await S.rev.get(`/api/issues/${t.id}`)).status, 404);
  assert.ok(!ok(await S.rev.get('/api/issues')).some(x => x.id === t.id));
  assert.ok(ok(await S.admin.get('/api/issues')).some(x => x.id === t.id));
  // Admin replies and moves it on: the maker is told each time.
  ok(await S.admin.post(`/api/issues/${t.id}/messages`).send({ message: 'We asked the payee DFSP. Resubmit tomorrow.' }), 201);
  ok(await S.admin.post(`/api/issues/${t.id}/status`).send({ status: 'RESOLVED' }));
  const got = (await mine(S.maker)).items.filter(x => x.itemType === 'ticket' && x.itemId === String(t.id));
  assert.ok(got.some(x => /Resubmit tomorrow/.test(x.body)) && got.some(x => /is resolved/.test(x.body)), JSON.stringify(got));
  // The maker replies: the admin is told.
  ok(await S.maker.post(`/api/issues/${t.id}/messages`).send({ message: 'Thank you.' }), 201);
  assert.ok((await mine(S.admin)).items.some(x => x.itemId === String(t.id) && /Thank you/.test(x.body)));
  const full = ok(await S.maker.get(`/api/issues/${t.id}`));
  assert.equal(full.thread.length, 3);
  assert.equal(full.status, 'RESOLVED');
  assert.deepEqual(full.audit.map(a => a.action), ['TICKET_OPENED', 'TICKET_REPLY', 'TICKET_STATUS', 'TICKET_REPLY']);
  assert.equal(ok(await S.maker.get('/api/issues/summary')).resolved, 1);
  // From a payment reference.
  const fromRef = ok(await S.rev.post('/api/issues').send({ itemType: 'reference', itemRef: S.paidRef, message: 'Citizen asks for a copy of the receipt.' }), 201);
  assert.equal(fromRef.item_ref, S.paidRef);
});

test('citizen reports a problem from Sapo Wallet; the agency reply reaches them by SMS', async () => {
  const c = request(app);
  assert.equal((await c.post('/api/citizen/issues').send({ message: 'x' })).status, 400);
  const t = ok(await c.post('/api/citizen/issues').send({ alias: 'LRA-DOM', reference: S.paidRef, transferId: '01a25178-811d-ac14-89ff-d572990fbb73',
    message: 'I was charged but have no receipt.', phone: '0886123456' }), 201);
  assert.match(t.number, /^T-\d{5}$/);
  assert.equal(t.supportPhone, '0886000000');
  const id = Number(t.number.slice(2));
  assert.ok((await mine(S.rev)).items.some(x => x.type === 'ISSUE_NEW' && x.itemId === String(id)));
  ok(await S.rev.post(`/api/issues/${id}/messages`).send({ message: 'Your receipt is RC-123. We have sent it again.' }), 201);
  ok(await S.rev.post(`/api/issues/${id}/status`).send({ status: 'RESOLVED' }));
  const m = await messages(S.rev, 'ticket', id);
  const sms = m.filter(x => x.channel === 'SMS');
  assert.equal(sms.length, 2);
  assert.equal(sms[0].recipient, '****3456');
  assert.ok(sms[0].body.startsWith(`LRA: Issue ${t.number}: Your receipt is RC-123`) && sms.every(x => x.body.length <= 160));
  // Unknown reference: the agency comes from the payment type the citizen chose.
  const unknown = ok(await c.post('/api/citizen/issues').send({ alias: 'LRA-CUS', reference: 'LRA-C-NOPE', message: 'Reference not found but it is on my paper.' }), 201);
  assert.ok(unknown.number);
  assert.deepEqual(ok(await c.get(`/api/citizen/support?reference=${S.paidRef}`)), { supportPhone: '0886000000', supportEmail: 'help@lra.example', sender: 'LRA' });
});

test('settings switch channels off', async () => {
  ok(await S.rev.put('/api/notify/settings').send({ smsOn: false, emailOn: true, reminderDays: 3, senderName: 'LRA' }));
  const a = await issue(S.rev, { citizenMsisdn: '231555007777', citizenEmail: 'a@example.org' });
  await notify.processEvents();
  assert.deepEqual((await messages(S.rev, 'reference', a.reference)).map(x => x.channel), ['EMAIL']);
  ok(await S.rev.put('/api/notify/settings').send({ smsOn: false, emailOn: false }));
  const b = await issue(S.rev, { citizenMsisdn: '231555007778', citizenEmail: 'b@example.org' });
  await notify.processEvents();
  assert.equal((await messages(S.rev, 'reference', b.reference)).length, 0);
  assert.equal((await S.rev.post(`/api/notify/remind/${b.reference}`)).status, 409);
  const s = ok(await S.rev.get('/api/notify/settings'));
  assert.equal(s.sms_on, false); assert.equal(s.email_on, false);
  assert.equal((await S.rev.put('/api/notify/settings').send({ reminderDays: 99 })).status, 400);
  assert.equal((await S.maker.get('/api/notify/settings')).status, 403);
  ok(await S.rev.put('/api/notify/settings').send({ smsOn: true, emailOn: true, reminderDays: 2, senderName: 'LRA' }));
});

test('reconciliation flag (committed at the switch, not credited) notifies the revenue officer', async () => {
  ok(await S.rev.post('/api/p2g/mock/seed-mismatch').send({ currency: 'USD', amount: '10.00' }));
  const rc = ok(await S.rev.get('/api/p2g/reconciliation'));
  assert.ok(rc.differences.some(d => /not recorded/.test(d.issue)));
  const flag = (await mine(S.rev)).items.find(x => x.type === 'CREDIT_MISSING');
  assert.match(flag.body, /committed at the switch but not credited/);
  ok(await S.rev.get('/api/p2g/reconciliation'));
  assert.equal((await mine(S.rev)).items.filter(x => x.type === 'CREDIT_MISSING').length, 1, 'flagged once');
});

test('admin notification log, filterable; every message plain text, SMS under 160', async () => {
  const all = ok(await S.admin.get('/api/notify/log'));
  assert.ok(all.items.length > 10 && all.types.includes('BILL_ISSUED'));
  const sms = ok(await S.admin.get('/api/notify/log?channel=SMS'));
  assert.ok(sms.items.length && sms.items.every(x => x.channel === 'SMS' && x.body.length <= 160 && /^\*{4}\d{4}$/.test(x.recipient)));
  assert.ok(ok(await S.admin.get('/api/notify/log?type=BATCH_SUBMITTED')).items.every(x => x.type === 'BATCH_SUBMITTED'));
  assert.ok(all.items.every(x => !NO_DASH.test(x.body)));
  assert.equal((await S.rev.get('/api/notify/log')).status, 403);
  assert.equal(notify.smsText('x'.repeat(300)).length, 160);
});
