// Live updates (MOBILE_DEVICE_MODE, server-sent events). Off: every route here answers 404.
//   GET  /api/live/phone?msisdn=&kind=smart|basic|ussd  a phone page: "inbox" when a message for it arrives, "flow" when a
//                                                       payment moves (How it works). Demo numbers only, like the inbox.
//   GET  /api/live/portal                               a signed-in portal page: "change" when bills, payments or messages change
//   GET  /api/live/devices                              admin: the phones connected right now
//   POST /api/live/test-message                         admin: a test SMS to one demo phone
// The events carry no personal data: the pages fetch what changed through their usual endpoints.
const crypto = require('crypto');
const express = require('express');
const mobile = require('../mobile');
const { bus } = require('./bus');
const { requireRole } = require('../auth');
const { HttpError } = require('../errors');

const HEARTBEAT_MS = 15000;
const MAX_STREAMS = 200;
const conns = new Map();   // id -> { kind, msisdn, since, side }
const digits = v => String(v || '').replace(/\D/g, '');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const off = (_req, _res, next) => (mobile.on() ? next() : next(new HttpError(404, 'Not found')));

// Opens an event stream and returns a send function. Ends cleanly when the phone or browser goes away.
function stream(req, res, info, onEvent) {
  if (conns.size >= MAX_STREAMS) throw new HttpError(503, 'Too many live connections');
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  req.socket.setTimeout(0);
  req.socket.setNoDelay(true);
  const id = crypto.randomUUID();
  const send = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data || {})}\n\n`); };
  res.write('retry: 2000\n\n');
  send('hello', { at: new Date().toISOString() });
  conns.set(id, { ...info, since: new Date().toISOString() });
  const listeners = Object.entries(onEvent(send));
  for (const [ev, fn] of listeners) bus.on(ev, fn);
  // A real event (not a comment), so the page can tell the stream is still flowing; some tunnels hold a stream back.
  const beat = setInterval(() => send('ping', {}), HEARTBEAT_MS);
  const done = () => {
    clearInterval(beat);
    for (const [ev, fn] of listeners) bus.off(ev, fn);
    conns.delete(id);
  };
  req.on('close', done);
  res.on('error', done);
}

// Throttle: at most one event of a kind per wait, the last one wins.
function throttle(fn, wait) {
  let t = null, last = null;
  return x => { last = x; if (!t) t = setTimeout(() => { t = null; fn(last); }, wait); };
}
// The portal follows every recorded change except account and settings housekeeping. How it works follows payments.
const QUIET = /^(PASSWORD_CHANGED|REPORT_DOWNLOADED|USER_EMAIL_SET|TEST_EMAIL_SENT|SMS_INBOUND|NOTIFICATION_SETTINGS_CHANGED|DRAFT_SAVED)$/;
const WATCH = { test: a => !QUIET.test(a) };
const PAYMENT = /^(OBLIGATION_|QUOTE_RESERVED|PAID_AND_SPLIT|CITIZEN_PAYMENT_FAILED|CREDIT_|SPLIT_)/;

const r = express.Router();
r.use(off);

r.get('/phone', wrap(async (req, res) => {
  const phone = require('../phone/routes');
  if (!phone.enabled()) throw new HttpError(404, 'Not found');
  const msisdn = digits(req.query.msisdn);
  if (!(await phone.demoSims()).includes(msisdn)) throw new HttpError(403, 'Only the demo SIM numbers can be used on the phone simulator');
  const kind = ['smart', 'basic', 'ussd', 'wallet'].includes(req.query.kind) ? req.query.kind : 'smart';
  stream(req, res, { side: 'phone', kind, msisdn }, send => {
    const flow = throttle(() => send('flow'), 250);
    return {
      message: m => {
        if ((m.channel === 'SMS' && digits(m.recipient) === msisdn) || m.channel === 'EMAIL') send('inbox', { id: m.id });
      },
      audit: a => { if (PAYMENT.test(a.action)) flow(); },
    };
  });
}));

r.get('/portal', requireRole(), (req, res) => {
  stream(req, res, { side: 'portal', kind: 'portal', role: req.user.role }, send => {
    const change = throttle(a => send('change', { action: a.action, entity: a.entity }), 400);
    return {
      audit: a => { if (WATCH.test(a.action)) change(a); },
      message: m => { if (m.channel === 'INAPP' || m.channel === 'IN_APP') change({ action: 'MESSAGE', entity: 'message' }); },
    };
  });
});

r.get('/devices', requireRole('ADMIN'), (_req, res) => {
  const phones = [...conns.values()].filter(c => c.side === 'phone');
  const by = new Map();
  for (const c of phones) {
    const k = `${c.msisdn}:${c.kind}`;
    const x = by.get(k) || { msisdn: c.msisdn, kind: c.kind, count: 0, since: c.since };
    x.count++; if (c.since < x.since) x.since = c.since;
    by.set(k, x);
  }
  res.json({ phones: [...by.values()], portals: [...conns.values()].filter(c => c.side === 'portal').length });
});

r.post('/test-message', requireRole('ADMIN'), express.json(), wrap(async (req, res) => {
  const phone = require('../phone/routes');
  const msisdn = digits(req.body && req.body.msisdn);
  if (!(await phone.demoSims()).includes(msisdn)) throw new HttpError(400, 'Choose one of the demo phone numbers');
  const notify = require('../notify/service');
  const tz = require('../util/time').tz();
  const at = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date());
  const m = await notify.send({ channel: 'SMS', type: 'TEST', recipient: msisdn, body: `GoPay test message sent at ${at}. This phone is connected and receives messages live.`,
    dedupeKey: `live-test:${crypto.randomUUID()}` });
  res.status(201).json({ id: m && Number(m.id), connected: [...conns.values()].some(c => c.side === 'phone' && c.msisdn === msisdn) });
}));

module.exports = { router: r, conns };
