// Payroll name versus the account holder name the switch returns (ghost-worker check, Layer 2).
// Case, accents, punctuation, titles and the order of names are ignored. Each name in the shorter list is paired with
// its closest name in the other (Jaro-Winkler); an initial ("J.") counts as a weaker match for a name starting with it.
// Match >= 90%, Possible match 75 to 89%, Mismatch < 75%.
const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'rev', 'hon', 'prof', 'sir', 'madam', 'jr', 'sr']);

function tokens(name) {
  return String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(t => t && !TITLES.has(t));
}

function jaro(a, b) {
  if (a === b) return 1;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const am = new Array(a.length).fill(false), bm = new Array(b.length).fill(false);
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - range); j < Math.min(b.length, i + range + 1); j++) {
      if (!bm[j] && a[i] === b[j]) { am[i] = bm[j] = true; m++; break; }
    }
  }
  if (!m) return 0;
  let t = 0, k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!am[i]) continue;
    while (!bm[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  return (m / a.length + m / b.length + (m - t / 2) / m) / 3;
}
function jaroWinkler(a, b) {
  const j = jaro(a, b);
  let p = 0;
  while (p < 4 && p < a.length && p < b.length && a[p] === b[p]) p++;
  return j + p * 0.1 * (1 - j);
}
// One payroll name against one switch name.
function pairScore(x, y) {
  if (x === y) return 1;
  if (x.length === 1 || y.length === 1) return x[0] === y[0] ? 0.75 : 0;   // an initial
  const s = jaroWinkler(x, y);
  return s >= 0.8 ? s : 0;   // clearly different names count as no match
}

// 0 to 100.
function similarity(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.length || !B.length) return 0;
  const [short, long] = A.length <= B.length ? [A, B] : [B, A];
  // The pairing with the highest total (names have few parts, so every pairing is tried; long names fall back to greedy).
  const pairs = short.map(t => long.map(u => pairScore(t, u)));
  let sum = 0;
  if (long.length <= 7) {
    const best = (i, used) => {
      if (i === short.length) return 0;
      let top = 0;
      for (let j = 0; j < long.length; j++) if (!(used & (1 << j))) top = Math.max(top, pairs[i][j] + best(i + 1, used | (1 << j)));
      return top;
    };
    sum = best(0, 0);
  } else {
    const used = new Set();
    for (const row of pairs) {
      let top = 0, at = -1;
      row.forEach((s, j) => { if (!used.has(j) && s > top) { top = s; at = j; } });
      if (at >= 0) used.add(at);
      sum += top;
    }
  }
  // A missing middle name costs a little; most of the score is how well the names that are there agree.
  const score = 0.85 * (sum / short.length) + 0.15 * (short.length / long.length);
  return Math.round(score * 100);
}

function verdict(score) {
  if (score >= 90) return 'MATCH';
  if (score >= 75) return 'POSSIBLE_MATCH';
  return 'MISMATCH';
}

module.exports = { similarity, verdict, tokens, jaroWinkler };
