// Public receipt check: /verify/<receipt number>. Built with textContent only: nothing from the address is run as HTML.
(function () {
  const card = document.getElementById('card');
  const no = decodeURIComponent(location.pathname.split('/').pop() || '').slice(0, 40);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const icon = paths => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    for (const d of paths) { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); s.appendChild(p); }
    return s;
  };
  // Lucide circle-check and circle-x
  const CHECK = ['M21.801 10A10 10 0 1 1 17 3.335', 'm9 11 3 3L22 4'];
  const CROSS = ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'm15 9-6 6', 'm9 9 6 6'];
  const money = (cur, v) => `${cur} ${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const date = d => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    timeZone: window.APP_TZ || 'Africa/Monrovia' });

  function head(ok, title) {
    const s = el('div', `state ${ok ? 'ok' : 'bad'}`);
    const ic = el('span', 'ic'); ic.appendChild(icon(ok ? CHECK : CROSS));
    s.append(ic, el('h1', null, title), el('p', 'no', no));
    return s;
  }
  function show(r, status) {
    card.textContent = '';
    if (status === 200 && r && r.valid) {
      card.appendChild(head(true, 'Valid receipt'));
      card.appendChild(el('p', 'big', money(r.currency, r.amount)));
      const dl = el('dl');
      for (const [k, v, cls] of [['Receipt', r.kind], ['Paid to', r.agency], ['Service', r.service], ['Date', date(r.date)],
        ['Reference', r.reference, 'mono'], ['Transfer ID', r.transferId, 'mono']]) {
        const row = el('div'); row.append(el('dt', null, k), el('dd', cls || null, v)); dl.appendChild(row);
      }
      card.appendChild(dl);
      card.appendChild(el('p', 'note', 'GoPay issued this receipt after the payment was completed on the national switch. Check that the amount and reference match the paper or screen you were shown.'));
    } else if (status === 429) {
      card.appendChild(head(false, 'Too many checks'));
      card.appendChild(el('p', 'note', 'Please wait a minute and try again.'));
    } else {
      card.appendChild(head(false, 'Receipt not found'));
      card.appendChild(el('p', 'note', 'GoPay has no receipt with this number. Check the number, or ask the person who showed it to you to pay again. If you think this is wrong, contact the agency.'));
    }
  }
  fetch(`/api/verify/${encodeURIComponent(no)}`).then(async r => show(await r.json().catch(() => null), r.status))
    .catch(() => { card.textContent = ''; card.appendChild(el('p', 'note', 'No connection. Try again.')); });
})();
