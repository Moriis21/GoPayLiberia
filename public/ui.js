// Tiny DOM helpers. All data is inserted as text nodes (never innerHTML) to avoid XSS.
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = c => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) return c.forEach(add);
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  children.forEach(add);
  return el;
}

// Replace an element's children, skipping null/false and flattening arrays (like h()).
function put(el, ...children) {
  el.replaceChildren();
  const add = c => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) return c.forEach(add);
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  children.forEach(add);
  return el;
}

class ApiError extends Error { constructor(msg, status, body) { super(msg); this.status = status; this.body = body; } }

async function api(method, url, body, { form } = {}) {
  const opts = { method, credentials: 'same-origin', headers: {} };
  if (form) opts.body = form;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['content-type'] = 'application/json'; }
  const res = await fetch(url, opts);
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new ApiError((data && (data.error || data.message)) || `Request failed (${res.status})`, res.status, data);
  return data;
}

function st(s) { return h('span', { class: `st st-${s}` }, String(s || '').replace(/_/g, ' ')); }
function msg(kind, text) { return h('div', { class: `msg ${kind}` }, text); }
function tile(k, v, s) { return h('div', { class: 'tile' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v), s ? h('div', { class: 's' }, s) : null); }
function field(label, input) { return h('div', {}, h('label', {}, label), input); }
// Dates and times in the app's time zone (APP_TIMEZONE from /app-tz.js, default Africa/Monrovia), not the viewer's computer.
const APP_TZ = window.APP_TZ || 'Africa/Monrovia';
function fmtDate(d) { return d ? new Date(d).toLocaleString(undefined, { timeZone: APP_TZ }) : ''; }
function money(obj) { return Object.entries(obj || {}).map(([c, v]) => `${c} ${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2 })}`).join(' · ') || '-'; }
function amt(v) { return v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

// cols: [{ label, key | render(row), num }]
function table(cols, rows, onClick) {
  return h('div', { class: 'tablewrap' }, h('table', {},
    h('thead', {}, h('tr', {}, cols.map(c => h('th', { class: c.num ? 'num' : '' }, c.label)))),
    h('tbody', {}, rows.length ? rows.map(r => h('tr', { class: onClick ? 'clickable' : '', onclick: onClick ? () => onClick(r) : null },
      cols.map(c => h('td', { class: c.num ? 'num' : '' }, c.render ? c.render(r) : (r[c.key] ?? '')))))
      : h('tr', {}, h('td', { colspan: cols.length, class: 'muted' }, 'Nothing here yet.')))));
}

function toast(kind, text) {
  const t = h('div', { class: `toast msg ${kind}` }, text);
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 5000);
}

async function guard(fn, where) {
  try { return await fn(); } catch (e) {
    if (where) { put(where, msg('err', e.message)); } else toast('err', e.message);
    return undefined;
  }
}

function download(url) { const a = h('a', { href: url, download: '' }); document.body.appendChild(a); a.click(); a.remove(); }
