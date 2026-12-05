// Decimal money helpers. Never use JS floats for amounts (spec SP-02).
const Decimal = require('decimal.js');

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

const D = v => new Decimal(v === null || v === undefined || v === '' ? 0 : v);

// Half-up rounding to 2 decimal places.
const round2 = v => D(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

const fmt = v => round2(v).toFixed(2);

// Valid amount string: > 0, at most two decimals.
function isValidAmount(s) {
  if (typeof s !== 'string') s = String(s ?? '');
  s = s.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return false;
  return D(s).gt(0);
}

module.exports = { Decimal, D, round2, fmt, isValidAmount };
