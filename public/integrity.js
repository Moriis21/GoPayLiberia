// Payroll integrity check (ghost workers) in the checker's batch screen. Flags only: Approve and Reject work as before.
const RULE_LABEL = { PHONE_SHARED: 'Phone shared', ID_PHONE_CHANGED: 'Phone changed', DOUBLE_PAYMENT: 'Possible double payment', AMOUNT_SPIKE: 'Amount far above usual' };
const NAME_LABEL = { MATCH: 'Match', POSSIBLE_MATCH: 'Possible match', MISMATCH: 'Mismatch', NOT_REGISTERED: 'Not registered' };
const nameSt = v => h('span', { class: `st ig-${v}` }, NAME_LABEL[v] || v);

// host: an empty element in the batch screen; reload: redraws the batch after send-back.
async function integrityPanel(host, batchId, reload) {
  const role = S.user.role;
  let rep;
  try { rep = await api('GET', `/api/g2p/batches/${batchId}/integrity`); } catch { return; }
  if (!rep.layer1 && !rep.layer2) return put(host);   // switched off for this agency: nothing changes
  const out = h('div');
  const ticked = new Set();
  const names = new Map(rep.names.map(n => [n.recordId, n]));
  // One line per flagged record: its Layer 1 flags, plus a name that does not match.
  const rows = new Map();
  for (const f of rep.flags) {
    const r = rows.get(f.recordId) || rows.set(f.recordId, { recordId: f.recordId, rowNo: f.rowNo, name: f.name, items: [] }).get(f.recordId);
    r.items.push({ label: RULE_LABEL[f.rule] || f.rule, reason: f.reason, link: f.matchBatchId && f.matchBatchId !== rep.batchId ? f.matchBatchId : null });
  }
  for (const n of rep.names) {
    if (n.verdict === 'MATCH') continue;
    const r = rows.get(n.recordId) || rows.set(n.recordId, { recordId: n.recordId, rowNo: null, name: null, items: [] }).get(n.recordId);
    r.items.push({ label: `Name on switch: ${NAME_LABEL[n.verdict]}`, reason: n.verdict === 'NOT_REGISTERED'
      ? `The number is not registered at any DFSP (Mojaloop code ${n.errorCode || 'unknown'}).`
      : `The switch holder is ${n.switchName} at ${n.switchFsp || 'the payee DFSP'} (${n.score}% similar).` });
  }
  const recs = await api('GET', `/api/g2p/batches/${batchId}/records`);
  const byId = new Map(recs.map(r => [r.id, r]));
  for (const r of rows.values()) { const x = byId.get(r.recordId); if (x) { r.rowNo = x.row_no; r.name = x.beneficiary_name; } }
  const list = [...rows.values()].sort((a, b) => a.rowNo - b.rowNo);

  const canAct = role === 'CHECKER' && rep.status === 'PENDING_APPROVAL';
  const note = h('input', { placeholder: 'Optional note to the maker', maxlength: 300 });
  const sendBtn = h('button', { class: 'danger btn-ic', disabled: true, onclick: () => guard(async () => {
    await api('POST', `/api/g2p/batches/${batchId}/integrity/send-back`, { recordIds: [...ticked], note: note.value });
    toast('ok', 'Sent back to the maker with the ticked rows. Recorded in the audit trail.');
    await reload();
  }, out) }, lucide('arrowLeft'), 'Exclude selected and send back to maker');
  const tick = (id, on) => { on ? ticked.add(id) : ticked.delete(id); sendBtn.disabled = !ticked.size; };

  const verify = async confirmed => {
    put(out, msg('info', 'Looking up every number on the switch…'));
    rep = await api('POST', `/api/g2p/batches/${batchId}/integrity/verify-names`, { confirm: !!confirmed });
    toast('ok', 'Names verified and saved with the batch.');
    await integrityPanel(host, batchId, reload);
  };
  const verifyBtn = rep.layer2 && canAct ? h('button', { class: 'btn-ic', onclick: () => guard(async () => {
    if (rep.mode === 'mock') return verify(false);
    // Live switch: say so first, and only run on a second, explicit click.
    put(out, h('div', { class: 'msg warn ig-confirm' }, h('span', {}, `Each lookup is visible on the switch dashboard (${rep.checked} lookups). Run them now?`),
      h('button', { class: 'primary', onclick: () => guard(() => verify(true), out) }, 'Run lookups'),
      h('button', { onclick: () => put(out) }, 'Cancel')));
  }, out) }, lucide('shieldCheck'), rep.names.length ? 'Verify names again' : 'Verify names on the switch') : null;

  const c = { MATCH: 0, POSSIBLE_MATCH: 0, MISMATCH: 0, NOT_REGISTERED: 0 };
  rep.names.forEach(n => { c[n.verdict]++; });
  const summary = h('div', { class: 'ig-summary' },
    h('b', {}, `${rep.checked} records checked, ${rep.flags.length} flag${rep.flags.length === 1 ? '' : 's'}`),
    rep.layer1 ? null : h('span', { class: 'muted' }, ' · checks on GoPay records are switched off'),
    rep.names.length ? h('span', {}, ` · names on the switch: ${c.MATCH} match, ${c.POSSIBLE_MATCH} possible, ${c.MISMATCH} mismatch, ${c.NOT_REGISTERED} not registered`) : null);

  put(host, h('section', { class: 'card ig-card' },
    h('div', { class: 'ig-head' }, h('span', { class: 'ig-ic' }, lucide('shieldCheck')),
      h('div', { class: 'ig-tx' }, h('h3', {}, 'Payroll integrity check'),
        h('p', { class: 'small muted' }, `Flags possible ghost workers and double payments from this agency's batches of the last ${rep.historyDays} days${rep.layer2 ? ' and, on request, the account names at the switch' : ''}. It only flags: Approve and Reject work as usual.`)),
      verifyBtn),
    summary,
    list.length ? table([
      ...(canAct ? [{ label: '', render: r => h('input', { type: 'checkbox', 'aria-label': `Exclude row ${r.rowNo}`, onchange: e => tick(r.recordId, e.target.checked) }) }] : []),
      { label: 'Row', key: 'rowNo', num: true }, { label: 'Beneficiary', render: r => r.name },
      { label: 'Flag', render: r => h('div', { class: 'ig-flags' }, r.items.map(i => h('span', { class: 'st st-mismatch' }, i.label))) },
      { label: 'Reason', render: r => h('div', { class: 'ig-reasons' }, r.items.map(i => h('div', {}, i.reason,
        i.link ? h('a', { href: `#/batch/${i.link}`, class: 'ig-link' }, ` Open batch #${i.link}`) : null))) }], list)
      : msg('ok', rep.layer1 ? 'No flags: no shared phones, changed numbers, double payments or unusual amounts found.' : 'No flags.'),
    rep.names.length ? h('details', { class: 'ig-names', open: true }, h('summary', {}, `Names on the switch (${rep.names.length})`),
      table([{ label: 'Row', render: n => byId.get(n.recordId)?.row_no ?? '', num: true },
        { label: 'Payroll name', render: n => byId.get(n.recordId)?.beneficiary_name || '' },
        { label: 'Account holder at the switch', render: n => n.switchName || h('span', { class: 'muted' }, `none (code ${n.errorCode || '?'})`) },
        { label: 'DFSP', render: n => n.switchFsp || '' }, { label: 'Similarity', num: true, render: n => n.score == null ? '' : `${n.score}%` },
        { label: 'Result', render: n => nameSt(n.verdict) }], [...rep.names].sort((a, b) => (byId.get(a.recordId)?.row_no || 0) - (byId.get(b.recordId)?.row_no || 0))),
      h('p', { class: 'small muted' }, `Checked by ${rep.names[0].checkedBy} ${fmtDate(rep.names[0].checkedAt)}. Match 90% and above, possible match 75 to 89%, mismatch below 75%.`)) : null,
    canAct && list.length ? h('div', { class: 'ig-actions' }, note, sendBtn) : null,
    out));
}

// Flag counts for the checker's "Waiting for approval" list.
async function integrityCounts() {
  try { return new Map((await api('GET', '/api/g2p/integrity/pending')).map(x => [x.batchId, x])); } catch { return new Map(); }
}
function integrityBadge(x) {
  if (!x || !x.layer1) return h('span', { class: 'muted small' }, 'Not checked');
  const n = x.flags + x.nameIssues;
  if (!n) return h('span', { class: 'st st-match' }, 'No flags');
  return h('span', { class: 'st st-mismatch' }, x.flags ? `${x.flaggedRows} row${x.flaggedRows === 1 ? '' : 's'} flagged` : `${x.nameIssues} name issue${x.nameIssues === 1 ? '' : 's'}`);
}
