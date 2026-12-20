// MOBILE_DEVICE_MODE (on unless false): turns on the phone pages for real phones, before anything reads the settings.
const mobile = require('./mobile');
const implied = mobile.applyDefaults();
const config = require('./config');
const db = require('./db');
const { buildApp } = require('./app');
const g2p = require('./g2p/service');
const payee = require('./p2g/payeeBackend');
const notify = require('./notify/service');

(async () => {
  await db.migrate();
  g2p.startScheduler();
  payee.startReservationSweeper();
  notify.startNotifier();
  if (mobile.on()) {
    // Live: a new bill's SMS and email are written at once, not at the next 3 second tick.
    const { bus } = require('./live/bus');
    let t1 = null, t2 = null;
    const run = () => notify.processEvents().catch(e => console.error('notify', e.message));
    bus.on('audit', () => {
      if (!t1) t1 = setTimeout(() => { t1 = null; run(); }, 80);
      if (!t2) t2 = setTimeout(() => { t2 = null; run(); }, 700);   // again, for an event whose transaction committed a little later
    });
    const added = await mobile.seedDemoPhones(db, config.mojaloopMode);
    console.log(`Mobile device mode on${implied.length ? ` (turned on: ${implied.join(', ')})` : ''}${added ? `; ${added} demo phone wallets added` : ''}`);
  }
  require('./notify/realSend').start();   // delivery checks for a real SMS gateway (SMS_PROVIDER=android_gateway only)
  buildApp().listen(config.port, () => {
    console.log(`GoPay Liberia running on ${config.publicBaseUrl} (Mojaloop mode: ${config.mojaloopMode})`);
  });
})().catch(e => { console.error(e); process.exit(1); });
