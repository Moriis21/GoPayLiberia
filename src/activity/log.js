// Full audit log (AUDIT_LOG_UI_ENABLED, off unless true). Writes go to the insert-only activity_log table and never wait or
// fail the action they describe: a failed write is reported on the server log and the action carries on.
const db = require('../db');

const enabled = () => String(process.env.AUDIT_LOG_UI_ENABLED ?? 'false').trim().toLowerCase() === 'true';

// Anything that could be a secret is dropped before it is written; phone numbers and email addresses are masked.
const SECRET_KEY = /pass(word|wd)?|^pin$|pin_?code|otp|token|secret|jwt|api_?key|authorization|cookie|session|credential|private/i;
const KEEP_DIGITS = /transfer|pivotal|batch|row|count|rows|version|amount|id$/i;
const maskMsisdn = v => { const d = String(v).replace(/\D/g, ''); return d.length >= 4 ? `****${d.slice(-4)}` : '****'; };
const maskEmail = v => String(v).replace(/^([^@\s]{1})[^@\s]*(@.+)$/, '$1***$2');
function maskText(s, key = '') {
  let t = String(s);
  if (/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(t)) return '[removed]';
  t = t.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, m => maskEmail(m));
  if (!KEEP_DIGITS.test(key)) t = t.replace(/(?<![\w-])\+?\d{7,15}(?![\w-])/g, m => maskMsisdn(m));
  return t;
}
function clean(v, key = '', depth = 0) {
  if (v == null || depth > 4) return v ?? null;
  if (Array.isArray(v)) return v.slice(0, 50).map(x => clean(x, key, depth + 1));
  if (typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (SECRET_KEY.test(k)) continue;
      out[k] = /msisdn|phone|payer$|mobile/i.test(k) && x != null && typeof x !== 'object' ? maskMsisdn(x) : /email/i.test(k) && typeof x === 'string' ? maskEmail(x) : clean(x, k, depth + 1);
    }
    return out;
  }
  if (typeof v === 'string') return maskText(v.slice(0, 500), key);
  return v;
}

const pending = new Set();
const test = { failWrites: false };   // tests switch this on to prove a failed write never stops the action

// e: { actor, role, agencyId, action, category, entity, entityId, result, reason, channel, ip, details }
function record(e) {
  if (!enabled()) return;
  let p;
  try {
    if (test.failWrites) throw new Error('activity log write failed (test)');
    const row = [String(e.actor || 'system').slice(0, 80), e.role || null, e.agencyId == null ? null : Number(e.agencyId) || null,
      String(e.action).slice(0, 60), e.category || 'other', e.entity || null, e.entityId == null ? null : String(e.entityId).slice(0, 80),
      e.result === 'failed' ? 'failed' : 'success', e.reason ? maskText(String(e.reason).slice(0, 300)) : null, e.channel || null,
      e.ip ? String(e.ip).slice(0, 60) : null, e.details ? JSON.stringify(clean(e.details)) : null, e.at instanceof Date ? e.at : null];
    p = db.query(`INSERT INTO activity_log (actor, role, agency_id, action, category, entity, entity_id, result, reason, channel, ip, details, at)
                  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, COALESCE($13::timestamptz, now()))`, row)
      .catch(err => console.error(`[audit log] could not record ${e.action}: ${err.message}`));
  } catch (err) {
    console.error(`[audit log] could not record ${e && e.action}: ${err.message}`);
    return;
  }
  pending.add(p);
  p.finally(() => pending.delete(p));
}
// For tests and the timeline: wait until the writes already started have finished.
const flush = () => Promise.all([...pending]);

const ipOf = req => String(req.get('x-forwarded-for') || req.ip || '').split(',')[0].trim() || null;
const who = req => (req.user ? { actor: req.user.username, role: req.user.role, agencyId: req.user.agencyId } : { actor: 'anonymous' });

module.exports = { enabled, record, flush, clean, maskMsisdn, maskEmail, maskText, ipOf, who, test };
