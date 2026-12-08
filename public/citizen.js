/* global h, put, api, amt, lucide */
// Sapo Wallet: a fictional citizen wallet at a payer DFSP, paying a government fee through the national switch.
// The payment works as before: the same API calls (accounts, billers, lookup, pay), the same request fields
// and the same order of steps. Only the look, the wording and the layout are new.
const app = document.getElementById('app');
const C = { account: null, accounts: [], billers: [], type: null, alias: null, bill: null };
const BRAND = 'Sapo Wallet';
const TRUST = 'Government payments powered by GoPay Liberia on Mojaloop';

// ---------- Small helpers ----------
const cleanName = s => String(s || '').replace(/\s*\(Demo\)\s*/gi, ' ').replace(/\s+/g, ' ').trim();
const typeLabel = t => (t === 'CUSTOMS' ? 'Customs duty' : 'Domestic fees and licences');
const typeName = t => (t === 'CUSTOMS' ? 'Customs' : 'Domestic');
const typeIcon = t => (t === 'CUSTOMS' ? 'package' : 'landmark');
const cash = (cur, v) => `${cur} ${amt(v)}`;
function maskPhone(m) {
  const d = String(m || '').replace(/\D/g, '');
  if (d.length < 6) return d;
  return d.startsWith('231') && d.length > 9 ? `+231 ••• ••• ${d.slice(-3)}` : `•••• ${d.slice(-4)}`;
}
// "5 Dec 2026, 15:41" in the app's time zone (APP_TZ, set by ui.js from /app-tz.js).
function when(v) {
  const d = new Date(v); if (!v || Number.isNaN(d.getTime())) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: APP_TZ, day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
  return `${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute}`;
}
function greeting() {
  const hr = new Date().getHours();
  return hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
}
const initials = n => String(n || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || 'W';

// Payments made in this browser session (real receipts returned by the app, nothing invented).
const RECENT_KEY = 'sapo.recent';
const recent = () => { try { return JSON.parse(sessionStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; } };
// "Download receipt": the official receipt PDF (OFFICIAL_RECEIPTS_ENABLED). Inside the phone simulator it opens in the
// phone screen; otherwise it downloads. When the official receipt is off, the page is printed as before.
async function officialReceipt(transferId) {
  const r = transferId ? await api('GET', `/api/citizen/receipts/${encodeURIComponent(transferId)}/official`).catch(() => null) : null;
  const url = r && r.url;
  if (!url) return window.print();
  try { if (window.parent !== window && window.parent.gopayPhoneDoc) return window.parent.gopayPhoneDoc(url, 'Official receipt'); } catch { /* not the phone */ }
  const a = document.createElement('a');
  a.href = url; a.download = `receipt-${r.receiptNo}.pdf`;
  document.body.appendChild(a); a.click(); a.remove();
}
function remember(x, transferId) {
  if (!x || !C.account) return;
  const list = recent().filter(e => e.receipt.receipt_no !== x.receipt_no);
  list.unshift({ msisdn: C.account.msisdn, transferId, receipt: x });
  try { sessionStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 10))); } catch { /* storage full or blocked */ }
}

// ---------- Layout pieces ----------
const mark = big => h('span', { class: `sw-mark${big ? ' lg' : ''}`, 'aria-hidden': 'true' }, lucide('wallet'));
const logo = () => h('span', { class: 'sw-logo' }, mark(), BRAND);
const trust = () => h('footer', { class: 'sw-trust' }, lucide('shieldCheck'), TRUST);
const iconBtn = (name, label, onclick) => h('button', { class: 'icon-btn', type: 'button', 'aria-label': label, title: label, onclick }, lucide(name));
function steps(n) {
  return h('div', { class: 'sw-steps' }, h('span', {}, `Step ${n} of 3`),
    h('span', { class: 'bars', 'aria-hidden': 'true' }, [1, 2, 3].map(i => h('i', { class: i <= n ? 'on' : '' }))));
}
// One screen: top bar, body, and the trust line on payment screens.
function screen({ back, title, body, showTrust = true }) {
  const top = h('header', { class: 'sw-top' },
    back ? iconBtn('arrowLeft', 'Back', back) : null,
    title ? h('div', { class: 'grow ttl' }, title) : h('div', { class: 'grow' }, logo()),
    !title && C.account ? iconBtn('arrowLeftRight', 'Switch wallet', switchWallet) : null);
  put(app, top, h('main', { class: 'sw-body' }, body), showTrust ? trust() : null);
  app.scrollTop = 0; window.scrollTo(0, 0);
  const h1 = app.querySelector('h1');
  if (h1) { h1.setAttribute('tabindex', '-1'); h1.focus({ preventScroll: true }); }
}
function busy(btn, text) {
  btn.disabled = true; btn.dataset.label = btn.dataset.label || btn.textContent;
  put(btn, lucide('loader', 'spin'), text);
}
function unbusy(btn, iconName) { btn.disabled = false; put(btn, iconName ? lucide(iconName) : null, btn.dataset.label); }
function statusBox(text) { return h('div', { class: 'sw-status', role: 'status' }, lucide('loader', 'spin'), text); }
function errorBox(message, extra, onRetry, report) {
  const box = h('div', { class: 'sw-error', role: 'alert' },
    h('div', { class: 'hd' }, lucide('alert'), h('span', {}, message)),
    (extra || []).filter(Boolean).map(t => h('p', {}, t)),
    onRetry ? h('button', { class: 'btn', type: 'button', onclick: onRetry }, lucide('rotateCcw'), 'Try again') : null,
    report ? h('button', { class: 'btn ghost sw-report', type: 'button', onclick: () => reportProblem({ ...report, problem: message }) }, lucide('flag'), 'Report a problem') : null);
  return box;
}

// ---------- Report a problem ----------
// The citizen describes the problem; GoPay opens an issue for the agency with the reference and transfer ID attached.
function reportProblem(ctx) {
  const reference = typeof ctx.reference === 'function' ? ctx.reference() : ctx.reference;
  const text = h('textarea', { id: 'rp-text', rows: 4, maxlength: 500, required: true, placeholder: 'For example: I was charged but did not get a receipt.' });
  const phone = h('input', { id: 'rp-phone', inputmode: 'tel', autocomplete: 'tel', value: C.account ? C.account.msisdn : '' });
  const email = h('input', { id: 'rp-email', type: 'email', autocomplete: 'email', placeholder: 'Optional' });
  const out = h('div');
  const send = h('button', { class: 'btn primary', type: 'submit' }, lucide('send'), 'Send to the agency');
  const back = ctx.back || home;
  const go = async e => {
    e.preventDefault();
    busy(send, 'Sending…');
    try {
      const t = await api('POST', '/api/citizen/issues', { alias: ctx.alias, reference, transferId: ctx.transferId, message: text.value.trim(),
        phone: phone.value.trim(), email: email.value.trim() });
      screen({ title: 'Report a problem', back: home, body: [
        h('div', { class: 'sw-done' }, successIcon(), h('h1', {}, 'Problem reported'),
          h('p', { class: 'to' }, 'Your issue number is'), h('div', { class: 'big mono' }, t.number)),
        h('section', { class: 'sw-bill' }, h('dl', { class: 'sw-rows' },
          h('div', {}, h('dt', {}, 'Sent to'), h('dd', {}, cleanName(t.agency))),
          reference ? h('div', {}, h('dt', {}, 'Reference'), h('dd', { class: 'mono' }, reference)) : null,
          h('div', {}, h('dt', {}, 'Reply by'), h('dd', {}, t.replyBy.length ? t.replyBy.join(' and ') : 'Not requested')),
          t.supportPhone ? h('div', {}, h('dt', {}, 'Support phone'), h('dd', {}, t.supportPhone)) : null,
          t.supportEmail ? h('div', {}, h('dt', {}, 'Support email'), h('dd', {}, t.supportEmail)) : null)),
        h('p', { class: 'sw-hint' }, 'Keep the issue number. The agency will contact you when they reply or resolve it.'),
        h('div', { class: 'sw-actions' }, h('button', { class: 'btn primary', type: 'button', onclick: home }, 'Done'))] });
    } catch (err) { unbusy(send, 'send'); put(out, errorBox(err.body?.message || err.message)); }
  };
  screen({ back, title: 'Report a problem', body: [
    h('h1', {}, 'Report a problem'),
    h('p', { class: 'lead' }, 'Tell the agency what went wrong. Your reference', ctx.transferId ? ' and transfer ID are' : ' is', ' sent with your message.'),
    ctx.problem ? h('div', { class: 'sw-status' }, lucide('alert'), ctx.problem) : null,
    h('form', { onsubmit: go, class: 'sw-form' },
      reference ? h('div', { class: 'sw-field' }, h('label', {}, 'Reference'), h('input', { value: reference, disabled: true })) : null,
      h('div', { class: 'sw-field' }, h('label', { for: 'rp-text' }, 'What happened?'), text),
      h('div', { class: 'sw-field' }, h('label', { for: 'rp-phone' }, 'Phone for the reply (SMS)'), phone),
      h('div', { class: 'sw-field' }, h('label', { for: 'rp-email' }, 'Email for the reply'), email),
      send),
    out] });
}

// ---------- Screens ----------
async function start() {
  const params = new URLSearchParams(location.search);
  [C.accounts, C.billers] = await Promise.all([api('GET', '/api/citizen/accounts'), api('GET', '/api/citizen/billers')]);
  // Opened from a Pay now link (PAY_CODES_ENABLED): fill in the bill once the citizen is in their wallet.
  const code = params.get('code');
  if (code && /^\d{6}$/.test(code)) {
    history.replaceState(null, '', location.pathname);
    C.pending = await api('GET', `/api/paycode/${code}`).catch(() => null);
  }
  // Opened inside the citizen phone simulator: the phone's SIM is the wallet (only a demo account from the list).
  const sim = params.get('msisdn');
  if (sim && !C.account) C.account = C.accounts.find(x => x.msisdn === sim) || null;
  if (C.account) C.account = C.accounts.find(a => a.msisdn === C.account.msisdn) || C.account;
  if (!C.account) return chooseAccount();
  home();
}
function startOrError() {
  start().catch(e => screen({ showTrust: false, body: [h('h1', {}, 'Something went wrong'),
    errorBox(e.message, ['Check your connection and try again.'], startOrError)] }));
}

function switchWallet() { C.account = null; chooseAccount(); }

function chooseAccount() {
  screen({ showTrust: false, body: [
    h('div', { class: 'sw-welcome' }, mark(true), h('h1', {}, 'Sign in to your wallet'),
      h('p', { class: 'lead' }, 'Demo: choose a test wallet at the citizen’s DFSP.')),
    h('div', { class: 'sw-list' }, C.accounts.map(a => h('button', { class: 'sw-item', type: 'button',
      onclick: () => { C.account = a; home(); } },
      h('span', { class: 'sw-avatar', 'aria-hidden': 'true' }, a.name ? initials(a.name) : lucide('smartphone')),
      h('span', { class: 'tx' }, h('b', {}, a.name || 'Mobile wallet'), h('small', {}, maskPhone(a.msisdn))),
      h('span', { class: 'go' }, lucide('chevronRight'))))),
  ] });
}

function openPending() {
  const p = C.pending; C.pending = null;
  const b = p && C.billers.find(x => x.alias === p.alias);
  if (!b) return false;
  C.alias = b.alias; C.type = b.payment_type; C.bill = { alias: b.alias, reference: p.reference };
  enterRef(null, `Filled in from your Pay now link: ${cleanName(b.agency_name)}, reference ${p.reference}. Check it and tap Find my bill.`);
  return true;
}

function home() {
  if (C.pending && openPending()) return;
  const a = C.account;
  const bal = Object.entries(a.balance || {});
  const mine = recent().filter(e => e.msisdn === a.msisdn).slice(0, 3);
  const first = a.name ? String(a.name).split(/\s+/)[0] : '';
  screen({ body: [
    h('p', { class: 'sw-hello' }, first ? `${greeting()},` : greeting()),
    h('h1', { class: 'sw-name' }, first || 'Welcome back'),
    h('span', { class: 'sw-phone' }, lucide('smartphone'), maskPhone(a.msisdn)),
    h('section', { class: 'sw-balance', 'aria-label': 'Balance' },
      h('div', { class: 'k' }, 'Available balance'),
      bal.length ? [h('div', { class: 'v' }, cash(bal[0][0], bal[0][1])),
        bal.length > 1 ? h('div', { class: 's' }, bal.slice(1).map(([c, v]) => cash(c, v)).join('  ·  ')) : null]
        : h('div', { class: 'na' }, 'Your balance is not shown in this demo.')),
    h('button', { class: 'btn primary sw-pay', type: 'button', onclick: chooseAgency },
      h('span', { class: 'ic' }, lucide('landmark')),
      h('span', { class: 'tx' }, h('b', {}, 'Pay government'), h('small', {}, 'Fees, licences and customs duty')),
      lucide('chevronRight')),
    h('div', { class: 'sw-quick' },
      h('button', { class: 'btn', type: 'button', onclick: () => document.getElementById('recent')?.scrollIntoView({ behavior: 'smooth' }) }, lucide('receipt'), 'Receipts'),
      h('button', { class: 'btn', type: 'button', onclick: switchWallet }, lucide('arrowLeftRight'), 'Switch wallet')),
    h('h2', { class: 'sw-section', id: 'recent' }, 'Recent government payments'),
    mine.length ? h('div', { class: 'sw-list' }, mine.map(e => h('button', { class: 'sw-item', type: 'button', onclick: () => receipt({ receipt: e.receipt, transferId: e.transferId }, true) },
      h('span', { class: 'ic' }, lucide('receipt')),
      h('span', { class: 'tx' }, h('b', {}, cleanName(e.receipt.agency_name)), h('small', {}, `${e.receipt.reference} · ${when(e.receipt.issued_at).replace(/ \d{4},/, ',')}`)),
      h('span', { class: 'amt' }, cash(e.receipt.currency, e.receipt.amount)))))
      : h('div', { class: 'sw-empty' }, lucide('receipt'), 'No government payments yet in this session.'),
  ] });
}

// Step 1: choose the agency and payment type (each card is one of the agency's aliases).
function chooseAgency() {
  screen({ back: home, title: 'Pay government', body: [
    steps(1), h('h1', {}, 'Who are you paying?'), h('p', { class: 'lead' }, 'Choose the government agency and the type of payment.'),
    h('div', { class: 'sw-cards' }, C.billers.map(b => h('button', { class: 'sw-card', type: 'button',
      onclick: () => { C.type = b.payment_type; C.alias = b.alias; enterRef(); } },
      h('span', { class: 'ic' }, lucide(typeIcon(b.payment_type))),
      h('span', { class: 'tx' }, h('b', {}, cleanName(b.agency_name)), h('small', {}, typeLabel(b.payment_type))),
      h('span', { class: 'go' }, lucide('chevronRight'))))),
  ] });
}

// Step 2: enter the payment reference, then look it up through the switch.
function enterRef(error, note) {
  const biller = C.billers.find(b => b.alias === C.alias) || C.billers.find(b => b.payment_type === C.type);
  if (!biller) return chooseAgency();
  C.alias = biller.alias;
  const example = `${String(biller.alias).split('-')[0]}-${C.type === 'CUSTOMS' ? 'C' : 'D'}-0001`;
  const ref = h('input', { id: 'ref', name: 'reference', placeholder: `e.g. ${example}`, autocapitalize: 'characters', autocomplete: 'off',
    spellcheck: 'false', required: true, 'aria-describedby': 'ref-hint', value: C.bill && C.bill.alias === biller.alias ? C.bill.reference : '' });
  const out = h('div');
  const submit = h('button', { class: 'btn primary', type: 'submit' }, 'Find my bill');
  const fail = text => {
    ref.setAttribute('aria-invalid', 'true');
    put(out, errorBox(text, null, () => { put(out); ref.removeAttribute('aria-invalid'); ref.focus(); ref.select(); },
      { alias: biller.alias, reference: () => ref.value.trim().toUpperCase(), back: () => enterRef() }));
    out.scrollIntoView({ block: 'nearest' });
  };
  if (error) fail(error);
  if (note) put(out, h('div', { class: 'sw-status ok', role: 'status' }, lucide('circleCheck'), note));
  const go = async e => {
    e.preventDefault();
    busy(submit, 'Checking…');
    put(out, statusBox('Checking the reference…'));
    try {
      releaseBill();
      C.bill = await api('POST', '/api/citizen/lookup', { alias: biller.alias, reference: ref.value, msisdn: C.account.msisdn });
      confirmBill();
    } catch (err) { unbusy(submit); fail(err.body?.message || err.message); }
  };
  screen({ back: chooseAgency, title: 'Pay government', body: [
    steps(2), h('h1', {}, 'Enter your payment reference'),
    h('div', { class: 'sw-chip' }, h('span', { class: 'ic' }, lucide(typeIcon(C.type))),
      h('span', { class: 'tx' }, h('b', {}, cleanName(biller.agency_name)), h('small', {}, typeLabel(C.type))),
      h('button', { class: 'btn ghost', type: 'button', onclick: chooseAgency }, 'Change')),
    h('button', { class: 'btn sw-scan-btn', type: 'button', onclick: scanQr }, lucide('scanQr'), 'Scan QR on your notice'),
    h('p', { class: 'sw-or' }, h('span', {}, 'or type it')),
    h('form', { onsubmit: go, novalidate: true },
      h('div', { class: 'sw-field' }, h('label', { for: 'ref' }, 'Payment reference'), ref,
        h('p', { class: 'sw-hint', id: 'ref-hint' }, 'Printed on your assessment or payment notice. Format: ', h('code', {}, example))),
      submit),
    out,
  ] });
  if (!error && !note) ref.focus({ preventScroll: true });
}

// ---------- Scan QR (RS-B2) ----------
// The payment notice QR holds "GOPAY:<agency alias>:<reference>". Scanning fills in the agency, the payment type
// (from the alias) and the reference; the citizen still checks the bill before paying. Typing stays available.
const QR_RE = /^GOPAY:([A-Z0-9-]{2,40}):([A-Z0-9-]{4,32})$/i;
function useQr(text) {
  const m = QR_RE.exec(String(text || '').trim());
  if (!m) return 'This QR code is not a GoPay payment notice.';
  const b = C.billers.find(x => x.alias.toUpperCase() === m[1].toUpperCase());
  if (!b) return 'This notice is for an agency this wallet cannot pay yet.';
  C.alias = b.alias; C.type = b.payment_type; C.bill = { alias: b.alias, reference: m[2].toUpperCase() };
  enterRef(null, `Filled in from the QR code: ${cleanName(b.agency_name)}, ${typeLabel(b.payment_type).toLowerCase()}, reference ${m[2].toUpperCase()}. Check it and tap Find my bill.`);
  return null;
}
let qrLib = null;
function loadQrLib() {
  qrLib = qrLib || new Promise((resolve, reject) => {
    const s = document.createElement('script'); s.src = '/qr%20reader.js';
    s.onload = () => resolve(window.jsQR); s.onerror = () => reject(new Error('The QR reader could not be loaded'));
    document.head.appendChild(s);
  });
  return qrLib;
}
// Returns a function that reads a QR code from a video frame or an image, or null when none is found.
async function qrDecoder() {
  if ('BarcodeDetector' in window) {
    try {
      if ((await BarcodeDetector.getSupportedFormats()).includes('qr_code')) {
        const d = new BarcodeDetector({ formats: ['qr_code'] });
        return async src => ((await d.detect(src))[0] || {}).rawValue || null;
      }
    } catch { /* use the bundled reader */ }
  }
  const jsQR = await loadQrLib();
  const cv = document.createElement('canvas'), ctx = cv.getContext('2d', { willReadFrequently: true });
  return async src => {
    const w = src.videoWidth || src.width, ht = src.videoHeight || src.height;
    if (!w || !ht) return null;
    const k = Math.min(1, 900 / Math.max(w, ht));
    cv.width = Math.round(w * k); cv.height = Math.round(ht * k);
    ctx.drawImage(src, 0, 0, cv.width, cv.height);
    const img = ctx.getImageData(0, 0, cv.width, cv.height);
    return (jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' }) || {}).data || null;
  };
}
function scanQr() {
  let stream = null, stopped = false;
  const stop = () => { stopped = true; if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; };
  const back = () => { stop(); enterRef(); };
  const video = h('video', { playsinline: '', muted: '', autoplay: '', 'aria-label': 'Camera view' });
  const view = h('div', { class: 'sw-scan' }, video, h('span', { class: 'frame', 'aria-hidden': 'true' }));
  const out = h('div');
  const showErr = text => put(out, errorBox(text));
  const photo = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'sw-file', id: 'qr-photo',
    onchange: async () => {
      const file = photo.files && photo.files[0]; if (!file) return;
      put(out, statusBox('Reading the QR code…'));
      try {
        const decode = await qrDecoder();
        const bmp = await createImageBitmap(file);
        const text = await decode(bmp);
        if (!text) return showErr('No QR code found in that photo. Hold the notice flat, fill the frame with the code and try again.');
        const problem = useQr(text); if (problem) showErr(problem); else stop();
      } catch (e) { showErr(e.message || 'The photo could not be read.'); }
      photo.value = '';
    } });
  screen({ back, title: 'Scan QR', body: [
    h('h1', {}, 'Scan the QR on your notice'),
    h('p', { class: 'lead' }, 'Point the camera at the square code on your payment notice. It fills in the agency, payment type and reference.'),
    view, out,
    h('label', { class: 'btn', for: 'qr-photo' }, lucide('image'), 'Take a photo of the QR instead'), photo,
    h('button', { class: 'btn ghost', type: 'button', onclick: back }, 'Type the reference instead'),
  ] });
  (async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.isSecureContext) {
      view.classList.add('off');
      return put(out, h('div', { class: 'sw-status' }, lucide('camera'), 'The live camera needs a secure (https) address. Take a photo of the QR instead, or type the reference.'));
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      if (stopped) return stop();
      video.srcObject = stream; await video.play();
    } catch (e) {
      view.classList.add('off');
      return put(out, h('div', { class: 'sw-status' }, lucide('camera'), e && e.name === 'NotAllowedError'
        ? 'Camera access was not allowed. Take a photo of the QR instead, or type the reference.'
        : 'No camera is available. Take a photo of the QR instead, or type the reference.'));
    }
    let decode;
    try { decode = await qrDecoder(); } catch (e) { return showErr(e.message); }
    let lastBad = '';
    const tick = async () => {
      if (stopped || !document.body.contains(video)) return stop();
      try {
        const text = video.readyState >= 2 ? await decode(video) : null;
        if (text && text !== lastBad) {
          const problem = useQr(text);
          if (!problem) return stop();
          lastBad = text; showErr(problem);
        }
      } catch { /* keep scanning */ }
      setTimeout(tick, 200);
    };
    tick();
  })();
}

// Step 3: check the bill the hub returned, then confirm and pay.
// The bill's transfer is held at the switch until "Confirm and pay". Leaving the bill without paying declines it.
function releaseBill() {
  const b = C.bill;
  if (!b || !b.holdId || b.released) return;
  b.released = true;
  const body = JSON.stringify({ holdId: b.holdId, msisdn: C.account && C.account.msisdn });
  if (navigator.sendBeacon) navigator.sendBeacon('/api/citizen/release', new Blob([body], { type: 'application/json' }));
  else fetch('/api/citizen/release', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {});
}
window.addEventListener('pagehide', releaseBill);

function confirmBill() {
  const b = C.bill;
  const fixed = b.feeMode === 'FIXED';
  const amount = h('input', { value: b.amountDue, inputmode: 'decimal', disabled: true, 'aria-label': 'Amount to pay' });
  const tamper = h('input', { type: 'checkbox', onchange: () => { amount.disabled = !tamper.checked; } });
  const out = h('div');
  const payBtn = h('button', { class: 'btn primary', type: 'button' }, 'Confirm and pay');
  const pay = async () => {
    busy(payBtn, 'Paying…');
    put(out, statusBox('Sending payment through Pay Na-Na…'));
    try {
      const holdId = b.released ? undefined : b.holdId;
      b.released = true;   // the held transfer is used by this payment (or replaced by one fresh transfer), never twice
      const r = await api('POST', '/api/citizen/pay', { msisdn: C.account.msisdn, alias: b.alias, reference: b.reference, amount: amount.value,
        currency: b.currency, paymentType: b.paymentType, holdId });
      receipt(r);
    } catch (err) {
      put(payBtn, payBtn.dataset.label); payBtn.disabled = true;   // stays off until "Try again"
      put(out, errorBox(err.body?.message || err.message, [
        err.body?.errorCode ? `Support code: ${err.body.appCode || err.body.errorCode}` : null,
        'You have not been charged. Your reference is still unpaid.'],
      () => { put(out); unbusy(payBtn); payBtn.focus(); },
      { alias: b.alias, reference: b.reference, transferId: err.body?.transferId, back: () => enterRef() }));
      out.scrollIntoView({ block: 'end' });
    }
  };
  payBtn.onclick = pay;
  const agency = cleanName(b.agencyName);
  const leave = () => { releaseBill(); enterRef(); };
  screen({ back: leave, title: 'Pay government', body: [
    steps(3), h('h1', {}, 'Check and confirm'),
    h('section', { class: 'sw-bill', 'aria-label': 'Bill' },
      h('div', { class: 'head' },
        h('div', { class: 'payee' }, h('span', { class: 'ic' }, lucide(typeIcon(b.paymentType || C.type))),
          h('span', { class: 'tx' }, h('small', {}, 'Paying'), h('b', {}, agency))),
        h('div', { class: 'big' }, cash(b.currency, b.amountDue))),
      h('dl', { class: 'sw-rows' },
        h('div', {}, h('dt', {}, 'Name'), h('dd', {}, b.taxpayerName)),
        h('div', {}, h('dt', {}, 'Payment type'), h('dd', {}, typeName(b.paymentType || C.type))),
        h('div', {}, h('dt', {}, 'Service'), h('dd', {}, b.serviceName)),
        h('div', {}, h('dt', {}, 'Agency'), h('dd', {}, agency)),
        h('div', {}, h('dt', {}, 'Reference'), h('dd', { class: 'mono' }, b.reference)),
        h('div', {}, h('dt', {}, 'Fee'), h('dd', {}, `${b.currency} 0.00`)))),
    h('div', { class: 'sw-actions' }, payBtn, h('button', { class: 'btn ghost', type: 'button', onclick: leave }, 'Cancel')),
    out,
    h('details', { class: 'sw-test' }, h('summary', {}, 'Test options'),
      h('label', {}, tamper, `Test only: let me change the amount${fixed ? ' (this is a fixed fee)' : ''}`), amount),
  ] });
}

// Success and receipt. "again" opens a saved receipt from the home screen.
function successIcon() {
  const svg = lucide('circleCheck');
  return h('div', { class: 'sw-tick', 'aria-hidden': 'true' }, svg);
}
function receipt(r, again) {
  const x = r.receipt;
  if (x && !again) remember(x, r.transferId);
  const agency = x ? cleanName(x.agency_name) : '';
  const tid = String((x && x.transfer_id) || r.transferId || '');
  const copyBtn = h('button', { class: 'sw-copy', type: 'button', 'aria-label': 'Copy transfer ID', title: 'Copy transfer ID' }, lucide('copy'));
  copyBtn.onclick = async () => {
    try { await navigator.clipboard.writeText(tid); } catch {
      const t = h('textarea', {}, tid); document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove();
    }
    copyBtn.classList.add('done'); put(copyBtn, lucide('check')); copyBtn.setAttribute('aria-label', 'Transfer ID copied');
    setTimeout(() => { copyBtn.classList.remove('done'); put(copyBtn, lucide('copy')); copyBtn.setAttribute('aria-label', 'Copy transfer ID'); }, 1800);
  };
  const row = (k, v, cls) => h('div', {}, h('dt', {}, k), h('dd', { class: cls || null }, v));
  const help = h('p', { class: 'sw-help', hidden: true });
  const verifyBox = h('div', { class: 'sw-verify', hidden: true });   // QR to check the receipt (RECEIPT_VERIFY_ENABLED)
  screen({ title: again ? 'Receipt' : null, back: again ? home : null, body: [
    h('p', { class: 'sw-print-title' }, `${BRAND} · Government payment receipt`),
    x ? h('div', { class: 'sw-done' }, again ? null : successIcon(),
      h('h1', {}, again ? 'Payment receipt' : 'Payment successful'),
      h('div', { class: 'big' }, cash(x.currency, x.amount)),
      h('p', { class: 'to' }, 'Paid to ', h('b', {}, agency)))
      : h('div', { class: 'sw-done' }, successIcon(), h('h1', {}, 'Payment successful')),
    x ? h('section', { class: 'sw-bill sw-receipt', 'aria-label': 'Receipt' },
      h('div', { class: 'head' }, h('b', {}, lucide('receipt'), 'Receipt'), h('small', {}, when(x.issued_at))),
      h('dl', { class: 'sw-rows' },
        row('Receipt no.', x.receipt_no, 'mono'),
        row('Paid to', agency),
        x.payment_type ? row('Payment type', typeName(x.payment_type)) : null,
        row('Service', x.service_name),
        row('Reference', x.reference, 'mono'),
        row('Taxpayer', x.taxpayer_name),
        row('Amount', cash(x.currency, x.amount)),
        row('Date', when(x.issued_at)),
        h('div', {}, h('dt', {}, 'Transfer ID'), h('dd', { class: 'mono' }, h('span', { title: tid }, `${tid.slice(0, 8)}...`), copyBtn))))
      : h('div', { class: 'sw-status' }, lucide('receipt'), `Payment committed (transfer ${r.transferId}). Your receipt will appear shortly.`),
    verifyBox,
    help,
    h('div', { class: 'sw-actions btn-row' },
      x ? h('button', { class: 'btn', type: 'button', onclick: () => officialReceipt(tid) }, lucide('download'), 'Download receipt') : null,
      h('button', { class: 'btn primary', type: 'button', onclick: again ? home : startOrError }, 'Done')),
    x ? h('button', { class: 'btn ghost sw-report', type: 'button', onclick: () => reportProblem({ reference: x.reference, transferId: tid,
      back: () => receipt(r, true) }) }, lucide('flag'), 'Report a problem with this payment') : null,
  ] });
  // Receipt verification: a QR that opens the public check page for this receipt number.
  if (x) api('GET', '/api/verify/config').then(c => {
    if (!c || !c.enabled) return;
    const url = `/verify/${encodeURIComponent(x.receipt_no)}`;
    put(verifyBox, h('img', { src: `/api/verify/${encodeURIComponent(x.receipt_no)}/qr.png`, alt: `QR code to verify receipt ${x.receipt_no}`, width: 96, height: 96 }),
      h('div', {}, h('b', {}, 'Check this receipt'), h('small', {}, 'Anyone can scan this code to confirm GoPay issued this receipt. No personal details are shown.'),
        h('a', { href: url, target: '_blank', rel: 'noopener' }, 'Open the check page')));
    verifyBox.hidden = false;
  }).catch(() => {});
  // Support contacts set by the agency, shown on the receipt.
  if (x) api('GET', `/api/citizen/support?reference=${encodeURIComponent(x.reference)}`).then(s => {
    if (!s || (!s.supportPhone && !s.supportEmail)) return;
    put(help, lucide('headset'), h('span', {}, 'Need help? ', [s.supportPhone && `Call ${s.supportPhone}`, s.supportEmail && `email ${s.supportEmail}`].filter(Boolean).join(' or ')));
    help.hidden = false;
  }).catch(() => {});
}

startOrError();
