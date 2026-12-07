// Pivotal mode end to end, against a local stand-in for the Pivotal Connector API.
// The stand-in enforces the rules of the Pivotal API v1.0.3 specification: RS256 signatures over the exact
// body, fspiop-source equal to from.fspId, letters and digits only in idValue, canonical amounts, and the
// signed protected header (uri, method, date, nonce) on GET transferStatus. For P2G it calls this app's
// /pivotal-backend exactly as the Pivotal ThitsaWallet connector does.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('pivotal skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { Pool } = require('pg');

const ROOT = path.join(__dirname, '..');
const DFSPS = ['gov-payer-dfsp', 'citizen-dfsp', 'agency-dfsp'];
const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pivotal-keys-'));
const pivotalLogFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pivotal-log-')), 'pivotal.log');
const pub = {};
for (const f of DFSPS) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  fs.writeFileSync(path.join(keyDir, `${f}-privatekey.pem`), privateKey.export({ type: 'pkcs8', format: 'pem' }));
  pub[f] = publicKey;
}

// ---------- Stand-in for Pivotal ----------
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const newUlid = () => '0' + Array.from(crypto.randomBytes(25), b => B32[b % 32]).join('');
const DIRECTORY = {
  '231770000001': { fspId: 'wallet-a', displayName: 'Amara Kollie' },
  '231880000002': { fspId: 'bank-b', displayName: 'Joseph Togba' },
  '231770000003': { fspId: 'wallet-a', displayName: 'Fatu Sirleaf' },   // the file says bank-b
  '231880000004': { fspId: 'bank-b', displayName: 'Musu Kamara' },      // answers PENDING first
};
const AMOUNT_RE = /^(0|[1-9]\d{0,17})(\.\d{0,3}[1-9])?$/;
const ID_RE = /^[A-Za-z0-9]{4,125}$/;
const stats = { verified: 0, rejected: [], sent: [], silentRefusals: false };
const transfers = {};
const nonces = new Set();
let appBase;

const fail = (res, code, statusCode, text) => res.status(code).json({ statusCode, message: text, localeMessage: text, detailedDescription: text });

function verify(req, res) {
  const src = req.get('fspiop-source');
  const token = req.get('authorization');
  if (!src || !pub[src] || !token || token.startsWith('Bearer')) { stats.rejected.push('header'); fail(res, 401, '3105', 'Invalid signature'); return null; }
  try {
    const decoded = jwt.verify(token, pub[src], { algorithms: ['RS256'], complete: true });
    if (req.method === 'GET') {
      const h = decoded.header;
      if (h.uri !== req.path || h.method !== 'GET' || h.date !== req.get('date') || !h.nonce || nonces.has(h.nonce)) throw new Error('bad protected header');
      if (!/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(h.date)) throw new Error('bad date');
      nonces.add(h.nonce);
      assert.deepEqual(decoded.payload, {});
    } else {
      assert.deepEqual(decoded.payload, req.body);
    }
  } catch (e) { stats.rejected.push(e.message); fail(res, 401, '3105', 'Invalid signature'); return null; }
  stats.verified++;
  return src;
}

async function backend(dfsp, call, query, body) {
  const url = `${appBase}/pivotal-backend/${dfsp}/${call}${query ? '?' + new URLSearchParams(query) : ''}`;
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: r.status, body: await r.json() };
}
// How the connector reports a backend error to the payer.
const connectorError = (res, b) => fail(res, 500, b.statusCode === '3204' ? '3204' : '5000',
  `{statusCode:${b.statusCode},message:${b.message}}`);

const pivotal = express();
pivotal.use(express.json());
pivotal.post('/secured/sendmoney', async (req, res) => {
  const src = verify(req, res); if (!src) return;
  const b = req.body;
  stats.sent.push(b);
  if (b.from.fspId !== src) return fail(res, 403, '3105', 'fspiop-source must match from.fspId');
  if (!ID_RE.test(b.to.idValue) || !ID_RE.test(b.from.idValue)) return fail(res, 400, '3101', 'Malformed idValue');
  if (!AMOUNT_RE.test(b.amount)) return fail(res, 400, '3101', 'Amount is not canonical');
  if (!b.subScenario || !b.transactionType || !b.homeTransactionId) return fail(res, 400, '3102', 'Missing element');
  let party;
  if (b.to.fspId === 'agency-dfsp') {
    const r = await backend('agency-dfsp', 'find_user_quote', { mobile: b.to.idValue });
    if (r.status !== 200) { if (stats.silentRefusals) return; return connectorError(res, r.body); }   // like the live hub: no answer
    party = { idType: b.to.idType, idValue: b.to.idValue, fspId: 'agency-dfsp', displayName: r.body.displayName };
  } else {
    const d = DIRECTORY[b.to.idValue];
    if (!d) return fail(res, 500, '3204', 'Party not found');
    party = { idType: b.to.idType, idValue: b.to.idValue, ...d };
  }
  const id = newUlid();
  transfers[id] = { id, body: b, party, state: 'WAITING_FOR_PARTY_ACCEPTANCE' };
  res.json({ transferId: id, homeTransactionId: b.homeTransactionId, to: party, amount: b.amount, currency: b.currency,
    currentState: 'WAITING_FOR_PARTY_ACCEPTANCE' });
});
pivotal.put('/secured/sendmoney/:id', async (req, res) => {
  const src = verify(req, res); if (!src) return;
  const t = transfers[req.params.id];
  if (!t || t.body.from.fspId !== src) return fail(res, 404, '3208', 'Transfer not found');
  if ('acceptParty' in req.body) {
    // A transfer that waited too long at party confirmation is gone (test switch: stats.expireHeld)
    if (req.body.acceptParty && stats.expireHeld === t.id) { t.state = 'ABORTED'; return fail(res, 404, '3208', 'Transfer expired'); }
    if (!req.body.acceptParty) { t.state = 'ABORTED'; return res.json({ transferId: t.id, currentState: 'ABORTED' }); }
    if (t.party.fspId === 'agency-dfsp') {
      const r = await backend('agency-dfsp', 'calculate_fee', null, { mobile: t.body.to.idValue, amount: Number(req.body.amount) });
      if (r.status !== 200) { t.state = 'ABORTED'; if (stats.silentRefusals) return; return connectorError(res, r.body); }
    }
    t.state = 'WAITING_FOR_QUOTE_ACCEPTANCE';
    return res.json({ transferId: t.id, to: t.party, currentState: t.state });
  }
  if (req.body.acceptQuote) {
    if (t.body.from.idValue === '231555000002') { t.state = 'ABORTED'; return fail(res, 500, '4001', 'Payer FSP insufficient liquidity'); }
    // Like the live hub on 5 December: the transfer is stopped and no reason code is given.
    if (t.body.from.idValue === '231555000004') { t.state = 'ABORTED'; return res.json({ transferId: t.id, currentState: 'ABORTED' }); }
    if (t.party.fspId === 'agency-dfsp') {
      t.state = 'COMPLETED';  // committed at the switch, then the payee connector credits the backend
      await backend('agency-dfsp', 'credit_amount', null, { mobile: t.body.to.idValue, amount: Number(t.body.amount), mojaloopTransferId: t.id });
      return res.json({ transferId: t.id, currentState: 'COMPLETED' });
    }
    if (t.body.to.idValue === '231880000004') { t.state = 'PENDING'; t.pendingPolls = 2; return res.json({ transferId: t.id, currentState: 'PENDING' }); }
    t.state = 'COMPLETED';
    return res.json({ transferId: t.id, currentState: 'COMPLETED' });
  }
  fail(res, 400, '3100', 'Nothing to accept');
});
pivotal.get('/secured/transferStatus/:id', (req, res) => {
  const src = verify(req, res); if (!src) return;
  const t = transfers[req.params.id];
  if (!t || ![t.body.from.fspId, t.party.fspId].includes(src)) return fail(res, 404, '3208', 'TRANSFER_ID_NOT_FOUND');
  if (t.state === 'PENDING' && --t.pendingPolls <= 0) t.state = 'COMPLETED';
  res.json({ transferId: t.id, homeTransactionId: t.body.homeTransactionId, currentState: t.state, possibleDispute: false,
    amount: t.body.amount, currency: t.body.currency, initiatedTimestamp: new Date().toISOString(), errorInformation: null });
});

// ---------- App under test ----------
let app, db, pivotalServer, appServer, ml;
const S = {};

test.before(async () => {
  pivotalServer = http.createServer(pivotal).listen(0);
  Object.assign(process.env, {
    DATABASE_URL: DB, JWT_SECRET: 'pivotal-secret', DEMO_PASSWORD: 'pivotal-password-1', SYNC_EXECUTION: 'true',
    MOJALOOP_MODE: 'pivotal', PIVOTAL_URL: `http://127.0.0.1:${pivotalServer.address().port}`, PIVOTAL_KEY_DIR: keyDir,
    PIVOTAL_POLL_INTERVAL_MS: '10', PIVOTAL_TIMEOUT_MS: '3000', PIVOTAL_FUNDS_USD: '5000', PIVOTAL_FUNDS_LRD: '1000000',
    CITIZEN_DFSP_ID: 'citizen-dfsp', CITIZEN_DEMO_MSISDNS: '231555000001,231555000002',
    HUB_CENTRAL_LEDGER_ADMIN_URL: '', HUB_REPORTING_URL: '', HUB_CENTRAL_SETTLEMENT_URL: '',
    PIVOTAL_LOG_FILE: pivotalLogFile,
  });
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js'), '--demo'], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  ml = require('../src/mojaloop');
  app = require('../src/app').buildApp();
  appServer = http.createServer(app).listen(0);
  appBase = `http://127.0.0.1:${appServer.address().port}`;
});
test.after(async () => { pivotalServer.close(); appServer.close(); await db.pool.end(); });

async function login(username) {
  const agent = request.agent(app);
  const r = await agent.post('/api/auth/login').send({ username, password: 'pivotal-password-1' });
  assert.equal(r.status, 200, r.text);
  return agent;
}
const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };
// G2P-05: an upload creates the batch with status UPLOADED; validation is a separate step.
const thenValidate = async (agent, req) => {
  const res = await req;
  if (res.status !== 201) return res;   // a refused upload (for example a mapping request) is passed back as is
  const up = res.body;
  assert.equal(up.status, 'UPLOADED');
  return { status: 201, text: '', body: ok(await agent.post(`/api/g2p/batches/${up.id}/validate`)) };
};

test('connector: mode, ULID and UUID conversion, wire formats', () => {
  assert.equal(ml.mode, 'pivotal');
  for (let i = 0; i < 50; i++) { const u = newUlid(); assert.equal(ml.uuidToUlid(ml.ulidToUuid(u)), u); }
  assert.equal(ml.toInternalId('not-an-id'), null);
  assert.equal(ml.wireId('LRA-C-0001'), 'LRAC0001');
  assert.equal(ml.wireAmount('2500.00'), '2500');
  assert.equal(ml.wireAmount('48.70'), '48.7');
  assert.equal(ml.wireAmount('0.05'), '0.05');
});

test('G2P through Pivotal: signed sendmoney per record, DFSP check, unregistered party, pending then completed', async () => {
  const maker = await login('mof.maker');
  const checker = await login('mof.checker');
  const csv = ['row_no,beneficiary_name,beneficiary_id,id_type,id_value,payee_dfsp_id,amount,currency,description',
    '1,Amara Kollie,EMP-1,MSISDN,231770000001,wallet-a,100.00,USD,November 2026 salary',
    '2,Joseph Togba,EMP-2,MSISDN,231880000002,bank-b,50.50,USD,November 2026 salary',
    '3,Fatu Sirleaf,EMP-3,MSISDN,231770000003,bank-b,25.00,USD,November 2026 salary',
    '4,Not Registered,EMP-4,MSISDN,231770000099,wallet-a,10.00,USD,November 2026 salary',
    '5,Musu Kamara,EMP-5,MSISDN,231880000004,bank-b,75.25,USD,November 2026 salary'].join('\n');
  const b = ok(await thenValidate(maker, maker.post('/api/g2p/batches').attach('file', Buffer.from(csv), 'payroll.csv')
    .field('programme', 'Teachers').field('period', '2026-11').field('controlCount', '5').field('controlTotalUSD', '260.75')), 201);
  assert.equal(b.status, 'VALIDATED', JSON.stringify(b.validation_summary));
  ok(await maker.post(`/api/g2p/batches/${b.id}/submit`));
  ok(await checker.post(`/api/g2p/batches/${b.id}/approve`));

  const recs = ok(await checker.get(`/api/g2p/batches/${b.id}/records`));
  const row = n => recs.find(r => r.row_no === n);
  assert.equal(row(1).status, 'COMPLETED');
  assert.equal(row(1).resolved_name, 'Amara Kollie');
  assert.equal(row(2).status, 'COMPLETED');
  assert.equal(row(3).error_code, 'APP-DFSP-MISMATCH');
  assert.equal(row(4).error_code, '3204');
  assert.equal(row(5).status, 'COMPLETED', 'a PENDING transfer is confirmed through transferStatus');

  const sent = stats.sent.filter(s => s.subScenario === 'GOVERNMENT_TO_PERSON');
  assert.equal(sent.length, 5);
  assert.ok(sent.every(s => s.from.fspId === 'gov-payer-dfsp' && s.from.idValue === 'MOFPAYROLL' && s.transactionType === 'TRANSFER'));
  assert.equal(sent.find(s => s.to.idValue === '231770000001').amount, '100');
  assert.equal(sent.find(s => s.to.idValue === '231880000002').amount, '50.5');
  assert.equal(transfers[Object.keys(transfers).find(k => transfers[k].body.to.idValue === '231770000003')].state, 'ABORTED',
    'the mismatched party is declined before any quote');

  const notes = ok(await checker.get(`/api/g2p/batches/${b.id}/notifications`));
  assert.equal(notes.length, 3, 'G2P-13: one notification per paid beneficiary');
  assert.deepEqual([...new Set(notes.map(n => n.dfsp_id))].sort(), ['bank-b', 'wallet-a']);
  assert.match(notes[0].message, /Ministry of Finance/);
  const rc = ok(await maker.get(`/api/g2p/batches/${b.id}/reconciliation`));
  assert.equal(rc.matched, true, JSON.stringify(rc));
  const ss = ok(await maker.get('/api/g2p/settlement-summary?windowId=PIVOTAL'));
  assert.equal(ss.matched, true, JSON.stringify(ss));
  assert.deepEqual(ss.lines.map(l => [l.payeeDfsp, l.hubCount, l.hubValue]), [['bank-b', 2, '125.75'], ['wallet-a', 1, '100.00']]);
});

test('G2P-09 funds check uses PIVOTAL_FUNDS when the hub admin API is not available', async () => {
  const maker = await login('mof.maker');
  const checker = await login('mof.checker');
  const big = ok(await thenValidate(maker, maker.post('/api/g2p/batches').attach('file', fs.readFileSync(path.join(ROOT, 'data/pension-arrears-OVER-LIMIT.csv')), 'big.csv')
    .field('programme', 'Pension arrears').field('period', '2026-11').field('controlCount', '10').field('controlTotalUSD', '25000.00')), 201);
  ok(await maker.post(`/api/g2p/batches/${big.id}/submit`));
  const r = ok(await checker.post(`/api/g2p/batches/${big.id}/approve`));
  assert.equal(r.status, 'HELD_INSUFFICIENT_FUNDS');
  // The approval screen says where the available figure comes from.
  const fc = ok(await checker.get(`/api/g2p/batches/${big.id}/funds`));
  assert.match(fc.lines[0].source, /PIVOTAL_FUNDS_USD setting .*Operation Portal: net debit cap minus current position/);
  assert.equal(fc.ok, false);
});

test('P2G through Pivotal: lookup, pay, receipt and split; then every exception', async () => {
  const c = request(app);
  const look = ok(await c.post('/api/citizen/lookup').send({ alias: 'LRA-CUS', reference: 'LRA-C-0001' }));
  assert.equal(look.taxpayerName, 'Kpoto Trading Inc.');
  assert.equal(look.amountDue, '48.75');
  const lookupSend = stats.sent.at(-1);
  assert.deepEqual([lookupSend.to.idValue, lookupSend.to.fspId, lookupSend.subScenario], ['LRACUSLRAC0001', 'agency-dfsp', 'PERSON_TO_GOVERNMENT']);
  // P2G-04: a domestic reference entered under the customs alias is refused by the agency's backend
  const wrongType = await c.post('/api/citizen/lookup').send({ alias: 'LRA-CUS', reference: 'LRA-D-0001' });
  assert.equal(wrongType.status, 422); assert.equal(wrongType.body.appCode, 'APP-REF-TYPE');
  let { rows: [o] } = await db.query("SELECT status FROM payment_obligation WHERE reference='LRA-C-0001'");
  assert.equal(o.status, 'UNPAID', 'a lookup never reserves the reference');
  // P2G-04 at the pay step too: refused at discovery, so no transfer is ever accepted or committed
  const acceptsBefore = Object.values(transfers).filter(t => t.state === 'COMPLETED').length;
  const wrongPay = await c.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-CUS', reference: 'LRA-D-0001', amount: '2500.00', currency: 'LRD' });
  assert.equal(wrongPay.status, 422); assert.equal(wrongPay.body.appCode, 'APP-REF-TYPE');
  assert.equal(Object.values(transfers).filter(t => t.state === 'COMPLETED').length, acceptsBefore, 'no transfer completed');
  ({ rows: [o] } = await db.query("SELECT status FROM payment_obligation WHERE reference='LRA-D-0001'"));
  assert.equal(o.status, 'UNPAID');

  const p1 = ok(await c.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-CUS', reference: 'LRA-C-0001', amount: '48.75', currency: 'USD' }));
  assert.ok(p1.receipt, 'citizen receipt issued');
  const { rows: [split] } = await db.query('SELECT * FROM split_record WHERE transfer_id=$1', [p1.transferId]);
  // Seeded customs rule: 100% to the treasury from the first install (mentors' correction)
  assert.deepEqual([split.agency_share, split.partner_share, split.net_government, split.hub_fee, split.dfsp_fee, split.treasury_share, split.rule_version],
    ['0.00', '0.00', '48.75', '0.00', '0.00', '48.75', 1]);
  // Worked example 1 is a domestic example: Business registration fee, seeded with v1 (launch rule) and v2 (worked example 1)
  const { rows: biz } = await db.query("SELECT r.version, r.parties FROM split_rule r JOIN service s ON s.id=r.service_id WHERE s.code='BIZ-REG' ORDER BY r.version");
  assert.deepEqual(biz.map(r => [r.version, r.parties[0].value]), [[1, '8'], [2, '10']]);
  const p3 = ok(await c.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-DOM', reference: 'LRA-D-0010', amount: '48.75', currency: 'USD' }));
  const { rows: [s3] } = await db.query('SELECT * FROM split_record WHERE transfer_id=$1', [p3.transferId]);
  assert.deepEqual([s3.agency_share, s3.partner_share, s3.net_government, s3.hub_fee, s3.dfsp_fee, s3.treasury_share, s3.rule_version],
    ['4.88', '0.98', '42.89', '0.21', '0.50', '42.18', 2]);

  const p2 = ok(await c.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-DOM', reference: 'LRA-D-0001', amount: '2500.00', currency: 'LRD' }));
  assert.ok(p2.receipt);
  assert.equal(stats.sent.at(-1).amount, '2500');

  let r = await c.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-CUS', reference: 'LRA-C-0001', amount: '48.75', currency: 'USD' });
  assert.equal(r.status, 422); assert.equal(r.body.appCode, 'APP-REF-PAID');
  r = await c.post('/api/citizen/lookup').send({ alias: 'LRA-DOM', reference: 'NOPE-123' });
  assert.equal(r.status, 422); assert.equal(r.body.errorCode, '3204');
  r = await c.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-CUS', reference: 'LRA-C-0002', amount: '100.00', currency: 'USD' });
  assert.equal(r.status, 422); assert.equal(r.body.appCode, 'APP-AMOUNT-MISMATCH');
  ({ rows: [o] } = await db.query("SELECT status FROM payment_obligation WHERE reference='LRA-C-0002'"));
  assert.equal(o.status, 'UNPAID', 'a refused quote does not reserve');

  const rev = await login('lra.revenue');
  const rc = ok(await rev.get('/api/p2g/reconciliation'));
  assert.ok(rc.lines.length >= 2, JSON.stringify(rc));
  assert.deepEqual(rc.differences, [], JSON.stringify(rc));
});

test('RS-04 official test set runs through the split engine line by line', async () => {
  const rev = await login('lra.revenue');
  const example = fs.readFileSync(path.join(ROOT, 'data', 'split test set example.csv'), 'utf8').trim().split('\n');
  const csv = [example[0] + ',service', ...example.slice(1).map(l => l + ','),
    'By service,2500.00,,,,,,,,,375.00,100.00,2025.00,10.00,20.25,1994.75,DL-FEE',
    'Wrong on purpose,48.75,percent,10,percent,2,percent,0.5,flat,0.50,4.87,,,,,,'].join('\n');
  const d = ok(await rev.post('/api/p2g/split-test').send({ csv }));
  const n0 = example.length - 1;   // rows in the example file (worked examples 1 and 2, customs treasury only, rounding)
  assert.equal(d.summary.total, n0 + 2);
  assert.equal(d.summary.unbalanced, 0);
  for (let i = 0; i <= n0; i++) assert.equal(d.rows[i].result, 'Match', JSON.stringify(d.rows[i]));   // example rows and the DL-FEE row
  assert.equal(d.rows[n0 + 1].result, 'Mismatch: A');
  assert.match(d.csv, /Customs USD 120.00/);
  assert.match(d.csv, /Worked example 1/);
  const { rows: [{ n }] } = await db.query('SELECT COUNT(*)::int n FROM split_record');
  assert.equal(n, 3, 'only the three real payments have split records: the test set stores nothing');
});

test('the citizen sees the agency reason even when the hub only times out (unknown, paid, wrong amount, wrong type)', async () => {
  const c = request(app);
  const { rows: [{ n: before }] } = await db.query("SELECT COUNT(*)::int n FROM pivotal_transfer WHERE state='COMPLETED'");
  stats.silentRefusals = true;
  try {
    let r = await c.post('/api/citizen/lookup').send({ alias: 'LRA-CUS', reference: 'LRA-C-9999' });
    assert.equal(r.status, 422); assert.match(r.body.message, /not found/);
    r = await c.post('/api/citizen/lookup').send({ alias: 'LRA-CUS', reference: 'LRA-C-0001' });
    assert.equal(r.status, 422); assert.match(r.body.message, /already been paid/);
    r = await c.post('/api/citizen/lookup').send({ alias: 'LRA-CUS', reference: 'LRA-D-0002' });
    assert.equal(r.status, 422); assert.match(r.body.message, /payment type/);
    r = await c.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-DOM', reference: 'LRA-D-0002', amount: '2499.00', currency: 'LRD' });
    assert.equal(r.status, 422); assert.match(r.body.message, /does not match/);
    assert.doesNotMatch(JSON.stringify(r.body), /timed out/);
  } finally { stats.silentRefusals = false; }
  const { rows: [o] } = await db.query("SELECT status, reserved_transfer_id FROM payment_obligation WHERE reference='LRA-D-0002'");
  assert.deepEqual([o.status, o.reserved_transfer_id], ['UNPAID', null]);
  const { rows: [{ n: after }] } = await db.query("SELECT COUNT(*)::int n FROM pivotal_transfer WHERE state='COMPLETED'");
  assert.ok(after <= before, 'no transfer completed');
});

test('payer DFSP on paid references: from the connector, from our citizen app, else "Via Mojaloop hub"', async () => {
  // 1. Started by our citizen app: the stand-in connector passes no payer, so the app's own DFSP is recorded.
  const { rows: [viaApp] } = await db.query("SELECT payer_dfsp_id FROM payment_obligation WHERE reference='LRA-C-0001'");
  assert.equal(viaApp.payer_dfsp_id, 'citizen-dfsp');
  const { rows: splits } = await db.query('SELECT payer_dfsp_id FROM split_record');
  assert.ok(splits.length && splits.every(s => s.payer_dfsp_id === 'citizen-dfsp'), JSON.stringify(splits));

  // Two more unpaid references, paid straight through the connector backend as another DFSP would.
  const { rows: refs } = await db.query(
    `SELECT o.reference, o.amount_due, al.alias FROM payment_obligation o JOIN agency_alias al ON al.agency_id=o.agency_id AND al.payment_type=o.payment_type
       JOIN agency a ON a.id=o.agency_id
      WHERE o.status='UNPAID' AND a.collection_dfsp_id='agency-dfsp' ORDER BY o.reference LIMIT 2`);
  assert.equal(refs.length, 2, 'two unpaid demo references');
  const wire = o => (o.alias + o.reference).replace(/[^A-Za-z0-9]/g, '');
  const credit = (o, headers) => fetch(`${appBase}/pivotal-backend/agency-dfsp/credit_amount`, { method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ mobile: wire(o), amount: Number(o.amount_due), mojaloopTransferId: newUlid() }) });

  // 1. The connector passes the payer in the fspiop-source header: that DFSP is recorded.
  assert.equal((await credit(refs[0], { 'fspiop-source': 'bank-b' })).status, 200);
  // 2. Nothing says who paid: stored as unknown, shown as "Via Mojaloop hub".
  assert.equal((await credit(refs[1], {})).status, 200);
  const { rows: got } = await db.query('SELECT reference, status, payer_dfsp_id FROM payment_obligation WHERE reference = ANY($1) ORDER BY reference',
    [refs.map(o => o.reference)]);
  assert.deepEqual(got.map(g => [g.status, g.payer_dfsp_id]), [['PAID', 'bank-b'], ['PAID', 'unknown']]);

  const rev = await login('lra.revenue');
  const d = ok(await rev.get('/api/p2g/distribution'));
  const payers = d.dfspFees.map(f => f.payerDfsp);
  assert.ok(payers.includes('bank-b') && payers.includes('citizen-dfsp') && payers.includes('Via Mojaloop hub'), JSON.stringify(payers));
  assert.ok(!payers.includes('unknown'));
  const csv = (await rev.get('/api/p2g/splits.csv')).text;
  assert.match(csv, /Via Mojaloop hub/); assert.doesNotMatch(csv, /unknown/);
});

test('every call to Pivotal carried a valid signature', () => {
  assert.deepEqual(stats.rejected, []);
  assert.ok(stats.verified > 15);
});

test('P2G-E4 the switch stops a transfer with no reason code: plain message, nothing blamed on the payee, never paid, no split', async () => {
  const rev = await login('lra.revenue');
  const dl = ok(await rev.get('/api/p2g/services')).find(s => s.payment_type === 'DOMESTIC' && s.fee_mode === 'FIXED');
  const ref = ok(await rev.post('/api/p2g/obligations').send({ serviceId: dl.id, taxpayerName: 'Hub Abort Test', reference: 'LRA-D-ABRT1' }), 201).reference;
  const { rows: [{ n: splitsBefore }] } = await db.query('SELECT COUNT(*)::int n FROM split_record');
  const r = await request(app).post('/api/citizen/pay').send({ msisdn: '231555000004', alias: 'LRA-DOM', reference: ref, amount: dl.fixed_amount, currency: dl.currency });
  assert.equal(r.status, 422);
  assert.equal(r.body.appCode, 'APP-HUB-ABORTED');
  assert.equal(r.body.message, 'The payment network did not accept this payment (for example, a limit was reached).');
  assert.doesNotMatch(r.body.message, /receiving bank|wallet/);
  // Pivotal does not tell the agency about a stopped transfer: the quote hold (5 minutes) lapses and the sweeper
  // puts the reference back to Unpaid. It is never Paid.
  const { rows: [o] } = await db.query("SELECT status, reserved_until > now() + interval '6 minutes' AS too_long FROM payment_obligation WHERE reference=$1", [ref]);
  assert.ok(['UNPAID', 'RESERVED'].includes(o.status), o.status);
  assert.ok(!o.too_long, 'the hold lapses within the reservation time');
  const { rows: [{ n: splitsAfter }] } = await db.query('SELECT COUNT(*)::int n FROM split_record');
  assert.equal(splitsAfter, splitsBefore);
});

test('CR-03 a failed citizen payment keeps the switch answer in the audit log (code, message, raw body)', async () => {
  const rev = await login('lra.revenue');
  const dl = ok(await rev.get('/api/p2g/services')).find(s => s.payment_type === 'DOMESTIC' && s.fee_mode === 'FIXED');
  const ref = ok(await rev.post('/api/p2g/obligations').send({ serviceId: dl.id, taxpayerName: 'Audit Test', reference: 'LRA-D-AUDT1' }), 201).reference;
  // The stand-in answers HTTP 500 { statusCode 4001, message ... } for this wallet when the quote is accepted
  const r = await request(app).post('/api/citizen/pay').send({ msisdn: '231555000002', alias: 'LRA-DOM', reference: ref, amount: dl.fixed_amount, currency: dl.currency });
  assert.equal(r.status, 422);
  const { rows } = await db.query("SELECT actor, details FROM audit_log WHERE action='CITIZEN_PAYMENT_FAILED' AND entity_id=$1", [ref]);
  assert.equal(rows.length, 1);
  const d = rows[0].details;
  assert.equal(d.errorCode, '4001');
  assert.match(d.errorDescription, /insufficient liquidity/);
  assert.equal(d.payer, '****0002');
  assert.equal(d.switchAnswer.httpStatus, 500);
  assert.match(d.switchAnswer.call, /^PUT \/secured\/sendmoney\//);
  assert.deepEqual(d.switchAnswer.body, { statusCode: '4001', message: 'Payer FSP insufficient liquidity',
    localeMessage: 'Payer FSP insufficient liquidity', detailedDescription: 'Payer FSP insufficient liquidity' });
  assert.ok(d.pivotalId, 'the Pivotal transfer id is kept so it can be looked up in the hub');
  // The no-reason case keeps the transfer state Pivotal reported
  const { rows: [ab] } = await db.query("SELECT details FROM audit_log WHERE action='CITIZEN_PAYMENT_FAILED' AND entity_id='LRA-D-ABRT1'");
  assert.equal(ab.details.errorCode, 'APP-HUB-ABORTED');
  assert.equal(ab.details.switchAnswer.body.currentState, 'ABORTED');
  assert.doesNotMatch(JSON.stringify(rows[0].details), /BEGIN|PRIVATE|signature/i);
});

test('P2G_SINGLE_TRANSFER: one Pivotal transfer per citizen payment; cancel declines it; expiry falls back to one fresh transfer', async () => {
  const config = require('../src/config');
  const wasSingle = config.pivotal.singleTransfer;
  config.pivotal.singleTransfer = true;
  try {
  const rev = await login('lra.revenue');
  const dl = ok(await rev.get('/api/p2g/services')).find(s => s.payment_type === 'DOMESTIC' && s.fee_mode === 'FIXED');
  const issue = async reference => ok(await rev.post('/api/p2g/obligations').send({ serviceId: dl.id, taxpayerName: 'Single Transfer Test', reference }), 201).reference;
  const c = request(app);
  const msisdn = '231555000001';
  const posts = ref => stats.sent.filter(b => b.to.idValue === ml.p2gWireId('LRA-DOM', ref)).length;
  const lookup = async ref => ok(await c.post('/api/citizen/lookup').send({ alias: 'LRA-DOM', reference: ref, msisdn }));
  const pay = (ref, holdId, amount = dl.fixed_amount) => c.post('/api/citizen/pay').send({ msisdn, alias: 'LRA-DOM', reference: ref, amount, currency: dl.currency, holdId });
  const status = async ref => (await db.query('SELECT status FROM payment_obligation WHERE reference=$1', [ref])).rows[0].status;

  // 1. One transfer per payment: "Find my bill" starts the citizen's own transfer, "Confirm and pay" completes that one.
  const one = await issue('LRA-D-ONE1');
  const bill = await lookup(one);
  assert.ok(bill.holdId, 'the bill carries the held transfer');
  assert.equal(bill.taxpayerName, 'Single Transfer Test');
  assert.equal(transfers[bill.holdId].state, 'WAITING_FOR_PARTY_ACCEPTANCE', 'held, not declined');
  assert.equal(transfers[bill.holdId].body.from.idValue, msisdn, 'started from the paying wallet');
  assert.equal(await status(one), 'UNPAID', 'holding the transfer does not reserve the reference');
  const paid = ok(await pay(one, bill.holdId));
  assert.ok(paid.receipt);
  assert.equal(paid.transferId, ml.toInternalId(bill.holdId), 'paid on the same transfer');
  assert.equal(transfers[bill.holdId].state, 'COMPLETED');
  assert.equal(posts(one), 1, 'exactly one sendmoney for the payment');
  assert.equal(Object.values(transfers).filter(t => t.body.to.idValue === ml.p2gWireId('LRA-DOM', one) && t.state === 'ABORTED').length, 0, 'no declined lookup');
  assert.equal(await status(one), 'PAID');
  const logged = fs.readFileSync(pivotalLogFile, 'utf8').split(/\r?\n/).filter(l => l.includes(one));
  assert.equal(logged.length, 2, logged.join('\n'));
  assert.ok(logged[0].includes(`transfer ${bill.holdId} started`) && logged[1].includes(`held transfer ${bill.holdId} accepted at "Confirm and pay": COMMITTED`));

  // 2. Cancel (or leaving the screen) declines the held transfer; nothing is reserved or paid.
  const cancel = await issue('LRA-D-CAN1');
  const held = (await lookup(cancel)).holdId;
  assert.deepEqual(ok(await c.post('/api/citizen/release').send({ holdId: held, msisdn })), { released: true });
  assert.equal(transfers[held].state, 'ABORTED');
  assert.deepEqual(ok(await c.post('/api/citizen/release').send({ holdId: held, msisdn })), { released: false }, 'declined once only');
  assert.equal(await status(cancel), 'UNPAID');
  assert.equal(posts(cancel), 1);

  // 3. The held transfer expired at the switch: one fresh transfer, no other retry.
  const exp = await issue('LRA-D-EXP1');
  const gone = (await lookup(exp)).holdId;
  stats.expireHeld = gone;
  const p3 = ok(await pay(exp, gone));
  stats.expireHeld = null;
  assert.notEqual(p3.transferId, ml.toInternalId(gone));
  assert.equal(posts(exp), 2, 'the held transfer and exactly one fresh transfer');
  assert.equal(await status(exp), 'PAID');
  // Not found at all (app restarted or held too long): also one fresh transfer.
  const lost = await issue('LRA-D-EXP2');
  await lookup(lost);
  const p4 = ok(await pay(lost, '01ZZZZZZZZZZZZZZZZZZZZZZZZ'));
  assert.ok(p4.receipt);
  assert.equal(posts(lost), 2);

  // The agency refuses the held transfer itself (here: paid in the meantime): that answer is final, no fresh transfer.
  const dup = await issue('LRA-D-DUP1');
  const h3 = (await lookup(dup)).holdId;
  await db.query("UPDATE payment_obligation SET status='PAID' WHERE reference=$1", [dup]);
  const r3 = await pay(dup, h3);
  assert.equal(r3.status, 422); assert.equal(r3.body.appCode, 'APP-REF-PAID');
  assert.equal(posts(dup), 1, 'no second transfer after the agency refused');

  // 4. Paying a different amount than the bill: the held transfer is declined and one fresh transfer carries the
  // new amount (here the agency refuses it, exactly as before).
  const diff = await issue('LRA-D-DIF1');
  const h4 = (await lookup(diff)).holdId;
  const r4 = await pay(diff, h4, '1.00');
  assert.equal(r4.status, 422); assert.equal(r4.body.appCode, 'APP-AMOUNT-MISMATCH');
  assert.equal(transfers[h4].state, 'ABORTED');
  assert.equal(posts(diff), 2);
  assert.equal(await status(diff), 'UNPAID');

  // 5. P2G_SINGLE_TRANSFER=false keeps the earlier flow: the lookup transfer is declined at once, then a second one pays.
  config.pivotal.singleTransfer = false;
  {
    const old = await issue('LRA-D-OLD1');
    const b5 = await lookup(old);
    assert.equal(b5.holdId, undefined);
    const p5 = ok(await pay(old, undefined));
    assert.ok(p5.receipt);
    assert.equal(posts(old), 2);
    assert.equal(Object.values(transfers).filter(t => t.body.to.idValue === ml.p2gWireId('LRA-DOM', old) && t.state === 'ABORTED').length, 1);
  }
  } finally { config.pivotal.singleTransfer = wasSingle; }
});

test('every [pivotal] line is appended to the pivotal log, with no keys, tokens or signatures', () => {
  const log = fs.readFileSync(pivotalLogFile, 'utf8').trim().split(/\r?\n/);
  assert.ok(log.length >= 2, 'the failed and the stopped payments above were logged');
  for (const line of log) assert.match(line, /^\d{4}-\d{2}-\d{2}T[\d:.]+Z \[pivotal\] /);
  assert.ok(log.some(l => /PUT \/secured\/sendmoney\/\w+ as citizen-dfsp: HTTP 500 .*insufficient liquidity/.test(l)));
  assert.ok(log.some(l => /ABORTED with no reason code/.test(l)));
  assert.doesNotMatch(log.join(' '), /BEGIN|PRIVATE|eyJ|Bearer [^\[]/);
  const { redact } = require('../src/mojaloop/pivotalLog');
  const jwtLike = ['eyJhbGciOiJSUzI1NiJ9', 'eyJhIjoxfQ', 'c2lnbmF0dXJl'].join('.');
  const dirty = `{"authorization":"${jwtLike}","signature":"abc","message":"ok"} token=xyz Bearer abc.def /pivotal-backend/team5/s3cr3t/find_user_quote`;
  const clean = redact(dirty);
  for (const bad of [jwtLike, '"abc"', 'xyz', 'abc.def', 's3cr3t']) assert.ok(!clean.includes(bad), `${bad} removed: ${clean}`);
  assert.match(clean, /"message":"ok"/);
  assert.match(clean, /\/pivotal-backend\/team5\/\[token removed\]\/find_user_quote/);
});
