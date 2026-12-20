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
    if (d.phones) return mobileView(d, email, copy);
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

  // MOBILE_DEVICE_MODE: a large code for each demo phone, a green dot for each phone connected now, and a test message.
  let watch = null;
  function mobileView(d, email, copy) {
    const dots = new Map();
    const dot = (msisdn, kind) => {
      const el = h('span', { class: 'dd-dot', 'data-on': 'false' }, h('i', { 'aria-hidden': 'true' }), h('span', {}, 'Not connected'));
      dots.set(`${msisdn}:${kind}`, el);
      return el;
    };
    const test = async (msisdn, btn) => {
      btn.disabled = true;
      try {
        const r = await api('POST', '/api/live/test-message', { msisdn });
        toast(r.connected ? 'ok' : 'warn', r.connected ? `Test message sent to ${msisdn}` : `Test message sent to ${msisdn}. No phone is connected with that number yet.`);
      } catch (e) { toast('err', e.message); }
      btn.disabled = false;
    };
    const card = (title, sub, link, msisdn, kind) => h('section', { class: 'panel dd-card dd-big', 'data-kind': kind, 'data-msisdn': msisdn || '' },
      h('h3', {}, title), h('p', { class: 'small muted' }, sub),
      h('img', { src: link.qr, alt: `QR code: ${title}${msisdn ? ` ${msisdn}` : ''}`, width: 260, height: 260 }),
      dot(msisdn || 'any', kind),
      h('p', { class: 'dd-url' }, link.url),
      h('div', { class: 'dd-btns' },
        msisdn ? h('button', { type: 'button', class: 'btn primary', onclick: e => test(msisdn, e.currentTarget) }, lucide('send'), 'Send test message') : null,
        h('button', { type: 'button', class: 'btn', onclick: () => copy(link.url) }, lucide('copy'), 'Copy link'),
        h('a', { class: 'btn', href: link.url, target: '_blank', rel: 'noopener' }, 'Open')));
    const n = d.phones.numbers;
    set(pageHead('smartphone', 'Demo devices', 'Each judge scans one code with their phone camera. The phone opens straight into that phone, with its number chosen.'),
      d.local ? msg('warn', `These links use ${d.base}. A phone cannot open that address. Use the laptop's Wi-Fi address or an https tunnel and set PUBLIC_BASE_URL (see "Use it on a real phone" in the README).`)
        : !d.https ? msg('warn', 'This address is not https. The pages open, but installing the app, the camera and vibration need https.') : null,
      h('section', { class: 'panel dd-form' }, h('label', {}, 'Email shown on the smartphones', email),
        h('p', { class: 'small muted' }, 'Simulated transactions only: the practice wallets pay on the simulated switch. A green dot means that phone is open right now.')),
      h('h2', { class: 'dd-h' }, 'Smartphone'),
      h('div', { class: 'dd-grid dd-3' }, n.map(p => card(p.msisdn, `${p.name} · Messages, Email, Sapo Wallet, Phone`, p.smart, p.msisdn, 'smart'))),
      h('h2', { class: 'dd-h' }, 'Basic phone'),
      h('div', { class: 'dd-grid dd-3' }, n.map(p => card(p.msisdn, `${p.name} · SMS inbox and USSD on a keypad`, p.basic, p.msisdn, 'basic'))),
      h('h2', { class: 'dd-h' }, 'USSD phone'),
      h('div', { class: 'dd-grid dd-3' }, card('USSD', 'Choose the number once on the phone; it is remembered', d.phones.ussd, null, 'ussd'),
        h('section', { class: 'panel dd-help' }, h('h3', {}, 'For the judges'),
          h('ol', {},
            h('li', {}, 'Open the camera and point it at a code. Tap the link that appears.'),
            h('li', {}, 'Tap once anywhere to turn on sound and vibration.'),
            d.pwa ? h('li', {}, 'To keep it: Install (Android), or Share, then Add to Home Screen (iPhone).') : null,
            h('li', {}, 'Bills, SMS and emails arrive within seconds. Pay with Sapo Wallet, the QR code or USSD.')))));
    // Connected phones, every 3 seconds while this page is open.
    clearInterval(watch);
    const refresh = async () => {
      if (!document.querySelector('.dd-big')) { clearInterval(watch); return; }
      let r; try { r = await api('GET', '/api/live/devices'); } catch { return; }
      const live = new Map(r.phones.map(p => [`${p.kind === 'ussd' ? 'any' : p.msisdn}:${p.kind}`, p]));
      for (const [k, el] of dots) {
        const p = live.get(k);
        el.dataset.on = String(!!p);
        el.lastChild.textContent = p ? (k.startsWith('any:') ? `Connected: ${r.phones.filter(x => x.kind === 'ussd').map(x => x.msisdn).join(', ')}` : `Connected${p.count > 1 ? ` (${p.count} screens)` : ''}`) : 'Not connected';
      }
    };
    refresh();
    watch = setInterval(refresh, 3000);
  }

  X.view(/^\/demo-devices$/, view, 'demoDevices');
  X.navItem({ roles: ['ADMIN'], feature: 'demoDevices', link: ['#/demo-devices', 'Demo devices', 'smartphone'], after: '#/trace' });
})();
