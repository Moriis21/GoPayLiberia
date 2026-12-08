// USSD session for feature phones: the menus, and the calls to the SAME citizen endpoints Sapo Wallet uses
// (/api/citizen/billers, /lookup, /pay, /release, /receipts). No payment logic of its own.
// Used by public/ussd.html in the browser and by test/ussd.test.js in Node.
(function (root) {
  const MENU = 'GoPay Liberia\n1. Pay government\n2. Check a bill\n3. My last receipt\n0. Exit';
  const TYPES = 'Pay government\n1. Domestic fee\n2. Customs duty\n0. Back';
  const PIN = demo => `Enter your 4-digit wallet PIN${demo ? '\n(demo PIN: any 4 digits)' : ''}`;

  const cash = (cur, v) => `${cur} ${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const clean = n => String(n || '').replace(/\s*\(Demo\)\s*$/, '');
  // Plain-language errors, shortened to fit a small screen: the first sentence, at most 110 characters.
  const short = (m, n = 110) => {
    const s = String(m || 'Something went wrong').split(/(?<=\.)\s/)[0].trim();
    return s.length > n ? `${s.slice(0, n - 3).trimEnd()}...` : s;
  };
  const errText = body => (body && (body.message || body.error)) || 'Something went wrong';

  // The receipt day, YYYY-MM-DD, in the app's time zone (APP_TZ from /app-tz.js, default Africa/Monrovia).
  const day = v => new Intl.DateTimeFormat('en-CA', { timeZone: root.APP_TZ || 'Africa/Monrovia', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(v));
  function Session(o) {
    const st = { step: 'dial', mode: null, billers: [], choices: [], biller: null, bill: null, pinTries: 0 };
    let ended = false;
    const show = (text, mask) => ({ text, input: true, mask: !!mask, done: false });
    const end = text => { ended = true; st.step = 'ended'; return { text, input: false, mask: false, done: true }; };

    // Like Sapo Wallet's Cancel: decline the transfer the lookup is holding, so nothing moves.
    async function release() {
      const b = st.bill;
      if (!b || !b.holdId || b.released) return;
      b.released = true;
      await o.api('POST', '/api/citizen/release', { holdId: b.holdId, msisdn: o.msisdn }).catch(() => {});
    }
    async function checkPin(pin) {
      const r = await o.api('POST', '/api/ussd/pin', { pin, msisdn: o.msisdn });
      if (r.status === 200) return null;
      if (r.status === 401 && ++st.pinTries < 3) return show(`Wrong PIN. ${3 - st.pinTries} tries left.\n${PIN(o.demoPin)}`, true);
      if (r.status === 400) return show(`Enter 4 digits.\n${PIN(o.demoPin)}`, true);
      await release();
      return end(`${short(errText(r.body))}\nSession ended. Nothing was charged.`);
    }
    function pickType(v) {
      if (v === '0') { st.step = 'main'; return show(MENU); }
      const type = { 1: 'DOMESTIC', 2: 'CUSTOMS' }[v];
      if (!type) return show(`Invalid choice.\n${TYPES}`);
      st.choices = st.billers.filter(b => b.payment_type === type);
      if (!st.choices.length) return end('No agency takes this payment type yet.');
      if (st.choices.length === 1) { st.biller = st.choices[0]; st.step = 'ref'; return show('Enter payment reference'); }
      st.step = 'agency';
      return show(`Choose agency\n${st.choices.map((b, i) => `${i + 1}. ${clean(b.agency_name)}`).join('\n')}`);
    }
    // A 6-digit pay code (PAY_CODES_ENABLED) stands for a reference and its agency.
    async function fromCode(code) {
      const r = await o.api('GET', `/api/paycode/${code}`);
      if (r.status !== 200) return null;
      const b = st.billers.find(x => x.alias === r.body.alias);
      if (!b) return null;
      st.biller = b;
      return r.body.reference;
    }
    async function lookup(v) {
      let reference = v.toUpperCase().replace(/\s/g, '');
      if (!reference) return show('Enter payment reference');
      if (/^\d{6}$/.test(reference)) {
        const ref = await fromCode(reference);
        if (!ref) return end('Unknown pay code.\nNothing was charged.');
        reference = ref;
      }
      const r = await o.api('POST', '/api/citizen/lookup', { alias: st.biller.alias, reference, msisdn: o.msisdn });
      const b = r.body || {};
      if (r.status !== 200 || !b.ok) {
        if (st.mode === 'check' && b.appCode === 'APP-REF-PAID') return end(`Ref ${reference}\nStatus: PAID\nNothing to pay.`);
        return end(`${short(errText(b))}\nNothing was charged.`);
      }
      st.bill = b;
      if (st.mode === 'check') {
        await release();   // checking never pays
        return end(`${clean(b.agencyName)}\n${b.serviceName}\nRef ${b.reference}\nAmount: ${cash(b.currency, b.amountDue)}\nStatus: UNPAID`);
      }
      st.step = 'confirm';
      return show(`${clean(b.agencyName)}\n${b.serviceName}\n${b.taxpayerName}\n${cash(b.currency, b.amountDue)}\nFee: 0.00\n1. Confirm\n2. Cancel`);
    }
    async function pay() {
      const b = st.bill;
      const holdId = b.released ? undefined : b.holdId;
      b.released = true;   // the held transfer is used by this payment, never twice
      const r = await o.api('POST', '/api/citizen/pay', { msisdn: o.msisdn, alias: b.alias, reference: b.reference, amount: b.amountDue,
        currency: b.currency, paymentType: b.paymentType, holdId });
      if (r.status !== 200 || !r.body.ok) return end(`${short(errText(r.body))}\nYou have not been charged.`);
      if (o.store) o.store.set(o.msisdn, r.body.transferId);
      const rc = r.body.receipt;
      if (o.officialReceipt && rc) return end(`Paid. Receipt ${rc.receipt_no}. Official receipt sent by SMS.`);
      return end(`Payment successful. Receipt ${rc ? rc.receipt_no : 'to follow'}, ${cash(b.currency, b.amountDue)}. An SMS confirmation follows.`);
    }
    async function lastReceipt() {
      const tid = o.store && o.store.get(o.msisdn);
      if (!tid) return end('No GoPay receipt on this phone yet.');
      const r = await o.api('GET', `/api/citizen/receipts/${encodeURIComponent(tid)}`);
      if (r.status !== 200) return end('Receipt not found.');
      const x = r.body;
      return end(`Last receipt\n${x.receipt_no}\n${clean(x.agency_name)}\nRef ${x.reference}\n${cash(x.currency, x.amount)}\n${day(x.issued_at)}`);
    }

    async function input(raw) {
      if (ended) return end('Session ended.');
      const v = String(raw == null ? '' : raw).trim();
      switch (st.step) {
        case 'dial': {
          const dialled = v.replace(/\s/g, '');
          // Direct dial *227*<pay code>#: straight to the bill, ready to confirm.
          const direct = !!o.payCodes && dialled.startsWith(o.shortCode.replace(/#$/, '*')) && /^\*\d+\*(\d{6})#$/.exec(dialled);
          if (dialled !== o.shortCode && !direct) return end('Unknown USSD code.');
          const r = await o.api('GET', '/api/citizen/billers');
          if (r.status !== 200) return end('Service not available. Try again later.');
          st.billers = r.body;
          if (direct) { st.mode = 'pay'; return lookup(direct[1]); }
          st.step = 'main';
          return show(MENU);
        }
        case 'main':
          if (v === '1' || v === '2') { st.mode = v === '1' ? 'pay' : 'check'; st.step = 'type'; return show(TYPES); }
          if (v === '3') { st.step = 'pinReceipt'; return show(PIN(o.demoPin), true); }
          if (v === '0') return end('Thank you for using GoPay Liberia.');
          return show(`Invalid choice.\n${MENU}`);
        case 'type': return pickType(v);
        case 'agency': {
          const b = st.choices[Number(v) - 1];
          if (!b) return show('Invalid choice. Choose agency number:');
          st.biller = b; st.step = 'ref';
          return show('Enter payment reference');
        }
        case 'ref': return lookup(v);
        case 'confirm':
          if (v === '1') { st.step = 'pin'; return show(PIN(o.demoPin), true); }
          if (v === '2') { await release(); return end('Payment cancelled. Nothing was charged.'); }
          return show('Press 1 to confirm or 2 to cancel.');
        case 'pin': { const bad = await checkPin(v); return bad || pay(); }
        case 'pinReceipt': { const bad = await checkPin(v); return bad || lastReceipt(); }
        default: return end('Session ended.');
      }
    }
    // End key, and the network's session timeout (180 s): both release a held transfer, like Sapo Wallet's Cancel.
    async function hangup() { if (ended) return null; await release(); return end('Session ended. Nothing was charged.'); }
    async function timeout() { if (ended) return null; await release(); return end('Session timed out. Nothing was charged.'); }
    return { input, hangup, timeout, get step() { return st.step; }, get ended() { return ended; } };
  }

  const api = { Session, short, MENU };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Ussd = api;
})(typeof window !== 'undefined' ? window : globalThis);
