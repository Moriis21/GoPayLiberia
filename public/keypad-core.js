// Basic phone text entry (extra, BASIC_PHONE_REALISM_ENABLED): the same rules on /ussd.html and the basic phone in
// /phone.html, and in the tests. No screen code here.
//   kind 'dial'   - the idle screen: digits, * and # type as they are (*227*482913#).
//   kind 'number' - PIN and menu answers: 123 only.
//   kind 'text'   - a payment reference: starts in ABC; # cycles 123 -> abc -> Abc -> ABC -> 123; multi-tap letters;
//                   * opens a symbols list; 0 is a space and 1 gives . , - in letter modes.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Keypad = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const LETTERS = { 1: '.,-', 2: 'abc', 3: 'def', 4: 'ghi', 5: 'jkl', 6: 'mno', 7: 'pqrs', 8: 'tuv', 9: 'wxyz', 0: ' ' };
  const MODES = ['123', 'abc', 'Abc', 'ABC'];
  const SYMBOLS = ['-', '/', '.', '@', '_', '+', ',', ':', '?'];
  const TAP_MS = 800, HOLD_MS = 800, MAX = 40;

  function Entry(opts = {}) {
    const now = opts.now || (() => Date.now());
    const e = { text: '', kind: 'dial', mode: '123', pending: null, symbols: null };

    // The letter being chosen is kept "pending" (shown underlined) until a pause or another key confirms it.
    function settle() { if (e.pending && now() - e.pending.at >= TAP_MS) e.pending = null; }
    function confirm() { e.pending = null; }
    const upper = () => e.mode === 'ABC' || (e.mode === 'Abc' && (e.text === '' || /[ .]$/.test(e.text)));
    function setKind(kind) {
      e.kind = kind; e.text = ''; e.pending = null; e.symbols = null;
      e.mode = kind === 'text' ? 'ABC' : '123';
    }
    function letter(k) {
      const set = LETTERS[k];
      const t = now();
      settle();
      if (e.pending && e.pending.key === k) {
        // Same key again within 0.8 s: the next letter on that key replaces the one being chosen.
        e.pending.index = (e.pending.index + 1) % set.length;
        e.text = e.text.slice(0, -1) + caseOf(set[e.pending.index], e.pending.up);
        e.pending.at = t;
        return;
      }
      confirm();
      if (e.text.length >= MAX) return;
      const up = upper();
      e.text += caseOf(set[0], up);
      e.pending = set.length > 1 ? { key: k, index: 0, at: t, up } : null;
    }
    const caseOf = (c, up) => (up ? c.toUpperCase() : c);

    function press(k) {
      k = String(k);
      if (e.symbols) {
        // Symbols list open: a number key picks that symbol.
        if (/^[1-9]$/.test(k)) return pickSymbol(Number(k) - 1);
        return;
      }
      if (e.kind === 'text') {
        if (k === '#') { confirm(); e.mode = MODES[(MODES.indexOf(e.mode) + 1) % MODES.length]; return; }
        if (k === '*') { confirm(); e.symbols = { index: 0 }; return; }
        if (e.mode !== '123' && LETTERS[k]) return letter(k);
      }
      if (e.kind === 'number' && !/^\d$/.test(k)) return;
      confirm();
      if (e.text.length < MAX) e.text += k;
    }
    // A typed character from a laptop keyboard: taken as it is (letters in capitals, like the reference on the notice).
    function typeChar(c) {
      confirm();
      if (e.symbols) return;
      if (e.kind === 'number' && !/^\d$/.test(c)) return;
      if (e.kind === 'dial' && !/^[0-9*#]$/.test(c)) return;
      if (e.text.length < MAX) e.text += /[a-z]/.test(c) && e.mode === 'ABC' ? c.toUpperCase() : c;
    }
    function pickSymbol(i) {
      if (!e.symbols) return;
      const s = SYMBOLS[i == null ? e.symbols.index : i];
      e.symbols = null;
      if (s && e.text.length < MAX) e.text += s;
    }
    function moveSymbol(step) {
      if (e.symbols) e.symbols.index = (e.symbols.index + step + SYMBOLS.length) % SYMBOLS.length;
    }
    function closeSymbols() { e.symbols = null; }
    function del() {
      if (e.symbols) { e.symbols = null; return; }
      confirm();
      e.text = e.text.slice(0, -1);
    }
    function clear() { e.text = ''; e.pending = null; e.symbols = null; }
    // What the screen shows: the text, and which character (if any) is still being chosen.
    function view() {
      settle();
      return { text: e.text, pendingAt: e.pending ? e.text.length - 1 : -1, mode: e.kind === 'text' ? e.mode : null,
        symbols: e.symbols ? { list: SYMBOLS, index: e.symbols.index } : null };
    }
    return {
      setKind, press, typeChar, del, clear, view, pickSymbol, moveSymbol, closeSymbols,
      get text() { return e.text; }, get kind() { return e.kind; }, get mode() { return e.mode; }, get symbolsOpen() { return !!e.symbols; },
      set text(v) { e.text = String(v || '').slice(0, MAX); e.pending = null; },
    };
  }

  // The kind of entry a USSD screen asks for: the reference takes letters, the PIN and menu answers take digits.
  const kindFor = (session, scr) => (!session ? 'dial' : session.step === 'ref' && !(scr && scr.mask) ? 'text' : 'number');

  // Status bar signal: 4 bars, with a small realistic flicker between 3 and 4.
  const bars = (rand = Math.random) => (rand() < 0.25 ? 3 : 4);

  // The operator shown for a SIM (plain name from PHONE_NETWORKS; no logos).
  const operatorFor = (net, msisdn) => (net && net.networks && net.networks[String(msisdn || '').replace(/\D/g, '')]) || (net && net.fallback) || 'GoPay Demo';

  // ---------- Screen helpers (browser only; built with DOM nodes, never HTML strings) ----------
  // Status bar left side: operator, 4 signal bars, network type and battery.
  function netBar(doc, { operator, type, level }) {
    const el = (tag, cls, text) => { const x = doc.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; };
    const box = el('span', 'ph-net');
    const sig = el('span', 'ph-bars');
    sig.setAttribute('aria-label', `Signal ${level} of 4`);
    for (let i = 1; i <= 4; i++) sig.appendChild(el('i', i > level ? 'off' : ''));
    const batt = el('span', 'ph-batt'); batt.appendChild(el('i'));
    box.append(el('b', 'ph-op', operator), sig, el('span', 'ph-type', type), batt);
    return box;
  }
  // The entry line: the text (or stars for a PIN), the letter being chosen underlined, then the cursor.
  function paintLine(lineEl, v, mask) {
    lineEl.textContent = '';
    const doc = lineEl.ownerDocument;
    const shown = mask ? '*'.repeat(v.text.length) : v.text;
    if (!mask && v.pendingAt >= 0) {
      lineEl.append(shown.slice(0, v.pendingAt));
      const u = doc.createElement('u'); u.textContent = shown[v.pendingAt] === ' ' ? ' ' : shown[v.pendingAt];
      lineEl.append(u);
    } else lineEl.append(shown);
    lineEl.append('_');
  }
  // The symbols list, as screen text: "Symbols" and the nine choices, the highlighted one marked.
  function paintSymbols(textEl, v, cls) {
    textEl.textContent = 'Symbols (1-9)\n';
    const doc = textEl.ownerDocument;
    const row = doc.createElement('span'); row.className = cls;
    v.symbols.list.forEach((s, i) => {
      const b = doc.createElement(i === v.symbols.index ? 'b' : 'span');
      b.textContent = `${i + 1} ${s}`;
      row.append(b, i % 3 === 2 ? '\n' : '   ');
    });
    textEl.append(row);
  }
  // A press-and-hold key: a short press does one thing, holding for 0.8 s another (the C key: delete one, clear all).
  function holdKey(btn, { tap, hold }) {
    let t = null, held = false;
    const down = e => { e.preventDefault(); held = false; clearTimeout(t); t = setTimeout(() => { held = true; hold(); }, HOLD_MS); };
    const up = e => { if (t === null) return; e.preventDefault(); clearTimeout(t); t = null; if (!held) tap(); };
    const cancel = () => { clearTimeout(t); t = null; };
    btn.addEventListener('pointerdown', down);
    btn.addEventListener('pointerup', up);
    btn.addEventListener('pointerleave', cancel);
    btn.addEventListener('pointercancel', cancel);
    btn.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tap(); } });
  }

  return { Entry, kindFor, bars, operatorFor, netBar, paintLine, paintSymbols, holdKey, LETTERS, MODES, SYMBOLS, TAP_MS, HOLD_MS };
});
