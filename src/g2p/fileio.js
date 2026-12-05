// Payment file template (G2P-04), parsing of CSV/XLSX uploads, and field mapping (G2P-B1).
const ExcelJS = require('exceljs');
const { parse } = require('csv-parse/sync');

const COLUMNS = [
  { key: 'row_no', label: 'row_no', note: 'Row number (1, 2, 3 ...)' },
  { key: 'beneficiary_name', label: 'beneficiary_name', note: 'Full name' },
  { key: 'beneficiary_id', label: 'beneficiary_id', note: 'Employee or beneficiary ID' },
  { key: 'id_type', label: 'id_type', note: 'MSISDN (mandatory), NATIONAL_ID or ACCOUNT_ID' },
  { key: 'id_value', label: 'id_value', note: 'Mobile number, national ID or account number' },
  { key: 'payee_dfsp_id', label: 'payee_dfsp_id', note: 'DFSP that holds the account' },
  { key: 'amount', label: 'amount', note: 'Amount, at most 2 decimals' },
  { key: 'currency', label: 'currency', note: 'USD or LRD' },
  { key: 'description', label: 'description', note: 'Shown to the beneficiary' },
];
const KEYS = COLUMNS.map(c => c.key);

const SAMPLE = [
  ['1', 'Amara Kollie', 'EMP-1001', 'MSISDN', '231770000001', 'wallet-a', '150.00', 'USD', 'November salary'],
  ['2', 'Joseph Togba', 'EMP-1002', 'MSISDN', '231880000002', 'bank-b', '175.50', 'USD', 'November salary'],
];

function templateCsv() {
  return [KEYS.join(','), ...SAMPLE.map(r => r.join(','))].join('\n') + '\n';
}

async function templateXlsx() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('payments');
  ws.columns = COLUMNS.map(c => ({ header: c.label, key: c.key, width: Math.max(14, c.label.length + 4) }));
  SAMPLE.forEach(r => ws.addRow(r));
  ws.getRow(1).font = { bold: true };
  const help = wb.addWorksheet('help');
  help.columns = [{ header: 'column', key: 'k', width: 20 }, { header: 'what to enter', key: 'n', width: 60 }];
  COLUMNS.forEach(c => help.addRow({ k: c.label, n: c.note }));
  return wb.xlsx.writeBuffer();
}

const norm = h => String(h ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');

// Returns { headers: [...], rows: [{header: value}] } with all values as trimmed strings.
async function parseUpload(buffer, filename) {
  const lower = (filename || '').toLowerCase();
  if (lower.endsWith('.xlsx')) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.worksheets[0];
    const values = [];
    ws.eachRow({ includeEmpty: false }, row => {
      values.push(row.values.slice(1).map(v => {
        if (v === null || v === undefined) return '';
        if (typeof v === 'object' && 'result' in v) return String(v.result ?? '');
        if (typeof v === 'object' && v.text) return String(v.text);
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        return String(v);
      }));
    });
    return toObjects(values);
  }
  if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
    const values = parse(buffer, { skip_empty_lines: true, relax_column_count: true, bom: true });
    return toObjects(values);
  }
  throw new Error('Upload a .csv or .xlsx file');
}

function toObjects(values) {
  if (!values.length) return { headers: [], rows: [] };
  const headers = values[0].map(h => String(h).trim());
  const rows = values.slice(1)
    .filter(r => r.some(v => String(v ?? '').trim() !== ''))
    .map(r => Object.fromEntries(headers.map((h, i) => [h, String(r[i] ?? '').trim()])));
  return { headers, rows };
}

// Map source rows to template fields. mapping = { templateKey: sourceHeader | null }.
// With no mapping, headers are matched to template keys by normalised name.
function applyMapping(parsed, mapping) {
  const byNorm = Object.fromEntries(parsed.headers.map(h => [norm(h), h]));
  const m = {};
  for (const k of KEYS) m[k] = mapping?.[k] ?? byNorm[k] ?? null;
  const missing = KEYS.filter(k => !m[k] && k !== 'row_no' && k !== 'description');
  const rows = parsed.rows.map((r, i) => {
    const o = Object.fromEntries(KEYS.map(k => [k, m[k] ? (r[m[k]] ?? '') : '']));
    if (!o.row_no) o.row_no = String(i + 1);
    o._source = r;
    return o;
  });
  return { rows, mapping: m, missing };
}

module.exports = { COLUMNS, KEYS, templateCsv, templateXlsx, parseUpload, applyMapping };
