// Draws the install icons in public/pwa (PWA_ENABLED) from the SVG shapes below, with Playwright:
//   node scripts/make-pwa-icons.js
// Each app gets rounded icons from 48 to 512 px, full-bleed "maskable" icons (the shape stays inside the safe circle) at 192
// and 512, and a square 180 px icon for the iPhone home screen (iOS rounds the corners itself).
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const OUT = path.join(__dirname, '..', 'public', 'pwa');
const STROKE = 'fill="none" stroke="#fff" stroke-linecap="round" stroke-linejoin="round"';
const ICONS = {
  // Sapo Wallet: the wallet mark used by the page's own favicon.
  sapo: { bg: '#0F6B4F', glyph: `<g ${STROKE} stroke-width="2.6"><path d="M28 14V11a2 2 0 0 0-2-2H11a3 3 0 0 0 0 6h18a2 2 0 0 1 2 2v4h-5a3 3 0 0 0 0 6h5a2 2 0 0 0 2-2v-4"/><path d="M8 12v16a3 3 0 0 0 3 3h18a2 2 0 0 0 2-2v-3"/></g>` },
  // Citizen phone: a smartphone with a message.
  phone: { bg: '#0B3A2C', glyph: `<g ${STROKE} stroke-width="2.4"><rect x="12" y="6" width="16" height="28" rx="3"/><path d="M18 30h4"/></g><path d="M15.5 12.5h9a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5h-5l-3 2.5v-2.5h-1a1.5 1.5 0 0 1-1.5-1.5v-5a1.5 1.5 0 0 1 1.5-1.5z" fill="#2EA44F"/>` },
  // USSD phone: a keypad phone.
  ussd: { bg: '#1C1F23', glyph: `<g ${STROKE} stroke-width="2.2"><rect x="12" y="5" width="16" height="30" rx="4"/><rect x="15" y="8.5" width="10" height="8" rx="1" fill="#C5D3B4" stroke="none"/></g>`
    + [0, 1, 2, 3].flatMap(r => [0, 1, 2].map(c => `<circle cx="${16 + c * 4}" cy="${20.5 + r * 3.6}" r="1.15" fill="#fff"/>`)).join('') },
};

function svg({ bg, glyph }, size, maskable, apple) {
  const scale = maskable ? 0.62 : apple ? 0.72 : 0.8;   // maskable: the glyph stays inside the central safe circle
  const off = (40 - 40 * scale) / 2;
  const rx = maskable || apple ? 0 : 9;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="${size}" height="${size}">`
    + `<rect width="40" height="40" rx="${rx}" fill="${bg}"/><g transform="translate(${off} ${off}) scale(${scale})">${glyph}</g></svg>`;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const [name, icon] of Object.entries(ICONS)) {
    const files = [48, 72, 96, 128, 144, 152, 192, 256, 384, 512].map(n => [`${name}-${n}.png`, n, false, false])
      .concat([[`${name}-maskable-192.png`, 192, true, false], [`${name}-maskable-512.png`, 512, true, false], [`${name}-apple-180.png`, 180, false, true]]);
    for (const [file, size, maskable, apple] of files) {
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(`<html><body style="margin:0;background:transparent">${svg(icon, size, maskable, apple)}</body></html>`);
      await page.locator('svg').screenshot({ path: path.join(OUT, file), omitBackground: true });
      console.log('made', file);
    }
  }
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
