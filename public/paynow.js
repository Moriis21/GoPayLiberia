// Pay now page: /p/<pay code>, linked from the bill SMS and email. Shows the bill (no name, phone or email) and opens
// the wallet with the bill filled in. Built with textContent only.
(function () {
  const card = document.getElementById('card');
  const code = (location.pathname.split('/').pop() || '').replace(/\D/g, '').slice(0, 6);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const icon = paths => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    for (const d of paths) { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); s.appendChild(p); }
    return s;
  };
  // Lucide receipt, circle-check and circle-x
  const RECEIPT = ['M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z', 'M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8', 'M12 17.5v-11'];
  const CHECK = ['M21.801 10A10 10 0 1 1 17 3.335', 'm9 11 3 3L22 4'];
  const CROSS = ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'm15 9-6 6', 'm9 9 6 6'];
  const money = (cur, v) => `${cur} ${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const day = d => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

  function head(cls, paths, title, sub) {
    const s = el('div', `state ${cls}`);
    const ic = el('span', 'ic'); ic.appendChild(icon(paths));
    s.append(ic, el('h1', null, title), el('p', 'no', sub));
    return s;
  }
  function rows(list) {
    const dl = el('dl');
    for (const [k, v, cls] of list) { if (v == null) continue; const r = el('div'); r.append(el('dt', null, k), el('dd', cls || null, v)); dl.appendChild(r); }
    return dl;
  }
  function show(r, status) {
    card.textContent = '';
    if (status !== 200 || !r) {
      card.appendChild(head('bad', CROSS, status === 429 ? 'Too many tries' : 'Pay code not found', `Pay code ${code || '-'}`));
      card.appendChild(el('p', 'note', status === 429 ? 'Please wait a minute and try again.' : 'Check the code in your SMS or email, or pay with the reference on your notice.'));
      return;
    }
    const details = rows([['Paid to', r.agency], ['Service', r.service], ['Due date', r.dueDate ? day(r.dueDate) : null], ['Reference', r.reference, 'mono'], ['Pay code', r.code, 'mono']]);
    if (r.status === 'PAID') {
      card.append(head('ok-paid', CHECK, 'Already paid', r.reference), el('p', 'big', money(r.currency, r.amount)), details,
        el('p', 'note', 'Nothing to pay. Your receipt was sent when the payment was received.'));
      return;
    }
    if (r.status !== 'UNPAID') {
      card.append(head('bad', CROSS, 'This bill cannot be paid', r.reference), details, el('p', 'note', 'Contact the agency for help.'));
      return;
    }
    card.append(head('due', RECEIPT, 'Government bill', r.reference), el('p', 'big', money(r.currency, r.amount)), details);
    const pay = el('a', 'btn', 'Pay now with Sapo Wallet');
    pay.href = `/citizen.html?code=${encodeURIComponent(r.code)}`;
    card.appendChild(pay);
    const alt = el('div', 'alt');
    alt.append('Any other bank or mobile wallet: choose Pay government and type the reference ', el('b', null, r.reference), '.');
    if (r.ussd) { alt.append(el('br'), 'No smartphone? Dial ', el('b', null, r.ussd), ' and confirm with your wallet PIN.'); }
    card.appendChild(alt);
    card.appendChild(el('p', 'note', 'You check the amount in your wallet before anything is paid. Sapo Wallet is the demo wallet; in production this button opens the citizen\'s own wallet app.'));
  }
  fetch(`/api/paycode/${encodeURIComponent(code)}`).then(async r => show(await r.json().catch(() => null), r.status))
    .catch(() => { card.textContent = ''; card.appendChild(el('p', 'note', 'No connection. Try again.')); });
})();
