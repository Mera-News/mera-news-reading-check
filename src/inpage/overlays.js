// One function expression, evaluated in a frame by src/detect/overlays.mjs.
// points: [x, y] pairs in this frame's viewport. whole: the frame itself is the overlay.
// layers: the answer is every layer that floats over the page (findLayers), and blocked says that a box
// that covers the article by itself is up.
(({ points, article, whole, layers: floating, blocked, card }) => {
  const body = document.body;
  if (!body) return null;
  const html = document.documentElement;
  const vw = innerWidth;
  const vh = innerHeight;
  let art = null;
  try { art = article ? document.querySelector(article) : null; } catch {}

  const clipped = (el) => /hidden|clip/.test(getComputedStyle(el).overflowY);
  // The body's overflow reaches the viewport only when the root's own is visible. A body that
  // hides more than it shows cuts the page short wherever the scrolling is done.
  const locked = clipped(html) || (clipped(body) && (getComputedStyle(html).overflowY === 'visible' || body.scrollHeight > body.clientHeight + 1));
  // An element with nothing in it and nothing drawn shows the reader nothing, whatever it lies over.
  const empty = (el) => {
    if (el.childNodes.length || el.shadowRoot || window.__readingCheck?.hosts?.has(el) || /^(IMG|IFRAME|VIDEO|CANVAS|SVG|INPUT|OBJECT|EMBED)$/i.test(el.tagName)) return false;
    const s = getComputedStyle(el);
    const alpha = s.backgroundColor === 'transparent' ? 0 : Number(s.backgroundColor.match(/^rgba\(.*,\s*([\d.]+)\)$/)?.[1] ?? 1);
    return alpha < 0.05 && s.backgroundImage === 'none' && s.backdropFilter === 'none' && parseFloat(s.borderTopWidth) === 0
      && ['::before', '::after'].every((p) => getComputedStyle(el, p).content === 'none');
  };
  const shown = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  // It still takes the touch: only what covers the page is judged by what can be seen.
  const seen = (el) => shown(el) && !empty(el);

  const BAR = 'header,nav,footer,[role=banner],[role=navigation],[role=contentinfo]';
  const MODAL = 'dialog,[role=dialog],[role=alertdialog],[aria-modal=true]';
  const roots = new Set(whole ? [body] : []);
  // Roots that are not lifted themselves: boxes laid on a fixed sheet.
  const laid = new Set();
  // Roots seen through a fixed sheet they draw themselves (::before or ::after), wherever their own box is.
  const drawn = new Set();
  const drawsSheet = (n) => ['::before', '::after'].some((p) => {
    const s = getComputedStyle(n, p);
    return s.content !== 'none' && s.display !== 'none' && s.position === 'fixed';
  });

  // Lifted boxes that stand apart on screen from the lifted box their markup is in.
  const apart = new Set();
  const touching = (a, b) => {
    const p = a.getBoundingClientRect();
    const q = b.getBoundingClientRect();
    return Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1;
  };
  // Whether root r is part of root o.
  const holds = (o, r) => o === r || (o.contains(r) && !apart.has(r));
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
      // A box outside the body is in no flow of the page.
      // An absolute box moves with a page that scrolls: it is no layer that floats.
      const lifted = pos === 'fixed' || pos === 'sticky' || (pos === 'absolute' && (locked || (!floating && (n.matches(MODAL) || n.parentElement === html)))) || n.matches(':modal');
      // Inside the article only a fixed box counts: a sticky figure is still the article.
      if (lifted && !(art && art.contains(n) && pos !== 'fixed')) {
        // A lifted box shown wholly outside the lifted box that holds it in the markup is a box of its own.
        if (root && !touching(root, n)) apart.add(root);
        else root = n;
      }
    }
    if (!root) return null;
    if (!floating && root.closest(BAR) && root.getBoundingClientRect().height <= vh * 0.25) return null;
    return root;
  };
  // What a reader sees at a point, looking inside open shadow trees.
  const topAt = (x, y, shown = seen) => inside(document.elementsFromPoint(x, y).find(shown), x, y, shown);
  const inside = (el, x, y, shown) => {
    for (let tree = el?.shadowRoot; tree; tree = el.shadowRoot) {
      const inner = tree.elementsFromPoint(x, y).find((n) => tree.contains(n) && shown(n));
      if (!inner) break;
      el = inner;
    }
    return el;
  };
  // Whether a lifted box lies over the article where the article is on screen, not under it as a backdrop does.
  const overArticle = (box) => {
    if (!art) return false;
    const r = art.getBoundingClientRect();
    const stack = document.elementsFromPoint((Math.max(0, r.left) + Math.min(vw, r.right)) / 2, (Math.max(0, r.top) + Math.min(vh, r.bottom)) / 2);
    const at = stack.indexOf(box);
    const page = stack.findIndex((n) => art.contains(n));
    return at >= 0 && (page < 0 || at < page);
  };
  // A sticky box in its own place in the page flow covers nothing: it counts only where
  // something else lies under it.
  const inPlace = (root, x, y) => getComputedStyle(root).position === 'sticky'
    && !document.elementsFromPoint(x, y).some((n) => shown(n) && !root.contains(n) && !n.contains(root));
  const coveredAt = (x, y) => {
    const el = topAt(x, y);
    let root = el ? rootOf(el) : null;
    if (root && inPlace(root, x, y)) root = null;
    // What the reader sees here is outside the box it belongs to: a fixed sheet the box draws over the page.
    if (!root && el && el !== body && el !== html && !(art && el.contains(art))) {
      const r = el.getBoundingClientRect();
      if ((x < r.left || x > r.right || y < r.top || y > r.bottom) && drawsSheet(el)) {
        root = el;
        drawn.add(el);
      }
    }
    // The lifted box next under the top one here, with nothing of the article between them.
    let sheet = null;
    if (el && !(art && (art.contains(el) || el.contains(art)))) {
      for (const n of el.getRootNode().elementsFromPoint(x, y)) {
        if (!seen(n) || n.contains(el) || root?.contains(n)) continue;
        if (n === body || n === html || (art && (n.contains(art) || art.contains(n)))) break;
        sheet = rootOf(n);
        if (sheet) break;
      }
    }
    // A box laid on a sheet over the article without being lifted itself stands over the article
    // too: its outermost holder that is not the page.
    if (!root && sheet && overArticle(sheet)) {
      root = el;
      for (let n = el.parentElement; n && n !== body && n !== html && !n.contains(sheet) && !n.contains(art); n = n.parentElement) root = n;
      laid.add(root);
    }
    if (root) roots.add(root);
    return { el, root, sheet: root ? sheet : null, on: whole || !!root };
  };

  const hits = floating ? [] : points.map(([x, y]) => coveredAt(x, y));
  const centre = !floating && coveredAt(vw / 2, vh / 2).on;

  const CONTROL = 'button,a,[role=button],input[type=button],input[type=submit]';
  const CLOSE = /^[×✕✖✗✘⨯╳xX]$/;
  const NAMED = /\b(close|dismiss)\b/i;
  const clean = (t) => (t ?? '').replace(/\s+/g, ' ').trim();
  // A control drawn as an icon says what it does only in the names its markup gives it.
  const ICON = /(?<![a-z])(close|dismiss)(?!d|ure)/i;
  const names = (n) => [n.id, n.getAttribute('class'), n.getAttribute('alt'), n.getAttribute('src')?.split(/[/?#]/).findLast((p) => /\.\w+$/.test(p)), n.getAttribute('href')?.split('#')[1]]
    .join(' ').replace(/([a-z])([A-Z])/g, '$1 $2');
  const iconClose = (el) => ICON.test(names(el)) || [...el.querySelectorAll('svg,use,img,i,span')].some((n) => ICON.test(names(n)) && shown(n));
  // An empty sheet of a control's own size that shows a pointer takes the touch for the control under it.
  const veils = (top, r) => {
    const t = top.getBoundingClientRect();
    return !top.children.length && !clean(top.innerText) && getComputedStyle(top).cursor === 'pointer'
      && t.width <= r.width * 1.5 && t.height <= r.height * 1.5;
  };
  // Where a touch reaches el, the middle of its box first: a control under another box closes
  // nothing, and one half under it is tapped on the half that shows.
  const touch = (el, r) => [[0.5, 0.5], [0.85, 0.5], [0.15, 0.5], [0.5, 0.2], [0.5, 0.8]]
    .map(([fx, fy]) => [Math.min(vw - 1, Math.max(0, r.left + r.width * fx)), Math.min(vh - 1, Math.max(0, r.top + r.height * fy))])
    .find(([x, y]) => {
      const top = topAt(x, y, shown);
      for (let n = top; n; n = n.parentNode ?? n.host) if (n === el) return true;
      return !!top && veils(top, r);
    }) ?? null;
  // The box inside the overlay that el scrolls in, when el lies outside the part of it that shows.
  const scrolledOut = (el, r, root) => {
    for (let n = el.parentElement; n && root.contains(n); n = n.parentElement) {
      if (!/auto|scroll|overlay/.test(getComputedStyle(n).overflowY) || n.scrollHeight <= n.clientHeight + 1) continue;
      const s = n.getBoundingClientRect();
      return r.bottom > Math.min(vh, s.bottom) || r.top < Math.max(0, s.top);
    }
    return false;
  };
  const elements = [];
  const buttons = [];
  const texts = [];
  // What lies over the controls that no touch reaches.
  const inTheWay = [];
  // `box`: the overlay el is in, and `root` its element.
  const visit = (el, box, root) => {
    if (el !== root && apart.has(el)) return;
    const r = el.getBoundingClientRect();
    const onScreen = r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw && shown(el);
    // A box marked as a button that holds controls of its own is their holder, not one of them.
    const control = el.matches(CONTROL) && !el.querySelector(CONTROL);
    // A control further down an overlay that scrolls inside itself: the reader scrolls to it.
    if (control && r.width > 0 && r.height > 0 && shown(el) && scrolledOut(el, r, root)) {
      const label = clean(el.matches('input') ? el.value : el.innerText) || clean(el.getAttribute('aria-label')) || clean(el.getAttribute('title'));
      elements.push(el);
      buttons.push({
        label: label.slice(0, 80), role: el.getAttribute('role') || (el.matches('a') ? 'link' : 'button'),
        box: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) },
        at: null, close: false, corner: false, scroll: true,
        href: el.matches('a[href]') && !/^(#|javascript:)/i.test(el.getAttribute('href').trim()) ? el.href : null,
      });
      return;
    }
    const clickSized = r.width >= 8 && r.height >= 8 && r.width <= 96 && r.height <= 96;
    // A plain box is a control when it shows a pointer its parent does not and says in a few words what it does.
    const plain = onScreen && !control && !el.matches('label,input,select,textarea') && getComputedStyle(el).cursor === 'pointer'
      && (!el.parentElement || getComputedStyle(el.parentElement).cursor !== 'pointer') && !el.querySelector(CONTROL)
      && /^.{1,40}$/.test(clean(el.innerText));
    const pointer = () => control || getComputedStyle(el).cursor === 'pointer';
    if (onScreen && (control || plain || clickSized)) {
      const text = clean(el.matches('input') ? el.value : el.innerText);
      const aria = clean(el.getAttribute('aria-label'));
      const title = clean(el.getAttribute('title'));
      const icon = !text && clickSized && iconClose(el);
      const at = touch(el, r);
      const close = (CLOSE.test(text) || NAMED.test(aria) || NAMED.test(title) || (!text && CLOSE.test(aria || title)) || icon) && !!at;
      // A drawing with no name, that a finger can hit, in the top right corner of the box: where a way out is put.
      const corner = !close && !text && !aria && !title && clickSized && r.width >= 20 && r.height >= 20 && r.width <= 64 && r.height <= 64
        && r.top - box.top < Math.max(64, box.height * 0.15) && box.right - r.right < Math.max(64, box.width * 0.15)
        && r.top > box.top - 24 && r.right < box.right + 24 && pointer() && !!at;
      // A control that lies under another box cannot be tapped: it is not listed.
      if ((control || plain) && !at) {
        const over = topAt(Math.min(vw - 1, Math.max(0, r.left + r.width / 2)), Math.min(vh - 1, Math.max(0, r.top + r.height / 2)), shown);
        if (over) inTheWay.push(over);
        return;
      }
      if (control || plain || corner || (close && clickSized)) {
        elements.push(el);
        buttons.push({
          label: (text || aria || title || (close ? '✕' : '')).slice(0, 80),
          role: el.getAttribute('role') || (el.matches('a') ? 'link' : control ? 'button' : 'generic'),
          box: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) },
          at,
          close,
          corner,
          // Where a link goes, unless it stays in the document.
          href: el.matches('a[href]') && !/^(#|javascript:)/i.test(el.getAttribute('href').trim()) ? el.href : null,
        });
        return;
      }
    }
    for (const child of el.children) visit(child, box, root);
    if (el.shadowRoot) {
      for (const child of el.shadowRoot.children) {
        if (shown(child)) texts.push(clean(child.innerText));
        visit(child, box, root);
      }
    }
  };

  if (floating) {
    // What the reader sees of a layer at a point: a wrapper that draws nothing there hides nothing.
    const draws = (el, root) => {
      if (/^(IMG|IFRAME|VIDEO|CANVAS|INPUT|OBJECT|EMBED)$/i.test(el.tagName) || el.closest('svg') || window.__readingCheck?.hosts?.has(el)
        || [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) || ['::before', '::after'].some((p) => getComputedStyle(el, p).content !== 'none')) return true;
      for (let n = el; n; n = n.parentElement ?? n.getRootNode().host) {
        const s = getComputedStyle(n);
        const alpha = s.backgroundColor === 'transparent' ? 0 : Number(s.backgroundColor.match(/^rgba\(.*,\s*([\d.]+)\)$/)?.[1] ?? 1);
        if (alpha >= 0.05 || s.backgroundImage !== 'none' || s.backdropFilter !== 'none') return true;
        if (n === root) return false;
      }
      return false;
    };
    const layerAt = (x, y) => {
      for (const hit of document.elementsFromPoint(x, y)) {
        if (!seen(hit)) continue;
        const el = inside(hit, x, y, seen);
        const root = rootOf(el);
        if (!root || inPlace(root, x, y)) return null;
        if (draws(el, root)) return root;
      }
      return null;
    };
    let at = points.map(([x, y]) => layerAt(x, y));
    const found = [...new Set(at.filter(Boolean))];
    at = at.map((r) => r && (found.find((o) => o !== r && holds(o, r)) ?? r));
    const known = (window[Symbol.for('reading-check.layers')] ??= { ids: new WeakMap(), kinds: new WeakMap(), next: 1 });
    // The page's ads as inpage/ads.js last found them.
    const ads = window[Symbol.for('reading-check.ads')] ?? [];
    const within = ([x, y], r) => x >= r.left && x < r.right && y >= r.top && y < r.bottom;
    const [stepX, stepY] = [points[1][0] - points[0][0], points.find((p) => p[1] > points[0][1])[1] - points[0][1]];
    const layers = [...new Set(at.filter(Boolean))].map((el) => {
      const mine = points.filter((_, i) => at[i] === el);
      // Where it shows. Its own edge is taken where that lies within a point of it: a wrapper can be
      // as big as the screen and show one bar.
      const own = el.getBoundingClientRect();
      const side = (edge, shows, step) => (Math.abs(edge - shows) <= step ? edge : shows);
      const [xs, ys] = [0, 1].map((k) => mine.map((p) => p[k]));
      const r = {
        left: side(own.left, Math.min(...xs) - stepX / 2, stepX), right: side(own.right, Math.max(...xs) + stepX / 2, stepX),
        top: side(own.top, Math.min(...ys) - stepY / 2, stepY), bottom: side(own.bottom, Math.max(...ys) + stepY / 2, stepY),
      };
      // An ad in it, not one that the page scrolls by under it.
      const inner = ads.filter((a) => el.contains(a)).map((a) => a.getBoundingClientRect());
      buttons.length = 0;
      texts.length = 0;
      visit(el, own, el);
      if (!known.ids.has(el)) known.ids.set(el, `${window.__readingCheck?.doc ?? ''}:${known.next++}`);
      return {
        el, id: known.ids.get(el), kind: null, share: mine.length / points.length,
        box: { top: Math.max(0, Math.round(r.top)), bottom: Math.min(vh, Math.round(r.bottom)), left: Math.max(0, Math.round(r.left)), right: Math.min(vw, Math.round(r.right)) },
        ad: ads.some((a) => a.contains(el)) || mine.filter((p) => inner.some((a) => within(p, a))).length * 2 > mine.length,
        // Google's sticky ad folds away by a grip in a closed shadow tree.
        close: buttons.some((b) => b.close) || !!(el.closest('ins[data-anchor-status]') ?? el).querySelector('.grippy-host'), controls: buttons.length, labels: buttons.map((b) => b.label),
        text: [clean(el.innerText), ...texts].filter(Boolean).join(' ').slice(0, 500), framed: !!el.querySelector('iframe') || el.matches('iframe'),
      };
    });
    // The box that covers the article by itself, and what stands on it, are charged as an overlay.
    // One that came up since the last look for a blocker is met as one the next time.
    const middle = blocked && locked ? layerAt(vw / 2, vh / 2) : null;
    const big = layers.filter((l) => l.share > (blocked ? 0.25 : 0.3) || (middle && holds(l.el, middle)));
    for (const l of layers) {
      const over = big.length ? points.filter(([x, y], i) => at[i] === l.el && document.elementsFromPoint(x, y).some((n) => big.some((b) => b.el.contains(n)))) : [];
      l.alone = !!blocked && big.includes(l);
      if (big.includes(l) || over.length > l.share * points.length * 0.5) l.kind = 'overlay';
    }
    // The site's own header is the bar at the top edge, in one part or more, and its navigation one bar
    // at the bottom edge, with nothing to close: no taller than a quarter and a tenth of the screen.
    // A page that is too wide shows more than its own width: a bar across is as wide as the page's.
    const across = Math.min(vw, html.clientWidth) * 0.9;
    let edge = 0;
    let head = 0;
    for (const l of layers.filter((l) => !l.kind).sort((a, b) => a.box.top - b.box.top)) {
      const { box } = l;
      const high = box.bottom - box.top;
      const wide = box.right - box.left >= across;
      if (l.ad) l.kind = 'ad';
      if (wide && box.top <= edge + 2) {
        edge = Math.max(edge, box.bottom);
        // A header can hold a close mark, of its menu or search. It is told from a notice by its link to the front page.
        // The front page of one language counts as one: /en/, /pt-br.
        const home = [...l.el.querySelectorAll('a[href]')].some((a) => a.origin === location.origin && /^\/([a-z]{2}([-_][a-z]{2,4})?\/?)?$/i.test(a.pathname));
        if (!l.ad && (!l.close || home) && head + high <= vh * 0.25) {
          l.kind = 'bar';
          head += high;
        }
      } else if (!l.ad && !l.close && l.el.matches(BAR) && high <= vh * 0.25 && box.bottom < vh - 2) l.kind = 'bar';
    }
    const foot = layers.find((l) => !l.kind && !l.close && l.box.bottom >= vh - 2 && l.box.right - l.box.left >= across
      && l.box.bottom - l.box.top <= vh * 0.1 && (l.controls >= 3 || l.el.matches(BAR)));
    if (foot) foot.kind = 'bar';
    // Something as small as a button, with nothing to close, is a button.
    for (const l of layers) l.kind ??= l.share < 0.02 && !l.close ? 'button' : 'box';
    for (const l of layers) known.kinds.set(l.el, l.kind);
    return { hits: at.map((r) => layers.findIndex((l) => l.el === r)), layers: layers.map(({ el, controls, ...l }) => l) };
  }

  // Nested roots are reached through their outermost one.
  const outer = [...roots].filter((r) => ![...roots].some((o) => o !== r && holds(o, r)));
  // Boxes are counted one by one: three thin bars are not one overlay. Where one box is an
  // overlay by itself, the thin ones beside it are left out of its text and controls.
  // A box that stands on a sheet is one overlay with it, not a bar beside it: its points count
  // for the sheet, and its text and controls are read with the sheet's.
  const share = (o) => hits.filter((h) => whole || (h.root && (holds(o, h.root) || (h.sheet && holds(o, h.sheet))))).length;
  const largest = Math.max(0, ...outer.map(share));
  const big = outer.filter((o) => share(o) > points.length * 0.3);
  const onBig = outer.filter((o) => !big.includes(o) && hits.some((h) => h.sheet && holds(o, h.root) && big.some((g) => holds(g, h.sheet))));
  // Of the boxes that stand on a big one's sheet, a thin bar is the site's own bar or another
  // notice with a way out of its own, unless it holds most of the words. Its text and controls
  // are left out, so its close mark is never taken for the big box's. Only a bar that lies over
  // a control of the others is in the reader's way and is read with them.
  // A bar that says nothing but what its controls say is no notice: it is a close mark or a row of
  // buttons of the big box, shown apart from it. One whose controls say nothing is a floating button.
  const words = (o) => clean(o.innerText).length;
  const controlsOf = (o) => (o.matches(CONTROL) ? [o] : [...o.querySelectorAll(CONTROL)]);
  const said = (n) => clean(n.matches('input') ? n.value : n.innerText) || clean(n.getAttribute('aria-label')) || clean(n.getAttribute('title'));
  const row = (o) => controlsOf(o).some(said) && words(o) <= controlsOf(o).reduce((n, c) => n + clean(c.innerText).length, 0);
  // Google's data card is never the big box, nor part of it: it stands on whatever is there.
  const isCard = (o) => new RegExp(card, 'i').test(clean(o.innerText));
  const main = [...big, ...onBig].filter((o) => !isCard(o)).reduce((a, o) => (a && words(a) >= words(o) ? a : o), null);
  const aside = big.length ? onBig.filter((o) => o !== main && (isCard(o) || (o.getBoundingClientRect().height <= vh * 0.25 && !row(o)))) : [];
  // The big box's words come first in the text: what is read first is read last here.
  const used = big.length ? [...onBig.filter((o) => !aside.includes(o)), ...big] : outer;
  for (const root of [...used]) {
    texts.unshift(clean(root.innerText));
    visit(root, whole ? { top: 0, right: vw, width: vw, height: vh } : root.getBoundingClientRect(), root);
  }
  for (const bar of aside.filter((o) => inTheWay.some((n) => o.contains(n)))) {
    used.push(bar);
    texts.unshift(clean(bar.innerText));
    visit(bar, bar.getBoundingClientRect(), bar);
  }

  // Google's anchor ad folds away by a grip drawn in a closed shadow tree, which no scan reaches:
  // the grip is where its host answers a touch, just below a top ad or just above a bottom one.
  for (const host of document.querySelectorAll('ins[data-anchor-status] > .grippy-host')) {
    if (!used.some((o) => o.contains(host))) continue;
    const r = host.getBoundingClientRect();
    const x = r.left + 28;
    const y = [r.top + 12, r.top - 12].find((at) => at > 0 && at < vh && topAt(x, at, shown) === host);
    if (y == null) continue;
    elements.push(host);
    buttons.push({
      label: '✕', role: 'button', at: [x, y], close: true, corner: false, href: null,
      box: { top: Math.round(y - 10), bottom: Math.round(y + 10), left: Math.round(x - 10), right: Math.round(x + 10) },
    });
  }

  // An ad of the page as inpage/ads.js last found them, or a box most of which is one.
  const size = (n) => { const r = n.getBoundingClientRect(); return r.width * r.height; };
  const isAd = (o) => (window[Symbol.for('reading-check.ads')] ?? []).some((a) => a.contains(o) || (o.contains(a) && size(a) * 2 > size(o)));

  // Kept so a later call in this frame can match an element to its button index.
  window[Symbol.for('reading-check.buttons')] = elements;

  return {
    covered: hits.map((h) => h.on),
    kept: hits.map((h) => whole || (!!h.root && used.some((o) => holds(o, h.root)))),
    largest,
    // Of the lifted boxes: one laid on a sheet may move with the page while its sheet stays.
    // A box that draws its own sheet stays with the screen wherever the box itself is.
    top: used.length ? Math.min(...(used.some((o) => !laid.has(o)) ? used.filter((o) => !laid.has(o)) : used).map((o) => (drawn.has(o) ? 0 : o.getBoundingClientRect().top))) : null,
    inFrame: hits.map((h) => !!h.el && /^I?FRAME$/.test(h.el.tagName)),
    centre,
    locked,
    ad: big.length > 0 && big.every(isAd),
    text: texts.filter(Boolean).join(' ').slice(0, 500),
    buttons,
  };
})
