// MOBILE_DEVICE_MODE (on unless set to false): the phone simulators work on real mobile phones, in mock mode.
// - Turns on the phone pages and their real-phone extras, unless a setting says otherwise:
//   PHONE_SIMULATOR_ENABLED, DEVICE_MODE_ENABLED, PWA_ENABLED, DEMO_DEVICES_ENABLED.
// - Live updates: SMS and email reach the phones within about a second, and the portal follows payments (src/live).
// - Mock mode only: the three demo phone numbers become practice wallets, so each judge's phone can have its own number.
// MOBILE_DEVICE_MODE=false: none of this happens and the app behaves exactly as before.
const on = () => String(process.env.MOBILE_DEVICE_MODE ?? 'true').trim().toLowerCase() !== 'false';

// The demo phone numbers (the same test numbers the live hub uses). Practice wallets only: never real people.
const DEMO_PHONES = [
  { msisdn: '89898989', name: 'Comfort Kollie' },
  { msisdn: '181818118', name: 'James Sumo' },
  { msisdn: '28282828', name: 'Hawa Kamara' },
];
const IMPLIED = ['PHONE_SIMULATOR_ENABLED', 'DEVICE_MODE_ENABLED', 'PWA_ENABLED', 'DEMO_DEVICES_ENABLED'];

// Called once by src/server.js before the app starts. A setting written in .env always wins.
function applyDefaults() {
  if (!on()) return [];
  const set = IMPLIED.filter(k => process.env[k] === undefined);
  for (const k of set) process.env[k] = 'true';
  return set;
}

// Mock mode only: the demo phone numbers as citizen wallets of the simulated citizen DFSP (USD and LRD balances).
async function seedDemoPhones(db, mode) {
  if (!on() || mode !== 'mock') return 0;
  let n = 0;
  for (const p of DEMO_PHONES) {
    const r = await db.query(`INSERT INTO mock_party (id_type,id_value,fsp_id,name,balance,behaviour) VALUES ('MSISDN',$1,'citizen-dfsp',$2,$3,NULL) ON CONFLICT DO NOTHING`,
      [p.msisdn, p.name, JSON.stringify({ USD: '1000.00', LRD: '100000.00' })]);
    n += r.rowCount;
  }
  return n;
}

module.exports = { on, DEMO_PHONES, applyDefaults, seedDemoPhones };
