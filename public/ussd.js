// The basic-phone screen around the USSD session in ussd-core.js: keypad, display, SIM choice and the 180 s timer.
// With BASIC_PHONE_REALISM_ENABLED (on by default) the keypad types like a real basic phone (keypad-core.js: delete and
// hold-to-clear, text modes, multi-tap letters, symbols) and the status bar shows the SIM's operator, signal and network.
(function () {
  const $ = id => document.getElementById(id);
  const text = $('text'), line = $('line'), timerEl = $('timer'), softL = $('softL'), softR = $('softR'), modeEl = $('mode');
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
  let net = null;   // network settings; null = realism off (the keypad works as before)
  let session = null, typed = '', mask = false, busy = false, deadline = 0, tick = null, screenText = '', inputOn = true;
  const E = Keypad.Entry();

  // ---------- Realism (keypad-core.js) ----------
  function paint() {
    if (!net) return;
    const v = E.view();
    typed = v.text;
    if (v.symbols) Keypad.paintSymbols(text, v, 'u-sym'); else if (text.textContent !== screenText) text.textContent = screenText;
    if (!inputOn) line.textContent = ''; else Keypad.paintLine(line, v, mask);
    modeEl.hidden = !v.mode; modeEl.textContent = v.mode || '';
    softL.textContent = session ? (inputOn ? 'Send' : 'OK') : 'Call';
    softR.textContent = v.symbols || v.text ? 'Back' : (session ? 'Back' : '');
  }
  // The letter being chosen stops being underlined after the pause.
  let settleTimer = null;
  function paintSoon() { paint(); clearTimeout(settleTimer); settleTimer = setTimeout(paint, Keypad.TAP_MS + 20); }
  function realKey(k) {
    if (busy || !cfg.enabled) return;
    if (!session && !inputOn) idle();
    E.press(k); paintSoon();
  }
  function realBack() {
    if (busy) return;
    if (E.symbolsOpen || E.text) { E.del(); return paint(); }
    if (session) return end();   // empty field: back a screen (closes the USSD session)
  }
  function realClearAll() { if (!busy) { E.clear(); paint(); } }
  function statusBar() {
    if (!net) return;
    const el = $('net');
    el.textContent = '';
    el.appendChild(Keypad.netBar(document, { operator: Keypad.operatorFor(net, msisdn()), type: net.basic, level: Keypad.bars() }));
  }

  function render(scrText, opts = {}) {
    screenText = scrText;
    text.textContent = scrText;
    mask = !!opts.mask;
    inputOn = opts.input !== false;
    if (net) { E.setKind(Keypad.kindFor(session, opts)); return paint(); }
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
    session = null;
    render(scr.text, { input: false });
  }
  function msisdn() { return $('sim').value; }

  async function send() {
    if (busy || !cfg.enabled) return;
    if (net && E.symbolsOpen) { E.pickSymbol(); return paint(); }
    if (net && !session && !inputOn) return idle();
    const value = net ? E.text : typed;
    typed = ''; if (net) E.clear();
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
    if (net) return realKey(k);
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
    if (net) { E.del(); return paint(); }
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
  // C: one character per press; held for 0.8 s it clears the whole entry (realism). Before: one character per click.
  $('clear').addEventListener('click', () => { if (!net) clearKey(); });
  Keypad.holdKey($('clear'), { tap: () => { if (net) clearKey(); }, hold: () => { if (net) realClearAll(); } });
  softL.addEventListener('click', () => { if (net) send(); });
  softR.addEventListener('click', () => { if (net) realBack(); });
  document.addEventListener('keydown', e => {
    if (e.target.tagName === 'SELECT') return;
    if (net && E.symbolsOpen && /^Arrow(Down|Right|Up|Left)$/.test(e.key)) {
      E.moveSymbol(e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1); paint(); e.preventDefault(); return;
    }
    if (net) {
      // A digit typed on a real keyboard (laptop or the phone's own) in the reference field is that digit, not a multi-tap letter.
      if (/^[0-9]$/.test(e.key) && E.kind === 'text' && !E.symbolsOpen && !busy && cfg.enabled) { E.typeChar(e.key); paint(); e.preventDefault(); return; }
      if (/^[0-9*#]$/.test(e.key)) { realKey(e.key); e.preventDefault(); return; }
      if (/^[A-Za-z\-/.@_+,:?]$/.test(e.key) && E.kind === 'text') { E.typeChar(e.key); paint(); e.preventDefault(); return; }
    } else if (/^[0-9*#]$/.test(e.key) || (!mask && /^[A-Za-z-]$/.test(e.key))) { press(e.key.toUpperCase()); e.preventDefault(); return; }
    if (e.key === 'Enter') { send(); e.preventDefault(); }
    else if (e.key === 'Escape') { end(); e.preventDefault(); }
    else if (e.key === 'Backspace') { clearKey(); e.preventDefault(); }
  });
  // Changing the SIM ends a running session.
  $('sim').addEventListener('change', () => { statusBar(); if (session) end(); else idle(); });
  window.addEventListener('pagehide', () => { if (session) session.hangup(); });

  // Time in the app's time zone (APP_TIMEZONE).
  const clockText = () => new Intl.DateTimeFormat('en-GB', { timeZone: window.APP_TZ || 'Africa/Monrovia', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
  const clock = () => { $('clock').textContent = clockText(); };
  clock(); setInterval(clock, 10000);

  (async () => {
    const [c, a, n] = await Promise.all([api('GET', '/api/ussd/config'), api('GET', '/api/citizen/accounts'), api('GET', '/api/ussd/networks')]);
    if (c.status === 200) cfg = c.body;
    if (n.status === 200 && n.body && n.body.enabled) net = n.body;
    for (const acct of (a.body || [])) {
      const o = document.createElement('option');
      o.value = acct.msisdn; o.textContent = acct.name ? `${acct.msisdn} (${acct.name})` : acct.msisdn;
      $('sim').appendChild(o);
    }
    // A link with ?msisdn= (Demo devices) chooses that SIM, when it is one of the demo wallets.
    const want = new URLSearchParams(location.search).get('msisdn');
    if (want && [...$('sim').options].some(o => o.value === want)) $('sim').value = want;
    document.querySelectorAll('.u-code').forEach(e => { e.textContent = cfg.shortCode; });
    if (net) {
      softL.textContent = 'Call';
      $('letters-help').textContent = 'Letters in a reference: # changes 123, abc, Abc, ABC (shown on the screen); press a key quickly several times (2 for A, B, C); * opens symbols such as the dash. C deletes one character; hold it to clear.';
      statusBar(); setInterval(statusBar, 4000);
    }
    if (!cfg.enabled) { $('off').hidden = false; render('USSD is\nswitched off', { input: false }); return; }
    idle();
    // Live (MOBILE_DEVICE_MODE): this phone remembers its number, and shows as connected on the Demo devices page.
    const d = window.GoPayLive ? await api('GET', '/api/device/config') : null;
    if (d && d.status === 200 && d.body && d.body.live) {
      const KEEP = 'gopay.ussd.sim';
      let kept = null; try { kept = localStorage.getItem(KEEP); } catch { /* blocked */ }
      if (!want && kept && [...$('sim').options].some(o => o.value === kept)) { $('sim').value = kept; statusBar(); }
      const live = window.GoPayLive.connect(() => `/api/live/phone?${new URLSearchParams({ msisdn: msisdn(), kind: 'ussd' })}`, {});
      const keep = () => { try { localStorage.setItem(KEEP, msisdn()); } catch { /* blocked */ } };
      keep();
      $('sim').addEventListener('change', () => { keep(); live.reconnect(); });
    }
  })();
})();
