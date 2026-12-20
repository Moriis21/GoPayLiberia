// Citizen phone simulator (PHONE_SIMULATOR_ENABLED). Shows the SMS and emails GoPay sent to a demo SIM, and pays from the
// phone through the existing pages: Sapo Wallet (in a frame) and the USSD session of ussd-core.js. No payment code here.
(function () {
  const P = window.PhoneCore;
  const $ = id => document.getElementById(id);
  const KEY = 'gopay.phone';
  const RECEIPTS = 'gopay.ussd.last';   // the same "last receipt" store as ussd.html
  const SESSION_SECONDS = 180;
  const POLL_MS = 5000;

  const api = async (method, url, body) => {
    try {
      const r = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
      let b = null; try { b = await r.json(); } catch { /* empty */ }
      return { status: r.status, body: b };
    } catch { return { status: 0, body: { message: 'No network. Try again.' } }; }
  };
  const store = {
    get: m => { try { return JSON.parse(localStorage.getItem(RECEIPTS) || '{}')[m] || null; } catch { return null; } },
    set: (m, tid) => { try { const all = JSON.parse(localStorage.getItem(RECEIPTS) || '{}'); all[m] = tid; localStorage.setItem(RECEIPTS, JSON.stringify(all)); } catch { /* blocked */ } },
  };
  const saved = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
  const save = x => { try { localStorage.setItem(KEY, JSON.stringify({ ...saved(), ...x })); } catch { /* blocked */ } };
  const readKey = () => `${KEY}.read.${S.msisdn}.${S.email || ''}`;
  const readSet = () => { try { return new Set(JSON.parse(localStorage.getItem(readKey()) || '[]')); } catch { return new Set(); } };
  function markRead(ids) {
    const s = readSet(); ids.forEach(i => s.add(i));
    try { localStorage.setItem(readKey(), JSON.stringify([...s].slice(-500))); } catch { /* blocked */ }
    badges();
  }

  const S = { sims: [], msisdn: null, email: '', mode: 'smart', ussd: null, messages: [], notifiedUpTo: null, app: 'home', session: null, timer: null, show: null };
  // Phone realism (PHONE_SOUNDS_ENABLED): sounds, power button, Home and Back. S.realism stays false when the setting is off.
  const PR = window.PhoneRealism, RC = window.PhoneRealismCore;
  const power = RC ? RC.Power() : null;
  if (PR) PR.power = () => (S.realism ? power.state : 'on');
  const tz = window.APP_TZ || 'Africa/Monrovia';
  const clock = v => P.clock(v || Date.now(), tz);
  const unreadOf = ch => { const r = readSet(); return S.messages.filter(m => m.channel === ch && !r.has(m.id)); };

  // Smartphone status bar (BASIC_PHONE_REALISM_ENABLED): the SIM's operator, signal (3 or 4 bars), 4G and battery.
  function smartStatus() {
    const el = document.querySelector('.pz-net');
    if (!el || !S.net) return;
    el.textContent = '';
    el.appendChild(Keypad.netBar(document, { operator: Keypad.operatorFor(S.net, S.msisdn), type: S.net.smart, level: Keypad.bars() }));
    const op = document.querySelector('.pz-op'); if (op) op.textContent = Keypad.operatorFor(S.net, S.msisdn);   // under the time, clear of the notch
    const bar = el.closest('.pz-status');
    if (bar && screenEl) screenEl.style.setProperty('--pz-status-h', `${Math.ceil(bar.getBoundingClientRect().bottom - screenEl.getBoundingClientRect().top)}px`);
  }

  // ---------- Frame ----------
  let screenEl, appEl, bannerEl, timeEl;
  function frame() {
    const dev = $('device');
    dev.className = `pz-device ${S.mode}${S.net ? ' real' : ''}`;
    if (S.mode === 'basic') return basic.build(dev);
    timeEl = h('span', { class: 'pz-time' }, clock());
    bannerEl = h('button', { class: 'pz-banner', type: 'button', hidden: true });
    appEl = h('div', { class: 'pz-app' });
    screenEl = h('div', { class: 'pz-screen' },
      h('div', { class: 'pz-status' }, S.net ? h('span', { class: 'pz-left' }, timeEl, h('small', { class: 'pz-op' })) : timeEl,
        S.realism ? h('span', { class: 'pr-right' }, PR.toggleButton(), S.net ? h('span', { class: 'pz-icons pz-net' }) : h('span', { class: 'pz-icons' }, h('small', {}, 'Network'), lucide('signal'), lucide('batteryFull')))
          : S.net ? h('span', { class: 'pz-icons pz-net' }) : h('span', { class: 'pz-icons' }, h('small', {}, 'Network'), lucide('signal'), lucide('batteryFull'))),
      bannerEl, appEl,
      h('button', { class: 'pz-homebar', type: 'button', 'aria-label': 'Home', onclick: home }));
    put(dev, h('div', { class: 'pz-phone' }, h('div', { class: 'pz-notch' }), screenEl, S.realism ? powerButton() : null));
    smartStatus();
    home();
    if (S.realism) { screenEl.classList.add('pr-on'); realismFrame(); }
  }
  function open(app, ...content) {
    S.app = app;
    screenEl.dataset.app = app;
    screenEl.querySelectorAll('.pz-ussd-wrap, .pz-full').forEach(x => x.remove());   // overlays belong to the screen they were opened on
    screenEl.querySelectorAll('.pr-tabs').forEach(x => x.remove());
    put(appEl, ...content);
    appEl.scrollTop = 0;
  }
  const bar = (title, back) => h('div', { class: 'pz-bar' },
    back ? h('button', { class: 'pz-back', type: 'button', 'aria-label': 'Back', onclick: back }, lucide('arrowLeft')) : null, h('b', {}, title));

  // ---------- Home ----------
  function appIcon(name, icon, cls, onclick, count) {
    return h('button', { class: 'pz-icon', type: 'button', onclick, 'aria-label': count ? `${name}, ${count} unread` : name },
      h('span', { class: `pz-ic ${cls}` }, lucide(icon), count ? h('i', { class: 'pz-badge' }, String(count)) : null), h('span', {}, name));
  }
  function home() {
    if (S.mode !== 'smart') return;
    hangupIfOpen();
    open('home', h('div', { class: 'pz-home' },
      h('div', { class: 'pz-bigclock' }, clock()),
      h('div', { class: 'pz-date' }, new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date())),
      h('div', { class: 'pz-grid' },
        appIcon('Messages', 'messageSquare', 'sms', messages, unreadOf('SMS').length),
        appIcon('Email', 'mail', 'mail', inbox, unreadOf('EMAIL').length),
        appIcon('Sapo Wallet', 'wallet', 'wallet', () => wallet(null)),
        appIcon('Phone', 'phone', 'dial', () => dialler('')))));
  }
  function badges() { if (S.mode === 'smart' && S.app === 'home') home(); }

  // ---------- Text with tappable Pay now links and USSD codes ----------
  function rich(text) {
    return P.segments(text).map(x => {
      if (x.kind === 'pay') return h('a', { href: '#', class: 'pz-link', onclick: e => { e.preventDefault(); wallet(x.code); } }, x.text);
      if (x.kind === 'ussd') return h('a', { href: '#', class: 'pz-link', onclick: e => { e.preventDefault(); dialler(x.text); } }, x.text);
      if (x.kind === 'receipt') return h('a', { href: '#', class: 'pz-link', onclick: e => { e.preventDefault(); doc(x.path, 'Official receipt'); } }, x.text);
      return x.text;
    });
  }

  // ---------- Messages ----------
  // Opening a message app puts the new-message banner away, so it never covers the app's Back arrow and title.
  const dismissBanner = () => { if (bannerEl) bannerEl.hidden = true; };
  function messages() {
    dismissBanner();
    const sms = S.messages.filter(m => m.channel === 'SMS');
    const bySender = new Map();
    for (const m of sms) { if (!bySender.has(m.sender)) bySender.set(m.sender, []); bySender.get(m.sender).push(m); }
    const r = readSet();
    open('messages', bar('Messages', home), sms.length ? h('div', { class: 'pz-list' }, [...bySender.entries()].map(([who, list]) => {
      const last = list[0];
      const n = list.filter(m => !r.has(m.id)).length;
      return h('button', { class: 'pz-row', type: 'button', onclick: () => thread(who) },
        h('span', { class: 'pz-avatar' }, who.slice(0, 3)),
        h('span', { class: 'pz-tx' }, h('b', {}, who), h('small', {}, last.body)),
        h('span', { class: 'pz-meta' }, h('small', {}, clock(last.createdAt)), n ? h('i', { class: 'pz-badge in' }, String(n)) : null));
    })) : h('p', { class: 'pz-empty' }, 'No messages yet.'));
  }
  function thread(who) {
    dismissBanner();
    S.thread = who;
    const list = S.messages.filter(m => m.channel === 'SMS' && m.sender === who).slice().reverse();
    markRead(list.map(m => m.id));
    open('thread', bar(who, messages), h('div', { class: 'pz-thread' }, list.map(m =>
      h('div', { class: 'pz-bubble' }, h('p', {}, rich(m.body)), h('small', {}, clock(m.createdAt))))));
    const t = appEl.querySelector('.pz-thread'); if (t) appEl.scrollTop = appEl.scrollHeight;
  }

  // ---------- Email ----------
  function inbox() {
    dismissBanner();
    const mail = S.messages.filter(m => m.channel === 'EMAIL');
    const r = readSet();
    open('email', bar('Inbox', home), !S.email ? h('p', { class: 'pz-empty' }, 'Type the citizen\'s email above the phone to receive bill emails here.')
      : mail.length ? h('div', { class: 'pz-list' }, mail.map(m => h('button', { class: `pz-row${r.has(m.id) ? '' : ' unread'}`, type: 'button', onclick: () => email(m) },
        h('span', { class: 'pz-avatar mail' }, lucide('mail')),
        h('span', { class: 'pz-tx' }, h('b', {}, m.sender), h('span', { class: 'pz-subj' }, m.subject || ''), h('small', {}, m.body.split('\n').find(l => /Dear|received|reminder/i.test(l)) || '')),
        h('span', { class: 'pz-meta' }, h('small', {}, clock(m.createdAt)), m.attachment ? lucide('paperclip') : null))))
        : h('p', { class: 'pz-empty' }, `No email for ${S.email} yet.`));
  }
  function email(m) {
    dismissBanner();
    markRead([m.id]);
    const lines = m.body.split('\n');
    const ref = (lines.find(l => /^Reference: /.test(l)) || '').slice(11);
    const code = (lines.find(l => /^Pay code: /.test(l)) || '').slice(10);
    const pay = P.payCodeOf(m.body);
    const body = lines.filter((l, i) => !(i < 3 && /^(Reference|Pay code): /.test(l))).join('\n').replace(/^\n+/, '');
    open('mail', bar('', inbox), h('article', { class: 'pz-mail' },
      h('h2', {}, m.subject || ''),
      h('div', { class: 'pz-from' }, h('span', { class: 'pz-avatar mail' }, lucide('landmark')), h('span', {}, h('b', {}, m.sender), h('small', {}, `to ${S.email} · ${clock(m.createdAt)}`))),
      ref ? h('div', { class: 'pz-refcard' }, h('div', {}, h('small', {}, 'Reference'), h('b', {}, ref)), code ? h('div', {}, h('small', {}, 'Pay code'), h('b', {}, code)) : null) : null,
      pay ? h('button', { class: 'pz-paynow', type: 'button', onclick: () => wallet(pay) }, lucide('wallet'), 'Pay now') : null,
      h('div', { class: 'pz-mailbody' }, rich(body)),
      m.attachment === 'receipt' ? h('button', { class: 'pz-attach', type: 'button', onclick: () => doc(m.receiptPath, 'Official receipt') }, lucide('paperclip'),
        h('span', {}, h('b', {}, `receipt-${m.receiptNo || ''}.pdf`), h('small', {}, 'Official receipt (PDF)')))
      : m.attachment ? h('button', { class: 'pz-attach', type: 'button', onclick: () => attachment(m) }, lucide('paperclip'),
        h('span', {}, h('b', {}, 'payment-notice-qr.png'), h('small', {}, 'Payment notice QR code'))) : null));
  }
  function attachment(m) {
    const q = new URLSearchParams({ msisdn: S.msisdn, email: S.email });
    const view = h('div', { class: 'pz-full', role: 'dialog', 'aria-label': 'Payment notice QR code' },
      h('button', { class: 'pz-back light', type: 'button', 'aria-label': S.realism ? 'Back' : 'Close', onclick: () => view.remove() }, lucide(S.realism ? 'arrowLeft' : 'close')),
      h('img', { src: `/api/phone/attachment/${m.id}.png?${q}`, alt: 'Payment notice QR code' }),
      h('p', {}, 'Scan with a wallet app: Pay government, then Scan QR.'));
    screenEl.appendChild(view);
  }

  // An official receipt PDF, shown inside the phone screen (also used by Sapo Wallet's "Download receipt" in the frame).
  function doc(url, title) {
    if (!/^\/r\/[A-Za-z0-9_-]{16,64}$/.test(String(url || ''))) return;
    const view = h('div', { class: 'pz-full pz-doc', role: 'dialog', 'aria-label': title },
      h('button', { class: 'pz-back light', type: 'button', 'aria-label': S.realism ? 'Back' : 'Close', onclick: () => view.remove() }, lucide(S.realism ? 'arrowLeft' : 'close')),
      h('iframe', { src: `${url}#toolbar=0&view=FitH`, title }),
      h('a', { class: 'pz-doc-open', href: url, target: '_blank', rel: 'noopener' }, 'Open the PDF'));
    screenEl.appendChild(view);
  }
  window.gopayPhoneDoc = doc;

  // ---------- Sapo Wallet (the existing page) ----------
  function wallet(code) {
    const frameEl = h('iframe', { class: 'pz-frame', src: P.walletUrl(S.msisdn, code), title: 'Sapo Wallet' });
    open('wallet', frameEl);
    if (!S.realism) return;
    // Escape inside the wallet goes Back, like everywhere else on the phone.
    frameEl.addEventListener('load', () => { try { frameEl.contentDocument.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); goBack(); } }); } catch { /* not reachable */ } });
    walletTabs(frameEl);
  }
  // Sapo Wallet's bottom tabs. They use the wallet's own screens; never while a payment is being sent.
  function walletTabs(frameEl) {
    const w = () => { try { return frameEl.contentWindow; } catch { return null; } };
    const busy = () => { try { return !!frameEl.contentDocument.querySelector('.spin'); } catch { return false; } };
    const go = fn => () => {
      const x = w();
      if (!x || !x.home || busy()) return;
      if (S.app !== 'wallet') return;
      screenEl.querySelectorAll('.pz-full').forEach(v => v.remove());
      if (x.releaseBill) x.releaseBill();   // leaving a found bill frees it, as the wallet's own Back does
      fn(x);
    };
    const tab = (label, ic, fn) => h('button', { type: 'button', class: 'pr-tab', onclick: go(fn) }, lucide(ic), h('span', {}, label));
    screenEl.insertBefore(h('nav', { class: 'pr-tabs', 'aria-label': 'Sapo Wallet' },
      tab('Home', 'wallet', x => x.home()),
      tab('Pay bill', 'landmark', x => x.chooseAgency()),
      tab('Receipts', 'receipt', x => { x.home(); setTimeout(() => { const r = x.document.getElementById('recent'); if (r) r.scrollIntoView({ behavior: 'smooth' }); }, 60); }),
      tab('Profile', 'userPlus', () => profile())), screenEl.querySelector('.pz-homebar'));
  }
  function profile() {
    const sim = S.sims.find(s => s.msisdn === S.msisdn) || {};
    const view = h('div', { class: 'pz-full pr-profile', role: 'dialog', 'aria-label': 'Profile' },
      h('div', { class: 'pz-bar' }, h('button', { class: 'pz-back', type: 'button', 'aria-label': 'Back', onclick: () => view.remove() }, lucide('arrowLeft')), h('b', {}, 'Profile')),
      h('div', { class: 'pr-prof' }, h('span', { class: 'pz-avatar big' }, (sim.name || 'SW').split(/\s+/).map(x => x[0]).join('').slice(0, 2)),
        h('b', {}, sim.name || 'Sapo Wallet'), h('small', {}, `****${String(S.msisdn).slice(-4)}`),
        S.net ? h('small', {}, Keypad.operatorFor(S.net, S.msisdn)) : null,
        h('p', {}, 'Demo wallet at the citizen\'s DFSP. Payments are confirmed in the wallet and go through the national switch.')));
    screenEl.appendChild(view);
  }

  // ---------- USSD (the same session as ussd.html) ----------
  function hangupIfOpen() {
    if (S.session && !S.session.ended) S.session.hangup();
    S.session = null; clearTimeout(S.timer);
  }
  async function ussd(code, show) {
    hangupIfOpen();
    S.session = Ussd.Session({ api, msisdn: S.msisdn, shortCode: S.ussd.shortCode, demoPin: S.ussd.demoPin, payCodes: !!S.ussd.payCodes, officialReceipt: !!S.ussd.officialReceipt, store });
    const sess = S.session;
    S.timer = setTimeout(async () => { const scr = await sess.timeout(); if (scr && S.session === sess) show(scr); }, SESSION_SECONDS * 1000);
    show({ text: 'USSD code running...', input: false, busy: true });
    show(await sess.input(code));
  }
  async function reply(v, show) {
    const sess = S.session;
    if (!sess) return;
    show({ text: 'USSD code running...', input: false, busy: true });
    const scr = await sess.input(v);
    if (S.session === sess) show(scr);
  }

  // Phone app: touch keypad, USSD answers as pop-up dialogs.
  function dialler(prefill) {
    let typed = prefill || '';
    const disp = h('div', { class: 'pz-dialnum' }, typed);
    const set = v => { typed = v; disp.textContent = typed; };
    const keys = [['1', ''], ['2', 'ABC'], ['3', 'DEF'], ['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO'], ['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ'], ['*', ''], ['0', '+'], ['#', '']];
    const dialog = h('div', { class: 'pz-ussd-wrap', hidden: true });
    // USSD pop-up: the reply field, quick answers for menu choices and an on-screen keypad (a laptop keyboard still works).
    const show = scr => {
      dialog.hidden = false;
      // A reference can have letters (LRA-D-...): the phone's keyboard then shows letters, not only digits.
      const letters = !scr.mask && S.session && S.session.step === 'ref';
      const field = scr.input ? h('input', { class: 'pz-ussd-in', type: scr.mask ? 'password' : 'text', inputmode: letters ? 'text' : 'numeric',
        ...(letters ? { autocapitalize: 'characters' } : { pattern: '[0-9*#]*' }), autocomplete: 'off', autofocus: true, 'aria-label': scr.mask ? 'PIN' : 'Reply', maxlength: 24 }) : null;
      const send = () => reply(field.value, show);
      const close = () => { dialog.hidden = true; hangupIfOpen(); };
      const ok = () => { dialog.hidden = true; S.session = null; clearTimeout(S.timer); };
      const press = k => { field.value = (field.value + k).slice(0, 24); field.focus(); };
      if (field) field.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); send(); } else if (e.key === 'Escape') { e.preventDefault(); close(); } };
      const choices = scr.input && !scr.mask ? P.options(scr.text) : [];
      put(dialog, h('div', { class: 'pz-ussd', role: 'dialog', 'aria-label': 'USSD' },
        h('p', { class: scr.busy ? 'busy' : '' }, scr.busy ? lucide('loader', 'spin') : null, scr.text),
        choices.length ? h('div', { class: 'pz-ussd-quick' }, choices.map(c => h('button', { type: 'button', onclick: () => { field.value = c.key; send(); } },
          h('b', {}, c.key), ` ${c.label}`))) : null,
        field ? h('div', { class: 'pz-ussd-field' }, field,
          h('button', { type: 'button', class: 'pz-ussd-del', 'aria-label': 'Delete', onclick: () => { field.value = field.value.slice(0, -1); field.focus(); } }, lucide('deleteLeft'))) : null,
        field ? h('div', { class: 'pz-ussd-keys' }, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'].map(k =>
          h('button', { type: 'button', onclick: () => press(k) }, k))) : null,
        scr.busy ? null : h('div', { class: 'pz-ussd-btns' },
          scr.input ? [h('button', { type: 'button', onclick: close }, 'Cancel'), h('button', { type: 'button', class: 'send', onclick: send }, 'Send')]
            : h('button', { type: 'button', onclick: ok }, 'OK'))));
      if (field) setTimeout(() => field.focus(), 30);
      else if (!scr.busy) dialog.querySelector('.pz-ussd-btns button').focus();
    };
    dialog.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.defaultPrevented) { dialog.hidden = true; hangupIfOpen(); } });
    const call = () => {
      const v = typed.replace(/\s/g, '');
      if (!v) return;
      if (/^\*\d+(\*\d+)*#$/.test(v)) return ussd(v, show);
      show({ text: 'Calls are not part of this demo. Dial a USSD code such as *227#.', input: false });
    };
    open('dialler', bar('Phone', home), h('div', { class: 'pz-dial' }, disp,
      h('div', { class: 'pz-keys' }, keys.map(([k, l]) => h('button', { type: 'button', class: 'pz-key', onclick: () => set(typed + k) }, h('b', {}, k), h('small', {}, l)))),
      h('div', { class: 'pz-dialrow' }, h('span'), h('button', { class: 'pz-call', type: 'button', 'aria-label': 'Call', onclick: call }, lucide('phone')),
        h('button', { class: 'pz-del', type: 'button', 'aria-label': 'Delete', onclick: () => set(typed.slice(0, -1)) }, lucide('deleteLeft')))));
    screenEl.appendChild(dialog);   // covers the whole screen, not only the visible part of the keypad
  }

  // ---------- Notifications ----------
  function banner(m) {
    if (S.mode !== 'smart' || !bannerEl) return;
    put(bannerEl, h('span', { class: `pz-ic small ${m.channel === 'SMS' ? 'sms' : 'mail'}` }, lucide(m.channel === 'SMS' ? 'messageSquare' : 'mail')),
      h('span', { class: 'pz-tx' }, h('b', {}, m.channel === 'SMS' ? m.sender : `${m.sender}: ${m.subject || ''}`), h('small', {}, m.body.replace(/\n+/g, ' '))));
    bannerEl.onclick = () => { bannerEl.hidden = true; if (m.channel === 'SMS') thread(m.sender); else email(m); };
    bannerEl.hidden = false;
    bannerEl.classList.remove('in'); void bannerEl.offsetWidth; bannerEl.classList.add('in');
    clearTimeout(banner.t); banner.t = setTimeout(() => { bannerEl.hidden = true; }, 8000);
  }
  // One check at a time: a check asked for while one runs follows it, so a message is never announced twice.
  let polling = null, again = false;
  function poll() {
    if (polling) { again = true; return polling; }
    polling = pollNow().catch(() => {}).finally(() => { polling = null; if (again) { again = false; poll(); } });
    return polling;
  }
  async function pollNow() {
    if (!S.msisdn) return;
    S.lastPoll = Date.now();
    const q = new URLSearchParams({ msisdn: S.msisdn, ...(S.email ? { email: S.email } : {}) });
    const r = await api('GET', `/api/phone/inbox?${q}`);
    if (r.status !== 200) return;
    S.messages = r.body;
    if (S.realism && power.state === 'off') { power.arrive(S.messages); return; }   // held until the phone is on again
    const top = S.messages.length ? S.messages[0].id : 0;
    if (S.notifiedUpTo === null) S.notifiedUpTo = top;   // what was there before the page opened is not announced
    const fresh = S.realism ? power.arrive(S.messages).reverse() : P.unread(S.messages, S.notifiedUpTo).reverse();
    S.notifiedUpTo = Math.max(S.notifiedUpTo, top);
    if (S.realism && fresh.length) announce(fresh);
    // Opened from the portal with "Open on citizen phone": go straight to that bill's SMS as soon as it is here.
    const wanted = S.show && S.mode === 'smart' ? S.messages.find(m => m.channel === 'SMS' && m.reference === S.show) : null;
    if (wanted) { S.show = null; save({ show: null }); thread(wanted.sender); return; }
    if (fresh.length) {
      if (S.mode === 'smart') banner(fresh.find(m => /^(BILL|REMINDER|PAYMENT)/.test(m.type)) || fresh[0]); else basic.alert();
    }
    if (S.mode === 'smart') {
      if (S.app === 'home') home();
      else if (S.app === 'messages' && fresh.some(m => m.channel === 'SMS')) messages();
      else if (S.app === 'thread' && fresh.some(m => m.channel === 'SMS' && m.sender === S.thread)) thread(S.thread);   // an open conversation shows a new SMS at once
      else if (S.app === 'email' && fresh.some(m => m.channel === 'EMAIL')) inbox();
    } else basic.alert();
  }

  // ---------- Basic phone: keypad, small screen, USSD and Messages ----------
  // With BASIC_PHONE_REALISM_ENABLED (S.net set) the keypad types through keypad-core.js, like /ussd.html: C deletes (hold
  // to clear), the right soft key is Back, # changes the text mode and * opens symbols in the reference field.
  const basic = (() => {
    let lcd, line, soft, back, modeEl, typed = '', mode = 'idle', last = null, list = [];
    const E = Keypad.Entry();
    const KEYS = [['1', ''], ['2', 'abc'], ['3', 'def'], ['4', 'ghi'], ['5', 'jkl'], ['6', 'mno'], ['7', 'pqrs'], ['8', 'tuv'], ['9', 'wxyz'], ['*', ''], ['0', '+'], ['#', '']];
    const smsList = () => S.messages.filter(m => m.channel === 'SMS');
    const masked = () => !!(last && last.mask && mode === 'ussd');
    let screenText = '', inputOn = true, settle = null;
    function paint() {
      const v = E.view();
      typed = v.text;
      if (v.symbols) Keypad.paintSymbols(lcd, v, 'pb-sym'); else if (lcd.textContent !== screenText) lcd.textContent = screenText;
      if (!inputOn) line.textContent = ''; else Keypad.paintLine(line, v, masked());
      modeEl.hidden = !v.mode; modeEl.textContent = v.mode || '';
      back.textContent = v.symbols || v.text || ['ussd', 'list', 'sms'].includes(mode) ? 'Back' : '';
    }
    function render(text, input) {
      screenText = text;
      lcd.textContent = text;
      inputOn = input !== false;
      if (S.net) {
        E.setKind(mode === 'ussd' ? Keypad.kindFor(S.session, last) : mode === 'idle' ? 'dial' : 'number');
        return paint();
      }
      line.textContent = input === false ? '' : `${last && last.mask ? '*'.repeat(typed.length) : typed}_`;
    }
    function idle() {
      mode = 'idle'; typed = ''; last = null;
      const n = smsList().filter(m => !readSet().has(m.id)).length;
      render(`${clock()}\n\n${P.idleAlert(n) || 'GoPay demo phone'}\n\n${n ? 'Send: read' : `Dial ${S.ussd.shortCode}`}`);
      soft.textContent = n ? 'Read' : 'Call';
    }
    function showList() {
      mode = 'list'; typed = ''; list = smsList().slice(0, 9);
      render(list.length ? `Messages\n${list.map((m, i) => `${i + 1}. ${readSet().has(m.id) ? '' : '* '}${m.sender} ${clock(m.createdAt)}`).join('\n')}` : 'Messages\nNo messages.');
      soft.textContent = 'Open';
    }
    function showSms(m) {
      mode = 'sms'; typed = '';
      markRead([m.id]);
      render(`${m.sender} ${clock(m.createdAt)}\n${m.body}`, false);
      soft.textContent = P.segments(m.body).some(x => x.kind === 'ussd') ? 'Dial' : 'Back';
      showSms.current = m;
    }
    function show(scr) {
      if (scr.busy) { mode = 'busy'; return render('USSD code running...', false); }
      last = scr; typed = '';
      mode = scr.done ? 'done' : 'ussd';
      render(P.withMessages(scr.text, Ussd.MENU), scr.input);
      soft.textContent = scr.done ? 'OK' : 'Send';
    }
    async function send() {
      if (S.net && E.symbolsOpen) { E.pickSymbol(); return paint(); }
      if (S.net) typed = E.text;
      if (mode === 'idle') {
        const v = typed.replace(/\s/g, '');
        if (!v) return smsList().some(m => !readSet().has(m.id)) ? showSms(smsList().find(m => !readSet().has(m.id))) : showList();
        if (/^\*\d+(\*\d+)*#$/.test(v)) return ussd(v, show);
        return render('Calls are not part of this demo.\nDial a USSD code.', false);
      }
      if (mode === 'ussd') {
        if (S.session && S.session.step === 'main' && typed === '4') { hangupIfOpen(); return showList(); }
        return reply(typed, show);
      }
      if (mode === 'list') { const m = list[Number(typed) - 1]; return m ? showSms(m) : showList(); }
      if (mode === 'sms') { const u = P.segments(showSms.current.body).find(x => x.kind === 'ussd'); return u ? (mode = 'idle', S.net ? (E.setKind('dial'), E.text = u.text) : (typed = u.text), send()) : showList(); }
      if (mode === 'done') { S.session = null; clearTimeout(S.timer); return idle(); }
    }
    function end() { hangupIfOpen(); idle(); }
    // The red key: a short press ends and goes to the idle screen; with realism on, holding it 1.5 s is the power key.
    function endKey() {
      const b = h('button', { type: 'button', class: 'pb-k end', 'aria-label': S.realism ? 'End (hold for power)' : 'End', onclick: S.realism ? null : end }, lucide('phone'));
      if (S.realism) PR.longPress(b, { tap: () => { if (power.state !== 'off') end(); }, hold: powerHold });
      return b;
    }
    function key(k) {
      if (mode === 'busy') return;
      if (mode === 'done' || mode === 'sms') { if (mode === 'done') { S.session = null; return idle(); } return; }
      if (S.net) { E.press(k); paint(); clearTimeout(settle); settle = setTimeout(paint, Keypad.TAP_MS + 20); return; }
      typed += k; line.textContent = `${masked() ? '*'.repeat(typed.length) : typed}_`;
    }
    function clear() {
      if (S.net) { E.del(); return paint(); }
      typed = typed.slice(0, -1); line.textContent = `${masked() ? '*'.repeat(typed.length) : typed}_`;
    }
    function clearAll() { if (S.net) { E.clear(); paint(); } }
    // Right soft key: deletes while there is text; on an empty field it goes back a screen.
    function goBack() {
      if (!S.net) return;
      if (E.symbolsOpen || E.text) return clear();
      if (mode === 'ussd') return end();
      if (mode === 'list' || mode === 'done') { S.session = null; return idle(); }
      if (mode === 'sms') return showList();
    }
    function statusBar() {
      const el = document.querySelector('.pb-net');
      if (!el || !S.net) return;
      el.textContent = '';
      el.appendChild(Keypad.netBar(document, { operator: Keypad.operatorFor(S.net, S.msisdn), type: S.net.basic, level: Keypad.bars() }));
    }
    function build(dev) {
      lcd = h('pre', { class: 'pb-lcd' });
      line = h('div', { class: 'pb-line' });
      soft = h('button', { type: 'button', class: 'pb-softk', tabindex: '-1', onclick: () => { if (S.net) send(); } }, 'Call');
      back = h('button', { type: 'button', class: 'pb-softk r', tabindex: '-1', onclick: goBack }, S.net ? '' : 'Clear');
      modeEl = h('span', { class: 'pb-mode', hidden: true });
      const screen = h('div', { class: 'pb-screen' },
        h('div', { class: 'pb-status' }, h('span', { class: 'pb-net' }, 'Network'), h('span', { class: 'pb-status-r' }, S.realism ? PR.toggleButton() : null, modeEl, h('span', { class: 'pb-time' }, clock()))), lcd, line,
        S.net ? h('div', { class: 'pb-soft' }, soft, back) : h('div', { class: 'pb-soft' }, h('span', {}, 'Clear'), soft));
      const cKey = h('button', { type: 'button', class: 'pb-k', 'aria-label': 'Clear', onclick: () => { if (!S.net) clear(); } }, 'C');
      Keypad.holdKey(cKey, { tap: () => { if (S.net) clear(); }, hold: clearAll });
      put(dev, h('div', { class: 'pb-phone' }, S.realism ? powerButton() : null, h('div', { class: 'pb-ear' }), h('div', { class: 'pb-brand' }, 'GoPay'), screen,
        h('div', { class: 'pb-ctl' }, h('button', { type: 'button', class: 'pb-k call', 'aria-label': 'Send', onclick: send }, lucide('phone')),
          cKey,
          endKey()),
        h('div', { class: 'pb-keys' }, KEYS.map(([k, l]) => h('button', { type: 'button', class: 'pb-k', onclick: () => key(k) }, h('b', {}, k), h('small', {}, l))))));
      statusBar();
      idle();
      if (S.realism) realismFrame();
    }
    function alert() { if (mode === 'idle' && !typed && lcd) idle(); }
    function onKey(e) {
      if (S.mode !== 'basic' || e.target.closest('.pz-top')) return;
      if (S.realism && power.state === 'off') return;   // a phone that is off does nothing
      if (S.net && E.symbolsOpen && /^Arrow(Down|Right|Up|Left)$/.test(e.key)) { e.preventDefault(); E.moveSymbol(/Down|Right/.test(e.key) ? 1 : -1); return paint(); }
      if (e.key === 'Enter') { e.preventDefault(); send(); } else if (e.key === 'Escape') end(); else if (e.key === 'Backspace') clear();
      else if (S.net && /^[0-9]$/.test(e.key) && E.kind === 'text' && !E.symbolsOpen && !['done', 'sms', 'busy'].includes(mode)) { E.typeChar(e.key); paint(); }   // a real keyboard's digit stays a digit
      else if (S.net && /^[0-9*#]$/.test(e.key)) key(e.key);
      else if (S.net && /^[A-Za-z\-/.@_+,:?]$/.test(e.key) && E.kind === 'text' && !['done', 'sms', 'busy'].includes(mode)) { E.typeChar(e.key); paint(); }
      else if (!S.net && /^[0-9*#A-Za-z-]$/.test(e.key)) key(e.key.toUpperCase());
    }
    return { build, alert, onKey, statusBar, idle: () => { if (lcd) idle(); }, away: () => !!lcd && mode !== 'idle', back: () => { if (mode === 'ussd' && !(S.net && (E.symbolsOpen || E.text))) return end(); return goBack(); }, time: () => { const t = document.querySelector('.pb-time'); if (t) t.textContent = clock(); if (mode === 'idle' && !typed && lcd) idle(); } };
  })();
  document.addEventListener('keydown', e => basic.onKey(e));

  // ---------- Phone realism: sounds, power, Home and Back (PHONE_SOUNDS_ENABLED) ----------
  const deviceEl = () => document.querySelector('.pz-phone, .pb-phone');
  const coverHost = () => (S.mode === 'smart' ? screenEl : document.querySelector('.pb-screen'));
  function announce(fresh) {
    const kind = S.mode === 'basic' ? 'beep' : fresh.some(m => m.channel === 'SMS') ? 'sms' : 'email';
    PR.message(kind, deviceEl());
    if (power.state === 'locked') lockScreen();
  }
  function powerButton() {
    const b = h('button', { type: 'button', class: 'pr-power', 'aria-label': 'Power button. Hold 1.5 seconds to switch the phone on or off' });
    PR.longPress(b, { tap: () => { if (S.mode === 'smart' && power.state !== 'off') { if (power.state === 'locked') unlockScreen(); else lockScreen(true); } }, hold: powerHold });
    return b;
  }
  function cover(cls, ...content) {
    const host = coverHost();
    if (!host) return null;
    host.querySelectorAll('.pr-cover').forEach(x => x.remove());
    const c = h('div', { class: `pr-cover ${cls}` }, ...content);
    host.appendChild(c);
    return c;
  }
  const uncover = () => { const host = coverHost(); if (host) host.querySelectorAll('.pr-cover').forEach(x => x.remove()); };
  function lockScreen(now) {
    if (now) { power.lock(); PR.play('click'); }
    if (power.state !== 'locked') return;
    const n = S.messages.filter(m => !readSet().has(m.id)).length;
    cover('pr-lock', h('div', { class: 'pr-lock-time' }, clock()),
      h('div', { class: 'pr-lock-date' }, new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date())),
      n ? h('div', { class: 'pr-lock-n' }, `${n} unread message${n === 1 ? '' : 's'}`) : null,
      h('div', { class: 'pr-lock-hint' }, 'Press the side button to unlock'));
  }
  function unlockScreen() { power.unlock(); uncover(); PR.play('click'); if (S.app === 'home') home(); }
  function powerHold() {
    if (power.state === 'off') return boot();
    const no = () => { if (power.state === 'locked') lockScreen(); else uncover(); };
    const box = cover('pr-ask', h('div', { class: 'pr-ask-box', role: 'dialog', 'aria-label': 'Power off' },
      h('b', {}, 'Power off?'), h('p', {}, 'The phone switches off. Messages are kept and arrive when it is on again.'),
      h('div', { class: 'pr-ask-btns' }, h('button', { type: 'button', onclick: no }, 'Cancel'), h('button', { type: 'button', class: 'danger', onclick: powerOff }, 'Power off'))));
    if (box) setTimeout(() => { const x = box.querySelector('.danger'); if (x) x.focus(); }, 30);
  }
  function powerOff() {
    PR.play('off');
    hangupIfOpen();
    power.off();
    if (bannerEl) bannerEl.hidden = true;
    cover('pr-off');
  }
  function boot() {
    const held = power.on();   // what arrived while off, announced once the home screen is back
    PR.play('power');
    const op = S.net ? Keypad.operatorFor(S.net, S.msisdn) : 'GoPay Demo';
    const steps = RC.bootSteps(op);
    const c = cover('pr-boot pr-noinput');
    const show = i => {
      if (!c || !c.isConnected) return;
      if (i >= steps.length) {
        uncover();
        if (S.mode === 'smart') { smartStatus(); home(); } else { basic.statusBar(); basic.idle(); }
        if (held.length) { const m = held.find(x => /^(BILL|REMINDER|PAYMENT)/.test(x.type)) || held[0]; if (S.mode === 'smart') banner(m); setTimeout(() => announce(held), 300); }
        poll();
        return;
      }
      put(c, h('div', { class: `pr-boot-step s${i}` }, i === 0 ? h('img', { src: '/logo.png', alt: '' }) : null, h('b', {}, steps[i].text), h('small', {}, steps[i].sub)));
      setTimeout(() => show(i + 1), steps[i].ms);
    };
    show(0);
  }
  function realismFrame() {
    PR.pill(deviceEl());
    if (power.state === 'off') cover('pr-off');
    else if (power.state === 'locked') lockScreen();
  }
  // Back: Escape and each app's back arrow. Home always ends at the home screen.
  function goBack() {
    if (S.mode !== 'smart' || power.state !== 'on') return;
    const full = [...screenEl.querySelectorAll('.pz-full')].pop();
    if (full) return full.remove();
    const dlg = screenEl.querySelector('.pz-ussd-wrap:not([hidden])');
    if (dlg) { dlg.hidden = true; return hangupIfOpen(); }
    if (S.app === 'wallet') {
      try {
        const b = screenEl.querySelector('.pz-frame').contentDocument.querySelector('.sw-top button[aria-label="Back"]');
        if (b) return b.click();
      } catch { /* fall through */ }
      return home();
    }
    if (S.app === 'thread') return messages();
    if (S.app === 'mail') return inbox();
    return home();
  }
  document.addEventListener('keydown', e => {
    if (!S.realism || e.key !== 'Escape' || e.defaultPrevented || S.mode !== 'smart' || e.target.closest('.pz-top')) return;
    if (e.target.closest('.pz-ussd')) return;   // the USSD dialog handles its own Escape
    goBack();
  });
  // Real phone (device mode): the phone's own Back button and back gesture go back inside the app, not out of the page.
  // An app, a dialog or a basic phone menu adds one step to the browser history; Back takes it off and goes back a screen.
  function phoneHistory() {
    if (!(window.GoPayDevice && window.GoPayDevice.device)) return;
    let skip = false;
    const inApp = () => (S.mode === 'smart'
      ? S.app !== 'home' || !!(screenEl && screenEl.querySelector('.pz-full, .pz-ussd-wrap:not([hidden])'))
      : basic.away());
    const sync = () => {
      const marked = !!(history.state && history.state.gpIn);
      if (inApp() && !marked) history.pushState({ gpIn: true }, '');
      else if (!inApp() && marked) { skip = true; history.back(); }
    };
    addEventListener('popstate', () => {
      if (skip) { skip = false; return; }
      if (S.mode === 'smart') goBack(); else basic.back();
      setTimeout(sync, 0);
    });
    let t = null;
    new MutationObserver(() => { clearTimeout(t); t = setTimeout(sync, 30); }).observe($('device'), { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    // Swipe up from the bottom edge of the smartphone: home, as on a real phone.
    let start = null;
    $('device').addEventListener('touchstart', e => {
      const t0 = e.touches[0];
      start = S.mode === 'smart' && t0 && t0.clientY > innerHeight - 36 ? { y: t0.clientY, at: Date.now() } : null;
    }, { passive: true });
    $('device').addEventListener('touchend', e => {
      const t1 = e.changedTouches[0];
      if (start && t1 && start.y - t1.clientY > 60 && Date.now() - start.at < 800 && (!power || power.state === 'on')) { hangupIfOpen(); home(); }
      start = null;
    }, { passive: true });
  }
  window.gopayPhoneTest = { power: () => power && power.state, goBack, home: () => home(), app: () => S.app, powerOff: () => powerOff(), boot: () => boot(), lock: () => lockScreen(true), liveUp: () => !!(S.live && S.live.up) };

  // ---------- Top bar ----------
  function choose({ msisdn, email, mode }) {
    hangupIfOpen();
    if (msisdn !== undefined) S.msisdn = msisdn;
    if (email !== undefined) S.email = email;
    if (mode !== undefined) S.mode = mode;
    save({ msisdn: S.msisdn, email: S.email, mode: S.mode });
    $('sim').value = S.msisdn;
    $('email').value = S.email;
    document.querySelectorAll('.pz-mode button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.mode === S.mode)));
    S.messages = []; S.notifiedUpTo = null;
    if (power) power.reset();
    frame();
    poll();
    if (S.live) S.live.reconnect();   // live updates for the new number
  }

  async function startPage() {
    const [cfg, ussdCfg, accounts, nets] = await Promise.all([api('GET', '/api/phone/config'), api('GET', '/api/ussd/config'), api('GET', '/api/citizen/accounts'), api('GET', '/api/ussd/networks').catch(() => null)]);
    S.net = nets && nets.status === 200 && nets.body && nets.body.enabled ? nets.body : null;
    S.realism = !!(PR && RC && await PR.ready);
    // A phone that is off ignores every key except the power controls.
    $('device').addEventListener('pointerdown', e => { if (S.realism && power.state === 'off' && !e.target.closest('.pr-power, .pb-k.end')) { e.preventDefault(); e.stopPropagation(); } }, true);
    $('device').addEventListener('click', e => { if (S.realism && power.state === 'off' && !e.target.closest('.pr-power, .pb-k.end')) { e.preventDefault(); e.stopPropagation(); } }, true);
    if (cfg.status !== 200 || !cfg.body.enabled) { put($('device'), h('p', { class: 'pz-off' }, 'The citizen phone simulator is switched off on this server.')); return; }
    S.ussd = ussdCfg.body || { shortCode: '*227#', demoPin: true };
    S.sims = (accounts.body || []).map(a => ({ msisdn: a.msisdn, name: a.name }));
    put($('sim'), S.sims.map(s => h('option', { value: s.msisdn }, s.name ? `${s.msisdn} (${s.name})` : s.msisdn)));
    const url = new URLSearchParams(location.search);
    const was = saved();
    const pick = [url.get('msisdn'), was.msisdn].find(m => m && S.sims.some(s => s.msisdn === m)) || (S.sims[0] && S.sims[0].msisdn);
    if (url.has('msisdn') || url.has('email') || url.has('mode')) history.replaceState(null, '', location.pathname);
    S.show = was.show || null;
    // The portal reuses this window: it writes the next citizen to storage, which this page picks up here.
    addEventListener('storage', e => {
      if (e.key !== KEY) return;
      const x = saved();
      if (x.show) S.show = x.show;
      if (x.msisdn && x.msisdn !== S.msisdn && !S.sims.some(s => s.msisdn === x.msisdn)) return;
      if (x.msisdn !== S.msisdn || (x.email || '') !== S.email || (x.mode || 'smart') !== S.mode) choose({ msisdn: x.msisdn || S.msisdn, email: x.email || '', mode: x.mode || 'smart' });
      else poll();
    });
    $('sim').onchange = e => choose({ msisdn: e.target.value });
    $('email').onchange = e => choose({ email: e.target.value.trim().toLowerCase() });
    document.querySelectorAll('.pz-mode button').forEach(b => { b.onclick = () => choose({ mode: b.dataset.mode }); });
    choose({ msisdn: pick, email: (url.get('email') ?? was.email ?? '').trim().toLowerCase(), mode: ['smart', 'basic'].includes(url.get('mode')) ? url.get('mode') : (was.mode || 'smart') });
    // On a real phone the simulated screen fills the space under the top bar.
    const fit = () => document.documentElement.style.setProperty('--pz-top', `${Math.ceil(document.querySelector('.pz-top').getBoundingClientRect().height)}px`);
    fit(); addEventListener('resize', fit);
    startChecking();
    phoneHistory();
    setInterval(() => { if (timeEl) timeEl.textContent = clock(); basic.time(); }, 20000);
    if (S.net) setInterval(() => { if (S.mode === 'smart') smartStatus(); else basic.statusBar(); }, 4000);   // the signal flickers between 3 and 4 bars
  }
  // New messages. Live (MOBILE_DEVICE_MODE): they arrive over the live connection within a second; the page checks every
  // 3 seconds only while that connection is down, and every 30 seconds as a safety net. Otherwise: every 5 seconds, as before.
  async function startChecking() {
    const d = window.GoPayLive ? await api('GET', '/api/device/config') : null;
    if (!(d && d.status === 200 && d.body && d.body.live)) { setInterval(poll, POLL_MS); return; }
    S.live = window.GoPayLive.connect(() => `/api/live/phone?${new URLSearchParams({ msisdn: S.msisdn || '', kind: S.mode })}`, {
      inbox: () => poll(),
      flow: () => document.dispatchEvent(new Event('gopay-flow')),
      up: () => poll(),   // also after a dropped connection: everything that arrived meanwhile is fetched and announced
    });
    setInterval(() => { if (Date.now() - (S.lastPoll || 0) >= (S.live.up ? 30000 : 3000)) poll(); }, 1000);
  }
  startPage();
})();
