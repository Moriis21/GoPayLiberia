// Browser tests (Playwright): mobile device mode (MOBILE_DEVICE_MODE) on iPhone 14 and Pixel 7 sizes with touch, against
// the simulated switch. Opening full screen, install files, live bills, paying by Sapo Wallet, QR (typed) and USSD, the
// receipt, the laptop portal and How it works following live, a dropped connection, Back and swipe up, and Demo devices.
// Run with: npm run test:browser
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, devices } = require('playwright');
const H = require('./harness');

if (!process.env.TEST_DATABASE_URL) { test('browser tests skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }

const ON = { MOBILE_DEVICE_MODE: 'true' };
const IPHONE = devices['iPhone 14'], PIXEL = devices['Pixel 7'];
const P1 = '89898989', P2 = '181818118', P3 = '28282828';
let app, browser, api;
before(async () => {
  await H.resetDb(ON);
  app = await H.startApp(ON);
  browser = await chromium.launch();
  api = await H.login();
});
after(async () => { if (browser) await browser.close(); await H.stopApp(app); });

// A phone page in a phone-sized, touch context (Chromium with the iPhone or Pixel screen, touch and user agent).
async function phone(url, profile = PIXEL, init) {
  const { defaultBrowserType, ...p } = profile;
  const ctx = await browser.newContext({ ...p });
  const page = await ctx.newPage();
  const errors = H.watch(page);
  await page.addInitScript(() => { window.__buzz = []; navigator.vibrate = x => { window.__buzz.push(x); return true; }; });
  if (init) await page.addInitScript(init);
  await page.goto(`${H.BASE}${url}`);
  return { ctx, page, errors };
}
async function laptop(user = 'lra.revenue', hash = '#/p2g/references') {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = H.watch(page);
  const r = await ctx.request.post(`${H.BASE}/api/auth/login`, { data: { username: user, password: H.PASSWORD } });
  assert.equal(r.status(), 200);
  await page.goto(`${H.BASE}/${hash}`);
  return { ctx, page, errors };
}
// The phone's live connection is open: the server lists it among the connected phones.
async function live(msisdn) {
  const admin = await H.login('admin');
  await H.until(async () => ((await admin('GET', '/api/live/devices')).body.phones || []).some(p => p.msisdn === msisdn), 8000, `live connection for ${msisdn}`);
}
const lcd = page => page.locator('.pb-lcd').innerText();
const line = page => page.locator('.pb-line').innerText();
const tapKey = (page, k) => page.locator('.pb-keys .pb-k', { has: page.locator(`b:text-is("${k}")`) }).tap();
const tapKeys = async (page, s) => { for (const k of s) await tapKey(page, k); };
async function waitLcd(page, re, timeout = 20000) {
  await page.waitForFunction(r => new RegExp(r).test(document.querySelector('.pb-lcd').innerText), re.source, { timeout });
}
const codeOf = async ref => (await H.db('SELECT code FROM pay_code WHERE reference=$1', [ref]))[0].code;
const PAID = /(?<!UN)PAID|\bPaid\b/;

test('opens like an app on iPhone 14 and Pixel 7: full screen, no sideways scroll, 16 px fields, 44 px targets, install files', async () => {
  for (const [name, profile] of [['iPhone 14', IPHONE], ['Pixel 7', PIXEL]]) {
    for (const mode of ['smart', 'basic']) {
      const { ctx, page, errors } = await phone(`/phone.html?msisdn=${P1}&mode=${mode}`, profile);
      await page.locator(mode === 'smart' ? '.pz-home' : '.pb-lcd').waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains('gp-device')), true, `${name} ${mode}`);
      const vp = page.viewportSize();
      const b = await page.locator(mode === 'smart' ? '.pz-phone' : '.pb-phone').boundingBox();
      assert.ok(Math.abs(b.width - vp.width) <= 1 && b.height >= vp.height - 2, `${name} ${mode}: ${b.width}x${b.height} in ${vp.width}x${vp.height}`);
      assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth), true, 'no sideways scroll');
      // Every visible key and button a thumb presses is at least 44 px.
      const small = await page.evaluate(sel => [...document.querySelectorAll(sel)].filter(e => e.offsetParent).map(e => e.getBoundingClientRect())
        .filter(r => r.width < 44 || r.height < 44).length, mode === 'smart' ? '.pz-icon, .gp-gear' : '.pb-k, .pb-softk, .gp-gear');
      assert.equal(small, 0, `${name} ${mode}: buttons under 44 px`);
      if (mode === 'basic') {
        const keys = await page.locator('.pb-keys').boundingBox();
        assert.ok(keys.y + keys.height > vp.height * 0.85 && keys.height + 60 > vp.height * 0.35, `${name}: the keypad fills the bottom half`);
      }
      // Fields never make the phone zoom in: 16 px or more.
      await page.locator('.gp-gear').tap();
      const sizes = await page.evaluate(() => [...document.querySelectorAll('.pz-top input, .pz-top select')].map(e => parseFloat(getComputedStyle(e).fontSize)));
      assert.ok(sizes.length && sizes.every(s => s >= 16), `field sizes ${sizes}`);
      await page.locator('.gp-close').tap();
      // Install: manifest, theme colour, iPhone icon, and the worker (127.0.0.1 counts as secure).
      assert.equal(await page.locator('link[rel="manifest"]').count(), 1);
      assert.equal(await page.locator('meta[name="theme-color"]').count(), 1);
      assert.equal(await page.locator('link[rel="apple-touch-icon"][sizes="180x180"]').count(), 1);
      assert.equal(await page.evaluate(() => navigator.serviceWorker.ready.then(r => !!r.active)), true);
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  }
});

test('live: a bill issued on the laptop reaches the phone in under 2 seconds, with vibration; the phone remembers its number', async () => {
  const { ctx, page, errors } = await phone(`/phone.html?msisdn=${P1}&mode=smart`, IPHONE);
  await page.locator('.pz-home').waitFor();
  await live(P1);
  await page.waitForTimeout(300);
  const t0 = Date.now();
  const bill = await H.issueBill(api, { msisdn: P1, amount: '7.00' });
  await page.locator('.pz-banner', { hasText: bill.reference }).waitFor({ timeout: 5000 });
  const ms = Date.now() - t0;
  assert.ok(ms < 2000, `SMS on the phone after ${ms} ms`);
  assert.deepEqual((await page.evaluate(() => window.__buzz))[0], [180, 90, 180]);
  // Opened again without a number in the address: the same number.
  await page.goto(`${H.BASE}/phone.html`);
  await page.locator('.pz-home').waitFor();
  assert.equal(await page.locator('#sim').inputValue(), P1);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('pay by Sapo Wallet on the phone with touch; the receipt opens; the laptop portal and How it works follow live', async () => {
  const bill = await H.issueBill(api, { msisdn: P2, amount: '12.00' });
  const lap = await laptop();
  await lap.page.locator('tr', { hasText: bill.reference }).waitFor();
  assert.ok(!PAID.test(await lap.page.locator('tr', { hasText: bill.reference }).innerText()));
  // How it works beside the citizen phone on the laptop.
  const how = await lap.ctx.newPage();
  await how.goto(`${H.BASE}/phone.html?msisdn=${P2}&mode=smart&device=0`);
  await how.locator('#how .pf-steps').waitFor();
  const { ctx, page, errors } = await phone(`/phone.html?msisdn=${P2}&mode=smart`, PIXEL);
  await page.locator('.pz-icon[aria-label^="Messages"]').tap();
  await page.locator('.pz-row', { hasText: 'LRA' }).tap();
  await page.locator('.pz-bubble', { hasText: `Ref ${bill.reference}: LRA` }).locator('.pz-link').tap();
  const w = page.frameLocator('.pz-frame');
  await w.getByRole('button', { name: 'Find my bill' }).tap();
  await w.getByText('Check and confirm').waitFor();
  await w.getByRole('button', { name: 'Confirm and pay' }).tap();
  await w.getByText('Payment successful').waitFor({ timeout: 20000 });
  const st = await H.until(async () => { const x = await H.billState(bill.reference); return x.status === 'PAID' && x.split ? x : null; }, 15000, 'paid and split');
  assert.ok(st.split, 'split record');
  // The laptop: the list shows Paid without a reload, and How it works shows all eight steps done.
  await lap.page.waitForFunction(([ref, re]) => { const tr = [...document.querySelectorAll('tr')].find(r => r.innerText.includes(ref)); return tr && new RegExp(re).test(tr.innerText); },
    [bill.reference, PAID.source], { timeout: 5000 });
  await how.waitForFunction(() => document.querySelectorAll('#how .pf-step.done').length === 8, null, { timeout: 8000 });
  // The receipt opens inside the phone.
  await w.getByRole('button', { name: 'Download receipt' }).tap();
  await page.locator('.pz-doc iframe').waitFor();
  assert.match(await page.locator('.pz-doc iframe').getAttribute('src'), /^\/r\/[A-Za-z0-9_-]{16,}/);
  assert.deepEqual(errors, []);
  assert.deepEqual(lap.errors, []);
  await ctx.close(); await lap.ctx.close();
});

test('QR code on the phone: "Type the reference instead" pays the bill (the camera itself: smartphone.browser.js)', async () => {
  const bill = await H.issueBill(api, { msisdn: P3, amount: '5.50' });
  const { ctx, page, errors } = await phone(`/phone.html?msisdn=${P3}&mode=smart`, IPHONE);
  await ctx.grantPermissions(['camera']);
  await page.locator('.pz-icon[aria-label="Sapo Wallet"]').tap();
  await page.locator('.pr-tab', { hasText: 'Pay bill' }).tap();
  const w = page.frameLocator('.pz-frame');
  await w.getByText('Who are you paying?').waitFor();
  await w.locator('.sw-card', { hasText: /Domestic/i }).first().tap();   // the bill is a domestic fee (LRA-D-...)
  await w.getByRole('button', { name: 'Scan QR on your notice' }).tap();
  await w.getByRole('button', { name: 'Type the reference instead' }).tap();
  await w.locator('#ref').fill(bill.reference);
  await w.getByRole('button', { name: 'Find my bill' }).tap();
  await w.getByText('Check and confirm').waitFor();
  await w.getByRole('button', { name: 'Confirm and pay' }).tap();
  await w.getByText('Payment successful').waitFor({ timeout: 20000 });
  assert.equal((await H.billState(bill.reference)).status, 'PAID');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('USSD on the basic phone with touch: keys act on touch down (never twice), pay code and PIN, Paid; hold 0 for +', async () => {
  const bill = await H.issueBill(api, { msisdn: P1, amount: '4.25' });
  const code = await codeOf(bill.reference);
  const { ctx, page, errors } = await phone(`/phone.html?msisdn=${P1}&mode=basic`, PIXEL);
  await page.locator('.pb-lcd').waitFor();
  await page.waitForTimeout(500);
  // A key acts as the finger lands, before it lifts.
  const k = await page.locator('.pb-keys .pb-k', { has: page.locator('b:text-is("5")') }).boundingBox();
  const cdp = await ctx.newCDPSession(page);
  const pt = { x: k.x + k.width / 2, y: k.y + k.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
  await page.waitForFunction(() => /5/.test(document.querySelector('.pb-line').innerText), null, { timeout: 2000 });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(150);
  assert.equal((await line(page)).replace(/_$/, ''), '5', 'one 5, not two');
  await page.locator('.pb-k[aria-label^="Clear"]').tap();
  await tapKeys(page, `*227*${code}#`);
  assert.equal((await line(page)).replace(/_$/, ''), `*227*${code}#`);
  await page.locator('.pb-k.call').tap();
  await waitLcd(page, /1\. Confirm/);
  assert.match(await lcd(page), /USD 4\.25/);
  await tapKeys(page, '1'); await page.locator('.pb-k.call').tap();
  await waitLcd(page, /PIN/);
  await tapKeys(page, H.PIN);
  await page.locator('.pb-k.call').tap();
  await waitLcd(page, /Paid\. Receipt RC-/);
  assert.equal((await H.billState(bill.reference)).status, 'PAID');
  assert.ok((await page.evaluate(() => window.__buzz)).includes(12), 'a short buzz on each key');
  // Hold 0 for + in a text mode (the reference field): *227#, 1 Pay, 1 Domestic, then the reference field.
  await page.locator('.pb-k.end').tap();
  await tapKeys(page, '*227#'); await page.locator('.pb-k.call').tap();
  await waitLcd(page, /Pay government/);
  await tapKeys(page, '1'); await page.locator('.pb-k.call').tap();
  await waitLcd(page, /Domestic/);
  await tapKeys(page, '1'); await page.locator('.pb-k.call').tap();
  await waitLcd(page, /reference/);
  const z = await page.locator('.pb-keys .pb-k', { has: page.locator('b:text-is("0")') }).boundingBox();
  const zp = { x: z.x + z.width / 2, y: z.y + z.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [zp] });
  await page.waitForTimeout(900);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(() => /\+/.test(document.querySelector('.pb-line').innerText), null, { timeout: 2000 });
  assert.equal((await line(page)).replace(/_$/, '').trim(), '+');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a dropped connection shows "Reconnecting"; a bill sent meanwhile arrives when it comes back; nothing is lost', async () => {
  const { ctx, page, errors } = await phone(`/phone.html?msisdn=${P3}&mode=smart`, PIXEL);
  await page.locator('.pz-home').waitFor();
  await live(P3);
  await page.waitForTimeout(300);
  // The phone loses its network and the live connection breaks (here: the server restarts while the phone is offline).
  await ctx.setOffline(true);
  await H.stopApp(app);
  app = await H.startApp(ON);
  await page.locator('.gp-live', { hasText: 'Reconnecting' }).waitFor({ timeout: 8000 });
  const a = await H.issueBill(api, { msisdn: P3, amount: '1.10' });
  const b = await H.issueBill(api, { msisdn: P3, amount: '1.20' });
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('.pz-banner', { hasText: a.reference }).count(), 0, 'not yet');
  await ctx.setOffline(false);
  await page.locator('.gp-live', { hasText: 'Back online' }).waitFor({ timeout: 10000 });
  await page.locator('.pz-icon[aria-label^="Messages"]').tap();
  await page.locator('.pz-row', { hasText: 'LRA' }).tap();
  for (const ref of [a.reference, b.reference]) await page.locator('.pz-bubble', { hasText: ref }).first().waitFor({ timeout: 8000 });
  assert.deepEqual(errors.filter(e => !/ERR_INTERNET_DISCONNECTED|Failed to fetch|net::/.test(e)), []);
  await ctx.close();
});

test('a tunnel that holds the live stream back: the phone still gets the bill within a few seconds by checking', async () => {
  const { ctx, page, errors } = await phone(`/phone.html?msisdn=${P2}&mode=smart`, IPHONE);
  // The stream opens but no message ever comes through (as some tunnels and proxies do).
  await page.route('**/api/live/phone**', route => route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: ': held\n\n' }));
  await page.reload();
  await page.locator('.pz-home').waitFor();
  await page.waitForTimeout(1500);
  assert.equal(await page.evaluate(() => window.gopayPhoneTest.liveUp()), false, 'not trusted until hello arrives');
  const t0 = Date.now();
  const bill = await H.issueBill(api, { msisdn: P2, amount: '2.40' });
  await page.locator('.pz-banner', { hasText: bill.reference }).waitFor({ timeout: 6000 });
  assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
  assert.deepEqual(errors.filter(e => !/event-stream|EventSource/i.test(e)), []);
  await ctx.close();
});

test('the phone\'s Back button and back gesture stay inside the app; swipe up from the bottom goes home', async () => {
  const { ctx, page, errors } = await phone(`/phone.html?msisdn=${P1}&mode=smart`, PIXEL);
  await page.locator('.pz-home').waitFor();
  const app = () => page.evaluate(() => window.gopayPhoneTest.app());
  await page.locator('.pz-icon[aria-label^="Messages"]').tap();
  await page.locator('.pz-row', { hasText: 'LRA' }).tap();
  assert.equal(await app(), 'thread');
  await page.goBack();
  await page.waitForFunction(() => window.gopayPhoneTest.app() === 'messages');
  await page.goBack();
  await page.waitForFunction(() => window.gopayPhoneTest.app() === 'home');
  assert.match(page.url(), /\/phone\.html/, 'still in the app');
  // Swipe up from the bottom edge.
  await page.locator('.pz-icon[aria-label="Sapo Wallet"]').tap();
  assert.equal(await app(), 'wallet');
  const vp = page.viewportSize();
  const cdp = await ctx.newCDPSession(page);
  const x = vp.width / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: vp.height - 8 }] });
  for (const y of [vp.height - 60, vp.height - 140, vp.height - 220]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(() => window.gopayPhoneTest.app() === 'home', null, { timeout: 3000 });
  // The basic phone: Back leaves a menu for the idle screen.
  await page.goto(`${H.BASE}/phone.html?msisdn=${P1}&mode=basic`);
  await page.locator('.pb-lcd').waitFor();
  await tapKeys(page, '*227#'); await page.locator('.pb-k.call').tap();
  await waitLcd(page, /Pay government/);
  await page.goBack();
  await page.waitForFunction(() => !/Pay government/.test(document.querySelector('.pb-lcd').innerText), null, { timeout: 3000 });
  assert.match(page.url(), /\/phone\.html/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Demo devices: a large code per phone, a green dot for each connected phone, and Send test message', async () => {
  const lap = await laptop('admin', '#/demo-devices');
  await lap.page.locator('.dd-big').first().waitFor();
  assert.equal(await lap.page.locator('.dd-big[data-kind="smart"]').count(), 3);
  assert.equal(await lap.page.locator('.dd-big[data-kind="basic"]').count(), 3);
  assert.equal(await lap.page.locator('.dd-big[data-kind="ussd"]').count(), 1);
  const card = lap.page.locator(`.dd-big[data-kind="basic"][data-msisdn="${P2}"]`);
  assert.equal(await card.locator('.dd-dot').getAttribute('data-on'), 'false');
  const { ctx, page, errors } = await phone(`/phone.html?msisdn=${P2}&mode=basic`, IPHONE);
  await page.locator('.pb-lcd').waitFor();
  await lap.page.waitForFunction(m => document.querySelector(`.dd-big[data-kind="basic"][data-msisdn="${m}"] .dd-dot`).dataset.on === 'true', P2, { timeout: 8000 });
  // The USSD phone shows with its number on the USSD card.
  const u = await phone(`/ussd.html?msisdn=${P3}`, PIXEL);
  await lap.page.waitForFunction(m => /Connected: .*28282828/.test(document.querySelector('.dd-big[data-kind="ussd"] .dd-dot').innerText), P3, { timeout: 8000 });
  await card.getByRole('button', { name: 'Send test message' }).click();
  await waitLcd(page, /new message/, 5000);
  await ctx.close(); await u.ctx.close();
  await lap.page.waitForFunction(m => document.querySelector(`.dd-big[data-kind="basic"][data-msisdn="${m}"] .dd-dot`).dataset.on === 'false', P2, { timeout: 8000 });
  assert.deepEqual(errors, []);
  assert.deepEqual(u.errors, []);
  assert.deepEqual(lap.errors, []);
  await lap.ctx.close();
});
