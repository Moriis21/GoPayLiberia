/* global h, put, api, st, msg, fmtDate, table, toast, guard, lucide, S, set, openDrawer, fsec, fld, fgrid, actionBtn, filterTable, panel, pageHead,
   emptyState, loading, route, ROLE_NAMES, agencyPicker */
// Notifications (bell, messages per item, log, settings) and issues (report a problem). Loaded before app.js;
// everything here runs only after the portal has started.

const CHANNEL = { SMS: ['SMS', 'smartphone'], EMAIL: ['Email', 'mail'], IN_APP: ['In-app', 'bell'] };
const TYPE_NAMES = {
  BILL_ISSUED: 'Bill issued', USSD_HOW_TO: 'How to pay by USSD', REMINDER: 'Reminder', REMINDER_DUE: 'Reminder, due today', PAYMENT_RECEIVED: 'Payment received',
  PAYMENT_RECEIVED_AGENCY: 'Payment received (agency)', CREDIT_MISSING: 'Missing credit', BATCH_SUBMITTED: 'Waiting for approval',
  BATCH_APPROVED: 'Batch approved', BATCH_REJECTED: 'Batch rejected', BATCH_HELD: 'Batch held', BATCH_FINISHED: 'Batch finished',
  FAILED_RECORDS_READY: 'Failed records to resubmit', ISSUE_NEW: 'New issue', ISSUE_UPDATE: 'Issue update',
};
const typeName = t => TYPE_NAMES[t] || String(t || '').replace(/_/g, ' ').toLowerCase();
const chan = c => h('span', { class: `chan chan-${c}` }, lucide((CHANNEL[c] || [])[1] || 'mail'), (CHANNEL[c] || [c])[0]);
const ago = d => {
  const s = Math.max(0, (Date.now() - new Date(d).getTime()) / 1000);
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : fmtDate(d);
};

// ---------- Bell in the top bar ----------
function bell() {
  const count = h('span', { class: 'bell-n', hidden: true });
  const list = h('div', { class: 'bell-list' });
  const menu = h('div', { class: 'bell-menu', role: 'menu', hidden: true },
    h('div', { class: 'bell-head' }, h('b', {}, 'Notifications'),
      h('button', { type: 'button', class: 'link-btn', onclick: async () => { await api('POST', '/api/notify/read-all'); load(); } }, 'Mark all as read')),
    list);
  const btn = h('button', { class: 'bell-btn', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'Notifications', title: 'Notifications' },
    lucide('bell'), count);
  const close = () => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
  const open = item => async () => {
    close();
    if (!item.readAt) await api('POST', `/api/notify/${item.id}/read`).catch(() => {});
    if (item.link) { if (location.hash === item.link) route(); else location.hash = item.link; }
    load();
  };
  async function load() {
    const d = await api('GET', '/api/notify/mine').catch(() => null);
    if (!d) return;
    count.hidden = !d.unread; count.textContent = d.unread > 99 ? '99+' : String(d.unread);
    btn.setAttribute('aria-label', `Notifications, ${d.unread} unread`);
    put(list, d.items.length ? d.items.map(i => h('button', { type: 'button', role: 'menuitem', class: `bell-item${i.readAt ? '' : ' unread'}`, onclick: open(i) },
      h('span', { class: 'bi-dot', 'aria-hidden': 'true' }),
      h('span', { class: 'bi-tx' }, h('b', {}, typeName(i.type)), h('span', {}, i.body), h('small', {}, ago(i.createdAt)))))
      : h('div', { class: 'bell-empty' }, lucide('bell'), 'No notifications yet'));
  }
  btn.addEventListener('click', e => { e.stopPropagation(); menu.hidden = !menu.hidden; btn.setAttribute('aria-expanded', String(!menu.hidden)); if (!menu.hidden) load(); });
  document.addEventListener('click', e => { if (!menu.contains(e.target) && e.target !== btn) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  load();
  clearInterval(S.bellTimer);
  S.bellTimer = setInterval(load, 20000);
  return h('div', { class: 'bell' }, btn, menu);
}

// ---------- Messages for one item (reference, batch, ticket) ----------
function messagesTable(list) {
  return list.length ? table([
    { label: 'Sent', render: r => fmtDate(r.createdAt) }, { label: 'Channel', render: r => chan(r.channel) },
    { label: 'To', render: r => h('span', { class: 'mono' }, r.recipient) }, { label: 'Type', render: r => typeName(r.type) },
    { label: 'Message', render: r => h('div', { class: 'msg-text' }, r.subject && r.channel === 'EMAIL' ? h('b', {}, r.subject) : null,
      h('span', {}, r.body), r.attachment ? h('small', {}, lucide('receipt'), `Attachment: ${r.attachment}`) : null) },
    { label: 'Status', render: r => h('span', { class: `st st-${r.status}` }, r.status === 'OUTBOX' ? 'Outbox' : r.status === 'SIMULATED' ? 'Sent (simulated)' : r.status.toLowerCase()) },
  ], list) : emptyState('No messages yet', 'SMS, email and in-app messages for this item appear here.');
}
// Compact form for narrow places such as the reference window: one card per message.
function messagesList(list) {
  return list.length ? h('div', { class: 'msg-list' }, list.map(r => h('article', { class: 'msg-card' },
    h('header', {}, chan(r.channel), h('span', { class: 'mono' }, r.recipient), h('span', { class: 'mc-type' }, typeName(r.type)), h('small', {}, fmtDate(r.createdAt))),
    r.subject && r.channel === 'EMAIL' ? h('b', {}, r.subject) : null,
    h('p', {}, r.body),
    r.attachment ? h('small', { class: 'mc-att' }, lucide('receipt'), `Attachment: ${r.attachment}`) : null)))
    : emptyState('No messages yet', 'SMS, email and in-app messages for this item appear here.');
}
async function messagesFor(type, id, compact) {
  const list = await api('GET', `/api/notify/item/${type}/${encodeURIComponent(id)}`);
  return compact ? messagesList(list) : messagesTable(list);
}

// ---------- Admin: notification log ----------
// Real delivery (SMS_PROVIDER, EMAIL_PROVIDER): what happened to the copy sent to a real phone or inbox.
const REAL_WORDS = { QUEUED: ['Sending', 'wait'], SENT: ['Sent', 'ok'], DELIVERED: ['Delivered', 'ok'], FAILED: ['Failed, kept simulated', 'bad'],
  FALLBACK: ['Provider not set up, kept simulated', 'bad'], SKIPPED_LIMIT: ['Hourly limit reached, kept simulated', 'wait'], SKIPPED_NOT_ALLOWED: ['Not on allow list, kept in outbox', 'wait'] };
const PROVIDER_NAMES = { android_gateway: 'Android SMS gateway', africastalking: "Africa's Talking", twilio: 'Twilio', smtp: 'SMTP', simulated: 'simulated' };
function realCell(r) {
  if (!r.real) return '';
  const [word, tone] = REAL_WORDS[r.real.status] || [r.real.status, 'wait'];
  return h('span', { class: `real-st ${tone}`, title: r.real.error || '' }, h('b', {}, word), h('small', {}, `${r.real.to} · ${PROVIDER_NAMES[r.real.provider] || r.real.provider}`),
    r.real.error ? h('small', { class: 'real-err' }, r.real.error) : null);
}
async function viewNotificationLog() {
  const d = await api('GET', '/api/notify/log');
  set(pageHead('bell', 'Notification log', 'Every SMS, email and in-app message sent by GoPay. Email goes to the outbox unless SMTP is set up.'),
    d.realDelivery ? msg('info', `Real delivery is on. SMS: ${PROVIDER_NAMES[d.realDelivery.sms]}, only to phones in PHYSICAL_DEVICE_MAP. Email: ${PROVIDER_NAMES[d.realDelivery.email]}${d.realDelivery.email === 'smtp' ? ', only to EMAIL_ALLOW_LIST' : ''}. Every message also stays in this outbox and in the phone simulator.`) : null,
    filterTable({ noun: 'messages', rows: d.items, placeholder: 'Search messages',
      search: ['body', 'recipient', 'itemId', 'agencyCode', r => typeName(r.type)],
      filters: [{ label: 'Channel', all: 'All channels', get: r => r.channel, text: v => (CHANNEL[v] || [v])[0] },
        { label: 'Type', all: 'All types', get: r => r.type, text: typeName },
        { label: 'Agency', all: 'All agencies', get: r => r.agencyCode || '' }],
      cols: [{ label: 'Sent', render: r => fmtDate(r.createdAt) }, { label: 'Channel', render: r => chan(r.channel) },
        { label: 'Type', render: r => typeName(r.type) }, { label: 'Agency', render: r => r.agencyCode || '' },
        { label: 'To', render: r => h('span', { class: 'mono' }, r.recipient) },
        { label: 'About', render: r => (r.itemType ? `${r.itemType} ${r.itemType === 'ticket' ? ticketNo(r.itemId) : r.itemId}` : '') },
        { label: 'Message', render: r => h('div', { class: 'msg-text' }, h('span', {}, r.body)) },
        ...(d.realDelivery ? [{ label: 'Real delivery', render: realCell }] : [])],
      onClick: r => { if (r.link) location.hash = r.link; } }));
}

// ---------- Notification settings per agency ----------
async function viewNotifySettings() {
  const collecting = S.agencies;
  if (S.user.role === 'ADMIN' && !S.settingsAgency) S.settingsAgency = S.p2gAgency || collecting[0]?.id;
  const agencyId = S.user.role === 'ADMIN' ? S.settingsAgency : S.user.agencyId;
  const s = await api('GET', `/api/notify/settings?agencyId=${agencyId}`);
  const f = { sms: h('input', { type: 'checkbox', checked: s.sms_on }), email: h('input', { type: 'checkbox', checked: s.email_on }), ussd: h('input', { type: 'checkbox', checked: s.ussd_on }), qr: h('input', { type: 'checkbox', checked: s.qr_on !== false }),
    ig1: h('input', { type: 'checkbox', checked: s.integrity_l1_on }), ig2: h('input', { type: 'checkbox', checked: s.integrity_l2_on }),
    days: h('input', { type: 'number', min: 0, max: 60, value: s.reminder_days }), phone: h('input', { value: s.support_phone || '', placeholder: 'e.g. 0886000000' }),
    mail: h('input', { type: 'email', value: s.support_email || '', placeholder: 'e.g. help@agency.gov.lr' }),
    sender: h('input', { value: s.sender_name || '', placeholder: s.sender, maxlength: 20 }) };
  const out = h('div');
  const save = async e => {
    e.preventDefault();
    await guard(async () => {
      await api('PUT', `/api/notify/settings?agencyId=${agencyId}`, { smsOn: f.sms.checked, emailOn: f.email.checked, reminderDays: Number(f.days.value),
        supportPhone: f.phone.value.trim(), supportEmail: f.mail.value.trim(), senderName: f.sender.value.trim(), ussdOn: f.ussd.checked, qrOn: f.qr.checked,
        ...(S.user.role === 'ADMIN' ? { integrityL1On: f.ig1.checked, integrityL2On: f.ig2.checked } : {}), agencyId });
      put(out, msg('ok', 'Settings saved. New messages use them straight away.'));
    }, out);
  };
  const toggle = (input, title, text, ic) => h('label', { class: 'set-toggle' }, h('span', { class: 'set-ic' }, lucide(ic)),
    h('span', { class: 'set-tx' }, h('b', {}, title), h('small', {}, text)), h('span', { class: 'switch' }, input, h('i', {})));
  set(pageHead('settings', 'Notification settings', 'Which messages citizens receive, when reminders go out, and the contact details shown to them.'),
    S.user.role === 'ADMIN' ? h('div', { class: 'toolbar card' }, h('div', { class: 'tb-field grow' }, h('label', {}, 'Agency'),
      h('select', { onchange: e => { S.settingsAgency = Number(e.target.value); viewNotifySettings(); } },
        collecting.map(a => h('option', { value: a.id, selected: a.id === agencyId }, `${a.code} · ${a.name}`))))) : null,
    h('form', { class: 'card set-form', onsubmit: save },
      h('h3', {}, 'Channels'),
      toggle(f.sms, 'SMS to citizens', 'Bill issued, reminders, payment received and issue replies by text message.', 'smartphone'),
      toggle(f.email, 'Email to citizens and staff', 'The same messages by email, with the QR payment notice. Staff with an email also get copies of their tasks.', 'mail'),
      toggle(f.ussd, 'Show USSD instructions in notifications', s.ussd_enabled
        ? `Bills and reminders explain how to pay from a basic phone: dial ${s.ussd_code}, enter the reference and confirm with the wallet PIN.`
        : 'USSD is switched off on this server (USSD_ENABLED), so no USSD steps are sent.', 'hash'),
      toggle(f.qr, 'Attach the QR payment notice to emails', 'Bill and reminder emails carry the QR notice a wallet app can scan. Off: the email gives the reference'
        + (s.pay_codes_enabled ? ', the pay code and the Pay now link instead.' : ' to type instead.'), 'scanQr'),
      h('h3', {}, 'Reminders'),
      fgrid(fld('Days before the due date', f.days, 'An automatic reminder goes out this many days before the due date, and another on the due date. Paid and cancelled references are never reminded.')),
      h('h3', {}, 'Shown to citizens'),
      fgrid(fld('Sender name', f.sender, s.pay_codes_enabled ? `Shown after the reference in every SMS, for example "Ref LRA-D-000123: ${s.sender} ..."` : `Starts every SMS, for example "${s.sender}:"`), fld('Support phone', f.phone), fld('Support email', f.mail)),
      S.user.role === 'ADMIN' ? [h('h3', {}, 'Payroll integrity check (G2P)'),
        toggle(f.ig1, 'Check payroll against GoPay records', 'Before approval, flag shared phone numbers, changed numbers, possible double payments and unusual amounts. Flags only.', 'shieldCheck'),
        toggle(f.ig2, 'Verify names on the switch', 'Let the checker look up each number and compare the account holder name with the payroll name.', 'users')] : null,
      out, h('div', { class: 'actions' }, h('button', { class: 'primary btn-ic', type: 'submit' }, lucide('check'), 'Save settings'))),
    S.user.role === 'ADMIN' ? await emailCheck() : null);
}

// Email check (admins, EMAIL_TEST_ENABLED): is real email on, and a test email to a typed address.
async function emailCheck() {
  let st;
  try { st = await api('GET', '/api/notify/email-status'); } catch { return null; }
  const to = h('input', { type: 'email', required: true, maxlength: 254, placeholder: 'e.g. you@agency.gov.lr', 'aria-label': 'Send the test email to' });
  const out = h('div');
  const send = async e => {
    e.preventDefault();
    await guard(async () => {
      const r = await api('POST', '/api/notify/test-email', { to: to.value.trim() });
      if (r.realEmail) {
        put(out, r.status === 'SENT' ? msg('ok', `Test email sent to ${r.outbox.to}. Check that inbox (and its spam folder).`)
          : r.status === 'OUTBOX' ? msg('warn', r.error || 'The email stayed in the GoPay outbox.')
          : msg('err', `The mail server did not accept the test email${r.error ? `: ${r.error}` : ''}.`));
        return;
      }
      put(out, msg('warn', 'Real email is off: messages go to the GoPay outbox'),
        h('div', { class: 'card outbox-entry' },
          h('p', { class: 'small muted' }, `Outbox entry ${r.outbox.id} · ${r.outbox.status} · ${fmtDate(r.outbox.createdAt)}`),
          h('p', {}, h('b', {}, 'To: '), r.outbox.to), h('p', {}, h('b', {}, 'Subject: '), r.outbox.subject),
          h('pre', { class: 'outbox-body' }, r.outbox.body)));
    }, out);
  };
  return h('form', { class: 'card set-form', onsubmit: send },
    h('h3', {}, 'Email check'),
    st.realEmail ? msg('ok', `Real email is ON. GoPay sends email through the mail server ${st.server}.`)
      : msg('info', 'Real email is OFF. Emails are kept in the GoPay outbox (Notification log) and are not delivered.'),
    fgrid(fld('Send a short test email to', to)),
    out, h('div', { class: 'actions' }, h('button', { class: 'btn-ic', type: 'submit' }, lucide('mail'), 'Send test email')));
}

// ---------- Issues ----------
const ticketNo = id => `T-${String(id).padStart(5, '0')}`;
const STATUS_LABEL = { OPEN: 'Open', IN_PROGRESS: 'In progress', RESOLVED: 'Resolved' };
const ticketSt = s => h('span', { class: `st st-T${s}` }, STATUS_LABEL[s] || s);
const SIDE = { AGENCY: 'Agency', CITIZEN: 'Citizen', ADMIN: 'Portal' };

// Open a ticket about a failed batch record or a payment reference.
function reportProblem({ itemType, itemRef, label }) {
  const text = h('textarea', { rows: 5, required: true, maxlength: 2000, placeholder: 'What happened, and what do you need?' });
  const subject = h('input', { maxlength: 120, placeholder: 'Optional: a short title' });
  openDrawer({ title: 'Report a problem', submitText: 'Open issue',
    sections: [fsec('About', h('p', { class: 'small' }, label)), fsec('Problem', fld('Title', subject), fld('Message', text))],
    onSubmit: async () => {
      const t = await api('POST', '/api/issues', { itemType, itemRef, subject: subject.value.trim(), message: text.value.trim() });
      toast('ok', `Issue ${t.number} opened. GoPay support has been notified.`);
      location.hash = `#/issue/${t.id}`;
    } });
}

async function viewIssues() {
  const list = await api('GET', '/api/issues');
  set(pageHead('lifeBuoy', 'Issues', S.user.role === 'ADMIN' ? 'Problems reported by agencies and citizens, with the conversation for each.'
    : 'Problems your agency reported, and problems citizens reported about your payments.'),
  filterTable({ noun: 'issues', rows: list, placeholder: 'Search issues',
    search: ['number', 'subject', 'item_ref', 'transfer_id', 'agency_code'],
    filters: [{ label: 'Status', all: 'All statuses', get: r => r.status, text: v => STATUS_LABEL[v] || v },
      { label: 'From', all: 'From anyone', get: r => r.opened_side, text: v => SIDE[v] || v },
      ...(S.user.role === 'ADMIN' ? [{ label: 'Agency', all: 'All agencies', get: r => r.agency_code }] : [])],
    onClick: r => { location.hash = `#/issue/${r.id}`; },
    cols: [{ label: 'Issue', render: r => h('span', { class: 'mono' }, r.number) },
      { label: 'Subject', render: r => h('div', { class: 'stack' }, h('span', {}, r.subject), h('span', { class: 'sub2' }, `${SIDE[r.opened_side]} · ${r.opened_by}${r.item_ref ? ` · ${r.item_ref}` : ''}`)) },
      ...(S.user.role === 'ADMIN' ? [{ label: 'Agency', render: r => h('span', { class: 'code-tag' }, r.agency_code) }] : []),
      { label: 'Status', render: r => ticketSt(r.status) }, { label: 'Messages', key: 'messages', num: true },
      { label: 'Updated', render: r => fmtDate(r.updated_at) }] }));
}

async function viewIssue(m) {
  const id = m[1];
  const t = await api('GET', `/api/issues/${id}`);
  const reply = h('textarea', { rows: 3, maxlength: 2000, placeholder: t.opened_side === 'CITIZEN' && S.user.role !== 'ADMIN'
    ? 'Reply to the citizen. They receive it by SMS or email.' : 'Write a reply' });
  const out = h('div');
  const send = async e => {
    e.preventDefault();
    await guard(async () => { await api('POST', `/api/issues/${id}/messages`, { message: reply.value.trim() }); toast('ok', 'Reply sent'); route(); }, out);
  };
  const status = h('select', { 'aria-label': 'Status', onchange: () => guard(async () => {
    await api('POST', `/api/issues/${id}/status`, { status: status.value }); toast('ok', `Issue marked ${STATUS_LABEL[status.value].toLowerCase()}`); route();
  }, out) }, Object.entries(STATUS_LABEL).map(([k, v]) => h('option', { value: k, selected: k === t.status }, v)));
  const about = t.item_type === 'batch_record' ? h('a', { href: `#/batch/${t.item_ref.split(':')[0]}` }, `Batch record ${t.item_ref}`)
    : t.item_type === 'reference' ? h('a', { href: `#/p2g/reference/${t.item_ref}` }, `Reference ${t.item_ref}`) : t.item_ref || 'Not linked';
  const kv = pairs => h('dl', { class: 'kv' }, pairs.filter(Boolean).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
  const msgsBox = h('div', {}, loading());
  set(h('a', { class: 'back-link', href: '#/issues' }, lucide('arrowLeft'), 'All issues'),
    pageHead('lifeBuoy', `${t.number}: ${t.subject}`, `${t.agency_name} · opened by ${SIDE[t.opened_side].toLowerCase()} ${t.opened_by} ${fmtDate(t.created_at)}`),
    h('div', { class: 'issue-grid' },
      h('section', { class: 'card thread' }, h('h3', {}, 'Conversation'),
        t.thread.map(x => h('article', { class: `tm tm-${x.role === 'CITIZEN' ? 'cit' : x.role === 'ADMIN' ? 'adm' : 'agy'}` },
          h('header', {}, h('b', {}, x.author), h('span', { class: 'role-tag' }, x.roleLabel), h('small', {}, fmtDate(x.created_at))),
          h('p', {}, x.body))),
        h('form', { class: 'reply', onsubmit: send }, reply, h('div', { class: 'actions' }, h('button', { class: 'primary btn-ic', type: 'submit' }, lucide('send'), 'Send reply')), out)),
      h('aside', { class: 'card' }, h('h3', {}, 'Details'),
        kv([['Status', status], ['About', about], t.transfer_id && ['Transfer ID', h('span', { class: 'mono small' }, t.transfer_id)],
          ['Opened', fmtDate(t.created_at)], ['Agency', t.agency_code],
          t.contact_phone && ['Citizen phone', h('span', { class: 'mono' }, t.contact_phone)], t.contact_email && ['Citizen email', t.contact_email]]),
        h('h3', {}, 'Audit trail'),
        table([{ label: 'When', render: r => fmtDate(r.at) }, { label: 'Who', key: 'actor' }, { label: 'Action', render: r => r.action.replace('TICKET_', '').toLowerCase() }], t.audit))),
    panel('Messages sent for this issue', null, msgsBox));
  put(msgsBox, await messagesFor('ticket', id));
}

// "Open issues" count with a link, for dashboards.
async function openIssuesCard() {
  const c = await api('GET', '/api/issues/summary').catch(() => null);
  if (!c) return null;
  return h('a', { class: 'issues-card card', href: '#/issues' }, h('span', { class: 'ic' }, lucide('lifeBuoy')),
    h('span', { class: 'tx' }, h('b', {}, `${c.open} open issue${c.open === 1 ? '' : 's'}`), h('small', {}, `${c.inProgress} in progress · ${c.resolved} resolved`)),
    lucide('chevronRight'));
}
