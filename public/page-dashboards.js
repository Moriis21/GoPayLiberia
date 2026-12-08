/* global h, put, api, toast, guard, lucide, S, APP_TZ */
// Dashboard strip at the top of the main pages (PAGE_DASHBOARDS_ENABLED). The page below it is unchanged.
(function () {
  const PAGES = [
    [/^\/users$/, { ADMIN: 'users' }],
    [/^\/batches$/, { ADMIN: 'disbursements', MAKER: 'maker-batches', CHECKER: 'checker-batches' }],
    [/^\/approvals$/, { CHECKER: 'checker-batches' }],
    [/^\/p2g\/references$/, { ADMIN: 'references', REVENUE_ADMIN: 'references' }],
    [/^\/p2g\/reports$/, { ADMIN: 'reports', REVENUE_ADMIN: 'reports' }],
  ];
  const TITLES = { users: 'Users overview', disbursements: 'Disbursements overview', references: 'Payment references overview', reports: 'Report downloads overview',
    'maker-batches': 'My batches overview', 'checker-batches': 'Approvals overview', logs: 'Activity overview' };
  const MONEY_PAGES = new Set(['disbursements', 'references', 'maker-batches']);
  const state = { period: 'month', from: '', to: '', currency: '' };

  // A strip for one page; opts.download replaces the report button (the audit log page has its own download).
  function strip(page, opts = {}) {
    const D = window.GoDash, G = window.GoCharts;
    const box = h('section', { class: 'pstrip', 'aria-label': TITLES[page] });
    const body = h('div', { class: 'pstrip-body' });
    const sub = h('span', { class: 'pstrip-sub' });
    const seg = h('div', { class: 'seg seg-sm', role: 'tablist', 'aria-label': 'Period' });
    const f = h('input', { type: 'date', value: state.from, 'aria-label': 'From' }), t = h('input', { type: 'date', value: state.to, 'aria-label': 'To' });
    const custom = h('div', { class: 'dcustom', hidden: state.period !== 'custom' }, f, h('span', {}, 'to'), t,
      h('button', { type: 'button', class: 'primary', onclick: () => { if (!f.value || !t.value) return toast('warn', 'Choose both dates'); state.from = f.value; state.to = t.value; load(); } }, 'Apply'));
    const curSeg = h('div', { class: 'seg seg-sm', 'aria-label': 'Currency', hidden: !MONEY_PAGES.has(page) });
    const right = h('div', { class: 'pstrip-ctl' }, curSeg);
    const paintSeg = () => put(seg, D.PERIODS.map(([k, label]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(state.period === k),
      class: state.period === k ? 'on' : '', onclick: () => { state.period = k; custom.hidden = k !== 'custom'; paintSeg(); if (k !== 'custom' || (state.from && state.to)) load(); } }, label)));
    const query = () => {
      const p = new URLSearchParams({ period: state.period });
      if (state.period === 'custom') { p.set('from', state.from); p.set('to', state.to); }
      if (state.currency && MONEY_PAGES.has(page)) p.set('currency', state.currency);
      return p;
    };
    let btn = null;
    async function load() {
      put(body, h('div', { class: 'pstrip-wait' }, lucide('loader', 'spin'), 'Loading…'));
      const d = await guard(() => api('GET', `/api/page-dashboards/${page}?${query()}`), body);
      if (!d) return;
      const bucket = { hour: 'hour', day: 'day', month: 'month' }[d.period.bucket] || 'day';
      if (MONEY_PAGES.has(page)) put(curSeg, ['LRD', 'USD'].map(c => h('button', { type: 'button', class: d.currency === c ? 'on' : '', onclick: () => { state.currency = c; load(); } }, c)));
      const last = new Date(new Date(d.period.to).getTime() - 1000);
      put(sub, `${d.period.label}: ${D.dayText(d.period.from)} to ${D.dayText(last)}, compared with the period before · ${d.period.tz}`);
      if (btn) btn.remove();
      btn = opts.download ? opts.download(query()) : (d.reports.length ? D.reportButton({ only: d.reports, period: state.period, from: state.from, to: state.to, currency: d.currency || '' }) : null);
      if (btn) right.appendChild(btn);
      if (d.empty) return put(body, h('div', { class: 'pstrip-empty' }, lucide('inbox'), h('b', {}, 'No activity in this period'), h('span', {}, 'Choose another period above.')));
      const charts = d.charts.map(c => {
        const title = c.title.replace('{bucket}', bucket);
        if (c.type === 'donut') return D.card(title, c.data.length ? G.donut(c.data.map((x, i) => ({ label: D.words(x.label), value: x.value, color: D.STATUS_COLOR[x.label] || D.PALETTE[i % D.PALETTE.length] })))
          : h('p', { class: 'muted' }, 'Nothing in this period.'));
        if (c.type === 'hbars') return D.card(title, G.hbars(c.data));
        return D.card(title, G.bars({ series: c.series.map(([key, label, color]) => ({ key, label, color: G.C[color] || color })), data: c.data, labelOf: D.keyLabel,
          stacked: !!c.stacked, money: !!c.money, height: 180 }));
      });
      put(body, D.tiles(d.tiles, d.currency), h('div', { class: 'dgrid pstrip-charts' }, charts), d.note ? h('p', { class: 'pstrip-note' }, d.note) : null);
    }
    paintSeg();
    put(box, h('div', { class: 'pstrip-head' }, h('div', {}, h('h2', {}, TITLES[page]), sub), right), h('div', { class: 'dbar' }, seg, custom), body);
    load();
    return box;
  }
  window.PageStrip = strip;

  function inject() {
    if (!S.user || !S.features?.pageDashboards || !window.GoDash) return;
    const hash = location.hash.slice(1);
    const hit = PAGES.find(([re]) => re.test(hash));
    const page = hit && hit[1][S.user.role];
    if (!page) return;
    let tries = 0;
    const iv = setInterval(() => {
      const main = document.querySelector('main');
      if (++tries > 60 || location.hash.slice(1) !== hash) return clearInterval(iv);
      if (!main || main.querySelector('.pstrip') || main.querySelector('.spin') || !main.firstElementChild) return;
      clearInterval(iv);
      const el = strip(page);
      const head = main.querySelector('.page-head');
      if (head && head.parentNode) head.parentNode.insertBefore(el, head.nextSibling); else main.prepend(el);
    }, 150);
  }
  window.addEventListener('hashchange', inject);
  const kick = setInterval(() => { if (S.user && S.features) { clearInterval(kick); inject(); } }, 300);
  window.PageStripInject = inject;
})();
