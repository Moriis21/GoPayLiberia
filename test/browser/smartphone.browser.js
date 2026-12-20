// Browser tests (Playwright): the smartphone on /phone.html. Run with: npm run test:browser
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright');
const H = require('./harness');

if (!process.env.TEST_DATABASE_URL) { test('browser tests skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }

let app, browser, api;
before(async () => {
  await H.resetDb();
  app = await H.startApp();
  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  api = await H.login();
});
after(async () => { if (browser) await browser.close(); await H.stopApp(app); });

const EMAIL = 'fatu.kamara@example.org';
async function phone(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...opts });
  const page = await ctx.newPage();
  const errors = H.watch(page);
  await page.goto(`${H.BASE}/phone.html?msisdn=${opts.msisdn || H.A}&email=${EMAIL}&mode=smart`);
  await page.locator('.pz-home').waitFor();
  return { ctx, page, errors };
}
const screen = page => page.locator('.pz-screen');
// Messages arrive by the notifier (every 3 s) and the phone's poll (every 5 s).
const waitText = (loc, text, timeout = 20000) => loc.filter({ hasText: text }).first().waitFor({ timeout });
async function hold(page, loc, ms = 1700) {
  const b = await loc.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down(); await page.waitForTimeout(ms); await page.mouse.up();
}

test('home screen: clock, date, four apps, status bar with operator, 4G, signal and the sound toggle', async () => {
  const { ctx, page, errors } = await phone();
  const s = screen(page);
  assert.match(await s.locator('.pz-bigclock').innerText(), /^\d{2}:\d{2}$/);
  assert.match(await s.locator('.pz-date').innerText(), /\w+day \d{1,2} \w+/);
  for (const name of ['Messages', 'Email', 'Sapo Wallet', 'Phone']) assert.equal(await s.locator(`.pz-icon[aria-label^="${name}"]`).count(), 1, name);
  assert.match(await s.locator('.pz-status').innerText(), /4G/);
  assert.equal(await s.locator('.pr-sound').count(), 1);
  assert.equal(await page.locator('.pr-pill').count(), 1, 'tap to turn on sound');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a new bill: SMS and email arrive on the right phone only, with banner, badges and the message sound', async () => {
  const { ctx, page, errors } = await phone();
  const other = await phone({ msisdn: H.B });
  // Sound needs a first tap, like a real browser.
  await page.locator('.pr-pill').click();
  await page.evaluate(() => {
    window.__sounds = []; const p = window.PhoneRealism.play; window.PhoneRealism.play = n => { window.__sounds.push(n); return p(n); };
    window.__shakes = 0; const v = window.PhoneRealism.vibrate; window.PhoneRealism.vibrate = el => { window.__shakes++; return v(el); };
  });
  const bill = await H.issueBill(api, { email: EMAIL });
  await waitText(page.locator('.pz-banner'), bill.reference);
  assert.match(await page.locator('.pz-icon[aria-label^="Messages"]').getAttribute('aria-label'), /unread/);
  assert.match(await page.locator('.pz-icon[aria-label^="Email"]').getAttribute('aria-label'), /unread/);
  assert.ok((await page.evaluate(() => window.__sounds)).includes('sms'), 'message sound');
  assert.ok(await page.evaluate(() => window.__shakes) > 0, 'the phone shakes');
  // The other demo SIM never sees this bill.
  await other.page.waitForTimeout(6000);
  assert.ok(!(await screen(other.page).innerText()).includes(bill.reference));
  // Opening the message hides the banner, so the Back arrow and the title can be used.
  await page.locator('.pz-banner').click();
  assert.equal(await page.locator('.pz-banner').isHidden(), true);
  assert.equal(await page.locator('.pz-bar .pz-back').isVisible(), true);
  assert.deepEqual(errors, []);
  await other.ctx.close(); await ctx.close();
});

test('Messages: pay by the Pay now link in Sapo Wallet; receipt, Paid bill, split record, receipt SMS and the receipt viewer', async () => {
  const { ctx, page, errors } = await phone();
  const bill = await H.issueBill(api, { email: EMAIL, amount: '21.00' });
  await page.locator('.pz-icon[aria-label^="Messages"]').click();
  await waitText(page.locator('.pz-row'), 'LRA');
  await page.locator('.pz-row', { hasText: 'LRA' }).click();
  await waitText(page.locator('.pz-bubble'), bill.reference);
  await page.locator('.pz-bubble', { hasText: `Ref ${bill.reference}: LRA` }).locator('.pz-link').click();
  const w = page.frameLocator('.pz-frame');
  await w.getByText('Filled in from your Pay now link').waitFor();
  assert.equal(await w.locator('#ref').inputValue(), bill.reference);
  await w.getByRole('button', { name: 'Find my bill' }).click();
  await w.getByText('Check and confirm').waitFor();
  assert.match(await w.locator('.sw-bill').innerText(), /USD 21\.00/);
  await w.getByRole('button', { name: 'Confirm and pay' }).click();
  await w.getByText('Payment successful').waitFor({ timeout: 20000 });
  const st = await H.until(async () => { const x = await H.billState(bill.reference); return x.status === 'PAID' && x.split ? x : null; }, 15000, 'paid and split');
  assert.equal(st.status, 'PAID');
  assert.ok(st.split, 'split record');
  // Download receipt opens the official receipt inside the phone.
  await w.getByRole('button', { name: 'Download receipt' }).click();
  await page.locator('.pz-doc iframe').waitFor();
  assert.match(await page.locator('.pz-doc iframe').getAttribute('src'), /^\/r\/[A-Za-z0-9_-]{16,}/);
  await page.locator('.pz-doc .pz-back').click();
  // The receipt SMS with the /r/ link arrives, and tapping it opens the receipt viewer.
  await page.locator('.pz-homebar').click();
  await page.locator('.pz-icon[aria-label^="Messages"]').click();
  await page.locator('.pz-row', { hasText: 'LRA' }).click();
  await waitText(page.locator('.pz-bubble'), 'official receipt', 25000);
  await page.locator('.pz-bubble', { hasText: 'official receipt' }).last().locator('.pz-link').click();
  const pdf = await page.locator('.pz-doc iframe').getAttribute('src');
  const res = await fetch(`${H.BASE}${pdf.split('#')[0]}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Email: the bill email, its QR attachment, and paying by scanning that QR (photo) in Sapo Wallet', async () => {
  const { ctx, page, errors } = await phone();
  const bill = await H.issueBill(api, { email: EMAIL, amount: '9.50' });
  await page.locator('.pz-icon[aria-label^="Email"]').click();
  await waitText(page.locator('.pz-row'), bill.reference);
  await page.locator('.pz-row', { hasText: bill.reference }).first().click();
  assert.match(await page.locator('.pz-refcard').innerText(), new RegExp(bill.reference));
  await page.locator('.pz-attach').click();
  const img = page.locator('.pz-full img');
  await img.waitFor();
  const src = await img.getAttribute('src');
  const png = Buffer.from(await (await fetch(`${H.BASE}${src}`)).arrayBuffer());
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  const file = path.join(os.tmpdir(), `gopay-qr-${process.pid}.png`);
  fs.writeFileSync(file, png);
  await page.locator('.pz-full .pz-back').click();
  // Sapo Wallet: Pay government, the agency, Scan QR, photo of the QR.
  await page.locator('.pz-homebar').click();
  await page.locator('.pz-icon[aria-label="Sapo Wallet"]').click();
  const w = page.frameLocator('.pz-frame');
  await w.getByRole('button', { name: /Pay government/ }).click();
  await w.locator('.sw-card').first().click();
  await w.getByRole('button', { name: 'Scan QR on your notice' }).click();
  await w.getByText('Scan the QR on your notice').waitFor();
  await w.locator('#qr-photo').setInputFiles(file);
  await w.getByText('Filled in from the QR code').waitFor();
  assert.equal(await w.locator('#ref').inputValue(), bill.reference);
  await w.getByRole('button', { name: 'Find my bill' }).click();
  await w.getByRole('button', { name: 'Confirm and pay' }).click();
  await w.getByText('Payment successful').waitFor({ timeout: 20000 });
  await H.until(async () => (await H.billState(bill.reference)).split, 15000, 'split');
  fs.rmSync(file, { force: true });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Scan QR: a camera opens on a secure page; a QR that is not GoPay is refused; typing stays available', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['camera'] });
  const page = await ctx.newPage();
  const errors = H.watch(page);
  await page.goto(`${H.BASE}/citizen.html?msisdn=${H.A}`);
  await page.getByRole('button', { name: /Pay government/ }).click();
  await page.locator('.sw-card').first().click();
  await page.getByRole('button', { name: 'Scan QR on your notice' }).click();
  // Headless Chromium has a fake camera: the video starts (localhost counts as secure).
  await page.waitForFunction(() => { const v = document.querySelector('.sw-scan video'); return v && v.srcObject; }, null, { timeout: 10000 });
  const file = path.join(os.tmpdir(), `gopay-notqr-${process.pid}.png`);
  fs.writeFileSync(file, await require('qrcode').toBuffer('https://example.org/not-a-bill', { margin: 2, width: 320 }));
  await page.locator('#qr-photo').setInputFiles(file);
  await page.getByText('This QR code is not a GoPay payment notice.').waitFor();
  fs.rmSync(file, { force: true });
  await page.getByRole('button', { name: 'Type the reference instead' }).click();
  await page.locator('#ref').waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Sapo Wallet tabs: Home, Pay bill, Receipts and Profile', async () => {
  const { ctx, page, errors } = await phone();
  await page.locator('.pz-icon[aria-label="Sapo Wallet"]').click();
  const w = page.frameLocator('.pz-frame');
  await w.locator('.sw-name').waitFor();
  const tab = name => page.locator('.pr-tab', { hasText: name });
  await tab('Pay bill').click();
  await w.getByText('Who are you paying?').waitFor();
  await tab('Home').click();
  await w.locator('.sw-name').waitFor();
  assert.equal(await w.locator('.sw-name').innerText(), 'Fatu');
  await tab('Receipts').click();
  await w.locator('#recent').waitFor();
  await tab('Profile').click();
  await page.locator('.pr-profile').waitFor();
  assert.match(await page.locator('.pr-profile').innerText(), /Fatu Kamara[\s\S]*\*\*\*\*0001/);
  await page.locator('.pr-profile .pz-back').click();
  assert.equal(await page.locator('.pr-profile').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Phone dialler: *227*<pay code># pays by USSD with the PIN; a wrong PIN is refused first', async () => {
  const { ctx, page, errors } = await phone();
  const bill = await H.issueBill(api, { amount: '4.00' });
  const [{ code }] = await H.db('SELECT code FROM pay_code WHERE reference=$1', [bill.reference]);
  await page.locator('.pz-icon[aria-label="Phone"]').click();
  for (const k of `*227*${code}#`) await page.locator('.pz-key', { has: page.locator(`b:text-is("${k}")`) }).click();
  assert.equal(await page.locator('.pz-dialnum').innerText(), `*227*${code}#`);
  await page.locator('.pz-del').click();
  await page.locator('.pz-key', { has: page.locator('b:text-is("#")') }).click();
  await page.locator('.pz-call').click();
  const dlg = page.locator('.pz-ussd');
  await dlg.getByText('1. Confirm').waitFor();
  assert.match(await dlg.innerText(), /USD 4\.00/);
  await dlg.locator('.pz-ussd-quick button', { hasText: 'Confirm' }).click();
  await dlg.getByText('Enter your 4-digit wallet PIN').waitFor();
  const wrong = String((Number(H.PIN) + 1) % 10000).padStart(4, '0');
  await dlg.locator('.pz-ussd-in').fill(wrong);
  await dlg.getByRole('button', { name: 'Send' }).click();
  await dlg.getByText('Wrong PIN. 2 tries left.').waitFor();
  for (const k of H.PIN) await dlg.locator('.pz-ussd-keys button', { hasText: k }).first().click();
  await dlg.getByRole('button', { name: 'Send' }).click();
  await dlg.getByText(/Paid\. Receipt RC-/).waitFor({ timeout: 20000 });
  assert.equal((await H.billState(bill.reference)).status, 'PAID');
  await dlg.getByRole('button', { name: 'OK' }).click();
  assert.equal(await page.locator('.pz-ussd-wrap').isHidden(), true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Back, Home bar and Escape: every screen goes back one step; Home always ends on the home screen', async () => {
  const { ctx, page, errors } = await phone();
  await page.locator('.pz-icon[aria-label^="Messages"]').click();
  await page.locator('.pz-row').first().click();
  assert.equal(await page.evaluate(() => window.gopayPhoneTest.app()), 'thread');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.gopayPhoneTest.app()), 'messages');
  await page.locator('.pz-bar .pz-back').click();
  assert.equal(await page.evaluate(() => window.gopayPhoneTest.app()), 'home');
  await page.locator('.pz-icon[aria-label^="Email"]').click();
  await page.locator('.pz-homebar').click();
  assert.equal(await page.evaluate(() => window.gopayPhoneTest.app()), 'home');
  // A USSD dialog: Escape closes it and ends the session.
  await page.locator('.pz-icon[aria-label="Phone"]').click();
  for (const k of '*227#') await page.locator('.pz-key', { has: page.locator(`b:text-is("${k}")`) }).click();
  await page.locator('.pz-call').click();
  await page.locator('.pz-ussd').getByText('1. Pay government').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.pz-ussd-wrap').isHidden(), true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('power button: tap locks and unlocks; hold 1.5 s powers off (messages held) and on again with the boot screen', async () => {
  const { ctx, page, errors } = await phone();
  const pw = page.locator('.pr-power');
  await pw.click();
  await page.locator('.pr-lock').waitFor();
  assert.equal(await page.evaluate(() => window.gopayPhoneTest.power()), 'locked');
  assert.match(await page.locator('.pr-lock').innerText(), /Press the side button to unlock/);
  await pw.click();
  assert.equal(await page.locator('.pr-lock').count(), 0);
  await hold(page, pw);
  await page.locator('.pr-ask').getByRole('button', { name: 'Power off' }).click();
  assert.equal(await page.evaluate(() => window.gopayPhoneTest.power()), 'off');
  // A message that arrives while the phone is off waits for it.
  const bill = await H.issueBill(api, { amount: '2.00' });
  await page.waitForTimeout(9000);
  assert.equal(await page.locator('.pz-banner:visible').count(), 0);
  // Keys do nothing while off.
  await page.locator('.pz-homebar').click({ force: true });
  assert.equal(await page.evaluate(() => window.gopayPhoneTest.power()), 'off');
  await hold(page, pw);
  await page.locator('.pr-boot').waitFor();
  await page.locator('.pr-boot').waitFor({ state: 'detached', timeout: 15000 });
  assert.equal(await page.evaluate(() => window.gopayPhoneTest.power()), 'on');
  // What arrived while off is announced after power on (the banner shows the newest bill or payment message).
  await page.locator('.pz-banner').waitFor({ timeout: 10000 });
  await page.locator('.pz-banner').click();
  await page.locator('.pz-homebar').click();
  await page.locator('.pz-icon[aria-label^="Messages"]').click();
  await page.locator('.pz-row', { hasText: 'LRA' }).click();
  await waitText(page.locator('.pz-bubble'), bill.reference, 10000);
  assert.deepEqual(errors, []);
  await ctx.close();
});
