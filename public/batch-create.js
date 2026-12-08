/* global h, put, api, msg, field, fmtDate, toast, guard, lucide, set, panel, filterTable, actionBtn, S */
// "Create batch" for makers (MANUAL_BATCH_ENABLED). The maker types or pastes the rows; every check is the CSV import's own
// (the server runs the same validation on each change). On submit the rows become exactly the records of an uploaded file.
(function () {
  const X = window.PortalExtras;
  if (!X) return;
  const BASE = '/api/g2p/portal-batches';
  const blank = dfsp => ({ name: '', msisdn: '', dfsp, amount: '', note: '' });
  const fmtAmt = v => Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // Rows pasted from a spreadsheet or text: tab or comma separated.
  // Columns: name, mobile, DFSP, amount, note. With four columns and a number in the third: name, mobile, amount, note.
  function parsePaste(text, dfsps, def) {
    const out = [];
    for (const line of String(text || '').split(/\r?\n/)) {
      if (!line.trim()) continue;
      const c = (line.includes('\t') ? line.split('\t') : line.split(',')).map(s => s.trim());
      const isNum = v => /^\d+(\.\d+)?$/.test(String(v || '').replace(/,/g, ''));
      let r;
      if (c.length >= 4 && !isNum(c[3]) && isNum(c[2])) r = { name: c[0], msisdn: c[1], dfsp: def, amount: c[2], note: c.slice(3).join(' ') };
      else if (c.length >= 4) r = { name: c[0], msisdn: c[1], dfsp: c[2] || def, amount: c[3], note: c.slice(4).join(' ') };
      else if (c.length === 3) r = { name: c[0], msisdn: c[1], dfsp: def, amount: c[2], note: '' };
      else continue;
      if (!out.length && !isNum(r.amount) && /name|amount/i.test(line)) continue;   // a header row
      if (r.dfsp && !dfsps.includes(r.dfsp)) r.dfsp = r.dfsp.trim();
      out.push(r);
    }
    return out;
  }

  async function viewCreate(m) {
    const draftId = m && m[1] ? Number(m[1]) : null;
    const setup = await api('GET', `${BASE}/setup`);
    let state = { id: draftId, name: '', period: '', purpose: '', currency: setup.currencies.includes('USD') ? 'USD' : setup.currencies[0], rows: [blank(setup.defaultDfsp)] };
    if (draftId) {
      const d = await api('GET', `${BASE}/drafts/${draftId}`);
      state = { id: d.id, name: d.name, period: d.period || '', purpose: d.purpose || '', currency: d.currency, rows: d.rows.length ? d.rows : [blank(setup.defaultDfsp)] };
    }
    const copied = sessionStorage.getItem('gopay.copyBatch');
    if (copied && !draftId) {
      sessionStorage.removeItem('gopay.copyBatch');
      const c = JSON.parse(copied);
      state = { ...state, name: c.name, purpose: c.purpose, currency: c.currency, rows: c.rows.length ? c.rows : state.rows };
    }

    const f = {
      name: h('input', { value: state.name, placeholder: 'e.g. Teachers stipend December', maxlength: 120 }),
      period: h('input', { value: state.period, placeholder: 'e.g. 2026-12', maxlength: 20 }),
      purpose: h('input', { value: state.purpose, placeholder: 'e.g. Monthly stipend', maxlength: 128 }),
      currency: h('select', {}, ['LRD', 'USD'].map(c => h('option', { value: c, selected: c === state.currency ? true : null, disabled: setup.currencies.includes(c) ? null : true }, c))),
      funding: h('select', { disabled: true }, h('option', {}, `${setup.agency}: ${setup.fundingAccount}`)),
    };
    f.currency.value = state.currency;
    const out = h('div', { class: 'bc-out', role: 'alert' });
    const foot = h('div', { class: 'bc-foot' });
    const headErr = h('div');
    const body = h('tbody');
    let errs = { rows: [] };
    let timer;

    const read = () => ({ name: f.name.value.trim(), period: f.period.value.trim(), purpose: f.purpose.value.trim(), currency: f.currency.value,
      rows: state.rows });
    const recheck = () => { clearTimeout(timer); timer = setTimeout(check, 350); };
    async function check() {
      try { errs = await api('POST', `${BASE}/check`, read()); } catch (e) { put(out, msg('err', e.message)); return; }
      paintErrors();
    }
    function paintErrors() {
      const byRow = new Map(errs.rows.map(r => [r.row, r.errors]));
      [...body.children].forEach((tr, i) => {
        const e = byRow.get(i + 1) || [];
        tr.classList.toggle('bc-bad', e.length > 0);
        put(tr.querySelector('.bc-err'), e.length ? e.join('. ') : '');
      });
      const total = errs.totals?.[f.currency.value] || '0.00';
      const n = (errs.errorCount || 0) + (errs.headerErrors?.length || 0) + (errs.fileErrors?.length || 0);
      put(foot, h('span', {}, h('b', {}, String(state.rows.length)), ' rows'), h('span', {}, 'Total ', h('b', {}, `${f.currency.value} ${fmtAmt(total)}`)),
        h('span', { class: n ? 'bc-n-bad' : 'bc-n-ok' }, h('b', {}, String(n)), n === 1 ? ' error' : ' errors'));
      put(headErr, [...(errs.headerErrors || []), ...(errs.fileErrors || [])].map(e => msg('warn', e)));
    }

    function rowEl(r, i) {
      const inp = (k, attrs) => h('input', { value: r[k] || '', ...attrs, oninput: e => { r[k] = e.target.value; recheck(); } });
      const dfsp = h('select', { 'aria-label': 'Receiving DFSP', onchange: e => { r.dfsp = e.target.value; recheck(); } },
        [...new Set([...setup.dfsps, r.dfsp].filter(Boolean))].map(d => h('option', { value: d, selected: d === r.dfsp ? true : null }, d)));
      dfsp.value = r.dfsp || setup.defaultDfsp;
      const btn = (ic, label, fn) => h('button', { type: 'button', class: 'icon-btn', title: label, 'aria-label': label, onclick: fn }, lucide(ic));
      return h('tr', {},
        h('td', { class: 'bc-no' }, String(i + 1)),
        h('td', {}, inp('name', { 'aria-label': 'Beneficiary name', placeholder: 'Full name' })),
        h('td', {}, inp('msisdn', { 'aria-label': 'Mobile number (MSISDN)', placeholder: '231…', inputmode: 'tel' })),
        h('td', {}, dfsp),
        h('td', {}, inp('amount', { 'aria-label': 'Amount', placeholder: '0.00', inputmode: 'decimal', class: 'num' })),
        h('td', {}, inp('note', { 'aria-label': 'Reference or note', placeholder: 'optional' })),
        h('td', { class: 'bc-act' }, btn('copy', 'Duplicate row', () => { state.rows.splice(i + 1, 0, { ...r }); paint(); }),
          btn('close', 'Remove row', () => { state.rows.splice(i, 1); if (!state.rows.length) state.rows.push(blank(setup.defaultDfsp)); paint(); })),
        h('td', { class: 'bc-err' }));
    }
    function paint() { put(body, state.rows.map(rowEl)); recheck(); }

    async function save() {
      const b = read();
      if (!b.name) throw new Error('Enter the batch name');
      const d = state.id ? await api('PUT', `${BASE}/drafts/${state.id}`, b) : await api('POST', `${BASE}/drafts`, b);
      state.id = d.id;
      if (!location.hash.endsWith(`/${d.id}`)) history.replaceState(null, '', `#/create-batch/${d.id}`);
      return d;
    }
    const busy = async (btnEl, fn) => { btnEl.disabled = true; try { await guard(fn, out); } finally { btnEl.disabled = false; } };
    const bSave = h('button', { type: 'button', onclick: () => busy(bSave, async () => { await save(); toast('ok', 'Draft saved'); put(out, msg('ok', 'Draft saved. Find it under Drafts.')); }) }, 'Save as draft');
    const bAnother = h('button', { type: 'button', onclick: () => busy(bAnother, async () => { await save(); toast('ok', 'Draft saved'); location.hash = '#/create-batch'; }) }, 'Save and start another batch');
    const bSubmit = h('button', { type: 'button', class: 'primary', onclick: () => busy(bSubmit, async () => {
      await check();
      const n = (errs.errorCount || 0) + (errs.headerErrors?.length || 0) + (errs.fileErrors?.length || 0);
      if (n) throw new Error(`Fix the ${n === 1 ? 'error' : `${n} errors`} first`);
      const d = await save();
      const b = await api('POST', `${BASE}/drafts/${d.id}/submit`);
      toast('ok', b.status === 'PENDING_APPROVAL' ? `Batch #${b.id} sent to the checker` : `Batch #${b.id} created: ${b.status.replace(/_/g, ' ').toLowerCase()}`);
      location.hash = `#/batch/${b.id}`;
    }) }, 'Submit for checker approval');

    const pasteBox = h('textarea', { rows: 5, class: 'bc-paste', placeholder: 'One row per line, tab or comma separated:\nname, mobile, DFSP, amount, note\nname, mobile, amount, note' });
    const pasteWrap = h('div', { class: 'bc-pastewrap', hidden: true }, pasteBox,
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: () => {
        const rows = parsePaste(pasteBox.value, setup.dfsps, setup.defaultDfsp);
        if (!rows.length) return put(out, msg('warn', 'No rows found. Use name, mobile, DFSP, amount, note on each line.'));
        const onlyBlank = state.rows.length === 1 && !Object.entries(state.rows[0]).some(([k, v]) => k !== 'dfsp' && String(v || '').trim());
        state.rows = onlyBlank ? rows : state.rows.concat(rows);
        pasteBox.value = ''; pasteWrap.hidden = true; put(out, msg('ok', `${rows.length} rows added`)); paint();
      } }, 'Add these rows'), h('button', { type: 'button', onclick: () => { pasteWrap.hidden = true; } }, 'Cancel')));

    for (const k of ['name', 'period', 'purpose']) f[k].addEventListener('input', recheck);
    f.currency.addEventListener('change', recheck);

    set(h('div', { class: 'bc' },
      h('div', { class: 'bc-head' }, h('h1', {}, state.id ? `Edit draft: ${state.name}` : 'Create batch'),
        h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => { location.hash = '#/new-batch'; } }, 'Upload file instead'),
          h('button', { type: 'button', onclick: () => { location.hash = '#/drafts'; } }, 'My drafts'))),
      panel('Batch details', null,
        h('div', { class: 'row' }, field('Batch name', f.name), field('Programme or purpose', f.purpose), field('Payment period', f.period)),
        h('div', { class: 'row' }, field('Currency', f.currency), field('Funding account', f.funding)), headErr),
      panel('Beneficiaries', h('div', { class: 'pb-btns' },
        actionBtn('Add row', 'plus', () => { state.rows.push(blank(setup.defaultDfsp)); paint(); setTimeout(() => body.lastChild?.querySelector('input')?.focus(), 0); }, ''),
        actionBtn('Paste rows', 'copy', () => { pasteWrap.hidden = false; pasteBox.focus(); }, ''),
        actionBtn('Copy a previous batch', 'rotateCcw', () => { location.hash = '#/copy-batch'; }, '')),
      pasteWrap,
      h('div', { class: 'tablewrap bc-wrap' }, h('table', { class: 'bc-table' },
        h('thead', {}, h('tr', {}, ['#', 'Beneficiary name', 'Mobile (MSISDN)', 'Receiving DFSP', 'Amount', 'Reference or note', '', 'Check'].map((t, i) => h('th', { class: i === 4 ? 'num' : '' }, t)))),
        body)), foot),
      h('div', { class: 'bc-bar' }, out, h('div', { class: 'actions' }, bSave, bAnother, bSubmit))));
    paint();
  }

  async function viewDrafts() {
    const list = await api('GET', `${BASE}/drafts`);
    set(filterTable({ noun: 'drafts', rows: list, placeholder: 'Search drafts', label: 'My drafts',
      actions: actionBtn('Create batch', 'plus', () => { location.hash = '#/create-batch'; }),
      search: ['name', 'purpose', 'period'],
      onClick: r => { location.hash = `#/create-batch/${r.id}`; },
      cols: [{ label: 'Draft', render: r => h('div', { class: 'stack' }, h('b', {}, r.name), h('span', { class: 'sub2' }, [r.purpose, r.period].filter(Boolean).join(' · ') || 'no purpose yet')) },
        { label: 'Rows', key: 'row_count', num: true }, { label: 'Total', num: true, render: r => `${r.currency} ${fmtAmt(r.total)}` },
        { label: 'Last saved', render: r => fmtDate(r.updated_at) },
        { label: '', render: r => h('span', { class: 'bc-dact', onclick: e => e.stopPropagation() },
          h('button', { type: 'button', onclick: () => { location.hash = `#/create-batch/${r.id}`; } }, 'Edit'),
          h('button', { type: 'button', onclick: async e => {
            e.target.disabled = true;
            const b = await guard(() => api('POST', `${BASE}/drafts/${r.id}/submit`));
            if (b) { toast('ok', `Batch #${b.id}: ${b.status.replace(/_/g, ' ').toLowerCase()}`); location.hash = `#/batch/${b.id}`; } else e.target.disabled = false;
          } }, 'Submit'),
          h('button', { type: 'button', class: 'danger', onclick: async e => {
            if (e.target.dataset.sure !== '1') { e.target.dataset.sure = '1'; e.target.textContent = 'Delete draft?'; return; }
            if (await guard(() => api('DELETE', `${BASE}/drafts/${r.id}`))) { toast('ok', 'Draft deleted'); route(); }
          } }, 'Delete')) }] }));
  }

  async function viewCopy() {
    const list = await api('GET', '/api/g2p/batches');
    set(filterTable({ noun: 'batches', rows: list, placeholder: 'Search batches', label: 'Copy a previous batch',
      search: ['programme', 'period', r => `#${r.id}`],
      onClick: async r => {
        const c = await guard(() => api('GET', `${BASE}/copy/${r.id}`));
        if (!c) return;
        sessionStorage.setItem('gopay.copyBatch', JSON.stringify(c));
        location.hash = '#/create-batch';
      },
      cols: [{ label: 'Batch', render: r => h('div', { class: 'stack' }, h('b', {}, `#${r.id} · ${r.programme}`), h('span', { class: 'sub2' }, `period ${r.period}${r.source ? ` · ${r.source}` : ''}`)) },
        { label: 'Records', key: 'control_count', num: true }, { label: 'Created', render: r => fmtDate(r.created_at) },
        { label: '', render: () => 'Use these rows' }] }));
  }

  X.view(/^\/create-batch(?:\/(\d+))?$/, m => viewCreate(m), 'manualBatch');
  X.view(/^\/drafts$/, viewDrafts, 'manualBatch');
  X.view(/^\/copy-batch$/, viewCopy, 'manualBatch');
  X.navItem({ roles: ['MAKER'], feature: 'manualBatch', after: '#/new-batch', link: ['#/create-batch', 'Create batch', 'plus'] });
  X.navItem({ roles: ['MAKER'], feature: 'manualBatch', after: '#/create-batch', link: ['#/drafts', 'Drafts', 'inbox'] });
  window.PortalBatchParse = parsePaste;   // for tests
})();
