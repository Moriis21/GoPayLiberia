/* global h, put, api, msg, amt, fmtDate */
// Payer DFSP simulator app: the citizen's own wallet paying a government fee through IIPS.
const app = document.getElementById('app');
const C = { account: null, accounts: [], billers: [], type: null, bill: null };

const bar = () => h('div', { class: 'bar' }, h('span', { class: 't' }, 'MyWallet'),
  C.account ? h('span', { class: 'bal' }, C.account.name || C.account.msisdn, h('br'),
    C.account.balance ? Object.entries(C.account.balance).map(([c, v]) => `${c} ${amt(v)}`).join(' · ') : '') : null);
const screen = (...c) => put(app, bar(), h('div', { class: 'pad' }, ...c));

async function start() {
  [C.accounts, C.billers] = await Promise.all([api('GET', '/api/citizen/accounts'), api('GET', '/api/citizen/billers')]);
  if (C.account) C.account = C.accounts.find(a => a.msisdn === C.account.msisdn) || C.account;
  if (!C.account) return chooseAccount();
  home();
}

function chooseAccount() {
  const sel = h('select', {}, C.accounts.map(a => h('option', { value: a.msisdn }, `${a.name || ''} ${a.msisdn}`)));
  screen(h('h1', {}, 'Sign in to your wallet'), h('p', { class: 'sub' }, 'Demo: choose a test wallet at the citizen’s DFSP.'),
    sel, h('button', { class: 'big go', onclick: () => { C.account = C.accounts.find(a => a.msisdn === sel.value); home(); } }, 'Continue'));
}

function home() {
  screen(h('h1', {}, 'What would you like to do?'),
    h('button', { class: 'big go', onclick: chooseType }, 'Pay government'),
    h('button', { class: 'big', onclick: () => { C.account = null; chooseAccount(); } }, 'Switch wallet'));
}

function chooseType() {
  const types = [...new Set(C.billers.map(b => b.payment_type))];
  screen(h('div', { class: 'steps' }, 'Pay government · step 1 of 3'), h('h1', {}, 'Choose payment type'),
    h('div', { class: 'choice' }, types.map(t => h('button', { onclick: () => { C.type = t; enterRef(); } },
      t === 'DOMESTIC' ? 'Domestic fees and licences' : 'Customs duty'))),
    h('button', { class: 'big', onclick: home }, 'Back'));
}

function enterRef(error) {
  const billers = C.billers.filter(b => b.payment_type === C.type);
  const biller = h('select', {}, billers.map(b => h('option', { value: b.alias }, b.agency_name)));
  const ref = h('input', { placeholder: 'e.g. LRA-D-0001', autocapitalize: 'characters', style: 'font-size:18px;padding:12px' });
  const out = h('div');
  if (error) out.appendChild(msg('err', error));
  const go = async e => {
    e.preventDefault();
    put(out, msg('info', 'Checking the reference…'));
    try {
      C.bill = await api('POST', '/api/citizen/lookup', { alias: biller.value, reference: ref.value });
      confirm();
    } catch (err) { put(out, msg('err', err.body?.message || err.message)); }
  };
  screen(h('div', { class: 'steps' }, `Pay government · ${C.type === 'DOMESTIC' ? 'domestic' : 'customs'} · step 2 of 3`),
    h('h1', {}, 'Enter your payment reference'), h('p', { class: 'sub' }, 'It is printed on your assessment or payment notice.'),
    h('form', { onsubmit: go }, billers.length > 1 ? [h('label', {}, 'Government agency'), biller] : null,
      h('label', {}, 'Payment reference'), ref, h('button', { class: 'big go', type: 'submit' }, 'Find my bill')), out,
    h('button', { class: 'big', onclick: chooseType }, 'Back'));
}

function confirm() {
  const b = C.bill;
  const fixed = b.feeMode === 'FIXED';
  const amount = h('input', { value: b.amountDue, inputmode: 'decimal', disabled: true, style: 'font-size:18px' });
  const tamper = h('input', { type: 'checkbox', onchange: () => { amount.disabled = !tamper.checked; } });
  const out = h('div');
  const pay = async btn => {
    btn.disabled = true;
    put(out, msg('info', 'Sending payment through Pay Na-Na…'));
    try {
      const r = await api('POST', '/api/citizen/pay', { msisdn: C.account.msisdn, alias: b.alias, reference: b.reference, amount: amount.value,
        currency: b.currency, paymentType: b.paymentType });
      receipt(r);
    } catch (err) {
      btn.disabled = false;
      put(out, msg('err', err.body?.message || err.message),
        err.body?.errorCode ? h('p', { class: 'small muted' }, `Support code: ${err.body.appCode || err.body.errorCode}`) : null,
        h('p', { class: 'small muted' }, 'You have not been charged. Your reference is still unpaid.'));
    }
  };
  const payBtn = h('button', { class: 'big go' }, `Pay ${b.currency} ${amt(b.amountDue)}`);
  payBtn.onclick = () => pay(payBtn);
  screen(h('div', { class: 'steps' }, 'Pay government · step 3 of 3'), h('h1', {}, 'Check and confirm'),
    h('div', { class: 'bill' },
      h('div', { class: 'small muted' }, b.agencyName), h('div', {}, h('strong', {}, b.serviceName)),
      h('div', { class: 'amt' }, `${b.currency} ${amt(b.amountDue)}`),
      h('dl', { class: 'kv' }, h('dt', {}, 'Reference'), h('dd', { class: 'mono' }, b.reference), h('dt', {}, 'Taxpayer'), h('dd', {}, b.taxpayerName),
        h('dt', {}, 'Payment type'), h('dd', {}, b.paymentType === 'CUSTOMS' ? 'Customs' : 'Domestic'), h('dt', {}, 'Fees to you'), h('dd', {}, `${b.currency} 0.00`)),
      h('label', {}, 'Amount to pay'), amount),
    payBtn, out, h('button', { class: 'big', onclick: () => enterRef() }, 'Cancel'),
    h('div', { class: 'test' }, h('label', {}, tamper, ` Test only: let me change the amount${fixed ? ' (this is a fixed fee)' : ''}`)));
}

function receipt(r) {
  const x = r.receipt;
  screen(h('div', { class: 'rc' }, h('div', { class: 'tick' }, '✔'), h('h1', {}, 'Payment successful')),
    x ? h('div', { class: 'bill' }, h('dl', { class: 'kv' },
      h('dt', {}, 'Receipt no.'), h('dd', { class: 'mono' }, x.receipt_no), h('dt', {}, 'Paid to'), h('dd', {}, x.agency_name),
      h('dt', {}, 'Service'), h('dd', {}, x.service_name), h('dt', {}, 'Reference'), h('dd', { class: 'mono' }, x.reference),
      h('dt', {}, 'Taxpayer'), h('dd', {}, x.taxpayer_name), h('dt', {}, 'Amount'), h('dd', {}, `${x.currency} ${amt(x.amount)}`),
      h('dt', {}, 'Date and time'), h('dd', {}, fmtDate(x.issued_at)), h('dt', {}, 'Transfer ID'), h('dd', { class: 'mono' }, x.transfer_id)))
      : msg('info', `Payment committed (transfer ${r.transferId}). Your receipt will appear shortly.`),
    h('button', { class: 'big go', onclick: start }, 'Done'));
}

start().catch(e => screen(msg('err', e.message)));
