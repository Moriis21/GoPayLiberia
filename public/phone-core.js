// Citizen phone simulator: the parts with no screen, shared by phone.js and the tests.
(function (root) {
  const PAY_LINK = /https?:\/\/[^\s]+\/p\/(\d{6})\b/g;
  const USSD = /\*\d{2,4}(?:\*\d{6})?#/g;
  const RECEIPT_LINK = /https?:\/\/[^\s]+(\/r\/[A-Za-z0-9_-]{16,64})(?![A-Za-z0-9_-])/g;   // official receipt link

  // Split a message into text, Pay now links and USSD codes, in order, so each can be made tappable.
  function segments(text) {
    const s = String(text || '');
    const hits = [];
    for (const m of s.matchAll(PAY_LINK)) hits.push({ index: m.index, end: m.index + m[0].length, kind: 'pay', text: m[0], code: m[1] });
    for (const m of s.matchAll(USSD)) hits.push({ index: m.index, end: m.index + m[0].length, kind: 'ussd', text: m[0] });
    for (const m of s.matchAll(RECEIPT_LINK)) hits.push({ index: m.index, end: m.index + m[0].length, kind: 'receipt', text: m[0], path: m[1] });
    hits.sort((a, b) => a.index - b.index);
    const out = [];
    let at = 0;
    for (const x of hits) {
      if (x.index < at) continue;
      if (x.index > at) out.push({ kind: 'text', text: s.slice(at, x.index) });
      out.push(x);
      at = x.end;
    }
    if (at < s.length) out.push({ kind: 'text', text: s.slice(at) });
    return out;
  }
  const payCodeOf = text => (segments(text).find(x => x.kind === 'pay') || {}).code || null;
  // Sapo Wallet inside the phone: the phone's SIM is the wallet, and a Pay now code fills in the bill.
  const walletUrl = (msisdn, code) => `/citizen.html?msisdn=${encodeURIComponent(msisdn)}${code ? `&code=${encodeURIComponent(code)}` : ''}`;
  const unread = (messages, lastSeenId) => messages.filter(m => m.id > (lastSeenId || 0));
  const idleAlert = n => (n > 0 ? `${n} new message${n === 1 ? '' : 's'}` : '');
  // The basic phone adds its own Messages entry to the USSD main menu.
  function withMessages(text, menu) {
    if (text !== menu) return text;
    const lines = menu.split('\n');
    const exit = lines.findIndex(l => /^0\. /.test(l));
    lines.splice(exit < 0 ? lines.length : exit, 0, '4. Messages');
    return lines.join('\n');
  }
  // A short label for the time a message arrived, in the app's time zone.
  function clock(v, tz) {
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Africa/Monrovia', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  }

  // The numbered choices in a USSD menu ("1. Confirm", "2. Cancel"), for quick-answer buttons.
  function options(text) {
    return String(text || '').split('\n').map(l => l.match(/^\s*(\d{1,2})\.\s+(.+?)\s*$/)).filter(Boolean).map(m => ({ key: m[1], label: m[2] }));
  }

  const api = { segments, payCodeOf, walletUrl, unread, idleAlert, withMessages, clock, options };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PhoneCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
