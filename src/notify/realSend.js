// Real SMS and real email (each off unless set; with SMS_PROVIDER and EMAIL_PROVIDER unset nothing here runs).
//
// SMS_PROVIDER = simulated (default) | android_gateway | africastalking | twilio
//   Every SMS still goes to the GoPay outbox and the phone simulator exactly as before. On top of that, when the SMS is for
//   a demo number listed in PHYSICAL_DEVICE_MAP, a copy goes to the real phone that number stands for:
//     PHYSICAL_DEVICE_MAP = "231555000001=+231770000000,89898989=+231880000000"
//   The map is the allow list: no other number ever gets a real SMS. At most SMS_REAL_MAX_PER_HOUR (default 20) real SMS
//   an hour. A provider that is down or slow is logged and the message stays simulated: a payment never waits for it.
// EMAIL_PROVIDER = simulated | smtp (unset: the earlier rule, real email when SMTP_HOST is set). With smtp, email goes out
//   only to the addresses in EMAIL_ALLOW_LIST; every other email stays in the outbox.
// SMS_INBOUND_ENABLED = true: a mapped phone can text "BILL <pay code>" to the gateway phone and gets the bill and its Pay now
//   link back. A PIN is never accepted by SMS.
// Passwords, keys and real numbers come only from the environment (.env, never in git). The database and the logs keep
// only masked numbers (****1234).
const crypto = require('crypto');
const db = require('../db');

const env = k => String(process.env[k] ?? '').trim();
const PROVIDERS = ['simulated', 'android_gateway', 'africastalking', 'twilio'];
function smsProvider() { const p = env('SMS_PROVIDER').toLowerCase() || 'simulated'; return PROVIDERS.includes(p) ? p : 'simulated'; }
function emailProvider() { const p = env('EMAIL_PROVIDER').toLowerCase(); return ['simulated', 'smtp'].includes(p) ? p : null; }
const inboundOn = () => env('SMS_INBOUND_ENABLED').toLowerCase() === 'true' && smsProvider() !== 'simulated';
const maxPerHour = () => { const n = Number(env('SMS_REAL_MAX_PER_HOUR') || 20); return Number.isInteger(n) && n >= 0 ? Math.min(n, 500) : 20; };
const TIMEOUT_MS = () => Number(env('SMS_PROVIDER_TIMEOUT_MS') || 10000);
const digits = v => String(v || '').replace(/\D/g, '');
const maskNo = v => { const d = digits(v); return d.length > 4 ? `****${d.slice(-4)}` : '****'; };
const maskMail = v => { const [u, dom] = String(v || '').split('@'); return dom ? `${u.slice(0, 1)}***@${dom}` : '***'; };

// ---------- The allow lists ----------
function deviceMap() {
  const out = {};
  for (const pair of env('PHYSICAL_DEVICE_MAP').split(',')) {
    const [demo, real] = pair.split('=').map(x => String(x || '').replace(/[\s-]/g, ''));
    if (/^\+?\d{6,15}$/.test(demo) && /^\+\d{8,15}$/.test(real)) out[demo.replace(/^\+/, '')] = real;
  }
  return out;
}
const realNumberFor = demo => deviceMap()[digits(demo)] || null;
// Which demo number a real phone stands for (inbound SMS).
function demoFor(real) { const d = digits(real); return Object.entries(deviceMap()).find(([, r]) => digits(r) === d)?.[0] || null; }
function emailAllowList() { return env('EMAIL_ALLOW_LIST').split(',').map(x => x.trim().toLowerCase()).filter(x => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)); }
const emailAllowed = to => emailAllowList().includes(String(to || '').trim().toLowerCase());

// ---------- The delivery record (real_delivery) ----------
async function record(m, fields) {
  const { rows: [r] } = await db.query(`INSERT INTO real_delivery (message_id, channel, provider, to_masked, status, provider_ref, error)
    VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [m.id, m.channel, fields.provider, fields.to, fields.status, fields.ref || null, fields.error ? String(fields.error).slice(0, 300) : null]);
  return r.id;
}
const update = (id, status, error, ref) => db.query(`UPDATE real_delivery SET status=$2, error=COALESCE($3, error), provider_ref=COALESCE($4, provider_ref), updated_at=now() WHERE id=$1`,
  [id, status, error ? String(error).slice(0, 300) : null, ref || null]);
async function sentLastHour() {
  const { rows: [c] } = await db.query(`SELECT COUNT(*)::int AS n FROM real_delivery WHERE channel='SMS' AND status IN ('QUEUED','SENT','DELIVERED','FAILED')
    AND created_at > now() - interval '1 hour'`);
  return c.n;
}

// ---------- Providers ----------
async function call(url, opts) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), TIMEOUT_MS());
  try {
    const r = await fetch(url, { ...opts, signal: c.signal });
    const text = await r.text();
    let body = null; try { body = JSON.parse(text); } catch { body = text; }
    return { status: r.status, body };
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'The SMS provider did not answer in time' : `The SMS provider could not be reached (${e.cause?.code || e.message})`);
  } finally { clearTimeout(t); }
}
const basic = (u, p) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;
// Every provider answers in one of three words for the outbox: SENT (accepted), DELIVERED, FAILED.
const GATEWAY_STATE = { Pending: 'QUEUED', Processed: 'SENT', Sent: 'SENT', Delivered: 'DELIVERED', Failed: 'FAILED' };

const adapters = {
  // SMS Gateway for Android (open source, https://sms-gate.app), "Local server" on the gateway phone:
  //   POST <SMS_GATEWAY_URL>/message   (Basic auth with the username and password the app shows)
  //   GET  <SMS_GATEWAY_URL>/message/<id>   state: Pending, Processed, Sent, Delivered, Failed
  // The same API runs in the app's "Cloud server" mode at https://api.sms-gate.app/3rdparty/v1.
  android_gateway: {
    ready: () => !!(env('SMS_GATEWAY_URL') && env('SMS_GATEWAY_USER') && env('SMS_GATEWAY_PASSWORD')),
    base: () => env('SMS_GATEWAY_URL').replace(/\/+$/, ''),
    auth: () => basic(env('SMS_GATEWAY_USER'), env('SMS_GATEWAY_PASSWORD')),
    async send(to, text) {
      const headers = { authorization: this.auth(), 'content-type': 'application/json' };
      // Newer app versions take textMessage; older ones take message. One retry in the older form.
      let r = await call(`${this.base()}/message`, { method: 'POST', headers, body: JSON.stringify({ textMessage: { text }, phoneNumbers: [to], withDeliveryReport: true }) });
      if (r.status === 400) r = await call(`${this.base()}/message`, { method: 'POST', headers, body: JSON.stringify({ message: text, phoneNumbers: [to], withDeliveryReport: true }) });
      if (r.status === 401 || r.status === 403) throw new Error('The SMS gateway refused the username or password');
      if (r.status < 200 || r.status >= 300 || !r.body || !r.body.id) throw new Error(`The SMS gateway answered ${r.status}`);
      return { ref: String(r.body.id), status: GATEWAY_STATE[r.body.state] || 'QUEUED' };
    },
    async check(ref) {
      const r = await call(`${this.base()}/message/${encodeURIComponent(ref)}`, { headers: { authorization: this.auth() } });
      if (r.status !== 200 || !r.body) return null;
      const rec = (r.body.recipients || [])[0] || {};
      return { status: GATEWAY_STATE[rec.state || r.body.state] || null, error: rec.error || null };
    },
  },
  // Africa's Talking (https://africastalking.com): AT_USERNAME, AT_API_KEY, optional AT_SENDER_ID; AT_SANDBOX=true for the
  // sandbox. Delivery reports: set the callback URL in the Africa's Talking dashboard to <PUBLIC_BASE_URL>/api/sms/status/africastalking/<SMS_CALLBACK_TOKEN>.
  africastalking: {
    ready: () => !!(env('AT_USERNAME') && env('AT_API_KEY')),
    async send(to, text) {
      const host = env('AT_SANDBOX').toLowerCase() === 'true' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com';
      const form = new URLSearchParams({ username: env('AT_USERNAME'), to, message: text, ...(env('AT_SENDER_ID') ? { from: env('AT_SENDER_ID') } : {}) });
      const r = await call(`${host}/version1/messaging`, { method: 'POST', headers: { apiKey: env('AT_API_KEY'), accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: form });
      const rec = r.body && r.body.SMSMessageData && (r.body.SMSMessageData.Recipients || [])[0];
      if (r.status >= 300 || !rec) throw new Error(`Africa's Talking answered ${r.status}`);
      if (![100, 101, 102].includes(Number(rec.statusCode))) throw new Error(`Africa's Talking did not send it: ${rec.status}`);
      return { ref: rec.messageId, status: 'SENT' };
    },
    callback: b => ({ ref: b.id, status: { Success: 'DELIVERED', Sent: 'SENT', Buffered: 'SENT', Submitted: 'SENT', Failed: 'FAILED', Rejected: 'FAILED' }[b.status] || null, error: b.failureReason || null }),
  },
  // Twilio (https://twilio.com): TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM (a Twilio number or a Messaging Service SID MG...).
  twilio: {
    ready: () => !!(env('TWILIO_ACCOUNT_SID') && env('TWILIO_AUTH_TOKEN') && env('TWILIO_FROM')),
    async send(to, text) {
      const sid = env('TWILIO_ACCOUNT_SID'), from = env('TWILIO_FROM');
      const form = new URLSearchParams({ To: to, Body: text, ...(from.startsWith('MG') ? { MessagingServiceSid: from } : { From: from }) });
      const cb = callbackUrl('twilio'); if (cb) form.set('StatusCallback', cb);
      const r = await call(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, { method: 'POST',
        headers: { authorization: basic(sid, env('TWILIO_AUTH_TOKEN')), 'content-type': 'application/x-www-form-urlencoded' }, body: form });
      if (r.status >= 300 || !r.body || !r.body.sid) throw new Error(`Twilio answered ${r.status}${r.body && r.body.message ? `: ${r.body.message}` : ''}`);
      return { ref: r.body.sid, status: 'SENT' };
    },
    callback: b => ({ ref: b.MessageSid, status: { queued: 'QUEUED', accepted: 'QUEUED', sending: 'SENT', sent: 'SENT', delivered: 'DELIVERED', undelivered: 'FAILED', failed: 'FAILED' }[b.MessageStatus] || null, error: b.ErrorCode ? `Twilio error ${b.ErrorCode}` : null }),
  },
};
function callbackUrl(provider) {
  const base = env('PUBLIC_BASE_URL').replace(/\/+$/, ''), token = env('SMS_CALLBACK_TOKEN');
  return base.startsWith('https://') && token ? `${base}/api/sms/status/${provider}/${token}` : null;
}

// ---------- Real SMS ----------
const log = (...a) => console.warn('[real sms]', ...a);
// Called after an SMS is written to the outbox. Never throws and never holds up the caller.
function afterSms(m) {
  if (!m || m.channel !== 'SMS' || smsProvider() === 'simulated') return;
  sendSms(m).catch(e => log('not sent:', e.message));
}
let chain = Promise.resolve();   // one at a time, so the hourly limit is exact
function sendSms(m) {
  const run = chain.then(() => sendSmsNow(m));
  chain = run.catch(() => {});
  return run;
}
async function sendSmsNow(m) {
  const provider = smsProvider();
  const real = realNumberFor(m.recipient);
  if (!real) return null;   // not on the allow list: nothing is recorded, the SMS stays simulated
  const to = maskNo(real);
  const a = adapters[provider];
  if (!a.ready()) { log(`${provider} is not set up (see docs/Configuration.md); message ${m.id} stays simulated`); return record(m, { provider, to, status: 'FALLBACK', error: `${provider} is not set up` }); }
  if (await sentLastHour() >= maxPerHour()) { log(`hourly limit of ${maxPerHour()} reached; message ${m.id} stays simulated`); return record(m, { provider, to, status: 'SKIPPED_LIMIT', error: `Limit of ${maxPerHour()} real SMS an hour reached` }); }
  const id = await record(m, { provider, to, status: 'QUEUED' });
  try {
    const r = await a.send(real, m.body);
    await update(id, r.status, null, r.ref);
    return id;
  } catch (e) {
    log(`${provider} failed for message ${m.id} to ${to}: ${e.message}. It stays simulated.`);
    await update(id, 'FAILED', e.message);
    return id;
  }
}
// Delivery status from the Android gateway (it has no callback in local mode): asked every 15 seconds for an hour.
async function checkDeliveries() {
  if (smsProvider() !== 'android_gateway' || !adapters.android_gateway.ready()) return 0;
  const { rows } = await db.query(`SELECT id, provider_ref FROM real_delivery WHERE channel='SMS' AND provider='android_gateway' AND provider_ref IS NOT NULL
    AND status IN ('QUEUED','SENT') AND created_at > now() - interval '1 hour' ORDER BY id LIMIT 20`);
  let n = 0;
  for (const r of rows) {
    try {
      const s = await adapters.android_gateway.check(r.provider_ref);
      if (s && s.status && s.status !== 'QUEUED') { await update(r.id, s.status, s.error); n++; }
    } catch (e) { log('status check failed:', e.message); break; }
  }
  return n;
}
// Delivery report posted by Africa's Talking or Twilio.
async function providerCallback(provider, body) {
  const a = adapters[provider];
  if (!a || !a.callback) return false;
  const s = a.callback(body || {});
  if (!s.ref || !s.status) return false;
  const { rowCount } = await db.query(`UPDATE real_delivery SET status=$3, error=COALESCE($4, error), updated_at=now() WHERE provider=$1 AND provider_ref=$2 AND status <> 'DELIVERED'`,
    [provider, String(s.ref), s.status, s.error]);
  return rowCount > 0;
}

// ---------- Real email (EMAIL_PROVIDER) ----------
// null: EMAIL_PROVIDER is not set, the earlier rule applies (real email when SMTP_HOST is set, to anyone).
function emailMode() {
  const p = emailProvider();
  if (!p) return null;
  return p === 'smtp' && env('SMTP_HOST') ? 'smtp' : 'simulated';
}
// May this email go out for real? When not, it stays in the outbox (status OUTBOX) and the reason is recorded.
async function emailGate(m) {
  const mode = emailMode();
  if (mode === null) return { real: !!env('SMTP_HOST') };
  if (mode === 'simulated') return { real: false };
  if (!emailAllowed(m.recipient)) {
    await record(m, { provider: 'smtp', to: maskMail(m.recipient), status: 'SKIPPED_NOT_ALLOWED', error: 'Not on EMAIL_ALLOW_LIST' });
    return { real: false };
  }
  return { real: true };
}
async function emailResult(m, ok, error) {
  if (emailMode() !== 'smtp') return;
  await record(m, { provider: 'smtp', to: maskMail(m.recipient), status: ok ? 'SENT' : 'FAILED', error });
  if (!ok) console.warn('[real email]', `message ${m.id} to ${maskMail(m.recipient)} failed: ${error}. It stays in the outbox.`);
}

// ---------- Inbound SMS (SMS_INBOUND_ENABLED) ----------
// The provider's inbound format, as { from, text }. Android gateway webhook "sms:received", Africa's Talking, Twilio.
function inboundOf(provider, b) {
  b = b || {};
  if (provider === 'android_gateway') return b.event === 'sms:received' && b.payload ? { from: b.payload.phoneNumber || b.payload.sender, text: b.payload.message || b.payload.text } : null;
  if (provider === 'africastalking') return b.from ? { from: b.from, text: b.text } : null;
  if (provider === 'twilio') return b.From ? { from: b.From, text: b.Body } : null;
  return null;
}
const HELP = 'GoPay: text BILL and the 6-digit pay code, for example BILL 123456. Never send your PIN by SMS.';
// Returns the reply text (sent as a normal SMS to the demo number, so it shows in the simulator and on the real phone).
async function inboundReply(from, text) {
  const demo = demoFor(from);
  if (!demo) return null;   // only mapped phones get an answer
  const t = String(text || '').trim();
  const m = /^BILL\s+(\d{6})$/i.exec(t);
  if (!m) return /\bPIN\b/i.test(t) || /^\d{4,6}$/.test(t) ? 'GoPay never asks for your PIN by SMS. Do not send it to anyone. To see a bill, text BILL and the 6-digit pay code.' : HELP;
  const { rows: [o] } = await db.query(`SELECT o.reference, o.status, o.currency, o.amount_due, o.due_date, o.paid_at, o.citizen_msisdn, s.name AS service, a.code AS agency
      FROM pay_code p JOIN payment_obligation o ON o.reference=p.reference JOIN service s ON s.id=o.service_id JOIN agency a ON a.id=o.agency_id WHERE p.code=$1`, [m[1]]);
  if (!o || digits(o.citizen_msisdn) !== digits(demo)) return `GoPay: no bill with pay code ${m[1]} for this phone. Check the code on your bill SMS.`;
  const n = require('./service');
  const amount = n.money(o.currency, o.amount_due);
  if (o.status === 'PAID') return `Ref ${o.reference}: ${o.agency} ${o.service} ${amount} is PAID (${n.day(o.paid_at)}). Thank you.`;
  if (o.status !== 'UNPAID') return `Ref ${o.reference}: ${o.agency} ${o.service} is ${String(o.status).toLowerCase()}. Nothing to pay.`;
  const pc = require('../p2g/payCode');
  return n.fit(`Ref ${o.reference}: ${o.agency} ${o.service} ${amount}${o.due_date ? ` due ${n.day(o.due_date)}` : ''}, UNPAID.`, ` Pay now: ${pc.payLink(m[1])}`);
}
async function inbound(provider, body) {
  if (!inboundOn() || provider !== smsProvider()) return { handled: false };
  const msg = inboundOf(provider, body);
  if (!msg || !msg.from) return { handled: false };
  const demo = demoFor(msg.from);
  const reply = await inboundReply(msg.from, msg.text);
  const { audit } = require('../audit');
  // The text itself is not kept (it could hold a PIN): only who wrote and which command.
  await audit('sms-inbound', 'SMS_INBOUND', 'phone', maskNo(msg.from), { known: !!demo, command: /^\s*BILL\s+\d{6}\s*$/i.test(String(msg.text || '')) ? 'BILL' : 'OTHER' });
  if (!reply) return { handled: true, replied: false };
  const n = require('./service');
  const sent = await n.send({ channel: 'SMS', type: 'SMS_REPLY', recipient: demo, body: reply, dedupeKey: `inbound:${crypto.randomUUID()}` });
  return { handled: true, replied: !!sent };
}

// ---------- Background ----------
function start() {
  if (smsProvider() !== 'android_gateway') return;
  const t = setInterval(() => checkDeliveries().catch(e => log(e.message)), 15000);
  t.unref();
}
// What the outbox shows for a message's real delivery (the latest attempt).
async function deliveriesFor(ids) {
  if (!ids.length) return new Map();
  const { rows } = await db.query(`SELECT DISTINCT ON (message_id) message_id, provider, to_masked, status, error, updated_at FROM real_delivery
    WHERE message_id = ANY($1) ORDER BY message_id, id DESC`, [ids]);
  return new Map(rows.map(r => [Number(r.message_id), { provider: r.provider, to: r.to_masked, status: r.status, error: r.error, at: r.updated_at }]));
}
const realOn = () => smsProvider() !== 'simulated' || emailMode() === 'smtp';

module.exports = { smsProvider, emailProvider, emailMode, inboundOn, deviceMap, realNumberFor, demoFor, emailAllowList, emailAllowed, maxPerHour,
  afterSms, sendSms, checkDeliveries, providerCallback, emailGate, emailResult, inbound, inboundReply, inboundOf, start, deliveriesFor, realOn, maskNo, maskMail, adapters };
