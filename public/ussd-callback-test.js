/* global h, put, api, msg, lucide, set, pageHead */
// "USSD callback test" (USSD_PROVIDER=aggregator, administrators): sends made-up aggregator requests (sessionId, serviceCode,
// phoneNumber, text) through GoPay's real USSD callback and shows each raw CON or END reply, as an operator's phone would.
(function () {
  const X = window.PortalExtras;
  if (!X) return;

  async function view() {
    const cfg = await api('GET', '/api/ussd/callback-test/config');
    const S = { sessionId: null, answers: [], ended: true };
    const phone = h('select', { 'aria-label': 'Phone' }, cfg.phones.map(p => h('option', { value: p.phoneNumber }, p.label)));
    const code = h('input', { value: cfg.serviceCode, 'aria-label': 'Service code', size: 12 });
    const screen = h('pre', { class: 'uc-screen', 'aria-live': 'polite' }, 'Press Dial to start a session.');
    const answer = h('input', { class: 'uc-answer', autocomplete: 'off', 'aria-label': 'Answer', disabled: true, placeholder: 'Answer' });
    const sendBtn = h('button', { type: 'submit', class: 'btn primary', disabled: true }, 'Send');
    const logEl = h('ol', { class: 'uc-log' });
    const newId = () => `test-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    async function step(text) {
      const r = await api('POST', '/api/ussd/callback-test', { sessionId: S.sessionId, serviceCode: code.value.trim(), phoneNumber: phone.value, text });
      const done = r.reply.startsWith('END ');
      screen.textContent = r.reply.slice(4);
      S.ended = done;
      answer.disabled = done; sendBtn.disabled = done;
      if (!done) { answer.value = ''; answer.type = /PIN/.test(r.reply) ? 'password' : 'text'; answer.focus(); }
      logEl.prepend(h('li', {}, h('code', {}, `sessionId=${r.request.sessionId}  serviceCode=${r.request.serviceCode}  phoneNumber=${r.request.phoneNumber}  text="${r.request.text}"`),
        h('pre', { class: done ? 'end' : 'con' }, r.reply)));
    }
    const dial = async () => { S.sessionId = newId(); S.answers = []; await step(''); };
    const form = h('form', { class: 'uc-form', onsubmit: async e => {
      e.preventDefault();
      if (S.ended) return;
      S.answers.push(answer.value.trim());
      await step(S.answers.join('*'));
    } }, answer, sendBtn);
    set(pageHead('phone', 'USSD callback test', 'Sends the same requests an aggregator sends, through GoPay\'s real USSD callback. Payments use the practice wallets.'),
      cfg.tokenSet ? null : msg('warn', 'USSD_CALLBACK_TOKEN is not set (16 characters or more). This page works, but an aggregator cannot reach the callback yet.'),
      h('section', { class: 'panel uc-wrap' },
        h('div', { class: 'uc-left' },
          h('label', {}, 'Phone', phone), h('label', {}, 'Service code', code),
          h('div', { class: 'uc-btns' }, h('button', { type: 'button', class: 'btn primary', onclick: dial }, lucide('phone'), 'Dial'),
            h('button', { type: 'button', class: 'btn', onclick: () => { S.ended = true; answer.disabled = true; sendBtn.disabled = true; screen.textContent = 'Session left. GoPay frees any bill it was holding after 180 seconds.'; } }, 'Hang up')),
          screen, form,
          h('p', { class: 'small muted' }, `Callback address for the aggregator: ${location.origin}${cfg.callbackPath}. Replies start with CON (wait for an answer) or END (close).${cfg.ipList ? ' Only the addresses in USSD_ALLOW_IPS may call it.' : ''}`)),
        h('div', { class: 'uc-right' }, h('h2', {}, 'Requests and replies'), logEl)));
  }

  X.view(/^\/ussd-callback-test$/, view, 'ussdCallbackTest');
  X.navItem({ roles: ['ADMIN'], feature: 'ussdCallbackTest', link: ['#/ussd-callback-test', 'USSD callback test', 'phone'], after: '#/trace' });
})();
