// Phone realism (PHONE_SOUNDS_ENABLED, on unless set to false) for the citizen phone and /ussd.html: our own sounds made
// with Web Audio (message chimes, keypad tones, key clicks), a "Tap to turn on sound" pill, a speaker toggle and a shake
// when a message arrives. Only sound and look: it never changes a key's action, the USSD session or a payment.
(function () {
  const C = window.PhoneRealismCore;
  if (!C) return;
  const TOGGLE = 'gopay.phone.sound';
  const R = {
    enabled: false, unlocked: false, ready: null,
    power: () => 'on',               // the phone page tells us when it is off
    toggle: () => { try { return sessionStorage.getItem(TOGGLE) !== 'off'; } catch { return true; } },
    setToggle(on) { try { sessionStorage.setItem(TOGGLE, on ? 'on' : 'off'); } catch { /* blocked */ } paintToggles(); },
  };
  let ctx = null, master = null;
  const can = () => C.canPlay({ enabled: R.enabled, toggle: R.toggle(), unlocked: R.unlocked, power: R.power() });

  function audio() {
    if (ctx) return ctx;
    const A = window.AudioContext || window.webkitAudioContext;
    if (!A) return null;
    ctx = new A();
    master = ctx.createGain(); master.gain.value = C.VOLUME; master.connect(ctx.destination);
    return ctx;
  }
  function note(f, at, len, type = 'sine', gain = 1) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = f;
    const t = ctx.currentTime + at;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.connect(g); g.connect(master);
    o.start(t); o.stop(t + len + 0.02);
  }
  R.play = name => {
    if (!can() || !audio() || !C.SOUNDS[name]) return false;
    for (const n of C.SOUNDS[name]) note(n.f, n.at, n.len, n.type || 'sine', n.type === 'square' ? 0.35 : 0.9);
    return true;
  };
  R.tone = key => {
    const pair = C.dtmf(key);
    if (!pair || !can() || !audio()) return false;
    for (const f of pair) note(f, 0, C.DTMF_SECONDS, 'sine', 0.45);
    return true;
  };
  R.vibrate = el => {
    if (!el || R.power() === 'off') return;
    el.classList.remove('pr-shake'); void el.offsetWidth; el.classList.add('pr-shake');
    setTimeout(() => el.classList.remove('pr-shake'), 700);
  };
  // A new message: its own sound and a shake of the phone.
  R.message = (kind, el) => { R.play(kind); R.vibrate(el); };

  // ---------- The browser only allows sound after a tap: a pill until then ----------
  const pills = new Set();
  function unlock() {
    if (R.unlocked) return;
    const a = audio();
    if (a && a.state === 'suspended') a.resume();
    R.unlocked = true;
    setTimeout(() => { pills.forEach(p => p.remove()); pills.clear(); }, 250);   // after the tap's own click
  }
  R.pill = host => {
    if (!R.enabled || R.unlocked || !host) return null;
    const p = document.createElement('button');
    p.type = 'button'; p.className = 'pr-pill'; p.textContent = 'Tap to turn on sound';
    p.addEventListener('click', e => { e.stopPropagation(); unlock(); R.play('click'); });
    host.appendChild(p); pills.add(p);
    return p;
  };
  addEventListener('pointerdown', unlock, { capture: true });
  addEventListener('keydown', unlock, { capture: true });

  // ---------- Speaker toggle for the status bar ----------
  const NS = 'http://www.w3.org/2000/svg';
  const SPEAKER = 'M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z';
  function icon(on) {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    const paths = [SPEAKER, ...(on ? ['M16 9a5 5 0 0 1 0 6', 'M19.4 18.4a9 9 0 0 0 0-12.8'] : ['M22 9l-6 6', 'M16 9l6 6'])];
    for (const d of paths) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.appendChild(p); }
    return s;
  }
  const toggles = new Set();
  function paintToggles() { toggles.forEach(b => (b.isConnected ? paintOne(b) : toggles.delete(b))); }
  function paintOne(b) {
    {
      const on = R.toggle();
      b.textContent = ''; b.appendChild(icon(on));
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('aria-label', on ? 'Sound on. Tap to mute' : 'Sound off. Tap to turn on');
      b.title = on ? 'Sound on' : 'Sound off';
    }
  }
  R.toggleButton = () => {
    if (!R.enabled) return null;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'pr-sound';
    b.addEventListener('click', e => { e.stopPropagation(); R.setToggle(!R.toggle()); if (R.toggle()) R.play('click'); });
    toggles.add(b); paintOne(b);
    return b;
  };

  // ---------- Key sounds, by delegation (the key handlers themselves are not touched) ----------
  const DIGIT = /^[0-9*#]$/;
  function keyOf(btn) {
    const b = btn.querySelector('b');
    const t = (b ? b.textContent : btn.getAttribute('aria-label') || btn.textContent || '').trim();
    return DIGIT.test(t) ? t : null;
  }
  document.addEventListener('pointerdown', e => {
    if (!R.enabled) return;
    const btn = e.target.closest && e.target.closest('button');
    if (!btn || btn.closest('.pz-top')) return;
    if (btn.matches('.pz-key, .pz-ussd-keys button, .pb-keys .pb-k, #pad .u-key')) { const k = keyOf(btn); if (k) R.tone(k); return; }
    if (btn.matches('.pb-softk, .u-softk, .pz-del, .pz-ussd-del, .pb-ctl .pb-k, .u-calls .u-key')) R.play('click');
  }, true);
  document.addEventListener('keydown', e => {
    if (!R.enabled || !DIGIT.test(e.key) || (e.target.closest && e.target.closest('.pz-top, .u-sim'))) return;
    if (document.querySelector('.pb-phone, .u-phone') || (e.target.closest && e.target.closest('.pz-ussd'))) R.tone(e.key);
  }, true);

  // ---------- A press held for 1.5 seconds (power) ----------
  R.longPress = (el, { tap, hold, ms = C.HOLD_MS }) => {
    let t = null, held = false;
    const down = e => { e.preventDefault(); e.stopPropagation(); held = false; clearTimeout(t); t = setTimeout(() => { held = true; t = null; hold(); }, ms); };
    const up = e => { if (t === null) return; e.preventDefault(); clearTimeout(t); t = null; if (!held && tap) tap(); };
    const cancel = () => { clearTimeout(t); t = null; };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointerleave', cancel);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('click', e => e.stopPropagation());
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); hold(); } });
  };

  // The server setting; the page waits for it before drawing the pill and the toggle.
  R.ready = fetch('/api/phone/realism').then(r => (r.ok ? r.json() : { sounds: false })).catch(() => ({ sounds: false }))
    .then(cfg => { R.enabled = !!cfg.sounds; return R.enabled; });

  // /ussd.html: the same pill, toggle and tones on its basic phone.
  if (document.querySelector('.u-phone')) {
    R.ready.then(on => {
      if (!on) return;
      const status = document.querySelector('.u-status-r');
      const t = R.toggleButton(); if (status && t) status.prepend(t);
      R.pill(document.querySelector('.u-phone'));
    });
  }
  window.PhoneRealism = R;
})();
