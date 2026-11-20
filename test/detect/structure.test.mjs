import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright';
import {
  locateArticle, screenShare, measureStructure, findContinue, afterArticle, bodyTapPoint,
} from '../../src/detect/structure.mjs';

const SENTENCE = 'The council met on Tuesday to vote on the harbour plan after months of argument between traders and residents. ';
const para = (i, extra = '') => `<p>${extra}Paragraph ${i}. ${SENTENCE}${SENTENCE}</p>`;
const paras = (n, from = 1) => Array.from({ length: n }, (_, i) => para(from + i)).join('');
const shell = (body, head = '') => `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Harbour plan</title><style>body{margin:0;font:18px/1.5 serif;color:#111;background:#fff}</style>${head}</head><body>${body}</body></html>`;
const walk = { scroll_screens: 3, continue_buttons: 0, pages: 1, end_unclear: null };

let browser;
before(async () => {
  browser = await chromium.launch();
});
after(() => browser.close());

// Serves one synthetic page from memory on a phone profile.
async function open(t, html, url = 'https://news.test/story') {
  const context = await browser.newContext(devices['Pixel 7']);
  t.after(() => context.close());
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: html }));
  const page = await context.newPage();
  await page.goto(url);
  return page;
}

test('a clean article is located with its box and counts', async (t) => {
  const page = await open(t, shell(`
    <header style="position:sticky;top:0;height:60px;background:#eee"><nav>News</nav></header>
    <main><h1>Harbour plan passes</h1><div id="body">${paras(8)}</div></main>
    <footer><p>About us</p></footer>`));
  const article = await locateArticle(page);
  const box = await page.evaluate(() => {
    const r = document.querySelector('#body').getBoundingClientRect();
    return { top: r.top + scrollY, bottom: r.bottom + scrollY, left: r.left, right: r.right };
  });
  assert.equal(article.selector, '#body');
  assert.deepEqual(article.box, box);
  assert.equal(article.headline, 'Harbour plan passes');
  assert.equal(article.paragraphs, 8);
  assert.equal(article.chars, 8 * `Paragraph 1. ${SENTENCE}${SENTENCE}`.trim().length);
  assert.equal(article.lang, 'en');

  const share = await screenShare(page, article, [{ top: 700, bottom: 800, left: 0, right: 412 }], { coverage: 0.4 });
  assert.ok(share.article > 0.5 && share.article < 1);
  assert.equal(share.overlay, 0.4);
  assert.equal(share.chrome, Math.round((60 / 839) * 1000) / 1000);
  assert.equal(share.ads, Math.round((100 / 839) * 1000) / 1000);
  assert.equal((await screenShare(page, article, [], null)).overlay, 0);

  const facts = await measureStructure(page, article, walk);
  assert.equal(facts.interruptions, 0);
  assert.equal(facts.body_font_px, 18);
  assert.equal(facts.contrast_failures, 0);
  assert.equal(facts.sideways_scroll, false);
  assert.equal(facts.sideways_scroll_320, false);
  assert.equal(facts.scroll_screens, 3);
  assert.equal(facts.pages, 1);
  assert.ok(facts.first_paragraph_screens > 0 && facts.first_paragraph_screens < 1);
  assert.ok(facts.article_screens > 1);
  assert.deepEqual(page.viewportSize(), devices['Pixel 7'].viewport);
  assert.equal(await findContinue(page, article), null);
});

test('a page with no article-sized text has no article', async (t) => {
  const page = await open(t, shell('<h1>Latest</h1><ul><li><a href="/a">One story</a></li><li><a href="/b">Another</a></li></ul>'));
  assert.equal(await locateArticle(page), null);
});

test('the markup fallback finds an article the parser cannot rule', async (t) => {
  const page = await open(t, shell(`<h1>Short note</h1><article>${paras(1)}<p>${SENTENCE}</p></article>`));
  const article = await locateArticle(page);
  assert.equal(article.paragraphs, 2);
  assert.match(article.selector, /article/);
});

test('text in the page footer is never the article, however much of it there is', async (t) => {
  const page = await open(t, shell(`
    <article id="story"><h1>Harbour plan passes</h1><p>Short lead.</p><div>${paras(2)}</div></article>
    <footer><div><div id="about">${paras(12)}</div></div></footer>`));
  assert.equal((await locateArticle(page)).selector, '#story');
});

test('ads and related links between paragraphs count as interruptions', async (t) => {
  const page = await open(t, shell(`<h1>Harbour plan passes</h1><div id="body">
    ${paras(3)}
    <div class="slot" style="height:250px"><iframe style="height:250px;width:300px;border:0" srcdoc="ad"></iframe></div>
    ${paras(2, 4)}
    <figure><img alt="The harbour" style="display:block;width:300px;height:200px"><figcaption>The harbour at dawn</figcaption></figure>
    <blockquote style="min-height:120px">${SENTENCE}</blockquote>
    <div class="related" style="min-height:160px"><h3>Related</h3><ul><li><a href="/a">One more story about it</a></li><li><a href="/b">And another one</a></li></ul></div>
    ${paras(3, 6)}
    <div style="height:40px">Share</div>
  </div>`));
  const article = await locateArticle(page);
  assert.equal(article.selector, '#body');
  assert.equal(article.paragraphs, 8);
  assert.equal((await measureStructure(page, article, walk)).interruptions, 2);
});

test('a clipped article with a button is found by findContinue', async (t) => {
  const page = await open(t, shell(`<h1>Harbour plan passes</h1>
    <div id="body" style="max-height:400px;overflow:hidden">${paras(8)}</div>
    <a href="/subscribe">Subscribe</a>
    <button id="more">Show the full story</button>`));
  const article = await locateArticle(page);
  assert.deepEqual(await findContinue(page, article), { purpose: 'continue', label: 'Show the full story', selector: '#more' });
});

test('a paginated article gives next_page, and a link to another story does not', async (t) => {
  const page = await open(t, shell(`<h1>Harbour plan passes</h1><div id="body">${paras(6)}</div>
    <a rel="next" href="/another-story">Next story</a>
    <nav><a href="/story">1</a> <a id="two" href="/story?page=2">2</a> <a href="/story?page=3">3</a></nav>`));
  const article = await locateArticle(page);
  assert.deepEqual(await findContinue(page, article), { purpose: 'next_page', label: '2', selector: '#two' });
});

test('a page that replaced the URL constructor still gives next_page', async (t) => {
  const page = await open(t, shell(`<h1>Harbour plan passes</h1><div id="body">${paras(6)}</div>
    <nav><a href="/story">1</a> <a id="two" href="/story?page=2">2</a> <a href="/story?page=3">3</a></nav>`, '<script>window.URL = {};</script>'));
  const article = await locateArticle(page);
  assert.deepEqual(await findContinue(page, article), { purpose: 'next_page', label: '2', selector: '#two' });
});

test('a page wider than the screen scrolls sideways', async (t) => {
  const wide = await open(t, shell(`<h1>Harbour plan passes</h1><div id="body">${paras(6)}<table style="width:900px"><tr><td>x</td></tr></table></div>`));
  assert.equal((await measureStructure(wide, await locateArticle(wide), walk)).sideways_scroll, true);

  const narrow = await open(t, shell(`<h1>Harbour plan passes</h1><div id="body">${paras(6)}<div style="width:380px;height:10px"></div></div>`));
  const article = await locateArticle(narrow);
  const facts = await measureStructure(narrow, article, walk);
  assert.equal(facts.sideways_scroll, false);
  assert.equal(facts.sideways_scroll_320, true);
  assert.equal((await measureStructure(narrow, article, { ...walk, sideways_scroll_320: false })).sideways_scroll_320, false);
});

test('small grey text and tiny buttons are measured', async (t) => {
  const page = await open(t, shell(`<h1>Harbour plan passes</h1>
    <div id="body" style="font-size:12px;color:#bbb">${paras(6)}
      <div><button style="width:12px;height:12px;padding:0;border:0;margin:0">a</button><button style="width:12px;height:12px;padding:0;border:0;margin:0">b</button></div>
    </div>`));
  const facts = await measureStructure(page, await locateArticle(page), walk);
  assert.equal(facts.body_font_px, 12);
  assert.ok(facts.contrast_failures > 0);
  assert.equal(facts.small_targets, 2);
});

test('afterArticle lists the headings after the end', async (t) => {
  const page = await open(t, shell(`<h1>Harbour plan passes</h1><div id="body">${paras(3)}<h2>Inside the article</h2>${paras(3, 4)}</div>
    <h2>Related stories</h2><ul><li><a href="/a">One</a></li></ul>
    <section aria-label="Newsletter"><form><input type="email"></form></section>
    <h3>${'Comments '.repeat(20)}</h3>`));
  const list = await afterArticle(page, await locateArticle(page));
  assert.deepEqual(list, ['Related stories', 'Newsletter', 'Comments '.repeat(20).trim().slice(0, 80)]);
});

test('bodyTapPoint lands on paragraph text and not on a link', async (t) => {
  const link = `<a href="/elsewhere">${SENTENCE}</a>`;
  const body = Array.from({ length: 7 }, (_, i) => para(i + 1, link)).join('');
  const page = await open(t, shell(`<h1>Harbour plan passes</h1><div id="body">${body}</div>`));
  const point = await bodyTapPoint(page, await locateArticle(page));
  const hit = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return { tag: el.localName, linked: !!el.closest('a'), text: document.caretRangeFromPoint(x, y).startContainer.nodeType === 3 };
  }, point);
  assert.deepEqual(hit, { tag: 'p', linked: false, text: true });
  await page.touchscreen.tap(point.x, point.y);
  assert.equal(page.url(), 'https://news.test/story');
});
