// End-to-end run of the official demo order (D-01 .. D-08) against the mock hub.
// Needs TEST_DATABASE_URL pointing at a throwaway database (it is wiped).
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const test = require('node:test');
const assert = require('node:assert/strict');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('e2e skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
Object.assign(process.env, { DATABASE_URL: DB, JWT_SECRET: 'e2e-secret', DEMO_PASSWORD: 'e2e-password-1', MOJALOOP_MODE: 'mock',
  SYNC_EXECUTION: 'true', MOCK_LATENCY_MS: '0' });

const request = require('supertest');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..');
const data = f => fs.readFileSync(path.join(ROOT, 'data', f));
let app, db;

test.before(async () => {
  const p = new Pool({ connectionString: DB });
  await p.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await p.end();
  execFileSync('node', [path.join(ROOT, 'scripts/seed.js')], { env: process.env, stdio: 'pipe' });
  db = require('../src/db');
  app = require('../src/app').buildApp();
});
test.after(async () => { await db.pool.end(); });

async function login(username) {
  const agent = request.agent(app);
  const r = await agent.post('/api/auth/login').send({ username, password: 'e2e-password-1' });
  assert.equal(r.status, 200, r.text);
  return agent;
}
const ok = (r, code = 200) => { assert.equal(r.status, code, r.text); return r.body; };

const S = {};
// G2P-05: an upload creates the batch with status UPLOADED; validation is a separate step.
const thenValidate = async (agent, req) => {
  const res = await req;
  if (res.status !== 201) return res;   // a refused upload (for example a mapping request) is passed back as is
  const up = res.body;
  assert.equal(up.status, 'UPLOADED');
  return { status: 201, text: '', body: ok(await agent.post(`/api/g2p/batches/${up.id}/validate`)) };
};

test('D-01 register an agency and its maker and checker', async () => {
  const admin = await login('admin');
  S.admin = admin;
  const a = ok(await admin.post('/api/admin/agencies').send({ name: 'Ministry of Education', code: 'MOE', contactPerson: 'Grace', currencies: ['USD', 'LRD'],
    payerDfspId: 'gov-payer-dfsp', fundingAccount: 'MOF-PAYROLL' }), 201);
  assert.equal(a.status, 'ACTIVE');
  S.agency = a;
  const b = ok(await admin.post('/api/admin/agencies').send({ name: 'Other Agency', code: 'OTH', contactPerson: 'X', currencies: ['USD'],
    payerDfspId: 'gov-payer-dfsp', fundingAccount: 'MOF-PAYROLL' }), 201);
  for (const [u, role, ag] of [['moe.maker', 'MAKER', a.id], ['moe.checker', 'CHECKER', a.id], ['oth.maker', 'MAKER', b.id]])
    ok(await admin.post('/api/admin/users').send({ username: u, fullName: u, password: 'e2e-password-1', role, agencyId: ag }), 201);
  S.maker = await login('moe.maker');
  S.checker = await login('moe.checker');
  // Maker cannot reach admin functions (G2P-02)
  assert.equal((await S.maker.post('/api/admin/agencies').send({})).status, 403);
});

const upload = (agent, file, fields) => {
  let r = agent.post('/api/g2p/batches').attach('file', data(file), file);
  for (const [k, v] of Object.entries(fields)) r = r.field(k, String(v));
  return thenValidate(agent, r);
};

test('G2P-05 a new batch shows Uploaded first; only the maker validates it', async () => {
  const up = ok(await S.maker.post('/api/g2p/batches').attach('file', data('payroll-nov-2026-corrected.csv'), 'payroll-nov-2026-corrected.csv')
    .field('programme', 'Teachers').field('period', '2026-11').field('controlCount', '16').field('controlTotalUSD', '2390.50'), 201);
  assert.equal(up.status, 'UPLOADED');
  assert.equal(up.validation_summary.rowCount, 16);
  assert.equal(ok(await S.maker.get(`/api/g2p/batches/${up.id}/records`)).length, 0);   // nothing checked yet
  assert.equal((await S.maker.post(`/api/g2p/batches/${up.id}/submit`)).status, 409);
  assert.equal((await S.checker.post(`/api/g2p/batches/${up.id}/validate`)).status, 403);
  const v = ok(await S.maker.post(`/api/g2p/batches/${up.id}/validate`));
  assert.equal(v.status, 'VALIDATED');
  const audit = ok(await S.maker.get(`/api/g2p/batches/${up.id}/audit`));
  assert.deepEqual(audit.map(a => a.action).slice(0, 2), ['UPLOADED', 'VALIDATED']);
});

test('D-02 bad file: every seeded error is reported on its row; corrected file validates', async () => {
  const bad = ok(await upload(S.maker, 'payroll-nov-2026-BAD.csv', { programme: 'Teachers', period: '2026-11', controlCount: 16, controlTotalUSD: '1863.75' }), 201);
  assert.equal(bad.status, 'VALIDATION_ERRORS');
  const recs = ok(await S.maker.get(`/api/g2p/batches/${bad.id}/records`));
  const errRows = recs.filter(r => r.status === 'REJECTED_AT_VALIDATION').map(r => r.row_no).sort((a, b) => a - b);
  assert.deepEqual(errRows, [2, 4, 6, 8, 9, 10, 11]);
  // Cannot submit until errors are excluded
  assert.equal((await S.maker.post(`/api/g2p/batches/${bad.id}/submit`)).status, 409);

  // Control total mismatch is reported at file level
  const mismatch = ok(await upload(S.maker, 'payroll-nov-2026-corrected.csv', { programme: 'Teachers', period: '2026-11', controlCount: 16, controlTotalUSD: '9999.00' }), 201);
  assert.match(mismatch.validation_summary.fileErrors.join(), /control total/);

  const good = ok(await upload(S.maker, 'payroll-nov-2026-corrected.csv', { programme: 'Teachers', period: '2026-11', controlCount: 16, controlTotalUSD: '2390.50' }), 201);
  assert.equal(good.status, 'VALIDATED');
  // Validation runs once: a second request is refused.
  assert.equal((await S.maker.post(`/api/g2p/batches/${good.id}/validate`)).status, 409);
  S.batch = good.id;
});

test('G2P-03 another agency cannot see the batch', async () => {
  const other = await login('oth.maker');
  assert.equal((await other.get(`/api/g2p/batches/${S.batch}`)).status, 404);
  assert.ok(!(ok(await other.get('/api/g2p/batches')).some(b => b.id === S.batch)));
});

test('D-03 maker-checker approval, execution, dashboard, notifications', async () => {
  ok(await S.maker.post(`/api/g2p/batches/${S.batch}/submit`));
  // Maker cannot approve
  assert.equal((await S.maker.post(`/api/g2p/batches/${S.batch}/approve`)).status, 403);
  const done = ok(await S.checker.post(`/api/g2p/batches/${S.batch}/approve`));
  assert.equal(done.result.status, 'EXECUTING');
  const b = ok(await S.checker.get(`/api/g2p/batches/${S.batch}`));
  assert.equal(b.status, 'PARTIALLY_COMPLETED');
  const recs = ok(await S.checker.get(`/api/g2p/batches/${S.batch}/records`));
  const byRow = Object.fromEntries(recs.map(r => [r.row_no, r]));
  assert.equal(recs.filter(r => r.status === 'COMPLETED').length, 12);
  assert.equal(byRow[13].error_code, '3204');            // G2P-E1 unregistered
  assert.equal(byRow[14].error_code, '5101');            // G2P-E3 payee rejects
  assert.equal(byRow[15].error_code, '3303');            // G2P-E3 timeout
  assert.equal(byRow[16].error_code, 'APP-DFSP-MISMATCH');
  for (const r of recs.filter(x => x.status === 'FAILED')) assert.ok(r.error_reason.length > 10);
  // Dashboard totals equal the records (G2P-12)
  const total = recs.filter(r => r.status === 'COMPLETED').reduce((s, r) => s + Number(r.amount), 0);
  assert.equal(Number(b.dashboard.byStatus.COMPLETED.value.USD).toFixed(2), total.toFixed(2));
  // Notifications at each payee DFSP (G2P-13)
  const n = ok(await S.checker.get(`/api/g2p/batches/${S.batch}/notifications`));
  assert.equal(n.length, 12);
  assert.deepEqual([...new Set(n.map(x => x.dfsp_id))].sort(), ['bank-b', 'wallet-a']);
  assert.match(n[0].message, /Ministry of Education/);
});

test('D-03 batch larger than available funds is held (G2P-E2)', async () => {
  const big = ok(await upload(S.maker, 'pension-arrears-OVER-LIMIT.csv', { programme: 'Pension arrears', period: '2026-11', controlCount: 10, controlTotalUSD: '25000.00' }), 201);
  ok(await S.maker.post(`/api/g2p/batches/${big.id}/submit`));
  const r = ok(await S.checker.post(`/api/g2p/batches/${big.id}/approve`));
  assert.equal(r.status, 'HELD_INSUFFICIENT_FUNDS');
  assert.match(r.status_message, /short by/);
  const recs = ok(await S.checker.get(`/api/g2p/batches/${big.id}/records`));
  assert.ok(recs.every(x => x.status === 'VALIDATED'));
});

test('D-04 report, reconciliation, settlement summary, audit, resubmission', async () => {
  const csv = (await S.maker.get(`/api/g2p/batches/${S.batch}/report.csv`)).text;
  assert.equal(csv.trim().split('\n').length, 17);
  const pdf = await S.maker.get(`/api/g2p/batches/${S.batch}/report.pdf`).buffer(true).parse((res, cb) => { const c = []; res.on('data', d => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
  assert.equal(pdf.body.slice(0, 4).toString(), '%PDF');

  const rc = ok(await S.maker.get(`/api/g2p/batches/${S.batch}/reconciliation`));
  assert.equal(rc.matched, true, JSON.stringify(rc));
  assert.equal(rc.counts.submitted, rc.counts.completed + rc.counts.failed + rc.counts.rejectedAtValidation);

  const windows = ok(await S.maker.get('/api/admin/hub/windows'));
  const ss = ok(await S.maker.get(`/api/g2p/settlement-summary?windowId=${windows[0].id}`));
  assert.equal(ss.matched, true, JSON.stringify(ss));
  assert.equal(ss.lines.length, 2);

  const audit = ok(await S.maker.get(`/api/g2p/batches/${S.batch}/audit`));
  assert.deepEqual(audit.map(a => a.action).slice(0, 5), ['UPLOADED', 'VALIDATED', 'SUBMITTED', 'APPROVED', 'EXECUTION_STARTED']);
  await assert.rejects(db.query("UPDATE audit_log SET actor='x'"), /insert-only/);

  // Resubmit corrected failed records as a linked batch: the unregistered person now has a valid number.
  const failed = (await S.maker.get(`/api/g2p/batches/${S.batch}/failed.csv`)).text.trim().split('\n');
  assert.equal(failed.length, 5);
  const fixed = 'row_no,beneficiary_name,beneficiary_id,id_type,id_value,payee_dfsp_id,amount,currency,description\n'
    + '1,Unregistered Person,EMP-1013,MSISDN,231770000045,wallet-a,90.00,USD,November 2026 salary\n'
    + '2,Wrong Dfsp Person,EMP-1016,MSISDN,231770000016,wallet-a,101.00,USD,November 2026 salary\n'
    + '3,Amara Kollie,EMP-1001,MSISDN,231770000001,wallet-a,127.25,USD,already paid\n';
  const re = ok(await thenValidate(S.maker, S.maker.post('/api/g2p/batches').attach('file', Buffer.from(fixed), 'fix.csv')
    .field('programme', 'Teachers resubmission').field('period', '2026-11').field('controlCount', '3').field('controlTotalUSD', '318.25')
    .field('parentBatchId', String(S.batch))), 201);
  const rr = ok(await S.maker.get(`/api/g2p/batches/${re.id}/records`));
  assert.match(rr.find(r => r.beneficiary_id === 'EMP-1001').validation_errors.join(), /already paid/);
  ok(await S.maker.post(`/api/g2p/batches/${re.id}/exclude-invalid`));
  ok(await S.maker.post(`/api/g2p/batches/${re.id}/submit`));
  ok(await S.checker.post(`/api/g2p/batches/${re.id}/approve`));
  const after = ok(await S.maker.get(`/api/g2p/batches/${re.id}/records`));
  assert.equal(after.filter(r => r.status === 'COMPLETED').length, 2);
  assert.equal(ok(await S.maker.get(`/api/g2p/batches/${re.id}`)).parent_batch_id, S.batch);
  // Original successful records untouched
  const orig = ok(await S.maker.get(`/api/g2p/batches/${S.batch}/records`));
  assert.equal(orig.filter(r => r.status === 'COMPLETED').length, 12);
});

test('G2P-B1 non-template payroll export is mapped and processed', async () => {
  const mapping = { beneficiary_name: 'Employee Name', beneficiary_id: 'EmpNo', id_type: 'ID Kind', id_value: 'Mobile', payee_dfsp_id: 'Bank/Wallet',
    amount: 'Net Pay', currency: 'Curr', description: 'Narration', row_no: null };
  const first = await upload(S.maker, 'ifmis-export-nov-2026.csv', { programme: 'IFMIS', period: '2026-11', controlCount: 6, controlTotalUSD: '1395.00' });
  assert.equal(first.body.code, 'MAPPING');
  const b = ok(await upload(S.maker, 'ifmis-export-nov-2026.csv', { programme: 'IFMIS', period: '2026-11', controlCount: 6, controlTotalUSD: '1395.00', mapping: JSON.stringify(mapping) }), 201);
  assert.equal(b.status, 'VALIDATED');
});

// ---------------- UC-2 ----------------
test('D-05 configure agency, services, fees and both split rules', async () => {
  const admin = S.admin;
  const lra = ok(await admin.post('/api/admin/agencies').send({ name: 'Revenue Authority', code: 'LRA', contactPerson: 'Prince', currencies: ['USD', 'LRD'],
    payerDfspId: 'agency-dfsp', fundingAccount: 'LRA-COLLECTIONS', collectionDfspId: 'agency-dfsp' }), 201);
  ok(await admin.post('/api/admin/users').send({ username: 'lra.rev', fullName: 'Rev', password: 'e2e-password-1', role: 'REVENUE_ADMIN', agencyId: lra.id }), 201);
  const rev = await login('lra.rev');
  S.rev = rev; S.lra = lra;
  ok(await rev.post('/api/p2g/aliases').send({ alias: 'LRA-DOM', paymentType: 'DOMESTIC' }), 201);
  ok(await rev.post('/api/p2g/aliases').send({ alias: 'LRA-CUS', paymentType: 'CUSTOMS' }), 201);
  const customs = ok(await rev.post('/api/p2g/services').send({ code: 'CUS-DUTY', name: 'Customs duty', paymentType: 'CUSTOMS', currency: 'USD', feeMode: 'VARIABLE' }), 201);
  const lic = ok(await rev.post('/api/p2g/services').send({ code: 'DL', name: 'Driver licence', paymentType: 'DOMESTIC', currency: 'LRD', feeMode: 'FIXED', fixedAmount: '2500.00' }), 201);
  S.customs = customs; S.lic = lic;
  const parties = (a, b) => [{ party: 'AGENCY', ...a, account: 'LRA-REVENUE-01', dfsp: 'agency-dfsp', priority: 1 },
    { party: 'PARTNER', ...b, account: 'PARTNER-TECH-01', dfsp: 'bank-b', priority: 2 }];
  const t = { treasuryAccount: 'TREASURY-CONSOLIDATED-01', treasuryDfsp: 'bank-b', effectiveFrom: new Date(Date.now() - 60000).toISOString() };
  ok(await rev.post(`/api/p2g/services/${customs.id}/rules`).send({ parties: parties({ type: 'PERCENT', value: '10' }, { type: 'PERCENT', value: '2' }),
    hubFee: { type: 'PERCENT', value: '0.5' }, dfspFee: { type: 'FLAT', value: '0.50' }, ...t }), 201);
  ok(await rev.post(`/api/p2g/services/${lic.id}/rules`).send({ parties: parties({ type: 'PERCENT', value: '15' }, { type: 'FLAT', value: '100.00' }),
    hubFee: { type: 'FLAT', value: '10.00' }, dfspFee: { type: 'PERCENT', value: '1' }, ...t }), 201);
  S.ref1 = ok(await rev.post('/api/p2g/obligations').send({ serviceId: customs.id, taxpayerName: 'Kpoto Trading', amountDue: '48.75', reference: 'CUS-0001' }), 201).reference;
  S.ref2 = ok(await rev.post('/api/p2g/obligations').send({ serviceId: lic.id, taxpayerName: 'Emmanuel Johnson', reference: 'DOM-0001' }), 201).reference;
  S.ref3 = ok(await rev.post('/api/p2g/obligations').send({ serviceId: lic.id, taxpayerName: 'Hawa M', reference: 'DOM-0002' }), 201).reference;
});

test('P2G-E5 invalid split rule is refused with its reason', async () => {
  const r = await S.rev.post(`/api/p2g/services/${S.customs.id}/rules`).send({ parties: [
    { party: 'AGENCY', type: 'PERCENT', value: '100', account: 'a', dfsp: 'd', priority: 1 }, { party: 'PARTNER', type: 'PERCENT', value: '10', account: 'b', dfsp: 'd', priority: 2 }],
  hubFee: { type: 'FLAT', value: '0' }, dfspFee: { type: 'FLAT', value: '0' }, treasuryAccount: 'T', treasuryDfsp: 'd' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /110%/);
});

test('D-06 citizen at another DFSP pays a domestic and a customs reference; receipts and splits', async () => {
  const c = request(app);
  const look = ok(await c.post('/api/citizen/lookup').send({ alias: 'LRA-CUS', reference: S.ref1 }));
  assert.equal(look.taxpayerName, 'Kpoto Trading');
  assert.equal(look.amountDue, '48.75');
  assert.notEqual(look.payeeFsp, 'citizen-dfsp');
  const p1 = ok(await c.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-CUS', reference: S.ref1, amount: '48.75', currency: 'USD' }));
  assert.ok(p1.receipt.receipt_no);
  S.t1 = p1.transferId;
  const p2 = ok(await c.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-DOM', reference: S.ref2, amount: '2500.00', currency: 'LRD' }));
  const splits = ok(await S.rev.get('/api/p2g/splits')).rows;
  const s1 = splits.find(s => s.transfer_id === p1.transferId), s2 = splits.find(s => s.transfer_id === p2.transferId);
  assert.deepEqual([s1.agency_share, s1.partner_share, s1.net_government, s1.hub_fee, s1.dfsp_fee, s1.treasury_share], ['4.88', '0.98', '42.89', '0.21', '0.50', '42.18']);
  assert.deepEqual([s2.agency_share, s2.partner_share, s2.net_government, s2.hub_fee, s2.dfsp_fee, s2.treasury_share], ['375.00', '100.00', '2025.00', '10.00', '20.25', '1994.75']);
  const receipts = ok(await S.rev.get(`/api/p2g/obligations/${S.ref1}/receipts`));
  assert.deepEqual(receipts.map(r => r.party).sort(), ['AGENCY', 'CITIZEN']);
  const trace = ok(await S.rev.get(`/api/trace?q=${S.ref1}`));
  assert.equal(trace.switch.state, 'COMMITTED');
  assert.equal(trace.switch.extensions.paymentReference, S.ref1);   // P2G-05
});

test('D-07 P2G exceptions', async () => {
  const c = request(app);
  let r = await c.post('/api/citizen/lookup').send({ alias: 'LRA-DOM', reference: 'NOPE-123' });          // E1
  assert.equal(r.status, 422); assert.match(r.body.message, /not found/);
  r = await c.post('/api/citizen/lookup').send({ alias: 'LRA-DOM', reference: S.ref1 });                    // wrong payment type
  assert.equal(r.status, 422); assert.match(r.body.message, /payment type/);
  r = await c.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-CUS', reference: S.ref1, amount: '48.75', currency: 'USD' }); // E2
  assert.equal(r.status, 422); assert.match(r.body.message, /already been paid/);
  r = await c.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-DOM', reference: S.ref3, amount: '2000.00', currency: 'LRD' }); // E3
  assert.equal(r.status, 422); assert.match(r.body.message, /does not match/);
  // P2G-04: a domestic reference paid under the customs alias is refused before any transfer
  r = await c.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-CUS', reference: S.ref3, amount: '2500.00', currency: 'LRD' });
  assert.equal(r.status, 422); assert.match(r.body.message, /payment type/);
  r = await c.post('/api/citizen/pay').send({ msisdn: '231555000002', alias: 'LRA-DOM', reference: S.ref3, amount: '2500.00', currency: 'LRD' }); // E4 funds
  assert.equal(r.status, 422); assert.match(r.body.message, /enough money/);
  r = await c.post('/api/citizen/pay').send({ msisdn: '231555000003', alias: 'LRA-DOM', reference: S.ref3, amount: '2500.00', currency: 'LRD' }); // E4 failed transfer
  assert.equal(r.status, 422); assert.match(r.body.message, /timed out/);
  const ob = ok(await S.rev.get('/api/p2g/obligations')).find(o => o.reference === S.ref3);
  assert.equal(ob.status, 'UNPAID');
  assert.equal(ok(await S.rev.get('/api/p2g/splits')).rows.length, 2); // RS-05: no split for failures

  // RS-07 rule change: new version applies to later payments only
  ok(await S.rev.post(`/api/p2g/services/${S.lic.id}/rules`).send({ parties: [
    { party: 'AGENCY', type: 'PERCENT', value: '20', account: 'LRA-REVENUE-01', dfsp: 'agency-dfsp', priority: 1 },
    { party: 'PARTNER', type: 'FLAT', value: '100.00', account: 'PARTNER-TECH-01', dfsp: 'bank-b', priority: 2 }],
  hubFee: { type: 'FLAT', value: '10.00' }, dfspFee: { type: 'PERCENT', value: '1' }, treasuryAccount: 'TREASURY-CONSOLIDATED-01', treasuryDfsp: 'bank-b' }), 201);
  ok(await c.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-DOM', reference: S.ref3, amount: '2500.00', currency: 'LRD' }));
  const splits = ok(await S.rev.get('/api/p2g/splits')).rows.filter(s => s.currency === 'LRD');
  assert.deepEqual(splits.map(s => s.rule_version), [1, 2]);
  assert.deepEqual(splits.map(s => s.agency_share), ['375.00', '500.00']);
});

test('RS-B2 payment notice with a QR code (agency alias plus reference); a cancelled reference cannot be paid', async () => {
  const QRCode = require('qrcode');
  const ref = ok(await S.rev.post('/api/p2g/obligations').send({ serviceId: S.customs.id, taxpayerName: 'Notice Test Ltd', amountDue: '75.00', reference: 'CUS-QR01' }), 201).reference;
  const notice = await S.rev.get(`/api/p2g/obligations/${ref}/notice`);
  assert.equal(notice.status, 200);
  assert.match(notice.text, /Payment notice CUS-QR01/);
  assert.match(notice.text, /<svg[^>]*>/);
  assert.match(notice.text, /LRA-CUS/);
  const svg = await S.rev.get(`/api/p2g/obligations/${ref}/qr.svg`).buffer(true).parse((res, cb) => { let d = ''; res.on('data', c => { d += c; }); res.on('end', () => cb(null, d)); });
  assert.equal(svg.status, 200);
  assert.match(svg.headers['content-type'], /image\/svg\+xml/);
  // The QR holds exactly GOPAY:<alias>:<reference>: the same text drawn again gives the same picture.
  assert.equal(svg.body, await QRCode.toString('GOPAY:LRA-CUS:CUS-QR01', { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#001346', light: '#ffffff' } }));
  // Another agency's user cannot open it.
  assert.equal((await S.maker.get(`/api/p2g/obligations/${ref}/notice`)).status, 403);

  // Cancel: a reason is required; afterwards the citizen is refused and nothing is split.
  assert.equal((await S.rev.post(`/api/p2g/obligations/${ref}/cancel`).send({ reason: '' })).status, 400);
  const c = ok(await S.rev.post(`/api/p2g/obligations/${ref}/cancel`).send({ reason: 'Test reference, not for the demo' }));
  assert.equal(c.status, 'CANCELLED');
  const cit = request(app);
  const lk = await cit.post('/api/citizen/lookup').send({ alias: 'LRA-CUS', reference: ref });
  assert.equal(lk.status, 422);
  assert.match(lk.body.message, /cancelled/);
  const pay = await cit.post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-CUS', reference: ref, amount: '75.00', currency: 'USD' });
  assert.equal(pay.status, 422);
  const { rows: [{ n }] } = await db.query('SELECT COUNT(*)::int n FROM split_record WHERE reference=$1', [ref]);
  assert.equal(n, 0);
  assert.equal((await S.rev.post(`/api/p2g/obligations/${ref}/cancel`).send({ reason: 'again' })).status, 409);
  assert.equal((await S.rev.post(`/api/p2g/obligations/${S.ref1}/cancel`).send({ reason: 'paid one' })).status, 409);   // paid: refused
});

test('D-08 split, distribution and reconciliation reports; dashboard', async () => {
  const d = ok(await S.rev.get('/api/p2g/distribution'));
  for (const c of d.byCurrency) assert.equal(c.balanced, true);
  const usd = d.byCurrency.find(c => c.currency === 'USD');
  assert.equal(usd.parties[0].amount, '4.88');
  assert.ok(d.dfspFees.some(f => f.payerDfsp === 'citizen-dfsp'));
  const dash = ok(await S.rev.get('/api/p2g/dashboard'));
  assert.equal(dash.collected.find(c => c.currency === 'LRD').gross, '5000.00');
  let rc = ok(await S.rev.get('/api/p2g/reconciliation'));
  assert.equal(rc.matched, true, JSON.stringify(rc));
  ok(await S.rev.post('/api/p2g/mock/seed-mismatch').send({}));
  rc = ok(await S.rev.get('/api/p2g/reconciliation'));
  assert.equal(rc.matched, false);
  assert.equal(rc.differences.length, 1);
  assert.match(rc.differences[0].issue, /not recorded/);
  const csv = (await S.rev.get('/api/p2g/splits.csv')).text;
  assert.equal(csv.trim().split('\n').length, 4);
});

test('RS-B1 distribution transfers go through the switch and match RS-09', async () => {
  const from = new Date(Date.now() - 86400000).toISOString(), to = new Date(Date.now() + 86400000).toISOString();
  const r = ok(await S.rev.post('/api/p2g/distribution/execute').send({ from, to, currency: 'USD' }));
  assert.deepEqual(r.results.map(x => [x.party, x.amount, x.status]).sort(), [['AGENCY', '4.88', 'COMPLETED'], ['PARTNER', '0.98', 'COMPLETED'], ['TREASURY', '42.18', 'COMPLETED']]);
  assert.equal((await S.rev.post('/api/p2g/distribution/execute').send({ from, to, currency: 'USD' })).status, 409);
});

test('G2P-B4 API submission follows the same validation and approval flow', async () => {
  const r = ok(await S.maker.post('/api/g2p/api/batches').send({ programme: 'API grant', period: '2026-12', controlCount: 1, controlTotals: { USD: '50.00' },
    records: [{ row_no: 1, beneficiary_name: 'Ruth', beneficiary_id: 'G-1', id_type: 'MSISDN', id_value: '231880000050', payee_dfsp_id: 'bank-b', amount: '50.00', currency: 'USD' }] }), 201);
  assert.equal(r.status, 'VALIDATED');
  assert.equal((await S.checker.post(`/api/g2p/batches/${r.id}/approve`)).status, 409); // must be submitted first
});

// SKIP_LOAD_TEST=true leaves out this long run (the latest result is kept in docs/load-test-result.txt).
test('G2P-B3 5,000-record batch throughput', { skip: process.env.SKIP_LOAD_TEST === 'true' && 'SKIP_LOAD_TEST=true' }, async () => {
  const lines = ['row_no,beneficiary_name,beneficiary_id,id_type,id_value,payee_dfsp_id,amount,currency,description'];
  // Register 5,000 test wallets at the mock DFSPs.
  await db.query(`INSERT INTO mock_party (id_type,id_value,fsp_id,name)
                  SELECT 'MSISDN', '2319' || lpad(g::text, 8, '0'), CASE WHEN g % 2 = 0 THEN 'wallet-a' ELSE 'bank-b' END, 'Load ' || g
                    FROM generate_series(1,5000) g ON CONFLICT DO NOTHING`);
  for (let i = 1; i <= 5000; i++) lines.push(`${i},Load ${i},L-${i},MSISDN,2319${String(i).padStart(8, '0')},${i % 2 === 0 ? 'wallet-a' : 'bank-b'},1.00,USD,Load test`);
  const t0 = Date.now();
  const b = ok(await thenValidate(S.maker, S.maker.post('/api/g2p/batches').attach('file', Buffer.from(lines.join('\n')), 'load.csv')
    .field('programme', 'Load test').field('period', '2026-12').field('controlCount', '5000').field('controlTotalUSD', '5000.00')), 201);
  const tValidate = Date.now() - t0;
  ok(await S.maker.post(`/api/g2p/batches/${b.id}/submit`));
  const t1 = Date.now();
  ok(await S.checker.post(`/api/g2p/batches/${b.id}/approve`));
  const tExec = Date.now() - t1;
  const fin = ok(await S.checker.get(`/api/g2p/batches/${b.id}`));
  assert.equal(fin.status, 'COMPLETED');
  const line = `G2P-B3: 5,000 records validated in ${(tValidate / 1000).toFixed(1)} s and executed in ${(tExec / 1000).toFixed(1)} s (${Math.round(5000 / (tExec / 1000))} payments/s, mock hub)`;
  console.log(line);
  fs.writeFileSync(path.join(ROOT, 'docs', 'load-test-result.txt'), `${line}\nRun at ${new Date().toISOString()}\n`);
});

test('a signed-in user changes their own password', async () => {
  const anon = request(app);
  ok(await anon.post('/api/auth/password').send({ currentPassword: 'x', newPassword: 'y' }), 401);
  const a = await login('admin');
  const send = body => a.post('/api/auth/password').send(body);
  assert.match(ok(await send({ currentPassword: 'wrong-password', newPassword: 'brand-new-pass-1' }), 400).error, /current password is not correct/);
  assert.match(ok(await send({ currentPassword: 'e2e-password-1', newPassword: 'short' }), 400).error, /at least 10/);
  assert.match(ok(await send({ currentPassword: 'e2e-password-1', newPassword: 'e2e-password-1' }), 400).error, /different/);
  ok(await send({ currentPassword: 'e2e-password-1', newPassword: 'brand-new-pass-1' }));
  ok(await request(app).post('/api/auth/login').send({ username: 'admin', password: 'e2e-password-1' }), 401);
  ok(await request(app).post('/api/auth/login').send({ username: 'admin', password: 'brand-new-pass-1' }));
  const { rows } = await db.query("SELECT actor FROM audit_log WHERE action = 'PASSWORD_CHANGED'");
  assert.deepEqual(rows.map(r => r.actor), ['admin']);
  // Put it back so other runs keep working
  const b = request.agent(app);
  ok(await b.post('/api/auth/login').send({ username: 'admin', password: 'brand-new-pass-1' }));
  ok(await b.post('/api/auth/password').send({ currentPassword: 'brand-new-pass-1', newPassword: 'e2e-password-1' }));
});

test('RS-07 customs rule version 2 (treasury only, 100%) applies only to payments committed after it', async () => {
  const before = ok(await S.rev.get('/api/p2g/splits')).rows.find(s => s.transfer_id === S.t1);
  assert.equal(before.rule_version, 1);
  const v2 = ok(await S.rev.post(`/api/p2g/services/${S.customs.id}/rules`).send({ parties: [
    { party: 'AGENCY', type: 'PERCENT', value: '0', account: 'LRA-REVENUE-01', dfsp: 'agency-dfsp', priority: 1 },
    { party: 'PARTNER', type: 'PERCENT', value: '0', account: 'PARTNER-TECH-01', dfsp: 'bank-b', priority: 2 }],
  hubFee: { type: 'PERCENT', value: '0' }, dfspFee: { type: 'PERCENT', value: '0' }, treasuryAccount: 'TREASURY-CONSOLIDATED-01', treasuryDfsp: 'bank-b' }), 201);
  assert.equal(v2.version, 2);
  const ref = ok(await S.rev.post('/api/p2g/obligations').send({ serviceId: S.customs.id, taxpayerName: 'Port Importer Ltd', amountDue: '120.00', reference: 'CUS-T100' }), 201).reference;
  const p = ok(await request(app).post('/api/citizen/pay').send({ msisdn: '231555000001', alias: 'LRA-CUS', reference: ref, amount: '120.00', currency: 'USD' }));
  const splits = ok(await S.rev.get('/api/p2g/splits')).rows;
  const s = splits.find(x => x.transfer_id === p.transferId);
  assert.equal(s.rule_version, 2);
  assert.deepEqual([s.agency_share, s.partner_share, s.net_government, s.hub_fee, s.dfsp_fee, s.treasury_share], ['0.00', '0.00', '120.00', '0.00', '0.00', '120.00']);
  // The earlier customs payment keeps its version 1 split, unchanged
  const old = splits.find(x => x.transfer_id === S.t1);
  assert.equal(old.rule_version, 1);
  assert.deepEqual([old.agency_share, old.partner_share, old.hub_fee, old.dfsp_fee, old.treasury_share], ['4.88', '0.98', '0.21', '0.50', '42.18']);
});
