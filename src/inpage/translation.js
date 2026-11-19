// One function, evaluated in the page with the article's selector. The text it returns is used to detect the language and then dropped.
(selector) => {
  // Without a selector the article is the <article> with the most text. The first one is often a teaser card.
  const longest = [...document.querySelectorAll('article')].reduce((a, b) => (a && a.innerText.length >= b.innerText.length ? a : b), null);
  const article = (selector && document.querySelector(selector)) || (longest?.innerText.length >= 200 ? longest : document.body);
  const probe = article.querySelector('p') || article;

  const marked =
    article.closest('[translate]')?.getAttribute('translate').toLowerCase() === 'no' ||
    !!article.closest('.notranslate') ||
    !!document.querySelector('meta[name="google" i][content~="notranslate" i]');

  // True when the picture looks like a page: one flat background over most of it, broken by many small marks.
  // Pixels served from another origin cannot be read, and such a picture never counts.
  const likePage = (img) => {
    if (!img.complete || !img.naturalWidth) return false;
    const w = Math.min(img.naturalWidth, 400);
    const h = Math.min(Math.round((img.naturalHeight * w) / img.naturalWidth), 1200);
    const ctx = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true });
    let d;
    try {
      ctx.drawImage(img, 0, 0, w, h);
      d = ctx.getImageData(0, 0, w, h).data;
    } catch {
      return false;
    }
    // The background is the most common colour, 8 levels a channel, and every pixel within 40 of its mean.
    const key = (i) => ((d[i] >> 5) << 6) | ((d[i + 1] >> 5) << 3) | (d[i + 2] >> 5);
    const counts = new Uint32Array(512);
    for (let i = 0; i < d.length; i += 4) counts[key(i)]++;
    const top = counts.indexOf(Math.max(...counts));
    const mean = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) if (key(i) === top) for (let c = 0; c < 3; c++) mean[c] += d[i + c] / counts[top];
    const flat = (i) => mean.every((m, c) => Math.abs(d[i + c] - m) <= 40);
    let background = 0;
    let edges = 0;
    for (let i = 0; i < d.length; i += 4) {
      background += flat(i);
      if ((i / 4) % w && flat(i) !== flat(i - 4)) edges++;
    }
    return background / (w * h) >= 0.7 && edges / h >= 6;
  };

  // An image counts as text only on evidence. It is at least half as wide as the article, it is not a link and has no caption,
  // the paragraphs next to it hold under 200 characters, and it looks like a page. A photo, a logo, a thumbnail or an ad does not count.
  const box = article.getBoundingClientRect();
  const flow = [...article.querySelectorAll('p, img')];
  const chars = (el) => (el?.tagName === 'P' ? el.innerText.trim().length : 0);
  let imageArea = 0;
  flow.forEach((el, i) => {
    if (el.tagName !== 'IMG' || el.closest('a[href]') || el.closest('figure')?.querySelector('figcaption')) return;
    if (chars(flow[i - 1]) + chars(flow[i + 1]) >= 200) return;
    const r = el.getBoundingClientRect();
    if (r.width * 2 < box.width || !likePage(el)) return;
    imageArea += r.width * r.height;
  });
  let noSelect = false;
  for (let el = probe; el; el = el.parentElement) {
    const value = getComputedStyle(el).userSelect;
    if (value !== 'auto') {
      noSelect = value === 'none';
      break;
    }
  }
  // A handler that cancels the event shows itself on a synthetic one.
  const cancelled = (event) => !probe.dispatchEvent(event);
  const options = { bubbles: true, cancelable: true };
  // The browser's own Event: some script libraries put a class of their own under that name.
  const Event = Object.getPrototypeOf(UIEvent);

  // Hidden paragraphs are left out: a reader does not see them and Google Translate does not translate them.
  const shown = [...article.querySelectorAll('p')].filter((p) => p.checkVisibility({ visibilityProperty: true }));
  const paragraphs = shown.map((p) => p.innerText).join('\n');

  return {
    notranslate: marked,
    lang_declared: document.documentElement.getAttribute('lang')?.trim() || null,
    text_as_image_share: box.width * box.height > 0 ? Math.min(1, imageArea / (box.width * box.height)) : 0,
    selection_blocked: noSelect || cancelled(new Event('selectstart', options)) || cancelled(new ClipboardEvent('copy', options)),
    text: (paragraphs.trim().length >= 200 ? paragraphs : article.innerText).slice(0, 5000),
  };
}
