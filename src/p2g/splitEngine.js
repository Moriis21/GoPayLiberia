// Revenue split model (spec section 6, brief section 5.4). Pure functions, decimal maths only.
//   A, B on G (in priority order) -> C = G - A - B -> hub fee, DFSP fee on C -> N = C - fees.
// Every amount rounds half-up to 2 dp; N is the remainder so A + B + fees + N = G exactly.
const { D, round2, fmt } = require('../money');

const shareOf = (base, s) => (s.type === 'PERCENT' ? round2(D(base).times(s.value).div(100)) : round2(s.value));

function computeSplit(gross, rule) {
  const G = round2(gross);
  const shares = {};
  let sumShares = D(0);
  for (const p of [...rule.parties].sort((a, b) => a.priority - b.priority)) {
    const v = shareOf(G, p);
    shares[p.party] = v;
    sumShares = sumShares.plus(v);
  }
  const A = shares.AGENCY || D(0), B = shares.PARTNER || D(0);
  const C = G.minus(sumShares);
  const hub = shareOf(C, rule.hub_fee), dfsp = shareOf(C, rule.dfsp_fee);
  const N = C.minus(hub).minus(dfsp);
  const out = { gross: fmt(G), agencyShare: fmt(A), partnerShare: fmt(B), netGovernment: fmt(C),
    hubFee: fmt(hub), dfspFee: fmt(dfsp), treasuryShare: fmt(N), reviewFlag: false, reviewReason: null };
  if (C.lt(0)) { out.reviewFlag = true; out.reviewReason = 'Party shares exceed the amount paid'; }
  else if (N.lt(0)) { out.reviewFlag = true; out.reviewReason = 'Fees exceed the government net amount (C)'; }
  return out;
}

// RS-02: rule checks before saving. service = { fee_mode, fixed_amount }.
function validateRule(rule, service) {
  const errors = [];
  const parties = rule.parties || [];
  const kinds = parties.map(p => p.party);
  if (kinds.filter(k => k === 'AGENCY').length !== 1) errors.push('Exactly one collecting agency share (A) is required');
  if (kinds.filter(k => k === 'PARTNER').length !== 1) errors.push('Exactly one service partner share (B) is required');
  if (kinds.some(k => !['AGENCY', 'PARTNER'].includes(k))) errors.push('Only the agency (A) and partner (B) have configured shares; the treasury is the remainder');
  if (!rule.treasury_account || !rule.treasury_dfsp) errors.push('Treasury destination account and DFSP are required (the treasury is the single remainder party)');
  if (parties.some(p => p.account && p.account === rule.treasury_account && p.dfsp === rule.treasury_dfsp))
    errors.push('There must be exactly one remainder party: the treasury account cannot also take a configured share');

  const checkAmount = (x, label) => {
    if (!x || !['PERCENT', 'FLAT'].includes(x.type)) { errors.push(`${label}: type must be PERCENT or FLAT`); return false; }
    if (!/^\d+(\.\d{1,4})?$/.test(String(x.value))) { errors.push(`${label}: value must be a non-negative number`); return false; }
    if (x.type === 'PERCENT' && D(x.value).gt(100)) { errors.push(`${label}: a percentage cannot exceed 100`); return false; }
    if (x.type === 'FLAT' && !/^\d+(\.\d{1,2})?$/.test(String(x.value))) { errors.push(`${label}: a flat amount has at most 2 decimals`); return false; }
    return true;
  };
  let ok = true;
  for (const p of parties) {
    const label = p.party === 'AGENCY' ? 'Agency share (A)' : 'Partner share (B)';
    ok = checkAmount(p, label) && ok;
    if (!p.account || !p.dfsp) errors.push(`${label}: destination account and DFSP are required`);
    if (!Number.isInteger(Number(p.priority))) errors.push(`${label}: priority must be a whole number`);
  }
  if (new Set(parties.map(p => Number(p.priority))).size !== parties.length) errors.push('Each share needs a different priority');
  ok = checkAmount(rule.hub_fee, 'Hub fee') && ok;
  ok = checkAmount(rule.dfsp_fee, 'DFSP fee commission') && ok;
  if (!ok) return errors;

  const pct = parties.filter(p => p.type === 'PERCENT').reduce((s, p) => s.plus(p.value), D(0));
  if (pct.gt(100)) errors.push(`A + B cannot exceed 100% of G (they add up to ${pct.toString()}%)`);
  if (service.fee_mode === 'FIXED') {
    const fee = D(service.fixed_amount);
    for (const p of parties) if (p.type === 'FLAT' && D(p.value).gt(fee))
      errors.push(`${p.party === 'AGENCY' ? 'Agency' : 'Partner'} flat share ${fmt(p.value)} exceeds the service fee ${fmt(fee)}`);
    if (!errors.length) {
      const s = computeSplit(fee, rule);
      if (D(s.netGovernment).lt(0)) errors.push(`A + B (${fmt(D(s.agencyShare).plus(s.partnerShare))}) exceed the service fee ${fmt(fee)}`);
      else if (D(s.hubFee).plus(s.dfspFee).gt(s.netGovernment))
        errors.push(`Fees (${fmt(D(s.hubFee).plus(s.dfspFee))}) exceed the government net amount C (${s.netGovernment}) for the service fee`);
    }
  }
  return errors;
}

module.exports = { computeSplit, validateRule };
