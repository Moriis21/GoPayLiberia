// Makes the landing page images in public/landing (small WebP files, quick on 3G) from real screens of the app, with
// Playwright's Chromium: node scripts/make-landing-images.js <folder with the raw PNG captures>
// The raw captures come from the practice app with demo data only (no real names, numbers or emails).
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const RAW = process.argv[2];
const EVIDENCE = path.join(ROOT, 'docs', 'evidence');
const OUT = path.join(ROOT, 'public', 'landing');
if (!RAW) { console.error('Give the folder with the raw captures.'); process.exit(1); }

// [source, output name, width in px]
const ONLY = process.argv[3] ? process.argv[3].split(',') : null;
const JOBS = [
  [path.join(RAW, 'wallet-confirm.png'), 'hero-wallet', 560],
  [path.join(RAW, 'about-dashboard.png'), 'about-dashboard', 560],
  [path.join(RAW, 'gov-upload.png'), 'gov-1-upload', 960],
  [path.join(RAW, 'gov-approve.png'), 'gov-2-approve', 960],
  [path.join(RAW, 'gov-check.png'), 'gov-3-check', 960],
  [path.join(RAW, 'gov-pay.png'), 'gov-4-pay', 960],
  [path.join(RAW, 'gov-reconcile.png'), 'gov-5-reconcile', 960],
  [path.join(EVIDENCE, 'Mobile Smartphone Home.png'), 'cit-1-sms', 440],
  [path.join(RAW, 'wallet-pay.png'), 'cit-2-pay', 440],
  [path.join(EVIDENCE, 'Mobile Basic Phone.png'), 'cit-3-ussd', 440],
  [path.join(EVIDENCE, 'Mobile Receipt.png'), 'cit-4-receipt', 440],
  [path.join(ROOT, 'public', 'logo.png'), 'logo', 320],
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const [src, name, width] of JOBS.filter(j => !ONLY || ONLY.includes(j[1]))) {
    const data = `data:image/png;base64,${fs.readFileSync(src).toString('base64')}`;
    const out = await page.evaluate(async ({ data, width }) => {
      const img = new Image();
      img.src = data;
      await img.decode();
      const h = Math.round(img.naturalHeight * width / img.naturalWidth);
      const c = document.createElement('canvas');
      c.width = width; c.height = h;
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, width, h);
      return { url: c.toDataURL('image/webp', 0.8), h };
    }, { data, width });
    const buf = Buffer.from(out.url.split(',')[1], 'base64');
    fs.writeFileSync(path.join(OUT, `${name}.webp`), buf);
    console.log(`${name}.webp ${width}x${out.h} ${Math.round(buf.length / 1024)} KB`);
  }
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
