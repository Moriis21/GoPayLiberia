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
// "5 Dec 2026, 15:41". Liberia keeps UTC all year, so the time is the same as Monrovia time.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function when(v) {
  const d = new Date(v); if (!v || Number.isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}
function greeting() {
  const hr = new Date().getHours();
  return hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
}
const initials = n => String(n || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || 'W';

// Payments made in this browser session (real receipts returned by the app, nothing invented).
const RECENT_KEY = 'sapo.recent';
const recent = () => { try { return JSON.parse(sessionStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; } };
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
function errorBox(message, extra, onRetry) {
  const box = h('div', { class: 'sw-error', role: 'alert' },
    h('div', { class: 'hd' }, lucide('alert'), h('span', {}, message)),
    (extra || []).filter(Boolean).map(t => h('p', {}, t)),
    onRetry ? h('button', { class: 'btn', type: 'button', onclick: onRetry }, lucide('rotateCcw'), 'Try again') : null);
  return box;
}

// ---------- Screens ----------
async function start() {
  [C.accounts, C.billers] = await Promise.all([api('GET', '/api/citizen/accounts'), api('GET', '/api/citizen/billers')]);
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

function home() {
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
function enterRef(error) {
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
    put(out, errorBox(text, null, () => { put(out); ref.removeAttribute('aria-invalid'); ref.focus(); ref.select(); }));
    out.scrollIntoView({ block: 'nearest' });
  };
  if (error) fail(error);
  const go = async e => {
    e.preventDefault();
    busy(submit, 'Checking…');
    put(out, statusBox('Checking the reference…'));
    try {
      C.bill = await api('POST', '/api/citizen/lookup', { alias: biller.alias, reference: ref.value });
      confirmBill();
    } catch (err) { unbusy(submit); fail(err.body?.message || err.message); }
  };
  screen({ back: chooseAgency, title: 'Pay government', body: [
    steps(2), h('h1', {}, 'Enter your payment reference'),
    h('div', { class: 'sw-chip' }, h('span', { class: 'ic' }, lucide(typeIcon(C.type))),
      h('span', { class: 'tx' }, h('b', {}, cleanName(biller.agency_name)), h('small', {}, typeLabel(C.type))),
      h('button', { class: 'btn ghost', type: 'button', onclick: chooseAgency }, 'Change')),
    h('form', { onsubmit: go, novalidate: true },
      h('div', { class: 'sw-field' }, h('label', { for: 'ref' }, 'Payment reference'), ref,
        h('p', { class: 'sw-hint', id: 'ref-hint' }, 'Printed on your assessment or payment notice. Format: ', h('code', {}, example))),
      submit),
    out,
  ] });
  if (!error) ref.focus({ preventScroll: true });
}

// Step 3: check the bill the hub returned, then confirm and pay.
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
      const r = await api('POST', '/api/citizen/pay', { msisdn: C.account.msisdn, alias: b.alias, reference: b.reference, amount: amount.value,
        currency: b.currency, paymentType: b.paymentType });
      receipt(r);
    } catch (err) {
      put(payBtn, payBtn.dataset.label); payBtn.disabled = true;   // stays off until "Try again"
      put(out, errorBox(err.body?.message || err.message, [
        err.body?.errorCode ? `Support code: ${err.body.appCode || err.body.errorCode}` : null,
        'You have not been charged. Your reference is still unpaid.'],
      () => { put(out); unbusy(payBtn); payBtn.focus(); }));
      out.scrollIntoView({ block: 'end' });
    }
  };
  payBtn.onclick = pay;
  const agency = cleanName(b.agencyName);
  screen({ back: () => enterRef(), title: 'Pay government', body: [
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
    h('div', { class: 'sw-actions' }, payBtn, h('button', { class: 'btn ghost', type: 'button', onclick: () => enterRef() }, 'Cancel')),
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
    h('div', { class: 'sw-actions btn-row' },
      x ? h('button', { class: 'btn', type: 'button', onclick: () => window.print() }, lucide('download'), 'Download receipt') : null,
      h('button', { class: 'btn primary', type: 'button', onclick: again ? home : startOrError }, 'Done')),
  ] });
}

startOrError();
