// "How this payment moves through Mojaloop" (HOW_IT_WORKS_ENABLED): a panel beside the phone at laptop width, full screen
// from the "How it works" button on a phone. Every step comes from GET /api/phone/flow, which reads the app's own records:
// nothing here is animated ahead of what really happened. Grey = not yet, green = done (with its real time), red = refused.
(function () {
  const $ = id => document.getElementById(id);
  const panel = $('how'), btn = $('how-toggle');
  const KEY = 'gopay.phone.how';
  const wide = () => matchMedia('(min-width: 1100px)').matches;
  const tz = window.APP_TZ || 'Africa/Monrovia';
  const time = v => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(v));
  let on = false, timer = null, last = null, sim = null;

  // Boxes of the diagram; the names follow the server mode (live hub, or the simulated one on practice).
  const boxes = mode => mode === 'mock'
    ? [['Citizen phone', 'Sapo Wallet / USSD'], ['citizen-dfsp', "citizen's DFSP (simulated)"], ['Simulated hub', 'Mojaloop: lookup, quotes, ledger'],
      ['agency-dfsp', "agency's DFSP (simulated)"], ['GoPay agency backend', 'bill, amount and fee'], ['Revenue split', 'A / B / hub / DFSP / N'], ['Receipts and SMS', 'citizen and agency']]
    : [['Citizen phone', 'Sapo Wallet / USSD'], ['wallet5', "citizen's DFSP, Pivotal"], ['IIPS hub', 'Mojaloop: account lookup, quoting, central ledger'],
      ['team5 connector', "agency's DFSP"], ['GoPay agency backend', 'bill, amount and fee'], ['Revenue split', 'A / B / hub / DFSP / N'], ['Receipts and SMS', 'citizen and agency']];
  // Which arrows carry the next step (arrow i joins box i and box i+1).
  const ARROWS = { discovery: [0, 1, 2, 3], agreement: [1, 2, 3], confirm: [0], transfer: [0, 1, 2], credit: [3], commit: [1, 2], split: [4], notify: [5] };

  function render(f) {
    const mode = (f && f.mode) || 'pivotal';
    const next = f && f.active ? f.steps.find(s => s.state === 'wait') : null;
    const moving = new Set(next ? ARROWS[next.key] || [] : []);
    const bx = boxes(mode);
    const diagram = h('ol', { class: 'pf-diagram' }, bx.map(([name, sub], i) => [
      h('li', { class: 'pf-box' }, h('b', {}, name), h('small', {}, sub)),
      i < bx.length - 1 ? h('li', { class: `pf-arrow${moving.has(i) ? ' moving' : ''}`, 'aria-hidden': 'true' }, h('i'), h('i'), h('i')) : null]));
    const steps = (f ? f.steps : []).map((s, i) => h('li', { class: `pf-step ${s.state}` },
      h('span', { class: 'pf-num' }, s.state === 'done' ? lucide('check') : s.state === 'fail' ? lucide('close') : String(i + 1)),
      h('div', {},
        h('div', { class: 'pf-head' }, h('b', {}, s.title), h('code', {}, s.call), s.at ? h('time', { datetime: s.at }, time(s.at)) : h('span', { class: 'pf-wait' }, next && next.key === s.key ? 'waiting...' : 'not yet')),
        s.detail ? h('p', {}, s.detail, s.code ? h('span', { class: 'pf-code' }, ` Mojaloop code ${s.code}`) : null) : null)));
    put(panel,
      h('div', { class: 'pf-top' }, h('h2', {}, 'How this payment moves through Mojaloop'),
        h('button', { type: 'button', class: 'pf-close', 'aria-label': 'Close', onclick: () => set(false) }, lucide('close'))),
      h('p', { class: 'pf-sub' }, f && f.reference ? `Payment for ${f.reference}${f.complete ? ': complete' : f.failed ? ': refused' : ''}` : 'Pay a bill on the phone to watch each step light up as it happens.'),
      diagram,
      h('ol', { class: 'pf-steps' }, steps),
      h('p', { class: 'pf-note' }, 'Times come from GoPay\'s own records of this payment (wallet calls, audit log, transfer, split, receipts). Grey steps have not happened yet.'));
  }

  async function poll() {
    clearTimeout(timer);
    if (!on) return;
    sim = $('sim').value;
    let f = null;
    try { const r = await fetch(`/api/phone/flow?msisdn=${encodeURIComponent(sim)}`); if (r.ok) f = await r.json(); } catch { /* offline: keep the last view */ }
    if (f) { const k = JSON.stringify(f); if (k !== last) { last = k; render(f); } }
    timer = setTimeout(poll, f && f.active ? 1500 : 2000);
  }
  function set(v, remember = true) {
    on = v;
    panel.hidden = !v;
    document.body.classList.toggle('pf-open', v && !wide());
    btn.setAttribute('aria-pressed', String(v));
    btn.textContent = wide() ? (v ? 'Hide how it works' : 'Show how it works') : 'How it works';
    if (remember && wide()) { try { localStorage.setItem(KEY, v ? 'on' : 'off'); } catch { /* blocked */ } }
    if (v) { last = null; render(null); poll(); } else clearTimeout(timer);
  }

  fetch('/api/phone/config').then(r => r.json()).then(c => {
    if (!c.enabled || !c.howItWorks) return;
    btn.hidden = false;
    btn.onclick = () => set(!on);
    let saved = null; try { saved = localStorage.getItem(KEY); } catch { /* blocked */ }
    set(wide() && saved !== 'off', false);
    // A new SIM starts a new view; a width change keeps the choice.
    $('sim').addEventListener('change', () => { if (on) { last = null; poll(); } });
    // Live (MOBILE_DEVICE_MODE): the phone page passes on "a payment moved", and the panel reads it at once.
    document.addEventListener('gopay-flow', () => { if (on) poll(); });
    addEventListener('resize', () => { document.body.classList.toggle('pf-open', on && !wide()); btn.textContent = wide() ? (on ? 'Hide how it works' : 'Show how it works') : 'How it works'; });
  }).catch(() => {});
})();
