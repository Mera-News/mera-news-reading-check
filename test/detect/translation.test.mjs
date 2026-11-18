import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { staticChecks, translatePass } from '../../src/detect/translation.mjs';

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

async function check(html) {
  const context = await browser.newContext({ viewport: { width: 400, height: 800 } });
  const page = await context.newPage();
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html>${html}` }));
  await page.goto('https://news.test/story');
  const facts = await staticChecks(page, article);
  await context.close();
  return facts;
}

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

test('an uncaptioned image with little text around it counts as text', async () => {
  const facts = await check(
    `<html lang="en"><body style="margin:0"><article style="width:400px;height:1000px"><p>Short.</p>
     <img style="display:block;width:400px;height:500px"><p>Short.</p></article></body></html>`,
  );
  assert.equal(facts.text_as_image_share, 0.5);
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
