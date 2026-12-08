// The basic-phone screen around the USSD session in ussd-core.js: keypad, display, SIM choice and the 180 s timer.
(function () {
  const $ = id => document.getElementById(id);
  const text = $('text'), line = $('line'), timerEl = $('timer'), softR = $('softR');
  const KEYS = [['1', '-'], ['2', 'abc'], ['3', 'def'], ['4', 'ghi'], ['5', 'jkl'], ['6', 'mno'], ['7', 'pqrs'], ['8', 'tuv'], ['9', 'wxyz'], ['*', ''], ['0', '+'], ['#', '']];
  const RECEIPTS = 'gopay.ussd.last';
  const store = {
    get: m => { try { return JSON.parse(localStorage.getItem(RECEIPTS) || '{}')[m] || null; } catch { return null; } },
    set: (m, tid) => { try { const all = JSON.parse(localStorage.getItem(RECEIPTS) || '{}'); all[m] = tid; localStorage.setItem(RECEIPTS, JSON.stringify(all)); } catch { /* storage blocked */ } },
  };
  const api = async (method, url, body) => {
    try {
      const r = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
      let b = null; try { b = await r.json(); } catch { /* empty */ }
      return { status: r.status, body: b };
    } catch { return { status: 0, body: { message: 'No network. Try again.' } }; }
  };

  let cfg = { enabled: false, shortCode: '*227#', sessionSeconds: 180, demoPin: true };
  let session = null, typed = '', mask = false, busy = false, deadline = 0, tick = null;

  function render(screenText, opts = {}) {
    text.textContent = screenText;
    mask = !!opts.mask;
    line.textContent = opts.input === false ? '' : (mask ? '*'.repeat(typed.length) : typed) + '_';
    softR.textContent = session ? 'Send' : 'Call';
  }
  function idle(message) {
    session = null; typed = ''; stopTimer();
    render(message || `Dial ${cfg.shortCode}\nthen press Send`);
  }
  function stopTimer() { clearInterval(tick); tick = null; timerEl.textContent = ''; }
  function startTimer() {
    deadline = Date.now() + cfg.sessionSeconds * 1000;
    stopTimer();
    tick = setInterval(async () => {
      const left = Math.max(0, Math.round((deadline - Date.now()) / 1000));
      timerEl.textContent = `USSD session: ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`;
      if (left === 0 && session) { const s = session; stopTimer(); finish(await s.timeout()); }
    }, 250);
  }
  // A finished session stays on screen until the next key press, like a real phone.
  function finish(scr) {
    if (!scr) return;
    stopTimer(); typed = '';
    render(scr.text, { input: false });
    session = null;
  }
  function msisdn() { return $('sim').value; }

  async function send() {
    if (busy || !cfg.enabled) return;
    const value = typed;
    typed = '';
    busy = true;
    line.textContent = '';
    text.textContent = session ? 'Please wait...' : 'USSD code running...';
    try {
      if (!session) {
        session = Ussd.Session({ api, msisdn: msisdn(), shortCode: cfg.shortCode, demoPin: cfg.demoPin, payCodes: !!cfg.payCodes, officialReceipt: !!cfg.officialReceipt, store });
        startTimer();
      }
      const scr = await session.input(value);
      if (scr.done) finish(scr);
      else render(scr.text, scr);
    } finally { busy = false; }
  }
  async function end() {
    if (busy) return;
    if (session) { const s = session; busy = true; try { finish(await s.hangup()); } finally { busy = false; } }
    else idle();
  }
  function press(k) {
    if (busy || !cfg.enabled) return;
    if (!session && line.textContent === '') idle();   // first key after a finished session clears the screen
    if (typed.length >= 40) return;
    typed += k;
    line.textContent = (mask ? '*'.repeat(typed.length) : typed) + '_';
  }
  // Keypad multi-tap, like a basic phone: quick repeated presses cycle 2 -> A -> B -> C, and 1 -> dash.
  // Not on the PIN screen, where every press is a digit.
  let lastKey = null, lastAt = 0, cycle = 0;
  function tap(k, letters) {
    const now = Date.now();
    if (!mask && letters && k === lastKey && now - lastAt < 900 && typed.length) {
      const opts = [k, ...letters.toUpperCase()];
      cycle = (cycle + 1) % opts.length;
      typed = typed.slice(0, -1) + opts[cycle];
      line.textContent = typed + '_';
    } else { cycle = 0; press(k); }
    lastKey = k; lastAt = now;
  }
  function clearKey() {
    if (busy) return;
    typed = typed.slice(0, -1);
    line.textContent = (mask ? '*'.repeat(typed.length) : typed) + '_';
  }

  // Keypad
  const pad = $('pad');
  for (const [k, letters] of KEYS) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'u-key'; b.setAttribute('aria-label', k);
    b.innerHTML = `<b>${k}</b><small>${letters}</small>`;
    b.addEventListener('click', () => tap(k, letters));
    pad.appendChild(b);
  }
  $('send').addEventListener('click', send);
  $('end').addEventListener('click', end);
  $('clear').addEventListener('click', clearKey);
  document.addEventListener('keydown', e => {
    if (e.target.tagName === 'SELECT') return;
    if (/^[0-9*#]$/.test(e.key) || (!mask && /^[A-Za-z-]$/.test(e.key))) { press(e.key.toUpperCase()); e.preventDefault(); }
    else if (e.key === 'Enter') { send(); e.preventDefault(); }
    else if (e.key === 'Escape') { end(); e.preventDefault(); }
    else if (e.key === 'Backspace') { clearKey(); e.preventDefault(); }
  });
  // Changing the SIM ends a running session.
  $('sim').addEventListener('change', () => { if (session) end(); else idle(); });
  window.addEventListener('pagehide', () => { if (session) session.hangup(); });

  const clock = () => { $('clock').textContent = new Date().toTimeString().slice(0, 5); };
  clock(); setInterval(clock, 10000);

  (async () => {
    const [c, a] = await Promise.all([api('GET', '/api/ussd/config'), api('GET', '/api/citizen/accounts')]);
    if (c.status === 200) cfg = c.body;
    for (const acct of (a.body || [])) {
      const o = document.createElement('option');
      o.value = acct.msisdn; o.textContent = acct.name ? `${acct.msisdn} (${acct.name})` : acct.msisdn;
      $('sim').appendChild(o);
    }
    document.querySelectorAll('.u-code').forEach(e => { e.textContent = cfg.shortCode; });
    if (!cfg.enabled) { $('off').hidden = false; render('USSD is\nswitched off', { input: false }); return; }
    idle();
  })();
})();
