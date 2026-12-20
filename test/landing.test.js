// Landing page (LANDING_PAGE_ENABLED, on unless false): "/" is the landing page and the portal is at "/portal", the
// landing files go out compressed with the styles written in, the QR codes, the install file, and
// LANDING_PAGE_ENABLED=false = the earlier behaviour ("/" is the portal). Needs TEST_DATABASE_URL (only to start the app).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) { test('landing skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }
Object.assign(process.env, { DATABASE_URL: DB, JWT_SECRET: 'landing-secret', DEMO_PASSWORD: 'landing-password-1', MOJALOOP_MODE: 'mock',
  PUBLIC_BASE_URL: 'https://pay.example.gov.lr' });
delete process.env.LANDING_PAGE_ENABLED;

const request = require('supertest');
const app = require('../src/app').buildApp();
const db = require('../src/db');
test.after(async () => { await db.pool.end(); });
test.beforeEach(() => { delete process.env.LANDING_PAGE_ENABLED; });

const http = require('node:http');
// The bytes exactly as sent (supertest would unpack them).
async function raw(url, encoding) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  try {
    return await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: server.address().port, path: url, headers: { 'Accept-Encoding': encoding } }, res => {
        const parts = []; res.on('data', d => parts.push(d)); res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(parts) }));
      }).on('error', reject);
    });
  } finally { server.closeAllConnections(); server.close(); }
}

test('on by default: "/" is the landing page, "/portal" is the portal', async () => {
  const home = await request(app).get('/');
  assert.equal(home.status, 200);
  assert.match(home.text, /Pay Every Citizen\. Collect Every Fee\./);
  assert.match(home.text, /<title>[^<]*GoPay/);
  assert.match(home.text, /<meta name="description"/);
  assert.match(home.text, /property="og:image"/);
  // The styles are written into the page: no separate trip for landing.css before the first screen.
  assert.match(home.text, /<style>[\s\S]*--hero/);
  assert.doesNotMatch(home.text, /<link rel="stylesheet" href="\/landing\.css">/);
  // Old portal links ("/#/batches") are sent on to "/portal" with the same hash, before anything is drawn.
  assert.match(home.text, /location\.replace\('\/portal' \+ location\.hash\)/);
  const portal = await request(app).get('/portal');
  assert.equal(portal.status, 200);
  assert.match(portal.text, /src="\/app\.js"|app\.js/);
  assert.doesNotMatch(portal.text, /Pay Every Citizen/);
  assert.equal((await request(app).get('/landing.html')).status, 301);
});

test('landing files go out compressed (brotli, else gzip), and plain when the browser asks for neither', async () => {
  const br = await raw('/', 'br, gzip');
  assert.equal(br.headers['content-encoding'], 'br');
  assert.match(br.headers.vary, /Accept-Encoding/);
  assert.match(zlib.brotliDecompressSync(br.body).toString(), /Pay Every Citizen/);
  const gz = await raw('/landing.js', 'gzip');
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.match(zlib.gunzipSync(gz.body).toString(), /IntersectionObserver/);
  const plain = await raw('/landing.css', 'identity');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.match(plain.body.toString(), /--hero/);
});

test('QR codes point at the public address; the install file opens the portal', async () => {
  for (const [to, target] of [['phone', '/phone.html'], ['ussd', '/ussd.html'], ['demo', '/portal#/demo-devices']]) {
    const r = await request(app).get(`/landing/qr.svg?to=${to}`);
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /svg/);
    assert.equal(r.headers['x-qr-target'], `https://pay.example.gov.lr${target}`);
  }
  const m = await request(app).get('/manifest.webmanifest');
  assert.equal(m.status, 200);
  assert.equal(JSON.parse(m.text).start_url, '/portal');
});

test('LANDING_PAGE_ENABLED=false: "/" is the portal as before, the landing routes are gone', async () => {
  process.env.LANDING_PAGE_ENABLED = 'false';
  const home = await request(app).get('/');
  assert.equal(home.status, 200);
  assert.doesNotMatch(home.text, /Pay Every Citizen/);
  assert.equal((await request(app).get('/landing.html')).status, 404);
  assert.equal((await request(app).get('/landing/qr.svg?to=phone')).status, 404);
  assert.notEqual((await request(app).get('/portal')).text.includes('Pay Every Citizen'), true);
  const m = await request(app).get('/manifest.webmanifest');
  if (m.status === 200) assert.notEqual(JSON.parse(m.text).start_url, '/portal');
});
