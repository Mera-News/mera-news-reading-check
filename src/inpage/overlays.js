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
  // The body's overflow reaches the viewport only when the root's own is visible.
  const locked = clipped(html) || (getComputedStyle(html).overflowY === 'visible' && clipped(body));
  const shown = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });

  const BAR = 'header,nav,footer,[role=banner],[role=navigation],[role=contentinfo]';
  const MODAL = 'dialog,[role=dialog],[role=alertdialog],[aria-modal=true]';
  const roots = new Set(whole ? [body] : []);

  // The outermost fixed, sticky or modal ancestor of el, or null when el is ordinary page content.
  const rootOf = (el) => {
    let root = null;
    // Up through shadow trees too: a box inside one is lifted by an element its host does not show.
    for (let n = el; n && n !== body && n !== html; n = n.parentElement ?? n.getRootNode().host) {
      // A wrapper that holds the article is the page itself, however it is positioned.
      if (art && n.contains(art)) break;
      const style = getComputedStyle(n);
      const pos = style.position;
      // A fixed box seen through a window that scrolls with the page is page content.
      if (pos !== 'fixed' && (style.clipPath !== 'none' || style.clip !== 'auto')) root = null;
      // A box marked as a dialog but laid out in the page flow sits on top of nothing.
      const lifted = pos === 'fixed' || pos === 'sticky' || (pos === 'absolute' && (locked || n.matches(MODAL))) || n.matches(':modal');
      // Inside the article only a fixed box counts: a sticky figure is still the article.
      if (lifted && !(art && art.contains(n) && pos !== 'fixed')) root = n;
    }
    if (!root) return null;
    if (root.closest(BAR) && root.getBoundingClientRect().height <= vh * 0.25) return null;
    return root;
  };
  // What a reader sees at a point, looking inside open shadow trees.
  const topAt = (x, y) => {
    let el = document.elementsFromPoint(x, y).find(shown);
    for (let tree = el?.shadowRoot; tree; tree = el.shadowRoot) {
      const inner = tree.elementsFromPoint(x, y).find((n) => tree.contains(n) && shown(n));
      if (!inner) break;
      el = inner;
    }
    return el;
  };
  const coveredAt = (x, y) => {
    const el = topAt(x, y);
    let root = el ? rootOf(el) : null;
    // A sticky box in its own place in the page flow covers nothing: it counts only where
    // something else lies under it.
    if (root && getComputedStyle(root).position === 'sticky'
      && !document.elementsFromPoint(x, y).some((n) => shown(n) && !root.contains(n) && !n.contains(root))) root = null;
    if (root) roots.add(root);
    return { el, root, on: whole || !!root };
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
          // Where a link goes, unless it stays in the document.
          href: el.matches('a[href]') && !/^(#|javascript:)/i.test(el.getAttribute('href').trim()) ? el.href : null,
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
  // Boxes are counted one by one: three thin bars are not one overlay. Where one box is an
  // overlay by itself, the thin ones beside it are left out of its text and controls.
  const share = (o) => hits.filter((h) => whole || (h.root && o.contains(h.root))).length;
  const largest = Math.max(0, ...outer.map(share));
  const big = outer.filter((o) => share(o) > points.length * 0.3);
  const used = big.length ? big : outer;
  for (const root of used) {
    texts.unshift(clean(root.innerText));
    visit(root);
  }

  // Kept so a later call in this frame can match an element to its button index.
  window[Symbol.for('reading-check.buttons')] = elements;

  return {
    covered: hits.map((h) => h.on),
    kept: hits.map((h) => whole || (!!h.root && used.some((o) => o.contains(h.root)))),
    largest,
    top: used.length ? Math.min(...used.map((o) => o.getBoundingClientRect().top)) : null,
    inFrame: hits.map((h) => !!h.el && /^I?FRAME$/.test(h.el.tagName)),
    centre,
    locked,
    text: texts.filter(Boolean).join(' ').slice(0, 500),
    buttons,
  };
})
