// Minimal CSV writer with formula-injection protection for spreadsheet users.
function cell(v) {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// cols: [[key, header], ...]
function toCsv(rows, cols) {
  const lines = [cols.map(c => cell(c[1])).join(',')];
  for (const r of rows) lines.push(cols.map(c => cell(r[c[0]])).join(','));
  return lines.join('\n') + '\n';
}

module.exports = { toCsv };
