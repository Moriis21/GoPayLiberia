// GoPay Liberia landing page: icons, menu, scroll-in motion, counters, tabs, the QR window and "Add to Home screen".
// No framework. Motion is skipped when the visitor asks for less motion.
(function () {
  'use strict';
  // Line icons from Lucide (https://lucide.dev), ISC License, Copyright (c) Lucide Icons and Contributors. The same set as
  // the portal (public/icons.js), only the ones this page uses.
  const ICONS = {
  smartphone: "<rect width=\"14\" height=\"20\" x=\"5\" y=\"2\" rx=\"2\" ry=\"2\" /> <path d=\"M12 18h.01\" />",
  scanQr: "<path d=\"M17 12v4a1 1 0 0 1-1 1h-4\" /> <path d=\"M17 3h2a2 2 0 0 1 2 2v2\" /> <path d=\"M17 8V7\" /> <path d=\"M21 17v2a2 2 0 0 1-2 2h-2\" /> <path d=\"M3 7V5a2 2 0 0 1 2-2h2\" /> <path d=\"M7 17h.01\" /> <path d=\"M7 21H5a2 2 0 0 1-2-2v-2\" /> <rect x=\"7\" y=\"7\" width=\"5\" height=\"5\" rx=\"1\" />",
  download: "<path d=\"M12 15V3\" /> <path d=\"M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4\" /> <path d=\"m7 10 5 5 5-5\" />",
  menu: "<path d=\"M4 6h16\" /> <path d=\"M4 12h16\" /> <path d=\"M4 18h16\" />",
  close: "<path d=\"M18 6 6 18\" /> <path d=\"m6 6 12 12\" />",
  chevron: "<path d=\"m6 9 6 6 6-6\" />",
  chevronRight: "<path d=\"m9 18 6-6-6-6\" />",
  arrowLeftRight: "<path d=\"M8 3 4 7l4 4\" /> <path d=\"M4 7h16\" /> <path d=\"m16 21 4-4-4-4\" /> <path d=\"M20 17H4\" />",
  circleCheck: "<circle cx=\"12\" cy=\"12\" r=\"10\" /> <path d=\"m9 12 2 2 4-4\" />",
  check: "<path d=\"M20 6 9 17l-5-5\" />",
  alert: "<circle cx=\"12\" cy=\"12\" r=\"10\" /> <line x1=\"12\" x2=\"12\" y1=\"8\" y2=\"12\" /> <line x1=\"12\" x2=\"12.01\" y1=\"16\" y2=\"16\" />",
  shieldCheck: "<path d=\"M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z\" /> <path d=\"m9 12 2 2 4-4\" />",
  key: "<path d=\"m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4\" /> <path d=\"m21 2-9.6 9.6\" /> <circle cx=\"7.5\" cy=\"15.5\" r=\"5.5\" />",
  users: "<path d=\"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2\" /> <path d=\"M16 3.128a4 4 0 0 1 0 7.744\" /> <path d=\"M22 21v-2a4 4 0 0 0-3-3.87\" /> <circle cx=\"9\" cy=\"7\" r=\"4\" />",
  approvals: "<rect width=\"8\" height=\"4\" x=\"8\" y=\"2\" rx=\"1\" ry=\"1\" /> <path d=\"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2\" /> <path d=\"m9 14 2 2 4-4\" />",
  rules: "<path d=\"M10 5H3\" /> <path d=\"M12 19H3\" /> <path d=\"M14 3v4\" /> <path d=\"M16 17v4\" /> <path d=\"M21 12h-9\" /> <path d=\"M21 19h-5\" /> <path d=\"M21 5h-7\" /> <path d=\"M8 10v4\" /> <path d=\"M8 12H3\" />",
  receipt: "<path d=\"M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z\" /> <path d=\"M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8\" /> <path d=\"M12 17.5v-11\" />",
  reports: "<path d=\"M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z\" /> <path d=\"M14 2v5a1 1 0 0 0 1 1h5\" /> <path d=\"M8 18v-1\" /> <path d=\"M12 18v-6\" /> <path d=\"M16 18v-3\" />",
  dashboard: "<rect width=\"7\" height=\"9\" x=\"3\" y=\"3\" rx=\"1\" /> <rect width=\"7\" height=\"5\" x=\"14\" y=\"3\" rx=\"1\" /> <rect width=\"7\" height=\"9\" x=\"14\" y=\"12\" rx=\"1\" /> <rect width=\"7\" height=\"5\" x=\"3\" y=\"16\" rx=\"1\" />",
  percent: "<line x1=\"19\" x2=\"5\" y1=\"5\" y2=\"19\" /> <circle cx=\"6.5\" cy=\"6.5\" r=\"2.5\" /> <circle cx=\"17.5\" cy=\"17.5\" r=\"2.5\" />",
  signal: "<path d=\"M2 20h.01\" /> <path d=\"M7 20v-4\" /> <path d=\"M12 20v-8\" /> <path d=\"M17 20V8\" /> <path d=\"M22 4v16\" />",
  wallet: "<path d=\"M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1\" /> <path d=\"M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4\" />",
  landmark: "<path d=\"M10 18v-7\" /> <path d=\"M11.119 2.205a2 2 0 0 1 1.762 0l7.84 3.846A.5.5 0 0 1 20.5 7h-17a.5.5 0 0 1-.22-.949z\" /> <path d=\"M14 18v-7\" /> <path d=\"M18 18v-7\" /> <path d=\"M3 22h18\" /> <path d=\"M6 18v-7\" />",
  batches: "<path d=\"M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z\" /> <path d=\"M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12\" /> <path d=\"M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17\" />",
  settlement: "<path d=\"M12 3v18\" /> <path d=\"m19 8 3 8a5 5 0 0 1-6 0zV7\" /> <path d=\"M3 7h1a17 17 0 0 0 8-2 17 17 0 0 0 8 2h1\" /> <path d=\"m5 8 3 8a5 5 0 0 1-6 0zV7\" /> <path d=\"M7 21h10\" />",
  messageSquare: "<path d=\"M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z\" />",
  trace: "<path d=\"m21 21-4.34-4.34\" /> <circle cx=\"11\" cy=\"11\" r=\"8\" />",
  send: "<path d=\"M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z\" /> <path d=\"m21.854 2.147-10.94 10.939\" />",
  external: "<path d=\"M15 3h6v6\" /> <path d=\"M10 14 21 3\" /> <path d=\"M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6\" />",
  package: "<path d=\"M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z\" /> <path d=\"M12 22V12\" /> <path d=\"m3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7\" /> <path d=\"m7.5 4.27 9 5.15\" />"
  };
  const svg = name => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name] || ''}</svg>`;
  for (const el of document.querySelectorAll('i[data-icon]')) { el.innerHTML = svg(el.dataset.icon); el.setAttribute('aria-hidden', 'true'); }

  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Menu on small screens: a button opens a panel; a link, Escape or a tap outside closes it.
  const nav = document.querySelector('.nav');
  const toggle = nav.querySelector('.nav-toggle');
  const setMenu = open => {
    nav.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.querySelector('i').innerHTML = svg(open ? 'close' : 'menu');
    toggle.querySelector('.sr').textContent = open ? 'Close menu' : 'Menu';
  };
  toggle.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
  nav.querySelectorAll('.nav-links a').forEach(a => a.addEventListener('click', () => setMenu(false)));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && nav.classList.contains('open')) { setMenu(false); toggle.focus(); } });
  // composedPath: the tapped icon may already be replaced by then, so ask where the tap went when it happened.
  document.addEventListener('click', e => { if (nav.classList.contains('open') && !e.composedPath().includes(nav)) setMenu(false); });

  // Fade and rise into view, and count the numbers up once.
  const count = el => {
    const end = Number(el.dataset.count), pad = Number(el.dataset.pad || 0), t0 = performance.now(), ms = 1400;
    const show = v => { el.textContent = String(v).padStart(pad, '0'); };
    if (still) return show(end);
    const tick = t => { const p = Math.min(1, (t - t0) / ms); show(Math.round(end * (1 - Math.pow(1 - p, 3)))); if (p < 1) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  };
  const seen = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      e.target.classList.add('in');
      if (e.target.classList.contains('stats')) e.target.querySelectorAll('[data-count]').forEach(count);
      seen.unobserve(e.target);
    }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
  document.querySelectorAll('.rv').forEach(el => seen.observe(el));

  // How it works: two tabs (arrow keys move between them) and a screenshot per step.
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const pick = tab => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
    }
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => pick(t));
    t.addEventListener('keydown', e => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!d) return;
      const next = tabs[(i + d + tabs.length) % tabs.length];
      pick(next); next.focus();
    });
  });
  for (const panel of document.querySelectorAll('[role="tabpanel"]')) {
    const img = panel.querySelector('.shot img');
    const steps = [...panel.querySelectorAll('.step')];
    const show = step => {
      steps.forEach(s => { s.classList.toggle('on', s === step); s.setAttribute('aria-pressed', String(s === step)); });
      img.style.opacity = still ? '1' : '0.2';
      const next = new Image();
      next.src = `/landing/${step.dataset.img}.webp`;
      next.decode().catch(() => null).then(() => { img.src = next.src; img.alt = step.dataset.alt; img.style.opacity = '1'; });
    };
    steps.forEach(s => { s.setAttribute('aria-pressed', String(s.classList.contains('on'))); s.addEventListener('click', () => show(s)); });
  }

  // Windows: "Try it on your phone" and the Home screen steps.
  const open = id => { const d = document.getElementById(id); if (d && typeof d.showModal === 'function') d.showModal(); };
  document.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => open(b.dataset.open)));
  for (const d of document.querySelectorAll('dialog')) d.addEventListener('click', e => { if (e.target === d) d.close(); });

  // Add to Home screen: the browser's own install prompt where there is one (Android Chrome, desktop Chrome and Edge);
  // otherwise the steps (iPhone: Share, then Add to Home Screen).
  let prompt = null;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); prompt = e; });
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  document.getElementById('install').addEventListener('click', async () => {
    if (prompt) { prompt.prompt(); await prompt.userChoice.catch(() => null); prompt = null; return; }
    const box = document.getElementById('howto');
    box.querySelector('.howto-ios').hidden = !ios && /android/i.test(navigator.userAgent);
    box.querySelector('.howto-and').hidden = ios;
    open('howto');
  });
  if (matchMedia('(display-mode: standalone)').matches) document.getElementById('install').hidden = true;

  // Gentle floating of the hero phone and cards, once the page has finished loading.
  if (!still) addEventListener('load', () => setTimeout(() => document.documentElement.classList.add('moving'), 1500));

  // The app's service worker keeps the page's files for a quick next visit (it removes itself when install is off).
  if ('serviceWorker' in navigator && isSecureContext) addEventListener('load', () => setTimeout(() => navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => null), 2500));
})();
