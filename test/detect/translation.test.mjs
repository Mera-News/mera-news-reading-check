import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { staticChecks } from '../../src/detect/translation.mjs';

const english =
  'The city council voted on Tuesday to approve a new budget that raises spending on roads and schools. ' +
  'Officials said the scheme would take effect next month, and residents will see changes in local services over the coming year.';
const paras = `<p>${english}</p><p>${english}</p>`;
const article = { selector: 'article' };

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
  });
});

test('notranslate is caught on the article and its ancestors, as a text reader in the page skips them', async () => {
  const onArticle = await check(`<html lang="en"><body><article translate="no">${paras}</article></body></html>`);
  const onBody = await check(`<html lang="en"><body class="notranslate"><article>${paras}</article></body></html>`);
  const onHtml = await check(`<html lang="en" translate="no"><body><article>${paras}</article></body></html>`);
  assert.deepEqual([onArticle.notranslate, onBody.notranslate, onHtml.notranslate], [true, true, true]);
});

test('Google\'s meta tag and a word kept in its language are not a page marked not to be translated', async () => {
  const meta = await check(`<html lang="en"><head><meta name="google" content="notranslate"></head><body><article>${paras}</article></body></html>`);
  const word = await check(`<html lang="en"><body><article translate="yes">${paras}<span translate="no">Acme</span></article></body></html>`);
  assert.deepEqual([meta.notranslate, word.notranslate], [false, false]);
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
