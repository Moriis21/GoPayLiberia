// Demo activity for the dashboards, for the PRACTICE app only (mock switch). It refuses to run against a live database.
// Everything goes through the app's own flows on the running practice app (issue a bill, pay it from a practice wallet,
// create a portal batch, approve it). Payments, splits, receipts and the audit trail keep their real times (split_record
// and audit_log are insert-only). Only the issue and due dates of the demo bills are spread over the last weeks, so the
// "issued" and "outstanding" charts have history and some bills are paid late.
//
//   node --env-file=.env scripts/seed-dashboard-demo.js http://localhost:3001
const { Pool } = require('pg');

const BASE = process.argv[2] || 'http://localhost:3001';
const PASSWORD = process.env.DEMO_PASSWORD;
const DBURL = process.env.DATABASE_URL || '';

function refuse(why) { console.error(`Not seeding: ${why}`); process.exit(1); }
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(BASE)) refuse('the app address must be a local practice app');
if ((process.env.MOJALOOP_MODE || 'mock') !== 'mock') refuse('MOJALOOP_MODE is not mock');
if (/live/i.test(DBURL.split('/').pop() || '')) refuse('the database looks like the live database');
if (!PASSWORD) refuse('DEMO_PASSWORD is not set');

let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const pick = a => a[Math.floor(rnd() * a.length)];
const DAY = 864e5;

async function login(username) {
  const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: PASSWORD }) });
  if (!r.ok) refuse(`cannot sign in as ${username} on ${BASE}`);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  return async (method, url, body) => {
    const res = await fetch(BASE + url, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${method} ${url}: ${j.error || res.status}`);
    return j;
  };
}
const call = async (method, url, body) => {
  const res = await fetch(BASE + url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${url}: ${j.error || res.status}`);
  return j;
};

(async () => {
  const mode = await call('GET', '/api/admin/hub/info').catch(() => null);
  if (mode && mode.mode && mode.mode !== 'mock') refuse('the app is not in mock mode');
  const db = new Pool({ connectionString: DBURL });
  const lra = await login('lra.revenue');
  const maker = await login('mof.maker');
  const checker = await login('mof.checker');
  const services = await lra('GET', '/api/p2g/services');
  const svc = code => services.find(s => s.code === code);
  const now = Date.now();
  const NAMES = ['Amara Kollie', 'Joseph Togba', 'Musu Kamara', 'Varney Doe', 'Hawa Johnson', 'Prince Weah', 'Ruth Flomo', 'Momo Gbeh',
    'Esther Massaquoi', 'Emmanuel Tarr', 'Kebbeh Trading Ltd', 'Bong Mines Supplies', 'Harbel Hardware', 'Gbarnga Agro Co'];

  // ---------- collections: bills over the last 45 days, most of them paid ----------
  const plan = [];
  for (let i = 0; i < 34; i++) {
    const code = i % 3 === 0 ? 'DL-FEE' : i % 7 === 0 ? 'CUS-DUTY' : 'BIZ-REG';
    plan.push({ code, issuedDaysAgo: Math.floor(rnd() * 45), pay: rnd() < 0.68, late: rnd() < 0.25,
      amount: code === 'DL-FEE' ? undefined : code === 'CUS-DUTY' ? (8 + Math.floor(rnd() * 8)).toFixed(2) : (1 + Math.floor(rnd() * 9) + 0.5).toFixed(2) });
  }
  let usd = 0, lrd = 0, paid = 0, issued = 0;
  for (const p of plan) {
    const s = svc(p.code);
    if (!s) continue;
    const cost = p.amount ? Number(p.amount) : Number(s.fixed_amount);
    if (p.pay && ((s.currency === 'USD' && usd + cost > 180) || (s.currency === 'LRD' && lrd + cost > 30000))) p.pay = false;
    const o = await lra('POST', '/api/p2g/obligations', { serviceId: s.id, taxpayerName: pick(NAMES), ...(p.amount ? { amountDue: p.amount } : {}),
      dueDate: new Date(now + 14 * DAY).toISOString().slice(0, 10) });
    issued++;
    const issuedAt = new Date(now - p.issuedDaysAgo * DAY - Math.floor(rnd() * 8) * 3600e3);
    const due = new Date(issuedAt.getTime() + (p.pay && !p.late ? 60 : 14) * DAY);   // paid bills not marked late are still in time
    await db.query('UPDATE payment_obligation SET created_at=$1, due_date=$2 WHERE reference=$3', [issuedAt, due.toISOString().slice(0, 10), o.reference]);
    if (!p.pay) continue;
    const r = await call('POST', '/api/citizen/pay', { msisdn: '231555000001', alias: s.payment_type === 'CUSTOMS' ? 'LRA-CUS' : 'LRA-DOM',
      reference: o.reference, amount: Number(o.amount_due).toFixed(2), currency: s.currency });
    paid++;
    if (s.currency === 'USD') usd += cost; else lrd += cost;
    void r;
  }

  // ---------- payments sent: portal batches over the same weeks ----------
  let batches = 0;
  for (const daysAgo of [40, 24, 9, 4]) {   // only the batch name and period use daysAgo; batches are created now
    const rows = [];
    const n = 3 + Math.floor(rnd() * 3);
    for (let i = 0; i < n; i++) {
      const k = String(10 + Math.floor(rnd() * 50)).padStart(2, '0');
      const bank = rnd() < 0.4;
      rows.push({ name: pick(NAMES), msisdn: bank ? `2318800000${k}` : `2317700000${k}`, dfsp: bank ? 'bank-b' : 'wallet-a',
        amount: (20 + Math.floor(rnd() * 60)).toFixed(2), note: 'Demo stipend' });
    }
    if (daysAgo === 24 || daysAgo === 9) rows.push({ name: 'Unknown Number', msisdn: '231779999999', dfsp: 'wallet-a', amount: '15.00', note: 'Demo stipend' });
    const b = await maker('POST', '/api/g2p/portal-batches/submit', { name: `Demo stipend ${new Date(now - daysAgo * DAY).toISOString().slice(0, 10)}`,
      period: new Date(now - daysAgo * DAY).toISOString().slice(0, 7), purpose: 'Demo stipend', currency: 'USD', rows });
    if (b.status !== 'PENDING_APPROVAL') { console.log(`batch #${b.id}: ${b.status}`); continue; }
    if (daysAgo !== 4) await checker('POST', `/api/g2p/batches/${b.id}/approve`, {});
    batches++;
    for (let i = 0; i < 40; i++) {
      const { rows: [x] } = await db.query('SELECT status FROM batch WHERE id=$1', [b.id]);
      if (!['APPROVED', 'EXECUTING'].includes(x.status)) break;
      await new Promise(r => setTimeout(r, 250));
    }
  }
  await db.end();
  console.log(`Practice demo data: ${issued} bills (${paid} paid, USD ${usd.toFixed(2)}, LRD ${lrd.toFixed(2)}), ${batches} portal batches.`);
})().catch(e => { console.error(e.message); process.exit(1); });
