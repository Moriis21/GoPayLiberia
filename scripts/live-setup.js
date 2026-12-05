// Points the demo agencies at our Team 5 DFSPs on the hackathon hub (pivotal mode).
// Run after "node scripts/seed.js --demo" on the live database. Safe to run again.
//   Ministry of Finance pays from team5, funding account LIVE_FUNDING_ACCOUNT (default 55555555, a team5 test account).
//   Liberia Revenue Authority collects into team5.
const db = require('../src/db');

const PAYER_DFSP = process.env.LIVE_PAYER_DFSP || 'team5';
const FUNDING_ACCOUNT = process.env.LIVE_FUNDING_ACCOUNT || '55555555';
const COLLECTION_DFSP = process.env.LIVE_COLLECTION_DFSP || 'team5';

(async () => {
  await db.migrate();
  const g2p = await db.query(
    "UPDATE agency SET payer_dfsp_id = $1, funding_account = $2 WHERE code = 'MOF' RETURNING name", [PAYER_DFSP, FUNDING_ACCOUNT]);
  const p2g = await db.query(
    "UPDATE agency SET collection_dfsp_id = $1 WHERE code = 'LRA' RETURNING name", [COLLECTION_DFSP]);
  for (const r of g2p.rows) console.log(`${r.name}: pays from ${PAYER_DFSP}, funding account ${FUNDING_ACCOUNT}`);
  for (const r of p2g.rows) console.log(`${r.name}: collects into ${COLLECTION_DFSP}`);
  if (!g2p.rowCount && !p2g.rowCount) console.log('No demo agencies found. Run "node scripts/seed.js --demo" first.');
  await db.pool.end();
})().catch(e => { console.error(e.message); process.exit(1); });
