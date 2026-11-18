// One function expression, evaluated in a frame by src/detect/overlays.mjs.
// points: [x, y] pairs in this frame's viewport. whole: the frame itself is the overlay.
(({ points, article, whole }) => {
  const body = document.body;
  if (!body) return null;
  const html = document.documentElement;
  const vw = innerWidth;
  const vh = innerHeight;
  let art = null;
  try { art = article ? document.querySelector(article) : null; } catch {}

  const clipped = (el) => /hidden|clip/.test(getComputedStyle(el).overflowY);
  const locked = clipped(html) || clipped(body);
  const shown = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });

  const BAR = 'header,nav,footer,[role=banner],[role=navigation],[role=contentinfo]';
  const MODAL = 'dialog,[role=dialog],[role=alertdialog],[aria-modal=true]';
  const roots = new Set(whole ? [body] : []);

  // The outermost fixed, sticky or modal ancestor of el, or null when el is ordinary page content.
  const rootOf = (el) => {
    let root = null;
    for (let n = el; n && n !== body && n !== html; n = n.parentElement) {
      // A wrapper that holds the article is the page itself, however it is positioned.
      if (art && n.contains(art)) break;
      const pos = getComputedStyle(n).position;
      const lifted = pos === 'fixed' || pos === 'sticky' || (locked && pos === 'absolute') || n.matches(MODAL);
      // Inside the article only a fixed box counts: a sticky figure is still the article.
      if (lifted && !(art && art.contains(n) && pos !== 'fixed')) root = n;
    }
    if (!root) return null;
    if (root.closest(BAR) && root.getBoundingClientRect().height <= vh * 0.25) return null;
    roots.add(root);
    return root;
  };
  const coveredAt = (x, y) => {
    const el = document.elementsFromPoint(x, y).find(shown);
    return { el, on: whole || !!(el && rootOf(el)) };
  };

  const hits = points.map(([x, y]) => coveredAt(x, y));
  const centre = coveredAt(vw / 2, vh / 2).on;

  const CLOSE = /^[×✕✖✗✘⨯╳xX]$/;
  const NAMED = /\b(close|dismiss)\b/i;
  const clean = (t) => (t ?? '').replace(/\s+/g, ' ').trim();
  const elements = [];
  const buttons = [];
  const texts = [];
  const visit = (el) => {
    const r = el.getBoundingClientRect();
    const onScreen = r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw && shown(el);
    const control = el.matches('button,a,[role=button],input[type=button],input[type=submit]');
    const clickSized = r.width >= 8 && r.height >= 8 && r.width <= 96 && r.height <= 96;
    if (onScreen && (control || clickSized)) {
      const text = clean(el.matches('input') ? el.value : el.innerText);
      const aria = clean(el.getAttribute('aria-label'));
      const title = clean(el.getAttribute('title'));
      const close = CLOSE.test(text) || NAMED.test(aria) || NAMED.test(title) || (!text && CLOSE.test(aria || title));
      if (control || (close && clickSized)) {
        elements.push(el);
        buttons.push({
          label: (text || aria || title).slice(0, 80),
          role: el.getAttribute('role') || (el.matches('a') ? 'link' : control ? 'button' : 'generic'),
          box: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) },
          close,
        });
        return;
      }
    }
    for (const child of el.children) visit(child);
    if (el.shadowRoot) {
      for (const child of el.shadowRoot.children) {
        if (shown(child)) texts.push(clean(child.innerText));
        visit(child);
      }
    }
  };
  // Nested roots are reached through their outermost one.
  const outer = [...roots].filter((r) => ![...roots].some((o) => o !== r && o.contains(r)));
  for (const root of outer) {
    texts.unshift(clean(root.innerText));
    visit(root);
  }

  // Kept so a later call in this frame can match an element to its button index.
  window[Symbol.for('reading-check.buttons')] = elements;

  return {
    covered: hits.map((h) => h.on),
    inFrame: hits.map((h) => !!h.el && /^I?FRAME$/.test(h.el.tagName)),
    centre,
    locked,
    text: texts.filter(Boolean).join(' ').slice(0, 500),
    buttons,
  };
})
