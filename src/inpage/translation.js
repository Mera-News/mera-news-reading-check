// One function, evaluated in the page with the article's selector. The text it returns is used to detect the language and then dropped.
(selector) => {
  const article = (selector && document.querySelector(selector)) || document.querySelector('article') || document.body;
  const probe = article.querySelector('p') || article;

  const marked =
    article.closest('[translate]')?.getAttribute('translate').toLowerCase() === 'no' ||
    !!article.closest('.notranslate') ||
    !!document.querySelector('meta[name="google" i][content~="notranslate" i]');

  // An image counts as text when it has no caption and the paragraphs next to it hold under 200 characters.
  const flow = [...article.querySelectorAll('p, img')];
  const chars = (el) => (el?.tagName === 'P' ? el.innerText.trim().length : 0);
  let imageArea = 0;
  flow.forEach((el, i) => {
    if (el.tagName !== 'IMG' || el.closest('figure')?.querySelector('figcaption')) return;
    if (chars(flow[i - 1]) + chars(flow[i + 1]) >= 200) return;
    const r = el.getBoundingClientRect();
    imageArea += r.width * r.height;
  });
  const box = article.getBoundingClientRect();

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

  return {
    notranslate: marked,
    lang_declared: document.documentElement.getAttribute('lang')?.trim() || null,
    text_as_image_share: box.width * box.height > 0 ? Math.min(1, imageArea / (box.width * box.height)) : 0,
    selection_blocked: noSelect || cancelled(new Event('selectstart', options)) || cancelled(new ClipboardEvent('copy', options)),
    text: ([...article.querySelectorAll('p')].map((p) => p.innerText).join('\n') || article.innerText).slice(0, 5000),
  };
}
