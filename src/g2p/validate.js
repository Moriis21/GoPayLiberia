// Row-level and file-level validation before anything is sent to the switch (G2P-06).
const { D, fmt, isValidAmount } = require('../money');

const ALLOWED_CURRENCIES = ['USD', 'LRD'];
const ID_TYPES = ['MSISDN', 'NATIONAL_ID', 'ACCOUNT_ID'];
const FORMATS = {
  MSISDN: { re: /^\+?\d{8,15}$/, msg: 'mobile number must be 8 to 15 digits, optionally starting with +' },
  NATIONAL_ID: { re: /^[A-Za-z0-9-]{5,20}$/, msg: 'national ID must be 5 to 20 letters, digits or dashes' },
  ACCOUNT_ID: { re: /^[A-Za-z0-9-]{4,34}$/, msg: 'account number must be 4 to 34 letters, digits or dashes' },
};

/**
 * @param rows        mapped rows (template keys)
 * @param control     { count, totals: { USD: '100.00' } }
 * @param agency      { currencies: [...] }
 * @param knownDfsps  list of DFSP ids connected to the switch (optional)
 * @param parent      for resubmissions: { batchId, records: [{id, beneficiary_id, id_value, status}], alreadyResubmitted: Set(recordId) }
 */
function validateBatch(rows, control, agency, { knownDfsps, parent } = {}) {
  const seen = new Map();
  const out = rows.map(r => {
    const errors = [];
    const req = (k, label) => { if (!r[k]) errors.push(`${label} is missing`); };
    req('beneficiary_name', 'Beneficiary name');
    req('beneficiary_id', 'Beneficiary ID');
    req('id_type', 'Identifier type');
    req('id_value', 'Identifier value');
    req('payee_dfsp_id', 'Payee DFSP');
    req('amount', 'Amount');
    req('currency', 'Currency');

    const idType = (r.id_type || '').toUpperCase();
    const idValue = (r.id_value || '').replace(/[\s()]/g, '');
    if (r.id_type && !ID_TYPES.includes(idType)) errors.push(`Identifier type "${r.id_type}" is not allowed (use ${ID_TYPES.join(', ')})`);
    else if (r.id_value && FORMATS[idType] && !FORMATS[idType].re.test(idValue)) errors.push(`Identifier format: ${FORMATS[idType].msg}`);

    if (r.amount && !isValidAmount(r.amount)) errors.push('Amount must be greater than zero with no more than two decimals');
    const cur = (r.currency || '').toUpperCase();
    if (r.currency && !ALLOWED_CURRENCIES.includes(cur)) errors.push(`Currency "${r.currency}" is not allowed (USD or LRD)`);
    else if (r.currency && !agency.currencies.includes(cur)) errors.push(`Currency ${cur} is not a funding currency of this agency`);
    if (r.payee_dfsp_id && knownDfsps && !knownDfsps.includes(r.payee_dfsp_id)) errors.push(`Payee DFSP "${r.payee_dfsp_id}" is not connected to the switch`);
    if (r.row_no && !/^\d+$/.test(r.row_no)) errors.push('Row number must be a whole number');
    if ((r.description || '').length > 128) errors.push('Description is longer than 128 characters');

    if (idValue) {
      const key = `${idType}:${idValue}`;
      if (seen.has(key)) errors.push(`Duplicate identifier: also on row ${seen.get(key)}`);
      else seen.set(key, r.row_no);
    }

    let sourceRecordId = null;
    if (parent) {
      const match = parent.records.filter(p => p.beneficiary_id === r.beneficiary_id);
      if (!match.length) errors.push(`Beneficiary ID ${r.beneficiary_id} is not in original batch ${parent.batchId}`);
      else if (match.some(p => p.status === 'COMPLETED')) errors.push(`Beneficiary ${r.beneficiary_id} was already paid in batch ${parent.batchId}`);
      else {
        const failed = match.find(p => p.status === 'FAILED' && !parent.alreadyResubmitted.has(p.id));
        if (!failed) errors.push(`Beneficiary ${r.beneficiary_id} has no unpaid failed record left in batch ${parent.batchId}`);
        else sourceRecordId = failed.id;
      }
    }
    return { ...r, id_type: idType, id_value: idValue, currency: cur, errors, sourceRecordId };
  });

  // File-level control totals: computed over every row in the file.
  const fileErrors = [];
  const fileTotals = {};
  for (const r of out) if (isValidAmount(r.amount) && ALLOWED_CURRENCIES.includes(r.currency))
    fileTotals[r.currency] = D(fileTotals[r.currency] || 0).plus(r.amount);
  if (Number(control.count) !== rows.length)
    fileErrors.push(`Record count is ${rows.length} but the control count is ${control.count}`);
  const currencies = new Set([...Object.keys(fileTotals), ...Object.keys(control.totals || {})]);
  for (const c of currencies) {
    const f = fmt(fileTotals[c] || 0), ctl = control.totals?.[c] ? fmt(control.totals[c]) : '0.00';
    if (f !== ctl) fileErrors.push(`${c} total in file is ${f} but the control total is ${ctl}`);
  }
  if (!rows.length) fileErrors.push('The file has no payment rows');

  return {
    rows: out,
    fileErrors,
    fileTotals: Object.fromEntries(Object.entries(fileTotals).map(([k, v]) => [k, fmt(v)])),
    validCount: out.filter(r => !r.errors.length).length,
    errorCount: out.filter(r => r.errors.length).length,
  };
}

module.exports = { validateBatch, ALLOWED_CURRENCIES, ID_TYPES };
