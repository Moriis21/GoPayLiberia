process.env.DATABASE_URL ||= 'postgres://unused';
process.env.JWT_SECRET ||= 'unit';
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeSplit, validateRule } = require('../src/p2g/splitEngine');
const { validateBatch } = require('../src/g2p/validate');
const { round2 } = require('../src/money');

const acct = { account: 'X', dfsp: 'd' };
const ex1 = { parties: [{ party: 'AGENCY', type: 'PERCENT', value: '10', priority: 1, ...acct }, { party: 'PARTNER', type: 'PERCENT', value: '2', priority: 2, ...acct }],
  hub_fee: { type: 'PERCENT', value: '0.5' }, dfsp_fee: { type: 'FLAT', value: '0.50' }, treasury_account: 'T', treasury_dfsp: 'd' };
const ex2 = { parties: [{ party: 'AGENCY', type: 'PERCENT', value: '15', priority: 1, ...acct }, { party: 'PARTNER', type: 'FLAT', value: '100.00', priority: 2, ...acct }],
  hub_fee: { type: 'FLAT', value: '10.00' }, dfsp_fee: { type: 'PERCENT', value: '1' }, treasury_account: 'T', treasury_dfsp: 'd' };

test('RS-04 worked example 1 (USD 48.75) matches the brief to the cent', () => {
  const s = computeSplit('48.75', ex1);
  assert.deepEqual([s.agencyShare, s.partnerShare, s.netGovernment, s.hubFee, s.dfspFee, s.treasuryShare], ['4.88', '0.98', '42.89', '0.21', '0.50', '42.18']);
});

test('RS-04 worked example 2 (LRD 2,500.00) matches the brief to the cent', () => {
  const s = computeSplit('2500.00', ex2);
  assert.deepEqual([s.agencyShare, s.partnerShare, s.netGovernment, s.hubFee, s.dfspFee, s.treasuryShare], ['375.00', '100.00', '2025.00', '10.00', '20.25', '1994.75']);
});

test('SP-02 half-up rounding is exact (0.975 -> 0.98, where a float would give 0.97)', () => {
  assert.equal(round2('0.975').toFixed(2), '0.98');
  assert.equal((0.975).toFixed(2), '0.97'); // binary float 0.97499... rounds the wrong way
});

test('RS-04 lines always add back to G across many amounts', () => {
  for (let cents = 1; cents < 200000; cents += 997) {
    const g = (cents / 100).toFixed(2);
    for (const r of [ex1, ex2]) {
      const s = computeSplit(g, r);
      if (s.reviewFlag) continue;
      const sum = [s.agencyShare, s.partnerShare, s.hubFee, s.dfspFee, s.treasuryShare].reduce((a, b) => a + Math.round(Number(b) * 100), 0);
      assert.equal(sum, Math.round(Number(g) * 100), `G=${g}`);
    }
  }
});

test('RS-02 refuses A + B = 110% of G', () => {
  const bad = { ...ex1, parties: [{ ...ex1.parties[0], value: '100' }, { ...ex1.parties[1], value: '10' }] };
  assert.match(validateRule(bad, { fee_mode: 'VARIABLE' }).join(), /cannot exceed 100% of G/);
});
test('RS-02 refuses a flat share above the fixed fee, and fees above C', () => {
  assert.match(validateRule({ ...ex2, parties: [ex2.parties[0], { ...ex2.parties[1], value: '3000.00' }] }, { fee_mode: 'FIXED', fixed_amount: '2500.00' }).join(), /exceeds the service fee/);
  assert.match(validateRule({ ...ex2, hub_fee: { type: 'FLAT', value: '2100.00' } }, { fee_mode: 'FIXED', fixed_amount: '2500.00' }).join(), /exceed the government net amount/);
});
test('RS-02 requires exactly one remainder party', () => {
  assert.match(validateRule({ ...ex1, treasury_account: '' }, { fee_mode: 'VARIABLE' }).join(), /remainder/);
});
test('RS-02 accepts both worked-example rules', () => {
  assert.deepEqual(validateRule(ex1, { fee_mode: 'VARIABLE' }), []);
  assert.deepEqual(validateRule(ex2, { fee_mode: 'FIXED', fixed_amount: '2500.00' }), []);
});
test('RS-02 variable-amount payment whose fees exceed C is flagged, not split', () => {
  const s = computeSplit('5.00', { ...ex2, parties: [ex2.parties[0], { ...ex2.parties[1], value: '1.00' }] });
  assert.equal(s.reviewFlag, true);
});

test('G2P-06 reports each seeded error against its row', () => {
  const base = { beneficiary_name: 'A', beneficiary_id: 'E1', id_type: 'MSISDN', id_value: '231770000001', payee_dfsp_id: 'wallet-a', amount: '10.00', currency: 'USD', description: '' };
  const rows = [
    { ...base, row_no: '1' },
    { ...base, row_no: '2', beneficiary_name: '', id_value: '231770000002' },
    { ...base, row_no: '3', id_value: '23-ABC' },
    { ...base, row_no: '4', amount: '-1', id_value: '231770000004' },
    { ...base, row_no: '5', amount: '1.999', id_value: '231770000005' },
    { ...base, row_no: '6', currency: 'EUR', id_value: '231770000006' },
    { ...base, row_no: '7', payee_dfsp_id: 'nope', id_value: '231770000007' },
    { ...base, row_no: '8' },
  ];
  const v = validateBatch(rows, { count: 8, totals: { USD: '50.00' } }, { currencies: ['USD'] }, { knownDfsps: ['wallet-a'] });
  const errs = Object.fromEntries(v.rows.map(r => [r.row_no, r.errors.join(' | ')]));
  assert.equal(errs['1'], '');
  assert.match(errs['2'], /name is missing/);
  assert.match(errs['3'], /Identifier format/);
  assert.match(errs['4'], /greater than zero/);
  assert.match(errs['5'], /two decimals/);
  assert.match(errs['6'], /EUR/);
  assert.match(errs['7'], /not connected/);
  assert.match(errs['8'], /Duplicate identifier: also on row 1/);
  assert.deepEqual(v.fileErrors, []);
});

test('G2P-06 control totals must match the file', () => {
  const r = { row_no: '1', beneficiary_name: 'A', beneficiary_id: 'E', id_type: 'MSISDN', id_value: '231770000001', payee_dfsp_id: 'wallet-a', amount: '10.00', currency: 'USD' };
  const v = validateBatch([r], { count: 2, totals: { USD: '11.00' } }, { currencies: ['USD'] });
  assert.equal(v.fileErrors.length, 2);
});

// Mentor correction: customs payments go 100% to the treasury. The engine accepts all-zero shares and fees (configurable).
const treasuryOnly = { ...ex1, parties: ex1.parties.map(p => ({ ...p, type: 'PERCENT', value: '0' })),
  hub_fee: { type: 'PERCENT', value: '0' }, dfsp_fee: { type: 'PERCENT', value: '0' } };
test('RS-01 customs treasury-only rule: A, B, hub fee and DFSP commission 0, so N = G exactly', () => {
  assert.deepEqual(validateRule(treasuryOnly, { fee_mode: 'VARIABLE' }), []);
  assert.deepEqual(validateRule(treasuryOnly, { fee_mode: 'FIXED', fixed_amount: '120.00' }), []);
  const s = computeSplit('120.00', treasuryOnly);
  assert.deepEqual([s.agencyShare, s.partnerShare, s.netGovernment, s.hubFee, s.dfspFee, s.treasuryShare, s.reviewFlag], ['0.00', '0.00', '120.00', '0.00', '0.00', '120.00', false]);
  for (const g of ['0.01', '48.75', '1234567.89']) assert.equal(computeSplit(g, treasuryOnly).treasuryShare, g);
  // Still exactly one remainder party: the treasury
  assert.match(validateRule({ ...treasuryOnly, treasury_account: '' }, { fee_mode: 'VARIABLE' }).join(), /remainder/);
});
