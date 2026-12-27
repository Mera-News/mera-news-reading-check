// Runs in the page. structure.mjs wraps this file and the reader-mode parser in one function, so
// `Readability` is in scope here and only __readingCheckStructure reaches the page's globals.

const MIN_CHARS = 250; // less text than this is not an article
const CONTENT = 'p, h1, h2, h3, h4, h5, h6, figure, img, picture, blockquote, ul, ol, dl, table, pre';
const NOT_BODY = 'aside, nav, footer, form, figure';
const CONTROL = 'button, a[href], [role="button"], input[type="button"], input[type="submit"], summary';

const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
const textOf = (el) => norm(el.textContent);
const find = (selector) => (selector ? document.querySelector(selector) : null);
const round = (n, places = 2) => Math.round(n * 10 ** places) / 10 ** places;
const rendered = (el) => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
};
const pageBox = (el) => {
  let r = el.getBoundingClientRect();
  // An element that draws no box of its own is as big as what it holds.
  if (!r.height) {
    const range = document.createRange();
    range.selectNodeContents(el);
    r = range.getBoundingClientRect();
  }
  return { top: r.top + scrollY, bottom: r.bottom + scrollY, left: r.left + scrollX, right: r.right + scrollX };
};
const label = (el) => norm(el.innerText || el.getAttribute('aria-label') || el.value || el.title).slice(0, 80);

function selectorOf(el) {
  const parts = [];
  for (; el && el !== document.documentElement; el = el.parentElement) {
    if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) {
      return ['#' + CSS.escape(el.id), ...parts].join(' > ');
    }
    let n = 1;
    for (let s = el.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === el.localName) n++;
    parts.unshift(`${el.localName}:nth-of-type(${n})`);
  }
  return ['html', ...parts].join(' > ');
}

// Mostly link text: a list of related stories, not a paragraph.
function linky(el) {
  const all = textOf(el).length;
  let linked = 0;
  for (const a of el.querySelectorAll('a')) linked += textOf(a).length;
  return all > 0 && linked / all >= 0.5;
}

const ownText = (el) => norm([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(' '));

// The article's paragraphs, hidden ones included.
function paras(art) {
  const inBody = (el) => {
    const out = el.closest(NOT_BODY);
    return !out || out === art || !art.contains(out);
  };
  const ps = [...art.querySelectorAll('p')].filter((p) => textOf(p) && !linky(p) && inBody(p));
  if (ps.length) return ps;
  // Some sites set the text as bare lines in a div, split by line breaks.
  return [art, ...art.querySelectorAll('div')].filter((d) => ownText(d).length >= 40 && inBody(d));
}

const chars = (ps) => ps.reduce((n, p) => n + textOf(p).length, 0);

// The article's own blocks, and the blocks taller than 100 px that sit between them.
function blocks(art) {
  const ps = new Set(paras(art));
  const hasPara = (el) => [...ps].some((p) => el.contains(p));
  const image = (el) =>
    el.querySelector('img, picture, figure') && !el.matches('a[href]') && !el.querySelector('iframe, ins, a[href]');
  const own = [];
  const other = [];
  (function walk(el) {
    for (const c of el.children) {
      const r = c.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(c).position === 'fixed') continue;
      if (ps.has(c) || (c.matches(CONTENT) && !linky(c))) own.push(c);
      else if (hasPara(c)) walk(c);
      else if (image(c) || c.querySelector('h1')) own.push(c);
      else if (r.height > 100) other.push(c);
    }
  })(art);
  return { own, other };
}

// The h1 inside the article, or the last one before it.
function headlineOf(art) {
  const h1s = [...document.querySelectorAll('h1')].filter(textOf);
  return (
    h1s.find((h) => art.contains(h)) ||
    h1s.filter((h) => h.compareDocumentPosition(art) & Node.DOCUMENT_POSITION_FOLLOWING).pop() ||
    null
  );
}

// A box that lies over the page, not in it: fixed or modal, itself or by an ancestor.
const lifted = (el) => getComputedStyle(el).position === 'fixed' || el.matches(':modal');
function overPage(el) {
  for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) if (lifted(n)) return true;
  return false;
}

// The reader-mode parse runs on a copy whose elements carry their index, so every paragraph it
// keeps can be traced back to the live element it came from.
function ruled() {
  const live = document.querySelectorAll('*');
  const copy = document.cloneNode(true);
  const copied = [...copy.querySelectorAll('*')];
  copied.forEach((el, i) => el.setAttribute('data-rc', i));
  // What lies over the page is not the article, however much text it holds.
  live.forEach((el, i) => { if (el !== document.body && lifted(el)) copied[i].remove(); });
  const parsed = new Readability(copy, { serializer: (el) => el }).parse();
  if (!parsed?.content) return null;

  const counts = new Map();
  let total = 0;
  for (const p of parsed.content.querySelectorAll('p')) {
    const tagged = p.closest('[data-rc]');
    if (!textOf(p) || !tagged) continue;
    const source = live[tagged.getAttribute('data-rc')];
    total++;
    for (let el = tagged === p ? source.parentElement : source; el && el !== document.documentElement; el = el.parentElement) {
      counts.set(el, (counts.get(el) || 0) + 1);
    }
  }
  const holders = [...counts].filter(([, n]) => n >= 0.8 * total).map(([el]) => el);
  return holders.find((el) => !holders.some((other) => other !== el && el.contains(other))) || null;
}

function locate() {
  let byRuler = null;
  try {
    byRuler = ruled();
  } catch {
    // a page the parser cannot read still has the markup fallbacks below
  }
  const candidates = [byRuler, ...document.querySelectorAll('[itemprop="articleBody"]'), ...document.querySelectorAll('article')];
  // Text in the page's footer is not the article, however much of it there is.
  const art = candidates.find((el) => el && !overPage(el) && !el.closest('footer') && chars(paras(el)) >= MIN_CHARS);
  if (!art) return null;
  const ps = paras(art);
  const headline = headlineOf(art);
  return {
    selector: selectorOf(art),
    box: pageBox(art),
    headline: (headline ? textOf(headline) : norm(document.querySelector('meta[property="og:title"]')?.content)) || null,
    chars: chars(ps),
    paragraphs: ps.length,
    lang: art.closest('[lang]')?.getAttribute('lang') || null,
  };
}

function share(selector, adBoxes, coverage, vw, vh) {
  const inView = (b) =>
    Math.max(0, Math.min(b.right, vw) - Math.max(b.left, 0)) * Math.max(0, Math.min(b.bottom, vh) - Math.max(b.top, 0));
  const art = find(selector);
  const headline = art && headlineOf(art);

  let article = 0;
  if (art) {
    const { own } = blocks(art);
    if (headline && !own.some((el) => el.contains(headline))) own.push(headline);
    for (const el of own) article += inView(el.getBoundingClientRect());
  }

  const adRects = adBoxes.map((b) => ({ top: b.top - scrollY, bottom: b.bottom - scrollY, left: b.left - scrollX, right: b.right - scrollX }));
  const ads = adRects.reduce((sum, b) => sum + inView(b), 0);

  let chrome = 0;
  const bars = [];
  // What floats over the page and is not the site's own bar is an overlay (inpage/overlays.js).
  const kinds = window[Symbol.for('reading-check.layers')]?.kinds;
  for (const el of document.body.querySelectorAll('*')) {
    if (art && (art.contains(el) || el.contains(art) || (headline && el.contains(headline)))) continue;
    const position = getComputedStyle(el).position;
    const landmark = el.matches('header, nav, footer, [role="banner"], [role="navigation"], [role="contentinfo"]');
    if ((!landmark && position !== 'fixed' && position !== 'sticky') || bars.some((bar) => bar.contains(el))) continue;
    if (['box', 'button'].includes(kinds?.get(el))) {
      bars.push(el);
      continue;
    }
    const r = el.getBoundingClientRect();
    const seen = inView(r);
    // Anything over 30% of the screen is an overlay, not a bar.
    if (!seen || seen > 0.3 * vw * vh) continue;
    const isAd = adRects.some(
      (b) => Math.max(0, Math.min(b.right, r.right) - Math.max(b.left, r.left)) * Math.max(0, Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top)) > 0.5 * r.width * r.height,
    );
    if (isAd) continue;
    bars.push(el);
    chrome += seen;
  }

  const part = (area) => round(Math.min(1, area / (vw * vh)), 3);
  return { article: part(article), ads: part(ads), overlay: coverage, chrome: part(chrome) };
}

function measure(selector, vh) {
  const art = find(selector);
  if (!art) return null;
  const ps = paras(art);
  const { own, other } = blocks(art);
  const sizes = ps.map((p) => parseFloat(getComputedStyle(p).fontSize)).sort((a, b) => a - b);
  return {
    first_paragraph_screens: ps.length ? round(pageBox(ps[0]).top / vh) : null,
    article_screens: round(own.reduce((sum, el) => sum + el.getBoundingClientRect().height, 0) / vh),
    interruptions: other.length,
    body_font_px: sizes.length ? sizes[sizes.length >> 1] : null,
  };
}

// The element that cuts the article short: it hides its overflow and a paragraph runs past its edge.
function clipOf(art) {
  const ps = paras(art);
  const cuts = (el) => {
    if (!/hidden|clip/.test(getComputedStyle(el).overflowY)) return false;
    const edge = el.getBoundingClientRect().bottom;
    return ps.some((p) => el.contains(p) && p.getBoundingClientRect().bottom > edge + 20);
  };
  for (let el = art; el && el !== document.body; el = el.parentElement) if (cuts(el)) return el;
  return [...art.querySelectorAll('*')].find(cuts) || null;
}

// Where a link leads, with the page number taken out of the address.
function pageOf(href) {
  // An anchor resolves the address: a page can replace the URL constructor with its own.
  const u = document.createElement('a');
  u.href = href;
  const params = new URLSearchParams(u.search);
  let n = 1;
  for (const key of ['page', 'p', 'pg', 'paged']) {
    const value = params.get(key);
    if (/^\d+$/.test(value || '')) {
      n = +value;
      params.delete(key);
    }
  }
  const path = u.pathname
    .replace(/[/_-](?:page[/_-]?)?(\d{1,2})(?=\/?$|\.\w+$)/, (_, digits) => {
      n = +digits;
      return '';
    })
    .replace(/\/$/, '');
  return { base: `${u.origin}${path}?${params}`, n, url: u.href.split('#')[0] };
}

function findContinue(selector) {
  const art = find(selector);
  if (!art) return null;
  const found = (purpose, el) => ({ purpose, label: label(el), selector: selectorOf(el) });

  const clip = clipOf(art);
  if (clip) {
    const { top, bottom: edge } = clip.getBoundingClientRect();
    const ps = paras(art);
    const here = location.origin + location.pathname;
    // A control by its markup, or a short label the page itself made tappable.
    const pointer = (el) => getComputedStyle(el).cursor === 'pointer';
    // Never one that opens an app, subscribes, signs in or shares: none of those shows the rest of the text.
    const made = (el) => pointer(el) && !pointer(el.parentElement) && !el.closest(CONTROL) && !el.querySelector(CONTROL) && textOf(el).length <= 40
      && !/\b(app|subscribe|sign ?(in|up)|log ?in|share)\b/i.test(textOf(el));
    const near = [...clip.parentElement.querySelectorAll('*')]
      .filter((el) => el.matches(CONTROL) || made(el))
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(
        ({ el, r }) =>
          r.width > 0 && r.height > 0 && label(el) &&
          !ps.some((p) => p.contains(el)) &&
          // a link to another address leaves the article, it does not open it
          (!el.matches('a[href]') || el.origin + el.pathname === here) &&
          r.bottom > top && r.top < edge + 200 && (!clip.contains(el) || r.top < edge),
      )
      .sort((a, b) => Math.abs(a.r.top - edge) - Math.abs(b.r.top - edge))[0];
    if (near) return found('continue', near.el);
  }

  const here = pageOf(location.href);
  const relNext = document.querySelector('link[rel~="next"]')?.href;
  const next = [...document.querySelectorAll('a[href]')].find((a) => {
    if (!rendered(a) || !label(a)) return false;
    try {
      const to = pageOf(a.href);
      const marked = a.relList.contains('next') || a.href === relNext;
      return to.base === here.base && (to.n === here.n + 1 || (marked && to.url !== here.url));
    } catch {
      return false;
    }
  });
  return next ? found('next_page', next) : null;
}

function after(selector) {
  const art = find(selector);
  if (!art) return [];
  const last = paras(art).pop() || art;
  const headings = 'h1, h2, h3, h4, h5, h6, [role="heading"]';
  return [...document.querySelectorAll(`${headings}, :is(section, aside, nav, form, footer, div)[aria-label], iframe[title]`)]
    .filter((el) => last.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && !last.contains(el) && rendered(el))
    .map((el) => norm(el.matches(headings) ? el.innerText : el.getAttribute('aria-label') || el.title).slice(0, 80))
    .filter(Boolean)
    .slice(0, 8);
}

function tapPoint(selector) {
  const art = find(selector);
  if (!art) return null;
  const ps = paras(art);
  const middle = ps.length >> 1;
  const tappable = 'a, button, label, summary, [onclick], [role="link"], [role="button"]';
  const nearest = ps.map((_, i) => i).sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle)).slice(0, 10);
  for (const i of nearest) {
    const p = ps[i];
    p.scrollIntoView({ block: 'center', behavior: 'instant' });
    const texts = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    for (let node; (node = texts.nextNode()); ) {
      if (node.data.trim().length < 3 || node.parentElement.closest(tappable)) continue;
      const at = node.data.length >> 1;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const r = range.getClientRects()[0];
      if (!r || !r.width) continue;
      const point = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      const hit = document.elementFromPoint(point.x, point.y);
      if (hit && p.contains(hit) && !hit.closest(tappable)) return point;
    }
  }
  return null;
}

// The page's width, or 0 when the page itself refuses to scroll sideways.
function pageWidth() {
  const root = getComputedStyle(document.documentElement).overflowX;
  const body = document.body ? getComputedStyle(document.body).overflowX : 'visible';
  const locked = /hidden|clip/.test(root) || (root === 'visible' && /hidden|clip/.test(body));
  return locked ? 0 : document.documentElement.scrollWidth;
}

window.__readingCheckStructure = {
  locate, share, measure, findContinue, after, tapPoint, pageWidth,
  find, norm, textOf, paras, clipOf, CONTENT,
};
