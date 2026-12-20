// Browser tests (Playwright): the basic phone on /phone.html and the feature phone on /ussd.html. Run with: npm run test:browser
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const H = require('./harness');

if (!process.env.TEST_DATABASE_URL) { test('browser tests skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }

let app, browser, api;
before(async () => {
  await H.resetDb();
  app = await H.startApp();
  browser = await chromium.launch();
  api = await H.login();
});
after(async () => { if (browser) await browser.close(); await H.stopApp(app); });

const codeOf = async ref => (await H.db('SELECT code FROM pay_code WHERE reference=$1', [ref]))[0].code;
const wrongPin = () => String((Number(H.PIN) + 1) % 10000).padStart(4, '0');

// ---------- Basic phone on /phone.html ----------
async function basicPhone(msisdn = H.A) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = H.watch(page);
  await page.goto(`${H.BASE}/phone.html?msisdn=${msisdn}&mode=basic`);
  await page.locator('.pb-lcd').waitFor();
  await page.waitForTimeout(600);
  return { ctx, page, errors };
}
const lcd = page => page.locator('.pb-lcd').innerText();
const line = page => page.locator('.pb-line').innerText();
const key = (page, k) => page.locator('.pb-keys .pb-k', { has: page.locator(`b:text-is("${k}")`) }).click();
const keys = async (page, s) => { for (const k of s) await key(page, k); };
const send = page => page.locator('.pb-k.call').click();
async function waitLcd(page, re, timeout = 20000) {
  await page.waitForFunction(r => new RegExp(r).test(document.querySelector('.pb-lcd').innerText), re.source, { timeout });
}

test('basic phone: idle screen, network bar, keypad, delete and hold to clear, soft keys', async () => {
  const { ctx, page, errors } = await basicPhone();
  assert.match(await lcd(page), /GoPay demo phone|new message/);
  assert.match(await page.locator('.pb-status').innerText(), /3G|2G/);
  await keys(page, '*22');
  assert.equal(await line(page), '*22_');
  await page.locator('.pb-ctl .pb-k[aria-label="Clear"]').click();
  assert.equal(await line(page), '*2_');
  // Holding C clears everything.
  const c = await page.locator('.pb-ctl .pb-k[aria-label="Clear"]').boundingBox();
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2); await page.mouse.down(); await page.waitForTimeout(1000); await page.mouse.up();
  assert.equal(await line(page), '_');
  // The right soft key deletes while there is text.
  await keys(page, '12');
  await page.locator('.pb-softk.r').click();
  assert.equal(await line(page), '1_');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('basic phone: SMS inbox, reading a bill SMS, and paying it with the Dial soft key, the PIN and USSD', async () => {
  const { ctx, page, errors } = await basicPhone();
  const bill = await H.issueBill(api, { amount: '3.00' });
  await waitLcd(page, /new message/);
  assert.match(await page.locator('.pb-softk').first().innerText(), /Read/);
  await send(page);   // reads the newest unread message
  await waitLcd(page, /LRA/);
  // The list: Back from a message shows the inbox.
  await page.locator('.pb-softk.r').click();
  await waitLcd(page, /^Messages/);
  const list = await lcd(page);
  const n = list.split('\n').findIndex(l => /LRA/.test(l));
  assert.ok(n > 0);
  // Open the "No smartphone?" SMS and dial its code with the soft key.
  const rows = list.split('\n').slice(1);
  let opened = false;
  for (let i = 0; i < rows.length && !opened; i++) {
    await keys(page, String(i + 1)); await send(page);
    if (/\*227\*\d{6}#/.test(await lcd(page)) && (await lcd(page)).includes(bill.reference)) opened = true;
    else { await page.locator('.pb-softk.r').click(); await waitLcd(page, /^Messages/); }
  }
  assert.ok(opened, 'found the USSD SMS');
  assert.equal(await page.locator('.pb-softk').first().innerText(), 'Dial');
  await page.locator('.pb-softk').first().click();
  await waitLcd(page, /1\. Confirm/);
  assert.match(await lcd(page), /USD 3\.00/);
  await keys(page, '1'); await send(page);
  await waitLcd(page, /PIN/);
  await keys(page, H.PIN);
  assert.equal(await line(page), '****_', 'the PIN is hidden');
  await send(page);
  await waitLcd(page, /Paid\. Receipt RC-/);
  const st = await H.until(async () => { const x = await H.billState(bill.reference); return x.split ? x : null; }, 15000, 'split');
  assert.equal(st.status, 'PAID');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('basic phone: *227# main menu with 4. Messages, text modes and symbols in the reference, the red key ends', async () => {
  const { ctx, page, errors } = await basicPhone();
  await keys(page, '*227#'); await send(page);
  await waitLcd(page, /4\. Messages/);
  await keys(page, '1'); await send(page);
  await waitLcd(page, /Domestic fee/);
  await keys(page, '1'); await send(page);
  await waitLcd(page, /Enter payment reference/);
  // Text field: starts in ABC; multi-tap 5 three times = L; # changes the mode; * opens symbols, 1 picks the dash.
  assert.equal(await page.locator('.pb-mode').innerText(), 'ABC');
  await keys(page, '555');
  await page.waitForTimeout(900);
  assert.equal(await line(page), 'L_');
  await keys(page, '*');
  await waitLcd(page, /Symbols/);
  await keys(page, '1');
  assert.equal(await line(page), 'L-_');
  await keys(page, '#');
  assert.equal(await page.locator('.pb-mode').innerText(), '123');
  await keys(page, '7');
  assert.equal(await line(page), 'L-7_');
  // The red key ends the session.
  await page.locator('.pb-k.end').click();
  await waitLcd(page, /GoPay demo phone|new message/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('basic phone: holding the red key is the power key; a phone that is off ignores the keypad', async () => {
  const { ctx, page, errors } = await basicPhone();
  const end = await page.locator('.pb-k.end').boundingBox();
  const hold = async () => { await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2); await page.mouse.down(); await page.waitForTimeout(1700); await page.mouse.up(); };
  await hold();
  await page.locator('.pr-ask').getByRole('button', { name: 'Power off' }).click();
  assert.equal(await page.evaluate(() => window.gopayPhoneTest.power()), 'off');
  await keys(page, '5');
  assert.equal(await page.evaluate(() => window.gopayPhoneTest.power()), 'off');
  await hold();
  await page.locator('.pr-boot').waitFor({ state: 'detached', timeout: 15000 });
  assert.equal(await page.evaluate(() => window.gopayPhoneTest.power()), 'on');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// ---------- /ussd.html ----------
async function ussdPage(msisdn = H.A, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = H.watch(page);
  if (opts.clock) await page.clock.install();
  await page.goto(`${H.BASE}/ussd.html`);
  await page.locator('#sim option').first().waitFor({ state: 'attached' });
  await page.selectOption('#sim', msisdn);
  await page.waitForFunction(() => /Dial/.test(document.getElementById('text').innerText));
  return { ctx, page, errors };
}
const uText = page => page.locator('#text').innerText();
async function uWait(page, re, timeout = 20000) {
  await page.waitForFunction(r => new RegExp(r).test(document.getElementById('text').innerText), re.source, { timeout });
}
// Type with the laptop keyboard (the page supports it) and press Send.
async function uSend(page, s) { if (s) await page.keyboard.type(s); await page.keyboard.press('Enter'); }

test('USSD: the full menu: pay by reference with the PIN, check a bill, my last receipt, invalid choice and exit', async () => {
  const { ctx, page, errors } = await ussdPage();
  const bill = await H.issueBill(api, { amount: '6.25' });
  await uSend(page, '*227#');
  await uWait(page, /1\. Pay government/);
  await uSend(page, '9');
  await uWait(page, /Invalid choice/);
  // 2. Check a bill: unpaid.
  await uSend(page, '2'); await uWait(page, /Domestic fee/);
  await uSend(page, '1'); await uWait(page, /Enter payment reference/);
  await uSend(page, bill.reference);
  await uWait(page, /Status: UNPAID/);
  assert.match(await uText(page), /USD 6\.25/);
  // 1. Pay government.
  await uSend(page, '');   // first key after a finished session clears the screen
  await uSend(page, '*227#'); await uWait(page, /1\. Pay government/);
  await uSend(page, '1'); await uWait(page, /Domestic fee/);
  await uSend(page, '1'); await uWait(page, /Enter payment reference/);
  await uSend(page, bill.reference);
  await uWait(page, /1\. Confirm/);
  assert.match(await uText(page), /Browser Test[\s\S]*USD 6\.25/);
  await uSend(page, '1'); await uWait(page, /PIN/);
  await uSend(page, H.PIN);
  await uWait(page, /Paid\. Receipt RC-/);
  const st = await H.until(async () => { const x = await H.billState(bill.reference); return x.split ? x : null; }, 15000, 'split');
  assert.equal(st.status, 'PAID');
  // 2. Check a bill again: already paid.
  await uSend(page, '');
  await uSend(page, '*227#'); await uWait(page, /1\. Pay government/);
  await uSend(page, '2'); await uSend(page, '1'); await uWait(page, /Enter payment reference/);
  await uSend(page, bill.reference);
  await uWait(page, /Status: PAID/);
  // 3. My last receipt (PIN first).
  await uSend(page, '');
  await uSend(page, '*227#'); await uWait(page, /1\. Pay government/);
  await uSend(page, '3'); await uWait(page, /PIN/);
  await uSend(page, H.PIN);
  await uWait(page, /Last receipt/);
  assert.match(await uText(page), new RegExp(bill.reference));
  // 0. Exit.
  await uSend(page, '');
  await uSend(page, '*227#'); await uWait(page, /1\. Pay government/);
  await uSend(page, '0'); await uWait(page, /Thank you for using GoPay Liberia/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('USSD: direct dial with the pay code; a wrong pay code; an unknown USSD code', async () => {
  const { ctx, page, errors } = await ussdPage();
  await uSend(page, '*227*000000#');
  await uWait(page, /Unknown pay code/);
  await uSend(page, '');
  await uSend(page, '*999#');
  await uWait(page, /Unknown USSD code/);
  const bill = await H.issueBill(api, { amount: '1.50' });
  await uSend(page, '');
  await uSend(page, `*227*${await codeOf(bill.reference)}#`);
  await uWait(page, /1\. Confirm/);
  assert.match(await uText(page), /USD 1\.50/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('USSD: a wrong PIN three times ends the session and frees the bill; cancel pays nothing', async () => {
  const { ctx, page, errors } = await ussdPage();
  const bill = await H.issueBill(api, { amount: '2.75' });
  const code = await codeOf(bill.reference);
  await uSend(page, `*227*${code}#`); await uWait(page, /1\. Confirm/);
  await uSend(page, '1'); await uWait(page, /PIN/);
  await uSend(page, wrongPin()); await uWait(page, /Wrong PIN\. 2 tries left/);
  await uSend(page, '12'); await uWait(page, /Enter 4 digits/);
  await uSend(page, wrongPin()); await uWait(page, /Wrong PIN\. 1 tries left/);
  await uSend(page, wrongPin());
  await uWait(page, /Nothing was charged/);
  assert.equal((await H.billState(bill.reference)).status, 'UNPAID');
  // Cancel.
  await uSend(page, '');
  await uSend(page, `*227*${code}#`); await uWait(page, /1\. Confirm/);
  await uSend(page, '2'); await uWait(page, /Payment cancelled\. Nothing was charged/);
  assert.equal((await H.billState(bill.reference)).status, 'UNPAID');
  // End key during a session.
  await uSend(page, '');
  await uSend(page, '*227#'); await uWait(page, /1\. Pay government/);
  await page.locator('#end').click();
  await uWait(page, /Session ended\. Nothing was charged/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('USSD: an already paid bill is refused; an amount that does not match the bill is refused and nothing is charged', async () => {
  const { ctx, page, errors } = await ussdPage();
  const bill = await H.issueBill(api, { amount: '8.00' });
  const code = await codeOf(bill.reference);
  // Amount mismatch: a phone that changes the amount on the way to GoPay.
  await page.route('**/api/citizen/pay', async route => {
    const body = JSON.parse(route.request().postData());
    await route.continue({ postData: JSON.stringify({ ...body, amount: '7.00' }) });
  });
  await uSend(page, `*227*${code}#`); await uWait(page, /1\. Confirm/);
  await uSend(page, '1'); await uWait(page, /PIN/);
  await uSend(page, H.PIN);
  await uWait(page, /You have not been charged/);
  assert.match(await uText(page), /[Aa]mount/);
  assert.equal((await H.billState(bill.reference)).status, 'UNPAID');
  await page.unroute('**/api/citizen/pay');
  // Pay it properly, then try again: already paid.
  await uSend(page, '');
  await uSend(page, `*227*${code}#`); await uWait(page, /1\. Confirm/);
  await uSend(page, '1'); await uWait(page, /PIN/);
  await uSend(page, H.PIN); await uWait(page, /Paid\. Receipt RC-/);
  await uSend(page, '');
  await uSend(page, `*227*${code}#`);
  await uWait(page, /already been paid/i);
  assert.match(await uText(page), /Nothing was charged/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('USSD: the session times out after 180 seconds and frees the bill', async () => {
  const { ctx, page, errors } = await ussdPage(H.A, { clock: true });
  const bill = await H.issueBill(api, { amount: '5.00' });
  await uSend(page, `*227*${await codeOf(bill.reference)}#`);
  await uWait(page, /1\. Confirm/);
  await page.clock.fastForward('03:01');
  await uWait(page, /Session timed out\. Nothing was charged/);
  assert.equal((await H.billState(bill.reference)).status, 'UNPAID');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('USSD page: keypad buttons, multi-tap letters, the C key and the sound pill', async () => {
  const { ctx, page, errors } = await ussdPage();
  const k = s => page.locator('#pad .u-key', { has: page.locator(`b:text-is("${s}")`) }).click();
  // Sound waits for the first tap: the pill shows until then.
  assert.equal(await page.locator('.pr-pill').count(), 1);
  for (const x of '*227#') await k(x);
  assert.match(await page.locator('#line').innerText(), /^\*227#_$/);
  await page.locator('#clear').click();
  assert.match(await page.locator('#line').innerText(), /^\*227_$/);
  await k('#');
  await page.locator('#send').click();
  await uWait(page, /1\. Pay government/);
  await k('1'); await page.locator('#send').click(); await uWait(page, /Domestic fee/);
  await k('1'); await page.locator('#send').click(); await uWait(page, /Enter payment reference/);
  await k('5'); await k('5'); await k('5');
  await page.waitForTimeout(900);
  assert.match(await page.locator('#line').innerText(), /^L_$/);
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.pr-pill').count(), 0, 'the first tap turned sound on');
  assert.equal(await page.evaluate(() => window.PhoneRealism.play('click')), true);
  await page.locator('#end').click();
  assert.deepEqual(errors, []);
  await ctx.close();
});
