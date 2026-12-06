// Seeds the portal administrator and the mock hub (participants, parties, positions).
//   node scripts/seed.js           -> base seed (admin + mock hub)
//   node scripts/seed.js --demo    -> also a demo G2P agency, a demo P2G agency, users, services, rules and references
// Passwords come from DEMO_PASSWORD (CR-04: nothing hard-coded).
const db = require('../src/db');
const { hashPassword } = require('../src/auth');

const PW = process.env.DEMO_PASSWORD;
if (!PW || PW.length < 10) { console.error('Set DEMO_PASSWORD (at least 10 characters) before seeding.'); process.exit(1); }

async function user(username, fullName, role, agencyId) {
  await db.query(`INSERT INTO app_user (agency_id, username, full_name, password_hash, role, created_by)
                  VALUES ($1,$2,$3,$4,$5,'seed') ON CONFLICT (username) DO NOTHING`, [agencyId, username, fullName, await hashPassword(PW), role]);
}

async function seedMockHub() {
  const positions = [
    ['gov-payer-dfsp', 'USD', '20000.00'], ['gov-payer-dfsp', 'LRD', '3000000.00'],
    ['wallet-a', 'USD', '50000.00'], ['wallet-a', 'LRD', '5000000.00'],
    ['bank-b', 'USD', '50000.00'], ['bank-b', 'LRD', '5000000.00'],
    ['citizen-dfsp', 'USD', '100000.00'], ['citizen-dfsp', 'LRD', '10000000.00'],
    ['agency-dfsp', 'USD', '100000.00'], ['agency-dfsp', 'LRD', '10000000.00'],
  ];
  for (const [f, c, n] of positions) await db.query(
    `INSERT INTO mock_position (fsp_id,currency,ndc) VALUES ($1,$2,$3) ON CONFLICT (fsp_id,currency) DO NOTHING`, [f, c, n]);

  const parties = [];
  const first = ['Amara', 'Joseph', 'Fatu', 'Musu', 'Emmanuel', 'Comfort', 'Varney', 'Hawa', 'Prince', 'Ruth', 'Momo', 'Esther'];
  const last = ['Kollie', 'Togba', 'Sirleaf', 'Kamara', 'Doe', 'Weah', 'Johnson', 'Flomo', 'Kpoto', 'Tarr', 'Gbeh', 'Massaquoi'];
  // Beneficiaries: 2317700000NN at wallet-a, 2318800000NN at bank-b (01..60)
  for (let i = 1; i <= 60; i++) {
    const n = String(i).padStart(2, '0');
    parties.push(['MSISDN', `2317700000${n}`, 'wallet-a', `${first[i % 12]} ${last[(i * 5) % 12]}`, null, null]);
    parties.push(['MSISDN', `2318800000${n}`, 'bank-b', `${first[(i + 3) % 12]} ${last[(i * 7) % 12]}`, null, null]);
  }
  parties.push(['MSISDN', '231770000099', 'wallet-a', 'Rejecting Wallet Holder', null, 'REJECT']);
  parties.push(['MSISDN', '231880000098', 'bank-b', 'Slow Bank Customer', null, 'TIMEOUT']);
  // Citizens paying government (payer side, with balances)
  parties.push(['MSISDN', '231555000001', 'citizen-dfsp', 'Fatu Kamara', { USD: '500.00', LRD: '50000.00' }, null]);
  parties.push(['MSISDN', '231555000002', 'citizen-dfsp', 'Musu Flomo', { USD: '5.00', LRD: '100.00' }, null]);
  parties.push(['MSISDN', '231555000003', 'citizen-dfsp', 'Varney Doe', { USD: '300.00', LRD: '30000.00' }, 'TIMEOUT']);
  // Practice wallet the simulated switch stops with no reason code (P2G-E4 as seen on the live hub).
  parties.push(['MSISDN', '231555000004', 'citizen-dfsp', 'Kebeh Tarr', { USD: '9000000.00', LRD: '9000000.00' }, 'HUB_ABORT']);
  // Accounts for government funding, revenue distribution (RS-B1)
  parties.push(['BUSINESS', 'MOF-PAYROLL', 'gov-payer-dfsp', 'Ministry of Finance Payroll Account', null, null]);
  parties.push(['ACCOUNT_ID', 'LRA-REVENUE-01', 'agency-dfsp', 'LRA Revenue Account', null, null]);
  parties.push(['ACCOUNT_ID', 'PARTNER-TECH-01', 'bank-b', 'eGov Tech Partner Ltd', null, null]);
  parties.push(['ACCOUNT_ID', 'TREASURY-CONSOLIDATED-01', 'bank-b', 'Government Consolidated Account', null, null]);
  for (const [t, v, f, n, bal, beh] of parties) await db.query(
    `INSERT INTO mock_party (id_type,id_value,fsp_id,name,balance,behaviour) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
    [t, v, f, n, bal ? JSON.stringify(bal) : null, beh]);
  await db.query("INSERT INTO mock_window (state) SELECT 'OPEN' WHERE NOT EXISTS (SELECT 1 FROM mock_window WHERE state='OPEN')");
}

async function seedDemo() {
  const { rows: [mof] } = await db.query(
    `INSERT INTO agency (name, code, contact_person, contact_email, currencies, payer_dfsp_id, funding_account, created_by)
     VALUES ('Ministry of Finance (Demo)', 'MOF', 'Grace Weah', 'payroll@mof.example', '{USD,LRD}', 'gov-payer-dfsp', 'MOF-PAYROLL', 'seed')
     ON CONFLICT (code) DO UPDATE SET code=EXCLUDED.code RETURNING id`);
  await user('mof.maker', 'Musa Maker (MOF)', 'MAKER', mof.id);
  await user('mof.checker', 'Comfort Checker (MOF)', 'CHECKER', mof.id);

  const { rows: [lra] } = await db.query(
    `INSERT INTO agency (name, code, contact_person, contact_email, currencies, payer_dfsp_id, funding_account, collection_dfsp_id, created_by)
     VALUES ('Liberia Revenue Authority (Demo)', 'LRA', 'Prince Tarr', 'revenue@lra.example', '{USD,LRD}', 'agency-dfsp', 'LRA-COLLECTIONS', 'agency-dfsp', 'seed')
     ON CONFLICT (code) DO UPDATE SET code=EXCLUDED.code RETURNING id`);
  await user('lra.revenue', 'Ruth Revenue (LRA)', 'REVENUE_ADMIN', lra.id);
  await db.query(`INSERT INTO agency_alias (alias, agency_id, payment_type) VALUES ('LRA-DOM',$1,'DOMESTIC'),('LRA-CUS',$1,'CUSTOMS') ON CONFLICT DO NOTHING`, [lra.id]);

  const svc = async (code, name, type, cur, mode, fixed) => (await db.query(
    `INSERT INTO service (agency_id, code, name, payment_type, currency, fee_mode, fixed_amount, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'seed') ON CONFLICT (agency_id, code) DO UPDATE SET code=EXCLUDED.code RETURNING id`,
    [lra.id, code, name, type, cur, mode, fixed])).rows[0].id;
  const customs = await svc('CUS-DUTY', 'Customs duty', 'CUSTOMS', 'USD', 'VARIABLE', null);
  const licence = await svc('DL-FEE', 'Driver’s licence fee', 'DOMESTIC', 'LRD', 'FIXED', '2500.00');
  const bizreg = await svc('BIZ-REG', 'Business registration fee', 'DOMESTIC', 'USD', 'VARIABLE', null);
  const acct = { AGENCY: ['LRA-REVENUE-01', 'agency-dfsp'], PARTNER: ['PARTNER-TECH-01', 'bank-b'] };
  const rule = async (serviceId, a, b, hub, dfsp, version = 1, daysAgo = 1) => db.query(
    `INSERT INTO split_rule (service_id, version, effective_from, parties, hub_fee, dfsp_fee, treasury_account, treasury_dfsp, created_by)
     VALUES ($1,$5,now() - make_interval(days => $6),$2,$3,$4,'TREASURY-CONSOLIDATED-01','bank-b','seed') ON CONFLICT DO NOTHING`,
    [serviceId, JSON.stringify([{ party: 'AGENCY', ...a, account: acct.AGENCY[0], dfsp: acct.AGENCY[1], priority: 1 },
      { party: 'PARTNER', ...b, account: acct.PARTNER[0], dfsp: acct.PARTNER[1], priority: 2 }]), JSON.stringify(hub), JSON.stringify(dfsp), version, daysAgo]);
  const zero = { type: 'PERCENT', value: '0' };
  // Mentors' correction: the revenue split applies only to domestic payments. Customs goes 100% to the treasury
  // (A, B, hub fee and DFSP commission 0, so N = G). It is an ordinary rule, so it stays configurable.
  await rule(customs, zero, zero, zero, zero);
  // Worked example 1 (brief section 5.4), now a domestic example: Business registration fee. It also shows rule
  // versioning (RS-07): v1 is the launch rule, v2 (worked example 1) replaced it a day later and applies now.
  // Only added to a service that has no rules yet, so running the seed again never adds versions.
  const { rows: [{ n: bizRules }] } = await db.query('SELECT COUNT(*)::int n FROM split_rule WHERE service_id=$1', [bizreg]);
  if (bizRules === 0) {
    await rule(bizreg, { type: 'PERCENT', value: '8' }, { type: 'PERCENT', value: '2' }, { type: 'PERCENT', value: '0.5' }, { type: 'FLAT', value: '0.50' }, 1, 2);
    await rule(bizreg, { type: 'PERCENT', value: '10' }, { type: 'PERCENT', value: '2' }, { type: 'PERCENT', value: '0.5' }, { type: 'FLAT', value: '0.50' }, 2, 1);
  }
  // Worked example 2 (brief section 5.4)
  await rule(licence, { type: 'PERCENT', value: '15' }, { type: 'FLAT', value: '100.00' }, { type: 'FLAT', value: '10.00' }, { type: 'PERCENT', value: '1' });

  const ob = (ref, serviceId, type, name, amt, cur) => db.query(
    `INSERT INTO payment_obligation (reference, agency_id, service_id, payment_type, taxpayer_name, amount_due, currency, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'seed') ON CONFLICT DO NOTHING`, [ref, lra.id, serviceId, type, name, amt, cur]);
  await ob('LRA-C-0001', customs, 'CUSTOMS', 'Kpoto Trading Inc.', '48.75', 'USD');
  await ob('LRA-C-0002', customs, 'CUSTOMS', 'Gbeh Imports', '120.00', 'USD');
  await ob('LRA-D-0001', licence, 'DOMESTIC', 'Emmanuel Johnson', '2500.00', 'LRD');
  await ob('LRA-D-0002', licence, 'DOMESTIC', 'Hawa Massaquoi', '2500.00', 'LRD');
  await ob('LRA-D-0010', bizreg, 'DOMESTIC', 'Sinoe Business Services', '48.75', 'USD');
}

(async () => {
  await db.migrate();
  await user('admin', 'Portal Administrator', 'ADMIN', null);
  await seedMockHub();
  if (process.argv.includes('--demo')) await seedDemo();
  console.log(`Seed complete${process.argv.includes('--demo') ? ' (with demo agencies)' : ''}.`);
  await db.pool.end();
})().catch(e => { console.error(e); process.exit(1); });
