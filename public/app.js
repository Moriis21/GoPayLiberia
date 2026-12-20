/* global h, put, api, st, msg, tile, field, fmtDate, money, amt, table, toast, guard, download, bell, messagesFor, reportProblem, viewIssues, viewIssue,
   viewNotificationLog, viewNotifySettings, openIssuesCard */
const S = { user: null, mode: 'mock', agencies: [], p2gAgency: null, timer: null, navGroups: {}, navCollapsed: readPref('gopay.navCollapsed') === '1' };
function readPref(k) { try { return localStorage.getItem(k); } catch { return null; } }
function writePref(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } }
const root = document.getElementById('app');

// Navigation. An entry is a link [href, label, icon] or a group { group, ic, items: [links] }.
const NAV = {
  ADMIN: [['#/agencies', 'Agencies', 'agencies'], ['#/users', 'Users', 'users'],
    { group: 'Disbursements', ic: 'wallet', items: [['#/batches', 'Payment batches', 'batches'], ['#/settlement', 'Settlement summary', 'settlement']] },
    { group: 'Collections', ic: 'landmark', items: [['#/p2g/dashboard', 'Dashboard', 'dashboard'], ['#/p2g/setup', 'Services and split rules', 'rules'],
      ['#/p2g/references', 'Payment references', 'references'], ['#/p2g/reports', 'Reports', 'reports']] },
    ['#/hub', 'Switch and liquidity', 'switch'], ['#/trace', 'Trace a payment', 'trace'],
    { group: 'Support', ic: 'lifeBuoy', items: [['#/issues', 'Issues', 'lifeBuoy'], ['#/notifications', 'Notification log', 'bell'],
      ['#/notify-settings', 'Notification settings', 'settings']] }],
  MAKER: [['#/new-batch', 'New payment batch', 'newBatch'], ['#/batches', 'Batches', 'batches'], ['#/settlement', 'Settlement summary', 'settlement'],
    ['#/trace', 'Trace a payment', 'trace'], ['#/issues', 'Issues', 'lifeBuoy']],
  CHECKER: [['#/approvals', 'Waiting for approval', 'approvals'], ['#/batches', 'Batches', 'batches'], ['#/settlement', 'Settlement summary', 'settlement'],
    ['#/trace', 'Trace a payment', 'trace'], ['#/issues', 'Issues', 'lifeBuoy']],
  REVENUE_ADMIN: [['#/p2g/dashboard', 'Dashboard', 'dashboard'], ['#/p2g/setup', 'Services and split rules', 'rules'],
    ['#/p2g/references', 'Payment references', 'references'], ['#/p2g/reports', 'Reports', 'reports'], ['#/p2g/distribution', 'Distribution', 'distribution'],
    ['#/trace', 'Trace a payment', 'trace'], ['#/issues', 'Issues', 'lifeBuoy'], ['#/notify-settings', 'Notification settings', 'settings']],
};
const navLinks = role => NAV[role].flatMap(e => (Array.isArray(e) ? [e] : e.items));
const homeHash = () => navLinks(S.user.role)[0][0];
const ROLE_NAMES = { ADMIN: 'Portal administrator', MAKER: 'Maker', CHECKER: 'Checker', REVENUE_ADMIN: 'Revenue administrator' };
const MODE_BADGE = { mock: ['MOCK HUB', 'env-mock', 'Simulated switch and DFSPs. Demo data only.'],
  pivotal: ['LIVE · PIVOTAL', 'env-live', 'Connected to the hackathon switch through Pivotal'],
  sdk: ['LIVE · SDK', 'env-live', 'Connected to a Mojaloop switch through SDK adapters'] };

// ---------------- Shell ----------------
async function boot() {
  try { S.user = await api('GET', '/api/auth/me'); } catch { S.user = null; }
  if (!S.user) return renderLogin();
  S.mode = (await api('GET', '/api/admin/hub/info')).mode;
  S.agencies = await api('GET', '/api/admin/agencies');
  // Optional features (Create batch, dashboards, reports): with all of them off the portal is as before.
  S.features = await api('GET', '/api/features').catch(() => ({}));
  if (window.PortalExtras) window.PortalExtras.nav(NAV, S);
  if (S.user.role === 'REVENUE_ADMIN') S.p2gAgency = S.user.agencyId;
  else if (!S.p2gAgency) S.p2gAgency = S.agencies.find(a => a.collection_dfsp_id)?.id || null;
  window.onhashchange = route;
  if (!location.hash || location.hash === '#/') location.hash = homeHash();
  route();
  if (S.features.live && window.GoPayLive && !S.live) S.live = window.GoPayLive.connect('/api/live/portal', { change: liveChange });
}

// Live (MOBILE_DEVICE_MODE): when a bill, payment, batch or message changes, the page on screen is read again quietly
// (no loading screen, same scroll). Never while someone is typing in a field or the page is hidden.
const LIVE_VIEWS = /^\/(p2g\/(dashboard|references|distribution|reports|reference\/[A-Za-z0-9-]+)|notifications|batches|approvals|batch\/\d+|issues|issue\/\d+|dashboard|settlement|hub)$/;
let liveTimer = null;
function liveChange() {
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => {
    if (document.visibilityState !== 'visible' || !LIVE_VIEWS.test(location.hash.slice(1))) return;
    const a = document.activeElement;
    if (a && a.closest && a.closest('main') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
    if (document.querySelector('main [data-live="off"]')) return;
    const y = scrollY;
    route('quiet');
    requestAnimationFrame(() => scrollTo(0, y));
  }, 300);
}

// Static line icons (fixed markup, never user data).
const ICONS = {
  mark: '<svg viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="11" fill="#035AE8"/><path d="M20 8.5l9 3.6v6.6c0 6-3.9 10.6-9 12.6-5.1-2-9-6.6-9-12.6v-6.6z" fill="none" stroke="#fff" stroke-width="2.2" stroke-linejoin="round"/><path d="M15.6 19.8l3.1 3.1 5.8-6.1" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  payroll: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16v11H4z M4 10h16 M8 15h3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  collect: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h16 M5 17V10 M9.5 17V10 M14.5 17V10 M19 17V10 M3 8l9-4.5L21 8z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  balance: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16 M6 20h12 M4 9l4-4 M20 9l-4-4 M4 9h8 M12 9h8 M2.5 13a3.5 3.5 0 007 0L6 7z M14.5 13a3.5 3.5 0 007 0L18 7z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  user: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.8" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4.5 20c1.3-3.6 4.2-5.4 7.5-5.4s6.2 1.8 7.5 5.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8.5 10.5V8a3.5 3.5 0 017 0v2.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
  eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4l16 16 M9.9 5.8A9.7 9.7 0 0112 5.5c6 0 9.5 6.5 9.5 6.5a16.6 16.6 0 01-3 3.7 M6.3 7.4C3.9 9.2 2.5 12 2.5 12S6 18.5 12 18.5c1.6 0 3-.4 4.2-1 M9.9 10a3 3 0 004.1 4.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  shield: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7.5 3v5.5c0 4.8-3.2 8.4-7.5 9.9-4.3-1.5-7.5-5.1-7.5-9.9V6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14 M13 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};
function icon(name, cls) {
  const markup = ICONS[name].replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
  const el = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
  el.setAttribute('class', `ic ${cls || ''}`);
  return document.importNode(el, true);
}

function renderLogin() {
  const u = h('input', { id: 'auth-user', autocomplete: 'username', placeholder: 'Enter your username', required: true, autocapitalize: 'none', spellcheck: 'false' });
  const p = h('input', { id: 'auth-pass', type: 'password', autocomplete: 'current-password', placeholder: 'Enter your password', required: true });
  const eye = h('button', { type: 'button', class: 'auth-eye', 'aria-label': 'Show password', title: 'Show password' }, icon('eye'));
  eye.addEventListener('click', () => {
    const show = p.type === 'password';
    p.type = show ? 'text' : 'password';
    eye.replaceChildren(icon(show ? 'eyeOff' : 'eye'));
    eye.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    p.focus();
  });
  const out = h('div', { class: 'auth-out', role: 'alert', 'aria-live': 'polite' });
  const label = h('span', {}, 'Sign in'), arrow = icon('arrow');
  const btn = h('button', { class: 'auth-submit', type: 'submit' }, label, arrow);
  // Phone only (600px and below): button disabled until both fields are filled, inline field errors, spinner while signing in.
  const phone = () => matchMedia('(max-width: 600px)').matches;
  const uErr = h('span', { id: 'auth-user-err', class: 'auth-ferr' }), pErr = h('span', { id: 'auth-pass-err', class: 'auth-ferr' });
  const ready = () => { btn.disabled = phone() && !(u.value.trim() && p.value); };
  const mark = (inp, err, text) => { inp.closest('.auth-input').classList.toggle('invalid', !!text); err.textContent = text || ''; };
  u.addEventListener('input', () => { mark(u, uErr); ready(); });
  p.addEventListener('input', () => { mark(p, pErr); ready(); });
  matchMedia('(max-width: 600px)').addEventListener('change', ready);
  const go = async e => {
    e.preventDefault();
    if (phone()) {
      if (!u.value.trim()) mark(u, uErr, 'Enter your username');
      if (!p.value) mark(p, pErr, 'Enter your password');
      if (!u.value.trim() || !p.value) return;
      label.textContent = 'Signing in'; arrow.replaceWith(lucide('loader', 'spin'));
    }
    btn.disabled = true; btn.classList.add('busy');
    const ok = await guard(async () => { await api('POST', '/api/auth/login', { username: u.value.trim(), password: p.value }); return true; }, out);
    if (ok) return boot();
    btn.classList.remove('busy'); label.textContent = 'Sign in'; btn.querySelector('.lc.spin')?.replaceWith(arrow);
    btn.disabled = false; ready();
  };
  const support = h('div', { class: 'auth-support', hidden: true });
  const feature = (ic, title, text) => h('li', {}, h('span', { class: 'auth-fi' }, icon(ic)), h('div', {}, h('strong', {}, title), h('span', {}, text)));
  put(root, h('div', { class: 'auth' },
    h('div', { class: 'auth-frame' },
      h('section', { class: 'auth-brand' },
        h('div', { class: 'auth-logo' }, h('img', { src: '/logo.png', alt: 'GoPay Liberia' })),
        h('div', { class: 'auth-hero' },
          h('h1', {}, h('span', { class: 'l1' }, 'Pay every citizen.'), h('span', { class: 'l2' }, 'Collect every fee.')),
          h('span', { class: 'auth-rule', 'aria-hidden': 'true' }),
          h('p', { class: 'auth-lead' }, 'One secure portal for bulk disbursements and revenue collection across every wallet and bank in Liberia.'),
          h('ul', { class: 'auth-features' },
            feature('payroll', 'G2P disbursement', 'Payroll and benefits paid in minutes, approved maker and checker.'),
            feature('collect', 'P2G collection', 'Citizens pay fees by reference from any wallet or bank.'),
            feature('balance', 'Revenue split', 'Every payment split and reconciled to the cent.'))),
        h('p', { class: 'auth-foot' }, 'Loop Masters', h('i', {}), 'Mojaloop Liberia Hackathon 2026')),
      h('section', { class: 'auth-panel' },
        h('form', { class: 'auth-card', onsubmit: go },
          h('div', { class: 'auth-lockwrap' }, icon('lock', 'auth-lock')),
          h('h2', {}, 'Welcome back'),
          h('p', { class: 'auth-sub' }, 'Sign in to the government payments portal'),
          h('label', { for: 'auth-user' }, 'Username'),
          h('div', { class: 'auth-input' }, icon('user'), u), uErr,
          h('label', { for: 'auth-pass' }, 'Password'),
          h('div', { class: 'auth-input' }, icon('lock'), p, eye), pErr,
          out,
          btn,
          support),
        h('p', { class: 'auth-legal' }, 'Loop Masters', h('i', {}), 'Mojaloop Liberia Hackathon 2026')))));
  ready();
  api('GET', '/api/public/config').then(c => {
    if (!c?.supportUrl) return;
    put(support, 'Need help? ', h('a', { href: c.supportUrl, ...(c.supportUrl.startsWith('https') ? { target: '_blank', rel: 'noopener' } : {}) }, lucide('headset'), 'Contact support'));
    support.hidden = false;
  }).catch(() => {});
  u.focus();
}

function profileMenu() {
  const initials = (S.user.fullName || S.user.username).split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  const menu = h('div', { class: 'pm-menu', role: 'menu', hidden: true },
    h('div', { class: 'pm-head' }, h('span', { class: 'pm-av lg' }, initials), h('div', {}, h('b', {}, S.user.fullName), h('span', {}, S.user.username))),
    h('dl', { class: 'pm-dl' }, h('dt', {}, 'Role'), h('dd', {}, ROLE_NAMES[S.user.role] || S.user.role),
      h('dt', {}, 'Agency'), h('dd', {}, S.user.agencyCode || 'All agencies')),
    h('button', { class: 'pm-item', role: 'menuitem', type: 'button', onclick: () => { close(); changePassword(); } }, lucide('key'), 'Change password'),
    h('button', { class: 'pm-out', role: 'menuitem', onclick: logout }, lucide('logout'), 'Log out'));
  const btn = h('button', { class: 'pm-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
    h('span', { class: 'pm-av' }, initials));
  btn.setAttribute('aria-label', `Account menu for ${S.user.fullName}`);
  function close() { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); }
  btn.addEventListener('click', e => { e.stopPropagation(); menu.hidden = !menu.hidden; btn.setAttribute('aria-expanded', String(!menu.hidden)); });
  document.addEventListener('click', e => { if (!menu.contains(e.target)) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  return h('div', { class: 'pm' }, btn, menu);
}

// Any signed-in user can change their own password from the account menu.
function changePassword() {
  const pw = (id, ac) => h('input', { id, type: 'password', autocomplete: ac, required: true, maxlength: 128 });
  const cur = pw('cp-current', 'current-password'), next = pw('cp-new', 'new-password'), again = pw('cp-again', 'new-password');
  const show = h('input', { type: 'checkbox' });
  show.addEventListener('change', () => { for (const i of [cur, next, again]) i.type = show.checked ? 'text' : 'password'; });
  openDrawer({ title: 'Change password', submitText: 'Change password',
    sections: [
      fsec('Current password', fld('Current password', cur)),
      fsec('New password', fld('New password', next, 'At least 10 characters. Use a mix of letters, numbers and symbols.'), fld('Confirm new password', again)),
      h('label', { class: 'check cp-show' }, show, 'Show passwords')],
    onSubmit: async () => {
      if (next.value.length < 10) throw new Error('The new password must be at least 10 characters');
      if (next.value !== again.value) throw new Error('The new passwords do not match');
      if (next.value === cur.value) throw new Error('The new password must be different from the current one');
      await api('POST', '/api/auth/password', { currentPassword: cur.value, newPassword: next.value });
      toast('ok', 'Your password has been changed. Use the new password next time you sign in.');
    } });
}

async function logout() {
  await api('POST', '/api/auth/logout');
  S.user = null; location.hash = ''; document.body.classList.remove('nav-open', 'nav-collapsed'); renderLogin();
}

function shell(content) {
  const [label, cls, tip] = MODE_BADGE[S.mode] || MODE_BADGE.mock;
  const here = location.hash;
  const isActive = href => here === href || here.startsWith(href + '/') || (href === '#/batches' && /^#\/batch\//.test(here))
    || (href === '#/issues' && /^#\/issue\//.test(here)) || (href === '#/p2g/references' && /^#\/p2g\/reference\//.test(here));
  const link = ([href, text, ic], child) => h('a', { href, class: `nav-item${child ? ' nav-child' : ''}${isActive(href) ? ' active' : ''}`,
    'aria-current': isActive(href) ? 'page' : null, title: text },
  child ? null : lucide(ic), h('span', { class: 'nav-text' }, text));
  const entries = NAV[S.user.role].map(e => {
    if (Array.isArray(e)) return link(e);
    const hasActive = e.items.some(([href]) => isActive(href));
    if (hasActive || S.navGroups[e.group] === undefined) S.navGroups[e.group] = hasActive;
    const open = S.navGroups[e.group];
    const list = h('div', { class: 'nav-sub', hidden: !open }, e.items.map(i => link(i, true)));
    const head = h('button', { type: 'button', class: `nav-item nav-group${hasActive ? ' has-active' : ''}`, 'aria-expanded': String(open), title: e.group },
      lucide(e.ic), h('span', { class: 'nav-text' }, e.group), lucide('chevron', 'nav-chev'));
    head.addEventListener('click', () => {
      if (document.body.classList.contains('nav-collapsed')) { setCollapsed(false); S.navGroups[e.group] = true; }
      else S.navGroups[e.group] = !S.navGroups[e.group];
      list.hidden = !S.navGroups[e.group];
      head.setAttribute('aria-expanded', String(S.navGroups[e.group]));
    });
    return h('div', { class: 'nav-block' }, head, list);
  });
  const toggle = h('button', { type: 'button', class: 'nav-toggle', 'aria-label': 'Collapse or expand the menu' }, lucide('menu'));
  toggle.addEventListener('click', () => {
    if (matchMedia('(max-width: 860px)').matches) document.body.classList.remove('nav-open');
    else setCollapsed(!document.body.classList.contains('nav-collapsed'));
  });
  const nav = h('nav', { class: 'side', id: 'side-nav', 'aria-label': 'Main' },
    h('div', { class: 'side-head' },
      h('a', { class: 'side-brand', href: '#/', 'aria-label': 'GoPay Liberia home' }, h('img', { src: '/logo.png', alt: 'GoPay Liberia' })),
      toggle),
    h('div', { class: 'side-links' }, entries,
      ['ADMIN', 'REVENUE_ADMIN'].includes(S.user.role) ? whenPhoneOn(h('button', { type: 'button', class: 'nav-item', title: 'Citizen phone',
        onclick: () => { document.body.classList.remove('nav-open'); openPhone(); } }, lucide('smartphone'), h('span', { class: 'nav-text' }, 'Citizen phone'))) : null),
    h('div', { class: 'side-foot' }, h('span', {}, 'Built by ', h('b', {}, 'Loop Masters')), h('span', { class: 'ver' }, 'v0.1.0')));
  nav.addEventListener('click', e => { if (e.target.closest('a.nav-item')) document.body.classList.remove('nav-open'); });
  const opener = h('button', { type: 'button', class: 'nav-open-btn', 'aria-label': 'Open the menu', 'aria-controls': 'side-nav' }, lucide('menu'));
  opener.addEventListener('click', () => document.body.classList.add('nav-open'));
  const scrim = h('div', { class: 'nav-scrim', 'aria-hidden': 'true' });
  scrim.addEventListener('click', () => document.body.classList.remove('nav-open'));
  document.body.classList.toggle('nav-collapsed', S.navCollapsed);
  put(root,
    h('header', { class: 'top' },
      opener,
      h('a', { class: 'top-brand', href: '#/', 'aria-label': 'GoPay Liberia home' }, h('img', { src: '/logo.png', alt: 'GoPay Liberia' })),
      h('span', { class: 'top-org' }, S.user.agencyName || 'Portal administration'),
      h('span', { class: `env ${cls}`, title: tip }, h('i', {}), label),
      bell(),
      profileMenu()),
    h('div', { class: 'layout' }, nav, scrim, h('main', { id: 'main' }, content)));
}
function setCollapsed(on) {
  S.navCollapsed = on;
  document.body.classList.toggle('nav-collapsed', on);
  writePref('gopay.navCollapsed', on ? '1' : '0');
}

const loading = text => h('div', { class: 'state' }, lucide('loader', 'spin'), h('p', {}, text || 'Loading…'));
const emptyState = (title, text) => h('div', { class: 'state' }, lucide('inbox'), h('b', {}, title), text ? h('p', {}, text) : null);

function route(how) {
  clearInterval(S.timer);
  const hash = location.hash.slice(1);
  const views = [
    [/^\/agencies$/, viewAgencies], [/^\/users$/, viewUsers], [/^\/batches$/, () => viewBatches()], [/^\/approvals$/, () => viewBatches('PENDING_APPROVAL')],
    [/^\/new-batch(?:\/(\d+))?$/, m => viewNewBatch(m)], [/^\/batch\/(\d+)$/, m => viewBatch(m)], [/^\/settlement$/, viewSettlement],
    [/^\/hub$/, viewHub], [/^\/trace$/, viewTrace], [/^\/p2g\/dashboard$/, viewP2gDashboard], [/^\/p2g\/setup$/, viewP2gSetup],
    [/^\/p2g\/references$/, viewP2gReferences], [/^\/p2g\/reports$/, viewP2gReports], [/^\/p2g\/distribution$/, viewP2gDistribution],
    [/^\/p2g\/reference\/([A-Za-z0-9-]+)$/, m => openReference(m[1])], [/^\/issues$/, viewIssues], [/^\/issue\/(\d+)$/, m => viewIssue(m)],
    [/^\/notifications$/, viewNotificationLog], [/^\/notify-settings$/, viewNotifySettings],
    ...((window.PortalExtras && window.PortalExtras.views()) || []),
  ];
  for (const [re, fn] of views) {
    const m = re.exec(hash);
    if (m) { if (how !== 'quiet') shell(loading()); guard(() => fn(m), mainEl()); return; }
  }
  location.hash = homeHash();
}
const mainEl = () => document.querySelector('main');
const set = (...c) => put(mainEl(), ...c);

// ---------------- Admin: agencies and users (G2P-01, G2P-02) ----------------
// ---------------- Shared building blocks: list panel and side form ----------------
// A list panel: search, filters and the page's main action in one header bar, the table flush underneath.
function filterTable({ cols, rows, search, placeholder, filters = [], onClick, noun = 'items', actions, label }) {
  const q = search ? h('input', { type: 'search', placeholder: placeholder || 'Search', 'aria-label': placeholder || 'Search' }) : null;
  const sels = filters.map(f => {
    const values = [...new Set(rows.map(f.get).flat().filter(v => v !== null && v !== undefined && v !== ''))].sort();
    return { f, el: h('select', { 'aria-label': f.label }, h('option', { value: '' }, f.all || `All ${f.label.toLowerCase()}`),
      (f.options || values.map(v => [v, f.text ? f.text(v) : v])).map(([v, t]) => h('option', { value: v }, t))) };
  });
  const count = h('span', { class: 'pb-count' });
  const body = h('div', { class: 'panel-body' });
  const clear = h('button', { type: 'button', class: 'link-btn', hidden: true }, 'Clear filters');
  const draw = () => {
    const term = q ? q.value.trim().toLowerCase() : '';
    const shown = rows.filter(r => (!term || search.some(k => String((typeof k === 'function' ? k(r) : r[k]) ?? '').toLowerCase().includes(term)))
      && sels.every(({ f, el }) => !el.value || [].concat(f.get(r)).map(String).includes(el.value)));
    clear.hidden = !term && sels.every(({ el }) => !el.value);
    const one = { agencies: 'agency', batches: 'batch', references: 'reference', aliases: 'alias', services: 'service', transfers: 'transfer', users: 'user' }[noun] || noun;
    const n = k => `${k} ${k === 1 ? one : noun}`;
    count.textContent = shown.length === rows.length ? n(rows.length) : `${shown.length} of ${n(rows.length)}`;
    put(body, shown.length ? table(cols, shown, onClick)
      : emptyState(rows.length ? `No ${noun} match` : `No ${noun} yet`, rows.length ? 'Try another search or clear the filters.' : null));
  };
  if (q) q.addEventListener('input', draw);
  sels.forEach(({ el }) => el.addEventListener('change', draw));
  clear.addEventListener('click', () => { if (q) q.value = ''; sels.forEach(({ el }) => { el.value = ''; }); draw(); });
  draw();
  return h('section', { class: 'panel' },
    h('div', { class: 'panel-bar' },
      label ? h('h2', { class: 'panel-label' }, label) : null,
      q ? h('div', { class: 'search' }, lucide('trace'), q) : null,
      sels.length ? h('div', { class: 'pb-filters' }, sels.map(x => x.el)) : null, clear,
      h('div', { class: 'pb-right' }, count, actions || null)),
    body);
}

// Plain panel with a header bar (label and actions) around any content.
function panel(label, actions, ...content) {
  return h('section', { class: 'panel' },
    h('div', { class: 'panel-bar' }, label ? h('h2', { class: 'panel-label' }, label) : null, h('div', { class: 'pb-right' }, actions || null)),
    h('div', { class: 'panel-body' }, content));
}

// Small form helpers for side panels.
const fgrid = (...fields) => h('div', { class: 'fgrid' }, fields);
const fld = (label, input, hint) => h('div', { class: 'fld' }, h('label', {}, label), input, hint ? h('span', { class: 'fhint' }, hint) : null);
const fsec = (title, ...rows) => h('fieldset', { class: 'fsec' }, h('legend', {}, title), rows);
const actionBtn = (text, ic, onclick, cls = 'primary') => h('button', { class: `${cls} btn-ic`, type: 'button', onclick }, ic ? lucide(ic) : null, text);

// Side panel form. Opens on the right; Esc, the close button, Cancel or a click outside closes it.
function openDrawer({ title, sections, submitText, onSubmit, extraButtons = [], after, wide }) {
  const out = h('div', { class: 'dr-out', role: 'alert' });
  const submit = h('button', { class: 'primary', type: 'submit' }, submitText);
  const close = () => { wrap.classList.add('closing'); setTimeout(() => wrap.remove(), 160); document.removeEventListener('keydown', esc); };
  const esc = e => { if (e.key === 'Escape') close(); };
  const form = h('form', { class: `dr-panel${wide ? ' wide' : ''}`, onsubmit: async e => {
    e.preventDefault(); submit.disabled = true;
    const ok = await guard(async () => { await onSubmit(out); return true; }, out);
    submit.disabled = false;
    if (ok) close();
  } },
    h('div', { class: 'dr-head' }, h('h3', {}, title), h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => close() }, lucide('close'))),
    h('div', { class: 'dr-body' }, sections, after || null),
    h('div', { class: 'dr-foot' }, out, h('div', { class: 'dr-btns' }, h('button', { type: 'button', onclick: () => close() }, 'Cancel'), extraButtons, submit)));
  const wrap = h('div', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, onclick: e => { if (e.target === wrap) close(); } }, form);
  document.body.appendChild(wrap);
  document.addEventListener('keydown', esc);
  setTimeout(() => form.querySelector('input:not([type=checkbox]), select')?.focus(), 50);
  return { close, out };
}

const chips = list => h('span', { class: 'chips' }, (list || []).map(c => h('span', { class: 'chip' }, c)));
const stack = (main, sub, mono) => h('div', { class: 'stack' }, h('span', { class: mono ? 'mono' : '' }, main || ''), sub ? h('span', { class: 'sub2' }, sub) : null);

async function viewAgencies() {
  const list = await api('GET', '/api/admin/agencies');
  const register = () => {
    const f = { name: h('input', { required: true }), code: h('input', { required: true, maxlength: 10, style: 'text-transform:uppercase' }),
      contactPerson: h('input'), contactEmail: h('input', { type: 'email' }),
      usd: h('input', { type: 'checkbox', checked: true }), lrd: h('input', { type: 'checkbox' }),
      payerDfspId: h('input', { placeholder: 'gov-payer-dfsp' }), fundingAccount: h('input', { placeholder: 'MOF-PAYROLL' }),
      collectionDfspId: h('input', { placeholder: 'agency-dfsp' }) };
    openDrawer({ title: 'Register agency', submitText: 'Register agency',
      sections: [
        fsec('Agency', fgrid(fld('Agency name', f.name), fld('Agency code', f.code, 'Up to 10 letters, e.g. MOH'))),
        fsec('Contact', fgrid(fld('Contact person', f.contactPerson), fld('Contact email', f.contactEmail))),
        fsec('Disbursements (G2P)', fld('Funding currency', h('div', { class: 'checks' }, h('label', { class: 'check' }, f.usd, 'USD'), h('label', { class: 'check' }, f.lrd, 'LRD'))),
          fgrid(fld('Payer DFSP', f.payerDfspId), fld('Funding account', f.fundingAccount))),
        fsec('Collections (P2G)', fld('Collection DFSP', f.collectionDfspId, 'Leave empty if the agency does not collect payments'))],
      onSubmit: async () => {
        const a = await api('POST', '/api/admin/agencies', { name: f.name.value, code: f.code.value.toUpperCase(), contactPerson: f.contactPerson.value,
          contactEmail: f.contactEmail.value, currencies: [f.usd.checked && 'USD', f.lrd.checked && 'LRD'].filter(Boolean),
          payerDfspId: f.payerDfspId.value, fundingAccount: f.fundingAccount.value, collectionDfspId: f.collectionDfspId.value });
        toast('ok', `Agency ${a.code} registered and active`);
        S.agencies = await api('GET', '/api/admin/agencies'); viewAgencies();
      } });
  };
  set(filterTable({ noun: 'agencies', rows: list, placeholder: 'Search agencies',
    actions: actionBtn('Register agency', 'plus', register),
    search: ['code', 'name', 'contact_person', 'contact_email', 'payer_dfsp_id', 'funding_account', 'collection_dfsp_id'],
    filters: [{ label: 'Status', all: 'All statuses', get: r => r.status, text: v => v.charAt(0) + v.slice(1).toLowerCase() },
      { label: 'Currency', all: 'All currencies', get: r => r.currencies },
      { label: 'Use', all: 'All uses', get: r => (r.collection_dfsp_id ? 'collects' : 'pays'), options: [['pays', 'Pays out only'], ['collects', 'Also collects']] }],
    cols: [
      { label: 'Agency', render: r => h('div', { class: 'stack' }, h('b', {}, r.name), h('span', { class: 'code-tag' }, r.code)) },
      { label: 'Contact', render: r => stack(r.contact_person, r.contact_email) },
      { label: 'Currencies', render: r => chips(r.currencies) },
      { label: 'Pays from (G2P)', render: r => stack(r.funding_account, r.payer_dfsp_id, true) },
      { label: 'Collects into (P2G)', render: r => (r.collection_dfsp_id ? stack(r.collection_dfsp_id, 'collection DFSP', true) : h('span', { class: 'muted' }, 'Not set')) },
      { label: 'Status', render: r => st(r.status) }] }));
}

async function viewUsers() {
  const list = await api('GET', '/api/admin/users');
  const add = () => {
    const f = { username: h('input', { required: true, autocapitalize: 'none' }), fullName: h('input', { required: true }),
      password: h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: 10 }),
      email: h('input', { type: 'email', autocomplete: 'off', placeholder: 'Optional: for email copies of tasks' }),
      role: h('select', {}, ['MAKER', 'CHECKER', 'REVENUE_ADMIN', 'ADMIN'].map(r => h('option', { value: r }, ROLE_NAMES[r]))),
      agencyId: h('select', {}, S.agencies.map(a => h('option', { value: a.id }, `${a.code} · ${a.name}`))) };
    openDrawer({ title: 'Add user', submitText: 'Create user',
      sections: [
        fsec('Account', fld('Username', f.username, 'e.g. moh.maker'), fld('Full name', f.fullName), fld('Password', f.password, 'At least 10 characters'),
          fld('Email', f.email)),
        fsec('Access', fgrid(fld('Role', f.role), fld('Agency', f.agencyId)))],
      onSubmit: async () => {
        await api('POST', '/api/admin/users', { username: f.username.value.trim(), fullName: f.fullName.value, password: f.password.value,
          role: f.role.value, agencyId: Number(f.agencyId.value), email: f.email.value.trim() || undefined });
        toast('ok', `User ${f.username.value.trim()} created`); viewUsers();
      } });
  };
  const initials = n => String(n || '').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  set(filterTable({ noun: 'users', rows: list, placeholder: 'Search users',
    actions: actionBtn('Add user', 'userPlus', add),
    search: ['username', 'full_name', 'agency_code', r => ROLE_NAMES[r.role]],
    filters: [{ label: 'Role', all: 'All roles', get: r => r.role, text: v => ROLE_NAMES[v] || v },
      { label: 'Agency', all: 'All agencies', get: r => r.agency_code || 'ALL', text: v => (v === 'ALL' ? 'Portal (no agency)' : v) }],
    cols: [
      { label: 'User', render: r => h('div', { class: 'who' }, h('span', { class: 'av' }, initials(r.full_name)), stack(r.full_name, r.username)) },
      { label: 'Role', render: r => h('span', { class: `role-tag role-${r.role}` }, ROLE_NAMES[r.role] || r.role) },
      { label: 'Agency', render: r => (r.agency_code ? h('span', { class: 'code-tag' }, r.agency_code) : h('span', { class: 'muted' }, 'All agencies')) },
      { label: 'Email', render: r => (r.email ? r.email : h('span', { class: 'muted' }, 'None')) },
      { label: 'Created', render: r => fmtDate(r.created_at) }],
    onClick: u => {
      const email = h('input', { type: 'email', value: u.email || '', placeholder: 'name@agency.gov.lr' });
      openDrawer({ title: `Email for ${u.username}`, submitText: 'Save email',
        sections: [fsec('Email copies', h('p', { class: 'small muted' }, 'With an email, this user also gets email copies of their in-app tasks, such as batches waiting for approval. Leave empty to stop.'), fld('Email', email))],
        onSubmit: async () => { await api('PUT', `/api/admin/users/${u.id}/email`, { email: email.value.trim() }); toast('ok', `Email for ${u.username} saved`); viewUsers(); } });
    } }));
}


// ---------------- G2P batches ----------------

function viewNewBatch(m) {
  const parentId = m && m[1];
  const f = { programme: h('input', { placeholder: 'e.g. Civil service payroll' }), period: h('input', { placeholder: 'e.g. 2026-11' }),
    controlCount: h('input', { type: 'number', min: 0 }), usd: h('input', { inputmode: 'decimal', placeholder: '0.00' }),
    lrd: h('input', { inputmode: 'decimal', placeholder: '0.00' }), scheduledAt: h('input', { type: 'datetime-local' }),
    parentBatchId: h('input', { value: parentId || '', placeholder: 'only when resubmitting failed records' }),
    file: h('input', { type: 'file', accept: '.csv,.xlsx' }) };
  const out = h('div'), mapBox = h('div');
  let mapping;
  const submit = async e => {
    e?.preventDefault();
    if (!f.file.files[0]) return put(out, msg('err', 'Choose the payment file'));
    const fd = new FormData();
    fd.append('file', f.file.files[0]);
    for (const k of ['programme', 'period', 'controlCount', 'parentBatchId']) fd.append(k, f[k].value);
    fd.append('controlTotalUSD', f.usd.value); fd.append('controlTotalLRD', f.lrd.value);
    if (f.scheduledAt.value) fd.append('scheduledAt', new Date(f.scheduledAt.value).toISOString());
    if (mapping) fd.append('mapping', JSON.stringify(mapping));
    put(out, msg('info', 'Uploading…'));
    try {
      const b = await api('POST', '/api/g2p/batches', null, { form: fd });
      location.hash = `#/batch/${b.id}`;
    } catch (err) {
      if (err.body?.code === 'MAPPING') return showMapping(err.body.details);
      put(out, msg('err', err.message));
    }
  };
  // G2P-B1: map columns of a non-template export.
  const showMapping = d => {
    put(out, msg('warn', 'This file is not in the template format. Match each field to a column in your file, then upload again.'));
    const selects = {};
    const fields = ['row_no', 'beneficiary_name', 'beneficiary_id', 'id_type', 'id_value', 'payee_dfsp_id', 'amount', 'currency', 'description'];
    put(mapBox, h('div', { class: 'card' }, h('h3', {}, 'Map your columns'),
      h('div', { class: 'grid g3' }, fields.map(k => {
        selects[k] = h('select', {}, h('option', { value: '' }, '(not in file)'), d.headers.map(x => h('option', { value: x }, x)));
        return field(k, selects[k]);
      })),
      h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => {
        mapping = Object.fromEntries(Object.entries(selects).map(([k, s]) => [k, s.value || null]));
        submit();
      } }, 'Use this mapping and upload'))));
  };
  set(parentId ? h('h1', {}, `Resubmit corrected records from batch #${parentId}`) : null,
    h('div', { class: 'actions' }, h('button', { onclick: () => download('/api/g2p/template.csv') }, 'Download CSV template'),
      h('button', { onclick: () => download('/api/g2p/template.xlsx') }, 'Download Excel template'),
      parentId ? h('button', { onclick: () => download(`/api/g2p/batches/${parentId}/failed.csv`) }, `Export failed records of #${parentId}`) : null),
    h('form', { class: 'card', onsubmit: submit },
      h('div', { class: 'row' }, field('Programme or payroll name', f.programme), field('Payment period', f.period)),
      h('div', { class: 'row' }, field('Control count (number of records)', f.controlCount), field('Control total USD', f.usd), field('Control total LRD', f.lrd)),
      h('div', { class: 'row' }, field('Run at (optional schedule)', f.scheduledAt), field('Original batch (resubmission)', f.parentBatchId)),
      field('Payment file (.csv or .xlsx)', f.file),
      h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Upload file')), out), mapBox);
}

async function viewBatch(m) {
  const id = m[1];
  let tab = 'records';
  const body = h('div');
  const load = async () => {
    const b = await api('GET', `/api/g2p/batches/${id}`);
    const records = await api('GET', `/api/g2p/batches/${id}/records`);
    const role = S.user.role;
    const vs = b.validation_summary || {};
    const out = h('div');
    const act = (label, fn, cls) => h('button', { class: cls, onclick: () => guard(async () => { await fn(); await load(); }, out) }, label);
    const reason = h('input', { placeholder: 'Reason for rejecting' });
    const actions = [];
    if (role === 'MAKER' && b.status === 'UPLOADED') actions.push(act('Validate file', () => api('POST', `/api/g2p/batches/${id}/validate`), 'primary'));
    if (role === 'MAKER' && b.status === 'VALIDATION_ERRORS' && !vs.fileErrors?.length && vs.validCount)
      actions.push(act(`Exclude ${vs.errorCount} invalid row(s)`, () => api('POST', `/api/g2p/batches/${id}/exclude-invalid`)));
    if (role === 'MAKER' && b.status === 'VALIDATED') actions.push(act('Submit for approval', () => api('POST', `/api/g2p/batches/${id}/submit`), 'primary'));
    if (role === 'CHECKER' && b.status === 'PENDING_APPROVAL') {
      actions.push(act('Approve and pay', () => api('POST', `/api/g2p/batches/${id}/approve`), 'ok'));
      actions.push(h('span', { style: 'display:flex;gap:6px;flex:1;min-width:280px' }, reason,
        act('Reject', () => api('POST', `/api/g2p/batches/${id}/reject`, { reason: reason.value }), 'danger')));
    }
    if (['MAKER', 'CHECKER'].includes(role) && b.status === 'HELD_INSUFFICIENT_FUNDS')
      actions.push(act('Re-check funds and run', () => api('POST', `/api/g2p/batches/${id}/retry-funds`), 'primary'));
    const failed = records.filter(r => r.status === 'FAILED').length;
    if (failed) actions.push(h('button', { onclick: () => download(`/api/g2p/batches/${id}/failed.csv`) }, `Export ${failed} failed record(s)`));
    if (failed && role === 'MAKER' && ['COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED'].includes(b.status))
      actions.push(h('button', { onclick: () => { location.hash = `#/new-batch/${id}`; } }, 'Resubmit corrected records'));
    actions.push(h('button', { onclick: () => download(`/api/g2p/batches/${id}/report.csv`) }, 'Disbursement report (CSV)'));
    actions.push(h('button', { onclick: () => download(`/api/g2p/batches/${id}/report.pdf`) }, 'Disbursement report (PDF)'));

    const d = b.dashboard;
    const byStatus = d.byStatus;
    const funds = ['PENDING_APPROVAL', 'APPROVED', 'HELD_INSUFFICIENT_FUNDS', 'SCHEDULED'].includes(b.status)
      ? await api('GET', `/api/g2p/batches/${id}/funds`).catch(() => null) : null;

    const tabs = h('div', { class: 'tabs' }, [['records', `Records (${records.length})`], ['notifications', 'Beneficiary SMS'], ['messages', 'Messages'], ['recon', 'Reconciliation'], ['audit', 'Audit trail']]
      .map(([k, l]) => h('button', { class: tab === k ? 'active' : '', onclick: () => { tab = k; load(); } }, l)));
    const tabBody = h('div');
    const igHost = h('div');   // payroll integrity check (checker, before approval)
    put(body, 
      h('h1', {}, `Batch #${b.id}: ${b.programme}`),
      h('p', { class: 'sub' }, `${b.agency_name} · period ${b.period} · ${S.features?.manualBatch && b.source === 'Portal' ? 'created in the portal' : 'uploaded'} by ${b.created_by} ${fmtDate(b.created_at)}`,
        b.parent_batch_id ? h('span', {}, ' · resubmission of ', h('a', { href: `#/batch/${b.parent_batch_id}` }, `#${b.parent_batch_id}`)) : null),
      h('div', { class: 'row', style: 'align-items:center' }, h('div', {}, st(b.status)),
        h('div', { class: 'small muted' }, b.submitted_by ? `Submitted by ${b.submitted_by}` : '', b.decided_by ? ` · decided by ${b.decided_by}` : '',
          b.scheduled_at ? ` · scheduled for ${fmtDate(b.scheduled_at)}` : '')),
      b.status_message ? msg(b.status === 'HELD_INSUFFICIENT_FUNDS' ? 'err' : 'warn', b.status_message) : null,
      b.reject_reason ? msg('err', `Rejected: ${b.reject_reason}`) : null,
      b.status === 'UPLOADED' ? msg('info', `Uploaded: ${vs.rowCount ?? 0} row(s) from ${b.file_name || 'the file'} are stored but not checked yet. ${role === 'MAKER' ? 'Select Validate file to check every row against the control totals.' : 'The maker validates the file next.'}`) : null,
      vs.fileErrors?.length ? msg('err', `File errors: ${vs.fileErrors.join(' · ')}. Correct the file or the control totals and upload again.`) : null,
      b.status === 'VALIDATION_ERRORS' && !vs.fileErrors?.length ? msg('warn', `${vs.errorCount} row(s) failed validation. Fix them and upload again, or exclude them to continue with ${vs.validCount} valid row(s).`) : null,
      vs.excluded ? msg('info', `${vs.errorCount} invalid row(s) were excluded by the maker and will not be paid.`) : null,
      h('div', { class: 'actions' }, actions), out, igHost,
      (() => {
        const total = Object.values(byStatus).reduce((n, v) => n + v.count, 0);
        const done = ['COMPLETED', 'FAILED', 'REJECTED_AT_VALIDATION'].reduce((n, k) => n + (byStatus[k]?.count || 0), 0);
        return h('div', { class: 'batch-progress' }, h('div', { class: 'bp-label' }, h('b', {}, 'Progress'), h('span', {}, `${done} of ${total} records processed (${d.progressPct}%)`)),
          h('div', { class: 'progress' }, h('div', { style: `width:${d.progressPct}%` })));
      })(),
      h('div', { class: 'grid g4', style: 'margin-top:12px' },
        tile('Control total', money(b.control_totals), `${b.control_count} records`),
        tile('File total', b.status === 'UPLOADED' ? 'Not checked yet' : money(vs.fileTotals), b.status === 'UPLOADED' ? `${vs.rowCount ?? 0} rows uploaded` : `${vs.validCount ?? 0} valid · ${vs.errorCount ?? 0} with errors`),
        tile('Completed', String(byStatus.COMPLETED?.count || 0), money(byStatus.COMPLETED?.value)),
        tile('Failed', String(byStatus.FAILED?.count || 0), money(byStatus.FAILED?.value))),
      funds ? h('div', { class: 'card', style: 'margin-top:12px' }, h('h3', {}, `Funds check: paying account ${funds.lines[0]?.payerDfsp || b.payer_dfsp_id}`),
        table([{ label: 'Currency', key: 'currency' }, { label: 'Required', render: r => amt(r.required), num: true },
          { label: 'Available', render: r => amt(r.available), num: true }, { label: 'Shortfall', render: r => amt(r.shortfall), num: true },
          { label: '', render: r => st(r.shortfall === '0.00' ? 'match' : 'mismatch') }], funds.lines),
        funds.lines.map(r => r.source ? h('p', { class: 'small muted', style: 'margin:8px 0 0' }, h('b', {}, `Where the ${r.currency} figure comes from: `), r.source) : null)) : null,
      h('h2', {}, 'By payee DFSP'),
      table([{ label: 'Payee DFSP', key: 'dfsp' }, { label: 'Records', key: 'count', num: true }, { label: 'Value', render: r => money(r.value) },
        { label: 'Completed', key: 'completed', num: true }, { label: 'Completed value', render: r => money(r.completedValue) }, { label: 'Failed', key: 'failed', num: true }],
      Object.entries(d.byDfsp).map(([dfsp, v]) => ({ dfsp, ...v }))),
      h('h2', {}, 'By status'),
      table([{ label: 'Status', render: r => st(r.status) }, { label: 'Records', key: 'count', num: true }, { label: 'Value', render: r => money(r.value) }],
        Object.entries(byStatus).map(([status, v]) => ({ status, ...v }))),
      tabs, tabBody);

    if (['CHECKER', 'ADMIN'].includes(role) && b.status === 'PENDING_APPROVAL') integrityPanel(igHost, id, load);
    // After payment: the account holder name the switch returned, next to the payroll name, when they differ.
    const switchName = r => r.resolved_name && ['COMPLETED', 'FAILED'].includes(r.status)
      && r.resolved_name.trim().toLowerCase() !== String(r.beneficiary_name || '').trim().toLowerCase();
    if (tab === 'records') put(tabBody, table([
      { label: 'Row', key: 'row_no', num: true },
      { label: 'Beneficiary', render: r => switchName(r) ? h('div', { class: 'stack' }, h('span', {}, r.beneficiary_name), h('span', { class: 'sub2', title: 'Account holder name returned by the switch' }, `Switch: ${r.resolved_name}`)) : r.beneficiary_name }, { label: 'ID', key: 'beneficiary_id' },
      { label: 'Identifier', render: r => `${r.id_type || ''} ${r.id_value || ''}` }, { label: 'Payee DFSP', render: r => r.resolved_dfsp_id || r.payee_dfsp_id },
      { label: 'Amount', render: r => r.amount ? `${amt(r.amount)} ${r.currency}` : (r.raw?.amount || ''), num: true }, { label: 'Status', render: r => st(r.status) },
      { label: 'Code', key: 'error_code' }, { label: 'Reason', render: r => r.status === 'REJECTED_AT_VALIDATION' ? (r.validation_errors || []).join('; ') : (r.error_reason || '') },
      { label: 'Transfer ID', render: r => h('span', { class: 'mono' }, r.transfer_id || '') },
      ...(['MAKER', 'CHECKER'].includes(role) && records.some(x => x.status === 'FAILED') ? [{ label: '', render: r => (r.status === 'FAILED'
        ? h('button', { class: 'btn-ic small-btn', title: 'Report a problem with this payment', onclick: e => { e.stopPropagation();
          reportProblem({ itemType: 'batch_record', itemRef: `${id}:${r.row_no}`, label: `Batch #${id} row ${r.row_no}: ${r.beneficiary_name || ''}, ${r.error_reason || 'failed'}` }); } },
        lucide('flag'), 'Report') : '') }] : [])], records));
    if (tab === 'messages') put(tabBody, await messagesFor('batch', id));
    if (tab === 'notifications') {
      const n = await api('GET', `/api/g2p/batches/${id}/notifications`);
      put(tabBody, 
        table([{ label: 'Sent', render: r => fmtDate(r.sent_at) }, { label: 'DFSP', key: 'dfsp_id' }, { label: 'To', key: 'recipient' }, { label: 'Message', key: 'message' }], n));
    }
    if (tab === 'recon') {
      const rc = await api('GET', `/api/g2p/batches/${id}/reconciliation`);
      const c = rc.counts;
      put(tabBody, 
        msg(rc.matched ? 'ok' : 'warn', rc.matched ? 'Reconciled: portal and switch agree.' : 'Differences found: see below.'),
        h('div', { class: 'grid g4' }, tile('Submitted', String(c.submitted)), tile('Completed', String(c.completed)), tile('Failed', String(c.failed)),
          tile('Rejected at validation', String(c.rejectedAtValidation), c.inProgress ? `${c.inProgress} still in progress` : `${c.submitted} = ${c.completed} + ${c.failed} + ${c.rejectedAtValidation}`)),
        h('h3', {}, 'Completed value vs committed at the switch'),
        table([{ label: 'Currency', key: 'currency' }, { label: 'Portal completed', render: r => amt(r.portalCompleted), num: true },
          { label: 'Switch committed', render: r => amt(r.hubCommitted), num: true }, { label: 'Difference', render: r => amt(r.difference), num: true },
          { label: '', render: r => st(r.difference === '0.00' ? 'match' : 'mismatch') }], rc.values),
        rc.differences.length ? [h('h3', {}, 'Differences'), table([{ label: 'Row', key: 'row' }, { label: 'Transfer', key: 'transferId' }, { label: 'Issue', key: 'issue' },
          { label: 'Portal', key: 'portalAmount' }, { label: 'Switch', key: 'hubAmount' }], rc.differences)] : null);
    }
    if (tab === 'audit') {
      const a = await api('GET', `/api/g2p/batches/${id}/audit`);
      put(tabBody, 
        table([{ label: 'When', render: r => fmtDate(r.at) }, { label: 'Who', key: 'actor' }, { label: 'Action', key: 'action' },
          { label: 'Details', render: r => h('span', { class: 'mono' }, r.details ? JSON.stringify(r.details).slice(0, 220) : '') }], a));
    }
    clearInterval(S.timer);
    if (['EXECUTING', 'APPROVED'].includes(b.status)) S.timer = setInterval(() => load().catch(() => {}), 1500);
  };
  set(body);
  await guard(load, body);
}

// ---------------- Settlement summary (G2P-16) ----------------
async function viewSettlement() {
  const windows = await api('GET', '/api/admin/hub/windows');
  const win = h('select', {}, windows.map(w => h('option', { value: w.id }, `Window ${w.id} · ${w.state} · opened ${fmtDate(w.openedAt)}`)));
  const payers = [...new Set(S.agencies.map(a => a.payer_dfsp_id))];
  const payer = h('select', {}, payers.map(p => h('option', { value: p }, p)));
  const out = h('div');
  const run = () => guard(async () => {
    const q = new URLSearchParams({ windowId: win.value, payerFsp: payer.value });
    const s = await api('GET', `/api/g2p/settlement-summary?${q}`);
    put(out, 
      msg(s.matched ? 'ok' : 'warn', s.matched ? 'Per-DFSP totals agree with the switch for this window.' : 'Some DFSP totals differ from the switch.'),
      table([{ label: 'Payee DFSP', key: 'payeeDfsp' }, { label: 'Currency', key: 'currency' }, { label: 'Portal count', key: 'portalCount', num: true },
        { label: 'Portal value', render: r => amt(r.portalValue), num: true }, { label: 'Switch count', key: 'hubCount', num: true },
        { label: 'Switch value', render: r => amt(r.hubValue), num: true }, { label: '', render: r => st(r.matches ? 'match' : 'mismatch') }], s.lines),
      S.user.role === 'ADMIN' ? [h('h3', {}, 'Hub settlement report for the window (all participants)'),
        table([{ label: 'Participant', key: 'fspId' }, { label: 'Currency', key: 'currency' }, { label: 'Sent', render: r => `${r.sentCount} · ${amt(r.sentValue)}` },
          { label: 'Received', render: r => `${r.receivedCount} · ${amt(r.receivedValue)}` }, { label: 'Net', render: r => amt(r.net), num: true }], s.hubReport)] : null);
  }, out);
  set(
    h('div', { class: 'card row' }, field('Settlement window', win), S.user.role === 'ADMIN' ? field('Payer DFSP', payer) : null,
      h('div', {}, h('button', { class: 'primary', onclick: run }, 'Show summary'))), out);
  if (windows.length) run();
}

// ---------------- Hub (admin) ----------------
async function viewHub() {
  const [liq, windows] = await Promise.all([api('GET', '/api/admin/hub/liquidity'), api('GET', '/api/admin/hub/windows')]);
  const mock = S.mode === 'mock';
  const f = { fspId: h('input', { value: 'gov-payer-dfsp' }), currency: h('select', {}, h('option', {}, 'USD'), h('option', {}, 'LRD')), ndc: h('input', { placeholder: 'e.g. 20000.00' }) };
  const out = h('div');
  const parties = mock ? await api('GET', '/api/admin/hub/parties') : [];
  set(
    h('h2', {}, 'Payer DFSP liquidity'),
    table([{ label: 'DFSP', key: 'fspId' }, { label: 'Currency', key: 'currency' }, { label: 'Net debit cap', render: r => amt(r.ndc), num: true },
      { label: 'Position', render: r => amt(r.position), num: true }, { label: 'Available', render: r => amt(r.available), num: true }], liq),
    mock ? h('div', { class: 'card row', style: 'margin-top:12px' }, field('DFSP', f.fspId), field('Currency', f.currency), field('New net debit cap', f.ndc),
      h('div', {}, h('button', { onclick: () => guard(async () => { await api('POST', '/api/admin/hub/ndc', { fspId: f.fspId.value, currency: f.currency.value, ndc: f.ndc.value }); viewHub(); }, out) }, 'Set NDC'))) : null,
    out,
    h('h2', {}, 'Settlement windows'),
    mock ? h('div', { class: 'actions' }, h('button', { onclick: () => guard(async () => { await api('POST', '/api/admin/hub/windows/close'); viewHub(); }) }, 'Close current window')) : null,
    table([{ label: 'Window', key: 'id' }, { label: 'State', render: r => st(r.state) }, { label: 'Opened', render: r => fmtDate(r.openedAt) }, { label: 'Closed', render: r => fmtDate(r.closedAt) },
      { label: '', render: r => mock && r.state === 'CLOSED' ? h('button', { onclick: e => { e.stopPropagation(); guard(async () => { await api('POST', `/api/admin/hub/windows/${r.id}/settle`); viewHub(); }); } }, 'Settle') : '' }], windows),
    mock ? [h('h2', {}, 'Registered parties (simulator DFSPs)'),
      table([{ label: 'Type', key: 'id_type' }, { label: 'Identifier', key: 'id_value' }, { label: 'DFSP', key: 'fsp_id' }, { label: 'Name', key: 'name' },
        { label: 'Balance', render: r => money(r.balance) }, { label: 'Test behaviour', key: 'behaviour' }], parties)] : null);
}

// ---------------- Trace (CR-02) ----------------
function viewTrace() {
  const q = h('input', { placeholder: 'Transfer ID, payment reference, or batch:row (e.g. 3:14)' });
  const out = h('div');
  const run = e => { e.preventDefault(); guard(async () => {
    const t = await api('GET', `/api/trace?q=${encodeURIComponent(q.value)}`);
    const steps = [];
    if (t.g2p) steps.push(['Business record', `Batch #${t.g2p.batch.id} row ${t.g2p.record.row_no}: ${t.g2p.record.beneficiary_name}, ${t.g2p.record.amount} ${t.g2p.record.currency}, ${t.g2p.record.status}`]);
    if (t.p2g) steps.push(['Business record', `Reference ${t.p2g.obligation.reference}: ${t.p2g.obligation.taxpayer_name}, ${t.p2g.obligation.amount_due} ${t.p2g.obligation.currency}, ${t.p2g.obligation.status}`]);
    steps.push(['Mojaloop transfer ID', t.transferId || '(not sent)']);
    if (t.switch) steps.push(['At the switch', t.switch.state === 'COMMITTED' ? `COMMITTED ${t.switch.amount} ${t.switch.currency}, ${t.switch.payerFsp} → ${t.switch.payeeFsp}, window ${t.switch.windowId}` : t.switch.state]);
    if (t.p2g?.split) steps.push(['Split record', `G ${t.p2g.split.gross} = A ${t.p2g.split.agency_share} + B ${t.p2g.split.partner_share} + hub ${t.p2g.split.hub_fee} + DFSP ${t.p2g.split.dfsp_fee} + N ${t.p2g.split.treasury_share} (rule v${t.p2g.split.rule_version})`]);
    if (t.p2g?.receipts?.length) steps.push(['Receipts', t.p2g.receipts.map(r => `${r.party}: ${r.receipt_no}`).join(', ')]);
    if (t.notifications?.length) steps.push(['Beneficiary notification', t.notifications[0].message]);
    put(out, h('div', { class: 'card' }, h('dl', { class: 'kv' }, steps.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]))),
      h('details', {}, h('summary', {}, 'Full trace data'), h('pre', { class: 'json' }, JSON.stringify(t, null, 2))));
  }, out); };
  set(
    h('form', { class: 'card row', onsubmit: run }, field('Search', q), h('div', {}, h('button', { class: 'primary', type: 'submit' }, 'Trace'))), out);
  if (S.traceQuery) { q.value = S.traceQuery; S.traceQuery = null; run(new Event('submit')); }
}

// ---------------- P2G ----------------
function agencyPicker(onChange) {
  if (S.user.role !== 'ADMIN') return null;
  const sel = h('select', { onchange: () => { S.p2gAgency = Number(sel.value); onChange(); } },
    S.agencies.filter(a => a.collection_dfsp_id).map(a => h('option', { value: a.id, selected: a.id === S.p2gAgency }, `${a.code} · ${a.name}`)));
  return h('div', { class: 'agency-bar' }, h('label', {}, 'Collecting agency'), sel);
}
const aq = (extra = {}) => new URLSearchParams({ ...(S.user.role === 'ADMIN' ? { agencyId: S.p2gAgency } : {}), ...extra }).toString();
const monthStart = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString().slice(0, 10); };
const nextMonth = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10); };

// ---------------- P2G dashboard (RS-10) ----------------
const CURRENCY_NAMES = { LRD: 'Liberian dollar', USD: 'US dollar' };
const isoDay = d => d.toISOString().slice(0, 10);
const addDays = (day, n) => { const d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return isoDay(d); };
// Citizen phone simulator (PHONE_SIMULATOR_ENABLED). The citizen's number and email go to the phone page through this
// browser's storage, not the address bar. Everything here is hidden when the simulator is off.
let phoneCfg = null;
const phoneConfig = () => (phoneCfg ||= fetch('/api/phone/config').then(r => r.json()).catch(() => ({ enabled: false })));
const whenPhoneOn = el => { el.hidden = true; phoneConfig().then(c => { el.hidden = !c.enabled; }); return el; };
let phoneWin = null;
// Opens the phone in its own phone-sized window (a normal tab on a phone), or brings back the one already open.
// An open phone window picks up the new citizen through the storage event; "show" opens that bill's SMS.
function openPhone(state) {
  if (state) {
    try { localStorage.setItem('gopay.phone', JSON.stringify({ ...JSON.parse(localStorage.getItem('gopay.phone') || '{}'), mode: 'smart', ...state })); } catch { /* storage blocked */ }
  }
  const small = matchMedia('(max-width: 760px), (pointer: coarse)').matches;
  if (!phoneWin || phoneWin.closed) {
    phoneWin = window.open('', 'gopay-phone', small ? '' : 'popup,width=420,height=900');
    if (!phoneWin) return toast('err', 'The browser blocked the phone window. Allow pop-ups for this site and try again.');
    let fresh = true; try { fresh = !/\/phone(\.html)?$/.test(phoneWin.location.pathname); } catch { /* still loading */ }
    if (fresh) phoneWin.location.href = '/phone.html';
  }
  phoneWin.focus();
}
const citizenState = o => ({ msisdn: o.citizen_msisdn, email: (o.citizen_email || '').toLowerCase() });
function citizenPhoneButton(o) {
  return whenPhoneOn(h('button', { onclick: () => openPhone(citizenState(o)) }, lucide('smartphone'), 'Open citizen phone'));
}
const longDate = day => new Date(day + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const fmtMoney = v => Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pctOf = (part, whole) => (Number(whole) ? `${(Number(part) / Number(whole) * 100).toFixed(1)}% of G` : '');

function metricCard({ label, value, currency, foot, extra, ic, tone, primary, wide, onClick }) {
  return h('button', { class: `metric tone-${tone}${primary ? ' primary' : ''}${wide ? ' wide' : ''}`, type: 'button', onclick: onClick, title: 'Open the split report' },
    h('div', { class: 'metric-top' }, h('span', { class: 'metric-label' }, label), h('span', { class: 'metric-ic' }, lucide(ic))),
    h('div', { class: 'metric-value' }, h('span', { class: 'cur' }, currency), fmtMoney(value)),
    h('div', { class: 'metric-foot' }, foot || ' '));
}

function currencySection(c) {
  const g = c.gross;
  const party = name => c.parties.find(p => p.party.startsWith(name))?.amount || '0';
  const open = () => { location.hash = '#/p2g/reports'; };
  return h('section', { class: 'cur-sec', 'aria-label': `${c.currency} collections` },
    h('div', { class: 'cur-head' },
      h('div', {}, h('h2', {}, c.currency, h('span', {}, CURRENCY_NAMES[c.currency] || '')),
        h('p', {}, `${c.payments} ${c.payments === 1 ? 'payment' : 'payments'} in the period`)),
      h('span', { class: `chk ${c.balanced ? 'ok' : 'bad'}`, title: `A + B + N + hub fees + DFSP fees = ${c.check}` },
        c.balanced ? 'Balanced: A + B + N + fees = G' : `Out of balance: parts add to ${c.check}`)),
    h('div', { class: 'metrics' },
      metricCard({ label: 'Collected (G)', value: g, currency: c.currency, foot: `${c.payments} ${c.payments === 1 ? 'payment' : 'payments'}`, ic: 'wallet', tone: 'blue', primary: true, onClick: open }),
      metricCard({ label: 'Collecting agency (A)', value: party('Collecting agency'), currency: c.currency, foot: pctOf(party('Collecting agency'), g), ic: 'agencies', tone: 'green', onClick: open }),
      metricCard({ label: 'Service partner (B)', value: party('Service partner'), currency: c.currency, foot: pctOf(party('Service partner'), g), ic: 'handshake', tone: 'green', onClick: open }),
      metricCard({ label: 'Hub fees', value: c.hubFees, currency: c.currency, foot: pctOf(c.hubFees, g), extra: 'deducted from C', ic: 'switch', tone: 'fee', onClick: open }),
      metricCard({ label: 'DFSP fee commission', value: c.dfspFees, currency: c.currency, foot: pctOf(c.dfspFees, g), extra: 'deducted from C', ic: 'percent', tone: 'fee', onClick: open }),
      metricCard({ label: 'Government treasury (N)', value: party('Government treasury'), currency: c.currency, foot: pctOf(party('Government treasury'), g), extra: 'final share', ic: 'landmark', tone: 'treasury', wide: true, onClick: open })));
}

function referencesSection(summary) {
  const STATUSES = ['UNPAID', 'RESERVED', 'PAID', 'CANCELLED'];
  const counts = Object.fromEntries(STATUSES.map(k => [k, summary.filter(o => o.status === k).reduce((n, o) => n + o.n, 0)]));
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const body = h('div', { class: 'ref-body', id: 'ref-body', hidden: !S.refsOpen });
  const toggle = h('button', { class: 'ref-toggle', 'aria-expanded': String(!!S.refsOpen), 'aria-controls': 'ref-body' },
    h('span', { class: 'ref-title' }, lucide('references'), 'Payment references', h('span', { class: 'count' }, String(total))),
    h('span', { class: 'ref-chips' }, STATUSES.map(k => h('span', { class: `st st-${k}` }, `${k.toLowerCase()} ${counts[k]}`))),
    lucide('chevron', 'chev'));
  let rows = null;
  const q = h('input', { type: 'search', placeholder: 'Search reference, taxpayer or service', 'aria-label': 'Search references' });
  const status = h('select', { 'aria-label': 'Filter by status' }, h('option', { value: '' }, 'All statuses'), STATUSES.map(k => h('option', { value: k }, k.charAt(0) + k.slice(1).toLowerCase())));
  const list = h('div');
  const draw = () => {
    const term = q.value.trim().toLowerCase();
    const shown = rows.filter(r => (!status.value || r.status === status.value) &&
      (!term || [r.reference, r.taxpayer_name, r.service_code, r.service_name].some(v => String(v || '').toLowerCase().includes(term))));
    put(list, shown.length
      ? table([{ label: 'Reference', render: r => h('span', { class: 'mono' }, r.reference) }, { label: 'Taxpayer', key: 'taxpayer_name' },
        { label: 'Service', render: r => `${r.service_code} · ${r.payment_type.toLowerCase()}` },
        { label: 'Amount due', num: true, render: r => `${r.currency} ${fmtMoney(r.amount_due)}` }, { label: 'Status', render: r => st(r.status) },
        { label: 'Paid', render: r => (r.paid_at ? fmtDate(r.paid_at) : '') }], shown, showReference)
      : emptyState('No matching references', term || status.value ? 'Try another search or status.' : 'Issue references under P2G references.'));
  };
  q.addEventListener('input', draw); status.addEventListener('change', draw);
  const load = async () => {
    if (rows) return;
    put(body, loading('Loading references…'));
    await guard(async () => {
      rows = await api('GET', `/api/p2g/obligations?${aq()}`);
      put(body, h('div', { class: 'ref-tools' }, h('div', { class: 'search' }, lucide('trace'), q), status), list);
      draw();
    }, body);
  };
  toggle.addEventListener('click', () => {
    S.refsOpen = body.hidden; body.hidden = !body.hidden; toggle.setAttribute('aria-expanded', String(!body.hidden));
    if (!body.hidden) load();
  });
  if (S.refsOpen) load();
  return h('section', { class: 'card ref-sec' }, toggle, body);
}

async function showReference(r) {
  const panel = h('div', { class: 'modal-body' }, loading());
  const close = () => { wrap.remove(); document.removeEventListener('keydown', esc); };
  const esc = e => { if (e.key === 'Escape') close(); };
  const wrap = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Reference ${r.reference}`, onclick: e => { if (e.target === wrap) close(); } },
    h('div', { class: 'modal-card' },
      h('div', { class: 'modal-head' }, h('div', {}, h('span', { class: 'small muted' }, 'Payment reference'), h('h3', { class: 'mono' }, r.reference)),
        h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, lucide('close'))), panel));
  document.body.appendChild(wrap);
  document.addEventListener('keydown', esc);
  await guard(async () => {
    const t = await api('GET', `/api/trace?q=${encodeURIComponent(r.reference)}`);
    const o = t.p2g?.obligation || r, sp = t.p2g?.split;
    // Cancel an unpaid reference (reason required). No browser dialog: the reason is typed in the window.
    const cancelOut = h('div'), why = h('input', { placeholder: 'Reason for cancelling', 'aria-label': 'Reason for cancelling' });
    const cancelBox = o.status === 'UNPAID' ? h('details', { class: 'cancel-box' }, h('summary', {}, 'Cancel this reference'),
      h('div', { style: 'display:flex;gap:6px;margin-top:8px' }, why, h('button', { class: 'danger', onclick: () => guard(async () => {
        await api('POST', `/api/p2g/obligations/${encodeURIComponent(r.reference)}/cancel`, { reason: why.value });
        close(); route();
      }, cancelOut) }, 'Cancel reference')), cancelOut) : null;
    const kv = pairs => h('dl', { class: 'kv' }, pairs.filter(Boolean).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
    const remindOut = h('div'), msgsBox = h('div', {}, loading('Loading messages…'));
    put(panel,
      kv([['Taxpayer', o.taxpayer_name], ['Service', `${r.service_code} · ${r.service_name}`], ['Amount due', `${o.currency} ${fmtMoney(o.amount_due)}`],
        ['Status', st(o.status)], o.paid_at && ['Paid at', fmtDate(o.paid_at)], o.status === 'PAID' && ['Payer DFSP', !o.payer_dfsp_id || o.payer_dfsp_id === 'unknown' ? 'Via Mojaloop hub' : o.payer_dfsp_id],
        t.transferId && ['Transfer ID', h('span', { class: 'mono' }, t.transferId)],
        t.switch && ['At the switch', t.switch.state === 'COMMITTED' ? `Committed ${t.switch.currency} ${fmtMoney(t.switch.amount)}` : t.switch.state]]),
      sp ? h('div', { class: 'split-box' }, h('h4', {}, `Revenue split · rule version ${sp.rule_version}`),
        table([{ label: 'Party', key: 'k' }, { label: 'Amount', key: 'v', num: true }], [
          { k: 'Collected (G)', v: fmtMoney(sp.gross) }, { k: 'Collecting agency (A)', v: fmtMoney(sp.agency_share) }, { k: 'Service partner (B)', v: fmtMoney(sp.partner_share) },
          { k: 'Hub fee', v: fmtMoney(sp.hub_fee) }, { k: 'DFSP fee commission', v: fmtMoney(sp.dfsp_fee) }, { k: 'Government treasury (N)', v: fmtMoney(sp.treasury_share) }])) : null,
      t.p2g?.receipts?.length ? h('p', { class: 'small muted' }, 'Receipts: ', t.p2g.receipts.map(x => `${x.party.toLowerCase()} ${x.receipt_no}`).join(', ')) : null,
      o.status === 'CANCELLED' ? msg('warn', `Cancelled by ${o.cancelled_by || 'the agency'} ${fmtDate(o.cancelled_at)}: ${o.cancel_reason || ''}`) : null,
      ['UNPAID', 'RESERVED'].includes(o.status) ? h('div', { class: 'notice-box' },
        h('img', { src: `/api/p2g/obligations/${encodeURIComponent(r.reference)}/qr.svg`, alt: `QR code for reference ${r.reference}`, width: 132, height: 132 }),
        h('div', {}, h('b', {}, 'Payment notice with QR code'),
          h('p', { class: 'small muted' }, 'The citizen scans it in their wallet (Pay government, Scan QR) to fill in the agency, payment type and reference.'),
          h('button', { onclick: () => window.open(`/api/p2g/obligations/${encodeURIComponent(r.reference)}/notice`, '_blank', 'noopener') }, 'Open payment notice'))) : null,
      cancelBox,
      o.citizen_msisdn || o.citizen_email || o.due_date ? h('p', { class: 'small muted' }, 'Citizen contact: ',
        [o.citizen_msisdn && `phone ending ${String(o.citizen_msisdn).slice(-4)}`, o.citizen_email && 'email on file', o.due_date && `due ${longDate(String(o.due_date).slice(0, 10))}`].filter(Boolean).join(' · ')) : null,
      remindOut,
      h('div', { class: 'actions' },
        o.status === 'UNPAID' && (o.citizen_msisdn || o.citizen_email) && S.user.role !== 'MAKER' ? h('button', { onclick: () => guard(async () => {
          const x = await api('POST', `/api/notify/remind/${encodeURIComponent(r.reference)}`);
          put(remindOut, msg('ok', `Reminder sent by ${x.sent.map(m => (m.channel === 'SMS' ? 'SMS' : 'email')).join(' and ')}.`));
          put(msgsBox, await messagesFor('reference', r.reference, true));
        }, remindOut) }, lucide('bell'), 'Send reminder') : null,
        S.user.role === 'REVENUE_ADMIN' ? h('button', { onclick: () => { close(); reportProblem({ itemType: 'reference', itemRef: r.reference, label: `Payment reference ${r.reference}` }); } }, lucide('flag'), 'Report a problem') : null,
        o.citizen_msisdn ? citizenPhoneButton(o) : null,
        o.status === 'PAID' && ['REVENUE_ADMIN', 'ADMIN'].includes(S.user.role) ? h('button', { onclick: () => {
          // Opened at once (so the browser allows it), then pointed at the official receipt PDF.
          const w = window.open('', '_blank');
          api('GET', `/api/p2g/obligations/${encodeURIComponent(r.reference)}/official-receipt`)
            .then(x => { if (w) w.location = x.url; else location.href = x.url; })
            .catch(e => { if (w) w.close(); put(remindOut, msg('err', e.message || 'No official receipt for this reference')); });
        } }, lucide('download'), 'Print official receipt') : null,
        h('button', { onclick: () => { S.traceQuery = r.reference; close(); location.hash = '#/trace'; } }, lucide('trace'), 'Open full trace')),
      h('h4', { class: 'msgs-h' }, 'Messages'), msgsBox);
    put(msgsBox, await messagesFor('reference', r.reference, true));
  }, panel);
}

async function viewP2gDashboard() {
  const collecting = S.agencies.filter(a => a.collection_dfsp_id);
  if (!S.p2gAgency) return set(pageHead('dashboard', 'P2G collections dashboard'), emptyState('No collecting agency yet', 'Register an agency with a collection DFSP under Agencies.'));
  if (!S.dashRange) { const d = new Date(); const f = isoDay(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)));
    S.dashRange = { from: f, to: addDays(isoDay(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))), -1) }; }
  const from = h('input', { type: 'date', value: S.dashRange.from, 'aria-label': 'From date' });
  const to = h('input', { type: 'date', value: S.dashRange.to, 'aria-label': 'To date' });
  const out = h('div');
  const agencySel = S.user.role === 'ADMIN'
    ? h('select', { id: 'dash-agency', onchange: e => { S.p2gAgency = Number(e.target.value); S.refsOpen = false; viewP2gDashboard(); } },
      collecting.map(a => h('option', { value: a.id, selected: a.id === S.p2gAgency }, `${a.code} · ${a.name}`)))
    : h('div', { class: 'static-field' }, (collecting.find(a => a.id === S.p2gAgency) || S.agencies[0] || {}).name || S.user.agencyCode);
  const apply = e => {
    e.preventDefault();
    if (!from.value || !to.value || from.value > to.value) return put(out, msg('err', 'Choose a start date on or before the end date.'));
    S.dashRange = { from: from.value, to: to.value }; viewP2gDashboard();
  };
  const toolbar = h('form', { class: 'toolbar card', onsubmit: apply },
    h('div', { class: 'tb-field grow' }, h('label', { for: 'dash-agency' }, 'Collecting agency'), agencySel),
    h('div', { class: 'tb-field' }, h('label', {}, 'From'), from),
    h('div', { class: 'tb-field' }, h('label', {}, 'To'), to),
    h('div', { class: 'tb-actions' }, h('button', { class: 'primary', type: 'submit' }, 'Apply'),
      h('button', { type: 'button', onclick: () => { S.dashRange = null; viewP2gDashboard(); } }, 'This month')));
  const body = h('div', {}, loading('Loading collections…'));
  set(pageHead('dashboard', 'P2G collections dashboard', `${longDate(S.dashRange.from)} to ${longDate(S.dashRange.to)}`),
    toolbar, out, body);
  await guard(async () => {
    const d = await api('GET', `/api/p2g/dashboard?${aq({ from: S.dashRange.from, to: addDays(S.dashRange.to, 1) })}`);
    put(body,
      await openIssuesCard(),
      d.flaggedForReview ? msg('warn', `${d.flaggedForReview} payment(s) are flagged for review: fees exceed the government net amount. They are not in the totals below.`) : null,
      d.collected.length ? d.collected.map(currencySection) : h('div', { class: 'card' }, emptyState('No payments collected in this period', 'Payments appear here as soon as citizens pay a reference.')),
      referencesSection(d.obligations));
  }, body);
}

function pageHead(ic, title, sub) {
  return h('div', { class: 'page-head' }, h('span', { class: 'ph-ic' }, lucide(ic)), h('div', {}, h('h1', {}, title), sub ? h('p', { class: 'sub' }, sub) : null));
}

async function viewP2gSetup() {
  if (!S.p2gAgency) return set(emptyState('No collecting agency yet', 'Register an agency with a collection DFSP first.'));
  const [aliases, services] = await Promise.all([api('GET', `/api/p2g/aliases?${aq()}`), api('GET', `/api/p2g/services?${aq()}`)]);
  const addAlias = () => {
    const f = { alias: h('input', { required: true, placeholder: 'LRA-DOM', style: 'text-transform:uppercase' }),
      type: h('select', {}, h('option', { value: 'DOMESTIC' }, 'Domestic'), h('option', { value: 'CUSTOMS' }, 'Customs')) };
    openDrawer({ title: 'Add payment alias', submitText: 'Add alias',
      sections: [fsec('Alias', fgrid(fld('Alias', f.alias, 'Citizens enter this to choose the payment type'), fld('Payment type', f.type)))],
      onSubmit: async () => { await api('POST', `/api/p2g/aliases?${aq()}`, { alias: f.alias.value.toUpperCase(), paymentType: f.type.value, agencyId: S.p2gAgency }); toast('ok', 'Alias added'); viewP2gSetup(); } });
  };
  const addService = () => {
    const f = { code: h('input', { required: true, placeholder: 'DL-FEE', style: 'text-transform:uppercase' }), name: h('input', { required: true, placeholder: 'Driver’s licence fee' }),
      type: h('select', {}, h('option', { value: 'DOMESTIC' }, 'Domestic'), h('option', { value: 'CUSTOMS' }, 'Customs')),
      currency: h('select', {}, h('option', {}, 'USD'), h('option', {}, 'LRD')),
      mode: h('select', {}, h('option', { value: 'FIXED' }, 'Fixed amount'), h('option', { value: 'VARIABLE' }, 'Variable amount')),
      fixed: h('input', { inputmode: 'decimal', placeholder: '0.00' }) };
    const fixedFld = fld('Fixed fee', f.fixed);
    f.mode.addEventListener('change', () => { fixedFld.hidden = f.mode.value !== 'FIXED'; });
    openDrawer({ title: 'Add service', submitText: 'Add service',
      sections: [fsec('Service', fgrid(fld('Code', f.code), fld('Payment type', f.type)), fld('Name', f.name)),
        fsec('Fee', fgrid(fld('Currency', f.currency), fld('Fee mode', f.mode)), fixedFld)],
      onSubmit: async () => {
        await api('POST', `/api/p2g/services?${aq()}`, { code: f.code.value.toUpperCase(), name: f.name.value, paymentType: f.type.value, currency: f.currency.value,
          feeMode: f.mode.value, fixedAmount: f.fixed.value, agencyId: S.p2gAgency });
        toast('ok', 'Service added'); viewP2gSetup();
      } });
  };
  const cap = v => String(v || '').charAt(0) + String(v || '').slice(1).toLowerCase();
  set(agencyPicker(viewP2gSetup),
    filterTable({ label: 'Services and split rules', noun: 'services', rows: services, actions: actionBtn('Add service', 'plus', addService),
      onClick: r => editRule(r),
      cols: [{ label: 'Service', render: r => h('div', { class: 'stack' }, h('b', {}, r.name), h('span', { class: 'code-tag' }, r.code)) },
        { label: 'Type', render: r => cap(r.payment_type) },
        { label: 'Fee', render: r => (r.fee_mode === 'FIXED' ? `${r.currency} ${amt(r.fixed_amount)}` : `Variable · ${r.currency}`) },
        { label: 'Split rule in force', render: r => (r.current_rule ? ruleCell(r.current_rule) : h('span', { class: 'st st-mismatch' }, 'No rule')) },
        { label: '', render: () => h('span', { class: 'row-cta' }, 'New version', lucide('chevron', 'cta-ic')) }] }),
    filterTable({ label: 'Payment aliases', noun: 'aliases', rows: aliases, actions: actionBtn('Add alias', 'plus', addAlias, ''),
      cols: [{ label: 'Alias', render: r => h('span', { class: 'mono' }, r.alias) }, { label: 'Payment type', render: r => cap(r.payment_type) }] }));
}

// Compact rule summary for tables: A, B, fees and the version.
// Ready-made starting points for a new rule version. They only fill in the form: every value stays editable and is
// saved as an ordinary rule version (RS-01). Accounts and DFSPs are never changed by a preset.
const SPLIT_PRESETS = [
  { id: 'treasury', label: 'Treasury only (100%)', note: 'no agency or partner share, no hub fee, no DFSP commission, so N = G. Mentor guidance for customs payments.',
    a: ['PERCENT', '0'], b: ['PERCENT', '0'], hub: ['PERCENT', '0'], dfsp: ['PERCENT', '0'] },
  { id: 'ex1', label: 'Worked example 1 (domestic)', note: 'A 10% of G, B 2% of G, hub 0.5% of C, DFSP flat 0.50.',
    a: ['PERCENT', '10'], b: ['PERCENT', '2'], hub: ['PERCENT', '0.5'], dfsp: ['FLAT', '0.50'] },
  { id: 'ex2', label: 'Worked example 2 (domestic)', note: 'A 15% of G, B flat 100.00, hub flat 10.00, DFSP 1% of C.',
    a: ['PERCENT', '15'], b: ['FLAT', '100.00'], hub: ['FLAT', '10.00'], dfsp: ['PERCENT', '1'] },
];
const isTreasuryOnly = r => [...r.parties, r.hub_fee, r.dfsp_fee].every(x => Number(x.value) === 0);

function ruleCell(r) {
  const p = (x, base) => (x.type === 'PERCENT' ? `${x.value}% of ${base}` : `${amt(x.value)} flat`);
  const a = r.parties.find(x => x.party === 'AGENCY'), b = r.parties.find(x => x.party === 'PARTNER');
  if (isTreasuryOnly(r)) return h('div', { class: 'rule-cell' }, h('span', { class: 'ver' }, `v${r.version}`), h('span', {}, 'Treasury only (100%): N = G'));
  return h('div', { class: 'rule-cell' }, h('span', { class: 'ver' }, `v${r.version}`),
    h('span', {}, h('i', {}, 'A '), p(a, 'G')), h('span', {}, h('i', {}, 'B '), p(b, 'G')),
    h('span', {}, h('i', {}, 'Hub '), p(r.hub_fee, 'C')), h('span', {}, h('i', {}, 'DFSP '), p(r.dfsp_fee, 'C')));
}

async function editRule(svc) {
  const versions = await api('GET', `/api/p2g/services/${svc.id}/rules`);
  const cur = versions[0];
  const typeSel = v => h('select', {}, ['PERCENT', 'FLAT'].map(t => h('option', { value: t, selected: v === t }, t === 'PERCENT' ? 'Percent' : 'Flat amount')));
  const pa = cur?.parties.find(x => x.party === 'AGENCY') || {}, pb = cur?.parties.find(x => x.party === 'PARTNER') || {};
  const f = {
    aType: typeSel(pa.type), aVal: h('input', { value: pa.value || '' }), aAcc: h('input', { value: pa.account || '' }), aDfsp: h('input', { value: pa.dfsp || '' }), aPri: h('input', { value: pa.priority ?? 1 }),
    bType: typeSel(pb.type), bVal: h('input', { value: pb.value || '' }), bAcc: h('input', { value: pb.account || '' }), bDfsp: h('input', { value: pb.dfsp || '' }), bPri: h('input', { value: pb.priority ?? 2 }),
    hType: typeSel(cur?.hub_fee.type), hVal: h('input', { value: cur?.hub_fee.value || '' }), dType: typeSel(cur?.dfsp_fee.type), dVal: h('input', { value: cur?.dfsp_fee.value || '' }),
    preset: h('select', { 'aria-label': 'Ready-made rule' }, h('option', { value: '' }, cur ? `Current version (v${cur.version})` : 'Blank'),
      SPLIT_PRESETS.map(p => h('option', { value: p.id }, p.label))),
    tAcc: h('input', { value: cur?.treasury_account || '' }), tDfsp: h('input', { value: cur?.treasury_dfsp || '' }), eff: h('input', { type: 'datetime-local' }),
  };
  const presetNote = h('span', { class: 'fhint' }, svc.payment_type === 'CUSTOMS' ? 'Customs payments: the mentors ask for Treasury only (100%).' : '');
  f.preset.addEventListener('change', () => {
    const p = SPLIT_PRESETS.find(x => x.id === f.preset.value);
    const v = p || (cur ? { a: [pa.type, pa.value], b: [pb.type, pb.value], hub: [cur.hub_fee.type, cur.hub_fee.value], dfsp: [cur.dfsp_fee.type, cur.dfsp_fee.value] } : null);
    if (v) [[f.aType, f.aVal, v.a], [f.bType, f.bVal, v.b], [f.hType, f.hVal, v.hub], [f.dType, f.dVal, v.dfsp]].forEach(([t, val, x]) => { t.value = x[0]; val.value = x[1]; });
    presetNote.textContent = p ? `${p.label}: ${p.note} Change any value before saving if needed.` : '';
  });
  const body = () => ({ parties: [
    { party: 'AGENCY', type: f.aType.value, value: f.aVal.value, account: f.aAcc.value, dfsp: f.aDfsp.value, priority: f.aPri.value },
    { party: 'PARTNER', type: f.bType.value, value: f.bVal.value, account: f.bAcc.value, dfsp: f.bDfsp.value, priority: f.bPri.value }],
  hubFee: { type: f.hType.value, value: f.hVal.value }, dfspFee: { type: f.dType.value, value: f.dVal.value },
  treasuryAccount: f.tAcc.value, treasuryDfsp: f.tDfsp.value, effectiveFrom: f.eff.value ? new Date(f.eff.value).toISOString() : undefined });
  let d;
  const check = h('button', { type: 'button', onclick: () => guard(async () => {
    const r = await api('POST', `/api/p2g/services/${svc.id}/rules/check`, body());
    put(d.out, r.errors.length ? msg('err', `Invalid rule: ${r.errors.join(' · ')}`)
      : msg('ok', r.preview ? `Valid. For ${svc.currency} ${svc.fixed_amount}: A ${r.preview.agencyShare}, B ${r.preview.partnerShare}, C ${r.preview.netGovernment}, hub ${r.preview.hubFee}, DFSP ${r.preview.dfspFee}, N ${r.preview.treasuryShare}` : 'Valid.'));
  }, d.out) }, 'Check rule');
  d = openDrawer({ title: `New rule version · ${svc.code}`, submitText: 'Save as new version', wide: true, extraButtons: [check],
    sections: [
      fsec('Start from', fld('Ready-made rule', f.preset), presetNote),
      fsec('Collecting agency share (A)', fgrid(fld('Type', f.aType), fld('Value', f.aVal), fld('Priority', f.aPri)), fgrid(fld('Account', f.aAcc), fld('DFSP', f.aDfsp))),
      fsec('Service partner share (B)', fgrid(fld('Type', f.bType), fld('Value', f.bVal), fld('Priority', f.bPri)), fgrid(fld('Account', f.bAcc), fld('DFSP', f.bDfsp))),
      fsec('Fees, taken from C', fgrid(fld('Hub fee', f.hType), fld('Value', f.hVal)), fgrid(fld('DFSP fee commission', f.dType), fld('Value', f.dVal))),
      fsec('Government treasury (N)', fgrid(fld('Account', f.tAcc), fld('DFSP', f.tDfsp)), fld('Effective from', f.eff, 'Leave empty to start now'))],
    after: h('div', { class: 'fsec' }, h('div', { class: 'legend' }, 'Versions'),
      table([{ label: 'Version', render: r => `v${r.version}` }, { label: 'Effective from', render: r => fmtDate(r.effective_from) },
        { label: 'By', key: 'created_by' }], versions)),
    onSubmit: async () => { const r = await api('POST', `/api/p2g/services/${svc.id}/rules`, body()); toast('ok', `Saved rule version ${r.version}`); viewP2gSetup(); } });
}

// After issuing: the reference, the pay code and, with a citizen phone and the simulator on, "Open on citizen phone".
function issuedBox(o) {
  const main = mainEl(); if (!main) return;
  const box = h('div', { class: 'issued-box', role: 'status' }, lucide('check'),
    h('div', {}, h('b', {}, `Reference ${o.reference} issued`), h('span', {}, `${o.currency} ${o.amount_due}`,
      o.pay_code ? [' · Pay code ', h('b', { class: 'mono' }, o.pay_code)] : null,
      o.citizen_msisdn ? ` · SMS to ${o.citizen_msisdn}` : '')),
    o.citizen_msisdn ? whenPhoneOn(h('button', { class: 'primary', type: 'button', onclick: () => openPhone({ ...citizenState(o), show: o.reference }) },
      lucide('smartphone'), 'Open on citizen phone')) : null,
    h('button', { class: 'ghost', type: 'button', 'aria-label': 'Close', onclick: () => box.remove() }, lucide('close')));
  main.prepend(box);
}
async function viewP2gReferences() {
  if (!S.p2gAgency) return set(emptyState('No collecting agency yet', 'Register an agency with a collection DFSP first.'));
  const [services, list] = await Promise.all([api('GET', `/api/p2g/services?${aq()}`), api('GET', `/api/p2g/obligations?${aq()}`)]);
  const issue = () => {
    const f = { service: h('select', {}, services.map(s => h('option', { value: s.id }, `${s.code} · ${s.name}`))),
      taxpayer: h('input', { required: true }), amount: h('input', { inputmode: 'decimal', placeholder: '0.00' }), reference: h('input', { placeholder: 'Generated if empty', style: 'text-transform:uppercase' }),
      phone: h('input', { inputmode: 'tel', placeholder: 'e.g. 0886123456' }), email: h('input', { type: 'email', placeholder: 'e.g. name@example.com' }),
      due: h('input', { type: 'date' }), demo: h('select', {}, h('option', { value: '' }, 'Choose a demo citizen...')) };
    // Demo citizen (phone simulator on): fills the phone and the demo email in one click. Typing your own still works.
    const demoFld = whenPhoneOn(fld('Demo citizen', f.demo));
    phoneConfig().then(c => { if (c.enabled) (c.sims || []).forEach(m => f.demo.appendChild(h('option', { value: m }, m))); });
    f.demo.addEventListener('change', () => { if (!f.demo.value) return; f.phone.value = f.demo.value; phoneConfig().then(c => { f.email.value = c.demoEmail || ''; }); });
    const amountFld = fld('Amount due', f.amount);
    const feeNote = h('span', { class: 'fhint' });
    const sync = () => { const s = services.find(x => String(x.id) === f.service.value); const fixed = s?.fee_mode === 'FIXED';
      amountFld.hidden = fixed; feeNote.textContent = s ? (fixed ? `Fixed fee: ${s.currency} ${amt(s.fixed_amount)}` : `Variable amount in ${s.currency}`) : ''; };
    f.service.addEventListener('change', sync); sync();
    openDrawer({ title: 'Issue payment reference', submitText: 'Issue reference',
      sections: [fsec('Service', fld('Service', f.service), feeNote), fsec('Taxpayer', fld('Taxpayer name', f.taxpayer), amountFld, fld('Reference', f.reference)),
        fsec('Notify the citizen (optional)', h('p', { class: 'small muted' }, 'With a phone or email, the citizen gets the bill now, reminders before the due date, and a confirmation when paid.'),
          demoFld, fgrid(fld('Citizen phone (MSISDN)', f.phone), fld('Citizen email', f.email)), fld('Due date', f.due))],
      onSubmit: async () => {
        const o = await api('POST', `/api/p2g/obligations?${aq()}`, { serviceId: Number(f.service.value), taxpayerName: f.taxpayer.value,
          amountDue: f.amount.value, reference: f.reference.value.toUpperCase(), agencyId: S.p2gAgency,
          citizenMsisdn: f.phone.value.trim() || undefined, citizenEmail: f.email.value.trim() || undefined, dueDate: f.due.value || undefined });
        toast('ok', `Reference ${o.reference} issued: ${o.currency} ${o.amount_due}${o.citizen_msisdn || o.citizen_email ? '. The citizen is being notified.' : ''}`);
        await viewP2gReferences();
        issuedBox(o);
      } });
  };
  const cap = v => String(v || '').charAt(0) + String(v || '').slice(1).toLowerCase();
  set(agencyPicker(viewP2gReferences),
    filterTable({ noun: 'references', rows: list, placeholder: 'Search references', actions: actionBtn('Issue reference', 'plus', issue),
      search: ['reference', 'taxpayer_name', 'service_code', 'transfer_id'],
      filters: [{ label: 'Status', all: 'All statuses', get: r => r.status, text: cap },
        { label: 'Type', all: 'All types', get: r => r.payment_type, text: cap },
        { label: 'Service', all: 'All services', get: r => r.service_code }],
      onClick: showReference,
      cols: [{ label: 'Reference', render: r => h('span', { class: 'mono' }, r.reference) },
        { label: 'Taxpayer', render: r => stack(r.taxpayer_name, `${r.service_code} · ${cap(r.payment_type)}`) },
        { label: 'Amount due', num: true, render: r => `${r.currency} ${amt(r.amount_due)}` },
        { label: 'Status', render: r => st(r.status) },
        { label: 'Paid', render: r => (r.paid_at ? fmtDate(r.paid_at) : h('span', { class: 'muted' }, 'Not paid')) }] }));
}

// A notification link opens the references list with that reference's window on top.
async function openReference(ref) {
  await viewP2gReferences();
  const r = (await api('GET', `/api/p2g/obligations?${aq()}`)).find(x => x.reference === ref.toUpperCase());
  if (r) showReference(r); else toast('err', `Reference ${ref} not found`);
}

async function viewBatches(filter) {
  let list = await api('GET', '/api/g2p/batches');
  if (filter) list = list.filter(b => b.status === filter);
  const flags = filter === 'PENDING_APPROVAL' && ['CHECKER', 'ADMIN'].includes(S.user.role) ? await integrityCounts() : null;
  const cap = v => String(v || '').replace(/_/g, ' ').toLowerCase().replace(/^./, c => c.toUpperCase());
  set(await openIssuesCard(), filterTable({ noun: 'batches', rows: list, placeholder: 'Search batches',
    actions: S.user.role === 'MAKER' ? actionBtn('New batch', 'plus', () => { location.hash = '#/new-batch'; }) : null,
    search: ['programme', 'period', 'created_by', 'agency_code', r => `#${r.id}`],
    filters: [filter ? null : { label: 'Status', all: 'All statuses', get: r => r.status, text: cap },
      S.user.role === 'ADMIN' ? { label: 'Agency', all: 'All agencies', get: r => r.agency_code } : null,
      { label: 'Period', all: 'All periods', get: r => r.period }].filter(Boolean),
    onClick: r => { location.hash = `#/batch/${r.id}`; },
    cols: [{ label: 'Batch', render: r => h('div', { class: 'stack' }, h('b', {}, `#${r.id} · ${r.programme}`), h('span', { class: 'sub2' }, `${S.user.role === 'ADMIN' ? r.agency_code + ' · ' : ''}period ${r.period}${r.parent_batch_id ? ` · resubmits #${r.parent_batch_id}` : ''}${S.features?.manualBatch && r.source ? ` · ${r.source}` : ''}`)) },
      { label: 'Records', key: 'control_count', num: true }, { label: 'Control total', num: true, render: r => money(r.control_totals) },
      { label: 'Paid / failed', num: true, render: r => `${r.completed} / ${r.failed}` }, { label: 'Status', render: r => st(r.status) },
      ...(flags ? [{ label: 'Integrity check', render: r => integrityBadge(flags.get(r.id)) }] : []),
      { label: 'Uploaded', render: r => stack(r.created_by, fmtDate(r.created_at)) }] }));
}

async function viewP2gDistribution() {
  const list = await api('GET', `/api/p2g/distributions?${aq()}`);
  const run = () => {
    const f = { from: h('input', { type: 'date', value: monthStart(), required: true }), to: h('input', { type: 'date', value: nextMonth(), required: true }),
      cur: h('select', {}, h('option', {}, 'USD'), h('option', {}, 'LRD')) };
    openDrawer({ title: 'Execute distribution', submitText: 'Execute distribution',
      sections: [fsec('Period', fgrid(fld('From', f.from), fld('To', f.to, 'Up to but not including this date'))), fsec('Currency', fld('Currency', f.cur))],
      onSubmit: async () => {
        const r = await api('POST', `/api/p2g/distribution/execute?${aq()}`, { from: new Date(f.from.value).toISOString(), to: new Date(f.to.value).toISOString(), currency: f.cur.value, agencyId: S.p2gAgency });
        toast('ok', `${r.results.length} distribution transfer(s) sent`); viewP2gDistribution();
      } });
  };
  const cap = v => String(v || '').charAt(0) + String(v || '').slice(1).toLowerCase();
  set(agencyPicker(viewP2gDistribution),
    filterTable({ noun: 'transfers', rows: list, placeholder: 'Search distributions', actions: actionBtn('Execute distribution', 'play', run),
      search: ['party', 'account', 'dfsp_id', 'transfer_id'],
      filters: [{ label: 'Party', all: 'All parties', get: r => r.party, text: cap }, { label: 'Status', all: 'All statuses', get: r => r.status, text: cap }],
      cols: [{ label: 'Period', render: r => `${r.period_from.slice(0, 10)} to ${r.period_to.slice(0, 10)}` }, { label: 'Party', render: r => cap(r.party) },
        { label: 'Account', render: r => stack(r.account, r.dfsp_id, true) }, { label: 'Amount', num: true, render: r => `${r.currency} ${amt(r.amount)}` },
        { label: 'Status', render: r => st(r.status) }, { label: 'Transfer', render: r => h('span', { class: 'mono small' }, r.transfer_id || '') }] }));
}


function ruleText(r) {
  const p = (x, base) => (x.type === 'PERCENT' ? `${x.value}% of ${base}` : `flat ${amt(x.value)}`);
  const a = r.parties.find(x => x.party === 'AGENCY'), b = r.parties.find(x => x.party === 'PARTNER');
  if (isTreasuryOnly(r)) return `v${r.version}: Treasury only (100%), N = G`;
  return `v${r.version}: A ${p(a, 'G')} · B ${p(b, 'G')} · hub ${p(r.hub_fee, 'C')} · DFSP ${p(r.dfsp_fee, 'C')}`;
}



// RS-04: judges' official test set, run through the split engine line by line. Nothing is paid or stored.
function splitTestPanel() {
  const file = h('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': 'Test set CSV file' });
  const res = h('div');
  const run = () => guard(async () => {
    if (!file.files[0]) throw new Error('Choose the test set CSV file first');
    const csv = await file.files[0].text();
    put(res, loading('Running the test set…'));
    const d = await api('POST', `/api/p2g/split-test?${aq()}`, { csv, agencyId: S.p2gAgency });
    const sm = d.summary;
    const ok = !sm.mismatched && !sm.errors && !sm.unbalanced;
    put(res,
      msg(ok ? 'ok' : 'warn', `${sm.total} payments run. ${sm.matched} match the expected values${sm.mismatched ? `, ${sm.mismatched} do not` : ''}${sm.errors ? `, ${sm.errors} could not be run` : ''}. ${sm.unbalanced ? `${sm.unbalanced} do not add back to G.` : 'Every line adds back to G exactly.'}`),
      table([{ label: 'Test', key: 'id' }, { label: 'Rule', key: 'rule' }, { label: 'G', num: true, render: r => r.g || r.amount },
        { label: 'A', num: true, key: 'a' }, { label: 'B', num: true, key: 'b' }, { label: 'C', num: true, key: 'c' }, { label: 'Hub fee', num: true, key: 'hub' },
        { label: 'DFSP fee', num: true, key: 'dfsp' }, { label: 'N', num: true, key: 'n' },
        { label: 'Result', render: r => r.error ? h('span', { class: 'st st-FAILED' }, r.error) : h('span', { class: `st ${r.result === 'Match' ? 'st-match' : r.result === 'Computed' ? 'st-OPEN' : 'st-mismatch'}` }, r.result) }], d.rows),
      h('div', { class: 'actions' }, h('button', { onclick: () => { const a = h('a', { href: URL.createObjectURL(new Blob([d.csv], { type: 'text/csv' })), download: 'split test results.csv' }); a.click(); } }, 'Download results (CSV)')));
  }, res);
  return h('div', {},
    h('div', { class: 'card' },
      h('h3', {}, 'Run a test set through the split engine'),
      h('p', { class: 'small muted' }, 'CSV columns: id, amount, then service or the rule types and values. Optional: expected_a, expected_b, expected_c, expected_hub, expected_dfsp, expected_n.'),
      h('div', { class: 'row' }, field('Test set file', file), h('div', {}, h('button', { class: 'primary', onclick: run }, 'Run test set')),
        h('div', {}, h('a', { href: '/split%20test%20set%20example.csv', download: 'split test set example.csv' }, 'Download an example file')))),
    res);
}

async function viewP2gReports() {
  if (!S.p2gAgency) return set(msg('warn', 'No collecting agency yet.'));
  const services = await api('GET', `/api/p2g/services?${aq()}`);
  const f = { from: h('input', { type: 'date', value: monthStart() }), to: h('input', { type: 'date', value: nextMonth() }),
    type: h('select', {}, h('option', { value: '' }, 'All'), h('option', {}, 'DOMESTIC'), h('option', {}, 'CUSTOMS')),
    service: h('select', {}, h('option', { value: '' }, 'All'), services.map(s => h('option', { value: s.id }, s.code))) };
  const out = h('div');
  let tab = 'split';
  const q = () => aq(Object.fromEntries(Object.entries({ from: f.from.value && new Date(f.from.value).toISOString(), to: f.to.value && new Date(f.to.value).toISOString(),
    paymentType: f.type.value, serviceId: f.service.value }).filter(([, v]) => v)));
  const tabs = h('div', { class: 'tabs' });
  const draw = () => {
    put(tabs, ...[['split', 'Transaction split report'], ['dist', 'Distribution report'], ['recon', 'Reconciliation'], ['test', 'Test set (RS-04)']]
      .map(([k, l]) => h('button', { class: tab === k ? 'active' : '', onclick: () => { tab = k; draw(); } }, l)));
    guard(async () => {
      if (tab === 'test') return put(out, splitTestPanel());
      if (tab === 'split') {
        const d = await api('GET', `/api/p2g/splits?${q()}`);
        put(out, h('div', { class: 'actions' }, h('button', { onclick: () => download(`/api/p2g/splits.csv?${q()}`) }, 'Download CSV')),
          table([{ label: 'Committed', render: r => fmtDate(r.committed_at) }, { label: 'Reference', key: 'reference' }, { label: 'Type', key: 'payment_type' },
            { label: 'Service', key: 'service_code' }, { label: 'G', render: r => amt(r.gross), num: true }, { label: 'A', render: r => amt(r.agency_share), num: true },
            { label: 'B', render: r => amt(r.partner_share), num: true }, { label: 'C', render: r => amt(r.net_government), num: true },
            { label: 'Hub fee', render: r => amt(r.hub_fee), num: true }, { label: 'DFSP fee', render: r => amt(r.dfsp_fee), num: true },
            { label: 'N', render: r => amt(r.treasury_share), num: true }, { label: 'Rule', render: r => `v${r.rule_version}` }, { label: 'Cur', key: 'currency' },
            { label: 'Review', render: r => r.review_flag ? st('mismatch') : '' }], d.rows),
          h('h3', {}, 'Totals'), table([{ label: 'Currency', key: 'c' }, { label: 'Payments', key: 'count', num: true }, { label: 'G', key: 'gross', num: true },
            { label: 'A', key: 'agencyShare', num: true }, { label: 'B', key: 'partnerShare', num: true }, { label: 'C', key: 'netGovernment', num: true },
            { label: 'Hub', key: 'hubFee', num: true }, { label: 'DFSP', key: 'dfspFee', num: true }, { label: 'N', key: 'treasuryShare', num: true }],
          Object.entries(d.totals).map(([c, t]) => ({ c, ...t }))));
      }
      if (tab === 'dist') {
        const d = await api('GET', `/api/p2g/distribution?${q()}`);
        put(out, h('div', { class: 'actions' }, h('button', { onclick: () => download(`/api/p2g/distribution.csv?${q()}`) }, 'Download CSV')),
          d.byCurrency.map(c => h('div', { class: 'card' }, h('h3', {}, `${c.currency}: ${c.payments} payments, G ${amt(c.gross)}`),
            table([{ label: 'Party', key: 'party' }, { label: 'Amount owed', render: r => amt(r.amount), num: true }],
              [...c.parties, { party: 'Hub fees (switch)', amount: c.hubFees }, { party: 'DFSP fee commission (all payer DFSPs)', amount: c.dfspFees }]),
            msg(c.balanced ? 'ok' : 'err', `Parties + fees = ${amt(c.check)} ${c.balanced ? 'equals' : 'does NOT equal'} G ${amt(c.gross)}`))),
          h('h3', {}, 'DFSP fee commission by payer DFSP'),
          table([{ label: 'Currency', key: 'currency' }, { label: 'Payer DFSP', key: 'payerDfsp' }, { label: 'Payments', key: 'payments', num: true }, { label: 'Commission', render: r => amt(r.amount), num: true }], d.dfspFees),
          d.flaggedForReview ? msg('warn', `${d.flaggedForReview} payment(s) flagged for review are not included.`) : null);
      }
      if (tab === 'recon') {
        const d = await api('GET', `/api/p2g/reconciliation?${q()}`);
        put(out, msg(d.matched ? 'ok' : 'warn', d.matched ? 'Zero difference: collections agree with the switch, and distributions plus fees equal G.' : 'Differences found: see the affected transactions below.'),
          table([{ label: 'Currency', key: 'currency' }, { label: 'Total G', render: r => amt(r.totalG), num: true }, { label: 'Committed at switch', render: r => amt(r.hubCommitted), num: true },
            { label: 'Difference', render: r => amt(r.differenceVsHub), num: true }, { label: 'Distributions + fees', render: r => amt(r.distributionsPlusFees), num: true },
            { label: 'Difference', render: r => amt(r.differenceVsG), num: true }], d.lines),
          d.differences.length ? [h('h3', {}, 'Affected transactions'), table([{ label: 'Transfer', render: r => h('span', { class: 'mono' }, r.transferId) },
            { label: 'Reference', key: 'reference' }, { label: 'Issue', key: 'issue' }, { label: 'Portal', key: 'portalAmount' }, { label: 'Switch', key: 'hubAmount' }], d.differences)] : null,
          S.mode === 'mock' ? h('div', { class: 'actions' }, h('button', { onclick: () => guard(async () => { await api('POST', `/api/p2g/mock/seed-mismatch?${aq()}`, { agencyId: S.p2gAgency }); toast('warn', 'Seeded a switch transfer the collection service never saw'); draw(); }) }, 'Demo: seed a mismatch at the switch')) : null);
      }
    }, out);
  };
  set(agencyPicker(viewP2gReports),
    h('div', { class: 'card row' }, field('From', f.from), field('To (exclusive)', f.to), field('Payment type', f.type), field('Service', f.service),
      h('div', {}, h('button', { class: 'primary', onclick: draw }, 'Apply'))), tabs, out);
  draw();
}


boot();
