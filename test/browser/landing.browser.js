// Browser tests (Playwright): the landing page (LANDING_PAGE_ENABLED) at phone and desktop sizes. It loads with no errors
// and nothing wider than the screen, the menu links scroll to their sections, the phone menu opens and closes, the
// stats count up, the How it works tabs, the "Try it on your phone" window, old portal links ("/#/batches") open the
// portal, and with the setting off "/" is the portal as before.
// Run with: npm run test:browser
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, devices } = require('playwright');
const H = require('./harness');

if (!process.env.TEST_DATABASE_URL) { test('browser tests skipped: set TEST_DATABASE_URL', { skip: true }, () => {}); return; }

const ON = { LANDING_PAGE_ENABLED: 'true' };
const SIZES = [['phone 360', { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true }],
  ['iPhone 14', (({ defaultBrowserType, ...p }) => p)(devices['iPhone 14'])],
  ['tablet 768', { viewport: { width: 768, height: 1024 } }],
  ['desktop 1440', { viewport: { width: 1440, height: 900 } }]];
let app, browser;
before(async () => {
  await H.resetDb(ON);
  app = await H.startApp(ON);
  browser = await chromium.launch();
});
after(async () => { if (browser) await browser.close(); await H.stopApp(app); });

async function open(options, url = '/') {
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  const errors = H.watch(page);
  await page.goto(`${H.BASE}${url}`);
  return { ctx, page, errors };
}
// How far a section's top is from the top of the screen.
const topOf = (page, id) => page.evaluate(i => Math.round(document.getElementById(i).getBoundingClientRect().top), id);

test('loads at phone, tablet and desktop sizes: headline, real screenshot, no errors, nothing wider than the screen', async () => {
  for (const [name, options] of SIZES) {
    const { ctx, page, errors } = await open(options);
    await page.waitForLoadState('networkidle');
    assert.equal((await page.locator('h1').innerText()).replace(/\s+/g, ' '), 'Pay Every Citizen. Collect Every Fee.', name);
    assert.ok(await page.locator('.hero-art img').evaluate(i => i.complete && i.naturalWidth > 0), `${name}: hero screenshot loaded`);
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth - innerWidth), 0, `${name}: sideways overflow`);
    for (const id of ['about', 'features', 'how', 'security', 'faq']) assert.equal(await page.locator(`#${id}`).count(), 1);
    // Every picture has a text for screen readers.
    assert.equal(await page.locator('img:not([alt])').count(), 0, `${name}: images without alt`);
    assert.deepEqual(errors, [], name);
    await ctx.close();
  }
});

test('desktop: the menu links scroll to their sections, and the stats count up to their numbers', async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } });
  assert.equal(await page.locator('.nav-toggle').isVisible(), false);
  for (const [label, id] of [['About', 'about'], ['Features', 'features'], ['How it works', 'how'], ['Security', 'security'], ['FAQ', 'faq']]) {
    await page.locator('#nav-links').getByRole('link', { name: label, exact: true }).click();
    await page.waitForFunction(i => location.hash === `#${i}`, id);
    await H.until(async () => Math.abs(await topOf(page, id)) <= 40, 15000, `${label} scrolled to`);
  }
  await page.locator('.stats').scrollIntoViewIfNeeded();
  await H.until(async () => (await page.locator('.stats [data-count]').allInnerTexts()).join(',') === '26,17,03,' + await page.locator('#tests-count').getAttribute('data-count'), 15000, 'stats counted up');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: the menu button opens the panel, a link closes it and scrolls; Escape closes it too', async () => {
  const { ctx, page, errors } = await open(SIZES[0][1]);
  const toggle = page.locator('.nav-toggle');
  assert.equal(await toggle.isVisible(), true);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await page.locator('#nav-links').getByRole('link', { name: 'Security', exact: true }).click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await H.until(async () => Math.abs(await topOf(page, 'security')) <= 40, 15000, 'Security scrolled to');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('Escape');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  // The portal button inside the panel goes to the portal.
  await toggle.click();
  assert.equal(await page.locator('.nav-portal-m a').getAttribute('href'), '/portal');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('How it works: the citizen tab shows its steps, a step changes the screenshot; arrow keys move between tabs', async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1024, height: 800 } });
  await page.locator('#how').scrollIntoViewIfNeeded();
  assert.equal(await page.locator('#panel-cit').isVisible(), false);
  await page.locator('#tab-cit').click();
  assert.equal(await page.locator('#tab-cit').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#panel-cit').isVisible(), true);
  assert.equal(await page.locator('#panel-gov').isVisible(), false);
  const shot = page.locator('#panel-cit .shot img');
  await page.locator('#panel-cit .step').nth(2).click();
  await H.until(async () => /cit-3-ussd/.test(await shot.getAttribute('src')), 15000, 'USSD screenshot shown');
  assert.equal(await page.locator('#panel-cit .step').nth(2).getAttribute('aria-pressed'), 'true');
  await page.locator('#tab-cit').focus();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator('#tab-gov').getAttribute('aria-selected'), 'true');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('"Try it on your phone" opens a window with a QR code to the phone simulator', async () => {
  const { ctx, page, errors } = await open(SIZES[1][1]);
  await page.locator('[data-open="try"]').first().click();
  const dialog = page.locator('#try');
  await H.until(() => dialog.isVisible(), 15000, 'window open');
  const qr = dialog.locator('img').first();
  await H.until(() => qr.evaluate(i => i.complete && i.naturalWidth > 0), 15000, 'QR loaded');
  const r = await ctx.request.get(`${H.BASE}${await qr.getAttribute('src')}`);
  assert.equal(r.status(), 200);
  assert.equal(r.headers()['x-qr-target'], `${H.BASE}/phone.html`);
  await page.keyboard.press('Escape');
  await H.until(async () => !(await dialog.isVisible()), 15000, 'window closed');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('old portal links still work: "/#/batches" opens the portal at Batches, "/portal" is the sign-in', async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } }, '/#/batches');
  await page.waitForURL(/\/portal#\/batches$/);
  assert.equal(await page.locator('.hero-grid').count(), 0, 'not the landing page');
  // The sign-in, then Batches.
  await page.locator('input[autocomplete="username"], input[name="username"], #username').first().fill('admin');
  await page.locator('input[type="password"]').first().fill(H.PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/portal#\/batches/);
  await H.until(async () => /batch/i.test(await page.locator('main').innerText()), 15000, 'Batches shown');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('LANDING_PAGE_ENABLED=false: "/" is the portal as before and "/landing.html" is not there', async () => {
  await H.stopApp(app);
  app = await H.startApp({ LANDING_PAGE_ENABLED: 'false' });
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } }, '/#/batches');
  await page.waitForTimeout(500);
  assert.equal(new URL(page.url()).pathname, '/');
  assert.equal(await page.locator('.hero-grid').count(), 0, 'not the landing page');
  assert.ok(await page.locator('input[type=password]').first().isVisible());
  assert.equal((await ctx.request.get(`${H.BASE}/landing.html`)).status(), 404);
  assert.deepEqual(errors, []);
  await ctx.close();
});
