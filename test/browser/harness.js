// Browser test harness (Playwright). Starts its own copy of GoPay on BROWSER_TEST_PORT (default 3002) against the
// throwaway database in TEST_DATABASE_URL (wiped and seeded with the demo data), in mock mode with every phone feature on.
// It never touches the practice app (3001), the live app (3000) or their databases.
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const path = require('node:path');
const assert = require('node:assert/strict');
const { Pool } = require('pg');

const ROOT = path.join(__dirname, '..', '..');
const PORT = Number(process.env.BROWSER_TEST_PORT || 3002);
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'browser-password-1';
const PIN = String(crypto.randomInt(1000, 10000));   // made up for this run only
const A = '231555000001';   // Fatu Kamara, has money
const B = '231555000002';   // Musu Flomo, too little money

function env(extra = {}) {
  const e = { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL, PORT: String(PORT), JWT_SECRET: 'browser-secret', DEMO_PASSWORD: PASSWORD,
    MOJALOOP_MODE: 'mock', MOCK_LATENCY_MS: '0', SYNC_EXECUTION: 'true', USSD_ENABLED: 'true', USSD_DEMO_PIN: PIN, PAY_CODES_ENABLED: 'true',
    PHONE_SIMULATOR_ENABLED: 'true', OFFICIAL_RECEIPTS_ENABLED: 'true', RECEIPT_VERIFY_ENABLED: 'true', PUBLIC_BASE_URL: BASE, ...extra };
  for (const k of ['SMTP_HOST', 'USSD_SHORT_CODE', 'SMS_PROVIDER', 'EMAIL_PROVIDER', 'USSD_PROVIDER', 'PHYSICAL_DEVICE_MAP', 'DEVICE_MODE_ENABLED', 'PWA_ENABLED', 'DEMO_DEVICES_ENABLED'])
    if (!(k in extra)) delete e[k];
  // MOBILE_DEVICE_MODE is on unless false: the older tests check the earlier behaviour, test/browser/mobile.browser.js turns it on.
  e.MOBILE_DEVICE_MODE = extra.MOBILE_DEVICE_MODE || 'false';
  // LANDING_PAGE_ENABLED is on unless false: the older tests open the portal at "/", test/browser/landing.browser.js turns it on.
  e.LANDING_PAGE_ENABLED = extra.LANDING_PAGE_ENABLED || 'false';
  return e;
}

async function resetDb(extra) {
  const p = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: env(extra), stdio: 'pipe' });
}

// Start the app and wait until it answers.
async function startApp(extra = {}) {
  const child = spawn(process.execPath, [path.join(ROOT, 'src/server.js')], { env: env(extra), cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`${BASE}/api/public/config`); if (r.ok) return { child, log: () => log }; } catch { /* not up yet */ }
    if (child.exitCode !== null) throw new Error(`app stopped: ${log}`);
    await new Promise(r => setTimeout(r, 150));
  }
  child.kill();
  throw new Error(`app did not start: ${log}`);
}
async function stopApp(app) {
  if (!app || app.child.exitCode !== null) return;
  const done = new Promise(r => app.child.once('exit', r));
  app.child.kill();
  await done;
}

// A signed-in portal session (cookie), for issuing bills through the same API the portal uses.
async function login(username = 'lra.revenue') {
  const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: PASSWORD }) });
  assert.equal(r.status, 200, await r.text());
  const cookie = r.headers.get('set-cookie').split(';')[0];
  return async (method, url, body) => {
    const x = await fetch(`${BASE}${url}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const t = await x.text();
    let b = null; try { b = JSON.parse(t); } catch { b = t; }
    return { status: x.status, body: b };
  };
}

// Issue a bill for a demo SIM (and email), as a revenue officer does in the portal.
async function issueBill(api, { msisdn = A, email = null, amount = '15.00', code = 'BIZ-REG', name = 'Browser Test' } = {}) {
  const svc = (await api('GET', '/api/p2g/services')).body.find(s => s.code === code);
  const r = await api('POST', '/api/p2g/obligations', { serviceId: svc.id, taxpayerName: name, amountDue: amount, citizenMsisdn: msisdn, ...(email ? { citizenEmail: email } : {}) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

async function db(sql, params) {
  const p = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  try { return (await p.query(sql, params)).rows; } finally { await p.end(); }
}
// Wait for a condition that the app reaches on its own (the notifier runs every 3 seconds).
async function until(fn, ms = 15000, what = 'condition') {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await new Promise(r => setTimeout(r, 250)); }
  throw new Error(`timed out waiting for ${what}`);
}
async function billState(reference) {
  const [o] = await db('SELECT status, transfer_id FROM payment_obligation WHERE reference=$1', [reference]);
  const split = o && o.transfer_id ? (await db('SELECT * FROM split_record WHERE transfer_id=$1', [o.transfer_id]))[0] : null;
  return { status: o && o.status, split };
}

// Browser errors are collected so each test can check there were none.
function watch(page) {
  const errors = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource: the server responded with a status of (400|401|403|404|409|422|429)/.test(m.text())) errors.push(`console: ${m.text()}`); });
  return errors;
}

module.exports = { ROOT, PORT, BASE, PIN, A, B, PASSWORD, env, resetDb, startApp, stopApp, login, issueBill, db, until, billState, watch };
