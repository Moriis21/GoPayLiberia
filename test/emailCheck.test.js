// Email check in Notification settings (extra, EMAIL_TEST_ENABLED). Needs an empty throwaway PostgreSQL database in TEST_DATABASE_URL.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('email check skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
Object.assign(process.env, { DATABASE_URL: DB, JWT_SECRET: 'email-check-secret', DEMO_PASSWORD: 'email-check-password-1', MOJALOOP_MODE: 'mock',
  SYNC_EXECUTION: 'true', MOCK_LATENCY_MS: '0' });
for (const k of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'EMAIL_TEST_ENABLED']) delete process.env[k];

const request = require('supertest');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..');
let app, db, notify, admin, rev;

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  notify = require('../src/notify/service');
  app = require('../src/app').buildApp();
  admin = request.agent(app); rev = request.agent(app);
  assert.equal((await admin.post('/api/auth/login').send({ username: 'admin', password: 'email-check-password-1' })).status, 200);
  assert.equal((await rev.post('/api/auth/login').send({ username: 'lra.revenue', password: 'email-check-password-1' })).status, 200);
});
test.after(async () => { notify._setTransport(undefined); await db.pool.end(); });
const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };

test('SMTP off: the page says real email is off, and the test email goes to the outbox, shown back', async () => {
  assert.deepEqual(ok(await admin.get('/api/notify/email-status')), { realEmail: false, server: null });
  const r = ok(await admin.post('/api/notify/test-email').send({ to: 'officer@example.org' }));
  assert.equal(r.realEmail, false);
  assert.equal(r.message, 'Real email is off: messages go to the GoPay outbox');
  assert.equal(r.status, 'OUTBOX');
  assert.equal(r.outbox.to, 'officer@example.org');
  assert.equal(r.outbox.subject, 'GoPay Liberia test email');
  assert.match(r.outbox.body, /test email from GoPay Liberia, sent by admin/);
  const { rows: [m] } = await db.query('SELECT channel, type, status FROM message WHERE id=$1', [r.outbox.id]);
  assert.deepEqual(m, { channel: 'EMAIL', type: 'TEST_EMAIL', status: 'OUTBOX' });
  assert.ok((await db.query("SELECT 1 FROM audit_log WHERE action='TEST_EMAIL_SENT' AND entity_id=$1", [String(r.outbox.id)])).rowCount);
  // Admins only; a bad address is refused.
  assert.equal((await rev.post('/api/notify/test-email').send({ to: 'officer@example.org' })).status, 403);
  assert.equal((await rev.get('/api/notify/email-status')).status, 403);
  assert.equal((await request(app).post('/api/notify/test-email').send({ to: 'officer@example.org' })).status, 401);
  assert.equal((await admin.post('/api/notify/test-email').send({ to: 'not-an-address' })).status, 400);
});

test('SMTP on (fake test transport): the test email is sent; the password is never shown; off switch', async () => {
  const sent = [];
  notify._setTransport({ sendMail: async m => { sent.push(m); return { messageId: 'fake' }; } });
  Object.assign(process.env, { SMTP_HOST: 'smtp.test.invalid', SMTP_USER: 'mailer@example.org', SMTP_PASS: 'very-secret-smtp-pass' });
  try {
    const st = ok(await admin.get('/api/notify/email-status'));
    assert.deepEqual(st, { realEmail: true, server: 'smtp.test.invalid' });
    const res = await admin.post('/api/notify/test-email').send({ to: 'officer@example.org' });
    const r = ok(res);
    assert.equal(r.realEmail, true); assert.equal(r.status, 'SENT'); assert.equal(r.message, null);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'officer@example.org'); assert.equal(sent[0].subject, 'GoPay Liberia test email');
    assert.ok(!res.text.includes('very-secret-smtp-pass') && !JSON.stringify(st).includes('very-secret-smtp-pass'), 'no password');
    // A mail server that refuses: the button says so.
    notify._setTransport({ sendMail: async () => { throw new Error('535 authentication failed'); } });
    const bad = ok(await admin.post('/api/notify/test-email').send({ to: 'officer@example.org' }));
    assert.equal(bad.status, 'FAILED'); assert.match(bad.error, /535/);
  } finally { for (const k of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS']) delete process.env[k]; }
  process.env.EMAIL_TEST_ENABLED = 'false';
  try {
    assert.equal((await admin.get('/api/notify/email-status')).status, 404);
    assert.equal((await admin.post('/api/notify/test-email').send({ to: 'officer@example.org' })).status, 404);
  } finally { delete process.env.EMAIL_TEST_ENABLED; }
});
