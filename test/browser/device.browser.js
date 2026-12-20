// Browser tests (Playwright): real phones. Device mode, install (PWA) and Demo devices, with their settings on.
// A Pixel 7 profile (small touch screen) stands in for a real phone. Run with: npm run test:browser
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, devices } = require('playwright');
const H = require('./harness');

if (!process.env.TEST_DATABASE_URL) { test('browser tests skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }

const ON = { DEVICE_MODE_ENABLED: 'true', PWA_ENABLED: 'true', DEMO_DEVICES_ENABLED: 'true' };
let app, browser, api;
before(async () => {
  await H.resetDb(ON);
  app = await H.startApp(ON);
  browser = await chromium.launch();
  api = await H.login();
});
after(async () => { if (browser) await browser.close(); await H.stopApp(app); });

const PHONE = devices['Pixel 7'];
async function open(url, profile = PHONE, init) {
  const ctx = await browser.newContext({ ...profile });
  const page = await ctx.newPage();
  const errors = H.watch(page);
  if (init) await page.addInitScript(init);
  await page.goto(`${H.BASE}${url}`);
  return { ctx, page, errors };
}
const box = async loc => loc.boundingBox();

test('device mode: on a real phone the smartphone fills the screen, with no drawn frame, notes or top bar', async () => {
  const { ctx, page, errors } = await open(`/phone.html?msisdn=${H.A}&mode=smart`);
  await page.locator('.pz-home').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('gp-device')), true);
  const vp = page.viewportSize();
  const b = await box(page.locator('.pz-phone'));
  assert.ok(Math.abs(b.width - vp.width) <= 1 && Math.abs(b.height - vp.height) <= 2, `phone ${b.width}x${b.height} in ${vp.width}x${vp.height}`);
  for (const sel of ['.pz-top', '.pz-notes', '.pz-notch', '.pr-power']) assert.equal(await page.locator(sel).isVisible(), false, sel);
  assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth), true, 'no sideways scroll');
  // The settings button opens the SIM, email and phone type as a sheet.
  await page.locator('.gp-gear').tap();
  assert.equal(await page.locator('.pz-top').isVisible(), true);
  await page.locator('.gp-close').tap();
  assert.equal(await page.locator('.pz-top').isVisible(), false);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('device mode: a laptop keeps the drawn phone; ?device=1 forces device mode, ?device=0 turns it off', async () => {
  const laptop = { viewport: { width: 1280, height: 900 } };
  let { ctx, page } = await open(`/phone.html?msisdn=${H.A}`, laptop);
  await page.locator('.pz-home').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('gp-device')), false);
  assert.equal(await page.locator('.pz-top').isVisible(), true);
  assert.equal(await page.locator('.pz-notch').isVisible(), true);
  await ctx.close();
  ({ ctx, page } = await open(`/phone.html?msisdn=${H.A}&device=1`, laptop));
  await page.locator('.pz-home').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('gp-device')), true);
  await ctx.close();
  ({ ctx, page } = await open(`/phone.html?msisdn=${H.A}&device=0`));
  await page.locator('.pz-home').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('gp-device')), false);
  await ctx.close();
});

test('device mode: a new bill vibrates the real phone; keys give a short buzz', async () => {
  const { ctx, page, errors } = await open(`/phone.html?msisdn=${H.A}&mode=smart`, PHONE,
    () => { window.__buzz = []; navigator.vibrate = p => { window.__buzz.push(p); return true; }; });
  await page.locator('.pz-home').waitFor();
  await page.waitForTimeout(1200);
  const bill = await H.issueBill(api, { amount: '3.30' });
  await page.locator('.pz-banner', { hasText: bill.reference }).waitFor({ timeout: 20000 });
  assert.deepEqual((await page.evaluate(() => window.__buzz))[0], [180, 90, 180]);
  await page.locator('.pz-icon[aria-label="Phone"]').tap();
  await page.locator('.pz-key').first().tap();
  assert.ok((await page.evaluate(() => window.__buzz)).includes(12));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('device mode: the basic phone fills the screen and the phone\'s own keyboard types the reference, then it pays', async () => {
  const { ctx, page, errors } = await open(`/phone.html?msisdn=${H.A}&mode=basic`);
  await page.locator('.pb-lcd').waitFor();
  const vp = page.viewportSize();
  const b = await box(page.locator('.pb-phone'));
  assert.ok(Math.abs(b.width - vp.width) <= 1, 'full width');
  assert.ok(b.height <= vp.height + 2, 'fits the screen');
  const bill = await H.issueBill(api, { amount: '4.40' });
  const key = k => page.locator('.pb-keys .pb-k', { has: page.locator(`b:text-is("${k}")`) }).tap();
  for (const k of '*227#') await key(k);
  await page.locator('.pb-k.call').tap();
  await page.waitForFunction(() => /Domestic fee|1\. Pay government/.test(document.querySelector('.pb-lcd').innerText));
  await key('1'); await page.locator('.pb-k.call').tap();
  await page.waitForFunction(() => /Domestic fee/.test(document.querySelector('.pb-lcd').innerText));
  assert.equal(await page.locator('.gp-kbd').isVisible(), false, 'no keyboard button for a menu choice');
  await key('1'); await page.locator('.pb-k.call').tap();
  await page.waitForFunction(() => /Enter payment reference/.test(document.querySelector('.pb-lcd').innerText));
  await page.locator('.gp-kbd').waitFor();
  await page.locator('.gp-kbd').tap();
  await page.keyboard.type(bill.reference.toLowerCase());
  assert.equal(await page.locator('.pb-line').innerText(), `${bill.reference}_`);
  await page.keyboard.press('Backspace');
  await page.keyboard.type(bill.reference.slice(-1));
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /1\. Confirm/.test(document.querySelector('.pb-lcd').innerText), null, { timeout: 20000 });
  await key('1'); await page.locator('.pb-k.call').tap();
  await page.waitForFunction(() => /PIN/.test(document.querySelector('.pb-lcd').innerText));
  for (const k of H.PIN) await key(k);
  await page.locator('.pb-k.call').tap();
  await page.waitForFunction(() => /Paid\. Receipt RC-/.test(document.querySelector('.pb-lcd').innerText), null, { timeout: 20000 });
  assert.equal((await H.until(async () => { const x = await H.billState(bill.reference); return x.split ? x : null; }, 15000, 'split')).status, 'PAID');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('device mode: /ussd.html fills the screen, picks the SIM from the link and keeps every key', async () => {
  const { ctx, page, errors } = await open(`/ussd.html?msisdn=${H.B}`);
  await page.locator('#sim option').nth(1).waitFor({ state: 'attached' });
  await page.waitForFunction(() => /Dial/.test(document.getElementById('text').innerText));
  assert.equal(await page.locator('#sim').inputValue(), H.B);
  assert.equal(await page.locator('.u-intro').isVisible(), false);
  const vp = page.viewportSize();
  const b = await box(page.locator('.u-phone'));
  assert.ok(Math.abs(b.width - vp.width) <= 1, 'full width');
  const end = await box(page.locator('#pad .u-key').last());
  assert.ok(end.y + end.height <= vp.height + 1, 'the last key row is on screen');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('install: manifest, icons and service worker for Sapo Wallet, the phone and the USSD phone', async () => {
  for (const [url, app, name] of [[`/citizen.html?msisdn=${H.A}`, 'wallet', 'Sapo Wallet'], [`/phone.html?msisdn=${H.A}&mode=basic`, 'phone', 'GoPay citizen phone'], [`/ussd.html?msisdn=${H.A}`, 'ussd', 'GoPay USSD phone']]) {
    const { ctx, page, errors } = await open(url);
    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    assert.ok(href.startsWith(`/pwa/${app}.webmanifest`), href);
    const m = await (await fetch(`${H.BASE}${href}`)).json();
    assert.equal(m.name, name);
    assert.equal(m.display, 'standalone');
    assert.ok(m.start_url.includes(`msisdn=${H.A}`), 'opens with the same demo number');
    for (const i of m.icons) {
      const r = await fetch(`${H.BASE}${i.src}`);
      assert.equal(r.status, 200, i.src);
      assert.equal(r.headers.get('content-type'), 'image/png');
    }
    assert.ok(m.icons.some(i => i.purpose === 'maskable'));
    // localhost counts as secure, so the service worker installs (on ngrok it is https).
    const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
    assert.equal(scope, `${H.BASE}/`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('install: the service worker never answers for the API or receipts, and the phone pages still work through it', async () => {
  const { ctx, page, errors } = await open(`/phone.html?msisdn=${H.A}&mode=smart`);
  await page.evaluate(async () => navigator.serviceWorker.ready);
  await page.reload();
  await page.locator('.pz-home').waitFor();
  assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), true, 'controlled after reload');
  const names = await page.evaluate(async () => { const c = await caches.open('gopay-phones-v1'); return (await c.keys()).map(r => new URL(r.url).pathname); });
  assert.ok(names.includes('/phone.js'));
  assert.ok(!names.some(n => /^\/(api|r|p)\//.test(n)), names.join(','));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Demo devices: a QR code per phone page with the demo number filled in, for administrators only', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = H.watch(page);
  await page.goto(`${H.BASE}/`);
  await page.locator('input[autocomplete="username"], input[name="username"], #username').first().fill('admin');
  await page.locator('input[type="password"]').first().fill(H.PASSWORD);
  await page.keyboard.press('Enter');
  await page.locator('nav a[href="#/demo-devices"]').click();
  await page.locator('.dd-card').first().waitFor();
  assert.deepEqual(await page.locator('.dd-card h2').allInnerTexts(), ['Smartphone', 'Basic phone', 'USSD phone', 'Sapo Wallet']);
  assert.match(await page.locator('main').innerText(), /A phone cannot open that address/, 'warns that localhost is not reachable from a phone');
  await page.selectOption('.dd-form select', H.B);
  await page.locator(`.dd-card[data-kind="basic"] .dd-url:has-text("msisdn=${H.B}")`).waitFor();
  // Read the QR code itself with the page's own QR reader.
  await page.addScriptTag({ url: '/qr%20reader.js' });
  const read = await page.evaluate(async () => {
    const img = document.querySelector('.dd-card[data-kind="basic"] img');
    await img.decode();
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height);
    return (window.jsQR(d.data, d.width, d.height) || {}).data;
  });
  assert.equal(read, `${H.BASE}/phone.html?msisdn=${H.B}&email=citizen.demo%40example.org&mode=basic`);
  // Not for other roles.
  const rev = await H.login('lra.revenue');
  assert.equal((await rev('GET', '/api/device/demo-links')).status, 403);
  assert.deepEqual(errors, []);
  await ctx.close();
});
