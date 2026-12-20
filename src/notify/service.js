// Notification service: SMS (simulated log), email (outbox, or real sending when SMTP is set in .env) and in-app messages.
// It only reacts to events the app already records in the audit trail; it never takes part in a payment.
const QRCode = require('qrcode');
const db = require('../db');
const { audit } = require('../audit');
const { HttpError } = require('../errors');

const SMS_MAX = 160;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ---------- Small helpers ----------
const money = (cur, v) => `${cur} ${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// Dates in APP_TIMEZONE (default Africa/Monrovia), whatever the clock of this computer.
const time = require('../util/time');
const day = v => time.dayLabel(v);
const isoDay = d => time.calendarDay(d);
// Plain text only: no em or en dashes, no emoji, single spaces.
const plain = t => String(t || '').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7E\n -ÿ]/g, '').replace(/[ \t]+/g, ' ').trim();
// An SMS must fit in one 160 character message.
function smsText(t) { const s = plain(t).replace(/\n+/g, ' '); return s.length <= SMS_MAX ? s : `${s.slice(0, SMS_MAX - 3).trimEnd()}...`; }

function mask(channel, r) {
  const v = String(r || '');
  if (channel === 'SMS') { const d = v.replace(/\D/g, ''); return d.length > 4 ? `****${d.slice(-4)}` : '****'; }
  if (channel === 'EMAIL') { const [u, dom] = v.split('@'); return dom ? `${u.slice(0, 1)}***@${dom}` : '***'; }
  return v;
}
const validPhone = v => /^\+?\d{7,15}$/.test(String(v || '').replace(/[\s-]/g, ''));
const validEmail = v => /^[^\s@]{1,64}@[^\s@]{1,190}\.[A-Za-z]{2,}$/.test(String(v || '').trim());
const cleanPhone = v => (v ? String(v).replace(/[\s-]/g, '') : null);

// ---------- Settings per agency (Part 5) ----------
const DEFAULTS = { sms_on: true, email_on: true, ussd_on: true, qr_on: true, integrity_l1_on: true, integrity_l2_on: true, reminder_days: 2, support_phone: null, support_email: null, sender_name: null };
// USSD feature-phone payments: off unless USSD_ENABLED=true. The short code is a demo value; in production the mobile
// network operator or USSD aggregator assigns it.
const ussdEnabled = () => String(process.env.USSD_ENABLED || '').trim().toLowerCase() === 'true';
const ussdCode = () => (process.env.USSD_SHORT_CODE || '*227#').trim();
async function settings(agencyId, client = db) {
  if (!agencyId) return { ...DEFAULTS };
  const { rows: [s] } = await client.query('SELECT * FROM agency_settings WHERE agency_id=$1', [agencyId]);
  const { rows: [a] } = await client.query('SELECT code, name FROM agency WHERE id=$1', [agencyId]);
  const out = { ...DEFAULTS, ...(s || {}), agency_id: Number(agencyId) };
  out.sender = plain(out.sender_name || (a && a.code) || 'GoPay');
  out.agency_name = a ? a.name : '';
  out.ussd_enabled = ussdEnabled();
  out.ussd_code = ussdCode();
  out.pay_codes_enabled = require('../p2g/payCode').enabled();
  return out;
}
async function saveSettings(agencyId, body, actor) {
  const days = Number(body.reminderDays ?? 2);
  if (!Number.isInteger(days) || days < 0 || days > 60) throw new HttpError(400, 'Reminder days must be a whole number from 0 to 60');
  const phone = body.supportPhone ? String(body.supportPhone).trim() : null;
  const email = body.supportEmail ? String(body.supportEmail).trim() : null;
  const sender = body.senderName ? plain(body.senderName).slice(0, 20) : null;
  if (phone && !validPhone(phone)) throw new HttpError(400, 'Support phone must be digits, for example 0886000000');
  if (email && !validEmail(email)) throw new HttpError(400, 'Support email is not valid');
  if (sender && !/^[A-Za-z0-9 .-]{2,20}$/.test(sender)) throw new HttpError(400, 'Sender name must be 2 to 20 letters, digits, spaces, dots or dashes');
  const v = [agencyId, body.smsOn !== false, body.emailOn !== false, days, phone, email, sender, actor];
  await db.query(`INSERT INTO agency_settings (agency_id, sms_on, email_on, reminder_days, support_phone, support_email, sender_name, updated_at, updated_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,now(),$8) ON CONFLICT (agency_id) DO UPDATE SET sms_on=$2, email_on=$3, reminder_days=$4, support_phone=$5,
    support_email=$6, sender_name=$7, updated_at=now(), updated_by=$8`, v);
  // Only changed when the caller sends it, so older clients keep the current value.
  if (typeof body.ussdOn === 'boolean') await db.query('UPDATE agency_settings SET ussd_on=$2 WHERE agency_id=$1', [agencyId, body.ussdOn]);
  if (typeof body.qrOn === 'boolean') await db.query('UPDATE agency_settings SET qr_on=$2 WHERE agency_id=$1', [agencyId, body.qrOn]);
  if (typeof body.integrityL1On === 'boolean') await db.query('UPDATE agency_settings SET integrity_l1_on=$2 WHERE agency_id=$1', [agencyId, body.integrityL1On]);
  if (typeof body.integrityL2On === 'boolean') await db.query('UPDATE agency_settings SET integrity_l2_on=$2 WHERE agency_id=$1', [agencyId, body.integrityL2On]);
  await audit(actor, 'NOTIFICATION_SETTINGS_CHANGED', 'agency', agencyId, { smsOn: v[1], emailOn: v[2], reminderDays: days, supportPhone: phone, supportEmail: email, senderName: sender,
    ...(typeof body.ussdOn === 'boolean' ? { ussdOn: body.ussdOn } : {}),
    ...(typeof body.qrOn === 'boolean' ? { qrOn: body.qrOn } : {}),
    ...(typeof body.integrityL1On === 'boolean' ? { integrityL1On: body.integrityL1On } : {}),
    ...(typeof body.integrityL2On === 'boolean' ? { integrityL2On: body.integrityL2On } : {}) });
  return settings(agencyId);
}

// ---------- Sending ----------
// Real email: EMAIL_PROVIDER unset keeps the earlier rule (SMTP_HOST set = real email). EMAIL_PROVIDER=smtp sends only to
// EMAIL_ALLOW_LIST; EMAIL_PROVIDER=simulated never sends (src/notify/realSend.js).
const real = () => require('./realSend');
const smtpOn = () => { const mode = real().emailMode(); return mode === null ? !!process.env.SMTP_HOST : mode === 'smtp'; };
const emailGoesOut = to => smtpOn() && (real().emailMode() === null || real().emailAllowed(to));
// One message on one channel. dedupeKey makes every send safe to repeat: the same key is never sent twice.
async function send(m, client = db) {
  const status = m.channel === 'SMS' ? 'SIMULATED' : m.channel === 'EMAIL' ? (emailGoesOut(m.recipient) ? 'QUEUED' : 'OUTBOX') : 'DELIVERED';
  const body = m.channel === 'SMS' ? smsText(m.body) : plain(m.body);
  const { rows: [row] } = await client.query(
    `INSERT INTO message (channel, type, agency_id, user_id, recipient, subject, body, item_type, item_id, link, status, attachment, dedupe_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (dedupe_key) DO NOTHING RETURNING *`,
    [m.channel, m.type, m.agencyId || null, m.userId || null, String(m.recipient), m.subject ? plain(m.subject) : null, body,
      m.itemType || null, m.itemId != null ? String(m.itemId) : null, m.link || null, status, m.attachment || null,
      m.dedupeKey ? `${m.dedupeKey}:${m.channel}:${m.recipient}` : null]);
  if (row && status === 'QUEUED') deliverEmails().catch(e => console.error('email', e.message));
  if (row) require('../live/bus').signal('message', { id: Number(row.id), channel: row.channel, recipient: row.recipient });   // live phones (MOBILE_DEVICE_MODE)
  // Real phones and inboxes (SMS_PROVIDER, EMAIL_PROVIDER): a copy to a mapped real phone, or the allow-list note. Never waits.
  if (row && m.channel === 'SMS' && client === db) real().afterSms(row);   // only once the outbox row is committed
  if (row && m.channel === 'EMAIL' && status === 'OUTBOX' && real().emailMode() === 'smtp') real().emailGate(row).catch(e => console.error('email', e.message));
  return row || null;
}

// The official receipt PDF for an email whose attachment is "RECEIPT:<receipt no>" (loaded late: it needs the db module ready).
const official = () => require('../p2g/officialReceipt');
async function receiptAttachment(a) {
  if (!a || !a.startsWith('RECEIPT:')) return [];
  const out = await official().pdf(a.slice(8));
  return out ? [{ filename: `receipt-${out.data.receiptNo}.pdf`, content: out.buffer, contentType: 'application/pdf' }] : [];
}

let transport;
async function deliverEmails() {
  if (!smtpOn()) return;
  const { rows } = await db.query(`UPDATE message SET status='SENDING' WHERE id IN (SELECT id FROM message WHERE channel='EMAIL' AND status='QUEUED' ORDER BY id LIMIT 20) RETURNING *`);
  if (!rows.length) return;
  transport ||= require('nodemailer').createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true', auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined });
  for (const m of rows) {
    try {
      const attachments = m.attachment && m.attachment.startsWith('QR:')
        ? [{ filename: 'payment-notice-qr.png', content: await QRCode.toBuffer(m.attachment.slice(3), { margin: 2, width: 320 }) }]
        : await receiptAttachment(m.attachment);
      await transport.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to: m.recipient, subject: m.subject || 'GoPay Liberia', text: m.body, attachments });
      await db.query(`UPDATE message SET status='SENT' WHERE id=$1`, [m.id]);
      await real().emailResult(m, true).catch(() => {});
    } catch (e) {
      await db.query(`UPDATE message SET status='FAILED', error=$2 WHERE id=$1`, [m.id, String(e.message).slice(0, 300)]);
      await real().emailResult(m, false, String(e.message).slice(0, 300)).catch(() => {});
    }
  }
}

// A portal user: in-app message, plus an email copy when the user has an email and email is on for their agency.
async function toUser(u, n) {
  const out = [await send({ ...n, channel: 'IN_APP', userId: u.id, recipient: u.username, agencyId: n.agencyId ?? u.agency_id })];
  if (u.email) {
    const s = await settings(u.agency_id);
    if (s.email_on) out.push(await send({ ...n, channel: 'EMAIL', recipient: u.email, agencyId: n.agencyId ?? u.agency_id,
      subject: n.subject || n.body.slice(0, 80), body: `${n.body}\n\nOpen GoPay Liberia to see it.` }));
  }
  return out.filter(Boolean);
}
async function usersWhere(sql, params) { return (await db.query(`SELECT id, username, full_name, email, role, agency_id FROM app_user WHERE active AND ${sql}`, params)).rows; }
const agencyUsers = (agencyId, roles) => usersWhere('agency_id=$1 AND role = ANY($2)', [agencyId, roles]);
const admins = () => usersWhere(`role='ADMIN'`, []);
async function toUsers(users, n) { const out = []; for (const u of users) out.push(...await toUser(u, n)); return out; }

// A citizen: SMS to the phone and/or email, each only when that channel is on for the agency.
async function toCitizen({ agencyId, phone, email, sms, subject, emailBody, attachment, ...n }) {
  const s = await settings(agencyId);
  const out = [];
  if (phone && s.sms_on) out.push(await send({ ...n, agencyId, channel: 'SMS', recipient: cleanPhone(phone), body: sms }));
  if (email && s.email_on) {
    const help = s.support_phone || s.support_email ? `\n\nQuestions? ${[s.support_phone && `Call ${s.support_phone}`, s.support_email && `email ${s.support_email}`].filter(Boolean).join(' or ')}.` : '';
    out.push(await send({ ...n, agencyId, channel: 'EMAIL', recipient: String(email).trim(), subject, body: `${emailBody}${help}\n\n${s.agency_name || s.sender}`, attachment }));
  }
  return out.filter(Boolean);
}

// ---------- P2G: citizen and agency messages (Part 2) ----------
async function obligation(ref) {
  const { rows: [o] } = await db.query(
    `SELECT o.*, s.name AS service_name, s.code AS service_code,
            (SELECT al.alias FROM agency_alias al WHERE al.agency_id=o.agency_id AND al.payment_type=o.payment_type ORDER BY al.alias LIMIT 1) AS alias
       FROM payment_obligation o JOIN service s ON s.id=o.service_id WHERE o.reference=$1`, [ref]);
  return o;
}
const hasContact = o => !!(o.citizen_msisdn || o.citizen_email);

// An SMS that keeps its end (code and link) whole: only the start is shortened when the text is too long.
function fit(head, tail) {
  const room = SMS_MAX - tail.length;
  const h = plain(head).replace(/\n+/g, ' ');
  return (h.length <= room ? h : `${h.slice(0, room - 3).trimEnd()}...`) + tail;
}

// Pay codes on (PAY_CODES_ENABLED): every message starts with the reference, and carries the 6-digit pay code, the
// Pay now link and, when USSD is on, the direct dial *227*<code>#. The QR notice is attached only when the agency keeps it on.
async function billMessageWithCode(o, kind, key, s) {
  const pc = require('../p2g/payCode');
  const code = await pc.codeFor(o.reference);
  const link = pc.payLink(code);
  const amount = money(o.currency, o.amount_due);
  const due = o.due_date ? ` due ${day(o.due_date)}` : '';
  const ussd = ussdEnabled() && s.ussd_on;
  const qr = s.qr_on && !!o.alias;
  const lead = kind === 'BILL_ISSUED' ? '' : kind === 'REMINDER_DUE' ? 'Reminder, due today: ' : 'Reminder: ';
  const sms = fit(`Ref ${o.reference}: ${s.sender} ${lead}${o.service_name} ${amount}${due}.`, ` Pay code ${code}. Pay now: ${link}`);
  const subject = `${o.reference}: ${kind === 'BILL_ISSUED' ? 'Payment notice' : 'Payment reminder'}, ${o.service_name} ${amount}`;
  let n = 0;
  const way = t => `${++n}. ${t}`;
  const emailBody = [`Reference: ${o.reference}`, `Pay code: ${code}`, '', `Dear ${o.taxpayer_name},`, '',
    kind === 'BILL_ISSUED' ? `${s.agency_name || s.sender} has issued a payment notice.` : `This is a reminder that this payment is not yet received${kind === 'REMINDER_DUE' ? ' and is due today' : ''}.`, '',
    `Service: ${o.service_name}`, `Amount: ${amount}`, o.due_date ? `Due date: ${day(o.due_date)}` : null, '',
    'Ways to pay:',
    way(`Pay now: ${link}`),
    way(`Any bank or mobile wallet app: choose Pay government and type the reference ${o.reference}.`),
    qr ? way('Scan the QR code on the attached payment notice with your wallet app.') : null,
    ussd ? way(`Any phone, no internet needed: dial ${pc.directDial(code)}, check the amount, press 1 to confirm and enter your wallet PIN.`) : null]
    .filter(x => x !== null).join('\n');
  const out = await toCitizen({ agencyId: o.agency_id, phone: o.citizen_msisdn, email: o.citizen_email, sms, subject, emailBody,
    attachment: qr ? `QR:GOPAY:${o.alias}:${o.reference}` : null, type: kind, itemType: 'reference', itemId: o.reference, dedupeKey: key });
  if (ussd && o.citizen_msisdn && s.sms_on) {
    const how = await send({ agencyId: o.agency_id, channel: 'SMS', recipient: cleanPhone(o.citizen_msisdn), type: 'USSD_HOW_TO', itemType: 'reference', itemId: o.reference,
      dedupeKey: `${key}:ussd`, body: `Ref ${o.reference}: No smartphone? Dial ${pc.directDial(code)} and confirm with your wallet PIN.` });
    if (how) out.push(how);
  }
  return out;
}

async function billMessage(o, kind, key) {
  const s = await settings(o.agency_id);
  if (s.pay_codes_enabled) return billMessageWithCode(o, kind, key, s);
  const amount = money(o.currency, o.amount_due);
  const due = o.due_date ? ` due ${day(o.due_date)}` : '';
  const lead = kind === 'BILL_ISSUED' ? '' : kind === 'REMINDER_DUE' ? 'Reminder, due today: ' : 'Reminder: ';
  const sms = `${s.sender}: ${lead}${o.service_name} ${amount}${due}. Pay from any bank or mobile wallet with reference ${o.reference}.`;
  const subject = `${kind === 'BILL_ISSUED' ? 'Payment notice' : 'Payment reminder'} ${o.reference}: ${o.service_name} ${amount}`;
  const ussd = ussdEnabled() && s.ussd_on;
  const typeChoice = o.payment_type === 'CUSTOMS' ? '2 Customs duty' : '1 Domestic fee';
  const emailBody = [`Dear ${o.taxpayer_name},`, '',
    kind === 'BILL_ISSUED' ? `${s.agency_name || s.sender} has issued a payment notice.` : `This is a reminder that this payment is not yet received${kind === 'REMINDER_DUE' ? ' and is due today' : ''}.`, '',
    `Service: ${o.service_name}`, `Amount: ${amount}`, o.due_date ? `Due date: ${day(o.due_date)}` : null, `Reference: ${o.reference}`, '',
    ...(ussd ? ['Ways to pay:',
      '1. Any bank or mobile wallet app: choose Pay government and type the reference.',
      ...(s.qr_on ? ['2. Scan the QR code on the attached payment notice with your wallet app.'] : []),
      `${s.qr_on ? 3 : 2}. Any phone, no internet needed: dial ${ussdCode()}, choose 1 Pay government, then ${typeChoice}, enter reference ${o.reference}, check the amount, press 1 to confirm and enter your wallet PIN.`]
      : [s.qr_on ? 'Pay from any bank or mobile wallet: choose Pay government, then scan the QR code on the attached payment notice or type the reference.'
        : 'Pay from any bank or mobile wallet: choose Pay government, then type the reference.'])]
    .filter(x => x !== null).join('\n');
  const out = await toCitizen({ agencyId: o.agency_id, phone: o.citizen_msisdn, email: o.citizen_email, sms, subject, emailBody,
    attachment: o.alias && s.qr_on ? `QR:GOPAY:${o.alias}:${o.reference}` : null, type: kind, itemType: 'reference', itemId: o.reference, dedupeKey: key });
  // A second short SMS for citizens without a smartphone (bill and reminders), when the agency shows USSD steps.
  if (ussd && o.citizen_msisdn && s.sms_on) {
    const how = await send({ agencyId: o.agency_id, channel: 'SMS', recipient: cleanPhone(o.citizen_msisdn), type: 'USSD_HOW_TO', itemType: 'reference', itemId: o.reference,
      dedupeKey: `${key}:ussd`, body: `${s.sender}: No smartphone? Dial ${ussdCode()}, choose 1 Pay government, enter ref ${o.reference}, confirm with your wallet PIN.` });
    if (how) out.push(how);
  }
  return out;
}

async function paymentReceived(ref, key) {
  const o = await obligation(ref);
  if (!o || o.status !== 'PAID') return [];
  const s = await settings(o.agency_id);
  const { rows: [rc] } = await db.query(`SELECT * FROM receipt WHERE reference=$1 AND party='CITIZEN' ORDER BY issued_at DESC LIMIT 1`, [ref]);
  const amount = money(o.currency, rc ? rc.amount : o.amount_due);
  const receiptNo = rc ? rc.receipt_no : 'pending';
  const out = [];
  // Official receipt (OFFICIAL_RECEIPTS_ENABLED): the email carries the PDF and its link, and a second SMS carries the link
  // (the first SMS stays as it was).
  const pdfLink = rc && official().enabled() ? await official().linkFor(rc.receipt_no) : null;
  if (hasContact(o)) {
    out.push(...await toCitizen({ agencyId: o.agency_id, phone: o.citizen_msisdn, email: o.citizen_email, type: 'PAYMENT_RECEIVED', itemType: 'reference', itemId: ref, dedupeKey: key,
      sms: s.pay_codes_enabled ? `Ref ${ref}: ${s.sender} payment received, ${amount} on ${day(o.paid_at)}. Receipt ${receiptNo}. Thank you.`
        : `${s.sender}: Payment received for ${ref}: ${amount} on ${day(o.paid_at)}. Receipt ${receiptNo}. Thank you.`,
      subject: s.pay_codes_enabled ? `${ref}: Payment received, receipt ${receiptNo}` : `Payment received ${ref}: receipt ${receiptNo}`,
      emailBody: [...(s.pay_codes_enabled ? [`Reference: ${ref}`, ''] : []), `Dear ${o.taxpayer_name},`, '', 'We have received your payment. Thank you.', '', `Receipt number: ${receiptNo}`, `Reference: ${ref}`,
        `Service: ${o.service_name}`, `Amount: ${amount}`, `Date: ${day(o.paid_at)}`,
        ...(pdfLink ? ['', 'Your official receipt is attached (PDF).', `Open it online: ${pdfLink}`] : [])].join('\n'),
      attachment: pdfLink ? `RECEIPT:${receiptNo}` : null }));
    if (pdfLink && o.citizen_msisdn && s.sms_on) {
      out.push(await send({ agencyId: o.agency_id, channel: 'SMS', recipient: cleanPhone(o.citizen_msisdn), type: 'PAYMENT_RECEIPT_LINK', itemType: 'reference',
        itemId: ref, dedupeKey: `${key}:receipt`, body: fit(`${s.sender} official receipt ${receiptNo}:`, ` ${pdfLink}`) }));
    }
  }
  out.push(...await toUsers(await agencyUsers(o.agency_id, ['REVENUE_ADMIN']), { type: 'PAYMENT_RECEIVED_AGENCY', agencyId: o.agency_id,
    body: `Payment received: ${ref}, ${amount}, receipt ${receiptNo}`, itemType: 'reference', itemId: ref, link: `#/p2g/reference/${ref}`, dedupeKey: `${key}:agency` }));
  return out;
}

// "Send reminder" on an UNPAID reference, by a revenue officer.
async function remindNow(ref, user) {
  const o = await obligation(ref);
  if (!o) throw new HttpError(404, 'Not found');
  if (o.status !== 'UNPAID') throw new HttpError(409, `A ${o.status.toLowerCase()} reference is not reminded`);
  if (!hasContact(o)) throw new HttpError(409, 'This reference has no citizen phone or email');
  const sent = await billMessage(o, 'REMINDER', `remind:${ref}:${Date.now()}`);
  if (!sent.length) throw new HttpError(409, 'SMS and email are both switched off for this agency');
  await audit(user.username, 'REMINDER_SENT', 'payment', ref, { channels: sent.map(m => m.channel) });
  return sent;
}

// Automatic reminders: X days before the due date (X per agency) and on the due date. Never for PAID or CANCELLED.
async function runReminders(today = new Date()) {
  const t = isoDay(today);
  const { rows } = await db.query(
    `SELECT o.reference, o.due_date::text AS due, COALESCE(st.reminder_days, 2) AS days FROM payment_obligation o
       LEFT JOIN agency_settings st ON st.agency_id=o.agency_id
      WHERE o.status='UNPAID' AND o.due_date IS NOT NULL AND (o.citizen_msisdn IS NOT NULL OR o.citizen_email IS NOT NULL)
        AND o.due_date >= $1::date AND o.due_date - COALESCE(st.reminder_days, 2) <= $1::date`, [t]);
  const out = [];
  for (const r of rows) {
    const o = await obligation(r.reference);
    if (!o || o.status !== 'UNPAID') continue;
    out.push(...await billMessage(o, r.due === t ? 'REMINDER_DUE' : 'REMINDER', `auto:${r.reference}:${r.due === t ? 'due' : 'before'}`));
  }
  return out;
}

// RS-B3: reconciliation found a payment committed at the switch that the collection service never recorded (like payment B).
async function flagMissingCredits(agencyId, differences) {
  const out = [];
  for (const d of differences || []) {
    if (!/not recorded by the collection service/.test(d.issue || '')) continue;
    out.push(...await toUsers(await agencyUsers(agencyId, ['REVENUE_ADMIN']), { type: 'CREDIT_MISSING', agencyId,
      body: `Check needed: ${d.reference || 'a payment'} ${d.hubAmount ? `(${d.hubAmount})` : ''} was committed at the switch but not credited to the agency. Transfer ${d.transferId}.`,
      itemType: 'reference', itemId: d.reference || d.transferId, link: '#/p2g/reports', dedupeKey: `recon:${d.transferId}` }));
  }
  return out;
}

// ---------- G2P staff tasks (Part 3) ----------
async function batchInfo(id) {
  const { rows: [b] } = await db.query('SELECT * FROM batch WHERE id=$1', [id]);
  if (!b) return null;
  const { rows } = await db.query(`SELECT currency, COUNT(*)::int AS n, SUM(amount) AS total FROM batch_record WHERE batch_id=$1 AND amount IS NOT NULL
    AND status NOT IN ('REJECTED_AT_VALIDATION','EXCLUDED') GROUP BY currency ORDER BY currency`, [id]);
  b.count = rows.reduce((n, r) => n + r.n, 0);
  b.totals = rows.map(r => money(r.currency, r.total)).join(' and ') || 'no amount';
  return b;
}
async function maker(b) {
  return (await usersWhere('username=$1', [b.submitted_by || b.created_by]));
}
const STATUS_WORDS = { COMPLETED: 'completed', PARTIALLY_COMPLETED: 'partially completed', FAILED: 'failed' };
async function batchEvent(ev) {
  const b = await batchInfo(ev.entity_id);
  if (!b) return [];
  const key = `audit:${ev.id}`;
  const n = { agencyId: b.agency_id, itemType: 'batch', itemId: b.id, link: `#/batch/${b.id}`, dedupeKey: key };
  const name = `Batch #${b.id} ${b.programme}`;
  switch (ev.action) {
    case 'SUBMITTED':
      return toUsers(await agencyUsers(b.agency_id, ['CHECKER']), { ...n, type: 'BATCH_SUBMITTED', subject: `${name} waiting for your approval`,
        body: `${name} waiting for your approval: ${b.count} payments, ${b.totals}` });
    case 'APPROVED':
      return toUsers(await maker(b), { ...n, type: 'BATCH_APPROVED', body: `${name} was approved by ${ev.actor}${b.scheduled_at ? `, scheduled for ${day(b.scheduled_at)}` : ''}.` });
    case 'REJECTED':
      return toUsers(await maker(b), { ...n, type: 'BATCH_REJECTED', body: `${name} was rejected by ${ev.actor}. Reason: ${ev.details?.reason || b.reject_reason || 'not given'}` });
    case 'HELD_INSUFFICIENT_FUNDS':
      return toUsers(await maker(b), { ...n, type: 'BATCH_HELD', body: `${name} is held: not enough funds. ${String(b.status_message || '').replace(/^Held: not enough funds\.\s*/, '')}` });
    case 'EXECUTION_FINISHED': {
      const d = ev.details || {};
      const out = await toUsers(await maker(b), { ...n, type: 'BATCH_FINISHED', subject: `${name} ${STATUS_WORDS[d.status] || d.status}`,
        body: `${name} ${STATUS_WORDS[d.status] || String(d.status).toLowerCase()}: ${d.completed} paid, ${d.failed} failed.` });
      if (d.failed) out.push(...await toUsers(await maker(b), { ...n, type: 'FAILED_RECORDS_READY', dedupeKey: `${key}:failed`,
        body: `${name}: ${d.failed} failed record(s) are ready to fix and resubmit.` }));
      return out;
    }
    default: return [];
  }
}

// ---------- Event loop over the audit trail ----------
const HANDLED = ['OBLIGATION_CREATED', 'PAID_AND_SPLIT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'HELD_INSUFFICIENT_FUNDS', 'EXECUTION_FINISHED'];
async function handle(ev) {
  if (ev.entity === 'batch') return batchEvent(ev);
  if (ev.action === 'OBLIGATION_CREATED') {
    const o = await obligation(ev.entity_id);
    return o && o.status === 'UNPAID' && hasContact(o) ? billMessage(o, 'BILL_ISSUED', `audit:${ev.id}`) : [];
  }
  if (ev.action === 'PAID_AND_SPLIT') return paymentReceived(ev.entity_id, `audit:${ev.id}`);
  return [];
}
let running = false;
async function processEvents() {
  if (running) return 0;
  running = true;
  let n = 0;
  try {
    const { rows: [c] } = await db.query('SELECT last_audit_id FROM notify_cursor WHERE id=1');
    if (!c) return 0;
    // Events not handled yet. Looking back over recent IDs too catches an event whose transaction committed late.
    const { rows } = await db.query(
      `SELECT a.* FROM audit_log a WHERE a.id > GREATEST($1, COALESCE((SELECT MAX(audit_id) FROM notify_seen), 0) - 2000)
          AND a.action = ANY($2) AND NOT EXISTS (SELECT 1 FROM notify_seen s WHERE s.audit_id = a.id) ORDER BY a.id LIMIT 200`,
      [c.last_audit_id, HANDLED]);
    for (const ev of rows) {
      try { await handle(ev); } catch (e) { console.error('notify', ev.action, ev.entity_id, e.message); }
      await db.query('INSERT INTO notify_seen (audit_id) VALUES ($1) ON CONFLICT DO NOTHING', [ev.id]);
      n++;
    }
  } finally { running = false; }
  return n;
}

function startNotifier() {
  const a = setInterval(() => processEvents().catch(e => console.error('notify', e.message)), 3000);
  const b = setInterval(() => runReminders().catch(e => console.error('reminders', e.message)), 15 * 60 * 1000);
  setTimeout(() => runReminders().catch(() => {}), 20000).unref();
  a.unref(); b.unref();
}

module.exports = { send, toUser, toUsers, toCitizen, agencyUsers, admins, settings, saveSettings, billMessage, paymentReceived, remindNow, runReminders,
  flagMissingCredits, processEvents, startNotifier, ussdEnabled, fit, ussdCode, mask, smsText, plain, money, day, validPhone, validEmail, cleanPhone, SMS_MAX,
  deliverEmails, smtpOn, _setTransport: t => { transport = t; } };   // _setTransport: tests only (a fake mail transport)
