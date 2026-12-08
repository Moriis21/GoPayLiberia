/* global h, put, api, msg, fmtDate, toast, guard, lucide, set, panel, download, S, APP_TZ */
// Role dashboards (DASHBOARDS_ENABLED) and "Download report" (REPORTS_ENABLED). Read-only: real data only.
(function () {
  const X = window.PortalExtras;
  if (!X) return;
  const G = () => window.GoCharts;
  const ROLE_TITLE = { MAKER: 'Maker dashboard', CHECKER: 'Checker dashboard', REVENUE_ADMIN: 'Collections dashboard', ADMIN: 'Administrator dashboard' };
  const PERIODS = [['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['year', 'This year'], ['custom', 'Custom range']];
  const ADMIN_SECTIONS = [['g2p', 'Disbursements'], ['p2g', 'Collections'], ['treasury', 'Treasury'], ['audit', 'Auditor']];
  const STATUS_COLOR = { PAID: '#1d7a46', UNPAID: '#035AE8', OVERDUE: '#d97706', CANCELLED: '#c7cfdb', COMPLETED: '#1d7a46', PARTIALLY_COMPLETED: '#d97706',
    FAILED: '#b42318', PENDING_APPROVAL: '#7fb0ff', VALIDATED: '#035AE8', VALIDATION_ERRORS: '#b42318', REJECTED: '#5b6b80', EXECUTING: '#0e7490',
    HELD_INSUFFICIENT_FUNDS: '#d97706', APPROVED: '#001346', UPLOADED: '#c7cfdb', MISMATCH: '#b42318', POSSIBLE_MATCH: '#d97706', NOT_REGISTERED: '#5b6b80' };
  const PALETTE = ['#035AE8', '#1d7a46', '#d97706', '#001346', '#7fb0ff', '#0e7490', '#b42318', '#c7cfdb'];
  const words = v => String(v || '').replace(/_/g, ' ').toLowerCase().replace(/^./, c => c.toUpperCase());
  const fmtMoney = v => Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const state = { period: 'month', from: '', to: '', currency: '', section: 'g2p' };
  const query = extra => {
    const p = new URLSearchParams({ period: state.period });
    if (state.period === 'custom') { p.set('from', state.from); p.set('to', state.to); }
    if (state.currency) p.set('currency', state.currency);
    for (const [k, v] of Object.entries(extra || {})) if (v !== '' && v != null) p.set(k, v);
    return p.toString();
  };

  // Bucket key "2026-12-08", "2026-12-08 14" or "2026-12" as a short axis label.
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const keyLabel = k => {
    if (/^\d{4}-\d{2}-\d{2} \d{2}$/.test(k)) return `${k.slice(11)}:00`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(k)) return `${Number(k.slice(8))} ${MONTHS[Number(k.slice(5, 7)) - 1]}`;
    if (/^\d{4}-\d{2}$/.test(k)) return `${MONTHS[Number(k.slice(5, 7)) - 1]} ${k.slice(2, 4)}`;
    return k;
  };

  // ---------- tiles ----------
  function show(v, kind, cur) {
    if (v === null || v === undefined) return '-';
    if (kind === 'money') return `${cur} ${fmtMoney(v)}`;
    if (kind === 'pct') return `${v}%`;
    if (kind === 'hours') return Number(v) < 1 ? `${Math.round(Number(v) * 60)} min` : `${v} h`;
    if (kind === 'days') return `${v} days`;
    return Number(v).toLocaleString();
  }
  function delta(t) {
    if (t.better === 'none' || t.prev === undefined) return null;
    const v = Number(t.value), p = Number(t.prev);
    if (t.value == null || t.prev == null) return h('span', { class: 'kd kd-flat' }, t.value == null ? 'No data' : 'No data for the previous period');
    if (v === p) return h('span', { class: 'kd kd-flat' }, 'Same as the previous period');
    const up = v > p;
    const good = t.better === 'up' ? up : !up;
    const text = t.kind === 'pct' ? `${up ? '+' : ''}${(v - p).toFixed(1)} points`
      : p === 0 ? 'up from 0' : `${up ? '+' : ''}${Math.round(((v - p) / Math.abs(p)) * 100)}%`;
    return h('span', { class: `kd ${good ? 'kd-good' : 'kd-bad'}` }, h('span', { class: 'kd-arrow', 'aria-hidden': 'true' }, up ? '↑' : '↓'),
      p === 0 && t.kind !== 'pct' ? `${text} in the previous period` : `${text} vs previous period`);
  }
  const tiles = (list, cur) => h('div', { class: 'kpis' }, list.map(t => h('div', { class: 'kpi' },
    h('div', { class: 'kpi-k' }, t.label), h('div', { class: 'kpi-v' }, show(t.value, t.kind, t.currency || cur)), delta(t), t.sub ? h('div', { class: 'kpi-s' }, t.sub) : null)));
  const card = (title, ...body) => h('section', { class: 'dcard' }, h('h3', {}, title), body);

  // ---------- sections ----------
  function g2pSection(m, c, opts = {}) {
    const ch = G();
    const cur = m.currency;
    return [
      opts.title ? h('h2', { class: 'dsec' }, opts.title) : null,
      tiles(m.tiles, cur),
      h('div', { class: 'dgrid' },
        card(`Amount paid per ${bucketWord()} (${cur})`, ch.bars({ series: [{ key: 'paid', label: `Paid ${cur}`, color: ch.C.blue }], data: m.charts.daily, labelOf: keyLabel, money: true })),
        card('Successful and failed payments', ch.bars({ series: [{ key: 'ok', label: 'Paid', color: ch.C.green }, { key: 'failed', label: 'Failed', color: ch.C.red }],
          data: m.charts.daily, labelOf: keyLabel, stacked: true })),
        card(`Payments by receiving DFSP (${cur})`, ch.hbars(m.charts.byDfsp.map(d => ({ label: d.label, value: d.value, text: `${cur} ${fmtMoney(d.value)}`, sub: `${d.count} payments` })))),
        card('Failed transfers by error code', failTable(m.charts.failuresByCode))),
      c ? [h('h2', { class: 'dsec' }, 'Approvals'), checkerBlocks(c)] : null,
    ];
  }
  const failTable = rows => G().sortable([{ label: 'Code', key: 'code' }, { label: 'What it means', key: 'reason' }, { label: 'Records', key: 'count', num: true }], rows,
    { empty: 'No failed transfers in this period.' });
  function checkerBlocks(c) {
    const ch = G();
    return [tiles(c.tiles), h('div', { class: 'dgrid' },
      card(`Decisions per ${bucketWord()}`, ch.bars({ series: [{ key: 'approved', label: 'Approved', color: ch.C.green }, { key: 'rejected', label: 'Rejected', color: ch.C.red }],
        data: c.charts.decisions, labelOf: keyLabel, stacked: true })),
      card('Batches by status (created in the period)', ch.donut(c.charts.status.map((s, i) => ({ label: words(s.label), value: s.value, color: STATUS_COLOR[s.label] || PALETTE[i % PALETTE.length] })))),
      card('Ghost-worker flags (names that did not match)', ch.hbars(c.charts.flags.map(f => ({ label: words(f.label), value: f.value, color: STATUS_COLOR[f.label] }))))) ];
  }

  const rateColor = r => (r == null ? '#c7cfdb' : r >= 90 ? '#1d7a46' : r >= 60 ? '#035AE8' : r >= 40 ? '#d97706' : '#b42318');
  const RISK_CLS = { high: 'risk-high', medium: 'risk-med', low: 'risk-low', none: 'risk-none' };
  function lraSection(l) {
    const ch = G();
    const cur = l.currency;
    const c = l.charts;
    const sp = l.split;
    return [
      tiles(l.tiles, cur),
      h('div', { class: 'dgrid' },
        card(`Issued, collected and outstanding (${cur})`, ch.bars({ series: [{ key: 'issued', label: 'Issued', color: ch.C.navy }, { key: 'collected', label: 'Collected', color: ch.C.green },
          { key: 'outstanding', label: 'Outstanding', color: ch.C.orange }], data: c.series, labelOf: keyLabel, money: true })),
        card(`Cash arriving per ${bucketWord()} (${cur})`, ch.bars({ series: [{ key: 'collected', label: `Collected ${cur}`, color: ch.C.blue }], data: c.series, labelOf: keyLabel, money: true })),
        card(`Outstanding by service (${cur})`, ch.hbars(c.byService.filter(s => Number(s.outstanding) > 0).map(s => ({ label: s.code, sub: s.name, value: s.outstanding,
          text: `${cur} ${fmtMoney(s.outstanding)}`, color: ch.C.orange })))),
        card('Collection rate by service', h('div', {}, ch.hbars(c.byService.map(s => ({ label: s.code, sub: `${s.paidCount} of ${s.issuedCount} bills`, value: s.rate ?? 0,
          text: s.rate == null ? '-' : `${s.rate}%`, color: rateColor(s.rate) })), { max: 100 }),
          h('p', { class: 'ch-key' }, h('i', { style: 'background:#1d7a46' }), '90% or more ', h('i', { style: 'background:#035AE8' }), '60% or more ',
            h('i', { style: 'background:#d97706' }), '40% or more ', h('i', { style: 'background:#b42318' }), 'below 40%'))),
        card('Bills by service: fully paid, part paid, unpaid', c.byService.length ? ch.bars({ series: [{ key: 'paid', label: 'Fully paid', color: ch.C.green },
          { key: 'part', label: 'Part paid', color: ch.C.sky }, { key: 'unpaid', label: 'Unpaid', color: ch.C.orange }],
          data: c.byService.map(s => ({ k: s.code, paid: s.paidCount, part: s.partCount, unpaid: s.unpaidCount })), stacked: true, height: 200 })
          : h('p', { class: 'ch-none' }, 'Nothing to show for this period.'), h('p', { class: 'ch-note muted' }, 'GoPay bills are paid in full in one payment, so part paid is always 0.')),
        card('Bills by status', ch.donut(c.status.map((s, i) => ({ label: words(s.label), value: s.value, color: STATUS_COLOR[s.label] || PALETTE[i % PALETTE.length] })))),
        card(`Biggest debtors (${cur}, all open bills)`, ch.hbars(c.debtors.map(d => ({ label: d.label, sub: `${d.bills} bill${d.bills === 1 ? '' : 's'}`, value: d.value,
          text: `${cur} ${fmtMoney(d.value)}`, color: ch.C.red })))),
      card(`Revenue split (${cur}, payments committed in the period)`, sp.payments ? h('div', { class: 'split-row' },
        [['G gross', sp.gross], ['A agency', sp.agency], ['B partner', sp.partner], ['C net to government', sp.netGovernment], ['Hub fee', sp.hubFee],
          ['DFSP fee', sp.dfspFee], ['N treasury', sp.treasury]].map(([k, v]) => h('div', {}, h('span', {}, k), h('b', {}, `${cur} ${fmtMoney(v)}`))),
        h('div', { class: sp.balanced ? 'split-ok' : 'split-bad' }, sp.balanced ? 'Balanced: A + B + N + fees = G' : 'Not balanced: check the reconciliation'))
        : h('p', { class: 'ch-none' }, 'No payments committed in this period.'))),
      card('Who has paid and who still owes', G().sortable([
          { label: 'Reference', key: 'reference', render: r => h('span', { class: 'mono' }, r.reference) },
          { label: 'Taxpayer', key: 'taxpayer' }, { label: 'Service', key: 'service' },
          { label: 'Amount', key: 'amount', num: true, sort: r => Number(r.amount), render: r => `${r.currency} ${fmtMoney(r.amount)}` },
          { label: 'Due', key: 'dueDate', render: r => r.dueDate || '-' },
          { label: 'Status', key: 'status', render: r => h('span', { class: `chip-st chip-${r.status}` }, words(r.status)) },
          { label: 'Risk', sort: r => ({ high: 3, medium: 2, low: 1, none: 0 })[r.risk.level], render: r => h('span', { class: `risk ${RISK_CLS[r.risk.level]}` }, r.risk.text) },
          { label: 'Paid', key: 'paidAt', render: r => (r.paidAt ? fmtDate(r.paidAt) : '') }], c.ledger, { empty: 'No bills issued in this period.', nowrap: true })),
    ];
  }

  function treasurySection(t, cur) {
    const ch = G();
    const sp = t.split;
    return [
      h('div', { class: 'kpis' },
        h('div', { class: 'kpi' }, h('div', { class: 'kpi-k' }, `Received (${cur})`), h('div', { class: 'kpi-v' }, `${cur} ${fmtMoney(sp.gross)}`), h('div', { class: 'kpi-s' }, `${sp.payments} payments`)),
        h('div', { class: 'kpi' }, h('div', { class: 'kpi-k' }, 'To the treasury (N)'), h('div', { class: 'kpi-v' }, `${cur} ${fmtMoney(sp.treasury)}`)),
        h('div', { class: 'kpi' }, h('div', { class: 'kpi-k' }, 'Reconciliation gaps'), h('div', { class: 'kpi-v' }, String(t.gaps.length)),
          h('div', { class: `kpi-s ${t.missingCredits ? 'kd-bad' : ''}` }, `${t.missingCredits} missing credit${t.missingCredits === 1 ? '' : 's'}`))),
      h('div', { class: 'dgrid' },
        card(`Received by split rule (${cur})`, G().sortable([{ label: 'Agency', key: 'agency' }, { label: 'Service', key: 'service' }, { label: 'Rule', key: 'ruleVersion', num: true },
          { label: 'Payments', key: 'payments', num: true }, { label: 'G gross', key: 'gross', num: true, sort: r => Number(r.gross), render: r => fmtMoney(r.gross) },
          { label: 'N treasury', key: 'treasury', num: true, sort: r => Number(r.treasury), render: r => fmtMoney(r.treasury) }], t.byRule)),
        card(`Split totals (${cur})`, ch.hbars([['A agency', sp.agency, ch.C.blue], ['B partner', sp.partner, ch.C.sky], ['N treasury', sp.treasury, ch.C.green],
          ['Hub fee', sp.hubFee, ch.C.navy], ['DFSP fee', sp.dfspFee, ch.C.orange]].map(([label, value, color]) => ({ label, value, color, text: `${cur} ${fmtMoney(value)}` }))))),
      card('Reconciliation gaps (GoPay records against the switch)', t.gaps.length ? G().sortable([{ label: 'Agency', key: 'agency' },
        { label: 'Issue', key: 'issue', render: r => h('span', { class: r.kind === 'MISSING_CREDIT' ? 'risk risk-high' : 'risk risk-med' }, r.issue) },
        { label: 'Reference', key: 'reference' }, { label: 'GoPay', key: 'portalAmount', num: true }, { label: 'Switch', key: 'hubAmount', num: true },
        { label: 'Transfer', key: 'transferId', render: r => h('span', { class: 'mono' }, String(r.transferId || '').slice(0, 13)) }], t.gaps)
        : h('p', { class: 'ch-none ok' }, 'No gaps: every committed transfer is credited and every split matches the switch.')),
    ];
  }

  function auditSection(a) {
    const ch = G();
    const chColor = { USSD: '#001346', 'Pay now': '#035AE8', 'Wallet app': '#1d7a46', 'Not recorded': '#c7cfdb' };
    return [h('div', { class: 'dgrid' },
      card('Payment channels (bills paid in the period)', ch.donut(a.channels.map((c, i) => ({ label: c.label, value: c.value, color: chColor[c.label] || PALETTE[i % PALETTE.length] }))),
        h('p', { class: 'ch-note muted' }, 'Pay now is the web and QR payment page; USSD includes the phone simulator dial codes. Payments made before channel tracking show as not recorded.')),
      card('Notifications sent', G().sortable([{ label: 'Channel', key: 'channel' }, { label: 'Status', key: 'status', render: r => words(r.status) }, { label: 'Messages', key: 'value', num: true }],
        a.notifications, { empty: 'No notifications in this period.' })),
      card('Failed transfers by error code', failTable(a.failuresByCode)))];
  }

  function bucketWord() { return { hour: 'hour', day: 'day', month: 'month' }[state.bucket] || 'day'; }

  // ---------- report menu ----------
  async function reportMenu(btn, defaults = {}) {
    const list = await api('GET', '/api/reports');
    document.querySelector('.rep-menu')?.remove();
    const p = { period: state.period, from: state.from, to: state.to, currency: state.currency, ...defaults };
    const perSel = h('select', { 'aria-label': 'Period' }, PERIODS.map(([k, t]) => h('option', { value: k, selected: k === p.period ? true : null }, t)));
    const f = h('input', { type: 'date', value: p.from || '' }), t = h('input', { type: 'date', value: p.to || '' });
    const range = h('div', { class: 'rep-range', hidden: p.period !== 'custom' }, f, h('span', {}, 'to'), t);
    perSel.addEventListener('change', () => { range.hidden = perSel.value !== 'custom'; });
    const curSel = h('select', { 'aria-label': 'Currency' }, h('option', { value: '' }, 'LRD and USD'), ['LRD', 'USD'].map(c => h('option', { value: c, selected: c === p.currency ? true : null }, c)));
    const url = (key, fmt) => {
      const q = new URLSearchParams({ period: perSel.value });
      if (perSel.value === 'custom') { q.set('from', f.value); q.set('to', t.value); }
      if (curSel.value) q.set('currency', curSel.value);
      for (const k of ['status', 'batchId', 'serviceId']) if (p[k]) q.set(k, p[k]);
      return `/api/reports/${key}.${fmt}?${q}`;
    };
    const close = () => { menu.remove(); document.removeEventListener('click', away, true); };
    const away = e => { if (!menu.contains(e.target) && e.target !== btn) close(); };
    const menu = h('div', { class: 'rep-menu', role: 'dialog', 'aria-label': 'Download report' },
      h('div', { class: 'rep-head' }, h('b', {}, 'Download report'), h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: close }, lucide('close'))),
      h('div', { class: 'rep-filters' }, perSel, curSel), range,
      list.filter(r => !defaults.only || defaults.only.includes(r.key)).map(r => h('div', { class: 'rep-item' }, h('span', {}, r.title),
        h('span', { class: 'rep-fmts' }, ['csv', 'pdf', 'xlsx'].map(fmt => h('button', { type: 'button', onclick: () => {
          if (perSel.value === 'custom' && (!f.value || !t.value)) return toast('warn', 'Choose the start and end dates');
          download(url(r.key, fmt)); toast('ok', `Preparing ${r.title} (${fmt.toUpperCase()})`);
        } }, fmt.toUpperCase()))))));
    const box = btn.getBoundingClientRect();
    menu.style.top = `${window.scrollY + box.bottom + 6}px`;
    menu.style.right = `${Math.max(8, document.documentElement.clientWidth - box.right)}px`;
    document.body.appendChild(menu);
    setTimeout(() => document.addEventListener('click', away, true), 0);
  }
  const reportButton = defaults => {
    if (!S.features?.reports) return null;
    const b = h('button', { type: 'button', class: 'btn-ic rep-btn', onclick: () => guard(() => reportMenu(b, defaults)) }, lucide('download'), 'Download report');
    return b;
  };

  // ---------- the page ----------
  async function viewDashboard() {
    const role = S.user.role;
    const body = h('div', { class: 'dbody' }, h('div', { class: 'state' }, lucide('loader', 'spin'), h('p', {}, 'Loading…')));
    const seg = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Period' });
    const f = h('input', { type: 'date', value: state.from, 'aria-label': 'From' }), t = h('input', { type: 'date', value: state.to, 'aria-label': 'To' });
    const custom = h('div', { class: 'dcustom', hidden: state.period !== 'custom' }, f, h('span', {}, 'to'), t,
      h('button', { type: 'button', class: 'primary', onclick: () => { if (!f.value || !t.value) return toast('warn', 'Choose both dates'); state.from = f.value; state.to = t.value; load(); } }, 'Apply'));
    const curSeg = h('div', { class: 'seg seg-sm', 'aria-label': 'Currency' });
    const paintSeg = () => {
      put(seg, PERIODS.map(([k, label]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(state.period === k), class: state.period === k ? 'on' : '',
        onclick: () => { state.period = k; custom.hidden = k !== 'custom'; paintSeg(); if (k !== 'custom' || (state.from && state.to)) load(); } }, label)));
    };
    if (role === 'CHECKER') curSeg.hidden = true;
    const paintCur = cur => put(curSeg, ['LRD', 'USD'].map(c => h('button', { type: 'button', class: cur === c ? 'on' : '', onclick: () => { state.currency = c; load(); } }, c)));
    const tabs = role === 'ADMIN' ? h('div', { class: 'dtabs', role: 'tablist' }) : null;
    const paintTabs = () => tabs && put(tabs, ADMIN_SECTIONS.map(([k, label]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(state.section === k),
      class: state.section === k ? 'on' : '', onclick: () => { state.section = k; paintTabs(); load(); } }, label)));
    const sub = h('p', { class: 'sub' });
    paintSeg(); paintTabs();

    async function load() {
      put(body, h('div', { class: 'state' }, lucide('loader', 'spin'), h('p', {}, 'Loading…')));
      const d = await guard(() => api('GET', `/api/dashboards?${query(role === 'ADMIN' ? { section: state.section } : {})}`), body);
      if (!d) return;
      state.bucket = d.period.bucket;
      const cur = (d.lra || d.maker)?.currency || state.currency || 'USD';
      paintCur(cur);
      const last = new Date(new Date(d.period.to).getTime() - 1000);
      put(sub, `${d.period.label}: ${dayText(d.period.from)} to ${dayText(last)} · compared with ${dayText(d.period.prevFrom)} to ${dayText(new Date(new Date(d.period.prevTo).getTime() - 1000))} · ${d.period.tz}`);
      if (d.empty) return put(body, h('div', { class: 'state dempty' }, lucide('inbox'), h('b', {}, 'No activity in this period'),
        h('p', {}, 'Nothing was created, paid or collected in this period. Choose another period above.')));
      const out = [];
      if (role === 'MAKER') out.push(g2pSection(d.maker));
      if (role === 'CHECKER') out.push(checkerBlocks(d.checker));
      if (role === 'REVENUE_ADMIN') out.push(lraSection(d.lra));
      if (role === 'ADMIN') {
        if (d.maker) out.push(g2pSection(d.maker, d.checker, { title: 'Payments sent (all agencies)' }));
        if (d.lra) out.push(h('h2', { class: 'dsec' }, 'Collections (all agencies)'), lraSection(d.lra));
        if (d.treasury) out.push(h('h2', { class: 'dsec' }, 'Treasury'), treasurySection(d.treasury, cur));
        if (d.audit) out.push(h('h2', { class: 'dsec' }, 'Auditor'), auditSection(d.audit));
      }
      put(body, out);
    }
    set(h('div', { class: 'dash' },
      h('div', { class: 'dhead' }, h('div', {}, h('h1', {}, ROLE_TITLE[role] || 'Dashboard'), sub),
        h('div', { class: 'dctl' }, curSeg, reportButton({ only: undefined }))),
      h('div', { class: 'dbar' }, seg, custom), tabs, body));
    await load();
  }
  const dayText = v => new Date(v).toLocaleDateString(undefined, { timeZone: APP_TZ, day: 'numeric', month: 'short', year: 'numeric' });

  // "Download report" on the batch, bills and splits lists (the list page itself is unchanged; the button is added beside it).
  const LIST_REPORTS = [
    [/^\/batches$/, ['g2p-batches', 'g2p-records', 'approvals']],
    [/^\/approvals$/, ['g2p-batches', 'approvals']],
    [/^\/batch\/(\d+)$/, ['g2p-records'], m => ({ batchId: m[1] })],
    [/^\/p2g\/references$/, ['p2g-collections', 'outstanding']],
    [/^\/p2g\/reports$/, ['split-by-rule', 'reconciliation', 'p2g-collections']],
    [/^\/p2g\/distribution$/, ['split-by-rule']],
  ];
  function addListButton() {
    if (!S.user || !S.features?.reports) return;
    const hash = location.hash.slice(1);
    const hit = LIST_REPORTS.map(([re, only, extra]) => { const m = re.exec(hash); return m && { only, extra: extra ? extra(m) : {} }; }).find(Boolean);
    if (!hit) return;
    let tries = 0;
    const iv = setInterval(() => {
      const main = document.querySelector('main');
      if (++tries > 40 || location.hash.slice(1) !== hash) return clearInterval(iv);
      if (!main || main.querySelector('.state') || main.querySelector('.rep-btn')) return;
      clearInterval(iv);
      const btn = reportButton({ only: hit.only, ...hit.extra });
      if (!btn) return;
      const at = main.querySelector('.panel-bar .pb-right') || main.querySelector('.actions');
      if (at) at.prepend(btn); else main.prepend(h('div', { class: 'actions rep-line' }, btn));
    }, 150);
  }
  window.addEventListener('hashchange', addListButton);
  const kick = setInterval(() => { if (S.user && S.features) { clearInterval(kick); addListButton(); } }, 300);

  X.view(/^\/dashboard$/, viewDashboard, 'dashboards');
  X.navItem({ roles: ['MAKER', 'CHECKER', 'REVENUE_ADMIN', 'ADMIN'], feature: 'dashboards', first: true, link: ['#/dashboard', 'My dashboard', 'dashboard'] });
  window.DashboardKeyLabel = keyLabel;   // for tests
  // Shared with the page dashboards and the audit log page.
  window.GoDash = { tiles, card, reportButton, keyLabel, PERIODS, words, STATUS_COLOR, PALETTE, fmtMoney, dayText };
})();
