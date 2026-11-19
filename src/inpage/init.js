// Runs in every page and frame before any page script. It only watches: what it records
// sits on one non-enumerable window property, read later by src/detect/signals.mjs.
(() => {
  try {
    const KEY = '__readingCheck';
    if (Object.hasOwn(window, KEY)) return;
    const s = {
      doc: Math.random().toString(36).slice(2),
      // The tool's own page loads carry no referrer, so one means a page sent the reader here.
      referred: document.referrer !== '',
      notification: false,
      install: false,
      opens: 0,
      navs: 0,
      lcp: null,
      cls: null,
      tap: null,
    };
    Object.defineProperty(window, KEY, { value: s });

    const wrap = (owner, name, note) => {
      try {
        const original = owner[name];
        if (typeof original !== 'function') return;
        owner[name] = function (...args) {
          try { note(); } catch {}
          return original.apply(this, args);
        };
      } catch {}
    };
    wrap(window.Notification, 'requestPermission', () => {
      if (!navigator.userActivation?.isActive) s.notification = true;
    });
    wrap(window, 'open', () => { s.opens++; });

    window.addEventListener('beforeinstallprompt', () => { s.install = true; });

    // A closed shadow tree cannot be seen into. Its host is remembered, so that an element which
    // looks empty and holds one is not taken for nothing.
    const hosts = new WeakSet();
    s.hosts = hosts;
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (...args) {
      try { hosts.add(this); } catch {}
      return attach.apply(this, args);
    };

    if (window.top !== window) return;

    // Fires only for navigations the page starts, not for the browser's own.
    window.navigation?.addEventListener('navigate', (e) => {
      if (!e.destination.sameDocument && !e.downloadRequest) s.navs++;
    });

    const watch = (type, each) => {
      try {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            try { each(entry); } catch {}
          }
        }).observe({ type, buffered: true });
      } catch {}
    };
    watch('largest-contentful-paint', (e) => { s.lcp = Math.round(e.startTime); });
    if (PerformanceObserver.supportedEntryTypes.includes('layout-shift')) s.cls = 0;
    // hadRecentInput is true for a shift within 500 ms of input.
    watch('layout-shift', (e) => { if (!e.hadRecentInput) s.cls = Math.round((s.cls + e.value) * 1e4) / 1e4; });
    watch('first-input', (e) => { s.tap = Math.round(e.processingStart - e.startTime); });
  } catch {}
})();
