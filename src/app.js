const fs = require('fs');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const db = require('./db');
const ml = require('./mojaloop');
const auth = require('./auth');
const { audit } = require('./audit');
const { HttpError } = require('./errors');

function buildApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));
  app.use(cookieParser());
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    // Sapo Wallet may be shown inside the citizen phone simulator on the same site, when the simulator is on; never by another site.
    const inPhone = (req.path === '/citizen.html' || req.path === '/citizen' || req.path.startsWith('/r/')) && require('./phone/routes').enabled();
    res.set('X-Frame-Options', inPhone ? 'SAMEORIGIN' : 'DENY');
    if (inPhone) res.set('Content-Security-Policy', "frame-ancestors 'self'");
    res.set('Referrer-Policy', 'same-origin');
    next();
  });

  // Adapter-facing backend (sdk mode). Not behind portal login.
  app.use('/sdk-backend', require('./p2g/payeeRoutes'));
  // Backend for the Pivotal ThitsaWallet connector (pivotal mode). Not behind portal login.
  if (ml.mode === 'pivotal') app.use('/pivotal-backend', require('./p2g/pivotalBackendRoutes'));

  app.use(auth.authenticate);
  // Full audit log (AUDIT_LOG_UI_ENABLED): observers only, they record after the fact and never hold up a request.
  const activity = require('./activity/hooks');
  app.use(activity.sessionWatch);
  app.use('/api/auth', activity.authWatch);
  app.use(activity.portalWatch);
  app.use(activity.receiptWatch);
  const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  app.post('/api/auth/login', wrap(async (req, res) => {
    // Input check only: the password itself is checked by auth.login as before.
    const b = req.body || {};
    if (typeof b.username !== 'string' || !b.username.trim()) throw new HttpError(400, 'Enter your username');
    if (typeof b.password !== 'string' || !b.password) throw new HttpError(400, 'Enter your password');
    const { user, token } = await auth.login(req.body.username, req.body.password);
    res.cookie(auth.COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', maxAge: 12 * 3600 * 1000 });
    res.json({ user, token });
  }));
  app.post('/api/auth/logout', (_req, res) => { res.clearCookie(auth.COOKIE); res.json({ ok: true }); });
  // Public settings for the sign-in page. SUPPORT_URL is set only when a real support contact exists (mailto:, tel: or https:).
  app.get('/api/public/config', (req, res) => {
    const url = process.env.SUPPORT_URL || '';
    res.json({ supportUrl: /^(mailto:|tel:|https:\/\/)/i.test(url) ? url : null });
  });
  app.post('/api/auth/password', auth.requireRole(), wrap(async (req, res) => {
    await auth.changePassword(req.user.id, req.body?.currentPassword, req.body?.newPassword);
    await audit(req.user.username, 'PASSWORD_CHANGED', 'app_user', req.user.id, null);
    res.json({ ok: true });
  }));
  app.get('/api/auth/me', (req, res) => (req.user ? res.json(req.user) : res.status(401).json({ error: 'Not logged in' })));

  app.use('/api/admin', require('./admin/routes'));
  // Optional portal features (each off unless set to true): which ones the portal should show.
  const flag = k => String(process.env[k] ?? 'false').trim().toLowerCase() === 'true';
  app.get('/api/features', auth.requireRole(), (_req, res) => res.json({ manualBatch: flag('MANUAL_BATCH_ENABLED'),
    dashboards: flag('DASHBOARDS_ENABLED'), reports: flag('REPORTS_ENABLED'),
    ...(flag('PAGE_DASHBOARDS_ENABLED') ? { pageDashboards: true } : {}), ...(flag('AUDIT_LOG_UI_ENABLED') ? { auditLog: true } : {}),
    ...(flag('DEMO_DEVICES_ENABLED') ? { demoDevices: true } : {}), ...(require('./ussd/aggregator').on() ? { ussdCallbackTest: true } : {}), ...(require('./mobile').on() ? { live: true } : {}) }));
  app.use('/api/audit-log', require('./activity/routes').api);              // "Audit log" page (AUDIT_LOG_UI_ENABLED)
  app.use('/api/page-dashboards', require('./dashboards/pages').router);    // dashboard strip on each main page (PAGE_DASHBOARDS_ENABLED)
  app.use('/api/g2p/portal-batches', require('./g2p/portalBatch').router);
  app.use('/api/dashboards', require('./dashboards/routes').dashboards);   // role dashboards (DASHBOARDS_ENABLED)
  app.use('/api/reports', require('./dashboards/routes').reports);         // report downloads (REPORTS_ENABLED)   // Create batch in the portal (MANUAL_BATCH_ENABLED)
  app.use('/api/g2p', require('./g2p/integrityRoutes'));   // payroll integrity check (flags only)
  app.use('/api/g2p', require('./g2p/routes'));
  app.use('/api/p2g', require('./p2g/officialReceipt').portalApi);   // "Print official receipt"
  app.use('/api/p2g', require('./p2g/routes'));
  const support = require('./notify/routes');
  app.use('/api/citizen', require('./p2g/officialReceipt').observePay);   // notes the payment channel for the official receipt
  app.use('/api/citizen', require('./p2g/officialReceipt').citizenApi);
  app.use('/api/citizen', require('./phone/flow').watch);
  app.use('/api/citizen', activity.paymentWatch);   // audit log: lookup, amount check, confirm, transfer, result (only observes)   // "How it works" panel: only observes lookup and pay
  app.use('/api/citizen', support.citizen);   // report a problem and support contacts (Sapo Wallet)
  app.use('/api/citizen', require('./p2g/citizenRoutes'));
  app.use('/api/notify', support.notify);
  app.use('/api/issues', support.issues);
  app.use('/api/ussd', require('./ussd/aggregator').router);   // real USSD callback for an aggregator (USSD_PROVIDER=aggregator; 404 while simulated)
  app.use('/api/ussd', require('./ussd/routes'));
  app.use('/api/sms', require('./notify/smsRoutes'));   // real SMS delivery reports and inbound texts (SMS_PROVIDER; 404 while simulated)
  const verify = require('./p2g/verifyRoutes');   // receipt verification (RECEIPT_VERIFY_ENABLED)
  app.use('/api/verify', verify.api);
  app.use(verify.page);
  const payCode = require('./p2g/payCode');        // pay codes and Pay now links (PAY_CODES_ENABLED)
  app.use('/api/paycode', payCode.api);
  app.use(payCode.page);
  app.use(require('./p2g/officialReceipt').page);   // GET /r/<token>: official receipt PDF
  app.use('/api/phone', require('./phone/flow').api);    // "How it works" (HOW_IT_WORKS_ENABLED)
  app.use('/api/phone', require('./phone/routes').api);   // citizen phone simulator (PHONE_SIMULATOR_ENABLED)
  app.get(['/phone.html', '/phone'], (_req, res, next) => (require('./phone/routes').enabled() ? next() : res.status(404).send('Not found')));   // USSD feature-phone page settings and demo PIN (USSD_ENABLED)
  // Real phones (DEVICE_MODE_ENABLED, PWA_ENABLED, DEMO_DEVICES_ENABLED; all off by default): device mode and install
  // tags on the phone pages, the install files, and the administrator's Demo devices links.
  const devices = require('./devices/routes');
  app.use('/api/device', devices.api);
  app.use('/api/live', require('./live/routes').router);   // live updates for real phones and the portal (MOBILE_DEVICE_MODE)
  app.use(devices.pwaFiles);
  app.use(devices.pages);

  // CR-02: trace a business record to its Mojaloop transfer and back.
  app.get('/api/trace', auth.requireRole(), wrap(async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) throw new HttpError(400, 'Enter a transfer ID, payment reference, or batch:row');
    const out = { query: q };
    const isUuid = /^[0-9a-f-]{36}$/i.test(q);
    const m = /^(\d+):(\d+)$/.exec(q);
    let rec, ob;
    if (m) ({ rows: [rec] } = await db.query('SELECT * FROM batch_record WHERE batch_id=$1 AND row_no=$2 ORDER BY id LIMIT 1', [m[1], m[2]]));
    else if (isUuid) {
      ({ rows: [rec] } = await db.query('SELECT * FROM batch_record WHERE transfer_id=$1', [q]));
      ({ rows: [ob] } = await db.query('SELECT * FROM payment_obligation WHERE transfer_id=$1 OR reserved_transfer_id=$1', [q]));
    } else ({ rows: [ob] } = await db.query('SELECT * FROM payment_obligation WHERE reference=$1', [q.toUpperCase()]));
    if (rec) {
      const { rows: [b] } = await db.query('SELECT id, agency_id, programme, period, status FROM batch WHERE id=$1', [rec.batch_id]);
      auth.assertAgency(req.user, b.agency_id);
      out.g2p = { batch: b, record: rec };
      out.transferId = rec.transfer_id;
      if (rec.transfer_id) out.notifications = (await db.query('SELECT * FROM notification WHERE transfer_id=$1', [rec.transfer_id])).rows;
    }
    if (ob) {
      auth.assertAgency(req.user, ob.agency_id);
      out.p2g = { obligation: ob };
      out.transferId = ob.transfer_id || ob.reserved_transfer_id;
      if (out.transferId) {
        out.p2g.split = (await db.query('SELECT * FROM split_record WHERE transfer_id=$1', [out.transferId])).rows[0] || null;
        out.p2g.receipts = (await db.query('SELECT * FROM receipt WHERE transfer_id=$1', [out.transferId])).rows;
      }
    }
    if (!rec && !ob) throw new HttpError(404, 'Nothing found for that ID or reference');
    if (out.transferId) {
      const windows = await ml.settlementWindows();
      for (const w of windows.slice(0, 10)) {
        const t = (await ml.hubTransfers({ windowId: w.id })).find(x => x.transferId === out.transferId);
        if (t) { out.switch = t; break; }
      }
      out.switch ||= { state: 'NOT COMMITTED AT SWITCH (or outside recent windows)' };
    }
    res.json(out);
  }));

  // The time zone every page shows dates in (APP_TIMEZONE, default Africa/Monrovia).
  app.get('/app-tz.js', (_req, res) => res.type('js').set('Cache-Control', 'no-cache').send(`window.APP_TZ=${JSON.stringify(require('./util/time').tz())};`));
  // LANDING_PAGE_ENABLED (on unless false): "/" is the public landing page and the portal moves to "/portal". Old portal
  // links ("/#/batches") still work: the landing page sends any "#/..." address on to "/portal" with the same hash.
  // Off: none of these routes exist and "/" is the portal, as before.
  const PUBLIC = path.join(__dirname, '..', 'public');
  const landingOn = () => (process.env.LANDING_PAGE_ENABLED ?? 'true') !== 'false';
  // The landing page's own text files go out compressed (brotli or gzip, made once per file version and kept in memory):
  // it loads quickly on a slow phone network. Only these files: the rest of the app, live streams included, is untouched.
  const zlib = require('zlib');
  const packed = new Map();
  // landing.html goes out with landing.css written into it: one trip over the network fewer before the first screen.
  const STYLE_LINK = '<link rel="stylesheet" href="/landing.css">';
  const sendPacked = (req, res, file) => {
    const full = path.join(PUBLIC, file);
    const css = file === 'landing.html' ? path.join(PUBLIC, 'landing.css') : null;
    const at = fs.statSync(full).mtimeMs + (css ? fs.statSync(css).mtimeMs : 0);
    let p = packed.get(file);
    if (!p || p.at !== at) {
      let raw = fs.readFileSync(full);
      if (css) raw = Buffer.from(raw.toString('utf8').replace(STYLE_LINK, () => `<style>${fs.readFileSync(css, 'utf8')}</style>`));
      p = { at, raw, br: zlib.brotliCompressSync(raw), gz: zlib.gzipSync(raw, { level: 9 }) };
      packed.set(file, p);
    }
    const accepts = String(req.headers['accept-encoding'] || '');
    res.type(path.extname(file)).set({ 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' });
    if (/\bbr\b/.test(accepts)) return res.set('Content-Encoding', 'br').send(p.br);
    if (/\bgzip\b/.test(accepts)) return res.set('Content-Encoding', 'gzip').send(p.gz);
    return res.send(p.raw);
  };
  const page = file => (req, res, next) => (landingOn() ? sendPacked(req, res, file) : next());
  app.get('/', page('landing.html'));
  app.get('/landing.css', page('landing.css'));
  app.get('/landing.js', page('landing.js'));
  app.get('/portal', (req, res, next) => (landingOn() ? res.set('Cache-Control', 'no-cache').sendFile(path.join(PUBLIC, 'index.html')) : next()));
  app.get(['/landing', '/landing.html'], (req, res, next) => (landingOn() ? res.redirect(301, '/') : next(new HttpError(404, 'Not found'))));
  app.get('/manifest.webmanifest', (req, res, next) => {
    if (!landingOn()) return next();
    const m = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'manifest.webmanifest'), 'utf8'));
    res.type('application/manifest+json').set('Cache-Control', 'no-cache').send(JSON.stringify({ ...m, start_url: '/portal' }));
  });
  // The landing page's QR codes ("Try it on your phone"), drawn here so the page loads no QR library. They point to this
  // app's public address (PUBLIC_BASE_URL, else the address the page was opened on).
  app.get('/landing/qr.svg', async (req, res, next) => {
    if (!landingOn()) return next(new HttpError(404, 'Not found'));
    const to = { phone: '/phone.html', ussd: '/ussd.html', demo: '/portal#/demo-devices' }[req.query.to] || '/phone.html';
    const base = String(process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '') || `${req.protocol}://${req.get('host')}`;
    const svg = await require('qrcode').toString(base + to, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#001346', light: '#ffffff' } });
    res.type('image/svg+xml').set('Cache-Control', 'no-cache').set('X-QR-Target', base + to).send(svg);
  });
  app.use(express.static(PUBLIC, { extensions: ['html'] }));

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong. The error has been logged.' : err.message, code: err.code, details: err.details });
  });
  return app;
}

module.exports = { buildApp };
