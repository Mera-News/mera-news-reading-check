// Runs in every frame before the page's own scripts. It only watches: nothing is blocked, hidden or moved.
(() => {
  if (window.__readingCheckAds) return;
  const MIN_HEIGHT = 50;

  // Slot results from the page's ad library, by slot element id.
  const rendered = new Map();
  if (window === window.top) {
    // Polled rather than predefined, so a page that has no googletag still has none.
    const poll = setInterval(() => {
      const cmd = window.googletag?.cmd;
      if (!cmd) return;
      clearInterval(poll);
      cmd.push(() =>
        window.googletag
          .pubads()
          .addEventListener('slotRenderEnded', (e) => rendered.set(e.slot.getSlotElementId(), !e.isEmpty)),
      );
    }, 100);
    setTimeout(() => clearInterval(poll), 30000);
  }

  const pinned = (el) => {
    for (; el && el !== document.documentElement; el = el.parentElement) {
      const position = getComputedStyle(el).position;
      if (position === 'fixed' || position === 'sticky') return true;
    }
    return false;
  };

  // Sound the reader did not ask for.
  let lastTap = null;
  let sound = false;
  const readerStarted = new WeakSet();
  addEventListener('click', (e) => e.isTrusted && (lastTap = { x: e.clientX, y: e.clientY, at: Date.now() }), true);
  const audible = (m) => {
    // A video with no audio track is silent whatever its volume says.
    const hasAudio = m.srcObject ? m.srcObject.getAudioTracks?.().length > 0 : m.webkitAudioDecodedByteCount !== 0;
    return !m.paused && !m.muted && m.volume > 0 && hasAudio && !readerStarted.has(m);
  };
  const onMedia = (e) => {
    const m = e.target;
    if (!(m instanceof HTMLMediaElement)) return;
    if (e.type === 'play' && lastTap && Date.now() - lastTap.at < 1000) {
      // shortcut: a tap counts as starting a player only when it lands on the media's own box, widen if players with outside controls are missed
      const r = m.getBoundingClientRect();
      if (lastTap.x >= r.left && lastTap.x <= r.right && lastTap.y >= r.top && lastTap.y <= r.bottom) readerStarted.add(m);
    }
    if (audible(m)) sound = true;
  };
  for (const type of ['play', 'timeupdate', 'volumechange']) addEventListener(type, onMedia, true);

  // A video docks when it is pinned on screen while the place it was first seen at has scrolled away.
  let docked = false;
  const home = new WeakMap();
  const watchVideos = () => {
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      if (!r.height) continue;
      if (!home.has(v)) {
        if (getComputedStyle(v).position !== 'fixed') home.set(v, r.top + scrollY);
        continue;
      }
      const homeTop = home.get(v) - scrollY;
      const homeGone = homeTop + r.height <= 0 || homeTop >= innerHeight;
      if (homeGone && r.bottom > 0 && r.top < innerHeight && pinned(v)) docked = true;
    }
  };
  addEventListener('DOMContentLoaded', watchVideos);
  addEventListener('scroll', watchVideos, { capture: true, passive: true });

  let stickyMax = 0;
  const outermost = (set) =>
    [...set].filter((el) => {
      for (let p = el.parentElement; p; p = p.parentElement) if (set.has(p)) return false;
      return true;
    });
  const big = (el) => {
    const r = el.getBoundingClientRect();
    return r.height >= MIN_HEIGHT && r.width > 0 && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  };

  Object.defineProperty(window, '__readingCheckAds', {
    value: {
      // What the cosmetic filters are looked up by.
      tokens() {
        const classes = new Set();
        const ids = new Set();
        const hrefs = new Set();
        for (const el of document.querySelectorAll('[class], [id], a[href]')) {
          for (const c of el.classList) classes.add(c);
          if (el.id) ids.add(el.id);
          if (el.tagName === 'A') hrefs.add(el.href);
        }
        return { classes: [...classes], ids: [...ids], hrefs: [...hrefs] };
      },

      sound() {
        for (const m of document.querySelectorAll('video, audio')) if (audible(m)) sound = true;
        return sound;
      },

      // `sticky`: whether this look counts for the largest share a sticky ad covered.
      measure({ selectors, frames, article, viewport, sticky: counts = true }) {
        const matched = new Set();
        for (const selector of selectors) {
          try {
            for (const el of document.querySelectorAll(selector)) matched.add(el);
          } catch {
            // a selector this browser does not support matches nothing
          }
        }
        const width = viewport?.width ?? innerWidth;
        const height = viewport?.height ?? innerHeight;
        const shown = outermost(new Set([...matched, ...frames])).filter(big);
        // Read by inpage/overlays.js, to tell a floating ad from the other things that float.
        window[Symbol.for('reading-check.ads')] = shown;
        const boxes = shown
          .map((el) => {
            const r = el.getBoundingClientRect();
            const sticky = pinned(el);
            if (sticky && counts) {
              const w = Math.min(r.right, width) - Math.max(r.left, 0);
              const h = Math.min(r.bottom, height) - Math.max(r.top, 0);
              if (w > 0 && h > 0) stickyMax = Math.max(stickyMax, (w * h) / (width * height));
            }
            return { top: r.top + scrollY, bottom: r.bottom + scrollY, left: r.left + scrollX, right: r.right + scrollX, sticky };
          });

        let declared = 0;
        let filled = 0;
        try {
          const slots = window.googletag.pubads().getSlots();
          declared = slots.length;
          filled = slots.filter((s) => rendered.get(s.getSlotElementId()) ?? !!s.getResponseInformation?.()).length;
        } catch {
          // no ad library on this page
        }
        if (!declared) {
          const slots = outermost(matched);
          declared = slots.length;
          filled = slots.filter((el) =>
            el.matches('iframe, img, video, canvas, object, embed') ? big(el) : [...el.querySelectorAll('*')].some(big),
          ).length;
        }

        // The article is measured again here: ads that loaded late have made it taller.
        const r = article?.selector && document.querySelector(article.selector)?.getBoundingClientRect();
        const span = r ? { top: r.top + scrollY, bottom: r.bottom + scrollY } : article?.box ?? null;

        if (counts) watchVideos();
        return { boxes, span, declared, filled, stickyMax, docked };
      },
    },
  });
})();
