import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { inPagePass, staticChecks, translatePass } from '../../src/detect/translation.mjs';

const english =
  'The city council voted on Tuesday to approve a new budget that raises spending on roads and schools. ' +
  'Officials said the scheme would take effect next month, and residents will see changes in local services over the coming year.';
const paras = `<p>${english}</p><p>${english}</p>`;
const article = { selector: 'article' };
const agent = { token: 'reading-check-test', suffix: 'compatible; reading-check-test/0.0.0' };

let browser;
before(async () => {
  browser = await chromium.launch();
});
after(() => browser.close());

// `files` maps a path to an SVG served from the page's own origin.
async function check(html, files = {}) {
  const context = await browser.newContext({ viewport: { width: 400, height: 800 } });
  const page = await context.newPage();
  await page.route('**/*', (route) => {
    const svg = files[new URL(route.request().url()).pathname];
    return route.fulfill(svg ? { contentType: 'image/svg+xml', body: svg } : { contentType: 'text/html', body: `<!doctype html>${html}` });
  });
  await page.goto('https://news.test/story', { waitUntil: 'load' });
  const facts = await staticChecks(page, article);
  await context.close();
  return facts;
}

const svg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="500">${inner}</svg>`;
// A scanned notice: a white sheet with rows of dark words.
const words = Array.from({ length: 20 }, (_, row) =>
  Array.from({ length: 12 }, (_, i) => `<rect x="${20 + i * 30}" y="${20 + row * 23}" width="22" height="9" fill="#222"/>`).join('')).join('');
const SCAN = svg(`<rect width="400" height="500" fill="#fff"/>${words}`);
// A photo: no flat background.
const PHOTO = svg(
  `<defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="#136"/><stop offset=".3" stop-color="#6a3"/>
   <stop offset=".6" stop-color="#e94"/><stop offset="1" stop-color="#412"/></linearGradient></defs><rect width="400" height="500" fill="url(#g)"/>`,
);
const FILES = { '/scan.svg': SCAN, '/photo.svg': PHOTO };
const big = 'style="display:block;width:400px;height:500px"';

test('a plain page passes every check and returns no article text', async () => {
  const facts = await check(
    `<html lang="en-GB"><body><article><p>${english} <span translate="no">Acme</span></p><p>${english}</p>
     <figure><img style="display:block;width:300px;height:900px"><figcaption>A photo</figcaption></figure></article></body></html>`,
  );
  assert.deepEqual(facts, {
    notranslate: false,
    lang_declared: 'en-GB',
    lang_detected: 'eng',
    lang_matches: true,
    text_as_image_share: 0,
    selection_blocked: false,
  });
});

test('notranslate is caught on the meta tag, the article and the body', async () => {
  const meta = await check(`<html lang="en"><head><meta name="google" content="notranslate"></head><body><article>${paras}</article></body></html>`);
  const onArticle = await check(`<html lang="en"><body><article translate="no">${paras}</article></body></html>`);
  const onBody = await check(`<html lang="en"><body class="notranslate"><article>${paras}</article></body></html>`);
  assert.deepEqual([meta.notranslate, onArticle.notranslate, onBody.notranslate], [true, true, true]);
});

test('a wrong language is caught, and a missing or unknown one is not a mismatch', async () => {
  const wrong = await check(`<html lang="fr"><body><article>${paras}</article></body></html>`);
  assert.equal(wrong.lang_detected, 'eng');
  assert.equal(wrong.lang_matches, false);
  const missing = await check(`<html><body><article>${paras}</article></body></html>`);
  assert.equal(missing.lang_declared, null);
  assert.equal(missing.lang_matches, null);
  // Norwegian is outside what the detector knows.
  const unknown = await check(`<html lang="nb"><body><article>${paras}</article></body></html>`);
  assert.equal(unknown.lang_matches, null);
  const short = await check(`<html lang="fr"><body><article><p>Too short to tell.</p></article></body></html>`);
  assert.equal(short.lang_detected, null);
  assert.equal(short.lang_matches, null);
});

test('blocked selection is caught from the style and from a handler', async () => {
  const style = await check(`<html lang="en"><body style="user-select:none"><article>${paras}</article></body></html>`);
  const copy = await check(
    `<html lang="en"><body><article>${paras}</article><script>document.addEventListener('copy', (e) => e.preventDefault())</script></body></html>`,
  );
  const select = await check(`<html lang="en"><body onselectstart="return false"><article>${paras}</article></body></html>`);
  assert.deepEqual([style.selection_blocked, copy.selection_blocked, select.selection_blocked], [true, true, true]);
});

test('an image of a page of text with little real text around it counts as text', async () => {
  const facts = await check(
    `<html lang="en"><body style="margin:0"><article style="width:400px;height:1000px"><p>Short.</p>
     <img src="/scan.svg" ${big}><p>Short.</p></article></body></html>`,
    FILES,
  );
  assert.equal(facts.text_as_image_share, 0.5);
});

test('photos, linked thumbnails, small pictures and images that did not load are not text', async () => {
  const share = async (imgs) =>
    (await check(`<html lang="en"><body style="margin:0"><article style="width:400px;height:1000px"><p>Short.</p>${imgs}<p>Short.</p></article></body></html>`, FILES))
      .text_as_image_share;
  assert.equal(await share(`<img src="/photo.svg" ${big}>`), 0, 'a photo');
  assert.equal(await share(`<a href="/other"><img src="/scan.svg" ${big}></a>`), 0, 'a linked picture');
  assert.equal(await share(`<img src="/scan.svg" style="display:block;width:120px;height:150px">`), 0, 'a small picture');
  assert.equal(await share(`<img ${big}>`), 0, 'no picture loaded');
  assert.equal(await share(`<img src="https://cdn.test/scan.svg" ${big}>`), 0, 'pixels of another origin cannot be read');
});

// Answers for translate.google.com from memory and records what was asked.
async function withGoogle(fulfill, run) {
  const seen = [];
  const original = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await original(options);
    seen.push({ options });
    await context.route('**/*', (route) => {
      seen.push({ url: route.request().url(), userAgent: route.request().headers()['user-agent'] });
      return fulfill(route);
    });
    return context;
  };
  try {
    return { result: await run(), seen };
  } finally {
    browser.newContext = original;
  }
}

test('translatePass reports a translated page', async () => {
  const { result, seen } = await withGoogle(
    (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body><article>${paras}</article></body></html>` }),
    () => translatePass(browser, 'https://news.test/story?a=1', { agent, sourceLang: 'fra' }),
  );
  assert.deepEqual(result, { ran: true, target: 'en', translated: true });
  assert.equal(seen[0].options.proxy, undefined);
  assert.equal(seen[1].url, 'https://translate.google.com/translate?sl=auto&tl=en&u=https%3A%2F%2Fnews.test%2Fstory%3Fa%3D1');
  assert.match(seen[1].userAgent, /Android.*\(compatible; reading-check-test\/0\.0\.0\)$/);
});

test('translatePass did not run when Google answers with a challenge', async () => {
  const { result } = await withGoogle(
    (route) =>
      route.fulfill({ status: 429, contentType: 'text/html', body: `<!doctype html><form id="captcha-form">${paras}</form>` }),
    () => translatePass(browser, 'https://news.test/story', { agent, sourceLang: 'en-US' }),
  );
  assert.deepEqual(result, { ran: false, target: 'hi', translated: null, reason: 'challenge' });
});

test('translatePass did not run when the load fails', async () => {
  const { result } = await withGoogle(
    (route) => route.abort(),
    () => translatePass(browser, 'https://news.test/story', { agent, sourceLang: null }),
  );
  assert.deepEqual(result, { ran: false, target: 'en', translated: null, reason: 'load_failed' });
});

const german =
  'Der Gemeinderat hat am Dienstag einen neuen Haushalt beschlossen, der mehr Geld für Straßen und Schulen vorsieht. ' +
  'Nach Angaben der Verwaltung tritt die Regelung im nächsten Monat in Kraft, und die Bürgerinnen und Bürger werden die Änderungen im Laufe des Jahres bemerken.';
const fake = (body) => (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>${body}</body></html>` });
const pass = (body) => withGoogle(fake(body), () => translatePass(browser, 'https://news.test/story', { agent, sourceLang: 'deu' }));

test('translatePass judges the text a reader sees, not the hidden text Google leaves alone', async () => {
  const hidden = `<p hidden>${german}</p>`.repeat(4);
  const { result } = await pass(`<article>${hidden}${paras}<p style="visibility:hidden">${german}</p></article>`);
  assert.deepEqual(result, { ran: true, target: 'en', translated: true });
});

test('translatePass scrolls like a reader, because Google translates the rest of the page on the first scroll', async () => {
  const late = `<p class="late">${german}</p>`.repeat(8);
  const { result } = await pass(
    `<article><p>The council met.</p>${late}</article><div style="height:9000px"></div>
     <script>addEventListener('scroll', () => document.querySelectorAll('.late').forEach((p) => (p.textContent = ${JSON.stringify(english)})), { once: true })</script>`,
  );
  assert.deepEqual(result, { ran: true, target: 'en', translated: true });
});

test('translatePass reads the article, not the first teaser card marked up as one', async () => {
  const card = '<article><a href="/other">Another headline</a></article>';
  const { result } = await pass(`${card}${card}<div>${paras}</div>`);
  assert.deepEqual(result, { ran: true, target: 'en', translated: true });
});

test('translatePass reads text that is not in paragraph elements', async () => {
  const { result } = await pass(`<article><p>By a staff reporter</p><div>${english}</div><div>${english}</div></article>`);
  assert.deepEqual(result, { ran: true, target: 'en', translated: true });
});

test('translatePass reports a page left in its own language', async () => {
  const { result } = await pass(`<article><p>${german}</p><p>${german}</p></article>`);
  assert.deepEqual(result, { ran: true, target: 'en', translated: false });
});

test('translatePass leaves the fragment out of the address it gives Google, which refuses some fragments', async () => {
  const { seen } = await withGoogle(fake(`<article>${paras}</article>`), () =>
    translatePass(browser, 'https://news.test/story?a=1&#038;b=2', { agent, sourceLang: 'deu' }));
  assert.equal(seen[1].url, 'https://translate.google.com/translate?sl=auto&tl=en&u=https%3A%2F%2Fnews.test%2Fstory%3Fa%3D1%26');
});

test('inPagePass did not run when Google refuses its translate script', async () => {
  const { result } = await withGoogle(
    (route) => (route.request().url().includes('/translate_a/element.js')
      ? route.fulfill({ status: 429, contentType: 'text/html', body: '<form id="captcha-form"></form>' })
      : route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body><article>${paras}</article></body></html>` })),
    () => inPagePass(browser, 'https://news.test/story', { agent, sourceLang: 'deu' }),
  );
  assert.deepEqual(result, { ran: false, target: 'en', translated: null, reason: 'challenge' });
});

test('inPagePass gives up at its time limit when Google never answers for its script', async () => {
  const started = Date.now();
  const { result } = await withGoogle(
    // The request is left hanging: no answer ever comes.
    (route) => (route.request().url().includes('/translate_a/element.js')
      ? undefined
      : route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body><article>${paras}</article></body></html>` })),
    () => inPagePass(browser, 'https://news.test/story', { agent, sourceLang: 'deu' }),
  );
  assert.deepEqual(result, { ran: false, target: 'en', translated: null, reason: 'timeout' });
  assert.ok(Date.now() - started < 60_000);
});
