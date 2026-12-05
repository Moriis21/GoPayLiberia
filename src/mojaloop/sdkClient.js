// Connector for a real Mojaloop environment (MOJALOOP_MODE=sdk).
//
// Talks to:
//  - the Outbound API of the government's payer DFSP SDK scheme adapter (G2P),
//  - the Outbound API of a citizen-side payer DFSP SDK scheme adapter (P2G demo payer),
//  - the hub's central-ledger admin API (NDC / position) and central-settlement API (windows).
// The P2G payee side is served by src/p2g/payeeBackend.js, mounted as the SDK adapter's backend.
//
// NOTE: written against the mojaloop-connector (sdk-scheme-adapter) Outbound API v2 and the
// central-ledger / central-settlement admin APIs. Paths for hub reporting differ by deployment:
// check HUB_REPORTING_URL handling in hubTransfers() against your environment before the demo.
const crypto = require('crypto');
const config = require('../config');
const { fmt, D } = require('../money');

const s = config.sdk;

async function http(method, url, body, { auth } = {}) {
  if (!url || url.startsWith('undefined')) throw new Error(`SDK/hub URL not configured for ${method} ${url}`);
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (auth && s.hubAuthToken) headers.authorization = `Bearer ${s.hubAuthToken}`;
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(s.timeoutMs) });
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  return { status: res.status, body: json };
}

// Pull the Mojaloop error out of an SDK response.
function mlError(body, fallbackCode = '2001') {
  const info = body?.lastError?.mojaloopError?.errorInformation
    || body?.transferState?.lastError?.mojaloopError?.errorInformation
    || body?.errorInformation || body?.body?.errorInformation;
  return { errorCode: info?.errorCode || String(body?.statusCode || fallbackCode),
    errorDescription: info?.errorDescription || body?.message || 'Error from Mojaloop' };
}

const kv = obj => Object.entries(obj || {}).map(([key, value]) => ({ key, value: String(value) }));
const fromKv = list => Object.fromEntries((list || []).map(e => [e.key, e.value]));

// ---------- Discovery ----------
async function lookupParty({ idType, idValue, subIdValue }, outbound = s.govOutboundUrl) {
  const path = `/parties/${encodeURIComponent(idType)}/${encodeURIComponent(idValue)}${subIdValue ? '/' + encodeURIComponent(subIdValue) : ''}`;
  const r = await http('GET', outbound + path);
  if (r.status >= 300 || r.body?.currentState === 'ERROR_OCCURRED') return { ok: false, ...mlError(r.body, '3204') };
  const party = r.body?.party?.body || r.body?.party || {};
  const pn = party.personalInfo?.complexName;
  const name = party.name || [pn?.firstName, pn?.middleName, pn?.lastName].filter(Boolean).join(' ');
  return { ok: true, fspId: party.partyIdInfo?.fspId, name, extensions: fromKv(party.partyIdInfo?.extensionList?.extension) };
}

// ---------- Liquidity (G2P-09) ----------
async function getLiquidity(fspId, currency) {
  const base = s.centralLedgerAdminUrl;
  const limits = await http('GET', `${base}/participants/${fspId}/limits?currency=${currency}`, null, { auth: true });
  const positions = await http('GET', `${base}/participants/${fspId}/positions?currency=${currency}`, null, { auth: true });
  const ndc = (limits.body || []).find(l => l.currency === currency && l.limit?.type === 'NET_DEBIT_CAP')?.limit?.value ?? 0;
  const posList = Array.isArray(positions.body) ? positions.body : [positions.body];
  const position = posList.find(p => p?.currency === currency)?.value ?? 0;
  return { ndc: fmt(ndc), position: fmt(position), available: fmt(D(ndc).minus(position)),
    source: 'Hub central ledger admin API: net debit cap minus current position, read now', live: true };
}

// ---------- Single transfer via SDK outbound POST /transfers ----------
async function sdkTransfer(outbound, { from, to, amount, currency, note, extensions, homeTransactionId }) {
  const body = {
    homeTransactionId: homeTransactionId || crypto.randomUUID(),
    from, to, amountType: 'SEND', currency, amount: fmt(amount), transactionType: 'TRANSFER', note,
    ...(extensions ? { quoteRequestExtensions: kv(extensions), transferRequestExtensions: kv(extensions) } : {}),
  };
  let r = await http('POST', `${outbound}/transfers`, body);
  // If the adapter is not configured to auto-accept, accept party and quote explicitly.
  for (let i = 0; i < 2 && r.status < 300; i++) {
    const st = r.body?.currentState;
    if (st === 'WAITING_FOR_PARTY_ACCEPTANCE') r = await http('PUT', `${outbound}/transfers/${r.body.transferId}`, { acceptParty: true });
    else if (st === 'WAITING_FOR_QUOTE_ACCEPTANCE') r = await http('PUT', `${outbound}/transfers/${r.body.transferId}`, { acceptQuote: true });
  }
  const b = r.body || {};
  if (r.status < 300 && (b.currentState === 'COMPLETED' || b.fulfil?.body?.transferState === 'COMMITTED')) {
    return { status: 'COMMITTED', transferId: b.transferId, payeeFsp: b.to?.fspId,
      completedAt: b.fulfil?.body?.completedTimestamp || new Date().toISOString() };
  }
  return { status: 'FAILED', transferId: b.transferId || b.transferState?.transferId, ...mlError(b.transferState || b) };
}

// ---------- G2P disbursement ----------
const pendingBulk = new Map(); // bulkTransactionId -> { records, onResult, resolve }

async function disburse({ payerFsp, payer, records }, onResult) {
  // Step 5 "verify accounts": discovery per record, checking the DFSP matches the file.
  const verified = [];
  for (const r of records) {
    const p = await lookupParty({ idType: r.idType, idValue: r.idValue });
    if (!p.ok) { await onResult(r.recordId, { status: 'FAILED', transferId: r.transferId, ...p }); continue; }
    if (r.expectedDfsp && p.fspId !== r.expectedDfsp) {
      await onResult(r.recordId, { status: 'FAILED', transferId: r.transferId, resolvedDfsp: p.fspId, resolvedName: p.name,
        errorCode: 'APP-DFSP-MISMATCH', errorDescription: `Party is held at ${p.fspId}` });
      continue;
    }
    verified.push({ ...r, fspId: p.fspId, name: p.name });
  }
  if (!verified.length) return;
  const from = { idType: payer.idType, idValue: payer.idValue, fspId: payerFsp };

  if (config.g2pExecutionMode === 'single') {
    let i = 0;
    const worker = async () => {
      while (i < verified.length) {
        const r = verified[i++];
        const t = await sdkTransfer(s.govOutboundUrl, { from, to: { idType: r.idType, idValue: r.idValue, fspId: r.fspId },
          amount: r.amount, currency: r.currency, note: r.note, homeTransactionId: r.transferId });
        await onResult(r.recordId, t.status === 'COMMITTED'
          ? { status: 'COMPLETED', transferId: t.transferId, resolvedDfsp: r.fspId, resolvedName: r.name, completedAt: t.completedAt }
          : { status: 'FAILED', transferId: t.transferId || r.transferId, resolvedDfsp: r.fspId, errorCode: t.errorCode, errorDescription: t.errorDescription });
      }
    };
    await Promise.all(Array.from({ length: Math.min(config.g2pConcurrency, verified.length) }, worker));
    return;
  }

  // Bulk: SDK /bulkTransactions. Lookups were already done above, so skipPartyLookup with fspId set.
  const bulkHomeTransactionID = crypto.randomUUID();
  const body = {
    bulkHomeTransactionID,
    options: { onlyValidateParty: false, autoAcceptParty: { enabled: true }, autoAcceptQuote: { enabled: true },
      skipPartyLookup: true, synchronous: false, bulkExpiration: new Date(Date.now() + 10 * 60000).toISOString() },
    from: { partyIdInfo: { partyIdType: payer.idType, partyIdentifier: payer.idValue, fspId: payerFsp } },
    individualTransfers: verified.map(r => ({
      homeTransactionId: r.transferId,
      to: { partyIdInfo: { partyIdType: r.idType, partyIdentifier: r.idValue, fspId: r.fspId } },
      amountType: 'SEND', currency: r.currency, amount: fmt(r.amount), note: r.note,
    })),
  };
  const res = await http('POST', `${s.govOutboundUrl}/bulkTransactions`, body);
  if (res.status >= 300) {
    const e = mlError(res.body);
    for (const r of verified) await onResult(r.recordId, { status: 'FAILED', transferId: r.transferId, resolvedDfsp: r.fspId, ...e });
    return;
  }
  const bulkId = res.body.bulkTransactionId || bulkHomeTransactionID;
  // Results arrive at PUT /sdk-backend/bulkTransactions/:id (handleBulkCallback). Records with no
  // result before expiry stay IN_PROGRESS so they are never resubmitted blindly.
  await new Promise(resolve => {
    pendingBulk.set(bulkId, { records: verified, onResult, resolve });
    setTimeout(() => { if (pendingBulk.delete(bulkId)) resolve(); }, 11 * 60000).unref();
  });
}

async function handleBulkCallback(bulkId, body) {
  const p = pendingBulk.get(bulkId) || pendingBulk.get(body.bulkHomeTransactionID);
  if (!p) return false;
  const byHome = Object.fromEntries(p.records.map(r => [r.transferId, r]));
  for (const t of body.individualTransferResults || []) {
    const r = byHome[t.homeTransactionId];
    if (!r) continue;
    const ok = !t.lastError && (t.fulfil?.transferState === 'COMMITTED' || t.fulfil?.body?.transferState === 'COMMITTED' || t.transferState === 'COMMITTED');
    await p.onResult(r.recordId, ok
      ? { status: 'COMPLETED', transferId: t.transferId || r.transferId, resolvedDfsp: r.fspId, resolvedName: r.name,
          completedAt: t.fulfil?.completedTimestamp || new Date().toISOString() }
      : { status: 'FAILED', transferId: t.transferId || r.transferId, resolvedDfsp: r.fspId, ...mlError(t) });
  }
  pendingBulk.delete(bulkId);
  p.resolve();
  return true;
}

// ---------- P2G citizen payment and RS-B1 distribution ----------
async function transfer({ payerFsp, payer, payee, amount, currency, note, extensions, outbound }) {
  const url = outbound || (payer?.idType === 'MSISDN' ? s.citizenOutboundUrl : s.govOutboundUrl);
  return sdkTransfer(url, { from: { ...payer, fspId: payerFsp }, to: payee, amount, currency, note, extensions });
}

// ---------- Settlement and reporting ----------
async function settlementWindows() {
  const from = new Date(Date.now() - 30 * 86400000).toISOString();
  const r = await http('GET', `${s.centralSettlementUrl}/settlementWindows?fromDateTime=${from}`, null, { auth: true });
  return (Array.isArray(r.body) ? r.body : []).map(w => ({ id: String(w.settlementWindowId), state: w.state,
    openedAt: w.createdDate, closedAt: w.changedDate })).sort((a, b) => Number(b.id) - Number(a.id));
}

// Committed transfers recorded by the hub. Uses the hub reporting API; adjust the path to your deployment.
async function hubTransfers({ windowId, payeeFsp, from, to } = {}) {
  const q = new URLSearchParams(Object.entries({ settlementWindowId: windowId, payeeFsp, startDate: from, endDate: to })
    .filter(([, v]) => v).map(([k, v]) => [k, String(v)]));
  const r = await http('GET', `${s.reportingUrl}/transfers?${q}`, null, { auth: true });
  return (Array.isArray(r.body) ? r.body : r.body?.transfers || []).filter(t => (t.state || t.transferState) === 'COMMITTED')
    .map(t => ({ transferId: t.transferId, payerFsp: t.payerFsp || t.payerDfsp, payeeFsp: t.payeeFsp || t.payeeDfsp,
      amount: fmt(t.amount), currency: t.currency, state: 'COMMITTED', windowId: String(t.settlementWindowId ?? windowId ?? ''),
      note: t.note, extensions: t.extensions, completedAt: t.completedTimestamp || t.createdDate }));
}

async function settlementReport(windowId) {
  const list = await hubTransfers({ windowId });
  const acc = {};
  const add = (fsp, cur, k, v) => {
    const a = (acc[`${fsp}|${cur}`] ||= { fspId: fsp, currency: cur, sentCount: 0, sentValue: D(0), receivedCount: 0, receivedValue: D(0) });
    a[k + 'Count']++; a[k + 'Value'] = a[k + 'Value'].plus(v);
  };
  for (const t of list) { add(t.payerFsp, t.currency, 'sent', t.amount); add(t.payeeFsp, t.currency, 'received', t.amount); }
  return Object.values(acc).map(a => ({ ...a, sentValue: fmt(a.sentValue), receivedValue: fmt(a.receivedValue),
    net: fmt(a.receivedValue.minus(a.sentValue)) }));
}

module.exports = { mode: 'sdk', lookupParty, getLiquidity, disburse, handleBulkCallback, transfer,
  settlementWindows, hubTransfers, settlementReport };
