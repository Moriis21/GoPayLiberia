/* global h, put, api, toast, guard, lucide, set, download, fmtDate, S */
// "Audit log" page (AUDIT_LOG_UI_ENABLED): who did what, when, with what result. An administrator sees every agency, others their own.
(function () {
  const X = window.PortalExtras;
  if (!X) return;
  const f = { period: 'month', from: '', to: '', user: '', role: '', category: '', action: '', result: '', ref: '', q: '', page: 0 };
  const params = () => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v !== '' && v != null && !(k === 'page' && !v)) p.set(k, v);
    if (f.period !== 'custom') { p.delete('from'); p.delete('to'); }
    return p;
  };
  const badge = r => h('span', { class: `alog-res ${r.result === 'failed' ? 'bad' : 'ok'}` }, r.result === 'failed' ? 'Failed' : 'Success');
  const objectLink = r => {
    if (r.entity === 'payment' && r.entityId && r.entityId !== '(none)') return h('a', { href: `#/audit-log/bill/${encodeURIComponent(r.entityId)}`, onclick: e => e.stopPropagation() }, r.entityId);
    if (r.entity === 'batch') return h('a', { href: `#/audit-log/batch/${r.entityId}`, onclick: e => e.stopPropagation() }, `Batch #${r.entityId}`);
    return [r.entity === 'request' ? '' : r.entity, r.entityId].filter(Boolean).join(' ');
  };

  async function viewLog() {
    const meta = await api('GET', '/api/audit-log/meta');
    const out = h('div', { class: 'alog-body' });
    const input = (k, attrs = {}) => { const el = h('input', { value: f[k], ...attrs }); el.addEventListener('change', () => { f[k] = el.value.trim(); }); return el; };
    const select = (k, opts, all) => { const el = h('select', {}, h('option', { value: '' }, all), opts.map(([v, t]) => h('option', { value: v, selected: f[k] === v ? true : null }, t)));
      el.addEventListener('change', () => { f[k] = el.value; }); return el; };
    const period = select('period', window.GoDash.PERIODS.filter(([k]) => k !== 'custom').concat([['custom', 'Date range']]), 'This month');
    period.querySelector('option').remove();
    const fromEl = input('from', { type: 'date', 'aria-label': 'From' }), toEl = input('to', { type: 'date', 'aria-label': 'To' });
    const range = h('span', { class: 'alog-range', hidden: f.period !== 'custom' }, fromEl, 'to', toEl);
    period.addEventListener('change', () => { range.hidden = period.value !== 'custom'; });
    const run = () => { f.page = 0; load(); };
    const form = h('form', { class: 'alog-filters', onsubmit: e => { e.preventDefault(); run(); } },
      h('label', {}, 'Period', period, range),
      h('label', {}, 'User', input('user', { placeholder: 'username' })),
      h('label', {}, 'Role', select('role', meta.roles.map(r => [r, r.replace('_', ' ').toLowerCase()]), 'All roles')),
      h('label', {}, 'Type', select('category', Object.entries(meta.categories), 'All types')),
      h('label', {}, 'Action', select('action', meta.actions.map(a => [a.key, a.label]), 'All actions')),
      h('label', {}, 'Result', select('result', [['success', 'Success'], ['failed', 'Failed']], 'Any result')),
      h('label', {}, 'Bill or batch', input('ref', { placeholder: 'LRA-D-... or 12' })),
      h('label', {}, 'Search', input('q', { placeholder: 'any text' })),
      h('div', { class: 'alog-go' }, h('button', { type: 'submit', class: 'primary' }, 'Show'),
        h('button', { type: 'button', onclick: () => { Object.assign(f, { period: 'month', from: '', to: '', user: '', role: '', category: '', action: '', result: '', ref: '', q: '', page: 0 }); viewLog(); } }, 'Clear')));
    const dl = h('span', { class: 'rep-fmts alog-dl' }, h('b', {}, 'Download'), ['csv', 'pdf', 'xlsx'].map(fmt => h('button', { type: 'button', onclick: () => {
      if (f.period === 'custom' && (!f.from || !f.to)) return toast('warn', 'Choose the start and end dates');
      download(`/api/audit-log/export.${fmt}?${params()}`); toast('ok', `Preparing the audit log (${fmt.toUpperCase()})`);
    } }, fmt.toUpperCase())));

    async function load() {
      if (f.period === 'custom' && (!f.from || !f.to)) return toast('warn', 'Choose the start and end dates');
      put(out, h('div', { class: 'state' }, lucide('loader', 'spin'), h('p', {}, 'Loading…')));
      const d = await guard(() => api('GET', `/api/audit-log?${params()}`), out);
      if (!d) return;
      if (!d.rows.length) return put(out, h('div', { class: 'state dempty' }, lucide('inbox'), h('b', {}, 'No activity in this period'), h('p', {}, 'Nothing matches these filters.')));
      const rows = d.rows.map(r => {
        const tr = h('tr', { class: 'clickable', tabindex: '0' },
          h('td', { class: 'nowrap' }, fmtDate(r.at)),
          h('td', {}, h('b', {}, r.actor), h('div', { class: 'muted' }, (r.role || '').replace('_', ' ').toLowerCase())),
          h('td', {}, r.label, h('div', { class: 'muted' }, r.categoryLabel)),
          h('td', {}, objectLink(r)),
          h('td', {}, badge(r), r.reason ? h('div', { class: 'muted' }, r.reason) : null),
          h('td', {}, r.channel || ''), h('td', { class: 'muted' }, r.ip || ''));
        const open = () => {
          const next = tr.nextElementSibling;
          if (next && next.classList.contains('alog-detail')) return next.remove();
          tr.after(h('tr', { class: 'alog-detail' }, h('td', { colspan: 7 }, detail(r))));
        };
        tr.addEventListener('click', open);
        tr.addEventListener('keydown', e => { if (e.key === 'Enter') open(); });
        return tr;
      });
      const pages = Math.ceil(d.total / d.pageSize);
      put(out, h('p', { class: 'muted' }, `${d.total.toLocaleString()} entries · ${d.period.label} · times in ${d.period.tz} · ${meta.scope === 'all' ? 'all agencies' : 'your agency only'} · click an entry for details`),
        h('div', { class: 'tablewrap' }, h('table', { class: 'alog-table' },
          h('thead', {}, h('tr', {}, ['Time', 'Who', 'What', 'Object', 'Result', 'Channel', 'IP address'].map(t => h('th', {}, t)))), h('tbody', {}, rows))),
        pages > 1 ? h('div', { class: 'alog-pager' },
          h('button', { type: 'button', disabled: f.page <= 0 ? true : null, onclick: () => { f.page--; load(); } }, 'Newer'),
          h('span', {}, `Page ${f.page + 1} of ${pages}`),
          h('button', { type: 'button', disabled: f.page >= pages - 1 ? true : null, onclick: () => { f.page++; load(); } }, 'Older')) : null);
    }
    const strip = S.features?.pageDashboards && window.PageStrip ? window.PageStrip('logs', { download: () => null }) : null;
    set(h('div', { class: 'alog' },
      h('div', { class: 'page-head' }, h('span', { class: 'ph-ic' }, lucide('shieldCheck')), h('div', {}, h('h1', {}, 'Audit log'),
        h('p', { class: 'sub' }, 'Every sign-in and action: who, when, what, on which bill or batch, and the result. Entries cannot be changed or deleted.'))),
      strip, h('section', { class: 'dcard' }, form, dl), out));
    await load();
  }

  function detail(r) {
    const rows = [['Time', fmtDate(r.at)], ['Who', `${r.actor}${r.role ? ` (${r.role.replace('_', ' ').toLowerCase()})` : ''}`], ['What', `${r.label} (${r.action})`],
      ['Object', [r.entity, r.entityId].filter(Boolean).join(' ')], ['Result', r.result === 'failed' ? `Failed${r.reason ? `: ${r.reason}` : ''}` : 'Success'],
      ['Channel', r.channel || ''], ['IP address', r.ip || ''], ['Recorded in', r.source]];
    const d = r.details || {};
    const flat = (o, pre = '') => Object.entries(o || {}).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? flat(v, `${pre}${k} `) : [[`${pre}${k}`, Array.isArray(v) ? v.join(', ') : String(v ?? '')]]));
    const changes = d.changes ? Object.entries(d.changes).map(([k, v]) => h('li', {}, h('b', {}, k), `: ${v.before} → ${v.after}`)) : null;
    return h('div', { class: 'alog-dd' }, h('dl', { class: 'kv' }, [...rows, ...flat(Object.fromEntries(Object.entries(d).filter(([k]) => k !== 'changes')))]
      .filter(([, v]) => v !== '').flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
      changes ? h('div', {}, h('b', {}, 'Before and after'), h('ul', {}, changes)) : null);
  }

  async function viewTimeline(m) {
    const kind = m[1], id = decodeURIComponent(m[2]);
    const t = await api('GET', `/api/audit-log/timeline/${kind}/${encodeURIComponent(id)}`);
    set(h('div', { class: 'alog' },
      h('div', { class: 'page-head' }, h('span', { class: 'ph-ic' }, lucide('trace')), h('div', {}, h('h1', {}, `${t.title}: full timeline`), h('p', { class: 'sub' }, t.subtitle))),
      h('p', {}, h('a', { href: '#/audit-log' }, '← Back to the audit log')),
      t.items.length ? h('ol', { class: 'alog-tl' }, t.items.map(i => h('li', { class: i.result === 'failed' ? 'bad' : 'ok' },
        h('span', { class: 'alog-tl-n' }, String(i.n)),
        h('div', {}, h('div', { class: 'alog-tl-top' }, h('b', {}, i.title), h('span', { class: 'muted' }, fmtDate(i.at))),
          h('div', {}, i.detail), h('div', { class: 'muted' }, i.source)))))
        : h('div', { class: 'state dempty' }, lucide('inbox'), h('b', {}, 'Nothing recorded yet'))));
  }

  X.view(/^\/audit-log$/, viewLog, 'auditLog');
  X.view(/^\/audit-log\/(bill|batch)\/([^/]+)$/, viewTimeline, 'auditLog');
  X.navItem({ roles: ['ADMIN', 'MAKER', 'CHECKER', 'REVENUE_ADMIN'], feature: 'auditLog', link: ['#/audit-log', 'Audit log', 'shieldCheck'] });
})();
