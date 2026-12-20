// Observers for the full audit log (AUDIT_LOG_UI_ENABLED). They only read the request and the reply, and record after the
// fact without waiting: sign-ins, payment steps, receipt views and refused actions. No route, payment call or reply is changed.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const db = require('../db');
const config = require('../config');
const log = require('./log');

const { enabled, record, ipOf, who, maskMsisdn } = log;
const safe = fn => { try { fn(); } catch (e) { console.error(`[audit log] ${e.message}`); } };

// Calls fn(status, body) once the reply has gone out (the body is only read, never changed).
function capture(res, fn) {
  let body;
  const json = res.json.bind(res);
  res.json = b => { body = b; return json(b); };
  res.on('finish', () => safe(() => fn(res.statusCode, body)));
}
const errorOf = b => (b && (b.error || b.message)) ? String(b.error || b.message).slice(0, 200) : null;

// ---------- sign-in, sign-out, password change ----------
async function whyFailed(username, password) {
  if (!username) return 'No username entered';
  const { rows: [u] } = await db.query('SELECT active FROM app_user WHERE username = $1', [username]);
  if (!u) return 'Unknown username';
  if (!u.active) return 'Account disabled';
  if (!password) return 'No password entered';
  return 'Wrong password';
}
function authWatch(req, res, next) {
  if (!enabled() || req.method !== 'POST') return next();
  const ip = ipOf(req);
  if (req.path === '/login') {
    const tried = String((req.body && req.body.username) || '').trim().slice(0, 80);
    const hadPassword = !!(req.body && req.body.password);
    capture(res, (status, body) => {
      if (status < 300 && body && body.user) {
        const u = body.user;
        return record({ actor: u.username, role: u.role, agencyId: u.agencyId, action: 'LOGIN_SUCCESS', category: 'login', entity: 'user', entityId: u.id, ip, channel: 'Portal' });
      }
      whyFailed(tried, hadPassword).catch(() => 'Sign-in refused').then(reason => record({ actor: tried || '(blank)', action: 'LOGIN_FAILED', category: 'login',
        entity: 'user', entityId: tried || '(blank)', result: 'failed', reason: status >= 500 && reason === 'Wrong password' ? 'Server error' : reason, ip, channel: 'Portal' }));
    });
  } else if (req.path === '/logout' && req.user) {
    record({ ...who(req), action: 'LOGOUT', category: 'login', entity: 'user', entityId: req.user.id, ip, channel: 'Portal' });
  } else if (req.path === '/password' && req.user) {
    capture(res, (status, body) => {
      if (status >= 400) record({ ...who(req), action: 'PASSWORD_CHANGE_FAILED', category: 'login', entity: 'user', entityId: req.user.id, result: 'failed', reason: errorOf(body), ip, channel: 'Portal' });
    });
  }
  next();
}

// A request that arrives with a session that has run out (recorded once per session).
const expiredSeen = new Set();
function sessionWatch(req, _res, next) {
  if (!enabled() || req.user || !req.path.startsWith('/api/')) return next();
  const token = req.cookies?.pnn_session || (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!token) return next();
  safe(() => {
    try { jwt.verify(token, config.jwtSecret); } catch (e) {
      if (e.name !== 'TokenExpiredError') return;
      const key = crypto.createHash('sha256').update(token).digest('hex');
      if (expiredSeen.has(key)) return;
      expiredSeen.add(key);
      if (expiredSeen.size > 2000) expiredSeen.delete(expiredSeen.values().next().value);
      const p = jwt.decode(token) || {};
      record({ actor: p.username || 'unknown', role: p.role, agencyId: p.agencyId, action: 'SESSION_EXPIRED', category: 'login', entity: 'user', entityId: p.id,
        ip: ipOf(req), channel: 'Portal', details: { expiredAt: p.exp ? new Date(p.exp * 1000).toISOString() : null } });
    }
  });
  next();
}

// ---------- portal actions the audit_log does not hold: refusals, edits with before and after ----------
const CATEGORY = [[/^\/api\/g2p/, 'batch'], [/^\/api\/p2g/, 'bill'], [/^\/api\/(admin|notify)/, 'admin'], [/^\/api\/issues/, 'support'], [/^\/api\/reports/, 'report']];
const pathOnly = u => String(u).split('?')[0].slice(0, 120);
async function portalWatch(req, res, next) {
  if (!enabled() || !req.user || !req.path.startsWith('/api/') || req.path.startsWith('/api/auth/') || req.path.startsWith('/api/audit-log')) return next();
  const ip = ipOf(req);
  const category = (CATEGORY.find(([re]) => re.test(req.path)) || [null, 'other'])[1];
  const report = req.method === 'GET' && /^\/api\/reports\/[\w-]+\.\w+$/.test(req.path);
  if (req.method === 'GET' && !report) return next();
  // Email change: keep a short before and after (masked).
  let before = null;
  const email = req.method === 'PUT' && /^\/api\/admin\/users\/(\d+)\/email$/.exec(req.path);
  if (email) {
    try { before = (await db.query('SELECT username, email FROM app_user WHERE id = $1', [Number(email[1])])).rows[0] || null; } catch { before = null; }
  }
  capture(res, (status, body) => {
    if (status >= 400) {
      return record({ ...who(req), action: report ? 'REPORT_DOWNLOAD_REFUSED' : 'ACTION_REFUSED', category, entity: report ? 'report' : 'request',
        entityId: report ? req.path.split('/').pop() : `${req.method} ${pathOnly(req.originalUrl)}`, result: 'failed', reason: errorOf(body) || `HTTP ${status}`, ip, channel: 'Portal' });
    }
    if (email && before) {
      db.query('SELECT email FROM app_user WHERE id = $1', [Number(email[1])]).then(({ rows: [u] }) => record({ ...who(req), action: 'USER_EDITED', category: 'admin',
        entity: 'user', entityId: email[1], ip, channel: 'Portal', details: { user: before.username, changes: { email: { before: before.email || '(none)', after: (u && u.email) || '(none)' } } } }))
        .catch(e => console.error(`[audit log] ${e.message}`));
    }
  });
  next();
}

// ---------- the citizen's payment, step by step (Sapo Wallet, Pay now, USSD, phone simulator) ----------
const channelOf = req => {
  const from = String(req.get('referer') || '');
  if (/\/ussd(\.html)?(\?|$|#)/.test(from)) return 'USSD';
  if (/\/phone(\.html)?(\?|$|#)/.test(from)) return 'Phone simulator';
  if (/[?&]code=\d{6}/.test(from)) return 'Pay now (QR)';
  return 'Wallet app';
};
function paymentWatch(req, res, next) {
  if (!enabled() || req.method !== 'POST' || !['/lookup', '/pay'].includes(req.path)) return next();
  const b = req.body || {};
  const ref = String(b.reference || '').trim().toUpperCase().slice(0, 60);
  const payer = b.msisdn ? maskMsisdn(b.msisdn) : null;
  const base = { actor: 'citizen', role: 'CITIZEN', entity: 'payment', entityId: ref || '(none)', channel: channelOf(req), ip: ipOf(req) };
  const t0 = Date.now();
  if (req.path === '/lookup') {
    // Timed by the app's clock when the citizen asked, like the other payment steps (the database clock can differ a little).
    capture(res, (status, body) => record({ ...base, at: new Date(t0), action: 'BILL_LOOKUP', category: 'payment', result: status < 300 && body && body.ok !== false ? 'success' : 'failed',
      reason: status < 300 ? null : errorOf(body) || (body && body.errorCode) || `HTTP ${status}`,
      details: { step: 'Find my bill (discovery)', payer, alias: b.alias || null, taxpayer: body && body.taxpayerName, amountDue: body && body.amountDue,
        currency: body && body.currency, errorCode: body && (body.errorCode || body.appCode) } }));
    return next();
  }
  // Pay: the amount is checked against the bill, the citizen has confirmed, then the transfer goes to the switch.
  db.query('SELECT amount_due, currency, status FROM payment_obligation WHERE reference = $1', [ref]).then(({ rows: [o] }) => {
    const same = o && Number(o.amount_due) === Number(b.amount) && o.currency === String(b.currency || '').toUpperCase();
    record({ ...base, at: new Date(t0), action: 'AMOUNT_CHECKED', category: 'payment', result: same ? 'success' : 'failed',
      reason: !o ? 'No bill with this reference' : same ? null : `Amount ${b.amount} ${b.currency} against the bill's ${o.amount_due} ${o.currency}`,
      details: { step: 'Amount checked against the bill', amount: b.amount, currency: b.currency, billAmount: o && o.amount_due, billStatus: o && o.status } });
  }).catch(e => console.error(`[audit log] ${e.message}`));
  record({ ...base, at: new Date(t0 + 1), action: 'CITIZEN_CONFIRMED', category: 'payment', details: { step: 'Citizen confirms (PIN or Confirm and pay)', payer, amount: b.amount, currency: b.currency } });
  capture(res, (status, body) => {
    const tid = body && body.transferId;
    if (tid) record({ ...base, at: new Date(t0 + 2), action: 'TRANSFER_STARTED', category: 'payment', details: { step: 'Quote and transfer sent to the switch', transferId: tid, amount: b.amount, currency: b.currency } });
    const ok = status < 300 && body && body.ok;
    record({ ...base, action: ok ? 'PAYMENT_COMMITTED' : 'PAYMENT_FAILED', category: 'payment', result: ok ? 'success' : 'failed',
      reason: ok ? null : [body && (body.errorCode || body.appCode), errorOf(body)].filter(Boolean).join(': ') || `HTTP ${status}`,
      details: { transferId: tid || null, amount: b.amount, currency: b.currency, payer, receiptNo: body && body.receipt && body.receipt.receipt_no } });
  });
  next();
}

// ---------- official receipt opened (SMS or email link, wallet download, portal print) ----------
function receiptWatch(req, res, next) {
  if (!enabled() || req.method !== 'GET') return next();
  let find = null; let channel = null;
  let m;
  if ((m = /^\/r\/([\w-]{10,40})$/.exec(req.path))) { channel = 'Receipt link (SMS or email)'; find = () => db.query('SELECT r.reference, r.receipt_no FROM receipt_link l JOIN receipt r ON r.receipt_no = l.receipt_no WHERE l.token = $1', [m[1]]); }
  else if ((m = /^\/api\/citizen\/receipts\/([\w-]+)\/official$/.exec(req.path))) { channel = 'Wallet app'; find = () => db.query(`SELECT reference, receipt_no FROM receipt WHERE transfer_id::text = $1 AND party = 'CITIZEN'`, [m[1]]); }
  else if ((m = /^\/api\/p2g\/obligations\/([\w-]+)\/official-receipt$/.exec(req.path))) { channel = 'Portal'; find = () => db.query(`SELECT reference, receipt_no FROM receipt WHERE reference = $1 AND party = 'CITIZEN'`, [m[1]]); }
  if (!find) return next();
  const actor = req.user ? who(req) : { actor: 'citizen', role: 'CITIZEN' };
  const ip = ipOf(req);
  res.on('finish', () => {
    if (res.statusCode >= 400) return;
    find().then(({ rows: [r] }) => r && record({ ...actor, action: 'RECEIPT_VIEWED', category: 'bill', entity: 'payment', entityId: r.reference, channel, ip, details: { receiptNo: r.receipt_no } }))
      .catch(e => console.error(`[audit log] ${e.message}`));
  });
  next();
}

module.exports = { authWatch, sessionWatch, portalWatch, paymentWatch, receiptWatch, channelOf };
