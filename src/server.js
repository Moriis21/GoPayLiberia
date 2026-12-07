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
  buildApp().listen(config.port, () => {
    console.log(`GoPay Liberia running on ${config.publicBaseUrl} (Mojaloop mode: ${config.mojaloopMode})`);
  });
})().catch(e => { console.error(e); process.exit(1); });
