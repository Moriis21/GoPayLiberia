// Addresses the SMS providers call (not behind the portal sign-in; protected by SMS_CALLBACK_TOKEN in the path):
//   POST /api/sms/status/<provider>/<token>   delivery reports from Africa's Talking or Twilio
//   POST /api/sms/inbound/<provider>/<token>  texts sent to the gateway phone (SMS_INBOUND_ENABLED): "BILL <pay code>"
// Without SMS_CALLBACK_TOKEN, or with SMS_PROVIDER=simulated, they answer 404.
const crypto = require('crypto');
const express = require('express');
const rs = require('./realSend');

const r = express.Router();
r.use(express.urlencoded({ extended: false, limit: '64kb' }));
const tokenOk = t => {
  const want = String(process.env.SMS_CALLBACK_TOKEN || '').trim();
  if (want.length < 16 || typeof t !== 'string' || t.length !== want.length) return false;
  return crypto.timingSafeEqual(Buffer.from(t), Buffer.from(want));
};
const gate = (req, res, next) => (rs.smsProvider() !== 'simulated' && tokenOk(req.params.token) ? next() : res.status(404).json({ error: 'Not found' }));
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

r.post('/status/:provider/:token', gate, wrap(async (req, res) => {
  await rs.providerCallback(req.params.provider, req.body);
  res.json({ ok: true });
}));
r.post('/inbound/:provider/:token', gate, wrap(async (req, res) => {
  const out = await rs.inbound(req.params.provider, req.body);
  // Twilio expects TwiML; an empty answer means "no automatic reply" (GoPay replies through the provider itself).
  if (req.params.provider === 'twilio') return res.type('text/xml').send('<Response></Response>');
  res.json({ ok: true, handled: out.handled });
}));

module.exports = r;
