// Notifications (bell, messages per item, log, settings, reminders) and issue tickets (report a problem).
const express = require('express');
const db = require('../db');
const { requireRole, assertAgency } = require('../auth');
const { audit } = require('../audit');
const { HttpError } = require('../errors');
const n = require('./service');

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const view = m => ({ id: m.id, channel: m.channel, type: m.type, recipient: n.mask(m.channel, m.recipient), subject: m.subject, body: m.body,
  itemType: m.item_type, itemId: m.item_id, link: m.link, status: m.status,
  attachment: m.attachment ? (m.attachment.startsWith('RECEIPT:') ? 'Official receipt (PDF)' : 'Payment notice with QR code') : null,
  readAt: m.read_at, createdAt: m.created_at, agencyId: m.agency_id });

// ---------- Notifications ----------
const notify = express.Router();

// The bell: this user's in-app messages and the unread count.
notify.get('/mine', requireRole(), wrap(async (req, res) => {
  const { rows } = await db.query(`SELECT * FROM message WHERE channel='IN_APP' AND user_id=$1 ORDER BY id DESC LIMIT 30`, [req.user.id]);
  const { rows: [c] } = await db.query(`SELECT COUNT(*)::int AS n FROM message WHERE channel='IN_APP' AND user_id=$1 AND read_at IS NULL`, [req.user.id]);
  res.json({ unread: c.n, items: rows.map(view) });
}));
notify.post('/read-all', requireRole(), wrap(async (req, res) => {
  await db.query(`UPDATE message SET read_at=now() WHERE channel='IN_APP' AND user_id=$1 AND read_at IS NULL`, [req.user.id]);
  res.json({ ok: true });
}));
notify.post('/:id/read', requireRole(), wrap(async (req, res) => {
  const { rows: [m] } = await db.query(`UPDATE message SET read_at=COALESCE(read_at, now()) WHERE id=$1 AND user_id=$2 AND channel='IN_APP' RETURNING *`,
    [Number(req.params.id) || 0, req.user.id]);
  if (!m) throw new HttpError(404, 'Not found');
  res.json(view(m));
}));

// Admin: every message, filterable by channel and type.
notify.get('/log', requireRole('ADMIN'), wrap(async (req, res) => {
  const p = [], w = [];
  if (req.query.channel) { p.push(String(req.query.channel)); w.push(`m.channel=$${p.length}`); }
  if (req.query.type) { p.push(String(req.query.type)); w.push(`m.type=$${p.length}`); }
  if (req.query.agencyId) { p.push(Number(req.query.agencyId)); w.push(`m.agency_id=$${p.length}`); }
  const { rows } = await db.query(`SELECT m.*, a.code AS agency_code FROM message m LEFT JOIN agency a ON a.id=m.agency_id
    ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY m.id DESC LIMIT 500`, p);
  const { rows: types } = await db.query('SELECT DISTINCT type FROM message ORDER BY type');
  // Real phones and inboxes (SMS_PROVIDER, EMAIL_PROVIDER): the real delivery of each message, masked. Absent while simulated.
  const rs = require('./realSend');
  const real = rs.realOn() ? await rs.deliveriesFor(rows.map(m => Number(m.id))) : null;
  res.json({ items: rows.map(m => ({ ...view(m), agencyCode: m.agency_code, ...(real && real.has(Number(m.id)) ? { real: real.get(Number(m.id)) } : {}) })),
    types: types.map(t => t.type), ...(real ? { realDelivery: { sms: rs.smsProvider(), email: rs.emailMode() || 'simulated' } } : {}) });
}));

// Which agency an item belongs to, so each agency only sees its own messages.
async function itemAgency(type, id) {
  const q = { reference: 'SELECT agency_id FROM payment_obligation WHERE reference=$1', batch: 'SELECT agency_id FROM batch WHERE id=$1::int',
    ticket: 'SELECT agency_id FROM ticket WHERE id=$1::int' }[type];
  if (!q || (type !== 'reference' && !/^\d+$/.test(id))) throw new HttpError(400, 'Unknown item');
  const { rows: [x] } = await db.query(q, [id]);
  if (!x) throw new HttpError(404, 'Not found');
  return x.agency_id;
}
// One "Messages" view per item: every SMS, email and in-app message sent for it.
notify.get('/item/:type/:id', requireRole(), wrap(async (req, res) => {
  assertAgency(req.user, await itemAgency(req.params.type, req.params.id));
  const { rows } = await db.query('SELECT * FROM message WHERE item_type=$1 AND item_id=$2 ORDER BY id', [req.params.type, req.params.id]);
  res.json(rows.map(view));
}));

// Settings per agency: revenue administrator for their own agency, or the portal administrator.
const settingsRole = requireRole('REVENUE_ADMIN', 'ADMIN');
const agencyFor = req => {
  const id = req.user.role === 'ADMIN' ? Number(req.query.agencyId || req.body?.agencyId) : Number(req.user.agencyId);
  if (!id) throw new HttpError(400, 'Choose an agency');
  assertAgency(req.user, id);
  return id;
};
notify.get('/settings', settingsRole, wrap(async (req, res) => res.json(await n.settings(agencyFor(req)))));
notify.put('/settings', settingsRole, wrap(async (req, res) => res.json(await n.saveSettings(agencyFor(req), req.body || {}, req.user.username))));

// "Send reminder" on an unpaid reference.
notify.post('/remind/:ref', settingsRole, wrap(async (req, res) => {
  const { rows: [o] } = await db.query('SELECT agency_id FROM payment_obligation WHERE reference=$1', [req.params.ref]);
  if (!o) throw new HttpError(404, 'Not found');
  assertAgency(req.user, o.agency_id);
  const sent = await n.remindNow(req.params.ref, req.user);
  res.json({ sent: sent.map(view) });
}));
// ---------- Email check (EMAIL_TEST_ENABLED, on by default; admins only) ----------
// Whether real email is on (SMTP_HOST set) and a short test email to a typed address. With SMTP off the message goes to the
// GoPay outbox like every other email, and the outbox entry is returned. The SMTP user and password are never shown.
const emailTestOn = () => String(process.env.EMAIL_TEST_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
const emailStatus = () => ({ realEmail: n.smtpOn(), server: n.smtpOn() ? String(process.env.SMTP_HOST).trim() : null });
notify.get('/email-status', requireRole('ADMIN'), wrap(async (_req, res) => {
  if (!emailTestOn()) throw new HttpError(404, 'Not found');
  res.json(emailStatus());
}));
const testHits = new Map();
notify.post('/test-email', requireRole('ADMIN'), wrap(async (req, res) => {
  if (!emailTestOn()) throw new HttpError(404, 'Not found');
  const to = String(req.body?.to || '').trim();
  if (!n.validEmail(to)) throw new HttpError(400, 'Type a valid email address');
  const now = Date.now(), list = (testHits.get(req.user.username) || []).filter(t => now - t < 60000);
  if (list.length >= 5) throw new HttpError(429, 'At most 5 test emails a minute. Try again shortly.');
  list.push(now); testHits.set(req.user.username, list);
  const st = emailStatus();
  const m = await n.send({ channel: 'EMAIL', type: 'TEST_EMAIL', recipient: to, subject: 'GoPay Liberia test email',
    body: `This is a test email from GoPay Liberia, sent by ${req.user.username} from Notification settings.\n\nIf you can read this, email from GoPay reaches this address.` });
  // Real email: wait (up to 15 s) for the mail server's answer, so the button can say whether it was sent.
  let row;
  for (let i = 0; i < 30; i++) {
    if (st.realEmail) await n.deliverEmails();
    ({ rows: [row] } = await db.query('SELECT * FROM message WHERE id=$1', [m.id]));
    if (!['QUEUED', 'SENDING'].includes(row.status)) break;
    await new Promise(r => setTimeout(r, 500));
  }
  await audit(req.user.username, 'TEST_EMAIL_SENT', 'message', String(m.id), { realEmail: st.realEmail, status: row.status });
  const notListed = st.realEmail && row.status === 'OUTBOX';   // EMAIL_PROVIDER=smtp and the address is not on EMAIL_ALLOW_LIST
  res.json({ ...st, status: row.status, error: row.status === 'FAILED' ? row.error : notListed ? 'This address is not on EMAIL_ALLOW_LIST, so GoPay kept the email in the outbox.' : null,
    message: st.realEmail ? null : 'Real email is off: messages go to the GoPay outbox',
    outbox: { id: Number(row.id), to: row.recipient, subject: row.subject, body: row.body, status: row.status, createdAt: row.created_at } });
}));

// Admin: run the automatic reminder check now (it also runs on its own every 15 minutes).
notify.post('/run-reminders', requireRole('ADMIN'), wrap(async (_req, res) => res.json({ sent: (await n.runReminders()).length })));

// ---------- Issues (report a problem) ----------
const issues = express.Router();
const ticketNo = id => `T-${String(id).padStart(5, '0')}`;
const tview = t => ({ ...t, number: ticketNo(t.id) });
const side = user => (!user ? 'CITIZEN' : user.role === 'ADMIN' ? 'ADMIN' : 'AGENCY');
const ROLE_LABEL = { ADMIN: 'Portal administrator', MAKER: 'Maker', CHECKER: 'Checker', REVENUE_ADMIN: 'Revenue administrator', CITIZEN: 'Citizen' };
const clip = (v, max) => String(v || '').trim().slice(0, max);

async function getTicket(id, user) {
  const { rows: [t] } = await db.query(`SELECT t.*, a.code AS agency_code, a.name AS agency_name FROM ticket t JOIN agency a ON a.id=t.agency_id WHERE t.id=$1`, [Number(id) || 0]);
  if (!t) throw new HttpError(404, 'Not found');
  if (user) assertAgency(user, t.agency_id);
  return t;
}

// Tell the other side about a new ticket, a reply or a status change.
async function tellOtherSide(t, from, text, key) {
  const base = { agencyId: t.agency_id, itemType: 'ticket', itemId: t.id, link: `#/issue/${t.id}`, dedupeKey: key, subject: `Issue ${ticketNo(t.id)}: ${t.subject}` };
  const out = [];
  if (t.opened_side === 'CITIZEN') {
    if (from === 'CITIZEN') out.push(...await n.toUsers(await n.agencyUsers(t.agency_id, ['REVENUE_ADMIN']), { ...base, type: 'ISSUE_NEW', body: `New issue ${ticketNo(t.id)} from a citizen: ${t.subject}` }));
    else {
      const s = await n.settings(t.agency_id);
      out.push(...await n.toCitizen({ ...base, type: 'ISSUE_UPDATE', phone: t.contact_phone, email: t.contact_email,
        sms: `${s.sender}: Issue ${ticketNo(t.id)}: ${text}`, emailBody: `About your issue ${ticketNo(t.id)} (${t.subject}):\n\n${text}` }));
    }
  } else if (from === 'ADMIN') {
    out.push(...await n.toUsers(await usersByName(t.opened_by), { ...base, type: 'ISSUE_UPDATE', body: `Issue ${ticketNo(t.id)}: ${text}` }));
  } else {
    out.push(...await n.toUsers(await n.admins(), { ...base, type: from === t.opened_side && key.includes(':open') ? 'ISSUE_NEW' : 'ISSUE_UPDATE',
      body: `Issue ${ticketNo(t.id)} (${t.agency_code || 'agency'}): ${text}` }));
  }
  return out;
}
const usersByName = async u => (await db.query('SELECT id, username, full_name, email, role, agency_id FROM app_user WHERE active AND username=$1', [u])).rows;

async function openTicket({ agencyId, subject, itemType, itemRef, transferId, by, role, body, phone, email, openedSide }) {
  return db.tx(async c => {
    const { rows: [t] } = await c.query(
      `INSERT INTO ticket (agency_id, subject, item_type, item_ref, transfer_id, opened_side, opened_by, contact_phone, contact_email)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [agencyId, subject, itemType || null, itemRef || null, transferId || null, openedSide, by, phone || null, email || null]);
    await c.query('INSERT INTO ticket_message (ticket_id, author, role, body) VALUES ($1,$2,$3,$4)', [t.id, by, role, body]);
    await audit(by, 'TICKET_OPENED', 'ticket', t.id, { subject, itemType, itemRef, transferId, openedSide }, c);
    return t;
  });
}

// What a ticket can be about: a failed batch record, a payment reference, or a transfer ID.
async function resolveItem(user, { itemType, itemRef }) {
  const ref = clip(itemRef, 64);
  if (itemType === 'batch_record') {
    const m = /^(\d+):(\d+)$/.exec(ref);
    if (!m) throw new HttpError(400, 'Batch record must be batch:row, for example 12:3');
    const { rows: [r] } = await db.query(`SELECT r.*, b.agency_id, b.programme FROM batch_record r JOIN batch b ON b.id=r.batch_id WHERE r.batch_id=$1 AND r.row_no=$2 ORDER BY r.id LIMIT 1`, [m[1], m[2]]);
    if (!r) throw new HttpError(404, 'Batch record not found');
    assertAgency(user, r.agency_id);
    return { agencyId: r.agency_id, itemRef: ref, transferId: r.transfer_id, subject: `Batch #${m[1]} row ${m[2]}: ${r.status === 'FAILED' ? 'failed payment' : r.status.toLowerCase()}` };
  }
  if (itemType === 'reference') {
    const { rows: [o] } = await db.query('SELECT * FROM payment_obligation WHERE reference=$1', [ref.toUpperCase()]);
    if (!o) throw new HttpError(404, 'Payment reference not found');
    assertAgency(user, o.agency_id);
    return { agencyId: o.agency_id, itemRef: o.reference, transferId: o.transfer_id || o.reserved_transfer_id, subject: `Payment reference ${o.reference}` };
  }
  if (itemType === 'transfer') {
    if (!/^[0-9A-Za-z-]{20,40}$/.test(ref)) throw new HttpError(400, 'Enter a transfer ID');
    const agencyId = user.role === 'ADMIN' ? null : user.agencyId;
    if (!agencyId) throw new HttpError(400, 'Open a transfer issue from an agency account');
    return { agencyId, itemRef: ref, transferId: ref, subject: `Transfer ${ref}` };
  }
  throw new HttpError(400, 'Choose what the issue is about');
}

const agencyUser = requireRole('MAKER', 'CHECKER', 'REVENUE_ADMIN', 'ADMIN');
issues.get('/', agencyUser, wrap(async (req, res) => {
  const p = [], w = [];
  if (req.user.role !== 'ADMIN') { p.push(req.user.agencyId); w.push(`t.agency_id=$${p.length}`); }
  if (req.query.status) { p.push(String(req.query.status)); w.push(`t.status=$${p.length}`); }
  const { rows } = await db.query(`SELECT t.*, a.code AS agency_code, (SELECT COUNT(*)::int FROM ticket_message m WHERE m.ticket_id=t.id) AS messages
    FROM ticket t JOIN agency a ON a.id=t.agency_id ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY t.updated_at DESC LIMIT 300`, p);
  res.json(rows.map(tview));
}));
issues.get('/summary', agencyUser, wrap(async (req, res) => {
  const p = []; let w = '';
  if (req.user.role !== 'ADMIN') { p.push(req.user.agencyId); w = 'WHERE agency_id=$1'; }
  const { rows: [c] } = await db.query(`SELECT COUNT(*) FILTER (WHERE status='OPEN')::int AS open, COUNT(*) FILTER (WHERE status='IN_PROGRESS')::int AS "inProgress",
    COUNT(*) FILTER (WHERE status='RESOLVED')::int AS resolved FROM ticket ${w}`, p);
  res.json(c);
}));
issues.post('/', requireRole('MAKER', 'CHECKER', 'REVENUE_ADMIN'), wrap(async (req, res) => {
  const body = clip(req.body?.message, 2000);
  if (body.length < 3) throw new HttpError(400, 'Describe the problem');
  const it = await resolveItem(req.user, req.body || {});
  const subject = clip(req.body?.subject, 120) || it.subject;
  const t = await openTicket({ ...it, subject, by: req.user.username, role: req.user.role, body, openedSide: 'AGENCY' });
  await tellOtherSide(t, 'AGENCY', `${subject}. ${body}`, `ticket:${t.id}:open`);
  res.status(201).json(tview(await getTicket(t.id)));
}));
issues.get('/:id', agencyUser, wrap(async (req, res) => {
  const t = await getTicket(req.params.id, req.user);
  const { rows } = await db.query('SELECT * FROM ticket_message WHERE ticket_id=$1 ORDER BY id', [t.id]);
  const { rows: trail } = await db.query(`SELECT * FROM audit_log WHERE entity='ticket' AND entity_id=$1 ORDER BY id`, [String(t.id)]);
  res.json({ ...tview(t), contact_phone: t.contact_phone ? n.mask('SMS', t.contact_phone) : null, contact_email: t.contact_email ? n.mask('EMAIL', t.contact_email) : null,
    thread: rows.map(m => ({ ...m, roleLabel: ROLE_LABEL[m.role] || m.role })), audit: trail });
}));
issues.post('/:id/messages', agencyUser, wrap(async (req, res) => {
  const t = await getTicket(req.params.id, req.user);
  const body = clip(req.body?.message, 2000);
  if (body.length < 2) throw new HttpError(400, 'Write a reply');
  const { rows: [m] } = await db.query('INSERT INTO ticket_message (ticket_id, author, role, body) VALUES ($1,$2,$3,$4) RETURNING *', [t.id, req.user.username, req.user.role, body]);
  await db.query('UPDATE ticket SET updated_at=now() WHERE id=$1', [t.id]);
  await audit(req.user.username, 'TICKET_REPLY', 'ticket', t.id, { messageId: m.id });
  await tellOtherSide(t, side(req.user), body, `ticket:${t.id}:msg:${m.id}`);
  res.status(201).json(m);
}));
const STATUS_TEXT = { OPEN: 'reopened', IN_PROGRESS: 'is being worked on', RESOLVED: 'is resolved' };
issues.post('/:id/status', agencyUser, wrap(async (req, res) => {
  const t = await getTicket(req.params.id, req.user);
  const status = String(req.body?.status || '');
  if (!STATUS_TEXT[status]) throw new HttpError(400, 'Status must be OPEN, IN_PROGRESS or RESOLVED');
  if (status === t.status) return res.json(tview(t));
  await db.query('UPDATE ticket SET status=$2, updated_at=now() WHERE id=$1', [t.id, status]);
  await audit(req.user.username, 'TICKET_STATUS', 'ticket', t.id, { from: t.status, to: status });
  const { rows: [{ n: seq }] } = await db.query(`SELECT COUNT(*)::int AS n FROM audit_log WHERE entity='ticket' AND entity_id=$1`, [String(t.id)]);
  await tellOtherSide(t, side(req.user), `Your issue ${STATUS_TEXT[status]}.`, `ticket:${t.id}:status:${seq}`);
  res.json(tview(await getTicket(t.id)));
}));

// ---------- Citizen: report a problem from Sapo Wallet (no login) ----------
const citizen = express.Router();
citizen.post('/issues', wrap(async (req, res) => {
  const b = req.body || {};
  const body = clip(b.message, 500);
  if (body.length < 3) throw new HttpError(400, 'Tell us what went wrong');
  const phone = b.phone ? n.cleanPhone(b.phone) : null, email = b.email ? String(b.email).trim() : null;
  if (phone && !n.validPhone(phone)) throw new HttpError(400, 'Enter a valid phone number, or leave it empty');
  if (email && !n.validEmail(email)) throw new HttpError(400, 'Enter a valid email, or leave it empty');
  const reference = clip(b.reference, 32).toUpperCase(), alias = clip(b.alias, 32).toUpperCase();
  // The agency: from the reference when it exists, otherwise from the payment type (alias) the citizen chose.
  let agencyId = null;
  if (reference) agencyId = (await db.query('SELECT agency_id FROM payment_obligation WHERE reference=$1', [reference])).rows[0]?.agency_id || null;
  if (!agencyId && alias) agencyId = (await db.query('SELECT agency_id FROM agency_alias WHERE alias=$1', [alias])).rows[0]?.agency_id || null;
  if (!agencyId) throw new HttpError(400, 'Choose the agency and enter the reference you were paying');
  const transferId = /^[0-9A-Za-z-]{20,40}$/.test(String(b.transferId || '')) ? String(b.transferId) : null;
  const subject = clip(b.subject, 80) || (reference ? `Problem paying ${reference}` : 'Problem paying a government fee');
  const t = await openTicket({ agencyId, subject, itemType: reference ? 'reference' : null, itemRef: reference || null, transferId,
    by: 'citizen', role: 'CITIZEN', body, phone, email, openedSide: 'CITIZEN' });
  await tellOtherSide(t, 'CITIZEN', body, `ticket:${t.id}:open`);
  const s = await n.settings(agencyId);
  res.status(201).json({ number: ticketNo(t.id), agency: s.agency_name, supportPhone: s.support_phone, supportEmail: s.support_email,
    replyBy: [phone && 'SMS', email && 'email'].filter(Boolean) });
}));
// Support contacts shown on receipts and notices.
citizen.get('/support', wrap(async (req, res) => {
  const ref = clip(req.query.reference, 32).toUpperCase(), alias = clip(req.query.alias, 32).toUpperCase();
  let agencyId = ref ? (await db.query('SELECT agency_id FROM payment_obligation WHERE reference=$1', [ref])).rows[0]?.agency_id : null;
  if (!agencyId && alias) agencyId = (await db.query('SELECT agency_id FROM agency_alias WHERE alias=$1', [alias])).rows[0]?.agency_id;
  if (!agencyId) return res.json({});
  const s = await n.settings(agencyId);
  res.json({ supportPhone: s.support_phone, supportEmail: s.support_email, sender: s.sender });
}));

module.exports = { notify, issues, citizen, ticketNo };
