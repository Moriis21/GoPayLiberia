// Real phones (added to /phone.html, /ussd.html and Sapo Wallet only when DEVICE_MODE_ENABLED or PWA_ENABLED is on).
// Device mode: on a real phone (touch screen, small screen, or installed) the drawn frame goes and the phone uses the whole
// screen; new messages vibrate the phone, keys give a short buzz, and the phone's own keyboard can type a reference.
// ?device=1 or ?device=0 in the address forces device mode on or off (kept for this tab). Install: "Add to Home screen".
// Look and feel only: no key's action, USSD step or payment changes here.
(function () {
  const me = document.currentScript || document.querySelector('script[src="/device.js"]');
  const app = me ? me.dataset.app : '';
  const deviceOn = !!me && me.dataset.device === '1';
  const pwaOn = !!me && me.dataset.pwa === '1';
  const top = window.top === window;
  const KEY = 'gopay.device';
  const root = document.documentElement;
  const NS = 'http://www.w3.org/2000/svg';
  function svg(paths) {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    for (const d of paths) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.appendChild(p); }
    return s;
  }
  const el = (tag, attrs, ...kids) => { const x = document.createElement(tag); Object.entries(attrs || {}).forEach(([k, v]) => x.setAttribute(k, v)); kids.forEach(k => x.append(k)); return x; };

  // ---------- Is this a real phone? ----------
  const standalone = () => matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true;
  function forced() {
    const q = new URLSearchParams(location.search).get('device');
    try {
      if (q === '1' || q === '0') sessionStorage.setItem(KEY, q);
      return sessionStorage.getItem(KEY);
    } catch { return q; }
  }
  function realPhone() {
    const f = forced();
    if (f === '1') return true;
    if (f === '0') return false;
    if (standalone()) return true;
    const small = Math.min(screen.width, screen.height) <= 820 && Math.min(innerWidth, innerHeight) <= 820;
    return small && (matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0);
  }
  const device = deviceOn && top && realPhone();
  window.GoPayDevice = { device, app, pwa: pwaOn, standalone: standalone() };
  if (device) root.classList.add('gp-device', `gp-${app}`);

  // ---------- Real vibration (DEVICE_MODE_ENABLED) ----------
  const canBuzz = deviceOn && top && typeof navigator.vibrate === 'function';
  const buzz = pattern => { if (canBuzz) { try { navigator.vibrate(pattern); } catch { /* not allowed yet */ } } };
  if (canBuzz && window.PhoneRealism) {
    const R = window.PhoneRealism;
    const shake = R.vibrate;
    R.vibrate = target => { shake(target); if (R.power() !== 'off') buzz([180, 90, 180]); };
    document.addEventListener('pointerdown', e => {
      const b = e.target.closest && e.target.closest('.pz-key, .pz-ussd-keys button, .pb-k, .u-key, .pz-call, .pz-del');
      if (b && R.power() !== 'off') buzz(12);
    }, true);
  }

  // ---------- Device mode: settings sheet and the phone's own keyboard ----------
  if (device && app === 'phone') {
    // The top bar (SIM, email, phone type) becomes a sheet behind a small button.
    const gear = el('button', { type: 'button', class: 'gp-gear', 'aria-label': 'Phone settings', 'aria-expanded': 'false' },
      svg(['M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z']));
    const close = el('button', { type: 'button', class: 'gp-close' }, 'Done');
    const toggle = open => { root.classList.toggle('gp-show-top', open); gear.setAttribute('aria-expanded', String(open)); };
    gear.addEventListener('click', e => { e.stopPropagation(); toggle(!root.classList.contains('gp-show-top')); });
    close.addEventListener('click', () => toggle(false));
    document.body.appendChild(gear);
    const topBar = document.querySelector('.pz-top');
    if (topBar) topBar.appendChild(close);
    // Changing the SIM, email or phone type closes the sheet.
    document.addEventListener('change', e => { if (e.target.closest && e.target.closest('.pz-top')) toggle(false); });
    document.addEventListener('click', e => { if (e.target.closest && e.target.closest('.pz-mode button')) setTimeout(() => toggle(false), 50); });
  }
  if (device && (app === 'ussd' || app === 'phone')) { keyboardHelper(); touchKeys(); }

  // The keypad's text mode is on when its ABC or 123 sign shows on the screen.
  const textMode = () => { const m = document.querySelector('#mode, .pb-mode'); return !!m && !m.hidden && m.offsetParent !== null; };
  const sendKey = key => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

  // Number keys act the moment the finger touches them, as on a real keypad (the click that follows is not counted again).
  // Hold 0 in a text mode for +. C (hold: delete all) and the red key (hold: power) keep their own hold.
  function touchKeys() {
    const KEYS = '.pb-keys .pb-k, #pad .u-key';
    let fired = null, holdT = null;
    document.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' || !e.isPrimary) return;
      const b = e.target.closest && e.target.closest(KEYS);
      fired = null;
      if (!b || b.disabled) return;
      fired = b;
      b.classList.add('gp-down');
      b.click();
      const k = (b.querySelector('b') || b).textContent.trim();
      clearTimeout(holdT);
      if (k === '0') holdT = setTimeout(() => { if (textMode()) { sendKey('Backspace'); sendKey('+'); buzz(20); } }, 650);
    }, true);
    const up = () => { clearTimeout(holdT); document.querySelectorAll('.gp-down').forEach(x => x.classList.remove('gp-down')); };
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => document.addEventListener(ev, up, true));
    document.addEventListener('click', e => {
      if (!fired || !e.isTrusted || !(e.target === fired || fired.contains(e.target))) return;
      e.stopImmediatePropagation(); e.preventDefault(); fired = null;
    }, true);
  }

  // The keypad's text mode (a reference with letters) shows a "Keyboard" button: the phone's own keyboard then types into
  // the same field, through the page's own key handling (as a laptop keyboard does).
  function keyboardHelper() {
    const input = el('input', { type: 'text', class: 'gp-kbd-in', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Type with the phone keyboard' });
    const chip = el('button', { type: 'button', class: 'gp-kbd', hidden: '' }, svg(['M2 6h20v12H2z', 'M6 10h.01', 'M10 10h.01', 'M14 10h.01', 'M18 10h.01', 'M7 14h10']), 'Keyboard');
    document.body.append(input, chip);
    const KEEP = ' ';
    const reset = () => { input.value = KEEP; try { input.setSelectionRange(1, 1); } catch { /* not focused */ } };
    const send = key => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    chip.addEventListener('pointerdown', e => e.preventDefault());
    chip.addEventListener('click', () => { reset(); input.focus(); });
    input.addEventListener('keydown', e => {
      e.stopPropagation();   // the page sees each key once, from the input event below
      if (e.key === 'Enter') { e.preventDefault(); send('Enter'); input.blur(); }
    });
    input.addEventListener('input', () => {
      const v = input.value;
      if (!v.startsWith(KEEP)) send('Backspace');
      for (const ch of v.replace(/^ /, '')) if (/^[A-Za-z0-9\-/.@_+,:?]$/.test(ch)) send(/[a-z]/.test(ch) ? ch.toUpperCase() : ch);
      reset();
    });
    // Shown only while the keypad is in a text mode (the ABC or 123 sign on the screen is visible).
    const watch = () => {
      const mode = document.querySelector('#mode, .pb-mode');
      const on = !!mode && !mode.hidden && mode.offsetParent !== null;
      if (chip.hidden === on) chip.hidden = !on;   // only a real change: the watcher must not wake itself up
      if (!on && document.activeElement === input) input.blur();
    };
    new MutationObserver(watch).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['hidden'], childList: true });
    watch();
  }

  // ---------- Install (PWA_ENABLED) ----------
  if (!top || !('serviceWorker' in navigator)) return;
  if (!pwaOn) {
    // Switched off: remove an earlier GoPay worker, so nothing is kept on the phone.
    navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => { const w = r.active || r.waiting || r.installing; if (w && /\/sw\.js$/.test(w.scriptURL)) r.unregister(); })).catch(() => {});
    return;
  }
  if (!window.isSecureContext) return;   // browsers only install over https (for example the ngrok address)
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  if (standalone()) return;
  const chip = el('div', { class: 'gp-install', role: 'region', 'aria-label': 'Install this app', hidden: '' });
  const text = el('span');
  const yes = el('button', { type: 'button', class: 'gp-install-go' }, 'Install');
  const no = el('button', { type: 'button', class: 'gp-install-x', 'aria-label': 'Not now' }, svg(['M18 6 6 18', 'm6 6 12 12']));
  chip.append(text, yes, no);
  document.body.appendChild(chip);
  const NOT_NOW = `gopay.install.${app}`;
  // Shown on the first visit; once closed it stays closed on this phone.
  const dismissed = () => { try { return localStorage.getItem(NOT_NOW) === '1'; } catch { return false; } };
  no.addEventListener('click', () => { chip.hidden = true; try { localStorage.setItem(NOT_NOW, '1'); } catch { /* blocked */ } });
  let prompt = null;
  addEventListener('beforeinstallprompt', e => {
    e.preventDefault(); prompt = e;
    if (dismissed()) return;
    text.textContent = 'Add this app to your home screen';
    yes.hidden = false; chip.hidden = false;
  });
  yes.addEventListener('click', async () => {
    if (!prompt) return;
    chip.hidden = true;
    prompt.prompt();
    try { await prompt.userChoice; } catch { /* closed */ }
    prompt = null;
  });
  addEventListener('appinstalled', () => { chip.hidden = true; });
  // A hint, not a wall: it sits at the top (the tabs and keypad are at the bottom), goes after 12 seconds, and steps aside
  // at the first tap anywhere else. Closing it with X keeps it closed on this phone.
  let auto = null;
  const show = () => { clearTimeout(auto); auto = setTimeout(() => { chip.hidden = true; }, 12000); };
  new MutationObserver(() => { if (!chip.hidden) show(); }).observe(chip, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('pointerdown', e => { if (!chip.hidden && !chip.contains(e.target)) chip.hidden = true; }, true);
  // iPhone and iPad: Safari has no install prompt; the Share menu does it.
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios && !dismissed()) {
    text.textContent = 'To install: tap Share, then Add to Home Screen';
    yes.hidden = true; chip.hidden = false;
  }
})();
