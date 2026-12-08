/* global h */
// Small chart kit for the dashboards: plain SVG and HTML, bundled with the app (no CDN, no outside library).
// Every chart has a text alternative (title on each mark and an aria-label on the chart).
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const C = { blue: '#035AE8', navy: '#001346', green: '#1d7a46', orange: '#d97706', red: '#b42318', sky: '#7fb0ff', grey: '#c7cfdb', teal: '#0e7490', ink: '#0f1b2d', muted: '#5b6b80', line: '#e3e8ef' };
  const s = (tag, attrs, ...kids) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined) el.setAttribute(k, v);
    for (const k of kids.flat()) if (k !== null && k !== undefined) el.appendChild(typeof k === 'string' ? document.createTextNode(k) : k);
    return el;
  };
  const num = v => Number(v || 0);
  const short = v => {
    const a = Math.abs(v);
    if (a >= 1e6) return `${(v / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
    if (a >= 1e3) return `${(v / 1e3).toFixed(a >= 1e4 ? 0 : 1)}k`;
    return Number.isInteger(v) ? String(v) : v.toFixed(2);
  };
  const full = (v, money) => (money ? num(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : num(v).toLocaleString());
  const niceMax = m => {
    if (m <= 0) return 1;
    const p = 10 ** Math.floor(Math.log10(m));
    const f = m / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
  };

  function legend(series) {
    return h('div', { class: 'ch-legend' }, series.map(x => h('span', {}, h('i', { style: `background:${x.color}` }), x.label)));
  }

  // Vertical bars. series: [{ key, label, color }]; data: [{ k, [key]: number }]; labelOf(k) -> axis text.
  function bars({ series, data, labelOf = k => k, stacked = false, money = false, height = 220, unit = '' }) {
    const W = Math.max(640, Math.min(760, data.length * (stacked ? 26 : 12 * series.length + 14)));
    const H = height, L = 44, B = 26, T = 10, R = 8;
    const iw = W - L - R, ih = H - B - T;
    const tot = d => (stacked ? series.reduce((a, x) => a + num(d[x.key]), 0) : Math.max(...series.map(x => num(d[x.key]))));
    const top = niceMax(Math.max(0, ...data.map(tot)));
    const max = money ? top : Math.max(4, Math.ceil(top / 4) * 4);   // whole numbers on count charts
    const y = v => T + ih - (num(v) / max) * ih;
    const g = s('g');
    for (let i = 0; i <= 4; i++) {
      const v = (max / 4) * i;
      g.appendChild(s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: C.line, 'stroke-width': 1 }));
      g.appendChild(s('text', { x: L - 6, y: y(v) + 3.5, 'text-anchor': 'end', class: 'ch-ax' }, short(v)));
    }
    const slot = iw / Math.max(1, data.length);
    const every = Math.ceil(data.length / Math.max(1, Math.floor(iw / 46)));
    data.forEach((d, i) => {
      const x0 = L + i * slot;
      if (stacked) {
        let acc = 0;
        const bw = Math.min(28, slot * 0.7);
        for (const x of series) {
          const v = num(d[x.key]);
          if (v > 0) g.appendChild(s('rect', { x: x0 + (slot - bw) / 2, y: y(acc + v), width: bw, height: Math.max(0.5, y(acc) - y(acc + v)), fill: x.color, rx: 2 },
            s('title', {}, `${labelOf(d.k)}: ${x.label} ${full(v, money)}${unit}`)));
          acc += v;
        }
      } else {
        const bw = Math.min(18, (slot * 0.8) / series.length);
        const start = x0 + (slot - bw * series.length) / 2;
        series.forEach((x, j) => {
          const v = num(d[x.key]);
          g.appendChild(s('rect', { x: start + j * bw, y: y(v), width: Math.max(1, bw - 1.5), height: Math.max(0, T + ih - y(v)), fill: x.color, rx: 2 },
            s('title', {}, `${labelOf(d.k)}: ${x.label} ${full(v, money)}${unit}`)));
        });
      }
      if (i % every === 0) g.appendChild(s('text', { x: x0 + slot / 2, y: H - 8, 'text-anchor': 'middle', class: 'ch-ax' }, labelOf(d.k)));
    });
    g.appendChild(s('line', { x1: L, x2: W - R, y1: T + ih, y2: T + ih, stroke: '#b8c2d0', 'stroke-width': 1 }));
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'ch-svg', role: 'img', 'aria-label': series.map(x => x.label).join(', ') }, g);
    svg.style.minWidth = `${Math.min(W, 560)}px`;
    return h('div', { class: 'ch' }, series.length > 1 ? legend(series) : null, h('div', { class: 'ch-scroll' }, svg));
  }

  // Horizontal bars as HTML rows. rows: [{ label, value, text, color, sub }]
  function hbars(rows, { money = false, max, suffix = '' } = {}) {
    if (!rows.length) return h('p', { class: 'ch-none' }, 'Nothing to show for this period.');
    const m = max || Math.max(...rows.map(r => num(r.value)), 0) || 1;
    return h('div', { class: 'hb' }, rows.map(r => h('div', { class: 'hb-row', title: `${r.label}: ${r.text ?? full(r.value, money) + suffix}` },
      h('div', { class: 'hb-l' }, h('span', {}, r.label), r.sub ? h('small', {}, r.sub) : null),
      h('div', { class: 'hb-track' }, h('div', { class: 'hb-bar', style: `width:${Math.max(0.5, (num(r.value) / m) * 100)}%;background:${r.color || C.blue}` })),
      h('div', { class: 'hb-v' }, r.text ?? `${full(r.value, money)}${suffix}`))));
  }

  // Donut with a legend. rows: [{ label, value, color }]
  function donut(rows, { centre } = {}) {
    const total = rows.reduce((a, r) => a + num(r.value), 0);
    if (!total) return h('p', { class: 'ch-none' }, 'Nothing to show for this period.');
    const R = 54, r = 34, cx = 64, cy = 64;
    const g = s('g');
    let a0 = -Math.PI / 2;
    for (const x of rows) {
      const v = num(x.value);
      if (!v) continue;
      const a1 = a0 + (v / total) * Math.PI * 2;
      const big = a1 - a0 > Math.PI ? 1 : 0;
      const p = (rad, ang) => `${cx + rad * Math.cos(ang)} ${cy + rad * Math.sin(ang)}`;
      const d = v === total
        ? `M ${cx} ${cy - R} A ${R} ${R} 0 1 1 ${cx - 0.01} ${cy - R} L ${cx - 0.01} ${cy - r} A ${r} ${r} 0 1 0 ${cx} ${cy - r} Z`
        : `M ${p(R, a0)} A ${R} ${R} 0 ${big} 1 ${p(R, a1)} L ${p(r, a1)} A ${r} ${r} 0 ${big} 0 ${p(r, a0)} Z`;
      g.appendChild(s('path', { d, fill: x.color }, s('title', {}, `${x.label}: ${v} (${Math.round((v / total) * 100)}%)`)));
      a0 = a1;
    }
    g.appendChild(s('text', { x: cx, y: cy + 2, 'text-anchor': 'middle', class: 'ch-dn' }, String(centre ?? total)));
    g.appendChild(s('text', { x: cx, y: cy + 16, 'text-anchor': 'middle', class: 'ch-ax' }, 'total'));
    const svg = s('svg', { viewBox: '0 0 128 128', width: 150, height: 150, role: 'img', 'aria-label': rows.map(x => `${x.label} ${x.value}`).join(', ') }, g);
    return h('div', { class: 'dn' }, svg, h('div', { class: 'dn-leg' }, rows.map(x => h('div', {}, h('i', { style: `background:${x.color}` }), h('span', {}, x.label),
      h('b', {}, `${num(x.value).toLocaleString()} · ${Math.round((num(x.value) / total) * 100)}%`)))));
  }

  // Sortable table. cols: [{ label, key, render, num, sort (row -> value) }]
  function sortable(cols, rows, { empty = 'Nothing to show for this period.', limit = 200, nowrap = false } = {}) {
    let by = null, dir = 1;
    const body = h('tbody');
    const paint = () => {
      const list = [...rows];
      if (by) list.sort((a, b) => { const x = by.sort ? by.sort(a) : a[by.key], y = by.sort ? by.sort(b) : b[by.key];
        return (x > y ? 1 : x < y ? -1 : 0) * dir; });
      body.replaceChildren(...(list.length ? list.slice(0, limit).map(r => h('tr', {}, cols.map(c => h('td', { class: c.num ? 'num' : '' }, c.render ? c.render(r) : (r[c.key] ?? '')))))
        : [h('tr', {}, h('td', { colspan: cols.length, class: 'muted' }, empty))]));
    };
    const head = h('tr', {}, cols.map(c => {
      const th = h('th', { class: `${c.num ? 'num ' : ''}${c.key || c.sort ? 'sortable' : ''}`, tabindex: c.key || c.sort ? 0 : null }, c.label);
      if (c.key || c.sort) {
        const go = () => { dir = by === c ? -dir : 1; by = c; head.querySelectorAll('th').forEach(t => t.removeAttribute('aria-sort'));
          th.setAttribute('aria-sort', dir === 1 ? 'ascending' : 'descending'); paint(); };
        th.addEventListener('click', go);
        th.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      }
      return th;
    }));
    paint();
    return h('div', { class: 'tablewrap' }, h('table', { class: `sortable-table${nowrap ? ' nowrap' : ''}` }, h('thead', {}, head), body),
      rows.length > limit ? h('p', { class: 'muted ch-note' }, `Showing ${limit} of ${rows.length}. Download the report for all rows.`) : null);
  }

  window.GoCharts = { C, bars, hbars, donut, sortable, legend, full };
})();
