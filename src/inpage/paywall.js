// Runs in the page, after structure.js, as a function called with the article's selector or null.
(selector) => {
  const { find, norm, textOf, paras, clipOf, CONTENT } = window.__readingCheckStructure;

  // What the markup declares: isAccessibleForFree, the paywalled parts, the article's length.
  const flags = [];
  const gated = [];
  let bodyChars = 0;
  let words = 0;
  const flag = (value) => {
    const free = /true$/i.test(value) ? true : /false$/i.test(value) ? false : null;
    if (free !== null) flags.push(free);
    return free;
  };
  const read = (node) => {
    if (Array.isArray(node)) return node.forEach(read);
    if (!node || typeof node !== 'object') return;
    if ('isAccessibleForFree' in node && flag(String(node.isAccessibleForFree)) === false && node.cssSelector) {
      gated.push(...[].concat(node.cssSelector));
    }
    if (typeof node.articleBody === 'string') bodyChars = Math.max(bodyChars, node.articleBody.length);
    words = Math.max(words, +node.wordCount || 0);
    Object.values(node).forEach(read);
  };
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      read(JSON.parse(script.textContent));
    } catch {
      // broken markup declares nothing
    }
  }
  for (const el of document.querySelectorAll('[itemprop="isAccessibleForFree"]')) flag(el.getAttribute('content') ?? el.textContent);
  for (const el of document.querySelectorAll('[itemprop="hasPart"] [itemprop="cssSelector"]')) gated.push(el.getAttribute('content') ?? el.textContent);
  const markup_free = flags.includes(false) ? false : flags.includes(true) ? true : null;
  const expected_chars = bodyChars || words * 6 || null;

  // How much of an element a reader can see, 0 to 1.
  const art = find(selector);
  const clip = art && clipOf(art);
  const edge = clip ? clip.getBoundingClientRect().bottom : 0;
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(el).visibility !== 'visible') return 0;
    for (let up = el; up && up !== document.body; up = up.parentElement) {
      const style = getComputedStyle(up);
      if (+style.opacity === 0 || style.filter.includes('blur')) return 0;
    }
    return clip && clip.contains(el) ? Math.max(0, Math.min(1, (edge - r.top) / r.height)) : 1;
  };

  const ps = art ? paras(art) : [];
  const parts = ps.map(shown);
  const visible_chars = Math.round(ps.reduce((n, p, i) => n + textOf(p).length * parts[i], 0));
  const covered = parts.some((part) => part < 1);
  // How much was read, for telling opening lines from nothing. A Han, kana or Hangul character
  // carries about what three letters of an alphabet do, so it counts as three.
  const DENSE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
  const lead = Math.round(ps.reduce((n, p, i) => n + (textOf(p).length + 2 * (textOf(p).match(DENSE)?.length ?? 0)) * parts[i], 0));

  const gatedShown = gated.some((css) => {
    try {
      return [...document.querySelectorAll(css)].some((el) => textOf(el) && shown(el) > 0);
    } catch {
      return false;
    }
  });
  // Well under the declared length, since a word count is only an estimate of it.
  const cut = covered || (expected_chars !== null && visible_chars < 0.6 * expected_chars) || (gated.length > 0 && !gatedShown);

  let rule_level = null;
  if (markup_free === true || (expected_chars !== null && visible_chars >= 0.9 * expected_chars && !covered)) rule_level = 'none';
  else if (markup_free === false && cut) rule_level = lead >= 300 ? 'lead_in' : 'hard';

  // The first thing a reader sees after the text they can read, when it is not the article itself.
  let wall_text = '';
  // Without measured paragraphs there is no text to come after: nothing is sent.
  if (art && ps.length) {
    const last = ps.filter((p, i) => parts[i] > 0).pop();
    const wall = [...document.body.querySelectorAll('*')].find(
      (el) =>
        (last
          ? last.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && !last.contains(el)
          : art.contains(el) || art.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        !ps.some((p) => p.contains(el) || el.contains(p)) &&
        !(art.contains(el) && el.closest(CONTENT)) &&
        shown(el) > 0 &&
        norm(el.innerText),
    );
    if (wall) wall_text = norm(wall.innerText).slice(0, 500);
  }

  return { rule_level, markup_free, visible_chars, expected_chars, wall_text, cut: Boolean(cut) };
}
