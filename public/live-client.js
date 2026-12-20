// Live updates (MOBILE_DEVICE_MODE): one server-sent events connection per page, used by the phone pages and the portal.
// GoPayLive.connect(url, handlers) opens it; handlers get the server's events (inbox, flow, change) plus:
//   up()   the connection is open (also after a reconnect: the page then fetches what it missed)
//   down() the connection dropped (the page falls back to checking every few seconds)
// While it is down a small "Reconnecting" sign shows; it reconnects on its own, and again when the phone wakes up.
// The events say only that something changed: the page reads the details through its usual endpoints.
(function () {
  if (typeof window.EventSource !== 'function') { window.GoPayLive = null; return; }
  let sign = null, signTimer = null;
  const CSS = '.gp-live{position:fixed;z-index:120;left:50%;top:calc(10px + env(safe-area-inset-top));transform:translateX(-50%);padding:8px 16px;'
    + 'border-radius:999px;background:#12212E;color:#fff;font:600 13px/1.2 "Segoe UI",system-ui,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.3)}'
    + '.gp-live[hidden]{display:none}.gp-live[data-tone="ok"]{background:#0F6B4F}'
    + '.gp-live[data-tone="wait"]::before{content:"";display:inline-block;width:8px;height:8px;margin-right:8px;border-radius:50%;background:#F5A524;'
    + 'vertical-align:1px;animation:gp-blink 1s infinite}@keyframes gp-blink{50%{opacity:.3}}';
  function showSign(text, tone) {
    if (!document.body) return;
    if (!sign) {
      const st = document.createElement('style');
      st.textContent = CSS;
      document.head.appendChild(st);
      sign = document.createElement('div');
      sign.className = 'gp-live';
      sign.setAttribute('role', 'status');
      sign.setAttribute('aria-live', 'polite');
      document.body.appendChild(sign);
    }
    sign.textContent = text;
    sign.dataset.tone = tone;
    sign.hidden = false;
  }
  const hideSign = () => { if (sign) sign.hidden = true; };

  function connect(urlOf, handlers = {}) {
    let es = null, closed = false, wasUp = false, retry = null, delay = 1000, downSince = 0;
    const url = () => (typeof urlOf === 'function' ? urlOf() : urlOf);
    function open() {
      clearTimeout(retry);
      if (closed) return;
      if (es) es.close();
      es = new EventSource(url());
      es.onopen = () => {
        delay = 1000;
        clearTimeout(signTimer);
        if (downSince) { showSign('Back online', 'ok'); signTimer = setTimeout(hideSign, 1800); }
        downSince = 0;
        wasUp = true;
        if (handlers.up) handlers.up();
      };
      es.onerror = () => {
        if (closed) return;
        if (!downSince) {
          downSince = Date.now();
          if (handlers.down) handlers.down();
          clearTimeout(signTimer);
          signTimer = setTimeout(() => { if (downSince) showSign('Reconnecting', 'wait'); }, wasUp ? 1200 : 4000);
        }
        // The browser retries by itself while the stream is CONNECTING; a closed stream (server said no) is retried here.
        if (es.readyState === EventSource.CLOSED) { retry = setTimeout(open, delay); delay = Math.min(delay * 2, 15000); }
      };
      for (const [ev, fn] of Object.entries(handlers)) {
        if (['up', 'down'].includes(ev)) continue;
        es.addEventListener(ev, e => { let d = {}; try { d = JSON.parse(e.data || '{}'); } catch { /* empty */ } fn(d); });
      }
    }
    // A phone that slept (screen off, app in the background) often loses the stream: reconnect and catch up on waking.
    const wake = () => {
      if (document.visibilityState !== 'visible' || closed) return;
      if (!es || es.readyState !== EventSource.OPEN) open();
      else if (handlers.up) handlers.up();
    };
    document.addEventListener('visibilitychange', wake);
    addEventListener('online', wake);
    open();
    return {
      reconnect: open,
      get up() { return !!es && es.readyState === EventSource.OPEN; },
      close() { closed = true; clearTimeout(retry); if (es) es.close(); document.removeEventListener('visibilitychange', wake); removeEventListener('online', wake); },
    };
  }
  window.GoPayLive = { connect };
})();
