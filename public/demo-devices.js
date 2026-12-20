/* global h, put, api, msg, toast, lucide, set, pageHead */
// "Demo devices" (DEMO_DEVICES_ENABLED, administrators): a QR code for each phone page, with the demo number filled in, so a
// judge can scan it and get the phone on their own device. The links use the public address (PUBLIC_BASE_URL, for example
// the ngrok https address); a phone cannot open localhost.
(function () {
  const X = window.PortalExtras;
  if (!X) return;
  const f = { msisdn: '', email: '' };

  async function view() {
    const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    const d = await api('GET', `/api/device/demo-links?${q}`);
    f.msisdn = d.msisdn; f.email = d.email;
    const sim = h('select', { 'aria-label': 'Demo number' }, d.sims.map(s => h('option', { value: s.msisdn, selected: s.msisdn === d.msisdn ? true : null },
      s.realPhone ? `${s.msisdn} (real phone mapped)` : s.msisdn)));
    const email = h('input', { type: 'email', value: d.email, 'aria-label': 'Demo email' });
    const reload = () => { f.msisdn = sim.value; f.email = email.value.trim(); view(); };
    sim.addEventListener('change', reload);
    email.addEventListener('change', reload);
    const copy = async url => {
      try { await navigator.clipboard.writeText(url); toast('ok', 'Link copied'); } catch { toast('warn', 'Copy is not allowed here. Select the link and copy it.'); }
    };
    set(pageHead('smartphone', 'Demo devices', 'Scan a code with any phone to open that phone page on it, with the demo number already chosen.'),
      d.local ? msg('warn', `These links use ${d.base}. A phone cannot open that address. Start ngrok, set PUBLIC_BASE_URL to its https address and restart GoPay.`)
        : !d.https ? msg('warn', 'This address is not https. The pages open, but installing the app and the live camera for QR scanning need https.') : null,
      h('section', { class: 'panel dd-form' },
        h('label', {}, 'Demo number', sim), h('label', {}, 'Email shown on the smartphone', email),
        h('p', { class: 'small muted' }, `Device mode is ${d.deviceMode ? 'on' : 'off'} (DEVICE_MODE_ENABLED). Install is ${d.pwa ? 'on' : 'off'} (PWA_ENABLED).`)),
      h('div', { class: 'dd-grid' }, d.links.map(l => h('section', { class: 'panel dd-card', 'data-kind': l.kind },
        h('h2', {}, l.title), h('p', { class: 'small muted' }, l.note),
        h('img', { src: l.qr, alt: `QR code for the ${l.title} page`, width: 220, height: 220 }),
        h('p', { class: 'dd-url' }, l.url),
        h('div', { class: 'dd-btns' },
          h('button', { type: 'button', class: 'btn', onclick: () => copy(l.url) }, lucide('copy'), 'Copy link'),
          h('a', { class: 'btn', href: l.url, target: '_blank', rel: 'noopener' }, 'Open'))))),
      h('section', { class: 'panel dd-help' }, h('h2', {}, 'For the judges'),
        h('ol', {},
          h('li', {}, 'Open the camera on your phone and point it at a code.'),
          h('li', {}, 'Tap the link that appears. The phone page fills your screen.'),
          h('li', {}, 'Tap once anywhere to turn on sound. Bills and receipts arrive as SMS and email inside the page.'),
          d.pwa ? h('li', {}, 'To keep it, choose Install (Android) or Share, then Add to Home Screen (iPhone).') : null)));
  }

  X.view(/^\/demo-devices$/, view, 'demoDevices');
  X.navItem({ roles: ['ADMIN'], feature: 'demoDevices', link: ['#/demo-devices', 'Demo devices', 'smartphone'], after: '#/trace' });
})();
